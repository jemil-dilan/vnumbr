import assert from 'node:assert/strict';
import test from 'node:test';
import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { EMAIL_PORT } from '../src/integrations/ports/tokens.js';
import type { MockEmailAdapter } from '../src/integrations/mock/mock-email.adapter.js';

@Controller('test-probe')
class ProtectedProbeController {
  @Get('protected')
  read() {
    return { protected: true };
  }
}

@Module({ imports: [AppModule], controllers: [ProtectedProbeController] })
class AuthProbeModule {}

test('registration requires verification, then login issues a revocable tenant session', async () => {
  const testStartedAt = new Date(Date.now() - 1_000);
  const email = `auth-${crypto.randomUUID()}@example.test`;
  const originalEnv = {
    WEB_ORIGIN: process.env.WEB_ORIGIN,
    BREVO_API_KEY: process.env.BREVO_API_KEY,
    EMAIL_FROM: process.env.EMAIL_FROM,
  };
  process.env.WEB_ORIGIN = 'http://localhost:3001';
  process.env.BREVO_API_KEY = 'test-key';
  process.env.EMAIL_FROM = 'test@vnumber.example';

  const app = await NestFactory.create(AuthProbeModule, { logger: false });
  app.setGlobalPrefix('api/v1');
  await app.listen(0, '127.0.0.1');
  const baseUrl = `${await app.getUrl()}/api/v1`;
  const prisma = app.get(PrismaService);
  // Mock mode records every transactional email in the bound port, so the test
  // reads the exact rendered message the customer would receive.
  const emailPort = app.get<MockEmailAdapter>(EMAIL_PORT);
  const lastEmailText = () => emailPort.messages.at(-1)?.text ?? '';
  let foreignCustomerId: string | undefined;

  try {
    const rejectedOrigin = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://malicious.example' },
      body: JSON.stringify({ email, password: 'CorrectHorseBattery1!' }),
    });
    assert.equal(rejectedOrigin.status, 403);
    const anonymousProtected = await fetch(`${baseUrl}/test-probe/protected`);
    assert.equal(anonymousProtected.status, 401);

    const registration = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001' },
      body: JSON.stringify({ name: 'Test Client', email, password: 'CorrectHorseBattery1!' }),
    });
    const registrationBody = await registration.text();
    assert.equal(registration.status, 201, registrationBody);
    assert.deepEqual(JSON.parse(registrationBody), { status: 'verification_required' });
    assert.ok(emailPort.messages.length >= 1);

    const textContent = lastEmailText();
    const verificationUrl = textContent.match(/https?:\/\/[^\s]+/)?.[0];
    assert.ok(verificationUrl);
    const verificationToken = new URL(verificationUrl).searchParams.get('token');
    assert.ok(verificationToken);

    // The page checks the link before rendering: a fresh link is valid, a used
    // one flips to invalid without consuming anything.
    const freshLink = await fetch(`${baseUrl}/auth/verify-email/status?token=${encodeURIComponent(verificationToken)}`);
    assert.deepEqual(await freshLink.json(), { valid: true });

    const verification = await fetch(`${baseUrl}/auth/verify-email`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001' },
      body: JSON.stringify({ token: verificationToken }),
    });
    const verificationBody = await verification.text();
    assert.equal(verification.status, 200, verificationBody);
    assert.deepEqual(JSON.parse(verificationBody), { status: 'verified' });

    const usedLink = await fetch(`${baseUrl}/auth/verify-email/status?token=${encodeURIComponent(verificationToken)}`);
    assert.deepEqual(await usedLink.json(), { valid: false });
    const unknownLink = await fetch(`${baseUrl}/auth/verify-email/status?token=${'x'.repeat(48)}`);
    assert.deepEqual(await unknownLink.json(), { valid: false });

    const login = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001' },
      body: JSON.stringify({ email, password: 'CorrectHorseBattery1!' }),
    });
    const loginBody = await login.text();
    assert.equal(login.status, 200, loginBody);
    const cookie = login.headers.get('set-cookie');
    assert.ok(cookie);
    assert.match(cookie, /^vnumber_session=[A-Za-z0-9_-]{40,64}; Path=\/api\/v1; HttpOnly; SameSite=Lax/);

    const profile = await fetch(`${baseUrl}/auth/me`, { headers: { cookie } });
    assert.equal(profile.status, 200);
    const profileBody = await profile.json() as {
      user: { email: string; memberships: Array<{ role: string }> };
      activeCustomerId: string | null;
    };
    assert.equal(profileBody.user.email, email);
    assert.equal(profileBody.user.memberships[0]?.role, 'CUSTOMER');
    assert.ok(profileBody.activeCustomerId);

    const mobileLogin = await fetch(`${baseUrl}/auth/mobile/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password: 'CorrectHorseBattery1!' }),
    });
    const mobileLoginBody = await mobileLogin.json() as { accessToken: string; status: string };
    assert.equal(mobileLogin.status, 200);
    assert.equal(mobileLoginBody.status, 'authenticated');
    assert.match(mobileLoginBody.accessToken, /^[A-Za-z0-9_-]{40,64}$/);
    const mobileProfile = await fetch(`${baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${mobileLoginBody.accessToken}` },
    });
    assert.equal(mobileProfile.status, 200);
    const mobileDashboard = await fetch(`${baseUrl}/customer/dashboard`, {
      headers: { authorization: `Bearer ${mobileLoginBody.accessToken}` },
    });
    assert.equal(mobileDashboard.status, 200);
    const rejectedMobileOrigin = await fetch(`${baseUrl}/auth/logout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${mobileLoginBody.accessToken}`, origin: 'https://malicious.example' },
    });
    assert.equal(rejectedMobileOrigin.status, 403);
    const mobileLogout = await fetch(`${baseUrl}/auth/logout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${mobileLoginBody.accessToken}` },
    });
    assert.equal(mobileLogout.status, 200);
    const revokedMobileSession = await fetch(`${baseUrl}/auth/me`, {
      headers: { authorization: `Bearer ${mobileLoginBody.accessToken}` },
    });
    assert.equal(revokedMobileSession.status, 401);

    const customerDashboard = await fetch(`${baseUrl}/customer/dashboard`, { headers: { cookie } });
    assert.equal(customerDashboard.status, 200);
    const dashboardBody = await customerDashboard.json() as { customer: { name: string }; counts: { activeNumbers: number } };
    assert.equal(dashboardBody.customer.name, 'Test Client');
    assert.equal(dashboardBody.counts.activeNumbers, 0);
    const authenticatedProtected = await fetch(`${baseUrl}/test-probe/protected`, { headers: { cookie } });
    assert.equal(authenticatedProtected.status, 200);

    const secondCustomer = await prisma.customer.create({ data: { name: 'Second test workspace' } });
    await prisma.notification.create({ data: { customerId: secondCustomer.id, kind: 'TEST', title: 'Second tenant', body: 'private' } });
    await prisma.notification.create({ data: { customerId: profileBody.activeCustomerId!, kind: 'TEST', title: 'Original tenant', body: 'private' } });
    const customerRole = await prisma.role.findUniqueOrThrow({ where: { name: 'CUSTOMER' } });
    const user = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
    await prisma.membership.create({ data: { userId: user.id, customerId: secondCustomer.id, roleId: customerRole.id } });
    const selectedWorkspace = await fetch(`${baseUrl}/auth/select-customer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001', cookie },
      body: JSON.stringify({ customerId: secondCustomer.id }),
    });
    assert.equal(selectedWorkspace.status, 200);
    assert.deepEqual(await selectedWorkspace.json(), { customerId: secondCustomer.id });
    const selectedProfile = await fetch(`${baseUrl}/auth/me`, { headers: { cookie } });
    assert.equal((await selectedProfile.json() as { activeCustomerId: string }).activeCustomerId, secondCustomer.id);
    const secondDashboard = await fetch(`${baseUrl}/customer/dashboard`, { headers: { cookie } });
    assert.equal(secondDashboard.status, 200);
    const secondDashboardBody = await secondDashboard.json() as { customer: { name: string }; counts: { unreadNotifications: number } };
    assert.equal(secondDashboardBody.customer.name, 'Second test workspace');
    assert.equal(secondDashboardBody.counts.unreadNotifications, 1);

    const foreignCustomer = await prisma.customer.create({ data: { name: 'Unrelated test tenant' } });
    foreignCustomerId = foreignCustomer.id;
    const crossTenantSelection = await fetch(`${baseUrl}/auth/select-customer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001', cookie },
      body: JSON.stringify({ customerId: foreignCustomer.id }),
    });
    assert.equal(crossTenantSelection.status, 404);

    const logout = await fetch(`${baseUrl}/auth/logout`, {
      method: 'POST',
      headers: { origin: 'http://localhost:3001', cookie },
    });
    assert.equal(logout.status, 200);
    const afterLogout = await fetch(`${baseUrl}/auth/me`, { headers: { cookie } });
    assert.equal(afterLogout.status, 401);

    const secondLogin = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001' },
      body: JSON.stringify({ email, password: 'CorrectHorseBattery1!' }),
    });
    assert.equal(secondLogin.status, 200);
    const secondCookie = secondLogin.headers.get('set-cookie');
    assert.ok(secondCookie);

    const resetRequest = await fetch(`${baseUrl}/auth/request-password-reset`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001' },
      body: JSON.stringify({ email }),
    });
    assert.equal(resetRequest.status, 200);
    assert.deepEqual(await resetRequest.json(), { status: 'accepted' });
    const resetText = lastEmailText();
    const resetUrl = resetText.match(/https?:\/\/[^\s]+/)?.[0];
    assert.ok(resetUrl);
    assert.equal(new URL(resetUrl).pathname, '/reset-password');
    const resetToken = new URL(resetUrl).searchParams.get('token');
    assert.ok(resetToken);

    const freshReset = await fetch(`${baseUrl}/auth/password-reset/status?token=${encodeURIComponent(resetToken)}`);
    assert.deepEqual(await freshReset.json(), { valid: true });

    const newPassword = 'AnotherCorrectPassword2026!';
    const resetResponse = await fetch(`${baseUrl}/auth/reset-password`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001' },
      body: JSON.stringify({ token: resetToken, password: newPassword }),
    });
    const resetBody = await resetResponse.text();
    assert.equal(resetResponse.status, 200, resetBody);
    assert.deepEqual(JSON.parse(resetBody), { status: 'password_changed' });
    const usedReset = await fetch(`${baseUrl}/auth/password-reset/status?token=${encodeURIComponent(resetToken)}`);
    assert.deepEqual(await usedReset.json(), { valid: false });
    const revokedSession = await fetch(`${baseUrl}/auth/me`, { headers: { cookie: secondCookie } });
    assert.equal(revokedSession.status, 401);

    const oldPasswordLogin = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001' },
      body: JSON.stringify({ email, password: 'CorrectHorseBattery1!' }),
    });
    assert.equal(oldPasswordLogin.status, 401);
    const newPasswordLogin = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001' },
      body: JSON.stringify({ email, password: newPassword }),
    });
    assert.equal(newPasswordLogin.status, 200);
    const newCookie = newPasswordLogin.headers.get('set-cookie');
    assert.ok(newCookie);
    await fetch(`${baseUrl}/auth/logout`, { method: 'POST', headers: { origin: 'http://localhost:3001', cookie: newCookie } });

    for (let attempt = 0; attempt < 5; attempt += 1) {
      const badLogin = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:3001' },
        body: JSON.stringify({ email, password: 'WrongPasswordForTest!' }),
      });
      assert.equal(badLogin.status, 401);
    }
    const limitedLogin = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001' },
      body: JSON.stringify({ email, password: 'WrongPasswordForTest!' }),
    });
    assert.equal(limitedLogin.status, 429);

    const auditedFailures = await prisma.auditLog.count({
      where: { action: 'AUTH_LOGIN_FAILED', actorId: (await prisma.user.findUniqueOrThrow({ where: { email } })).id },
    });
    assert.equal(auditedFailures, 6);
    const limitedEvents = await prisma.auditLog.count({
      where: { action: 'AUTH_RATE_LIMITED', createdAt: { gte: testStartedAt } },
    });
    assert.ok(limitedEvents >= 1);
  } finally {
    const user = await prisma.user.findUnique({ where: { email }, include: { memberships: true } });
    if (user) {
      const customerIds = user.memberships.map((membership) => membership.customerId);
      await prisma.user.delete({ where: { id: user.id } });
      if (customerIds.length) await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
    }
    if (foreignCustomerId) await prisma.customer.deleteMany({ where: { id: foreignCustomerId } });
    await app.close();
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

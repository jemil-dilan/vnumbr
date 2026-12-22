import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { Controller, Get, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { hashPassword } from '../src/auth/auth.crypto.js';
import { totpCodeForTesting } from '../src/auth/mfa.crypto.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

@Controller('admin-mfa-test-probe')
class AdminProtectedProbeController {
  @Get('protected')
  read() {
    return { protected: true };
  }
}

@Module({ imports: [AppModule], controllers: [AdminProtectedProbeController] })
class AdminMfaTestModule {}

test('global administrators must enroll TOTP and use TOTP or one-time recovery codes for login', async () => {
  const email = `mfa-${randomUUID()}@example.test`;
  const previousKey = process.env.MFA_ENCRYPTION_KEY;
  const previousOrigin = process.env.WEB_ORIGIN;
  process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  process.env.WEB_ORIGIN = 'http://localhost:3001';
  const password = 'AdminTestPassword2026!';
  const passwordHash = await hashPassword(password);
  const app = await NestFactory.create(AdminMfaTestModule, { logger: false });
  app.setGlobalPrefix('api/v1');
  await app.listen(0, '127.0.0.1');
  const baseUrl = `${await app.getUrl()}/api/v1`;
  const prisma = app.get(PrismaService);
  let userId: string | undefined;

  try {
    const role = await prisma.role.upsert({
      where: { name: 'SUPER_ADMIN' },
      update: {},
      create: { name: 'SUPER_ADMIN' },
    });
    const user = await prisma.user.create({
      data: {
        email,
        name: 'MFA Integration Test',
        passwordHash,
        status: 'ACTIVE',
        emailVerifiedAt: new Date(),
      },
    });
    userId = user.id;
    await prisma.globalRoleAssignment.create({ data: { userId: user.id, roleId: role.id } });

    const login = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001' },
      body: JSON.stringify({ email, password }),
    });
    const loginText = await login.text();
    assert.equal(login.status, 200, loginText);
    const loginBody = JSON.parse(loginText) as { status: string };
    assert.equal(loginBody.status, 'mfa_setup_required');
    const enrollmentCookie = login.headers.get('set-cookie');
    assert.ok(enrollmentCookie);
    assert.match(enrollmentCookie, /Max-Age=\d+/);

    const blockedBeforeEnrollment = await fetch(`${baseUrl}/admin-mfa-test-probe/protected`, {
      headers: { cookie: enrollmentCookie },
    });
    assert.equal(blockedBeforeEnrollment.status, 401);

    const begin = await fetch(`${baseUrl}/auth/admin-mfa/setup`, {
      method: 'POST',
      headers: { origin: 'http://localhost:3001', cookie: enrollmentCookie },
    });
    assert.equal(begin.status, 200);
    const beginBody = await begin.json() as { secret: string; otpauthUri: string };
    assert.ok(beginBody.secret);
    assert.ok(beginBody.otpauthUri.startsWith('otpauth://totp/'));

    const setupCode = totpCodeForTesting(beginBody.secret);
    const confirm = await fetch(`${baseUrl}/auth/admin-mfa/confirm`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001', cookie: enrollmentCookie },
      body: JSON.stringify({ code: setupCode }),
    });
    const confirmBody = await confirm.json() as { status: string; recoveryCodes: string[] };
    assert.equal(confirm.status, 200);
    assert.equal(confirmBody.status, 'enabled');
    assert.equal(confirmBody.recoveryCodes.length, 10);

    const afterEnrollment = await fetch(`${baseUrl}/admin-mfa-test-probe/protected`, {
      headers: { cookie: enrollmentCookie },
    });
    assert.equal(afterEnrollment.status, 200);

    await fetch(`${baseUrl}/auth/logout`, {
      method: 'POST',
      headers: { origin: 'http://localhost:3001', cookie: enrollmentCookie },
    });
    // Password + TOTP still logs in directly: no step has been consumed yet,
    // so the anti-replay guard accepts the fresh code.
    const totpLogin = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001' },
      body: JSON.stringify({ email, password, mfaCode: totpCodeForTesting(beginBody.secret, Date.now() + 30_000) }),
    });
    assert.equal(totpLogin.status, 200);
    const totpCookie = totpLogin.headers.get('set-cookie');
    assert.ok(totpCookie);
    const totpProtected = await fetch(`${baseUrl}/admin-mfa-test-probe/protected`, { headers: { cookie: totpCookie } });
    assert.equal(totpProtected.status, 200);
    await fetch(`${baseUrl}/auth/logout`, { method: 'POST', headers: { origin: 'http://localhost:3001', cookie: totpCookie } });

    // Password-only login for an enrolled administrator opens a short challenge
    // session that opens nothing until the second factor is verified.
    const missingSecondFactor = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001' },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(missingSecondFactor.status, 200);
    const challengeBody = await missingSecondFactor.json() as { status: string };
    assert.equal(challengeBody.status, 'mfa_required');
    const challengeCookie = missingSecondFactor.headers.get('set-cookie');
    assert.ok(challengeCookie);
    // The pending session identifies the administrator but opens nothing else.
    const blockedChallenge = await fetch(`${baseUrl}/admin-mfa-test-probe/protected`, { headers: { cookie: challengeCookie } });
    assert.equal(blockedChallenge.status, 401);

    const badChallengeCode = await fetch(`${baseUrl}/auth/admin-mfa/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001', cookie: challengeCookie },
      body: JSON.stringify({ code: '000000' }),
    });
    assert.equal(badChallengeCode.status, 401);

    // The TOTP step was consumed by the direct login above and cannot repeat
    // within one period, so the challenge verifies with a recovery code.
    const challenge = await fetch(`${baseUrl}/auth/admin-mfa/verify`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001', cookie: challengeCookie },
      body: JSON.stringify({ code: confirmBody.recoveryCodes[0] }),
    });
    const challengeText = await challenge.text();
    assert.equal(challenge.status, 200, challengeText);
    const challengeVerifiedBody = JSON.parse(challengeText) as { status: string };
    assert.equal(challengeVerifiedBody.status, 'authenticated');
    const challengeCookie2 = challenge.headers.get('set-cookie');
    assert.ok(challengeCookie2);
    const challengeProtected = await fetch(`${baseUrl}/admin-mfa-test-probe/protected`, { headers: { cookie: challengeCookie2 } });
    assert.equal(challengeProtected.status, 200);
    // The pending cookie is revoked by the successful challenge.
    const revokedPending = await fetch(`${baseUrl}/admin-mfa-test-probe/protected`, { headers: { cookie: challengeCookie } });
    assert.equal(revokedPending.status, 401);
    await fetch(`${baseUrl}/auth/logout`, { method: 'POST', headers: { origin: 'http://localhost:3001', cookie: challengeCookie2 } });

    const recoveryCode = confirmBody.recoveryCodes[1];
    const recoveryLogin = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001' },
      body: JSON.stringify({ email, password, mfaCode: recoveryCode }),
    });
    assert.equal(recoveryLogin.status, 200);
    const recoveryCookie = recoveryLogin.headers.get('set-cookie');
    assert.ok(recoveryCookie);
    await fetch(`${baseUrl}/auth/logout`, { method: 'POST', headers: { origin: 'http://localhost:3001', cookie: recoveryCookie } });

    const reusedRecoveryCode = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3001' },
      body: JSON.stringify({ email, password, mfaCode: recoveryCode }),
    });
    assert.equal(reusedRecoveryCode.status, 401);
  } finally {
    if (userId) await prisma.user.deleteMany({ where: { id: userId } });
    await app.close();
    if (previousKey === undefined) delete process.env.MFA_ENCRYPTION_KEY;
    else process.env.MFA_ENCRYPTION_KEY = previousKey;
    if (previousOrigin === undefined) delete process.env.WEB_ORIGIN;
    else process.env.WEB_ORIGIN = previousOrigin;
  }
});

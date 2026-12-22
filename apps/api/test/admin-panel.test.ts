import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { NestFactory } from '@nestjs/core';
import { createOpaqueToken, hashToken } from '../src/auth/auth.crypto.js';
import { AppModule } from '../src/app.module.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

test('admin dashboard, customer search, audited status controls, and support read-only permissions', async () => {
  const oldOrigin = process.env.WEB_ORIGIN;
  process.env.WEB_ORIGIN = 'http://localhost:3001';
  const app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix('api/v1');
  await app.listen(0, '127.0.0.1');
  const baseUrl = `${await app.getUrl()}/api/v1`;
  const prisma = app.get(PrismaService);
  const suffix = randomUUID();
  const customerName = `Admin test customer ${suffix}`;
  let customerId: string | undefined;
  const createdUserIds: string[] = [];
  const createdSessionIds: string[] = [];

  async function createAdminSession(roleName: 'ADMIN' | 'SUPPORT' | 'SUPER_ADMIN') {
    const role = await prisma.role.upsert({ where: { name: roleName }, update: {}, create: { name: roleName } });
    const user = await prisma.user.create({ data: {
      email: `${roleName.toLowerCase()}-${suffix}@example.test`,
      name: `${roleName} test user`,
      passwordHash: 'unused-test-hash',
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
    } });
    createdUserIds.push(user.id);
    await prisma.globalRoleAssignment.create({ data: { userId: user.id, roleId: role.id } });
    const rawToken = createOpaqueToken();
    const session = await prisma.session.create({ data: {
      userId: user.id,
      tokenHash: hashToken(rawToken),
      expiresAt: new Date(Date.now() + 60_000),
      adminMfaVerifiedAt: new Date(),
    } });
    createdSessionIds.push(session.id);
    return `vnumber_session=${rawToken}`;
  }

  try {
    const customer = await prisma.customer.create({ data: { name: customerName, billingEmail: `customer-${suffix}@example.test` } });
    customerId = customer.id;
    const customerRole = await prisma.role.upsert({ where: { name: 'CUSTOMER' }, update: {}, create: { name: 'CUSTOMER' } });
    const member = await prisma.user.create({ data: {
      email: `member-${suffix}@example.test`, name: 'Customer member', passwordHash: 'unused-test-hash', status: 'ACTIVE', emailVerifiedAt: new Date(),
    } });
    createdUserIds.push(member.id);
    await prisma.membership.create({ data: { userId: member.id, customerId: customer.id, roleId: customerRole.id } });
    const memberSession = await prisma.session.create({ data: {
      userId: member.id, tokenHash: hashToken(createOpaqueToken()), expiresAt: new Date(Date.now() + 60_000),
    } });
    createdSessionIds.push(memberSession.id);

    const superRole = await prisma.role.upsert({ where: { name: 'SUPER_ADMIN' }, update: {}, create: { name: 'SUPER_ADMIN' } });
    const superAdmin = await prisma.user.create({ data: {
      email: `protected-super-${suffix}@example.test`, name: 'Protected super admin', passwordHash: 'unused-test-hash', status: 'ACTIVE', emailVerifiedAt: new Date(),
    } });
    createdUserIds.push(superAdmin.id);
    await prisma.globalRoleAssignment.create({ data: { userId: superAdmin.id, roleId: superRole.id } });

    const adminCookie = await createAdminSession('ADMIN');
    const supportCookie = await createAdminSession('SUPPORT');
    const superAdminCookie = await createAdminSession('SUPER_ADMIN');

    const countryRules = await fetch(`${baseUrl}/admin/countries`, { headers: { cookie: adminCookie } });
    const countryRulesBody = await countryRules.json() as Array<{ countryCode: string; countryName: string; rule: unknown }>;
    assert.equal(countryRules.status, 200);
    const countryCodes = countryRulesBody.map((item) => item.countryCode);
    assert.equal(countryCodes.length, 249, 'every ISO-3166-1 country must be configurable');
    for (const code of ['BE', 'DE', 'FR', 'US', 'GB', 'CI']) {
      assert.ok(countryCodes.includes(code), `${code} must be listed`);
    }
    assert.ok(countryRulesBody.find((item) => item.countryCode === 'US')?.countryName);

    const providers = await fetch(`${baseUrl}/admin/providers`, { headers: { cookie: supportCookie } });
    assert.equal(providers.status, 404);

    const regularAdminCannotApproveMarket = await fetch(`${baseUrl}/admin/countries/FR`, {
      method: 'PATCH', headers: { cookie: adminCookie, origin: 'http://localhost:3001', 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(regularAdminCannotApproveMarket.status, 403);

    const incompleteMarketCannotBeEnabled = await fetch(`${baseUrl}/admin/countries/FR`, {
      method: 'PATCH', headers: { cookie: superAdminCookie, origin: 'http://localhost:3001', 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    assert.equal(incompleteMarketCannotBeEnabled.status, 409);

    const dashboard = await fetch(`${baseUrl}/admin/dashboard`, { headers: { cookie: adminCookie } });
    const dashboardBody = await dashboard.json() as { counts: { customers: number }; successfulPaymentsByCurrency: unknown[] };
    assert.equal(dashboard.status, 200);
    assert.ok(dashboardBody.counts.customers >= 1);
    assert.ok(Array.isArray(dashboardBody.successfulPaymentsByCurrency));

    // Dashboard aggregates: seed one PAID order, one FAILED rental provisioning, one OPEN ticket.
    await prisma.order.create({ data: {
      orderNumber: `VN-ADM-${randomUUID().slice(0, 8).toUpperCase()}`,
      customerId: customer.id,
      kind: 'INSTANT',
      status: 'PAID',
      currency: 'EUR',
      subtotal: '1.00',
      tax: '0.00',
      total: '1.20',
      idempotencyKey: `admin-dash-paid-${randomUUID()}`,
    } });

    const provider = await prisma.provider.create({ data: { name: `DIDWW-${randomUUID()}`, enabled: true } });
    const providerNumber = await prisma.providerNumber.create({
      data: {
        providerId: provider.id,
        providerNumberId: `avail-${randomUUID()}`,
        providerSkuId: `sku-${randomUUID()}`,
        phoneE164: `+3369${String(Math.floor(Math.random() * 10_000_000)).padStart(7, '0')}`,
        countryCode: 'FR',
        providerType: 'MOBILE',
        capabilities: { sms_in: true, voice_in: false },
        availability: 'UNAVAILABLE',
        monthlyCost: '4.50',
        setupCost: '1.00',
        currency: 'EUR',
        registrationRequired: false,
        lastSyncedAt: new Date(),
      },
    });
    const phoneNumber = await prisma.phoneNumber.create({
      data: {
        providerNumberId: providerNumber.id,
        phoneE164: providerNumber.phoneE164,
        countryCode: 'FR',
        type: 'MOBILE',
        capabilities: { sms_in: true, voice_in: false },
        status: 'RELEASED',
      },
    });
    const assignment = await prisma.numberAssignment.create({
      data: { customerId: customer.id, phoneNumberId: phoneNumber.id, status: 'RELEASED', assignedAt: new Date() },
    });
    const failedRentalOrder = await prisma.order.create({ data: {
      orderNumber: `VN-ADM-${randomUUID().slice(0, 8).toUpperCase()}`,
      customerId: customer.id,
      kind: 'RENTAL',
      status: 'FAILED',
      currency: 'EUR',
      subtotal: '5.00',
      tax: '0.00',
      total: '6.00',
      idempotencyKey: `admin-dash-rental-${randomUUID()}`,
    } });
    await prisma.rentalSubscription.create({ data: {
      customerId: customer.id,
      assignmentId: assignment.id,
      orderId: failedRentalOrder.id,
      status: 'FAILED',
      price: '5.00',
      currency: 'EUR',
      termMonths: 1,
      failureCode: 'MOCK_FAIL',
    } });
    await prisma.supportTicket.create({ data: {
      customerId: customer.id,
      reference: `T-${randomUUID().replace(/-/g, '').slice(0, 10)}`,
      subject: 'Vérification tableau de bord admin',
      status: 'OPEN',
    } });

    const dashboardWithAggregates = await fetch(`${baseUrl}/admin/dashboard`, { headers: { cookie: adminCookie } });
    const aggregates = await dashboardWithAggregates.json() as {
      ordersByStatus: Record<string, number>;
      failedProvisioning: number;
      openTickets: number;
    };
    assert.equal(dashboardWithAggregates.status, 200);
    assert.ok((aggregates.ordersByStatus.PAID ?? 0) >= 1);
    assert.ok((aggregates.ordersByStatus.FAILED ?? 0) >= 1);
    assert.ok(aggregates.failedProvisioning >= 1);
    assert.ok(aggregates.openTickets >= 1);

    const search = await fetch(`${baseUrl}/admin/customers?search=${encodeURIComponent(suffix)}`, { headers: { cookie: supportCookie } });
    const searchBody = await search.json() as { items: Array<Record<string, unknown>>; total: number };
    assert.equal(search.status, 200);
    assert.equal(searchBody.total, 1);
    assert.equal(searchBody.items[0].name, customerName);
    assert.equal(JSON.stringify(searchBody).includes('bodyCiphertext'), false);

    const forbiddenMutation = await fetch(`${baseUrl}/admin/customers/${customer.id}/status`, {
      method: 'PATCH',
      headers: { cookie: supportCookie, origin: 'http://localhost:3001', 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'SUSPENDED' }),
    });
    assert.equal(forbiddenMutation.status, 403);

    const invalidTarget = await fetch(`${baseUrl}/admin/customers/not-a-uuid/status`, {
      method: 'PATCH',
      headers: { cookie: adminCookie, origin: 'http://localhost:3001', 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'SUSPENDED' }),
    });
    assert.equal(invalidTarget.status, 400);

    const memberSuspension = await fetch(`${baseUrl}/admin/users/${member.id}/status`, {
      method: 'PATCH',
      headers: { cookie: adminCookie, origin: 'http://localhost:3001', 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'SUSPENDED' }),
    });
    assert.equal(memberSuspension.status, 200);
    assert.equal((await memberSuspension.json() as { status: string }).status, 'SUSPENDED');
    assert.ok((await prisma.session.findUniqueOrThrow({ where: { id: memberSession.id } })).revokedAt);

    const protectedSuperAdmin = await fetch(`${baseUrl}/admin/users/${superAdmin.id}/status`, {
      method: 'PATCH',
      headers: { cookie: adminCookie, origin: 'http://localhost:3001', 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'SUSPENDED' }),
    });
    assert.equal(protectedSuperAdmin.status, 403);

    const suspended = await fetch(`${baseUrl}/admin/customers/${customer.id}/status`, {
      method: 'PATCH',
      headers: { cookie: adminCookie, origin: 'http://localhost:3001', 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'SUSPENDED' }),
    });
    assert.equal(suspended.status, 200);
    assert.equal((await suspended.json() as { status: string }).status, 'SUSPENDED');

    const reactivated = await fetch(`${baseUrl}/admin/customers/${customer.id}/status`, {
      method: 'PATCH',
      headers: { cookie: adminCookie, origin: 'http://localhost:3001', 'content-type': 'application/json' },
      body: JSON.stringify({ status: 'ACTIVE' }),
    });
    assert.equal(reactivated.status, 200);
    assert.equal((await reactivated.json() as { status: string }).status, 'ACTIVE');

    const audit = await prisma.auditLog.findMany({ where: { customerId: customer.id }, orderBy: { createdAt: 'asc' } });
    assert.deepEqual(audit.map((event) => event.action), ['ADMIN_CUSTOMER_SUSPENDED', 'ADMIN_CUSTOMER_REACTIVATED']);
    assert.ok(audit.every((event) => event.actorId !== null));
    const userAudit = await prisma.auditLog.findMany({ where: { targetType: 'USER', targetId: member.id } });
    assert.deepEqual(userAudit.map((event) => event.action), ['ADMIN_USER_SUSPENDED']);
  } finally {
    if (createdUserIds.length) await prisma.auditLog.deleteMany({ where: { actorId: { in: createdUserIds } } });
    if (customerId) {
      await prisma.supportTicket.deleteMany({ where: { customerId } });
      await prisma.rentalSubscription.deleteMany({ where: { customerId } });
      await prisma.order.deleteMany({ where: { customerId } });
      const assignments = await prisma.numberAssignment.findMany({
        where: { customerId },
        select: { phoneNumber: { select: { id: true, providerNumber: { select: { id: true, providerId: true } } } } },
      });
      await prisma.numberAssignment.deleteMany({ where: { customerId } });
      await prisma.phoneNumber.deleteMany({ where: { id: { in: assignments.map((a) => a.phoneNumber.id) } } });
      await prisma.providerNumber.deleteMany({ where: { id: { in: assignments.map((a) => a.phoneNumber.providerNumber.id) } } });
      await prisma.provider.deleteMany({ where: { id: { in: assignments.map((a) => a.phoneNumber.providerNumber.providerId) } } });
      await prisma.auditLog.deleteMany({ where: { customerId } }).catch(() => undefined);
      await prisma.customer.deleteMany({ where: { id: customerId } });
    }
    if (createdSessionIds.length) await prisma.session.deleteMany({ where: { id: { in: createdSessionIds } } });
    if (createdUserIds.length) await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    await app.close();
    if (oldOrigin === undefined) delete process.env.WEB_ORIGIN;
    else process.env.WEB_ORIGIN = oldOrigin;
  }
});

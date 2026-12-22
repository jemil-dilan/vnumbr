import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { Controller, Get, NotFoundException, Post, Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { createOpaqueToken, hashToken } from '../src/auth/auth.crypto.js';
import { AppModule } from '../src/app.module.js';
import { TenantContext } from '../src/common/tenant.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

@Controller('tenant-probe')
class TenantProbeController {
  @Get('read')
  read() {
    return { ok: true };
  }

  /** Deliberately has no OriginGuard: the global mutation guard must protect it. */
  @Post('mutate')
  mutate() {
    return { ok: true };
  }
}

@Module({ imports: [AppModule], controllers: [TenantProbeController] })
class TenantIsolationModule {}

const ORIGIN = 'http://localhost:3001';

test('tenant context always derives the scope from the session', () => {
  const tenant = new TenantContext('tenant-a');
  assert.deepEqual(tenant.filter, { customerId: 'tenant-a' });
  assert.equal(tenant.assertOwned({ customerId: 'tenant-a' }).customerId, 'tenant-a');
  assert.throws(
    () => tenant.assertOwned({ customerId: 'tenant-b' }),
    (error: unknown) => error instanceof NotFoundException,
  );
  assert.throws(
    () => tenant.assertOwned(null),
    (error: unknown) => error instanceof NotFoundException,
  );
});

test('customer endpoints stay inside the session tenant and ignore client customer ids', async () => {
  const previousOrigin = process.env.WEB_ORIGIN;
  process.env.WEB_ORIGIN = ORIGIN;
  const app = await NestFactory.create(TenantIsolationModule, { logger: false });
  app.setGlobalPrefix('api/v1');
  await app.listen(0, '127.0.0.1');
  const baseUrl = `${await app.getUrl()}/api/v1`;
  const prisma = app.get(PrismaService);
  const suffix = randomUUID();
  const customerIds: string[] = [];
  const userIds: string[] = [];

  const customerA = await prisma.customer.create({ data: { name: `Tenant A ${suffix}`, billingEmail: `a-${suffix}@example.test` } });
  const customerB = await prisma.customer.create({ data: { name: `Tenant B ${suffix}`, billingEmail: `b-${suffix}@example.test` } });
  customerIds.push(customerA.id, customerB.id);

  async function createUser(label: string) {
    const user = await prisma.user.create({
      data: {
        email: `tenant-${label}-${suffix}@example.test`,
        name: `Tenant user ${label}`,
        passwordHash: 'unused-test-hash',
        status: 'ACTIVE',
        emailVerifiedAt: new Date(),
      },
    });
    userIds.push(user.id);
    return user;
  }

  async function createSession(userId: string, activeCustomerId: string | null, options: { expiresAt?: Date; revokedAt?: Date } = {}) {
    const token = createOpaqueToken();
    await prisma.session.create({
      data: {
        userId,
        activeCustomerId,
        tokenHash: hashToken(token),
        expiresAt: options.expiresAt ?? new Date(Date.now() + 60_000),
        revokedAt: options.revokedAt,
      },
    });
    return `vnumber_session=${token}`;
  }

  try {
    const role = await prisma.role.upsert({ where: { name: 'CUSTOMER' }, update: {}, create: { name: 'CUSTOMER' } });
    const userA = await createUser('a');
    const userB = await createUser('b');
    await prisma.membership.createMany({
      data: [
        { userId: userA.id, customerId: customerA.id, roleId: role.id },
        { userId: userB.id, customerId: customerB.id, roleId: role.id },
      ],
    });

    await prisma.notification.createMany({
      data: [
        { customerId: customerA.id, kind: 'TEST', title: 'A unread', body: 'private A' },
        { customerId: customerA.id, kind: 'TEST', title: 'A read', body: 'private A', readAt: new Date() },
        { customerId: customerB.id, kind: 'TEST', title: 'B unread 1', body: 'private B' },
        { customerId: customerB.id, kind: 'TEST', title: 'B unread 2', body: 'private B' },
      ],
    });
    await prisma.payment.createMany({
      data: [
        {
          customerId: customerA.id, provider: 'mock-payment', idempotencyKey: `tenant-a-${suffix}`,
          amount: '10.00', currency: 'EUR', method: 'MOCK', status: 'SUCCEEDED',
        },
        {
          customerId: customerB.id, provider: 'mock-payment', idempotencyKey: `tenant-b-${suffix}`,
          amount: '99.00', currency: 'EUR', method: 'MOCK', status: 'SUCCEEDED',
        },
      ],
    });

    const cookieA = await createSession(userA.id, customerA.id);
    const cookieB = await createSession(userB.id, customerB.id);
    const cookieNoSelection = await createSession(userA.id, null);
    const expiredCookie = await createSession(userA.id, customerA.id, { expiresAt: new Date(Date.now() - 60_000) });
    const revokedCookie = await createSession(userA.id, customerA.id, { revokedAt: new Date() });
    const forgedCookie = await createSession(userA.id, customerB.id);

    const dashboardA = await fetch(`${baseUrl}/customer/dashboard`, { headers: { cookie: cookieA } });
    assert.equal(dashboardA.status, 200);
    const bodyA = await dashboardA.json() as {
      customer: { id: string };
      counts: { activeNumbers: number; unreadNotifications: number };
      recentTransactions: Array<{ amount: string; currency: string }>;
    };
    assert.equal(bodyA.customer.id, customerA.id);
    assert.equal(bodyA.counts.unreadNotifications, 1);
    assert.equal(bodyA.counts.activeNumbers, 0);
    assert.deepEqual(bodyA.recentTransactions.map((item) => [item.amount, item.currency]), [['10.00', 'EUR']]);

    const queryOverride = await fetch(`${baseUrl}/customer/dashboard?customerId=${customerB.id}`, { headers: { cookie: cookieA } });
    assert.equal(queryOverride.status, 200);
    assert.equal((await queryOverride.json() as { customer: { id: string } }).customer.id, customerA.id);

    // M6-01: the account summary is tenant-scoped even when the query tries to override it.
    const summaryA = await fetch(`${baseUrl}/account/summary`, { headers: { cookie: cookieA } });
    assert.equal(summaryA.status, 200);
    const summaryBodyA = await summaryA.json() as {
      customer: { id: string };
      wallets: Array<{ currency: string; available: string }>;
      counts: { unreadNotifications: number; activeRentals: number };
      notifications: Array<{ title: string }>;
      recentOrders: Array<{ id: string }>;
    };
    assert.equal(summaryBodyA.customer.id, customerA.id);
    assert.equal(summaryBodyA.counts.unreadNotifications, 1);
    assert.equal(summaryBodyA.counts.activeRentals, 0);
    assert.ok(summaryBodyA.wallets.every((wallet) => wallet.available === '0.00'));
    assert.ok(summaryBodyA.notifications.every((notification) => notification.title.startsWith('A ')));
    assert.deepEqual(summaryBodyA.recentOrders, []);

    const summaryOverride = await fetch(`${baseUrl}/account/summary?customerId=${customerB.id}`, { headers: { cookie: cookieA } });
    assert.equal(summaryOverride.status, 200);
    assert.equal((await summaryOverride.json() as { customer: { id: string } }).customer.id, customerA.id);

    const summaryB = await fetch(`${baseUrl}/account/summary`, { headers: { cookie: cookieB } });
    const summaryBodyB = await summaryB.json() as {
      customer: { id: string };
      counts: { unreadNotifications: number };
      notifications: Array<{ title: string }>;
    };
    assert.equal(summaryBodyB.customer.id, customerB.id);
    assert.equal(summaryBodyB.counts.unreadNotifications, 2);
    assert.ok(summaryBodyB.notifications.every((notification) => notification.title.startsWith('B ')));

    const summaryNoSelection = await fetch(`${baseUrl}/account/summary`, { headers: { cookie: cookieNoSelection } });
    assert.equal(summaryNoSelection.status, 403);

    const dashboardB = await fetch(`${baseUrl}/customer/dashboard`, { headers: { cookie: cookieB } });
    assert.equal(dashboardB.status, 200);
    const bodyB = await dashboardB.json() as {
      customer: { id: string };
      counts: { unreadNotifications: number };
      recentTransactions: Array<{ amount: string }>;
    };
    assert.equal(bodyB.customer.id, customerB.id);
    assert.equal(bodyB.counts.unreadNotifications, 2);
    assert.deepEqual(bodyB.recentTransactions.map((item) => item.amount), ['99.00']);

    const crossTenantSelection = await fetch(`${baseUrl}/auth/select-customer`, {
      method: 'POST',
      headers: { cookie: cookieA, origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ customerId: customerB.id }),
    });
    assert.equal(crossTenantSelection.status, 404);

    const unchangedScope = await fetch(`${baseUrl}/customer/dashboard`, { headers: { cookie: cookieA } });
    assert.equal((await unchangedScope.json() as { customer: { id: string } }).customer.id, customerA.id);

    const noSelection = await fetch(`${baseUrl}/customer/dashboard`, { headers: { cookie: cookieNoSelection } });
    assert.equal(noSelection.status, 403);

    const expired = await fetch(`${baseUrl}/customer/dashboard`, { headers: { cookie: expiredCookie } });
    assert.equal(expired.status, 401);
    const revoked = await fetch(`${baseUrl}/customer/dashboard`, { headers: { cookie: revokedCookie } });
    assert.equal(revoked.status, 401);
    const forged = await fetch(`${baseUrl}/customer/dashboard`, { headers: { cookie: forgedCookie } });
    assert.equal(forged.status, 401);

    const mutationWithoutOrigin = await fetch(`${baseUrl}/tenant-probe/mutate`, {
      method: 'POST',
      headers: { cookie: cookieA },
    });
    assert.equal(mutationWithoutOrigin.status, 403);
    const mutationWithOrigin = await fetch(`${baseUrl}/tenant-probe/mutate`, {
      method: 'POST',
      headers: { cookie: cookieA, origin: ORIGIN },
    });
    assert.equal(mutationWithOrigin.status, 201);
    const readWithoutOrigin = await fetch(`${baseUrl}/tenant-probe/read`, { headers: { cookie: cookieA } });
    assert.equal(readWithoutOrigin.status, 200);

    const selectionWithoutOrigin = await fetch(`${baseUrl}/auth/select-customer`, {
      method: 'POST',
      headers: { cookie: cookieA, 'content-type': 'application/json' },
      body: JSON.stringify({ customerId: customerA.id }),
    });
    assert.equal(selectionWithoutOrigin.status, 403);

    const selection = await fetch(`${baseUrl}/auth/select-customer`, {
      method: 'POST',
      headers: { cookie: cookieNoSelection, origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify({ customerId: customerA.id }),
    });
    assert.equal(selection.status, 200);
    const afterSelection = await fetch(`${baseUrl}/customer/dashboard`, { headers: { cookie: cookieNoSelection } });
    assert.equal(afterSelection.status, 200);
    assert.equal((await afterSelection.json() as { customer: { id: string } }).customer.id, customerA.id);
  } finally {
    await prisma.auditLog.deleteMany({ where: { actorId: { in: userIds } } });
    await prisma.payment.deleteMany({ where: { customerId: { in: customerIds } } });
    await prisma.notification.deleteMany({ where: { customerId: { in: customerIds } } });
    await prisma.session.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.membership.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.customer.deleteMany({ where: { id: { in: customerIds } } });
    await app.close();
    if (previousOrigin === undefined) delete process.env.WEB_ORIGIN;
    else process.env.WEB_ORIGIN = previousOrigin;
  }
});

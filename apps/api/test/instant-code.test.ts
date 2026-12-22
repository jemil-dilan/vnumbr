import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import '../src/config/env.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { CODE_RETENTION_MS, CODE_REVEAL_LIMIT, InstantCodeService } from '../src/fulfillment/instant-code.service.js';
import { encryptOtpCode } from '../src/fulfillment/otp.crypto.js';
import type { AuthContext } from '../src/auth/auth.types.js';

// Test-only key (32 bytes, Base64). Never a production secret.
process.env.OTP_ENCRYPTION_KEY = Buffer.alloc(32, 9).toString('base64');

const prisma = new PrismaService();
after(async () => { await prisma.$disconnect(); });

const service = new InstantCodeService(prisma);

/** Captures stdout/stderr for one operation and rejects if the plaintext code appears. */
async function withoutLoggingCode<T>(code: string, run: () => Promise<T>): Promise<T> {
  const chunks: string[] = [];
  const stdout = process.stdout.write.bind(process.stdout);
  const stderr = process.stderr.write.bind(process.stderr);
  const capture = (original: typeof process.stdout.write): typeof process.stdout.write => (
    function write(chunk: string | Uint8Array, encodingOrCallback?: BufferEncoding | ((error?: Error | null) => void), callback?: (error?: Error | null) => void) {
      chunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      if (typeof encodingOrCallback === 'function') return original(chunk, encodingOrCallback);
      return original(chunk, encodingOrCallback, callback);
    }
  );
  process.stdout.write = capture(stdout);
  process.stderr.write = capture(stderr);
  try {
    return await run();
  } finally {
    process.stdout.write = stdout;
    process.stderr.write = stderr;
    assert.equal(chunks.join('\n').includes(code), false, 'logs must never contain the OTP');
  }
}

type Fixture = { customerId: string; userId: string; orderId: string; instantOrderId: string; code: string };

function auth(customerId: string, userId: string): AuthContext {
  return { userId, sessionId: randomUUID(), customerId, roles: [], globalRoles: [], transport: 'cookie' };
}

async function createOrderWithCode(receivedAt: Date, code = '483920'): Promise<Fixture> {
  const customer = await prisma.customer.create({ data: { name: `Code ${randomUUID()}` } });
  const user = await prisma.user.create({
    data: {
      email: `code-${randomUUID()}@example.test`,
      passwordHash: 'not-a-real-hash',
      name: 'Code Owner',
      status: 'ACTIVE',
    },
  });
  const order = await prisma.order.create({
    data: {
      orderNumber: `VN-CODE-${randomUUID().slice(0, 8).toUpperCase()}`,
      customerId: customer.id,
      kind: 'INSTANT',
      status: 'FULFILLED',
      currency: 'EUR',
      subtotal: '1.00',
      tax: '0.00',
      total: '1.00',
      provider: 'PVACODES',
      idempotencyKey: `code-${randomUUID()}`,
      paidAt: receivedAt,
      fulfilledAt: receivedAt,
    },
  });
  const instant = await prisma.instantOrder.create({
    data: {
      orderId: order.id,
      customerId: customer.id,
      countryCode: 'FR',
      countryName: 'France',
      appName: 'WhatsApp',
      status: 'CODE_RECEIVED',
      phoneE164: '+33612345678',
      providerOrderId: `provider-${randomUUID()}`,
      codeCiphertext: encryptOtpCode(code),
      codeReceivedAt: receivedAt,
      timeoutAt: new Date(receivedAt.getTime() + 20 * 60_000),
    },
  });
  return { customerId: customer.id, userId: user.id, orderId: order.id, instantOrderId: instant.id, code };
}

async function cleanup(fixture: Fixture) {
  await prisma.auditLog.deleteMany({ where: { OR: [{ customerId: fixture.customerId }, { targetId: fixture.orderId }] } });
  await prisma.orderEvent.deleteMany({ where: { orderId: fixture.orderId } });
  await prisma.order.deleteMany({ where: { id: fixture.orderId } });
  await prisma.customer.deleteMany({ where: { id: fixture.customerId } });
  await prisma.user.deleteMany({ where: { id: fixture.userId } });
}

test('the owner can reveal the code once and the audit row never holds it', async () => {
  const fixture = await createOrderWithCode(new Date(Date.now() - 60_000));
  try {
    const status = await withoutLoggingCode(fixture.code, () => service.status(auth(fixture.customerId, fixture.userId), fixture.orderId));
    assert.equal(status.state, 'available');
    assert.equal(status.phoneE164, '+33612345678');
    assert.equal(JSON.stringify(status).includes(fixture.code), false);

    const revealed = await withoutLoggingCode(fixture.code, () => service.reveal(auth(fixture.customerId, fixture.userId), fixture.orderId));
    assert.equal(revealed.code, fixture.code);
    assert.equal(revealed.phoneE164, '+33612345678');
    assert.ok(new Date(revealed.expiresAt).getTime() > Date.now());

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { customerId: fixture.customerId, action: 'ORDER_CODE_REVEALED', targetId: fixture.orderId },
    });
    assert.ok(!JSON.stringify(audit.metadata).includes(fixture.code), 'the audit metadata must never contain the code');
    assert.ok(!JSON.stringify(audit).includes(fixture.code), 'the audit row must never contain the code');
  } finally {
    await cleanup(fixture);
  }
});

test('another tenant cannot see the code and gets a 404', async () => {
  const fixture = await createOrderWithCode(new Date(Date.now() - 60_000));
  const other = await prisma.customer.create({ data: { name: `Other ${randomUUID()}` } });
  try {
    await assert.rejects(
      () => service.reveal(auth(other.id, fixture.userId), fixture.orderId),
      (error: { getStatus?: () => number }) => error.getStatus?.() === 404,
    );
    await assert.rejects(
      () => service.status(auth(other.id, fixture.userId), fixture.orderId),
      (error: { getStatus?: () => number }) => error.getStatus?.() === 404,
    );
    const reveals = await prisma.auditLog.count({ where: { action: 'ORDER_CODE_REVEALED', targetId: fixture.orderId } });
    assert.equal(reveals, 0);
  } finally {
    await prisma.auditLog.deleteMany({ where: { OR: [{ customerId: other.id }, { targetId: fixture.orderId }] } });
    await prisma.customer.deleteMany({ where: { id: other.id } });
    await cleanup(fixture);
  }
});

test('reveals are rate-limited per order', async () => {
  const fixture = await createOrderWithCode(new Date(Date.now() - 60_000));
  try {
    await prisma.auditLog.createMany({
      data: Array.from({ length: CODE_REVEAL_LIMIT }, () => ({
        customerId: fixture.customerId,
        actorId: fixture.userId,
        action: 'ORDER_CODE_REVEALED',
        targetType: 'ORDER',
        targetId: fixture.orderId,
        metadata: { orderNumber: 'rate-limit-test' },
      })),
    });

    await assert.rejects(
      () => service.reveal(auth(fixture.customerId, fixture.userId), fixture.orderId),
      (error: { getStatus?: () => number }) => error.getStatus?.() === 429,
    );
  } finally {
    await cleanup(fixture);
  }
});

test('an expired code is never returned and is purged from storage', async () => {
  const receivedAt = new Date(Date.now() - CODE_RETENTION_MS - 60_000);
  const fixture = await createOrderWithCode(receivedAt);
  try {
    const status = await service.status(auth(fixture.customerId, fixture.userId), fixture.orderId);
    assert.equal(status.state, 'expired');

    await assert.rejects(
      () => service.reveal(auth(fixture.customerId, fixture.userId), fixture.orderId),
      (error: { getStatus?: () => number }) => error.getStatus?.() === 410,
    );
    const reveals = await prisma.auditLog.count({ where: { action: 'ORDER_CODE_REVEALED', targetId: fixture.orderId } });
    assert.equal(reveals, 0, 'an expired code is not revealed or audited as a reveal');

    const result = await withoutLoggingCode(fixture.code, () => service.purgeExpiredCodes(new Date()));
    assert.ok(result.purged >= 1);
    const instant = await prisma.instantOrder.findUniqueOrThrow({ where: { id: fixture.instantOrderId } });
    assert.equal(instant.codeCiphertext, null, 'the expired ciphertext is deleted');
    const purged = await prisma.auditLog.count({ where: { action: 'ORDER_CODE_PURGED', targetId: fixture.orderId } });
    assert.equal(purged, 1);
  } finally {
    await cleanup(fixture);
  }
});

test('the retention job leaves a fresh code untouched', async () => {
  const fixture = await createOrderWithCode(new Date(Date.now() - 60_000));
  try {
    const result = await service.purgeExpiredCodes(new Date());
    assert.ok(result.purged >= 0);
    const instant = await prisma.instantOrder.findUniqueOrThrow({ where: { id: fixture.instantOrderId } });
    assert.notEqual(instant.codeCiphertext, null);
    assert.equal(await prisma.auditLog.count({ where: { action: 'ORDER_CODE_PURGED', targetId: fixture.orderId } }), 0);
  } finally {
    await cleanup(fixture);
  }
});

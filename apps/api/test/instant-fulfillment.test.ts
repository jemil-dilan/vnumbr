import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import '../src/config/env.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { InstantFulfillmentService } from '../src/fulfillment/instant-fulfillment.service.js';
import { WalletService } from '../src/wallet/wallet.service.js';
import { createMockFxService } from './helpers/mock-fx.js';
import { decryptOtpCode } from '../src/fulfillment/otp.crypto.js';
import type {
  InstantApp,
  InstantCancelResult,
  InstantCountry,
  InstantHistoryOrder,
  InstantNumber,
  InstantNumberPort,
  InstantNumberRequest,
  InstantSmsResult,
} from '../src/integrations/ports/instant-number.port.js';

// Test-only key (32 bytes, Base64). Never a production secret.
process.env.OTP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');

const prisma = new PrismaService();
after(async () => { await prisma.$disconnect(); });

type SmsStep = InstantSmsResult | Error;

class FakeInstantAdapter implements InstantNumberPort {
  readonly name = 'fake-pvacodes';
  createCalls = 0;
  smsCalls = 0;
  cancelCalls = 0;
  createError: (Error & { code?: string }) | null = null;
  cancelError: (Error & { code?: string }) | null = null;
  cancelCode: string | null = null;
  smsSteps: SmsStep[] = [];
  private readonly createdAt = new Date('2026-12-07T00:00:00.000Z');

  isConfigured(): boolean { return true; }
  async getCountries(): Promise<InstantCountry[]> { return []; }
  async getApps(): Promise<InstantApp[]> { return []; }
  async getPrice(): Promise<{ amount: string; currency: string }> { return { amount: '1.00', currency: 'EUR' }; }
  async getBalance(): Promise<{ amount: string; currency: string | null }> { return { amount: '100.00', currency: 'EUR' }; }
  clearCache(): void {}

  async requestNumber(_input: InstantNumberRequest): Promise<InstantNumber> {
    this.createCalls += 1;
    if (this.createError) throw this.createError;
    return {
      provider: this.name,
      providerOrderId: `fake-order-${this.createCalls}`,
      phoneE164: '+33612345678',
      countryCode: 'FR',
      appName: 'WhatsApp',
      price: '1.00',
      currency: 'EUR',
      expiresAt: this.createdAt,
    };
  }

  async getSms(): Promise<InstantSmsResult> {
    this.smsCalls += 1;
    const step = this.smsSteps.shift();
    if (!step) return { providerOrderId: 'fake-order-1', status: 'PENDING', code: null, receivedAt: null };
    if (step instanceof Error) throw step;
    return step;
  }

  async cancelNumber(providerOrderId: string): Promise<InstantCancelResult> {
    this.cancelCalls += 1;
    if (this.cancelError) throw this.cancelError;
    if (this.cancelCode) {
      return { providerOrderId, cancelled: false, code: this.cancelCode, receivedAt: new Date('2026-12-07T12:05:00.000Z') };
    }
    return { providerOrderId, cancelled: true, code: null, receivedAt: null };
  }

  async getHistory(): Promise<InstantHistoryOrder[]> { return []; }
}

async function createPaidInstantOrder(timeoutAt?: Date) {
  const customer = await prisma.customer.create({ data: { name: `Fulfillment ${randomUUID()}` } });
  const now = new Date('2026-12-07T12:00:00.000Z');
  const order = await prisma.order.create({
    data: {
      orderNumber: `VN-FUL-${randomUUID().slice(0, 8).toUpperCase()}`,
      customerId: customer.id,
      kind: 'INSTANT',
      status: 'PAID',
      currency: 'EUR',
      subtotal: '1.00',
      tax: '0.00',
      total: '1.00',
      provider: 'PVACODES',
      idempotencyKey: `fulfillment-${randomUUID()}`,
      paidAt: now,
    },
  });
  const instant = await prisma.instantOrder.create({
    data: {
      orderId: order.id,
      customerId: customer.id,
      countryCode: 'FR',
      countryName: 'France',
      appName: 'WhatsApp',
      status: 'PENDING',
      timeoutAt: timeoutAt ?? new Date(now.getTime() + 20 * 60_000),
    },
  });
  return { customerId: customer.id, orderId: order.id, instantOrderId: instant.id };
}

async function cleanup(fixture: { customerId: string; orderId: string }) {
  await prisma.auditLog.deleteMany({ where: { OR: [{ customerId: fixture.customerId }, { targetId: fixture.orderId }] } });
  await prisma.order.deleteMany({ where: { customerId: fixture.customerId } });
  await prisma.walletLedger.deleteMany({ where: { wallet: { customerId: fixture.customerId } } });
  await prisma.wallet.deleteMany({ where: { customerId: fixture.customerId } });
  await prisma.customer.deleteMany({ where: { id: fixture.customerId } });
}

function service(adapter: FakeInstantAdapter, clock: () => Date) {
  return new InstantFulfillmentService(prisma, new WalletService(prisma, createMockFxService()), adapter, clock);
}

async function refundCount(orderId: string) {
  return prisma.walletLedger.count({ where: { idempotencyKey: `instant-refund:${orderId}`, type: 'REFUND' } });
}

test('provisioning stores the provider order, then captures the code exactly once', async () => {
  const fixture = await createPaidInstantOrder();
  try {
    const adapter = new FakeInstantAdapter();
    adapter.smsSteps = [{ providerOrderId: 'fake-order-1', status: 'RECEIVED', code: '654321', receivedAt: new Date('2026-12-07T12:00:05.000Z') }];
    const clock = () => new Date('2026-12-07T12:00:00.000Z');
    const fulfillment = service(adapter, clock);

    // Two workers race on the same paid order.
    const [first, second] = await Promise.all([
      fulfillment.advance(fixture.orderId),
      fulfillment.advance(fixture.orderId),
    ]);

    const instant = await prisma.instantOrder.findUniqueOrThrow({ where: { id: fixture.instantOrderId } });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });
    const codeEvents = await prisma.orderEvent.count({
      where: { orderId: fixture.orderId, detail: { path: ['reason'], equals: 'CODE_RECEIVED' } },
    });
    const notifications = await prisma.notification.count({
      where: { customerId: fixture.customerId, kind: 'ORDER_FULFILLED' },
    });

    assert.equal(adapter.createCalls, 1, 'request_number must be called once');
    assert.equal(instant.status, 'CODE_RECEIVED');
    assert.equal(instant.providerOrderId, 'fake-order-1');
    assert.equal(instant.phoneE164, '+33612345678');
    assert.equal(instant.codeReceivedAt?.toISOString(), '2026-12-07T12:00:05.000Z');
    assert.notEqual(instant.codeCiphertext, '654321', 'the code must never be stored in plaintext');
    assert.equal(decryptOtpCode(instant.codeCiphertext!), '654321');
    assert.equal(order.status, 'FULFILLED');
    assert.equal(order.providerReference, 'fake-order-1');
    assert.equal(codeEvents, 1, 'exactly one CODE_RECEIVED event');
    assert.equal(notifications, 1, 'exactly one fulfillment notification');
    const polled = [first.polled, second.polled];
    assert.equal(polled.filter((outcome) => outcome === 'code_received').length, 1, 'only one worker captures');
    assert.ok(polled.every((outcome) => ['code_received', 'skipped', 'needs_provisioning'].includes(outcome)));
  } finally {
    await cleanup(fixture);
  }
});

test('rate-limited and pending polls back off, then capture', async () => {
  const fixture = await createPaidInstantOrder();
  try {
    const adapter = new FakeInstantAdapter();
    const rateLimited = Object.assign(new Error('rate limited'), { code: 'RATE_LIMITED' });
    adapter.smsSteps = [
      rateLimited,
      { providerOrderId: 'fake-order-1', status: 'PENDING', code: null, receivedAt: null },
      { providerOrderId: 'fake-order-1', status: 'RECEIVED', code: '111222', receivedAt: new Date('2026-12-07T12:00:14.000Z') },
    ];
    let now = new Date('2026-12-07T12:00:00.000Z');
    const fulfillment = service(adapter, () => now);

    await fulfillment.provisionPaidOrder(fixture.orderId);
    const firstPoll = await fulfillment.pollInstantOrder(fixture.instantOrderId);
    let instant = await prisma.instantOrder.findUniqueOrThrow({ where: { id: fixture.instantOrderId } });
    assert.equal(firstPoll, 'pending');
    assert.equal(instant.pollAttempts, 1);
    assert.equal(instant.nextPollAt?.toISOString(), '2026-12-07T12:00:04.000Z', 'first backoff is 4s');

    // Before the backoff deadline no provider call is made.
    now = new Date('2026-12-07T12:00:03.000Z');
    const early = await fulfillment.pollInstantOrder(fixture.instantOrderId);
    assert.equal(early, 'skipped');
    assert.equal(adapter.smsCalls, 1);

    // Second poll returns PENDING and doubles the delay to 8s.
    now = new Date('2026-12-07T12:00:05.000Z');
    const secondPoll = await fulfillment.pollInstantOrder(fixture.instantOrderId);
    instant = await prisma.instantOrder.findUniqueOrThrow({ where: { id: fixture.instantOrderId } });
    assert.equal(secondPoll, 'pending');
    assert.equal(instant.pollAttempts, 2);
    assert.equal(instant.nextPollAt?.toISOString(), '2026-12-07T12:00:13.000Z', 'second backoff is 8s');

    now = new Date('2026-12-07T12:00:14.000Z');
    const captured = await fulfillment.pollInstantOrder(fixture.instantOrderId);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });
    assert.equal(captured, 'code_received');
    assert.equal(order.status, 'FULFILLED');
  } finally {
    await cleanup(fixture);
  }
});

test('timeout fails the order once without polling forever', async () => {
  const fixture = await createPaidInstantOrder();
  try {
    const adapter = new FakeInstantAdapter();
    let now = new Date('2026-12-07T12:00:00.000Z');
    const fulfillment = service(adapter, () => now);
    await fulfillment.provisionPaidOrder(fixture.orderId);

    now = new Date('2026-12-07T12:21:00.000Z');
    const first = await fulfillment.pollInstantOrder(fixture.instantOrderId);
    const second = await fulfillment.pollInstantOrder(fixture.instantOrderId);

    const instant = await prisma.instantOrder.findUniqueOrThrow({ where: { id: fixture.instantOrderId } });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });
    const failures = await prisma.orderEvent.count({
      where: { orderId: fixture.orderId, detail: { path: ['reason'], equals: 'TIMEOUT' } },
    });

    assert.equal(first, 'failed');
    assert.equal(second, 'skipped');
    assert.equal(adapter.smsCalls, 0, 'an already-expired order is not polled');
    assert.equal(adapter.cancelCalls, 1, 'timeout releases the provider number once');
    assert.equal(instant.status, 'EXPIRED');
    assert.equal(instant.failureCode, 'TIMEOUT');
    assert.equal(order.status, 'REFUNDED');
    assert.equal(failures, 1);
    assert.equal(await refundCount(fixture.orderId), 1);
  } finally {
    await cleanup(fixture);
  }
});

test('an order that times out before provisioning fails without buying a number', async () => {
  const fixture = await createPaidInstantOrder(new Date('2026-12-07T11:59:00.000Z'));
  try {
    const adapter = new FakeInstantAdapter();
    const fulfillment = service(adapter, () => new Date('2026-12-07T12:00:00.000Z'));

    const outcome = await fulfillment.provisionPaidOrder(fixture.orderId);
    const instant = await prisma.instantOrder.findUniqueOrThrow({ where: { id: fixture.instantOrderId } });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });

    assert.equal(outcome, 'failed');
    assert.equal(adapter.createCalls, 0);
    assert.equal(adapter.cancelCalls, 0);
    assert.equal(instant.status, 'FAILED');
    assert.equal(instant.failureCode, 'TIMEOUT');
    assert.equal(order.status, 'REFUNDED');
    assert.equal(await refundCount(fixture.orderId), 1);
  } finally {
    await cleanup(fixture);
  }
});

test('terminal provider refusal fails the order without polling', async () => {
  const fixture = await createPaidInstantOrder();
  try {
    const adapter = new FakeInstantAdapter();
    adapter.createError = Object.assign(new Error('refused'), { code: 'REFUSED' });
    const fulfillment = service(adapter, () => new Date('2026-12-07T12:00:00.000Z'));

    const outcome = await fulfillment.provisionPaidOrder(fixture.orderId);
    const instant = await prisma.instantOrder.findUniqueOrThrow({ where: { id: fixture.instantOrderId } });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });

    assert.equal(outcome, 'failed');
    assert.equal(adapter.smsCalls, 0);
    assert.equal(instant.status, 'FAILED');
    assert.equal(instant.failureCode, 'REFUSED');
    assert.equal(order.status, 'REFUNDED');
    assert.equal(await refundCount(fixture.orderId), 1);
  } finally {
    await cleanup(fixture);
  }
});

test('transient provisioning errors retry after backoff', async () => {
  const fixture = await createPaidInstantOrder();
  try {
    const adapter = new FakeInstantAdapter();
    adapter.createError = Object.assign(new Error('rate limited'), { code: 'RATE_LIMITED' });
    let now = new Date('2026-12-07T12:00:00.000Z');
    const fulfillment = service(adapter, () => now);

    const first = await fulfillment.provisionPaidOrder(fixture.orderId);
    let instant = await prisma.instantOrder.findUniqueOrThrow({ where: { id: fixture.instantOrderId } });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });
    assert.equal(first, 'retry');
    assert.equal(order.status, 'PROVISIONING');
    assert.equal(instant.providerOrderId, null);
    assert.equal(instant.nextPollAt?.toISOString(), '2026-12-07T12:00:04.000Z');

    adapter.createError = null;
    now = new Date('2026-12-07T12:00:05.000Z');
    const second = await fulfillment.provisionPaidOrder(fixture.orderId);
    instant = await prisma.instantOrder.findUniqueOrThrow({ where: { id: fixture.instantOrderId } });
    assert.equal(second, 'provisioned');
    assert.equal(instant.status, 'NUMBER_ASSIGNED');
    assert.equal(adapter.createCalls, 2);
  } finally {
    await cleanup(fixture);
  }
});

test('a manual cancel refunds once and a second cancel does not call the provider', async () => {
  const fixture = await createPaidInstantOrder();
  try {
    const adapter = new FakeInstantAdapter();
    const fulfillment = service(adapter, () => new Date('2026-12-07T12:00:00.000Z'));
    await fulfillment.provisionPaidOrder(fixture.orderId);

    const first = await fulfillment.cancelOwned(fixture.orderId);
    const second = await fulfillment.cancelOwned(fixture.orderId);
    const instant = await prisma.instantOrder.findUniqueOrThrow({ where: { id: fixture.instantOrderId } });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });

    assert.equal(first, 'refunded');
    assert.equal(second, 'refunded');
    assert.equal(adapter.cancelCalls, 1);
    assert.equal(instant.status, 'CANCELLED');
    assert.equal(order.status, 'REFUNDED');
    assert.equal(await refundCount(fixture.orderId), 1);
    const notes = await prisma.notification.count({ where: { customerId: fixture.customerId, kind: 'ORDER_REFUNDED' } });
    assert.equal(notes, 1);
  } finally {
    await cleanup(fixture);
  }
});

test('a code that arrives during cancel is captured and is not refunded', async () => {
  const fixture = await createPaidInstantOrder();
  try {
    const adapter = new FakeInstantAdapter();
    adapter.cancelCode = '909090';
    const fulfillment = service(adapter, () => new Date('2026-12-07T12:00:00.000Z'));
    await fulfillment.provisionPaidOrder(fixture.orderId);

    const outcome = await fulfillment.cancelOwned(fixture.orderId);
    const instant = await prisma.instantOrder.findUniqueOrThrow({ where: { id: fixture.instantOrderId } });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });

    assert.equal(outcome, 'code_received');
    assert.equal(instant.status, 'CODE_RECEIVED');
    assert.equal(decryptOtpCode(instant.codeCiphertext!), '909090');
    assert.equal(order.status, 'FULFILLED');
    assert.equal(await refundCount(fixture.orderId), 0);
  } finally {
    await cleanup(fixture);
  }
});

test('a provider error during cancel leaves the charge in place and can be retried', async () => {
  const fixture = await createPaidInstantOrder();
  try {
    const adapter = new FakeInstantAdapter();
    adapter.cancelError = Object.assign(new Error('unavailable'), { code: 'PROVIDER_ERROR' });
    const fulfillment = service(adapter, () => new Date('2026-12-07T12:00:00.000Z'));
    await fulfillment.provisionPaidOrder(fixture.orderId);

    await assert.rejects(
      () => fulfillment.cancelOwned(fixture.orderId),
      (error: { getStatus?: () => number }) => error.getStatus?.() === 503,
    );
    const order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });
    const instant = await prisma.instantOrder.findUniqueOrThrow({ where: { id: fixture.instantOrderId } });
    assert.equal(order.status, 'PROVISIONING');
    assert.equal(instant.status, 'NUMBER_ASSIGNED');
    assert.equal(await refundCount(fixture.orderId), 0);

    adapter.cancelError = null;
    const retried = await fulfillment.cancelOwned(fixture.orderId);
    assert.equal(retried, 'refunded');
    assert.equal(await refundCount(fixture.orderId), 1);
  } finally {
    await cleanup(fixture);
  }
});

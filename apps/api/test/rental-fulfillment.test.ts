import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import '../src/config/env.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { LocalStorageAdapter } from '../src/integrations/mock/local-storage.adapter.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { RentalFulfillmentService, type RentalKycGate } from '../src/fulfillment/rental-fulfillment.service.js';
import type {
  RentalCandidate,
  RentalCatalogSnapshot,
  RentalNumberPort,
  RentalProvisionInput,
  RentalProvisionResult,
  RentalProvisionStatusInput,
  RentalProvisionStatusResult,
  RentalSearchInput,
} from '../src/integrations/ports/rental-number.port.js';

const prisma = new PrismaService();
const storage = new LocalStorageAdapter();
const invoices = new InvoicesService(prisma, storage);
after(async () => { await prisma.$disconnect(); });

const NOW = new Date('2026-12-08T10:00:00.000Z');

class FakeProviderError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = 'FakeProviderError';
  }
}

class FakeRentalAdapter implements RentalNumberPort {
  readonly name = 'fake-didww';
  provisionCalls = 0;
  statusCalls = 0;
  configuredSms: string[] = [];
  provisionSteps: Array<RentalProvisionResult | Error> = [];
  statusSteps: Array<RentalProvisionStatusResult | Error> = [];

  isConfigured(): boolean { return true; }
  async getCatalog(): Promise<RentalCatalogSnapshot> {
    return {
      countries: [], numbers: [], mobileGroups: 0, availableDidsEnabled: true, availableDidsBlocked: false,
      skipped: { unknownCountry: 0, unknownGroup: 0, invalidNumber: 0, missingPrice: 0 },
    };
  }
  async searchNumbers(_input: RentalSearchInput): Promise<RentalCandidate[]> { return []; }

  async provisionNumber(_input: RentalProvisionInput): Promise<RentalProvisionResult> {
    this.provisionCalls += 1;
    const step = this.provisionSteps.shift();
    if (!step) throw new Error('no provisioning step configured');
    if (step instanceof Error) throw step;
    return step;
  }

  async getProvisionStatus(_input: RentalProvisionStatusInput): Promise<RentalProvisionStatusResult> {
    this.statusCalls += 1;
    const step = this.statusSteps.shift();
    if (!step) throw new Error('no status step configured');
    if (step instanceof Error) throw step;
    return step;
  }

  async configureInboundSms(providerDidId: string, trunkId: string): Promise<void> {
    this.configuredSms.push(`${providerDidId}:${trunkId}`);
  }

  async releaseNumber(_providerNumberId: string): Promise<void> {}
}

class FakeKyc implements RentalKycGate {
  satisfied = true;
  calls = 0;
  async isSatisfied(): Promise<boolean> {
    this.calls += 1;
    return this.satisfied;
  }
}

type Fixture = {
  customerId: string;
  orderId: string;
  rentalId: string;
  assignmentId: string;
  phoneNumberId: string;
  providerNumberId: string;
  providerId: string;
  phoneE164: string;
};

async function createPaidRental(options: { registrationRequired?: boolean; termMonths?: number } = {}): Promise<Fixture> {
  const customer = await prisma.customer.create({ data: { name: `Rental ${randomUUID()}` } });
  const provider = await prisma.provider.create({ data: { name: `DIDWW-${randomUUID()}`, enabled: true } });
  const phoneE164 = `+3369${String(Math.floor(Math.random() * 10_000_000)).padStart(7, '0')}`;
  const providerNumber = await prisma.providerNumber.create({
    data: {
      providerId: provider.id,
      providerNumberId: `avail-${randomUUID()}`,
      providerSkuId: `sku-${randomUUID()}`,
      phoneE164,
      countryCode: 'FR',
      providerType: 'MOBILE',
      capabilities: { sms_in: true, voice_in: false },
      availability: 'UNAVAILABLE',
      monthlyCost: '4.50',
      setupCost: '1.00',
      currency: 'EUR',
      registrationRequired: options.registrationRequired ?? false,
      lastSyncedAt: NOW,
    },
  });
  const phoneNumber = await prisma.phoneNumber.create({
    data: {
      providerNumberId: providerNumber.id,
      phoneE164,
      countryCode: 'FR',
      type: 'MOBILE',
      capabilities: { sms_in: true, voice_in: false },
      status: 'RESERVED',
    },
  });
  const assignment = await prisma.numberAssignment.create({
    data: {
      customerId: customer.id,
      phoneNumberId: phoneNumber.id,
      status: 'RESERVED',
      reservationExpiresAt: new Date(NOW.getTime() + 30 * 60_000),
    },
  });
  const order = await prisma.order.create({
    data: {
      orderNumber: `VN-RENT-${randomUUID().slice(0, 8).toUpperCase()}`,
      customerId: customer.id,
      kind: 'RENTAL',
      status: 'PAID',
      currency: 'EUR',
      subtotal: '5.00',
      tax: '0.00',
      total: '6.00',
      provider: 'DIDWW',
      idempotencyKey: `rental-${randomUUID()}`,
      paidAt: NOW,
      metadata: { providerNumberId: providerNumber.id, assignmentId: assignment.id },
    },
  });
  const rental = await prisma.rentalSubscription.create({
    data: {
      customerId: customer.id,
      assignmentId: assignment.id,
      orderId: order.id,
      status: 'PENDING_PAYMENT',
      price: '5.00',
      setupAmount: '1.00',
      currency: 'EUR',
      termMonths: options.termMonths ?? 1,
    },
  });
  return {
    customerId: customer.id,
    orderId: order.id,
    rentalId: rental.id,
    assignmentId: assignment.id,
    phoneNumberId: phoneNumber.id,
    providerNumberId: providerNumber.id,
    providerId: provider.id,
    phoneE164,
  };
}

async function cleanup(fixture: Fixture) {
  await prisma.invoice.deleteMany({ where: { orderId: fixture.orderId } });
  await prisma.notification.deleteMany({ where: { customerId: fixture.customerId } });
  await prisma.auditLog.deleteMany({ where: { OR: [{ customerId: fixture.customerId }, { targetId: fixture.orderId }] } });
  await prisma.orderEvent.deleteMany({ where: { orderId: fixture.orderId } });
  await prisma.rentalSubscription.deleteMany({ where: { orderId: fixture.orderId } });
  await prisma.order.deleteMany({ where: { id: fixture.orderId } });
  await prisma.numberAssignment.deleteMany({ where: { id: fixture.assignmentId } });
  await prisma.phoneNumber.deleteMany({ where: { id: fixture.phoneNumberId } });
  await prisma.providerNumber.deleteMany({ where: { id: fixture.providerNumberId } });
  await prisma.provider.deleteMany({ where: { id: fixture.providerId } });
  await prisma.customer.deleteMany({ where: { id: fixture.customerId } });
}

function active(fixture: Fixture, providerOrderId = `prov-${randomUUID()}`): RentalProvisionResult {
  const periodEnd = new Date(NOW);
  periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 1);
  return {
    provider: 'fake-didww',
    providerOrderId,
    providerDidId: `did-${randomUUID()}`,
    phoneE164: fixture.phoneE164,
    status: 'ACTIVE',
    periodStart: NOW,
    periodEnd,
  };
}

function pending(fixture: Fixture, providerOrderId = `prov-${randomUUID()}`): RentalProvisionResult {
  return {
    provider: 'fake-didww',
    providerOrderId,
    providerDidId: null,
    phoneE164: fixture.phoneE164,
    status: 'PENDING',
    periodStart: null,
    periodEnd: null,
  };
}

function service(adapter: FakeRentalAdapter, kyc: FakeKyc, clock: () => Date) {
  return new RentalFulfillmentService(prisma, adapter, kyc, invoices, clock);
}

test('a paid rental activates exactly once with number, capabilities, period and invoice', async () => {
  const fixture = await createPaidRental();
  process.env.DIDWW_SMS_TRUNK_ID = 'trunk-1';
  try {
    const adapter = new FakeRentalAdapter();
    const kyc = new FakeKyc();
    const result = active(fixture);
    adapter.provisionSteps = [result];
    const fulfillment = service(adapter, kyc, () => NOW);

    const [first, second] = await Promise.all([
      fulfillment.advance(fixture.orderId),
      fulfillment.advance(fixture.orderId),
    ]);

    const rental = await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });
    const assignment = await prisma.numberAssignment.findUniqueOrThrow({ where: { id: fixture.assignmentId } });
    const phone = await prisma.phoneNumber.findUniqueOrThrow({ where: { id: fixture.phoneNumberId } });
    const invoice = await prisma.invoice.findFirstOrThrow({ where: { orderId: fixture.orderId } });
    const notifications = await prisma.notification.count({ where: { customerId: fixture.customerId, kind: 'RENTAL_ACTIVE' } });
    const activations = await prisma.auditLog.count({ where: { action: 'ORDER_RENTAL_ACTIVATED', targetId: fixture.orderId } });
    const invoices = await prisma.invoice.count({ where: { orderId: fixture.orderId } });

    assert.equal(adapter.provisionCalls, 1, 'one provider order even with two workers');
    assert.equal([first, second].filter((outcome) => outcome === 'activated').length, 1);
    assert.equal(rental.status, 'ACTIVE');
    assert.equal(rental.providerOrderId, result.providerOrderId);
    assert.equal(rental.providerDidId, result.providerDidId);
    assert.equal(rental.periodEnd?.toISOString(), result.periodEnd?.toISOString());
    assert.equal(order.status, 'FULFILLED');
    assert.equal(order.providerReference, result.providerOrderId);
    assert.equal(assignment.status, 'ACTIVE');
    assert.equal(phone.status, 'ACTIVE');
    assert.equal(invoices, 1, 'exactly one activation invoice');
    assert.equal(invoice.status, 'PAID');
    assert.match(invoice.invoiceNumber, /^VN-\d{4}-\d{6}$/);
    assert.equal(invoice.total.toFixed(2), '6.00');
    assert.equal(notifications, 1);
    assert.equal(activations, 1);
    assert.deepEqual(adapter.configuredSms, [`${result.providerDidId}:trunk-1`]);

    // A later sweep sees an active rental and does nothing.
    await fulfillment.advance(fixture.orderId);
    assert.equal(adapter.provisionCalls, 1);
  } finally {
    delete process.env.DIDWW_SMS_TRUNK_ID;
    await cleanup(fixture);
  }
});

test('a pending provider order is polled once and then activated', async () => {
  const fixture = await createPaidRental();
  try {
    const adapter = new FakeRentalAdapter();
    const kyc = new FakeKyc();
    let now = NOW;
    const fulfillment = service(adapter, kyc, () => now);
    const providerOrderId = `prov-${randomUUID()}`;
    adapter.provisionSteps = [pending(fixture, providerOrderId)];

    const first = await fulfillment.advance(fixture.orderId);
    const stored = await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } });
    assert.equal(first, 'pending');
    assert.equal(stored.status, 'PROVISIONING');
    assert.equal(stored.providerOrderId, providerOrderId);
    assert.equal(adapter.provisionCalls, 1);
    assert.equal(adapter.statusCalls, 0);

    // Before the backoff deadline the provider is not polled again.
    now = new Date(NOW.getTime() + 1_000);
    assert.equal(await fulfillment.advance(fixture.orderId), 'skipped');
    assert.equal(adapter.statusCalls, 0);

    now = new Date(NOW.getTime() + 10_000);
    const status = active(fixture, providerOrderId);
    adapter.statusSteps = [{
      provider: 'fake-didww',
      providerOrderId,
      providerDidId: status.providerDidId,
      phoneE164: fixture.phoneE164,
      status: 'ACTIVE',
      periodStart: NOW,
      periodEnd: status.periodEnd,
      failureCode: null,
    }];
    assert.equal(await fulfillment.advance(fixture.orderId), 'activated');
    assert.equal(adapter.statusCalls, 1);

    const rental = await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });
    assert.equal(rental.status, 'ACTIVE');
    assert.equal(order.status, 'FULFILLED');
    assert.equal(await prisma.invoice.count({ where: { orderId: fixture.orderId } }), 1);
  } finally {
    await cleanup(fixture);
  }
});

test('a terminal provider failure is parked in FAILED and an admin retry activates it', async () => {
  const fixture = await createPaidRental();
  try {
    const adapter = new FakeRentalAdapter();
    const kyc = new FakeKyc();
    let now = NOW;
    const fulfillment = service(adapter, kyc, () => now);
    adapter.provisionSteps = [new FakeProviderError('refused', 'INVALID_PARAMETERS')];

    assert.equal(await fulfillment.advance(fixture.orderId), 'failed');
    const failed = await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } });
    const failedOrder = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });
    const assignment = await prisma.numberAssignment.findUniqueOrThrow({ where: { id: fixture.assignmentId } });
    const phone = await prisma.phoneNumber.findUniqueOrThrow({ where: { id: fixture.phoneNumberId } });
    assert.equal(failed.status, 'FAILED');
    assert.equal(failed.failureCode, 'INVALID_PARAMETERS');
    assert.equal(failedOrder.status, 'FAILED');
    assert.equal(assignment.status, 'RESERVED', 'the hold is kept for an admin retry');
    assert.equal(phone.status, 'RESERVED');
    assert.equal(await prisma.invoice.count({ where: { orderId: fixture.orderId } }), 0);
    assert.equal(await prisma.notification.count({ where: { customerId: fixture.customerId, kind: 'ORDER_FAILED' } }), 1);

    adapter.provisionSteps = [active(fixture)];
    now = new Date(NOW.getTime() + 60_000);
    const retried = await fulfillment.retry(fixture.orderId);
    assert.equal(retried.outcome, 'activated');
    const recovered = await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } });
    const recoveredOrder = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });
    assert.equal(recovered.status, 'ACTIVE');
    assert.equal(recovered.failureCode, null);
    assert.equal(recoveredOrder.status, 'FULFILLED');
  } finally {
    await cleanup(fixture);
  }
});

test('a rental that requires KYC is not provisioned until the gate is satisfied', async () => {
  const fixture = await createPaidRental({ registrationRequired: true });
  try {
    const adapter = new FakeRentalAdapter();
    const kyc = new FakeKyc();
    kyc.satisfied = false;
    const fulfillment = service(adapter, kyc, () => NOW);
    adapter.provisionSteps = [active(fixture)];

    assert.equal(await fulfillment.advance(fixture.orderId), 'kyc_required');
    const waiting = await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } });
    const assignment = await prisma.numberAssignment.findUniqueOrThrow({ where: { id: fixture.assignmentId } });
    const phone = await prisma.phoneNumber.findUniqueOrThrow({ where: { id: fixture.phoneNumberId } });
    assert.equal(waiting.status, 'PENDING_DOCUMENTATION');
    assert.equal(assignment.status, 'PENDING_DOCUMENTATION');
    assert.equal(phone.status, 'PENDING_DOCUMENTATION');
    assert.equal(adapter.provisionCalls, 0, 'no number is bought before KYC approval');
    assert.equal(await prisma.notification.count({ where: { customerId: fixture.customerId, kind: 'RENTAL_DOCUMENTS_REQUIRED' } }), 1);

    // A second sweep must not duplicate the notification.
    assert.equal(await fulfillment.advance(fixture.orderId), 'kyc_required');
    assert.equal(await prisma.notification.count({ where: { customerId: fixture.customerId, kind: 'RENTAL_DOCUMENTS_REQUIRED' } }), 1);

    kyc.satisfied = true;
    assert.equal(await fulfillment.advance(fixture.orderId), 'activated');
    assert.equal(adapter.provisionCalls, 1);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });
    assert.equal(order.status, 'FULFILLED');
  } finally {
    await cleanup(fixture);
  }
});

test('a provider order that never completes times out and fails once', async () => {
  const fixture = await createPaidRental();
  try {
    const adapter = new FakeRentalAdapter();
    const kyc = new FakeKyc();
    let now = NOW;
    const fulfillment = service(adapter, kyc, () => now);
    adapter.provisionSteps = [pending(fixture)];

    assert.equal(await fulfillment.advance(fixture.orderId), 'pending');
    now = new Date(NOW.getTime() + 16 * 60_000);
    assert.equal(await fulfillment.advance(fixture.orderId), 'failed');
    assert.equal(await fulfillment.advance(fixture.orderId), 'skipped');

    const rental = await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });
    assert.equal(rental.status, 'FAILED');
    assert.equal(rental.failureCode, 'TIMEOUT');
    assert.equal(order.status, 'FAILED');
    assert.equal(adapter.statusCalls, 0);
  } finally {
    await cleanup(fixture);
  }
});

test('transient provisioning errors retry with backoff before a single order is bought', async () => {
  const fixture = await createPaidRental();
  try {
    const adapter = new FakeRentalAdapter();
    const kyc = new FakeKyc();
    let now = NOW;
    const fulfillment = service(adapter, kyc, () => now);
    adapter.provisionSteps = [
      new FakeProviderError('busy', 'RATE_LIMITED'),
      active(fixture),
    ];

    assert.equal(await fulfillment.advance(fixture.orderId), 'retry');
    const waiting = await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });
    assert.equal(waiting.status, 'PROVISIONING');
    assert.equal(waiting.providerOrderId, null);
    assert.equal(waiting.pollAttempts, 1);
    assert.equal(waiting.nextPollAt?.toISOString(), new Date(NOW.getTime() + 5_000).toISOString());
    assert.equal(order.status, 'PROVISIONING');

    now = new Date(NOW.getTime() + 6_000);
    assert.equal(await fulfillment.advance(fixture.orderId), 'activated');
    assert.equal(adapter.provisionCalls, 2);
    assert.equal(await prisma.invoice.count({ where: { orderId: fixture.orderId } }), 1);
  } finally {
    await cleanup(fixture);
  }
});

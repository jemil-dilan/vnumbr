import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import '../src/config/env.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { WalletService } from '../src/wallet/wallet.service.js';
import { createMockFxService } from './helpers/mock-fx.js';
import { LocalStorageAdapter } from '../src/integrations/mock/local-storage.adapter.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { RentalBillingService } from '../src/fulfillment/rental-billing.service.js';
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
const wallet = new WalletService(prisma, createMockFxService());
const storage = new LocalStorageAdapter();
const invoices = new InvoicesService(prisma, storage);
after(async () => { await prisma.$disconnect(); });

const NOW = new Date('2026-12-08T10:00:00.000Z');
const DAY = 24 * 60 * 60_000;

class FakeProviderError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = 'FakeProviderError';
  }
}

class FakeRentalAdapter implements RentalNumberPort {
  readonly name = 'fake-didww';
  releaseCalls = 0;
  releaseSteps: Array<Error | null> = [];

  isConfigured(): boolean { return true; }
  async getCatalog(): Promise<RentalCatalogSnapshot> {
    return {
      countries: [], numbers: [], mobileGroups: 0, availableDidsEnabled: true, availableDidsBlocked: false,
      skipped: { unknownCountry: 0, unknownGroup: 0, invalidNumber: 0, missingPrice: 0 },
    };
  }
  async searchNumbers(_input: RentalSearchInput): Promise<RentalCandidate[]> { return []; }
  async provisionNumber(_input: RentalProvisionInput): Promise<RentalProvisionResult> { throw new Error('not used'); }
  async getProvisionStatus(_input: RentalProvisionStatusInput): Promise<RentalProvisionStatusResult> { throw new Error('not used'); }
  async releaseNumber(_providerDidId: string): Promise<void> {
    this.releaseCalls += 1;
    const step = this.releaseSteps.shift();
    if (step) throw step;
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
  walletId: string;
  phoneE164: string;
};

async function createRental(options: {
  available?: string;
  periodEnd?: Date;
  cancel?: boolean;
  providerDidId?: string | null;
  termMonths?: number;
} = {}): Promise<Fixture> {
  const periodStart = new Date((options.periodEnd ?? new Date(NOW.getTime() + 10 * DAY)).getTime() - 30 * DAY);
  const periodEnd = options.periodEnd ?? new Date(NOW.getTime() + 10 * DAY);
  const customer = await prisma.customer.create({ data: { name: `Renewal ${randomUUID()}` } });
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
      registrationRequired: false,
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
      status: 'ACTIVE',
    },
  });
  const assignment = await prisma.numberAssignment.create({
    data: { customerId: customer.id, phoneNumberId: phoneNumber.id, status: 'ACTIVE', assignedAt: periodStart },
  });
  const order = await prisma.order.create({
    data: {
      orderNumber: `VN-RENT-${randomUUID().slice(0, 8).toUpperCase()}`,
      customerId: customer.id,
      kind: 'RENTAL',
      status: 'FULFILLED',
      currency: 'EUR',
      subtotal: '5.00',
      tax: '0.00',
      total: '6.00',
      provider: 'DIDWW',
      idempotencyKey: `rental-${randomUUID()}`,
      paidAt: periodStart,
      fulfilledAt: periodStart,
      metadata: { providerNumberId: providerNumber.id, assignmentId: assignment.id },
    },
  });
  const rental = await prisma.rentalSubscription.create({
    data: {
      customerId: customer.id,
      assignmentId: assignment.id,
      orderId: order.id,
      status: 'ACTIVE',
      price: '5.00',
      setupAmount: '1.00',
      currency: 'EUR',
      termMonths: options.termMonths ?? 1,
      providerOrderId: `order-${randomUUID()}`,
      providerDidId: options.providerDidId === undefined ? `did-${randomUUID()}` : options.providerDidId,
      periodStart,
      periodEnd,
      cancelAtPeriodEnd: options.cancel ?? false,
      cancelRequestedAt: options.cancel ? periodStart : null,
    },
  });
  const walletRow = await prisma.wallet.create({
    data: { customerId: customer.id, currency: 'EUR', available: options.available ?? '20.00' },
  });
  return {
    customerId: customer.id,
    orderId: order.id,
    rentalId: rental.id,
    assignmentId: assignment.id,
    phoneNumberId: phoneNumber.id,
    providerNumberId: providerNumber.id,
    providerId: provider.id,
    walletId: walletRow.id,
    phoneE164,
  };
}

async function cleanup(fixture: Fixture) {
  await prisma.invoice.deleteMany({ where: { customerId: fixture.customerId } });
  await prisma.payment.deleteMany({ where: { customerId: fixture.customerId } });
  await prisma.walletLedger.deleteMany({ where: { walletId: fixture.walletId } });
  await prisma.wallet.deleteMany({ where: { id: fixture.walletId } });
  await prisma.notification.deleteMany({ where: { customerId: fixture.customerId } });
  await prisma.auditLog.deleteMany({ where: { customerId: fixture.customerId } });
  await prisma.orderEvent.deleteMany({ where: { orderId: fixture.orderId } });
  await prisma.rentalSubscription.deleteMany({ where: { orderId: fixture.orderId } });
  await prisma.order.deleteMany({ where: { id: fixture.orderId } });
  await prisma.numberAssignment.deleteMany({ where: { id: fixture.assignmentId } });
  await prisma.phoneNumber.deleteMany({ where: { id: fixture.phoneNumberId } });
  await prisma.providerNumber.deleteMany({ where: { id: fixture.providerNumberId } });
  await prisma.provider.deleteMany({ where: { id: fixture.providerId } });
  await prisma.customer.deleteMany({ where: { id: fixture.customerId } });
}

function service(adapter: FakeRentalAdapter, clock: () => Date) {
  return new RentalBillingService(prisma, wallet, adapter, invoices, clock);
}

test('a due rental debits the wallet once and extends the period exactly once', async () => {
  const fixture = await createRental({ available: '10.00', periodEnd: new Date(NOW.getTime() - 60_000) });
  try {
    const adapter = new FakeRentalAdapter();
    const billing = service(adapter, () => NOW);
    const before = await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } });
    const oldPeriodEnd = before.periodEnd!;

    const results = await Promise.all([billing.renew(fixture.rentalId), billing.renew(fixture.rentalId)]);
    assert.equal(results.filter((outcome) => outcome === 'renewed').length, 1);
    assert.equal(results.filter((outcome) => outcome === 'skipped').length, 1);

    const rental = await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } });
    const walletRow = await prisma.wallet.findUniqueOrThrow({ where: { id: fixture.walletId } });
    const debits = await prisma.walletLedger.count({ where: { walletId: fixture.walletId, type: 'DEBIT' } });
    const payments = await prisma.payment.findMany({ where: { rentalId: fixture.rentalId } });
    const invoiceRows = await prisma.invoice.findMany({ where: { customerId: fixture.customerId } });

    assert.equal(rental.status, 'ACTIVE');
    assert.equal(rental.periodStart?.toISOString(), oldPeriodEnd.toISOString());
    assert.equal(rental.periodEnd?.toISOString(), addMonths(oldPeriodEnd, 1).toISOString());
    assert.equal(walletRow.available.toFixed(2), '5.00');
    assert.equal(debits, 1, 'one debit even with two workers');
    assert.equal(payments.length, 1);
    assert.equal(payments[0].purpose, 'RENEWAL');
    assert.equal(payments[0].status, 'SUCCEEDED');
    assert.equal(payments[0].amount.toFixed(2), '5.00');
    assert.equal(invoiceRows.length, 1);
    assert.equal(invoiceRows[0].paymentId, payments[0].id);
    assert.equal(await prisma.notification.count({ where: { customerId: fixture.customerId, kind: 'RENTAL_RENEWED' } }), 1);
    assert.equal(await prisma.auditLog.count({ where: { customerId: fixture.customerId, action: 'RENTAL_RENEWED' } }), 1);

    // The next sweep has nothing due.
    assert.equal(await billing.renew(fixture.rentalId), 'skipped');
    assert.equal(await prisma.walletLedger.count({ where: { walletId: fixture.walletId, type: 'DEBIT' } }), 1);
  } finally {
    await cleanup(fixture);
  }
});

test('an insufficient balance parks the rental in PAYMENT_DUE and a top-up retry renews it', async () => {
  const fixture = await createRental({ available: '1.00', periodEnd: new Date(NOW.getTime() - 60_000) });
  try {
    const adapter = new FakeRentalAdapter();
    let now = NOW;
    const billing = service(adapter, () => now);

    assert.equal(await billing.renew(fixture.rentalId), 'payment_due');
    const due = await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } });
    assert.equal(due.status, 'PAYMENT_DUE');
    assert.equal(due.lastRenewalError, 'INSUFFICIENT_BALANCE');
    assert.ok(due.graceEndsAt);
    assert.equal(await prisma.walletLedger.count({ where: { walletId: fixture.walletId, type: 'DEBIT' } }), 0);
    assert.equal(await prisma.notification.count({ where: { customerId: fixture.customerId, kind: 'RENTAL_PAYMENT_DUE' } }), 1);
    assert.equal(adapter.releaseCalls, 0, 'a payment-due number is never released automatically');

    await wallet.topUp({
      customerId: fixture.customerId,
      currency: 'EUR',
      amount: '10.00',
      idempotencyKey: `topup-${randomUUID()}`,
      referenceType: 'TOP_UP',
      referenceId: `topup-${randomUUID()}`,
    });
    now = new Date(NOW.getTime() + 60_000);
    const retried = await billing.retryRenewal(fixture.orderId);
    assert.equal(retried.outcome, 'renewed');

    const renewed = await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } });
    assert.equal(renewed.status, 'ACTIVE');
    assert.equal(renewed.lastRenewalError, null);
    assert.equal(await prisma.walletLedger.count({ where: { walletId: fixture.walletId, type: 'DEBIT' } }), 1);
    assert.equal(await prisma.payment.count({ where: { rentalId: fixture.rentalId } }), 1);
  } finally {
    await cleanup(fixture);
  }
});

test('a reminder is sent once shortly before the period ends', async () => {
  const fixture = await createRental({ periodEnd: new Date(NOW.getTime() + 2 * DAY) });
  try {
    const adapter = new FakeRentalAdapter();
    let now = NOW;
    const billing = service(adapter, () => now);

    const first = await billing.sweep();
    assert.equal(first.reminders, 1);
    assert.equal(first.renewed, 0, 'a future period is not renewed');
    assert.equal(await prisma.notification.count({ where: { customerId: fixture.customerId, kind: 'RENTAL_RENEWAL_REMINDER' } }), 1);

    now = new Date(NOW.getTime() + 60_000);
    const second = await billing.sweep();
    assert.equal(second.reminders, 0, 'the reminder is not duplicated');
    assert.equal(await prisma.notification.count({ where: { customerId: fixture.customerId, kind: 'RENTAL_RENEWAL_REMINDER' } }), 1);
  } finally {
    await cleanup(fixture);
  }
});

test('cancel-at-period-end keeps the number until the paid period ends, then releases it once', async () => {
  const fixture = await createRental({ periodEnd: new Date(NOW.getTime() + 10 * DAY) });
  try {
    const adapter = new FakeRentalAdapter();
    let now = NOW;
    const billing = service(adapter, () => now);

    const scheduled = await billing.setCancelAtPeriodEnd(fixture.orderId, true, null);
    assert.equal(scheduled.cancelAtPeriodEnd, true);

    assert.equal(await billing.release(fixture.rentalId), 'skipped', 'the paid period is not over');
    assert.equal(adapter.releaseCalls, 0);

    now = new Date(NOW.getTime() + 11 * DAY);
    assert.equal(await billing.release(fixture.rentalId), 'released');
    const rental = await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } });
    const assignment = await prisma.numberAssignment.findUniqueOrThrow({ where: { id: fixture.assignmentId } });
    const phone = await prisma.phoneNumber.findUniqueOrThrow({ where: { id: fixture.phoneNumberId } });
    assert.equal(rental.status, 'RELEASED');
    assert.ok(rental.releaseAt);
    assert.equal(assignment.status, 'RELEASED');
    assert.equal(phone.status, 'RELEASED');
    assert.equal(adapter.releaseCalls, 1);
    assert.equal(await prisma.notification.count({ where: { customerId: fixture.customerId, kind: 'RENTAL_RELEASED' } }), 1);
    assert.equal(await prisma.auditLog.count({ where: { customerId: fixture.customerId, action: 'RENTAL_RELEASED' } }), 1);

    // Re-running the sweep cannot release twice.
    assert.equal(await billing.release(fixture.rentalId), 'skipped');
    assert.equal(adapter.releaseCalls, 1);
  } finally {
    await cleanup(fixture);
  }
});

test('a paid, non-cancelled rental is renewed, never released', async () => {
  const fixture = await createRental({ available: '20.00', periodEnd: new Date(NOW.getTime() - 60_000) });
  try {
    const adapter = new FakeRentalAdapter();
    const billing = service(adapter, () => NOW);

    const summary = await billing.sweep();
    assert.equal(summary.renewed, 1);
    assert.equal(summary.released, 0);
    assert.equal(adapter.releaseCalls, 0);
    const rental = await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } });
    assert.equal(rental.status, 'ACTIVE');
    assert.ok(rental.periodEnd!.getTime() > NOW.getTime());
  } finally {
    await cleanup(fixture);
  }
});

test('a provider release failure keeps the rental active for a later retry', async () => {
  const fixture = await createRental({ periodEnd: new Date(NOW.getTime() - 60_000), cancel: true });
  try {
    const adapter = new FakeRentalAdapter();
    let now = NOW;
    const billing = service(adapter, () => now);
    adapter.releaseSteps = [new FakeProviderError('busy', 'PROVIDER_UNAVAILABLE')];

    assert.equal(await billing.release(fixture.rentalId), 'failed');
    const parked = await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } });
    const assignment = await prisma.numberAssignment.findUniqueOrThrow({ where: { id: fixture.assignmentId } });
    assert.equal(parked.status, 'ACTIVE');
    assert.equal(parked.lastRenewalError, 'PROVIDER_UNAVAILABLE');
    assert.equal(assignment.status, 'ACTIVE', 'the number stays assigned until the provider confirms release');

    now = new Date(NOW.getTime() + 60_000);
    assert.equal(await billing.release(fixture.rentalId), 'released');
    assert.equal(adapter.releaseCalls, 2);
  } finally {
    await cleanup(fixture);
  }
});

function addMonths(date: Date, months: number): Date {
  const next = new Date(date);
  next.setUTCMonth(next.getUTCMonth() + months);
  return next;
}

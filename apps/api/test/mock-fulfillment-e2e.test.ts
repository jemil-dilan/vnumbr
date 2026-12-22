import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import '../src/config/env.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { WalletService } from '../src/wallet/wallet.service.js';
import { createMockFxService } from './helpers/mock-fx.js';
import { LocalStorageAdapter } from '../src/integrations/mock/local-storage.adapter.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { InstantFulfillmentService } from '../src/fulfillment/instant-fulfillment.service.js';
import { RentalFulfillmentService, type RentalKycGate } from '../src/fulfillment/rental-fulfillment.service.js';
import { RentalBillingService } from '../src/fulfillment/rental-billing.service.js';
import { decryptOtpCode } from '../src/fulfillment/otp.crypto.js';
import { MockInstantAdapter } from '../src/integrations/mock/mock-instant.adapter.js';
import { MockRentalAdapter } from '../src/integrations/mock/mock-rental.adapter.js';

// Test-only key (32 bytes, Base64). Never a production secret.
process.env.OTP_ENCRYPTION_KEY = Buffer.alloc(32, 11).toString('base64');

const prisma = new PrismaService();
const wallet = new WalletService(prisma, createMockFxService());
const storage = new LocalStorageAdapter();
const invoices = new InvoicesService(prisma, storage);
after(async () => { await prisma.$disconnect(); });

// Anchored to the real clock so the retention job (which purges codes older
// than 72h using the real clock) can never mask this fixture.
const NOW = new Date();

function addMonths(date: Date, months: number): Date {
  const copy = new Date(date.getTime());
  copy.setUTCMonth(copy.getUTCMonth() + months);
  return copy;
}

type InstantFixture = { customerId: string; orderId: string; instantOrderId: string; walletId: string };

async function createPaidInstantOrder(timeoutAt = new Date(NOW.getTime() + 20 * 60_000)): Promise<InstantFixture> {
  const customer = await prisma.customer.create({ data: { name: `E2E instant ${randomUUID()}` } });
  const walletRow = await prisma.wallet.create({ data: { customerId: customer.id, currency: 'EUR', available: '10.00' } });
  const order = await prisma.order.create({
    data: {
      orderNumber: `VN-E2E-${randomUUID().slice(0, 8).toUpperCase()}`,
      customerId: customer.id,
      kind: 'INSTANT',
      status: 'PAID',
      currency: 'EUR',
      subtotal: '1.00',
      tax: '0.00',
      total: '1.00',
      provider: 'PVACODES',
      idempotencyKey: `e2e-instant-${randomUUID()}`,
      paidAt: NOW,
    },
  });
  // Same money path as checkout: reserve at order creation, capture on payment.
  await wallet.reserve({
    customerId: customer.id, currency: 'EUR', amount: '1.00',
    idempotencyKey: `e2e-instant-reserve:${order.id}`, referenceType: 'ORDER', referenceId: order.id,
  });
  await wallet.capture({
    customerId: customer.id, currency: 'EUR', amount: '1.00',
    idempotencyKey: `e2e-instant-capture:${order.id}`, referenceType: 'ORDER', referenceId: order.id,
  });
  const instant = await prisma.instantOrder.create({
    data: {
      orderId: order.id,
      customerId: customer.id,
      countryCode: 'FR',
      countryName: 'France',
      appName: 'WhatsApp',
      status: 'PENDING',
      timeoutAt,
    },
  });
  return { customerId: customer.id, orderId: order.id, instantOrderId: instant.id, walletId: walletRow.id };
}

async function cleanupInstant(fixture: InstantFixture) {
  await prisma.notification.deleteMany({ where: { customerId: fixture.customerId } });
  await prisma.auditLog.deleteMany({ where: { customerId: fixture.customerId } });
  await prisma.order.deleteMany({ where: { id: fixture.orderId } }); // cascades InstantOrder
  await prisma.walletLedger.deleteMany({ where: { walletId: fixture.walletId } });
  await prisma.wallet.deleteMany({ where: { id: fixture.walletId } });
  await prisma.customer.deleteMany({ where: { id: fixture.customerId } });
}

test('mock instant: a code charges once, is stored encrypted, and fulfils the order', async () => {
  const fixture = await createPaidInstantOrder();
  try {
    const adapter = new MockInstantAdapter(() => NOW);
    const fulfillment = new InstantFulfillmentService(prisma, wallet, adapter, () => NOW);

    assert.equal(await fulfillment.provisionPaidOrder(fixture.orderId), 'provisioned');
    assert.equal(await fulfillment.pollInstantOrder(fixture.instantOrderId), 'code_received');

    const instant = await prisma.instantOrder.findUniqueOrThrow({ where: { id: fixture.instantOrderId } });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });
    const walletRow = await prisma.wallet.findUniqueOrThrow({ where: { id: fixture.walletId } });

    assert.equal(order.status, 'FULFILLED');
    assert.equal(instant.status, 'CODE_RECEIVED');
    assert.equal(instant.providerOrderId, 'mock-pva-0001');
    assert.equal(instant.phoneE164, '+33639980101');
    assert.ok(instant.codeCiphertext);
    assert.notEqual(instant.codeCiphertext, '123456');
    assert.equal(decryptOtpCode(instant.codeCiphertext!), '123456');
    assert.equal(walletRow.available.toFixed(2), '9.00', 'the captured order price stays charged');
    assert.equal(await prisma.walletLedger.count({ where: { walletId: fixture.walletId, type: 'REFUND' } }), 0);
  } finally {
    await cleanupInstant(fixture);
  }
});

test('mock instant: no code refunds the capture and leaves the customer whole', async () => {
  const fixture = await createPaidInstantOrder();
  try {
    let now = NOW;
    const adapter = new MockInstantAdapter(() => now);
    const fulfillment = new InstantFulfillmentService(prisma, wallet, adapter, () => now);
    await fulfillment.provisionPaidOrder(fixture.orderId);

    // No SMS ever arrives; the poller reaches the order timeout.
    now = new Date(NOW.getTime() + 21 * 60_000);
    assert.equal(await fulfillment.pollInstantOrder(fixture.instantOrderId), 'failed');

    const instant = await prisma.instantOrder.findUniqueOrThrow({ where: { id: fixture.instantOrderId } });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });
    const walletRow = await prisma.wallet.findUniqueOrThrow({ where: { id: fixture.walletId } });

    assert.equal(instant.status, 'EXPIRED');
    assert.equal(instant.failureCode, 'TIMEOUT');
    assert.equal(order.status, 'REFUNDED');
    assert.equal(walletRow.available.toFixed(2), '10.00', 'capture then refund nets to zero');
    assert.equal(await prisma.walletLedger.count({ where: { walletId: fixture.walletId, type: 'REFUND' } }), 1);
  } finally {
    await cleanupInstant(fixture);
  }
});

type RentalFixture = {
  customerId: string;
  orderId: string;
  rentalId: string;
  assignmentId: string;
  phoneNumberId: string;
  providerNumberId: string;
  providerId: string;
  walletId: string;
};

async function createPaidRentalOrder(): Promise<RentalFixture> {
  const customer = await prisma.customer.create({ data: { name: `E2E rental ${randomUUID()}` } });
  const walletRow = await prisma.wallet.create({ data: { customerId: customer.id, currency: 'EUR', available: '20.00' } });
  const provider = await prisma.provider.create({ data: { name: `DIDWW-${randomUUID()}`, enabled: true } });
  // The mock rental adapter only knows the fixed fixture IDs.
  const providerNumber = await prisma.providerNumber.create({
    data: {
      providerId: provider.id,
      providerNumberId: 'mock-did-fr-001',
      providerSkuId: 'mock-sku-fr-001',
      phoneE164: '+33639980201',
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
      phoneE164: '+33639980201',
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
      idempotencyKey: `e2e-rental-${randomUUID()}`,
      paidAt: NOW,
      metadata: { providerNumberId: providerNumber.id, assignmentId: assignment.id },
    },
  });
  await wallet.reserve({
    customerId: customer.id, currency: 'EUR', amount: '6.00',
    idempotencyKey: `e2e-rental-reserve:${order.id}`, referenceType: 'ORDER', referenceId: order.id,
  });
  await wallet.capture({
    customerId: customer.id, currency: 'EUR', amount: '6.00',
    idempotencyKey: `e2e-rental-capture:${order.id}`, referenceType: 'ORDER', referenceId: order.id,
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
      termMonths: 1,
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
    walletId: walletRow.id,
  };
}

async function cleanupRental(fixture: RentalFixture) {
  await prisma.invoice.deleteMany({ where: { customerId: fixture.customerId } });
  await prisma.payment.deleteMany({ where: { customerId: fixture.customerId } });
  await prisma.notification.deleteMany({ where: { customerId: fixture.customerId } });
  await prisma.auditLog.deleteMany({ where: { customerId: fixture.customerId } });
  await prisma.orderEvent.deleteMany({ where: { orderId: fixture.orderId } });
  await prisma.rentalSubscription.deleteMany({ where: { id: fixture.rentalId } });
  await prisma.order.deleteMany({ where: { id: fixture.orderId } });
  await prisma.numberAssignment.deleteMany({ where: { id: fixture.assignmentId } });
  await prisma.phoneNumber.deleteMany({ where: { id: fixture.phoneNumberId } });
  await prisma.providerNumber.deleteMany({ where: { id: fixture.providerNumberId } });
  await prisma.provider.deleteMany({ where: { id: fixture.providerId } });
  await prisma.walletLedger.deleteMany({ where: { walletId: fixture.walletId } });
  await prisma.wallet.deleteMany({ where: { id: fixture.walletId } });
  await prisma.customer.deleteMany({ where: { id: fixture.customerId } });
}

test('mock rental: activation, renewal, cancellation, and release work end to end', async () => {
  const fixture = await createPaidRentalOrder();
  try {
    const kyc: RentalKycGate = { isSatisfied: async () => true };
    let now = NOW;
    const rentalAdapter = new MockRentalAdapter(() => now);
    const fulfillment = new RentalFulfillmentService(prisma, rentalAdapter, kyc, invoices, () => now);

    assert.equal(await fulfillment.advance(fixture.orderId), 'activated');
    let rental = await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } });
    let order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });
    assert.equal(rental.status, 'ACTIVE');
    assert.equal(rental.providerDidId, 'mock-did-fr-001');
    assert.equal(rental.periodStart?.toISOString(), NOW.toISOString());
    assert.equal(rental.periodEnd?.toISOString(), addMonths(NOW, 1).toISOString());
    assert.equal(order.status, 'FULFILLED');
    assert.equal(await prisma.invoice.count({ where: { orderId: fixture.orderId } }), 1);

    // Monthly renewal debits the wallet exactly once at the anniversary.
    const billing = new RentalBillingService(prisma, wallet, rentalAdapter, invoices, () => now);
    now = rental.periodEnd!;
    assert.equal(await billing.renew(fixture.rentalId), 'renewed');
    rental = await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } });
    const walletRow = await prisma.wallet.findUniqueOrThrow({ where: { id: fixture.walletId } });
    assert.equal(rental.status, 'ACTIVE');
    assert.equal(rental.periodEnd?.toISOString(), addMonths(NOW, 2).toISOString());
    assert.equal(walletRow.available.toFixed(2), '9.00');
    assert.equal(await prisma.walletLedger.count({ where: { walletId: fixture.walletId, type: 'DEBIT' } }), 1);

    // A paid, non-cancelled rental is never released.
    assert.equal(await billing.release(fixture.rentalId), 'skipped');
    assert.equal((await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } })).status, 'ACTIVE');

    // Cancelling stops the next renewal and releases only after the paid period.
    await billing.setCancelAtPeriodEnd(fixture.orderId, true, null);
    assert.equal(await billing.release(fixture.rentalId), 'skipped');
    now = rental.periodEnd!;
    assert.equal(await billing.release(fixture.rentalId), 'released');

    rental = await prisma.rentalSubscription.findUniqueOrThrow({ where: { id: fixture.rentalId } });
    order = await prisma.order.findUniqueOrThrow({ where: { id: fixture.orderId } });
    assert.equal(rental.status, 'RELEASED');
    assert.equal(order.status, 'FULFILLED', 'releasing a number does not rewrite the paid order');
    assert.equal((await prisma.numberAssignment.findUniqueOrThrow({ where: { id: fixture.assignmentId } })).status, 'RELEASED');
    assert.equal((await prisma.phoneNumber.findUniqueOrThrow({ where: { id: fixture.phoneNumberId } })).status, 'RELEASED');
  } finally {
    await cleanupRental(fixture);
  }
});

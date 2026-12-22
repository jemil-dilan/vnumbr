import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import '../src/config/env.js';
import { CustomerService } from '../src/customer/customer.service.js';
import { createMockFxService } from './helpers/mock-fx.js';
import { WalletService } from '../src/wallet/wallet.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import type { AuthContext } from '../src/auth/auth.types.js';

const prisma = new PrismaService();
const service = new CustomerService(prisma, createMockFxService());
const walletService = new WalletService(prisma, createMockFxService());
after(async () => { await prisma.$disconnect(); });

// Anchored to the real clock: the rentals below create their order at "now",
// so a frozen past date would make that order newer than the synthetic ones.
const NOW = new Date();
const DAY = 24 * 60 * 60_000;

function auth(customerId: string): AuthContext {
  return { userId: randomUUID(), sessionId: randomUUID(), customerId, roles: [], globalRoles: [], transport: 'cookie' };
}

async function createCustomer(label: string) {
  return prisma.customer.create({ data: { name: `${label} ${randomUUID()}` } });
}

async function addRental(customerId: string, options: { status: 'ACTIVE' | 'PAYMENT_DUE'; periodEnd: Date; cancelAtPeriodEnd?: boolean }) {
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
      lastSyncedAt: NOW,
    },
  });
  const phoneNumber = await prisma.phoneNumber.create({
    data: {
      providerNumberId: providerNumber.id,
      phoneE164: providerNumber.phoneE164,
      countryCode: 'FR',
      type: 'MOBILE',
      capabilities: { sms_in: true, voice_in: false },
      status: options.status === 'ACTIVE' ? 'ACTIVE' : 'RELEASED',
    },
  });
  const assignment = await prisma.numberAssignment.create({
    data: {
      customerId,
      phoneNumberId: phoneNumber.id,
      status: options.status === 'ACTIVE' ? 'ACTIVE' : 'RELEASED',
      assignedAt: NOW,
    },
  });
  const order = await prisma.order.create({
    data: {
      orderNumber: `VN-SUM-${randomUUID().slice(0, 8).toUpperCase()}`,
      customerId,
      kind: 'RENTAL',
      status: 'FULFILLED',
      currency: 'EUR',
      subtotal: '5.00',
      tax: '0.00',
      total: '6.00',
      provider: 'DIDWW',
      idempotencyKey: `summary-rental-${randomUUID()}`,
      paidAt: NOW,
      fulfilledAt: NOW,
    },
  });
  const rental = await prisma.rentalSubscription.create({
    data: {
      customerId,
      assignmentId: assignment.id,
      orderId: order.id,
      status: options.status,
      price: '5.00',
      setupAmount: '1.00',
      currency: 'EUR',
      termMonths: 1,
      periodStart: new Date(options.periodEnd.getTime() - 30 * DAY),
      periodEnd: options.periodEnd,
      cancelAtPeriodEnd: options.cancelAtPeriodEnd ?? false,
      providerDidId: `did-${randomUUID()}`,
    },
  });
  return { providerId: provider.id, providerNumberId: providerNumber.id, phoneNumberId: phoneNumber.id, orderId: order.id, rentalId: rental.id };
}

async function cleanupCustomer(customerId: string) {
  const assignments = await prisma.numberAssignment.findMany({
    where: { customerId },
    select: { phoneNumber: { select: { id: true, providerNumber: { select: { id: true, providerId: true } } } } },
  });
  const phoneIds = assignments.map((assignment) => assignment.phoneNumber.id);
  const providerNumberIds = assignments.map((assignment) => assignment.phoneNumber.providerNumber.id);
  const providerIds = assignments.map((assignment) => assignment.phoneNumber.providerNumber.providerId);

  await prisma.invoice.deleteMany({ where: { customerId } });
  await prisma.payment.deleteMany({ where: { customerId } });
  await prisma.notification.deleteMany({ where: { customerId } });
  await prisma.auditLog.deleteMany({ where: { customerId } });
  await prisma.order.deleteMany({ where: { customerId } }); // cascades InstantOrder/OrderEvent
  await prisma.rentalSubscription.deleteMany({ where: { customerId } });
  await prisma.numberAssignment.deleteMany({ where: { customerId } });
  await prisma.phoneNumber.deleteMany({ where: { id: { in: phoneIds } } });
  await prisma.providerNumber.deleteMany({ where: { id: { in: providerNumberIds } } });
  await prisma.provider.deleteMany({ where: { id: { in: providerIds } } });
  await prisma.walletLedger.deleteMany({ where: { wallet: { customerId } } });
  await prisma.wallet.deleteMany({ where: { customerId } });
  await prisma.customer.deleteMany({ where: { id: customerId } });
}

test('a new account gets zero balances, an empty dashboard, and a first-run checklist', async () => {
  const customer = await createCustomer('Summary new');
  try {
    const summary = await service.summary(auth(customer.id));

    assert.equal(summary.customer.id, customer.id);
    assert.equal(summary.displayCurrency, 'EUR');
    // D-019: single EUR wallet
    assert.deepEqual(summary.wallets.map((wallet) => wallet.currency), ['EUR']);
    assert.ok(summary.wallets.every((wallet) => wallet.available === '0.00' && wallet.reserved === '0.00' && !wallet.exists));
    assert.deepEqual(summary.counts, { activeNumbers: 0, activeRentals: 0, unreadNotifications: 0 });
    assert.deepEqual(summary.activeRentals, []);
    assert.deepEqual(summary.recentOrders, []);
    assert.deepEqual(summary.notifications, []);
    assert.equal(summary.onboarding.completed, 1);
    assert.equal(summary.onboarding.total, 4);
    assert.deepEqual(summary.onboarding.steps.filter((step) => step.done).map((step) => step.key), ['workspace']);
    assert.deepEqual(summary.quickActions.map((action) => action.key), ['top_up', 'first_instant', 'first_rental']);
  } finally {
    await cleanupCustomer(customer.id);
  }
});

test('the summary is scoped to the session tenant and surfaces the next action', async () => {
  const customerA = await createCustomer('Summary A');
  const customerB = await createCustomer('Summary B');
  try {
    const walletA = await prisma.wallet.create({ data: { customerId: customerA.id, currency: 'EUR', available: '12.50' } });
    const rentalA = await addRental(customerA.id, { status: 'ACTIVE', periodEnd: new Date(NOW.getTime() + 9 * DAY), cancelAtPeriodEnd: true });
    const dueA = await addRental(customerA.id, { status: 'PAYMENT_DUE', periodEnd: new Date(NOW.getTime() - DAY) });

    const orders: string[] = [];
    for (let index = 0; index < 6; index += 1) {
      const order = await prisma.order.create({
        data: {
          orderNumber: `VN-ORD-${index}-${randomUUID().slice(0, 6).toUpperCase()}`,
          customerId: customerA.id,
          kind: 'INSTANT',
          status: index === 0 ? 'FULFILLED' : 'CANCELLED',
          currency: 'EUR',
          subtotal: '1.00',
          tax: '0.00',
          total: '1.00',
          provider: 'PVACODES',
          idempotencyKey: `summary-order-${index}-${randomUUID()}`,
          paidAt: NOW,
          createdAt: new Date(NOW.getTime() + index * DAY),
        },
      });
      orders.push(order.id);
    }
    const delivered = await prisma.instantOrder.create({
      data: {
        orderId: orders[0],
        customerId: customerA.id,
        countryCode: 'FR',
        countryName: 'France',
        appName: 'WhatsApp',
        status: 'CODE_RECEIVED',
        phoneE164: '+33639980101',
        timeoutAt: new Date(NOW.getTime() + 20 * 60_000),
      },
    });
    assert.ok(delivered.id);

    await prisma.notification.createMany({
      data: [
        { customerId: customerA.id, kind: 'TEST', title: 'Latest', body: 'A', createdAt: new Date(NOW.getTime() + 2_000) },
        { customerId: customerA.id, kind: 'TEST', title: 'Unread', body: 'A', createdAt: new Date(NOW.getTime() + 1_000) },
      ],
    });

    const walletB = await prisma.wallet.create({ data: { customerId: customerB.id, currency: 'EUR', available: '99.00' } });
    const orderB = await prisma.order.create({
      data: {
        orderNumber: `VN-B-${randomUUID().slice(0, 8).toUpperCase()}`,
        customerId: customerB.id,
        kind: 'INSTANT',
        status: 'PAID',
        currency: 'EUR',
        subtotal: '1.00',
        tax: '0.00',
        total: '1.00',
        provider: 'PVACODES',
        idempotencyKey: `summary-b-${randomUUID()}`,
      },
    });
    const notificationB = await prisma.notification.create({ data: { customerId: customerB.id, kind: 'TEST', title: 'B only', body: 'B' } });

    const summary = await service.summary(auth(customerA.id));

    assert.equal(summary.customer.id, customerA.id);
    assert.equal(summary.wallets.find((wallet) => wallet.currency === 'EUR')?.available, '12.50');
    assert.equal(summary.counts.activeNumbers, 1);
    assert.equal(summary.counts.activeRentals, 1);
    assert.equal(summary.counts.unreadNotifications, 2);
    assert.equal(summary.activeRentals.length, 1);
    assert.equal(summary.activeRentals[0].id, rentalA.rentalId);
    const phoneA = await prisma.phoneNumber.findUniqueOrThrow({ where: { id: rentalA.phoneNumberId } });
    assert.equal(summary.activeRentals[0].phoneE164, phoneA.phoneE164);
    assert.equal(summary.activeRentals[0].cancelAtPeriodEnd, true);
    assert.equal(summary.recentOrders.length, 5);
    assert.equal(summary.recentOrders[0].id, orders[5], 'most recent order first');
    assert.ok(!summary.recentOrders.some((order) => order.id === orderB.id));
    assert.equal(summary.notifications.length, 2);
    assert.ok(!summary.notifications.some((notification) => notification.id === notificationB.id));
    assert.equal(summary.onboarding.completed, 4);
    assert.equal(summary.quickActions[0].key, 'pay_rental');
    assert.ok(summary.quickActions[0].href.includes(dueA.orderId));
    assert.ok(!summary.quickActions.some((action) => action.key === 'top_up'));

    // The other tenant's data never leaks through the same service call.
    const summaryB = await service.summary(auth(customerB.id));
    assert.equal(summaryB.customer.id, customerB.id);
    assert.equal(summaryB.wallets.find((wallet) => wallet.currency === 'EUR')?.available, '99.00');
    assert.ok(!summaryB.recentOrders.some((order) => order.id === orders[0] || order.id === orders[5]));
    assert.ok(!summaryB.notifications.some((notification) => notification.title === 'Latest'));

    assert.ok(walletA.id && walletB.id && dueA.rentalId);
  } finally {
    await cleanupCustomer(customerA.id);
    await cleanupCustomer(customerB.id);
  }
});

test('a canceled rental still appears until it is released, and a paid one is not reported as payment due', async () => {
  const customer = await createCustomer('Summary cancel');
  try {
    const rental = await addRental(customer.id, { status: 'ACTIVE', periodEnd: new Date(NOW.getTime() + 3 * DAY), cancelAtPeriodEnd: true });
    const summary = await service.summary(auth(customer.id));
    assert.equal(summary.activeRentals.length, 1);
    assert.equal(summary.activeRentals[0].id, rental.rentalId);
    assert.ok(summary.quickActions.some((action) => action.key === 'top_up'));
    assert.ok(!summary.quickActions.some((action) => action.key === 'pay_rental'));
  } finally {
    await cleanupCustomer(customer.id);
  }
});

test('the display currency follows the customer preference, else the platform default', async () => {
  const customer = await createCustomer('Summary currency');
  // updatePreferences writes an audit entry: the actor must be a real user.
  const user = await prisma.user.create({
    data: {
      email: `currency-${randomUUID()}@test.local`,
      name: 'Currency Test',
      passwordHash: 'test-hash',
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
    },
  });
  const owner = { ...auth(customer.id), userId: user.id };
  try {
    const preferred = await service.updatePreferences(owner, { currency: 'XAF' });
    assert.deepEqual(preferred, { displayCurrency: 'XAF' });

    const summary = await service.summary(owner);
    assert.equal(summary.customer.preferredCurrency, 'XAF');
    assert.equal(summary.displayCurrency, 'XAF');
    // D-019: single wallet, converted to customer's display currency (XAF)
    assert.deepEqual(summary.wallets.map((wallet) => wallet.currency), ['XAF']);

    const wallets = await walletService.listWallets(customer.id);
    assert.equal(wallets.displayCurrency, 'XAF');
    // WalletService.listWallets returns the base currency (EUR) wallet
    assert.deepEqual(wallets.wallets.map((wallet) => wallet.currency), ['EUR']);

    // An unsupported currency never silently replaces the preference.
    await assert.rejects(() => service.updatePreferences(owner, { currency: 'GBP' }));
    const unchanged = await service.summary(owner);
    assert.equal(unchanged.displayCurrency, 'XAF');
  } finally {
    await cleanupCustomer(customer.id);
    await prisma.user.delete({ where: { id: user.id } });
  }
});

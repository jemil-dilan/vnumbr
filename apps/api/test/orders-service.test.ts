import assert from 'node:assert/strict';
import test from 'node:test';
import { ConflictException } from '@nestjs/common';
import '../src/config/env.js';
import type { AuthContext } from '../src/auth/auth.types.js';
import { OrdersService } from '../src/orders/orders.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import type { WalletService } from '../src/wallet/wallet.service.js';
import type { InstantCatalogService } from '../src/catalog/instant-catalog.service.js';
import type { RentalCatalogService } from '../src/catalog/rental-catalog.service.js';

const customerId = '00000000-0000-4000-8000-000000000001';
const catalogItemId = '00000000-0000-4000-8000-000000000002';
const auth: AuthContext = {
  userId: '00000000-0000-4000-8000-000000000003',
  sessionId: 'session',
  customerId,
  roles: [],
  globalRoles: [],
  transport: 'cookie',
};

function existingOrder(currency = 'EUR', itemId = catalogItemId) {
  const now = new Date('2026-12-07T00:00:00.000Z');
  return {
    id: '00000000-0000-4000-8000-000000000004',
    orderNumber: 'VN-2026-AABBCCDD',
    customerId,
    kind: 'INSTANT' as const,
    status: 'AWAITING_PAYMENT' as const,
    currency,
    subtotal: '1.00',
    tax: '0.00',
    total: '1.00',
    provider: 'PVACODES',
    providerReference: null,
    idempotencyKey: 'order-key-1234',
    expiresAt: null,
    paidAt: null,
    fulfilledAt: null,
    metadata: { catalogItemId: itemId },
    createdAt: now,
    updatedAt: now,
    items: [],
    orderEvents: [],
  };
}

function service(order: ReturnType<typeof existingOrder>) {
  let reads = 0;
  const prisma = {
    order: { findFirst: async () => { reads += 1; return order; } },
    $transaction: async () => { throw new Error('A replay must not create another order.'); },
  } as unknown as PrismaService;
  const catalog = { quote: async () => { throw new Error('A replay must not re-quote.'); } } as unknown as InstantCatalogService;
  const unused = {} as WalletService;
  const rental = {} as RentalCatalogService;
  return { orders: new OrdersService(prisma, unused, catalog, rental), reads: () => reads };
}

test('same tenant and idempotency key replay the existing order', async () => {
  const fixture = service(existingOrder());
  const request = { catalogItemId, currency: 'EUR', idempotencyKey: 'order-key-1234' };
  const first = await fixture.orders.createInstant(auth, request);
  const replay = await fixture.orders.createInstant(auth, request);
  assert.equal(first.id, replay.id);
  assert.deepEqual(replay.timeline, []);
  assert.equal(fixture.reads(), 2);
});

test('reusing an idempotency key for another catalog item or currency conflicts', async () => {
  const fixture = service(existingOrder());
  await assert.rejects(
    fixture.orders.createInstant(auth, { catalogItemId, currency: 'USD', idempotencyKey: 'order-key-1234' }),
    ConflictException,
  );
  await assert.rejects(
    fixture.orders.createInstant(auth, { catalogItemId: '00000000-0000-4000-8000-000000000005', currency: 'EUR', idempotencyKey: 'order-key-1234' }),
    ConflictException,
  );
});

test('insufficient wallet balance rejects instant order before order creation', async () => {
  let reserved = false;
  let txCalled = false;
  const prisma = {
    order: { findFirst: async () => null },
    $transaction: async () => { txCalled = true; throw new Error('must not run'); },
  } as unknown as PrismaService;
  const catalog = {
    quote: async () => ({
      pricing: { breakdown: { subtotal: '2.00', tax: '0.00', total: '2.00' }, providerCost: { amount: '1.00' } },
      snapshot: {},
      countryName: 'France',
      appName: 'WhatsApp',
    }),
  } as unknown as InstantCatalogService;
  const wallet = {
    reserve: async () => { reserved = true; throw new ConflictException('Solde disponible insuffisant.'); },
  } as unknown as WalletService;
  const orders = new OrdersService(prisma, wallet, catalog, {} as RentalCatalogService);

  await assert.rejects(
    orders.createInstant(auth, { catalogItemId, currency: 'EUR', idempotencyKey: 'new-order-key-1' }),
    (err: unknown) => err instanceof ConflictException && /Solde disponible insuffisant/.test(err.message),
  );
  assert.equal(reserved, true);
  assert.equal(txCalled, false);
});

test('tampered expectedTotal is rejected by server-side quote', async () => {
  let reserveCalled = false;
  const prisma = {
    order: { findFirst: async () => null },
    $transaction: async () => { throw new Error('must not run'); },
  } as unknown as PrismaService;
  const catalog = {
    quote: async (args: { expectedTotal?: unknown }) => {
      if (args.expectedTotal !== undefined) throw new ConflictException('Le prix a changé. Rechargez le devis.');
      return {
        pricing: { breakdown: { subtotal: '2.00', tax: '0.00', total: '2.00' }, providerCost: { amount: '1.00' } },
        snapshot: {},
        countryName: 'France',
        appName: 'WhatsApp',
      };
    },
  } as unknown as InstantCatalogService;
  const wallet = { reserve: async () => { reserveCalled = true; } } as unknown as WalletService;
  const orders = new OrdersService(prisma, wallet, catalog, {} as RentalCatalogService);

  await assert.rejects(
    orders.createInstant(auth, { catalogItemId, currency: 'EUR', idempotencyKey: 'new-order-key-2', expectedTotal: '0.01' }),
    ConflictException,
  );
  assert.equal(reserveCalled, false);
});

test('invalid currency is rejected before reserving funds', async () => {
  let reserveCalled = false;
  const prisma = { order: { findFirst: async () => null } } as unknown as PrismaService;
  const catalog = { quote: async () => { throw new Error('must not quote'); } } as unknown as InstantCatalogService;
  const wallet = { reserve: async () => { reserveCalled = true; } } as unknown as WalletService;
  const orders = new OrdersService(prisma, wallet, catalog, {} as RentalCatalogService);

  await assert.rejects(
    orders.createInstant(auth, { catalogItemId, currency: 'BTC', idempotencyKey: 'new-order-key-3' }),
  );
  assert.equal(reserveCalled, false);
});

test('customer order detail hides provider identity and provider references', async () => {
  const now = new Date('2026-12-07T00:00:00.000Z');
  const order = {
    ...existingOrder(),
    status: 'FULFILLED' as const,
    provider: 'DIDWW',
    providerReference: 'provider-ref-secret',
    orderEvents: [{
      id: 'event-1',
      orderId: '00000000-0000-4000-8000-000000000004',
      fromStatus: 'PAID' as const,
      toStatus: 'FULFILLED' as const,
      detail: { reason: 'RENTAL_ACTIVATED', providerOrderId: 'provider-order-id' },
      createdAt: now,
    }],
    invoices: [],
    rental: null,
  };
  const prisma = {
    order: { findFirst: async () => order },
  } as unknown as PrismaService;
  const orders = new OrdersService(prisma, {} as WalletService, {} as InstantCatalogService, {} as RentalCatalogService);

  const result = await orders.getOrder(auth, order.id);

  assert.equal(result.provider, null);
  assert.equal(result.providerReference, null);
  assert.deepEqual(result.timeline[0]?.detail, { reason: 'RENTAL_ACTIVATED' });
  assert.equal(JSON.stringify(result).includes('DIDWW'), false);
  assert.equal(JSON.stringify(result).includes('provider-'), false);
});

test('rental: same tenant and idempotency key replay the existing order', async () => {
  const now = new Date('2026-12-07T00:00:00.000Z');
  const order = {
    id: '00000000-0000-4000-8000-000000000014',
    orderNumber: 'VN-2026-RENTA001',
    customerId,
    kind: 'RENTAL' as const,
    status: 'AWAITING_PAYMENT' as const,
    currency: 'EUR',
    subtotal: '10.00',
    tax: '0.00',
    total: '10.00',
    provider: 'DIDWW',
    providerReference: null,
    idempotencyKey: 'rental-key-1234',
    expiresAt: null,
    paidAt: null,
    fulfilledAt: null,
    metadata: { providerNumberId: catalogItemId },
    createdAt: now,
    updatedAt: now,
    items: [],
    orderEvents: [],
  };
  let reads = 0;
  const prisma = {
    order: { findFirst: async () => { reads += 1; return order; } },
    $transaction: async () => { throw new Error('A replay must not create another order.'); },
  } as unknown as PrismaService;
  const catalog = { quote: async () => { throw new Error('A replay must not re-quote.'); } } as unknown as RentalCatalogService;
  const orders = new OrdersService(prisma, {} as WalletService, {} as InstantCatalogService, catalog);
  const request = { providerNumberId: catalogItemId, currency: 'EUR', idempotencyKey: 'rental-key-1234' };
  const first = await orders.createRental(auth, request);
  const replay = await orders.createRental(auth, request);
  assert.equal(first.id, replay.id);
  assert.equal(reads, 2);
});

test('rental: invalid currency is rejected before reserving funds', async () => {
  let reserveCalled = false;
  const prisma = { order: { findFirst: async () => null } } as unknown as PrismaService;
  const catalog = { quote: async () => { throw new Error('must not quote'); } } as unknown as RentalCatalogService;
  const wallet = { reserve: async () => { reserveCalled = true; } } as unknown as WalletService;
  const orders = new OrdersService(prisma, wallet, {} as InstantCatalogService, catalog);
  await assert.rejects(orders.createRental(auth, { providerNumberId: catalogItemId, currency: 'BTC', idempotencyKey: 'rental-key-bad' }));
  assert.equal(reserveCalled, false);
});

test('rental: insufficient wallet balance rejects before order creation', async () => {
  let reserved = false;
  let txCalled = false;
  const prisma = {
    order: { findFirst: async () => null },
    $transaction: async () => { txCalled = true; throw new Error('must not run'); },
  } as unknown as PrismaService;
  const catalog = {
    quote: async () => ({
      firstPayment: { subtotal: '10.00', tax: '0.00', total: '10.00' },
      monthly: { breakdown: { subtotal: '10.00', tax: '0.00', total: '10.00' }, providerCost: { amount: '5.00' } },
      setup: null,
      phoneE164: '+33123456789',
      termMonths: 1,
      snapshot: {},
    }),
  } as unknown as RentalCatalogService;
  const wallet = { reserve: async () => { reserved = true; throw new ConflictException('Solde disponible insuffisant.'); } } as unknown as WalletService;
  const orders = new OrdersService(prisma, wallet, {} as InstantCatalogService, catalog);
  await assert.rejects(
    orders.createRental(auth, { providerNumberId: catalogItemId, currency: 'EUR', idempotencyKey: 'rental-key-low' }),
    (err: unknown) => err instanceof ConflictException && /Solde disponible insuffisant/.test(err.message),
  );
  assert.equal(reserved, true);
  assert.equal(txCalled, false);
});

test('pay: already paid order is returned without charging again', async () => {
  const now = new Date('2026-12-07T00:00:00.000Z');
  const order = {
    id: '00000000-0000-4000-8000-000000000010', orderNumber: 'VN-2026-PAID0001', customerId,
    kind: 'INSTANT' as const, status: 'PAID' as const, currency: 'EUR', subtotal: '1.00', tax: '0.00', total: '1.00',
    provider: 'PVACODES', providerReference: null, idempotencyKey: 'paid-key-1234', expiresAt: null, paidAt: now, fulfilledAt: null,
    metadata: {}, createdAt: now, updatedAt: now, items: [], orderEvents: [],
  };
  let captured = false;
  const prisma = { order: { findFirst: async () => order } } as unknown as PrismaService;
  const wallet = { capture: async () => { captured = true; } } as unknown as WalletService;
  const orders = new OrdersService(prisma, wallet, {} as InstantCatalogService, {} as RentalCatalogService);
  const result = await orders.pay(auth, order.id);
  assert.equal(result.status, 'PAID');
  assert.equal(captured, false);
});

test('pay: cancelled order is rejected', async () => {
  const now = new Date('2026-12-07T00:00:00.000Z');
  const order = {
    id: '00000000-0000-4000-8000-000000000011', orderNumber: 'VN-2026-CANC0001', customerId,
    kind: 'INSTANT' as const, status: 'CANCELLED' as const, currency: 'EUR', subtotal: '1.00', tax: '0.00', total: '1.00',
    provider: 'PVACODES', providerReference: null, idempotencyKey: 'cancel-key-12', expiresAt: null, paidAt: null, fulfilledAt: null,
    metadata: {}, createdAt: now, updatedAt: now, items: [], orderEvents: [],
  };
  const prisma = { order: { findFirst: async () => order } } as unknown as PrismaService;
  const orders = new OrdersService(prisma, {} as WalletService, {} as InstantCatalogService, {} as RentalCatalogService);
  await assert.rejects(orders.pay(auth, order.id), ConflictException);
});

test('pay: expired-by-time order is rejected', async () => {
  const now = new Date('2026-12-07T00:00:00.000Z');
  const order = {
    id: '00000000-0000-4000-8000-000000000012', orderNumber: 'VN-2026-EXP00001', customerId,
    kind: 'INSTANT' as const, status: 'AWAITING_PAYMENT' as const, currency: 'EUR', subtotal: '1.00', tax: '0.00', total: '1.00',
    provider: 'PVACODES', providerReference: null, idempotencyKey: 'exp-key-12345', expiresAt: new Date('2020-01-01T00:00:00.000Z'), paidAt: null, fulfilledAt: null,
    metadata: {}, createdAt: now, updatedAt: now, items: [], orderEvents: [],
  };
  let captured = false;
  const prisma = { order: { findFirst: async () => order } } as unknown as PrismaService;
  const wallet = { capture: async () => { captured = true; } } as unknown as WalletService;
  const orders = new OrdersService(prisma, wallet, {} as InstantCatalogService, {} as RentalCatalogService);
  await assert.rejects(orders.pay(auth, order.id), (err: unknown) => err instanceof ConflictException && /expir/i.test(err.message));
  assert.equal(captured, false);
});

test('cancel: an unpaid order releases the reservation and closes the order', async () => {
  const order = existingOrder();
  const released: Array<Record<string, unknown>> = [];
  const wallet = { release: async (input: Record<string, unknown>) => { released.push(input); } } as unknown as WalletService;
  const events: Array<Record<string, unknown>> = [];
  const audits: Array<Record<string, unknown>> = [];
  const prisma = {
    order: {
      findFirst: async () => order,
      updateMany: async () => ({ count: 1 }),
    },
    orderEvent: { create: async (args: { data: Record<string, unknown> }) => { events.push(args.data); } },
    auditLog: { create: async (args: { data: Record<string, unknown> }) => { audits.push(args.data); return {}; } },
  } as unknown as PrismaService;
  const orders = new OrdersService(prisma, wallet, {} as InstantCatalogService, {} as RentalCatalogService);

  const result = await orders.cancelInstant(auth, order.id);
  assert.equal(result.outcome, 'refunded');
  assert.equal(released.length, 1);
  assert.equal(released[0]!['idempotencyKey'], `order-release:${order.idempotencyKey}`);
  assert.equal(released[0]!['referenceId'], order.id);
  assert.equal(events.length, 1);
  assert.equal(events[0]!['toStatus'], 'CANCELLED');
  assert.equal(audits.length, 1);
  assert.equal(audits[0]!['action'], 'ORDER_CANCELLED');
});

test('cancel: an already-cancelled order is idempotent and releases nothing new', async () => {
  const order = { ...existingOrder(), status: 'CANCELLED' as const };
  const wallet = { release: async () => { throw new Error('must not be called'); } } as unknown as WalletService;
  let updates = 0;
  const prisma = {
    order: {
      findFirst: async () => order,
      updateMany: async () => { updates += 1; return { count: 0 }; },
    },
    orderEvent: { create: async () => { throw new Error('must not create an event'); } },
    auditLog: { create: async () => { throw new Error('must not audit'); } },
  } as unknown as PrismaService;
  const orders = new OrdersService(prisma, wallet, {} as InstantCatalogService, {} as RentalCatalogService);

  const result = await orders.cancelInstant(auth, order.id);
  assert.equal(result.outcome, 'refunded');
  assert.equal(updates, 0);
});

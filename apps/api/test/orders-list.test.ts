import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import '../src/config/env.js';
import type { AuthContext } from '../src/auth/auth.types.js';
import { OrdersService } from '../src/orders/orders.service.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import type { WalletService } from '../src/wallet/wallet.service.js';
import type { InstantCatalogService } from '../src/catalog/instant-catalog.service.js';
import type { RentalCatalogService } from '../src/catalog/rental-catalog.service.js';

const prisma = new PrismaService();
const service = new OrdersService(prisma, {} as WalletService, {} as InstantCatalogService, {} as RentalCatalogService);
after(async () => { await prisma.$disconnect(); });

const NOW = new Date('2026-12-08T12:00:00.000Z');

function auth(customerId: string): AuthContext {
  return { userId: randomUUID(), sessionId: randomUUID(), customerId, roles: [], globalRoles: [], transport: 'cookie' };
}

async function createCustomer(label: string) {
  return prisma.customer.create({ data: { name: `${label} ${randomUUID()}` } });
}

async function createOrder(customerId: string, options: { status: 'PAID' | 'FULFILLED' | 'CANCELLED'; kind?: 'INSTANT' | 'RENTAL'; orderNumber?: string; createdAt?: Date; total?: string }) {
  const kind = options.kind ?? 'INSTANT';
  const order = await prisma.order.create({
    data: {
      orderNumber: options.orderNumber ?? `VN-LST-${randomUUID().slice(0, 8).toUpperCase()}`,
      customerId,
      kind,
      status: options.status,
      currency: 'EUR',
      subtotal: options.total ?? '1.00',
      tax: '0.00',
      total: options.total ?? '1.00',
      provider: kind === 'RENTAL' ? 'DIDWW' : 'PVACODES',
      idempotencyKey: `list-${randomUUID()}`,
      paidAt: NOW,
      createdAt: options.createdAt ?? NOW,
    },
  });
  return order;
}

async function attachRental(customerId: string, orderId: string) {
  const provider = await prisma.provider.create({ data: { name: `DIDWW-${randomUUID()}`, enabled: true } });
  const providerNumber = await prisma.providerNumber.create({
    data: {
      providerId: provider.id,
      providerNumberId: `did-${randomUUID()}`,
      providerSkuId: `sku-${randomUUID()}`,
      phoneE164: '+33639984001',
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
      phoneE164: '+33639984001',
      countryCode: 'FR',
      type: 'MOBILE',
      capabilities: { sms_in: true, voice_in: false },
      status: 'ACTIVE',
    },
  });
  const assignment = await prisma.numberAssignment.create({
    data: { customerId, phoneNumberId: phoneNumber.id, status: 'ACTIVE', assignedAt: NOW },
  });
  const rental = await prisma.rentalSubscription.create({
    data: {
      customerId,
      assignmentId: assignment.id,
      orderId,
      status: 'ACTIVE',
      price: '5.00',
      setupAmount: '1.00',
      currency: 'EUR',
      termMonths: 1,
      periodStart: NOW,
      periodEnd: new Date('2027-01-08T12:00:00.000Z'),
      cancelAtPeriodEnd: true,
    },
  });
  return { providerId: provider.id, providerNumberId: providerNumber.id, phoneNumberId: phoneNumber.id, assignmentId: assignment.id, rentalId: rental.id };
}

async function cleanupCustomer(customerId: string) {
  const assignments = await prisma.numberAssignment.findMany({
    where: { customerId },
    select: { phoneNumber: { select: { id: true, providerNumber: { select: { id: true, providerId: true } } } } },
  });
  await prisma.invoice.deleteMany({ where: { customerId } });
  await prisma.rentalSubscription.deleteMany({ where: { customerId } });
  await prisma.order.deleteMany({ where: { customerId } });
  await prisma.numberAssignment.deleteMany({ where: { customerId } });
  await prisma.phoneNumber.deleteMany({ where: { id: { in: assignments.map((assignment) => assignment.phoneNumber.id) } } });
  await prisma.providerNumber.deleteMany({ where: { id: { in: assignments.map((assignment) => assignment.phoneNumber.providerNumber.id) } } });
  await prisma.provider.deleteMany({ where: { id: { in: assignments.map((assignment) => assignment.phoneNumber.providerNumber.providerId) } } });
  await prisma.customer.deleteMany({ where: { id: customerId } });
}

test('the order list is tenant scoped, newest first and filterable', async () => {
  const customerA = await createCustomer('Orders A');
  const customerB = await createCustomer('Orders B');
  try {
    const paid = await createOrder(customerA.id, { status: 'PAID', orderNumber: 'VN-AAA-0001', createdAt: new Date(NOW.getTime() - 3_000) });
    const fulfilled = await createOrder(customerA.id, { status: 'FULFILLED', orderNumber: 'VN-BBB-0002', createdAt: new Date(NOW.getTime() - 2_000) });
    const rentalOrder = await createOrder(customerA.id, { status: 'FULFILLED', kind: 'RENTAL', orderNumber: 'VN-CCC-0003', createdAt: new Date(NOW.getTime() - 1_000) });
    const rental = await attachRental(customerA.id, rentalOrder.id);
    const other = await createOrder(customerB.id, { status: 'PAID', orderNumber: 'VN-ZZZ-9999' });

    const all = await service.listOrders(auth(customerA.id), {});
    assert.equal(all.total, 3);
    assert.deepEqual(all.items.map((order) => order.orderNumber), ['VN-CCC-0003', 'VN-BBB-0002', 'VN-AAA-0001']);
    assert.ok(!all.items.some((order) => order.id === other.id));
    const listedRental = all.items.find((order) => order.id === rentalOrder.id);
    assert.deepEqual(listedRental?.rental, {
      status: 'ACTIVE',
      phoneE164: '+33639984001',
      periodEnd: '2027-01-08T12:00:00.000Z',
      cancelAtPeriodEnd: true,
    });

    const instant = await service.listOrders(auth(customerA.id), { kind: 'instant' });
    assert.equal(instant.total, 2);
    assert.ok(instant.items.every((order) => order.kind === 'INSTANT'));

    const paidOnly = await service.listOrders(auth(customerA.id), { status: 'PAID' });
    assert.equal(paidOnly.total, 1);
    assert.equal(paidOnly.items[0].id, paid.id);

    const searched = await service.listOrders(auth(customerA.id), { q: 'bbb' });
    assert.equal(searched.total, 1);
    assert.equal(searched.items[0].id, fulfilled.id);

    const pageOne = await service.listOrders(auth(customerA.id), { pageSize: '2', page: '1' });
    const pageTwo = await service.listOrders(auth(customerA.id), { pageSize: '2', page: '2' });
    assert.equal(pageOne.items.length, 2);
    assert.equal(pageTwo.items.length, 1);
    assert.equal(pageOne.total, 3);

    await assert.rejects(() => service.listOrders(auth(customerA.id), { kind: 'UNKNOWN' }), /Filtre de type de commande invalide/);
    await assert.rejects(() => service.listOrders(auth(customerA.id), { status: 'DONE' }), /Filtre de statut de commande invalide/);
    assert.ok(rental.rentalId && rental.assignmentId);
  } finally {
    await cleanupCustomer(customerA.id);
    await cleanupCustomer(customerB.id);
  }
});

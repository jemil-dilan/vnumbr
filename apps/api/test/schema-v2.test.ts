import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import '../src/config/env.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const prisma = new PrismaService();

after(async () => { await prisma.$disconnect(); });

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002';
}

test('the partial unique index blocks a second active assignment for one number', async () => {
  const suffix = randomUUID();
  const customerId = (await prisma.customer.create({ data: { name: `Assignment test ${suffix}` } })).id;
  let providerId: string | undefined;
  let providerNumberId: string | undefined;
  let phoneNumberId: string | undefined;

  try {
    providerId = (await prisma.provider.create({ data: { name: `PVACODES-${suffix}` } })).id;
    providerNumberId = (await prisma.providerNumber.create({ data: {
      providerId,
      providerNumberId: `number-${suffix}`,
      phoneE164: `+336${suffix.replace(/\D/g, '').slice(0, 8).padEnd(8, '0')}`,
      countryCode: 'FR',
      providerType: 'mobile',
      capabilities: {},
      availability: 'AVAILABLE',
      lastSyncedAt: new Date(),
    } })).id;
    phoneNumberId = (await prisma.phoneNumber.create({ data: {
      providerNumberId,
      phoneE164: `+337${suffix.replace(/\D/g, '').slice(0, 8).padEnd(8, '0')}`,
      countryCode: 'FR',
      type: 'MOBILE',
      capabilities: {},
    } })).id;

    await prisma.numberAssignment.create({ data: { customerId, phoneNumberId, status: 'ACTIVE' } });

    await assert.rejects(
      prisma.numberAssignment.create({ data: { customerId, phoneNumberId, status: 'ACTIVE' } }),
      isUniqueViolation,
    );

    const released = await prisma.numberAssignment.create({ data: { customerId, phoneNumberId, status: 'RELEASED' } });
    assert.equal(released.status, 'RELEASED');
  } finally {
    if (phoneNumberId) {
      await prisma.numberAssignment.deleteMany({ where: { phoneNumberId } });
      await prisma.phoneNumber.deleteMany({ where: { id: phoneNumberId } });
    }
    if (providerNumberId) await prisma.providerNumber.deleteMany({ where: { id: providerNumberId } });
    if (providerId) await prisma.provider.deleteMany({ where: { id: providerId } });
    await prisma.customer.deleteMany({ where: { id: customerId } });
  }
});

test('a wallet is unique per customer and currency and the ledger is idempotent', async () => {
  const suffix = randomUUID();
  const customerId = (await prisma.customer.create({ data: { name: `Wallet test ${suffix}` } })).id;
  let walletId: string | undefined;

  try {
    walletId = (await prisma.wallet.create({ data: { customerId, currency: 'EUR' } })).id;

    await assert.rejects(
      prisma.wallet.create({ data: { customerId, currency: 'EUR' } }),
      isUniqueViolation,
    );

    const key = `ledger-${suffix}`;
    await prisma.walletLedger.create({ data: {
      walletId,
      type: 'TOP_UP',
      amount: '10.00',
      availableAfter: '10.00',
      reservedAfter: '0.00',
      idempotencyKey: key,
    } });

    await assert.rejects(
      prisma.walletLedger.create({ data: {
        walletId,
        type: 'TOP_UP',
        amount: '10.00',
        availableAfter: '20.00',
        reservedAfter: '0.00',
        idempotencyKey: key,
      } }),
      isUniqueViolation,
    );
  } finally {
    if (walletId) {
      await prisma.walletLedger.deleteMany({ where: { walletId } });
      await prisma.wallet.deleteMany({ where: { id: walletId } });
    }
    await prisma.customer.deleteMany({ where: { id: customerId } });
  }
});

test('orders are idempotent by key and unique by order number', async () => {
  const suffix = randomUUID();
  const customerId = (await prisma.customer.create({ data: { name: `Order test ${suffix}` } })).id;
  const orderNumber = `VN-TEST-${suffix}`;
  const idempotencyKey = `order-${suffix}`;

  try {
    await prisma.order.create({ data: {
      orderNumber,
      customerId,
      kind: 'INSTANT',
      currency: 'EUR',
      subtotal: '1.50',
      total: '1.50',
      idempotencyKey,
    } });

    await assert.rejects(
      prisma.order.create({ data: {
        orderNumber: `VN-OTHER-${suffix}`,
        customerId,
        kind: 'INSTANT',
        currency: 'EUR',
        subtotal: '1.50',
        total: '1.50',
        idempotencyKey,
      } }),
      isUniqueViolation,
    );

    await assert.rejects(
      prisma.order.create({ data: {
        orderNumber,
        customerId,
        kind: 'INSTANT',
        currency: 'EUR',
        subtotal: '1.50',
        total: '1.50',
        idempotencyKey: `other-${suffix}`,
      } }),
      isUniqueViolation,
    );
  } finally {
    await prisma.order.deleteMany({ where: { customerId } });
    await prisma.customer.deleteMany({ where: { id: customerId } });
  }
});

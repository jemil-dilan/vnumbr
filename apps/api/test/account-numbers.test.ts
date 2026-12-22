import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after } from 'node:test';
import '../src/config/env.js';
import { CustomerService } from '../src/customer/customer.service.js';
import { createMockFxService } from './helpers/mock-fx.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import type { AuthContext } from '../src/auth/auth.types.js';

const prisma = new PrismaService();
const service = new CustomerService(prisma, createMockFxService());
after(async () => { await prisma.$disconnect(); });

const NOW = new Date('2026-12-08T12:00:00.000Z');

function auth(customerId: string): AuthContext {
  return { userId: randomUUID(), sessionId: randomUUID(), customerId, roles: [], globalRoles: [], transport: 'cookie' };
}

async function createCustomer(label: string) {
  return prisma.customer.create({ data: { name: `${label} ${randomUUID()}` } });
}

interface NumberFixture {
  providerId: string;
  providerNumberId: string;
  phoneNumberId: string;
  assignmentId: string;
  orderId?: string;
  rentalId?: string;
  invoiceId?: string;
  caseId?: string;
  phoneE164: string;
}

async function createNumber(
  customerId: string,
  options: {
    countryCode?: string;
    phoneE164: string;
    status: 'ACTIVE' | 'RELEASED' | 'SUSPENDED';
    registrationRequired?: boolean;
    createdAt?: Date;
    rentalStatus?: 'ACTIVE' | 'PAYMENT_DUE' | 'RELEASED';
    periodEnd?: Date;
    cancelAtPeriodEnd?: boolean;
    withOrder?: boolean;
    withInvoice?: boolean;
    verification?: { status: 'PENDING' | 'APPROVED' | 'REJECTED'; documents: Array<{ type: string; status: 'PENDING' | 'APPROVED' | 'REJECTED'; rejectionReason?: string }> };
  },
): Promise<NumberFixture> {
  const countryCode = options.countryCode ?? 'FR';
  const provider = await prisma.provider.create({ data: { name: `DIDWW-${randomUUID()}`, enabled: true } });
  const providerNumber = await prisma.providerNumber.create({
    data: {
      providerId: provider.id,
      providerNumberId: `did-${randomUUID()}`,
      providerSkuId: `sku-${randomUUID()}`,
      phoneE164: options.phoneE164,
      countryCode,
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
      phoneE164: options.phoneE164,
      countryCode,
      type: 'MOBILE',
      capabilities: { sms_in: true, voice_in: false },
      status: options.status,
    },
  });
  const assignment = await prisma.numberAssignment.create({
    data: {
      customerId,
      phoneNumberId: phoneNumber.id,
      status: options.status,
      assignedAt: NOW,
      releasedAt: options.status === 'RELEASED' ? NOW : null,
      createdAt: options.createdAt ?? NOW,
    },
  });

  const fixture: NumberFixture = {
    providerId: provider.id,
    providerNumberId: providerNumber.id,
    phoneNumberId: phoneNumber.id,
    assignmentId: assignment.id,
    phoneE164: options.phoneE164,
  };

  if (options.rentalStatus) {
    let orderId: string | undefined;
    if (options.withOrder) {
      const order = await prisma.order.create({
        data: {
          orderNumber: `VN-NUM-${randomUUID().slice(0, 8).toUpperCase()}`,
          customerId,
          kind: 'RENTAL',
          status: 'FULFILLED',
          currency: 'EUR',
          subtotal: '5.00',
          tax: '0.00',
          total: '6.00',
          provider: 'DIDWW',
          idempotencyKey: `numbers-${randomUUID()}`,
          paidAt: NOW,
          fulfilledAt: NOW,
        },
      });
      orderId = order.id;
      fixture.orderId = order.id;
    }
    const rental = await prisma.rentalSubscription.create({
      data: {
        customerId,
        assignmentId: assignment.id,
        orderId,
        status: options.rentalStatus,
        price: '5.00',
        setupAmount: '1.00',
        currency: 'EUR',
        termMonths: 1,
        periodStart: new Date(NOW.getTime() - 30 * 24 * 60 * 60_000),
        periodEnd: options.periodEnd ?? new Date(NOW.getTime() + 3 * 24 * 60 * 60_000),
        cancelAtPeriodEnd: options.cancelAtPeriodEnd ?? false,
        providerDidId: `did-${randomUUID()}`,
        lastRenewedAt: NOW,
        lastRenewalError: null,
      },
    });
    fixture.rentalId = rental.id;

    if (orderId && options.withInvoice) {
      const invoice = await prisma.invoice.create({
        data: {
          customerId,
          orderId,
          invoiceNumber: `VN-${new Date().getUTCFullYear()}-${randomUUID().slice(0, 6).toUpperCase()}`,
          status: 'ISSUED',
          total: '6.00',
          currency: 'EUR',
          issuedAt: NOW,
        },
      });
      fixture.invoiceId = invoice.id;
    }
  }

  if (options.verification) {
    const verificationCase = await prisma.verificationCase.create({
      data: {
        customerId,
        countryCode,
        providerName: 'DIDWW',
        requiredDocumentTypes: ['IDENTITY', 'ADDRESS_PROOF'],
        status: options.verification.status,
        decidedAt: options.verification.status === 'PENDING' ? null : NOW,
      },
    });
    fixture.caseId = verificationCase.id;
    for (const document of options.verification.documents) {
      await prisma.customerDocument.create({
        data: {
          customerId,
          countryCode,
          caseId: verificationCase.id,
          documentType: document.type,
          storageKey: `test/${randomUUID()}`,
          storageDriver: 'test',
          mimeType: 'image/png',
          sizeBytes: 10,
          status: document.status,
          rejectionReason: document.rejectionReason ?? null,
        },
      });
    }
  }

  return fixture;
}

async function cleanupCustomer(customerId: string) {
  const assignments = await prisma.numberAssignment.findMany({
    where: { customerId },
    select: { phoneNumber: { select: { id: true, providerNumber: { select: { id: true, providerId: true } } } } },
  });
  await prisma.invoice.deleteMany({ where: { customerId } });
  await prisma.payment.deleteMany({ where: { customerId } });
  await prisma.rentalSubscription.deleteMany({ where: { customerId } });
  await prisma.order.deleteMany({ where: { customerId } });
  await prisma.verificationCase.deleteMany({ where: { customerId } });
  await prisma.customerDocument.deleteMany({ where: { customerId } });
  await prisma.numberAssignment.deleteMany({ where: { customerId } });
  await prisma.phoneNumber.deleteMany({ where: { id: { in: assignments.map((assignment) => assignment.phoneNumber.id) } } });
  await prisma.providerNumber.deleteMany({ where: { id: { in: assignments.map((assignment) => assignment.phoneNumber.providerNumber.id) } } });
  await prisma.provider.deleteMany({ where: { id: { in: assignments.map((assignment) => assignment.phoneNumber.providerNumber.providerId) } } });
  await prisma.walletLedger.deleteMany({ where: { wallet: { customerId } } });
  await prisma.wallet.deleteMany({ where: { customerId } });
  await prisma.notification.deleteMany({ where: { customerId } });
  await prisma.auditLog.deleteMany({ where: { customerId } });
  await prisma.customer.deleteMany({ where: { id: customerId } });
}

test('the number list is tenant scoped, paginated and filterable', async () => {
  const customerA = await createCustomer('Numbers A');
  const customerB = await createCustomer('Numbers B');
  try {
    const fr = await createNumber(customerA.id, {
      phoneE164: '+33639981001',
      status: 'ACTIVE',
      rentalStatus: 'ACTIVE',
      withOrder: true,
      createdAt: new Date(NOW.getTime() - 2_000),
    });
    const be = await createNumber(customerA.id, {
      countryCode: 'BE',
      phoneE164: '+32460001002',
      status: 'RELEASED',
      rentalStatus: 'RELEASED',
      createdAt: new Date(NOW.getTime() - 1_000),
    });
    const other = await createNumber(customerB.id, { phoneE164: '+33639981003', status: 'ACTIVE' });

    const all = await service.numbers(auth(customerA.id), {});
    assert.equal(all.total, 2);
    assert.deepEqual(all.items.map((item) => item.phoneE164), [be.phoneE164, fr.phoneE164], 'newest assignment first');
    assert.ok(!all.items.some((item) => item.phoneE164 === other.phoneE164));
    assert.equal(all.items[1].rental?.status, 'ACTIVE');
    assert.equal(all.items[1].rental?.orderNumber?.startsWith('VN-NUM-'), true);

    const active = await service.numbers(auth(customerA.id), { status: 'active' });
    assert.equal(active.total, 1);
    assert.equal(active.items[0].id, fr.assignmentId);

    const released = await service.numbers(auth(customerA.id), { status: 'RELEASED', country: 'be' });
    assert.equal(released.total, 1);
    assert.equal(released.items[0].id, be.assignmentId);
    assert.ok(released.items[0].releasedAt);

    const searched = await service.numbers(auth(customerA.id), { q: '6000 1002' });
    assert.equal(searched.total, 1);
    assert.equal(searched.items[0].id, be.assignmentId);

    const pageOne = await service.numbers(auth(customerA.id), { pageSize: '1', page: '1' });
    const pageTwo = await service.numbers(auth(customerA.id), { pageSize: '1', page: '2' });
    assert.equal(pageOne.total, 2);
    assert.equal(pageOne.items.length, 1);
    assert.equal(pageTwo.items.length, 1);
    assert.notEqual(pageOne.items[0].id, pageTwo.items[0].id);

    await assert.rejects(() => service.numbers(auth(customerA.id), { status: 'NOT_A_STATUS' }), /Filtre de statut invalide/);
    await assert.rejects(() => service.numbers(auth(customerA.id), { country: 'France' }), /Filtre de pays invalide/);
  } finally {
    await cleanupCustomer(customerA.id);
    await cleanupCustomer(customerB.id);
  }
});

test('number detail returns the rental, order, verification checklist and latest invoice', async () => {
  const customerA = await createCustomer('Number detail A');
  const customerB = await createCustomer('Number detail B');
  try {
    const fixture = await createNumber(customerA.id, {
      phoneE164: '+33639982001',
      status: 'ACTIVE',
      rentalStatus: 'ACTIVE',
      registrationRequired: true,
      withOrder: true,
      withInvoice: true,
      cancelAtPeriodEnd: true,
      verification: {
        status: 'PENDING',
        documents: [
          { type: 'IDENTITY', status: 'APPROVED' },
          { type: 'ADDRESS_PROOF', status: 'REJECTED', rejectionReason: 'Document illisible.' },
        ],
      },
    });
    const other = await createNumber(customerB.id, { phoneE164: '+33639982002', status: 'ACTIVE' });

    const detail = await service.numberDetail(auth(customerA.id), fixture.assignmentId);
    assert.equal(detail.phoneE164, fixture.phoneE164);
    assert.equal(detail.status, 'ACTIVE');
    assert.equal(detail.rental?.status, 'ACTIVE');
    assert.equal(detail.rental?.price, '5.00');
    assert.equal(detail.rental?.cancelAtPeriodEnd, true);
    assert.equal(detail.order?.id, fixture.orderId);
    assert.equal(detail.order?.status, 'FULFILLED');
    assert.equal(detail.kyc.required, true);
    assert.equal(detail.kyc.status, 'PENDING');
    assert.deepEqual(detail.kyc.requiredDocumentTypes, ['IDENTITY', 'ADDRESS_PROOF']);
    assert.deepEqual(detail.kyc.documents.map((document) => [document.documentType, document.status, document.rejectionReason]), [
      ['ADDRESS_PROOF', 'REJECTED', 'Document illisible.'],
      ['IDENTITY', 'APPROVED', null],
    ]);
    assert.equal(detail.invoice?.id, fixture.invoiceId);
    assert.equal(detail.invoice?.total, '6.00');

    await assert.rejects(() => service.numberDetail(auth(customerA.id), other.assignmentId), /Numéro introuvable/);
    await assert.rejects(() => service.numberDetail(auth(customerA.id), 'not-a-uuid'), /numberId/);
    await assert.rejects(() => service.numberDetail(auth(customerA.id), randomUUID()), /Numéro introuvable/);
  } finally {
    await cleanupCustomer(customerA.id);
    await cleanupCustomer(customerB.id);
  }
});

test('a number without registration requirements reports no KYC and no invoice', async () => {
  const customer = await createCustomer('Number plain');
  try {
    const fixture = await createNumber(customer.id, {
      phoneE164: '+33639983001',
      status: 'SUSPENDED',
      rentalStatus: 'PAYMENT_DUE',
      withOrder: false,
    });

    const detail = await service.numberDetail(auth(customer.id), fixture.assignmentId);
    assert.equal(detail.status, 'SUSPENDED');
    assert.equal(detail.rental?.status, 'PAYMENT_DUE');
    assert.equal(detail.order, null);
    assert.equal(detail.kyc.required, false);
    assert.deepEqual(detail.kyc.documents, []);
    assert.equal(detail.invoice, null);
  } finally {
    await cleanupCustomer(customer.id);
  }
});

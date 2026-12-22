import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { randomUUID } from 'node:crypto';
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import '../src/config/env.js';
import type { AuthContext } from '../src/auth/auth.types.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { LocalStorageAdapter } from '../src/integrations/mock/local-storage.adapter.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';

const prisma = new PrismaService();
const storage = new LocalStorageAdapter();
const invoices = new InvoicesService(prisma, storage);
after(async () => { await prisma.$disconnect(); });

// Fiscal year dedicated to this file so number assertions are exact (1..N).
const YEAR = 2031;
const BASE = new Date(`${YEAR}-03-15T10:00:00.000Z`);

interface Fixture {
  customerId: string;
  otherCustomerId: string;
  adminId: string;
  userId: string;
}

async function createFixture(): Promise<Fixture> {
  const customer = await prisma.customer.create({ data: { name: `Invoices ${randomUUID()}` } });
  const otherCustomer = await prisma.customer.create({ data: { name: `Invoices other ${randomUUID()}` } });
  const user = await prisma.user.create({
    data: { email: `invoices-${randomUUID()}@example.test`, passwordHash: 'not-a-real-hash', name: 'Invoice Owner', status: 'ACTIVE' },
  });
  const admin = await prisma.user.create({
    data: { email: `invoices-admin-${randomUUID()}@example.test`, passwordHash: 'not-a-real-hash', name: 'Invoice Admin', status: 'ACTIVE' },
  });
  return { customerId: customer.id, otherCustomerId: otherCustomer.id, adminId: admin.id, userId: user.id };
}

function auth(customerId: string, userId: string, globalRoles: string[] = []): AuthContext {
  return { userId, sessionId: randomUUID(), customerId, roles: [], globalRoles, transport: 'cookie' };
}

async function createOrder(customerId: string): Promise<{ orderId: string }> {
  const order = await prisma.order.create({
    data: {
      orderNumber: `ORD-${randomUUID().slice(0, 12).toUpperCase()}`,
      customerId,
      kind: 'RENTAL',
      status: 'PAID',
      currency: 'EUR',
      subtotal: '10.00',
      tax: '2.34',
      total: '12.34',
      idempotencyKey: `inv-test:${randomUUID()}`,
      paidAt: BASE,
    },
  });
  await prisma.orderItem.create({
    data: {
      orderId: order.id,
      kind: 'RENTAL_SETUP',
      description: 'Numéro locataire +33 6 12 34 56 78',
      quantity: 1,
      unitAmount: '10.00',
      totalAmount: '10.00',
      currency: 'EUR',
    },
  });
  return { orderId: order.id };
}

async function createPayment(customerId: string, purpose: 'TOP_UP' | 'RENEWAL'): Promise<string> {
  const payment = await prisma.payment.create({
    data: {
      customerId,
      purpose,
      provider: 'CINETPAY',
      idempotencyKey: `inv-test-pay:${randomUUID()}`,
      status: 'SUCCEEDED',
      amount: '9.99',
      currency: 'EUR',
      method: 'MOBILE_MONEY',
      metadata: {},
    },
  });
  return payment.id;
}

async function cleanup(fx: Fixture): Promise<void> {
  await prisma.invoice.deleteMany({ where: { customerId: { in: [fx.customerId, fx.otherCustomerId] } } });
  await prisma.order.deleteMany({ where: { customerId: { in: [fx.customerId, fx.otherCustomerId] } } });
  await prisma.payment.deleteMany({ where: { customerId: { in: [fx.customerId, fx.otherCustomerId] } } });
  await prisma.invoiceSequence.deleteMany({ where: { fiscalYear: YEAR } }).catch(() => undefined);
  await prisma.platformSetting.deleteMany({ where: { key: 'legal_mentions' } }).catch(() => undefined);
  await prisma.customer.deleteMany({ where: { id: { in: [fx.customerId, fx.otherCustomerId] } } });
  await prisma.user.deleteMany({ where: { id: { in: [fx.adminId, fx.userId] } } });
}

test('renewal invoices get consecutive gapless numbers under concurrency', async () => {
  const fx = await createFixture();
  try {
    const count = 8;
    const numbers = await Promise.all(Array.from({ length: count }, (_, index) =>
      prisma.$transaction(async (tx) => {
        const paymentId = await createPayment(fx.customerId, 'RENEWAL');
        const view = await invoices.issueForRenewal(tx, {
          customerId: fx.customerId,
          paymentId,
          amount: '9.99',
          currency: 'EUR',
          description: `Location mensuelle • lot ${index}`,
          periodStart: BASE,
          periodEnd: new Date(BASE.getTime() + 30 * 24 * 3_600_000),
        });
        return view.invoiceNumber;
      }),
    ));

    const expected = Array.from({ length: count }, (_, index) => `VN-${YEAR}-${String(index + 1).padStart(6, '0')}`);
    assert.deepEqual([...numbers].sort(), expected, 'numbers must be exactly 1..N with no gaps or duplicates');
  } finally {
    await cleanup(fx);
  }
});

test('order invoice totals match the order and re-issue returns the same immutable invoice', async () => {
  const fx = await createFixture();
  try {
    const { orderId } = await createOrder(fx.customerId);
    const first = await prisma.$transaction((tx) => invoices.issueForOrder(tx, orderId));
    assert.equal(first.total, '12.34');
    assert.equal(first.totals.subtotal, '10.00');
    assert.equal(first.totals.tax, '2.34');
    assert.equal(first.totals.total, '12.34');
    assert.equal(first.lines.length, 1);
    assert.equal(first.lines[0]!.description, 'Numéro locataire +33 6 12 34 56 78');
    assert.match(first.invoiceNumber, new RegExp(`^VN-${YEAR}-\\d{6}$`));
    assert.ok(first.snapshot, 'the invoice must carry a snapshot');
    assert.equal(first.snapshot!.customerName, (await prisma.customer.findUniqueOrThrow({ where: { id: fx.customerId } })).name);

    // Re-issue: same invoice, nothing recomputed, nothing duplicated.
    const second = await prisma.$transaction((tx) => invoices.issueForOrder(tx, orderId));
    assert.equal(second.id, first.id);
    assert.equal(second.invoiceNumber, first.invoiceNumber);
    assert.deepEqual(second.lines, first.lines);
    const stored = await prisma.invoice.findUniqueOrThrow({ where: { id: first.id } });
    assert.deepEqual((stored.lines as { items: unknown }).items, first.lines);
  } finally {
    await cleanup(fx);
  }
});

test('another customer cannot read, render or download an invoice', async () => {
  const fx = await createFixture();
  try {
    const { orderId } = await createOrder(fx.customerId);
    const invoice = await prisma.$transaction((tx) => invoices.issueForOrder(tx, orderId));
    const intruder = auth(fx.otherCustomerId, fx.userId);

    await assert.rejects(invoices.getOwned(intruder, invoice.id), NotFoundException);
    await assert.rejects(invoices.getOwnedHtml(intruder, invoice.id), NotFoundException);
    await assert.rejects(invoices.getOwnedPdf(intruder, invoice.id), NotFoundException);

    const listed = await invoices.listOwned(intruder, {});
    assert.equal(listed.items.length, 0);
  } finally {
    await cleanup(fx);
  }
});

test('PDF starts with a valid header, carries the invoice number and is cached in storage', async () => {
  const fx = await createFixture();
  try {
    const { orderId } = await createOrder(fx.customerId);
    const invoice = await prisma.$transaction((tx) => invoices.issueForOrder(tx, orderId));
    const owner = auth(fx.customerId, fx.userId);

    const first = await invoices.getOwnedPdf(owner, invoice.id);
    assert.equal(first.filename, `${invoice.invoiceNumber}.pdf`);
    const text = first.content.toString('latin1');
    assert.ok(text.startsWith('%PDF-1.'), 'PDF must start with a version header');
    assert.ok(text.includes('%%EOF'), 'PDF must end with %%EOF');
    assert.ok(text.includes(invoice.invoiceNumber), 'PDF text must contain the invoice number');
    assert.ok(text.includes('12.34'), 'PDF text must contain the total');

    const row = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
    assert.ok(row.pdfKey, 'the rendered PDF must be cached under a storage key');

    const second = await invoices.getOwnedPdf(owner, invoice.id);
    assert.ok(second.content.equals(first.content), 'cached render must be byte-identical');
  } finally {
    await cleanup(fx);
  }
});

test('HTML document contains the invoice number, totals and legal mentions', async () => {
  const fx = await createFixture();
  try {
    const { orderId } = await createOrder(fx.customerId);
    const invoice = await prisma.$transaction((tx) => invoices.issueForOrder(tx, orderId));
    const { html } = await invoices.getOwnedHtml(auth(fx.customerId, fx.userId), invoice.id);

    assert.ok(html.includes(invoice.invoiceNumber));
    assert.ok(html.includes('12.34 EUR'));
    assert.ok(html.includes('Sous-total HT'));
    assert.ok(html.includes('VNumber'), 'seller name from the legal mentions must appear');
  } finally {
    await cleanup(fx);
  }
});

test('top-up invoice is idempotent per payment and listed for its owner', async () => {
  const fx = await createFixture();
  try {
    const paymentId = await createPayment(fx.customerId, 'TOP_UP');
    const input = {
      customerId: fx.customerId,
      paymentId,
      amount: '20.00',
      currency: 'EUR',
      provider: 'CINETPAY',
      providerReference: 'CP-REF-1',
      paidAt: BASE,
    };
    const first = await invoices.issueForTopUp(input);
    const second = await invoices.issueForTopUp(input);
    assert.equal(second.id, first.id);
    assert.equal(first.lines[0]!.kind, 'WALLET_TOP_UP');

    const listed = await invoices.listOwned(auth(fx.customerId, fx.userId), {});
    assert.equal(listed.items.length, 1);
    assert.equal(listed.items[0]!.id, first.id);

    const total = await prisma.invoice.count({ where: { paymentId } });
    assert.equal(total, 1);
  } finally {
    await cleanup(fx);
  }
});

test('legal mentions are admin-editable, validated and audited; customers are denied', async () => {
  const fx = await createFixture();
  try {
    const admin = auth(fx.customerId, fx.adminId, ['ADMIN']);
    const customer = auth(fx.customerId, fx.userId);

    await assert.rejects(
      invoices.updateLegalMentions(customer, { companyName: 'X' }),
      ForbiddenException,
    );

    await assert.rejects(
      invoices.updateLegalMentions(admin, { companyName: '' }),
      BadRequestException,
    );

    const updated = await invoices.updateLegalMentions(admin, {
      companyName: 'VNumber SAS',
      vatId: 'FR12345678901',
      address: '1 rue du Test, 75000 Paris',
      terms: 'Facture payable sous 30 jours.',
    });
    assert.equal(updated.companyName, 'VNumber SAS');

    const audit = await prisma.auditLog.findFirst({ where: { action: 'LEGAL_MENTIONS_UPDATED', actorId: fx.adminId } });
    assert.ok(audit, 'the update must be audited');

    // New snapshots pick up the new mentions; stored invoices keep theirs.
    const { orderId } = await createOrder(fx.customerId);
    const invoice = await prisma.$transaction((tx) => invoices.issueForOrder(tx, orderId));
    assert.equal(invoice.snapshot!.seller.companyName, 'VNumber SAS');
    assert.equal(invoice.snapshot!.seller.vatId, 'FR12345678901');
  } finally {
    await cleanup(fx);
  }
});

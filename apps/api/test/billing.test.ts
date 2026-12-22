import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { randomUUID } from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import '../src/config/env.js';
import type { AuthContext } from '../src/auth/auth.types.js';
import { BillingService } from '../src/customer/billing.service.js';
import { InvoicesService } from '../src/invoices/invoices.service.js';
import { LocalStorageAdapter } from '../src/integrations/mock/local-storage.adapter.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const prisma = new PrismaService();
const storage = new LocalStorageAdapter();
const invoices = new InvoicesService(prisma, storage);
const billing = new BillingService(prisma);
after(async () => { await prisma.$disconnect(); });

interface Fixture {
  customerId: string;
  userId: string;
}

async function createFixture(): Promise<Fixture> {
  const customer = await prisma.customer.create({ data: { name: `Billing ${randomUUID()}`, billingEmail: 'billing-profile@example.test' } });
  const user = await prisma.user.create({
    data: { email: `billing-${randomUUID()}@example.test`, passwordHash: 'not-a-real-hash', name: 'Billing Owner', status: 'ACTIVE' },
  });
  return { customerId: customer.id, userId: user.id };
}

function auth(customerId: string, userId: string): AuthContext {
  return { userId, sessionId: randomUUID(), customerId, roles: [], globalRoles: [], transport: 'cookie' };
}

async function cleanup(fx: Fixture): Promise<void> {
  await prisma.auditLog.deleteMany({ where: { customerId: fx.customerId } }).catch(() => undefined);
  await prisma.invoice.deleteMany({ where: { customerId: fx.customerId } });
  await prisma.invoiceSequence.deleteMany({ where: { fiscalYear: 2033 } }).catch(() => undefined);
  await prisma.payment.deleteMany({ where: { customerId: fx.customerId } });
  await prisma.order.deleteMany({ where: { customerId: fx.customerId } });
  await prisma.customer.deleteMany({ where: { id: fx.customerId } });
  await prisma.user.deleteMany({ where: { id: fx.userId } });
}

function validInput(overrides: Record<string, unknown> = {}) {
  return {
    billingName: 'Alexandra Martin',
    billingAddress: '12 rue de la Paix',
    billingCity: 'Paris',
    billingPostalCode: '75002',
    billingVatId: '',
    billingPhone: '+33 6 12 34 56 78',
    countryCode: 'FR',
    ...overrides,
  };
}

test('get returns the empty profile and the account name as fallback', async () => {
  const fx = await createFixture();
  try {
    const view = await billing.get(auth(fx.customerId, fx.userId));
    assert.equal(view.billingName, null);
    assert.equal(view.billingEmail, 'billing-profile@example.test');
    assert.equal(view.countryCode, null);
  } finally {
    await cleanup(fx);
  }
});

test('a valid French profile is saved and audited', async () => {
  const fx = await createFixture();
  try {
    const saved = await billing.update(auth(fx.customerId, fx.userId), validInput(), '203.0.113.5');
    assert.equal(saved.billingName, 'Alexandra Martin');
    assert.equal(saved.billingCity, 'Paris');
    assert.equal(saved.countryCode, 'FR');

    const audit = await prisma.auditLog.findFirst({ where: { targetId: fx.customerId, action: 'BILLING_PROFILE_UPDATED' } });
    assert.ok(audit, 'BILLING_PROFILE_UPDATED must be audited');

    const reread = await billing.get(auth(fx.customerId, fx.userId));
    assert.equal(reread.billingPostalCode, '75002');
  } finally {
    await cleanup(fx);
  }
});

test('required fields and per-country postal shapes are enforced', async () => {
  const fx = await createFixture();
  try {
    const customerAuth = auth(fx.customerId, fx.userId);
    await assert.rejects(billing.update(customerAuth, validInput({ billingName: 'A' }), undefined), BadRequestException, 'name too short');
    await assert.rejects(billing.update(customerAuth, validInput({ billingAddress: 'x'.repeat(501) }), undefined), BadRequestException, 'address too long');
    await assert.rejects(billing.update(customerAuth, validInput({ billingCity: '  ' }), undefined), BadRequestException, 'city required');
    await assert.rejects(billing.update(customerAuth, validInput({ billingPostalCode: '' }), undefined), BadRequestException, 'postal required in FR');
    await assert.rejects(billing.update(customerAuth, validInput({ billingPostalCode: '1234' }), undefined), BadRequestException, 'FR postal needs 5 digits');
    await assert.rejects(billing.update(customerAuth, validInput({ countryCode: 'BE', billingPostalCode: '12345' }), undefined), BadRequestException, 'BE postal needs 4 digits');
    await assert.rejects(billing.update(customerAuth, validInput({ countryCode: 'be' }), undefined), BadRequestException, 'lowercase country rejected before uppercase normalisation');

    // Accepts the uppercase normalisation and a non-Latin city.
    const saved = await billing.update(
      customerAuth,
      validInput({ countryCode: 'fr', billingCity: 'Кёльн-sur-mer长名' }),
      undefined,
    );
    assert.equal(saved.countryCode, 'FR');
    assert.equal(saved.billingCity, 'Кёльн-sur-mer长名');
  } finally {
    await cleanup(fx);
  }
});

test('VAT, phone and postal-optional countries follow their own rules', async () => {
  const fx = await createFixture();
  try {
    const customerAuth = auth(fx.customerId, fx.userId);
    await assert.rejects(billing.update(customerAuth, validInput({ billingVatId: '123456789' }), undefined), BadRequestException, 'VAT needs a country prefix');
    await assert.rejects(billing.update(customerAuth, validInput({ billingVatId: 'FR1' }), undefined), BadRequestException, 'VAT too short');
    await assert.rejects(billing.update(customerAuth, validInput({ billingPhone: 'bonjour' }), undefined), BadRequestException, 'phone shape');

    const withVat = await billing.update(customerAuth, validInput({ billingVatId: 'DE123456789' }), undefined);
    assert.equal(withVat.billingVatId, 'DE123456789');

    // Countries without postal codes accept an empty one.
    const cm = await billing.update(customerAuth, validInput({ countryCode: 'CM', billingPostalCode: '' }), undefined);
    assert.equal(cm.countryCode, 'CM');
    assert.equal(cm.billingPostalCode, null);
  } finally {
    await cleanup(fx);
  }
});

test('invoices snapshot the customer billing identity at issuance', async () => {
  const fx = await createFixture();
  try {
    await billing.update(auth(fx.customerId, fx.userId), validInput({ billingVatId: 'FR12345678901' }), undefined);

    const payment = await prisma.payment.create({
      data: {
        customerId: fx.customerId,
        purpose: 'RENEWAL',
        provider: 'CINETPAY',
        idempotencyKey: `billing-test:${randomUUID()}`,
        status: 'SUCCEEDED',
        amount: '9.99',
        currency: 'EUR',
        method: 'MOBILE_MONEY',
        metadata: {},
      },
    });
    const issued = new Date('2033-04-15T10:00:00.000Z');
    await prisma.$transaction(async (tx) => {
      await invoices.issueForRenewal(tx, {
        customerId: fx.customerId,
        paymentId: payment.id,
        amount: '9.99',
        currency: 'EUR',
        description: 'Location mensuelle • test facturation',
        periodStart: issued,
        periodEnd: new Date(issued.getTime() + 30 * 24 * 3_600_000),
      });
    });

    const invoice = await prisma.invoice.findFirst({ where: { customerId: fx.customerId } });
    assert.ok(invoice, 'renewal invoice must exist');
    const raw = invoice.lines as { snapshot?: { customerBilling?: Record<string, unknown>; customerName?: string } };
    const billingSnapshot = raw.snapshot?.customerBilling;
    assert.ok(billingSnapshot, 'snapshot must carry the customer billing block');
    assert.equal(billingSnapshot.name, 'Alexandra Martin');
    assert.equal(billingSnapshot.vatId, 'FR12345678901');
    assert.equal(billingSnapshot.cityLine, '75002 Paris');
    assert.equal(billingSnapshot.countryCode, 'FR');
    assert.ok(raw.snapshot?.customerName, 'customerName stays populated');

    // The HTML document shows the billing identity.
    const { html } = await invoices.getOwnedHtml(auth(fx.customerId, fx.userId), invoice.id);
    assert.match(html, /Alexandra Martin/);
    assert.match(html, /TVA : FR12345678901/);
    assert.match(html, /75002 Paris/);
  } finally {
    await cleanup(fx);
  }
});

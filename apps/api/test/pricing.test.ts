import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after, before, beforeEach } from 'node:test';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import '../src/config/env.js';
import { PrismaService } from '../src/prisma/prisma.service.js';
import { instantOrderPricing, rentalOrderPricing } from '../src/pricing/pricing.orders.js';
import { PricingService } from '../src/pricing/pricing.service.js';

const prisma = new PrismaService();
const NOW = new Date('2026-12-06T12:00:00.000Z');
const TEST_FX_EFFECTIVE_AT = new Date('2026-06-01T00:00:00.000Z');
const service = new PricingService(prisma, () => NOW);
const TEST_COUNTRIES = ['ZZ', 'ZY', 'ZX', 'ZW', 'ZV', 'ZU', 'ZT', 'ZS', 'ZR', 'ZQ'];
let phoneCounter = 10_000_000;

before(async () => {
  await prisma.provider.upsert({ where: { name: 'PVACODES' }, update: {}, create: { name: 'PVACODES' } });
  await prisma.provider.upsert({ where: { name: 'DIDWW' }, update: {}, create: { name: 'DIDWW' } });
});

beforeEach(async () => {
  await prisma.priceRule.deleteMany({ where: { countryCode: { in: TEST_COUNTRIES } } });
  await prisma.fxRate.deleteMany({ where: { source: 'TEST' } });
  await prisma.providerCatalogItem.deleteMany({ where: { countryCode: { in: TEST_COUNTRIES } } });
  await prisma.providerNumber.deleteMany({ where: { countryCode: { in: TEST_COUNTRIES } } });
});

after(async () => {
  await prisma.priceRule.deleteMany({ where: { countryCode: { in: TEST_COUNTRIES } } });
  await prisma.fxRate.deleteMany({ where: { source: 'TEST' } });
  await prisma.providerCatalogItem.deleteMany({ where: { countryCode: { in: TEST_COUNTRIES } } });
  await prisma.providerNumber.deleteMany({ where: { countryCode: { in: TEST_COUNTRIES } } });
  await prisma.$disconnect();
});

async function providerId(name: string): Promise<string> {
  const provider = await prisma.provider.findUniqueOrThrow({ where: { name }, select: { id: true } });
  return provider.id;
}

async function createInstantItem(input: {
  countryCode?: string;
  price?: string;
  currency?: string;
  enabled?: boolean;
} = {}) {
  const provider = await providerId('PVACODES');
  const countryCode = input.countryCode ?? 'ZZ';
  return prisma.providerCatalogItem.create({
    data: {
      providerId: provider,
      externalId: `${countryCode.toLowerCase()}:${randomUUID()}`,
      countryCode,
      countryName: 'Testland',
      appName: 'Test App',
      providerPrice: input.price ?? '0.45',
      currency: input.currency ?? 'EUR',
      enabled: input.enabled ?? true,
      lastSyncedAt: NOW,
    },
  });
}

async function createRule(input: {
  product?: 'INSTANT' | 'RENTAL';
  countryCode?: string;
  provider?: string;
  currency?: string;
  markupPercent?: string;
  fixedFee?: string;
  minimumMargin?: string | null;
  rounding?: string;
  taxPercent?: string;
  enabled?: boolean;
} = {}) {
  return prisma.priceRule.create({
    data: {
      product: input.product ?? 'INSTANT',
      countryCode: input.countryCode ?? 'ZZ',
      provider: input.provider ?? 'PVACODES',
      currency: input.currency ?? 'EUR',
      markupPercent: input.markupPercent ?? '0.00',
      fixedFee: input.fixedFee ?? '0.00',
      minimumMargin: input.minimumMargin ?? null,
      rounding: input.rounding ?? 'NONE',
      taxPercent: input.taxPercent ?? '0.00',
      enabled: input.enabled ?? true,
    },
  });
}

async function createFx(
  baseCurrency: string,
  quoteCurrency: string,
  rate: string,
  effectiveAt = TEST_FX_EFFECTIVE_AT,
) {
  return prisma.fxRate.create({
    data: { baseCurrency, quoteCurrency, rate, source: 'TEST', effectiveAt },
  });
}

async function createRentalNumber(input: {
  countryCode?: string;
  monthlyCost?: string;
  setupCost?: string | null;
  currency?: string;
  availability?: 'AVAILABLE' | 'UNAVAILABLE';
} = {}) {
  const provider = await providerId('DIDWW');
  const countryCode = input.countryCode ?? 'ZZ';
  return prisma.providerNumber.create({
    data: {
      providerId: provider,
      providerNumberId: `test-${randomUUID()}`,
      phoneE164: `+336${phoneCounter++}`,
      countryCode,
      providerType: 'MOBILE',
      capabilities: { smsInbound: true, voiceInbound: false },
      availability: input.availability ?? 'AVAILABLE',
      monthlyCost: input.monthlyCost ?? '4.50',
      setupCost: input.setupCost === undefined ? '1.00' : input.setupCost,
      currency: input.currency ?? 'USD',
      registrationRequired: false,
      lastSyncedAt: NOW,
    },
  });
}

test('instant quote applies markup, fixed fee and tax from the server rule', async () => {
  const item = await createInstantItem({ countryCode: 'ZZ', price: '0.45', currency: 'EUR' });
  await createRule({ countryCode: 'ZZ', markupPercent: '20.00', fixedFee: '0.10', taxPercent: '20.00' });

  const quote = await service.quoteInstant({ catalogItemId: item.id, currency: 'EUR' });
  assert.equal(quote.product, 'INSTANT');
  assert.equal(quote.pricing.providerCost.amount, '0.45');
  assert.equal(quote.pricing.providerCost.currency, 'EUR');
  assert.equal(quote.pricing.fx.source, 'IDENTITY');
  assert.equal(quote.pricing.fx.rate, '1.00000000');
  assert.equal(quote.pricing.breakdown.providerCostConverted, '0.45');
  assert.equal(quote.pricing.breakdown.markupAmount, '0.09');
  assert.equal(quote.pricing.breakdown.fixedFee, '0.10');
  assert.equal(quote.pricing.breakdown.subtotal, '0.64');
  assert.equal(quote.pricing.breakdown.tax, '0.13');
  assert.equal(quote.pricing.breakdown.total, '0.77');
  assert.equal(quote.pricing.breakdown.margin, '0.19');
  assert.equal(quote.snapshot.version, 1);
  assert.equal(quote.snapshot.breakdown.total, '0.77');

  const order = instantOrderPricing(quote);
  assert.equal(order.subtotal, '0.64');
  assert.equal(order.tax, '0.13');
  assert.equal(order.total, '0.77');
  assert.equal(order.items.length, 1);
  assert.equal(order.items[0]?.providerCost, '0.45');
  assert.equal(order.items[0]?.unitAmount, '0.64');
  assert.deepEqual(order.metadata.priceSnapshot, quote.snapshot);
});

test('FX conversion is used once and recorded in the snapshot', async () => {
  const item = await createInstantItem({ countryCode: 'ZY', price: '4.50', currency: 'USD' });
  await createRule({ countryCode: 'ZY', currency: 'EUR', markupPercent: '10.00' });
  await createFx('USD', 'EUR', '0.92000000');

  const quote = await service.quoteInstant({ catalogItemId: item.id, currency: 'EUR' });
  assert.equal(quote.pricing.fx.baseCurrency, 'USD');
  assert.equal(quote.pricing.fx.quoteCurrency, 'EUR');
  assert.equal(quote.pricing.fx.rate, '0.92000000');
  assert.equal(quote.pricing.fx.source, 'TEST');
  assert.equal(quote.pricing.fx.effectiveAt, '2026-06-01T00:00:00.000Z');
  assert.equal(quote.pricing.breakdown.providerCostConverted, '4.14');
  assert.equal(quote.pricing.breakdown.markupAmount, '0.41');
  assert.equal(quote.pricing.breakdown.subtotal, '4.55');
  assert.equal(quote.pricing.breakdown.total, '4.55');
  assert.equal(quote.pricing.breakdown.margin, '0.41');
  assert.equal(quote.snapshot.fx.rate, '0.92000000');
  assert.equal(quote.snapshot.providerCost.amount, '4.50');
  assert.equal(quote.snapshot.providerCost.currency, 'USD');
});

test('minimum margin overrides a smaller markup and survives rounding', async () => {
  const item = await createInstantItem({ countryCode: 'ZX', price: '1.00', currency: 'EUR' });
  await createRule({
    countryCode: 'ZX',
    markupPercent: '1.00',
    fixedFee: '0.00',
    minimumMargin: '0.50',
    taxPercent: '0.00',
  });

  const quote = await service.quoteInstant({ catalogItemId: item.id, currency: 'EUR' });
  assert.equal(quote.pricing.breakdown.subtotal, '1.50');
  assert.equal(quote.pricing.breakdown.margin, '0.50');
  assert.equal(quote.pricing.breakdown.minimumMarginAdjustment, '0.49');
  assert.equal(quote.pricing.breakdown.total, '1.50');
});

test('rounding modes apply to the pre-tax price and never sell below cost', async () => {
  const item = await createInstantItem({ countryCode: 'ZW', price: '1.02', currency: 'EUR' });
  const rule = await createRule({ countryCode: 'ZW', markupPercent: '10.00' });

  const expected: Record<string, string> = {
    NONE: '1.12',
    UP: '2.00',
    NEAREST_0_05: '1.10',
    UP_0_05: '1.15',
    NEAREST_0_10: '1.10',
    UP_0_10: '1.20',
    NEAREST_0_50: '1.02',
    UP_0_50: '1.50',
  };

  for (const [rounding, subtotal] of Object.entries(expected)) {
    await prisma.priceRule.update({ where: { id: rule.id }, data: { rounding } });
    const quote = await service.quoteInstant({ catalogItemId: item.id, currency: 'EUR' });
    assert.equal(quote.pricing.breakdown.subtotal, subtotal, rounding);
  }
});

test('zero-decimal currencies stay whole and reject sub-unit rounding', async () => {
  const item = await createInstantItem({ countryCode: 'ZV', price: '1.00', currency: 'EUR' });
  const rule = await createRule({
    countryCode: 'ZV',
    currency: 'XAF',
    taxPercent: '19.25',
    rounding: 'NONE',
  });
  await createFx('EUR', 'XAF', '655.95700000');

  const quote = await service.quoteInstant({ catalogItemId: item.id, currency: 'XAF' });
  assert.equal(quote.pricing.breakdown.providerCostConverted, '656');
  assert.equal(quote.pricing.breakdown.subtotal, '656');
  assert.equal(quote.pricing.breakdown.tax, '126');
  assert.equal(quote.pricing.breakdown.total, '782');

  await prisma.priceRule.update({ where: { id: rule.id }, data: { rounding: 'UP_0_05' } });
  await assert.rejects(
    service.quoteInstant({ catalogItemId: item.id, currency: 'XAF' }),
    (error: unknown) => error instanceof ServiceUnavailableException,
  );
});

test('a missing or expired FX rate fails closed', async () => {
  const item = await createInstantItem({ countryCode: 'ZU', price: '4.50', currency: 'GBP' });
  await createRule({ countryCode: 'ZU', currency: 'EUR' });

  await assert.rejects(
    service.quoteInstant({ catalogItemId: item.id, currency: 'EUR' }),
    (error: unknown) => error instanceof ServiceUnavailableException,
  );

  await createFx('GBP', 'EUR', '1.17000000');
  await prisma.fxRate.updateMany({
    where: { source: 'TEST' },
    data: { expiresAt: new Date('2026-07-01T00:00:00.000Z') },
  });
  await assert.rejects(
    service.quoteInstant({ catalogItemId: item.id, currency: 'EUR' }),
    (error: unknown) => error instanceof ServiceUnavailableException,
  );
});

test('disabled inventory and missing price rules are hidden', async () => {
  const disabled = await createInstantItem({ countryCode: 'ZT', price: '1.00', enabled: false });
  await createRule({ countryCode: 'ZT' });
  await assert.rejects(
    service.quoteInstant({ catalogItemId: disabled.id, currency: 'EUR' }),
    (error: unknown) => error instanceof NotFoundException,
  );

  const item = await createInstantItem({ countryCode: 'ZS', price: '1.00' });
  await assert.rejects(
    service.quoteInstant({ catalogItemId: item.id, currency: 'EUR' }),
    (error: unknown) => error instanceof NotFoundException,
  );
});

test('a client price that differs from the server quote is rejected', async () => {
  const item = await createInstantItem({ countryCode: 'ZR', price: '0.45' });
  await createRule({ countryCode: 'ZR', markupPercent: '20.00', fixedFee: '0.10', taxPercent: '20.00' });

  await assert.rejects(
    service.quoteInstant({ catalogItemId: item.id, currency: 'EUR', expectedTotal: '0.76' }),
    (error: unknown) => error instanceof ConflictException,
  );

  const quote = await service.quoteInstant({
    catalogItemId: item.id,
    currency: 'EUR',
    expectedTotal: '0.77',
  });
  assert.equal(quote.pricing.breakdown.total, '0.77');

  await assert.rejects(
    service.quoteInstant({ catalogItemId: item.id, currency: 'EUR', expectedTotal: 0.77 }),
    (error: unknown) => error instanceof BadRequestException,
  );
});

test('rental quote prices the monthly period and setup fee separately', async () => {
  const number = await createRentalNumber({
    countryCode: 'ZZ',
    monthlyCost: '4.50',
    setupCost: '1.00',
    currency: 'USD',
  });
  await createRule({
    product: 'RENTAL',
    countryCode: 'ZZ',
    provider: 'DIDWW',
    currency: 'EUR',
    markupPercent: '10.00',
    taxPercent: '20.00',
  });
  await createFx('USD', 'EUR', '0.92000000');

  const quote = await service.quoteRental({
    providerNumberId: number.id,
    currency: 'EUR',
    termMonths: 2,
  });
  assert.equal(quote.monthly.breakdown.subtotal, '4.55');
  assert.equal(quote.monthly.breakdown.tax, '0.91');
  assert.equal(quote.monthly.breakdown.total, '5.46');
  assert.equal(quote.setup?.breakdown.subtotal, '1.01');
  assert.equal(quote.setup?.breakdown.tax, '0.20');
  assert.equal(quote.setup?.breakdown.total, '1.21');
  assert.deepEqual(quote.firstPayment, {
    subtotal: '10.11',
    tax: '2.02',
    total: '12.13',
    currency: 'EUR',
    termMonths: 2,
  });
  assert.equal(quote.snapshot.termMonths, 2);
  assert.equal(quote.snapshot.monthly?.breakdown.total, '5.46');

  const order = rentalOrderPricing(quote);
  assert.equal(order.total, '12.13');
  assert.equal(order.items.length, 2);
  assert.equal(order.items[0]?.quantity, 2);
  assert.equal(order.items[0]?.totalAmount, '9.10');
  assert.equal(order.items[1]?.kind, 'RENTAL_SETUP');
  assert.equal(order.items[1]?.totalAmount, '1.01');
  assert.deepEqual(order.metadata.priceSnapshot, quote.snapshot);
});

test('an unavailable rental number cannot be quoted', async () => {
  const number = await createRentalNumber({ countryCode: 'ZY', availability: 'UNAVAILABLE' });
  await createRule({ product: 'RENTAL', countryCode: 'ZY', provider: 'DIDWW', currency: 'EUR' });

  await assert.rejects(
    service.quoteRental({ providerNumberId: number.id, currency: 'EUR' }),
    (error: unknown) => error instanceof NotFoundException,
  );
});

test('quote rejects an unknown product and invalid term months', async () => {
  await assert.rejects(
    service.quote({ product: 'SMS' }),
    (error: unknown) => error instanceof BadRequestException,
  );

  const item = await createInstantItem({ countryCode: 'ZX', price: '1.00' });
  await createRule({ countryCode: 'ZX' });
  await assert.rejects(
    service.quote({
      product: 'RENTAL',
      providerNumberId: item.id,
      currency: 'EUR',
      termMonths: 0,
    }),
    (error: unknown) => error instanceof BadRequestException,
  );
});

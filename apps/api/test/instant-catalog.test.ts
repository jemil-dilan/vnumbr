import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after, before, beforeEach } from 'node:test';
import type { ExecutionContext } from '@nestjs/common';
import { HttpException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../src/app.module.js';
import { RateLimitGuard } from '../src/common/rate-limit.guard.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const TEST_COUNTRIES = ['QZ', 'QY', 'QX'];
let baseUrl = '';
let prisma: PrismaService;
let closeApp: () => Promise<void>;

before(async () => {
  const app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix('api/v1');
  await app.listen(0, '127.0.0.1');
  baseUrl = `${await app.getUrl()}/api/v1`;
  prisma = app.get(PrismaService);
  closeApp = () => app.close();
  await prisma.provider.upsert({ where: { name: 'PVACODES' }, update: {}, create: { name: 'PVACODES' } });
});

beforeEach(async () => {
  await prisma.providerCatalogItem.deleteMany({ where: { countryCode: { in: TEST_COUNTRIES } } });
  await prisma.priceRule.deleteMany({ where: { countryCode: { in: TEST_COUNTRIES } } });
});

after(async () => {
  await prisma.providerCatalogItem.deleteMany({ where: { countryCode: { in: TEST_COUNTRIES } } });
  await prisma.priceRule.deleteMany({ where: { countryCode: { in: TEST_COUNTRIES } } });
  await closeApp();
});

async function providerId(): Promise<string> {
  const provider = await prisma.provider.findUniqueOrThrow({ where: { name: 'PVACODES' }, select: { id: true } });
  return provider.id;
}

async function createItem(input: {
  countryCode: string;
  countryName: string;
  appName: string;
  price: string;
  enabled?: boolean;
}) {
  return prisma.providerCatalogItem.create({
    data: {
      providerId: await providerId(),
      externalId: `catalog-${randomUUID()}`,
      countryCode: input.countryCode,
      countryName: input.countryName,
      appName: input.appName,
      providerPrice: input.price,
      currency: 'EUR',
      enabled: input.enabled ?? true,
      lastSyncedAt: new Date('2026-12-01T00:00:00.000Z'),
    },
  });
}

async function createRule(input: {
  countryCode: string;
  currency?: string;
  markupPercent?: string;
  fixedFee?: string;
  taxPercent?: string;
  enabled?: boolean;
}) {
  return prisma.priceRule.create({
    data: {
      product: 'INSTANT',
      countryCode: input.countryCode,
      provider: 'PVACODES',
      currency: input.currency ?? 'EUR',
      markupPercent: input.markupPercent ?? '20.00',
      fixedFee: input.fixedFee ?? '0.00',
      minimumMargin: null,
      rounding: 'NONE',
      taxPercent: input.taxPercent ?? '0.00',
      enabled: input.enabled ?? true,
    },
  });
}

async function getJson(path: string): Promise<{ status: number; body: any }> {
  const response = await fetch(`${baseUrl}${path}`);
  return { status: response.status, body: await response.json().catch(() => null) };
}

test('countries lists only enabled, priced inventory with its cheapest price', async () => {
  await createItem({ countryCode: 'QZ', countryName: 'Testland', appName: 'Alpha', price: '0.40' });
  await createItem({ countryCode: 'QZ', countryName: 'Testland', appName: 'Beta', price: '0.60' });
  await createItem({ countryCode: 'QZ', countryName: 'Testland', appName: 'Hidden', price: '0.10', enabled: false });
  await createItem({ countryCode: 'QY', countryName: 'Otherland', appName: 'Gamma', price: '0.50' });
  await createRule({ countryCode: 'QZ', markupPercent: '10.00' });

  const result = await getJson('/catalog/instant/countries?currency=EUR');
  assert.equal(result.status, 200);
  assert.equal(result.body.currency, 'EUR');
  const testCountries = result.body.countries.filter((country: { countryCode: string }) =>
    TEST_COUNTRIES.includes(country.countryCode),
  );
  assert.equal(testCountries.length, 1, 'QY has no rule and must be hidden');
  assert.deepEqual(testCountries[0], {
    countryCode: 'QZ',
    countryName: 'Testland',
    serviceCount: 2,
    fromTotal: '0.44',
    currency: 'EUR',
  });
});

test('services returns priced items sorted by price with no provider cost', async () => {
  await createItem({ countryCode: 'QZ', countryName: 'Testland', appName: 'Alpha', price: '0.40' });
  await createItem({ countryCode: 'QZ', countryName: 'Testland', appName: 'Beta', price: '0.60' });
  await createItem({ countryCode: 'QZ', countryName: 'Testland', appName: 'Hidden', price: '0.10', enabled: false });
  await createRule({ countryCode: 'QZ', markupPercent: '10.00', taxPercent: '20.00' });

  const result = await getJson('/catalog/instant/services?country=qz&currency=EUR');
  assert.equal(result.status, 200);
  assert.equal(result.body.country.countryName, 'Testland');
  assert.equal(result.body.services.length, 2);
  assert.equal(result.body.services[0].appName, 'Alpha');
  assert.deepEqual(result.body.services[0].price, {
    subtotal: '0.44',
    tax: '0.09',
    total: '0.53',
    currency: 'EUR',
  });
  assert.equal(result.body.services[0].available, true);
  assert.equal(result.body.services[1].appName, 'Beta');
  assert.equal(JSON.stringify(result.body).includes('providerCost'), false);
  assert.equal(JSON.stringify(result.body).includes('0.40'), false);
});

test('services rejects a malformed country, an unsupported currency and an empty country', async () => {
  const malformed = await getJson('/catalog/instant/services?country=FRA');
  assert.equal(malformed.status, 400);

  const currency = await getJson('/catalog/instant/services?country=QZ&currency=GBP');
  assert.equal(currency.status, 400);

  const missing = await getJson('/catalog/instant/services?country=QX');
  assert.equal(missing.status, 404);
});

test('quote returns the server price and rejects a tampered expected total', async () => {
  const item = await createItem({ countryCode: 'QZ', countryName: 'Testland', appName: 'Alpha', price: '0.40' });
  await createRule({ countryCode: 'QZ', markupPercent: '20.00', taxPercent: '20.00' });

  const quote = await getJson(`/catalog/instant/quote?catalogItemId=${item.id}&currency=EUR`);
  assert.equal(quote.status, 200);
  assert.equal(quote.body.pricing.breakdown.total, '0.58');

  const tampered = await getJson(
    `/catalog/instant/quote?catalogItemId=${item.id}&currency=EUR&expectedTotal=0.50`,
  );
  assert.equal(tampered.status, 409);

  const accepted = await getJson(
    `/catalog/instant/quote?catalogItemId=${item.id}&currency=EUR&expectedTotal=0.58`,
  );
  assert.equal(accepted.status, 200);
});

test('a country without priced inventory is absent from the list', async () => {
  const result = await getJson('/catalog/instant/countries?currency=EUR');
  assert.equal(result.status, 200);
  assert.equal(
    result.body.countries.some((country: { countryCode: string }) => TEST_COUNTRIES.includes(country.countryCode)),
    false,
  );
});

test('the public catalogue endpoints work without a session', async () => {
  const result = await getJson('/catalog/instant/countries');
  assert.equal(result.status, 200);
  assert.equal(result.body.currency, 'EUR');
});

test('the rate limiter blocks a client after its window budget', () => {
  const options = { limit: 2, windowMs: 60_000 };
  const reflector = { getAllAndOverride: () => options };
  const guard = new RateLimitGuard(reflector as never);
  const request = { ip: '203.0.113.9', method: 'GET', route: { path: '/catalog/instant/countries' }, headers: {} };
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
    getHandler: () => () => undefined,
    getClass: () => class {},
  } as unknown as ExecutionContext;

  assert.equal(guard.canActivate(context), true);
  assert.equal(guard.canActivate(context), true);
  assert.throws(
    () => guard.canActivate(context),
    (error: unknown) => error instanceof HttpException && error.getStatus() === 429,
  );

  request.ip = '203.0.113.10';
  assert.equal(guard.canActivate(context), true, 'another client keeps its own budget');
});

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after, before } from 'node:test';
import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import '../src/config/env.js';
import type { AuthContext } from '../src/auth/auth.types.js';
import { PricingService } from '../src/pricing/pricing.service.js';
import { RentalCatalogSyncService } from '../src/catalog/rental-catalog-sync.service.js';
import { RentalCatalogService } from '../src/catalog/rental-catalog.service.js';
import { DidwwError } from '../src/integrations/telephony/didww.adapter.js';
import type {
  RentalCandidate,
  RentalCatalogSnapshot,
  RentalNumberPort,
  RentalProvisionInput,
  RentalProvisionResult,
  RentalProvisionStatusInput,
  RentalProvisionStatusResult,
  RentalSearchInput,
} from '../src/integrations/ports/rental-number.port.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const prisma = new PrismaService();
const PROVIDER = 'DIDWW';
const NOW = new Date('2026-12-05T12:00:00.000Z');

function candidate(input: Partial<RentalCandidate> & Pick<RentalCandidate, 'providerNumberId' | 'phoneE164' | 'countryCode'>): RentalCandidate {
  return {
    provider: PROVIDER,
    providerSkuId: `sku-${input.providerNumberId}`,
    type: 'MOBILE',
    capabilities: { smsInbound: true, voiceInbound: true },
    monthlyCost: '2.50',
    setupCost: '1.00',
    currency: 'USD',
    registrationRequired: false,
    ...input,
  };
}

function snapshot(numbers: RentalCandidate[], overrides: Partial<RentalCatalogSnapshot> = {}): RentalCatalogSnapshot {
  return {
    countries: [
      { code: 'FR', name: 'France', callingCode: '+33' },
      { code: 'BE', name: 'Belgique', callingCode: '+32' },
      { code: 'DE', name: 'Allemagne', callingCode: '+49' },
    ],
    numbers,
    mobileGroups: 3,
    availableDidsEnabled: true,
    availableDidsBlocked: false,
    skipped: { unknownCountry: 0, unknownGroup: 0, invalidNumber: 0, missingPrice: 0 },
    ...overrides,
  };
}

class StubRentalAdapter implements RentalNumberPort {
  readonly name = 'stub-didww';
  configured = true;
  current: RentalCatalogSnapshot = snapshot([]);
  failure: Error | null = null;
  calls = 0;

  isConfigured(): boolean {
    return this.configured;
  }

  async getCatalog(): Promise<RentalCatalogSnapshot> {
    this.calls += 1;
    if (this.failure) throw this.failure;
    return {
      ...this.current,
      countries: this.current.countries.map((country) => ({ ...country })),
      numbers: this.current.numbers.map((number) => ({
        ...number,
        capabilities: { ...number.capabilities },
      })),
      skipped: { ...this.current.skipped },
    };
  }

  async searchNumbers(_input: RentalSearchInput): Promise<RentalCandidate[]> {
    return [];
  }

  async provisionNumber(_input: RentalProvisionInput): Promise<RentalProvisionResult> {
    throw new Error('not used by the catalogue test');
  }

  async getProvisionStatus(_input: RentalProvisionStatusInput): Promise<RentalProvisionStatusResult> {
    throw new Error('not used by the catalogue test');
  }

  async releaseNumber(_providerNumberId: string): Promise<void> {
    throw new Error('not used by the catalogue test');
  }
}

let adapter: StubRentalAdapter;
let service: RentalCatalogSyncService;
let userId: string;
let adminAuth: AuthContext;
let supportAuth: AuthContext;
let clock = NOW;

before(async () => {
  const role = await prisma.role.upsert({ where: { name: 'ADMIN' }, update: {}, create: { name: 'ADMIN' } });
  const user = await prisma.user.create({
    data: {
      email: `rental-catalog-${randomUUID()}@example.test`,
      name: 'Rental catalogue tester',
      passwordHash: 'unused-test-hash',
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
    },
  });
  userId = user.id;
  await prisma.globalRoleAssignment.create({ data: { userId, roleId: role.id } });
  adminAuth = { userId, sessionId: 'test-session', customerId: null, roles: ['ADMIN'], globalRoles: ['ADMIN'], transport: 'cookie' };
  supportAuth = { userId, sessionId: 'test-session', customerId: null, roles: ['SUPPORT'], globalRoles: ['SUPPORT'], transport: 'cookie' };
  adapter = new StubRentalAdapter();
  service = new RentalCatalogSyncService(prisma, adapter, () => clock);
  await resetRental();
});

after(async () => {
  await resetRental();
  await prisma.auditLog.deleteMany({ where: { actorId: userId } });
  await prisma.globalRoleAssignment.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

async function resetRental(): Promise<void> {
  await prisma.priceRule.deleteMany({
    where: {
      product: 'RENTAL',
      provider: PROVIDER,
      countryCode: { in: ['FR', 'BE', 'DE', 'AU', 'LT', 'PL', 'TH', 'US'] },
    },
  });
  const provider = await prisma.provider.findUnique({ where: { name: PROVIDER }, select: { id: true } });
  if (!provider) return;
  const numbers = await prisma.providerNumber.findMany({ where: { providerId: provider.id }, select: { id: true } });
  const ids = numbers.map((number) => number.id);
  if (ids.length > 0) await prisma.phoneNumber.deleteMany({ where: { providerNumberId: { in: ids } } });
  await prisma.providerNumber.deleteMany({ where: { providerId: provider.id } });
}

async function providerNumbers() {
  const provider = await prisma.provider.findUniqueOrThrow({ where: { name: PROVIDER }, select: { id: true } });
  return prisma.providerNumber.findMany({
    where: { providerId: provider.id },
    orderBy: { phoneE164: 'asc' },
  });
}

test('sync stores only provider-confirmed mobile inventory and stays idempotent', async () => {
  await resetRental();
  clock = NOW;
  adapter = new StubRentalAdapter();
  adapter.current = snapshot([
    candidate({ providerNumberId: 'did-fr', phoneE164: '+33123456789', countryCode: 'FR' }),
    candidate({
      providerNumberId: 'did-be',
      phoneE164: '+3212345678',
      countryCode: 'BE',
      monthlyCost: '3.00',
      setupCost: '0.00',
      capabilities: { smsInbound: true, voiceInbound: false },
    }),
    candidate({
      providerNumberId: 'did-de',
      phoneE164: '+4915112345678',
      countryCode: 'DE',
      monthlyCost: '4.20',
      registrationRequired: true,
    }),
  ]);
  service = new RentalCatalogSyncService(prisma, adapter, () => clock);

  const first = await service.sync(adminAuth, '127.0.0.1');
  assert.equal(first.status, 'SUCCESS');
  assert.equal(first.provider, PROVIDER);
  assert.equal(first.countries, 3);
  assert.equal(first.items, 3);
  assert.equal(first.created, 3);
  assert.equal(first.updated, 0);
  assert.equal(first.unavailable, 0);
  assert.equal(first.priceRulesCreated, 9);
  assert.equal(first.syncedAt, NOW.toISOString());

  const rows = await providerNumbers();
  assert.equal(rows.length, 3);
  const france = rows.find((row) => row.providerNumberId === 'did-fr')!;
  assert.equal(france.phoneE164, '+33123456789');
  assert.equal(france.countryCode, 'FR');
  assert.equal(france.providerType, 'MOBILE');
  assert.equal(france.providerSkuId, 'sku-did-fr');
  assert.deepEqual(france.capabilities, { smsInbound: true, voiceInbound: true, countryName: 'France' });
  assert.equal(france.availability, 'AVAILABLE');
  assert.equal(france.monthlyCost?.toFixed(2), '2.50');
  assert.equal(france.setupCost?.toFixed(2), '1.00');
  assert.equal(france.currency, 'USD');
  assert.equal(france.registrationRequired, false);
  assert.equal(france.lastSyncedAt.getTime(), NOW.getTime());

  const germany = rows.find((row) => row.providerNumberId === 'did-de')!;
  assert.equal(germany.registrationRequired, true);

  clock = new Date(NOW.getTime() + 60_000);
  const second = await service.sync(adminAuth);
  assert.equal(second.created, 0);
  assert.equal(second.updated, 3);
  assert.equal(second.unavailable, 0);
  assert.equal(second.priceRulesCreated, 0, 'an idempotent re-sync never duplicates default rules');
  const afterSync = await providerNumbers();
  assert.ok(afterSync.every((row) => row.lastSyncedAt.getTime() === clock.getTime()));

  const rules = await prisma.priceRule.findMany({
    where: { product: 'RENTAL', provider: PROVIDER, countryCode: { in: ['FR', 'BE', 'DE'] } },
    orderBy: [{ countryCode: 'asc' }, { currency: 'asc' }],
  });
  assert.equal(rules.length, 9);
  assert.ok(rules.every((rule) => rule.enabled));
  const eurRule = rules.find((rule) => rule.countryCode === 'FR' && rule.currency === 'EUR')!;
  assert.equal(eurRule.markupPercent.toFixed(2), '25.00');
  assert.equal(eurRule.fixedFee.toFixed(2), '0.10');
  assert.equal(eurRule.taxPercent.toFixed(2), '20.00');

  const audits = await prisma.auditLog.findMany({ where: { actorId: userId }, orderBy: { createdAt: 'asc' } });
  const syncAudits = audits.filter((entry) => entry.action === 'CATALOG_SYNC');
  assert.equal(syncAudits.length, 2);
  assert.equal((syncAudits[0]!.metadata as { priceRulesCreated?: number }).priceRulesCreated, 9);
  assert.equal((syncAudits[1]!.metadata as { priceRulesCreated?: number }).priceRulesCreated, 0);
  assert.equal(JSON.stringify(syncAudits).toLowerCase().includes('apikey'), false);
  assert.equal(JSON.stringify(syncAudits).includes('didww-test-key'), false);
});

test('sync provisions rules for newly discovered countries without overwriting existing rules', async () => {
  await resetRental();
  // Pre-existing customised and disabled rules must be preserved verbatim.
  await prisma.priceRule.createMany({
    data: [
      {
        product: 'RENTAL', countryCode: 'AU', provider: PROVIDER, currency: 'EUR',
        markupPercent: '42.00', fixedFee: '0.55', taxPercent: '10.00', rounding: 'NONE', enabled: true,
      },
      {
        product: 'RENTAL', countryCode: 'LT', provider: PROVIDER, currency: 'USD',
        markupPercent: '25.00', fixedFee: '0.10', taxPercent: '0.00', rounding: 'NONE', enabled: false,
      },
    ],
  });
  clock = NOW;
  adapter = new StubRentalAdapter();
  adapter.current = snapshot(
    [
      candidate({ providerNumberId: 'did-au', phoneE164: '+61255501234', countryCode: 'AU' }),
      candidate({ providerNumberId: 'did-lt', phoneE164: '+37060123456', countryCode: 'LT' }),
      candidate({ providerNumberId: 'did-pl', phoneE164: '+48500123456', countryCode: 'PL' }),
    ],
    {
      countries: [
        { code: 'AU', name: 'Australie', callingCode: '+61' },
        { code: 'LT', name: 'Lituanie', callingCode: '+370' },
        { code: 'PL', name: 'Pologne', callingCode: '+48' },
      ],
    },
  );
  service = new RentalCatalogSyncService(prisma, adapter, () => clock);

  const first = await service.sync(adminAuth);
  assert.equal(first.status, 'SUCCESS');
  assert.equal(first.items, 3);
  // 3 countries × 3 currencies = 9 slots, minus 2 already existing rules.
  assert.equal(first.priceRulesCreated, 7);

  const rules = await prisma.priceRule.findMany({
    where: { product: 'RENTAL', provider: PROVIDER, countryCode: { in: ['AU', 'LT', 'PL'] } },
  });
  assert.equal(rules.length, 9);
  const auEur = rules.find((rule) => rule.countryCode === 'AU' && rule.currency === 'EUR')!;
  assert.equal(auEur.markupPercent.toFixed(2), '42.00');
  assert.equal(auEur.fixedFee.toFixed(2), '0.55');
  assert.equal(auEur.taxPercent.toFixed(2), '10.00');
  const ltUsd = rules.find((rule) => rule.countryCode === 'LT' && rule.currency === 'USD')!;
  assert.equal(ltUsd.enabled, false, 'a disabled existing rule is never re-enabled by sync');
  const plXaf = rules.find((rule) => rule.countryCode === 'PL' && rule.currency === 'XAF')!;
  assert.equal(plXaf.enabled, true);
  assert.equal(plXaf.rounding, 'UP');

  const second = await service.sync(adminAuth);
  assert.equal(second.priceRulesCreated, 0);
  assert.equal(
    await prisma.priceRule.count({
      where: { product: 'RENTAL', provider: PROVIDER, countryCode: { in: ['AU', 'LT', 'PL'] } },
    }),
    9,
  );
});

test('a disappeared number becomes unavailable, while a sold number is never re-declared available', async () => {
  await resetRental();
  clock = NOW;
  adapter = new StubRentalAdapter();
  adapter.current = snapshot([
    candidate({ providerNumberId: 'did-fr', phoneE164: '+33123456789', countryCode: 'FR' }),
    candidate({ providerNumberId: 'did-be', phoneE164: '+3212345678', countryCode: 'BE' }),
    candidate({ providerNumberId: 'did-de', phoneE164: '+4915112345678', countryCode: 'DE' }),
  ]);
  service = new RentalCatalogSyncService(prisma, adapter, () => clock);
  await service.sync(adminAuth);

  const provider = await prisma.provider.findUniqueOrThrow({ where: { name: PROVIDER }, select: { id: true } });
  const belgium = await prisma.providerNumber.findUniqueOrThrow({
    where: { providerId_providerNumberId: { providerId: provider.id, providerNumberId: 'did-be' } },
  });
  await prisma.phoneNumber.create({
    data: {
      providerNumberId: belgium.id,
      phoneE164: belgium.phoneE164,
      countryCode: 'BE',
      type: 'MOBILE',
      capabilities: { smsInbound: true, voiceInbound: true },
      status: 'AVAILABLE',
    },
  });
  await prisma.providerNumber.update({ where: { id: belgium.id }, data: { availability: 'UNAVAILABLE' } });

  clock = new Date(NOW.getTime() + 60_000);
  adapter.current = snapshot([
    candidate({ providerNumberId: 'did-fr', phoneE164: '+33123456789', countryCode: 'FR' }),
    candidate({ providerNumberId: 'did-be', phoneE164: '+3212345678', countryCode: 'BE' }),
  ]);
  const result = await service.sync(adminAuth);
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.updated, 2);
  assert.equal(result.unavailable, 1);

  const rows = await providerNumbers();
  assert.equal(rows.find((row) => row.providerNumberId === 'did-fr')?.availability, 'AVAILABLE');
  assert.equal(
    rows.find((row) => row.providerNumberId === 'did-be')?.availability,
    'UNAVAILABLE',
    'a sold number keeps its lifecycle state even when the provider lists it again',
  );
  assert.equal(rows.find((row) => row.providerNumberId === 'did-de')?.availability, 'UNAVAILABLE');

  const list = await service.list(adminAuth, { availability: 'UNAVAILABLE' });
  assert.equal(list.total, 2);
  assert.equal(list.meta.availableCount, 1);
  assert.equal(list.meta.unavailableCount, 2);
  assert.equal(list.meta.staleCount, 1);

  const france = await service.list(adminAuth, { country: 'fr', search: '3312' });
  assert.equal(france.total, 1);
  assert.equal(france.items[0]?.countryCode, 'FR');
});

test('empty or blocked provider responses never wipe the catalogue', async () => {
  await resetRental();
  clock = NOW;
  adapter = new StubRentalAdapter();
  adapter.current = snapshot([
    candidate({ providerNumberId: 'did-fr', phoneE164: '+33123456789', countryCode: 'FR' }),
  ]);
  service = new RentalCatalogSyncService(prisma, adapter, () => clock);
  await service.sync(adminAuth);
  const before = await providerNumbers();

  adapter.current = snapshot([], {
    countries: [{ code: 'FR', name: 'France', callingCode: '+33' }],
    availableDidsEnabled: true,
  });
  clock = new Date(NOW.getTime() + 60_000);
  const empty = await service.sync(adminAuth);
  assert.equal(empty.status, 'EMPTY');
  assert.equal(empty.syncedAt, null);
  const afterEmpty = await providerNumbers();
  assert.equal(afterEmpty.length, before.length);
  assert.equal(afterEmpty[0]?.lastSyncedAt.getTime(), before[0]!.lastSyncedAt.getTime());

  adapter.current = snapshot([], {
    availableDidsEnabled: false,
    availableDidsBlocked: true,
  });
  const blocked = await service.sync(adminAuth);
  assert.equal(blocked.status, 'AVAILABLE_DIDS_DISABLED');
  assert.equal(blocked.syncedAt, null);
  const afterBlocked = await providerNumbers();
  assert.equal(afterBlocked[0]?.availability, 'AVAILABLE');
  assert.equal(afterBlocked[0]?.lastSyncedAt.getTime(), before[0]!.lastSyncedAt.getTime());

  const audits = await prisma.auditLog.findMany({ where: { actorId: userId } });
  assert.ok(audits.some((entry) => entry.action === 'CATALOG_SYNC_EMPTY'));
  assert.ok(audits.some((entry) => entry.action === 'CATALOG_SYNC_BLOCKED'));
});

test('provider failures and missing configuration are 503 without a database write', async () => {
  await resetRental();
  clock = NOW;
  adapter = new StubRentalAdapter();
  adapter.current = snapshot([
    candidate({ providerNumberId: 'did-fr', phoneE164: '+33123456789', countryCode: 'FR' }),
  ]);
  service = new RentalCatalogSyncService(prisma, adapter, () => clock);
  await service.sync(adminAuth);
  const before = await providerNumbers();

  adapter.failure = new DidwwError('PROVIDER_UNAVAILABLE', 'DIDWW est temporairement indisponible.', true);
  await assert.rejects(
    () => service.sync(adminAuth),
    (error: unknown) => error instanceof ServiceUnavailableException,
  );
  const afterFailure = await providerNumbers();
  assert.equal(afterFailure[0]?.lastSyncedAt.getTime(), before[0]!.lastSyncedAt.getTime());

  adapter.failure = null;
  adapter.configured = false;
  await assert.rejects(
    () => service.sync(adminAuth),
    (error: unknown) => error instanceof ServiceUnavailableException,
  );

  adapter.configured = true;
  await assert.rejects(
    () => service.sync(supportAuth),
    (error: unknown) => error instanceof ForbiddenException,
  );
  assert.equal((await service.list(supportAuth, {})).total, 1);
});

test('unusable provider rows are skipped instead of guessed', async () => {
  await resetRental();
  clock = NOW;
  adapter = new StubRentalAdapter();
  adapter.current = snapshot([
    candidate({ providerNumberId: 'did-ok', phoneE164: '+33123456789', countryCode: 'FR' }),
    candidate({ providerNumberId: 'did-local', phoneE164: '0123456789', countryCode: 'FR' }),
    candidate({ providerNumberId: 'did-country', phoneE164: '+12125550123', countryCode: 'USA' }),
    candidate({ providerNumberId: 'did-free', phoneE164: '+12125550124', countryCode: 'US', monthlyCost: '' }),
    candidate({ providerNumberId: 'did-currency', phoneE164: '+12125550125', countryCode: 'US', currency: 'DOLLARS' }),
    candidate({ providerNumberId: '', phoneE164: '+12125550126', countryCode: 'US' }),
    candidate({ providerNumberId: 'did-typed', phoneE164: '+12125550127', countryCode: 'US', type: 'FIXED' as never }),
  ]);
  service = new RentalCatalogSyncService(prisma, adapter, () => clock);

  const result = await service.sync(adminAuth);
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.items, 1);
  assert.equal(result.created, 1);
  assert.equal(result.skipped.invalidNumber, 1);
  assert.equal(result.skipped.unknownCountry, 1);
  assert.equal(result.skipped.unknownGroup, 2);
  assert.equal(result.skipped.missingPrice, 2);

  const rows = await providerNumbers();
  assert.deepEqual(rows.map((row) => row.providerNumberId), ['did-ok']);
});

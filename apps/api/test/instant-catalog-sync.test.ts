import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test, { after, before } from 'node:test';
import { ForbiddenException, ServiceUnavailableException, BadRequestException } from '@nestjs/common';
import '../src/config/env.js';
import type { AuthContext } from '../src/auth/auth.types.js';
import { InstantCatalogSyncService } from '../src/catalog/instant-catalog-sync.service.js';
import { PvacodesError } from '../src/integrations/telephony/pvacodes.adapter.js';
import type {
  InstantApp,
  InstantCancelResult,
  InstantCountry,
  InstantHistoryFilter,
  InstantHistoryOrder,
  InstantNumber,
  InstantNumberPort,
  InstantNumberRequest,
  InstantSmsResult,
} from '../src/integrations/ports/instant-number.port.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const prisma = new PrismaService();
const PROVIDER = 'PVACODES';
const NOW = new Date('2026-12-04T12:00:00.000Z');

function country(code: string, name: string, callingCode: string): InstantCountry {
  return { code, name, callingCode };
}

function app(id: string, name: string, price: string): InstantApp {
  return { id, name, price, currency: 'EUR' };
}

class StubInstantAdapter implements InstantNumberPort {
  readonly name = 'stub-pvacodes';
  countries: InstantCountry[] = [
    country('FR', 'France', '+33'),
    country('BE', 'Belgique', '+32'),
    country('DE', 'Allemagne', '+49'),
  ];
  apps: Record<string, InstantApp[]> = {
    FR: [
      app('FR:whatsapp', 'WhatsApp', '0.45'),
      app('FR:telegram', 'Telegram', '0.40'),
      app('FR:instagram', 'Instagram', '0.55'),
      app('FR:google', 'Google', '0.60'),
    ],
    BE: [
      app('BE:whatsapp', 'WhatsApp', '0.50'),
      app('BE:telegram', 'Telegram', '0.45'),
      app('BE:tiktok', 'TikTok', '0.58'),
    ],
    DE: [
      app('DE:whatsapp', 'WhatsApp', '0.48'),
      app('DE:google', 'Google', '0.62'),
      app('DE:amazon', 'Amazon', '0.52'),
    ],
  };
  failCountries: Error | null = null;
  failApps: Error | null = null;
  clearCalls = 0;
  requestedCountryNames: Array<{ code: string; name?: string }> = [];

  isConfigured(): boolean {
    return true;
  }

  clearCache(): void {
    this.clearCalls += 1;
  }

  async getCountries(): Promise<InstantCountry[]> {
    if (this.failCountries) throw this.failCountries;
    return this.countries.map((item) => ({ ...item }));
  }

  async getApps(countryCode: string, countryName?: string): Promise<InstantApp[]> {
    this.requestedCountryNames.push({ code: countryCode, name: countryName });
    if (this.failApps) throw this.failApps;
    return (this.apps[countryCode] ?? []).map((item) => ({ ...item }));
  }

  async getPrice(countryCode: string, appName: string): Promise<{ amount: string; currency: string }> {
    const found = (this.apps[countryCode] ?? []).find((item) => item.name === appName);
    if (!found) throw new PvacodesError('INVALID_PARAMETERS', 'unknown app');
    return { amount: found.price, currency: found.currency };
  }

  async getBalance(): Promise<{ amount: string; currency: string | null }> {
    return { amount: '0.00', currency: null };
  }

  async requestNumber(_input: InstantNumberRequest): Promise<InstantNumber> {
    throw new Error('not used by the catalogue test');
  }

  async getSms(_providerOrderId: string): Promise<InstantSmsResult> {
    throw new Error('not used by the catalogue test');
  }

  async cancelNumber(_providerOrderId: string): Promise<InstantCancelResult> {
    throw new Error('not used by the catalogue test');
  }

  async getHistory(_filter?: InstantHistoryFilter): Promise<InstantHistoryOrder[]> {
    return [];
  }
}

let adapter: StubInstantAdapter;
let service: InstantCatalogSyncService;
let userId: string;
let adminAuth: AuthContext;
let supportAuth: AuthContext;
let clock = NOW;

before(async () => {
  const role = await prisma.role.upsert({ where: { name: 'ADMIN' }, update: {}, create: { name: 'ADMIN' } });
  const user = await prisma.user.create({
    data: {
      email: `catalog-${randomUUID()}@example.test`,
      name: 'Catalogue tester',
      passwordHash: 'unused-test-hash',
      status: 'ACTIVE',
      emailVerifiedAt: new Date(),
    },
  });
  userId = user.id;
  await prisma.globalRoleAssignment.create({ data: { userId, roleId: role.id } });
  adminAuth = { userId, sessionId: 'test-session', customerId: null, roles: ['ADMIN'], globalRoles: ['ADMIN'], transport: 'cookie' };
  supportAuth = { userId, sessionId: 'test-session', customerId: null, roles: ['SUPPORT'], globalRoles: ['SUPPORT'], transport: 'cookie' };
  adapter = new StubInstantAdapter();
  service = new InstantCatalogSyncService(prisma, adapter, () => clock);
  await resetCatalog();
});

after(async () => {
  await resetCatalog();
  await prisma.auditLog.deleteMany({ where: { actorId: userId } });
  await prisma.globalRoleAssignment.deleteMany({ where: { userId } });
  await prisma.user.deleteMany({ where: { id: userId } });
  await prisma.$disconnect();
});

async function resetCatalog(): Promise<void> {
  const provider = await prisma.provider.findUnique({ where: { name: PROVIDER }, select: { id: true } });
  if (provider) await prisma.providerCatalogItem.deleteMany({ where: { providerId: provider.id } });
}

async function catalogItems() {
  const provider = await prisma.provider.findUniqueOrThrow({ where: { name: PROVIDER }, select: { id: true } });
  return prisma.providerCatalogItem.findMany({ where: { providerId: provider.id }, orderBy: [{ countryCode: 'asc' }, { appName: 'asc' }] });
}

test('sync creates the whole PVACodes catalogue disabled, then updates it idempotently', async () => {
  clock = NOW;
  const first = await service.sync(adminAuth, '127.0.0.1');
  assert.equal(first.status, 'SUCCESS');
  assert.equal(first.provider, PROVIDER);
  assert.equal(first.countries, 3);
  assert.equal(first.items, 10);
  assert.equal(first.created, 10);
  assert.equal(first.updated, 0);
  assert.equal(first.disabled, 0);
  assert.equal(first.skipped, 0);
  assert.equal(first.syncedAt, NOW.toISOString());
  assert.equal(adapter.clearCalls, 1);
  assert.deepEqual(adapter.requestedCountryNames, [
    { code: 'FR', name: 'France' },
    { code: 'BE', name: 'Belgique' },
    { code: 'DE', name: 'Allemagne' },
  ], 'the sync forwards the exact provider country spelling for every country');

  const created = await catalogItems();
  assert.equal(created.length, 10);
  assert.ok(created.every((item) => item.enabled === false), 'new items must never be visible by default');
  assert.equal(created.find((item) => item.externalId === 'fr:whatsapp')?.providerPrice.toFixed(2), '0.45');

  const target = created.find((item) => item.externalId === 'be:whatsapp')!;
  const enabled = await service.setEnabled(adminAuth, target.id, { enabled: true }, '127.0.0.1');
  assert.equal(enabled.enabled, true);

  clock = new Date(NOW.getTime() + 60_000);
  const second = await service.sync(adminAuth);
  assert.equal(second.created, 0);
  assert.equal(second.updated, 10);
  assert.equal(second.disabled, 0);

  const afterSync = await catalogItems();
  assert.equal(afterSync.find((item) => item.id === target.id)?.enabled, true, 'an admin enable survives a sync');
  assert.ok(afterSync.every((item) => item.lastSyncedAt.getTime() === clock.getTime()));

  const search = await service.list(adminAuth, { search: 'whatsapp' });
  assert.equal(search.total, 3);
  assert.equal(search.meta.lastSyncAt, clock.toISOString());
  assert.equal(search.meta.staleCount, 0);
  assert.ok(search.items.every((item) => item.stale === false));

  const france = await service.list(adminAuth, { country: 'fr' });
  assert.equal(france.total, 4);
  const onlyEnabled = await service.list(adminAuth, { enabled: 'true' });
  assert.equal(onlyEnabled.total, 1);
  assert.deepEqual(onlyEnabled.items[0]?.appName, 'WhatsApp');

  const audits = await prisma.auditLog.findMany({ where: { actorId: userId }, orderBy: { createdAt: 'asc' } });
  assert.equal(audits.filter((entry) => entry.action === 'CATALOG_SYNC').length, 2);
  assert.equal(audits.filter((entry) => entry.action === 'ADMIN_CATALOG_ITEM_UPDATED').length, 1);
  assert.equal(JSON.stringify(audits).toLowerCase().includes('apikey'), false);
  assert.equal(JSON.stringify(audits).includes('pvacodes-test-key'), false);
});

test('a provider item that disappears is disabled and reported stale, never deleted', async () => {
  clock = new Date(NOW.getTime() + 120_000);
  adapter.countries = [country('FR', 'France', '+33')];
  adapter.apps = {
    FR: [app('FR:whatsapp', 'WhatsApp', '0.47'), app('FR:telegram', 'Telegram', '0.41')],
  };

  const result = await service.sync(adminAuth);
  assert.equal(result.status, 'SUCCESS');
  assert.equal(result.countries, 1);
  assert.equal(result.items, 2);
  assert.equal(result.disabled, 1, 'the enabled BE item must be disabled when it disappears');

  const items = await catalogItems();
  assert.equal(items.length, 10, 'rows are kept so admin decisions and history are not lost');
  const be = items.find((item) => item.externalId === 'be:whatsapp')!;
  assert.equal(be.enabled, false);

  const list = await service.list(adminAuth, { pageSize: 100 });
  assert.equal(list.meta.staleCount, 8);
  assert.equal(list.items.find((item) => item.externalId === 'be:whatsapp')?.stale, true);
  assert.equal(list.items.find((item) => item.externalId === 'fr:whatsapp')?.stale, false);

  // Restore the full fixture for the following tests.
  adapter.countries = [
    country('FR', 'France', '+33'),
    country('BE', 'Belgique', '+32'),
    country('DE', 'Allemagne', '+49'),
  ];
  adapter.apps = {
    FR: [app('FR:whatsapp', 'WhatsApp', '0.45'), app('FR:telegram', 'Telegram', '0.40'), app('FR:instagram', 'Instagram', '0.55'), app('FR:google', 'Google', '0.60')],
    BE: [app('BE:whatsapp', 'WhatsApp', '0.50'), app('BE:telegram', 'Telegram', '0.45'), app('BE:tiktok', 'TikTok', '0.58')],
    DE: [app('DE:whatsapp', 'WhatsApp', '0.48'), app('DE:google', 'Google', '0.62'), app('DE:amazon', 'Amazon', '0.52')],
  };
});

test('an empty or failed provider response never rewrites the catalogue', async () => {
  clock = new Date(NOW.getTime() + 180_000);
  await service.sync(adminAuth);
  const beforeCount = (await catalogItems()).length;

  adapter.countries = [];
  const empty = await service.sync(adminAuth);
  assert.equal(empty.status, 'EMPTY');
  assert.match(empty.message ?? '', /n’a pas été modifié/);
  assert.equal((await catalogItems()).length, beforeCount);

  adapter.countries = [country('FR', 'France', '+33')];
  adapter.apps = {};
  const emptyApps = await service.sync(adminAuth);
  assert.equal(emptyApps.status, 'EMPTY');
  assert.equal(emptyApps.skipped, 0);
  assert.equal((await catalogItems()).length, beforeCount);

  adapter.countries = [country('FR', 'France', '+33')];
  adapter.apps = { FR: [app('FR:whatsapp', 'WhatsApp', '0.45')] };
  adapter.failCountries = new PvacodesError('SERVICE_UNAVAILABLE', 'provider unavailable with secret', true);
  await assert.rejects(
    () => service.sync(adminAuth),
    (error: unknown) => {
      assert.ok(error instanceof ServiceUnavailableException);
      assert.equal(JSON.stringify(error.getResponse()).includes('secret'), false);
      return true;
    },
  );
  adapter.failCountries = null;
  adapter.failApps = new PvacodesError('RATE_LIMITED', 'rate limited', true);
  await assert.rejects(
    () => service.sync(adminAuth),
    (error: unknown) => error instanceof ServiceUnavailableException,
  );
  adapter.failApps = null;

  assert.equal((await catalogItems()).length, beforeCount);
});

test('catalogue mutations are role-guarded and audit their actor', async () => {
  await assert.rejects(() => service.sync(supportAuth), (error: unknown) => error instanceof ForbiddenException);
  const items = await catalogItems();
  await assert.rejects(
    () => service.setEnabled(supportAuth, items[0]!.id, { enabled: true }),
    (error: unknown) => error instanceof ForbiddenException,
  );
  await assert.rejects(
    () => service.setEnabled(adminAuth, items[0]!.id, { enabled: 'yes' }),
    (error: unknown) => error instanceof BadRequestException && error.message === 'Le champ enabled est obligatoire.',
  );
  await assert.rejects(
    () => service.setEnabled(adminAuth, 'not-a-uuid', { enabled: true }),
    (error: unknown) => error instanceof BadRequestException && error.message === 'Identifiant de service invalide.',
  );
  const read = await service.list(supportAuth, {});
  assert.ok(read.total > 0);
});

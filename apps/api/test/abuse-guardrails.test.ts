import assert from 'node:assert/strict';
import test from 'node:test';
import { ForbiddenException, HttpException, HttpStatus } from '@nestjs/common';
import '../src/config/env.js';
import type { AuthContext } from '../src/auth/auth.types.js';
import { GuardrailsService } from '../src/common/guardrails.service.js';
import { OrdersService } from '../src/orders/orders.service.js';
import type { PrismaService } from '../src/prisma/prisma.service.js';
import type { WalletService } from '../src/wallet/wallet.service.js';
import type { InstantCatalogService } from '../src/catalog/instant-catalog.service.js';
import type { RentalCatalogService } from '../src/catalog/rental-catalog.service.js';

const customerId = '00000000-0000-4000-8000-0000000000a1';
const auth: AuthContext = {
  userId: '00000000-0000-4000-8000-0000000000a2',
  sessionId: 'session',
  customerId: null,
  roles: [],
  globalRoles: ['ADMIN'],
  transport: 'cookie',
};

type CountWhere = { customerId?: string; kind?: string; createdAt?: { gte: Date } };

/** Builds a prisma double whose order.count distinguishes velocity/daily/weekly queries. */
function guardrailsPrisma(options: {
  blocked?: { kind: 'COUNTRY' | 'APP'; id: string; reason: string };
  recentOrders?: number;
  dailyInstant?: number;
  weeklyOrders?: number;
  activeRentals?: number;
  openFlag?: { id: string };
  calls?: { flags: number; audits: number };
}) {
  const calls = options.calls ?? { flags: 0, audits: 0 };
  const prisma = {
    blocklistEntry: {
      findFirst: async (args: { where: { kind: string } }) =>
        options.blocked && args.where.kind === options.blocked.kind ? { id: options.blocked.id, reason: options.blocked.reason } : null,
      findUnique: async () => null,
      upsert: async (args: { where: { kind_value: { kind: string; value: string } }; update: Record<string, unknown>; create: Record<string, unknown> }) => ({
        id: 'entry-1',
        kind: args.where.kind_value.kind,
        value: args.where.kind_value.value,
        reason: (args.create as { reason: string }).reason,
        enabled: true,
      }),
      delete: async () => ({}),
      findMany: async () => [],
    },
    order: {
      count: async (args: { where: CountWhere }) => {
        const gte = args.where.createdAt?.gte;
        if (args.where.kind === 'INSTANT') return options.dailyInstant ?? 0;
        if (!gte) return 0;
        // Velocity window (default 60 min) vs the 7-day manual-review window.
        return Date.now() - gte.getTime() < 2 * 60 * 60_000 ? (options.recentOrders ?? 0) : (options.weeklyOrders ?? 0);
      },
      findFirst: async () => null,
    },
    rentalSubscription: {
      count: async () => options.activeRentals ?? 0,
    },
    abuseFlag: {
      findFirst: async () => options.openFlag ?? null,
      create: async (args: { data: Record<string, unknown> }) => {
        calls.flags += 1;
        return { id: 'flag-1', ...args.data };
      },
      findUnique: async () => null,
      update: async (args: { where: { id: string }; data: Record<string, unknown> }) => ({ id: args.where.id, status: 'REVIEWED', ...args.data }),
      findMany: async () => [],
    },
    auditLog: {
      create: async () => {
        calls.audits += 1;
        return {};
      },
    },
    customer: { findUnique: async () => null },
  } as unknown as PrismaService;
  return { prisma, calls };
}

function service(prisma: PrismaService) {
  return new GuardrailsService(prisma);
}

test('a blocklisted country refuses the order with a 403', async () => {
  const { prisma } = guardrailsPrisma({ blocked: { kind: 'COUNTRY', id: 'entry-1', reason: 'Sanctions' } });
  const svc = service(prisma);
  await assert.rejects(
    svc.assertOrderAllowed(customerId, { kind: 'INSTANT', countryCode: 'KP', appName: 'WhatsApp' }),
    (err: unknown) => err instanceof ForbiddenException && /pays/i.test(err.message),
  );
});

test('a blocklisted app refuses the order with a 403 regardless of case', async () => {
  const { prisma } = guardrailsPrisma({ blocked: { kind: 'APP', id: 'entry-1', reason: 'Interdit par le fournisseur' } });
  const svc = service(prisma);
  await assert.rejects(
    svc.assertOrderAllowed(customerId, { kind: 'INSTANT', countryCode: 'FR', appName: 'telegram' }),
    (err: unknown) => err instanceof ForbiddenException && /application/i.test(err.message),
  );
});

test('order-creation velocity above the threshold is a 429', async () => {
  const { prisma } = guardrailsPrisma({ recentOrders: 10 });
  const svc = service(prisma);
  await assert.rejects(
    svc.assertOrderAllowed(customerId, { kind: 'INSTANT', countryCode: 'FR', appName: 'WhatsApp' }),
    (err: unknown) => err instanceof HttpException && err.getStatus() === HttpStatus.TOO_MANY_REQUESTS,
  );
});

test('the daily instant cap is a 429', async () => {
  const { prisma } = guardrailsPrisma({ dailyInstant: 20 });
  const svc = service(prisma);
  await assert.rejects(
    svc.assertOrderAllowed(customerId, { kind: 'INSTANT', countryCode: 'FR', appName: 'WhatsApp' }),
    (err: unknown) => err instanceof HttpException && err.getStatus() === HttpStatus.TOO_MANY_REQUESTS,
  );
});

test('the active-rental cap is a 429', async () => {
  const { prisma } = guardrailsPrisma({ activeRentals: 5 });
  const svc = service(prisma);
  await assert.rejects(
    svc.assertOrderAllowed(customerId, { kind: 'RENTAL', countryCode: 'FR' }),
    (err: unknown) => err instanceof HttpException && err.getStatus() === HttpStatus.TOO_MANY_REQUESTS,
  );
});

test('crossing the weekly volume threshold records an OPEN abuse flag with an audit entry, without blocking', async () => {
  const calls = { flags: 0, audits: 0 };
  const { prisma } = guardrailsPrisma({ weeklyOrders: 30, calls });
  const svc = service(prisma);
  await svc.assertOrderAllowed(customerId, { kind: 'INSTANT', countryCode: 'FR', appName: 'WhatsApp' });
  assert.equal(calls.flags, 1);
  assert.equal(calls.audits, 1);

  // A second attempt with an existing OPEN flag does not duplicate it.
  const calls2 = { flags: 0, audits: 0 };
  const { prisma: prisma2 } = guardrailsPrisma({ weeklyOrders: 30, openFlag: { id: 'flag-0' }, calls: calls2 });
  await service(prisma2).assertOrderAllowed(customerId, { kind: 'INSTANT', countryCode: 'FR', appName: 'WhatsApp' });
  assert.equal(calls2.flags, 0);
});

test('below the thresholds nothing is flagged and nothing blocks', async () => {
  const calls = { flags: 0, audits: 0 };
  const { prisma } = guardrailsPrisma({ weeklyOrders: 5, calls });
  await service(prisma).assertOrderAllowed(customerId, { kind: 'INSTANT', countryCode: 'FR', appName: 'WhatsApp' });
  assert.equal(calls.flags, 0);
  assert.equal(calls.audits, 0);
});

test('blocklist entries are validated and upserted', async () => {
  const { prisma } = guardrailsPrisma({});
  const svc = service(prisma);
  await assert.rejects(svc.addBlocklistEntry(auth, { kind: 'REGION', value: 'EU', reason: 'test' }), HttpException);
  await assert.rejects(svc.addBlocklistEntry(auth, { kind: 'COUNTRY', value: 'FRA', reason: 'test' }), HttpException);
  await assert.rejects(svc.addBlocklistEntry(auth, { kind: 'COUNTRY', value: 'FR', reason: 'x' }), HttpException);
  const entry = await svc.addBlocklistEntry(auth, { kind: 'country', value: 'kp', reason: 'Sanctions' });
  assert.equal(entry.kind, 'COUNTRY');
  assert.equal(entry.value, 'KP');
});

test('resolving an abuse flag reviews it and writes an audit entry', async () => {
  const calls = { flags: 0, audits: 0 };
  const prisma = {
    abuseFlag: {
      findUnique: async () => ({ id: 'flag-1', status: 'OPEN', customerId }),
      update: async (args: { where: { id: string } }) => ({ id: args.where.id, status: 'REVIEWED' }),
      findMany: async () => [],
    },
    auditLog: { create: async () => { calls.audits += 1; return {}; } },
  } as unknown as PrismaService;
  const updated = await service(prisma).resolveFlag(auth, 'flag-1', '127.0.0.1');
  assert.equal(updated.status, 'REVIEWED');
  assert.equal(calls.audits, 1);
});

test('OrdersService enforces the guardrails before reserving wallet funds', async () => {
  let reserved = false;
  const prisma = {
    order: { findFirst: async () => null },
    $transaction: async () => { throw new Error('must not run'); },
  } as unknown as PrismaService;
  const catalog = {
    quote: async () => ({
      pricing: { breakdown: { subtotal: '2.00', tax: '0.00', total: '2.00' }, providerCost: { amount: '1.00' } },
      snapshot: {},
      countryCode: 'KP',
      countryName: 'North Korea',
      appName: 'WhatsApp',
    }),
  } as unknown as InstantCatalogService;
  const wallet = { reserve: async () => { reserved = true; } } as unknown as WalletService;
  const guardrails = new GuardrailsService(guardrailsPrisma({ blocked: { kind: 'COUNTRY', id: 'entry-1', reason: 'Sanctions' } }).prisma);
  const orders = new OrdersService(prisma, wallet, catalog, {} as RentalCatalogService, undefined, undefined, undefined, undefined, guardrails);

  await assert.rejects(
    orders.createInstant({ ...auth, customerId }, { catalogItemId: '00000000-0000-4000-8000-0000000000b1', currency: 'EUR', idempotencyKey: 'guardrail-key-1' }),
    ForbiddenException,
  );
  assert.equal(reserved, false);
});

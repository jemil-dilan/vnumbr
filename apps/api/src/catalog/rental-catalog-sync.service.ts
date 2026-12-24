import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthContext } from '../auth/auth.types.js';
import { config } from '../config/configuration.js';
import { parseProviderAmount } from '../integrations/telephony/catalog-normalize.js';
import { countryDisplayName, isKnownCountryCode } from '../integrations/telephony/country-map.js';
import { DidwwError } from '../integrations/telephony/didww.adapter.js';
import type {
  RentalCandidate,
  RentalCatalogSkipped,
  RentalNumberPort,
} from '../integrations/ports/rental-number.port.js';
import { RENTAL_NUMBER_PORT } from '../integrations/ports/tokens.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { defaultPriceRuleCreateInputs } from '../pricing/default-price-rules.js';

const READ_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'SUPPORT']);
const WRITE_ROLES = new Set(['SUPER_ADMIN', 'ADMIN']);
const PROVIDER_NAME = 'DIDWW';
const AVAILABILITY_VALUES = new Set(['AVAILABLE', 'UNAVAILABLE', 'UNKNOWN']);

/** Test-only override for the rental catalogue clock; absent in production. */
export const RENTAL_CATALOG_CLOCK = Symbol('RENTAL_CATALOG_CLOCK');

export interface RentalCatalogSyncResult {
  status: 'SUCCESS' | 'EMPTY' | 'AVAILABLE_DIDS_DISABLED';
  provider: typeof PROVIDER_NAME;
  syncedAt: string | null;
  countries: number;
  items: number;
  created: number;
  updated: number;
  /** Rows marked UNAVAILABLE because the latest successful sync dropped them. */
  unavailable: number;
  /** Missing default price rules created for newly sellable countries. */
  priceRulesCreated: number;
  skipped: RentalCatalogSkipped;
  message?: string;
}

/**
 * Synchronises the DIDWW rental inventory into `ProviderNumber`.
 *
 * Rules:
 * - The provider is read before the database transaction; a provider failure
 *   never partially rewrites the inventory.
 * - Only numbers returned by DIDWW's available-DID inventory for an available
 *   mobile DID group are persisted. There is no fallback inventory and no
 *   country list invented by the platform.
 * - Capabilities come from the DID group `features` (`sms_in`, `voice_in`);
 *   an absent feature stays `false`.
 * - A number that disappeared from a successful non-empty sync becomes
 *   UNAVAILABLE, never deleted. Numbers already tied to a `PhoneNumber` are
 *   never marked unavailable automatically, so a sold rental is not resold.
 * - An empty response, or an account where `/available_dids` is disabled
 *   (B-004), is a no-op with an explicit status; the existing catalogue is
 *   preserved.
 * - The API key and bearer token never reach the database, audit rows or API
 *   responses.
 */
@Injectable()
export class RentalCatalogSyncService {
  private readonly clock: () => Date;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(RENTAL_NUMBER_PORT) private readonly adapter: RentalNumberPort,
    @Optional() @Inject(RENTAL_CATALOG_CLOCK) clock?: () => Date,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  async sync(auth: AuthContext, requestIp?: string): Promise<RentalCatalogSyncResult> {
    assertRole(auth, WRITE_ROLES);
    if (!this.adapter.isConfigured()) {
      throw new ServiceUnavailableException(
        'DIDWW n’est pas configuré : renseignez DIDWW_API_KEY côté serveur avant de synchroniser.',
      );
    }

    let snapshot;
    try {
      snapshot = await this.adapter.getCatalog();
    } catch (error) {
      if (error instanceof DidwwError && error.code === 'AVAILABLE_DIDS_DISABLED') {
        await this.audit(auth, 'CATALOG_SYNC_BLOCKED', {
          provider: PROVIDER_NAME,
          reason: 'AVAILABLE_DIDS_DISABLED',
        }, requestIp);
        return {
          status: 'AVAILABLE_DIDS_DISABLED',
          provider: PROVIDER_NAME,
          syncedAt: null,
          countries: 0,
          items: 0,
          created: 0,
          updated: 0,
          unavailable: 0,
          priceRulesCreated: 0,
          skipped: emptySkipped(),
          message:
            'La sélection de DIDs DIDWW n’est pas activée pour ce compte (B-004). Le catalogue existant n’a pas été modifié.',
        };
      }
      throw this.providerFailure(error);
    }

    const now = this.clock();
    const skipped = { ...snapshot.skipped };
    const countryNames = new Map<string, string>();
    for (const country of snapshot.countries) {
      const code = typeof country.code === 'string' ? country.code.trim().toUpperCase() : '';
      const name = typeof country.name === 'string' ? country.name.trim() : '';
      if (/^[A-Z]{2}$/.test(code) && name) countryNames.set(code, name.slice(0, 120));
    }

    if (!snapshot.availableDidsEnabled) {
      const blocked = snapshot.availableDidsBlocked;
      if (snapshot.mobileGroups === 0 && !blocked) {
        await this.audit(auth, 'CATALOG_SYNC_EMPTY', {
          provider: PROVIDER_NAME,
          reason: 'NO_MOBILE_GROUPS',
          countries: snapshot.countries.length,
          skipped,
        }, requestIp);
        return {
          status: 'EMPTY',
          provider: PROVIDER_NAME,
          syncedAt: null,
          countries: snapshot.countries.length,
          items: 0,
          created: 0,
          updated: 0,
          unavailable: 0,
          priceRulesCreated: 0,
          skipped,
          message:
            'DIDWW n’a renvoyé aucun DID group mobile disponible. Le catalogue existant n’a pas été modifié.',
        };
      }

      await this.audit(auth, 'CATALOG_SYNC_BLOCKED', {
        provider: PROVIDER_NAME,
        reason: blocked ? 'AVAILABLE_DIDS_FORBIDDEN' : 'AVAILABLE_DIDS_DISABLED',
        countries: snapshot.countries.length,
        mobileGroups: snapshot.mobileGroups,
        skipped,
      }, requestIp);
      return {
        status: 'AVAILABLE_DIDS_DISABLED',
        provider: PROVIDER_NAME,
        syncedAt: null,
        countries: snapshot.countries.length,
        items: 0,
        created: 0,
        updated: 0,
        unavailable: 0,
        priceRulesCreated: 0,
        skipped,
        message: blocked
          ? 'DIDWW a refusé l’accès à la sélection de DIDs (B-004). Le catalogue existant n’a pas été modifié.'
          : 'Aucun DID group mobile DIDWW n’autorise la sélection de DIDs (B-004). Le catalogue existant n’a pas été modifié.',
      };
    }

    const rows = new Map<string, SyncedRentalCandidate>();
    for (const number of snapshot.numbers) {
      const providerNumberId = typeof number.providerNumberId === 'string'
        ? number.providerNumberId.trim()
        : '';
      if (!providerNumberId) {
        skipped.unknownGroup += 1;
        continue;
      }
      if (number.type !== 'MOBILE') {
        skipped.unknownGroup += 1;
        continue;
      }
      const countryCode = typeof number.countryCode === 'string'
        ? number.countryCode.trim().toUpperCase()
        : '';
      if (!/^[A-Z]{2}$/.test(countryCode)) {
        skipped.unknownCountry += 1;
        continue;
      }
      const phoneE164 = normalizeE164(number.phoneE164);
      if (!phoneE164) {
        skipped.invalidNumber += 1;
        continue;
      }
      const monthlyCost = parseProviderAmount(number.monthlyCost);
      if (!monthlyCost) {
        skipped.missingPrice += 1;
        continue;
      }
      const setupCost = parseProviderAmount(number.setupCost) ?? '0.00';
      const currency = typeof number.currency === 'string'
        ? number.currency.trim().toUpperCase()
        : '';
      if (!/^[A-Z]{3}$/.test(currency)) {
        skipped.missingPrice += 1;
        continue;
      }
      const capabilities = number.capabilities ?? { smsInbound: false, voiceInbound: false };
      const countryName = countryNames.get(countryCode)
        ?? (isKnownCountryCode(countryCode) ? countryDisplayName(countryCode) : null);
      rows.set(providerNumberId, {
        ...number,
        provider: PROVIDER_NAME,
        providerNumberId,
        phoneE164,
        countryCode,
        type: 'MOBILE',
        capabilities: {
          smsInbound: capabilities.smsInbound === true,
          voiceInbound: capabilities.voiceInbound === true,
          ...(countryName ? { countryName } : {}),
        },
        monthlyCost,
        setupCost,
        currency,
        registrationRequired: number.registrationRequired === true,
      });
    }

    if (snapshot.countries.length === 0 && rows.size === 0) {
      await this.audit(auth, 'CATALOG_SYNC_EMPTY', { provider: PROVIDER_NAME }, requestIp);
      return {
        status: 'EMPTY',
        provider: PROVIDER_NAME,
        syncedAt: null,
        countries: 0,
        items: 0,
        created: 0,
        updated: 0,
        unavailable: 0,
        priceRulesCreated: 0,
        skipped,
        message: 'DIDWW n’a renvoyé aucun pays ni aucun numéro. Le catalogue existant n’a pas été modifié.',
      };
    }

    if (rows.size === 0) {
      await this.audit(auth, 'CATALOG_SYNC_EMPTY', {
        provider: PROVIDER_NAME,
        countries: snapshot.countries.length,
        skipped,
      }, requestIp);
      return {
        status: 'EMPTY',
        provider: PROVIDER_NAME,
        syncedAt: null,
        countries: snapshot.countries.length,
        items: 0,
        created: 0,
        updated: 0,
        unavailable: 0,
        priceRulesCreated: 0,
        skipped,
        message:
          'DIDWW n’a renvoyé aucun numéro mobile vendable. Le catalogue existant n’a pas été modifié.',
      };
    }

    const result = await this.prisma.$transaction(async (tx) => {
      const provider = await tx.provider.upsert({
        where: { name: PROVIDER_NAME },
        create: { name: PROVIDER_NAME },
        update: {},
        select: { id: true },
      });

      const existing = await tx.providerNumber.findMany({
        where: {
          providerId: provider.id,
          providerNumberId: { in: [...rows.keys()] },
        },
        select: {
          id: true,
          providerNumberId: true,
          providerSkuId: true,
          phoneE164: true,
          countryCode: true,
          providerType: true,
          capabilities: true,
          availability: true,
          monthlyCost: true,
          setupCost: true,
          currency: true,
          registrationRequired: true,
          phoneNumber: { select: { id: true } },
        },
      });
      const existingById = new Map(existing.map((item) => [item.providerNumberId, item]));
      const seenProviderNumberIds = [...rows.keys()];

      const needsRowUpdate = (current: (typeof existing)[number], row: SyncedRentalCandidate): boolean => {
        const currentCapabilities = readCapabilities(current.capabilities);
        return current.providerSkuId !== (row.providerSkuId ?? null)
          || current.phoneE164 !== row.phoneE164
          || current.countryCode !== row.countryCode
          || current.providerType !== 'MOBILE'
          || currentCapabilities.smsInbound !== row.capabilities.smsInbound
          || currentCapabilities.voiceInbound !== row.capabilities.voiceInbound
          || currentCapabilities.countryName !== (row.capabilities.countryName ?? null)
          || (!current.phoneNumber && current.availability !== 'AVAILABLE')
          || current.monthlyCost?.toFixed(2) !== row.monthlyCost
          || current.setupCost?.toFixed(2) !== row.setupCost
          || current.currency !== row.currency
          || current.registrationRequired !== row.registrationRequired;
      };

      const newRows: Prisma.ProviderNumberCreateManyInput[] = [];
      for (const row of rows.values()) {
        const current = existingById.get(row.providerNumberId);
        if (!current) {
          newRows.push({
            providerId: provider.id,
            providerNumberId: row.providerNumberId,
            providerSkuId: row.providerSkuId ?? null,
            phoneE164: row.phoneE164,
            countryCode: row.countryCode,
            providerType: 'MOBILE',
            capabilities: row.capabilities as unknown as Prisma.InputJsonObject,
            availability: 'AVAILABLE',
            monthlyCost: row.monthlyCost,
            setupCost: row.setupCost,
            currency: row.currency,
            registrationRequired: row.registrationRequired,
            lastSyncedAt: now,
          });
          continue;
        }

        if (!needsRowUpdate(current, row)) continue;
        await tx.providerNumber.update({
          where: { id: current.id },
          data: {
            providerSkuId: row.providerSkuId ?? null,
            phoneE164: row.phoneE164,
            countryCode: row.countryCode,
            providerType: 'MOBILE',
            capabilities: row.capabilities as unknown as Prisma.InputJsonObject,
            monthlyCost: row.monthlyCost,
            setupCost: row.setupCost,
            currency: row.currency,
            registrationRequired: row.registrationRequired,
            // A sold number keeps its lifecycle state; only free inventory can
            // be re-declared available by a provider sync.
            ...(current.phoneNumber ? {} : { availability: 'AVAILABLE' as const }),
          },
        });
      }

      const created = newRows.length > 0
        ? (await tx.providerNumber.createMany({ data: newRows, skipDuplicates: true })).count
        : 0;
      await tx.providerNumber.updateMany({
        where: { providerId: provider.id, providerNumberId: { in: seenProviderNumberIds } },
        data: { lastSyncedAt: now },
      });
      const updated = existing.length;

      const stale = await tx.providerNumber.updateMany({
        where: {
          providerId: provider.id,
          availability: 'AVAILABLE',
          providerNumberId: { notIn: seenProviderNumberIds },
          phoneNumber: { is: null },
        },
        data: { availability: 'UNAVAILABLE' },
      });

      // A country is only sellable when it has an enabled price rule (D-010).
      // Provision placeholder defaults for newly discovered countries, but
      // never overwrite an existing rule: an operator's customised or
      // disabled rule always wins.
      const syncedCountries = [...new Set([...rows.values()].map((row) => row.countryCode))];
      const defaultRules = syncedCountries.flatMap((countryCode) =>
        defaultPriceRuleCreateInputs('RENTAL', PROVIDER_NAME, countryCode),
      );
      const priceRulesCreated = defaultRules.length > 0
        ? (await tx.priceRule.createMany({ data: defaultRules, skipDuplicates: true })).count
        : 0;

      await tx.auditLog.create({
        data: {
          actorId: auth.userId,
          action: 'CATALOG_SYNC',
          targetType: 'PROVIDER_NUMBER',
          targetId: PROVIDER_NAME,
          metadata: {
            countries: snapshot.countries.length,
            items: rows.size,
            created,
            updated,
            unavailable: stale.count,
            priceRulesCreated,
            skipped,
          },
          ipAddress: requestIp?.slice(0, 64),
        },
      });

      return { created, updated, unavailable: stale.count, priceRulesCreated };
    }, { timeout: 60_000 });

    return {
      status: 'SUCCESS',
      provider: PROVIDER_NAME,
      syncedAt: now.toISOString(),
      countries: snapshot.countries.length,
      items: rows.size,
      ...result,
      skipped,
    };
  }

  async list(auth: AuthContext, query: Record<string, unknown>) {
    assertRole(auth, READ_ROLES);
    const page = positiveInteger(query.page, 1, 100_000);
    const pageSize = positiveInteger(query.pageSize, 25, 100);
    const search = typeof query.search === 'string' ? query.search.trim().slice(0, 40) : '';
    const countryCode = typeof query.country === 'string' && query.country.trim()
      ? query.country.trim().toUpperCase()
      : undefined;
    if (countryCode && !/^[A-Z]{2}$/.test(countryCode)) {
      throw new BadRequestException('Code pays invalide.');
    }
    const availability = typeof query.availability === 'string' && query.availability.trim()
      ? query.availability.trim().toUpperCase()
      : undefined;
    if (availability && !AVAILABILITY_VALUES.has(availability)) {
      throw new BadRequestException('Le filtre availability est invalide.');
    }

    const provider = await this.prisma.provider.findUnique({
      where: { name: PROVIDER_NAME },
      select: { id: true },
    });
    if (!provider) {
      return {
        items: [],
        page,
        pageSize,
        total: 0,
        meta: {
          provider: PROVIDER_NAME,
          mode: config.integrationMode,
          providerConfigured: this.adapter.isConfigured(),
          lastSyncAt: null,
          staleCount: 0,
          availableCount: 0,
          unavailableCount: 0,
        },
      };
    }

    const where: Prisma.ProviderNumberWhereInput = {
      providerId: provider.id,
      ...(countryCode ? { countryCode } : {}),
      ...(availability
        ? { availability: availability as 'AVAILABLE' | 'UNAVAILABLE' | 'UNKNOWN' }
        : {}),
      ...(search ? { phoneE164: { contains: search } } : {}),
    };

    const lastSync = await this.prisma.providerNumber.aggregate({
      where: { providerId: provider.id },
      _max: { lastSyncedAt: true },
    });
    const lastSyncAt = lastSync._max.lastSyncedAt;

    const [items, total, staleCount, availableCount, unavailableCount] = await Promise.all([
      this.prisma.providerNumber.findMany({
        where,
        orderBy: [{ countryCode: 'asc' }, { phoneE164: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          providerNumberId: true,
          providerSkuId: true,
          phoneE164: true,
          countryCode: true,
          providerType: true,
          capabilities: true,
          availability: true,
          monthlyCost: true,
          setupCost: true,
          currency: true,
          registrationRequired: true,
          lastSyncedAt: true,
          updatedAt: true,
        },
      }),
      this.prisma.providerNumber.count({ where }),
      this.prisma.providerNumber.count({
        where: lastSyncAt
          ? { providerId: provider.id, lastSyncedAt: { lt: lastSyncAt } }
          : { providerId: provider.id, id: { in: [] } },
      }),
      this.prisma.providerNumber.count({
        where: { providerId: provider.id, availability: 'AVAILABLE' },
      }),
      this.prisma.providerNumber.count({
        where: { providerId: provider.id, availability: 'UNAVAILABLE' },
      }),
    ]);

    return {
      items: items.map((item) => ({
        ...item,
        capabilities: readCapabilities(item.capabilities),
        monthlyCost: item.monthlyCost?.toFixed(2) ?? null,
        setupCost: item.setupCost?.toFixed(2) ?? null,
        stale: lastSyncAt ? item.lastSyncedAt.getTime() < lastSyncAt.getTime() : false,
      })),
      page,
      pageSize,
      total,
      meta: {
        provider: PROVIDER_NAME,
        mode: config.integrationMode,
        providerConfigured: this.adapter.isConfigured(),
        lastSyncAt: lastSyncAt?.toISOString() ?? null,
        staleCount,
        availableCount,
        unavailableCount,
      },
    };
  }

  private providerFailure(error: unknown): never {
    if (error instanceof DidwwError) {
      const message = error.code === 'NOT_CONFIGURED'
        ? 'DIDWW n’est pas configuré : vérifiez la clé API côté serveur.'
        : 'La synchronisation DIDWW a échoué. Le catalogue existant n’a pas été modifié.';
      throw new ServiceUnavailableException({ statusCode: 503, message, providerCode: error.code });
    }
    throw error;
  }

  private async audit(
    auth: AuthContext,
    action: string,
    metadata: Prisma.InputJsonObject,
    requestIp?: string,
  ): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        actorId: auth.userId,
        action,
        targetType: 'PROVIDER_NUMBER',
        targetId: PROVIDER_NAME,
        metadata,
        ipAddress: requestIp?.slice(0, 64),
      },
    });
  }
}

function emptySkipped(): RentalCatalogSkipped {
  return { unknownCountry: 0, unknownGroup: 0, invalidNumber: 0, missingPrice: 0 };
}

function normalizeE164(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!/^\+?[0-9][0-9\s()-]*$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.startsWith('0') || digits.length < 8 || digits.length > 15) return null;
  return `+${digits}`;
}

function readCapabilities(value: Prisma.JsonValue): {
  smsInbound: boolean;
  voiceInbound: boolean;
  countryName: string | null;
} {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { smsInbound: false, voiceInbound: false, countryName: null };
  }
  const record = value as Record<string, unknown>;
  return {
    smsInbound: record.smsInbound === true,
    voiceInbound: record.voiceInbound === true,
    countryName: typeof record.countryName === 'string' && record.countryName.trim()
      ? record.countryName.trim()
      : null,
  };
}

interface SyncedRentalCandidate extends RentalCandidate {
  capabilities: RentalCandidate['capabilities'] & { countryName?: string };
}

function assertRole(auth: AuthContext, allowed: Set<string>): void {
  if (!auth.globalRoles.some((role) => allowed.has(role))) throw new ForbiddenException('Accès administrateur requis.');
}

function positiveInteger(value: unknown, fallback: number, max: number): number {
  if (value === undefined || value === '') return fallback;
  const number = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
  if (!Number.isSafeInteger(number) || number < 1 || number > max) throw new BadRequestException('Paramètres de pagination invalides.');
  return number;
}

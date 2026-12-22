import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import type { AuthContext } from '../auth/auth.types.js';
import { config } from '../config/configuration.js';
import { parseProviderAmount, slugifyAppName } from '../integrations/telephony/catalog-normalize.js';
import { PvacodesError } from '../integrations/telephony/pvacodes.adapter.js';
import type { InstantCountry, InstantNumberPort } from '../integrations/ports/instant-number.port.js';
import { INSTANT_NUMBER_PORT } from '../integrations/ports/tokens.js';
import { PrismaService } from '../prisma/prisma.service.js';

const READ_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'SUPPORT']);
const WRITE_ROLES = new Set(['SUPER_ADMIN', 'ADMIN']);
const PROVIDER_NAME = 'PVACODES';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Test-only override for the catalogue clock; absent in production. */
export const CATALOG_CLOCK = Symbol('CATALOG_CLOCK');

interface CatalogRow {
  externalId: string;
  countryCode: string;
  countryName: string;
  appName: string;
  providerPrice: string;
  currency: string;
}

export interface InstantCatalogSyncResult {
  status: 'SUCCESS' | 'EMPTY';
  provider: typeof PROVIDER_NAME;
  syncedAt: string | null;
  countries: number;
  items: number;
  created: number;
  updated: number;
  /** Items disabled because the latest successful sync no longer returned them. */
  disabled: number;
  /** Provider rows ignored because the price, currency or name was unreadable. */
  skipped: number;
  message?: string;
}

/**
 * Synchronises the PVACodes catalogue into `ProviderCatalogItem`.
 *
 * Rules:
 * - Provider calls happen before the database transaction; a provider failure
 *   never partially rewrites the catalogue.
 * - A new item is created **disabled**. Only an admin (and later an enabled
 *   price rule) can make it visible, per D-010.
 * - An existing item keeps its admin `enabled` flag across syncs.
 * - A successful non-empty sync disables items that disappeared from the
 *   provider response and marks them stale (`lastSyncedAt` older than the
 *   latest sync). Rows are never deleted, so admin decisions are preserved.
 * - An empty provider response is a no-op with a clear message; it never wipes
 *   or disables the catalogue.
 * - The provider API key is never written to the database, an audit row or a
 *   response.
 */
@Injectable()
export class InstantCatalogSyncService {
  private readonly clock: () => Date;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(INSTANT_NUMBER_PORT) private readonly adapter: InstantNumberPort,
    @Optional() @Inject(CATALOG_CLOCK) clock?: () => Date,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  async sync(auth: AuthContext, requestIp?: string): Promise<InstantCatalogSyncResult> {
    assertRole(auth, WRITE_ROLES);
    if (!this.adapter.isConfigured()) {
      throw new ServiceUnavailableException(
        'PVACodes n’est pas configuré : renseignez PVACODES_API_KEY côté serveur avant de synchroniser.',
      );
    }

    this.adapter.clearCache();

    let countries: InstantCountry[];
    try {
      countries = await this.adapter.getCountries();
    } catch (error) {
      throw this.providerFailure(error);
    }

    const now = this.clock();
    if (countries.length === 0) {
      await this.audit(auth, 'CATALOG_SYNC_EMPTY', { provider: PROVIDER_NAME }, requestIp);
      return {
        status: 'EMPTY',
        provider: PROVIDER_NAME,
        syncedAt: null,
        countries: 0,
        items: 0,
        created: 0,
        updated: 0,
        disabled: 0,
        skipped: 0,
        message: 'PVACodes n’a renvoyé aucun pays connu. Le catalogue existant n’a pas été modifié.',
      };
    }

    const rows = new Map<string, CatalogRow>();
    let skipped = 0;
    for (const country of countries) {
      let apps;
      try {
        apps = await this.adapter.getApps(country.code, country.name);
      } catch (error) {
        throw this.providerFailure(error);
      }
      for (const app of apps) {
        const price = parseProviderAmount(app.price);
        const currency = app.currency.trim().toUpperCase();
        const name = app.name.trim();
        if (!price || !name || !/^[A-Z]{3}$/.test(currency) || !config.supportedCurrencies.includes(currency)) {
          skipped += 1;
          continue;
        }
        const externalId = `${country.code.toLowerCase()}:${slugifyAppName(name)}`;
        rows.set(externalId, {
          externalId,
          countryCode: country.code,
          countryName: country.name.trim().slice(0, 120),
          appName: name.slice(0, 120),
          providerPrice: price,
          currency,
        });
      }
    }

    if (rows.size === 0) {
      await this.audit(auth, 'CATALOG_SYNC_EMPTY', { provider: PROVIDER_NAME, countries: countries.length }, requestIp);
      return {
        status: 'EMPTY',
        provider: PROVIDER_NAME,
        syncedAt: null,
        countries: countries.length,
        items: 0,
        created: 0,
        updated: 0,
        disabled: 0,
        skipped,
        message: 'Aucun service exploitable n’a été renvoyé. Le catalogue existant n’a pas été modifié.',
      };
    }

    const provider = await this.prisma.provider.upsert({
      where: { name: PROVIDER_NAME },
      update: {},
      create: { name: PROVIDER_NAME, enabled: false },
      select: { id: true },
    });

    const seenIds = [...rows.keys()];
    const result = await this.prisma.$transaction(async (tx) => {
      let created = 0;
      let updated = 0;
      for (const row of rows.values()) {
        const existing = await tx.providerCatalogItem.findUnique({
          where: { providerId_externalId: { providerId: provider.id, externalId: row.externalId } },
          select: { id: true },
        });
        await tx.providerCatalogItem.upsert({
          where: { providerId_externalId: { providerId: provider.id, externalId: row.externalId } },
          update: {
            countryCode: row.countryCode,
            countryName: row.countryName,
            appName: row.appName,
            providerPrice: new Prisma.Decimal(row.providerPrice),
            currency: row.currency,
            lastSyncedAt: now,
          },
          create: {
            providerId: provider.id,
            externalId: row.externalId,
            countryCode: row.countryCode,
            countryName: row.countryName,
            appName: row.appName,
            providerPrice: new Prisma.Decimal(row.providerPrice),
            currency: row.currency,
            enabled: false,
            lastSyncedAt: now,
          },
        });
        if (existing) updated += 1;
        else created += 1;
      }

      const stale = await tx.providerCatalogItem.updateMany({
        where: { providerId: provider.id, enabled: true, externalId: { notIn: seenIds } },
        data: { enabled: false },
      });

      await tx.auditLog.create({
        data: {
          actorId: auth.userId,
          action: 'CATALOG_SYNC',
          targetType: 'PROVIDER_CATALOG',
          targetId: PROVIDER_NAME,
          metadata: {
            countries: countries.length,
            items: rows.size,
            created,
            updated,
            disabled: stale.count,
            skipped,
          },
          ipAddress: requestIp?.slice(0, 64),
        },
      });

      return { created, updated, disabled: stale.count };
    }, { timeout: 30_000 });

    return {
      status: 'SUCCESS',
      provider: PROVIDER_NAME,
      syncedAt: now.toISOString(),
      countries: countries.length,
      items: rows.size,
      ...result,
      skipped,
    };
  }

  async list(auth: AuthContext, query: Record<string, unknown>) {
    assertRole(auth, READ_ROLES);
    const page = positiveInteger(query.page, 1, 100_000);
    const pageSize = positiveInteger(query.pageSize, 25, 100);
    const search = typeof query.search === 'string' ? query.search.trim().slice(0, 120) : '';
    const countryCode = typeof query.country === 'string' && query.country.trim()
      ? query.country.trim().toUpperCase()
      : undefined;
    if (countryCode && !/^[A-Z]{2}$/.test(countryCode)) {
      throw new BadRequestException('Code pays invalide.');
    }
    let enabled: boolean | undefined;
    if (query.enabled !== undefined && query.enabled !== '') {
      if (query.enabled !== 'true' && query.enabled !== 'false') {
        throw new BadRequestException('Le filtre enabled doit être true ou false.');
      }
      enabled = query.enabled === 'true';
    }

    const provider = await this.prisma.provider.findUnique({ where: { name: PROVIDER_NAME }, select: { id: true } });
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
        },
      };
    }

    const where: Prisma.ProviderCatalogItemWhereInput = {
      providerId: provider.id,
      ...(countryCode ? { countryCode } : {}),
      ...(enabled === undefined ? {} : { enabled }),
      ...(search ? { appName: { contains: search, mode: 'insensitive' as const } } : {}),
    };

    const lastSync = await this.prisma.providerCatalogItem.aggregate({
      where: { providerId: provider.id },
      _max: { lastSyncedAt: true },
    });
    const lastSyncAt = lastSync._max.lastSyncedAt;

    const [items, total, staleCount] = await Promise.all([
      this.prisma.providerCatalogItem.findMany({
        where,
        orderBy: [{ countryCode: 'asc' }, { appName: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
        select: {
          id: true,
          externalId: true,
          countryCode: true,
          countryName: true,
          appName: true,
          providerPrice: true,
          currency: true,
          enabled: true,
          lastSyncedAt: true,
          updatedAt: true,
        },
      }),
      this.prisma.providerCatalogItem.count({ where }),
      this.prisma.providerCatalogItem.count({
        where: lastSyncAt
          ? { providerId: provider.id, lastSyncedAt: { lt: lastSyncAt } }
          : { providerId: provider.id, id: { in: [] } },
      }),
    ]);

    return {
      items: items.map((item) => ({
        ...item,
        providerPrice: item.providerPrice.toFixed(2),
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
      },
    };
  }

  async setEnabled(auth: AuthContext, itemId: string, input: unknown, requestIp?: string) {
    assertRole(auth, WRITE_ROLES);
    if (!UUID_PATTERN.test(itemId)) throw new BadRequestException('Identifiant de service invalide.');
    const body = input && typeof input === 'object' && !Array.isArray(input)
      ? input as Record<string, unknown>
      : {};
    if (typeof body.enabled !== 'boolean') {
      throw new BadRequestException('Le champ enabled est obligatoire.');
    }

    const item = await this.prisma.providerCatalogItem.findUnique({
      where: { id: itemId },
      select: { id: true, enabled: true, appName: true, countryCode: true, provider: { select: { name: true } } },
    });
    if (!item || item.provider.name !== PROVIDER_NAME) throw new NotFoundException('Service catalogue introuvable.');

    const updated = await this.prisma.providerCatalogItem.update({
      where: { id: item.id },
      data: { enabled: body.enabled },
      select: {
        id: true,
        externalId: true,
        countryCode: true,
        countryName: true,
        appName: true,
        providerPrice: true,
        currency: true,
        enabled: true,
        lastSyncedAt: true,
        updatedAt: true,
      },
    });

    await this.audit(auth, 'ADMIN_CATALOG_ITEM_UPDATED', {
      provider: PROVIDER_NAME,
      itemId: item.id,
      countryCode: item.countryCode,
      appName: item.appName,
      previousEnabled: item.enabled,
      enabled: updated.enabled,
    }, requestIp);

    return { ...updated, providerPrice: updated.providerPrice.toFixed(2) };
  }

  private providerFailure(error: unknown): never {
    if (error instanceof PvacodesError) {
      const message = error.code === 'NOT_CONFIGURED'
        ? 'PVACodes n’est pas configuré : vérifiez la clé API côté serveur.'
        : 'La synchronisation PVACodes a échoué. Le catalogue existant n’a pas été modifié.';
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
        targetType: 'PROVIDER_CATALOG',
        targetId: PROVIDER_NAME,
        metadata,
        ipAddress: requestIp?.slice(0, 64),
      },
    });
  }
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

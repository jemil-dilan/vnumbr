import { BadRequestException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { PricingService } from '../pricing/pricing.service.js';
import type { InstantQuote } from '../pricing/pricing.types.js';
import { normalizeCurrency } from '../wallet/money.js';
import { CATALOG_CLOCK } from './instant-catalog-sync.service.js';

const PROVIDER_NAME = 'PVACODES';
const DEFAULT_CURRENCY = 'EUR';
const COUNTRY_PATTERN = /^[A-Z]{2}$/;

export interface InstantCountrySummary {
  countryCode: string;
  countryName: string;
  /** Services priced in the requested currency for this country. */
  serviceCount: number;
  /** Cheapest tax-inclusive price in the requested currency. */
  fromTotal: string;
  currency: string;
}

export interface InstantServiceSummary {
  id: string;
  appName: string;
  countryCode: string;
  countryName: string;
  /** Only priced, enabled inventory is listed, so it is sellable by definition. */
  available: true;
  price: {
    subtotal: string;
    tax: string;
    total: string;
    currency: string;
  };
}

export interface InstantServicesResult {
  currency: string;
  country: { countryCode: string; countryName: string };
  services: InstantServiceSummary[];
}

/**
 * Public Instant catalogue.
 *
 * Reads only `ProviderCatalogItem` rows that are enabled and have an enabled
 * `PriceRule` for the requested currency. Provider cost is never returned;
 * customers see the retail amount only. Missing FX or a broken rule hides the
 * item (D-010) instead of showing a guessed price.
 */
@Injectable()
export class InstantCatalogService {
  private readonly clock: () => Date;

  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingService,
    @Optional() @Inject(CATALOG_CLOCK) clock?: () => Date,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  async countries(query: { currency?: unknown }): Promise<{ currency: string; countries: InstantCountrySummary[] }> {
    const currency = readCurrency(query.currency);
    const items = await this.prisma.providerCatalogItem.findMany({
      where: { enabled: true, provider: { name: PROVIDER_NAME } },
      select: {
        id: true,
        countryCode: true,
        countryName: true,
        providerPrice: true,
        currency: true,
      },
      orderBy: [{ countryName: 'asc' }, { appName: 'asc' }],
    });

    const computedAt = this.clock();
    const quotes = await this.pricing.priceMany(
      items.map((item) => ({
        key: item.id,
        product: 'INSTANT' as const,
        provider: PROVIDER_NAME,
        countryCode: item.countryCode,
        providerCost: item.providerPrice.toString(),
        providerCurrency: item.currency,
        currency,
      })),
      computedAt,
    );

    const grouped = new Map<string, InstantCountrySummary>();
    for (const item of items) {
      const quote = quotes.get(item.id);
      if (!quote) continue;
      const existing = grouped.get(item.countryCode);
      if (!existing) {
        grouped.set(item.countryCode, {
          countryCode: item.countryCode,
          countryName: item.countryName,
          serviceCount: 1,
          fromTotal: quote.breakdown.total,
          currency,
        });
        continue;
      }
      existing.serviceCount += 1;
      if (compareAmounts(quote.breakdown.total, existing.fromTotal) < 0) {
        existing.fromTotal = quote.breakdown.total;
      }
    }

    const countries = [...grouped.values()].sort((a, b) =>
      a.countryName.localeCompare(b.countryName, 'fr'),
    );
    return { currency, countries };
  }

  async services(query: { country?: unknown; currency?: unknown }): Promise<InstantServicesResult> {
    const countryCode = readCountry(query.country);
    const currency = readCurrency(query.currency);

    const items = await this.prisma.providerCatalogItem.findMany({
      where: {
        enabled: true,
        countryCode,
        provider: { name: PROVIDER_NAME },
      },
      select: {
        id: true,
        appName: true,
        countryCode: true,
        countryName: true,
        providerPrice: true,
        currency: true,
      },
    });
    if (items.length === 0) {
      throw new NotFoundException('Aucun service instantané pour ce pays.');
    }

    const computedAt = this.clock();
    const quotes = await this.pricing.priceMany(
      items.map((item) => ({
        key: item.id,
        product: 'INSTANT' as const,
        provider: PROVIDER_NAME,
        countryCode: item.countryCode,
        providerCost: item.providerPrice.toString(),
        providerCurrency: item.currency,
        currency,
      })),
      computedAt,
    );

    const services = items
      .flatMap((item): InstantServiceSummary[] => {
        const quote = quotes.get(item.id);
        if (!quote) return [];
        return [{
          id: item.id,
          appName: item.appName,
          countryCode: item.countryCode,
          countryName: item.countryName,
          available: true,
          price: {
            subtotal: quote.breakdown.subtotal,
            tax: quote.breakdown.tax,
            total: quote.breakdown.total,
            currency,
          },
        }];
      })
      .sort((a, b) => compareAmounts(a.price.total, b.price.total) || a.appName.localeCompare(b.appName, 'fr'));

    return {
      currency,
      country: {
        countryCode,
        countryName: items[0]!.countryName,
      },
      services,
    };
  }

  quote(query: { catalogItemId?: unknown; currency?: unknown; expectedTotal?: unknown }): Promise<InstantQuote> {
    return this.pricing.quoteInstant({
      catalogItemId: query.catalogItemId,
      currency: query.currency,
      expectedTotal: query.expectedTotal,
    });
  }
}

function readCurrency(value: unknown): string {
  if (value === undefined || value === null || value === '') return DEFAULT_CURRENCY;
  return normalizeCurrency(value);
}

function readCountry(value: unknown): string {
  if (typeof value !== 'string' || !COUNTRY_PATTERN.test(value.trim().toUpperCase())) {
    throw new BadRequestException('Le paramètre country doit être un code pays à deux lettres.');
  }
  return value.trim().toUpperCase();
}

/** Compares two decimal money strings without going through a float. */
function compareAmounts(a: string, b: string): number {
  const [aWhole, aFraction = ''] = a.split('.');
  const [bWhole, bFraction = ''] = b.split('.');
  const wholeDiff = Number(aWhole) - Number(bWhole);
  if (wholeDiff !== 0) return wholeDiff;
  return Number(aFraction.padEnd(2, '0')) - Number(bFraction.padEnd(2, '0'));
}

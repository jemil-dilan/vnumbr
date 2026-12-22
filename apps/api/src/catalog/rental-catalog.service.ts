import { BadRequestException, Inject, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { PricingService } from '../pricing/pricing.service.js';
import type { RentalQuote } from '../pricing/pricing.types.js';
import { normalizeCurrency } from '../wallet/money.js';
import { RENTAL_CATALOG_CLOCK } from './rental-catalog-sync.service.js';

const PROVIDER_NAME = 'DIDWW';
const DEFAULT_CURRENCY = 'EUR';
const COUNTRY_PATTERN = /^[A-Z]{2}$/;
const DEFAULT_TERM_MONTHS = 1;

export interface RentalCountrySummary {
  countryCode: string;
  /** Provider country name, as returned by DIDWW. */
  countryName: string;
  /** Number of AVAILABLE numbers with a price rule in the requested currency. */
  numberCount: number;
  /** Cheapest tax-inclusive monthly price in the requested currency. */
  fromMonthly: string;
  currency: string;
}

export interface RentalNumberSummary {
  id: string;
  phoneE164: string;
  countryCode: string;
  capabilities: {
    smsIn: boolean;
    voiceIn: boolean;
  };
  registrationRequired: boolean;
  pricing: {
    monthly: { subtotal: string; tax: string; total: string };
    setup: { subtotal: string; tax: string; total: string } | null;
    firstPayment: { subtotal: string; tax: string; total: string };
    currency: string;
    termMonths: number;
  };
}

export interface RentalNumbersResult {
  currency: string;
  countryCode: string;
  numbers: RentalNumberSummary[];
}

/**
 * Public rental catalogue.
 *
 * Returns only AVAILABLE `ProviderNumber` rows that have an enabled `PriceRule`
 * for the requested currency. Provider cost is never returned to the client.
 * Missing FX or rule → item silently excluded (D-010). Non-mobile types are
 * never shown unless explicitly requested (D-002).
 */
@Injectable()
export class RentalCatalogService {
  private readonly clock: () => Date;

  constructor(
    private readonly prisma: PrismaService,
    private readonly pricing: PricingService,
    @Optional() @Inject(RENTAL_CATALOG_CLOCK) clock?: () => Date,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  async countries(query: { currency?: unknown; type?: unknown }): Promise<{
    currency: string;
    countries: RentalCountrySummary[];
  }> {
    const currency = readCurrency(query.currency);
    const type = readType(query.type);

    // Load available numbers with a provider cost.
    const numbers = await this.prisma.providerNumber.findMany({
      where: {
        availability: 'AVAILABLE',
        providerType: type,
        monthlyCost: { not: null },
        currency: { not: null },
        phoneNumber: null, // not already sold
        provider: { name: PROVIDER_NAME },
      },
      select: {
        id: true,
        countryCode: true,
        capabilities: true,
        monthlyCost: true,
        currency: true,
      },
      orderBy: [{ countryCode: 'asc' }, { monthlyCost: 'asc' }],
    });

    if (numbers.length === 0) {
      return { currency, countries: [] };
    }

    const computedAt = this.clock();
    const quotes = await this.pricing.priceMany(
      numbers.map((n) => ({
        key: n.id,
        product: 'RENTAL' as const,
        provider: PROVIDER_NAME,
        countryCode: n.countryCode,
        providerCost: n.monthlyCost!.toString(),
        providerCurrency: n.currency!,
        currency,
      })),
      computedAt,
    );

    // The sync stores the provider's country name in capabilities.countryName.
    // Fall back to the ISO code only for legacy rows that predate that field.
    const countryNameMap = new Map<string, string>();
    for (const row of numbers) {
      const name = readCountryName(row.capabilities);
      if (name && !countryNameMap.has(row.countryCode)) countryNameMap.set(row.countryCode, name);
    }

    const grouped = new Map<string, RentalCountrySummary>();
    for (const n of numbers) {
      const quote = quotes.get(n.id);
      if (!quote) continue;
      const existing = grouped.get(n.countryCode);
      if (!existing) {
        grouped.set(n.countryCode, {
          countryCode: n.countryCode,
          countryName: countryNameMap.get(n.countryCode) ?? n.countryCode,
          numberCount: 1,
          fromMonthly: quote.breakdown.total,
          currency,
        });
      } else {
        existing.numberCount++;
        if (compareAmounts(quote.breakdown.total, existing.fromMonthly) < 0) {
          existing.fromMonthly = quote.breakdown.total;
        }
      }
    }

    const countries = [...grouped.values()].sort((a, b) =>
      a.countryName.localeCompare(b.countryName, 'fr'),
    );
    return { currency, countries };
  }

  async numbers(query: { country?: unknown; currency?: unknown; type?: unknown }): Promise<RentalNumbersResult> {
    const countryCode = readCountry(query.country);
    const currency = readCurrency(query.currency);
    const type = readType(query.type);

    const rows = await this.prisma.providerNumber.findMany({
      where: {
        countryCode,
        availability: 'AVAILABLE',
        providerType: type,
        monthlyCost: { not: null },
        currency: { not: null },
        phoneNumber: null,
        provider: { name: PROVIDER_NAME },
      },
      select: {
        id: true,
        phoneE164: true,
        countryCode: true,
        capabilities: true,
        registrationRequired: true,
        monthlyCost: true,
        setupCost: true,
        currency: true,
      },
      orderBy: { monthlyCost: 'asc' },
      take: 100,
    });

    if (rows.length === 0) {
      throw new NotFoundException('Aucun numéro locatif disponible pour ce pays.');
    }

    const computedAt = this.clock();

    // Quote monthly cost for all numbers.
    const monthlyQuotes = await this.pricing.priceMany(
      rows.map((n) => ({
        key: n.id,
        product: 'RENTAL' as const,
        provider: PROVIDER_NAME,
        countryCode: n.countryCode,
        providerCost: n.monthlyCost!.toString(),
        providerCurrency: n.currency!,
        currency,
      })),
      computedAt,
    );

    // Quote setup cost for numbers that have one (may be absent or zero).
    const withSetup = rows.filter((n) => n.setupCost && n.setupCost.gt(0));
    const setupQuotes = await this.pricing.priceMany(
      withSetup.map((n) => ({
        key: n.id,
        product: 'RENTAL' as const,
        provider: PROVIDER_NAME,
        countryCode: n.countryCode,
        providerCost: n.setupCost!.toString(),
        providerCurrency: n.currency!,
        currency,
      })),
      computedAt,
    );

    const numbers: RentalNumberSummary[] = [];
    for (const n of rows) {
      const monthly = monthlyQuotes.get(n.id);
      if (!monthly) continue; // no price rule → exclude (D-010)

      const setup = setupQuotes.get(n.id) ?? null;
      const caps = readCapabilities(n.capabilities);
      const firstTotal = addAmounts(
        monthly.breakdown.total,
        setup?.breakdown.total ?? '0.00',
      );

      numbers.push({
        id: n.id,
        phoneE164: n.phoneE164,
        countryCode: n.countryCode,
        capabilities: caps,
        registrationRequired: n.registrationRequired,
        pricing: {
          monthly: {
            subtotal: monthly.breakdown.subtotal,
            tax: monthly.breakdown.tax,
            total: monthly.breakdown.total,
          },
          setup: setup
            ? { subtotal: setup.breakdown.subtotal, tax: setup.breakdown.tax, total: setup.breakdown.total }
            : null,
          firstPayment: {
            subtotal: addAmounts(monthly.breakdown.subtotal, setup?.breakdown.subtotal ?? '0.00'),
            tax: addAmounts(monthly.breakdown.tax, setup?.breakdown.tax ?? '0.00'),
            total: firstTotal,
          },
          currency,
          termMonths: DEFAULT_TERM_MONTHS,
        },
      });
    }

    return { currency, countryCode, numbers };
  }

  quote(query: {
    providerNumberId?: unknown;
    currency?: unknown;
    termMonths?: unknown;
    expectedTotal?: unknown;
  }): Promise<RentalQuote> {
    return this.pricing.quoteRental({
      providerNumberId: query.providerNumberId,
      currency: query.currency,
      termMonths: query.termMonths,
      expectedTotal: query.expectedTotal,
    });
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function readCurrency(value: unknown): string {
  if (value === undefined || value === null || value === '') return DEFAULT_CURRENCY;
  return normalizeCurrency(value);
}

function readCountry(value: unknown): string {
  if (typeof value !== 'string' || !COUNTRY_PATTERN.test(value.trim().toUpperCase())) {
    throw new BadRequestException('Le paramètre country doit être un code pays ISO-2.');
  }
  return value.trim().toUpperCase();
}

function readType(value: unknown): string {
  // Always prefer MOBILE (D-002); other types are silently normalised.
  if (value === undefined || value === null || value === '') return 'MOBILE';
  if (typeof value !== 'string') return 'MOBILE';
  const upper = value.trim().toUpperCase();
  return ['MOBILE', 'LOCAL', 'NATIONAL', 'TOLL_FREE'].includes(upper) ? upper : 'MOBILE';
}

function readCountryName(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = (raw as Record<string, unknown>).countryName;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readCapabilities(raw: unknown): { smsIn: boolean; voiceIn: boolean } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { smsIn: false, voiceIn: false };
  const caps = raw as Record<string, unknown>;
  return {
    // The adapters store the DIDWW feature names as smsInbound/voiceInbound;
    // sms_in/smsIn are kept for older synced rows.
    smsIn: caps.smsInbound === true || caps.sms_in === true || caps.smsIn === true,
    voiceIn: caps.voiceInbound === true || caps.voice_in === true || caps.voiceIn === true,
  };
}

function compareAmounts(a: string, b: string): number {
  const [aW, aF = ''] = a.split('.');
  const [bW, bF = ''] = b.split('.');
  const diff = Number(aW) - Number(bW);
  if (diff !== 0) return diff;
  return Number(aF.padEnd(2, '0')) - Number(bF.padEnd(2, '0'));
}

/** Add two decimal money strings without floating-point. */
function addAmounts(a: string, b: string): string {
  const [aW, aF = ''] = a.split('.');
  const [bW, bF = ''] = b.split('.');
  const aCents = BigInt(aW!) * 100n + BigInt(aF.padEnd(2, '0'));
  const bCents = BigInt(bW!) * 100n + BigInt(bF.padEnd(2, '0'));
  const total = aCents + bCents;
  return `${total / 100n}.${String(total % 100n).padStart(2, '0')}`;
}

import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { normalizeAmountForCurrency, normalizeCurrency, normalizeUuid } from '../wallet/money.js';
import { computePrice, formatMoney, PricingMathError } from './pricing.math.js';
import type {
  FirstPaymentTotals,
  FxSnapshot,
  InstantQuote,
  PriceQuote,
  PricingProduct,
  RentalQuote,
} from './pricing.types.js';

const Decimal = Prisma.Decimal;
const INSTANT_PROVIDER = 'PVACODES';
const RENTAL_PROVIDER = 'DIDWW';
const MAX_TERM_MONTHS = 24;

/** Test-only override for the pricing clock; absent in production. */
export const PRICING_CLOCK = Symbol('PRICING_CLOCK');

export interface QuoteAmountInput {
  product: PricingProduct;
  provider: string;
  countryCode: string;
  providerCost: string;
  providerCurrency: string;
  currency: string;
  computedAt: Date;
}

/** One entry of a batched price computation; `key` is chosen by the caller. */
export type BatchQuoteInput = Omit<QuoteAmountInput, 'computedAt'> & { key: string };

/**
 * Server-side pricing boundary.
 *
 * Every amount shown to a customer comes from here. The browser may send an
 * optional `expectedTotal` (the price it displayed); a mismatch is rejected so
 * a stale or tampered price can never be charged. The actual order amount is
 * always recomputed from `PriceRule` + `FxRate` + provider inventory.
 */
@Injectable()
export class PricingService {
  private readonly clock: () => Date;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(PRICING_CLOCK) clock?: () => Date,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  /** Parses the public quote body and dispatches to the product quote. */
  async quote(input: unknown): Promise<InstantQuote | RentalQuote> {
    const body = objectInput(input);
    const product = typeof body.product === 'string' ? body.product.trim().toUpperCase() : '';
    if (product === 'INSTANT') {
      return this.quoteInstant({
        catalogItemId: body.catalogItemId,
        currency: body.currency,
        expectedTotal: body.expectedTotal,
      });
    }
    if (product === 'RENTAL') {
      return this.quoteRental({
        providerNumberId: body.providerNumberId,
        currency: body.currency,
        termMonths: body.termMonths,
        expectedTotal: body.expectedTotal,
      });
    }
    throw new BadRequestException('Le champ product doit être INSTANT ou RENTAL.');
  }

  async quoteInstant(input: {
    catalogItemId: unknown;
    currency: unknown;
    expectedTotal?: unknown;
  }): Promise<InstantQuote> {
    const catalogItemId = normalizeUuid(input.catalogItemId, 'catalogItemId');
    const currency = normalizeCurrency(input.currency);

    const item = await this.prisma.providerCatalogItem.findUnique({
      where: { id: catalogItemId },
      include: { provider: { select: { name: true } } },
    });
    if (!item || !item.enabled || item.provider.name !== INSTANT_PROVIDER) {
      throw new NotFoundException('Service instantané introuvable ou indisponible.');
    }

    const computedAt = this.clock();
    const pricing = await this.price({
      product: 'INSTANT',
      provider: item.provider.name,
      countryCode: item.countryCode,
      providerCost: item.providerPrice.toString(),
      providerCurrency: item.currency,
      currency,
      computedAt,
    });
    this.assertClientTotal(pricing.breakdown.total, input.expectedTotal, currency);

    const snapshot = { version: 1 as const, ...pricing };
    return {
      product: 'INSTANT',
      currency,
      catalogItemId: item.id,
      countryCode: item.countryCode,
      countryName: item.countryName,
      appName: item.appName,
      pricing,
      snapshot,
    };
  }

  async quoteRental(input: {
    providerNumberId: unknown;
    currency: unknown;
    termMonths?: unknown;
    expectedTotal?: unknown;
  }): Promise<RentalQuote> {
    const providerNumberId = normalizeUuid(input.providerNumberId, 'providerNumberId');
    const currency = normalizeCurrency(input.currency);
    const termMonths = parseTermMonths(input.termMonths);

    const number = await this.prisma.providerNumber.findUnique({
      where: { id: providerNumberId },
      include: {
        provider: { select: { name: true } },
        phoneNumber: { select: { id: true } },
      },
    });
    if (
      !number
      || number.provider.name !== RENTAL_PROVIDER
      || number.availability !== 'AVAILABLE'
      || number.phoneNumber
      || !number.monthlyCost
      || !number.currency
    ) {
      throw new NotFoundException('Numéro locatif introuvable ou indisponible.');
    }
    if (number.setupCost && number.setupCost.lt(0)) {
      throw new ServiceUnavailableException('Configuration tarifaire invalide.');
    }

    const computedAt = this.clock();
    const common = {
      product: 'RENTAL' as const,
      provider: number.provider.name,
      countryCode: number.countryCode,
      providerCurrency: number.currency,
      currency,
      computedAt,
    };
    const monthly = await this.price({ ...common, providerCost: number.monthlyCost.toString() });
    const setup = number.setupCost && number.setupCost.gt(0)
      ? await this.price({ ...common, providerCost: number.setupCost.toString() })
      : null;
    const firstPayment = firstPaymentTotals(monthly, setup, termMonths, currency);
    this.assertClientTotal(firstPayment.total, input.expectedTotal, currency);

    const snapshot = {
      version: 1 as const,
      product: 'RENTAL' as const,
      provider: monthly.provider,
      countryCode: monthly.countryCode,
      currency,
      priceRuleId: monthly.priceRuleId,
      computedAt: monthly.computedAt,
      providerCost: monthly.providerCost,
      fx: monthly.fx,
      breakdown: monthly.breakdown,
      termMonths,
      monthly,
      setup,
      firstPayment,
    };

    return {
      product: 'RENTAL',
      currency,
      providerNumberId: number.id,
      countryCode: number.countryCode,
      phoneE164: number.phoneE164,
      registrationRequired: number.registrationRequired,
      capabilities: readRentalCapabilities(number.capabilities),
      termMonths,
      monthly,
      setup,
      firstPayment,
      snapshot,
    };
  }

  /**
   * Rejects a client-supplied price that no longer matches the server quote.
   * Omit the expected total to skip the comparison; the server amount is still
   * the only amount used for the order.
   */
  assertClientTotal(actualTotal: string, expectedTotal: unknown, currency: string): void {
    if (expectedTotal === undefined || expectedTotal === null || expectedTotal === '') return;
    if (typeof expectedTotal !== 'string') {
      throw new BadRequestException('Le prix attendu doit être une chaîne.');
    }
    let normalized: string;
    try {
      normalized = normalizeAmountForCurrency(expectedTotal, currency);
    } catch {
      throw new BadRequestException('Prix attendu invalide.');
    }
    if (normalized !== actualTotal) {
      throw new ConflictException('Le prix a changé. Rechargez la page avant de continuer.');
    }
  }

  private async price(input: QuoteAmountInput): Promise<PriceQuote> {
    const rule = await this.prisma.priceRule.findUnique({
      where: {
        product_countryCode_provider_currency: {
          product: input.product,
          countryCode: input.countryCode.toUpperCase(),
          provider: input.provider,
          currency: input.currency,
        },
      },
    });
    if (!rule || !rule.enabled) {
      throw new NotFoundException('Prix indisponible pour ce service.');
    }

    const fx = await this.resolveFx(input.providerCurrency, input.currency, input.computedAt);

    try {
      return computePrice({
        product: input.product,
        provider: input.provider,
        countryCode: input.countryCode.toUpperCase(),
        currency: input.currency,
        providerCost: input.providerCost,
        providerCurrency: input.providerCurrency,
        priceRuleId: rule.id,
        markupPercent: rule.markupPercent.toString(),
        fixedFee: rule.fixedFee.toString(),
        minimumMargin: rule.minimumMargin ? rule.minimumMargin.toString() : null,
        rounding: rule.rounding,
        taxPercent: rule.taxPercent.toString(),
        fxRate: fx.rate,
        fxSource: fx.source,
        fxEffectiveAt: fx.effectiveAt ? new Date(fx.effectiveAt) : null,
        computedAt: input.computedAt,
      });
    } catch (error) {
      if (error instanceof PricingMathError) {
        throw new ServiceUnavailableException('Configuration tarifaire invalide.');
      }
      throw error;
    }
  }

  /**
   * Prices many catalog entries with one rule query and one FX query.
   *
   * Entries with no enabled rule, no usable FX rate or an invalid rule are
   * absent from the result: a catalog listing fails closed per item instead of
   * showing an invented price. A single quote still uses `price()`, which
   * throws so the caller can answer 404/503 explicitly.
   */
  async priceMany(entries: BatchQuoteInput[], computedAt: Date): Promise<Map<string, PriceQuote>> {
    const result = new Map<string, PriceQuote>();
    if (entries.length === 0) return result;

    const ruleKeys = new Map<string, { product: PricingProduct; countryCode: string; provider: string; currency: string }>();
    for (const entry of entries) {
      const countryCode = entry.countryCode.toUpperCase();
      ruleKeys.set(ruleKey(entry.product, countryCode, entry.provider, entry.currency), {
        product: entry.product,
        countryCode,
        provider: entry.provider,
        currency: entry.currency,
      });
    }
    const rules = await this.prisma.priceRule.findMany({
      where: { enabled: true, OR: [...ruleKeys.values()] },
    });
    const ruleByKey = new Map(rules.map((rule) => [
      ruleKey(rule.product, rule.countryCode, rule.provider, rule.currency),
      rule,
    ]));

    const pairs = new Map<string, { baseCurrency: string; quoteCurrency: string }>();
    for (const entry of entries) {
      const baseCurrency = entry.providerCurrency.toUpperCase();
      const quoteCurrency = entry.currency.toUpperCase();
      if (baseCurrency !== quoteCurrency) {
        pairs.set(`${baseCurrency}|${quoteCurrency}`, { baseCurrency, quoteCurrency });
      }
    }
    const fxByPair = new Map<string, FxSnapshot>();
    if (pairs.size > 0) {
      const rates = await this.prisma.fxRate.findMany({
        where: {
          effectiveAt: { lte: computedAt },
          OR: [...pairs.values()].map((pair) => ({
            baseCurrency: pair.baseCurrency,
            quoteCurrency: pair.quoteCurrency,
            OR: [{ expiresAt: null }, { expiresAt: { gt: computedAt } }],
          })),
        },
        orderBy: { effectiveAt: 'desc' },
      });
      for (const rate of rates) {
        const key = `${rate.baseCurrency}|${rate.quoteCurrency}`;
        if (fxByPair.has(key)) continue;
        fxByPair.set(key, {
          baseCurrency: rate.baseCurrency,
          quoteCurrency: rate.quoteCurrency,
          rate: rate.rate.toFixed(8),
          source: rate.source,
          effectiveAt: rate.effectiveAt.toISOString(),
        });
      }
    }

    for (const entry of entries) {
      const countryCode = entry.countryCode.toUpperCase();
      const rule = ruleByKey.get(ruleKey(entry.product, countryCode, entry.provider, entry.currency));
      if (!rule) continue;

      const baseCurrency = entry.providerCurrency.toUpperCase();
      const quoteCurrency = entry.currency.toUpperCase();
      const fx = baseCurrency === quoteCurrency
        ? {
            baseCurrency,
            quoteCurrency,
            rate: '1.00000000',
            source: 'IDENTITY',
            effectiveAt: null,
          }
        : fxByPair.get(`${baseCurrency}|${quoteCurrency}`);
      if (!fx) continue;

      try {
        result.set(entry.key, computePrice({
          product: entry.product,
          provider: entry.provider,
          countryCode,
          currency: entry.currency,
          providerCost: entry.providerCost,
          providerCurrency: entry.providerCurrency,
          priceRuleId: rule.id,
          markupPercent: rule.markupPercent.toString(),
          fixedFee: rule.fixedFee.toString(),
          minimumMargin: rule.minimumMargin ? rule.minimumMargin.toString() : null,
          rounding: rule.rounding,
          taxPercent: rule.taxPercent.toString(),
          fxRate: fx.rate,
          fxSource: fx.source,
          fxEffectiveAt: fx.effectiveAt ? new Date(fx.effectiveAt) : null,
          computedAt,
        }));
      } catch (error) {
        if (error instanceof PricingMathError) continue;
        throw error;
      }
    }

    return result;
  }

  /** Latest manual rate effective at `at`; missing or expired fails closed. */
  private async resolveFx(baseCurrency: string, quoteCurrency: string, at: Date): Promise<FxSnapshot> {
    const base = baseCurrency.toUpperCase();
    const quote = quoteCurrency.toUpperCase();
    if (base === quote) {
      return {
        baseCurrency: base,
        quoteCurrency: quote,
        rate: '1.00000000',
        source: 'IDENTITY',
        effectiveAt: null,
      };
    }

    const rate = await this.prisma.fxRate.findFirst({
      where: {
        baseCurrency: base,
        quoteCurrency: quote,
        effectiveAt: { lte: at },
        OR: [{ expiresAt: null }, { expiresAt: { gt: at } }],
      },
      orderBy: { effectiveAt: 'desc' },
    });
    if (!rate) {
      throw new ServiceUnavailableException(`Taux de change indisponible pour ${base}/${quote}.`);
    }
    return {
      baseCurrency: base,
      quoteCurrency: quote,
      rate: rate.rate.toFixed(8),
      source: rate.source,
      effectiveAt: rate.effectiveAt.toISOString(),
    };
  }
}

function ruleKey(product: string, countryCode: string, provider: string, currency: string): string {
  return `${product}|${countryCode.toUpperCase()}|${provider}|${currency.toUpperCase()}`;
}

function readRentalCapabilities(raw: unknown): { smsIn: boolean; voiceIn: boolean } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { smsIn: false, voiceIn: false };
  const caps = raw as Record<string, unknown>;
  return {
    smsIn: caps.smsInbound === true || caps.sms_in === true || caps.smsIn === true,
    voiceIn: caps.voiceInbound === true || caps.voice_in === true || caps.voiceIn === true,
  };
}

function firstPaymentTotals(
  monthly: PriceQuote,
  setup: PriceQuote | null,
  termMonths: number,
  currency: string,
): FirstPaymentTotals {
  const subtotal = new Decimal(monthly.breakdown.subtotal)
    .mul(termMonths)
    .plus(setup ? new Decimal(setup.breakdown.subtotal) : 0);
  const tax = new Decimal(monthly.breakdown.tax)
    .mul(termMonths)
    .plus(setup ? new Decimal(setup.breakdown.tax) : 0);
  return {
    subtotal: formatMoney(subtotal, currency),
    tax: formatMoney(tax, currency),
    total: formatMoney(subtotal.plus(tax), currency),
    currency,
    termMonths,
  };
}

function parseTermMonths(value: unknown): number {
  if (value === undefined || value === null || value === '') return 1;
  const parsed = typeof value === 'number'
    ? value
    : typeof value === 'string'
      ? Number(value)
      : NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > MAX_TERM_MONTHS) {
    throw new BadRequestException(`Le champ termMonths doit être un entier entre 1 et ${MAX_TERM_MONTHS}.`);
  }
  return parsed;
}

function objectInput(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('Corps de requête invalide.');
  }
  return value as Record<string, unknown>;
}

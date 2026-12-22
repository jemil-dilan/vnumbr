import { Prisma } from '../generated/prisma/client.js';
import { currencyHasMinorUnits } from '../wallet/money.js';
import type {
  FxSnapshot,
  PriceBreakdown,
  PriceQuote,
  PricingProduct,
  RoundingMode,
} from './pricing.types.js';

const Decimal = Prisma.Decimal;
const MONEY_MAX = new Decimal('999999999999.99');
const RATE_PATTERN = /^[A-Z]{3}$/;

export const ROUNDING_MODES: readonly RoundingMode[] = Object.freeze([
  'NONE',
  'UP',
  'NEAREST_0_05',
  'UP_0_05',
  'NEAREST_0_10',
  'UP_0_10',
  'NEAREST_0_50',
  'UP_0_50',
]);

export type PricingMathErrorCode = 'INVALID_RULE' | 'INVALID_PROVIDER_COST';

export class PricingMathError extends Error {
  constructor(
    readonly code: PricingMathErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PricingMathError';
  }
}

export interface ComputePriceInput {
  product: PricingProduct;
  provider: string;
  countryCode: string;
  currency: string;
  providerCost: string;
  providerCurrency: string;
  priceRuleId: string;
  markupPercent: string;
  fixedFee: string;
  minimumMargin: string | null;
  rounding: string;
  taxPercent: string;
  fxRate: string;
  fxSource: string;
  fxEffectiveAt: Date | null;
  computedAt: Date;
}

/**
 * Computes one server-side retail quote from a provider cost, a manual FX
 * snapshot and an enabled `PriceRule`.
 *
 * The calculation is deterministic and uses decimal arithmetic only:
 *
 *   converted cost = provider cost × FX rate
 *   natural margin = converted cost × markup% + fixed fee
 *   pre-tax price  = converted cost + max(natural margin, minimum margin)
 *   tax            = rounded pre-tax price × tax%
 *   total          = pre-tax price + tax
 *
 * Safety rules:
 * - the rounded pre-tax price is never below the converted provider cost;
 * - a configured minimum margin is guaranteed after rounding;
 * - an unknown rounding mode, a negative fee, a tax above 100% or a missing
 *   FX rate is rejected instead of guessed.
 */
export function computePrice(input: ComputePriceInput): PriceQuote {
  const currency = normalizeCurrencyCode(input.currency, 'currency');
  const providerCurrency = normalizeCurrencyCode(input.providerCurrency, 'providerCurrency');
  const providerCost = decimal(input.providerCost, 'providerCost');
  if (providerCost.lt(0) || providerCost.gt(MONEY_MAX)) {
    throw new PricingMathError('INVALID_PROVIDER_COST', 'Coût fournisseur invalide.');
  }

  const fxRate = decimal(input.fxRate, 'fxRate');
  if (fxRate.lte(0)) throw new PricingMathError('INVALID_RULE', 'Taux de change invalide.');

  const markupPercent = decimal(input.markupPercent, 'markupPercent');
  if (markupPercent.lt(0) || markupPercent.gt(1000)) {
    throw new PricingMathError('INVALID_RULE', 'Marge de prix invalide.');
  }

  const fixedFee = decimal(input.fixedFee, 'fixedFee');
  if (fixedFee.lt(0) || fixedFee.gt(MONEY_MAX)) {
    throw new PricingMathError('INVALID_RULE', 'Frais fixes invalides.');
  }

  const minimumMargin = input.minimumMargin === null
    ? null
    : decimal(input.minimumMargin, 'minimumMargin');
  if (minimumMargin && (minimumMargin.lt(0) || minimumMargin.gt(MONEY_MAX))) {
    throw new PricingMathError('INVALID_RULE', 'Marge minimale invalide.');
  }

  const taxPercent = decimal(input.taxPercent, 'taxPercent');
  if (taxPercent.lt(0) || taxPercent.gt(100)) {
    throw new PricingMathError('INVALID_RULE', 'Taux de taxe invalide.');
  }

  const rounding = normalizeRounding(input.rounding);
  if (!currencyHasMinorUnits(currency) && rounding !== 'NONE' && rounding !== 'UP') {
    throw new PricingMathError(
      'INVALID_RULE',
      `Le mode d’arrondi ${rounding} n’est pas compatible avec une devise sans décimale (${currency}).`,
    );
  }

  const converted = providerCost.mul(fxRate);
  const markupAmount = converted.mul(markupPercent).div(100);
  const naturalMargin = markupAmount.plus(fixedFee);
  const targetMargin = minimumMargin && minimumMargin.gt(naturalMargin)
    ? minimumMargin
    : naturalMargin;
  const minimumMarginAdjustment = targetMargin.minus(naturalMargin);
  const rawSubtotal = converted.plus(targetMargin);

  let subtotal = roundMoney(rawSubtotal, currency, rounding);
  const costFloor = ceilMoney(converted, currency);
  if (subtotal.lt(costFloor)) subtotal = costFloor;

  // Rounding down can shave a cent off the configured minimum margin. Round up
  // in that case so the operator's floor is honoured after rounding.
  if (minimumMargin && subtotal.minus(converted).lt(minimumMargin)) {
    subtotal = ceilMoney(converted.plus(minimumMargin), currency);
  }

  const tax = roundMoney(subtotal.mul(taxPercent).div(100), currency, 'NONE');
  const total = subtotal.plus(tax);
  if (total.lte(0)) throw new PricingMathError('INVALID_RULE', 'Le prix calculé doit être positif.');

  const margin = subtotal.minus(converted);
  const roundingAdjustment = subtotal.minus(rawSubtotal);
  const fx: FxSnapshot = {
    baseCurrency: providerCurrency,
    quoteCurrency: currency,
    rate: fxRate.toFixed(8),
    source: input.fxSource,
    effectiveAt: input.fxEffectiveAt?.toISOString() ?? null,
  };

  const breakdown: PriceBreakdown = {
    providerCostConverted: formatMoney(converted, currency),
    markupPercent: markupPercent.toFixed(2),
    markupAmount: formatMoney(markupAmount, currency),
    fixedFee: formatMoney(fixedFee, currency),
    minimumMargin: minimumMargin ? formatMoney(minimumMargin, currency) : null,
    minimumMarginAdjustment: formatMoney(minimumMarginAdjustment, currency),
    rounding,
    roundingAdjustment: formatMoney(roundingAdjustment, currency),
    subtotal: formatMoney(subtotal, currency),
    taxPercent: taxPercent.toFixed(2),
    tax: formatMoney(tax, currency),
    total: formatMoney(total, currency),
    margin: formatMoney(margin, currency),
  };

  return {
    product: input.product,
    provider: input.provider,
    countryCode: input.countryCode,
    currency,
    priceRuleId: input.priceRuleId,
    providerCost: {
      amount: formatMoney(providerCost, providerCurrency),
      currency: providerCurrency,
    },
    fx,
    breakdown,
    computedAt: input.computedAt.toISOString(),
  };
}

export function normalizeRounding(value: string): RoundingMode {
  const mode = value.trim().toUpperCase();
  if (!ROUNDING_MODES.includes(mode as RoundingMode)) {
    throw new PricingMathError('INVALID_RULE', `Mode d’arrondi inconnu : ${value}.`);
  }
  return mode as RoundingMode;
}

/**
 * Rounds a monetary amount to the currency's minor unit, applying the rule's
 * optional commercial rounding step. XAF and similar currencies have no minor
 * unit; their amounts stay whole.
 */
export function roundMoney(value: Prisma.Decimal, currency: string, mode: RoundingMode): Prisma.Decimal {
  if (!currencyHasMinorUnits(currency)) {
    if (mode === 'UP') return value.ceil();
    if (mode === 'NONE') return value.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
    throw new PricingMathError(
      'INVALID_RULE',
      `Le mode d’arrondi ${mode} n’est pas compatible avec une devise sans décimale (${currency}).`,
    );
  }

  switch (mode) {
    case 'NONE':
      return value.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    case 'UP':
      return value.ceil();
    case 'NEAREST_0_05':
      return roundToStep(value, '0.05', 'NEAREST');
    case 'UP_0_05':
      return roundToStep(value, '0.05', 'UP');
    case 'NEAREST_0_10':
      return roundToStep(value, '0.10', 'NEAREST');
    case 'UP_0_10':
      return roundToStep(value, '0.10', 'UP');
    case 'NEAREST_0_50':
      return roundToStep(value, '0.50', 'NEAREST');
    case 'UP_0_50':
      return roundToStep(value, '0.50', 'UP');
  }
}

export function formatMoney(value: Prisma.Decimal, currency: string): string {
  return value.toFixed(currencyHasMinorUnits(currency) ? 2 : 0);
}

/** Rounds up to the smallest unit of the currency (cent, or whole XAF). */
export function ceilMoney(value: Prisma.Decimal, currency: string): Prisma.Decimal {
  return value.toDecimalPlaces(currencyHasMinorUnits(currency) ? 2 : 0, Decimal.ROUND_UP);
}

function roundToStep(value: Prisma.Decimal, stepValue: string, mode: 'NEAREST' | 'UP'): Prisma.Decimal {
  const step = new Decimal(stepValue);
  const units = value.div(step);
  const rounded = mode === 'UP'
    ? units.ceil()
    : units.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  return rounded.mul(step).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

function decimal(value: unknown, field: string): Prisma.Decimal {
  try {
    const parsed = new Decimal(String(value));
    if (!parsed.isFinite()) throw new Error('not finite');
    return parsed;
  } catch {
    throw new PricingMathError('INVALID_RULE', `Valeur ${field} invalide.`);
  }
}

function normalizeCurrencyCode(value: string, field: string): string {
  const currency = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!RATE_PATTERN.test(currency)) {
    throw new PricingMathError('INVALID_RULE', `Devise ${field} invalide.`);
  }
  return currency;
}

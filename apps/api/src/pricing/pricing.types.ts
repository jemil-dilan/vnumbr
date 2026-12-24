export type PricingProduct = 'INSTANT' | 'RENTAL';

/**
 * Supported price rounding modes. The mode applies to the pre-tax retail
 * amount in the sale currency. Unknown values are rejected: a rule is never
 * silently rounded with a default the operator did not choose.
 */
export type RoundingMode =
  | 'NONE'
  | 'UP'
  | 'NEAREST_0_05'
  | 'UP_0_05'
  | 'NEAREST_0_10'
  | 'UP_0_10'
  | 'NEAREST_0_50'
  | 'UP_0_50';

export interface FxSnapshot {
  baseCurrency: string;
  quoteCurrency: string;
  /** Decimal string with up to 8 places; never a float. */
  rate: string;
  source: string;
  effectiveAt: string | null;
}

export interface PriceBreakdown {
  /** Provider cost converted into the sale currency, for display. */
  providerCostConverted: string;
  markupPercent: string;
  markupAmount: string;
  fixedFee: string;
  minimumMargin: string | null;
  /** Extra amount added because the rule's minimum margin was higher than markup + fee. */
  minimumMarginAdjustment: string;
  rounding: RoundingMode;
  /** Difference between the rounded subtotal and the raw computed subtotal. */
  roundingAdjustment: string;
  /** Pre-tax retail amount. */
  subtotal: string;
  taxPercent: string;
  tax: string;
  /** Tax-inclusive amount. This is the price shown and charged. */
  total: string;
  /** Pre-tax retail amount minus the converted provider cost. */
  margin: string;
}

export interface PriceQuote {
  product: PricingProduct;
  provider: string;
  countryCode: string;
  currency: string;
  priceRuleId: string;
  providerCost: {
    /** Native provider amount. */
    amount: string;
    currency: string;
  };
  fx: FxSnapshot;
  breakdown: PriceBreakdown;
  computedAt: string;
}

export interface FirstPaymentTotals {
  subtotal: string;
  tax: string;
  total: string;
  currency: string;
  termMonths: number;
}

export interface InstantQuote {
  product: 'INSTANT';
  currency: string;
  catalogItemId: string;
  countryCode: string;
  countryName: string;
  appName: string;
  pricing: PriceQuote;
  snapshot: OrderPriceSnapshot;
}

export interface RentalQuote {
  product: 'RENTAL';
  currency: string;
  providerNumberId: string;
  countryCode: string;
  phoneE164: string;
  registrationRequired: boolean;
  capabilities: { smsIn: boolean; voiceIn: boolean };
  termMonths: number;
  monthly: PriceQuote;
  setup: PriceQuote | null;
  firstPayment: FirstPaymentTotals;
  snapshot: OrderPriceSnapshot;
}

/**
 * Immutable pricing evidence stored on the order (`Order.metadata.priceSnapshot`).
 * It records the exact provider cost, FX rate, rule and retail amount used so a
 * later price-rule change cannot rewrite history.
 */
export interface OrderPriceSnapshot {
  version: 1;
  product: PricingProduct;
  provider: string;
  countryCode: string;
  currency: string;
  priceRuleId: string;
  computedAt: string;
  providerCost: {
    amount: string;
    currency: string;
  };
  fx: FxSnapshot;
  breakdown: PriceBreakdown;
  /** Rental-only fields; absent for Instant. */
  termMonths?: number;
  monthly?: PriceQuote;
  setup?: PriceQuote | null;
  firstPayment?: FirstPaymentTotals;
}

/**
 * Shared placeholder pricing defaults used by the seed and by automatic
 * provisioning when a catalogue sync discovers a new sellable country.
 *
 * These values are launch placeholders: operators are expected to review and
 * adjust them from the admin pricing screen before real sales. Existing rules
 * are never overwritten by catalogue sync.
 */
export interface DefaultPriceRuleCurrency {
  currency: string;
  markupPercent: string;
  fixedFee: string;
  taxPercent: string;
  rounding: string;
}

export const DEFAULT_PRICE_RULE_CURRENCIES: readonly DefaultPriceRuleCurrency[] = Object.freeze([
  { currency: 'EUR', markupPercent: '25.00', fixedFee: '0.10', taxPercent: '20.00', rounding: 'NONE' },
  { currency: 'USD', markupPercent: '25.00', fixedFee: '0.10', taxPercent: '0.00', rounding: 'NONE' },
  { currency: 'XAF', markupPercent: '25.00', fixedFee: '100.00', taxPercent: '19.25', rounding: 'UP' },
]);

export const DEFAULT_SEED_COUNTRIES = ['FR', 'BE', 'DE', 'US', 'GB', 'CI'] as const;

export const DEFAULT_SEED_PRODUCTS = [
  { product: 'INSTANT', provider: 'PVACODES' },
  { product: 'RENTAL', provider: 'DIDWW' },
] as const;

export function defaultPriceRuleCreateInputs(
  product: 'INSTANT' | 'RENTAL',
  provider: string,
  countryCode: string,
) {
  const normalizedCountry = countryCode.trim().toUpperCase();
  return DEFAULT_PRICE_RULE_CURRENCIES.map((rule) => ({
    product,
    countryCode: normalizedCountry,
    provider,
    currency: rule.currency,
    markupPercent: rule.markupPercent,
    fixedFee: rule.fixedFee,
    minimumMargin: null,
    rounding: rule.rounding,
    taxPercent: rule.taxPercent,
    enabled: true,
  }));
}

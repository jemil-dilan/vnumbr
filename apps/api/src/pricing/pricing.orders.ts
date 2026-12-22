import { Prisma } from '../generated/prisma/client.js';
import { formatMoney } from './pricing.math.js';
import type { InstantQuote, OrderPriceSnapshot, RentalQuote } from './pricing.types.js';

const Decimal = Prisma.Decimal;

export type OrderPricingItemKind = 'INSTANT_NUMBER' | 'RENTAL_SETUP' | 'RENTAL_PERIOD';

export interface OrderPricingItem {
  kind: OrderPricingItemKind;
  description: string;
  quantity: number;
  /** Pre-tax unit amount in the order currency. */
  unitAmount: string;
  /** Pre-tax line amount in the order currency. */
  totalAmount: string;
  /** Native provider cost for one unit. */
  providerCost: string;
  currency: string;
  metadata: Record<string, unknown>;
}

/**
 * Values ready to persist on `Order` and `OrderItem`. The pricing snapshot is
 * stored in `Order.metadata.priceSnapshot`, so the exact provider cost, FX rate
 * and retail amount survive any later rule change.
 */
export interface OrderPricingData {
  currency: string;
  subtotal: string;
  tax: string;
  total: string;
  metadata: {
    priceSnapshot: OrderPriceSnapshot;
  };
  items: OrderPricingItem[];
}

export function instantOrderPricing(quote: InstantQuote): OrderPricingData {
  const pricing = quote.pricing;
  const breakdown = pricing.breakdown;
  return {
    currency: quote.currency,
    subtotal: breakdown.subtotal,
    tax: breakdown.tax,
    total: breakdown.total,
    metadata: { priceSnapshot: quote.snapshot },
    items: [
      {
        kind: 'INSTANT_NUMBER',
        description: `Numéro ${quote.appName} (${quote.countryName})`,
        quantity: 1,
        unitAmount: breakdown.subtotal,
        totalAmount: breakdown.subtotal,
        providerCost: pricing.providerCost.amount,
        currency: quote.currency,
        metadata: priceItemMetadata(pricing.priceRuleId, pricing.providerCost.currency, pricing.fx.rate),
      },
    ],
  };
}

export function rentalOrderPricing(quote: RentalQuote): OrderPricingData {
  const monthlySubtotal = new Decimal(quote.monthly.breakdown.subtotal).mul(quote.termMonths);
  const monthlyTax = new Decimal(quote.monthly.breakdown.tax).mul(quote.termMonths);
  const setupSubtotal = quote.setup ? new Decimal(quote.setup.breakdown.subtotal) : new Decimal(0);
  const setupTax = quote.setup ? new Decimal(quote.setup.breakdown.tax) : new Decimal(0);
  const subtotal = monthlySubtotal.plus(setupSubtotal);
  const tax = monthlyTax.plus(setupTax);

  const items: OrderPricingItem[] = [
    {
      kind: 'RENTAL_PERIOD',
      description: `Location ${quote.phoneE164} — ${quote.termMonths} mois`,
      quantity: quote.termMonths,
      unitAmount: quote.monthly.breakdown.subtotal,
      totalAmount: formatMoney(monthlySubtotal, quote.currency),
      providerCost: quote.monthly.providerCost.amount,
      currency: quote.currency,
      metadata: priceItemMetadata(
        quote.monthly.priceRuleId,
        quote.monthly.providerCost.currency,
        quote.monthly.fx.rate,
      ),
    },
  ];

  if (quote.setup) {
    items.push({
      kind: 'RENTAL_SETUP',
      description: `Frais d’installation ${quote.phoneE164}`,
      quantity: 1,
      unitAmount: quote.setup.breakdown.subtotal,
      totalAmount: quote.setup.breakdown.subtotal,
      providerCost: quote.setup.providerCost.amount,
      currency: quote.currency,
      metadata: priceItemMetadata(
        quote.setup.priceRuleId,
        quote.setup.providerCost.currency,
        quote.setup.fx.rate,
      ),
    });
  }

  return {
    currency: quote.currency,
    subtotal: formatMoney(subtotal, quote.currency),
    tax: formatMoney(tax, quote.currency),
    total: formatMoney(subtotal.plus(tax), quote.currency),
    metadata: { priceSnapshot: quote.snapshot },
    items,
  };
}

function priceItemMetadata(priceRuleId: string, providerCostCurrency: string, fxRate: string): Record<string, unknown> {
  return {
    priceRuleId,
    providerCostCurrency,
    fxRate,
  };
}

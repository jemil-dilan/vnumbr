import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { OriginGuard } from '../auth/origin.guard.js';
import { Public } from '../auth/public.decorator.js';
import { PricingService } from './pricing.service.js';

@Controller('pricing')
export class PricingController {
  constructor(private readonly pricing: PricingService) {}

  /**
   * Public quote for a catalog item or rental number. Prices are always
   * recomputed server-side from the enabled rule and the manual FX snapshot.
   * The response is redacted to the customer-facing retail quote: provider
   * identity, cost and internal pricing evidence never leave the server.
   */
  @Post('quote')
  @Public()
  @UseGuards(OriginGuard)
  async quote(@Body() body: unknown) {
    const quote = await this.pricing.quote(body);
    if (quote.product === 'INSTANT') {
      return {
        product: quote.product,
        currency: quote.currency,
        catalogItemId: quote.catalogItemId,
        countryCode: quote.countryCode,
        countryName: quote.countryName,
        appName: quote.appName,
        pricing: publicPricing(quote.pricing),
      };
    }
    return {
      product: quote.product,
      currency: quote.currency,
      providerNumberId: quote.providerNumberId,
      countryCode: quote.countryCode,
      phoneE164: quote.phoneE164,
      registrationRequired: quote.registrationRequired,
      capabilities: quote.capabilities,
      termMonths: quote.termMonths,
      monthly: publicPricing(quote.monthly),
      setup: quote.setup ? publicPricing(quote.setup) : null,
      firstPayment: quote.firstPayment,
    };
  }
}

/** Public quote redacts provider identity, cost and internal pricing evidence. */
function publicPricing(quote: {
  breakdown: { subtotal: string; taxPercent: string; tax: string; total: string };
}) {
  return {
    breakdown: {
      subtotal: quote.breakdown.subtotal,
      taxPercent: quote.breakdown.taxPercent,
      tax: quote.breakdown.tax,
      total: quote.breakdown.total,
    },
  };
}

import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { Public } from '../auth/public.decorator.js';
import { RateLimit } from '../common/rate-limit.decorator.js';
import { RateLimitGuard } from '../common/rate-limit.guard.js';
import { RentalCatalogService } from './rental-catalog.service.js';

/**
 * Public rental catalogue. Browsing does not require a session; routes are
 * `@Public()` and rate-limited at 120 req/min.
 */
@Controller('catalog/rental')
@Public()
@RateLimit({ limit: 120, windowMs: 60_000 })
@UseGuards(RateLimitGuard)
export class RentalCatalogController {
  constructor(private readonly catalog: RentalCatalogService) {}

  @Get('countries')
  countries(
    @Query('currency') currency?: string,
    @Query('type') type?: string,
  ) {
    return this.catalog.countries({ currency, type });
  }

  @Get('numbers')
  numbers(
    @Query('country') country?: string,
    @Query('currency') currency?: string,
    @Query('type') type?: string,
  ) {
    return this.catalog.numbers({ country, currency, type });
  }

  @Get('quote')
  async quote(@Query() query: Record<string, string | undefined>) {
    const quote = await this.catalog.quote({
      providerNumberId: query.providerNumberId,
      currency: query.currency,
      termMonths: query.termMonths,
      expectedTotal: query.expectedTotal,
    });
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

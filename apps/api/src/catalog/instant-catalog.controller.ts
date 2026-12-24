import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { Public } from '../auth/public.decorator.js';
import { RateLimit } from '../common/rate-limit.decorator.js';
import { RateLimitGuard } from '../common/rate-limit.guard.js';
import { InstantCatalogService } from './instant-catalog.service.js';

/**
 * Public Instant catalogue. Browsing does not require a session, so these
 * routes are `@Public()` and rate-limited; they are GET-only, so the global
 * mutation-origin guard does not apply.
 */
@Controller('catalog/instant')
@Public()
@RateLimit({ limit: 120, windowMs: 60_000 })
@UseGuards(RateLimitGuard)
export class InstantCatalogController {
  constructor(private readonly catalog: InstantCatalogService) {}

  @Get('countries')
  countries(@Query('currency') currency?: string) {
    return this.catalog.countries({ currency });
  }

  @Get('services')
  services(@Query('country') country?: string, @Query('currency') currency?: string) {
    return this.catalog.services({ country, currency });
  }

  @Get('quote')
  async quote(@Query() query: Record<string, string | undefined>) {
    const quote = await this.catalog.quote({
      catalogItemId: query.catalogItemId,
      currency: query.currency,
      expectedTotal: query.expectedTotal,
    });
    return {
      product: quote.product,
      currency: quote.currency,
      catalogItemId: quote.catalogItemId,
      countryCode: quote.countryCode,
      countryName: quote.countryName,
      appName: quote.appName,
      pricing: {
        breakdown: {
          subtotal: quote.pricing.breakdown.subtotal,
          taxPercent: quote.pricing.breakdown.taxPercent,
          tax: quote.pricing.breakdown.tax,
          total: quote.pricing.breakdown.total,
        },
      },
    };
  }
}

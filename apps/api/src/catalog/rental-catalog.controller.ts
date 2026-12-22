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
  quote(@Query() query: Record<string, string | undefined>) {
    return this.catalog.quote({
      providerNumberId: query.providerNumberId,
      currency: query.currency,
      termMonths: query.termMonths,
      expectedTotal: query.expectedTotal,
    });
  }
}

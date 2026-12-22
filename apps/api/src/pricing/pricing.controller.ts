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
   */
  @Post('quote')
  @Public()
  @UseGuards(OriginGuard)
  quote(@Body() body: unknown) {
    return this.pricing.quote(body);
  }
}

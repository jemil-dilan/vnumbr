import { Controller, Get, Param, Req, UseGuards } from '@nestjs/common';
import type { RequestWithAuth } from '../auth/auth.types.js';
import { ActiveCustomerGuard } from '../common/active-customer.guard.js';
import { RateLimit } from '../common/rate-limit.decorator.js';
import { RateLimitGuard } from '../common/rate-limit.guard.js';
import { InstantCodeService } from './instant-code.service.js';

@Controller('orders')
@UseGuards(ActiveCustomerGuard)
export class InstantCodeController {
  constructor(private readonly codes: InstantCodeService) {}

  /** Availability without the code: safe to call on every page load. */
  @Get(':orderId/code/status')
  status(@Req() req: RequestWithAuth, @Param('orderId') orderId: string) {
    return this.codes.status(req.auth!, orderId);
  }

  /** Owner-only reveal. Rate-limited per client and per order. */
  @Get(':orderId/code')
  @UseGuards(RateLimitGuard)
  @RateLimit({ limit: 10, windowMs: 60_000 })
  reveal(@Req() req: RequestWithAuth, @Param('orderId') orderId: string) {
    return this.codes.reveal(req.auth!, orderId);
  }
}

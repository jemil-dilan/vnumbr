import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { OriginGuard } from '../auth/origin.guard.js';
import type { RequestWithAuth } from '../auth/auth.types.js';
import { ActiveCustomerGuard } from '../common/active-customer.guard.js';
import { RateLimit } from '../common/rate-limit.decorator.js';
import { RateLimitGuard } from '../common/rate-limit.guard.js';
import { OrdersService } from './orders.service.js';

@Controller('orders')
@UseGuards(ActiveCustomerGuard)
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  list(@Req() req: RequestWithAuth, @Query() query: Record<string, unknown>) {
    return this.orders.listOrders(req.auth!, query);
  }

  @Get(':orderId/status')
  status(@Req() req: RequestWithAuth, @Param('orderId') orderId: string) {
    return this.orders.getOrderStatus(req.auth!, orderId);
  }

  @Get(':orderId')
  get(@Req() req: RequestWithAuth, @Param('orderId') orderId: string) {
    return this.orders.getOrder(req.auth!, orderId);
  }

  @Post('instant')
  @UseGuards(OriginGuard, RateLimitGuard)
  // D-011: per-IP velocity on order creation. The per-customer velocity,
  // daily caps and blocklist live in GuardrailsService.
  @RateLimit({ limit: 12, windowMs: 10 * 60_000 })
  createInstant(@Req() req: RequestWithAuth, @Body() body: unknown) {
    return this.orders.createInstant(req.auth!, body);
  }

  @Post('rental')
  @UseGuards(OriginGuard, RateLimitGuard)
  @RateLimit({ limit: 12, windowMs: 10 * 60_000 })
  createRental(@Req() req: RequestWithAuth, @Body() body: unknown) {
    return this.orders.createRental(req.auth!, body);
  }

  @Post(':orderId/pay')
  @UseGuards(OriginGuard)
  pay(@Req() req: RequestWithAuth, @Param('orderId') orderId: string) {
    return this.orders.pay(req.auth!, orderId);
  }

  @Post(':orderId/cancel')
  @UseGuards(OriginGuard)
  cancelInstant(@Req() req: RequestWithAuth, @Param('orderId') orderId: string) {
    return this.orders.cancelInstant(req.auth!, orderId);
  }

  @Post(':orderId/rental/cancel')
  @UseGuards(OriginGuard)
  cancelRental(@Req() req: RequestWithAuth, @Param('orderId') orderId: string) {
    return this.orders.setRentalCancellation(req.auth!, orderId, true);
  }

  @Post(':orderId/rental/resume')
  @UseGuards(OriginGuard)
  resumeRental(@Req() req: RequestWithAuth, @Param('orderId') orderId: string) {
    return this.orders.setRentalCancellation(req.auth!, orderId, false);
  }

  @Post(':orderId/rental/renew')
  @UseGuards(OriginGuard)
  retryRentalRenewal(@Req() req: RequestWithAuth, @Param('orderId') orderId: string) {
    return this.orders.retryRentalRenewal(req.auth!, orderId);
  }
}

import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { OriginGuard } from '../auth/origin.guard.js';
import type { RequestWithAuth } from '../auth/auth.types.js';
import { OrdersService } from './orders.service.js';

@Controller('admin/orders')
export class AdminOrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  list(@Req() req: RequestWithAuth, @Query() query: Record<string, unknown>) {
    return this.orders.adminListOrders(req.auth!, query);
  }

  @Get(':orderId')
  get(@Req() req: RequestWithAuth, @Param('orderId') orderId: string) {
    return this.orders.adminGetOrder(req.auth!, orderId);
  }

  @Post(':orderId/cancel')
  @UseGuards(OriginGuard)
  cancel(@Req() req: RequestWithAuth, @Param('orderId') orderId: string, @Body() body: unknown) {
    return this.orders.adminCancelOrder(req.auth!, orderId, body);
  }

  @Post(':orderId/retry-provisioning')
  @UseGuards(OriginGuard)
  retryProvisioning(@Req() req: RequestWithAuth, @Param('orderId') orderId: string) {
    return this.orders.adminRetryRental(req.auth!, orderId);
  }

  @Post(':orderId/retry-renewal')
  @UseGuards(OriginGuard)
  retryRenewal(@Req() req: RequestWithAuth, @Param('orderId') orderId: string) {
    return this.orders.adminRetryRenewal(req.auth!, orderId);
  }
}

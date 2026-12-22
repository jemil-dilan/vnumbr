import { Body, Controller, Get, Param, Post, Query, UseGuards } from '@nestjs/common';
import type { AuthContext } from '../auth/auth.types.js';
import { CurrentAuth } from '../auth/current-auth.decorator.js';
import { ActiveCustomerGuard } from '../common/active-customer.guard.js';
import { PaymentsService } from './payments.service.js';

@Controller('payments')
@UseGuards(ActiveCustomerGuard)
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  /** Providers enabled for a currency; this drives the checkout method list. */
  @Get('methods')
  methods(@Query('currency') currency: unknown) {
    return this.paymentsService.methods(currency);
  }

  @Post('top-up')
  topUp(@CurrentAuth() auth: AuthContext, @Body() body: Record<string, unknown>) {
    return this.paymentsService.createTopUp(auth, {
      provider: body.provider,
      currency: body.currency,
      amount: body.amount,
      phone: body.phone,
      idempotencyKey: body.idempotencyKey,
    });
  }

  /** Server-side re-check; the browser return URL must call this, never credit. */
  @Post(':paymentId/verify')
  verify(@CurrentAuth() auth: AuthContext, @Param('paymentId') paymentId: string) {
    return this.paymentsService.verifyTopUp(auth, paymentId);
  }

  @Get(':paymentId')
  payment(@CurrentAuth() auth: AuthContext, @Param('paymentId') paymentId: string) {
    return this.paymentsService.getPayment(auth, paymentId);
  }
}

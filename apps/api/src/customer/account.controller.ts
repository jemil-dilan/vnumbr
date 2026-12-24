import { Body, Controller, Get, Param, Post, Put, Query, Req, UseGuards, Inject } from '@nestjs/common';
import type { RequestWithAuth } from '../auth/auth.types.js';
import { ActiveCustomerGuard } from '../common/active-customer.guard.js';
import { OriginGuard } from '../auth/origin.guard.js';
import { requireTenant } from '../common/tenant.js';
import { InboundSmsService } from '../telephony/inbound-sms.service.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { BillingService } from './billing.service.js';
import { CustomerService } from './customer.service.js';
import { RENTAL_NUMBER_PORT } from '../integrations/ports/tokens.js';
import type { RentalNumberPort } from '../integrations/ports/rental-number.port.js';

function clientIp(req: RequestWithAuth): string | undefined {
  return req.ip ?? req.socket?.remoteAddress ?? undefined;
}

/** M6-01/M6-02: customer dashboard, orders-side number list and detail. M6-06: billing profile. */
@Controller('account')
@UseGuards(ActiveCustomerGuard)
export class AccountController {
  constructor(
    private readonly customerService: CustomerService,
    private readonly billingService: BillingService,
    private readonly inboundSms: InboundSmsService,
    private readonly prisma: PrismaService,
    @Inject(RENTAL_NUMBER_PORT) private readonly rentalProvider: RentalNumberPort,
  ) {}

  @Get('summary')
  summary(@Req() req: RequestWithAuth) {
    return this.customerService.summary(req.auth!);
  }

  @Get('billing')
  billing(@Req() req: RequestWithAuth) {
    return this.billingService.get(req.auth!);
  }

  @Put('billing')
  @UseGuards(OriginGuard)
  updateBilling(@Req() req: RequestWithAuth, @Body() body: unknown) {
    return this.billingService.update(req.auth!, body, clientIp(req));
  }

  @Put('preferences')
  @UseGuards(OriginGuard)
  updatePreferences(@Req() req: RequestWithAuth, @Body() body: unknown) {
    return this.customerService.updatePreferences(req.auth!, body);
  }

  @Get('numbers')
  numbers(@Req() req: RequestWithAuth, @Query() query: Record<string, unknown>) {
    return this.customerService.numbers(req.auth!, query);
  }

  @Get('numbers/:numberId')
  number(@Req() req: RequestWithAuth, @Param('numberId') numberId: string) {
    return this.customerService.numberDetail(req.auth!, numberId);
  }

  @Get('numbers/:numberId/messages')
  async numberMessages(
    @Req() req: RequestWithAuth,
    @Param('numberId') numberId: string,
    @Query() query: Record<string, unknown>,
  ) {
    const tenant = requireTenant(req.auth!);
    // Resolve the number assignment to get the phone number
    const assignment = await this.prisma.numberAssignment.findFirst({
      where: { id: numberId, customerId: tenant.customerId },
      select: { phoneNumberId: true },
    });
    if (!assignment) return { items: [], nextCursor: null };

    const limit = query.limit !== undefined ? Number(query.limit) : undefined;
    const cursor = typeof query.cursor === 'string' ? query.cursor : undefined;
    return this.inboundSms.listForCustomer(tenant.customerId, assignment.phoneNumberId, { limit, cursor });
  }

  @Post('numbers/:numberId/messages/send')
  @UseGuards(OriginGuard)
  async sendMessage(
    @Req() req: RequestWithAuth,
    @Param('numberId') numberId: string,
    @Body() body: { toE164: string; content: string },
  ) {
    const tenant = requireTenant(req.auth!);
    // Resolve the number assignment to get the phone number
    const assignment = await this.prisma.numberAssignment.findFirst({
      where: { id: numberId, customerId: tenant.customerId },
      select: { phoneNumberId: true },
    });
    if (!assignment) {
      return { ok: false, error: 'Numéro introuvable.' };
    }

    // Get the provider DID ID from the phone number
    const phoneNumber = await this.prisma.phoneNumber.findUnique({
      where: { id: assignment.phoneNumberId },
      include: { providerNumber: true },
    });
    if (!phoneNumber) {
      return { ok: false, error: 'Numéro introuvable.' };
    }

    if (!this.rentalProvider.sendSms) {
      return { ok: false, error: 'L’envoi de SMS n’est pas disponible pour ce numéro.' };
    }

    try {
      const result = await this.rentalProvider.sendSms({
        providerDidId: phoneNumber.providerNumber.providerNumberId,
        toE164: body.toE164,
        body: body.content,
      });

      // Store the outbound message
      await this.inboundSms.storeOutboundMessage({
        phoneNumberId: phoneNumber.id,
        toE164: body.toE164,
        body: body.content,
        providerRef: result.providerRef,
      });

      return { ok: true, providerRef: result.providerRef };
    } catch {
      return { ok: false, error: 'L’envoi du SMS a échoué. Vérifiez le numéro du destinataire et réessayez.' };
    }
  }

  @Put('messages/:messageId/read')
  @UseGuards(OriginGuard)
  async markMessageRead(@Req() req: RequestWithAuth, @Param('messageId') messageId: string) {
    const tenant = requireTenant(req.auth!);
    await this.inboundSms.markRead(tenant.customerId, messageId);
    return { ok: true };
  }
}

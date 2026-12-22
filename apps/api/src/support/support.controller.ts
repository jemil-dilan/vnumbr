import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { RequestWithAuth } from '../auth/auth.types.js';
import { ActiveCustomerGuard } from '../common/active-customer.guard.js';
import { SupportService } from './support.service.js';

function clientIp(req: RequestWithAuth): string | undefined {
  return req.ip ?? req.socket?.remoteAddress ?? undefined;
}

/** In-app support (D-014): open, list, read, reply and close a ticket. */
@Controller('support')
@UseGuards(ActiveCustomerGuard)
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Post()
  create(@Req() req: RequestWithAuth, @Body() body: unknown) {
    return this.support.createTicket(req.auth!, body, clientIp(req));
  }

  @Get()
  list(@Req() req: RequestWithAuth, @Query('limit') limit?: string, @Query('status') status?: string, @Query('cursor') cursor?: string) {
    return this.support.listTickets(req.auth!, { limit, status, cursor });
  }

  @Get(':ticketId')
  get(@Req() req: RequestWithAuth, @Param('ticketId') ticketId: string) {
    return this.support.getTicket(req.auth!, ticketId);
  }

  @Post(':ticketId/reply')
  reply(@Req() req: RequestWithAuth, @Param('ticketId') ticketId: string, @Body() body: unknown) {
    return this.support.replyAsCustomer(req.auth!, ticketId, body, clientIp(req));
  }

  @Post(':ticketId/close')
  close(@Req() req: RequestWithAuth, @Param('ticketId') ticketId: string) {
    return this.support.closeTicket(req.auth!, ticketId, clientIp(req));
  }
}

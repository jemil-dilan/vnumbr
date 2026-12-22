import { Body, Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import { OriginGuard } from '../auth/origin.guard.js';
import type { RequestWithAuth } from '../auth/auth.types.js';
import { SupportService } from './support.service.js';

function clientIp(req: RequestWithAuth): string | undefined {
  return req.ip ?? req.socket?.remoteAddress ?? undefined;
}

/**
 * Admin support queue (D-014). Role checks (READ_ROLES/WRITE_ROLES) happen
 * inside the service, matching the other admin controllers; mutations also
 * get the explicit origin check.
 */
@Controller('admin/support')
export class AdminSupportController {
  constructor(private readonly support: SupportService) {}

  @Get()
  list(@Req() req: RequestWithAuth, @Query('limit') limit?: string, @Query('status') status?: string, @Query('q') q?: string, @Query('cursor') cursor?: string) {
    return this.support.adminList(req.auth!, { limit, status, q, cursor });
  }

  @Get(':ticketId')
  get(@Req() req: RequestWithAuth, @Param('ticketId') ticketId: string) {
    return this.support.adminGet(req.auth!, ticketId);
  }

  @Post(':ticketId/reply')
  @UseGuards(OriginGuard)
  reply(@Req() req: RequestWithAuth, @Param('ticketId') ticketId: string, @Body() body: unknown) {
    return this.support.adminReply(req.auth!, ticketId, body, clientIp(req));
  }

  @Post(':ticketId/status')
  @UseGuards(OriginGuard)
  setStatus(@Req() req: RequestWithAuth, @Param('ticketId') ticketId: string, @Body() body: unknown) {
    return this.support.adminSetStatus(req.auth!, ticketId, body, clientIp(req));
  }
}

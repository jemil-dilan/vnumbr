import { Controller, Get, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { RequestWithAuth } from '../auth/auth.types.js';
import { ActiveCustomerGuard } from '../common/active-customer.guard.js';
import { NotificationsService } from './notifications.service.js';

@Controller('notifications')
@UseGuards(ActiveCustomerGuard)
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  list(@Req() req: RequestWithAuth, @Query() query: Record<string, unknown>) {
    return this.notifications.list(req.auth!, query);
  }

  @Get('unread-count')
  unreadCount(@Req() req: RequestWithAuth) {
    return this.notifications.unreadCount(req.auth!);
  }

  @Post(':id/read')
  markRead(@Req() req: RequestWithAuth, @Param('id') id: string) {
    return this.notifications.markRead(req.auth!, id);
  }

  @Post('read-all')
  markAllRead(@Req() req: RequestWithAuth) {
    return this.notifications.markAllRead(req.auth!);
  }
}

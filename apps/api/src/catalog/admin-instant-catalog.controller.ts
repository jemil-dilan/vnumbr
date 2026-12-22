import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { OriginGuard } from '../auth/origin.guard.js';
import type { RequestWithAuth } from '../auth/auth.types.js';
import { InstantCatalogSyncService } from './instant-catalog-sync.service.js';

@Controller('admin/catalog/instant')
export class AdminInstantCatalogController {
  constructor(private readonly catalog: InstantCatalogSyncService) {}

  @Get()
  list(@Req() request: RequestWithAuth, @Query() query: Record<string, unknown>) {
    return this.catalog.list(request.auth!, query);
  }

  @Post('sync')
  @UseGuards(OriginGuard)
  sync(@Req() request: RequestWithAuth) {
    return this.catalog.sync(request.auth!, clientIp(request));
  }

  @Patch('items/:itemId')
  @UseGuards(OriginGuard)
  setEnabled(
    @Req() request: RequestWithAuth,
    @Param('itemId') itemId: string,
    @Body() body: unknown,
  ) {
    return this.catalog.setEnabled(request.auth!, itemId, body, clientIp(request));
  }
}

function clientIp(request: RequestWithAuth): string | undefined {
  const candidate = request.ip ?? request.socket?.remoteAddress;
  return candidate?.slice(0, 64);
}

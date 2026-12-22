import { Controller, Get, Post, Query, Req, UseGuards } from '@nestjs/common';
import { OriginGuard } from '../auth/origin.guard.js';
import type { RequestWithAuth } from '../auth/auth.types.js';
import { RentalCatalogSyncService } from './rental-catalog-sync.service.js';

@Controller('admin/catalog/rental')
export class AdminRentalCatalogController {
  constructor(private readonly catalog: RentalCatalogSyncService) {}

  @Get()
  list(@Req() request: RequestWithAuth, @Query() query: Record<string, unknown>) {
    return this.catalog.list(request.auth!, query);
  }

  @Post('sync')
  @UseGuards(OriginGuard)
  sync(@Req() request: RequestWithAuth) {
    return this.catalog.sync(request.auth!, clientIp(request));
  }
}

function clientIp(request: RequestWithAuth): string | undefined {
  const candidate = request.ip ?? request.socket?.remoteAddress;
  return candidate?.slice(0, 64);
}

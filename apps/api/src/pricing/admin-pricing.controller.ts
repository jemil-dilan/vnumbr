import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { OriginGuard } from '../auth/origin.guard.js';
import type { RequestWithAuth } from '../auth/auth.types.js';
import { AdminPricingService } from './admin-pricing.service.js';

function clientIp(req: RequestWithAuth): string | undefined {
  return (req.ip ?? req.socket?.remoteAddress)?.slice(0, 64);
}

@Controller('admin/pricing')
export class AdminPricingController {
  constructor(private readonly pricing: AdminPricingService) {}

  // ── Price rules ────────────────────────────────────────────────────────────

  @Get('rules')
  listRules(@Req() req: RequestWithAuth, @Query() query: Record<string, unknown>) {
    return this.pricing.listRules(req.auth!, query);
  }

  @Post('rules')
  @UseGuards(OriginGuard)
  createRule(@Req() req: RequestWithAuth, @Body() body: unknown) {
    return this.pricing.createRule(req.auth!, body, clientIp(req));
  }

  @Patch('rules/:ruleId')
  @UseGuards(OriginGuard)
  updateRule(@Req() req: RequestWithAuth, @Param('ruleId') ruleId: string, @Body() body: unknown) {
    return this.pricing.updateRule(req.auth!, ruleId, body, clientIp(req));
  }

  // ── FX rates ───────────────────────────────────────────────────────────────

  @Get('fx')
  listFx(@Req() req: RequestWithAuth) {
    return this.pricing.listFxRates(req.auth!);
  }

  @Post('fx')
  @UseGuards(OriginGuard)
  createFx(@Req() req: RequestWithAuth, @Body() body: unknown) {
    return this.pricing.createFxRate(req.auth!, body, clientIp(req));
  }

  @Post('fx/:rateId/expire')
  @UseGuards(OriginGuard)
  expireFx(@Req() req: RequestWithAuth, @Param('rateId') rateId: string) {
    return this.pricing.expireFxRate(req.auth!, rateId, clientIp(req));
  }

  // ── Instant catalog items ──────────────────────────────────────────────────

  @Get('instant-items')
  listInstantItems(@Req() req: RequestWithAuth, @Query() query: Record<string, unknown>) {
    return this.pricing.listInstantItems(req.auth!, query);
  }

  // ── Rental numbers ─────────────────────────────────────────────────────────

  @Get('rental-numbers')
  listRentalNumbers(@Req() req: RequestWithAuth, @Query() query: Record<string, unknown>) {
    return this.pricing.listRentalNumbers(req.auth!, query);
  }
}

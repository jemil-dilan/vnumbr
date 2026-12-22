import { Body, Controller, Delete, ForbiddenException, Get, Param, Post, Req, UseGuards } from '@nestjs/common';
import { OriginGuard } from '../auth/origin.guard.js';
import type { AuthContext, RequestWithAuth } from '../auth/auth.types.js';
import { GuardrailsService } from '../common/guardrails.service.js';

const READ_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'SUPPORT']);
const WRITE_ROLES = new Set(['SUPER_ADMIN', 'ADMIN']);

function assertRole(auth: AuthContext, allowed: Set<string>): void {
  if (!auth.globalRoles.some((role) => allowed.has(role))) throw new ForbiddenException('Accès administrateur requis.');
}

function clientIp(req: RequestWithAuth): string | undefined {
  return req.ip ?? req.socket?.remoteAddress ?? undefined;
}

/**
 * D-011 guardrails admin surface: view thresholds, manage the blocklist,
 * review abuse flags. Mutations are audited inside GuardrailsService.
 */
@Controller('admin/guardrails')
export class AdminGuardrailsController {
  constructor(private readonly guardrails: GuardrailsService) {}

  @Get()
  overview(@Req() req: RequestWithAuth) {
    assertRole(req.auth!, READ_ROLES);
    return this.guardrails.adminOverview();
  }

  @Post('blocklist')
  @UseGuards(OriginGuard)
  add(@Req() req: RequestWithAuth, @Body() body: unknown) {
    assertRole(req.auth!, WRITE_ROLES);
    const input = (body ?? {}) as Record<string, unknown>;
    return this.guardrails.addBlocklistEntry(req.auth!, { kind: input.kind, value: input.value, reason: input.reason }, clientIp(req));
  }

  @Delete('blocklist/:id')
  @UseGuards(OriginGuard)
  remove(@Req() req: RequestWithAuth, @Param('id') id: string) {
    assertRole(req.auth!, WRITE_ROLES);
    return this.guardrails.removeBlocklistEntry(req.auth!, id, clientIp(req));
  }

  @Post('flags/:id/resolve')
  @UseGuards(OriginGuard)
  resolve(@Req() req: RequestWithAuth, @Param('id') id: string) {
    assertRole(req.auth!, WRITE_ROLES);
    return this.guardrails.resolveFlag(req.auth!, id, clientIp(req));
  }
}

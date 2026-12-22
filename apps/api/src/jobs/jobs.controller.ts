import { Controller, Get, Post, Req, UseGuards, ForbiddenException } from '@nestjs/common';
import type { RequestWithAuth, AuthContext } from '../auth/auth.types.js';
import { OriginGuard } from '../auth/origin.guard.js';
import { JobsService } from './jobs.service.js';

const READ_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'SUPPORT']);
const WRITE_ROLES = new Set(['SUPER_ADMIN', 'ADMIN']);
function assertRole(auth: AuthContext, allowed: Set<string>): void {
  if (!auth.globalRoles.some((role) => allowed.has(role))) throw new ForbiddenException('Accès administrateur requis.');
}

@Controller('admin/jobs')
export class JobsController {
  constructor(private readonly jobs: JobsService) {}

  @Get('status')
  status(@Req() req: RequestWithAuth) {
    assertRole(req.auth!, READ_ROLES);
    return this.jobs.status();
  }

  @Post('run')
  @UseGuards(OriginGuard)
  async run(@Req() req: RequestWithAuth) {
    assertRole(req.auth!, WRITE_ROLES);
    return this.jobs.runAll('manual');
  }
}

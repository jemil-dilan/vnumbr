import { Body, Controller, Get, Put, Req, UseGuards } from '@nestjs/common';
import { OriginGuard } from '../auth/origin.guard.js';
import type { RequestWithAuth } from '../auth/auth.types.js';
import { InvoicesService } from './invoices.service.js';

/**
 * Admin editing of the invoice legal mentions (D-013): the text lives in
 * PlatformSetting, so changing it never requires a deploy. Role checks
 * (WRITE_ROLES) happen inside the service, matching the other admin
 * controllers. Reads need no explicit origin check; the mutation does.
 */
@Controller('admin/legal-mentions')
export class AdminLegalMentionsController {
  constructor(private readonly invoices: InvoicesService) {}

  @Get()
  get() {
    return this.invoices.getLegalMentions();
  }

  @Put()
  @UseGuards(OriginGuard)
  update(@Req() req: RequestWithAuth, @Body() body: unknown) {
    return this.invoices.updateLegalMentions(req.auth!, body);
  }
}

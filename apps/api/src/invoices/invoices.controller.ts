import { Controller, Get, Param, Query, Req, Res, UseGuards } from '@nestjs/common';
import type { RequestWithAuth } from '../auth/auth.types.js';
import { ActiveCustomerGuard } from '../common/active-customer.guard.js';
import { InvoicesService } from './invoices.service.js';

/** Minimal surface of the Express response used to stream invoice documents. */
interface BinaryResponse {
  setHeader(name: string, value: string): void;
  send(body: Buffer): void;
}

@Controller('invoices')
@UseGuards(ActiveCustomerGuard)
export class InvoicesController {
  constructor(private readonly invoices: InvoicesService) {}

  @Get()
  list(@Req() req: RequestWithAuth, @Query('limit') limit?: string, @Query('cursor') cursor?: string) {
    return this.invoices.listOwned(req.auth!, { limit, cursor });
  }

  @Get(':invoiceId')
  get(@Req() req: RequestWithAuth, @Param('invoiceId') invoiceId: string) {
    return this.invoices.getOwned(req.auth!, invoiceId);
  }

  @Get(':invoiceId/html')
  async html(@Req() req: RequestWithAuth, @Param('invoiceId') invoiceId: string, @Res() res: BinaryResponse): Promise<void> {
    const { html, filename } = await this.invoices.getOwnedHtml(req.auth!, invoiceId);
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.setHeader('content-disposition', `inline; filename="${filename}"`);
    res.setHeader('cache-control', 'no-store');
    res.send(Buffer.from(html, 'utf8'));
  }

  @Get(':invoiceId/pdf')
  async pdf(@Req() req: RequestWithAuth, @Param('invoiceId') invoiceId: string, @Res() res: BinaryResponse): Promise<void> {
    const { content, filename } = await this.invoices.getOwnedPdf(req.auth!, invoiceId);
    res.setHeader('content-type', 'application/pdf');
    res.setHeader('content-length', String(content.length));
    res.setHeader('content-disposition', `attachment; filename="${filename}"`);
    res.setHeader('cache-control', 'no-store');
    res.send(content);
  }
}

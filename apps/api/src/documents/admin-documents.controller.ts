import { Body, Controller, Get, Param, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { OriginGuard } from '../auth/origin.guard.js';
import type { RequestWithAuth } from '../auth/auth.types.js';
import { DocumentsService, type StoredDocument } from './documents.service.js';

/** Minimal surface of the Express response used to stream decrypted bytes. */
interface BinaryResponse {
  setHeader(name: string, value: string): void;
  send(body: Buffer): void;
}

function clientIp(req: RequestWithAuth): string | undefined {
  return req.ip ?? req.socket?.remoteAddress ?? undefined;
}

/**
 * Admin document review queue. Role checks happen inside the service
 * (READ_ROLES for listing and download, WRITE_ROLES for decisions) so the
 * endpoints stay thin, matching the other admin controllers.
 */
@Controller('admin/documents')
export class AdminDocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Get()
  list(@Req() req: RequestWithAuth, @Query('status') status: string, @Query('caseId') caseId: string) {
    return this.documents.adminList(req.auth!, { status: status || undefined, caseId: caseId || undefined });
  }

  @Get(':id/download')
  async download(@Req() req: RequestWithAuth, @Param('id') id: string, @Res() res: BinaryResponse): Promise<void> {
    const decrypted = await this.documents.adminDownload(req.auth!, id, clientIp(req));
    res.setHeader('content-type', decrypted.mimeType);
    res.setHeader('content-length', String(decrypted.sizeBytes));
    res.setHeader('content-disposition', `attachment; filename="document-${id}"`);
    res.setHeader('cache-control', 'no-store');
    res.send(decrypted.content);
  }

  @Post(':id/approve')
  @UseGuards(OriginGuard)
  approve(@Req() req: RequestWithAuth, @Param('id') id: string): Promise<StoredDocument> {
    return this.documents.adminApprove(req.auth!, id, clientIp(req));
  }

  @Post(':id/reject')
  @UseGuards(OriginGuard)
  reject(@Req() req: RequestWithAuth, @Param('id') id: string, @Body() body: unknown): Promise<StoredDocument> {
    const reason = body && typeof body === 'object' && typeof (body as { reason?: unknown }).reason === 'string' ? (body as { reason: string }).reason : '';
    return this.documents.adminReject(req.auth!, id, reason, clientIp(req));
  }
}

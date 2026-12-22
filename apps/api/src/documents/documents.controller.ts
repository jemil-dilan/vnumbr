import {
  BadRequestException,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  Res,
  UnsupportedMediaTypeException,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { RequestWithAuth } from '../auth/auth.types.js';
import { ActiveCustomerGuard } from '../common/active-customer.guard.js';
import { RateLimit } from '../common/rate-limit.decorator.js';
import { RateLimitGuard } from '../common/rate-limit.guard.js';
import { ALLOWED_DOCUMENT_MIME_TYPES, DocumentsService, MAX_DOCUMENT_BYTES, type StoredDocument, type UploadedFileInfo } from './documents.service.js';
import { KycService } from './kyc.service.js';

/** Minimal surface of the Express response used to stream decrypted bytes. */
interface BinaryResponse {
  setHeader(name: string, value: string): void;
  send(body: Buffer): void;
}

interface MultipartRequest extends RequestWithAuth {
  body: Record<string, string | undefined>;
}

function clientIp(req: RequestWithAuth): string | undefined {
  return req.ip ?? req.socket?.remoteAddress ?? undefined;
}

@Controller()
@UseGuards(ActiveCustomerGuard)
export class DocumentsController {
  constructor(
    private readonly documents: DocumentsService,
    private readonly kyc: KycService,
  ) {}

  /** Requirement probe for one catalog number: creates nothing. */
  @Get('kyc/requirements')
  requirements(@Req() req: RequestWithAuth, @Query('providerNumberId') providerNumberId: string) {
    if (!providerNumberId) throw new BadRequestException('Numéro manquant.');
    return this.kyc.requirements(req.auth!.customerId!, providerNumberId);
  }

  /** Opens (or returns) the verification case for a registration-required number. */
  @Post('kyc/cases')
  openCase(@Req() req: MultipartRequest) {
    const providerNumberId = req.body?.providerNumberId;
    if (!providerNumberId) throw new BadRequestException('Numéro manquant.');
    return this.kyc.openCase(req.auth!.customerId!, providerNumberId);
  }

  @Get('kyc/status')
  status(@Req() req: RequestWithAuth) {
    return this.kyc.listCases(req.auth!.customerId!);
  }

  @Get('documents')
  list(@Req() req: RequestWithAuth) {
    return this.documents.listMine(req.auth!);
  }

  @Post('documents')
  @UseGuards(RateLimitGuard)
  @RateLimit({ limit: 20, windowMs: 60 * 60_000 })
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 },
      fileFilter: (_req, file, callback) => {
        if (!ALLOWED_DOCUMENT_MIME_TYPES.has(file.mimetype)) {
          callback(new UnsupportedMediaTypeException('Format non accepté. Formats acceptés : JPEG, PNG ou PDF.'), false);
          return;
        }
        callback(null, true);
      },
    }),
  )
  upload(@Req() req: MultipartRequest, @UploadedFile() file: UploadedFileInfo | undefined): Promise<StoredDocument> {
    return this.documents.upload(req.auth!, req.body?.caseId ?? '', req.body?.documentType ?? '', file as UploadedFileInfo, clientIp(req));
  }

  @Get('documents/:id/download')
  @UseGuards(RateLimitGuard)
  @RateLimit({ limit: 30, windowMs: 60_000 })
  async download(@Req() req: RequestWithAuth, @Param('id') id: string, @Res() res: BinaryResponse): Promise<void> {
    const decrypted = await this.documents.downloadForCustomer(req.auth!, id, clientIp(req));
    res.setHeader('content-type', decrypted.mimeType);
    res.setHeader('content-length', String(decrypted.sizeBytes));
    res.setHeader('content-disposition', `attachment; filename="document-${id}"`);
    res.setHeader('cache-control', 'no-store');
    res.send(decrypted.content);
  }
}

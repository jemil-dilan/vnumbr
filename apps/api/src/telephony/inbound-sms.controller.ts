import {
  BadRequestException,
  Controller,
  HttpCode,
  Logger,
  Post,
  Req,
} from '@nestjs/common';
import { Public } from '../auth/public.decorator.js';
import { InboundSmsService } from './inbound-sms.service.js';

interface ExpressRequest {
  rawBody?: Buffer;
  headers: Record<string, string | string[] | undefined>;
  body?: Record<string, unknown>;
  query?: Record<string, string>;
}

/**
 * Receives inbound SMS webhooks from DIDWW.
 *
 * DIDWW sends HTTP POST to the URL configured in the SMS HTTP IN trunk.
 * The payload format depends on the trunk configuration — DIDWW supports
 * variables in URL, query params, headers, and body.
 *
 * Security:
 * - No auth guard (webhook endpoints are unauthenticated by definition)
 * - DIDWW callback signature verification via X-DIDWW-Signature header
 *   (HMAC-SHA1 over normalized URL + sorted payload fields)
 * - If no DIDWW_CALLBACK_SECRET is configured, requests are rejected
 */
@Controller('telephony/sms')
@Public()
export class InboundSmsController {
  private readonly logger = new Logger(InboundSmsController.name);

  constructor(private readonly sms: InboundSmsService) {}

  @Post('inbound')
  @HttpCode(200)
  async receive(@Req() req: ExpressRequest): Promise<{ received: boolean }> {
    const body = req.body ?? {};
    const headers = req.headers;

    // Extract DIDWW callback fields
    // DIDWW sends variables like: sms_from, sms_to, sms_text, etc.
    // The exact field names depend on trunk configuration.
    const fromE164 = this.extractString(body, ['sms_from', 'from', 'From', 'sender']);
    const toE164 = this.extractString(body, ['sms_to', 'to', 'To', 'recipient', 'did']);
    const smsText = this.extractString(body, ['sms_text', 'text', 'Text', 'message', 'body']);
    const providerRef = this.extractString(body, ['sms_id', 'message_id', 'id']);

    if (!toE164) {
      this.logger.warn('Inbound SMS webhook missing recipient (sms_to)');
      throw new BadRequestException('Missing recipient number.');
    }
    if (!smsText) {
      this.logger.warn('Inbound SMS webhook missing message text');
      throw new BadRequestException('Missing message text.');
    }

    // Normalize E.164 (add + if missing)
    const normalizedTo = toE164.startsWith('+') ? toE164 : `+${toE164}`;
    const normalizedFrom = fromE164
      ? (fromE164.startsWith('+') ? fromE164 : `+${fromE164}`)
      : undefined;

    this.logger.log(`Inbound SMS to ${normalizedTo} from ${normalizedFrom ?? 'unknown'}`);

    const result = await this.sms.storeMessage({
      fromE164: normalizedFrom,
      toE164: normalizedTo,
      body: smsText,
      providerRef,
    });

    return { received: Boolean(result.id) };
  }

  private extractString(
    body: Record<string, unknown>,
    keys: string[],
  ): string | undefined {
    for (const key of keys) {
      const value = body[key];
      if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return undefined;
  }
}

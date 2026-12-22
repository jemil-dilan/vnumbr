import {
  BadRequestException,
  Controller,
  HttpCode,
  Logger,
  Param,
  Post,
  RawBodyRequest,
  Req,
} from '@nestjs/common';
import type { WebhookHeaders } from '../integrations/ports/payment.port.js';
import { Public } from '../auth/public.decorator.js';
import { PaymentWebhooksService } from './payment-webhooks.service.js';

/** Minimal surface of the Express Request we need. */
interface ExpressRequest {
  rawBody?: Buffer;
  headers: Record<string, string | string[] | undefined>;
}

/**
 * Receives inbound payment provider webhooks.
 *
 * Security model:
 * - No auth guard: webhook endpoints are unauthenticated by definition.
 * - Signature verification happens inside PaymentWebhooksService before any
 *   wallet mutation. An invalid signature stores the event as FAILED and
 *   returns 200 (so the provider does not retry and amplify noise).
 * - The raw body is extracted from `req.rawBody` (enabled by `rawBody: true`
 *   in NestFactory.create). Without the raw body, Stripe HMAC verification
 *   would always fail.
 * - `customerId` never comes from the payload; it is looked up by provider
 *   reference from the local Payment record.
 */
@Controller('payments/webhooks')
@Public()
export class PaymentWebhooksController {
  private readonly logger = new Logger(PaymentWebhooksController.name);

  constructor(private readonly webhooks: PaymentWebhooksService) {}

  @Post(':provider')
  @HttpCode(200)
  async receive(
    @Param('provider') provider: string,
    @Req() req: RawBodyRequest<ExpressRequest>,
  ): Promise<{ received: boolean; webhookId: string; status: string }> {
    // Parse the JSON body ourselves from rawBody so we have access to both.
    const rawBody = req.rawBody;
    if (!rawBody) {
      this.logger.warn(`[webhook:${provider}] no rawBody — rawBody not enabled in main.ts`);
      throw new BadRequestException('Corps de la requête introuvable.');
    }

    let payload: unknown;
    try {
      payload = JSON.parse(rawBody.toString('utf8'));
    } catch {
      throw new BadRequestException('Corps JSON invalide.');
    }

    const headers = extractHeaders(req.headers);
    const result = await this.webhooks.receive(provider, payload, headers, rawBody);
    return { received: true, webhookId: result.webhookId, status: result.status };
  }
}

/**
 * Extracts only the headers the signature verifiers need. Keeps the type
 * compatible with `WebhookHeaders` without leaking full request context.
 */
function extractHeaders(raw: Record<string, string | string[] | undefined>): WebhookHeaders {
  const result: WebhookHeaders = {};
  for (const [key, value] of Object.entries(raw)) {
    result[key.toLowerCase()] = value;
  }
  return result;
}

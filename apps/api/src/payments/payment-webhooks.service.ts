import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { InvoicesService } from '../invoices/invoices.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type { WebhookHeaders } from '../integrations/ports/payment.port.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  centsFromDb,
  formatCents,
  normalizeAmountForCurrency,
} from '../wallet/money.js';
import { WalletService } from '../wallet/wallet.service.js';
import { PaymentProvidersService } from './payment-providers.service.js';
import { assertVerificationMatches } from './payment-verification.js';
import { paymentTopUpKey } from './payments.service.js';

export interface WebhookReceiveResult {
  webhookId: string;
  status: 'PROCESSED' | 'SKIPPED' | 'STORED_PENDING' | 'STORED_FAILED';
}

/**
 * Handles inbound provider webhooks for payment events.
 *
 * The processing contract:
 * 1. Store the raw event immediately with `RECEIVED` status (before any work).
 * 2. The `(provider, eventId)` unique index turns replays into a no-op.
 * 3. Verify the signature over the raw body before reading the payload.
 * 4. Parse the event to find the VNumber `paymentId` reference.
 * 5. Re-verify the payment server-side before crediting the wallet.
 * 6. Credit the wallet once using the same idempotency key as `verifyTopUp`.
 * 7. On any transient failure set `FAILED` with `nextRetryAt`; the worker retries.
 *
 * Unknown event types are stored as `PROCESSED` (they just carry no reference).
 * They are never silently discarded.
 */
@Injectable()
export class PaymentWebhooksService {
  private readonly logger = new Logger(PaymentWebhooksService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
    private readonly providers: PaymentProvidersService,
    private readonly invoices: InvoicesService,
    private readonly notifications: NotificationsService,
  ) {}

  async receive(
    providerName: string,
    payload: unknown,
    headers: WebhookHeaders,
    rawBody: Buffer,
  ): Promise<WebhookReceiveResult> {
    // 1. Resolve the adapter early so unknown providers fail before DB writes.
    const adapter = this.providers.adapterFor(providerName);
    if (!adapter) {
      throw new BadRequestException(`Prestataire de webhook inconnu : ${providerName}.`);
    }

    // 2. Parse the event to get a stable eventId (pre-signature so we can store it).
    let event;
    try {
      event = adapter.parseWebhook(payload, headers);
    } catch (error) {
      this.logger.warn(`[webhook:${providerName}] parseWebhook failed: ${String(error)}`);
      throw new BadRequestException('Événement webhook invalide.');
    }

    // 3. Verify the signature BEFORE trusting the event content.
    const signatureValid = adapter.verifySignature(payload, headers, rawBody);

    // 4. Store the event idempotently. A duplicate (provider, eventId) is a replay.
    let webhook;
    try {
      webhook = await this.prisma.paymentWebhook.create({
        data: {
          id: randomUUID(),
          provider: providerName,
          eventId: event.eventId,
          payload: payload as Prisma.InputJsonValue,
          signatureValid,
          status: 'RECEIVED',
          attempts: 0,
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        // Exact replay of a previously stored event — idempotent no-op.
        const existing = await this.prisma.paymentWebhook.findUnique({
          where: { provider_eventId: { provider: providerName, eventId: event.eventId } },
        });
        return { webhookId: existing?.id ?? 'duplicate', status: 'SKIPPED' };
      }
      throw error;
    }

    // 5. Reject events with invalid signatures.
    if (!signatureValid) {
      await this.markFailed(webhook.id, 'INVALID_SIGNATURE', null);
      this.logger.warn(`[webhook:${providerName}] invalid signature for event ${event.eventId}`);
      // Return 200 so the provider does not retry; the event is permanently failed.
      return { webhookId: webhook.id, status: 'STORED_FAILED' };
    }

    // 6. Only payment-succeeded events on a known reference trigger a credit.
    if (!event.reference) {
      await this.markProcessed(webhook.id);
      return { webhookId: webhook.id, status: 'STORED_PENDING' };
    }

    // 7. Locate the local Payment record by provider reference.
    const payment = await this.prisma.payment.findFirst({
      where: { providerReference: event.reference, purpose: 'TOP_UP', provider: providerName },
    });

    if (!payment) {
      // Unknown reference — store and move on. Might be a test event or a race.
      await this.markProcessed(webhook.id);
      this.logger.log(`[webhook:${providerName}] no local payment for reference ${event.reference}`);
      return { webhookId: webhook.id, status: 'STORED_PENDING' };
    }

    // 8. Already terminal — nothing to do.
    if (payment.status === 'SUCCEEDED' || payment.status === 'REFUNDED' || payment.status === 'PARTIALLY_REFUNDED') {
      await this.markProcessed(webhook.id);
      return { webhookId: webhook.id, status: 'SKIPPED' };
    }

    // 9. Re-verify server-side — never trust the webhook body alone.
    let verification;
    try {
      verification = await adapter.verifyPayment(event.reference);
    } catch (error) {
      await this.markFailed(webhook.id, `verifyPayment failed: ${String(error)}`, retryIn(60));
      this.logger.warn(`[webhook:${providerName}] verifyPayment error for ${event.reference}: ${String(error)}`);
      return { webhookId: webhook.id, status: 'STORED_FAILED' };
    }

    // 10. Amount and currency must match what we stored.
    try {
      assertVerificationMatches(payment, verification);
    } catch {
      await this.markFailed(webhook.id, 'AMOUNT_OR_CURRENCY_MISMATCH', null);
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'FAILED', failureCode: 'AMOUNT_OR_CURRENCY_MISMATCH' },
      });
      this.logger.warn(`[webhook:${providerName}] amount/currency mismatch for payment ${payment.id}`);
      return { webhookId: webhook.id, status: 'STORED_FAILED' };
    }

    if (verification.status === 'FAILED') {
      await this.markFailed(webhook.id, verification.failureCode ?? 'PROVIDER_DECLINED', null);
      await this.prisma.payment.update({
        where: { id: payment.id },
        data: { status: 'FAILED', failureCode: verification.failureCode ?? 'PROVIDER_DECLINED' },
      });
      return { webhookId: webhook.id, status: 'STORED_FAILED' };
    }

    if (verification.status !== 'SUCCEEDED') {
      // Still pending — mark processed so the return-URL poll handles the final state.
      await this.markProcessed(webhook.id);
      return { webhookId: webhook.id, status: 'STORED_PENDING' };
    }

    // 11. Credit the wallet idempotently — same key as verifyTopUp so the two
    //     paths cannot double-credit even if they race.
    const amount = formatCents(centsFromDb(payment.amount));
    // Read original display amount/currency from metadata (set at payment creation)
    const metadata = payment.metadata as Record<string, unknown>;
    const originalAmount = typeof metadata.originalAmount === 'string'
      ? metadata.originalAmount
      : amount;
    const originalCurrency = typeof metadata.originalCurrency === 'string'
      ? metadata.originalCurrency
      : payment.currency;
    try {
      normalizeAmountForCurrency(originalAmount, originalCurrency); // sanity check
      await this.wallet.topUp({
        customerId: payment.customerId,
        currency: originalCurrency,
        amount: originalAmount,
        idempotencyKey: paymentTopUpKey(payment.id),
        referenceType: 'PAYMENT',
        referenceId: payment.id,
      });
    } catch (error) {
      await this.markFailed(webhook.id, `wallet credit failed: ${String(error)}`, retryIn(120));
      this.logger.error(`[webhook:${providerName}] wallet credit error for payment ${payment.id}: ${String(error)}`);
      return { webhookId: webhook.id, status: 'STORED_FAILED' };
    }

    // D-013: one invoice per successful top-up and one in-app notification.
    // Issue before marking the payment SUCCEEDED so a failure is retried by
    // the webhook worker (both credit and invoice are idempotent by paymentId).
    try {
      const invoice = await this.invoices.issueForTopUp({
        customerId: payment.customerId,
        paymentId: payment.id,
        amount: originalAmount,
        currency: originalCurrency,
        provider: payment.provider,
        providerReference: verification.reference ?? null,
        paidAt: verification.paidAt ?? new Date(),
      });
      void this.invoices.emailIssuedBestEffort(invoice.id);
      await this.notifyTopUp(payment.customerId, invoice.invoiceNumber, originalAmount, originalCurrency);
    } catch (error) {
      await this.markFailed(webhook.id, `invoice/notification failed: ${String(error)}`, retryIn(120));
      this.logger.error(`[webhook:${providerName}] invoice/notification error for payment ${payment.id}: ${String(error)}`);
      return { webhookId: webhook.id, status: 'STORED_FAILED' };
    }

    await this.prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: 'SUCCEEDED',
        metadata: mergeMetadata(payment.metadata, {
          webhookCreditedAt: new Date().toISOString(),
          paidAt: verification.paidAt?.toISOString() ?? null,
        }),
      },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: null,
        customerId: payment.customerId,
        action: 'PAYMENT_TOPUP_CREDITED_WEBHOOK',
        targetType: 'PAYMENT',
        targetId: payment.id,
        metadata: {
          provider: providerName,
          eventId: event.eventId,
          webhookId: webhook.id,
          currency: payment.currency,
          amount,
        } as Prisma.InputJsonValue,
      },
    });

    await this.markProcessed(webhook.id);
    return { webhookId: webhook.id, status: 'PROCESSED' };
  }

  /**
   * Retries all `FAILED` webhooks whose `nextRetryAt` is in the past.
   * Called by the inline worker on a schedule.
   * Returns the number of re-processed webhooks.
   */
  async retryFailed(): Promise<number> {
    const due = await this.prisma.paymentWebhook.findMany({
      where: {
        status: 'FAILED',
        nextRetryAt: { lte: new Date() },
        attempts: { lt: 10 },
      },
      take: 50,
      orderBy: { nextRetryAt: 'asc' },
    });

    let count = 0;
    for (const hook of due) {
      try {
        await this.prisma.paymentWebhook.update({
          where: { id: hook.id },
          data: { status: 'PROCESSING', attempts: { increment: 1 } },
        });
        // Parse the stored payload and replay through receive().
        const adapter = this.providers.adapterFor(hook.provider);
        if (!adapter) {
          await this.markFailed(hook.id, 'adapter_gone', null);
          continue;
        }
        let event;
        try {
          event = adapter.parseWebhook(hook.payload, {});
        } catch {
          await this.markFailed(hook.id, 'parse_error_on_retry', null);
          continue;
        }
        if (!event.reference) {
          await this.markProcessed(hook.id);
          count++;
          continue;
        }
        const payment = await this.prisma.payment.findFirst({
          where: { providerReference: event.reference, purpose: 'TOP_UP', provider: hook.provider },
        });
        if (!payment || payment.status === 'SUCCEEDED' || payment.status === 'REFUNDED' || payment.status === 'PARTIALLY_REFUNDED') {
          await this.markProcessed(hook.id);
          count++;
          continue;
        }
        let verification;
        try {
          verification = await adapter.verifyPayment(event.reference);
        } catch (error) {
          const delay = Math.min(60 * Math.pow(2, hook.attempts), 3600);
          await this.markFailed(hook.id, String(error), retryIn(delay));
          continue;
        }
        try {
          assertVerificationMatches(payment, verification);
        } catch {
          await this.markFailed(hook.id, 'AMOUNT_OR_CURRENCY_MISMATCH', null);
          continue;
        }
        if (verification.status !== 'SUCCEEDED') {
          await this.markProcessed(hook.id);
          count++;
          continue;
        }
        const amount = formatCents(centsFromDb(payment.amount));
        // Read original display amount/currency from metadata (set at payment creation)
        const metadata = payment.metadata as Record<string, unknown>;
        const originalAmount = typeof metadata.originalAmount === 'string'
          ? metadata.originalAmount
          : amount;
        const originalCurrency = typeof metadata.originalCurrency === 'string'
          ? metadata.originalCurrency
          : payment.currency;
        try {
          await this.wallet.topUp({
            customerId: payment.customerId,
            currency: originalCurrency,
            amount: originalAmount,
            idempotencyKey: paymentTopUpKey(payment.id),
            referenceType: 'PAYMENT',
            referenceId: payment.id,
          });
        } catch (error) {
          const delay = Math.min(120 * Math.pow(2, hook.attempts), 3600);
          await this.markFailed(hook.id, String(error), retryIn(delay));
          continue;
        }
        // D-013: one invoice per successful top-up, issued before the payment
        // is marked SUCCEEDED so a failure retries with the webhook worker
        // (both the credit and the invoice are idempotent by paymentId).
        try {
          const invoice = await this.invoices.issueForTopUp({
            customerId: payment.customerId,
            paymentId: payment.id,
            amount: originalAmount,
            currency: originalCurrency,
            provider: payment.provider,
            providerReference: verification.reference ?? null,
            paidAt: verification.paidAt ?? new Date(),
          });
          void this.invoices.emailIssuedBestEffort(invoice.id);
          await this.notifyTopUp(payment.customerId, invoice.invoiceNumber, originalAmount, originalCurrency);
        } catch (error) {
          const delay = Math.min(120 * Math.pow(2, hook.attempts), 3600);
          await this.markFailed(hook.id, String(error), retryIn(delay));
          continue;
        }
        await this.prisma.payment.update({
          where: { id: payment.id },
          data: {
            status: 'SUCCEEDED',
            metadata: mergeMetadata(payment.metadata, {
              webhookCreditedAt: new Date().toISOString(),
              paidAt: verification.paidAt?.toISOString() ?? null,
            }),
          },
        });
        await this.markProcessed(hook.id);
        count++;
      } catch (error) {
        this.logger.error(`[webhook-retry] unexpected error for ${hook.id}: ${String(error)}`);
        await this.markFailed(hook.id, `unexpected: ${String(error)}`, retryIn(300)).catch(() => undefined);
      }
    }
    return count;
  }

  private async markProcessed(id: string): Promise<void> {
    await this.prisma.paymentWebhook.update({
      where: { id },
      data: { status: 'PROCESSED', processedAt: new Date(), nextRetryAt: null, error: null },
    });
  }

  private async markFailed(id: string, error: string, nextRetryAt: Date | null): Promise<void> {
    await this.prisma.paymentWebhook.update({
      where: { id },
      data: {
        status: 'FAILED',
        error: error.slice(0, 500),
        nextRetryAt,
        attempts: { increment: 1 },
      },
    });
  }

  /** One in-app top-up event per invoice, even when a webhook is retried. */
  private async notifyTopUp(customerId: string, invoiceNumber: string, amount: string, currency: string): Promise<void> {
    const existing = await this.prisma.notification.findFirst({
      where: { customerId, kind: 'WALLET_TOP_UP', body: { contains: invoiceNumber } },
      select: { id: true },
    });
    if (existing) return;
    await this.notifications.notify({
      customerId,
      kind: 'WALLET_TOP_UP',
      title: 'Portefeuille rechargé',
      body: `Votre recharge de ${amount} ${currency} est disponible (facture ${invoiceNumber}).`,
    });
  }
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error
    && (error as { code?: unknown }).code === 'P2002';
}

function retryIn(seconds: number): Date {
  return new Date(Date.now() + seconds * 1000);
}

function mergeMetadata(value: unknown, patch: Record<string, unknown>): Prisma.InputJsonValue {
  const base = typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
  return { ...base, ...patch } as Prisma.InputJsonValue;
}

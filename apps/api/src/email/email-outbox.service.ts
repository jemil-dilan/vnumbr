import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import type { EmailOutbox, Prisma } from '../generated/prisma/client.js';
import { EMAIL_PORT } from '../integrations/ports/tokens.js';
import type { EmailPort } from '../integrations/ports/email.port.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  renderEmail,
  type EmailTemplateData,
  type EmailTemplateName,
} from './email.templates.js';

/** A row can be retried for about a day before it is parked as FAILED. */
export const EMAIL_MAX_ATTEMPTS = 8;
/** A claim older than this is assumed abandoned by a crashed worker. */
const LEASE_MS = 5 * 60 * 1000;
const BASE_RETRY_SECONDS = 60;
const MAX_RETRY_SECONDS = 60 * 60;

export type EmailDb = PrismaService | Prisma.TransactionClient;

export interface EnqueueEmailInput {
  customerId?: string | null;
  recipient: string;
  template: EmailTemplateName;
  data: EmailTemplateData;
}

export interface DeliverySummary {
  claimed: number;
  sent: number;
  retrying: number;
  failed: number;
  skipped: number;
}

/**
 * Durable transactional-email outbox (M6-04).
 *
 * A business event enqueues a fully rendered email in the same transaction as
 * its in-app notification. `deliverDue` claims due rows with a lease, sends
 * through EMAIL_PORT, and retries with exponential backoff. Rendering happens
 * once at enqueue time, so retries never change the message the customer was
 * promised. Templates never contain OTP codes or provider credentials.
 */
@Injectable()
export class EmailOutboxService {
  private readonly logger = new Logger(EmailOutboxService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(EMAIL_PORT) private readonly email?: EmailPort | null,
  ) {}

  isConfigured(): boolean {
    return Boolean(this.email?.isConfigured());
  }

  /** Enqueue an already-rendered email inside the caller's transaction. */
  async enqueue(db: EmailDb, input: EnqueueEmailInput): Promise<EmailOutbox | null> {
    const recipient = input.recipient.trim();
    if (!recipient.includes('@')) return null;
    const rendered = renderEmail(input.template, input.data);
    return db.emailOutbox.create({
      data: {
        customerId: input.customerId ?? null,
        recipient,
        template: input.template,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
      },
    });
  }

  /**
   * Resolve the recipient (billing email, else the first member's login email)
   * and enqueue. Returns null when the customer has no usable address.
   */
  async enqueueForCustomer(
    db: EmailDb,
    customerId: string,
    template: EmailTemplateName,
    data: EmailTemplateData,
  ): Promise<EmailOutbox | null> {
    const customer = await db.customer.findUnique({
      where: { id: customerId },
      select: {
        name: true,
        billingEmail: true,
        memberships: {
          orderBy: { createdAt: 'asc' },
          take: 1,
          select: { user: { select: { email: true } } },
        },
      },
    });
    if (!customer) return null;
    const recipient = customer.billingEmail ?? customer.memberships[0]?.user.email;
    if (!recipient) return null;
    return this.enqueue(db, {
      customerId,
      recipient,
      template,
      data: { name: customer.name, ...data },
    });
  }

  /**
   * Enqueue and try to deliver immediately. Used only where the request must
   * not return before the recipient has the link (account verification and
   * password reset). Returns true when the provider accepted the message.
   */
  async sendNow(input: EnqueueEmailInput): Promise<boolean> {
    const row = await this.enqueue(this.prisma, input);
    if (!row) return false;
    const result = await this.deliverById(row.id);
    return result === 'sent';
  }

  /** Enqueue for a customer and try immediately; the worker still retries. */
  async sendNowForCustomer(customerId: string, template: EmailTemplateName, data: EmailTemplateData): Promise<boolean> {
    const row = await this.enqueueForCustomer(this.prisma, customerId, template, data);
    if (!row) return false;
    return (await this.deliverById(row.id)) === 'sent';
  }

  /**
   * Deliver every due row up to `limit`. Called by the background job sweep.
   * Safe to run concurrently: the claim update is conditional.
   */
  async deliverDue(limit = 25): Promise<DeliverySummary> {
    const summary: DeliverySummary = { claimed: 0, sent: 0, retrying: 0, failed: 0, skipped: 0 };
    const now = new Date();

    // Recover claims abandoned by a crashed process.
    await this.prisma.emailOutbox.updateMany({
      where: { status: 'SENDING', lockedAt: { lt: new Date(now.getTime() - LEASE_MS) } },
      data: { status: 'PENDING', nextAttemptAt: now, lockedAt: null },
    });

    const due = await this.prisma.emailOutbox.findMany({
      where: { status: 'PENDING', nextAttemptAt: { lte: now } },
      orderBy: { nextAttemptAt: 'asc' },
      take: Math.max(1, Math.min(limit, 100)),
      select: { id: true },
    });

    for (const candidate of due) {
      const result = await this.deliverById(candidate.id);
      if (result === 'sent') { summary.claimed += 1; summary.sent += 1; }
      else if (result === 'retrying') { summary.claimed += 1; summary.retrying += 1; }
      else if (result === 'failed') { summary.claimed += 1; summary.failed += 1; }
      else summary.skipped += 1;
    }
    return summary;
  }

  /** Claim and deliver one row. Returns 'skipped' when another worker owns it. */
  async deliverById(id: string): Promise<'sent' | 'retrying' | 'failed' | 'skipped'> {
    const now = new Date();
    const claimed = await this.prisma.emailOutbox.updateMany({
      where: { id, status: 'PENDING', nextAttemptAt: { lte: now } },
      data: { status: 'SENDING', lockedAt: now, attempts: { increment: 1 } },
    });
    if (claimed.count !== 1) return 'skipped';

    const row = await this.prisma.emailOutbox.findUnique({ where: { id } });
    if (!row) return 'skipped';

    if (!this.email?.isConfigured()) {
      return this.fail(row, 'EMAIL_NOT_CONFIGURED');
    }

    try {
      const sent = await this.email.send({
        to: row.recipient,
        subject: row.subject,
        text: row.text,
        html: row.html,
        template: row.template,
      });
      await this.prisma.emailOutbox.update({
        where: { id: row.id },
        data: {
          status: 'SENT',
          providerMessageId: sent.messageId,
          sentAt: sent.sentAt,
          lockedAt: null,
          lastError: null,
        },
      });
      return 'sent';
    } catch (error) {
      return this.fail(row, error instanceof Error ? error.message : String(error));
    }
  }

  private async fail(row: EmailOutbox, message: string): Promise<'retrying' | 'failed'> {
    const safeMessage = redactDeliveryError(message);
    const exhausted = row.attempts >= EMAIL_MAX_ATTEMPTS;
    if (exhausted) {
      await this.prisma.emailOutbox.update({
        where: { id: row.id },
        data: { status: 'FAILED', lockedAt: null, lastError: safeMessage },
      });
      this.logger.error({ message: 'email.outbox.failed', emailId: row.id, template: row.template, attempts: row.attempts });
      return 'failed';
    }

    const delaySeconds = Math.min(MAX_RETRY_SECONDS, BASE_RETRY_SECONDS * 2 ** Math.max(0, row.attempts - 1));
    await this.prisma.emailOutbox.update({
      where: { id: row.id },
      data: {
        status: 'PENDING',
        lockedAt: null,
        lastError: safeMessage,
        nextAttemptAt: new Date(Date.now() + delaySeconds * 1000),
      },
    });
    this.logger.warn({ message: 'email.outbox.retry', emailId: row.id, template: row.template, attempts: row.attempts, delaySeconds });
    return 'retrying';
  }
}

/**
 * Provider errors are persisted for operators, never for customers. Strip
 * credentials before storage: a Brevo/DIDWW error body may echo a key.
 */
export function redactDeliveryError(message: string): string {
  const redacted = message
    .replace(/\b(api[-_]?key|authorization|key|token|secret|password)\s*[:=]\s*\S+/gi, '$1=[redacted]')
    .replace(/\bBearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [redacted]');
  return redacted.replace(/\s+/g, ' ').trim().slice(0, 500) || 'EMAIL_DELIVERY_FAILED';
}

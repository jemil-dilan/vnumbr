import { ConflictException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RENTAL_NUMBER_PORT } from '../integrations/ports/tokens.js';
import type { RentalNumberPort } from '../integrations/ports/rental-number.port.js';
import { InvoicesService } from '../invoices/invoices.service.js';
import { emitNotification, NotificationsService } from '../notifications/notifications.service.js';
import { WalletService } from '../wallet/wallet.service.js';

/** Injectable clock so the renewal worker and its tests stay deterministic. */
export const RENTAL_BILLING_CLOCK = Symbol('RENTAL_BILLING_CLOCK');

/** How long a renewal/release claim is held before another worker may retry. */
const BILLING_LEASE_MS = 5 * 60_000;
/** Remind the customer this long before the period ends. */
const REMINDER_WINDOW_MS = 3 * 24 * 60 * 60_000;
/** Informational recovery window after a failed renewal (D-006). */
const GRACE_DAYS = 7;
const SWEEP_BATCH = 50;

export type RentalBillingOutcome = 'renewed' | 'payment_due' | 'released' | 'skipped' | 'retry' | 'failed';

export type RentalBillingSweep = {
  reminders: number;
  renewed: number;
  paymentDue: number;
  released: number;
  retried: number;
  failed: number;
  skipped: number;
};

type RentalWithRelations = Prisma.RentalSubscriptionGetPayload<{
  include: {
    order: true;
    assignment: { include: { phoneNumber: true } };
  };
}>;

/**
 * Rental billing worker (M5-08).
 *
 * - Reminds a customer shortly before the period ends.
 * - On the anniversary, debits the wallet for one period (idempotent by
 *   `rentalId + periodEnd`) and extends the period exactly once.
 * - An insufficient balance parks the rental in `PAYMENT_DUE` without releasing
 *   the number; an admin (or the customer, after a top-up) can retry.
 * - A cancelled rental is released at the provider only after the paid period
 *   has actually ended, so a paid number is never released.
 */
@Injectable()
export class RentalBillingService {
  private readonly logger = new Logger(RentalBillingService.name);
  private readonly clock: () => Date;

  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
    @Inject(RENTAL_NUMBER_PORT) private readonly provider: RentalNumberPort,
    private readonly invoices: InvoicesService,
    @Optional() @Inject(RENTAL_BILLING_CLOCK) clock?: () => Date,
    @Optional() private readonly notifications?: NotificationsService,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  /** Daily/interval sweep: remind, renew, then release cancelled rentals. */
  async sweep(): Promise<RentalBillingSweep> {
    const now = this.clock();
    const summary: RentalBillingSweep = {
      reminders: 0, renewed: 0, paymentDue: 0, released: 0, retried: 0, failed: 0, skipped: 0,
    };

    summary.reminders = await this.sendReminders(now);

    const due = await this.prisma.rentalSubscription.findMany({
      where: { status: 'ACTIVE', cancelAtPeriodEnd: false, periodEnd: { lte: now } },
      orderBy: { periodEnd: 'asc' },
      take: SWEEP_BATCH,
      select: { id: true },
    });
    for (const rental of due) {
      const outcome = await this.renew(rental.id, now);
      if (outcome === 'renewed') summary.renewed += 1;
      else if (outcome === 'payment_due') summary.paymentDue += 1;
      else if (outcome === 'retry') summary.retried += 1;
      else if (outcome === 'failed') summary.failed += 1;
      else summary.skipped += 1;
    }

    const cancellable = await this.prisma.rentalSubscription.findMany({
      where: { status: { in: ['ACTIVE', 'PAYMENT_DUE'] }, cancelAtPeriodEnd: true, periodEnd: { lte: now } },
      orderBy: { periodEnd: 'asc' },
      take: SWEEP_BATCH,
      select: { id: true },
    });
    for (const rental of cancellable) {
      const outcome = await this.release(rental.id, now);
      if (outcome === 'released') summary.released += 1;
      else if (outcome === 'failed') summary.failed += 1;
      else summary.skipped += 1;
    }

    return summary;
  }

  /**
   * Attempt one renewal. The wallet debit is idempotent per period, so a retry
   * after a crash cannot charge twice; the conditional extension makes the
   * period advance exactly once.
   */
  async renew(rentalId: string, nowInput?: Date): Promise<RentalBillingOutcome> {
    const now = nowInput ?? this.clock();
    const rental = await this.prisma.rentalSubscription.findUnique({
      where: { id: rentalId },
      include: { order: true, assignment: { include: { phoneNumber: true } } },
    });
    if (!rental || rental.status !== 'ACTIVE' || !rental.periodEnd || rental.periodEnd.getTime() > now.getTime() || rental.cancelAtPeriodEnd) {
      return 'skipped';
    }

    const claimed = await this.claim(rental, now);
    if (!claimed) return 'skipped';

    const periodEnd = rental.periodEnd;
    const nextStart = periodEnd;
    const nextEnd = addMonths(periodEnd, rental.termMonths);
    const amount = dbMoney(rental.price);
    const key = `rental-renew:${rental.id}:${periodEnd.toISOString()}`;

    try {
      await this.wallet.debit({
        customerId: rental.customerId,
        currency: rental.currency,
        amount,
        idempotencyKey: key,
        referenceType: 'RENTAL_RENEWAL',
        referenceId: rental.id,
      });
    } catch (error: unknown) {
      if (!isInsufficient(error)) {
        await this.clearLease(rental.id);
        await this.recordError(rental.id, providerErrorCode(error));
        this.logger.warn({ message: 'rental.renew.debit_failed', rentalId: rental.id, code: providerErrorCode(error) });
        return 'retry';
      }
      await this.markPaymentDue(rental, nextEnd, now);
      return 'payment_due';
    }

    let issuedInvoiceId: string | null = null;
    try {
      await this.prisma.$transaction(async (tx) => {
        const payment = await tx.payment.upsert({
          where: { idempotencyKey: `rental-renew-payment:${rental.id}:${periodEnd.toISOString()}` },
          create: {
            customerId: rental.customerId,
            rentalId: rental.id,
            purpose: 'RENEWAL',
            provider: 'wallet',
            idempotencyKey: `rental-renew-payment:${rental.id}:${periodEnd.toISOString()}`,
            status: 'SUCCEEDED',
            amount: rental.price,
            currency: rental.currency,
            method: 'WALLET',
            metadata: {
              periodStart: nextStart.toISOString(),
              periodEnd: nextEnd.toISOString(),
              walletKey: key,
            } as Prisma.InputJsonObject,
          },
          update: {},
        });

        const extended = await tx.rentalSubscription.updateMany({
          where: { id: rental.id, status: 'ACTIVE', periodEnd },
          data: {
            periodStart: nextStart,
            periodEnd: nextEnd,
            graceEndsAt: null,
            lastRenewedAt: now,
            lastRenewalError: null,
            renewalReminderFor: null,
            renewalLeaseAt: null,
            renewalAttempts: 0,
          },
        });
        if (extended.count !== 1) {
          // Another worker already advanced this period; the debit was their
          // idempotent entry, so leave both money and state untouched.
          throw new ConflictException('La période a déjà été renouvelée.');
        }

        const invoice = await this.invoices.issueForRenewal(tx, {
          customerId: rental.customerId,
          paymentId: payment.id,
          amount: formatDbMoney(rental.price),
          currency: rental.currency,
          description: `Location mensuelle • ${rental.assignment.phoneNumber.phoneE164} • ${nextStart.toLocaleDateString('fr-FR')} → ${nextEnd.toLocaleDateString('fr-FR')}`,
          periodStart: nextStart,
          periodEnd: nextEnd,
        });
        issuedInvoiceId = invoice.id;

        await emitNotification(this.notifications, tx, {
          customerId: rental.customerId,
          kind: 'RENTAL_RENEWED',
          title: 'Location renouvelée',
          body: `Votre numéro ${rental.assignment.phoneNumber.phoneE164} est renouvelé jusqu’au ${nextEnd.toLocaleDateString('fr-FR')}.`,
          email: {
            template: 'rental-renewed',
            data: {
              phoneE164: rental.assignment.phoneNumber.phoneE164,
              periodEnd: nextEnd.toLocaleDateString('fr-FR'),
              amount: formatDbMoney(rental.price),
              currency: rental.currency,
            },
          },
        });
        await tx.auditLog.create({
          data: {
            customerId: rental.customerId,
            actorId: null,
            action: 'RENTAL_RENEWED',
            targetType: 'RENTAL',
            targetId: rental.id,
            metadata: {
              amount,
              currency: rental.currency,
              periodStart: nextStart.toISOString(),
              periodEnd: nextEnd.toISOString(),
            } as Prisma.InputJsonObject,
          },
        });
      });
    } catch (error: unknown) {
      await this.clearLease(rental.id);
      await this.recordError(rental.id, error instanceof ConflictException ? 'PERIOD_ALREADY_RENEWED' : providerErrorCode(error));
      // The debit is idempotent, so the next sweep retries the extension safely.
      return 'retry';
    }

    // Best effort: the renewal is committed, the email must never fail it.
    if (issuedInvoiceId) void this.invoices.emailIssuedBestEffort(issuedInvoiceId);

    return 'renewed';
  }

  /** Release a cancelled rental once its paid period has ended. */
  async release(rentalId: string, nowInput?: Date): Promise<RentalBillingOutcome> {
    const now = nowInput ?? this.clock();
    const rental = await this.prisma.rentalSubscription.findUnique({
      where: { id: rentalId },
      include: { order: true, assignment: { include: { phoneNumber: true } } },
    });
    if (!rental || !['ACTIVE', 'PAYMENT_DUE'].includes(rental.status) || !rental.cancelAtPeriodEnd) {
      return 'skipped';
    }
    if (!rental.periodEnd || rental.periodEnd.getTime() > now.getTime()) return 'skipped';
    if (!rental.providerDidId) {
      await this.recordError(rental.id, 'MISSING_PROVIDER_DID');
      return 'failed';
    }

    const claimed = await this.claim(rental, now);
    if (!claimed) return 'skipped';

    try {
      await this.provider.releaseNumber(rental.providerDidId);
    } catch (error: unknown) {
      await this.clearLease(rental.id);
      await this.recordError(rental.id, providerErrorCode(error));
      this.logger.warn({ message: 'rental.release.failed', rentalId: rental.id, code: providerErrorCode(error) });
      return 'failed';
    }

    const released = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.rentalSubscription.updateMany({
        where: { id: rental.id, status: { in: ['ACTIVE', 'PAYMENT_DUE'] } },
        data: { status: 'RELEASED', releaseAt: now, renewalLeaseAt: null, cancelAtPeriodEnd: true },
      });
      if (changed.count !== 1) return false;

      await tx.numberAssignment.updateMany({
        where: { id: rental.assignmentId, status: { not: 'RELEASED' } },
        data: { status: 'RELEASED', releasedAt: now },
      });
      await tx.phoneNumber.updateMany({
        where: { id: rental.assignment.phoneNumberId, status: { not: 'RELEASED' } },
        data: { status: 'RELEASED' },
      });
      await emitNotification(this.notifications, tx, {
        customerId: rental.customerId,
        kind: 'RENTAL_RELEASED',
        title: 'Numéro libéré',
        body: `Votre numéro ${rental.assignment.phoneNumber.phoneE164} a été libéré après la fin de sa période payée.`,
        email: {
          template: 'number-released',
          data: {
            phoneE164: rental.assignment.phoneNumber.phoneE164,
            effectiveAt: now.toLocaleDateString('fr-FR'),
          },
        },
      });
      await tx.auditLog.create({
        data: {
          customerId: rental.customerId,
          actorId: null,
          action: 'RENTAL_RELEASED',
          targetType: 'RENTAL',
          targetId: rental.id,
          metadata: {
            providerDidId: rental.providerDidId,
            periodEnd: rental.periodEnd?.toISOString() ?? null,
          } as Prisma.InputJsonObject,
        },
      });
      return true;
    });

    return released ? 'released' : 'skipped';
  }

  /** Customer or admin toggle for cancel-at-period-end. */
  async setCancelAtPeriodEnd(
    orderId: string,
    cancel: boolean,
    actorId: string | null,
  ): Promise<{ rentalId: string; cancelAtPeriodEnd: boolean; periodEnd: string | null; status: string }> {
    const rental = await this.prisma.rentalSubscription.findUnique({
      where: { orderId },
      include: { order: true, assignment: { include: { phoneNumber: true } } },
    });
    if (!rental) throw new NotFoundException('Location introuvable.');
    if (!['ACTIVE', 'PAYMENT_DUE'].includes(rental.status)) {
      throw new ConflictException('Cette location ne peut plus être modifiée.');
    }

    const now = this.clock();
    await this.prisma.$transaction(async (tx) => {
      await tx.rentalSubscription.update({
        where: { id: rental.id },
        data: {
          cancelAtPeriodEnd: cancel,
          cancelRequestedAt: cancel ? now : null,
          renewalReminderFor: cancel ? rental.renewalReminderFor : null,
        },
      });
      await tx.auditLog.create({
        data: {
          customerId: rental.customerId,
          actorId,
          action: cancel ? 'RENTAL_CANCEL_SCHEDULED' : 'RENTAL_CANCEL_REVOKED',
          targetType: 'RENTAL',
          targetId: rental.id,
          metadata: { periodEnd: rental.periodEnd?.toISOString() ?? null } as Prisma.InputJsonObject,
        },
      });
      if (cancel) {
        await emitNotification(this.notifications, tx, {
          customerId: rental.customerId,
          kind: 'RENTAL_CANCELLED',
          title: 'Annulation enregistrée',
          body: `Le numéro ${rental.assignment.phoneNumber.phoneE164} restera actif jusqu’au ${rental.periodEnd ? rental.periodEnd.toLocaleDateString('fr-FR') : 'terme de la période payée'}.`,
          email: {
            template: 'cancelled',
            data: {
              reference: rental.order?.orderNumber ?? rental.assignment.phoneNumber.phoneE164,
              effectiveAt: rental.periodEnd ? rental.periodEnd.toLocaleDateString('fr-FR') : undefined,
            },
          },
        });
      }
    });

    return {
      rentalId: rental.id,
      cancelAtPeriodEnd: cancel,
      periodEnd: rental.periodEnd?.toISOString() ?? null,
      status: rental.status,
    };
  }

  /**
   * Retry a `PAYMENT_DUE` renewal after a wallet top-up. Used by the customer
   * "payer maintenant" action and the admin recovery action.
   */
  async retryRenewal(orderId: string): Promise<{ outcome: RentalBillingOutcome }> {
    const rental = await this.prisma.rentalSubscription.findUnique({ where: { orderId } });
    if (!rental) throw new NotFoundException('Location introuvable.');
    if (rental.status !== 'PAYMENT_DUE' && rental.status !== 'ACTIVE') {
      throw new ConflictException('Cette location n’a pas de renouvellement à reprendre.');
    }

    if (rental.status === 'PAYMENT_DUE') {
      const reset = await this.prisma.rentalSubscription.updateMany({
        where: { id: rental.id, status: 'PAYMENT_DUE' },
        data: { status: 'ACTIVE', renewalLeaseAt: null, lastRenewalError: null },
      });
      if (reset.count !== 1) return { outcome: 'skipped' };
    }

    return { outcome: await this.renew(rental.id) };
  }

  private async sendReminders(now: Date): Promise<number> {
    const until = new Date(now.getTime() + REMINDER_WINDOW_MS);
    const candidates = await this.prisma.rentalSubscription.findMany({
      where: {
        status: 'ACTIVE',
        cancelAtPeriodEnd: false,
        periodEnd: { gt: now, lte: until },
      },
      orderBy: { periodEnd: 'asc' },
      take: SWEEP_BATCH,
      include: { assignment: { include: { phoneNumber: true } } },
    });

    let sent = 0;
    for (const rental of candidates) {
      if (!rental.periodEnd) continue;
      if (rental.renewalReminderFor && rental.renewalReminderFor.getTime() === rental.periodEnd.getTime()) continue;
      const claimed = await this.prisma.rentalSubscription.updateMany({
        where: { id: rental.id, status: 'ACTIVE', periodEnd: rental.periodEnd, renewalReminderFor: rental.renewalReminderFor },
        data: { renewalReminderFor: rental.periodEnd },
      });
      if (claimed.count !== 1) continue;

      await emitNotification(this.notifications, this.prisma, {
        customerId: rental.customerId,
        kind: 'RENTAL_RENEWAL_REMINDER',
        title: 'Renouvellement à venir',
        body: `Votre numéro ${rental.assignment.phoneNumber.phoneE164} sera renouvelé le ${rental.periodEnd.toLocaleDateString('fr-FR')} pour ${formatDbMoney(rental.price)} ${rental.currency}. Vérifiez votre solde.`,
        email: {
          template: 'renewal-soon',
          data: {
            phoneE164: rental.assignment.phoneNumber.phoneE164,
            periodEnd: rental.periodEnd.toLocaleDateString('fr-FR'),
            amount: formatDbMoney(rental.price),
            currency: rental.currency,
          },
        },
      });
      await this.prisma.auditLog.create({
        data: {
          customerId: rental.customerId,
          actorId: null,
          action: 'RENTAL_RENEWAL_REMINDER',
          targetType: 'RENTAL',
          targetId: rental.id,
          metadata: { periodEnd: rental.periodEnd.toISOString() } as Prisma.InputJsonObject,
        },
      });
      sent += 1;
    }
    return sent;
  }

  private async markPaymentDue(rental: RentalWithRelations, nextEnd: Date, now: Date): Promise<void> {
    const changed = await this.prisma.rentalSubscription.updateMany({
      where: { id: rental.id, status: 'ACTIVE' },
      data: {
        status: 'PAYMENT_DUE',
        graceEndsAt: addDays(nextEnd, GRACE_DAYS),
        lastRenewalError: 'INSUFFICIENT_BALANCE',
        renewalLeaseAt: null,
      },
    });
    if (changed.count !== 1) return;

    await emitNotification(this.notifications, this.prisma, {
      customerId: rental.customerId,
      kind: 'RENTAL_PAYMENT_DUE',
      title: 'Renouvellement en attente',
      body: `Le renouvellement de ${rental.assignment.phoneNumber.phoneE164} n’a pas pu être prélevé (solde insuffisant). Rechargez votre portefeuille pour conserver le numéro.`,
      email: {
        template: 'payment-failed',
        data: {
          phoneE164: rental.assignment.phoneNumber.phoneE164,
          periodEnd: nextEnd.toLocaleDateString('fr-FR'),
          amount: formatDbMoney(rental.price),
          currency: rental.currency,
        },
      },
    });
    await this.prisma.auditLog.create({
      data: {
        customerId: rental.customerId,
        actorId: null,
        action: 'RENTAL_PAYMENT_DUE',
        targetType: 'RENTAL',
        targetId: rental.id,
        metadata: { at: now.toISOString(), reason: 'INSUFFICIENT_BALANCE' } as Prisma.InputJsonObject,
      },
    });
  }

  private async claim(rental: RentalWithRelations, now: Date): Promise<boolean> {
    const cutoff = new Date(now.getTime() - BILLING_LEASE_MS);
    const claimed = await this.prisma.rentalSubscription.updateMany({
      where: {
        id: rental.id,
        status: rental.status,
        periodEnd: rental.periodEnd,
        OR: [{ renewalLeaseAt: null }, { renewalLeaseAt: { lt: cutoff } }],
      },
      data: { renewalLeaseAt: now, renewalAttempts: { increment: 1 }, renewalReminderFor: null },
    });
    return claimed.count === 1;
  }

  private async clearLease(rentalId: string): Promise<void> {
    await this.prisma.rentalSubscription.updateMany({ where: { id: rentalId }, data: { renewalLeaseAt: null } });
  }

  private async recordError(rentalId: string, code: string): Promise<void> {
    await this.prisma.rentalSubscription.updateMany({ where: { id: rentalId }, data: { lastRenewalError: code } });
  }
}

function addMonths(date: Date, months: number): Date {
  const next = new Date(date);
  next.setUTCMonth(next.getUTCMonth() + months);
  return next;
}

function addDays(date: Date, days: number): Date {
  return new Date(date.getTime() + days * 24 * 60 * 60_000);
}

/** Prisma Decimal → plain decimal string without exponent notation. */
function dbMoney(value: unknown): string {
  if (typeof value === 'object' && value !== null && 'toFixed' in value && typeof (value as { toFixed?: unknown }).toFixed === 'function') {
    return (value as { toFixed: (digits: number) => string }).toFixed(2);
  }
  return String(value);
}

function formatDbMoney(value: unknown): string {
  return dbMoney(value);
}

function isInsufficient(error: unknown): boolean {
  return error instanceof ConflictException && /insuffisant/i.test(error.message);
}

function providerErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.trim()) return code.trim().toUpperCase();
  }
  return 'RENEWAL_ERROR';
}

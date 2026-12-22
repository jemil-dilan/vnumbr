import { ConflictException, Inject, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { RENTAL_NUMBER_PORT } from '../integrations/ports/tokens.js';
import type {
  RentalNumberPort,
  RentalProvisionResult,
  RentalProvisionStatusResult,
} from '../integrations/ports/rental-number.port.js';
import { KycService } from '../documents/kyc.service.js';
import { InvoicesService } from '../invoices/invoices.service.js';
import { emitNotification, NotificationsService } from '../notifications/notifications.service.js';
import { centsFromDb, formatCents } from '../wallet/money.js';

/** Injectable clock so the worker and its tests stay deterministic. */
export const RENTAL_FULFILLMENT_CLOCK = Symbol('RENTAL_FULFILLMENT_CLOCK');

/** How long a provisioning claim is held before another worker may retry. */
const PROVISION_LEASE_MS = 2 * 60_000;
/** Lease on a poll so two workers never call the provider for the same attempt. */
const POLL_LEASE_MS = 30_000;
const POLL_BASE_MS = 5_000;
const POLL_MAX_MS = 60_000;
/** After this many failed attempts, stop and leave the order for an admin retry. */
const MAX_PROVISION_ATTEMPTS = 5;
/** A provider order must resolve within this window. */
const PROVISION_TIMEOUT_MS = 15 * 60_000;
const SWEEP_BATCH = 50;

/** Provider codes that cannot succeed by retrying the same purchase. */
const TERMINAL_PROVISION_CODES = new Set([
  'PROVISIONING_FAILED',
  'PROVIDER_CANCELED',
  'INVALID_PARAMETERS',
  'VALIDATION_FAILED',
  'INSUFFICIENT_BALANCE',
]);

export type RentalProvisionOutcome = 'activated' | 'pending' | 'skipped' | 'kyc_required' | 'retry' | 'failed';

/** The narrow KYC surface the worker needs; `KycService` satisfies it. */
export interface RentalKycGate {
  isSatisfied(customerId: string, providerNumberId: string): Promise<boolean>;
}

type RentalDetails = Prisma.RentalSubscriptionGetPayload<{
  include: {
    assignment: { include: { phoneNumber: { include: { providerNumber: true } } } };
  };
}>;

type RentalOrder = Prisma.OrderGetPayload<{
  include: {
    rental: {
      include: {
        assignment: { include: { phoneNumber: { include: { providerNumber: true } } } };
      };
    };
  };
}>;

/**
 * Rental fulfillment worker (M5-07).
 *
 * 1. A paid rental order waits until the KYC gate is satisfied for numbers
 *    whose DID group requires registration (`PENDING_DOCUMENTATION`).
 * 2. One worker claims the subscription, moves the order to `PROVISIONING`,
 *    and orders the DID at the provider.
 * 3. A pending provider order is polled with bounded backoff until `ACTIVE` or
 *    the timeout.
 * 4. Activation is one conditional transaction: rental `ACTIVE`, assignment and
 *    phone number `ACTIVE`, order `FULFILLED`, invoice issued, notification and
 *    audit written. Two workers racing activate exactly once.
 *
 * Wallet capture happens once in `OrdersService.pay` (the first payment). A
 * failed activation is parked in `FAILED` without releasing the number so an
 * admin can retry it; M5-08/M6-07 own cancellation and refunds.
 */
@Injectable()
export class RentalFulfillmentService {
  private readonly logger = new Logger(RentalFulfillmentService.name);
  private readonly clock: () => Date;

  constructor(
    private readonly prisma: PrismaService,
    @Inject(RENTAL_NUMBER_PORT) private readonly provider: RentalNumberPort,
    @Inject(KycService) private readonly kyc: RentalKycGate,
    private readonly invoices: InvoicesService,
    @Optional() @Inject(RENTAL_FULFILLMENT_CLOCK) clock?: () => Date,
    @Optional() private readonly notifications?: NotificationsService,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  /** Periodic sweep: resume documentation, provision, and poll. */
  async sweep(): Promise<{
    activated: number;
    pending: number;
    kycRequired: number;
    retried: number;
    failed: number;
    skipped: number;
  }> {
    const orders = await this.prisma.order.findMany({
      where: {
        kind: 'RENTAL',
        status: { in: ['PAID', 'PROVISIONING'] },
        rental: { status: { in: ['PENDING_PAYMENT', 'PENDING_DOCUMENTATION', 'PROVISIONING'] } },
      },
      orderBy: { createdAt: 'asc' },
      take: SWEEP_BATCH,
      select: { id: true },
    });

    const summary = { activated: 0, pending: 0, kycRequired: 0, retried: 0, failed: 0, skipped: 0 };
    for (const order of orders) {
      try {
        const outcome = await this.advance(order.id);
        if (outcome === 'activated') summary.activated += 1;
        else if (outcome === 'pending') summary.pending += 1;
        else if (outcome === 'kyc_required') summary.kycRequired += 1;
        else if (outcome === 'retry') summary.retried += 1;
        else if (outcome === 'failed') summary.failed += 1;
        else summary.skipped += 1;
      } catch (error: unknown) {
        summary.failed += 1;
        this.logger.error({
          message: 'rental.sweep.failed',
          orderId: order.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return summary;
  }

  /** One step for a paid or provisioning rental order. */
  async advance(orderId: string): Promise<RentalProvisionOutcome> {
    const rental = await this.prisma.rentalSubscription.findUnique({ where: { orderId } });
    if (!rental) return 'skipped';
    if (rental.status === 'ACTIVE' || rental.status === 'RELEASED' || rental.status === 'CANCELLED') {
      return 'skipped';
    }
    if (rental.status === 'PROVISIONING' && rental.providerOrderId) {
      return this.pollProvisioning(rental.id);
    }
    return this.provisionPaidOrder(orderId);
  }

  /**
   * KYC gate + leased claim + provider order. The claim is a conditional update
   * on `provisioningStartedAt`, so two workers never buy two numbers.
   */
  async provisionPaidOrder(orderId: string): Promise<RentalProvisionOutcome> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        rental: {
          include: { assignment: { include: { phoneNumber: { include: { providerNumber: true } } } } },
        },
      },
    });
    if (!order || order.kind !== 'RENTAL' || !order.rental) return 'skipped';
    if (order.status !== 'PAID' && order.status !== 'PROVISIONING') return 'skipped';

    const rental = order.rental;
    if (rental.providerOrderId) return this.pollProvisioning(rental.id);
    if (rental.status !== 'PENDING_PAYMENT' && rental.status !== 'PENDING_DOCUMENTATION' && rental.status !== 'PROVISIONING') {
      return 'skipped';
    }

    const phoneNumber = rental.assignment.phoneNumber;
    const providerNumber = phoneNumber.providerNumber;
    if (!(await this.kyc.isSatisfied(order.customerId, providerNumber.id))) {
      await this.markDocumentation(order, rental);
      return 'kyc_required';
    }

    const now = this.clock();
    const leaseCutoff = new Date(now.getTime() - PROVISION_LEASE_MS);
    const claim = await this.prisma.rentalSubscription.updateMany({
      where: {
        id: rental.id,
        status: { in: ['PENDING_PAYMENT', 'PENDING_DOCUMENTATION', 'PROVISIONING'] },
        providerOrderId: null,
        OR: [
          { provisioningStartedAt: null },
          { provisioningStartedAt: { lt: leaseCutoff } },
        ],
      },
      data: {
        status: 'PROVISIONING',
        provisioningStartedAt: now,
        lastPolledAt: now,
        nextPollAt: new Date(now.getTime() + PROVISION_LEASE_MS),
        failureCode: null,
      },
    });
    if (claim.count !== 1) return 'skipped';

    await this.markOrderProvisioning(order);

    let result: RentalProvisionResult;
    try {
      result = await this.provider.provisionNumber({
        providerNumberId: providerNumber.providerNumberId,
        providerSkuId: providerNumber.providerSkuId ?? undefined,
        phoneE164: providerNumber.phoneE164,
        customerReference: order.orderNumber,
        termMonths: rental.termMonths,
      });
    } catch (error: unknown) {
      return this.handleProvisioningError(rental, error, now);
    }

    if (result.status === 'ACTIVE' && result.providerDidId) {
      return (await this.activate(rental, result, now)) ? 'activated' : 'skipped';
    }

    await this.storeProviderOrder(rental, result, now);
    return 'pending';
  }

  /** Poll a provider order and activate it once the provider reports completion. */
  async pollProvisioning(rentalId: string): Promise<RentalProvisionOutcome> {
    const rental = await this.prisma.rentalSubscription.findUnique({
      where: { id: rentalId },
      include: { order: true, assignment: { include: { phoneNumber: { include: { providerNumber: true } } } } },
    });
    if (!rental || rental.status !== 'PROVISIONING' || !rental.providerOrderId) return 'skipped';

    const now = this.clock();
    if (rental.nextPollAt && rental.nextPollAt.getTime() > now.getTime()) return 'skipped';

    const claim = await this.prisma.rentalSubscription.updateMany({
      where: { id: rental.id, status: 'PROVISIONING', providerOrderId: rental.providerOrderId, nextPollAt: rental.nextPollAt },
      data: { lastPolledAt: now, nextPollAt: new Date(now.getTime() + POLL_LEASE_MS) },
    });
    if (claim.count !== 1) return 'skipped';

    const startedAt = rental.provisioningStartedAt ?? rental.updatedAt;
    if (now.getTime() - startedAt.getTime() > PROVISION_TIMEOUT_MS) {
      await this.failProvisioning(rental, 'TIMEOUT');
      return 'failed';
    }

    let result: RentalProvisionStatusResult;
    try {
      result = await this.provider.getProvisionStatus({
        providerOrderId: rental.providerOrderId,
        phoneE164: rental.assignment.phoneNumber.phoneE164,
      });
    } catch (error: unknown) {
      return this.schedulePollRetry(rental, now, error);
    }

    if (result.status === 'ACTIVE' && result.providerDidId) {
      return (await this.activate(rental, result, now)) ? 'activated' : 'skipped';
    }
    if (result.status === 'FAILED') {
      await this.failProvisioning(rental, result.failureCode ?? 'PROVISIONING_FAILED');
      return 'failed';
    }
    return this.schedulePollRetry(rental, now, null);
  }

  /** Admin retry: reset a failed (or stuck) rental, then run one step. */
  async retry(orderId: string): Promise<{ outcome: RentalProvisionOutcome }> {
    const rental = await this.prisma.rentalSubscription.findUnique({ where: { orderId }, include: { order: true } });
    if (!rental || !rental.order || rental.order.kind !== 'RENTAL') throw new NotFoundException('Location introuvable.');
    if (['REFUNDED', 'CANCELLED', 'EXPIRED'].includes(rental.order.status)) {
      throw new ConflictException('Cette commande ne peut plus être relancée.');
    }

    const reset = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.rentalSubscription.updateMany({
        where: { id: rental.id, status: { in: ['FAILED', 'PENDING_DOCUMENTATION', 'PROVISIONING'] } },
        data: { status: 'PROVISIONING', provisioningStartedAt: null, nextPollAt: null, pollAttempts: 0, failureCode: null },
      });
      if (changed.count !== 1) return false;
      if (rental.order?.status === 'FAILED') {
        await tx.order.update({ where: { id: rental.order.id }, data: { status: 'PROVISIONING' } });
        await tx.orderEvent.create({
          data: {
            orderId: rental.order.id,
            fromStatus: 'FAILED',
            toStatus: 'PROVISIONING',
            detail: { reason: 'ADMIN_RETRY' } as Prisma.InputJsonObject,
          },
        });
      }
      return true;
    });
    if (!reset) return { outcome: 'skipped' };
    return { outcome: await this.advance(orderId) };
  }

  private async markDocumentation(order: RentalOrder, rental: RentalDetails): Promise<void> {
    if (rental.status === 'PENDING_DOCUMENTATION') return;
    const now = this.clock();
    const changed = await this.prisma.rentalSubscription.updateMany({
      where: { id: rental.id, status: 'PENDING_PAYMENT' },
      data: { status: 'PENDING_DOCUMENTATION' },
    });
    if (changed.count !== 1) return;

    await this.prisma.numberAssignment.updateMany({
      where: { id: rental.assignmentId, status: { in: ['RESERVED', 'PENDING_PAYMENT'] } },
      data: { status: 'PENDING_DOCUMENTATION' },
    });
    await this.prisma.phoneNumber.updateMany({
      where: { id: rental.assignment.phoneNumberId, status: { in: ['RESERVED', 'PENDING_PAYMENT'] } },
      data: { status: 'PENDING_DOCUMENTATION' },
    });
    await emitNotification(this.notifications, this.prisma, {
      customerId: order.customerId,
      kind: 'RENTAL_DOCUMENTS_REQUIRED',
      title: 'Vérification requise',
      body: `La commande ${order.orderNumber} sera activée après validation de vos documents.`,
      email: {
        template: 'documents-required',
        data: {
          orderNumber: order.orderNumber,
          phoneE164: rental.assignment.phoneNumber.phoneE164,
        },
      },
    });
    await this.prisma.auditLog.create({
      data: {
        customerId: order.customerId,
        actorId: null,
        action: 'ORDER_RENTAL_DOCUMENTS_REQUIRED',
        targetType: 'ORDER',
        targetId: order.id,
        metadata: { providerNumberId: rental.assignment.phoneNumber.providerNumberId, at: now.toISOString() } as Prisma.InputJsonObject,
      },
    });
  }

  private async markOrderProvisioning(order: RentalOrder): Promise<void> {
    const now = this.clock();
    const changed = await this.prisma.order.updateMany({
      where: { id: order.id, status: 'PAID' },
      data: { status: 'PROVISIONING' },
    });
    if (changed.count !== 1) return;
    await this.prisma.orderEvent.create({
      data: {
        orderId: order.id,
        fromStatus: 'PAID',
        toStatus: 'PROVISIONING',
        detail: { reason: 'RENTAL_PROVISIONING_STARTED' } as Prisma.InputJsonObject,
      },
    });
    await emitNotification(this.notifications, this.prisma, {
      customerId: order.customerId,
      kind: 'ORDER_PROVISIONING',
      title: 'Activation en cours',
      body: `L'activation de la commande ${order.orderNumber} est en cours.`,
      email: {
        template: 'provisioning-started',
        data: {
          orderNumber: order.orderNumber,
          phoneE164: order.rental?.assignment.phoneNumber.phoneE164,
        },
      },
    });
    await this.prisma.auditLog.create({
      data: {
        customerId: order.customerId,
        actorId: null,
        action: 'ORDER_RENTAL_PROVISIONING_STARTED',
        targetType: 'ORDER',
        targetId: order.id,
        metadata: { at: now.toISOString() } as Prisma.InputJsonObject,
      },
    });
  }

  private async storeProviderOrder(
    rental: RentalDetails,
    result: RentalProvisionResult,
    now: Date,
  ): Promise<void> {
    await this.prisma.rentalSubscription.updateMany({
      where: { id: rental.id, status: 'PROVISIONING' },
      data: {
        providerOrderId: result.providerOrderId,
        lastPolledAt: now,
        nextPollAt: new Date(now.getTime() + backoffMs(rental.pollAttempts + 1)),
      },
    });
    await this.prisma.orderEvent.create({
      data: {
        orderId: rental.orderId!,
        toStatus: 'PROVISIONING',
        detail: { reason: 'RENTAL_PROVIDER_PENDING', providerOrderId: result.providerOrderId } as Prisma.InputJsonObject,
      },
    });
  }

  private async schedulePollRetry(
    rental: RentalDetails,
    now: Date,
    error: unknown,
  ): Promise<RentalProvisionOutcome> {
    const attempt = rental.pollAttempts + 1;
    const code = error ? providerErrorCode(error) : 'PENDING';
    if (attempt >= MAX_PROVISION_ATTEMPTS) {
      await this.failProvisioning(rental, error ? code : 'TIMEOUT');
      return 'failed';
    }
    await this.prisma.rentalSubscription.updateMany({
      where: { id: rental.id, status: 'PROVISIONING', providerOrderId: rental.providerOrderId },
      data: { pollAttempts: attempt, lastPolledAt: now, nextPollAt: new Date(now.getTime() + backoffMs(attempt)), failureCode: error ? code : null },
    });
    if (error) {
      this.logger.warn({ message: 'rental.poll.retry', orderId: rental.orderId, attempt, code });
    }
    return 'pending';
  }

  private async handleProvisioningError(
    rental: RentalDetails,
    error: unknown,
    now: Date,
  ): Promise<RentalProvisionOutcome> {
    const code = providerErrorCode(error);
    const attempt = rental.pollAttempts + 1;
    if (TERMINAL_PROVISION_CODES.has(code) || attempt >= MAX_PROVISION_ATTEMPTS) {
      await this.failProvisioning(rental, code);
      return 'failed';
    }
    await this.prisma.rentalSubscription.updateMany({
      where: { id: rental.id, status: 'PROVISIONING', providerOrderId: null },
      data: {
        provisioningStartedAt: null,
        lastPolledAt: now,
        nextPollAt: new Date(now.getTime() + backoffMs(attempt)),
        pollAttempts: attempt,
        failureCode: code,
      },
    });
    this.logger.warn({ message: 'rental.provision.retry', orderId: rental.orderId, attempt, code });
    return 'retry';
  }

  private async failProvisioning(rental: RentalDetails, code: string): Promise<void> {
    const closed = await this.prisma.rentalSubscription.updateMany({
      where: { id: rental.id, status: 'PROVISIONING' },
      data: { status: 'FAILED', failureCode: code, provisioningStartedAt: null, nextPollAt: null },
    });
    if (closed.count !== 1) return;

    const orderId = rental.orderId;
    if (!orderId) return;
    const changed = await this.prisma.order.updateMany({
      where: { id: orderId, status: { in: ['PAID', 'PROVISIONING'] } },
      data: { status: 'FAILED' },
    });
    if (changed.count !== 1) return;

    const order = await this.prisma.order.findUnique({ where: { id: orderId }, select: { orderNumber: true } });

    await this.prisma.orderEvent.create({
      data: {
        orderId,
        toStatus: 'FAILED',
        detail: { reason: 'RENTAL_PROVISIONING_FAILED', code } as Prisma.InputJsonObject,
      },
    });
    await emitNotification(this.notifications, this.prisma, {
      customerId: rental.customerId,
      kind: 'ORDER_FAILED',
      title: 'Activation interrompue',
      body: `L'activation de la commande ${order?.orderNumber ?? orderId} n'a pas abouti. Notre équipe peut la relancer.`,
      email: {
        template: 'provisioning-failed',
        data: {
          orderNumber: order?.orderNumber ?? orderId,
          reason: code,
        },
      },
    });
    await this.prisma.auditLog.create({
      data: {
        customerId: rental.customerId,
        actorId: null,
        action: 'ORDER_RENTAL_PROVISIONING_FAILED',
        targetType: 'ORDER',
        targetId: orderId,
        metadata: { code } as Prisma.InputJsonObject,
      },
    });
    // The local number hold is intentionally kept: an admin retry reuses it.
  }

  /** Atomic activation. Returns false when another worker already activated. */
  private async activate(
    rental: RentalDetails,
    result: RentalProvisionResult | RentalProvisionStatusResult,
    now: Date,
  ): Promise<boolean> {
    if (!rental.orderId || !result.providerDidId) return false;
    const orderId = rental.orderId;
    const periodStart = result.periodStart ?? now;
    const periodEnd = result.periodEnd ?? addMonths(periodStart, rental.termMonths);

    let issuedInvoiceId: string | null = null;
    const activated = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.rentalSubscription.updateMany({
        where: { id: rental.id, status: 'PROVISIONING' },
        data: {
          status: 'ACTIVE',
          providerOrderId: result.providerOrderId,
          providerDidId: result.providerDidId,
          periodStart,
          periodEnd,
          provisioningStartedAt: null,
          lastPolledAt: now,
          nextPollAt: null,
          failureCode: null,
        },
      });
      if (changed.count !== 1) return false;

      await tx.numberAssignment.updateMany({
        where: { id: rental.assignmentId, status: { in: ['RESERVED', 'PENDING_PAYMENT', 'PENDING_DOCUMENTATION'] } },
        data: { status: 'ACTIVE', assignedAt: now, reservationExpiresAt: null },
      });
      await tx.phoneNumber.updateMany({
        where: { id: rental.assignment.phoneNumberId, status: { not: 'ACTIVE' } },
        data: { status: 'ACTIVE' },
      });

      const orderChanged = await tx.order.updateMany({
        where: { id: orderId, status: { in: ['PAID', 'PROVISIONING'] } },
        data: { status: 'FULFILLED', fulfilledAt: now, providerReference: result.providerOrderId },
      });
      if (orderChanged.count === 1) {
        await tx.orderEvent.create({
          data: {
            orderId,
            toStatus: 'FULFILLED',
            detail: { reason: 'RENTAL_ACTIVATED', providerOrderId: result.providerOrderId } as Prisma.InputJsonObject,
          },
        });
        await emitNotification(this.notifications, tx, {
          customerId: rental.customerId,
          kind: 'RENTAL_ACTIVE',
          title: 'Numéro activé',
          body: `Votre numéro ${rental.assignment.phoneNumber.phoneE164} est actif.`,
          email: {
            template: 'rental-active',
            data: {
              phoneE164: rental.assignment.phoneNumber.phoneE164,
              periodEnd: periodEnd.toLocaleDateString('fr-FR'),
              amount: formatCents(centsFromDb(rental.price)),
              currency: rental.currency,
            },
          },
        });
        await tx.auditLog.create({
          data: {
            customerId: rental.customerId,
            actorId: null,
            action: 'ORDER_RENTAL_ACTIVATED',
            targetType: 'ORDER',
            targetId: orderId,
            metadata: {
              providerOrderId: result.providerOrderId,
              providerDidId: result.providerDidId,
              periodStart: periodStart.toISOString(),
              periodEnd: periodEnd.toISOString(),
            } as Prisma.InputJsonObject,
          },
        });
      }

      const invoice = await this.invoices.issueForOrder(tx, orderId);
      issuedInvoiceId = invoice.id;
      return true;
    });

    if (activated) await this.configureInboundSms(rental, result);
    // Best effort: the activation is committed, the email must never fail it.
    if (issuedInvoiceId) void this.invoices.emailIssuedBestEffort(issuedInvoiceId);
    return activated;
  }

  /** Route inbound SMS to the configured VNumber trunk, without failing activation. */
  private async configureInboundSms(
    rental: RentalDetails,
    result: RentalProvisionResult | RentalProvisionStatusResult,
  ): Promise<void> {
    const trunkId = process.env.DIDWW_SMS_TRUNK_ID?.trim();
    if (!trunkId || !result.providerDidId || !this.provider.configureInboundSms) return;
    const capabilities = rental.assignment.phoneNumber.capabilities;
    const smsIn = typeof capabilities === 'object' && capabilities !== null && !Array.isArray(capabilities)
      && ((capabilities as Record<string, unknown>).sms_in === true || (capabilities as Record<string, unknown>).smsInbound === true);
    if (!smsIn) return;

    try {
      await this.provider.configureInboundSms(result.providerDidId, trunkId);
      await this.prisma.auditLog.create({
        data: {
          customerId: rental.customerId,
          actorId: null,
          action: 'RENTAL_SMS_TRUNK_CONFIGURED',
          targetType: 'ORDER',
          targetId: rental.orderId,
          metadata: { providerDidId: result.providerDidId } as Prisma.InputJsonObject,
        },
      });
    } catch (error: unknown) {
      this.logger.warn({
        message: 'rental.sms_trunk.configure_failed',
        orderId: rental.orderId,
        code: providerErrorCode(error),
      });
    }
  }

}

function backoffMs(attempt: number): number {
  return Math.min(POLL_BASE_MS * 2 ** Math.max(attempt - 1, 0), POLL_MAX_MS);
}

function addMonths(date: Date, months: number): Date {
  const next = new Date(date);
  next.setUTCMonth(next.getUTCMonth() + months);
  return next;
}

function providerErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.trim()) return code.trim().toUpperCase();
  }
  return 'PROVIDER_ERROR';
}

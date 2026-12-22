import { ConflictException, Inject, Injectable, Logger, NotFoundException, Optional, ServiceUnavailableException } from '@nestjs/common';
import type { InstantOrder, Order, Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { INSTANT_NUMBER_PORT } from '../integrations/ports/tokens.js';
import type { InstantNumberPort } from '../integrations/ports/instant-number.port.js';
import { resolveCountryCode } from '../integrations/telephony/country-map.js';
import { centsFromDb, formatCents } from '../wallet/money.js';
import { WalletService } from '../wallet/wallet.service.js';
import { emitNotification, NotificationsService } from '../notifications/notifications.service.js';
import { encryptOtpCode } from './otp.crypto.js';

/** Injectable clock so the worker and its tests stay deterministic. */
export const INSTANT_FULFILLMENT_CLOCK = Symbol('INSTANT_FULFILLMENT_CLOCK');

/** How long a provisioning claim is held before another worker may retry. */
const PROVISION_LEASE_MS = 2 * 60_000;
/** Lease on a poll so two workers never call `get_sms` for the same attempt. */
const POLL_LEASE_MS = 30_000;
const POLL_BASE_MS = 4_000;
const POLL_MAX_MS = 60_000;
const SWEEP_BATCH = 100;

/** Provider codes that cannot succeed by retrying the same purchase. */
const TERMINAL_PROVISION_CODES = new Set(['OUT_OF_STOCK', 'REFUSED', 'INVALID_PARAMETERS']);

export type ProvisionOutcome = 'provisioned' | 'skipped' | 'failed' | 'retry';
export type PollOutcome = 'code_received' | 'pending' | 'failed' | 'skipped' | 'needs_provisioning';
export type ReleaseReason = 'TIMEOUT' | 'CANCELLED' | 'PROVIDER_EXPIRED';
export type ReleaseOutcome = 'code_received' | 'refunded' | 'pending' | 'skipped';

/**
 * Instant fulfillment worker (M5-02).
 *
 * 1. A paid Instant order calls `request_number` exactly once (leased claim).
 * 2. The provider order id and phone number are stored and `NUMBER_ASSIGNED`
 *    is recorded on the order timeline.
 * 3. `get_sms` is polled with bounded exponential backoff until the code arrives
 *    or the order times out.
 * 4. Capture is an atomic conditional update, so two workers racing on the same
 *    provider order produce exactly one `CODE_RECEIVED` / `FULFILLED` transition.
 *
 * Wallet capture happens once in `OrdersService.pay`. A later failure refunds
 * that capture exactly once. A code that arrives during cancellation is kept
 * and is not refunded.
 */
@Injectable()
export class InstantFulfillmentService {
  private readonly logger = new Logger(InstantFulfillmentService.name);
  private readonly clock: () => Date;

  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
    @Inject(INSTANT_NUMBER_PORT) private readonly provider: InstantNumberPort,
    @Optional() @Inject(INSTANT_FULFILLMENT_CLOCK) clock?: () => Date,
    @Optional() private readonly notifications?: NotificationsService,
  ) {
    this.clock = clock ?? (() => new Date());
  }

  /**
   * Customer cancellation. Idempotent once the order is terminal: a second
   * call reports the outcome without calling the provider or the wallet again.
   */
  async cancelOwned(orderId: string): Promise<ReleaseOutcome> {
    const instant = await this.prisma.instantOrder.findUnique({
      where: { orderId },
      include: { order: true },
    });
    if (!instant || instant.order.kind !== 'INSTANT') throw new NotFoundException('Commande introuvable.');
    if (instant.status === 'CODE_RECEIVED' || instant.order.status === 'FULFILLED') return 'code_received';
    if (instant.status === 'EXPIRED' || instant.status === 'CANCELLED' || instant.status === 'FAILED' || instant.order.status === 'REFUNDED') {
      return 'refunded';
    }
    if (instant.order.status !== 'PAID' && instant.order.status !== 'PROVISIONING') {
      throw new ConflictException('Cette commande ne peut plus être annulée.');
    }
    const outcome = await this.settle(instant.id, 'CANCELLED');
    if (outcome === 'pending') {
      throw new ServiceUnavailableException('L’annulation n’a pas abouti chez le fournisseur. Réessayez dans un instant.');
    }
    if (outcome === 'skipped') {
      throw new ConflictException('Une vérification est déjà en cours. Réessayez dans un instant.');
    }
    return outcome;
  }

  /** Called immediately after payment and by the periodic sweep. */
  async advance(orderId: string): Promise<{ provisioned: ProvisionOutcome | 'none'; polled: PollOutcome | 'none' }> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { instantOrder: true },
    });
    if (!order || order.kind !== 'INSTANT' || !order.instantOrder) {
      return { provisioned: 'none', polled: 'none' };
    }
    if (order.status !== 'PAID' && order.status !== 'PROVISIONING') {
      return { provisioned: 'none', polled: 'none' };
    }

    let provisioned: ProvisionOutcome | 'none' = 'none';
    if (!order.instantOrder.providerOrderId) {
      provisioned = await this.provisionPaidOrder(orderId);
    }
    const polled = await this.pollInstantOrder(order.instantOrder.id);
    return { provisioned, polled };
  }

  /** Periodic entry point wired into the jobs scheduler. */
  async sweep(): Promise<{ provisioned: number; polled: number; skipped: number }> {
    const now = this.clock();
    const pending = await this.prisma.instantOrder.findMany({
      where: {
        status: { in: ['PENDING', 'NUMBER_ASSIGNED'] },
        order: { kind: 'INSTANT', status: { in: ['PAID', 'PROVISIONING'] } },
        OR: [{ nextPollAt: null }, { nextPollAt: { lte: now } }],
      },
      select: { id: true, orderId: true, providerOrderId: true, timeoutAt: true },
      orderBy: { nextPollAt: 'asc' },
      take: SWEEP_BATCH,
    });

    let provisioned = 0;
    let polled = 0;
    let skipped = 0;
    for (const candidate of pending) {
      const outcome = candidate.providerOrderId
        ? await this.pollInstantOrder(candidate.id)
        : await this.provisionPaidOrder(candidate.orderId);
      if (outcome === 'provisioned') provisioned += 1;
      else if (outcome === 'code_received' || outcome === 'pending' || outcome === 'failed') polled += 1;
      else skipped += 1;
    }
    return { provisioned, polled, skipped };
  }

  /**
   * Create the provider order once and store its reference. The conditional
   * `provisioningStartedAt` claim prevents two workers from buying two numbers
   * for the same VNumber order.
   */
  async provisionPaidOrder(orderId: string): Promise<ProvisionOutcome> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: { instantOrder: true },
    });
    if (!order || order.kind !== 'INSTANT' || !order.instantOrder) return 'skipped';
    if (order.status !== 'PAID' && order.status !== 'PROVISIONING') return 'skipped';

    const instant = order.instantOrder;
    if (instant.status !== 'PENDING' || instant.providerOrderId) return 'skipped';
    const now = this.clock();
    if (now.getTime() >= instant.timeoutAt.getTime()) {
      await this.failProvisioning(order.id, instant.id, 'TIMEOUT');
      return 'failed';
    }

    const claim = await this.prisma.instantOrder.updateMany({
      where: {
        id: instant.id,
        status: 'PENDING',
        providerOrderId: null,
        OR: [
          { provisioningStartedAt: null },
          { provisioningStartedAt: { lt: new Date(now.getTime() - PROVISION_LEASE_MS) } },
        ],
      },
      data: { provisioningStartedAt: now },
    });
    if (claim.count !== 1) return 'skipped';

    // Mark the order as provisioning before the network call so the timeline is
    // truthful even if this process dies mid-call.
    const moved = await this.prisma.order.updateMany({
      where: { id: order!.id, status: 'PAID' },
      data: { status: 'PROVISIONING' },
    });
    if (moved.count === 1) {
      await this.prisma.orderEvent.create({
        data: {
          orderId: order!.id,
          fromStatus: 'PAID',
          toStatus: 'PROVISIONING',
          detail: { reason: 'INSTANT_PROVISIONING_STARTED' },
        },
      });
    }

    const countryCode = instant.countryCode ?? resolveCountryCode(instant.countryName);
    if (!countryCode) {
      await this.failProvisioning(order!.id, instant.id, 'INVALID_COUNTRY');
      return 'failed';
    }

    try {
      const number = await this.provider.requestNumber({
        countryCode,
        countryName: instant.countryName,
        appName: instant.appName,
      });
      const stored = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.instantOrder.updateMany({
          where: { id: instant.id, providerOrderId: null },
          data: {
            providerOrderId: number.providerOrderId,
            phoneE164: number.phoneE164,
            status: 'NUMBER_ASSIGNED',
            provisioningStartedAt: null,
            nextPollAt: now,
          },
        });
        if (updated.count !== 1) return false;

        await tx.order.update({
          where: { id: order!.id },
          data: { providerReference: number.providerOrderId },
        });
        await tx.orderEvent.create({
          data: {
            orderId: order!.id,
            toStatus: 'PROVISIONING',
            detail: {
              reason: 'NUMBER_ASSIGNED',
              providerOrderId: number.providerOrderId,
              phoneE164: number.phoneE164,
            } as Prisma.InputJsonObject,
          },
        });
        await tx.auditLog.create({
          data: {
            customerId: order!.customerId,
            actorId: null,
            action: 'ORDER_NUMBER_ASSIGNED',
            targetType: 'ORDER',
            targetId: order!.id,
            metadata: {
              providerOrderId: number.providerOrderId,
              phoneE164: number.phoneE164,
            } as Prisma.InputJsonObject,
          },
        });
        await emitNotification(this.notifications, tx, {
          customerId: order!.customerId,
          kind: 'ORDER_NUMBER_ASSIGNED',
          title: 'Numéro attribué',
          body: `Le numéro ${number.phoneE164} est prêt pour la commande ${order!.orderNumber}.`,
          email: {
            template: 'number-assigned',
            data: { orderNumber: order!.orderNumber, phoneE164: number.phoneE164 },
          },
        });
        return true;
      });
      if (!stored) {
        // Another worker stored a number first. The loser must not duplicate events.
        return 'skipped';
      }
      return 'provisioned';
    } catch (error: unknown) {
      const code = providerErrorCode(error);
      if (TERMINAL_PROVISION_CODES.has(code)) {
        await this.failProvisioning(order!.id, instant.id, code);
        return 'failed';
      }
      const attempt = instant.pollAttempts + 1;
      await this.prisma.instantOrder.update({
        where: { id: instant.id },
        data: {
          pollAttempts: attempt,
          provisioningStartedAt: null,
          nextPollAt: new Date(now.getTime() + backoffMs(attempt)),
        },
      });
      this.logger.warn({ message: 'instant.provision.retry', orderId: order!.id, code });
      return 'retry';
    }
  }

  /**
   * Poll one provider order. The status flip is conditional on the row still
   * being open, which makes capture exactly-once across concurrent workers.
   */
  async pollInstantOrder(instantOrderId: string): Promise<PollOutcome> {
    const instant = await this.prisma.instantOrder.findUnique({
      where: { id: instantOrderId },
      include: { order: true },
    });
    if (!instant) return 'skipped';
    if (instant.status !== 'PENDING' && instant.status !== 'NUMBER_ASSIGNED') return 'skipped';
    if (!instant.providerOrderId) return 'needs_provisioning';
    if (instant.order.status !== 'PAID' && instant.order.status !== 'PROVISIONING') return 'skipped';

    const now = this.clock();
    if (now.getTime() >= instant.timeoutAt.getTime()) {
      const settled = await this.settle(instant.id, 'TIMEOUT');
      if (settled === 'code_received') return 'code_received';
      if (settled === 'refunded') return 'failed';
      return settled === 'skipped' ? 'skipped' : 'pending';
    }
    if (instant.nextPollAt && instant.nextPollAt.getTime() > now.getTime()) return 'skipped';

    // Claim this poll attempt so two workers do not call get_sms together.
    const claim = await this.prisma.instantOrder.updateMany({
      where: {
        id: instant.id,
        status: { in: ['PENDING', 'NUMBER_ASSIGNED'] },
        providerOrderId: { not: null },
        OR: [{ nextPollAt: null }, { nextPollAt: { lte: now } }],
      },
      data: {
        lastPolledAt: now,
        nextPollAt: new Date(now.getTime() + POLL_LEASE_MS),
      },
    });
    if (claim.count !== 1) return 'skipped';

    let sms;
    try {
      sms = await this.provider.getSms(instant.providerOrderId, {
        countryCode: instant.countryCode ?? undefined,
        countryName: instant.countryName,
        appName: instant.appName,
        number: instant.phoneE164 ?? undefined,
      });
    } catch (error: unknown) {
      const attempt = instant.pollAttempts + 1;
      await this.prisma.instantOrder.update({
        where: { id: instant.id },
        data: {
          pollAttempts: attempt,
          nextPollAt: new Date(now.getTime() + backoffMs(attempt)),
        },
      });
      this.logger.warn({
        message: 'instant.poll.retry',
        orderId: instant.orderId,
        code: providerErrorCode(error),
      });
      return 'pending';
    }

    if (sms.status === 'RECEIVED' && sms.code) {
      return this.captureCode(instant, sms.code, sms.receivedAt ?? now);
    }
    if (sms.status === 'EXPIRED') {
      const settled = await this.settle(instant.id, 'PROVIDER_EXPIRED', { alreadyClaimed: true });
      if (settled === 'code_received') return 'code_received';
      if (settled === 'refunded') return 'failed';
      return settled === 'skipped' ? 'skipped' : 'pending';
    }

    const attempt = instant.pollAttempts + 1;
    const next = new Date(now.getTime() + backoffMs(attempt));
    await this.prisma.instantOrder.update({
      where: { id: instant.id },
      data: { pollAttempts: attempt, nextPollAt: next },
    });
    return 'pending';
  }

  private async captureCode(instant: InstantOrder & { order: Order }, code: string, receivedAt: Date): Promise<PollOutcome> {
    let ciphertext: string;
    try {
      ciphertext = encryptOtpCode(code);
    } catch (error: unknown) {
      // Never store a plaintext code. Retry while the provider still returns it.
      const attempt = instant.pollAttempts + 1;
      await this.prisma.instantOrder.update({
        where: { id: instant.id },
        data: {
          pollAttempts: attempt,
          nextPollAt: new Date(this.clock().getTime() + backoffMs(attempt)),
        },
      });
      this.logger.error({
        message: 'instant.capture.encryption_unavailable',
        orderId: instant.orderId,
        error: error instanceof Error ? error.message : String(error),
      });
      return 'pending';
    }

    const captured = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.instantOrder.updateMany({
        where: {
          id: instant.id,
          status: { in: ['PENDING', 'NUMBER_ASSIGNED'] },
          codeCiphertext: null,
        },
        data: {
          status: 'CODE_RECEIVED',
          codeCiphertext: ciphertext,
          codeReceivedAt: receivedAt,
          nextPollAt: null,
          failureCode: null,
        },
      });
      if (updated.count !== 1) return false;

      const fulfilled = await tx.order.updateMany({
        where: { id: instant.orderId, status: { in: ['PAID', 'PROVISIONING'] } },
        data: { status: 'FULFILLED', fulfilledAt: receivedAt },
      });
      if (fulfilled.count === 1) {
        await tx.orderEvent.create({
          data: {
            orderId: instant.orderId,
            toStatus: 'FULFILLED',
            detail: { reason: 'CODE_RECEIVED' },
          },
        });
        await emitNotification(this.notifications, tx, {
          customerId: instant.customerId,
          kind: 'ORDER_FULFILLED',
          title: 'Code reçu',
          body: `Votre commande ${instant.order.orderNumber} a reçu un code.`,
          email: {
            template: 'code-ready',
            data: {
              orderNumber: instant.order.orderNumber,
              phoneE164: instant.phoneE164 ?? undefined,
            },
          },
        });
        await tx.auditLog.create({
          data: {
            customerId: instant.customerId,
            actorId: null,
            action: 'ORDER_CODE_RECEIVED',
            targetType: 'ORDER',
            targetId: instant.orderId,
            metadata: { providerOrderId: instant.providerOrderId } as Prisma.InputJsonObject,
          },
        });
      }
      return true;
    });

    return captured ? 'code_received' : 'skipped';
  }

  /**
   * Ask the provider to release the number. A code returned by that call is
   * captured and charged. Otherwise the wallet capture is refunded once.
   */
  private async settle(
    instantOrderId: string,
    reason: ReleaseReason,
    options: { alreadyClaimed?: boolean } = {},
  ): Promise<ReleaseOutcome> {
    const instant = await this.prisma.instantOrder.findUnique({
      where: { id: instantOrderId },
      include: { order: true },
    });
    if (!instant) return 'skipped';
    if (instant.status === 'CODE_RECEIVED') return 'code_received';
    if (instant.status !== 'PENDING' && instant.status !== 'NUMBER_ASSIGNED') return 'refunded';

    const now = this.clock();
    if (!options.alreadyClaimed) {
      const claim = await this.prisma.instantOrder.updateMany({
        where: {
          id: instant.id,
          status: { in: ['PENDING', 'NUMBER_ASSIGNED'] },
          nextPollAt: instant.nextPollAt,
        },
        data: {
          lastPolledAt: now,
          nextPollAt: new Date(now.getTime() + POLL_LEASE_MS),
        },
      });
      if (claim.count !== 1) return 'skipped';
    }

    if (instant.providerOrderId) {
      try {
        const result = await this.provider.cancelNumber(instant.providerOrderId);
        if (result.code) {
          const captured = await this.captureCode(instant, result.code, result.receivedAt ?? now);
          return captured === 'code_received' ? 'code_received' : 'skipped';
        }
        if (!result.cancelled) {
          await this.scheduleRetry(instant, now);
          return 'pending';
        }
      } catch (error: unknown) {
        this.logger.warn({
          message: 'instant.cancel.retry',
          orderId: instant.orderId,
          code: providerErrorCode(error),
        });
        await this.scheduleRetry(instant, now);
        return 'pending';
      }
    }

    const instantStatus = reason === 'CANCELLED' ? 'CANCELLED' : reason === 'TIMEOUT' ? 'EXPIRED' : 'EXPIRED';
    await this.refundAndClose(instant, instantStatus, reason);
    return 'refunded';
  }

  private async scheduleRetry(instant: InstantOrder, now: Date): Promise<void> {
    const attempt = instant.pollAttempts + 1;
    await this.prisma.instantOrder.updateMany({
      where: { id: instant.id, status: { in: ['PENDING', 'NUMBER_ASSIGNED'] } },
      data: {
        pollAttempts: attempt,
        nextPollAt: new Date(now.getTime() + backoffMs(attempt)),
      },
    });
  }

  private async failProvisioning(orderId: string, instantOrderId: string, code: string): Promise<void> {
    const instant = await this.prisma.instantOrder.findUnique({
      where: { id: instantOrderId },
      include: { order: true },
    });
    if (!instant || instant.orderId !== orderId) return;
    if (instant.providerOrderId) {
      await this.settle(instant.id, code === 'TIMEOUT' ? 'TIMEOUT' : 'PROVIDER_EXPIRED');
      return;
    }
    await this.refundAndClose(instant, 'FAILED', code);
  }

  private async refundAndClose(
    instant: InstantOrder & { order: Order },
    instantStatus: 'EXPIRED' | 'CANCELLED' | 'FAILED',
    code: string,
  ): Promise<void> {
    const order = instant.order;
    const closed = await this.prisma.instantOrder.updateMany({
      where: { id: instant.id, status: { in: ['PENDING', 'NUMBER_ASSIGNED'] } },
      data: {
        status: instantStatus,
        failureCode: code,
        provisioningStartedAt: null,
        nextPollAt: null,
      },
    });
    if (closed.count !== 1) {
      const fresh = await this.prisma.instantOrder.findUnique({ where: { id: instant.id }, include: { order: true } });
      if (!fresh || fresh.status === 'CODE_RECEIVED' || fresh.order.status === 'FULFILLED') return;
    }

    await this.wallet.refund({
      customerId: order.customerId,
      currency: order.currency,
      amount: formatCents(centsFromDb(order.total)),
      idempotencyKey: `instant-refund:${order.id}`,
      referenceType: 'ORDER',
      referenceId: order.id,
    });

    const failed = await this.prisma.order.updateMany({
      where: { id: order.id, status: { in: ['PAID', 'PROVISIONING'] } },
      data: { status: 'FAILED' },
    });
    if (failed.count === 1) {
      await this.prisma.orderEvent.create({
        data: {
          orderId: order.id,
          toStatus: 'FAILED',
          detail: { reason: code } as Prisma.InputJsonObject,
        },
      });
    }

    const refunded = await this.prisma.order.updateMany({
      where: { id: order.id, status: 'FAILED' },
      data: { status: 'REFUNDED' },
    });
    if (refunded.count !== 1) return;

    await this.prisma.orderEvent.create({
      data: {
        orderId: order.id,
        fromStatus: 'FAILED',
        toStatus: 'REFUNDED',
        detail: { reason: 'NO_CODE_REFUNDED' } as Prisma.InputJsonObject,
      },
    });
    await emitNotification(this.notifications, this.prisma, {
      customerId: order.customerId,
      kind: 'ORDER_REFUNDED',
      title: 'Aucun code, montant recrédité',
      body: `Aucun code n'est arrivé pour la commande ${order.orderNumber}. Le montant a été recrédité sur votre portefeuille.`,
      email: {
        template: 'no-code-refund',
        data: {
          orderNumber: order.orderNumber,
          amount: formatCents(centsFromDb(order.total)),
          currency: order.currency,
        },
      },
    });
    await this.prisma.auditLog.create({
      data: {
        customerId: order.customerId,
        actorId: null,
        action: 'ORDER_REFUNDED',
        targetType: 'ORDER',
        targetId: order.id,
        metadata: { code } as Prisma.InputJsonObject,
      },
    });
  }

}

/** Bounded exponential backoff: 4s, 8s, 16s, 32s, 60s… */
function backoffMs(attempt: number): number {
  return Math.min(POLL_BASE_MS * 2 ** Math.min(Math.max(attempt - 1, 0), 6), POLL_MAX_MS);
}

function providerErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.trim()) return code.trim().toUpperCase();
  }
  return 'PROVIDER_ERROR';
}

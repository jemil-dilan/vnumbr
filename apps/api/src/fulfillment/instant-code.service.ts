import { HttpException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { AuthContext } from '../auth/auth.types.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { requireTenant } from '../common/tenant.js';
import { normalizeUuid } from '../wallet/money.js';
import { decryptOtpCode } from './otp.crypto.js';

/** A received code is retrievable for 72 hours, then masked and purged. */
export const CODE_RETENTION_MS = 72 * 60 * 60_000;
/**
 * Per-order reveal ceiling. The audit log is the counter so the limit survives
 * a process restart and works across workers; the in-memory HTTP guard on the
 * route stays as a first line of defence.
 */
export const CODE_REVEAL_LIMIT = 10;
export const CODE_REVEAL_WINDOW_MS = 10 * 60_000;

export type InstantCodeState = 'pending' | 'available' | 'expired' | 'unavailable';
export type InstantLivePhase = 'waiting_number' | 'waiting_code' | 'code_ready' | 'code_expired' | 'refunded' | 'failed';

export interface InstantCodeStatus {
  state: InstantCodeState;
  phase: InstantLivePhase;
  orderStatus: string;
  instantStatus: string | null;
  phoneE164: string | null;
  appName: string | null;
  countryName: string | null;
  countryCode: string | null;
  timeoutAt: string | null;
  failureCode: string | null;
  codeReceivedAt: string | null;
  codeExpiresAt: string | null;
}

type OwnedInstantOrder = Prisma.OrderGetPayload<{ include: { instantOrder: true } }>;

/**
 * Owner-only retrieval of a received OTP (M5-03).
 *
 * The code is decrypted only for the authenticated owner of the order. The
 * plaintext never reaches the database, an audit row, a log line or another
 * customer: every read is audited with the order reference only.
 */
@Injectable()
export class InstantCodeService {
  constructor(private readonly prisma: PrismaService) {}

  async status(auth: AuthContext, orderIdInput: unknown): Promise<InstantCodeStatus> {
    const tenant = requireTenant(auth);
    const order = await this.loadOwned(orderIdInput, tenant.customerId);
    return this.describe(order);
  }

  async reveal(auth: AuthContext, orderIdInput: unknown): Promise<{
    code: string;
    receivedAt: string;
    expiresAt: string;
    phoneE164: string | null;
  }> {
    const tenant = requireTenant(auth);
    const order = await this.loadOwned(orderIdInput, tenant.customerId);
    const state = this.describe(order);

    if (state.state === 'pending') {
      throw new HttpException("Le code n'est pas encore arrivé.", HttpStatus.CONFLICT);
    }
    if (state.state === 'unavailable') {
      throw new HttpException('Aucun code ne sera reçu pour cette commande.', HttpStatus.GONE);
    }
    if (state.state === 'expired' || !order.instantOrder?.codeCiphertext || !state.codeExpiresAt) {
      throw new HttpException('Le code a expiré et a été supprimé.', HttpStatus.GONE);
    }

    const recentReveals = await this.prisma.auditLog.count({
      where: {
        customerId: tenant.customerId,
        action: 'ORDER_CODE_REVEALED',
        targetType: 'ORDER',
        targetId: order.id,
        createdAt: { gt: new Date(Date.now() - CODE_REVEAL_WINDOW_MS) },
      },
    });
    if (recentReveals >= CODE_REVEAL_LIMIT) {
      throw new HttpException(
        'Trop d’affichages du code. Patientez quelques minutes avant de réessayer.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const code = decryptOtpCode(order.instantOrder.codeCiphertext);

    await this.prisma.auditLog.create({
      data: {
        customerId: tenant.customerId,
        actorId: auth.userId,
        action: 'ORDER_CODE_REVEALED',
        targetType: 'ORDER',
        targetId: order.id,
        metadata: { orderNumber: order.orderNumber } as Prisma.InputJsonObject,
      },
    });

    return {
      code,
      receivedAt: state.codeReceivedAt!,
      expiresAt: state.codeExpiresAt,
      phoneE164: order.instantOrder.phoneE164,
    };
  }

  /** Jobs entry point: remove expired plaintext-equivalent ciphertext. */
  async purgeExpiredCodes(now = new Date()): Promise<{ candidates: number; purged: number; at: string }> {
    const cutoff = new Date(now.getTime() - CODE_RETENTION_MS);
    const candidates = await this.prisma.instantOrder.findMany({
      where: {
        status: 'CODE_RECEIVED',
        codeCiphertext: { not: null },
        codeReceivedAt: { lte: cutoff },
      },
      select: { id: true, orderId: true, customerId: true },
      take: 200,
      orderBy: { codeReceivedAt: 'asc' },
    });

    let purged = 0;
    for (const candidate of candidates) {
      const updated = await this.prisma.instantOrder.updateMany({
        where: { id: candidate.id, codeCiphertext: { not: null } },
        data: { codeCiphertext: null },
      });
      if (updated.count !== 1) continue;
      purged += 1;
      await this.prisma.auditLog.create({
        data: {
          customerId: candidate.customerId,
          actorId: null,
          action: 'ORDER_CODE_PURGED',
          targetType: 'ORDER',
          targetId: candidate.orderId,
          metadata: { retentionHours: 72 } as Prisma.InputJsonObject,
        },
      });
    }

    return { candidates: candidates.length, purged, at: now.toISOString() };
  }

  private async loadOwned(orderIdInput: unknown, customerId: string) {
    const orderId = normalizeUuid(orderIdInput, 'orderId');
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, customerId, kind: 'INSTANT' },
      include: { instantOrder: true },
    });
    // Another tenant's order is indistinguishable from a missing order.
    if (!order || !order.instantOrder) throw new NotFoundException('Commande introuvable.');
    return order;
  }

  private describe(order: OwnedInstantOrder): InstantCodeStatus {
    const instant = order.instantOrder!;
    const base = {
      orderStatus: order.status,
      instantStatus: instant.status,
      phoneE164: instant.phoneE164,
      appName: instant.appName,
      countryName: instant.countryName,
      countryCode: instant.countryCode,
      timeoutAt: instant.timeoutAt?.toISOString() ?? null,
      failureCode: instant.failureCode,
    };
    if (instant.status !== 'CODE_RECEIVED' || !instant.codeReceivedAt) {
      const state = instant.status === 'PENDING' || instant.status === 'NUMBER_ASSIGNED' ? 'pending' : 'unavailable';
      return {
        ...base,
        state,
        phase: phaseFor(order.status, instant.status, state, instant.phoneE164),
        codeReceivedAt: instant.codeReceivedAt?.toISOString() ?? null,
        codeExpiresAt: null,
      };
    }
    const expiresAt = new Date(instant.codeReceivedAt.getTime() + CODE_RETENTION_MS);
    const expired = !instant.codeCiphertext || expiresAt.getTime() <= Date.now();
    const state = expired ? 'expired' : 'available';
    return {
      ...base,
      state,
      phase: phaseFor(order.status, instant.status, state, instant.phoneE164),
      codeReceivedAt: instant.codeReceivedAt.toISOString(),
      codeExpiresAt: expiresAt.toISOString(),
    };
  }
}

function phaseFor(orderStatus: string, instantStatus: string, state: InstantCodeState, phone: string | null): InstantLivePhase {
  if (state === 'available') return 'code_ready';
  if (state === 'expired') return 'code_expired';
  if (orderStatus === 'REFUNDED' || instantStatus === 'EXPIRED' || instantStatus === 'CANCELLED') return 'refunded';
  if (orderStatus === 'FAILED' || instantStatus === 'FAILED') return 'failed';
  if (phone) return 'waiting_code';
  return 'waiting_number';
}

import { ForbiddenException, HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { config } from '../config/configuration.js';
import type { AuthContext } from '../auth/auth.types.js';

/**
 * D-011 abuse guardrails, enforced on every order creation:
 * - blocklist of high-risk countries and apps (admin-managed);
 * - per-customer order-creation velocity over a rolling window;
 * - daily caps on instant orders and concurrent active rentals;
 * - automatic manual-review flag above a 7-day volume threshold.
 *
 * Guardrail failures are rejections (403/429); the manual-review flag is
 * non-blocking and only records evidence for the admin queue.
 */
@Injectable()
export class GuardrailsService {
  constructor(private readonly prisma: PrismaService) {}

  async assertOrderAllowed(
    customerId: string,
    target: { kind: 'INSTANT' | 'RENTAL'; countryCode: string; appName?: string },
  ): Promise<void> {
    const countryBlocked = await this.prisma.blocklistEntry.findFirst({
      where: { kind: 'COUNTRY', value: target.countryCode.toUpperCase(), enabled: true },
      select: { id: true, reason: true },
    });
    if (countryBlocked) {
      throw new ForbiddenException('Ce pays n’est pas disponible à la vente pour le moment.');
    }

    if (target.appName) {
      const appBlocked = await this.prisma.blocklistEntry.findFirst({
        where: { kind: 'APP', value: target.appName.trim().toUpperCase(), enabled: true },
        select: { id: true, reason: true },
      });
      if (appBlocked) {
        throw new ForbiddenException('Cette application n’est pas disponible à la vente pour le moment.');
      }
    }

    const now = Date.now();
    const windowStart = new Date(now - config.orderVelocityWindowMinutes * 60_000);
    const recentOrders = await this.prisma.order.count({
      where: { customerId, createdAt: { gte: windowStart } },
    });
    if (recentOrders >= config.orderVelocityLimit) {
      throw new HttpException(
        `Trop de commandes créées récemment. Réessayez plus tard (${config.orderVelocityLimit} maximum par ${config.orderVelocityWindowMinutes} minutes).`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    if (target.kind === 'INSTANT') {
      const dayStart = new Date(now);
      dayStart.setUTCHours(0, 0, 0, 0);
      const todayCount = await this.prisma.order.count({
        where: { customerId, kind: 'INSTANT', createdAt: { gte: dayStart } },
      });
      if (todayCount >= config.dailyInstantCap) {
        throw new HttpException(
          `Plafond journalier atteint (${config.dailyInstantCap} commandes instantanées par jour).`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    } else {
      const activeRentals = await this.prisma.rentalSubscription.count({
        where: { customerId, status: 'ACTIVE' },
      });
      if (activeRentals >= config.activeRentalCap) {
        throw new HttpException(
          `Plafond de locations actives atteint (${config.activeRentalCap}). Contactez le support.`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    await this.flagForManualReviewIfNeeded(customerId, target.kind);
  }

  /** Non-blocking: records an OPEN abuse flag once when the 7-day order volume crosses the threshold. */
  private async flagForManualReviewIfNeeded(customerId: string, kind: 'INSTANT' | 'RENTAL'): Promise<void> {
    try {
      const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60_000);
      const weekCount = await this.prisma.order.count({
        where: { customerId, createdAt: { gte: weekAgo } },
      });
      if (weekCount < config.manualReviewVolume) return;

      const existing = await this.prisma.abuseFlag.findFirst({
        where: { customerId, status: 'OPEN' },
        select: { id: true },
      });
      if (existing) return;

      const flag = await this.prisma.abuseFlag.create({
        data: {
          customerId,
          reason: `Volume de commandes élevé : ${weekCount} commandes sur 7 jours (seuil ${config.manualReviewVolume}).`,
          detail: { ordersLast7Days: weekCount, threshold: config.manualReviewVolume, lastKind: kind } as Prisma.InputJsonObject,
        },
      });
      await this.prisma.auditLog.create({
        data: {
          customerId,
          action: 'ABUSE_FLAGGED',
          targetType: 'ABUSE_FLAG',
          targetId: flag.id,
          metadata: { ordersLast7Days: weekCount, threshold: config.manualReviewVolume } as Prisma.InputJsonObject,
        },
      });
    } catch {
      // A monitoring failure must never block a legitimate order.
    }
  }

  // ── Admin surface ──────────────────────────────────────────────────────────

  async adminOverview() {
    const [blocklist, flags] = await Promise.all([
      this.prisma.blocklistEntry.findMany({ orderBy: [{ kind: 'asc' }, { value: 'asc' }] }),
      this.prisma.abuseFlag.findMany({
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: { customer: { select: { id: true, name: true, status: true } } },
      }),
    ]);
    return {
      thresholds: {
        orderVelocityLimit: config.orderVelocityLimit,
        orderVelocityWindowMinutes: config.orderVelocityWindowMinutes,
        dailyInstantCap: config.dailyInstantCap,
        activeRentalCap: config.activeRentalCap,
        manualReviewVolume: config.manualReviewVolume,
      },
      blocklist,
      flags,
    };
  }

  async addBlocklistEntry(
    auth: AuthContext,
    input: { kind: unknown; value: unknown; reason: unknown },
    ipAddress?: string,
  ) {
    const rawKind = typeof input.kind === 'string' ? input.kind.trim().toUpperCase() : '';
    const kind = rawKind === 'COUNTRY' || rawKind === 'APP' ? rawKind : null;
    const value = typeof input.value === 'string' ? input.value.trim().toUpperCase() : '';
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (!kind) throw new HttpException('Le type de blocage doit être COUNTRY ou APP.', HttpStatus.BAD_REQUEST);
    if (kind === 'COUNTRY' && !/^[A-Z]{2}$/.test(value)) {
      throw new HttpException('Le code pays doit contenir deux lettres.', HttpStatus.BAD_REQUEST);
    }
    if (value.length < 2 || value.length > 64) {
      throw new HttpException('La valeur doit contenir entre 2 et 64 caractères.', HttpStatus.BAD_REQUEST);
    }
    if (reason.length < 3) throw new HttpException('Une raison est requise (3 caractères minimum).', HttpStatus.BAD_REQUEST);

    const entry = await this.prisma.blocklistEntry.upsert({
      where: { kind_value: { kind, value } },
      update: { reason, enabled: true },
      create: { kind, value, reason },
    });
    await this.audit(auth, 'BLOCKLIST_ADDED', entry.id, { kind, value }, ipAddress);
    return entry;
  }

  async removeBlocklistEntry(auth: AuthContext, id: string, ipAddress?: string) {
    const entry = await this.prisma.blocklistEntry.findUnique({ where: { id }, select: { id: true, kind: true, value: true } });
    if (!entry) throw new HttpException('Entrée introuvable.', HttpStatus.NOT_FOUND);
    await this.prisma.blocklistEntry.delete({ where: { id } });
    await this.audit(auth, 'BLOCKLIST_REMOVED', entry.id, { kind: entry.kind, value: entry.value }, ipAddress);
    return { removed: true };
  }

  async resolveFlag(auth: AuthContext, id: string, ipAddress?: string) {
    const flag = await this.prisma.abuseFlag.findUnique({ where: { id }, select: { id: true, status: true, customerId: true } });
    if (!flag) throw new HttpException('Signalement introuvable.', HttpStatus.NOT_FOUND);
    if (flag.status === 'REVIEWED') return flag;
    const updated = await this.prisma.abuseFlag.update({
      where: { id },
      data: { status: 'REVIEWED', resolvedAt: new Date() },
    });
    await this.audit(auth, 'ABUSE_FLAG_RESOLVED', id, {}, ipAddress, flag.customerId);
    return updated;
  }

  private async audit(
    auth: AuthContext,
    action: string,
    targetId: string,
    metadata: Prisma.InputJsonObject,
    ipAddress?: string,
    customerId?: string,
  ) {
    await this.prisma.auditLog.create({
      data: {
        customerId: customerId ?? null,
        actorId: auth.userId,
        action,
        targetType: 'GUARDRAIL',
        targetId,
        metadata,
        ipAddress: ipAddress ?? null,
      },
    });
  }
}

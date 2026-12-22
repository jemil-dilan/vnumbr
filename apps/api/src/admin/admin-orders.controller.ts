import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, NotFoundException, Param, Post, Query, Req, UseGuards } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import type { RequestWithAuth, AuthContext } from '../auth/auth.types.js';
import { OriginGuard } from '../auth/origin.guard.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { WalletService } from '../wallet/wallet.service.js';
import { formatCents, centsFromDb, normalizeUuid } from '../wallet/money.js';

const READ_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'SUPPORT']);
const WRITE_ROLES = new Set(['SUPER_ADMIN', 'ADMIN']);

function assertRole(auth: AuthContext, allowed: Set<string>): void {
  if (!auth.globalRoles.some((role) => allowed.has(role))) throw new ForbiddenException('Accès administrateur requis.');
}
function reasonOf(body: unknown): string {
  const value = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>).reason : undefined;
  if (typeof value !== 'string' || value.trim().length < 3 || value.trim().length > 500) {
    throw new BadRequestException('Une raison est requise (3-500 caractères).');
  }
  return value.trim();
}

@Controller('admin/orders')
export class AdminOrdersController {
  constructor(private readonly prisma: PrismaService, private readonly wallet: WalletService) {}

  @Get()
  async list(@Req() req: RequestWithAuth, @Query() query: Record<string, unknown>) {
    assertRole(req.auth!, READ_ROLES);
    const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 100);
    const status = typeof query.status === 'string' && query.status ? query.status : undefined;
    const where = status ? { status: status as any } : {};
    const items = await this.prisma.order.findMany({ where, orderBy: { createdAt: 'desc' }, take: limit, include: { items: true } });
    return { items: items.map((o) => ({ id:o.id, orderNumber:o.orderNumber, customerId:o.customerId, kind:o.kind, status:o.status, currency:o.currency, total:formatCents(centsFromDb(o.total)), createdAt:o.createdAt, updatedAt:o.updatedAt })) };
  }

  @Get(':orderId')
  async detail(@Req() req: RequestWithAuth, @Param('orderId') orderIdInput: string) {
    assertRole(req.auth!, READ_ROLES);
    const orderId = normalizeUuid(orderIdInput, 'orderId');
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, include: { items: true, orderEvents: { orderBy: { createdAt: 'asc' } } } });
    if (!order) throw new NotFoundException('Commande introuvable.');
    return { ...order, subtotal: formatCents(centsFromDb(order.subtotal)), tax: formatCents(centsFromDb(order.tax)), total: formatCents(centsFromDb(order.total)), items: order.items.map(i => ({...i, unitAmount: formatCents(centsFromDb(i.unitAmount)), totalAmount: formatCents(centsFromDb(i.totalAmount))})) };
  }

  @Post(':orderId/force-expire')
  @UseGuards(OriginGuard)
  async forceExpire(@Req() req: RequestWithAuth, @Param('orderId') orderIdInput: string, @Body() body: unknown) {
    assertRole(req.auth!, WRITE_ROLES);
    const reason = reasonOf(body);
    const orderId = normalizeUuid(orderIdInput, 'orderId');
    return this.transition(orderId, req.auth!.userId, 'AWAITING_PAYMENT', 'EXPIRED', 'ADMIN_FORCE_EXPIRE', reason);
  }

  @Post(':orderId/force-cancel')
  @UseGuards(OriginGuard)
  async forceCancel(@Req() req: RequestWithAuth, @Param('orderId') orderIdInput: string, @Body() body: unknown) {
    assertRole(req.auth!, WRITE_ROLES);
    const reason = reasonOf(body);
    const orderId = normalizeUuid(orderIdInput, 'orderId');
    return this.transition(orderId, req.auth!.userId, 'AWAITING_PAYMENT', 'CANCELLED', 'ADMIN_FORCE_CANCEL', reason);
  }

  @Post(':orderId/force-refund')
  @UseGuards(OriginGuard)
  async forceRefund(@Req() req: RequestWithAuth, @Param('orderId') orderIdInput: string, @Body() body: unknown) {
    assertRole(req.auth!, WRITE_ROLES);
    const reason = reasonOf(body);
    const orderId = normalizeUuid(orderIdInput, 'orderId');
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, include: { items: true } });
    if (!order) throw new NotFoundException('Commande introuvable.');
    if (order.status !== 'PAID' && order.status !== 'FAILED') {
      throw new ConflictException(`Impossible de rembourser une commande en état ${order.status}.`);
    }
    const total = formatCents(centsFromDb(order.total));
    const updated = await this.prisma.$transaction(async (tx) => {
      const fresh = await tx.order.findUnique({ where: { id: orderId } });
      if (!fresh) throw new NotFoundException('Commande introuvable.');
      if (fresh.status !== 'PAID' && fresh.status !== 'FAILED') throw new ConflictException(`Impossible de rembourser une commande en état ${fresh.status}.`);
      // Credit wallet back (idempotent by key). For PAID orders funds were captured (debit); refund as credit.
      await this.wallet.refund({
        customerId: fresh.customerId,
        currency: fresh.currency,
        amount: total,
        idempotencyKey: `admin-refund:${fresh.id}`,
        referenceType: 'ORDER_REFUND',
        referenceId: fresh.id,
      });
      await tx.order.update({ where: { id: fresh.id }, data: { status: 'REFUNDED' } });
      await tx.orderEvent.create({ data: { orderId: fresh.id, fromStatus: fresh.status, toStatus: 'REFUNDED', actorId: req.auth!.userId, detail: { reason, action: 'ADMIN_FORCE_REFUND' } as unknown as Prisma.InputJsonValue } });
      await tx.auditLog.create({ data: { customerId: fresh.customerId, actorId: req.auth!.userId, action: 'ADMIN_FORCE_REFUND', targetType: 'ORDER', targetId: fresh.id, metadata: { reason, fromStatus: fresh.status } as unknown as Prisma.InputJsonValue } });
      return tx.order.findUniqueOrThrow({ where: { id: fresh.id }, include: { items: true, orderEvents: { orderBy: { createdAt: 'asc' } } } });
    });
    return updated;
  }

  private async transition(orderId: string, actorId: string, from: string, to: 'EXPIRED'|'CANCELLED', action: string, reason: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, include: { items: true } });
    if (!order) throw new NotFoundException('Commande introuvable.');
    if (order.status !== from) throw new ConflictException(`Transition invalide: ${order.status} -> ${to}.`);
    const total = formatCents(centsFromDb(order.total));
    const updated = await this.prisma.$transaction(async (tx) => {
      const fresh = await tx.order.findUnique({ where: { id: orderId } });
      if (!fresh) throw new NotFoundException('Commande introuvable.');
      if (fresh.status !== from) throw new ConflictException(`Transition invalide: ${fresh.status} -> ${to}.`);
      // release reserved funds for awaiting-payment orders
      await this.wallet.release({ customerId: fresh.customerId, currency: fresh.currency, amount: total, idempotencyKey: `admin-release:${fresh.id}:${to.toLowerCase()}`, referenceType: 'ORDER', referenceId: fresh.id });
      await tx.order.update({ where: { id: fresh.id }, data: { status: to } });
      await tx.orderEvent.create({ data: { orderId: fresh.id, fromStatus: fresh.status, toStatus: to, actorId, detail: { reason, action } as unknown as Prisma.InputJsonValue } });
      await tx.auditLog.create({ data: { customerId: fresh.customerId, actorId, action, targetType: 'ORDER', targetId: fresh.id, metadata: { reason, fromStatus: fresh.status } as unknown as Prisma.InputJsonValue } });
      return tx.order.findUniqueOrThrow({ where: { id: fresh.id }, include: { items: true, orderEvents: { orderBy: { createdAt: 'asc' } } } });
    });
    return updated;
  }
}

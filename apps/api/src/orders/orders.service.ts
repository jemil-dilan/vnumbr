import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type { Order, OrderEvent, OrderItem, Prisma } from '../generated/prisma/client.js';
import type { AuthContext } from '../auth/auth.types.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { requireTenant } from '../common/tenant.js';
import { formatCents, centsFromDb, normalizeCurrency, normalizeIdempotencyKey, normalizeUuid } from '../wallet/money.js';
import { WalletService } from '../wallet/wallet.service.js';
import { InstantCatalogService } from '../catalog/instant-catalog.service.js';
import { RentalCatalogService } from '../catalog/rental-catalog.service.js';
import { generateOrderNumber } from './order-number.js';
import { canTransition, type OrderSnapshot, type OrderItemSnapshot } from './order.types.js';
import { InstantFulfillmentService } from '../fulfillment/instant-fulfillment.service.js';
import { RentalBillingService } from '../fulfillment/rental-billing.service.js';
import { RentalFulfillmentService } from '../fulfillment/rental-fulfillment.service.js';
import { emitNotification, NotificationsService } from '../notifications/notifications.service.js';
import { GuardrailsService } from '../common/guardrails.service.js';

/** How long an unpaid order stays open before the expiry job cancels it. */
const ORDER_TTL_MINUTES = 30;

@Injectable()
export class OrdersService {
  private readonly logger = new Logger(OrdersService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
    private readonly instantCatalog: InstantCatalogService,
    private readonly rentalCatalog: RentalCatalogService,
    @Optional() private readonly fulfillment?: InstantFulfillmentService,
    @Optional() private readonly rentalFulfillment?: RentalFulfillmentService,
    @Optional() private readonly rentalBilling?: RentalBillingService,
    @Optional() private readonly notifications?: NotificationsService,
    @Optional() private readonly guardrails?: GuardrailsService,
  ) {}

  // ── Create instant order ───────────────────────────────────────────────────

  async createInstant(auth: AuthContext, body: unknown): Promise<OrderSnapshot> {
    const tenant = requireTenant(auth);
    const input = objectInput(body);
    const catalogItemId = normalizeUuid(input.catalogItemId, 'catalogItemId');
    const currency = normalizeCurrency(input.currency);
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);

    // Idempotency replay
    const existing = await this.prisma.order.findFirst({
      where: { idempotencyKey, customerId: tenant.customerId },
      include: { items: true, orderEvents: { orderBy: { createdAt: 'asc' } } },
    });
    if (existing) {
      this.assertReplayOrder(existing, { kind: 'INSTANT', currency, itemId: catalogItemId });
      return this.snapshot(existing);
    }

    // Server-side quote — price is recomputed here, never trusted from the client.
    const quote = await this.instantCatalog.quote({ catalogItemId, currency });

    // D-011 guardrails: blocklist, velocity, daily caps, manual-review flag.
    if (this.guardrails) {
      await this.guardrails.assertOrderAllowed(tenant.customerId, {
        kind: 'INSTANT',
        countryCode: quote.countryCode,
        appName: quote.appName,
      });
    }

    // expectedTotal tamper check: if the client sent one, verify it matches.
    if (input.expectedTotal !== undefined && input.expectedTotal !== '') {
      await this.instantCatalog.quote({ catalogItemId, currency, expectedTotal: input.expectedTotal });
    }

    const expiresAt = new Date(Date.now() + ORDER_TTL_MINUTES * 60_000);
    const timeoutAt = new Date(Date.now() + 20 * 60_000);
    const now = new Date();
    const reserveKey = `order-reserve:${idempotencyKey}`;

    // Reserve wallet funds before creating the order. Done outside the order
    // transaction because WalletService manages its own transaction/lock.
    await this.wallet.reserve({
      customerId: tenant.customerId,
      currency,
      amount: quote.pricing.breakdown.total,
      idempotencyKey: reserveKey,
      referenceType: 'ORDER',
      referenceId: idempotencyKey,
    });

    let order: Order & { items: OrderItem[]; orderEvents?: OrderEvent[] };
    try {
      order = await this.prisma.$transaction(async (tx) => {
        let attempt = 0;
        while (attempt < 3) {
          const orderNumber = generateOrderNumber(now);
          try {
            const created = await tx.order.create({
              data: {
                orderNumber,
                customerId: tenant.customerId,
                kind: 'INSTANT',
                status: 'AWAITING_PAYMENT',
                currency,
                subtotal: quote.pricing.breakdown.subtotal,
                tax: quote.pricing.breakdown.tax,
                total: quote.pricing.breakdown.total,
                provider: 'PVACODES',
                idempotencyKey,
                expiresAt,
                metadata: { priceSnapshot: quote.snapshot, catalogItemId } as unknown as Prisma.InputJsonValue,
                items: {
                  create: [{
                    kind: 'INSTANT_NUMBER',
                    description: `${quote.appName} • ${quote.countryName}`,
                    quantity: 1,
                    unitAmount: quote.pricing.breakdown.total,
                    totalAmount: quote.pricing.breakdown.total,
                    providerCost: quote.pricing.providerCost.amount,
                    currency,
                    metadata: { catalogItemId } as Prisma.InputJsonValue,
                  }],
                },
              },
              include: { items: true },
            });
            await tx.instantOrder.create({
              data: {
                orderId: created.id,
                customerId: tenant.customerId,
                countryCode: quote.countryCode,
                countryName: quote.countryName,
                appName: quote.appName,
                status: 'PENDING',
                timeoutAt,
              },
            });
            await tx.orderEvent.create({ data: { orderId: created.id, toStatus: 'AWAITING_PAYMENT', actorId: auth.userId, detail: { reason: 'ORDER_CREATED' } } });
            return tx.order.findUniqueOrThrow({ where: { id: created.id }, include: { items: true, orderEvents: { orderBy: { createdAt: 'asc' } } } });
          } catch (err) {
            if (isUniqueViolation(err) && (err as { meta?: { target?: string[] } }).meta?.target?.includes('orderNumber')) {
              attempt++;
              continue;
            }
            throw err;
          }
        }
        throw new ConflictException('Impossible de générer un numéro de commande unique. Réessayez.');
      });
    } catch (error: unknown) {
      if (isUniqueViolation(error)) {
        const raced = await this.prisma.order.findFirst({ where: { idempotencyKey, customerId: tenant.customerId }, include: { items: true, orderEvents: { orderBy: { createdAt: 'asc' } } } });
        if (raced) {
          this.assertReplayOrder(raced, { kind: 'INSTANT', currency, itemId: catalogItemId });
          return this.snapshot(raced);
        }
      }
      // Compensate the reservation if the order was not created.
      try {
        await this.wallet.release({
          customerId: tenant.customerId,
          currency,
          amount: quote.pricing.breakdown.total,
          idempotencyKey: `order-release:${idempotencyKey}`,
          referenceType: 'ORDER',
          referenceId: idempotencyKey,
        });
      } catch { /* release is best-effort; expiry job reconciles */ }
      throw error;
    }

    await this.audit(auth, tenant.customerId, order.id, 'ORDER_INSTANT_CREATED', {
      catalogItemId,
      currency,
      total: quote.pricing.breakdown.total,
    });

    // Direct purchase: the customer's confirmation both creates and pays the
    // order. Capture moves the reserved amount out of the wallet and the
    // fulfillment worker starts immediately; there is no second payment step.
    return this.completeDirectOrder(auth, order);
  }

  // ── Create rental order ────────────────────────────────────────────────────

  async createRental(auth: AuthContext, body: unknown): Promise<OrderSnapshot> {
    const tenant = requireTenant(auth);
    const input = objectInput(body);
    const providerNumberId = normalizeUuid(input.providerNumberId, 'providerNumberId');
    const currency = normalizeCurrency(input.currency);
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);

    const existing = await this.prisma.order.findFirst({
      where: { idempotencyKey, customerId: tenant.customerId },
      include: { items: true, orderEvents: { orderBy: { createdAt: 'asc' } } },
    });
    if (existing) {
      this.assertReplayOrder(existing, { kind: 'RENTAL', currency, itemId: providerNumberId });
      return this.snapshot(existing);
    }

    // Server-side quote (price + availability snapshot). No DIDWW call here.
    const quote = await this.rentalCatalog.quote({ providerNumberId, currency, expectedTotal: input.expectedTotal });

    // D-011 guardrails: blocklist, velocity, daily caps, manual-review flag.
    if (this.guardrails) {
      await this.guardrails.assertOrderAllowed(tenant.customerId, {
        kind: 'RENTAL',
        countryCode: quote.countryCode,
      });
    }

    const expiresAt = new Date(Date.now() + ORDER_TTL_MINUTES * 60_000);
    const now = new Date();
    const reserveKey = `order-reserve:${idempotencyKey}`;

    // Reserve wallet funds before creating the order (wallet has its own tx/lock).
    await this.wallet.reserve({
      customerId: tenant.customerId,
      currency,
      amount: quote.firstPayment.total,
      idempotencyKey: reserveKey,
      referenceType: 'ORDER',
      referenceId: idempotencyKey,
    });

    let order: Order & { items: OrderItem[]; orderEvents?: OrderEvent[] };
    try {
      order = await this.prisma.$transaction(async (tx) => {
        // Concurrency guard: lock the ProviderNumber row.
        const rows = await tx.$queryRaw<Array<{ id: string; availability: string; phoneE164: string; countryCode: string; providerType: string; capabilities: unknown }>>`
          SELECT "id", "availability", "phoneE164", "countryCode", "providerType", "capabilities"
          FROM "ProviderNumber"
          WHERE "id" = ${providerNumberId}::uuid
          FOR UPDATE
        `;
        const number = rows[0];
        if (!number || number.availability !== 'AVAILABLE') {
          throw new ConflictException("Ce numéro n'est plus disponible.");
        }

        // Ensure a PhoneNumber row exists for this provider number.
        const existingPhone = await tx.phoneNumber.findUnique({ where: { providerNumberId } });
        const phoneNumber = existingPhone ?? await tx.phoneNumber.create({
          data: {
            providerNumberId,
            phoneE164: number.phoneE164,
            countryCode: number.countryCode,
            type: 'MOBILE',
            capabilities: (number.capabilities ?? {}) as Prisma.InputJsonValue,
            status: 'RESERVED',
          },
        });

        // Create the local reservation. The partial unique index on
        // NumberAssignment(phoneNumberId) WHERE status is active rejects
        // concurrent double-reservations with P2002.
        let assignment;
        try {
          assignment = await tx.numberAssignment.create({
            data: {
              customerId: tenant.customerId,
              phoneNumberId: phoneNumber.id,
              status: 'RESERVED',
              reservationExpiresAt: expiresAt,
            },
          });
        } catch (err) {
          if (isUniqueViolation(err)) {
            throw new ConflictException("Ce numéro n'est plus disponible.");
          }
          throw err;
        }

        // Mark provider number as held.
        await tx.providerNumber.update({
          where: { id: providerNumberId },
          data: { availability: 'UNAVAILABLE' },
        });
        await tx.phoneNumber.update({
          where: { id: phoneNumber.id },
          data: { status: 'RESERVED' },
        });

        let attempt = 0;
        while (attempt < 3) {
          const orderNumber = generateOrderNumber(now);
          try {
            const items: Prisma.OrderItemCreateWithoutOrderInput[] = [];
            if (quote.setup && Number(quote.setup.breakdown.total) > 0) {
              items.push({
                kind: 'RENTAL_SETUP',
                description: `Frais d'activation • ${quote.phoneE164}`,
                quantity: 1,
                unitAmount: quote.setup.breakdown.total,
                totalAmount: quote.setup.breakdown.total,
                providerCost: quote.setup.providerCost.amount,
                currency,
              });
            }
            items.push({
              kind: 'RENTAL_PERIOD',
              description: `Location mensuelle • ${quote.phoneE164} • ${quote.termMonths} mois`,
              quantity: quote.termMonths,
              unitAmount: quote.monthly.breakdown.total,
              totalAmount: quote.monthly.breakdown.total,
              providerCost: quote.monthly.providerCost.amount,
              currency,
            });

            const created = await tx.order.create({
              data: {
                orderNumber,
                customerId: tenant.customerId,
                kind: 'RENTAL',
                status: 'AWAITING_PAYMENT',
                currency,
                subtotal: quote.firstPayment.subtotal,
                tax: quote.firstPayment.tax,
                total: quote.firstPayment.total,
                provider: 'DIDWW',
                idempotencyKey,
                expiresAt,
                metadata: { priceSnapshot: quote.snapshot, providerNumberId, assignmentId: assignment.id } as unknown as Prisma.InputJsonValue,
                items: { create: items },
              },
              include: { items: true },
            });

            await tx.rentalSubscription.create({
              data: {
                customerId: tenant.customerId,
                assignmentId: assignment.id,
                orderId: created.id,
                status: 'PENDING_PAYMENT',
                price: quote.monthly.breakdown.total,
                setupAmount: quote.setup?.breakdown.total ?? '0.00',
                currency,
                termMonths: quote.termMonths,
              },
            });

            await tx.orderEvent.create({ data: { orderId: created.id, toStatus: 'AWAITING_PAYMENT', actorId: auth.userId, detail: { reason: 'ORDER_CREATED' } } });
            return tx.order.findUniqueOrThrow({ where: { id: created.id }, include: { items: true, orderEvents: { orderBy: { createdAt: 'asc' } } } });
          } catch (err) {
            if (isUniqueViolation(err) && (err as { meta?: { target?: string[] } }).meta?.target?.includes('orderNumber')) {
              attempt++;
              continue;
            }
            throw err;
          }
        }
        throw new ConflictException('Impossible de générer un numéro de commande unique. Réessayez.');
      });
    } catch (error: unknown) {
      if (isUniqueViolation(error)) {
        const raced = await this.prisma.order.findFirst({ where: { idempotencyKey, customerId: tenant.customerId }, include: { items: true, orderEvents: { orderBy: { createdAt: 'asc' } } } });
        if (raced) {
          this.assertReplayOrder(raced, { kind: 'RENTAL', currency, itemId: providerNumberId });
          return this.snapshot(raced);
        }
      }
      // Compensate reservation + local hold if order creation failed.
      try {
        await this.wallet.release({
          customerId: tenant.customerId,
          currency,
          amount: quote.firstPayment.total,
          idempotencyKey: `order-release:${idempotencyKey}`,
          referenceType: 'ORDER',
          referenceId: idempotencyKey,
        });
      } catch { /* best-effort; expiry job reconciles */ }
      try {
        await this.prisma.numberAssignment.updateMany({
          where: { customerId: tenant.customerId, status: 'RESERVED', reservationExpiresAt: expiresAt, phoneNumber: { providerNumberId } },
          data: { status: 'RELEASED', releasedAt: new Date() },
        });
        await this.prisma.providerNumber.updateMany({ where: { id: providerNumberId, availability: 'UNAVAILABLE' }, data: { availability: 'AVAILABLE' } });
        await this.prisma.phoneNumber.updateMany({ where: { providerNumberId, status: 'RESERVED' }, data: { status: 'RELEASED' } });
      } catch { /* best-effort */ }
      throw error;
    }

    await this.audit(auth, tenant.customerId, order.id, 'ORDER_RENTAL_CREATED', {
      providerNumberId,
      phoneE164: quote.phoneE164,
      currency,
      total: quote.firstPayment.total,
    });

    // Direct rental purchase: confirm, capture and start provisioning in this
    // single customer action. Registration-required numbers still park after
    // payment until the KYC gate is satisfied.
    return this.completeDirectOrder(auth, order);
  }

  private async completeDirectOrder(
    auth: AuthContext,
    order: Order & { items: OrderItem[]; orderEvents?: OrderEvent[] },
  ): Promise<OrderSnapshot> {
    try {
      return await this.pay(auth, order.id);
    } catch (error: unknown) {
      await this.abortDirectOrder(auth, order);
      throw error;
    }
  }

  /**
   * Compensation when the payment/capture step fails after the order row was
   * created. Releases the wallet hold and any local number hold so the
   * customer is never left with a stranded reservation.
   */
  private async abortDirectOrder(
    auth: AuthContext,
    order: Order & { items: OrderItem[]; orderEvents?: OrderEvent[] },
  ): Promise<void> {
    const metadata = isRecord(order.metadata) ? order.metadata : {};
    const assignmentId = typeof metadata.assignmentId === 'string' ? metadata.assignmentId : null;
    const providerNumberId = typeof metadata.providerNumberId === 'string' ? metadata.providerNumberId : null;

    try {
      await this.wallet.release({
        customerId: order.customerId,
        currency: order.currency,
        amount: formatCents(centsFromDb(order.total)),
        idempotencyKey: `order-release:${order.idempotencyKey}`,
        referenceType: 'ORDER',
        referenceId: order.id,
      });
    } catch { /* nothing reserved or already settled */ }

    try {
      await this.prisma.$transaction(async (tx) => {
        const closed = await tx.order.updateMany({
          where: { id: order.id, status: 'AWAITING_PAYMENT' },
          data: { status: 'CANCELLED' },
        });
        if (closed.count === 1) {
          await tx.orderEvent.create({
            data: {
              orderId: order.id,
              fromStatus: 'AWAITING_PAYMENT',
              toStatus: 'CANCELLED',
              actorId: auth.userId,
              detail: { reason: 'DIRECT_PURCHASE_FAILED' },
            },
          });
        }

        if (order.kind === 'RENTAL') {
          await tx.rentalSubscription.updateMany({
            where: { orderId: order.id, status: 'PENDING_PAYMENT' },
            data: { status: 'CANCELLED', failureCode: 'PAYMENT_FAILED' },
          });
          if (assignmentId) {
            await tx.numberAssignment.updateMany({
              where: { id: assignmentId, customerId: order.customerId, status: 'RESERVED' },
              data: { status: 'RELEASED', releasedAt: new Date(), reservationExpiresAt: null },
            });
          }
          if (providerNumberId) {
            await tx.phoneNumber.updateMany({
              where: { providerNumberId, status: 'RESERVED' },
              data: { status: 'RELEASED' },
            });
            await tx.providerNumber.updateMany({
              where: { id: providerNumberId, availability: 'UNAVAILABLE' },
              data: { availability: 'AVAILABLE' },
            });
          }
        }
      });
    } catch { /* best effort; expiry/admin jobs reconcile */ }
  }

  // ── Pay order ──────────────────────────────────────────────────────────────

  async pay(auth: AuthContext, orderIdInput: unknown): Promise<OrderSnapshot> {
    const tenant = requireTenant(auth);
    const orderId = normalizeUuid(orderIdInput, 'orderId');

    const order = await this.prisma.order.findFirst({
      where: { id: orderId, customerId: tenant.customerId },
      include: { items: true, orderEvents: { orderBy: { createdAt: 'asc' } } },
    });
    if (!order) throw new NotFoundException('Commande introuvable.');
    if (order.status === 'PAID') return this.snapshot(order);
    if (order.status === 'AWAITING_PAYMENT' && order.expiresAt && order.expiresAt.getTime() <= Date.now()) {
      throw new ConflictException('La commande a expiré. Créez une nouvelle commande.');
    }
    if (!canTransition(order.status, 'PAID')) {
      throw new ConflictException(`La commande est en état ${order.status} et ne peut pas être payée.`);
    }

    const total = formatCents(centsFromDb(order.total));
    const captureKey = `order-capture:${order.idempotencyKey}`;

    const updated = await this.prisma.$transaction(async (tx) => {
      const fresh = await tx.order.findUnique({ where: { id: order.id } });
      if (!fresh) throw new NotFoundException('Commande introuvable.');
      if (fresh.status === 'PAID') {
        return tx.order.findUniqueOrThrow({ where: { id: order.id }, include: { items: true, orderEvents: { orderBy: { createdAt: 'asc' } } } });
      }
      if (fresh.status === 'AWAITING_PAYMENT' && fresh.expiresAt && fresh.expiresAt.getTime() <= Date.now()) {
        throw new ConflictException('La commande a expiré. Créez une nouvelle commande.');
      }
      if (!canTransition(fresh.status, 'PAID')) {
        throw new ConflictException(`La commande est en état ${fresh.status} et ne peut pas être payée.`);
      }

      // Capture the wallet reservation into a debit (idempotent by key).
      await this.wallet.capture({
        customerId: tenant.customerId,
        currency: fresh.currency,
        amount: total,
        idempotencyKey: captureKey,
        referenceType: 'ORDER',
        referenceId: fresh.id,
      });

      await tx.order.update({
        where: { id: fresh.id },
        data: { status: 'PAID', paidAt: new Date() },
      });
      await tx.orderEvent.create({ data: { orderId: fresh.id, fromStatus: fresh.status, toStatus: 'PAID', actorId: auth.userId, detail: { reason: 'WALLET_CAPTURED' } } });
      await emitNotification(this.notifications, tx, {
        customerId: fresh.customerId,
        kind: 'ORDER_PAID',
        title: 'Paiement confirmé',
        body: `Votre commande ${fresh.orderNumber} a été payée.`,
        email: {
          template: 'order-paid',
          data: {
            orderNumber: fresh.orderNumber,
            amount: formatCents(centsFromDb(fresh.total)),
            currency: fresh.currency,
          },
        },
      });
      return tx.order.findUniqueOrThrow({ where: { id: fresh.id }, include: { items: true, orderEvents: { orderBy: { createdAt: 'asc' } } } });
    });

    await this.audit(auth, tenant.customerId, order.id, 'ORDER_PAID', { currency: order.currency, total });

    // Instant fulfillment starts right after payment. The periodic job sweep
    // retries if this process dies before the provider answers. Rental
    // provisioning starts the same way, after the KYC gate is checked.
    const kickoff = order.kind === 'INSTANT' ? this.fulfillment : order.kind === 'RENTAL' ? this.rentalFulfillment : null;
    if (kickoff) {
      try {
        await kickoff.advance(order.id);
      } catch (error: unknown) {
        this.logger.warn({
          message: 'order.fulfillment.kickoff_failed',
          orderId: order.id,
          kind: order.kind,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      const fresh = await this.prisma.order.findUnique({
        where: { id: order.id },
        include: { items: true, orderEvents: { orderBy: { createdAt: 'asc' } } },
      });
      if (fresh) return this.snapshot(fresh);
    }

    return this.snapshot(updated);
  }

  /** Owner cancellation of an Instant order that is still waiting for a code. */
  async cancelInstant(auth: AuthContext, orderIdInput: unknown): Promise<{ outcome: 'code_received' | 'refunded' | 'pending' | 'skipped' }> {
    const tenant = requireTenant(auth);
    const orderId = normalizeUuid(orderIdInput, 'orderId');
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, customerId: tenant.customerId, kind: 'INSTANT' },
      select: { id: true, status: true, idempotencyKey: true, currency: true, total: true },
    });
    if (!order) throw new NotFoundException('Commande introuvable.');
    // An unpaid order only holds the creation reservation: cancelling releases
    // the funds and closes the order without calling the provider. Cancellation
    // wins over retaining the money (ORD-04 owner decision), the same policy as
    // the admin cancel and the expiry job.
    if (order.status === 'AWAITING_PAYMENT' || order.status === 'CANCELLED') {
      if (order.status === 'AWAITING_PAYMENT') {
        try {
          await this.wallet.release({
            customerId: tenant.customerId,
            currency: order.currency,
            amount: formatCents(centsFromDb(order.total)),
            idempotencyKey: `order-release:${order.idempotencyKey}`,
            referenceType: 'ORDER',
            referenceId: order.id,
          });
        } catch { /* no reservation left to release */ }
        const closed = await this.prisma.order.updateMany({
          where: { id: order.id, status: 'AWAITING_PAYMENT' },
          data: { status: 'CANCELLED' },
        });
        if (closed.count === 1) {
          await this.prisma.orderEvent.create({
            data: { orderId: order.id, fromStatus: 'AWAITING_PAYMENT', toStatus: 'CANCELLED', actorId: auth.userId, detail: { reason: 'CUSTOMER_CANCELLED_UNPAID' } },
          });
          await this.audit(auth, tenant.customerId, order.id, 'ORDER_CANCELLED', { reason: 'UNPAID_CUSTOMER_CANCEL' });
        }
      }
      return { outcome: 'refunded' };
    }
    if (!this.fulfillment) throw new ConflictException('L’annulation instantanée n’est pas disponible.');
    const outcome = await this.fulfillment.cancelOwned(order.id);
    await this.audit(auth, tenant.customerId, order.id, 'ORDER_CANCEL_REQUESTED', { outcome });
    return { outcome };
  }

  // ── Rental cancellation / renewal (M5-08) ─────────────────────────────────

  async setRentalCancellation(auth: AuthContext, orderIdInput: unknown, cancel: boolean) {
    const tenant = requireTenant(auth);
    if (!this.rentalBilling) throw new ConflictException('La gestion des locations n’est pas disponible.');
    const orderId = normalizeUuid(orderIdInput, 'orderId');
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, customerId: tenant.customerId, kind: 'RENTAL' },
      select: { id: true },
    });
    if (!order) throw new NotFoundException('Location introuvable.');

    // The billing service writes the audited RENTAL_CANCEL_SCHEDULED/REVOKED
    // entry itself, so this path must not duplicate it.
    return this.rentalBilling.setCancelAtPeriodEnd(order.id, cancel, auth.userId);
  }

  /** Customer retry after topping up a PAYMENT_DUE renewal. */
  async retryRentalRenewal(auth: AuthContext, orderIdInput: unknown) {
    const tenant = requireTenant(auth);
    if (!this.rentalBilling) throw new ConflictException('La gestion des locations n’est pas disponible.');
    const orderId = normalizeUuid(orderIdInput, 'orderId');
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, customerId: tenant.customerId, kind: 'RENTAL' },
      select: { id: true },
    });
    if (!order) throw new NotFoundException('Location introuvable.');

    const result = await this.rentalBilling.retryRenewal(order.id);
    await this.audit(auth, tenant.customerId, order.id, 'RENTAL_RENEWAL_RETRIED', { outcome: result.outcome });
    return result;
  }

  // ── Transition (admin + internal) ─────────────────────────────────────────

  async transition(
    orderId: string,
    to: Order['status'],
    metadata?: Record<string, unknown>,
  ): Promise<OrderSnapshot> {
    const updated = await this.prisma.$transaction(async (tx) => {
      const order = await tx.order.findUnique({ where: { id: orderId } });
      if (!order) throw new NotFoundException('Commande introuvable.');
      if (!canTransition(order.status, to)) throw new ConflictException(`Transition ${order.status} → ${to} invalide.`);
      const data: Prisma.OrderUpdateManyMutationInput = { status: to };
      if (to === 'FULFILLED') data.fulfilledAt = new Date();
      if (metadata) data.metadata = { ...(isRecord(order.metadata) ? order.metadata : {}), ...metadata } as Prisma.InputJsonValue;
      const changed = await tx.order.updateMany({ where: { id: orderId, status: order.status }, data });
      if (changed.count !== 1) throw new ConflictException('La commande a été modifiée simultanément. Réessayez.');
      await tx.orderEvent.create({ data: { orderId, fromStatus: order.status, toStatus: to, detail: (metadata ?? {}) as Prisma.InputJsonObject } });
      await tx.auditLog.create({
        data: {
          customerId: order.customerId,
          actorId: null,
          action: 'ORDER_STATUS_CHANGED',
          targetType: 'ORDER',
          targetId: orderId,
          metadata: { fromStatus: order.status, toStatus: to } as Prisma.InputJsonObject,
        },
      });
      return tx.order.findUniqueOrThrow({ where: { id: orderId }, include: { items: true, orderEvents: { orderBy: { createdAt: 'asc' } } } });
    });
    return this.snapshot(updated);
  }

  // ── Get order ──────────────────────────────────────────────────────────────

  async getOrder(auth: AuthContext, orderIdInput: unknown) {
    const tenant = requireTenant(auth);
    const orderId = normalizeUuid(orderIdInput, 'orderId');
    const order = await this.prisma.order.findFirst({
      where: { id: orderId, customerId: tenant.customerId },
      include: {
        items: true,
        orderEvents: { orderBy: { createdAt: 'asc' } },
        rental: {
          include: { assignment: { include: { phoneNumber: { select: { phoneE164: true, capabilities: true, providerNumberId: true } } } } },
        },
        invoices: { orderBy: { issuedAt: 'desc' }, take: 1 },
      },
    });
    if (!order) throw new NotFoundException('Commande introuvable.');

    const rental = order.rental ? {
      status: order.rental.status,
      price: formatCents(centsFromDb(order.rental.price)),
      setupAmount: formatCents(centsFromDb(order.rental.setupAmount)),
      currency: order.rental.currency,
      termMonths: order.rental.termMonths,
      periodStart: order.rental.periodStart?.toISOString() ?? null,
      periodEnd: order.rental.periodEnd?.toISOString() ?? null,
      releaseAt: order.rental.releaseAt?.toISOString() ?? null,
      graceEndsAt: order.rental.graceEndsAt?.toISOString() ?? null,
      lastRenewedAt: order.rental.lastRenewedAt?.toISOString() ?? null,
      lastRenewalError: order.rental.lastRenewalError,
      cancelAtPeriodEnd: order.rental.cancelAtPeriodEnd,
      failureCode: order.rental.failureCode,
      phoneE164: order.rental.assignment.phoneNumber.phoneE164,
      capabilities: order.rental.assignment.phoneNumber.capabilities,
      providerNumberId: order.rental.assignment.phoneNumber.providerNumberId,
    } : null;

    const invoice = order.invoices[0] ? {
      id: order.invoices[0].id,
      invoiceNumber: order.invoices[0].invoiceNumber,
      status: order.invoices[0].status,
      total: formatCents(centsFromDb(order.invoices[0].total)),
      currency: order.invoices[0].currency,
      issuedAt: order.invoices[0].issuedAt.toISOString(),
    } : null;

    return { ...this.snapshot(order), rental, invoice };
  }

  async getOrderStatus(auth: AuthContext, orderIdInput: unknown) {
    const order = await this.getOrder(auth, orderIdInput);
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      kind: order.kind,
      status: order.status,
      currency: order.currency,
      total: order.total,
      expiresAt: order.expiresAt,
      paidAt: order.paidAt,
      fulfilledAt: order.fulfilledAt,
      updatedAt: order.updatedAt,
    };
  }

  async listOrders(auth: AuthContext, query: Record<string, unknown>) {
    const tenant = requireTenant(auth);
    const page = positiveInt(query.page, 1);
    const pageSize = Math.min(positiveInt(query.pageSize, 20), 100);
    const kind = readOrderKind(query.kind);
    const status = readOrderStatus(query.status);
    const search = typeof query.q === 'string' ? query.q.trim() : '';

    const where: Prisma.OrderWhereInput = {
      customerId: tenant.customerId,
      ...(kind ? { kind } : {}),
      ...(status ? { status } : {}),
      ...(search ? { orderNumber: { contains: search, mode: 'insensitive' } } : {}),
    };

    const [total, items] = await Promise.all([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          items: true,
          orderEvents: { orderBy: { createdAt: 'asc' } },
          rental: {
            select: {
              status: true,
              periodEnd: true,
              cancelAtPeriodEnd: true,
              assignment: { select: { phoneNumber: { select: { phoneE164: true } } } },
            },
          },
        },
      }),
    ]);

    return {
      items: items.map((order) => ({
        ...this.snapshot(order),
        rental: order.rental ? {
          status: order.rental.status,
          phoneE164: order.rental.assignment.phoneNumber.phoneE164,
          periodEnd: order.rental.periodEnd?.toISOString() ?? null,
          cancelAtPeriodEnd: order.rental.cancelAtPeriodEnd,
        } : null,
      })),
      page,
      pageSize,
      total,
    };
  }

  // ── Expiry job ─────────────────────────────────────────────────────────────

  /**
   * Called by the worker every minute. Expires unpaid orders and releases
   * wallet reservations. Idempotent: re-running has no effect on already-
   * expired orders.
   */
  async expireOverdue(): Promise<{ expired: number }> {
    const overdue = await this.prisma.order.findMany({
      where: {
        status: 'AWAITING_PAYMENT',
        expiresAt: { lte: new Date() },
      },
      take: 100,
    });

    let expired = 0;
    for (const order of overdue) {
      await this.expireOrder(order);
      expired++;
    }
    return { expired };
  }

  async expireOrder(order: { id: string; customerId: string; currency: string; total: unknown; idempotencyKey: string; status: string }): Promise<void> {
    const releaseKey = `order-release:${order.idempotencyKey}`;
    try {
      await this.wallet.release({
        customerId: order.customerId,
        currency: order.currency,
        amount: formatCents(centsFromDb(order.total)),
        idempotencyKey: releaseKey,
        referenceType: 'ORDER',
        referenceId: order.id,
      });
    } catch {
      // If the reservation was never created (e.g. payment failed mid-way), release is a no-op.
    }

    await this.prisma.order.update({
      where: { id: order.id },
      data: { status: 'EXPIRED' },
    });
    await this.prisma.orderEvent.create({
      data: { orderId: order.id, fromStatus: 'AWAITING_PAYMENT', toStatus: 'EXPIRED', detail: { reason: 'RESERVATION_EXPIRED' } },
    });

    await this.prisma.auditLog.create({
      data: {
        actorId: null,
        customerId: order.customerId,
        action: 'ORDER_EXPIRED',
        targetType: 'ORDER',
        targetId: order.id,
        metadata: { idempotencyKey: order.idempotencyKey } as Prisma.InputJsonValue,
      },
    });

    // Release the ProviderNumber if this was a rental reservation.
    const rental = await this.prisma.order.findUnique({
      where: { id: order.id },
      select: { metadata: true, kind: true },
    });
    if (rental?.kind === 'RENTAL' && isRecord(rental.metadata)) {
      const providerNumberId = typeof rental.metadata.providerNumberId === 'string'
        ? rental.metadata.providerNumberId
        : null;
      if (providerNumberId) {
        await this.prisma.providerNumber.updateMany({
          where: { id: providerNumberId, availability: 'UNAVAILABLE' },
          data: { availability: 'AVAILABLE' },
        });
      }
    }
  }

  // ── Admin operations ───────────────────────────────────────────────────────

  async adminListOrders(auth: AuthContext, query: Record<string, unknown>) {
    assertAdminRole(auth);
    const page = positiveInt(query.page, 1);
    const pageSize = positiveInt(query.pageSize, 25);
    const kind = typeof query.kind === 'string' ? query.kind.trim().toUpperCase() : undefined;
    const status = typeof query.status === 'string' ? query.status.trim().toUpperCase() : undefined;
    const customerId = typeof query.customerId === 'string' ? query.customerId.trim() : undefined;

    const where: Prisma.OrderWhereInput = {
      ...(kind ? { kind: kind as Order['kind'] } : {}),
      ...(status ? { status: status as Order['status'] } : {}),
      ...(customerId ? { customerId } : {}),
    };

    const [total, items] = await Promise.all([
      this.prisma.order.count({ where }),
      this.prisma.order.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          items: true,
          orderEvents: { orderBy: { createdAt: 'asc' } },
          customer: { select: { id: true, name: true } },
        },
      }),
    ]);

    return { items: items.map((o) => ({ ...this.adminSnapshot(o), customer: o.customer })), page, pageSize, total };
  }

  async adminGetOrder(auth: AuthContext, orderIdInput: string) {
    assertAdminRole(auth);
    const order = await this.prisma.order.findUnique({
      where: { id: orderIdInput },
      include: {
        items: true,
        orderEvents: { orderBy: { createdAt: 'asc' } },
        customer: { select: { id: true, name: true, billingEmail: true } },
        payments: { select: { id: true, provider: true, status: true, amount: true, currency: true, createdAt: true } },
        instantOrder: { select: { status: true, phoneE164: true, codeReceivedAt: true, timeoutAt: true } },
        rental: {
          select: {
            status: true, periodEnd: true, graceEndsAt: true, providerOrderId: true,
            failureCode: true, pollAttempts: true, renewalAttempts: true,
            lastRenewalError: true, cancelAtPeriodEnd: true,
          },
        },
      },
    });
    if (!order) throw new NotFoundException('Commande introuvable.');
    return { ...this.adminSnapshot(order), customer: order.customer, payments: order.payments, instantOrder: order.instantOrder, rental: order.rental };
  }

  async adminCancelOrder(auth: AuthContext, orderIdInput: string, body: unknown) {
    assertAdminRole(auth);
    const input = objectInput(body);
    const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 200) : 'Admin cancellation';

    const order = await this.prisma.order.findUnique({ where: { id: orderIdInput } });
    if (!order) throw new NotFoundException('Commande introuvable.');
    if (!canTransition(order.status, 'CANCELLED')) {
      throw new ConflictException(`La commande est en état ${order.status} et ne peut pas être annulée.`);
    }

    if (order.status === 'AWAITING_PAYMENT') {
      // Release the reservation
      const releaseKey = `order-release:${order.idempotencyKey}`;
      try {
        await this.wallet.release({
          customerId: order.customerId,
          currency: order.currency,
          amount: formatCents(centsFromDb(order.total)),
          idempotencyKey: releaseKey,
          referenceType: 'ORDER',
          referenceId: order.id,
        });
      } catch { /* ignore if no reservation */ }
    }

    const updated = await this.prisma.order.update({
      where: { id: order.id },
      data: { status: 'CANCELLED', metadata: mergeMetadata(order.metadata, { cancelReason: reason }) },
      include: { items: true },
    });
    await this.prisma.orderEvent.create({
      data: { orderId: order.id, fromStatus: order.status, toStatus: 'CANCELLED', actorId: auth.userId, detail: { reason } },
    });
    const withTimeline = await this.prisma.order.findUniqueOrThrow({
      where: { id: updated.id },
      include: { items: true, orderEvents: { orderBy: { createdAt: 'asc' } } },
    });

    await this.audit(auth, order.customerId, order.id, 'ADMIN_ORDER_CANCELLED', { reason, by: auth.userId });
    return this.adminSnapshot(withTimeline);
  }

  /** Admin retry for a rental stuck in provisioning or parked in FAILED. */
  async adminRetryRental(auth: AuthContext, orderIdInput: string) {
    assertAdminRole(auth);
    if (!this.rentalFulfillment) throw new ConflictException('Le provisionnement de location n’est pas disponible.');
    const orderId = normalizeUuid(orderIdInput, 'orderId');
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, select: { id: true, kind: true, status: true, customerId: true } });
    if (!order || order.kind !== 'RENTAL') throw new NotFoundException('Location introuvable.');
    if (['REFUNDED', 'CANCELLED', 'EXPIRED'].includes(order.status)) {
      throw new ConflictException('Cette commande ne peut plus être relancée.');
    }

    const result = await this.rentalFulfillment.retry(order.id);
    await this.audit(auth, order.customerId, order.id, 'ADMIN_RENTAL_PROVISIONING_RETRIED', { outcome: result.outcome, by: auth.userId });
    return result;
  }

  /** Admin recovery for a rental whose renewal could not be debited. */
  async adminRetryRenewal(auth: AuthContext, orderIdInput: string) {
    assertAdminRole(auth);
    if (!this.rentalBilling) throw new ConflictException('La gestion des locations n’est pas disponible.');
    const orderId = normalizeUuid(orderIdInput, 'orderId');
    const order = await this.prisma.order.findUnique({ where: { id: orderId }, select: { id: true, kind: true, customerId: true } });
    if (!order || order.kind !== 'RENTAL') throw new NotFoundException('Location introuvable.');

    const result = await this.rentalBilling.retryRenewal(order.id);
    await this.audit(auth, order.customerId, order.id, 'ADMIN_RENTAL_RENEWAL_RETRIED', { outcome: result.outcome, by: auth.userId });
    return result;
  }

  // ── Internal helpers ───────────────────────────────────────────────────────

  private assertReplayOrder(
    order: Order & { items: OrderItem[]; orderEvents?: OrderEvent[] },
    expected: { kind: Order['kind']; currency: string; itemId: string },
  ): void {
    const metadata = isRecord(order.metadata) ? order.metadata : {};
    const itemId = expected.kind === 'INSTANT' ? metadata.catalogItemId : metadata.providerNumberId;
    if (order.kind !== expected.kind || order.currency !== expected.currency || itemId !== expected.itemId) {
      throw new ConflictException('Cette clé d’idempotence est déjà utilisée pour une autre commande.');
    }
  }

  private adminSnapshot(order: Order & { items: OrderItem[]; orderEvents?: OrderEvent[] }): OrderSnapshot {
    return {
      ...this.snapshot(order),
      provider: order.provider,
      providerReference: order.providerReference,
      timeline: (order.orderEvents ?? []).map((event) => ({
        fromStatus: event.fromStatus,
        toStatus: event.toStatus,
        detail: event.detail,
        createdAt: event.createdAt.toISOString(),
      })),
    };
  }

  private snapshot(order: Order & { items: OrderItem[]; orderEvents?: OrderEvent[] }): OrderSnapshot {
    return {
      id: order.id,
      orderNumber: order.orderNumber,
      customerId: order.customerId,
      kind: order.kind,
      status: order.status,
      currency: order.currency,
      subtotal: formatCents(centsFromDb(order.subtotal)),
      tax: formatCents(centsFromDb(order.tax)),
      total: formatCents(centsFromDb(order.total)),
      // Customer-facing order responses never reveal the underlying number
      // provider or its reference. Admin endpoints use `adminSnapshot`.
      provider: null,
      providerReference: null,
      expiresAt: order.expiresAt?.toISOString() ?? null,
      paidAt: order.paidAt?.toISOString() ?? null,
      fulfilledAt: order.fulfilledAt?.toISOString() ?? null,
      createdAt: order.createdAt.toISOString(),
      updatedAt: order.updatedAt.toISOString(),
      items: order.items.map((item): OrderItemSnapshot => ({
        id: item.id,
        kind: item.kind,
        description: item.description,
        quantity: item.quantity,
        unitAmount: formatCents(centsFromDb(item.unitAmount)),
        totalAmount: formatCents(centsFromDb(item.totalAmount)),
        currency: item.currency,
      })),
      timeline: (order.orderEvents ?? []).map((event) => ({
        fromStatus: event.fromStatus,
        toStatus: event.toStatus,
        // Raw event detail can contain provider references (for example a
        // provider order id). Customers only receive the neutral reason.
        detail: publicTimelineDetail(event.detail),
        createdAt: event.createdAt.toISOString(),
      })),
    };
  }

  private async audit(
    auth: AuthContext,
    customerId: string,
    orderId: string,
    action: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        actorId: auth.userId,
        customerId,
        action,
        targetType: 'ORDER',
        targetId: orderId,
        metadata: metadata as Prisma.InputJsonValue,
      },
    });
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function objectInput(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new BadRequestException('Corps de requête invalide.');
  }
  return value as Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error
    && (error as { code?: unknown }).code === 'P2002';
}

function mergeMetadata(value: unknown, patch: Record<string, unknown>): Prisma.InputJsonValue {
  const base = isRecord(value) ? value : {};
  return { ...base, ...patch } as Prisma.InputJsonValue;
}

function publicTimelineDetail(value: unknown): { reason: string } | null {
  if (!isRecord(value) || typeof value.reason !== 'string') return null;
  return { reason: value.reason };
}

function positiveInt(value: unknown, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const n = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n >= 1 ? n : fallback;
}

const ORDER_KINDS = ['INSTANT', 'RENTAL'] as const;
const ORDER_STATUSES = ['AWAITING_PAYMENT', 'PAID', 'PROVISIONING', 'FULFILLED', 'FAILED', 'CANCELLED', 'EXPIRED', 'REFUNDED'] as const;

function readOrderKind(value: unknown): (typeof ORDER_KINDS)[number] | undefined {
  if (value === undefined || value === '') return undefined;
  const kind = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!(ORDER_KINDS as readonly string[]).includes(kind)) {
    throw new BadRequestException('Filtre de type de commande invalide.');
  }
  return kind as (typeof ORDER_KINDS)[number];
}

function readOrderStatus(value: unknown): (typeof ORDER_STATUSES)[number] | undefined {
  if (value === undefined || value === '') return undefined;
  const status = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!(ORDER_STATUSES as readonly string[]).includes(status)) {
    throw new BadRequestException('Filtre de statut de commande invalide.');
  }
  return status as (typeof ORDER_STATUSES)[number];
}

const ADMIN_ROLES = new Set(['SUPER_ADMIN', 'ADMIN', 'SUPPORT']);

function assertAdminRole(auth: AuthContext): void {
  if (!auth.globalRoles.some((r) => ADMIN_ROLES.has(r))) {
    throw new ForbiddenException('Accès administrateur requis.');
  }
}

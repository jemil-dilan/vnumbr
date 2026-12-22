import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client.js';
import { AuthContext } from '../auth/auth.types.js';
import { requireTenant } from '../common/tenant.js';
import { displayCurrency } from '../common/display-currency.js';
import { config } from '../config/configuration.js';
import { FxService } from '../integrations/fx/fx.service.js';
import { normalizeUuid } from '../wallet/money.js';
import { PrismaService } from '../prisma/prisma.service.js';

type QuickActionTone = 'primary' | 'secondary' | 'warning';

const NUMBER_STATUSES = ['RESERVED', 'PENDING_PAYMENT', 'PENDING_DOCUMENTATION', 'ACTIVE', 'PAUSED', 'SUSPENDED', 'EXPIRED', 'CANCELLED', 'RELEASED'] as const;
const KYC_DOCUMENT_TYPES = ['IDENTITY', 'ADDRESS_PROOF'] as const;
const KYC_PROVIDER_NAME = 'DIDWW';

@Injectable()
export class CustomerService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly fx: FxService,
  ) {}

  /**
   * M6-01 account summary: everything the dashboard needs in one request.
   * Every query is scoped by the session tenant, never by a client id.
   */
  async summary(auth: AuthContext) {
    const tenant = requireTenant(auth);
    const customerId = tenant.customerId;

    const [customer, walletRow, activeRentalRows, paymentDue, orders, notifications, unreadNotifications, activeNumbers, deliveredCodes, totalOrders] = await Promise.all([
      this.prisma.customer.findFirst({
        where: { id: customerId, status: 'ACTIVE' },
        select: { id: true, name: true, countryCode: true, billingEmail: true, preferredCurrency: true },
      }),
      this.prisma.wallet.findUnique({ where: { customerId: tenant.customerId } }),
      this.prisma.rentalSubscription.findMany({
        where: { ...tenant.filter, status: 'ACTIVE' },
        orderBy: { periodEnd: 'asc' },
        include: {
          assignment: { include: { phoneNumber: { select: { phoneE164: true, countryCode: true, capabilities: true } } } },
        },
      }),
      this.prisma.rentalSubscription.findFirst({
        where: { ...tenant.filter, status: 'PAYMENT_DUE' },
        orderBy: { periodEnd: 'asc' },
        select: { orderId: true, assignment: { select: { phoneNumber: { select: { phoneE164: true } } } } },
      }),
      this.prisma.order.findMany({
        where: tenant.filter,
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, orderNumber: true, kind: true, status: true, total: true, currency: true, createdAt: true },
      }),
      this.prisma.notification.findMany({
        where: tenant.filter,
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, kind: true, title: true, body: true, readAt: true, createdAt: true },
      }),
      this.prisma.notification.count({ where: { ...tenant.filter, readAt: null } }),
      this.prisma.numberAssignment.count({ where: { ...tenant.filter, status: 'ACTIVE' } }),
      this.prisma.instantOrder.count({ where: { ...tenant.filter, status: 'CODE_RECEIVED' } }),
      this.prisma.order.count({ where: tenant.filter }),
    ]);

    if (!customer) throw new ForbiddenException('Cet espace client n’est pas actif.');

    const preferredCurrency = displayCurrency(customer.preferredCurrency);
    // D-019: single EUR wallet per customer. Convert to display currency.
    let walletAvailable = walletRow ? walletRow.available.toFixed(2) : '0.00';
    let walletReserved = walletRow ? walletRow.reserved.toFixed(2) : '0.00';
    let walletCurrency = walletRow?.currency ?? 'EUR';
    if (preferredCurrency !== walletCurrency) {
      const [convAvailable, convReserved] = await Promise.all([
        this.fx.convertCents(
          BigInt(Math.round(Number(walletAvailable) * 100)),
          walletCurrency,
          preferredCurrency,
        ),
        this.fx.convertCents(
          BigInt(Math.round(Number(walletReserved) * 100)),
          walletCurrency,
          preferredCurrency,
        ),
      ]);
      walletAvailable = (Number(convAvailable.centsOut) / 100).toFixed(2);
      walletReserved = (Number(convReserved.centsOut) / 100).toFixed(2);
      walletCurrency = preferredCurrency;
    }
    const wallets = [{
      currency: walletCurrency,
      available: walletAvailable,
      reserved: walletReserved,
      exists: Boolean(walletRow),
    }];
    const walletFunded = Number(walletAvailable) > 0 || Number(walletReserved) > 0;

    const activeRentals = activeRentalRows.map((rental) => ({
      id: rental.id,
      orderId: rental.orderId,
      status: rental.status,
      phoneE164: rental.assignment.phoneNumber.phoneE164,
      countryCode: rental.assignment.phoneNumber.countryCode,
      capabilities: rental.assignment.phoneNumber.capabilities,
      price: rental.price.toFixed(2),
      currency: rental.currency,
      periodEnd: rental.periodEnd,
      cancelAtPeriodEnd: rental.cancelAtPeriodEnd,
      graceEndsAt: rental.graceEndsAt,
    }));

    const onboardingSteps = [
      { key: 'workspace', label: 'Espace client créé', done: true },
      { key: 'wallet', label: 'Portefeuille rechargé', done: walletFunded },
      { key: 'first_order', label: 'Première commande passée', done: totalOrders > 0 },
      { key: 'first_number', label: 'Premier numéro activé', done: activeNumbers > 0 || deliveredCodes > 0 },
    ];
    const onboardingCompleted = onboardingSteps.filter((step) => step.done).length;

    const quickActions: Array<{ key: string; label: string; href: string; tone: QuickActionTone }> = [];
    if (paymentDue?.orderId) {
      quickActions.push({
        key: 'pay_rental',
        label: `Régler le renouvellement${paymentDue.assignment.phoneNumber.phoneE164 ? ` de ${paymentDue.assignment.phoneNumber.phoneE164}` : ''}`,
        href: `/account/orders/${encodeURIComponent(paymentDue.orderId)}`,
        tone: 'warning',
      });
    }
    if (!walletFunded) {
      quickActions.push({ key: 'top_up', label: 'Recharger mon portefeuille', href: '/account/wallet', tone: 'primary' });
    }
    if (totalOrders === 0) {
      quickActions.push({ key: 'first_instant', label: 'Recevoir un code', href: '/numbers', tone: 'primary' });
      quickActions.push({ key: 'first_rental', label: 'Louer un numéro', href: '/rent', tone: 'secondary' });
    } else {
      quickActions.push({ key: 'instant', label: 'Recevoir un code', href: '/numbers', tone: 'secondary' });
      quickActions.push({ key: 'rental', label: 'Louer un numéro', href: '/rent', tone: 'secondary' });
    }

    return {
      customer,
      displayCurrency: preferredCurrency,
      wallets,
      counts: {
        activeNumbers,
        activeRentals: activeRentals.length,
        unreadNotifications,
      },
      activeRentals,
      recentOrders: orders.map((order) => ({
        id: order.id,
        orderNumber: order.orderNumber,
        kind: order.kind,
        status: order.status,
        total: order.total.toFixed(2),
        currency: order.currency,
        createdAt: order.createdAt,
      })),
      notifications,
      onboarding: {
        completed: onboardingCompleted,
        total: onboardingSteps.length,
        steps: onboardingSteps,
      },
      quickActions: quickActions.slice(0, 4),
    };
  }

  /**
   * Persist the display currency chosen by the customer. Only a supported
   * currency is accepted; the platform default applies when unset.
   */
  async updatePreferences(auth: AuthContext, input: unknown): Promise<{ displayCurrency: string }> {
    const tenant = requireTenant(auth);
    const body = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {};
    const raw = typeof body.currency === 'string' ? body.currency.trim().toUpperCase() : '';
    if (!raw || !config.supportedCurrencies.includes(raw)) {
      throw new BadRequestException('Devise non prise en charge.');
    }
    const updated = await this.prisma.customer.updateMany({
      where: { id: tenant.customerId, status: 'ACTIVE' },
      data: { preferredCurrency: raw },
    });
    if (updated.count !== 1) throw new ForbiddenException('Cet espace client n’est pas actif.');
    await this.prisma.auditLog.create({
      data: {
        actorId: auth.userId,
        customerId: tenant.customerId,
        action: 'CUSTOMER_DISPLAY_CURRENCY_SET',
        targetType: 'CUSTOMER',
        targetId: tenant.customerId,
        metadata: { currency: raw },
      },
    });
    return { displayCurrency: raw };
  }

  /**
   * M6-02 number list: every assignment owned by the session tenant, with the
   * latest rental attached. Filters are validated so a bad query returns 400
   * instead of a silently empty page.
   */
  async numbers(auth: AuthContext, query: Record<string, unknown>) {
    const tenant = requireTenant(auth);
    const { page, pageSize } = readPagination(query);
    const status = readNumberStatus(query.status);
    const countryCode = readCountryCode(query.country);
    const search = typeof query.q === 'string' ? query.q.replace(/\D/g, '') : '';

    const phoneNumberFilter: Prisma.PhoneNumberWhereInput = {};
    if (countryCode) phoneNumberFilter.countryCode = countryCode;
    if (search) phoneNumberFilter.phoneE164 = { contains: search };

    const where: Prisma.NumberAssignmentWhereInput = {
      customerId: tenant.customerId,
      ...(status ? { status } : {}),
      ...(Object.keys(phoneNumberFilter).length ? { phoneNumber: phoneNumberFilter } : {}),
    };

    const [total, items] = await Promise.all([
      this.prisma.numberAssignment.count({ where }),
      this.prisma.numberAssignment.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          phoneNumber: { select: { phoneE164: true, countryCode: true, type: true, capabilities: true } },
          rentals: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            select: {
              id: true,
              status: true,
              orderId: true,
              price: true,
              currency: true,
              periodStart: true,
              periodEnd: true,
              cancelAtPeriodEnd: true,
              graceEndsAt: true,
              order: { select: { orderNumber: true } },
            },
          },
        },
      }),
    ]);

    return {
      items: items.map((assignment) => {
        const rental = assignment.rentals[0] ?? null;
        return {
          id: assignment.id,
          phoneE164: assignment.phoneNumber.phoneE164,
          countryCode: assignment.phoneNumber.countryCode,
          type: assignment.phoneNumber.type,
          capabilities: assignment.phoneNumber.capabilities,
          status: assignment.status,
          assignedAt: assignment.assignedAt?.toISOString() ?? null,
          releasedAt: assignment.releasedAt?.toISOString() ?? null,
          rental: rental ? {
            id: rental.id,
            status: rental.status,
            orderId: rental.orderId,
            orderNumber: rental.order?.orderNumber ?? null,
            price: rental.price.toFixed(2),
            currency: rental.currency,
            periodStart: rental.periodStart?.toISOString() ?? null,
            periodEnd: rental.periodEnd?.toISOString() ?? null,
            cancelAtPeriodEnd: rental.cancelAtPeriodEnd,
            graceEndsAt: rental.graceEndsAt?.toISOString() ?? null,
          } : null,
        };
      }),
      page,
      pageSize,
      total,
    };
  }

  /** M6-02 number detail: number, rental, order, verification and latest invoice. */
  async numberDetail(auth: AuthContext, numberIdInput: unknown) {
    const tenant = requireTenant(auth);
    const numberId = normalizeUuid(numberIdInput, 'numberId');
    const assignment = await this.prisma.numberAssignment.findFirst({
      where: { id: numberId, customerId: tenant.customerId },
      include: {
        phoneNumber: {
          select: {
            phoneE164: true,
            countryCode: true,
            type: true,
            capabilities: true,
            providerNumber: { select: { id: true, registrationRequired: true } },
          },
        },
        rentals: {
          orderBy: { createdAt: 'desc' },
          include: { order: { select: { id: true, orderNumber: true, status: true } } },
        },
      },
    });
    if (!assignment) throw new NotFoundException('Numéro introuvable.');

    const latest = assignment.rentals[0] ?? null;
    const registrationRequired = assignment.phoneNumber.providerNumber.registrationRequired;
    const [verification, invoice] = await Promise.all([
      registrationRequired
        ? this.prisma.verificationCase.findUnique({
            where: {
              customerId_countryCode_providerName: {
                customerId: tenant.customerId,
                countryCode: assignment.phoneNumber.countryCode,
                providerName: KYC_PROVIDER_NAME,
              },
            },
            include: {
              documents: {
                orderBy: { createdAt: 'desc' },
                select: { documentType: true, status: true, rejectionReason: true, createdAt: true },
              },
            },
          })
        : null,
      latest?.orderId
        ? this.prisma.invoice.findFirst({
            where: { customerId: tenant.customerId, orderId: latest.orderId },
            orderBy: { issuedAt: 'desc' },
            select: { id: true, invoiceNumber: true, status: true, total: true, currency: true, issuedAt: true },
          })
        : null,
    ]);

    return {
      id: assignment.id,
      phoneE164: assignment.phoneNumber.phoneE164,
      countryCode: assignment.phoneNumber.countryCode,
      type: assignment.phoneNumber.type,
      capabilities: assignment.phoneNumber.capabilities,
      providerNumberId: assignment.phoneNumber.providerNumber.id,
      status: assignment.status,
      assignedAt: assignment.assignedAt?.toISOString() ?? null,
      releasedAt: assignment.releasedAt?.toISOString() ?? null,
      reservationExpiresAt: assignment.reservationExpiresAt?.toISOString() ?? null,
      rental: latest ? {
        id: latest.id,
        status: latest.status,
        orderId: latest.orderId,
        price: latest.price.toFixed(2),
        setupAmount: latest.setupAmount.toFixed(2),
        currency: latest.currency,
        termMonths: latest.termMonths,
        periodStart: latest.periodStart?.toISOString() ?? null,
        periodEnd: latest.periodEnd?.toISOString() ?? null,
        graceEndsAt: latest.graceEndsAt?.toISOString() ?? null,
        releaseAt: latest.releaseAt?.toISOString() ?? null,
        lastRenewedAt: latest.lastRenewedAt?.toISOString() ?? null,
        lastRenewalError: latest.lastRenewalError,
        cancelAtPeriodEnd: latest.cancelAtPeriodEnd,
        failureCode: latest.failureCode,
      } : null,
      order: latest?.order ? {
        id: latest.order.id,
        orderNumber: latest.order.orderNumber,
        status: latest.order.status,
      } : null,
      kyc: registrationRequired ? {
        required: true,
        status: verification?.status ?? null,
        decidedAt: verification?.decidedAt?.toISOString() ?? null,
        requiredDocumentTypes: verification?.requiredDocumentTypes ?? [...KYC_DOCUMENT_TYPES],
        documents: (verification?.documents ?? []).map((document) => ({
          documentType: document.documentType,
          status: document.status,
          rejectionReason: document.rejectionReason,
          createdAt: document.createdAt.toISOString(),
        })),
      } : {
        required: false,
        status: null,
        decidedAt: null,
        requiredDocumentTypes: [],
        documents: [],
      },
      invoice: invoice ? {
        id: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        status: invoice.status,
        total: invoice.total.toFixed(2),
        currency: invoice.currency,
        issuedAt: invoice.issuedAt.toISOString(),
      } : null,
    };
  }

  async dashboard(auth: AuthContext) {
    // The scope comes from the session only. A `?customerId=` query or body
    // field is never read here.
    const tenant = requireTenant(auth);
    const customerId = tenant.customerId;
    const [customer, assignments, transactions, unreadNotifications, activeNumbers] = await Promise.all([
      this.prisma.customer.findFirst({
        where: { id: customerId, status: 'ACTIVE' },
        select: { id: true, name: true, status: true, countryCode: true, billingEmail: true },
      }),
      this.prisma.numberAssignment.findMany({
        where: { ...tenant.filter, status: 'ACTIVE' },
        orderBy: { assignedAt: 'desc' },
        select: {
          id: true,
          assignedAt: true,
          phoneNumber: { select: { phoneE164: true, countryCode: true, capabilities: true } },
          rentals: {
            where: { status: 'ACTIVE' },
            orderBy: { periodEnd: 'desc' },
            take: 1,
            select: { periodEnd: true, cancelAtPeriodEnd: true },
          },
        },
      }),
      this.prisma.payment.findMany({
        where: tenant.filter,
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, amount: true, currency: true, status: true, createdAt: true, invoice: { select: { invoiceNumber: true } } },
      }),
      this.prisma.notification.count({ where: { ...tenant.filter, readAt: null } }),
      this.prisma.numberAssignment.count({ where: { ...tenant.filter, status: 'ACTIVE' } }),
    ]);

    if (!customer || customer.status !== 'ACTIVE') throw new ForbiddenException('Cet espace client n’est pas actif.');
    return {
      customer,
      counts: {
        activeNumbers,
        unreadNotifications,
      },
      numbers: assignments.map((assignment) => ({
        phoneE164: assignment.phoneNumber.phoneE164,
        countryCode: assignment.phoneNumber.countryCode,
        capabilities: assignment.phoneNumber.capabilities,
        assignedAt: assignment.assignedAt,
        rentalPeriodEnd: assignment.rentals[0]?.periodEnd ?? null,
        cancellationScheduled: assignment.rentals[0]?.cancelAtPeriodEnd ?? false,
      })),
      recentTransactions: transactions.map((transaction) => ({
        id: transaction.id,
        amount: transaction.amount.toFixed(2),
        currency: transaction.currency,
        status: transaction.status,
        createdAt: transaction.createdAt,
        invoiceNumber: transaction.invoice?.invoiceNumber ?? null,
      })),
    };
  }
}

function readPagination(query: Record<string, unknown>): { page: number; pageSize: number } {
  const page = readPositiveInt(query.page, 1);
  const pageSize = Math.min(readPositiveInt(query.pageSize, 20), 100);
  return { page, pageSize };
}

function readPositiveInt(value: unknown, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = typeof value === 'string' || typeof value === 'number' ? Number(value) : NaN;
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : fallback;
}

function readNumberStatus(value: unknown): (typeof NUMBER_STATUSES)[number] | undefined {
  if (value === undefined || value === '') return undefined;
  const status = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!(NUMBER_STATUSES as readonly string[]).includes(status)) {
    throw new BadRequestException('Filtre de statut invalide.');
  }
  return status as (typeof NUMBER_STATUSES)[number];
}

function readCountryCode(value: unknown): string | undefined {
  if (value === undefined || value === '') return undefined;
  const country = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!/^[A-Z]{2}$/.test(country)) {
    throw new BadRequestException('Filtre de pays invalide.');
  }
  return country;
}

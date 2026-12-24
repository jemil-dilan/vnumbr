import { randomUUID } from 'node:crypto';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import type { AuthContext } from '../auth/auth.types.js';
import { config } from '../config/configuration.js';
import { InvoicesService } from '../invoices/invoices.service.js';
import { NotificationsService } from '../notifications/notifications.service.js';
import type { Payment, Prisma } from '../generated/prisma/client.js';
import { requireTenant } from '../common/tenant.js';
import { PrismaService } from '../prisma/prisma.service.js';
import {
  centsFromDb,
  formatCents,
  normalizeAmountForCurrency,
  normalizeCurrency,
  normalizeIdempotencyKey,
  normalizeUuid,
  parseCents,
} from '../wallet/money.js';
import { FxService } from '../integrations/fx/fx.service.js';
import { WalletService } from '../wallet/wallet.service.js';
import type { WalletSnapshot } from '../wallet/wallet.types.js';
import { PaymentProvidersService } from './payment-providers.service.js';
import { assertVerificationMatches } from './payment-verification.js';

export interface PaymentSnapshot {
  id: string;
  provider: string;
  reference: string | null;
  status: string;
  amount: string;
  currency: string;
  method: string;
  purpose: string;
  checkoutUrl: string | null;
  failureCode: string | null;
  createdAt: string;
  paidAt: string | null;
}

export interface CreatedPayment {
  payment: PaymentSnapshot;
  checkoutUrl: string | null;
}

export interface VerifiedPayment {
  payment: PaymentSnapshot;
  wallet: WalletSnapshot | null;
  credited: boolean;
}

interface TopUpInput {
  provider?: unknown;
  currency?: unknown;
  amount?: unknown;
  phone?: unknown;
  idempotencyKey?: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalPhone(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new BadRequestException('Numéro de téléphone invalide.');
  const phone = value.trim();
  if (!/^\+?[0-9 ()-]{6,24}$/.test(phone)) throw new BadRequestException('Numéro de téléphone invalide.');
  return phone;
}

function mergeMetadata(value: unknown, patch: Record<string, unknown>): Prisma.InputJsonValue {
  const base = isRecord(value) ? value : {};
  return { ...base, ...patch } as Prisma.InputJsonValue;
}

function checkoutUrlFrom(metadata: unknown): string | null {
  return isRecord(metadata) && typeof metadata.checkoutUrl === 'string' ? metadata.checkoutUrl : null;
}

/**
 * Top-up orchestration. The provider is only a confirmation source: the wallet
 * is credited after a server-side verification whose amount and currency match
 * the local payment. The browser return URL is never trusted.
 */
@Injectable()
export class PaymentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly wallet: WalletService,
    private readonly providers: PaymentProvidersService,
    private readonly invoices: InvoicesService,
    private readonly notifications: NotificationsService,
    private readonly fx: FxService,
  ) {}

  methods(currency: unknown) {
    return this.providers.methods(currency);
  }

  /** One in-app top-up event per invoice, even when verification is retried. */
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

  async createTopUp(auth: AuthContext, input: TopUpInput): Promise<CreatedPayment> {
    const tenant = requireTenant(auth);
    const displayCurrency = normalizeCurrency(input.currency);
    const displayAmount = normalizeAmountForCurrency(input.amount, displayCurrency);
    const phone = optionalPhone(input.phone);
    const { provider, adapter, method, nativeCurrencies } = this.providers.resolve(input.provider);

    // Determine the provider's native currency for this payment.
    // If the display currency is supported natively, use it directly.
    // Otherwise, convert to the first native currency.
    let providerCurrency: string;
    let providerAmount: string;
    let fxRate: string | null = null;

    if (nativeCurrencies.includes('*') || nativeCurrencies.includes(displayCurrency)) {
      // Provider supports the display currency natively
      providerCurrency = displayCurrency;
      providerAmount = displayAmount;
    } else {
      // Convert to the provider's first native currency
      providerCurrency = nativeCurrencies[0]!;
      const displayCents = parseCents(displayAmount);
      const conversion = await this.fx.convertCents(displayCents, displayCurrency, providerCurrency);
      // XAF has no subunits — CinetPay requires integer amounts (ending in .00)
      if (providerCurrency === 'XAF') {
        const roundedCents = (conversion.centsOut + 50n) / 100n * 100n;
        providerAmount = formatCents(roundedCents);
      } else {
        providerAmount = formatCents(conversion.centsOut);
      }
      fxRate = conversion.rate;
    }

    const requestedKey = input.idempotencyKey === undefined || input.idempotencyKey === ''
      ? null
      : normalizeIdempotencyKey(input.idempotencyKey);

    if (requestedKey) {
      const existing = await this.prisma.payment.findUnique({ where: { idempotencyKey: requestedKey } });
      if (existing) return this.replayTopUp(existing, tenant.customerId, provider, displayCurrency, displayAmount);
    }

    const [customer, user] = await Promise.all([
      this.prisma.customer.findFirst({
        where: { id: tenant.customerId, status: 'ACTIVE' },
        select: { id: true, name: true, billingEmail: true },
      }),
      this.prisma.user.findUnique({ where: { id: auth.userId }, select: { email: true } }),
    ]);
    if (!customer) throw new ForbiddenException('Cet espace client n’est pas actif.');
    if (!user) throw new UnauthorizedException('Session invalide.');

    const paymentId = randomUUID();
    const idempotencyKey = requestedKey ?? `topup:${paymentId}`;
    const checkoutUrlBase = `${config.webOrigin.replace(/\/+$/, '')}/account/payment/return`;

    let intent;
    try {
      intent = await adapter.createIntent({
        paymentId,
        amount: providerAmount,
        currency: providerCurrency,
        description: `Rechargement du portefeuille ${displayCurrency}`,
        customer: {
          id: customer.id,
          name: customer.name,
          email: customer.billingEmail ?? user.email,
          phone,
        },
        returnUrl: `${checkoutUrlBase}?paymentId=${paymentId}`,
        notifyUrl: `${config.apiPublicUrl}/api/v1/payments/webhooks/${provider}`,
        metadata: { vnumber_payment_id: paymentId },
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new BadGatewayException('Le paiement n’a pas pu être initialisé.');
    }

    let payment;
    try {
      payment = await this.prisma.payment.create({
        data: {
          id: paymentId,
          customerId: tenant.customerId,
          purpose: 'TOP_UP',
          provider,
          providerReference: intent.reference,
          idempotencyKey,
          status: 'PENDING',
          // Store provider amount/currency in amount/currency
          amount: providerAmount,
          currency: providerCurrency,
          method,
          metadata: {
            checkoutUrl: intent.checkoutUrl,
            providerStatus: intent.status,
            // Store original display amount/currency for wallet credit
            originalAmount: displayAmount,
            originalCurrency: displayCurrency,
            fxRate,
          },
        },
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        const existing = await this.prisma.payment.findUnique({ where: { idempotencyKey } });
        if (existing) return this.replayTopUp(existing, tenant.customerId, provider, displayCurrency, displayAmount);
      }
      throw error;
    }

    await this.audit(auth, tenant.customerId, payment.id, 'PAYMENT_TOPUP_CREATED', {
      provider,
      currency: displayCurrency,
      amount: displayAmount,
      providerCurrency,
      providerAmount,
    });

    return { payment: this.snapshot(payment), checkoutUrl: intent.checkoutUrl };
  }

  /** Local state only; never calls the provider. */
  async getPayment(auth: AuthContext, paymentIdInput: unknown): Promise<PaymentSnapshot> {
    const tenant = requireTenant(auth);
    const paymentId = normalizeUuid(paymentIdInput, 'paymentId');
    const payment = await this.prisma.payment.findFirst({
      where: { id: paymentId, customerId: tenant.customerId, purpose: 'TOP_UP' },
    });
    if (!payment) throw new NotFoundException('Paiement introuvable.');
    return this.snapshot(payment);
  }

  /**
   * Re-checks the payment with the provider and credits the wallet once. This is
   * the only path that adds top-up money; it is safe to call repeatedly.
   */
  async verifyTopUp(auth: AuthContext, paymentIdInput: unknown): Promise<VerifiedPayment> {
    const tenant = requireTenant(auth);
    const paymentId = normalizeUuid(paymentIdInput, 'paymentId');
    const payment = await this.prisma.payment.findFirst({
      where: { id: paymentId, customerId: tenant.customerId, purpose: 'TOP_UP' },
    });
    if (!payment) throw new NotFoundException('Paiement introuvable.');

    if (payment.status === 'SUCCEEDED' || payment.status === 'REFUNDED' || payment.status === 'PARTIALLY_REFUNDED') {
      return {
        payment: this.snapshot(payment),
        wallet: (await this.wallet.getWallet(tenant.customerId)).wallet,
        credited: false,
      };
    }

    const adapter = this.providers.adapterFor(payment.provider);
    if (!adapter) throw new ServiceUnavailableException('Le moyen de paiement choisi n’est plus disponible.');
    if (!adapter.isConfigured()) throw new ServiceUnavailableException('Le moyen de paiement choisi n’est pas disponible pour le moment.');

    const reference = payment.providerReference ?? payment.id;
    let verification;
    try {
      verification = await adapter.verifyPayment(reference);
    } catch (error) {
      if (error instanceof HttpException) throw error;
      throw new BadGatewayException('La confirmation du paiement n’a pas pu être obtenue.');
    }

    try {
      assertVerificationMatches(payment, verification);
    } catch (error) {
      await this.recordFailure(auth, payment, 'AMOUNT_OR_CURRENCY_MISMATCH');
      throw error;
    }

    if (verification.status === 'FAILED') {
      const failed = await this.recordFailure(auth, payment, verification.failureCode ?? 'PROVIDER_DECLINED');
      return { payment: this.snapshot(failed), wallet: null, credited: false };
    }

    if (verification.status !== 'SUCCEEDED') {
      return {
        payment: this.snapshot(payment),
        wallet: (await this.wallet.getWallet(tenant.customerId)).wallet,
        credited: false,
      };
    }

    // Use original display amount/currency from metadata for wallet credit.
    // The wallet service converts to EUR (base currency) if needed.
    const metadata = payment.metadata as Record<string, unknown>;
    const originalAmount = typeof metadata.originalAmount === 'string'
      ? metadata.originalAmount
      : formatCents(centsFromDb(payment.amount));
    const originalCurrency = typeof metadata.originalCurrency === 'string'
      ? metadata.originalCurrency
      : payment.currency;

    const movement = await this.wallet.topUp({
      customerId: tenant.customerId,
      currency: originalCurrency,
      amount: originalAmount,
      idempotencyKey: paymentTopUpKey(payment.id),
      referenceType: 'PAYMENT',
      referenceId: payment.id,
    });

    // D-013: one invoice per successful top-up. Issued before the payment is
    // marked SUCCEEDED so a failure here is retried by a re-verification
    // instead of leaving a credited payment without its invoice.
    const invoice = await this.invoices.issueForTopUp({
      customerId: tenant.customerId,
      paymentId: payment.id,
      amount: originalAmount,
      currency: originalCurrency,
      provider: payment.provider,
      providerReference: verification.reference ?? null,
      paidAt: verification.paidAt ?? new Date(),
    });
    void this.invoices.emailIssuedBestEffort(invoice.id);
    await this.notifyTopUp(tenant.customerId, invoice.invoiceNumber, originalAmount, originalCurrency);

    const updated = await this.prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: 'SUCCEEDED',
        providerReference: verification.reference,
        failureCode: null,
        metadata: mergeMetadata(payment.metadata, {
          verifiedAt: new Date().toISOString(),
          paidAt: verification.paidAt?.toISOString() ?? null,
        }),
      },
    });

    await this.audit(auth, tenant.customerId, payment.id, 'PAYMENT_TOPUP_CREDITED', {
      provider: payment.provider,
      currency: originalCurrency,
      amount: originalAmount,
      walletVersion: movement.wallet.version,
    });

    return { payment: this.snapshot(updated), wallet: movement.wallet, credited: !movement.idempotent };
  }

  private replayTopUp(
    existing: Payment,
    customerId: string,
    provider: string,
    currency: string,
    amount: string,
  ): CreatedPayment {
    const same = existing.customerId === customerId
      && existing.provider === provider
      && existing.currency === currency
      && existing.purpose === 'TOP_UP'
      && formatCents(centsFromDb(existing.amount)) === amount;
    if (!same) throw new ConflictException('Cette clé d’idempotence a déjà été utilisée pour un autre paiement.');
    return { payment: this.snapshot(existing), checkoutUrl: checkoutUrlFrom(existing.metadata) };
  }

  private async recordFailure(auth: AuthContext, payment: Payment, failureCode: string) {
    const updated = await this.prisma.payment.update({
      where: { id: payment.id },
      data: {
        status: 'FAILED',
        failureCode: failureCode.slice(0, 120),
        metadata: mergeMetadata(payment.metadata, { failedAt: new Date().toISOString() }),
      },
    });
    await this.audit(auth, payment.customerId, payment.id, 'PAYMENT_TOPUP_FAILED', {
      provider: payment.provider,
      currency: payment.currency,
      amount: formatCents(centsFromDb(payment.amount)),
      failureCode: failureCode.slice(0, 120),
    });
    return updated;
  }

  private async audit(
    auth: AuthContext,
    customerId: string,
    paymentId: string,
    action: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        actorId: auth.userId,
        customerId,
        action,
        targetType: 'PAYMENT',
        targetId: paymentId,
        metadata: metadata as Prisma.InputJsonValue,
      },
    });
  }

  private snapshot(payment: Payment): PaymentSnapshot {
    const paidAt = isRecord(payment.metadata) && typeof payment.metadata.paidAt === 'string'
      ? payment.metadata.paidAt
      : null;
    return {
      id: payment.id,
      provider: payment.provider,
      reference: payment.providerReference,
      status: payment.status,
      amount: formatCents(centsFromDb(payment.amount)),
      currency: payment.currency,
      method: payment.method,
      purpose: payment.purpose,
      checkoutUrl: checkoutUrlFrom(payment.metadata),
      failureCode: payment.failureCode,
      createdAt: payment.createdAt.toISOString(),
      paidAt,
    };
  }
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: unknown }).code === 'P2002';
}

/** The wallet key that makes a provider confirmation credit at most once. */
export function paymentTopUpKey(paymentId: string): string {
  return `payment-topup:${paymentId}`;
}

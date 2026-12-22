import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  BadGatewayException,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type {
  CreatePaymentIntentInput,
  PaymentIntent,
  PaymentPort,
  PaymentPortStatus,
  PaymentVerification,
  PaymentWebhookEvent,
  RefundPaymentInput,
  RefundPaymentResult,
  WebhookHeaders,
} from '../ports/payment.port.js';
import { formatCents, parseCents } from '../../wallet/money.js';

/**
 * Stripe adapter.
 *
 * The card flow uses a Stripe Checkout Session: the session creates and owns a
 * PaymentIntent, and Stripe hosts the card form, so card data never touches
 * VNumber. Verification and refunds operate on the resulting PaymentIntent.
 * Only EUR and USD are enabled (D-005).
 *
 * The Stripe API is the standard public REST API (`https://api.stripe.com/v1`):
 * - POST /checkout/sessions
 * - GET  /checkout/sessions/:id?expand[]=payment_intent
 * - GET  /payment_intents/:id
 * - POST /refunds
 *
 * Sandbox confirmation is tracked by B-007; no key is required to import the
 * adapter or to run the fake-fetch tests.
 */

export interface StripeOptions {
  secretKey?: string;
  webhookSecret?: string;
  /** D-017: sync secret resolver (stored credentials first, env fallback). */
  resolveSecret?: (variable: string) => string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const DEFAULT_BASE_URL = 'https://api.stripe.com/v1';
const DEFAULT_TIMEOUT_MS = 15_000;
const SUPPORTED_CURRENCIES = new Set(['EUR', 'USD']);
const SIGNATURE_TOLERANCE_SECONDS = 300;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toMinorUnits(amount: string): number {
  const cents = parseCents(amount);
  const minor = Number(cents);
  if (!Number.isSafeInteger(minor)) throw new BadRequestException('Montant Stripe invalide.');
  return minor;
}

function fromMinorUnits(value: unknown): string {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) return '';
  return formatCents(BigInt(value));
}

function formEncode(data: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(data)) {
    if (value === undefined) continue;
    params.append(key, String(value));
  }
  return params.toString();
}

export class StripeAdapter implements PaymentPort {
  readonly name = 'stripe';
  private readonly secretKey: string;
  private readonly webhookSecret: string;
  private readonly resolveSecret?: (variable: string) => string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: StripeOptions = {}) {
    this.secretKey = options.secretKey ?? process.env.STRIPE_SECRET_KEY ?? '';
    this.webhookSecret = options.webhookSecret ?? process.env.STRIPE_WEBHOOK_SECRET ?? '';
    this.resolveSecret = options.resolveSecret;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  isConfigured(): boolean {
    return Boolean(this.currentSecret('STRIPE_SECRET_KEY') || this.secretKey);
  }

  /** Stored credential (D-017) first, then the captured environment value. */
  private currentSecret(variable: 'STRIPE_SECRET_KEY' | 'STRIPE_WEBHOOK_SECRET'): string {
    if (this.resolveSecret) return this.resolveSecret(variable);
    return variable === 'STRIPE_SECRET_KEY' ? this.secretKey : this.webhookSecret;
  }

  async createIntent(input: CreatePaymentIntentInput): Promise<PaymentIntent> {
    const currency = input.currency.toUpperCase();
    if (!SUPPORTED_CURRENCIES.has(currency)) {
      throw new BadRequestException(`Stripe n’est activé que pour EUR et USD, pas ${currency}.`);
    }
    if (!input.returnUrl) throw new BadRequestException('URL de retour Stripe manquante.');
    const amount = toMinorUnits(input.amount);
    const separator = input.returnUrl.includes('?') ? '&' : '?';
    const successUrl = `${input.returnUrl}${separator}stripe_session_id={CHECKOUT_SESSION_ID}`;

    const session = await this.request('POST', '/checkout/sessions', {
      mode: 'payment',
      'line_items[0][quantity]': 1,
      'line_items[0][price_data][currency]': currency.toLowerCase(),
      'line_items[0][price_data][unit_amount]': amount,
      'line_items[0][price_data][product_data][name]': input.description.slice(0, 200),
      success_url: successUrl,
      cancel_url: input.returnUrl,
      client_reference_id: input.paymentId,
      customer_email: input.customer.email,
      'metadata[vnumber_payment_id]': input.paymentId,
      'payment_intent_data[metadata][vnumber_payment_id]': input.paymentId,
      'payment_intent_data[description]': input.description.slice(0, 200),
    });

    const id = typeof session.id === 'string' ? session.id : '';
    const checkoutUrl = typeof session.url === 'string' ? session.url : null;
    if (!id || !checkoutUrl) throw new BadGatewayException('Stripe n’a pas renvoyé de lien de paiement.');
    const created = typeof session.created === 'number' ? new Date(session.created * 1000) : new Date();

    return {
      provider: this.name,
      reference: id,
      status: 'PENDING',
      amount: input.amount,
      currency,
      checkoutUrl,
      createdAt: created,
    };
  }

  async verifyPayment(reference: string): Promise<PaymentVerification> {
    if (!reference) throw new BadRequestException('Référence de paiement invalide.');
    if (reference.startsWith('pi_')) {
      const intent = await this.request('GET', `/payment_intents/${encodeURIComponent(reference)}`);
      return this.verificationFromIntent(reference, intent);
    }
    const session = await this.request(
      'GET',
      `/checkout/sessions/${encodeURIComponent(reference)}?expand[]=payment_intent`,
    );
    return this.verificationFromSession(reference, session);
  }

  async refund(input: RefundPaymentInput): Promise<RefundPaymentResult> {
    const amount = toMinorUnits(input.amount);
    let paymentIntentId = input.reference.startsWith('pi_') ? input.reference : '';
    let total: number | null = null;

    if (!paymentIntentId) {
      const session = await this.request(
        'GET',
        `/checkout/sessions/${encodeURIComponent(input.reference)}?expand[]=payment_intent`,
      );
      const intent = isRecord(session.payment_intent) ? session.payment_intent : null;
      paymentIntentId = typeof intent?.id === 'string' ? intent.id : '';
      total = typeof session.amount_total === 'number' ? session.amount_total : null;
    }
    if (!paymentIntentId) throw new BadGatewayException('Paiement Stripe introuvable pour ce remboursement.');

    const refund = await this.request('POST', '/refunds', {
      payment_intent: paymentIntentId,
      amount,
      reason: 'requested_by_customer',
    });
    if (refund.status !== 'succeeded') {
      throw new BadGatewayException('Le remboursement Stripe n’a pas abouti.');
    }
    if (total === null) {
      const intent = await this.request('GET', `/payment_intents/${encodeURIComponent(paymentIntentId)}`);
      total = typeof intent.amount === 'number' ? intent.amount : null;
    }
    const refunded = typeof refund.amount === 'number' ? refund.amount : amount;
    const currency = typeof refund.currency === 'string' ? refund.currency.toUpperCase() : '';
    return {
      provider: this.name,
      reference: input.reference,
      status: total !== null && refunded >= total ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
      amount: fromMinorUnits(refunded) || input.amount,
      currency,
    };
  }

  parseWebhook(payload: unknown, _headers: WebhookHeaders): PaymentWebhookEvent {
    if (!isRecord(payload)) throw new BadRequestException('Événement Stripe invalide.');
    const eventId = typeof payload.id === 'string' ? payload.id : '';
    const type = typeof payload.type === 'string' ? payload.type : '';
    if (!eventId || !type) throw new BadRequestException('Événement Stripe sans identifiant ou type.');
    const data = isRecord(payload.data) ? payload.data : {};
    const object = isRecord(data.object) ? data.object : {};
    return {
      provider: this.name,
      eventId,
      type,
      reference: typeof object.id === 'string' ? object.id : null,
      // Stripe events are not authoritative; M2-05 verifies server-side first.
      status: null,
      payload,
    };
  }

  /**
   * Verifies the `Stripe-Signature` header over the exact raw request body.
   * Fails closed when the raw body, the secret or a fresh timestamp is missing.
   */
  verifySignature(_payload: unknown, headers: WebhookHeaders, rawBody?: string | Buffer): boolean {
    const webhookSecret = this.currentSecret('STRIPE_WEBHOOK_SECRET');
    if (!webhookSecret || rawBody === undefined) return false;
    const header = headers['stripe-signature'] ?? headers['Stripe-Signature'];
    const value = Array.isArray(header) ? header[0] : header;
    if (typeof value !== 'string') return false;

    let timestamp = '';
    const signatures: string[] = [];
    for (const part of value.split(',')) {
      const [key, ...rest] = part.trim().split('=');
      const candidate = rest.join('=');
      if (key === 't') timestamp = candidate;
      if (key === 'v1' && candidate) signatures.push(candidate);
    }
    if (!timestamp || signatures.length === 0) return false;

    const seconds = Number(timestamp);
    if (!Number.isSafeInteger(seconds)) return false;
    if (Math.abs(Math.floor(Date.now() / 1000) - seconds) > SIGNATURE_TOLERANCE_SECONDS) return false;

    const body = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : rawBody;
    const expected = Buffer.from(
      createHmac('sha256', webhookSecret).update(`${timestamp}.${body}`).digest('hex'),
      'hex',
    );
    return signatures.some((signature) => {
      const candidate = Buffer.from(signature, 'hex');
      return candidate.length === expected.length && timingSafeEqual(candidate, expected);
    });
  }

  private verificationFromSession(reference: string, session: Record<string, unknown>): PaymentVerification {
    const intent = isRecord(session.payment_intent) ? session.payment_intent : null;
    const paymentStatus = String(session.payment_status ?? '');
    const sessionStatus = String(session.status ?? '');
    const intentStatus = String(intent?.status ?? '');

    let status: PaymentPortStatus = 'PENDING';
    let failureCode: string | null = null;
    if (paymentStatus === 'paid') status = 'SUCCEEDED';
    else if (sessionStatus === 'expired' || intentStatus === 'canceled') {
      status = 'FAILED';
      failureCode = sessionStatus === 'expired' ? 'CHECKOUT_EXPIRED' : 'PAYMENT_CANCELED';
    }
    const lastError = isRecord(intent?.last_payment_error) ? intent.last_payment_error : null;
    if (typeof lastError?.code === 'string') failureCode = lastError.code.slice(0, 120);

    const created = typeof intent?.created === 'number'
      ? intent.created
      : typeof session.created === 'number' ? session.created : null;

    return {
      provider: this.name,
      reference,
      status,
      amount: fromMinorUnits(session.amount_total),
      currency: typeof session.currency === 'string' ? session.currency.toUpperCase() : '',
      binding: 'PROVIDER_AMOUNT',
      paidAt: status === 'SUCCEEDED' && created !== null ? new Date(created * 1000) : null,
      failureCode,
    };
  }

  private verificationFromIntent(reference: string, intent: Record<string, unknown>): PaymentVerification {
    const intentStatus = String(intent.status ?? '');
    let status: PaymentPortStatus = 'PENDING';
    if (intentStatus === 'succeeded') status = 'SUCCEEDED';
    else if (intentStatus === 'canceled') status = 'FAILED';
    const lastError = isRecord(intent.last_payment_error) ? intent.last_payment_error : null;
    return {
      provider: this.name,
      reference,
      status,
      amount: fromMinorUnits(intent.amount),
      currency: typeof intent.currency === 'string' ? intent.currency.toUpperCase() : '',
      binding: 'PROVIDER_AMOUNT',
      paidAt: status === 'SUCCEEDED' && typeof intent.created === 'number' ? new Date(intent.created * 1000) : null,
      failureCode: typeof lastError?.code === 'string' ? lastError.code.slice(0, 120) : (status === 'FAILED' ? 'PAYMENT_CANCELED' : null),
    };
  }

  private async request(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, string | number | undefined>,
  ): Promise<Record<string, unknown>> {
    if (!this.isConfigured()) throw new ServiceUnavailableException('Stripe n’est pas configuré.');

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${this.currentSecret('STRIPE_SECRET_KEY')}`,
          accept: 'application/json',
          ...(body ? { 'content-type': 'application/x-www-form-urlencoded' } : {}),
        },
        body: body ? formEncode(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new BadGatewayException('Stripe est injoignable.');
    }

    const result = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const error = isRecord(result.error) ? result.error : {};
      const code = typeof error.code === 'string'
        ? error.code
        : typeof error.type === 'string' ? error.type : String(response.status);
      throw new BadGatewayException(`Stripe a refusé la requête (${code}).`);
    }
    return result;
  }
}

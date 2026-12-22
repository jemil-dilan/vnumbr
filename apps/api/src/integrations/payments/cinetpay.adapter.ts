import { createHash } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import {
  BadGatewayException,
  BadRequestException,
  NotImplementedException,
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

/**
 * CinetPay adapter — API v1.
 *
 * Contract verified against the official CinetPay v1 SDKs
 * (`cinetpay/cinetpay-js`, `cinetpay-python`, `cinetpay-go`, 2026-12-18):
 * - Sandbox base URL: https://api.cinetpay.net (keys prefixed `sk_test_`)
 * - Production base URL: https://api.cinetpay.co (keys prefixed `sk_live_`)
 * - POST /v1/oauth/login   exchanges api_key + api_password for a bearer token
 * - POST /v1/payment       initializes a hosted payment (Bearer token)
 * - GET  /v1/payment/:id   verifies by payment_token, transaction_id or
 *                          merchant_transaction_id (Bearer token)
 *
 * Credentials are sent only in the POST /v1/oauth/login JSON body. The access
 * token is cached in memory only (never persisted, logged, or exposed) and is
 * refreshed automatically on code 1003 / EXPIRED_TOKEN.
 *
 * Limitations kept explicit:
 * - Only XAF is enabled until the per-currency sandbox check is recorded
 *   (B-006). CinetPay v1 documents XOF, XAF, GNF, CDF and USD, not EUR.
 * - Refund is not implemented (HTTP 501): the v1 payment contract has no
 *   verified refund endpoint.
 * - The v1 status response returns code/status/merchant_transaction_id/
 *   transaction_id/user without amount, currency or payment date. Verification
 *   is therefore bound through the unique merchant transaction ID we generate
 *   for each local payment and send at initialization (max 30 chars). If the
 *   provider later echoes amount/currency, switch the binding back to
 *   PROVIDER_AMOUNT.
 * - Webhooks are not HMAC-signed. The body is untrusted and `verifyPayment`
 *   is always required server-side before crediting; `verifySignature`
 *   reports that no local HMAC exists.
 */

export interface CinetPayOptions {
  apiKey?: string;
  apiPassword?: string;
  /** D-017: sync secret resolver (stored credentials first, env fallback). */
  resolveSecret?: (variable: string) => string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

const SANDBOX_BASE_URL = 'https://api.cinetpay.net';
const PRODUCTION_BASE_URL = 'https://api.cinetpay.co';
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_TOKEN_TTL_SECONDS = 86_400;
const TOKEN_REFRESH_MARGIN_MS = 60_000;
// CinetPay's IP allow-list can include IPv4 only: the same account succeeds
// over IPv4 and returns HTTP 422 / code 2011 "This Ip is not withlisted" over
// IPv6. Bind every CinetPay socket to IPv4 so Node's resolver cannot pick AAAA.
const CINETPAY_IP_FAMILY = 4;

/**
 * Minimal fetch implementation for CinetPay that forces IPv4. It handles the
 * string bodies and response shapes used by the adapter; injected `fetchImpl`
 * instances (tests) are left untouched.
 */
export function createIpv4Fetch(): typeof fetch {
  const ipv4Fetch = (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response> =>
    new Promise<Response>((resolve, reject) => {
      let url: URL;
      try {
        const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        url = new URL(raw);
      } catch (error) {
        reject(error);
        return;
      }
      const method = init?.method ?? 'GET';
      const headers = new Headers(init?.headers);
      const body = typeof init?.body === 'string' ? init.body : undefined;
      if (body !== undefined && !headers.has('content-length')) {
        headers.set('content-length', String(Buffer.byteLength(body)));
      }
      const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
      const request = send(url, {
        method,
        family: CINETPAY_IP_FAMILY,
        headers: Object.fromEntries(headers.entries()),
        signal: init?.signal ?? undefined,
      }, (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer | string) => {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
        });
        response.on('error', reject);
        response.on('end', () => {
          const responseHeaders = new Headers();
          for (const [name, value] of Object.entries(response.headers)) {
            if (Array.isArray(value)) {
              for (const item of value) responseHeaders.append(name, item);
            } else if (value !== undefined) {
              responseHeaders.set(name, value);
            }
          }
          const status = response.statusCode ?? 500;
          const empty = status === 204 || status === 304 || method.toUpperCase() === 'HEAD';
          resolve(new Response(empty ? null : Buffer.concat(chunks), { status, headers: responseHeaders }));
        });
      });
      request.on('error', reject);
      if (body !== undefined) request.write(body);
      request.end();
    });
  return ipv4Fetch as typeof fetch;
}

const SUPPORTED_CURRENCIES = new Set(['XAF']);
const MIN_AMOUNT = 100;
const MAX_AMOUNT = 2_500_000;
const MAX_PROVIDER_URL_LENGTH = 120;
const MAX_MERCHANT_TRANSACTION_ID_LENGTH = 30;

const SUCCEEDED_STATUSES = new Set(['SUCCESS']);
const FAILED_STATUSES = new Set([
  'FAILED',
  'EXPIRED',
  'OTP_ERROR',
  'OTP_EXPIRED',
  'INSUFFICIENT_BALANCE',
  'USER_NOT_FOUND',
  'USER_IS_BLOCKED',
  'NOT_ALLOWED',
  'OPERATION_ERROR',
  'TRANSACTION_EXIST',
]);
const PENDING_STATUSES = new Set(['INITIATED', 'PENDING']);

const STATUS_BY_CODE: Record<string, string> = {
  '100': 'SUCCESS',
  '1200': 'TRANSACTION_EXIST',
  '-1': 'OPERATION_ERROR',
  '2001': 'INITIATED',
  '2002': 'PENDING',
  '2003': 'EXPIRED',
  '2004': 'OTP_ERROR',
  '2005': 'INSUFFICIENT_BALANCE',
  '2006': 'USER_NOT_FOUND',
  '2007': 'USER_IS_BLOCKED',
  '2008': 'OTP_EXPIRED',
  '2010': 'FAILED',
  '2011': 'NOT_ALLOWED',
};

interface RawProviderResponse {
  httpStatus: number;
  ok: boolean;
  result: Record<string, unknown>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringField(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function upperString(value: unknown): string {
  return stringField(value).toUpperCase();
}

function providerCode(result: Record<string, unknown>): string {
  const value = result.code;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string') return value.trim();
  return '';
}

function isTokenExpired(result: Record<string, unknown>): boolean {
  return providerCode(result) === '1003' || upperString(result.status) === 'EXPIRED_TOKEN';
}

/**
 * Deterministically maps a local Payment UUID to CinetPay's 30-character
 * merchant_transaction_id limit while preserving all 128 bits of the UUID
 * (25 base-36 digits) behind a fixed `VN` prefix. Non-UUID inputs fall back to
 * a deterministic SHA-256 prefix.
 */
export function cinetpayMerchantTransactionId(paymentId: string): string {
  const trimmed = paymentId.trim();
  if (!trimmed) throw new BadRequestException('Identifiant de paiement invalide.');
  const hex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed)
    ? trimmed.replace(/-/g, '')
    : null;
  const encoded = hex
    ? BigInt(`0x${hex}`).toString(36).toUpperCase().padStart(25, '0')
    : createHash('sha256').update(trimmed).digest('hex').slice(0, 25).toUpperCase();
  const merchantId = `VN${encoded}`;
  return merchantId.slice(0, MAX_MERCHANT_TRANSACTION_ID_LENGTH);
}

function normalizePhone(value: string | undefined): string | undefined {
  const raw = (value ?? '').trim();
  if (!raw) return undefined;
  const compact = raw.replace(/[\s().-]/g, '');
  let normalized: string | null = null;
  if (/^\+\d{8,15}$/.test(compact)) normalized = compact;
  else if (/^00\d{8,15}$/.test(compact)) normalized = `+${compact.slice(2)}`;
  else if (/^237\d{9}$/.test(compact)) normalized = `+${compact}`;
  else if (/^6\d{8}$/.test(compact)) normalized = `+237${compact}`;
  else if (/^\d{8,15}$/.test(compact)) normalized = `+${compact}`;
  if (!normalized) {
    throw new BadRequestException('Numéro de téléphone invalide pour CinetPay.');
  }
  return normalized;
}

function validateProviderUrl(value: string, label: string): string {
  const trimmed = value.trim();
  if (
    !/^https?:\/\//i.test(trimmed)
    || trimmed.length === 0
    || trimmed.length > MAX_PROVIDER_URL_LENGTH
  ) {
    throw new BadRequestException(`URL ${label} CinetPay invalide (${MAX_PROVIDER_URL_LENGTH} caractères max).`);
  }
  return trimmed;
}

function splitCustomerName(name: string): { firstName: string; lastName: string } {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const rawFirst = parts.shift() ?? '';
  const rawLast = parts.join(' ');
  return {
    firstName: rawFirst.length >= 2 ? rawFirst.slice(0, 255) : 'Client',
    lastName: rawLast.length >= 2 ? rawLast.slice(0, 255) : 'VNumber',
  };
}

function validateEmail(value: string): string {
  const email = value.trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new BadRequestException('Une adresse courriel valide est requise pour CinetPay.');
  }
  return email;
}

/** CinetPay amounts are integer major units. */
function toIntegerAmount(amount: string): number {
  if (!/^\d+\.00$/.test(amount)) {
    throw new BadRequestException('Le montant CinetPay doit être un entier en XAF.');
  }
  const value = Number(amount.slice(0, -3));
  if (!Number.isSafeInteger(value) || value < MIN_AMOUNT || value > MAX_AMOUNT) {
    throw new BadRequestException(
      `Le montant CinetPay doit être un entier entre ${MIN_AMOUNT} et ${MAX_AMOUNT} XAF.`,
    );
  }
  return value;
}

function mapProviderStatus(status: string): PaymentPortStatus | null {
  if (SUCCEEDED_STATUSES.has(status)) return 'SUCCEEDED';
  if (FAILED_STATUSES.has(status)) return 'FAILED';
  if (PENDING_STATUSES.has(status)) return 'PENDING';
  return null;
}

export class CinetPayAdapter implements PaymentPort {
  readonly name = 'cinetpay';
  private readonly apiKey: string;
  private readonly apiPassword: string;
  private readonly resolveSecret?: (variable: string) => string;
  private readonly explicitBaseUrl?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  private cachedToken: string | null = null;
  private cachedTokenExpiresAt = 0;
  private cachedTokenCredentialTag = '';
  private pendingAuth: Promise<string> | null = null;

  constructor(options: CinetPayOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.CINETPAY_API_KEY ?? '';
    this.apiPassword = options.apiPassword ?? process.env.CINETPAY_API_PASSWORD ?? '';
    this.resolveSecret = options.resolveSecret;
    const baseUrl = options.baseUrl ?? process.env.CINETPAY_BASE_URL ?? '';
    this.explicitBaseUrl = baseUrl.trim() ? baseUrl.trim().replace(/\/+$/, '') : undefined;
    this.fetchImpl = options.fetchImpl ?? createIpv4Fetch();
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  isConfigured(): boolean {
    return Boolean(this.currentApiKey() && this.currentApiPassword());
  }

  /** Stored credential (D-017) first, then the captured environment value. */
  private currentApiKey(): string {
    if (this.resolveSecret) return this.resolveSecret('CINETPAY_API_KEY');
    return this.apiKey;
  }

  private currentApiPassword(): string {
    if (this.resolveSecret) return this.resolveSecret('CINETPAY_API_PASSWORD');
    return this.apiPassword;
  }

  private resolveBaseUrl(): string {
    if (this.explicitBaseUrl) return this.explicitBaseUrl;
    return this.currentApiKey().startsWith('sk_live_') ? PRODUCTION_BASE_URL : SANDBOX_BASE_URL;
  }

  private credentialTag(): string {
    return createHash('sha256')
      .update(this.currentApiKey())
      .update('\0')
      .update(this.currentApiPassword())
      .digest('hex');
  }

  async createIntent(input: CreatePaymentIntentInput): Promise<PaymentIntent> {
    if (!this.isConfigured()) throw new ServiceUnavailableException('CinetPay n’est pas configuré.');
    const currency = input.currency.toUpperCase();
    if (!SUPPORTED_CURRENCIES.has(currency)) {
      throw new BadRequestException(`CinetPay n’est pas encore activé pour ${currency}.`);
    }
    const amount = toIntegerAmount(input.amount);
    const email = validateEmail(input.customer.email);
    const phone = normalizePhone(input.customer.phone);
    const { firstName, lastName } = splitCustomerName(input.customer.name);
    const merchantTransactionId = cinetpayMerchantTransactionId(input.paymentId);
    const successUrl = validateProviderUrl(input.returnUrl, 'de retour');
    const failedUrl = validateProviderUrl(input.returnUrl, 'd’échec');
    const notifyUrl = validateProviderUrl(input.notifyUrl, 'de notification');
    const designation = input.description.trim().slice(0, 255) || 'Rechargement VNumber';

    const payload: Record<string, unknown> = {
      currency,
      merchant_transaction_id: merchantTransactionId,
      amount,
      lang: 'fr',
      designation,
      client_email: email,
      client_first_name: firstName,
      client_last_name: lastName,
      success_url: successUrl,
      failed_url: failedUrl,
      notify_url: notifyUrl,
      channel: 'PUSH',
    };
    if (phone) payload.client_phone_number = phone;

    const response = await this.call('POST', '/v1/payment', payload);
    const result = response.result;
    const checkoutUrl = stringField(result.payment_url);
    const code = providerCode(result);
    if (!response.ok || code !== '200' || !checkoutUrl) {
      throw new BadGatewayException(`CinetPay a refusé la requête (code ${code || response.httpStatus}).`);
    }
    if (!/^https?:\/\//i.test(checkoutUrl)) {
      throw new BadGatewayException('CinetPay n’a pas renvoyé de lien de paiement valide.');
    }
    const returnedMerchantId = stringField(result.merchant_transaction_id);
    if (returnedMerchantId && returnedMerchantId !== merchantTransactionId) {
      throw new BadGatewayException('CinetPay a renvoyé une autre transaction.');
    }

    return {
      provider: this.name,
      reference: merchantTransactionId,
      status: 'PENDING',
      amount: input.amount,
      currency,
      checkoutUrl,
      createdAt: new Date(),
    };
  }

  async verifyPayment(reference: string): Promise<PaymentVerification> {
    if (!this.isConfigured()) throw new ServiceUnavailableException('CinetPay n’est pas configuré.');
    const identifier = reference?.trim() ?? '';
    if (!identifier) throw new BadRequestException('Référence de paiement invalide.');

    const response = await this.call('GET', `/v1/payment/${encodeURIComponent(identifier)}`);
    const result = response.result;
    const returnedMerchantId = stringField(result.merchant_transaction_id);
    if (returnedMerchantId && returnedMerchantId !== identifier) {
      throw new BadGatewayException('CinetPay a renvoyé une autre transaction.');
    }

    const code = providerCode(result);
    const providerStatus = upperString(result.status) || STATUS_BY_CODE[code] || '';
    const mapped = mapProviderStatus(providerStatus);
    if (!mapped) {
      throw new BadGatewayException(`CinetPay a renvoyé un statut invalide (code ${code || response.httpStatus}).`);
    }
    if (!response.ok && mapped !== 'FAILED') {
      throw new BadGatewayException(`CinetPay a refusé la requête (code ${code || response.httpStatus}).`);
    }

    return {
      provider: this.name,
      reference: identifier,
      status: mapped,
      amount: null,
      currency: null,
      binding: 'MERCHANT_REFERENCE',
      paidAt: null,
      failureCode: mapped === 'FAILED' ? providerStatus.slice(0, 120) : null,
    };
  }

  async refund(_input: RefundPaymentInput): Promise<RefundPaymentResult> {
    throw new NotImplementedException(
      'Le remboursement CinetPay n’est pas encore vérifié. Créditez le portefeuille et traitez le remboursement fournisseur manuellement.',
    );
  }

  parseWebhook(payload: unknown, _headers: WebhookHeaders): PaymentWebhookEvent {
    if (!isRecord(payload)) throw new BadRequestException('Notification de paiement invalide.');
    const notifyToken = stringField(payload.notify_token);
    const merchantTransactionId = stringField(payload.merchant_transaction_id);
    const transactionId = stringField(payload.transaction_id);
    if (!notifyToken || !merchantTransactionId || !transactionId) {
      throw new BadRequestException('Notification CinetPay incomplète.');
    }
    return {
      provider: this.name,
      eventId: `${merchantTransactionId}:${transactionId}`,
      type: 'cinetpay.payment',
      reference: merchantTransactionId,
      // The body is not authoritative. The webhook service calls verifyPayment
      // server-side before any credit.
      status: null,
      payload,
    };
  }

  verifySignature(_payload: unknown, _headers: WebhookHeaders): boolean {
    // CinetPay v1 notifications carry a per-payment notify_token but no HMAC
    // signature. Authentication is the mandatory server-side verifyPayment
    // call before any credit.
    return true;
  }

  private async call(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>,
    allowTokenRetry = true,
  ): Promise<RawProviderResponse> {
    const token = await this.getToken();
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.resolveBaseUrl()}${path}`, {
        method,
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new BadGatewayException('CinetPay est injoignable.');
    }

    const result = await this.readJson(response);
    if (allowTokenRetry && isTokenExpired(result)) {
      this.cachedToken = null;
      this.cachedTokenExpiresAt = 0;
      await this.getToken(true);
      return this.call(method, path, body, false);
    }
    return { httpStatus: response.status, ok: response.ok, result };
  }

  private async getToken(forceRefresh = false): Promise<string> {
    if (!this.isConfigured()) throw new ServiceUnavailableException('CinetPay n’est pas configuré.');
    const tag = this.credentialTag();
    const now = Date.now();
    if (
      !forceRefresh
      && this.cachedToken
      && this.cachedTokenCredentialTag === tag
      && now < this.cachedTokenExpiresAt
    ) {
      return this.cachedToken;
    }
    if (forceRefresh) {
      this.cachedToken = null;
      this.cachedTokenExpiresAt = 0;
    }
    if (this.pendingAuth) return this.pendingAuth;

    const pending = this.login(tag).finally(() => {
      if (this.pendingAuth === pending) this.pendingAuth = null;
    });
    this.pendingAuth = pending;
    return pending;
  }

  private async login(tag: string): Promise<string> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.resolveBaseUrl()}/v1/oauth/login`, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          api_key: this.currentApiKey(),
          api_password: this.currentApiPassword(),
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new BadGatewayException('CinetPay est injoignable.');
    }

    const result = await this.readJson(response);
    const accessToken = stringField(result.access_token);
    const code = providerCode(result);
    if (!response.ok || code !== '200' || !accessToken) {
      throw new BadGatewayException(`CinetPay a refusé l’authentification (code ${code || response.status}).`);
    }

    const rawExpiresIn = Number(result.expires_in);
    const expiresIn = Number.isFinite(rawExpiresIn) && rawExpiresIn > 0
      ? rawExpiresIn
      : DEFAULT_TOKEN_TTL_SECONDS;
    this.cachedToken = accessToken;
    this.cachedTokenExpiresAt = Date.now() + Math.max(expiresIn * 1000 - TOKEN_REFRESH_MARGIN_MS, 0);
    this.cachedTokenCredentialTag = tag;
    return accessToken;
  }

  private async readJson(response: Response): Promise<Record<string, unknown>> {
    const parsed = await response.json().catch(() => null);
    return isRecord(parsed) ? parsed : {};
  }
}

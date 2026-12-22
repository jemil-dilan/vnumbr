/**
 * Payment provider contract. Implemented by the mock adapter now and by the
 * CinetPay/Stripe adapters from M2-03/M2-04.
 *
 * Amounts are decimal strings in major units ("12.50"), never floats, so the
 * wallet and order layers can compare them without rounding drift.
 */

export type PaymentPortStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'SUCCEEDED'
  | 'FAILED'
  | 'REFUNDED'
  | 'PARTIALLY_REFUNDED';

export interface PaymentCustomer {
  id: string;
  name: string;
  email: string;
  phone?: string;
}

export interface CreatePaymentIntentInput {
  /** Internal Payment id; providers may receive it as the transaction id. */
  paymentId: string;
  amount: string;
  currency: string;
  description: string;
  customer: PaymentCustomer;
  returnUrl: string;
  notifyUrl: string;
  metadata?: Record<string, string>;
}

export interface PaymentIntent {
  provider: string;
  reference: string;
  status: PaymentPortStatus;
  amount: string;
  currency: string;
  checkoutUrl: string | null;
  createdAt: Date;
}

/**
 * How the paid transaction is bound to the local Payment amount/currency.
 *
 * - `PROVIDER_AMOUNT`: the provider echoed the paid amount and currency; the
 *   wallet layer compares both with the local payment exactly.
 * - `MERCHANT_REFERENCE`: the provider confirms the transaction status by the
 *   unique merchant transaction reference created for this payment, but does
 *   not echo amount/currency (CinetPay v1). The reference must match the
 *   local payment's stored provider reference.
 */
export type PaymentVerificationBinding = 'PROVIDER_AMOUNT' | 'MERCHANT_REFERENCE';

export interface PaymentVerification {
  provider: string;
  reference: string;
  status: PaymentPortStatus;
  /** Provider-reported amount, or null when bound by merchant reference. */
  amount: string | null;
  /** Provider-reported currency, or null when bound by merchant reference. */
  currency: string | null;
  binding: PaymentVerificationBinding;
  paidAt: Date | null;
  failureCode: string | null;
}

export interface RefundPaymentInput {
  reference: string;
  amount: string;
  reason?: string;
}

export interface RefundPaymentResult {
  provider: string;
  reference: string;
  status: 'REFUNDED' | 'PARTIALLY_REFUNDED';
  amount: string;
  currency: string;
}

export interface PaymentWebhookEvent {
  provider: string;
  eventId: string;
  type: string;
  reference: string | null;
  status: PaymentPortStatus | null;
  payload: unknown;
}

export type WebhookHeaders = Record<string, string | string[] | undefined>;

export interface PaymentPort {
  readonly name: string;
  isConfigured(): boolean;
  createIntent(input: CreatePaymentIntentInput): Promise<PaymentIntent>;
  verifyPayment(reference: string): Promise<PaymentVerification>;
  refund(input: RefundPaymentInput): Promise<RefundPaymentResult>;
  parseWebhook(payload: unknown, headers: WebhookHeaders): PaymentWebhookEvent;
  /**
   * `rawBody` is the exact bytes received, required by providers that sign the
   * request body (Stripe). Providers without HMAC signatures may ignore it.
   */
  verifySignature(payload: unknown, headers: WebhookHeaders, rawBody?: string | Buffer): boolean;
}

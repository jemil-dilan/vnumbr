import { randomUUID } from 'node:crypto';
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
import { MockProviderError, resolveScenario } from './scenario.js';

const PAYMENT_SCENARIOS = ['success', 'payment-failure', 'payment-pending', 'provider-error'] as const;

interface StoredIntent {
  input: CreatePaymentIntentInput;
  scenario: ReturnType<typeof resolveScenario>;
  createdAt: Date;
}

function parseMinor(amount: string): bigint {
  if (!/^(0|[1-9]\d*)(\.\d{1,2})?$/.test(amount)) {
    throw new MockProviderError('Montant invalide.', 'INVALID_AMOUNT');
  }
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole!) * 100n + BigInt(fraction.padEnd(2, '0'));
}

export class MockPaymentAdapter implements PaymentPort {
  readonly name = 'mock-payment';
  private sequence = 0;
  private scenario: string | undefined;
  private readonly intents = new Map<string, StoredIntent>();
  /** Short instance prefix so references from different adapter instances never collide in the DB. */
  private readonly instanceId = randomUUID().slice(0, 8);

  constructor(private readonly clock: () => Date = () => new Date()) {}

  /** Force the next intents; omit to fall back to `MOCK_SCENARIO` or success. */
  setScenario(scenario: string | undefined): void {
    this.scenario = scenario;
  }

  /** Captured intent input for a reference (used by tests to assert callbacks). */
  getIntentInput(reference: string): CreatePaymentIntentInput | null {
    return this.intents.get(reference)?.input ?? null;
  }

  isConfigured(): boolean {
    return true;
  }

  async createIntent(input: CreatePaymentIntentInput): Promise<PaymentIntent> {
    if (parseMinor(input.amount) <= 0n) throw new MockProviderError('Le montant doit être positif.', 'INVALID_AMOUNT');
    if (!/^[A-Z]{3}$/.test(input.currency)) throw new MockProviderError('Devise invalide.', 'INVALID_CURRENCY');
    if (!input.customer.id || !input.customer.email) throw new MockProviderError('Client incomplet.', 'INVALID_CUSTOMER');

    const scenario = resolveScenario(this.scenario, PAYMENT_SCENARIOS);
    if (scenario === 'provider-error') throw new MockProviderError('Le prestataire de paiement mock est indisponible.', 'PROVIDER_ERROR');

    this.sequence += 1;
    const reference = `mockpay-${scenario}-${this.instanceId}-${String(this.sequence).padStart(4, '0')}`;
    const createdAt = this.clock();
    this.intents.set(reference, { input: { ...input }, scenario, createdAt });

    return {
      provider: this.name,
      reference,
      status: 'PENDING',
      amount: input.amount,
      currency: input.currency,
      // No hosted checkout in mock mode: a fake host would be a dead link.
      // The client verifies the intent immediately instead (WAL-03).
      checkoutUrl: null,
      createdAt,
    };
  }

  async verifyPayment(reference: string): Promise<PaymentVerification> {
    const stored = this.intents.get(reference);
    if (!stored) throw new MockProviderError('Référence de paiement mock inconnue.', 'NOT_FOUND');
    if (stored.scenario === 'provider-error') throw new MockProviderError('Le prestataire de paiement mock est indisponible.', 'PROVIDER_ERROR');

    let status: PaymentPortStatus;
    let failureCode: string | null = null;
    if (stored.scenario === 'payment-failure') {
      status = 'FAILED';
      failureCode = 'MOCK_DECLINED';
    } else if (stored.scenario === 'payment-pending') {
      status = 'PENDING';
    } else {
      status = 'SUCCEEDED';
    }

    return {
      provider: this.name,
      reference,
      status,
      amount: stored.input.amount,
      currency: stored.input.currency,
      binding: 'PROVIDER_AMOUNT',
      paidAt: status === 'SUCCEEDED' ? stored.createdAt : null,
      failureCode,
    };
  }

  async refund(input: RefundPaymentInput): Promise<RefundPaymentResult> {
    const stored = this.intents.get(input.reference);
    if (!stored) throw new MockProviderError('Référence de paiement mock inconnue.', 'NOT_FOUND');
    if (stored.scenario !== 'success') {
      throw new MockProviderError('Ce paiement mock ne peut pas être remboursé.', 'REFUND_REFUSED');
    }

    const refunded = parseMinor(input.amount);
    const total = parseMinor(stored.input.amount);
    if (refunded <= 0n || refunded > total) throw new MockProviderError('Montant de remboursement invalide.', 'INVALID_AMOUNT');

    return {
      provider: this.name,
      reference: input.reference,
      status: refunded === total ? 'REFUNDED' : 'PARTIALLY_REFUNDED',
      amount: input.amount,
      currency: stored.input.currency,
    };
  }

  parseWebhook(payload: unknown, _headers: WebhookHeaders): PaymentWebhookEvent {
    if (typeof payload !== 'object' || payload === null) throw new MockProviderError('Charge utile invalide.', 'INVALID_PAYLOAD');
    const body = payload as Record<string, unknown>;
    const data = typeof body.data === 'object' && body.data !== null ? body.data as Record<string, unknown> : {};
    const eventId = typeof body.id === 'string' ? body.id : '';
    const type = typeof body.type === 'string' ? body.type : '';
    if (!eventId || !type) throw new MockProviderError('Événement sans identifiant ou type.', 'INVALID_PAYLOAD');

    const statusByType: Record<string, PaymentPortStatus> = {
      'payment.succeeded': 'SUCCEEDED',
      'payment.failed': 'FAILED',
      'payment.pending': 'PENDING',
      'payment.refunded': 'REFUNDED',
    };

    return {
      provider: this.name,
      eventId,
      type,
      reference: typeof data.reference === 'string' ? data.reference : null,
      status: statusByType[type] ?? null,
      payload,
    };
  }

  verifySignature(_payload: unknown, headers: WebhookHeaders): boolean {
    const header = headers['x-mock-signature'];
    const value = Array.isArray(header) ? header[0] : header;
    return value !== 'invalid';
  }
}

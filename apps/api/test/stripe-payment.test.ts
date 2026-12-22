import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { HttpException } from '@nestjs/common';
import { StripeAdapter } from '../src/integrations/payments/stripe.adapter.js';
import type { PaymentPort } from '../src/integrations/ports/payment.port.js';
import { PaymentProvidersService } from '../src/payments/payment-providers.service.js';

const SECRET = 'sk_test_123';
const WEBHOOK_SECRET = 'whsec_test_123';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test('Stripe creates a hosted checkout bound to a PaymentIntent', async () => {
  const calls: Array<{ url: string; method: string; authorization: string | null; form: URLSearchParams }> = [];
  const adapter = new StripeAdapter({
    secretKey: SECRET,
    webhookSecret: WEBHOOK_SECRET,
    baseUrl: 'https://stripe.test/v1',
    fetchImpl: async (input, init) => {
      calls.push({
        url: String(input),
        method: String(init?.method),
        authorization: new Headers(init?.headers).get('authorization'),
        form: new URLSearchParams(String(init?.body ?? '')),
      });
      return jsonResponse({
        id: 'cs_test_1',
        url: 'https://checkout.stripe.test/cs_test_1',
        created: 1_765_000_000,
        amount_total: 1250,
        currency: 'eur',
        payment_status: 'unpaid',
        status: 'open',
      });
    },
  });

  const intent = await adapter.createIntent({
    paymentId: '11111111-1111-4111-8111-111111111111',
    amount: '12.50',
    currency: 'EUR',
    description: 'Rechargement du portefeuille EUR',
    customer: { id: 'c', name: 'Ada Lovelace', email: 'ada@example.test' },
    returnUrl: 'https://web.test/account?payment=return&paymentId=111',
    notifyUrl: 'https://api.test/api/v1/payments/webhooks/stripe',
  });

  assert.equal(intent.provider, 'stripe');
  assert.equal(intent.reference, 'cs_test_1');
  assert.equal(intent.checkoutUrl, 'https://checkout.stripe.test/cs_test_1');
  assert.equal(intent.status, 'PENDING');
  assert.equal(intent.amount, '12.50');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.url, 'https://stripe.test/v1/checkout/sessions');
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(calls[0]?.authorization, `Bearer ${SECRET}`);
  assert.equal(calls[0]?.url.includes(SECRET), false);
  assert.equal(calls[0]?.form.get('mode'), 'payment');
  assert.equal(calls[0]?.form.get('line_items[0][price_data][unit_amount]'), '1250');
  assert.equal(calls[0]?.form.get('line_items[0][price_data][currency]'), 'eur');
  assert.equal(calls[0]?.form.get('client_reference_id'), '11111111-1111-4111-8111-111111111111');
  assert.equal(calls[0]?.form.get('metadata[vnumber_payment_id]'), '11111111-1111-4111-8111-111111111111');
  assert.ok(calls[0]?.form.get('success_url')?.includes('{CHECKOUT_SESSION_ID}'));
});

test('Stripe verification maps paid, pending and failed sessions', async () => {
  const sessions: Record<string, Record<string, unknown>> = {
    cs_paid: {
      amount_total: 1250, currency: 'eur', payment_status: 'paid', status: 'complete', created: 1_765_000_000,
      payment_intent: { id: 'pi_1', status: 'succeeded', created: 1_765_000_001 },
    },
    cs_pending: {
      amount_total: 1250, currency: 'eur', payment_status: 'unpaid', status: 'open', created: 1_765_000_000,
      payment_intent: { id: 'pi_2', status: 'requires_payment_method', created: 1_765_000_001 },
    },
    cs_expired: {
      amount_total: 1250, currency: 'eur', payment_status: 'unpaid', status: 'expired', created: 1_765_000_000,
      payment_intent: null,
    },
  };
  const adapter = new StripeAdapter({
    secretKey: SECRET,
    baseUrl: 'https://stripe.test/v1',
    fetchImpl: async (input) => {
      const path = new URL(String(input)).pathname;
      const id = path.split('/').pop() ?? '';
      return jsonResponse(sessions[id] ?? {});
    },
  });

  const paid = await adapter.verifyPayment('cs_paid');
  assert.equal(paid.status, 'SUCCEEDED');
  assert.equal(paid.amount, '12.50');
  assert.equal(paid.currency, 'EUR');
  assert.equal(paid.paidAt?.toISOString(), new Date(1_765_000_001_000).toISOString());

  const pending = await adapter.verifyPayment('cs_pending');
  assert.equal(pending.status, 'PENDING');
  assert.equal(pending.paidAt, null);

  const expired = await adapter.verifyPayment('cs_expired');
  assert.equal(expired.status, 'FAILED');
  assert.equal(expired.failureCode, 'CHECKOUT_EXPIRED');
});

test('Stripe refunds the PaymentIntent behind a session', async () => {
  const calls: Array<{ path: string; form: URLSearchParams }> = [];
  const adapter = new StripeAdapter({
    secretKey: SECRET,
    baseUrl: 'https://stripe.test/v1',
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      calls.push({ path: url.pathname, form: new URLSearchParams(String(init?.body ?? '')) });
      if (url.pathname.startsWith('/v1/checkout/sessions/')) {
        return jsonResponse({
          amount_total: 1250, currency: 'eur',
          payment_intent: { id: 'pi_refund', status: 'succeeded' },
        });
      }
      const amount = Number(new URLSearchParams(String(init?.body ?? '')).get('amount') ?? 1250);
      return jsonResponse({ id: 're_1', status: 'succeeded', amount, currency: 'eur' });
    },
  });

  const full = await adapter.refund({ reference: 'cs_refund', amount: '12.50' });
  assert.equal(full.status, 'REFUNDED');
  assert.equal(full.amount, '12.50');
  assert.equal(full.currency, 'EUR');
  assert.equal(calls[1]?.path, '/v1/refunds');
  assert.equal(calls[1]?.form.get('payment_intent'), 'pi_refund');
  assert.equal(calls[1]?.form.get('amount'), '1250');

  const partial = await adapter.refund({ reference: 'cs_refund', amount: '5.00' });
  assert.equal(partial.status, 'PARTIALLY_REFUNDED');
});

test('Stripe signatures are checked over the raw body and expire', () => {
  const adapter = new StripeAdapter({ secretKey: SECRET, webhookSecret: WEBHOOK_SECRET });
  const rawBody = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed' });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', WEBHOOK_SECRET).update(`${timestamp}.${rawBody}`).digest('hex');
  const headers = { 'stripe-signature': `t=${timestamp},v1=${signature}` };

  assert.equal(adapter.verifySignature(JSON.parse(rawBody), headers, rawBody), true);
  assert.equal(adapter.verifySignature(JSON.parse(rawBody), headers, `${rawBody} `), false);
  assert.equal(adapter.verifySignature(JSON.parse(rawBody), headers), false);
  assert.equal(adapter.verifySignature(JSON.parse(rawBody), { 'stripe-signature': `t=${timestamp - 301},v1=${signature}` }, rawBody), false);

  const event = adapter.parseWebhook(
    { id: 'evt_1', type: 'checkout.session.completed', data: { object: { id: 'cs_test_1' } } },
    {},
  );
  assert.equal(event.eventId, 'evt_1');
  assert.equal(event.reference, 'cs_test_1');
  assert.equal(event.status, null);
});

test('Stripe is disabled in mock mode', async () => {
  const stripe = new StripeAdapter({ secretKey: SECRET, baseUrl: 'https://stripe.test/v1' });
  const adapters = new Map<string, PaymentPort>([['stripe', stripe]]);
  const providers = new PaymentProvidersService(adapters);
  assert.deepEqual(providers.methods('EUR').methods, []);
  assert.throws(
    () => providers.resolve('stripe'),
    (error: unknown) => error instanceof HttpException && error.getStatus() === 400,
  );

  await assert.rejects(
    stripe.createIntent({
      paymentId: 'p', amount: '1000.00', currency: 'XAF', description: 'Test',
      customer: { id: 'c', name: 'Ada', email: 'ada@example.test' },
      returnUrl: 'https://web.test/return', notifyUrl: 'https://api.test/notify',
    }),
    (error: unknown) => error instanceof HttpException && error.getStatus() === 400,
  );

  const unconfigured = new StripeAdapter({ secretKey: '', baseUrl: 'https://stripe.test/v1' });
  assert.equal(unconfigured.isConfigured(), false);
  await assert.rejects(
    unconfigured.createIntent({
      paymentId: 'p', amount: '12.50', currency: 'EUR', description: 'Test',
      customer: { id: 'c', name: 'Ada', email: 'ada@example.test' },
      returnUrl: 'https://web.test/return', notifyUrl: 'https://api.test/notify',
    }),
    (error: unknown) => error instanceof HttpException && error.getStatus() === 503,
  );
});

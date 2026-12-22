import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import test, { after } from 'node:test';
import { ConflictException, HttpException } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import '../src/config/env.js';
import { AppModule } from '../src/app.module.js';
import { createOpaqueToken, hashToken } from '../src/auth/auth.crypto.js';
import { PAYMENT_PORT } from '../src/integrations/ports/tokens.js';
import type { MockPaymentAdapter } from '../src/integrations/mock/mock-payment.adapter.js';
import { CinetPayAdapter, cinetpayMerchantTransactionId, createIpv4Fetch } from '../src/integrations/payments/cinetpay.adapter.js';
import { assertVerificationMatches } from '../src/payments/payment-verification.js';
import { PrismaService } from '../src/prisma/prisma.service.js';

const ORIGIN = 'http://localhost:3001';
const prisma = new PrismaService();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test('createIpv4Fetch preserves the CinetPay JSON request and response', async () => {
  const received = { method: '', contentType: '', body: '' };
  const server = createServer((request, response) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk: string) => { body += chunk; });
    request.on('end', () => {
      received.method = request.method ?? '';
      received.contentType = String(request.headers['content-type'] ?? '');
      received.body = body;
      response.writeHead(422, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ code: 2011, status: 'NOT_ALLOWED' }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  try {
    const response = await createIpv4Fetch()(`http://localhost:${address.port}/v1/oauth/login`, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify({ api_key: 'sk_test_public', api_password: 'secret' }),
      signal: AbortSignal.timeout(5_000),
    });
    assert.equal(response.status, 422);
    assert.equal(response.ok, false);
    assert.deepEqual(await response.json(), { code: 2011, status: 'NOT_ALLOWED' });
    assert.equal(received.method, 'POST');
    assert.equal(received.contentType, 'application/json');
    assert.deepEqual(JSON.parse(received.body || '{}'), { api_key: 'sk_test_public', api_password: 'secret' });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('payment verification accepts exact provider amounts or a matching merchant reference', () => {
  const payment = { amount: '10.00', currency: 'EUR' };
  const base = {
    provider: 'cinetpay', reference: 'r', status: 'SUCCEEDED' as const,
    paidAt: new Date(), failureCode: null, binding: 'PROVIDER_AMOUNT' as const,
  };
  assert.doesNotThrow(() => assertVerificationMatches(payment, {
    ...base, amount: '10.00', currency: 'EUR',
  }));
  assert.doesNotThrow(() => assertVerificationMatches({ amount: '1000.00', currency: 'XAF' }, {
    ...base, amount: '1000', currency: 'XAF',
  }));

  for (const verification of [
    { amount: '10.01', currency: 'EUR' },
    { amount: '10.00', currency: 'USD' },
    { amount: '', currency: 'EUR' },
    { amount: null, currency: null },
  ]) {
    assert.throws(
      () => assertVerificationMatches(payment, { ...base, ...verification }),
      (error: unknown) => error instanceof ConflictException,
    );
  }

  const referenceBound = {
    ...base,
    reference: 'VN123',
    amount: null,
    currency: null,
    binding: 'MERCHANT_REFERENCE' as const,
  };
  assert.doesNotThrow(() => assertVerificationMatches(
    { amount: '1000.00', currency: 'XAF', providerReference: 'VN123' },
    referenceBound,
  ));
  assert.throws(
    () => assertVerificationMatches({ amount: '1000.00', currency: 'XAF', providerReference: 'VN999' }, referenceBound),
    (error: unknown) => error instanceof ConflictException,
  );
  assert.throws(
    () => assertVerificationMatches({ amount: '1000.00', currency: 'XAF' }, referenceBound),
    (error: unknown) => error instanceof ConflictException,
  );
});

test('CinetPay v1 authenticates, initializes and verifies through the merchant reference', async () => {
  const calls: Array<{
    url: string;
    method: string;
    authorization: string | null;
    body: Record<string, unknown> | null;
  }> = [];
  let loginCount = 0;
  const statusResponses: Array<Record<string, unknown>> = [];
  let statusIndex = 0;
  const adapter = new CinetPayAdapter({
    apiKey: 'sk_test_public_key',
    apiPassword: 'test-password',
    baseUrl: 'https://cinetpay.test',
    fetchImpl: async (input, init) => {
      const url = String(input);
      const method = String(init?.method ?? 'GET');
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null;
      calls.push({ url, method, authorization: new Headers(init?.headers).get('authorization'), body });
      if (url.endsWith('/v1/oauth/login')) {
        loginCount += 1;
        return jsonResponse({
          code: 200, status: 'OK', access_token: `token-${loginCount}`,
          token_type: 'bearer', expires_in: 86_400,
        });
      }
      if (url.endsWith('/v1/payment') && method === 'POST') {
        return jsonResponse({
          code: 200,
          status: 'OK',
          payment_token: 'pay_tok',
          notify_token: 'notify_tok',
          transaction_id: 'cp_tx_1',
          merchant_transaction_id: body?.merchant_transaction_id,
          payment_url: 'https://checkout.cinetpay.test/pay/abc',
          details: { code: 2001, status: 'INITIATED', message: '', must_be_redirected: true },
        });
      }
      if (url.includes('/v1/payment/')) {
        const response = statusResponses[statusIndex]
          ?? { code: 404, status: 'NOT_FOUND' };
        statusIndex += 1;
        const httpStatus = typeof response.code === 'number' && response.code === 404 ? 404 : 200;
        return jsonResponse(response, httpStatus);
      }
      return jsonResponse({ code: 404, status: 'NOT_FOUND' }, 404);
    },
  });

  const baseInput = {
    paymentId: '11111111-1111-4111-8111-111111111111',
    amount: '1000.00',
    currency: 'XAF',
    description: 'Rechargement du portefeuille XAF',
    customer: { id: 'c', name: 'Ada Lovelace', email: 'ada@example.test', phone: '6 90 00 00 00' },
    returnUrl: 'https://web.test/account?payment=return',
    notifyUrl: 'https://api.test/api/v1/payments/webhooks/cinetpay',
  };

  const intent = await adapter.createIntent(baseInput);
  assert.equal(intent.status, 'PENDING');
  assert.equal(intent.checkoutUrl, 'https://checkout.cinetpay.test/pay/abc');
  assert.equal(intent.amount, '1000.00');
  assert.equal(intent.currency, 'XAF');
  assert.match(intent.reference, /^VN[A-Z0-9]{25}$/);
  assert.equal(intent.reference.length <= 30, true);

  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.url, 'https://cinetpay.test/v1/oauth/login');
  assert.equal(calls[0]?.method, 'POST');
  assert.equal(calls[0]?.authorization, null);
  assert.equal(calls[0]?.body?.api_key, 'sk_test_public_key');
  assert.equal(calls[0]?.body?.api_password, 'test-password');
  assert.equal(calls[0]?.url.includes('sk_test_public_key'), false);
  assert.equal(calls[0]?.url.includes('test-password'), false);

  assert.equal(calls[1]?.url, 'https://cinetpay.test/v1/payment');
  assert.equal(calls[1]?.method, 'POST');
  assert.equal(calls[1]?.authorization, 'Bearer token-1');
  assert.equal(calls[1]?.url.includes('sk_test_public_key'), false);
  assert.equal(calls[1]?.body?.currency, 'XAF');
  assert.equal(calls[1]?.body?.merchant_transaction_id, intent.reference);
  assert.equal(calls[1]?.body?.amount, 1000);
  assert.equal(calls[1]?.body?.lang, 'fr');
  assert.equal(calls[1]?.body?.designation, 'Rechargement du portefeuille XAF');
  assert.equal(calls[1]?.body?.client_email, 'ada@example.test');
  assert.equal(calls[1]?.body?.client_first_name, 'Ada');
  assert.equal(calls[1]?.body?.client_last_name, 'Lovelace');
  assert.equal(calls[1]?.body?.success_url, baseInput.returnUrl);
  assert.equal(calls[1]?.body?.failed_url, baseInput.returnUrl);
  assert.equal(calls[1]?.body?.notify_url, baseInput.notifyUrl);
  assert.equal(calls[1]?.body?.channel, 'PUSH');
  assert.equal(calls[1]?.body?.client_phone_number, '+237690000000');
  assert.equal('apikey' in (calls[1]?.body ?? {}), false);
  assert.equal('site_id' in (calls[1]?.body ?? {}), false);

  statusResponses.push({
    code: 100, status: 'SUCCESS',
    merchant_transaction_id: intent.reference, transaction_id: 'cp_tx_1',
    user: { name: 'Ada Lovelace', email: 'ada@example.test', phone_number: '+237690000000' },
  });
  const verified = await adapter.verifyPayment(intent.reference);
  assert.equal(verified.status, 'SUCCEEDED');
  assert.equal(verified.reference, intent.reference);
  assert.equal(verified.amount, null);
  assert.equal(verified.currency, null);
  assert.equal(verified.binding, 'MERCHANT_REFERENCE');
  assert.equal(verified.paidAt, null);
  assert.equal(verified.failureCode, null);
  assert.equal(calls[2]?.url, `https://cinetpay.test/v1/payment/${intent.reference}`);
  assert.equal(calls[2]?.method, 'GET');
  assert.equal(calls[2]?.authorization, 'Bearer token-1');
  assert.equal(loginCount, 1);

  statusResponses.push({
    code: 2002, status: 'PENDING',
    merchant_transaction_id: intent.reference, transaction_id: 'cp_tx_1',
  });
  const pending = await adapter.verifyPayment(intent.reference);
  assert.equal(pending.status, 'PENDING');

  statusResponses.push({
    code: 2010, status: 'FAILED',
    merchant_transaction_id: intent.reference, transaction_id: 'cp_tx_1',
  });
  const failed = await adapter.verifyPayment(intent.reference);
  assert.equal(failed.status, 'FAILED');
  assert.equal(failed.failureCode, 'FAILED');

  statusResponses.push({
    code: 2005, status: 'INSUFFICIENT_BALANCE',
    merchant_transaction_id: intent.reference, transaction_id: 'cp_tx_1',
  });
  const insufficient = await adapter.verifyPayment(intent.reference);
  assert.equal(insufficient.status, 'FAILED');
  assert.equal(insufficient.failureCode, 'INSUFFICIENT_BALANCE');

  statusResponses.push({
    code: 100, status: 'SUCCESS',
    merchant_transaction_id: 'VN_OTHER_TRANSACTION', transaction_id: 'cp_tx_1',
  });
  await assert.rejects(
    adapter.verifyPayment(intent.reference),
    (error: unknown) => error instanceof HttpException && error.getStatus() === 502,
  );
  assert.equal(loginCount, 1);

  for (const invalidInput of [
    { ...baseInput, currency: 'EUR' },
    { ...baseInput, amount: '99.00' },
    { ...baseInput, amount: '1000.50' },
    { ...baseInput, amount: '2500001.00' },
    { ...baseInput, returnUrl: `https://web.test/${'a'.repeat(120)}` },
  ]) {
    await assert.rejects(
      adapter.createIntent(invalidInput),
      (error: unknown) => error instanceof HttpException && error.getStatus() === 400,
    );
  }

  await assert.rejects(
    adapter.refund({ reference: intent.reference, amount: '1000.00' }),
    (error: unknown) => error instanceof HttpException && error.getStatus() === 501,
  );

  const event = adapter.parseWebhook({
    notify_token: 'notify_tok',
    merchant_transaction_id: intent.reference,
    transaction_id: 'cp_tx_1',
    user: { name: 'Ada Lovelace', email: 'ada@example.test', phone_number: '+237690000000' },
  }, {});
  assert.equal(event.reference, intent.reference);
  assert.equal(event.eventId, `${intent.reference}:cp_tx_1`);
  assert.equal(event.type, 'cinetpay.payment');
  assert.equal(event.status, null);
  assert.throws(
    () => adapter.parseWebhook({ merchant_transaction_id: intent.reference }, {}),
    (error: unknown) => error instanceof HttpException && error.getStatus() === 400,
  );
  assert.equal(adapter.verifySignature({}, {}), true);
  assert.equal(adapter.isConfigured(), true);
});

test('CinetPay v1 refreshes an expired token once and retries the request', async () => {
  let logins = 0;
  let statusCalls = 0;
  const authorizations: string[] = [];
  const reference = cinetpayMerchantTransactionId('22222222-2222-4222-8222-222222222222');
  const adapter = new CinetPayAdapter({
    apiKey: 'sk_test_key',
    apiPassword: 'password',
    baseUrl: 'https://cinetpay.test',
    fetchImpl: async (input, init) => {
      const url = String(input);
      if (url.endsWith('/v1/oauth/login')) {
        logins += 1;
        return jsonResponse({
          code: 200, status: 'OK', access_token: `tok-${logins}`, expires_in: 86_400,
        });
      }
      if (url.includes('/v1/payment/')) {
        statusCalls += 1;
        authorizations.push(new Headers(init?.headers).get('authorization') ?? '');
        if (statusCalls === 1) {
          return jsonResponse({ code: 1003, status: 'EXPIRED_TOKEN', description: 'expired' }, 422);
        }
        return jsonResponse({ code: 100, status: 'SUCCESS', merchant_transaction_id: reference });
      }
      return jsonResponse({ code: 404, status: 'NOT_FOUND' }, 404);
    },
  });

  const verified = await adapter.verifyPayment(reference);
  assert.equal(verified.status, 'SUCCEEDED');
  assert.equal(logins, 2);
  assert.deepEqual(authorizations, ['Bearer tok-1', 'Bearer tok-2']);
});

test('CinetPay v1 selects sandbox or live base URL from the API key prefix', async () => {
  for (const [apiKey, expectedUrl] of [
    ['sk_test_prefix', 'https://api.cinetpay.net/v1/oauth/login'],
    ['sk_live_prefix', 'https://api.cinetpay.co/v1/oauth/login'],
  ] as const) {
    let requestedUrl = '';
    const adapter = new CinetPayAdapter({
      apiKey,
      apiPassword: 'super-secret-password',
      fetchImpl: async (input) => {
        requestedUrl = String(input);
        return jsonResponse({ code: 1005, status: 'INVALID_CREDENTIALS', description: 'bad credentials' }, 422);
      },
    });
    await assert.rejects(
      adapter.createIntent({
        paymentId: '33333333-3333-4333-8333-333333333333',
        amount: '1000.00',
        currency: 'XAF',
        description: 'Test',
        customer: { id: 'c', name: 'Ada Lovelace', email: 'ada@example.test', phone: '+237690000000' },
        returnUrl: 'https://web.test/return',
        notifyUrl: 'https://api.test/notify',
      }),
      (error: unknown) => error instanceof HttpException
        && error.getStatus() === 502
        && !String((error as Error).message).includes('super-secret-password')
        && !String((error as Error).message).includes(apiKey),
    );
    assert.equal(requestedUrl, expectedUrl);
  }
});

test('an unconfigured CinetPay adapter fails closed without calling the provider', async () => {
  let providerCalled = false;
  const input = {
    paymentId: '44444444-4444-4444-8444-444444444444',
    amount: '1000.00',
    currency: 'XAF',
    description: 'Test',
    customer: { id: 'c', name: 'Ada Lovelace', email: 'ada@example.test', phone: '+237690000000' },
    returnUrl: 'https://web.test/return',
    notifyUrl: 'https://api.test/notify',
  };
  for (const options of [
    { apiKey: '', apiPassword: '' },
    { apiKey: 'sk_test_key', apiPassword: '' },
    { apiKey: '', apiPassword: 'password' },
  ]) {
    const adapter = new CinetPayAdapter({
      ...options,
      baseUrl: 'https://cinetpay.test',
      fetchImpl: async () => {
        providerCalled = true;
        return jsonResponse({});
      },
    });
    assert.equal(adapter.isConfigured(), false);
    await assert.rejects(
      adapter.createIntent(input),
      (error: unknown) => error instanceof HttpException && error.getStatus() === 503,
    );
    await assert.rejects(
      adapter.verifyPayment('VN123'),
      (error: unknown) => error instanceof HttpException && error.getStatus() === 503,
    );
  }
  assert.equal(providerCalled, false);
});

test('top-up creation and server verification credit the wallet exactly once', async () => {
  const previousOrigin = process.env.WEB_ORIGIN;
  process.env.WEB_ORIGIN = ORIGIN;
  const app = await NestFactory.create(AppModule, { logger: false });
  app.setGlobalPrefix('api/v1');
  await app.listen(0, '127.0.0.1');
  const baseUrl = `${await app.getUrl()}/api/v1`;
  const prismaService = app.get(PrismaService);
  const mock = app.get<MockPaymentAdapter>(PAYMENT_PORT);
  const suffix = randomUUID();
  const customerIds: string[] = [];
  const userIds: string[] = [];

  async function createWorkspace(label: string) {
    const customer = await prismaService.customer.create({
      data: { name: `Pay ${label} ${suffix}`, billingEmail: `${label}-${suffix}@example.test` },
    });
    const user = await prismaService.user.create({
      data: {
        email: `pay-${label}-${suffix}@example.test`,
        name: `Pay user ${label}`,
        passwordHash: 'unused-test-hash',
        status: 'ACTIVE',
        emailVerifiedAt: new Date(),
      },
    });
    const role = await prismaService.role.upsert({ where: { name: 'CUSTOMER' }, update: {}, create: { name: 'CUSTOMER' } });
    await prismaService.membership.create({ data: { userId: user.id, customerId: customer.id, roleId: role.id } });
    const token = createOpaqueToken();
    await prismaService.session.create({
      data: { userId: user.id, activeCustomerId: customer.id, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + 60_000) },
    });
    customerIds.push(customer.id);
    userIds.push(user.id);
    return { customer, user, cookie: `vnumber_session=${token}` };
  }

  try {
    const workspace = await createWorkspace('a');
    const headers = { cookie: workspace.cookie, origin: ORIGIN, 'content-type': 'application/json' };

    const methods = await fetch(`${baseUrl}/payments/methods?currency=EUR`, { headers: { cookie: workspace.cookie } });
    assert.equal(methods.status, 200);
    const methodBody = await methods.json() as { currency: string; methods: Array<{ provider: string; method: string; currencies: string[] }> };
    assert.equal(methodBody.currency, 'EUR');
    assert.deepEqual(methodBody.methods.map((method) => method.provider), ['mock-payment']);
    assert.equal(methodBody.methods[0]?.method, 'MOCK');
    assert.ok(methodBody.methods[0]?.currencies.includes('EUR'));

    const badCurrency = await fetch(`${baseUrl}/payments/methods?currency=GBP`, { headers: { cookie: workspace.cookie } });
    assert.equal(badCurrency.status, 400);

    const created = await fetch(`${baseUrl}/payments/top-up`, {
      method: 'POST', headers,
      body: JSON.stringify({ provider: 'mock-payment', currency: 'EUR', amount: '25.00' }),
    });
    assert.equal(created.status, 201);
    const createdBody = await created.json() as { payment: { id: string; status: string; amount: string; reference: string }; checkoutUrl: string | null };
    assert.equal(createdBody.payment.status, 'PENDING');
    assert.equal(createdBody.payment.amount, '25.00');
    // Mock mode has no hosted checkout: the client verifies immediately
    // instead of following a dead link (DEF-01 / WAL-03).
    assert.equal(createdBody.checkoutUrl, null);
    // The provider return URL must point at the real return page route.
    const intentInput = mock.getIntentInput(createdBody.payment.reference);
    assert.equal(intentInput?.returnUrl, `${ORIGIN}/account/payment/return?paymentId=${createdBody.payment.id}`);

    const localOnly = await fetch(`${baseUrl}/payments/${createdBody.payment.id}?status=SUCCEEDED&paid=1`, {
      headers: { cookie: workspace.cookie },
    });
    assert.equal(localOnly.status, 200);
    assert.equal((await localOnly.json() as { status: string }).status, 'PENDING');
    const beforeVerify = await fetch(`${baseUrl}/wallet?currency=EUR`, { headers: { cookie: workspace.cookie } });
    assert.equal((await beforeVerify.json() as { wallet: { available: string } }).wallet.available, '0.00');

    const verified = await fetch(`${baseUrl}/payments/${createdBody.payment.id}/verify`, { method: 'POST', headers });
    assert.equal(verified.status, 201);
    const verifiedBody = await verified.json() as {
      credited: boolean;
      payment: { status: string };
      wallet: { available: string; reserved: string };
    };
    assert.equal(verifiedBody.credited, true);
    assert.equal(verifiedBody.payment.status, 'SUCCEEDED');
    assert.deepEqual([verifiedBody.wallet.available, verifiedBody.wallet.reserved], ['25.00', '0.00']);

    const replayed = await fetch(`${baseUrl}/payments/${createdBody.payment.id}/verify`, { method: 'POST', headers });
    assert.equal(replayed.status, 201);
    const replayedBody = await replayed.json() as { credited: boolean; wallet: { available: string } };
    assert.equal(replayedBody.credited, false);
    assert.equal(replayedBody.wallet.available, '25.00');

    const ledger = await fetch(`${baseUrl}/wallet/ledger?currency=EUR`, { headers: { cookie: workspace.cookie } });
    const ledgerBody = await ledger.json() as { items: Array<{ type: string; amount: string; referenceType: string; referenceId: string }> };
    assert.equal(ledgerBody.items.length, 1);
    assert.equal(ledgerBody.items[0]?.type, 'TOP_UP');
    assert.equal(ledgerBody.items[0]?.amount, '25.00');
    assert.equal(ledgerBody.items[0]?.referenceType, 'PAYMENT');
    assert.equal(ledgerBody.items[0]?.referenceId, createdBody.payment.id);

    const audit = await prismaService.auditLog.findMany({
      where: { customerId: workspace.customer.id, targetType: 'PAYMENT' },
      orderBy: { createdAt: 'asc' },
    });
    assert.deepEqual(audit.map((entry) => entry.action), ['PAYMENT_TOPUP_CREATED', 'PAYMENT_TOPUP_CREDITED']);
    assert.ok(audit.every((entry) => !JSON.stringify(entry.metadata).includes('checkout')));

    const shippedState = await prismaService.payment.findUniqueOrThrow({ where: { id: createdBody.payment.id } });
    assert.equal(shippedState.status, 'SUCCEEDED');
    assert.equal(shippedState.providerReference?.startsWith('mockpay-'), true);

    // A provider decline marks the payment failed and leaves the wallet untouched.
    mock.setScenario('payment-failure');
    const declined = await fetch(`${baseUrl}/payments/top-up`, {
      method: 'POST', headers,
      body: JSON.stringify({ provider: 'mock-payment', currency: 'EUR', amount: '10.00' }),
    });
    const declinedBody = await declined.json() as { payment: { id: string } };
    const declinedVerify = await fetch(`${baseUrl}/payments/${declinedBody.payment.id}/verify`, { method: 'POST', headers });
    assert.equal(declinedVerify.status, 201);
    const declinedResult = await declinedVerify.json() as { credited: boolean; payment: { status: string; failureCode: string } };
    assert.equal(declinedResult.credited, false);
    assert.equal(declinedResult.payment.status, 'FAILED');
    assert.equal(declinedResult.payment.failureCode, 'MOCK_DECLINED');
    mock.setScenario(undefined);

    const afterDecline = await fetch(`${baseUrl}/wallet?currency=EUR`, { headers: { cookie: workspace.cookie } });
    assert.equal((await afterDecline.json() as { wallet: { available: string } }).wallet.available, '25.00');

    // Another tenant cannot read or verify the first tenant's payment.
    const other = await createWorkspace('b');
    const otherHeaders = { cookie: other.cookie, origin: ORIGIN, 'content-type': 'application/json' };
    const crossRead = await fetch(`${baseUrl}/payments/${createdBody.payment.id}`, { headers: { cookie: other.cookie } });
    assert.equal(crossRead.status, 404);
    const crossVerify = await fetch(`${baseUrl}/payments/${createdBody.payment.id}/verify`, { method: 'POST', headers: otherHeaders });
    assert.equal(crossVerify.status, 404);
    const keyReuse = await fetch(`${baseUrl}/payments/top-up`, {
      method: 'POST', headers: otherHeaders,
      body: JSON.stringify({ provider: 'mock-payment', currency: 'EUR', amount: '25.00', idempotencyKey: shippedState.idempotencyKey }),
    });
    assert.equal(keyReuse.status, 409);
  } finally {
    await prismaService.auditLog.deleteMany({ where: { customerId: { in: customerIds } } });
    const wallets = await prismaService.wallet.findMany({ where: { customerId: { in: customerIds } }, select: { id: true } });
    if (wallets.length) {
      await prismaService.walletLedger.deleteMany({ where: { walletId: { in: wallets.map((wallet) => wallet.id) } } });
      await prismaService.wallet.deleteMany({ where: { id: { in: wallets.map((wallet) => wallet.id) } } });
    }
    // Invoices reference payments (M6-03), so they go first.
    await prismaService.invoice.deleteMany({ where: { customerId: { in: customerIds } } });
    await prismaService.payment.deleteMany({ where: { customerId: { in: customerIds } } });
    await prismaService.session.deleteMany({ where: { userId: { in: userIds } } });
    await prismaService.membership.deleteMany({ where: { userId: { in: userIds } } });
    await prismaService.user.deleteMany({ where: { id: { in: userIds } } });
    await prismaService.customer.deleteMany({ where: { id: { in: customerIds } } });
    await app.close();
    if (previousOrigin === undefined) delete process.env.WEB_ORIGIN;
    else process.env.WEB_ORIGIN = previousOrigin;
  }
});

after(async () => { await prisma.$disconnect(); });

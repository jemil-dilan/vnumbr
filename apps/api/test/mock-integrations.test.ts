import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  LocalStorageAdapter,
  ManualFxAdapter,
  MissingFxRateError,
  MockEmailAdapter,
  MockInstantAdapter,
  MockPaymentAdapter,
  MockProviderError,
  MockRentalAdapter,
  MockScenarioError,
  resolveScenario,
} from '../src/integrations/index.js';

const NOW = new Date('2026-12-04T10:00:00.000Z');
const clock = () => NOW;

test('instant mock returns deterministic inventory and every SMS branch', async () => {
  const adapter = new MockInstantAdapter(clock);

  assert.equal(adapter.isConfigured(), true);
  assert.deepEqual((await adapter.getCountries()).map((country) => country.code), ['FR', 'BE', 'DE', 'US', 'GB', 'CI']);
  assert.equal((await adapter.getApps('FR')).length, 4);
  assert.equal((await adapter.getApps('CI')).length, 3);
  assert.deepEqual(await adapter.getBalance(), { amount: '250.00', currency: 'EUR' });

  const first = await adapter.requestNumber({ countryCode: 'FR', appName: 'WhatsApp' });
  const second = await adapter.requestNumber({ countryCode: 'FR', appName: 'WhatsApp' });
  assert.equal(first.providerOrderId, 'mock-pva-0001');
  assert.equal(first.phoneE164, '+33639980101');
  assert.equal(first.price, '0.45');
  assert.equal(second.providerOrderId, 'mock-pva-0002');
  assert.equal(second.phoneE164, '+33639980102');
  assert.equal(first.expiresAt.toISOString(), '2026-12-04T10:20:00.000Z');

  const received = await adapter.getSms(first.providerOrderId);
  assert.equal(received.status, 'RECEIVED');
  assert.equal(received.code, '123456');
  assert.equal((await adapter.getSms(first.providerOrderId, 'no-code')).status, 'PENDING');
  assert.equal((await adapter.getSms(first.providerOrderId, 'timeout')).status, 'EXPIRED');

  await assert.rejects(
    () => adapter.getSms(first.providerOrderId, 'provider-error'),
    (error: unknown) => error instanceof MockProviderError && error.code === 'PROVIDER_ERROR',
  );
  await assert.rejects(
    () => adapter.requestNumber({ countryCode: 'FR', appName: 'WhatsApp', scenario: 'out-of-stock' }),
    (error: unknown) => error instanceof MockProviderError && error.code === 'OUT_OF_STOCK',
  );
  await assert.rejects(
    () => adapter.requestNumber({ countryCode: 'FR', appName: 'WhatsApp', scenario: 'refused' }),
    (error: unknown) => error instanceof MockProviderError && error.code === 'REFUSED',
  );
  await assert.rejects(
    () => adapter.requestNumber({ countryCode: 'FR', appName: 'WhatsApp', scenario: 'rate-limited' }),
    (error: unknown) => error instanceof MockProviderError && error.code === 'RATE_LIMITED',
  );
  await assert.rejects(
    () => adapter.requestNumber({ countryCode: 'FR', appName: 'WhatsApp', scenario: 'insufficient-balance' }),
    (error: unknown) => error instanceof MockProviderError && error.code === 'INSUFFICIENT_BALANCE',
  );
  await assert.rejects(
    () => adapter.requestNumber({ countryCode: 'FR', appName: 'WhatsApp', scenario: 'timeout' }),
    (error: unknown) => error instanceof MockScenarioError,
  );
  await assert.rejects(
    () => adapter.requestNumber({ countryCode: 'FR', appName: 'Unknown app' }),
    (error: unknown) => error instanceof MockProviderError && error.code === 'INVALID_PARAMETERS',
  );

  const cancelled = await adapter.cancelNumber(second.providerOrderId);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.code, null);

  const history = await adapter.getHistory();
  assert.deepEqual(history.map((order) => order.providerOrderId), [second.providerOrderId, first.providerOrderId]);
  assert.deepEqual(history.map((order) => order.status), ['CANCELLED', 'EXPIRED']);
  assert.equal(history[0]!.phoneE164, second.phoneE164);
  assert.equal((await adapter.getHistory({ countryCode: 'FR', appName: 'WhatsApp' })).length, 2);
  assert.deepEqual(await adapter.getHistory({ countryCode: 'BE' }), []);
  assert.deepEqual(await adapter.getHistory({ appName: 'Telegram' }), []);
});

test('rental mock exposes only mobile inventory and fails provisioning on demand', async () => {
  const adapter = new MockRentalAdapter(clock);

  const france = await adapter.searchNumbers({ countryCode: 'FR' });
  assert.equal(france.length, 2);
  assert.ok(france.every((number) => number.type === 'MOBILE'));
  assert.ok(france.every((number) => number.capabilities.smsInbound));
  assert.deepEqual(await adapter.searchNumbers({ countryCode: 'FR', scenario: 'out-of-stock' }), []);
  await assert.rejects(
    () => adapter.searchNumbers({ countryCode: 'FR', scenario: 'provider-error' }),
    (error: unknown) => error instanceof MockProviderError,
  );

  const provisioned = await adapter.provisionNumber({
    providerNumberId: 'mock-did-fr-001',
    phoneE164: '+33639980201',
    customerReference: 'customer-1',
    termMonths: 1,
  });
  assert.equal(provisioned.providerOrderId, 'mock-didww-order-0001');
  assert.equal(provisioned.status, 'ACTIVE');
  assert.equal(provisioned.periodStart?.toISOString(), NOW.toISOString());
  assert.equal(provisioned.periodEnd?.toISOString(), '2027-01-04T10:00:00.000Z');

  await assert.rejects(
    () => adapter.provisionNumber({ providerNumberId: 'mock-did-fr-001', phoneE164: '+33639980201', customerReference: 'customer-1', termMonths: 1, scenario: 'provisioning-failure' }),
    (error: unknown) => error instanceof MockProviderError && error.code === 'PROVISIONING_FAILED',
  );
  await assert.rejects(
    () => adapter.provisionNumber({ providerNumberId: 'unknown', phoneE164: '+33639980201', customerReference: 'customer-1', termMonths: 1 }),
    (error: unknown) => error instanceof MockProviderError,
  );

  await adapter.releaseNumber('mock-did-fr-001');
  await assert.rejects(
    () => adapter.releaseNumber('mock-did-fr-001', 'provider-error'),
    (error: unknown) => error instanceof MockProviderError,
  );
});

test('payment mock covers success, failure, pending, refund and webhooks', async () => {
  const adapter = new MockPaymentAdapter(clock);
  const input = {
    paymentId: 'payment-1',
    amount: '12.50',
    currency: 'EUR',
    description: 'Recharge portefeuille',
    customer: { id: 'customer-1', name: 'Ada Lovelace', email: 'ada@example.test' },
    returnUrl: 'https://vnumber.test/return',
    notifyUrl: 'https://api.vnumber.test/webhook',
  };

  const success = await adapter.createIntent(input);
  assert.equal(success.status, 'PENDING');
  assert.match(success.reference, /^mockpay-success-/);
  const verified = await adapter.verifyPayment(success.reference);
  assert.equal(verified.status, 'SUCCEEDED');
  assert.equal(verified.paidAt?.toISOString(), NOW.toISOString());

  const refunded = await adapter.refund({ reference: success.reference, amount: '12.50' });
  assert.equal(refunded.status, 'REFUNDED');
  const partial = await adapter.refund({ reference: success.reference, amount: '2.50' });
  assert.equal(partial.status, 'PARTIALLY_REFUNDED');

  adapter.setScenario('payment-failure');
  const failure = await adapter.createIntent(input);
  assert.match(failure.reference, /^mockpay-payment-failure-/);
  const failed = await adapter.verifyPayment(failure.reference);
  assert.equal(failed.status, 'FAILED');
  assert.equal(failed.failureCode, 'MOCK_DECLINED');
  await assert.rejects(() => adapter.refund({ reference: failure.reference, amount: '12.50' }));

  adapter.setScenario('payment-pending');
  const pending = await adapter.createIntent(input);
  assert.equal((await adapter.verifyPayment(pending.reference)).status, 'PENDING');

  adapter.setScenario('provider-error');
  await assert.rejects(() => adapter.createIntent(input), (error: unknown) => error instanceof MockProviderError);
  adapter.setScenario(undefined);

  await assert.rejects(() => adapter.createIntent({ ...input, amount: '0.00' }));
  await assert.rejects(() => adapter.createIntent({ ...input, currency: 'EURO' }));

  const event = adapter.parseWebhook({
    id: 'evt_1',
    type: 'payment.succeeded',
    data: { reference: success.reference, amount: '12.50', currency: 'EUR' },
  }, {});
  assert.equal(event.eventId, 'evt_1');
  assert.equal(event.status, 'SUCCEEDED');
  assert.equal(event.reference, success.reference);
  assert.equal(adapter.verifySignature(event.payload, {}), true);
  assert.equal(adapter.verifySignature(event.payload, { 'x-mock-signature': 'invalid' }), false);
  assert.throws(() => adapter.parseWebhook({ type: 'payment.succeeded' }, {}));
});

test('email mock records messages and can force a provider error', async () => {
  const adapter = new MockEmailAdapter('success', clock);
  const sent = await adapter.send({ to: ['ada@example.test'], subject: 'Bienvenue', text: 'Bonjour' });
  assert.equal(sent.messageId, 'mock-email-0001');
  assert.deepEqual(sent.accepted, ['ada@example.test']);
  assert.equal(adapter.messages.length, 1);
  await assert.rejects(() => adapter.send({ to: 'not-an-email', subject: 'x', text: 'y' }));

  const failing = new MockEmailAdapter('provider-error', clock);
  await assert.rejects(() => failing.send({ to: 'ada@example.test', subject: 'x', text: 'y' }), (error: unknown) => error instanceof MockProviderError);
});

test('local storage writes, reads, signs and blocks path traversal', async () => {
  const root = await mkdtemp(join(tmpdir(), 'vnumber-storage-'));
  const adapter = new LocalStorageAdapter(root);
  try {
    const body = new TextEncoder().encode('private document');
    const stored = await adapter.put({ key: 'documents/customer-1/id.txt', body, contentType: 'text/plain' });
    assert.equal(stored.size, body.byteLength);
    assert.equal(stored.contentType, 'text/plain');
    assert.match(stored.checksum, /^[0-9a-f]{64}$/);
    assert.equal(await adapter.exists('documents/customer-1/id.txt'), true);
    assert.equal(new TextDecoder().decode(await adapter.get('documents/customer-1/id.txt')), 'private document');
    assert.match(await adapter.signedUrl('documents/customer-1/id.txt'), /^mock-storage:\/\//);

    await assert.rejects(() => adapter.put({ key: '../escape.txt', body }));
    await assert.rejects(() => adapter.put({ key: '/absolute.txt', body }));
    await assert.rejects(() => adapter.put({ key: 'documents\\escape.txt', body }));

    await adapter.delete('documents/customer-1/id.txt');
    assert.equal(await adapter.exists('documents/customer-1/id.txt'), false);
    await adapter.delete('documents/customer-1/id.txt');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('manual FX returns fixed snapshots and fails closed when a rate is missing', async () => {
  const adapter = new ManualFxAdapter();
  const eurXaf = await adapter.getRate('EUR', 'XAF');
  assert.equal(eurXaf.rate, '655.957');
  assert.equal(eurXaf.source, 'MANUAL');
  assert.equal((await adapter.getRate('eur', 'eur')).rate, '1');
  await assert.rejects(
    () => adapter.getRate('GBP', 'EUR'),
    (error: unknown) => error instanceof MissingFxRateError,
  );
});

test('scenario resolution prefers the call, then the environment', () => {
  const previous = process.env.MOCK_SCENARIO;
  try {
    process.env.MOCK_SCENARIO = 'timeout';
    assert.equal(resolveScenario(undefined, ['success', 'timeout']), 'timeout');
    assert.equal(resolveScenario('success', ['success', 'timeout']), 'success');
    assert.throws(() => resolveScenario('payment-failure', ['success']), (error: unknown) => error instanceof MockScenarioError);
  } finally {
    if (previous === undefined) delete process.env.MOCK_SCENARIO;
    else process.env.MOCK_SCENARIO = previous;
  }
});

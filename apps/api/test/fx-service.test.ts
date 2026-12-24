import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { ServiceUnavailableException } from '@nestjs/common';
import { FxService } from '../src/integrations/fx/fx.service.js';

const originalFetch = globalThis.fetch;
const originalKey = process.env.EXCHANGE_RATE_API_KEY;
const originalSupported = process.env.SUPPORTED_CURRENCIES;

function restoreEnv(): void {
  if (originalKey === undefined) delete process.env.EXCHANGE_RATE_API_KEY;
  else process.env.EXCHANGE_RATE_API_KEY = originalKey;
  if (originalSupported === undefined) delete process.env.SUPPORTED_CURRENCIES;
  else process.env.SUPPORTED_CURRENCIES = originalSupported;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  restoreEnv();
});

test('uses the free live EUR feed, caches it and converts with exact floor arithmetic', async () => {
  delete process.env.EXCHANGE_RATE_API_KEY;
  process.env.SUPPORTED_CURRENCIES = 'EUR,XAF,USD';
  let calls = 0;
  let requested = '';
  globalThis.fetch = (async (input: string | URL | Request) => {
    calls += 1;
    requested = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    return jsonResponse({
      result: 'success',
      base_code: 'EUR',
      rates: { EUR: 1, USD: 1.087654, XAF: 655.957, GBP: 0.85 },
    });
  }) as typeof fetch;

  const fx = new FxService();
  const rates = await fx.getRates();

  assert.equal(requested, 'https://open.er-api.com/v6/latest/EUR');
  assert.deepEqual(rates, { EUR: 1, USD: 1.087654, XAF: 655.957 });

  const usdToEur = await fx.convertCents(10_000n, 'USD', 'EUR');
  assert.equal(usdToEur.centsOut, 9194n, '10.00 USD floors to 9.19 EUR at 1.087654');
  assert.equal(usdToEur.rate, '0.919410');

  const eurToUsd = await fx.convertCents(1_000n, 'EUR', 'USD');
  assert.equal(eurToUsd.centsOut, 1087n);
  assert.equal(eurToUsd.rate, '1.087654');
  assert.equal(calls, 1, 'the live snapshot is cached across conversions');
});

test('uses the keyed exchangerate-api endpoint when an API key is configured', async () => {
  process.env.EXCHANGE_RATE_API_KEY = 'fx-test-key';
  process.env.SUPPORTED_CURRENCIES = 'EUR,XAF,USD';
  let requested = '';
  globalThis.fetch = (async (input: string | URL | Request) => {
    requested = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    return jsonResponse({
      result: 'success',
      base_code: 'EUR',
      conversion_rates: { EUR: 1, USD: 1.1, XAF: 655.957 },
    });
  }) as typeof fetch;

  const rates = await new FxService().getRates();

  assert.equal(requested, 'https://v6.exchangerate-api.com/v6/fx-test-key/latest/EUR');
  assert.equal(rates.USD, 1.1);
});

test('fails closed when the FX provider errors, responds invalidly or lacks a requested rate', async () => {
  delete process.env.EXCHANGE_RATE_API_KEY;
  process.env.SUPPORTED_CURRENCIES = 'EUR,XAF,USD';

  globalThis.fetch = (async () => jsonResponse({ error: 'down' }, 503)) as typeof fetch;
  await assert.rejects(
    () => new FxService().getRates(),
    (error: unknown) => error instanceof ServiceUnavailableException,
  );

  globalThis.fetch = (async () => jsonResponse({ result: 'error' })) as typeof fetch;
  await assert.rejects(
    () => new FxService().getRates(),
    (error: unknown) => error instanceof ServiceUnavailableException,
  );

  globalThis.fetch = (async () => jsonResponse({
    result: 'success',
    base_code: 'EUR',
    rates: { EUR: 1, XAF: 655.957 },
  })) as typeof fetch;
  const fx = new FxService();
  await assert.rejects(
    () => fx.convertCents(1_000n, 'EUR', 'USD'),
    (error: unknown) => error instanceof ServiceUnavailableException,
  );
});

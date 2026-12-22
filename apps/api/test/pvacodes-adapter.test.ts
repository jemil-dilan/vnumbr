import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PvacodesAdapter,
  PvacodesError,
  parseProviderAmount,
  redactPvacodesUrl,
  slugifyAppName,
} from '../src/integrations/index.js';

const API_KEY = 'pvacodes-test-key-should-never-leak';
const NOW = 1_765_000_000_000;

interface Call {
  url: URL;
}

function envelope(data: unknown, code = '1000', message = 'Success.') {
  return { status: { code, message }, data };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function fakeFetch(handler: (url: URL) => Response): { calls: Call[]; fetchImpl: typeof fetch } {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const url = new URL(String(input));
    calls.push({ url });
    return handler(url);
  };
  return { calls, fetchImpl };
}

function adapterWith(
  fetchImpl: typeof fetch,
  overrides: {
    apiKey?: string;
    cacheTtlMs?: number;
    sleep?: (ms: number) => Promise<void>;
    random?: () => number;
  } = {},
) {
  return new PvacodesAdapter({
    apiKey: overrides.apiKey ?? API_KEY,
    baseUrl: 'https://pvacodes.test/app/api.php',
    fetchImpl,
    cacheTtlMs: overrides.cacheTtlMs ?? 60_000,
    now: () => NOW,
    catalogCurrency: 'EUR',
    sleep: overrides.sleep ?? (async () => {}),
    random: overrides.random ?? (() => 0),
  });
}

test('PVACodes catalogue maps the full ISO country list and keeps the key out of every message', async () => {
  const { calls, fetchImpl } = fakeFetch((url) => {
    const action = url.searchParams.get('do');
    if (action === 'get_countries') {
      return jsonResponse(envelope([
        { name: 'France' },
        { name: 'Belgique' },
        { name: 'Belgium' },
        { name: 'USA' },
        { name: 'Côte d’Ivoire' },
        { name: 'Royaume-Uni' },
        { name: 'Narnia' },
      ]));
    }
    if (action === 'get_apps') {
      assert.equal(url.searchParams.get('country'), 'France');
      return jsonResponse(envelope([
        { name: 'WhatsApp', price: '0.45' },
        { name: 'Telegram', price: 0.4 },
        { name: 'Broken', price: 'not-a-price' },
      ]));
    }
    if (action === 'check_balance') return jsonResponse(envelope('123.40'));
    return jsonResponse(envelope([], '1005', 'Invalid action.'));
  });

  const adapter = adapterWith(fetchImpl);
  assert.equal(adapter.isConfigured(), true);

  // Every ISO name is mapped, duplicates collapse to the first provider
  // spelling, and unknown names are skipped rather than guessed.
  const countries = await adapter.getCountries();
  assert.deepEqual(countries, [
    { code: 'FR', name: 'France', callingCode: '' },
    { code: 'BE', name: 'Belgique', callingCode: '' },
    { code: 'US', name: 'USA', callingCode: '' },
    { code: 'CI', name: 'Côte d’Ivoire', callingCode: '' },
    { code: 'GB', name: 'Royaume-Uni', callingCode: '' },
  ]);

  const apps = await adapter.getApps('FR');
  assert.deepEqual(apps, [
    { id: 'FR:whatsapp', name: 'WhatsApp', price: '0.45', currency: 'EUR' },
    { id: 'FR:telegram', name: 'Telegram', price: '0.40', currency: 'EUR' },
  ]);
  assert.deepEqual(await adapter.getPrice('fr', 'whatsapp'), { amount: '0.45', currency: 'EUR' });
  assert.deepEqual(await adapter.getBalance(), { amount: '123.40', currency: null });

  // Every outbound URL carries the key server-side, never in a returned value.
  assert.ok(calls.length >= 3);
  for (const call of calls) assert.equal(call.url.searchParams.get('key'), API_KEY);
  assert.equal(JSON.stringify(countries).includes(API_KEY), false);
  assert.equal(JSON.stringify(apps).includes(API_KEY), false);
  assert.equal(redactPvacodesUrl(calls[0]!.url.toString()).includes(API_KEY), false);
  assert.match(redactPvacodesUrl('https://x.test/a?key=secret&do=get_countries'), /key=\*\*\*/);
});

test('PVACodes forwards the exact provider country spelling for non-launch markets', async () => {
  const seen: Record<string, string> = {};
  const { fetchImpl } = fakeFetch((url) => {
    const action = url.searchParams.get('do');
    if (action === 'get_countries') {
      return jsonResponse(envelope([{ name: 'USA' }, { name: 'Côte d’Ivoire' }]));
    }
    if (action === 'get_apps') {
      seen.apps = url.searchParams.get('country') ?? '';
      return jsonResponse(envelope([{ name: 'WhatsApp', price: '0.35' }]));
    }
    if (action === 'get_number') {
      seen.number = url.searchParams.get('country') ?? '';
      return jsonResponse({ status: { code: '1000', message: 'Success.' }, data: '+12025550101', id: 42 });
    }
    if (action === 'get_sms') {
      seen.sms = url.searchParams.get('country') ?? '';
      return jsonResponse(envelope('123456'));
    }
    return jsonResponse(envelope(null, '1005', 'bad'));
  });
  const adapter = adapterWith(fetchImpl);
  await adapter.getCountries();
  await adapter.getApps('US');
  assert.equal(seen.apps, 'USA');

  const number = await adapter.requestNumber({ countryCode: 'US', appName: 'WhatsApp', countryName: 'USA' });
  assert.equal(seen.number, 'USA');
  assert.equal(number.phoneE164, '+12025550101');

  const sms = await adapter.getSms('42', { countryCode: 'CI', countryName: 'Côte d’Ivoire', appName: 'WhatsApp', number: '+2250102030401' });
  assert.equal(seen.sms, 'Côte d’Ivoire');
  assert.equal(sms.status, 'RECEIVED');

  // Even with a cold cache the ISO fallback still reaches any recognised country.
  adapter.clearCache();
  await adapter.getApps('GB');
  assert.equal(seen.apps, 'United Kingdom');
});

test('PVACodes caches catalogue reads and bypasses the cache when asked', async () => {
  const { calls, fetchImpl } = fakeFetch((url) => {
    if (url.searchParams.get('do') === 'get_countries') return jsonResponse(envelope([{ name: 'France' }]));
    if (url.searchParams.get('do') === 'get_apps') return jsonResponse(envelope([{ name: 'WhatsApp', price: '0.45' }]));
    return jsonResponse(envelope([]));
  });
  const adapter = adapterWith(fetchImpl);

  await adapter.getCountries();
  await adapter.getCountries();
  assert.equal(calls.filter((call) => call.url.searchParams.get('do') === 'get_countries').length, 1);

  await adapter.getApps('FR');
  await adapter.getApps('FR');
  assert.equal(calls.filter((call) => call.url.searchParams.get('do') === 'get_apps').length, 1);

  adapter.clearCache();
  await adapter.getCountries();
  assert.equal(calls.filter((call) => call.url.searchParams.get('do') === 'get_countries').length, 2);
});

test('PVACodes maps provider error codes to stable internal codes', async () => {
  const cases: Array<{ name: string; response: Response; code: string; retryable?: boolean }> = [
    { name: 'invalid key', response: jsonResponse(envelope(null, '1002', 'Invalid key')), code: 'INVALID_KEY' },
    { name: 'balance', response: jsonResponse(envelope(null, '1003', 'Low balance')), code: 'INSUFFICIENT_BALANCE' },
    { name: 'proxy balance', response: jsonResponse(envelope(null, '2002', 'Low proxy balance')), code: 'INSUFFICIENT_BALANCE' },
    { name: 'retry later', response: jsonResponse(envelope(null, '2003', 'Try later')), code: 'RATE_LIMITED', retryable: true },
    { name: 'out of stock', response: jsonResponse(envelope(null, '2000', 'No stock')), code: 'OUT_OF_STOCK' },
    { name: 'refused', response: jsonResponse(envelope(null, '2001', 'Refused')), code: 'REFUSED' },
    { name: 'invalid parameters', response: jsonResponse(envelope(null, '1005', 'Bad params')), code: 'INVALID_PARAMETERS' },
    { name: 'http 429', response: jsonResponse({}, 429), code: 'RATE_LIMITED', retryable: true },
    { name: 'http 500', response: jsonResponse({}, 500), code: 'PROVIDER_ERROR' },
    { name: 'invalid envelope', response: jsonResponse({ hello: 'world' }), code: 'PROVIDER_ERROR' },
  ];

  for (const item of cases) {
    const adapter = adapterWith(fakeFetch(() => item.response).fetchImpl);
    await assert.rejects(
      () => adapter.getCountries(),
      (error: unknown) => {
        assert.ok(error instanceof PvacodesError, item.name);
        assert.equal(error.code, item.code, item.name);
        if (item.retryable) assert.equal(error.retryable, true, item.name);
        assert.equal(String(error).includes(API_KEY), false, item.name);
        return true;
      },
    );
  }
});

test('PVACodes never forwards a network error that contains the API key', async () => {
  const failing: typeof fetch = async (input) => {
    throw new Error(`connect ECONNREFUSED ${String(input)}`);
  };
  const adapter = adapterWith(failing);
  await assert.rejects(
    () => adapter.getCountries(),
    (error: unknown) => {
      assert.ok(error instanceof PvacodesError);
      assert.equal(error.code, 'PROVIDER_ERROR');
      assert.equal(error.retryable, true);
      assert.equal(String(error).includes(API_KEY), false);
      return true;
    },
  );
});

test('PVACodes refuses unknown ISO codes and unconfigured keys', async () => {
  const { fetchImpl } = fakeFetch(() => jsonResponse(envelope([{ name: 'France' }])));
  const configured = adapterWith(fetchImpl);
  await assert.rejects(
    () => configured.getApps('ZZ'),
    (error: unknown) => error instanceof PvacodesError && error.code === 'INVALID_PARAMETERS',
  );
  await assert.rejects(
    () => configured.getPrice('FR', 'Unknown app'),
    (error: unknown) => error instanceof PvacodesError && error.code === 'INVALID_PARAMETERS',
  );

  const unconfigured = adapterWith(fetchImpl, { apiKey: '' });
  assert.equal(unconfigured.isConfigured(), false);
  await assert.rejects(
    () => unconfigured.getCountries(),
    (error: unknown) => error instanceof PvacodesError && error.code === 'NOT_CONFIGURED',
  );
});

test('PVACodes requestNumber maps provider response and keeps key out of errors', async () => {
  const { calls, fetchImpl } = fakeFetch((url) => {
    const action = url.searchParams.get('do');
    if (action === 'get_countries') return jsonResponse(envelope([{ name: 'France' }]));
    if (action === 'get_apps') return jsonResponse(envelope([{ name: 'WhatsApp', price: '0.45' }]));
    if (action === 'get_number') {
      assert.equal(url.searchParams.get('country'), 'France');
      assert.equal(url.searchParams.get('app'), 'WhatsApp');
      return jsonResponse({ status: { code: '1000', message: 'Success.' }, data: '+33601020304', id: 9876 });
    }
    return jsonResponse(envelope(null, '1005', 'bad'));
  });
  const adapter = adapterWith(fetchImpl);
  const number = await adapter.requestNumber({ countryCode: 'FR', appName: 'WhatsApp' });
  assert.equal(number.provider, 'pvacodes');
  assert.equal(number.providerOrderId, '9876');
  assert.equal(number.phoneE164, '+33601020304');
  assert.equal(number.countryCode, 'FR');
  assert.equal(number.appName, 'WhatsApp');
  assert.ok(number.expiresAt instanceof Date);
  for (const call of calls) assert.equal(call.url.searchParams.get('key'), API_KEY);
  assert.equal(JSON.stringify(number).includes(API_KEY), false);
});

test('PVACodes requestNumber maps out-of-stock and provider errors', async () => {
  const adapter = adapterWith(fakeFetch(() => jsonResponse(envelope(null, '2000', 'No stock'))).fetchImpl);
  await assert.rejects(
    () => adapter.requestNumber({ countryCode: 'FR', appName: 'WhatsApp' }),
    (error: unknown) => error instanceof PvacodesError && error.code === 'OUT_OF_STOCK',
  );
});

test('PVACodes getSms returns pending then received code', async () => {
  let calls = 0;
  const { fetchImpl } = fakeFetch((url) => {
    const action = url.searchParams.get('do');
    if (action === 'get_countries') return jsonResponse(envelope([{ name: 'France' }]));
    if (action === 'get_sms') {
      calls += 1;
      assert.equal(url.searchParams.get('country'), 'France');
      assert.equal(url.searchParams.get('app'), 'WhatsApp');
      assert.equal(url.searchParams.get('number'), '+33601020304');
      return calls === 1
        ? jsonResponse(envelope('', '1000', 'Success.'))
        : jsonResponse(envelope('123456', '1000', 'Success.'));
    }
    return jsonResponse(envelope(null, '1005', 'bad'));
  });
  const adapter = adapterWith(fetchImpl);
  const pending = await adapter.getSms('9876', { countryCode: 'FR', appName: 'WhatsApp', number: '+33601020304' });
  assert.deepEqual(pending, { providerOrderId: '9876', status: 'PENDING', code: null, receivedAt: null });
  const received = await adapter.getSms('9876', { countryCode: 'FR', appName: 'WhatsApp', number: '+33601020304' });
  assert.equal(received.status, 'RECEIVED');
  assert.equal(received.code, '123456');
  assert.ok(received.receivedAt instanceof Date);
});

test('PVACodes cancelNumber treats code-during-cancel as not cancelled', async () => {
  const { fetchImpl } = fakeFetch((url) => {
    if (url.searchParams.get('do') === 'cancel_number') {
      assert.equal(url.searchParams.get('number_id'), '9876');
      return jsonResponse(envelope('654321', '1000', 'Success.'));
    }
    return jsonResponse(envelope(null, '1005', 'bad'));
  });
  const adapter = adapterWith(fetchImpl);
  const result = await adapter.cancelNumber('9876');
  assert.equal(result.cancelled, false);
  assert.equal(result.code, '654321');
});

test('PVACodes cancelNumber confirms plain cancellation', async () => {
  const { fetchImpl } = fakeFetch((url) => {
    if (url.searchParams.get('do') === 'cancel_number') return jsonResponse(envelope('', '1000', 'Success.'));
    return jsonResponse(envelope(null, '1005', 'bad'));
  });
  const adapter = adapterWith(fetchImpl);
  const result = await adapter.cancelNumber('9876');
  assert.deepEqual(result, { providerOrderId: '9876', cancelled: true, code: null, receivedAt: null });
});

test('PVACodes getHistory normalises provider rows and keeps the key out of the result', async () => {
  const { calls, fetchImpl } = fakeFetch((url) => {
    const action = url.searchParams.get('do');
    if (action === 'get_countries') return jsonResponse(envelope([{ name: 'France' }]));
    if (action === 'get_history') {
      assert.equal(url.searchParams.get('country'), 'France');
      assert.equal(url.searchParams.get('app'), 'WhatsApp');
      return jsonResponse(envelope([
        {
          id: 42,
          number: '+33601020304',
          country: 'France',
          app: 'WhatsApp',
          status: 'done',
          created_at: '2026-12-01T10:00:00.000Z',
        },
        { id: '43', number: '+33601020305', country: 'France', app: 'WhatsApp', code: '999111' },
        { id: 44, country: 'Belgique', app: 'Telegram', status: 'cancelled' },
        { id: 45, country: 'Narnia', status: 'mystery' },
        'not-a-row',
      ]));
    }
    return jsonResponse(envelope(null, '1005', 'bad'));
  });

  const orders = await adapterWith(fetchImpl).getHistory({ countryCode: 'FR', appName: 'WhatsApp' });
  assert.equal(orders.length, 4);
  assert.deepEqual(orders[0], {
    providerOrderId: '42',
    phoneE164: '+33601020304',
    countryCode: 'FR',
    appName: 'WhatsApp',
    status: 'RECEIVED',
    code: null,
    createdAt: new Date('2026-12-01T10:00:00.000Z'),
  });
  assert.equal(orders[1]!.status, 'RECEIVED');
  assert.equal(orders[1]!.code, '999111');
  assert.equal(orders[2]!.status, 'CANCELLED');
  assert.equal(orders[2]!.countryCode, 'BE');
  assert.equal(orders[3]!.countryCode, null);
  assert.equal(orders[3]!.status, 'UNKNOWN');

  for (const call of calls) assert.equal(call.url.searchParams.get('key'), API_KEY);
  assert.equal(JSON.stringify(orders).includes(API_KEY), false);
});

test('PVACodes getHistory accepts an empty history and rejects a malformed one', async () => {
  const empty = adapterWith(fakeFetch(() => jsonResponse(envelope([]))).fetchImpl);
  assert.deepEqual(await empty.getHistory(), []);

  const malformed = adapterWith(fakeFetch(() => jsonResponse(envelope({ orders: [] }))).fetchImpl);
  await assert.rejects(
    () => malformed.getHistory(),
    (error: unknown) => error instanceof PvacodesError && error.code === 'PROVIDER_ERROR',
  );
});

test('PVACodes retries rate limits with exponential backoff and jitter', async () => {
  const sleeps: number[] = [];
  let attempts = 0;
  const { calls, fetchImpl } = fakeFetch((url) => {
    if (url.searchParams.get('do') === 'get_sms') {
      attempts += 1;
      return attempts < 3
        ? jsonResponse(envelope(null, '2003', 'Try again later'))
        : jsonResponse(envelope('123456'));
    }
    return jsonResponse(envelope(null, '1005', 'bad'));
  });
  const adapter = adapterWith(fetchImpl, {
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    random: () => 0.5,
  });

  const result = await adapter.getSms('9876', { countryCode: 'FR', appName: 'WhatsApp', number: '+33601020304' });
  assert.equal(result.status, 'RECEIVED');
  assert.equal(attempts, 3);
  assert.equal(calls.length, 3);
  assert.equal(sleeps.length, 2);
  assert.ok(sleeps[0]! >= 500 && sleeps[0]! < 625);
  assert.ok(sleeps[1]! >= 1000 && sleeps[1]! < 1250);
});

test('PVACodes stops retrying at the hard bound and surfaces the stable rate-limit code', async () => {
  let attempts = 0;
  const adapter = adapterWith(fakeFetch(() => {
    attempts += 1;
    return jsonResponse(envelope(null, '429', 'Too many requests'));
  }).fetchImpl);

  await assert.rejects(
    () => adapter.getSms('9876', { countryCode: 'FR', appName: 'WhatsApp', number: '+33601020304' }),
    (error: unknown) => error instanceof PvacodesError && error.code === 'RATE_LIMITED' && error.retryable,
  );
  assert.equal(attempts, 3);
});

test('PVACodes requestNumber maps refused and insufficient provider balance', async () => {
  const cases: Array<{ providerCode: string; expected: string }> = [
    { providerCode: '2001', expected: 'REFUSED' },
    { providerCode: '1003', expected: 'INSUFFICIENT_BALANCE' },
    { providerCode: '2002', expected: 'INSUFFICIENT_BALANCE' },
  ];
  for (const item of cases) {
    const adapter = adapterWith(fakeFetch(() => jsonResponse(envelope(null, item.providerCode, 'No'))).fetchImpl);
    await assert.rejects(
      () => adapter.requestNumber({ countryCode: 'FR', appName: 'WhatsApp' }),
      (error: unknown) => error instanceof PvacodesError && error.code === item.expected,
    );
  }
});

test('catalogue normalisation rejects ambiguous provider values', () => {
  assert.equal(parseProviderAmount('0.45'), '0.45');
  assert.equal(parseProviderAmount('0,4'), '0.40');
  assert.equal(parseProviderAmount(1.2), '1.20');
  assert.equal(parseProviderAmount('0.450'), '0.45');
  assert.equal(parseProviderAmount('0.455'), null);
  assert.equal(parseProviderAmount('12.345'), null);
  assert.equal(parseProviderAmount('-1'), null);
  assert.equal(parseProviderAmount('abc'), null);
  assert.equal(parseProviderAmount(Number.NaN), null);

  assert.equal(slugifyAppName('WhatsApp'), 'whatsapp');
  assert.equal(slugifyAppName('Télégram  Pro'), 'telegram-pro');
  assert.equal(slugifyAppName('***'), 'app');
});

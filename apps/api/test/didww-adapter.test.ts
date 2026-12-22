import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { DidwwAdapter, DidwwError } from '../src/integrations/index.js';

const API_KEY = 'didww-test-key-should-never-leak';
const AUTH_URL = 'https://auth.test/token';
const API_BASE = 'https://api.test/v3';
const NOW = 1_765_000_000_000;

interface Call {
  url: URL;
  init?: RequestInit;
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function tokenResponse(token: string, expiresIn = 900): Response {
  return jsonResponse({ access_token: token, token_type: 'Bearer', expires_in: expiresIn });
}

function fakeFetch(
  handler: (url: URL, init?: RequestInit) => Response | Promise<Response>,
): { calls: Call[]; fetchImpl: typeof fetch } {
  const calls: Call[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof URL ? input.toString() : String(input));
    calls.push({ url, init });
    return handler(url, init);
  };
  return { calls, fetchImpl };
}

function adapterWith(fetchImpl: typeof fetch, overrides: { apiKey?: string; now?: () => number } = {}): DidwwAdapter {
  return new DidwwAdapter({
    apiKey: overrides.apiKey ?? API_KEY,
    authUrl: AUTH_URL,
    apiBaseUrl: API_BASE,
    fetchImpl,
    now: overrides.now ?? (() => NOW),
    catalogCurrency: 'USD',
  });
}

function countryResource(id: string, iso: string, name: string, prefix: string) {
  return { type: 'countries', id, attributes: { iso, name, prefix } };
}

function skuResource(id: string, monthly: string, setup: string) {
  return {
    type: 'stock_keeping_units',
    id,
    attributes: { monthly_price: monthly, setup_price: setup, channels_included_count: 0 },
  };
}

function groupResource(input: {
  id: string;
  countryId: string;
  skuId: string;
  features: string[];
  availableDidsEnabled: boolean;
  needsRegistration?: boolean;
}) {
  return {
    type: 'did_groups',
    id: input.id,
    attributes: { number_type: 'mobile', features: input.features },
    relationships: {
      country: { data: { type: 'countries', id: input.countryId } },
      stock_keeping_units: { data: [{ type: 'stock_keeping_units', id: input.skuId }] },
    },
    meta: {
      is_available: true,
      needs_registration: input.needsRegistration ?? false,
      available_dids_enabled: input.availableDidsEnabled,
    },
  };
}

function didResource(id: string, groupId: string, number: string) {
  return {
    type: 'available_dids',
    id,
    attributes: { number },
    relationships: { did_group: { data: { type: 'did_groups', id: groupId } } },
  };
}

test('getCatalog parses DIDWW countries, mobile groups, SKUs, capabilities and registration', async () => {
  const { fetchImpl, calls } = fakeFetch((url) => {
    if (url.href === AUTH_URL) return tokenResponse('token-1');
    if (url.pathname === '/v3/countries') {
      return jsonResponse({
        data: [
          countryResource('c-fr', 'FR', 'France', '33'),
          countryResource('c-us', 'US', 'United States', '1'),
          countryResource('c-bad', 'FRA', 'Invalid', '999'),
        ],
      });
    }
    if (url.pathname === '/v3/did_groups') {
      return jsonResponse({
        data: [
          groupResource({ id: 'g-fr', countryId: 'c-fr', skuId: 'sku-fr', features: ['sms_in', 'voice_in'], availableDidsEnabled: true }),
          groupResource({ id: 'g-us', countryId: 'c-us', skuId: 'sku-us', features: ['sms_in'], availableDidsEnabled: true, needsRegistration: true }),
          groupResource({ id: 'g-off', countryId: 'c-us', skuId: 'sku-us', features: ['voice_in'], availableDidsEnabled: false }),
          groupResource({ id: 'g-noprice', countryId: 'c-us', skuId: 'sku-missing', features: ['voice_in'], availableDidsEnabled: true }),
          {
            type: 'did_groups',
            id: 'g-unknown',
            attributes: { number_type: 'mobile', features: ['sms_in'] },
            relationships: {},
            meta: { is_available: true, available_dids_enabled: true },
          },
        ],
        included: [
          skuResource('sku-fr', '2.50', '1.00'),
          skuResource('sku-us', '1.20', '0'),
        ],
        links: { next: null },
      });
    }
    if (url.pathname === '/v3/available_dids') {
      return jsonResponse({
        data: [
          didResource('did-fr', 'g-fr', '33123456789'),
          didResource('did-us', 'g-us', '12125550123'),
          didResource('did-off', 'g-off', '12125550999'),
          didResource('did-invalid', 'g-fr', '012345'),
          didResource('did-missing', 'g-not-returned', '33123456780'),
          didResource('did-noprice', 'g-noprice', '12125550888'),
        ],
        links: { next: null },
      });
    }
    throw new Error(`Unexpected URL ${url.pathname}`);
  });

  const adapter = adapterWith(fetchImpl);
  const snapshot = await adapter.getCatalog();

  assert.deepEqual(snapshot.countries, [
    { code: 'FR', name: 'France', callingCode: '+33' },
    { code: 'US', name: 'United States', callingCode: '+1' },
  ]);
  assert.equal(snapshot.mobileGroups, 4);
  assert.equal(snapshot.availableDidsEnabled, true);
  assert.equal(snapshot.availableDidsBlocked, false);
  assert.deepEqual(snapshot.skipped, {
    unknownCountry: 1,
    unknownGroup: 2,
    invalidNumber: 1,
    missingPrice: 1,
  });
  assert.equal(snapshot.numbers.length, 2);

  const france = snapshot.numbers[0]!;
  assert.equal(france.providerNumberId, 'did-fr');
  assert.equal(france.providerSkuId, 'sku-fr');
  assert.equal(france.phoneE164, '+33123456789');
  assert.equal(france.countryCode, 'FR');
  assert.equal(france.type, 'MOBILE');
  assert.deepEqual(france.capabilities, { smsInbound: true, voiceInbound: true });
  assert.equal(france.monthlyCost, '2.50');
  assert.equal(france.setupCost, '1.00');
  assert.equal(france.currency, 'USD');
  assert.equal(france.registrationRequired, false);

  const usa = snapshot.numbers[1]!;
  assert.equal(usa.phoneE164, '+12125550123');
  assert.deepEqual(usa.capabilities, { smsInbound: true, voiceInbound: false });
  assert.equal(usa.setupCost, '0.00');
  assert.equal(usa.registrationRequired, true);

  const authCall = calls.find((call) => call.url.href === AUTH_URL)!;
  assert.equal(new Headers(authCall.init?.headers).get('api-key'), API_KEY);
  const body = JSON.parse(String(authCall.init?.body)) as Record<string, unknown>;
  assert.equal(body.aud, 'api.didww.com');
  assert.equal(body.api_version, '2026-11-19');
  assert.equal(body.scope, 'read');
  const countriesCall = calls.find((call) => call.url.pathname === '/v3/countries')!;
  assert.equal(new Headers(countriesCall.init?.headers).get('authorization'), 'Bearer token-1');
});

test('did_group pagination follows links on the configured environment only', async () => {
  const { fetchImpl } = fakeFetch((url) => {
    if (url.href === AUTH_URL) return tokenResponse('token-1');
    if (url.pathname === '/v3/countries') {
      return jsonResponse({
        data: [countryResource('c-fr', 'FR', 'France', '33'), countryResource('c-us', 'US', 'United States', '1')],
      });
    }
    if (url.pathname === '/v3/did_groups') {
      if (!url.searchParams.get('page[number]')) {
        return jsonResponse({
          data: [groupResource({ id: 'g-fr', countryId: 'c-fr', skuId: 'sku-fr', features: ['sms_in'], availableDidsEnabled: true })],
          included: [skuResource('sku-fr', '2.50', '1.00')],
          links: { next: 'https://sandbox-api.didww.com/v3/did_groups?page%5Bnumber%5D=2&page%5Bsize%5D=100' },
        });
      }
      return jsonResponse({
        data: [groupResource({ id: 'g-us', countryId: 'c-us', skuId: 'sku-us', features: ['sms_in'], availableDidsEnabled: true })],
        included: [skuResource('sku-us', '1.20', '0')],
        links: { next: null },
      });
    }
    if (url.pathname === '/v3/available_dids') {
      return jsonResponse({
        data: [didResource('did-fr', 'g-fr', '33123456789'), didResource('did-us', 'g-us', '12125550123')],
      });
    }
    throw new Error(`Unexpected URL ${url.pathname}`);
  });

  const snapshot = await adapterWith(fetchImpl).getCatalog();
  assert.equal(snapshot.mobileGroups, 2);
  assert.equal(snapshot.numbers.length, 2);
  assert.deepEqual(snapshot.numbers.map((number) => number.countryCode), ['FR', 'US']);
});

test('the bearer token is cached in memory, renewed before expiry, and never logged', async () => {
  let now = NOW;
  let authCalls = 0;
  const { fetchImpl } = fakeFetch((url) => {
    if (url.href === AUTH_URL) {
      authCalls += 1;
      return tokenResponse(`token-${authCalls}`);
    }
    if (url.pathname === '/v3/countries') return jsonResponse({ data: [] });
    if (url.pathname === '/v3/did_groups') return jsonResponse({ data: [], links: { next: null } });
    throw new Error(`Unexpected URL ${url.pathname}`);
  });
  const adapter = adapterWith(fetchImpl, { now: () => now });

  await adapter.getCatalog();
  assert.equal(authCalls, 1, 'a token is minted once');
  now += 60_000;
  await adapter.getCatalog();
  assert.equal(authCalls, 1, 'a valid token is reused');
  now += 800_000;
  await adapter.getCatalog();
  assert.equal(authCalls, 2, 'a token is renewed after its safety window');

  const error = await adapterWith(fakeFetch(() => jsonResponse({ error: 'nope' }, 401)).fetchImpl)
    .getCatalog()
    .then(() => null, (caught: unknown) => caught);
  assert.ok(error instanceof DidwwError);
  assert.equal(error.code, 'AUTH_FAILED');
  assert.equal(error.message.includes(API_KEY), false);
  assert.equal(error.message.includes('token'), false);
});

test('a 401 from the API renews the token once and retries the request', async () => {
  let authCalls = 0;
  let countriesCalls = 0;
  const authorizations: string[] = [];
  const { fetchImpl } = fakeFetch((url, init) => {
    if (url.href === AUTH_URL) {
      authCalls += 1;
      return tokenResponse(`token-${authCalls}`);
    }
    if (url.pathname === '/v3/countries') {
      countriesCalls += 1;
      authorizations.push(new Headers(init?.headers).get('authorization') ?? '');
      if (countriesCalls === 1) return jsonResponse({ errors: [] }, 401);
      return jsonResponse({ data: [] });
    }
    if (url.pathname === '/v3/did_groups') return jsonResponse({ data: [], links: { next: null } });
    throw new Error(`Unexpected URL ${url.pathname}`);
  });

  const snapshot = await adapterWith(fetchImpl).getCatalog();
  assert.equal(authCalls, 2);
  assert.equal(countriesCalls, 2);
  assert.deepEqual(authorizations, ['Bearer token-1', 'Bearer token-2']);
  assert.equal(snapshot.numbers.length, 0);
});

test('available_dids being disabled is reported, not invented', async () => {
  const { fetchImpl } = fakeFetch((url) => {
    if (url.href === AUTH_URL) return tokenResponse('token-1');
    if (url.pathname === '/v3/countries') return jsonResponse({ data: [countryResource('c-fr', 'FR', 'France', '33')] });
    if (url.pathname === '/v3/did_groups') {
      return jsonResponse({
        data: [groupResource({ id: 'g-fr', countryId: 'c-fr', skuId: 'sku-fr', features: ['sms_in'], availableDidsEnabled: true })],
        included: [skuResource('sku-fr', '2.50', '1.00')],
      });
    }
    if (url.pathname === '/v3/available_dids') return jsonResponse({ errors: [] }, 403);
    throw new Error(`Unexpected URL ${url.pathname}`);
  });

  const snapshot = await adapterWith(fetchImpl).getCatalog();
  assert.equal(snapshot.mobileGroups, 1);
  assert.equal(snapshot.availableDidsEnabled, false);
  assert.equal(snapshot.availableDidsBlocked, true);
  assert.equal(snapshot.numbers.length, 0);
});

test('provider failures use safe, typed errors', async () => {
  const unconfigured = new DidwwAdapter({
    apiKey: '',
    authUrl: AUTH_URL,
    apiBaseUrl: API_BASE,
    fetchImpl: fakeFetch(() => jsonResponse({})).fetchImpl,
  });
  assert.equal(unconfigured.isConfigured(), false);
  await assert.rejects(
    () => unconfigured.getCatalog(),
    (error: unknown) => error instanceof DidwwError && error.code === 'NOT_CONFIGURED',
  );

  const unavailable = adapterWith(fakeFetch((url) => {
    if (url.href === AUTH_URL) return tokenResponse('token-1');
    return jsonResponse({ errors: [{ title: API_KEY }] }, 503);
  }).fetchImpl);
  await assert.rejects(
    () => unavailable.getCatalog(),
    (error: unknown) => error instanceof DidwwError && error.code === 'PROVIDER_UNAVAILABLE' && !error.message.includes(API_KEY),
  );

  const limited = adapterWith(fakeFetch((url) => {
    if (url.href === AUTH_URL) return tokenResponse('token-1');
    return jsonResponse({ errors: [] }, 429, { 'retry-after': '7' });
  }).fetchImpl);
  await assert.rejects(
    () => limited.getCatalog(),
    (error: unknown) => error instanceof DidwwError && error.code === 'RATE_LIMITED' && error.retryAfterSeconds === 7,
  );
});

test('searchNumbers filters the catalogue, validates provisioning and releases a DID', async () => {
  const { fetchImpl } = fakeFetch((url, init) => {
    if (url.href === AUTH_URL) return tokenResponse('token-1');
    if (url.pathname === '/v3/countries') {
      return jsonResponse({ data: [countryResource('c-fr', 'FR', 'France', '33'), countryResource('c-us', 'US', 'United States', '1')] });
    }
    if (url.pathname === '/v3/did_groups') {
      return jsonResponse({
        data: [
          groupResource({ id: 'g-fr', countryId: 'c-fr', skuId: 'sku-fr', features: ['sms_in'], availableDidsEnabled: true }),
          groupResource({ id: 'g-us', countryId: 'c-us', skuId: 'sku-us', features: ['sms_in'], availableDidsEnabled: true }),
        ],
        included: [skuResource('sku-fr', '2.50', '1.00'), skuResource('sku-us', '1.20', '0')],
      });
    }
    if (url.pathname === '/v3/available_dids') {
      return jsonResponse({ data: [didResource('did-fr', 'g-fr', '33123456789'), didResource('did-us', 'g-us', '12125550123')] });
    }
    if (url.pathname === '/v3/dids/did-fr' && init?.method === 'PATCH') {
      const sent = JSON.parse(String(init.body)) as { data?: { id?: string; attributes?: { terminated?: boolean } } };
      assert.equal(sent.data?.id, 'did-fr');
      assert.equal(sent.data?.attributes?.terminated, true);
      return jsonResponse({ data: { id: 'did-fr', type: 'dids', attributes: { terminated: true, number: '33123456789' } } });
    }
    throw new Error(`Unexpected URL ${url.pathname}`);
  });
  const adapter = adapterWith(fetchImpl);

  const france = await adapter.searchNumbers({ countryCode: 'fr', type: 'MOBILE' });
  assert.deepEqual(france.map((number) => number.providerNumberId), ['did-fr']);
  assert.deepEqual(await adapter.searchNumbers({ countryCode: 'FR', type: 'MOBILE' }), await adapter.searchNumbers({ countryCode: 'FR' }));

  await assert.rejects(
    () => adapter.provisionNumber({ providerNumberId: 'did-fr', customerReference: 'c-1', termMonths: 1, phoneE164: '+33612345678' }),
    (error: unknown) => error instanceof DidwwError && error.code === 'VALIDATION_FAILED',
  );
  await adapter.releaseNumber('did-fr');
});

function writeAdapter(
  handler: (url: URL, init?: RequestInit) => Response | Promise<Response>,
  overrides: { apiKey?: string; callbackSecret?: string; scope?: 'read' | 'full' } = {},
): DidwwAdapter {
  return new DidwwAdapter({
    apiKey: overrides.apiKey ?? API_KEY,
    authUrl: AUTH_URL,
    apiBaseUrl: API_BASE,
    fetchImpl: fakeFetch(handler).fetchImpl,
    now: () => NOW,
    catalogCurrency: 'USD',
    ...(overrides.callbackSecret !== undefined ? { callbackSecret: overrides.callbackSecret } : {}),
    ...(overrides.scope !== undefined ? { scope: overrides.scope } : {}),
  });
}

test('reserveDid posts the JSON:API reservation and parses the provider response', async () => {
  const adapter = writeAdapter((url) => {
    if (url.href === AUTH_URL) return tokenResponse('token-1');
    if (url.pathname === '/v3/did_reservations') {
      return jsonResponse({
        data: {
          id: 'res-1',
          type: 'did_reservations',
          attributes: { expires_at: '2026-12-04T10:52:16.564Z', created_at: '2026-12-04T10:42:16.577Z', description: 'VNumber' },
          relationships: { available_did: {} },
        },
        meta: { available_count: 9, api_version: '2026-11-19' },
      });
    }
    throw new Error(`Unexpected URL ${url.pathname}`);
  }, { scope: 'full' });

  const reservation = await adapter.reserveDid({ availableDidId: 'did-fr', description: 'VNumber' });
  assert.equal(reservation.id, 'res-1');
  // The 201 response carries only links for available_did; the adapter never
  // invents the value from the request.
  assert.equal(reservation.availableDidId, null);
  assert.equal(reservation.availableDidNumber, null);
  assert.equal(reservation.availableCount, 9);
  assert.ok(reservation.expiresAt instanceof Date);

  await assert.rejects(
    () => adapter.reserveDid({ availableDidId: '  ' }),
    (error: unknown) => error instanceof DidwwError && error.code === 'VALIDATION_FAILED',
  );
});

test('a write operation with a read-scope token maps insufficient_scope to FORBIDDEN', async () => {
  const adapter = writeAdapter((url) => {
    if (url.href === AUTH_URL) return tokenResponse('token-1');
    if (url.pathname === '/v3/did_reservations') {
      return new Response(JSON.stringify({ errors: [{ title: 'Insufficient scope' }] }), {
        status: 403,
        headers: { 'www-authenticate': 'Bearer error="insufficient_scope"' },
      });
    }
    throw new Error(`Unexpected URL ${url.pathname}`);
  });

  const error = await adapter.reserveDid({ availableDidId: 'did-fr' }).then(() => null, (caught: unknown) => caught);
  assert.ok(error instanceof DidwwError);
  assert.equal(error.code, 'FORBIDDEN');
  assert.equal(error.message.includes(API_KEY), false);
});

test('getDidReservation includes the reserved number when asked', async () => {
  const adapter = writeAdapter((url) => {
    if (url.href === AUTH_URL) return tokenResponse('token-1');
    if (url.pathname === '/v3/did_reservations/res-1') {
      assert.equal(url.searchParams.get('include'), 'available_did');
      return jsonResponse({
        data: {
          id: 'res-1',
          type: 'did_reservations',
          attributes: { expires_at: '2026-12-04T10:52:16.564Z', created_at: null, description: null },
          relationships: { available_did: { data: { type: 'available_dids', id: 'did-fr' } } },
        },
        included: [{ id: 'did-fr', type: 'available_dids', attributes: { number: '33123456789' } }],
        meta: { available_count: 8 },
      });
    }
    throw new Error(`Unexpected URL ${url.pathname}`);
  });

  const reservation = await adapter.getDidReservation('res-1', { includeAvailableDid: true });
  assert.equal(reservation.availableDidId, 'did-fr');
  assert.equal(reservation.availableDidNumber, '33123456789');
});

test('deleteDidReservation handles 204 and 404', async () => {
  const adapter = writeAdapter((url) => {
    if (url.href === AUTH_URL) return tokenResponse('token-1');
    if (url.pathname === '/v3/did_reservations/res-gone') return new Response(null, { status: 204 });
    if (url.pathname === '/v3/did_reservations/res-unknown') return jsonResponse({ errors: [] }, 404);
    throw new Error(`Unexpected URL ${url.pathname}`);
  });
  await adapter.deleteDidReservation('res-gone');
  await assert.rejects(
    () => adapter.deleteDidReservation('res-unknown'),
    (error: unknown) => error instanceof DidwwError && error.code === 'NOT_FOUND',
  );
});

test('createOrder sends allow_back_ordering=false, the item selectors and the callback, and parses the order', async () => {
  let orderBody: Record<string, unknown> | null = null;
  const adapter = writeAdapter((url, init) => {
    if (url.href === AUTH_URL) return tokenResponse('token-1');
    if (url.pathname === '/v3/orders' && init?.method === 'POST') {
      orderBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return jsonResponse({
        data: {
          id: 'order-1',
          type: 'orders',
          attributes: {
            reference: 'FZH-374899',
            external_reference_id: 'rental-42',
            amount: '10.0',
            status: 'pending',
            created_at: '2026-12-04T10:00:00.000Z',
            description: 'DID',
            items: [{
              type: 'did_order_items',
              attributes: { qty: 1, nrc: '5.0', mrc: '5.0', prorated_mrc: true, billed_from: '2026-12-04', billed_to: '2027-01-04', setup_price: '5.0', monthly_price: '5.0', did_group_id: 'g-fr' },
            }],
            callback_method: 'post',
            callback_url: 'https://api.vnumber.test/api/v1/payments/webhooks/didww',
          },
        },
      });
    }
    throw new Error(`Unexpected URL ${url.pathname}`);
  }, { scope: 'full' });

  const order = await adapter.createOrder({
    skuId: 'sku-fr',
    availableDidId: 'did-fr',
    billingCyclesCount: 0,
    externalReferenceId: 'rental-42',
    callbackUrl: 'https://api.vnumber.test/api/v1/payments/webhooks/didww',
  });

  assert.ok(orderBody);
  const attributes = (orderBody as { data: { attributes: Record<string, unknown> } }).data.attributes;
  assert.equal(attributes.allow_back_ordering, false);
  const items = attributes.items as Array<{ type: string; attributes: Record<string, unknown> }>;
  assert.equal(items.length, 1);
  assert.equal(items[0]!.type, 'did_order_items');
  assert.equal(items[0]!.attributes.sku_id, 'sku-fr');
  assert.equal(items[0]!.attributes.available_did_id, 'did-fr');
  assert.equal(items[0]!.attributes.billing_cycles_count, 0);
  assert.equal(attributes.callback_url, 'https://api.vnumber.test/api/v1/payments/webhooks/didww');
  assert.equal(attributes.callback_method, 'post');
  assert.equal(attributes.external_reference_id, 'rental-42');

  assert.equal(order.id, 'order-1');
  assert.equal(order.reference, 'FZH-374899');
  assert.equal(order.status, 'pending');
  assert.equal(order.amount, '10.0');
  assert.equal(order.callbackMethod, 'post');
  assert.equal(order.items.length, 1);
  assert.equal(order.items[0]!.monthlyPrice, '5.0');
  assert.equal(order.items[0]!.billedTo, '2027-01-04');
  assert.equal(order.items[0]!.didGroupId, 'g-fr');

  await assert.rejects(
    () => adapter.createOrder({ skuId: 'sku-fr', qty: 1, availableDidId: 'did-fr' }),
    (error: unknown) => error instanceof DidwwError && error.code === 'VALIDATION_FAILED',
  );
  await assert.rejects(
    () => adapter.createOrder({ skuId: '' }),
    (error: unknown) => error instanceof DidwwError && error.code === 'VALIDATION_FAILED',
  );
});

test('an insufficient-balance order rejection carries the provider meta, not the body', async () => {
  const adapter = writeAdapter((url) => {
    if (url.href === AUTH_URL) return tokenResponse('token-1');
    if (url.pathname === '/v3/orders') {
      return jsonResponse({
        errors: [{ title: 'Insufficient balance', code: '400', meta: { available_balance: '1.5', total_cost: '5.67' } }],
      }, 400);
    }
    throw new Error(`Unexpected URL ${url.pathname}`);
  }, { scope: 'full' });

  const error = await adapter.createOrder({ skuId: 'sku-fr' }).then(() => null, (caught: unknown) => caught);
  assert.ok(error instanceof DidwwError);
  assert.equal(error.code, 'INSUFFICIENT_BALANCE');
  assert.equal(error.details?.availableBalance, '1.5');
  assert.equal(error.details?.totalCost, '5.67');
  assert.equal(error.message.includes('5.67'), false);
});

test('getOrder maps provider statuses and never invents one', async () => {
  const adapter = writeAdapter((url) => {
    if (url.href === AUTH_URL) return tokenResponse('token-1');
    if (url.pathname === '/v3/orders/order-completed') {
      return jsonResponse({
        data: {
          id: 'order-completed',
          type: 'orders',
          attributes: { amount: '6.0', status: 'completed', items: [{ type: 'did_order_items', attributes: { qty: 1, mrc: '5.0', billed_from: '2026-12-04', billed_to: '2027-01-04' } }] },
        },
      });
    }
    if (url.pathname === '/v3/orders/order-weird') {
      return jsonResponse({ data: { id: 'order-weird', type: 'orders', attributes: { status: 'mysterious', items: [] } } });
    }
    throw new Error(`Unexpected URL ${url.pathname}`);
  });

  assert.equal((await adapter.getOrder('order-completed')).status, 'completed');
  assert.equal((await adapter.getOrder('order-weird')).status, 'UNKNOWN');
});

test('cancelOrder cancels a pending order and maps a 422 rejection', async () => {
  const adapter = writeAdapter((url) => {
    if (url.href === AUTH_URL) return tokenResponse('token-1');
    if (url.pathname === '/v3/orders/order-pending') return new Response(null, { status: 204 });
    if (url.pathname === '/v3/orders/order-done') return jsonResponse({ errors: [] }, 422);
    throw new Error(`Unexpected URL ${url.pathname}`);
  }, { scope: 'full' });
  await adapter.cancelOrder('order-pending');
  await assert.rejects(
    () => adapter.cancelOrder('order-done'),
    (error: unknown) => error instanceof DidwwError && error.code === 'VALIDATION_FAILED',
  );
});

test('listDids, updateDid, getBalance and listSmsTrunks use the documented endpoints', async () => {
  const state: { patchBody?: Record<string, unknown> } = {};
  const adapter = writeAdapter((url, init) => {
    if (url.href === AUTH_URL) return tokenResponse('token-1');
    if (url.pathname === '/v3/dids' && init?.method === 'GET') {
      assert.equal(url.searchParams.get('filter[number]'), '33123456789');
      return jsonResponse({
        data: [{
          id: 'purchased-1',
          type: 'dids',
          attributes: { blocked: false, terminated: false, awaiting_registration: true, number: '33123456789', capacity_limit: 1, billing_cycles_count: null, expires_at: '2027-01-04T00:00:00.000Z', created_at: '2026-12-04T00:00:00.000Z', description: 'VNumber rental' },
          relationships: { sms_trunk: { data: { type: 'sms_trunks', id: 'trunk-1' } } },
        }],
      });
    }
    if (url.pathname === '/v3/dids/purchased-1' && init?.method === 'PATCH') {
      state.patchBody = JSON.parse(String(init.body)) as Record<string, unknown>;
      return jsonResponse({
        data: { id: 'purchased-1', type: 'dids', attributes: { terminated: true, number: '33123456789' }, relationships: { sms_trunk: { data: null } } },
      });
    }
    if (url.pathname === '/v3/balance') {
      return jsonResponse({ data: { id: 'bal-1', type: 'balances', attributes: { balance: '50.00', credit: '10.00', total_balance: '60.00' } } });
    }
    if (url.pathname === '/v3/sms_trunks') {
      return jsonResponse({
        data: [
          { id: 'trunk-1', type: 'sms_trunks', attributes: { name: 'VNumber inbound', blocked: false, allow_in: true, configuration: { type: 'http_in' } } },
          { id: 'trunk-2', type: 'sms_trunks', attributes: { name: 'outbound only', blocked: false, allow_in: false, configuration: { type: 'http_out' } } },
        ],
      });
    }
    throw new Error(`Unexpected URL ${url.pathname}`);
  }, { scope: 'full' });

  const dids = await adapter.listDids({ number: '33123456789' });
  assert.equal(dids.length, 1);
  assert.equal(dids[0]!.number, '33123456789');
  assert.equal(dids[0]!.awaitingRegistration, true);
  assert.equal(dids[0]!.billingCyclesCount, null);
  assert.equal(dids[0]!.smsTrunkId, 'trunk-1');

  const updated = await adapter.updateDid('purchased-1', { terminated: true, smsTrunkId: null });
  assert.equal(updated.terminated, true);
  assert.equal(updated.smsTrunkId, null);
  assert.ok(state.patchBody);
  const patchData = state.patchBody as { data: { attributes: Record<string, unknown>; relationships?: Record<string, unknown> } };
  assert.equal(patchData.data.attributes.terminated, true);
  assert.deepEqual(patchData.data.relationships, { sms_trunk: { data: null } });

  const balance = await adapter.getBalance();
  assert.deepEqual(balance, { balance: '50.00', credit: '10.00', totalBalance: '60.00' });

  const trunks = await adapter.listSmsTrunks();
  assert.equal(trunks.length, 2);
  assert.equal(trunks[0]!.allowInbound, true);
  assert.equal(trunks[0]!.configurationType, 'http_in');
  assert.equal(trunks[1]!.configurationType, 'http_out');

  await assert.rejects(
    () => adapter.updateDid('purchased-1', { smsTrunkId: 'trunk-1', smsTrunkGroupId: 'group-1' }),
    (error: unknown) => error instanceof DidwwError && error.code === 'VALIDATION_FAILED',
  );
});

test('verifyWebhook reproduces the official signature vector and fails closed', () => {
  const adapter = writeAdapter(() => jsonResponse({}), { callbackSecret: 'szrdgh6547umt7tht7xbqhj6g9gdbyp7' });
  const input = {
    url: 'https://mycompany.com/didww_callbacks?opaque=123',
    fields: { type: 'orders', status: 'completed', id: 'bf2cee72-6caa-4ae2-917e-bea01945691e' },
    signature: '30f66e9d72eb5e193051fd02952f70d8e934b4ff',
  };
  assert.equal(adapter.verifyWebhook(input), true, 'the official docs vector must verify');
  assert.equal(adapter.verifyWebhook({ ...input, signature: '0'.repeat(40) }), false, 'a tampered payload must fail');
  assert.equal(adapter.verifyWebhook({ ...input, signature: null }), false, 'a missing header must fail');
  assert.equal(adapter.verifyWebhook({ ...input, signature: 'short' }), false, 'a malformed header must fail');
  assert.equal(adapter.verifyWebhook({ ...input, url: 'https://evil.test/didww_callbacks?opaque=123' }), false, 'another URL must fail');

  const unconfigured = writeAdapter(() => jsonResponse({}));
  assert.equal(unconfigured.verifyWebhook(input), false, 'no configured secret must fail closed');
});

test('verifyWebhook excludes configured callback_url parameters from get callbacks', () => {
  const adapter = writeAdapter(() => jsonResponse({}), { callbackSecret: 'szrdgh6547umt7tht7xbqhj6g9gdbyp7' });
  // The configured callback URL carries opaque=123; a get callback repeats it
  // in the query string, and those parameters are excluded from the payload.
  const url = 'https://api.vnumber.test/webhooks/didww?opaque=123&type=orders&status=completed&id=bf2cee72';
  const fields = { opaque: '123', type: 'orders', status: 'completed', id: 'bf2cee72' };
  const expected = createHmac(
    'sha1',
    'szrdgh6547umt7tht7xbqhj6g9gdbyp7',
  ).update('https://api.vnumber.test:443/webhooks/didww?opaque=123&type=orders&status=completed&id=bf2cee72idbf2cee72statuscompletedtypeorders').digest('hex');
  assert.equal(
    adapter.verifyWebhook({ url, fields, fromQuery: true, callbackUrl: 'https://api.vnumber.test/webhooks/didww?opaque=123', signature: expected }),
    true,
  );
  // The same payload verified as a form POST keeps all fields, and the URL
  // keeps its full original query string.
  const postExpected = createHmac('sha1', 'szrdgh6547umt7tht7xbqhj6g9gdbyp7')
    .update(`https://api.vnumber.test:443/webhooks/didww?opaque=123&type=orders&status=completed&id=bf2cee72idbf2cee72opaque123statuscompletedtypeorders`)
    .digest('hex');
  assert.equal(
    adapter.verifyWebhook({ url, fields, signature: postExpected }),
    true,
  );
});

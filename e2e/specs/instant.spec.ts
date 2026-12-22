import { expect, test } from '@playwright/test';
import {
  adminApi,
  clearAuthRateLimits,
  creditWallet,
  newApi,
  psql,
  registerVerifiedCustomer,
  runJobs,
  syncAndEnableCatalog,
  waitForOrderStatus,
  walletBalance,
  type ApiClient,
} from '../support/helpers';

/**
 * INS suite — P0 cases from docs/MANUAL_TEST_PLAN.md §E.
 * The mock provider always returns code 123456; jobs are triggered manually
 * so the suite does not depend on the one-minute scheduler.
 */

test.describe.serial('instant number purchase', () => {
  let admin: ApiClient;
  let customerA: { email: string; password: string };
  let apiA: ApiClient;
  let customerB: { email: string; password: string };
  let apiB: ApiClient;
  let orderId = '';
  const CODE = '123456';

  test.beforeAll(async () => {
    admin = await adminApi();
    await syncAndEnableCatalog(admin);
    customerA = await registerVerifiedCustomer();
    apiA = await newApi();
    expect((await apiA.post('/auth/login', { data: { email: customerA.email, password: customerA.password } })).ok()).toBeTruthy();
    await creditWallet(apiA, 'EUR', '20');
    customerB = await registerVerifiedCustomer();
    apiB = await newApi();
    expect((await apiB.post('/auth/login', { data: { email: customerB.email, password: customerB.password } })).ok()).toBeTruthy();
  });

  test.afterAll(async () => {
    await admin?.dispose();
    await apiA?.dispose();
    await apiB?.dispose();
  });

  test('INS-01 buy an instant number with wallet funds', async () => {
    const services = await apiA.get('/catalog/instant/services?country=FR&currency=EUR');
    expect(services.ok()).toBeTruthy();
    const { services: fr } = (await services.json()) as {
      services: Array<{ id: string; appName: string; price: { total: string } }>;
    };
    const whatsapp = fr.find((s) => s.appName === 'WhatsApp');
    expect(whatsapp, 'WhatsApp must exist in the FR mock catalog').toBeTruthy();

    const created = await apiA.post('/orders/instant', {
      data: {
        catalogItemId: whatsapp!.id,
        currency: 'EUR',
        idempotencyKey: `e2e-ins-${Date.now()}`,
      },
    });
    expect(created.ok()).toBeTruthy();
    const order = (await created.json()) as { id: string; status: string; total: string };
    expect(order.status).toBe('AWAITING_PAYMENT');
    orderId = order.id;

    const paid = await apiA.post(`/orders/${orderId}/pay`);
    expect(paid.ok()).toBeTruthy();
    // The pay handler provisions synchronously in mock mode and may already
    // have captured the code; otherwise the fulfillment job finishes it.
    expect(['PAID', 'PROVISIONING', 'FULFILLED']).toContain(((await paid.json()) as { status: string }).status);

    // Provisioning and the code poll run in the fulfillment job; the mock
    // provider delivers the code on a later sweep, so run jobs repeatedly.
    let fulfilled = '';
    for (let i = 0; i < 10 && fulfilled !== 'FULFILLED'; i++) {
      await runJobs(admin);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      const current = (await (await apiA.get(`/orders/${orderId}`)).json()) as { status: string };
      fulfilled = current.status;
    }
    expect(fulfilled).toBe('FULFILLED');
  });

  test('INS-02 the code arrives and is revealed to the owner only', async () => {
    const status = await apiA.get(`/orders/${orderId}/code/status`);
    expect(status.ok()).toBeTruthy();
    const statusBody = (await status.json()) as { state: string; instantStatus: string | null };
    expect(statusBody.state).toBe('available');
    expect(statusBody.instantStatus).toBe('CODE_RECEIVED');

    const reveal = await apiA.get(`/orders/${orderId}/code`);
    expect(reveal.ok()).toBeTruthy();
    expect(((await reveal.json()) as { code: string }).code).toBe(CODE);

    // The code is stored encrypted at rest (SEC-05 slice).
    const rows = await import('../support/helpers').then((h) =>
      h.psql(`select count(*) from "InstantOrder" where "orderId"='${orderId}' and "codeCiphertext" like '%${CODE}%'`),
    );
    expect(rows).toBe('0');
  });

  test('INS-05 an empty wallet cannot be charged', async () => {
    const services = await apiB.get('/catalog/instant/services?country=FR&currency=EUR');
    const { services: fr } = (await services.json()) as { services: Array<{ id: string }> };
    expect(fr.length).toBeGreaterThan(0);

    // The wallet is reserved at order creation, so the 409 happens there.
    const created = await apiB.post('/orders/instant', {
      data: { catalogItemId: fr[0]!.id, currency: 'EUR', idempotencyKey: `e2e-insb-${Date.now()}` },
    });
    expect(created.status()).toBe(409);
    expect(await created.text()).toContain('Solde disponible insuffisant');

    // No order was created, nothing was charged, no negative balance exists.
    expect(await walletBalance(apiB, 'EUR')).toBe('0.00');
  });

  test('INS-11 another customer gets 404 on order and code', async () => {
    const order = await apiB.get(`/orders/${orderId}`);
    expect(order.status()).toBe(404);

    const code = await apiB.get(`/orders/${orderId}/code`);
    expect(code.status()).toBe(404);

    const codeStatus = await apiB.get(`/orders/${orderId}/code/status`);
    expect(codeStatus.status()).toBe(404);
  });

  // Kept last: it exhausts the per-order reveal limit, and retries of the
  // tests above must not inherit that state.
  test('INS-03 the reveal limit refuses further reveals', async () => {
    let lastStatus = 0;
    for (let i = 0; i < 12; i++) {
      const reveal = await apiA.get(`/orders/${orderId}/code`);
      lastStatus = reveal.status();
      if (lastStatus === 429) break;
    }
    expect(lastStatus).toBe(429);
  });

  test('INS-12 the velocity limit refuses the 11th order within an hour', async () => {
    test.setTimeout(120_000);
    const customer = await registerVerifiedCustomer();
    const api = await newApi();
    expect((await api.post('/auth/login', { data: { email: customer.email, password: customer.password } })).ok()).toBeTruthy();
    await creditWallet(api, 'EUR', '10');

    const services = await api.get('/catalog/instant/services?country=FR&currency=EUR');
    const { services: fr } = (await services.json()) as { services: Array<{ id: string }> };
    const item = fr.find((s) => s.id) ?? fr[0]!;
    expect(item).toBeTruthy();

    // 10 orders are accepted; each reserves funds at creation.
    for (let i = 0; i < 10; i++) {
      const created = await api.post('/orders/instant', {
        data: { catalogItemId: item.id, currency: 'EUR', idempotencyKey: `e2e-vel-${Date.now()}-${i}` },
      });
      expect(created.ok(), `create ${i} failed: ${created.status()} ${await created.text()}`).toBeTruthy();
    }
    const afterTen = await walletBalance(api, 'EUR');

    const eleventh = await api.post('/orders/instant', {
      data: { catalogItemId: item.id, currency: 'EUR', idempotencyKey: `e2e-vel-${Date.now()}-10` },
    });
    expect(eleventh.status()).toBe(429);
    expect(await eleventh.text()).toContain('Trop de commandes créées récemment');

    // The refusal itself charges nothing: the balance only moved by the
    // reservations of the 10 accepted orders.
    expect(await walletBalance(api, 'EUR')).toBe(afterTen);
    await api.dispose();
  });

  test('INS-13 the daily cap refuses the 21st instant order of the day', async () => {
    // The test backdates order creation times 65 minutes into the past; if the
    // run starts right after UTC midnight those land on yesterday, so skip.
    if (new Date().getUTCHours() < 2) test.skip(true, 'needs a stable UTC day window');
    test.setTimeout(180_000);

    const customer = await registerVerifiedCustomer();
    const api = await newApi();
    expect((await api.post('/auth/login', { data: { email: customer.email, password: customer.password } })).ok()).toBeTruthy();
    await creditWallet(api, 'EUR', '15');

    const services = await api.get('/catalog/instant/services?country=FR&currency=EUR');
    const { services: fr } = (await services.json()) as { services: Array<{ id: string }> };
    const item = fr.find((s) => s.id) ?? fr[0]!;
    expect(item).toBeTruthy();

    const customerId = psql(
      `select c.id from "Customer" c join "Membership" m on m."customerId" = c.id join "User" u on u.id = m."userId" where u.email = '${customer.email}' limit 1`,
    );
    const backdate = () =>
      psql(
        `update "Order" set "createdAt" = now() - interval '65 minutes' where "customerId" = '${customerId}' and kind = 'INSTANT'`,
      );
    // Order creation is rate-limited to 12 per 10 min per IP, so each batch
    // of 10 uses a fresh logged-in client (a fresh X-Forwarded-For).
    const newCustomerApi = async (): Promise<ApiClient> => {
      clearAuthRateLimits();
      const client = await newApi();
      expect((await client.post('/auth/login', { data: { email: customer.email, password: customer.password } })).ok()).toBeTruthy();
      return client;
    };

    // The velocity limit (10/hour) is sidestepped by backdating each batch
    // outside the rolling window but still inside the UTC day.
    let client = await newCustomerApi();
    for (let i = 0; i < 10; i++) {
      const created = await client.post('/orders/instant', {
        data: { catalogItemId: item.id, currency: 'EUR', idempotencyKey: `e2e-cap-${Date.now()}-a${i}` },
      });
      expect(created.ok(), `create a${i} failed: ${created.status()} ${await created.text()}`).toBeTruthy();
    }
    await client.dispose();
    backdate();
    client = await newCustomerApi();
    for (let i = 0; i < 10; i++) {
      const created = await client.post('/orders/instant', {
        data: { catalogItemId: item.id, currency: 'EUR', idempotencyKey: `e2e-cap-${Date.now()}-b${i}` },
      });
      expect(created.ok(), `create b${i} failed: ${created.status()} ${await created.text()}`).toBeTruthy();
    }
    backdate();

    const twentyFirst = await client.post('/orders/instant', {
      data: { catalogItemId: item.id, currency: 'EUR', idempotencyKey: `e2e-cap-${Date.now()}-c` },
    });
    expect(twentyFirst.status()).toBe(429);
    expect(await twentyFirst.text()).toContain('Plafond journalier atteint');

    // The refusal charges nothing and the 20 accepted orders are untouched.
    const count = psql(
      `select count(*) from "Order" where "customerId" = '${customerId}' and kind = 'INSTANT' and "createdAt" >= date_trunc('day', now())`,
    );
    expect(count).toBe('20');
    await client.dispose();
  });
});

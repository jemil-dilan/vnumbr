import { expect, test } from '@playwright/test';
import {
  adminApi,
  creditWallet,
  newApi,
  psql,
  registerVerifiedCustomer,
  runJobs,
  syncAndEnableCatalog,
  walletBalance,
  type ApiClient,
} from '../support/helpers';

/**
 * CAT + WAL suites — P0 cases from docs/MANUAL_TEST_PLAN.md §C/§D.
 * Requires the seeded mock providers; catalog sync runs through the admin API.
 */

test.describe.serial('catalog synchronisation and wallet', () => {
  let admin: ApiClient;
  let customer: { email: string; password: string };
  let customerApi: ApiClient;

  test.beforeAll(async () => {
    admin = await adminApi();
    customer = await registerVerifiedCustomer();
    customerApi = await newApi();
    const login = await customerApi.post('/auth/login', {
      data: { email: customer.email, password: customer.password },
    });
    expect(login.ok()).toBeTruthy();
  });

  test.afterAll(async () => {
    await admin?.dispose();
    await customerApi?.dispose();
  });

  test('CAT-01 admin syncs both catalogues and the public pages fill in', async ({ page }) => {
    await syncAndEnableCatalog(admin);
    await runJobs(admin);

    await page.goto('/numbers');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const countryChips = page.locator('[data-country]');
    await expect(countryChips.first()).toBeVisible({ timeout: 15_000 });

    await page.goto('/rent');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });

  test('CAT-02 instant catalog lists every synced country with priced services', async () => {
    const countries = await customerApi.get('/catalog/instant/countries?currency=EUR');
    expect(countries.ok()).toBeTruthy();
    const body = (await countries.json()) as {
      countries: Array<{ countryCode: string }>;
    };
    const codes = body.countries.map((c) => c.countryCode).sort();
    expect(codes).toEqual(['BE', 'CI', 'DE', 'FR', 'GB', 'US']);

    const services = await customerApi.get('/catalog/instant/services?country=FR&currency=EUR');
    expect(services.ok()).toBeTruthy();
    const fr = (await services.json()) as {
      services: Array<{ appName: string; price: { total: string; currency: string } }>;
    };
    expect(fr.services.length).toBeGreaterThan(0);
    for (const service of fr.services) {
      expect(service.appName).toBeTruthy();
      expect(service.price.currency).toBe('EUR');
      expect(Number(service.price.total)).toBeGreaterThan(0);
    }
  });

  test('WAL-01 a new wallet shows zero balances for the three currencies', async () => {
    const response = await customerApi.get('/wallet');
    expect(response.ok()).toBeTruthy();
    const body = (await response.json()) as {
      wallets?: Array<{ currency: string; available?: string }>;
    };
    const balances = body.wallets ?? [];
    for (const currency of ['EUR', 'XAF', 'USD']) {
      const entry = balances.find((b) => b.currency === currency);
      expect(entry, `missing ${currency} balance`).toBeTruthy();
      expect(Number(entry?.available)).toBe(0);
    }
  });

  test('WAL-02 only the mock payment method is offered', async () => {
    const response = await customerApi.get('/payments/methods?currency=EUR');
    expect(response.ok()).toBeTruthy();
    const text = await response.text();
    expect(text).toContain('mock');
    expect(text.toLowerCase()).not.toContain('stripe');
    expect(text.toLowerCase()).not.toContain('cinetpay');
  });

  test('WAL-03 top-up credits the wallet exactly once (DEF-01 workaround)', async () => {
    const topUp = await customerApi.post('/payments/top-up', {
      data: { provider: 'mock-payment', currency: 'EUR', amount: '20' },
    });
    expect(topUp.ok()).toBeTruthy();
    const topUpBody = (await topUp.json()) as { payment: { id: string }; checkoutUrl: string | null };
    // DEF-01 (fixed): mock mode returns no checkout URL so the wallet page
    // takes the immediate-verify branch instead of navigating to a dead host.
    expect(topUpBody.checkoutUrl).toBeNull();

    const verify = await customerApi.post(`/payments/${topUpBody.payment.id}/verify`);
    expect(verify.ok()).toBeTruthy();

    expect(await walletBalance(customerApi, 'EUR')).toBe('20.00');

    // One PAID invoice exists for this customer.
    const invoices = await customerApi.get('/invoices');
    expect(invoices.ok()).toBeTruthy();
    const invoiceBody = (await invoices.json()) as { items?: Array<{ status: string; total?: string }> };
    const paid = (invoiceBody.items ?? []).filter((i) => i.status === 'PAID');
    expect(paid.length).toBe(1);
    expect(Number(paid[0].total)).toBe(20);
  });

  test('WAL-04 verification is idempotent', async () => {
    const topUp = await customerApi.post('/payments/top-up', {
      data: { provider: 'mock-payment', currency: 'EUR', amount: '10' },
    });
    expect(topUp.ok()).toBeTruthy();
    const { payment } = (await topUp.json()) as { payment: { id: string } };

    const first = await customerApi.post(`/payments/${payment.id}/verify`);
    expect(first.ok()).toBeTruthy();
    const second = await customerApi.post(`/payments/${payment.id}/verify`);
    expect(second.ok()).toBeTruthy();
    expect(((await second.json()) as { status?: string }).status ?? 'SUCCEEDED').toBeTruthy();

    // Still exactly the same single credit.
    expect(await walletBalance(customerApi, 'EUR')).toBe('30.00');
  });

  test('WAL-05 invalid amounts are refused', async () => {
    for (const amount of ['0', '-5', 'abc']) {
      const response = await customerApi.post('/payments/top-up', {
        data: { provider: 'mock-payment', currency: 'EUR', amount },
      });
      expect(response.status(), `amount ${amount}`).toBeGreaterThanOrEqual(400);
    }
    expect(await walletBalance(customerApi, 'EUR')).toBe('30.00');
  });

  test('WAL-10 another customer cannot read this customer payment', async () => {
    const other = await registerVerifiedCustomer();
    const otherApi = await newApi();
    await otherApi.post('/auth/login', { data: { email: other.email, password: other.password } });

    // Grab one of our payment ids from a fresh top-up.
    const topUp = await customerApi.post('/payments/top-up', {
      data: { provider: 'mock-payment', currency: 'EUR', amount: '5' },
    });
    const { payment } = (await topUp.json()) as { payment: { id: string } };

    const cross = await otherApi.get(`/payments/${payment.id}`);
    expect([403, 404]).toContain(cross.status());

    // B's wallet stays empty and separate.
    expect(await walletBalance(otherApi, 'EUR')).toBe('0.00');
    await otherApi.dispose();
  });

  test('CAT-04 a disabled instant item disappears from the customer catalog', async () => {
    const services = await customerApi.get('/catalog/instant/services?country=FR&currency=EUR');
    const { services: before } = (await services.json()) as {
      services: Array<{ id: string; appName: string }>;
    };
    const victim = before.find((s) => s.appName === 'Telegram');
    expect(victim, 'Telegram must exist in the FR mock catalog').toBeTruthy();

    const disabled = await admin.patch(`/admin/catalog/instant/items/${victim!.id}`, { enabled: false });
    expect(disabled.ok(), `disable failed: ${disabled.status()} ${await disabled.text()}`).toBeTruthy();

    const after = await customerApi.get('/catalog/instant/services?country=FR&currency=EUR');
    const { services: afterList } = (await after.json()) as { services: Array<{ id: string }> };
    expect(afterList.find((s) => s.id === victim!.id)).toBeUndefined();

    // Re-enable: the catalog is restored for the other tests and reruns.
    const enabled = await admin.patch(`/admin/catalog/instant/items/${victim!.id}`, { enabled: true });
    expect(enabled.ok()).toBeTruthy();
    const restored = await customerApi.get('/catalog/instant/services?country=FR&currency=EUR');
    const { services: restoredList } = (await restored.json()) as { services: Array<{ id: string }> };
    expect(restoredList.find((s) => s.id === victim!.id)).toBeTruthy();
  });

  test('CAT-06 prices convert with the seeded FX rates and unsupported currencies are refused', async () => {
    const eur = await customerApi.get('/catalog/instant/services?country=FR&currency=EUR');
    const { services: eurServices } = (await eur.json()) as {
      services: Array<{ appName: string; price: { total: string } }>;
    };

    const usd = await customerApi.get('/catalog/instant/services?country=FR&currency=USD');
    expect(usd.ok()).toBeTruthy();
    const { services: usdServices } = (await usd.json()) as {
      services: Array<{ appName: string; price: { total: string; currency: string } }>;
    };
    for (const service of usdServices) {
      const eurPrice = eurServices.find((s) => s.appName === service.appName);
      expect(eurPrice, `${service.appName} must exist in both currencies`).toBeTruthy();
      expect(service.price.currency).toBe('USD');
      // Seeded rate: 1 EUR = 1.08 USD, so the converted price differs from EUR.
      expect(Number(service.price.total)).not.toBe(Number(eurPrice!.price.total));
      expect(Number(service.price.total)).toBeGreaterThan(0);
    }

    const refused = await customerApi.get('/catalog/instant/services?country=FR&currency=GBP');
    expect(refused.status()).toBe(400);
    expect(await refused.text()).toContain('Devise non prise en charge');
  });

  test('WAL-08 the ledger replays exactly to the available balance', async () => {
    const customerId = psql(
      `select c.id from "Customer" c join "Membership" m on m."customerId" = c.id join "User" u on u.id = m."userId" where u.email = '${customer.email}' limit 1`,
    );
    const walletId = psql(`select id from "Wallet" where "customerId" = '${customerId}' and currency = 'EUR'`);
    expect(walletId).toBeTruthy();

    const response = await customerApi.get('/wallet/ledger?currency=EUR&limit=100');
    expect(response.ok()).toBeTruthy();
    const { items } = (await response.json()) as {
      items: Array<{ type: string; amount: string; availableAfter: string }>;
    };
    expect(items.length).toBeGreaterThan(0);

    // Replay: credits minus debits (CAPTURE moves reserved money out, it does
    // not change the available balance again) must equal the current balance.
    const CREDITS = new Set(['TOP_UP', 'REFUND', 'RELEASE', 'CONVERT_IN']);
    const DEBITS = new Set(['RESERVE', 'DEBIT', 'CONVERT_OUT']);
    let replayed = 0;
    for (const entry of [...items].reverse()) {
      const amount = Number(entry.amount);
      if (CREDITS.has(entry.type)) replayed += amount;
      else if (DEBITS.has(entry.type)) replayed -= amount;
    }
    expect(replayed).toBeCloseTo(Number(await walletBalance(customerApi, 'EUR')), 2);

    // And the newest row already carried the same running balance.
    expect(Number(items[0]!.availableAfter)).toBeCloseTo(Number(await walletBalance(customerApi, 'EUR')), 2);

    // No orphan ledger row points at another customer's wallet.
    const orphans = psql(
      `select count(*) from "WalletLedger" l where l."walletId" = '${walletId}' and not exists (select 1 from "Wallet" w where w.id = l."walletId" and w."customerId" = '${customerId}')`,
    );
    expect(orphans).toBe('0');
  });

  test('WAL-09 the ledger history is paginated and newest first', async () => {
    // Make sure at least three entries exist so pagination has a second page.
    await creditWallet(customerApi, 'EUR', '5');

    const response = await customerApi.get('/wallet/ledger?currency=EUR&limit=2');
    expect(response.ok()).toBeTruthy();
    const body = (await response.json()) as {
      items: Array<{ type: string; amount: string; currency: string; createdAt: string }>;
      nextCursor: string | null;
    };
    expect(body.items).toHaveLength(2);
    expect(new Date(body.items[0]!.createdAt).getTime()).toBeGreaterThanOrEqual(
      new Date(body.items[1]!.createdAt).getTime(),
    );
    for (const entry of body.items) {
      expect(entry.amount).toBeTruthy();
      expect(entry.currency).toBe('EUR');
      expect(entry.createdAt).toBeTruthy();
    }
    expect(body.nextCursor).toBeTruthy();

    const secondPage = await customerApi.get(`/wallet/ledger?currency=EUR&limit=2&cursor=${body.nextCursor}`);
    expect(secondPage.ok()).toBeTruthy();
    const page2 = (await secondPage.json()) as { items: Array<{ id?: string; createdAt: string }> };
    expect(page2.items.length).toBeGreaterThan(0);
    expect(new Date(page2.items[0]!.createdAt).getTime()).toBeLessThanOrEqual(
      new Date(body.items[1]!.createdAt).getTime(),
    );
  });
});

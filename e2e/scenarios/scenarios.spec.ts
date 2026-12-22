import { expect, test } from '@playwright/test';
import {
  adminApi,
  seedWalletBalance,
  latestEmail,
  newApi,
  psql,
  registerVerifiedCustomer,
  resetMockRentals,
  runJobs,
  syncAndEnableCatalog,
  walletBalance,
  type ApiClient,
} from '../support/helpers';

/**
 * Mock-scenario rows from docs/MANUAL_TEST_PLAN.md that cannot run in the main
 * suite because `MOCK_SCENARIO` is process-wide on the API:
 *
 * - INS-06 provider out of stock (MOCK_SCENARIO=out-of-stock)
 * - INS-07 provider insufficient balance (MOCK_SCENARIO=insufficient-balance)
 * - WAL-06 payment failure (MOCK_SCENARIO=payment-failure)
 * - WAL-07 payment pending (MOCK_SCENARIO=payment-pending)
 * - REN-03 rental provisioning failure (MOCK_SCENARIO=provisioning-failure)
 *
 * Each test is gated on the active scenario; run with
 * `npm run test:scenarios` (see playwright.scenarios.config.ts).
 */

const scenario = process.env.MOCK_SCENARIO ?? '';

function whenScenario(name: string): void {
  test.skip(scenario !== name, `runs only with MOCK_SCENARIO=${name}`);
}

test.describe('mock scenario rows', () => {
  test('INS-06 an out-of-stock provider order fails and is refunded once', async () => {
    whenScenario('out-of-stock');
    const admin = await adminApi();
    await syncAndEnableCatalog(admin);

    const customer = await registerVerifiedCustomer();
    const api = await newApi();
    expect((await api.post('/auth/login', { data: { email: customer.email, password: customer.password } })).ok()).toBeTruthy();
    seedWalletBalance(customer.email, 'EUR', '10.00');

    const services = await api.get('/catalog/instant/services?country=FR&currency=EUR');
    const { services: fr } = (await services.json()) as { services: Array<{ id: string }> };
    const created = await api.post('/orders/instant', {
      data: { catalogItemId: fr[0]!.id, currency: 'EUR', idempotencyKey: `e2e-oos-${Date.now()}` },
    });
    expect(created.ok()).toBeTruthy();
    const order = (await created.json()) as { id: string };
    const paid = await api.post(`/orders/${order.id}/pay`);
    expect(paid.ok()).toBeTruthy();

    // The failure is terminal: the order is refunded and the wallet is whole.
    await runJobs(admin);
    const current = (await (await api.get(`/orders/${order.id}`)).json()) as { status: string };
    expect(['FAILED', 'REFUNDED']).toContain(current.status);
    expect(await walletBalance(api, 'EUR')).toBe('10.00');
    expect(
      psql(`select count(*) from "WalletLedger" where type = 'REFUND' and "referenceId" = '${order.id}'`),
    ).toBe('1');
    expect(
      psql(
        `select "failureCode" from "InstantOrder" where "orderId" = '${order.id}'`,
      ),
    ).toBe('OUT_OF_STOCK');
    // The provider cause is recorded, not shown to the customer.
    const orderText = await (await api.get(`/orders/${order.id}`)).text();
    expect(orderText).not.toContain('PVACodes');
    await api.dispose();
    await admin.dispose();
  });

  test('INS-07 a provider insufficient-balance order is surfaced and refunded', async () => {
    whenScenario('insufficient-balance');
    const admin = await adminApi();
    await syncAndEnableCatalog(admin);

    const customer = await registerVerifiedCustomer();
    const api = await newApi();
    expect((await api.post('/auth/login', { data: { email: customer.email, password: customer.password } })).ok()).toBeTruthy();
    seedWalletBalance(customer.email, 'EUR', '10.00');

    const services = await api.get('/catalog/instant/services?country=FR&currency=EUR');
    const { services: fr } = (await services.json()) as { services: Array<{ id: string }> };
    const created = await api.post('/orders/instant', {
      data: { catalogItemId: fr[0]!.id, currency: 'EUR', idempotencyKey: `e2e-insuff-${Date.now()}` },
    });
    expect(created.ok()).toBeTruthy();
    const order = (await created.json()) as { id: string };
    const paid = await api.post(`/orders/${order.id}/pay`);
    expect(paid.ok()).toBeTruthy();

    // The provider keeps retrying until the 20-minute timeout; each sweep that
    // retries resets the timeout, so backdate and sweep until it settles.
    for (let i = 0; i < 3; i++) {
      const before = (await (await api.get(`/orders/${order.id}`)).json()) as { status: string };
      if (['FAILED', 'REFUNDED'].includes(before.status)) break;
      psql(`update "InstantOrder" set "timeoutAt" = now() - interval '1 minute', "nextPollAt" = now() - interval '1 minute' where "orderId" = '${order.id}'`);
      await runJobs(admin);
    }

    const current = (await (await api.get(`/orders/${order.id}`)).json()) as { status: string };
    expect(['FAILED', 'REFUNDED']).toContain(current.status);
    expect(await walletBalance(api, 'EUR')).toBe('10.00');
    expect(
      psql(`select count(*) from "WalletLedger" where type = 'REFUND' and "referenceId" = '${order.id}'`),
    ).toBe('1');
    // The internal provider cause is not exposed to the customer.
    const orderText = await (await api.get(`/orders/${order.id}`)).text();
    expect(orderText).not.toContain('PVACodes');
    expect(orderText).not.toContain('INSUFFICIENT_BALANCE');
    await api.dispose();
    await admin.dispose();
  });

  test('WAL-06 a failed payment credits nothing and issues no invoice', async () => {
    whenScenario('payment-failure');
    const customer = await registerVerifiedCustomer();
    const api = await newApi();
    expect((await api.post('/auth/login', { data: { email: customer.email, password: customer.password } })).ok()).toBeTruthy();

    const topUp = await api.post('/payments/top-up', {
      data: { provider: 'mock-payment', currency: 'EUR', amount: '10' },
    });
    expect(topUp.ok()).toBeTruthy();
    const { payment } = (await topUp.json()) as { payment: { id: string } };

    const verify = await api.post(`/payments/${payment.id}/verify`);
    expect(verify.ok()).toBeTruthy();
    const body = (await verify.json()) as { payment: { status: string }; credited: boolean };
    expect(body.payment.status).toBe('FAILED');
    expect(body.credited).toBe(false);

    expect(await walletBalance(api, 'EUR')).toBe('0.00');
    const invoices = (await (await api.get('/invoices')).json()) as { items: unknown[] };
    expect(invoices.items).toHaveLength(0);
    await api.dispose();
  });

  test('WAL-07 a pending payment stays pending and credits nothing', async () => {
    whenScenario('payment-pending');
    const customer = await registerVerifiedCustomer();
    const api = await newApi();
    expect((await api.post('/auth/login', { data: { email: customer.email, password: customer.password } })).ok()).toBeTruthy();

    const topUp = await api.post('/payments/top-up', {
      data: { provider: 'mock-payment', currency: 'EUR', amount: '10' },
    });
    expect(topUp.ok()).toBeTruthy();
    const { payment } = (await topUp.json()) as { payment: { id: string } };

    for (let i = 0; i < 2; i++) {
      const verify = await api.post(`/payments/${payment.id}/verify`);
      expect(verify.ok()).toBeTruthy();
      const body = (await verify.json()) as { payment: { status: string }; credited: boolean };
      expect(body.payment.status).toBe('PENDING');
      expect(body.credited).toBe(false);
    }

    expect(await walletBalance(api, 'EUR')).toBe('0.00');
    await api.dispose();
  });

  test('REN-03 a provisioning failure is surfaced, audited and held for admin retry', async () => {
    whenScenario('provisioning-failure');
    const admin = await adminApi();
    // The main suite leaves the mock rental pool assigned; release the numbers
    // so the catalog is non-empty, then re-enable it.
    resetMockRentals(['+33639980201', '+33639980202']);
    await syncAndEnableCatalog(admin);

    const customer = await registerVerifiedCustomer();
    const api = await newApi();
    expect((await api.post('/auth/login', { data: { email: customer.email, password: customer.password } })).ok()).toBeTruthy();
    seedWalletBalance(customer.email, 'EUR', '20.00');

    const catalog = await api.get('/catalog/rental/numbers?country=FR&currency=EUR');
    const body = (await catalog.json()) as { numbers?: Array<{ id: string; registrationRequired: boolean }> } & Array<{ id: string; registrationRequired: boolean }>;
    const numbers = (Array.isArray(body) ? body : body.numbers ?? []) as Array<{ id: string; registrationRequired: boolean }>;
    // Skip registration-required numbers: the KYC gate would park the rental
    // in PENDING_DOCUMENTATION before the provider is ever called.
    const number = numbers.find((n) => n.id && !n.registrationRequired) ?? numbers.find((n) => n.id)!;
    expect(number).toBeTruthy();

    const created = await api.post('/orders/rental', {
      data: { providerNumberId: number.id, currency: 'EUR', idempotencyKey: `e2e-ren3-${Date.now()}` },
    });
    expect(created.ok(), `create failed: ${created.status()} ${await created.text()}`).toBeTruthy();
    const order = (await created.json()) as { id: string; total: string };
    const paid = await api.post(`/orders/${order.id}/pay`);
    expect(paid.ok(), `pay failed: ${paid.status()} ${await paid.text()}`).toBeTruthy();

    // PROVISIONING_FAILED is terminal on the first attempt: the sweep records
    // the failure, emails the customer and keeps the capture — the local hold
    // is intentionally preserved so an admin retry can reuse it.
    await runJobs(admin);
    expect(
      psql(`select count(*) from "AuditLog" where action = 'ORDER_RENTAL_PROVISIONING_FAILED' and "targetId" = '${order.id}'`),
    ).not.toBe('0');

    const current = (await (await api.get(`/orders/${order.id}`)).json()) as { status: string };
    expect(current.status).toBe('FAILED');
    expect(
      psql(`select "failureCode" from "RentalSubscription" where "orderId" = '${order.id}'`),
    ).toBe('PROVISIONING_FAILED');
    // Exactly one capture, no automatic refund.
    expect(
      psql(`select count(*) from "WalletLedger" where type = 'CAPTURE' and "referenceId" = '${order.id}'`),
    ).toBe('1');
    expect(
      psql(`select count(*) from "WalletLedger" where type = 'REFUND' and "referenceId" = '${order.id}'`),
    ).toBe('0');
    const balance = await walletBalance(api, 'EUR');
    expect(Number(balance)).toBeCloseTo(20 - Number(order.total), 2);
    expect(latestEmail(customer.email, 'provisioning-failed')).toBeTruthy();
    await api.dispose();
    await admin.dispose();
  });
});

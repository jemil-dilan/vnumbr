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
 * ORD suite — P1 cases from docs/MANUAL_TEST_PLAN.md §I:
 * ORD-03 pay later, ORD-04 cancel unpaid, ORD-05 expire unpaid.
 * Wallet funds are reserved at order creation (D-011) and captured at payment.
 */

test.describe.serial('order lifecycle', () => {
  let admin: ApiClient;
  let customer: { email: string; password: string };
  let api: ApiClient;
  let itemId = '';

  test.beforeAll(async () => {
    admin = await adminApi();
    await syncAndEnableCatalog(admin);
    customer = await registerVerifiedCustomer();
    api = await newApi();
    expect((await api.post('/auth/login', { data: { email: customer.email, password: customer.password } })).ok()).toBeTruthy();
    await creditWallet(api, 'EUR', '20');

    const services = await api.get('/catalog/instant/services?country=FR&currency=EUR');
    const { services: fr } = (await services.json()) as { services: Array<{ id: string }> };
    itemId = fr[0]!.id;
    expect(itemId).toBeTruthy();
  });

  test.afterAll(async () => {
    await admin?.dispose();
    await api?.dispose();
  });

  test('ORD-03 an order left at checkout stays payable and pays exactly once', async () => {
    const created = await api.post('/orders/instant', {
      data: { catalogItemId: itemId, currency: 'EUR', idempotencyKey: `e2e-ord3-${Date.now()}` },
    });
    expect(created.ok()).toBeTruthy();
    const order = (await created.json()) as { id: string; status: string };
    expect(order.status).toBe('AWAITING_PAYMENT');

    // Leave checkout, come back later: the order is still there and payable.
    const reopened = await api.get(`/orders/${order.id}`);
    expect(((await reopened.json()) as { status: string }).status).toBe('AWAITING_PAYMENT');
    const before = await walletBalance(api, 'EUR');

    const paid = await api.post(`/orders/${order.id}/pay`);
    expect(paid.ok(), `pay failed: ${paid.status()} ${await paid.text()}`).toBeTruthy();
    // A second pay must never charge again: either it replays the same order
    // or it is coherently refused because fulfillment already moved it on.
    const paidAgain = await api.post(`/orders/${order.id}/pay`);
    if (paidAgain.ok()) {
      expect(((await paidAgain.json()) as { id: string }).id).toBe(order.id);
    } else {
      expect(paidAgain.status()).toBe(409);
    }

    // Exactly one capture and one order: no duplicate charge was possible.
    const captures = psql(
      `select count(*) from "WalletLedger" where type = 'CAPTURE' and "referenceId" = '${order.id}'`,
    );
    expect(captures).toBe('1');
    // The capture converted the whole reservation: nothing stays reserved.
    const reservedAfter = psql(
      `select "reservedAfter" from "WalletLedger" where type = 'CAPTURE' and "referenceId" = '${order.id}' order by "createdAt" desc limit 1`,
    );
    expect(Number(reservedAfter)).toBe(0);
    // And the capture changed nothing further in the available balance.
    expect(await walletBalance(api, 'EUR')).toBe(before);
  });

  test('ORD-04 cancelling an unpaid order releases the reserved funds', async () => {
    const created = await api.post('/orders/instant', {
      data: { catalogItemId: itemId, currency: 'EUR', idempotencyKey: `e2e-ord4-${Date.now()}` },
    });
    expect(created.ok()).toBeTruthy();
    const order = (await created.json()) as { id: string };
    const reserved = await walletBalance(api, 'EUR');

    const cancelled = await api.post(`/orders/${order.id}/cancel`);
    expect(cancelled.ok(), `cancel failed: ${cancelled.status()} ${await cancelled.text()}`).toBeTruthy();
    expect(((await cancelled.json()) as { outcome: string }).outcome).toBe('refunded');

    const current = (await (await api.get(`/orders/${order.id}`)).json()) as { status: string };
    expect(current.status).toBe('CANCELLED');

    // The creation reservation is released exactly once and no invoice exists.
    expect(
      psql(`select count(*) from "WalletLedger" where type = 'RELEASE' and "referenceId" = '${order.id}'`),
    ).toBe('1');
    expect(Number(await walletBalance(api, 'EUR'))).toBeGreaterThan(Number(reserved));
    // The top-up has its own invoice; the cancelled order must have none.
    const invoices = (await (await api.get('/invoices')).json()) as { items: Array<{ order?: { id: string } | null }> };
    expect(invoices.items.filter((inv) => inv.order?.id === order.id)).toHaveLength(0);

    // Cancelling again is coherent (no second release) and a late pay is refused.
    const again = await api.post(`/orders/${order.id}/cancel`);
    expect(again.ok(), `second cancel failed: ${again.status()} ${await again.text()}`).toBeTruthy();
    expect(
      psql(`select count(*) from "WalletLedger" where type = 'RELEASE' and "referenceId" = '${order.id}'`),
    ).toBe('1');
    const late = await api.post(`/orders/${order.id}/pay`);
    expect(late.status()).toBe(409);
    expect(await late.text()).toContain('La commande est en état CANCELLED');
  });

  test('ORD-05 an unpaid order expires and a late payment is refused', async () => {
    const created = await api.post('/orders/instant', {
      data: { catalogItemId: itemId, currency: 'EUR', idempotencyKey: `e2e-ord5-${Date.now()}` },
    });
    expect(created.ok()).toBeTruthy();
    const order = (await created.json()) as { id: string };
    const reserved = await walletBalance(api, 'EUR');

    psql(`update "Order" set "expiresAt" = now() - interval '1 minute' where id = '${order.id}'`);
    await runJobs(admin);

    const expired = (await (await api.get(`/orders/${order.id}`)).json()) as { status: string };
    expect(expired.status).toBe('EXPIRED');

    // The reservation was released: the available balance is fully restored.
    const releases = psql(
      `select count(*) from "WalletLedger" where type = 'RELEASE' and "referenceId" = '${order.id}'`,
    );
    expect(releases).toBe('1');
    expect(Number(await walletBalance(api, 'EUR'))).toBeGreaterThan(Number(reserved));

    const late = await api.post(`/orders/${order.id}/pay`);
    expect(late.status()).toBe(409);
    expect(await late.text()).toContain('La commande est en état EXPIRED');
  });
});

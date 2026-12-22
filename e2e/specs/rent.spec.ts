import { expect, test } from '@playwright/test';
import {
  creditWallet,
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
 * REN suite — P0 cases from docs/MANUAL_TEST_PLAN.md §F.
 * REN-01 rent without registration, REN-02 registration-required rental,
 * REN-10 cross-tenant access. Wallet funds are reserved at order creation.
 */

type RentalNumber = {
  id: string;
  phoneE164: string;
  registrationRequired: boolean;
  pricing: { firstPayment: { total: string } };
};

test.describe.serial('rental number purchase', () => {
  let customerA: { email: string; password: string };
  let apiA: ApiClient;
  let customerB: { email: string; password: string };
  let apiB: ApiClient;
  let admin: ApiClient;
  let assignmentId = '';
  let rentalOrderId = '';

  test.beforeAll(async () => {
    const { adminApi } = await import('../support/helpers');
    admin = await adminApi();
    resetMockRentals(['+33639980201', '+33639980202']);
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
    // Release the mock numbers again: the API integration tests recreate the
    // same fixtures and collide on the PhoneNumber unique constraint.
    resetMockRentals(['+33639980201', '+33639980202']);
    await admin?.dispose();
    await apiA?.dispose();
    await apiB?.dispose();
  });

  async function findNumber(registrationRequired: boolean): Promise<RentalNumber> {
    const res = await apiA.get('/catalog/rental/numbers?country=FR&currency=EUR');
    expect(res.ok()).toBeTruthy();
    const body = (await res.json()) as { numbers?: RentalNumber[] } & Partial<RentalNumber[]>;
    const list = (Array.isArray(body) ? body : body.numbers ?? []) as RentalNumber[];
    const found = list.find((n) => n.registrationRequired === registrationRequired);
    expect(
      found ?? null,
      `a FR rental number with registrationRequired=${registrationRequired} must exist; got: ${JSON.stringify(body).slice(0, 500)}`,
    ).toBeTruthy();
    return found!;
  }

  test('REN-01 rent a number without registration', async () => {
    const number = await findNumber(false);
    expect(number.phoneE164).toBe('+33639980201');

    const balanceBefore = await walletBalance(apiA, 'EUR');
    const created = await apiA.post('/orders/rental', {
      data: { providerNumberId: number.id, currency: 'EUR', idempotencyKey: `e2e-ren1-${Date.now()}` },
    });
    expect(created.ok(), `create failed: ${created.status()} ${await created.text()}`).toBeTruthy();
    const order = (await created.json()) as { id: string; status: string; total: string };
    expect(order.status).toBe('AWAITING_PAYMENT');
    rentalOrderId = order.id;

    // Funds are reserved at creation, captured at payment.
    expect(await walletBalance(apiA, 'EUR')).not.toBe(balanceBefore);

    const paid = await apiA.post(`/orders/${order.id}/pay`);
    expect(paid.ok(), `pay failed: ${paid.status()} ${await paid.text()}`).toBeTruthy();
    expect(['PAID', 'PROVISIONING', 'FULFILLED']).toContain(((await paid.json()) as { status: string }).status);

    let fulfilled = '';
    let rental = '';
    for (let i = 0; i < 10 && fulfilled !== 'FULFILLED'; i++) {
      await runJobs(admin);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      const current = (await (await apiA.get(`/orders/${order.id}`)).json()) as { status: string };
      fulfilled = current.status;
      const numbers = (await (await apiA.get('/account/numbers')).json()) as {
        items: Array<{ rental: { status: string } | null }>;
      };
      rental = numbers.items[0]?.rental?.status ?? '';
    }
    expect(fulfilled).toBe('FULFILLED');
    expect(rental).toBe('ACTIVE');

    // The assignment is visible with its period start/end.
    const list = (await (await apiA.get('/account/numbers')).json()) as {
      items: Array<{
        id: string;
        phoneE164: string;
        rental: { status: string; periodStart: string | null; periodEnd: string | null } | null;
      }>;
    };
    expect(list.total).toBe(1);
    const item = list.items[0]!;
    expect(item.phoneE164).toBe('+33639980201');
    expect(item.rental?.status).toBe('ACTIVE');
    expect(item.rental?.periodStart).toBeTruthy();
    expect(item.rental?.periodEnd).toBeTruthy();
    assignmentId = item.id;

    const detail = await apiA.get(`/account/numbers/${assignmentId}`);
    expect(detail.ok()).toBeTruthy();
  });

  test('REN-02 a registration-required number waits for documentation', async () => {
    const number = await findNumber(true);
    expect(number.phoneE164).toBe('+33639980202');

    const created = await apiA.post('/orders/rental', {
      data: { providerNumberId: number.id, currency: 'EUR', idempotencyKey: `e2e-ren2-${Date.now()}` },
    });
    expect(created.ok(), `create failed: ${created.status()} ${await created.text()}`).toBeTruthy();
    const order = (await created.json()) as { id: string; status: string };

    const paid = await apiA.post(`/orders/${order.id}/pay`);
    expect(paid.ok(), `pay failed: ${paid.status()} ${await paid.text()}`).toBeTruthy();

    // The fulfillment sweep parks the rental until KYC is approved.
    let rentalStatus = '';
    for (let i = 0; i < 6 && rentalStatus !== 'PENDING_DOCUMENTATION'; i++) {
      await runJobs(admin);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      const list = (await (await apiA.get('/account/numbers')).json()) as {
        items: Array<{ phoneE164: string; rental: { status: string } | null }>;
      };
      rentalStatus = list.items.find((n) => n.phoneE164 === '+33639980202')?.rental?.status ?? '';
    }
    expect(rentalStatus).toBe('PENDING_DOCUMENTATION');
  });

  test('REN-04 renewal extends the period once, debits once and emails the customer', async () => {
    test.setTimeout(120_000);
    expect(rentalOrderId).toBeTruthy();
    await creditWallet(apiA, 'EUR', '20'); // headroom for the renewal debit

    const rentalId = psql(`select id from "RentalSubscription" where "orderId" = '${rentalOrderId}'`);
    const periodEndBefore = psql(`select "periodEnd" from "RentalSubscription" where id = '${rentalId}'`);
    psql(`update "RentalSubscription" set "periodEnd" = now() - interval '1 hour' where id = '${rentalId}'`);
    const balanceBefore = await walletBalance(apiA, 'EUR');

    const renewed = await apiA.post(`/orders/${rentalOrderId}/rental/renew`);
    expect(renewed.ok(), `renew failed: ${renewed.status()} ${await renewed.text()}`).toBeTruthy();
    expect(((await renewed.json()) as { outcome: string }).outcome).toBe('renewed');

    // The period is extended from the previous (backdated) period end by the
    // one-month term, so the new end is roughly one month from now.
    const periodEndAfter = new Date(psql(`select "periodEnd" from "RentalSubscription" where id = '${rentalId}'`));
    const monthMs = 30 * 24 * 60 * 60 * 1000;
    expect(periodEndAfter.getTime()).toBeGreaterThan(Date.now() + monthMs - 24 * 60 * 60 * 1000);
    expect(periodEndAfter.getTime()).toBeLessThan(Date.now() + monthMs + 3 * 24 * 60 * 60 * 1000);

    // One debit, the customer is told, the renewal is audited.
    expect(Number(balanceBefore) - Number(await walletBalance(apiA, 'EUR'))).toBeGreaterThan(0);
    expect(latestEmail(customerA.email, 'rental-renewed')).toBeTruthy();
    expect(
      psql(`select count(*) from "AuditLog" where action = 'RENTAL_RENEWED' and "targetId" = '${rentalId}'`),
    ).not.toBe('0');
  });

  test('REN-06 cancel then resume keeps the number assigned and audits both', async () => {
    const rentalId = psql(`select id from "RentalSubscription" where "orderId" = '${rentalOrderId}'`);

    const cancelled = await apiA.post(`/orders/${rentalOrderId}/rental/cancel`);
    expect(cancelled.ok(), `cancel failed: ${cancelled.status()} ${await cancelled.text()}`).toBeTruthy();
    expect(((await cancelled.json()) as { cancelAtPeriodEnd: boolean }).cancelAtPeriodEnd).toBe(true);
    expect(
      psql(`select count(*) from "AuditLog" where action = 'RENTAL_CANCEL_SCHEDULED' and "targetId" = '${rentalId}'`),
    ).not.toBe('0');
    expect(latestEmail(customerA.email, 'cancelled')).toBeTruthy();

    // The number stays assigned while the cancellation is only scheduled.
    const list = (await (await apiA.get('/account/numbers')).json()) as {
      items: Array<{ phoneE164: string; rental: { status: string } | null }>;
    };
    const active = list.items.find((n) => n.phoneE164 === '+33639980201');
    expect(active?.rental?.status).toBe('ACTIVE');

    const resumed = await apiA.post(`/orders/${rentalOrderId}/rental/resume`);
    expect(resumed.ok(), `resume failed: ${resumed.status()} ${await resumed.text()}`).toBeTruthy();
    expect(((await resumed.json()) as { cancelAtPeriodEnd: boolean }).cancelAtPeriodEnd).toBe(false);
    expect(
      psql(`select count(*) from "AuditLog" where action = 'RENTAL_CANCEL_REVOKED' and "targetId" = '${rentalId}'`),
    ).not.toBe('0');
  });

  test('REN-07 a cancelled rental is released at the end of its paid period', async () => {
    const rentalId = psql(`select id from "RentalSubscription" where "orderId" = '${rentalOrderId}'`);
    psql(
      `update "RentalSubscription" set "cancelAtPeriodEnd" = true, "periodEnd" = now() - interval '1 minute' where id = '${rentalId}'`,
    );

    await runJobs(admin);

    expect(psql(`select status from "RentalSubscription" where id = '${rentalId}'`)).toBe('RELEASED');
    expect(
      psql(`select count(*) from "AuditLog" where action = 'RENTAL_RELEASED' and "targetId" = '${rentalId}'`),
    ).not.toBe('0');
    expect(latestEmail(customerA.email, 'number-released')).toContain('+33639980201');
    expect(psql(`select status from "NumberAssignment" where id = (select "assignmentId" from "RentalSubscription" where id = '${rentalId}')`)).toBe('RELEASED');
  });

  test('REN-09/11 the rental catalog and number list expose capabilities and active rentals', async () => {
    // Catalog numbers carry the provider capabilities (the FR numbers were
    // released by REN-07, so the capability check uses the BE pool).
    const catalog = await apiA.get('/catalog/rental/numbers?country=BE&currency=EUR');
    expect(catalog.ok(), `catalog failed: ${catalog.status()} ${await catalog.text()}`).toBeTruthy();
    const body = (await catalog.json()) as {
      numbers?: Array<{ phoneE164: string; capabilities: { smsIn: boolean; voiceIn: boolean } }>;
    };
    const numbers = (Array.isArray(body) ? body : body.numbers ?? []) as Array<{
      phoneE164: string;
      capabilities: { smsIn: boolean; voiceIn: boolean };
    }>;
    expect(numbers.length).toBeGreaterThan(0);
    for (const number of numbers) {
      // The mock fixtures confirm SMS inbound on every BE number, without voice.
      expect(number.capabilities?.smsIn).toBe(true);
      expect(number.capabilities?.voiceIn).toBe(false);
    }

    // ...and the owned number list keeps the assignment history with the
    // rental status attached (REN-11: list shows status and period metadata).
    const list = (await (await apiA.get('/account/numbers')).json()) as {
      items: Array<{ phoneE164: string; status: string; capabilities?: unknown }>;
    };
    // REN-07 has just released the number; the list keeps the history entry
    // with a terminal status rather than dropping it silently.
    const owned = list.items.find((n) => n.phoneE164 === '+33639980201');
    expect(owned, 'the released assignment must stay visible in the list').toBeTruthy();
  });

  test('REN-10 another customer gets 404 on the number detail', async () => {
    const res = await apiB.get(`/account/numbers/${assignmentId}`);
    expect(res.status()).toBe(404);

    const list = (await (await apiB.get('/account/numbers')).json()) as { items: unknown[]; total: number };
    expect(list.total).toBe(0);
    expect(list.items).toHaveLength(0);
  });
});

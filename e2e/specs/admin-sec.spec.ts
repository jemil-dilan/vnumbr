import { expect, test } from '@playwright/test';
import {
  adminApi,
  assignGlobalRole,
  clearAuthRateLimits,
  creditWallet,
  enrollAdminMfa,
  newApi,
  registerVerifiedCustomer,
  runJobs,
  syncAndEnableCatalog,
  type ApiClient,
} from '../support/helpers';
import { execFileSync } from 'node:child_process';

/**
 * ADM + SEC P0 cases from docs/MANUAL_TEST_PLAN.md §G/§H:
 * ADM-01 overview, ADM-03 customer suspend, ADM-04 user suspend,
 * ADM-10 guardrails, ADM-15 role boundaries, ADM-17 provider key,
 * SEC-04 tenant isolation sweep, SEC-09 session revocation.
 */

function auditRows(action: string): string {
  return execFileSync(
    'docker',
    ['exec', 'vnumber-postgres-1', 'psql', '-U', 'vnumber', '-d', 'vnumber', '-Atc',
      `select count(*) from "AuditLog" where action='${action}'`],
    { encoding: 'utf8' },
  ).trim();
}

test.describe.serial('admin console and security', () => {
  let admin: ApiClient;
  let support: ApiClient;
  let customerA: { email: string; password: string };
  let apiA: ApiClient;
  let customerB: { email: string; password: string };
  let apiB: ApiClient;
  let customerAId = '';
  let userBId = '';

  test.beforeAll(async () => {
    clearAuthRateLimits();
    admin = await adminApi();

    await syncAndEnableCatalog(admin);

    // A SUPPORT admin: verified user + global role + MFA enrolment.
    const supportAccount = await registerVerifiedCustomer();
    assignGlobalRole(supportAccount.email, 'SUPPORT');
    support = await newApi();
    const supportLogin = await support.post('/auth/login', { data: { email: supportAccount.email, password: supportAccount.password } });
    expect(supportLogin.ok()).toBeTruthy();
    await enrollAdminMfa(support);

    customerA = await registerVerifiedCustomer();
    apiA = await newApi(customerA);
    expect((await apiA.post('/auth/login', { data: { email: customerA.email, password: customerA.password } })).ok()).toBeTruthy();
    await creditWallet(apiA, 'EUR', '20');

    customerB = await registerVerifiedCustomer();
    apiB = await newApi(customerB);
    expect((await apiB.post('/auth/login', { data: { email: customerB.email, password: customerB.password } })).ok()).toBeTruthy();

    // Resolve internal ids through the admin customer list.
    const list = await admin.get(`/admin/customers?search=${encodeURIComponent(customerA.email)}`);
    expect(list.ok()).toBeTruthy();
    const items = ((await list.json()) as { items: Array<{ id: string; memberships: Array<{ user: { email: string; id: string } }> }> }).items;
    const found = items.find((c) => c.memberships.some((m) => m.user.email === customerA.email));
    expect(found, 'customer A must be searchable by email').toBeTruthy();
    customerAId = found!.id;
    userBId = found!.memberships[0]!.user.id;

    const listB = await admin.get(`/admin/customers?search=${encodeURIComponent(customerB.email)}`);
    const itemsB = ((await listB.json()) as { items: Array<{ id: string; memberships: Array<{ user: { email: string; id: string } }> }> }).items;
    const foundB = itemsB.find((c) => c.memberships.some((m) => m.user.email === customerB.email));
    expect(foundB, 'customer B must be searchable by email').toBeTruthy();
    userBId = foundB!.memberships[0]!.user.id;
  });

  test.afterAll(async () => {
    await admin?.dispose();
    await support?.dispose();
    await apiA?.dispose();
    await apiB?.dispose();
  });

  test('ADM-01 the admin overview renders its metrics', async () => {
    const res = await admin.get('/admin/dashboard');
    expect(res.ok()).toBeTruthy();
    const body = (await res.json()) as {
      counts: Record<string, number>;
      ordersByStatus: Record<string, number>;
      failedProvisioning: number;
      openTickets: number;
      successfulPaymentsByCurrency: unknown[];
    };
    expect(body.counts.customers).toBeGreaterThan(0);
    expect(typeof body.failedProvisioning).toBe('number');
    expect(Array.isArray(body.successfulPaymentsByCurrency)).toBe(true);
  });

  test('ADM-15 a SUPPORT admin can read but not write', async () => {
    expect((await support.get('/admin/dashboard')).status()).toBe(200);
    expect((await support.get('/admin/orders')).status()).toBe(200);
    expect((await support.get('/admin/guardrails')).status()).toBe(200);

    expect((await support.post('/admin/guardrails/blocklist', { data: { kind: 'COUNTRY', value: 'RU', reason: 'e2e' } })).status()).toBe(403);
    expect((await support.patch(`/admin/customers/${customerAId}/status`, { data: { status: 'SUSPENDED' } })).status()).toBe(403);
    expect((await support.put('/admin/integrations/pvacodes/secrets/PVACODES_API_KEY', { data: { value: 'x' } })).status()).toBe(403);
  });

  test('ADM-10 guardrails block an app and refuse invalid kinds', async () => {
    const badKind = await admin.post('/admin/guardrails/blocklist', { data: { kind: 'IP', value: '1.2.3.4', reason: 'e2e' } });
    expect(badKind.status()).toBe(400);

    const badCountry = await admin.post('/admin/guardrails/blocklist', { data: { kind: 'COUNTRY', value: 'F', reason: 'e2e' } });
    expect(badCountry.status()).toBe(400);

    const added = await admin.post('/admin/guardrails/blocklist', { data: { kind: 'APP', value: 'WhatsApp', reason: 'e2e blocklist test' } });
    expect(added.ok()).toBeTruthy();
    const entryId = ((await added.json()) as { id: string }).id;

    const services = await apiA.get('/catalog/instant/services?country=FR&currency=EUR');
    const { services: fr } = (await services.json()) as { services: Array<{ id: string; appName: string }> };
    const whatsapp = fr.find((s) => s.appName === 'WhatsApp');
    expect(whatsapp).toBeTruthy();

    const refused = await apiA.post('/orders/instant', {
      data: { catalogItemId: whatsapp!.id, currency: 'EUR', idempotencyKey: `e2e-adm10-${Date.now()}` },
    });
    expect(refused.status()).toBe(403);
    expect(await refused.text()).toContain('n’est pas disponible à la vente');

    const removed = await admin.delete(`/admin/guardrails/blocklist/${entryId}`);
    expect(removed.ok()).toBeTruthy();

    // After removal the purchase goes through (order for the SEC-04 sweep).
    const created = await apiA.post('/orders/instant', {
      data: { catalogItemId: whatsapp!.id, currency: 'EUR', idempotencyKey: `e2e-sec04-${Date.now()}` },
    });
    expect(created.ok(), `create failed: ${created.status()} ${await created.text()}`).toBeTruthy();
  });

  test('SEC-04 tenant isolation: another customer gets 404 everywhere', async () => {
    // Finish customer A's order so an invoice exists.
    const orders = (await (await apiA.get('/orders')).json()) as { items: Array<{ id: string; kind: string }> };
    const order = orders.items.find((o) => o.kind === 'INSTANT');
    expect(order).toBeTruthy();
    let status = ((await (await apiA.get(`/orders/${order!.id}`)).json()) as { status: string }).status;
    if (status === 'AWAITING_PAYMENT') {
      const paid = await apiA.post(`/orders/${order!.id}/pay`);
      expect(paid.ok(), `pay failed: ${paid.status()} ${await paid.text()}`).toBeTruthy();
    }
    let fulfilled = status;
    for (let i = 0; i < 10 && fulfilled !== 'FULFILLED'; i++) {
      await runJobs(admin);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      fulfilled = ((await (await apiA.get(`/orders/${order!.id}`)).json()) as { status: string }).status;
    }
    expect(fulfilled).toBe('FULFILLED');

    const invoices = (await (await apiA.get('/invoices')).json()) as { items: Array<{ id: string }> };
    expect(invoices.items.length).toBeGreaterThan(0);
    const invoiceId = invoices.items[0]!.id;

    const payments = (await (await apiA.get('/account/summary')).json()) as unknown;
    expect(payments).toBeTruthy();

    for (const path of [`/orders/${order!.id}`, `/invoices/${invoiceId}`, `/orders/${order!.id}/code`]) {
      expect((await apiB.get(path)).status()).toBe(404);
    }

    // Payment ids are not enumerable either: a random uuid 404s for B.
    const randomUuid = '00000000-0000-4000-8000-000000000000';
    expect((await apiB.get(`/payments/${randomUuid}`)).status()).toBe(404);
    expect((await apiB.get(`/invoices/${randomUuid}`)).status()).toBe(404);
  });

  test('ADM-03 suspend and reactivate a customer', async () => {
    const suspended = await admin.patch(`/admin/customers/${customerAId}/status`, { data: { status: 'SUSPENDED' } });
    expect(suspended.ok()).toBeTruthy();
    expect(((await suspended.json()) as { status: string }).status).toBe('SUSPENDED');
    expect(auditRows('ADMIN_CUSTOMER_SUSPENDED')).not.toBe('0');

    // The suspended customer loses access to tenant routes.
    expect((await apiA.get('/wallet')).status()).toBe(401);

    const reactivated = await admin.patch(`/admin/customers/${customerAId}/status`, { data: { status: 'ACTIVE' } });
    expect(reactivated.ok()).toBeTruthy();
    expect((await apiA.get('/wallet')).ok()).toBeTruthy();
  });

  test('ADM-04 + SEC-09 suspend a user, session revoked, super admin protected', async () => {
    // A non-super admin cannot touch a SUPER_ADMIN account.
    const seedAdminUser = (
      ((await (await admin.get('/admin/customers?search=vnumber.local')).json()) as {
        items: Array<{ memberships: Array<{ user: { id: string; globalRoles: Array<{ role: { name: string } }> } }> }>;
      }).items
    ).flatMap((c) => c.memberships.map((m) => m.user)).find((u) => u.globalRoles.some((r) => r.role.name === 'SUPER_ADMIN'));
    if (seedAdminUser) {
      expect((await support.patch(`/admin/users/${seedAdminUser.id}/status`, { data: { status: 'SUSPENDED' } })).status()).toBe(403);
    }

    const suspended = await admin.patch(`/admin/users/${userBId}/status`, { data: { status: 'SUSPENDED' } });
    expect(suspended.ok()).toBeTruthy();

    // The existing cookie is refused on the next request (SEC-09).
    expect((await apiB.get('/wallet')).status()).toBe(401);

    const reactivated = await admin.patch(`/admin/users/${userBId}/status`, { data: { status: 'ACTIVE' } });
    expect(reactivated.ok()).toBeTruthy();
    expect((await apiB.post('/auth/login', { data: { email: customerB.email, password: customerB.password } })).ok()).toBeTruthy();
  });

  test('ADM-17 store and rotate a provider key without leaking it', async () => {
    const firstValue = `e2e-pva-key-${Date.now()}-first`;
    const stored = await admin.put('/admin/integrations/pvacodes/secrets/PVACODES_API_KEY', { data: { value: firstValue } });
    expect(stored.ok(), `store failed: ${stored.status()} ${await stored.text()}`).toBeTruthy();
    const storedBody = await stored.text();
    expect(storedBody).not.toContain(firstValue);

    // Rotate: the second value replaces the first, still never echoed.
    const secondValue = `e2e-pva-key-${Date.now()}-second`;
    const rotated = await admin.put('/admin/integrations/pvacodes/secrets/PVACODES_API_KEY', { data: { value: secondValue } });
    expect(rotated.ok()).toBeTruthy();
    expect(await rotated.text()).not.toContain(secondValue);

    // The overview reports configured state, never a value.
    const overview = await admin.get('/admin/integrations/status');
    expect(overview.ok()).toBeTruthy();
    const overviewBody = await overview.text();
    expect(overviewBody).not.toContain(firstValue);
    expect(overviewBody).not.toContain(secondValue);

    // The audit trail holds the variable name only.
    expect(auditRows('PROVIDER_KEY_ROTATED')).not.toBe('0');
    const leaks = execFileSync(
      'docker',
      ['exec', 'vnumber-postgres-1', 'psql', '-U', 'vnumber', '-d', 'vnumber', '-Atc',
        `select count(*) from "AuditLog" where action='PROVIDER_KEY_ROTATED' and ("metadata"::text like '%${firstValue}%' or "metadata"::text like '%${secondValue}%')`],
      { encoding: 'utf8' },
    ).trim();
    expect(leaks).toBe('0');

    const removed = await admin.delete('/admin/integrations/pvacodes/secrets/PVACODES_API_KEY');
    expect(removed.ok()).toBeTruthy();

    // ADM-18: the removal is audited, and deleting an absent secret is an
    // explicit error, not silence. SUPPORT writes stay refused (ADM-15).
    expect(auditRows('PROVIDER_KEY_REMOVED')).not.toBe('0');
    const removedAgain = await admin.delete('/admin/integrations/pvacodes/secrets/PVACODES_API_KEY');
    expect(removedAgain.status()).toBeGreaterThanOrEqual(400);
    expect((await support.put('/admin/integrations/pvacodes/secrets/PVACODES_API_KEY', { data: { value: 'x' } })).status()).toBe(403);
  });
});

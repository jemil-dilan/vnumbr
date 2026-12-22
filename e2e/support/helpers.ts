import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { request as pwRequest, type APIRequestContext } from 'playwright-core';

export const WEB_ORIGIN = process.env.E2E_WEB_URL ?? 'http://localhost:3101';
export const API_BASE = process.env.E2E_API_URL ?? 'http://localhost:3100/api/v1';
const PG_CONTAINER = process.env.E2E_PG_CONTAINER ?? 'vnumber-postgres-1';

/** Run a read-only SQL query against the test database and return raw output. */
export function psql(sql: string): string {
  return execFileSync(
    'docker',
    ['exec', PG_CONTAINER, 'psql', '-U', 'vnumber', '-d', 'vnumber', '-Atc', sql],
    { encoding: 'utf8' },
  ).trim();
}

let cachedEnv: Record<string, string> | null = null;

/** Parse the repo-level .env (the e2e process does not inherit it). */
export function repoEnv(): Record<string, string> {
  if (cachedEnv) return cachedEnv;
  const raw = readFileSync(join(__dirname, '..', '..', '.env'), 'utf8');
  cachedEnv = {};
  for (const line of raw.split('\n')) {
    const match = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (match) cachedEnv[match[1]] = match[2];
  }
  return cachedEnv;
}

export function adminCredentials(): { email: string; password: string } {
  const env = repoEnv();
  return {
    email: env.SEED_ADMIN_EMAIL ?? 'admin@vnumber.local',
    password: env.SEED_ADMIN_PASSWORD ?? '',
  };
}

/** Latest email of the given template for a recipient, from the mock outbox. */
export function latestEmail(recipient: string, template: string): string {
  return psql(
    `select coalesce(text, html) from "EmailOutbox" where recipient='${recipient}' and template='${template}' order by "createdAt" desc limit 1`,
  );
}

export function latestVerificationToken(recipient: string): string {
  const email = latestEmail(recipient, 'account-verify');
  const match = email.match(/token=([A-Za-z0-9_-]+)/);
  if (!match) throw new Error(`No verification token found for ${recipient}`);
  return match[1];
}

/**
 * Clear the DB-backed auth rate-limit counters. All e2e traffic shares one IP,
 * so the register/login budgets would exhaust across runs otherwise.
 */
export function clearAuthRateLimits(): void {
  psql('delete from "AuthRateLimit"');
}

/** New API request context with the Origin header OriginGuard requires. */
export interface ApiClient {
  get(path: string): Promise<import('playwright-core').APIResponse>;
  post(path: string, data?: unknown): Promise<import('playwright-core').APIResponse>;
  put(path: string, data?: unknown): Promise<import('playwright-core').APIResponse>;
  patch(path: string, data?: unknown): Promise<import('playwright-core').APIResponse>;
  delete(path: string): Promise<import('playwright-core').APIResponse>;
  dispose(): Promise<void>;
}

function client(ctx: APIRequestContext): ApiClient {
  const call = (method: string) => (path: string, data?: unknown) => {
    // Accept both post(path, payload) and post(path, { data: payload }).
    const payload =
      data !== null && typeof data === 'object' && !Array.isArray(data) &&
      Object.keys(data as Record<string, unknown>).length === 1 && 'data' in (data as Record<string, unknown>)
        ? (data as { data: unknown }).data
        : data;
    return ctx.fetch(`${API_BASE}${path}`, { method, data: payload });
  };
  return {
    get: call('GET'),
    post: call('POST'),
    put: call('PUT'),
    patch: call('PATCH'),
    delete: (path: string) => ctx.fetch(`${API_BASE}${path}`, { method: 'DELETE' }),
    dispose: () => ctx.dispose(),
  };
}

// The API honours X-Forwarded-For; a unique address per client keeps the
// per-IP buckets of the in-memory RateLimitGuard from tripping across the
// many logins a full suite run performs. The DB-backed auth limits are
// still exercised and cleared explicitly.
let clientIpCounter = 0;

async function newContext(origin: string): Promise<ApiClient> {
  const octet = ++clientIpCounter;
  return client(
    await pwRequest.newContext({
      extraHTTPHeaders: { Origin: origin, 'X-Forwarded-For': `10.207.${Math.floor(octet / 250) % 250}.${octet % 250 + 1}` },
    }),
  );
}

/** API client whose mutating calls pass OriginGuard (same-origin). */
export function newApi(): Promise<ApiClient> {
  return newContext(WEB_ORIGIN);
}

/** Client that sends a foreign Origin — mutating calls must be refused. */
export function newForeignApi(sessionCookie?: string): Promise<ApiClient> {
  if (!sessionCookie) return newContext('http://localhost:3999');
  return pwRequest
    .newContext({ extraHTTPHeaders: { Origin: 'http://localhost:3999', Cookie: sessionCookie } })
    .then(client);
}

/** Extract the raw `vnumber_session=...` cookie pair from a response. */
export function sessionCookieFrom(response: { headers(): Record<string, string> }): string | undefined {
  const setCookie = response.headers()['set-cookie'] ?? '';
  return /vnumber_session=[^;]+/.exec(setCookie)?.[0];
}

export function uniqueEmail(prefix = 'e2e'): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}@example.test`;
}

export const CUSTOMER_PASSWORD = 'mot-de-passe-e2e-123';

/** Register through the API, consume the outbox link, return the credentials. */
export async function registerVerifiedCustomer(
  name = 'Client E2E',
): Promise<{ email: string; password: string }> {
  clearAuthRateLimits();
  const api = await newApi();
  const email = uniqueEmail();
  const response = await api.post('/auth/register', {
    data: { name, email, password: CUSTOMER_PASSWORD },
  });
  if (!response.ok()) throw new Error(`register failed: ${response.status()} ${await response.text()}`);
  const token = latestVerificationToken(email);
  const verify = await api.post('/auth/verify-email', { data: { token } });
  if (!verify.ok()) throw new Error(`verify-email failed: ${verify.status()} ${await verify.text()}`);
  const login = await api.post('/auth/login', { data: { email, password: CUSTOMER_PASSWORD } });
  if (!login.ok()) throw new Error(`login failed: ${login.status()} ${await login.text()}`);
  await api.dispose();
  return { email, password: CUSTOMER_PASSWORD };
}

export async function loginApi(
  email: string,
  password: string,
): Promise<ApiClient> {
  clearAuthRateLimits();
  const api = await newApi();
  const login = await api.post('/auth/login', { data: { email, password } });
  if (!login.ok()) throw new Error(`login failed: ${login.status()} ${await login.text()}`);
  return api;
}

/** Wipe the seed admin's MFA state so a fresh enrolment can run every time. */
export function resetAdminMfa(): void {
  psql(
    `update "User" set "mfaEnabled"=false, "mfaSecretEncrypted"=null, "mfaPendingSecretEncrypted"=null, "mfaRecoveryCodeHashes"='{}', "mfaLastTotpStep"=null where email='${adminCredentials().email}'`,
  );
}

/**
 * Force the seed admin's password hash to the .env value. The seed never
 * updates an existing hash, so the stored password can drift from .env.
 */
export async function ensureAdminPassword(): Promise<void> {
  const { email, password } = adminCredentials();
  if (!password) throw new Error('SEED_ADMIN_PASSWORD is not set in .env');
  const salt = randomBytes(16);
  const derived = pbkdf2Sync(password, salt, 600_000, 32, 'sha256');
  const encoded = `pbkdf2-sha256$600000$${salt.toString('base64url')}$${derived.toString('base64url')}`;
  psql(`update "User" set "passwordHash"='${encoded}' where email='${email}'`);
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(input: string): number[] {
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of input.replace(/=+$/, '').toUpperCase()) {
    const index = BASE32.indexOf(char);
    if (index < 0) continue;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return bytes;
}

/** RFC 6238 TOTP (SHA1, 6 digits, 30 s step) for the enrolment flows. */
export function totpNow(secretBase32: string, digits = 6, stepSeconds = 30): string {
  const counter = Math.floor(Date.now() / 1000 / stepSeconds);
  const counterBytes = new Uint8Array(8);
  let remaining = BigInt(counter);
  for (let i = 7; i >= 0; i--) {
    counterBytes[i] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }
  const hmac = createHmac('sha1', Uint8Array.from(base32Decode(secretBase32)))
    .update(counterBytes)
    .digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const code =
    (((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3]) %
    10 ** digits;
  return String(code).padStart(digits, '0');
}

/**
 * Admin session with MFA confirmed: reset MFA state, log in, enrol from the
 * setup secret, confirm with a fresh TOTP. Returns an authenticated context.
 */
export async function adminApi(): Promise<ApiClient> {
  clearAuthRateLimits();
  await ensureAdminPassword();
  resetAdminMfa();
  const { email, password } = adminCredentials();
  const api = await newApi();
  const login = await api.post('/auth/login', { data: { email, password } });
  if (!login.ok()) throw new Error(`admin login failed: ${login.status()} ${await login.text()}`);
  const loginBody = (await login.json()) as { status: string };
  if (loginBody.status !== 'mfa_setup_required') {
    throw new Error(`expected mfa_setup_required, got ${loginBody.status}`);
  }
  await enrollAdminMfa(api);
  return api;
}

/** Enrol an already-logged-in admin session into TOTP MFA (SEC-08 gate). */
export async function enrollAdminMfa(api: ApiClient): Promise<void> {
  const setup = await api.post('/auth/admin-mfa/setup');
  if (!setup.ok()) throw new Error(`admin-mfa/setup failed: ${setup.status()} ${await setup.text()}`);
  const { secret } = (await setup.json()) as { secret: string };
  const confirm = await api.post('/auth/admin-mfa/confirm', { data: { code: totpNow(secret) } });
  if (!confirm.ok()) throw new Error(`admin-mfa/confirm failed: ${confirm.status()} ${await confirm.text()}`);
}

/** Grant a global admin role (SUPPORT, ADMIN, SUPER_ADMIN) to a user by email. */
export function assignGlobalRole(email: string, role: string): void {
  psql(
    `insert into "Role" (id, name) values (gen_random_uuid(), '${role}') on conflict (name) do nothing`,
  );
  psql(
    `insert into "GlobalRoleAssignment" ("userId", "roleId")` +
      ` select u.id, r.id from "User" u, "Role" r where u.email='${email}' and r.name='${role}'` +
      ` on conflict do nothing`,
  );
}

/** Trigger every background job once and wait for completion. */
export async function runJobs(admin: ApiClient): Promise<void> {
  const response = await admin.post('/admin/jobs/run');
  if (!response.ok()) throw new Error(`jobs run failed: ${response.status()} ${await response.text()}`);
}

/**
 * Sync both catalogues as an admin, then enable every instant item (sync
 * creates items disabled by policy). Rental numbers only need availability
 * plus a price rule, which the seed provides.
 */
export async function syncAndEnableCatalog(admin: ApiClient): Promise<void> {
  const instantSync = await admin.post('/admin/catalog/instant/sync');
  if (!instantSync.ok()) throw new Error(`instant sync failed: ${instantSync.status()} ${await instantSync.text()}`);
  const rentalSync = await admin.post('/admin/catalog/rental/sync');
  if (!rentalSync.ok()) throw new Error(`rental sync failed: ${rentalSync.status()} ${await rentalSync.text()}`);

  let page = 1;
  for (;;) {
    const list = await admin.get(`/admin/catalog/instant?page=${page}&pageSize=100`);
    if (!list.ok()) throw new Error(`catalog list failed: ${list.status()}`);
    const body = (await list.json()) as {
      items: Array<{ id: string; enabled: boolean }>;
      page?: number;
      totalPages?: number;
    };
    for (const item of body.items) {
      if (item.enabled) continue;
      const patch = await admin.patch(`/admin/catalog/instant/items/${item.id}`, { enabled: true });
      if (!patch.ok()) throw new Error(`enable item failed: ${patch.status()} ${await patch.text()}`);
    }
    const totalPages = body.totalPages ?? 1;
    if (page >= totalPages) break;
    page += 1;
  }
}

/** Poll an order until it reaches one of the expected statuses. */
export async function waitForOrderStatus(
  api: ApiClient,
  orderId: string,
  statuses: string[],
  timeoutMs = 30_000,
): Promise<{ status: string; body: Record<string, unknown> }> {
  const deadline = Date.now() + timeoutMs;
  let last: Record<string, unknown> = {};
  while (Date.now() < deadline) {
    const response = await api.get(`/orders/${orderId}`);
    if (response.ok()) {
      last = (await response.json()) as Record<string, unknown>;
      const status = String(last.status ?? '');
      if (statuses.includes(status)) return { status, body: last };
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`order ${orderId} did not reach ${statuses.join('/')} — last: ${JSON.stringify(last)}`);
}

/**
 * Credit a wallet directly in the database. Used by the mock-scenario suite,
 * where the process-wide MOCK_SCENARIO makes the payment adapter unusable
 * (e.g. `out-of-stock` is not a payment scenario, so every top-up fails).
 */
export function seedWalletBalance(email: string, currency: string, amount: string): void {
  const key = `e2e-seed-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  psql(`
    with wallet as (
      insert into "Wallet" (id, "customerId", currency, available, reserved, version, "createdAt", "updatedAt")
      select gen_random_uuid(), m."customerId", '${currency}', ${amount}, 0, 0, now(), now()
      from "Membership" m
      join "User" u on u.id = m."userId"
      where u.email = '${email}'
      on conflict ("customerId", currency) do update set available = "Wallet".available + ${amount}
      returning id, available
    )
    insert into "WalletLedger" (id, "walletId", type, amount, "availableAfter", "reservedAfter", "referenceType", "idempotencyKey")
    select gen_random_uuid(), id, 'TOP_UP', ${amount}, available, 0, 'SEED', '${key}' from wallet
  `);
}

/** Credit a customer wallet through the mock payment + verify workaround. */
export async function creditWallet(
  api: ApiClient,
  currency: string,
  amount: string,
): Promise<{ paymentId: string; status: string }> {
  const topUp = await api.post('/payments/top-up', {
    data: { provider: 'mock-payment', currency, amount, idempotencyKey: `e2e-${Date.now()}-${Math.random()}` },
  });
  if (!topUp.ok()) throw new Error(`top-up failed: ${topUp.status()} ${await topUp.text()}`);
  const topUpBody = (await topUp.json()) as { payment: { id: string } };
  const paymentId = topUpBody.payment.id;
  const verify = await api.post(`/payments/${paymentId}/verify`);
  if (!verify.ok()) throw new Error(`verify failed: ${verify.status()} ${await verify.text()}`);
  const verifyBody = (await verify.json()) as { status?: string; payment?: { status?: string } };
  return { paymentId, status: verifyBody.status ?? verifyBody.payment?.status ?? 'UNKNOWN' };
}

/** Wallet balance for one currency, from GET /wallet. */
export async function walletBalance(api: ApiClient, currency: string): Promise<string> {
  const response = await api.get('/wallet');
  if (!response.ok()) throw new Error(`wallet failed: ${response.status()}`);
  const body = (await response.json()) as { wallets?: Array<{ currency: string; available?: string }> };
  const entry = (body.wallets ?? []).find((b) => b.currency === currency);
  return entry?.available ?? '0.00';
}

/**
 * Reset the mock rental fixtures so the suite is repeatable: previous runs can
 * leave +33639980201 assigned (UNAVAILABLE) with a live rental chain. Removes
 * the assignments, rentals, phone numbers and their invoices, then restores
 * availability. Historical orders and wallet transactions are kept.
 */
export function resetMockRentals(phones: string[]): void {
  const phoneList = phones.map((p) => `'${p}'`).join(', ');
  psql(`
    delete from "Invoice" where "paymentId" in (
      select p.id from "Payment" p
      join "RentalSubscription" rs on rs.id = p."rentalId"
      join "NumberAssignment" na on na.id = rs."assignmentId"
      join "PhoneNumber" ph on ph.id = na."phoneNumberId"
      where ph."phoneE164" in (${phoneList}));
    delete from "Payment" where "rentalId" in (
      select rs.id from "RentalSubscription" rs
      join "NumberAssignment" na on na.id = rs."assignmentId"
      join "PhoneNumber" ph on ph.id = na."phoneNumberId"
      where ph."phoneE164" in (${phoneList}));
    delete from "RentalSubscription" where "assignmentId" in (
      select na.id from "NumberAssignment" na
      join "PhoneNumber" ph on ph.id = na."phoneNumberId"
      where ph."phoneE164" in (${phoneList}));
    delete from "NumberAssignment" where "phoneNumberId" in (
      select id from "PhoneNumber" where "phoneE164" in (${phoneList}));
    delete from "PhoneNumber" where "phoneE164" in (${phoneList});
    update "ProviderNumber" set "availability" = 'AVAILABLE' where "phoneE164" in (${phoneList});
  `);
}

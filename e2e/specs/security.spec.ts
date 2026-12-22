import { expect, test } from '@playwright/test';
import { request as pwRequest } from 'playwright-core';
import { creditWallet, newApi, newForeignApi, registerVerifiedCustomer, walletBalance } from '../support/helpers';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * SEC P0 cases from docs/MANUAL_TEST_PLAN.md §H that are pure API/network
 * checks: SEC-01 headers, SEC-02 CORS, SEC-03 body limit, SEC-07 webhook
 * signature, SEC-13 seeds and defaults. SEC-06 (log inspection) stays manual.
 */

// Playwright runs with cwd = e2e/.
const REPO = join(process.cwd(), '..');

test.describe('security hardening', () => {
  test('SEC-01 security headers on the API', async () => {
    const api = await newApi();
    const res = await api.get('/health');
    expect(res.ok()).toBeTruthy();
    const headers = res.headers();
    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-frame-options']).toBeTruthy();
    expect(headers['referrer-policy']).toBeTruthy();
    expect(headers['strict-transport-security']).toBeTruthy();
    // CSP is intentionally off on the API only (invoice HTML).
    expect(headers['content-security-policy']).toBeUndefined();
    await api.dispose();
  });

  test('SEC-02 CORS echoes only the configured WEB_ORIGIN', async () => {
    const allowed = await pwRequest.newContext({ extraHTTPHeaders: { Origin: 'http://localhost:3101' } });
    const good = await allowed.post(`${process.env.E2E_API_URL ?? 'http://localhost:3100/api/v1'}/auth/login`, {
      data: { email: 'nobody@example.test', password: 'wrong' },
    });
    expect(good.headers()['access-control-allow-origin']).toBe('http://localhost:3101');
    await allowed.dispose();

    const foreign = await newForeignApi();
    const refused = await foreign.post('/auth/login', { data: { email: 'x@y.z', password: 'nope' } });
    expect(refused.headers()['access-control-allow-origin']).toBeUndefined();
    await foreign.dispose();
  });

  test('SEC-03 oversized JSON bodies are rejected with 413', async () => {
    const raw = await pwRequest.newContext({ extraHTTPHeaders: { Origin: 'http://localhost:3101' } });
    const res = await raw.post(`${process.env.E2E_API_URL ?? 'http://localhost:3100/api/v1'}/auth/login`, {
      headers: { 'content-type': 'application/json' },
      data: JSON.stringify({ blob: 'x'.repeat(300 * 1024) }),
    });
    expect(res.status()).toBe(413);
    const text = await res.text();
    expect(text).not.toContain('at '); // no stack trace
    expect(text).not.toContain('xxx'); // no payload echo
    await raw.dispose();
  });

  test('SEC-07 a webhook with a bad signature is stored failed, wallet untouched', async () => {
    const customer = await registerVerifiedCustomer();
    const api = await newApi();
    expect((await api.post('/auth/login', { data: { email: customer.email, password: customer.password } })).ok()).toBeTruthy();
    await creditWallet(api, 'EUR', '10');
    const before = await walletBalance(api, 'EUR');

    const hook = await pwRequest.newContext({
      extraHTTPHeaders: { Origin: 'http://localhost:3101', 'x-mock-signature': 'invalid' },
    });
    const res = await hook.post(`${process.env.E2E_API_URL ?? 'http://localhost:3100/api/v1'}/payments/webhooks/mock-payment`, {
      data: { id: `e2e-badsig-${Date.now()}`, type: 'payment.succeeded', data: { reference: 'does-not-exist' } },
    });
    // 200 by design: the provider must not retry and amplify noise.
    expect(res.status()).toBe(200);
    expect(((await res.json()) as { status: string }).status).toBe('STORED_FAILED');
    await hook.dispose();

    const rows = execFileSync(
      'docker',
      ['exec', 'vnumber-postgres-1', 'psql', '-U', 'vnumber', '-d', 'vnumber', '-Atc',
        `select count(*) from "PaymentWebhook" where status='FAILED' and "signatureValid"=false`],
      { encoding: 'utf8' },
    ).trim();
    expect(rows).not.toBe('0');

    // No payment state changed: the balance is exactly what it was.
    expect(await walletBalance(api, 'EUR')).toBe(before);
    await api.dispose();
  });

  test('SEC-13 seed defaults carry no real credential', async () => {
    const example = readFileSync(join(REPO, '.env.example'), 'utf8');
    for (const line of example.split('\n')) {
      const match = /^([A-Z0-9_]+)=(.+)$/.exec(line.trim());
      if (!match) continue;
      const [, name, value] = match;
      if (name === 'SEED_ADMIN_EMAIL') {
        expect(value, 'seed admin email must stay a local example').not.toContain('@gmail');
        expect(value).not.toContain('@outlook');
      } else if (/SECRET|KEY|TOKEN|PASSWORD/.test(name)) {
        // Documented placeholders are fine; real-looking keys are not.
        expect(value.trim(), `${name} must stay empty or a placeholder in .env.example`).toMatch(/^($|<|changeme|your|\{)/i);
      }
    }

    // The seed refuses to run in production.
    const seed = readFileSync(join(REPO, 'apps', 'api', 'prisma', 'seed.ts'), 'utf8');
    expect(seed).toContain("NODE_ENV === 'production'");
    expect(seed).toContain('Refusing to run the development seed in production.');
  });

  test('SEC-14 the secret scan passes on the working tree', async () => {
    // `npm audit --omit=dev` needs the network and is reviewed manually; the
    // deterministic half of SEC-14 is the repository secret scan.
    execFileSync('npm', ['run', 'check:secrets'], { cwd: REPO, stdio: 'pipe' });
  });
});

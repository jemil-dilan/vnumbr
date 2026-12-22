import { expect, test } from '@playwright/test';
import {
  CUSTOMER_PASSWORD,
  adminApi,
  adminCredentials,
  clearAuthRateLimits,
  ensureAdminPassword,
  latestEmail,
  latestVerificationToken,
  loginApi,
  newApi,
  newForeignApi,
  psql,
  registerVerifiedCustomer,
  resetAdminMfa,
  sessionCookieFrom,
  totpNow,
  uniqueEmail,
} from '../support/helpers';

/**
 * AUTH suite — P0 cases from docs/MANUAL_TEST_PLAN.md §B.
 * Runs against the mock stack booted by playwright.config.ts.
 */

test.describe.serial('authentication and sessions', () => {
  let customerA: { email: string; password: string };

  test('AUTH-01 register, verify by e-mail link, log in', async ({ page }) => {
    customerA = await registerVerifiedCustomer();

    // The browser journey: register, open the outbox link, log in.
    clearAuthRateLimits();
    const email = uniqueEmail();
    await page.goto('/register');
    await page.getByLabel('Nom complet').fill('Client Parcours');
    await page.getByLabel('Adresse e-mail').fill(email);
    await page.getByLabel('Mot de passe').fill(CUSTOMER_PASSWORD);
    await page.getByRole('button', { name: 'Créer mon compte' }).click();
    await expect(page.getByRole('status')).toContainText('Compte créé');

    const token = latestVerificationToken(email);
    await page.goto(`/verify-email?token=${token}`);
    await expect(page.getByRole('heading', { name: 'Adresse confirmée' })).toBeVisible();

    clearAuthRateLimits();
    await page.goto('/login');
    await page.getByLabel('Adresse e-mail').fill(email);
    await page.getByLabel('Mot de passe').fill(CUSTOMER_PASSWORD);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await expect(page).toHaveURL(/\/account/, { timeout: 15_000 });
  });

  test('AUTH-02 duplicate address is refused with 409', async () => {
    const api = await newApi();
    const response = await api.post('/auth/register', {
      data: { name: 'Doublon', email: customerA.email, password: CUSTOMER_PASSWORD },
    });
    expect(response.status()).toBe(409);
    expect(await response.text()).toContain('Cette adresse e-mail ne peut pas être utilisée.');
    await api.dispose();
  });

  test('AUTH-03 weak password is refused with 400', async () => {
    const api = await newApi();
    const email = uniqueEmail();
    const response = await api.post('/auth/register', {
      data: { name: 'Faible', email, password: 'motdepasse1' },
    });
    expect(response.status()).toBe(400);
    const users = psql(`select count(*) from "User" where email = '${email}'`);
    expect(users).toBe('0');
    await api.dispose();
  });

  test('AUTH-06 login before verification is refused', async () => {
    const api = await newApi();
    const email = uniqueEmail();
    await api.post('/auth/register', {
      data: { name: 'Non vérifié', email, password: CUSTOMER_PASSWORD },
    });
    const login = await api.post('/auth/login', { data: { email, password: CUSTOMER_PASSWORD } });
    expect(login.status()).toBe(403);
    expect(await login.text()).toContain('Vérifiez votre adresse e-mail');
    await api.dispose();
  });

  test('AUTH-07 wrong password gives a generic refusal', async () => {
    const api = await newApi();
    const wrong = await api.post('/auth/login', {
      data: { email: customerA.email, password: 'mauvais-mot-de-passe' },
    });
    expect(wrong.status()).toBe(401);
    const wrongMessage = await wrong.text();

    const unknown = await api.post('/auth/login', {
      data: { email: uniqueEmail('inconnu'), password: 'mauvais-mot-de-passe' },
    });
    expect(unknown.status()).toBe(401);
    // SEC-12: no distinction between unknown e-mail and wrong password.
    expect(wrongMessage).toBe(await unknown.text());
    // A failed-login audit row exists.
    const audit = psql(
      `select count(*) from "AuditLog" where action = 'AUTH_LOGIN_FAILED' and "createdAt" > now() - interval '1 minute'`,
    );
    expect(Number(audit)).toBeGreaterThan(0);
    await api.dispose();
  });

  test('AUTH-14 mutating call from a foreign origin is refused', async () => {
    clearAuthRateLimits();
    const api = await newApi();
    const login = await api.post('/auth/login', {
      data: { email: customerA.email, password: customerA.password },
    });
    expect(login.ok()).toBeTruthy();
    const cookie = sessionCookieFrom(login);
    expect(cookie).toBeDefined();

    // Same valid session, but the Origin header does not match WEB_ORIGIN.
    const foreign = await newForeignApi(cookie);
    const refused = await foreign.put('/account/billing', {
      data: { billingName: 'Origine étrangère' },
    });
    expect(refused.status()).toBe(403);
    expect(await refused.text()).toContain('Origine de la requête non autorisée');
    // The same request from the right origin succeeds.
    const accepted = await api.put('/account/billing', {
      data: {
        billingName: 'Client E2E SARL',
        billingAddress: '1 rue du Test',
        billingCity: 'Paris',
        billingPostalCode: '75011',
        countryCode: 'FR',
      },
    });
    expect(accepted.ok()).toBeTruthy();
    await foreign.dispose();
    await api.dispose();
  });

  test('AUTH-13/12 protected page redirects, then logout ends the session', async ({ page }) => {
    // Without a session: redirected to login with `next` preserved.
    await page.goto('/account/wallet');
    await expect(page).toHaveURL(/\/login\?next=/);

    clearAuthRateLimits();
    await page.goto('/login');
    await page.getByLabel('Adresse e-mail').fill(customerA.email);
    await page.getByLabel('Mot de passe').fill(customerA.password);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await expect(page).toHaveURL(/\/account/, { timeout: 15_000 });

    // Logout lives on the settings screen.
    await page.goto('/settings');
    await page.getByRole('button', { name: 'Se déconnecter' }).click();
    await expect(page).toHaveURL(/\/(login)?$/, { timeout: 15_000 });
    await page.goto('/account');
    await expect(page).toHaveURL(/\/login\?next=/);
  });

  test('AUTH-17 customer cannot open the admin console', async ({ page }) => {
    const api = await loginApi( customerA.email, customerA.password);
    const me = (await (await api.get('/auth/me')).json()) as { globalRoles?: unknown[] };
    expect(me.globalRoles ?? []).toHaveLength(0);
    await api.dispose();

    clearAuthRateLimits();
    await page.goto('/login');
    await page.getByLabel('Adresse e-mail').fill(customerA.email);
    await page.getByLabel('Mot de passe').fill(customerA.password);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await expect(page).toHaveURL(/\/account/, { timeout: 15_000 });
    await page.goto('/admin');
    // No admin data: the customer sees the restricted-access message.
    await expect(page.getByText('Accès restreint')).toBeVisible();
  });

  test('AUTH-15/16 admin MFA enrolment, enforcement and recovery gate', async ({ page }) => {
    await ensureAdminPassword();
    resetAdminMfa();
    const { email, password } = adminCredentials();

    // Password step: the login page sends the admin to the enrolment screen.
    clearAuthRateLimits();
    await page.goto('/login');
    await page.getByLabel('Adresse e-mail').fill(email);
    await page.getByLabel('Mot de passe').fill(password);
    await page.getByRole('button', { name: 'Se connecter' }).click();
    await expect(page).toHaveURL(/\/admin-mfa-setup/, { timeout: 15_000 });
    await expect(page.getByRole('heading', { name: /double authentification/i })).toBeVisible();
    await page.getByRole('button', { name: 'Générer le secret MFA' }).click();

    // The TOTP secret is displayed as text (no QR code) — read it and compute
    // the code the same way an authenticator app would.
    const setupApi = await newApi();
    await setupApi.post('/auth/login', { data: { email, password } });
    const setup = await setupApi.post('/auth/admin-mfa/setup');
    expect(setup.ok()).toBeTruthy();
    const { secret } = (await setup.json()) as { secret: string };
    await setupApi.dispose();

    const code = page.getByLabel('Code temporaire');
    await code.fill('000000'); // wrong code first (AUTH-16)
    await page.getByRole('button', { name: /confirmer|activer|valider/i }).click();
    await expect(page.getByRole('alert').first()).toBeVisible();

    await code.fill(totpNow(secret));
    await page.getByRole('button', { name: /confirmer|activer|valider/i }).click();
    // Recovery codes are shown exactly once.
    await expect(page.getByRole('heading', { name: 'Codes de récupération' })).toBeVisible();
    await expect(page.getByRole('listitem').first()).toBeVisible();
    await page.getByRole('button', { name: /sauvegardé les codes/i }).click();
    await expect(page).toHaveURL(/\/admin/, { timeout: 15_000 });
  });

  test('AUTH-16b admin API refuses calls before MFA confirmation', async () => {
    await ensureAdminPassword();
    resetAdminMfa();
    const { email, password } = adminCredentials();
    const api = await newApi();
    const login = await api.post('/auth/login', { data: { email, password } });
    expect(((await login.json()) as { status: string }).status).toBe('mfa_setup_required');

    const refused = await api.get('/admin/dashboard');
    expect(refused.status()).toBe(401);
    expect(await refused.text()).toContain('vérification MFA administrateur');
    const setup = await api.post('/auth/admin-mfa/setup');
    expect(setup.ok()).toBeTruthy(); // only the MFA endpoints are reachable
    const { secret } = (await setup.json()) as { secret: string };
    const confirm = await api.post('/auth/admin-mfa/confirm', { data: { code: totpNow(secret) } });
    expect(confirm.ok()).toBeTruthy();
    const recoveryCodes = ((await confirm.json()) as { recoveryCodes: string[] }).recoveryCodes;
    expect(recoveryCodes.length).toBeGreaterThan(0);

    const allowed = await api.get('/admin/dashboard');
    expect(allowed.ok()).toBeTruthy();
    await api.dispose();
  });

  test('AUTH-16c an admin session without a confirmed TOTP cannot be reused for /admin', async () => {
    // Separate un-MFA'd admin session (fresh login, no code) is locked to the
    // MFA routes even though the password step succeeded.
    await ensureAdminPassword();
    resetAdminMfa();
    const { email, password } = adminCredentials();
    const api = await newApi();
    await api.post('/auth/login', { data: { email, password } });
    const dashboard = await api.get('/admin/customers');
    expect(dashboard.status()).toBe(401);
    await api.dispose();
  });

  test('AUTH-04 the 4th registration for the same address is rate-limited', async () => {
    clearAuthRateLimits();
    const api = await newApi();
    const email = uniqueEmail('ratelimit');
    const first = await api.post('/auth/register', {
      data: { name: 'Limite', email, password: CUSTOMER_PASSWORD },
    });
    expect(first.ok()).toBeTruthy();

    // Attempts 2 and 3 are duplicates, but they still consume the budget.
    for (let i = 0; i < 2; i++) {
      const duplicate = await api.post('/auth/register', {
        data: { name: 'Limite', email, password: CUSTOMER_PASSWORD },
      });
      expect(duplicate.status()).toBe(409);
    }

    const fourth = await api.post('/auth/register', {
      data: { name: 'Limite', email, password: CUSTOMER_PASSWORD },
    });
    expect(fourth.status()).toBe(429);
    expect(await fourth.text()).toContain('Trop de tentatives');
    await api.dispose();
  });

  test('AUTH-05 a reused verification link is rejected and the account stays ACTIVE', async () => {
    clearAuthRateLimits();
    const api = await newApi();
    const email = uniqueEmail('reuse');
    await api.post('/auth/register', { data: { name: 'Réutilisation', email, password: CUSTOMER_PASSWORD } });
    const token = latestVerificationToken(email);

    const first = await api.post('/auth/verify-email', { data: { token } });
    expect(first.ok()).toBeTruthy();

    const second = await api.post('/auth/verify-email', { data: { token } });
    expect(second.status()).toBe(400);
    expect(await second.text()).toContain('Lien de vérification invalide ou expiré.');

    const userId = psql(`select id from "User" where email = '${email}'`);
    expect(psql(`select status from "User" where id = '${userId}'`)).toBe('ACTIVE');
    expect(psql(`select count(*) from "AuditLog" where action = 'AUTH_EMAIL_VERIFIED' and "targetId" = '${userId}'`)).toBe('1');
    await api.dispose();
  });

  test('AUTH-08 the 6th login attempt is rate-limited even with the right password', async () => {
    clearAuthRateLimits();
    const account = await registerVerifiedCustomer();
    const api = await newApi();
    for (let i = 0; i < 5; i++) {
      const failed = await api.post('/auth/login', {
        data: { email: account.email, password: 'mauvais-mot-de-passe' },
      });
      expect(failed.status()).toBe(401);
    }
    const sixth = await api.post('/auth/login', {
      data: { email: account.email, password: account.password },
    });
    expect(sixth.status()).toBe(429);
    expect(await sixth.text()).toContain('Trop de tentatives');
    await api.dispose();
  });

  test('AUTH-09 password reset: link works once, revokes sessions, new password logs in', async () => {
    const account = await registerVerifiedCustomer();
    const oldApi = await newApi();
    expect((await oldApi.post('/auth/login', { data: { email: account.email, password: account.password } })).ok()).toBeTruthy();

    clearAuthRateLimits();
    const api = await newApi();
    const request = await api.post('/auth/request-password-reset', { data: { email: account.email } });
    expect(request.ok()).toBeTruthy();

    const email = latestEmail(account.email, 'account-reset');
    const token = /token=([A-Za-z0-9_-]+)/.exec(email)?.[1];
    expect(token, 'the reset link must carry a token').toBeTruthy();

    const newPassword = 'nouveau-mot-de-passe-e2e';
    const reset = await api.post('/auth/reset-password', { data: { token, password: newPassword } });
    expect(reset.ok()).toBeTruthy();
    expect(((await reset.json()) as { status: string }).status).toBe('password_changed');

    // The pre-reset session is revoked.
    expect((await oldApi.get('/wallet')).status()).toBe(401);

    // The new password works, the old one does not.
    clearAuthRateLimits();
    expect((await api.post('/auth/login', { data: { email: account.email, password: newPassword } })).ok()).toBeTruthy();
    const old = await newApi();
    expect((await old.post('/auth/login', { data: { email: account.email, password: account.password } })).status()).toBe(401);
    await old.dispose();
    await oldApi.dispose();
    await api.dispose();
  });

  test('AUTH-10 a used reset link is rejected and the password is unchanged', async () => {
    const account = await registerVerifiedCustomer();
    clearAuthRateLimits();
    const api = await newApi();
    await api.post('/auth/request-password-reset', { data: { email: account.email } });
    const email = latestEmail(account.email, 'account-reset');
    const token = /token=([A-Za-z0-9_-]+)/.exec(email)?.[1];
    expect(token).toBeTruthy();

    const newPassword = 'mot-de-passe-recree-e2e';
    const first = await api.post('/auth/reset-password', { data: { token, password: newPassword } });
    expect(first.ok()).toBeTruthy();

    const reuse = await api.post('/auth/reset-password', { data: { token, password: 'autre-mot-de-passe-x' } });
    expect(reuse.status()).toBe(400);
    expect(await reuse.text()).toContain('Lien de réinitialisation invalide ou expiré.');

    // The password from the first reset still works.
    clearAuthRateLimits();
    const login = await newApi();
    expect((await login.post('/auth/login', { data: { email: account.email, password: newPassword } })).ok()).toBeTruthy();

    const userId = psql(`select id from "User" where email = '${account.email}'`);
    expect(psql(`select count(*) from "AuditLog" where action = 'AUTH_PASSWORD_RESET_COMPLETED' and "targetId" = '${userId}'`)).toBe('1');
    await login.dispose();
    await api.dispose();
  });

  test('cleanup: leave admin MFA enabled for later admin suites', async () => {
    // The admin suites create their own sessions; this run leaves the seed
    // admin with MFA enabled and a known pending state cleaned up.
    const admin = await adminApi();
    expect((await admin.get('/admin/dashboard')).ok()).toBeTruthy();
    await admin.dispose();
  });
});

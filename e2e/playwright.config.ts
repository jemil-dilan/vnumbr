import { defineConfig, devices } from '@playwright/test';

/**
 * M6-10 — Playwright critical paths.
 *
 * The suite boots against the mock integrations (INTEGRATION_MODE=mock), so no
 * provider key is needed. It runs in CI (see .github/workflows/ci.yml) and
 * locally with:
 *   cd e2e && npm install && npx playwright install --with-deps && npm test
 *
 * Purchase flows (top up → instant → code, rental → KYC → activate) are
 * covered at API level by the vitest-style suite in apps/api/test; extend the
 * Playwright specs to the UI of those flows as they stabilise.
 */
export default defineConfig({
  testDir: './specs',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  // The specs share one database and the API's per-IP auth rate limits, so
  // they must run sequentially even across files.
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['list'], ['junit', { outputFile: 'results/junit.xml' }]] : 'list',
  use: {
    baseURL: process.env.E2E_WEB_URL ?? 'http://localhost:3101',
    trace: 'retain-on-failure',
    locale: 'fr-FR',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: [
    {
      command: 'npm --prefix ../apps/api run start:dev',
      url: process.env.E2E_API_URL ?? 'http://localhost:3100/api/v1/health',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        PORT: '3100',
        NODE_ENV: 'development',
        INTEGRATION_MODE: 'mock',
        SALES_ENABLED: 'true',
        WEB_ORIGIN: 'http://localhost:3101',
      },
    },
    {
      command: 'npm --prefix ../apps/web run dev -- --port 3101',
      url: process.env.E2E_WEB_URL ?? 'http://localhost:3101',
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: {
        NEXT_PUBLIC_API_URL: 'http://localhost:3100/api/v1',
      },
    },
  ],
});

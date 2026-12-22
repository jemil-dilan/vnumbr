import { defineConfig } from '@playwright/test';

/**
 * Mock-scenario suite (docs/MANUAL_TEST_PLAN.md rows that need
 * `MOCK_SCENARIO=<scenario>`): INS-06, INS-07, WAL-06, WAL-07, REN-03.
 *
 * The scenario is a process-wide env var on the API, so each scenario needs
 * its own boot. Run one scenario at a time:
 *
 *   MOCK_SCENARIO=payment-failure E2E_API_URL=http://localhost:3200/api/v1 \
 *     npx playwright test -c playwright.scenarios.config.ts
 *
 * or run them all with `npm run test:scenarios`. Tests whose scenario does
 * not match are skipped. The web app is not booted: these rows are API-level.
 */
export default defineConfig({
  testDir: './scenarios',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: 'list',
  use: {
    locale: 'fr-FR',
  },
  webServer: [
    {
      command: 'npm --prefix ../apps/api run start:dev',
      // Hardcoded: E2E_API_URL (used by the helpers) is a base path without
      // /health, and a 404 would never satisfy the availability wait.
      url: 'http://127.0.0.1:3200/api/v1/health',
      reuseExistingServer: false, // a reused API would carry the wrong scenario
      timeout: 120_000,
      env: {
        PORT: '3200',
        NODE_ENV: 'development',
        INTEGRATION_MODE: 'mock',
        SALES_ENABLED: 'true',
        WEB_ORIGIN: 'http://localhost:3101',
        MOCK_SCENARIO: process.env.MOCK_SCENARIO ?? '',
      },
    },
  ],
});

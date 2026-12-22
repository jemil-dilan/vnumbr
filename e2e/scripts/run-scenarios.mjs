#!/usr/bin/env node
/**
 * Runs the mock-scenario e2e rows (docs/MANUAL_TEST_PLAN.md INS-06, INS-07,
 * WAL-06, WAL-07, REN-03). Each scenario needs its own API boot because
 * MOCK_SCENARIO is a process-wide env var, so the suite runs once per
 * scenario, sequentially, against port 3200 (keep the main stack free).
 */
import { spawnSync } from 'node:child_process';

const SCENARIOS = ['out-of-stock', 'insufficient-balance', 'payment-failure', 'payment-pending', 'provisioning-failure'];
let failed = 0;

for (const scenario of SCENARIOS) {
  console.log(`\n=== scenarios: MOCK_SCENARIO=${scenario} ===`);
  const result = spawnSync('npx', ['playwright', 'test', '-c', 'playwright.scenarios.config.ts'], {
    stdio: 'inherit',
    env: { ...process.env, MOCK_SCENARIO: scenario, E2E_API_URL: 'http://localhost:3200/api/v1' },
  });
  if (result.status !== 0) {
    failed += 1;
    console.error(`scenario ${scenario} failed`);
  }
}

if (failed > 0) {
  console.error(`\n${failed}/${SCENARIOS.length} scenario runs failed`);
  process.exit(1);
}
console.log(`\nall ${SCENARIOS.length} scenario runs passed`);

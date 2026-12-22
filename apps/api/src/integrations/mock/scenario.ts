/**
 * Mock scenarios make every provider branch reachable without a key or a
 * network call. A caller can pass a scenario per operation; otherwise
 * `MOCK_SCENARIO` applies and defaults to `success`.
 */

export const MOCK_SCENARIOS = [
  'success',
  'no-code',
  'timeout',
  'out-of-stock',
  'refused',
  'rate-limited',
  'insufficient-balance',
  'provider-error',
  'payment-failure',
  'payment-pending',
  'provisioning-failure',
] as const;

export type MockScenario = (typeof MOCK_SCENARIOS)[number];

export class MockScenarioError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MockScenarioError';
  }
}

export class MockProviderError extends Error {
  constructor(message: string, readonly code: string) {
    super(message);
    this.name = 'MockProviderError';
  }
}

export function resolveScenario(
  requested: string | undefined,
  allowed: readonly MockScenario[],
  fallback: MockScenario = 'success',
): MockScenario {
  // A blank `MOCK_SCENARIO=` in .env means "unset", not an invalid scenario.
  const fromEnv = process.env.MOCK_SCENARIO?.trim();
  const candidate = (requested ?? (fromEnv || undefined) ?? fallback) as MockScenario;
  if (!allowed.includes(candidate)) {
    throw new MockScenarioError(
      `Scenario "${candidate}" is not supported here. Use one of: ${allowed.join(', ')}.`,
    );
  }
  return candidate;
}

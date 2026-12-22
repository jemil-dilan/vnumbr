import { z } from 'zod';
import { INTEGRATION_DEFINITIONS, integrationSecretVariables, paymentProviderMissing } from './integrations.js';

export class EnvValidationError extends Error {
  constructor(readonly issues: string[]) {
    super(`Invalid environment configuration:\n- ${issues.join('\n- ')}`);
    this.name = 'EnvValidationError';
  }
}

const booleanFromEnv = z.preprocess((value) => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
    if (['false', '0', 'no', 'off', ''].includes(normalized)) return false;
  }
  return value;
}, z.boolean().default(false));

const currencyList = z
  .string()
  .trim()
  .default('EUR,XAF,USD')
  .transform((value) => value.split(',').map((currency) => currency.trim().toUpperCase()).filter(Boolean))
  .refine((currencies) => currencies.length > 0, 'SUPPORTED_CURRENCIES must list at least one currency.')
  .refine(
    (currencies) => currencies.every((currency) => /^[A-Z]{3}$/.test(currency)),
    'SUPPORTED_CURRENCIES must contain ISO 4217 three-letter codes.',
  );

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  DATABASE_URL: z.string().trim().min(1, 'DATABASE_URL is required.'),
  REDIS_URL: z.string().trim().optional(),
  WEB_ORIGIN: z.string().trim().url('WEB_ORIGIN must be an absolute URL.'),
  API_PUBLIC_URL: z.string().trim().url('API_PUBLIC_URL must be an absolute URL.').optional(),
  INTEGRATION_MODE: z.enum(['mock', 'sandbox', 'live']).default('mock'),
  // Optional per-provider override: keep PVACodes on the deterministic mock
  // adapter while the real provider account is being activated (D-018),
  // without switching DIDWW/Stripe/CinetPay/Brevo to mock.
  PVACODES_MODE: z.enum(['real', 'mock']).default('real'),
  SALES_ENABLED: booleanFromEnv,
  SUPPORTED_CURRENCIES: currencyList,
  MFA_ENCRYPTION_KEY: z.string().trim().optional(),
  OTP_ENCRYPTION_KEY: z.string().trim().optional(),
  DOCUMENT_ENCRYPTION_KEY: z.string().trim().optional(),
  PROVIDER_KEYS_ENCRYPTION_KEY: z.string().trim().optional(),
  ORDER_VELOCITY_LIMIT: z.coerce.number().int().min(1).max(1000).default(10),
  ORDER_VELOCITY_WINDOW_MINUTES: z.coerce.number().int().min(1).max(1440).default(60),
  DAILY_INSTANT_CAP: z.coerce.number().int().min(1).max(10_000).default(20),
  ACTIVE_RENTAL_CAP: z.coerce.number().int().min(1).max(10_000).default(5),
  MANUAL_REVIEW_VOLUME: z.coerce.number().int().min(1).max(10_000).default(30),
});

export type Env = z.infer<typeof envSchema>;

export const ENCRYPTION_KEY_NAMES = [
  'MFA_ENCRYPTION_KEY',
  'OTP_ENCRYPTION_KEY',
  'DOCUMENT_ENCRYPTION_KEY',
  'PROVIDER_KEYS_ENCRYPTION_KEY',
] as const;

export const CORE_VARIABLE_NAMES = ['DATABASE_URL', 'WEB_ORIGIN', ...ENCRYPTION_KEY_NAMES, 'REDIS_URL'] as const;

function encryptionKeyIssue(name: string, value: string): string | null {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)) {
    return `${name} must be a Base64-encoded 32-byte key.`;
  }
  const bytes = Buffer.from(normalized, 'base64');
  return bytes.length === 32 ? null : `${name} must decode to exactly 32 bytes.`;
}

export function parseEnv(env: NodeJS.ProcessEnv = process.env): Env {
  const result = envSchema.safeParse(env);
  if (!result.success) {
    throw new EnvValidationError(
      result.error.issues.map((issue) => `${issue.path.join('.') || 'environment'}: ${issue.message}`),
    );
  }

  const issues: string[] = [];
  for (const name of ENCRYPTION_KEY_NAMES) {
    const value = result.data[name];
    if (!value) continue;
    const issue = encryptionKeyIssue(name, value);
    if (issue) issues.push(issue);
  }

  if (issues.length > 0) throw new EnvValidationError(issues);
  return result.data;
}

function isPresent(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Production-only checks. They list missing variable *names* and never values.
 * Sandbox and mock environments are allowed to start with incomplete providers
 * so implementation can proceed while credentials are being requested.
 */
export function productionConfigurationIssues(env: NodeJS.ProcessEnv, parsed: Env): string[] {
  if (parsed.NODE_ENV !== 'production') return [];
  const issues: string[] = [];

  for (const name of ENCRYPTION_KEY_NAMES) {
    if (!isPresent(env[name])) issues.push(`${name} is required in production.`);
  }

  if (parsed.SALES_ENABLED && parsed.INTEGRATION_MODE === 'mock') {
    issues.push('SALES_ENABLED cannot be true while INTEGRATION_MODE is mock in production.');
  }

  if (parsed.INTEGRATION_MODE === 'live' && !isPresent(env.API_PUBLIC_URL)) {
    issues.push('API_PUBLIC_URL is required in live mode for provider notifications.');
  }

  if (parsed.INTEGRATION_MODE === 'live') {
    for (const definition of INTEGRATION_DEFINITIONS.filter((item) => item.requiredForLive)) {
      // Secret variables may be provisioned at runtime from the admin
      // integrations screen (D-017) — only non-secret configuration gates boot.
      const secretVariables = new Set(integrationSecretVariables(definition.name));
      const missing = definition.required(env).filter((name) => !isPresent(env[name]) && !secretVariables.has(name));
      if (missing.length > 0) {
        issues.push(`Live mode requires ${missing.join(', ')} for ${definition.label}.`);
      }
    }
    const paymentMissing = paymentProviderMissing(env);
    if (paymentMissing.length > 0) {
      issues.push(`Live mode requires a complete payment provider: ${paymentMissing.join(', ')}.`);
    }
  }

  return issues;
}

export function validateEnvironment(env: NodeJS.ProcessEnv = process.env): Env {
  const parsed = parseEnv(env);
  const issues = productionConfigurationIssues(env, parsed);
  if (issues.length > 0) throw new EnvValidationError(issues);
  return parsed;
}

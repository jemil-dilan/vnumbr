import assert from 'node:assert/strict';
import test from 'node:test';
import {
  EnvValidationError,
  parseEnv,
  productionConfigurationIssues,
  validateEnvironment,
} from '../src/config/env.validation.js';
import {
  integrationStatuses,
  paymentProviderMissing,
} from '../src/config/integrations.js';

const BASE_ENV = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/vnumber',
  WEB_ORIGIN: 'http://localhost:3001',
};

const KEY = Buffer.alloc(32, 7).toString('base64');

const COMPLETE_LIVE_ENV = {
  ...BASE_ENV,
  NODE_ENV: 'production',
  INTEGRATION_MODE: 'live',
  API_PUBLIC_URL: 'https://api.example.test',
  SALES_ENABLED: 'true',
  MFA_ENCRYPTION_KEY: KEY,
  OTP_ENCRYPTION_KEY: KEY,
  DOCUMENT_ENCRYPTION_KEY: KEY,
  PROVIDER_KEYS_ENCRYPTION_KEY: KEY,
  PVACODES_API_KEY: 'pvacodes-value',
  PVACODES_BASE_URL: 'https://beta.pvacodes.com/app/api.php',
  DIDWW_API_KEY: 'didww-value',
  DIDWW_API_BASE_URL: 'https://sandbox-api.didww.com/v3',
  DIDWW_AUTH_URL: 'https://auth-sandbox.didww.com/token',
  BREVO_API_KEY: 'brevo-value',
  EMAIL_FROM: 'no-reply@example.test',
  STORAGE_DRIVER: 's3',
  STORAGE_BUCKET: 'vnumber-documents',
  STORAGE_ACCESS_KEY_ID: 'storage-key',
  STORAGE_SECRET_ACCESS_KEY: 'storage-secret',
  CINETPAY_API_KEY: 'cinetpay-value',
  CINETPAY_API_PASSWORD: 'cinetpay-password',
};

test('mock mode starts without any provider credential', () => {
  const parsed = parseEnv({ ...BASE_ENV });
  assert.equal(parsed.NODE_ENV, 'development');
  assert.equal(parsed.INTEGRATION_MODE, 'mock');
  assert.equal(parsed.PVACODES_MODE, 'real');
  assert.equal(parsed.SALES_ENABLED, false);
  assert.deepEqual(parsed.SUPPORTED_CURRENCIES, ['EUR', 'XAF', 'USD']);
  assert.deepEqual(productionConfigurationIssues({ ...BASE_ENV }, parsed), []);

  const statuses = integrationStatuses({ ...BASE_ENV }, parsed.INTEGRATION_MODE);
  const pvacodes = statuses.find((status) => status.name === 'pvacodes');
  assert.ok(pvacodes);
  assert.equal(pvacodes.configured, false);
  assert.deepEqual(pvacodes.missing, ['PVACODES_API_KEY', 'PVACODES_BASE_URL']);
  assert.equal(statuses.every((status) => status.mode === 'mock'), true);
});

test('invalid modes and non-absolute origins are rejected with names only', () => {
  assert.throws(
    () => parseEnv({ ...BASE_ENV, INTEGRATION_MODE: 'production' }),
    (error: unknown) => error instanceof EnvValidationError
      && error.issues.some((issue) => issue.includes('INTEGRATION_MODE')),
  );
  assert.throws(
    () => parseEnv({ ...BASE_ENV, WEB_ORIGIN: 'not-a-url' }),
    (error: unknown) => error instanceof EnvValidationError
      && error.issues.some((issue) => issue.includes('WEB_ORIGIN')),
  );
  assert.throws(
    () => parseEnv({ ...BASE_ENV, SUPPORTED_CURRENCIES: 'EURO' }),
    (error: unknown) => error instanceof EnvValidationError
      && error.issues.some((issue) => issue.includes('SUPPORTED_CURRENCIES')),
  );
});

test('encryption keys must decode to exactly 32 bytes when present', () => {
  assert.throws(
    () => parseEnv({ ...BASE_ENV, MFA_ENCRYPTION_KEY: Buffer.alloc(16, 1).toString('base64') }),
    (error: unknown) => error instanceof EnvValidationError
      && error.issues.some((issue) => issue.includes('32 bytes')),
  );
  assert.doesNotThrow(() => parseEnv({ ...BASE_ENV, MFA_ENCRYPTION_KEY: KEY }));
});

test('production refuses missing encryption keys and non-secret live variables', () => {
  const env = {
    ...BASE_ENV,
    NODE_ENV: 'production',
    INTEGRATION_MODE: 'live',
    SALES_ENABLED: 'true',
  };
  assert.throws(
    () => validateEnvironment(env),
    (error: unknown) => {
      assert.ok(error instanceof EnvValidationError);
      const text = error.issues.join('\n');
      // Encryption keys, including the D-017 master key, are required at boot.
      for (const name of ['MFA_ENCRYPTION_KEY', 'OTP_ENCRYPTION_KEY', 'DOCUMENT_ENCRYPTION_KEY', 'PROVIDER_KEYS_ENCRYPTION_KEY']) {
        assert.ok(text.includes(name), `Expected ${name} in ${text}`);
      }
      // Secret provider variables may be provisioned from the admin screen
      // (D-017); non-secret configuration still gates the boot.
      for (const name of ['PVACODES_BASE_URL', 'DIDWW_API_BASE_URL', 'DIDWW_AUTH_URL', 'EMAIL_FROM', 'STORAGE_BUCKET']) {
        assert.ok(text.includes(name), `Expected ${name} in ${text}`);
      }
      assert.ok(text.includes('payment provider'));
      return true;
    },
  );
});

test('production live configuration passes when every required name is present', () => {
  assert.doesNotThrow(() => validateEnvironment({ ...COMPLETE_LIVE_ENV }));
});

test('production rejects mock sales and requires a complete payment provider for live', () => {
  const mockSales = {
    ...COMPLETE_LIVE_ENV,
    INTEGRATION_MODE: 'mock',
  };
  assert.throws(
    () => validateEnvironment(mockSales),
    (error: unknown) => error instanceof EnvValidationError
      && error.issues.some((issue) => issue.includes('cannot be true while INTEGRATION_MODE is mock')),
  );

  const noPayment = {
    ...COMPLETE_LIVE_ENV,
    CINETPAY_API_KEY: '',
    CINETPAY_API_PASSWORD: '',
    PROVIDER_KEYS_ENCRYPTION_KEY: '',
  };
  assert.throws(
    () => validateEnvironment(noPayment),
    (error: unknown) => error instanceof EnvValidationError
      && error.issues.some((issue) => issue.includes('payment provider')),
  );

  // With the master key configured, stored credentials (D-017) are a valid
  // source for payment secrets, so Stripe-only readiness no longer needs the
  // CinetPay variables.
  const stripeOnly = { ...noPayment, PROVIDER_KEYS_ENCRYPTION_KEY: KEY, STRIPE_SECRET_KEY: 'stripe-value', STRIPE_WEBHOOK_SECRET: 'whsec' };
  assert.deepEqual(paymentProviderMissing(stripeOnly), []);
  assert.doesNotThrow(() => validateEnvironment(stripeOnly));
});

test('storage requirements follow the selected driver', () => {
  const local = integrationStatuses({ ...BASE_ENV, STORAGE_DRIVER: 'local' }, 'mock')
    .find((status) => status.name === 'storage');
  assert.ok(local);
  assert.deepEqual(local.missing, ['STORAGE_LOCAL_PATH']);

  const s3 = integrationStatuses({ ...BASE_ENV, STORAGE_DRIVER: 's3' }, 'mock')
    .find((status) => status.name === 'storage');
  assert.ok(s3);
  assert.deepEqual(s3.missing, ['STORAGE_BUCKET', 'STORAGE_ACCESS_KEY_ID', 'STORAGE_SECRET_ACCESS_KEY']);
});

test('status payloads expose variable names but never values', () => {
  const env = {
    ...BASE_ENV,
    PVACODES_API_KEY: 'pvacodes-super-secret',
    PVACODES_BASE_URL: 'https://beta.pvacodes.com/app/api.php',
    DIDWW_API_KEY: 'didww-super-secret',
  };
  const payload = JSON.stringify(integrationStatuses(env, 'sandbox'));
  assert.ok(payload.includes('DIDWW_API_BASE_URL'));
  assert.equal(payload.includes('pvacodes-super-secret'), false);
  assert.equal(payload.includes('didww-super-secret'), false);
});

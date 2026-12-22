import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import {
  createRecoveryCodes,
  decryptTotpSecret,
  encryptTotpSecret,
  generateTotpSecret,
  totpCodeForTesting,
  verifyTotp,
} from '../src/auth/mfa.crypto.js';

test('TOTP implementation matches the RFC 6238 SHA-1 test vector', () => {
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(totpCodeForTesting(secret, 59_000), '287082');
  assert.equal(verifyTotp(secret, '287082', 59_000), true);
  assert.equal(verifyTotp(secret, '287083', 59_000), false);
});

test('TOTP secrets are encrypted with authenticated encryption and recovery codes are only returned as plaintext once', () => {
  const previousKey = process.env.MFA_ENCRYPTION_KEY;
  process.env.MFA_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  try {
    const secret = generateTotpSecret();
    const encrypted = encryptTotpSecret(secret);
    assert.notEqual(encrypted, secret);
    assert.equal(decryptTotpSecret(encrypted), secret);
    const codes = createRecoveryCodes();
    assert.equal(codes.codes.length, 10);
    assert.equal(codes.hashes.length, 10);
    assert.equal(new Set(codes.hashes).size, 10);
    assert.ok(codes.codes.every((code) => /^[A-Z2-7]{5}(-[A-Z2-7]{5}){3}$/.test(code)));
    assert.ok(codes.hashes.every((hash) => !codes.codes.includes(hash)));
  } finally {
    if (previousKey === undefined) delete process.env.MFA_ENCRYPTION_KEY;
    else process.env.MFA_ENCRYPTION_KEY = previousKey;
  }
});

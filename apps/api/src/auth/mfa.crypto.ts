import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';
import { hashToken } from './auth.crypto.js';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const TOTP_PERIOD_SECONDS = 30;

export function generateTotpSecret(): string {
  return encodeBase32(randomBytes(20));
}

export function encryptTotpSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, ciphertext].map((part) => part.toString('base64url')).join('.');
}

export function assertMfaEncryptionKeyConfigured(): void {
  encryptionKey();
}

export function decryptTotpSecret(encrypted: string): string {
  const [ivPart, tagPart, ciphertextPart, extra] = encrypted.split('.');
  if (!ivPart || !tagPart || !ciphertextPart || extra !== undefined) {
    throw new ServiceUnavailableException('La configuration MFA stockée est invalide.');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivPart, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertextPart, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new ServiceUnavailableException('Impossible de déchiffrer le secret MFA.');
  }
}

export function verifyTotp(secret: string, code: string, timestamp = Date.now()): boolean {
  return matchingTotpStep(secret, code, timestamp) !== null;
}

export function matchingTotpStep(secret: string, code: string, timestamp = Date.now()): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const supplied = Buffer.from(code, 'ascii');
  const currentStep = Math.floor(timestamp / 1000 / TOTP_PERIOD_SECONDS);
  for (const offset of [-1, 0, 1]) {
    const step = currentStep + offset;
    const expected = Buffer.from(totpCode(secret, step), 'ascii');
    if (timingSafeEqual(supplied, expected)) return step;
  }
  return null;
}

export function createRecoveryCodes(): { codes: string[]; hashes: string[] } {
  const codes = Array.from({ length: 10 }, () => {
    const token = encodeBase32(randomBytes(13)).slice(0, 20);
    return `${token.slice(0, 5)}-${token.slice(5, 10)}-${token.slice(10, 15)}-${token.slice(15, 20)}`;
  });
  return { codes, hashes: codes.map(hashRecoveryCode) };
}

export function hashRecoveryCode(code: string): string {
  return hashToken(code.replace(/-/g, '').toUpperCase());
}

export function totpCodeForTesting(secret: string, timestamp = Date.now()): string {
  const step = Math.floor(timestamp / 1000 / TOTP_PERIOD_SECONDS);
  return totpCode(secret, step);
}

function totpCode(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', decodeBase32(secret)).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

function encryptionKey(): Buffer {
  const encoded = process.env.MFA_ENCRYPTION_KEY;
  if (!encoded) throw new ServiceUnavailableException('MFA_ENCRYPTION_KEY doit être configurée.');
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32) throw new ServiceUnavailableException('MFA_ENCRYPTION_KEY doit représenter 32 octets en Base64.');
  return key;
}

function encodeBase32(value: Buffer): string {
  let bits = 0;
  let buffer = 0;
  let output = '';
  for (const byte of value) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(buffer << (5 - bits)) & 31];
  return output;
}

function decodeBase32(value: string): Buffer {
  let bits = 0;
  let buffer = 0;
  const output: number[] = [];
  for (const char of value.toUpperCase().replace(/=+$/, '')) {
    const digit = BASE32_ALPHABET.indexOf(char);
    if (digit < 0) throw new ServiceUnavailableException('Le secret TOTP stocké est invalide.');
    buffer = (buffer << 5) | digit;
    bits += 5;
    if (bits >= 8) {
      output.push((buffer >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

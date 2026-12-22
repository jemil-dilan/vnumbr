import { createHash, randomBytes, timingSafeEqual, pbkdf2 as pbkdf2Callback } from 'node:crypto';
import { promisify } from 'node:util';

const pbkdf2 = promisify(pbkdf2Callback);
const PASSWORD_ITERATIONS = 600_000;
const PASSWORD_BYTES = 32;
const DUMMY_PASSWORD_HASH = 'pbkdf2-sha256$600000$MDAwMDAwMDAwMDAwMDAwMA$' + 'A'.repeat(43);

export function createOpaqueToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await pbkdf2(password, salt, PASSWORD_ITERATIONS, PASSWORD_BYTES, 'sha256');
  return `pbkdf2-sha256$${PASSWORD_ITERATIONS}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

export async function verifyPassword(password: string, encoded: string | null | undefined): Promise<boolean> {
  const parts = (encoded ?? DUMMY_PASSWORD_HASH).split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2-sha256') return false;

  const iterations = Number(parts[1]);
  const salt = Buffer.from(parts[2], 'base64url');
  const expected = Buffer.from(parts[3], 'base64url');
  if (!Number.isSafeInteger(iterations) || iterations < PASSWORD_ITERATIONS || iterations > 2_000_000 || salt.length < 16 || expected.length !== PASSWORD_BYTES) return false;

  const actual = await pbkdf2(password, salt, iterations, PASSWORD_BYTES, 'sha256');
  return timingSafeEqual(actual, expected);
}

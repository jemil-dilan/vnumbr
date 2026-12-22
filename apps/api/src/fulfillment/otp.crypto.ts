import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';

/**
 * AES-256-GCM envelope for received one-time codes. `OTP_ENCRYPTION_KEY` must be
 * 32 random bytes encoded in Base64. The envelope is `iv.tag.ciphertext`, all
 * base64url, so it is safe to store in `InstantOrder.codeCiphertext`.
 *
 * Capture (M5-02) and owner-only retrieval (M5-03) share this single envelope
 * owner; the plaintext never leaves this module except to the authenticated
 * owner of the order.
 */
export function encryptOtpCode(code: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', otpEncryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, ciphertext].map((part) => part.toString('base64url')).join('.');
}

export function decryptOtpCode(envelope: string): string {
  const [ivPart, tagPart, ciphertextPart, extra] = envelope.split('.');
  if (!ivPart || !tagPart || !ciphertextPart || extra !== undefined) {
    throw new ServiceUnavailableException('Le code reçu est illisible.');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', otpEncryptionKey(), Buffer.from(ivPart, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertextPart, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new ServiceUnavailableException('Impossible de déchiffrer le code reçu.');
  }
}

export function assertOtpEncryptionKeyConfigured(): void {
  otpEncryptionKey();
}

function otpEncryptionKey(): Buffer {
  const encoded = process.env.OTP_ENCRYPTION_KEY;
  if (!encoded) throw new ServiceUnavailableException('OTP_ENCRYPTION_KEY doit être configurée.');
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32) {
    throw new ServiceUnavailableException('OTP_ENCRYPTION_KEY doit représenter 32 octets en Base64.');
  }
  return key;
}

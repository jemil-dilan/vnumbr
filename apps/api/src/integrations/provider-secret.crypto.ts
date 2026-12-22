import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';

/**
 * D-017 — provider secrets entered by admins are encrypted at rest with
 * AES-256-GCM under PROVIDER_KEYS_ENCRYPTION_KEY (32 bytes, base64). Same
 * encoding as the MFA secret: iv.tag.ciphertext in base64url parts. The
 * master key lives only in the server environment; the plaintext never
 * leaves the process and is never rendered back to any client.
 */

export function encryptProviderSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', masterKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv, tag, ciphertext].map((part) => part.toString('base64url')).join('.');
}

export function decryptProviderSecret(encrypted: string): string {
  const [ivPart, tagPart, ciphertextPart, extra] = encrypted.split('.');
  if (!ivPart || !tagPart || !ciphertextPart || extra !== undefined) {
    throw new ServiceUnavailableException('Le secret fournisseur stocké est invalide.');
  }
  try {
    const decipher = createDecipheriv('aes-256-gcm', masterKey(), Buffer.from(ivPart, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagPart, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertextPart, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new ServiceUnavailableException('Impossible de déchiffrer le secret fournisseur stocké.');
  }
}

export function assertProviderKeysEncryptionKeyConfigured(): void {
  masterKey();
}

function masterKey(): Buffer {
  const encoded = process.env.PROVIDER_KEYS_ENCRYPTION_KEY;
  if (!encoded) {
    throw new ServiceUnavailableException('PROVIDER_KEYS_ENCRYPTION_KEY doit être configurée.');
  }
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32) {
    throw new ServiceUnavailableException('PROVIDER_KEYS_ENCRYPTION_KEY doit représenter 32 octets en Base64.');
  }
  return key;
}

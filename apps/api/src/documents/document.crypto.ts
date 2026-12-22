import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { ServiceUnavailableException } from '@nestjs/common';

/**
 * AES-256-GCM envelope for customer documents at rest. The envelope is binary:
 * `iv (12 bytes) || auth tag (16 bytes) || ciphertext`. The key comes from
 * `DOCUMENT_ENCRYPTION_KEY` (32 random bytes encoded in Base64) and never
 * leaves the server. Plaintext bytes exist only in memory between the multipart
 * parser and the storage adapter, and between the storage adapter and the
 * authorized response stream.
 */
export const DOCUMENT_ENCRYPTION_VERSION = 1;

const IV_LENGTH = 12;
const TAG_LENGTH = 16;

export function encryptDocument(plaintext: Uint8Array): Buffer {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', documentEncryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
}

export function decryptDocument(envelope: Uint8Array): Buffer {
  if (envelope.length <= IV_LENGTH + TAG_LENGTH) {
    throw new ServiceUnavailableException('Le document stocké est illisible.');
  }
  try {
    const iv = envelope.subarray(0, IV_LENGTH);
    const tag = envelope.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH);
    const ciphertext = envelope.subarray(IV_LENGTH + TAG_LENGTH);
    const decipher = createDecipheriv('aes-256-gcm', documentEncryptionKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new ServiceUnavailableException('Impossible de déchiffrer le document stocké.');
  }
}

export function assertDocumentEncryptionKeyConfigured(): void {
  documentEncryptionKey();
}

function documentEncryptionKey(): Buffer {
  const encoded = process.env.DOCUMENT_ENCRYPTION_KEY;
  if (!encoded) throw new ServiceUnavailableException('DOCUMENT_ENCRYPTION_KEY doit être configurée.');
  const key = Buffer.from(encoded, 'base64');
  if (key.length !== 32) {
    throw new ServiceUnavailableException('DOCUMENT_ENCRYPTION_KEY doit représenter 32 octets en Base64.');
  }
  return key;
}

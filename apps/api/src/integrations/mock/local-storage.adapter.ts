import { createHash } from 'node:crypto';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import type { StoragePort, StoragePutInput, StoredObject } from '../ports/storage.port.js';
import { MockProviderError } from './scenario.js';

const KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,511}$/;

/**
 * Filesystem-backed storage for local and mock development. Keys are validated
 * and resolved under a single root so a crafted key cannot escape the directory.
 */
export class LocalStorageAdapter implements StoragePort {
  readonly name = 'local-storage';
  private readonly root: string;

  constructor(root: string = join(tmpdir(), 'vnumber-mock-storage')) {
    this.root = resolve(root);
  }

  async put(input: StoragePutInput): Promise<StoredObject> {
    const key = this.validateKey(input.key);
    const target = this.target(key);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, input.body);
    return {
      provider: this.name,
      key,
      size: input.body.byteLength,
      checksum: createHash('sha256').update(input.body).digest('hex'),
      contentType: input.contentType ?? null,
    };
  }

  async get(key: string): Promise<Uint8Array> {
    const target = this.target(this.validateKey(key));
    return new Uint8Array(await readFile(target));
  }

  async exists(key: string): Promise<boolean> {
    try {
      await stat(this.target(this.validateKey(key)));
      return true;
    } catch {
      return false;
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await unlink(this.target(this.validateKey(key)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  async signedUrl(key: string, expiresInSeconds = 300): Promise<string> {
    const safeKey = this.validateKey(key);
    const expiresAt = Math.floor(Date.now() / 1000) + Math.max(30, Math.min(expiresInSeconds, 3600));
    return `mock-storage://${encodeURIComponent(safeKey)}?expires=${expiresAt}`;
  }

  private validateKey(key: string): string {
    if (!KEY_PATTERN.test(key) || key.split('/').includes('..') || key.includes('\\')) {
      throw new MockProviderError('Clé de stockage invalide.', 'INVALID_STORAGE_KEY');
    }
    return key;
  }

  private target(key: string): string {
    const target = resolve(this.root, key);
    if (target !== this.root && !target.startsWith(`${this.root}${sep}`)) {
      throw new MockProviderError('Clé de stockage hors du répertoire autorisé.', 'INVALID_STORAGE_KEY');
    }
    return target;
  }
}

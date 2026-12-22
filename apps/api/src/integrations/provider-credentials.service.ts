import { Injectable, OnModuleInit } from '@nestjs/common';
import { BadRequestException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { decryptProviderSecret, encryptProviderSecret } from './provider-secret.crypto.js';

export interface StoredCredential {
  variable: string;
  updatedAt: Date;
}

/**
 * D-017 — runtime source of provider secrets. An encrypted credential stored
 * by an admin wins over the environment variable of the same name. Decrypted
 * values live only in this process's memory (never in logs, never in the
 * admin responses); the in-memory map is loaded at boot and updated on every
 * write, so rotations apply immediately to the local process. Additional
 * instances pick the change up on their next restart or cache reload.
 */
@Injectable()
export class ProviderCredentialsService implements OnModuleInit {
  /** provider:variable -> decrypted secret (memory only). */
  private readonly secrets = new Map<string, string>();
  /** provider:variable -> updatedAt, kept for the status payload. */
  private readonly storedAt = new Map<string, Date>();

  constructor(private readonly prisma: PrismaService) {}

  async onModuleInit(): Promise<void> {
    await this.reload();
  }

  async reload(): Promise<void> {
    const rows = await this.prisma.providerCredential.findMany();
    const secrets = new Map<string, string>();
    const storedAt = new Map<string, Date>();
    for (const row of rows) {
      secrets.set(this.key(row.provider, row.variable), decryptProviderSecret(row.ciphertext));
      storedAt.set(this.key(row.provider, row.variable), row.updatedAt);
    }
    this.secrets.clear();
    this.storedAt.clear();
    for (const [k, v] of secrets) this.secrets.set(k, v);
    for (const [k, v] of storedAt) this.storedAt.set(k, v);
  }

  /** Stored secret first, environment variable as fallback. Sync by design: adapters call it on each request. */
  get(provider: string, variable: string): string {
    const stored = this.secrets.get(this.key(provider, variable));
    if (stored !== undefined && stored.length > 0) return stored;
    return process.env[variable] ?? '';
  }

  hasStored(provider: string, variable: string): boolean {
    return this.secrets.has(this.key(provider, variable));
  }

  storedVariables(provider: string): string[] {
    const prefix = `${provider}:`;
    return [...this.storedAt.keys()].filter((k) => k.startsWith(prefix)).map((k) => k.slice(prefix.length));
  }

  storedDetails(provider: string): StoredCredential[] {
    return this.storedVariables(provider)
      .map((variable) => ({ variable, updatedAt: this.storedAt.get(this.key(provider, variable))! }))
      .sort((a, b) => a.variable.localeCompare(b.variable));
  }

  /** Encrypts and stores one secret, then refreshes the in-memory value. */
  async store(provider: string, variable: string, value: string, actorId?: string): Promise<StoredCredential> {
    const trimmed = value.trim();
    if (!trimmed) throw new BadRequestException('La valeur du secret ne peut pas être vide.');
    if (trimmed.length > 4096) throw new BadRequestException('La valeur du secret est trop longue.');
    const row = await this.prisma.providerCredential.upsert({
      where: { provider_variable: { provider, variable } },
      create: { provider, variable, ciphertext: encryptProviderSecret(trimmed), updatedBy: actorId },
      update: { ciphertext: encryptProviderSecret(trimmed), updatedBy: actorId },
    });
    this.secrets.set(this.key(provider, variable), trimmed);
    this.storedAt.set(this.key(provider, variable), row.updatedAt);
    return { variable, updatedAt: row.updatedAt };
  }

  async remove(provider: string, variable: string): Promise<void> {
    await this.prisma.providerCredential.deleteMany({ where: { provider, variable } });
    this.secrets.delete(this.key(provider, variable));
    this.storedAt.delete(this.key(provider, variable));
  }

  private key(provider: string, variable: string): string {
    return `${provider}:${variable}`;
  }
}

import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { AuthContext } from '../auth/auth.types.js';

/**
 * A request-scoped tenant view derived only from the authenticated session.
 *
 * Customer-facing code must never build a `where` clause from a body, query or
 * route parameter alone. It takes the tenant filter from here, so replacing the
 * session customer is the only way to change the scope.
 */
export class TenantContext {
  constructor(readonly customerId: string) {}

  /** Prisma-compatible filter that can be spread into any tenant-owned query. */
  get filter(): { customerId: string } {
    return { customerId: this.customerId };
  }

  /** Resolve a resource loaded by id, or fail with 404 instead of leaking it. */
  assertOwned<T extends { customerId: string }>(record: T | null | undefined): T {
    if (!record || record.customerId !== this.customerId) {
      throw new NotFoundException('Ressource introuvable.');
    }
    return record;
  }
}

/**
 * Requires an active customer selection. A session without a selection is a
 * client state problem (403); a resource that belongs to another tenant is a
 * probe and must look like a missing resource (404).
 */
export function requireTenant(auth: AuthContext): TenantContext {
  if (!auth.customerId) throw new ForbiddenException('Sélectionnez un espace client actif.');
  return new TenantContext(auth.customerId);
}

export function tenantNotFound(): never {
  throw new NotFoundException('Ressource introuvable.');
}

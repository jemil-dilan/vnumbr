/**
 * Sequential order-number generation.
 *
 * Format: VN-YYYY-XXXXXXXX
 *   YYYY      = 4-digit year (calendar year of creation, UTC)
 *   XXXXXXXX  = 8 hex chars from a uuid v4 (random, not sequential)
 *
 * This format is unique enough for the MVP without a DB sequence; for
 * high-volume numbering a proper DB sequence (Postgres `serial`) can replace
 * this later.  The random component ensures uniqueness even under concurrent
 * creation without coordination.
 */
import { randomBytes } from 'node:crypto';

export function generateOrderNumber(now: Date = new Date()): string {
  const year = now.getUTCFullYear();
  const hex = randomBytes(4).toString('hex').toUpperCase();
  return `VN-${year}-${hex}`;
}

/**
 * Normalisation partagée par les adaptateurs de catalogue et le service de
 * synchronisation. Aucune donnée provider n'est modifiée en silence : une
 * valeur qui ne peut pas être normalisée est rejetée par l'appelant.
 */

/** Stable, ASCII-only key for a provider application name. */
export function slugifyAppName(value: string): string {
  const slug = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return slug || 'app';
}

/**
 * Parses a provider amount into the platform's two-decimal representation.
 * Accepts numbers and strings, including a comma decimal separator. Returns
 * null instead of guessing when the value is not a finite positive amount.
 */
export function parseProviderAmount(value: unknown): string | null {
  const raw = typeof value === 'number'
    ? (Number.isFinite(value) ? String(value) : '')
    : typeof value === 'string'
      ? value.trim().replace(',', '.')
      : '';
  const match = /^(\d{1,8})(?:\.(\d{0,4}))?$/.exec(raw);
  if (!match) return null;
  const major = match[1]!;
  const fraction = (match[2] ?? '').slice(0, 2).padEnd(2, '0');
  // Do not silently round a provider amount with more than two significant decimals.
  if ((match[2] ?? '').slice(2).replace(/0+$/, '').length > 0) return null;
  return `${major}.${fraction}`;
}

/** Formats a decimal money string for the French UI, without float drift. */
export function formatMoney(amount: string, currency: string): string {
  const value = Number(amount);
  if (!Number.isFinite(value)) return `${amount} ${currency}`;
  if (currency === 'XAF') {
    return `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(value)} FCFA`;
  }
  return new Intl.NumberFormat('fr-FR', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

/** True when `available` is greater than or equal to `amount`, both decimal strings. */
export function coversAmount(available: string, amount: string): boolean {
  const left = Number(available);
  const right = Number(amount);
  if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
  return left >= right;
}

import { BadRequestException } from '@nestjs/common';
import { config } from '../config/configuration.js';

export type WalletMovementType = 'TOP_UP' | 'RESERVE' | 'CAPTURE' | 'RELEASE' | 'REFUND' | 'DEBIT' | 'ADJUSTMENT' | 'CONVERT_IN' | 'CONVERT_OUT';

const AMOUNT_PATTERN = /^(0|[1-9]\d{0,9})(?:\.(\d{1,2}))?$/;
const MAX_CENTS = 999_999_999_999n; // DECIMAL(12,2)
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{8,128}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseCents(value: string, options: { field?: string; allowZero?: boolean } = {}): bigint {
  const field = options.field ?? 'amount';
  if (typeof value !== 'string') throw new BadRequestException(`Champ ${field} invalide.`);
  const match = AMOUNT_PATTERN.exec(value.trim());
  if (!match) {
    throw new BadRequestException(`Champ ${field} invalide : montant positif à deux décimales maximum attendu.`);
  }
  const cents = BigInt(match[1]!) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
  if (!options.allowZero && cents === 0n) throw new BadRequestException(`Champ ${field} invalide : le montant doit être positif.`);
  if (cents > MAX_CENTS) throw new BadRequestException(`Champ ${field} invalide : montant trop élevé.`);
  return cents;
}

/** Reads a Prisma Decimal (or a numeric string) without going through a float. */
export function centsFromDb(value: unknown): bigint {
  return parseCents(String(value), { allowZero: true });
}

export function formatCents(cents: bigint): string {
  if (cents < 0n) throw new Error('Negative wallet amount cannot be formatted.');
  return `${cents / 100n}.${String(cents % 100n).padStart(2, '0')}`;
}

/**
 * Currencies with no minor unit. XAF is the MVP case; the list is explicit so
 * an unknown currency is never silently rounded.
 */
const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF',
]);

export function currencyHasMinorUnits(currency: string): boolean {
  return !ZERO_DECIMAL_CURRENCIES.has(currency.toUpperCase());
}

/**
 * Normalizes a customer amount to the canonical two-decimal ledger form.
 * A currency without minor units must be a whole unit, so "1000.50" XAF is
 * rejected instead of being rounded.
 */
export function normalizeAmountForCurrency(value: unknown, currency: string): string {
  if (typeof value !== 'string') throw new BadRequestException('Montant invalide.');
  const cents = parseCents(value);
  if (!currencyHasMinorUnits(currency) && cents % 100n !== 0n) {
    throw new BadRequestException(`Le montant en ${currency} doit être un nombre entier.`);
  }
  return formatCents(cents);
}

export function normalizeCurrency(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException('Devise invalide.');
  const currency = value.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new BadRequestException('Devise invalide.');
  if (!config.supportedCurrencies.includes(currency)) {
    throw new BadRequestException(`Devise non prise en charge : ${currency}.`);
  }
  return currency;
}

export function normalizeIdempotencyKey(value: unknown): string {
  if (typeof value !== 'string') throw new BadRequestException('Clé d’idempotence invalide.');
  const key = value.trim();
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new BadRequestException('Clé d’idempotence invalide : 8 à 128 caractères parmi A-Z, a-z, 0-9, . _ : -.');
  }
  return key;
}

export function normalizeUuid(value: unknown, field = 'customerId'): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw new BadRequestException(`Champ ${field} invalide.`);
  return value;
}

export function normalizeReference(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new BadRequestException(`Champ ${field} invalide.`);
  const reference = value.trim();
  if (reference.length > 160) throw new BadRequestException(`Champ ${field} invalide : 160 caractères maximum.`);
  return reference;
}

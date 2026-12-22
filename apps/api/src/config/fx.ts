import { BadRequestException } from '@nestjs/common';
import { config } from './configuration.js';

/**
 * Platform FX rates for customer-initiated wallet conversion. One rate per
 * currency, expressed as currency units per 1 EUR (the base). Rates are
 * platform-defined until a rate provider is introduced; the applied rate is
 * recorded on every conversion so the arithmetic stays auditable.
 */

const RATE_SCALE = 1_000_000n;

const DEFAULT_RATES: Record<string, string> = {
  EUR: '1',
  USD: '1.08',
  XAF: '655.957',
};

export interface FxTable {
  base: 'EUR';
  /** Currency -> rate per 1 EUR, e.g. USD -> "1.08". */
  rates: Record<string, string>;
}

/** Parses `FX_RATES` ("USD=1.08,XAF=655.957") on top of the defaults. */
export function fxTable(): FxTable {
  const rates: Record<string, string> = { ...DEFAULT_RATES };
  const raw = process.env.FX_RATES?.trim();
  if (raw) {
    for (const pair of raw.split(',')) {
      const [code, value] = pair.split('=').map((part) => part?.trim());
      if (!code || !value || !/^[A-Z]{3}$/.test(code) || !/^\d+(\.\d+)?$/.test(value) || Number(value) <= 0) {
        throw new Error(`FX_RATES entry "${pair}" is invalid. Expected CODE=positive-rate pairs separated by commas.`);
      }
      rates[code] = value;
    }
  }
  // Only supported currencies are convertible.
  const supported: Record<string, string> = {};
  for (const currency of config.supportedCurrencies) {
    if (rates[currency]) supported[currency] = rates[currency]!;
  }
  return { base: 'EUR', rates: supported };
}

/** Rate scaled by 1e6 so the conversion math stays in exact bigint arithmetic. */
function scaledRate(rate: string): bigint {
  if (!/^\d+(\.\d+)?$/.test(rate)) throw new BadRequestException('Taux de conversion invalide.');
  const [whole, fraction = ''] = rate.split('.');
  const fraction6 = fraction.slice(0, 6).padEnd(6, '0');
  if (fraction.length > 6) throw new BadRequestException('Taux de conversion invalide.');
  return BigInt(whole!) * RATE_SCALE + BigInt(fraction6);
}

/**
 * Converts cents between two currencies through the EUR base, always rounding
 * the result down: the platform never creates value by rounding.
 */
export function convertCents(centsIn: bigint, fromRate: string, toRate: string): { centsOut: bigint; rate: string } {
  if (centsIn <= 0n) throw new BadRequestException('Le montant doit être positif.');
  const from = scaledRate(fromRate);
  const to = scaledRate(toRate);
  const centsOut = (centsIn * to) / from;
  if (centsOut <= 0n) {
    throw new BadRequestException('Montant trop faible pour être converti dans la devise cible.');
  }
  // Rate applied = toRate / fromRate, shown with 6 decimals.
  const appliedScaled = (to * RATE_SCALE) / from;
  const rate = `${appliedScaled / RATE_SCALE}.${String(appliedScaled % RATE_SCALE).padStart(6, '0')}`;
  return { centsOut, rate };
}

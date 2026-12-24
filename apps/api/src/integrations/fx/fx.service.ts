import { BadRequestException, Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';

/**
 * FX rate service for D-019: single wallet with EUR base currency.
 *
 * Rates are expressed as currency units per 1 EUR and fetched from
 * exchangerate-api's live feed. The free open endpoint is used by default;
 * setting `EXCHANGE_RATE_API_KEY` switches to the keyed v6 endpoint.
 *
 * The provider is authoritative: there is no static fallback. When no live
 * rate is available for a pair, conversion fails closed instead of inventing
 * an amount.
 */

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const RATE_SCALE = 100_000_000n; // 8 decimal places, exact bigint arithmetic
const DISPLAY_RATE_SCALE = 1_000_000n; // 6 decimal places in ledger snapshots
const FREE_RATES_URL = 'https://open.er-api.com/v6/latest/EUR';
const DEFAULT_SUPPORTED_CURRENCIES = ['EUR', 'USD', 'XAF'];

interface CachedRates {
  /** Scaled exact rates, currency units per 1 EUR. */
  exact: ReadonlyMap<string, bigint>;
  /** Numeric rates for display consumers such as the wallet preview. */
  display: Readonly<Record<string, number>>;
  fetchedAt: number;
}

@Injectable()
export class FxService {
  private readonly logger = new Logger(FxService.name);
  private cache: CachedRates | null = null;

  /** Get current live rates (currency units per 1 EUR). */
  async getRates(): Promise<Record<string, number>> {
    const snapshot = await this.loadRates();
    return { ...snapshot.display };
  }

  /** Convert cents between currencies using exact decimal rates and floor rounding. */
  async convertCents(
    centsIn: bigint,
    fromCurrency: string,
    toCurrency: string,
  ): Promise<{ centsOut: bigint; rate: string }> {
    const from = fromCurrency.trim().toUpperCase();
    const to = toCurrency.trim().toUpperCase();
    if (centsIn < 0n) throw new BadRequestException('Le montant doit être positif.');
    if (from === to) {
      return { centsOut: centsIn, rate: '1.000000' };
    }

    const snapshot = await this.loadRates();
    const fromScaled = snapshot.exact.get(from);
    const toScaled = snapshot.exact.get(to);
    if (!fromScaled || !toScaled) {
      throw new ServiceUnavailableException('Taux de change indisponibles pour le moment.');
    }

    // Floor to the cent so conversion never creates value through rounding.
    const centsOut = (centsIn * toScaled) / fromScaled;

    const appliedScaled = (toScaled * DISPLAY_RATE_SCALE) / fromScaled;
    const rate = `${appliedScaled / DISPLAY_RATE_SCALE}.${String(appliedScaled % DISPLAY_RATE_SCALE).padStart(6, '0')}`;
    return { centsOut, rate };
  }

  private async loadRates(): Promise<CachedRates> {
    const now = Date.now();
    if (this.cache && now - this.cache.fetchedAt < CACHE_TTL_MS) {
      return this.cache;
    }

    const apiKey = process.env.EXCHANGE_RATE_API_KEY?.trim();
    // Never log this URL: the keyed variant contains the API key in its path.
    const url = apiKey
      ? `https://v6.exchangerate-api.com/v6/${encodeURIComponent(apiKey)}/latest/EUR`
      : FREE_RATES_URL;

    let response: Response;
    try {
      response = await fetch(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(5_000),
      });
    } catch {
      this.logger.warn('FX provider request failed; conversion fails closed.');
      throw new ServiceUnavailableException('Taux de change indisponibles pour le moment.');
    }
    if (!response.ok) {
      this.logger.warn(`FX provider returned HTTP ${response.status}; conversion fails closed.`);
      throw new ServiceUnavailableException('Taux de change indisponibles pour le moment.');
    }

    let data: unknown;
    try {
      data = await response.json();
    } catch {
      this.logger.warn('FX provider returned invalid JSON; conversion fails closed.');
      throw new ServiceUnavailableException('Taux de change indisponibles pour le moment.');
    }

    const snapshot = parseProviderResponse(data);
    if (!snapshot) {
      this.logger.warn('FX provider response was unusable; conversion fails closed.');
      throw new ServiceUnavailableException('Taux de change indisponibles pour le moment.');
    }

    this.cache = { ...snapshot, fetchedAt: now };
    return this.cache;
  }
}

function parseProviderResponse(data: unknown): Omit<CachedRates, 'fetchedAt'> | null {
  if (!isRecord(data) || data.result !== 'success') return null;
  if (typeof data.base_code === 'string' && data.base_code.trim().toUpperCase() !== 'EUR') return null;

  const rawRates = isRecord(data.rates)
    ? data.rates
    : isRecord(data.conversion_rates)
      ? data.conversion_rates
      : null;
  if (!rawRates) return null;

  const exact = new Map<string, bigint>();
  const display: Record<string, number> = {};
  exact.set('EUR', RATE_SCALE);
  display.EUR = 1;

  for (const currency of supportedCurrencies()) {
    if (currency === 'EUR') continue;
    const scaled = parseRate(rawRates[currency]);
    if (scaled === null) continue;
    exact.set(currency, scaled);
    const numeric = Number(rawRates[currency]);
    if (Number.isFinite(numeric) && numeric > 0) display[currency] = numeric;
  }

  // A response with no convertible rate at all is unusable.
  if (exact.size <= 1) return null;
  return { exact, display };
}

function supportedCurrencies(): string[] {
  const raw = process.env.SUPPORTED_CURRENCIES?.trim();
  const codes = raw
    ? raw.split(',').map((code) => code.trim().toUpperCase()).filter((code) => /^[A-Z]{3}$/.test(code))
    : DEFAULT_SUPPORTED_CURRENCIES;
  return Array.from(new Set(['EUR', ...codes]));
}

function parseRate(value: unknown): bigint | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0) return null;

  let text = typeof value === 'string' ? value.trim() : String(value);
  if (!/^\d+(?:\.\d+)?$/.test(text)) {
    if (/^\d+(?:\.\d+)?[eE][+-]?\d+$/.test(text)) {
      text = numeric.toFixed(12);
    } else {
      return null;
    }
  }
  const [whole, fraction = ''] = text.split('.');
  const fraction8 = fraction.slice(0, 8).padEnd(8, '0');
  const scaled = BigInt(whole!) * RATE_SCALE + BigInt(fraction8);
  return scaled > 0n ? scaled : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

import { Injectable, Logger } from '@nestjs/common';

/**
 * FX rate service for D-019: single wallet with EUR base currency.
 * Provides real-time rates with caching and fallback to static rates.
 *
 * Rates are expressed as currency units per 1 EUR.
 */

interface CachedRates {
  rates: Record<string, number>;
  fetchedAt: number;
}

const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const RATE_SCALE = 1_000_000n;

// Fallback static rates (currency units per 1 EUR)
const FALLBACK_RATES: Record<string, number> = {
  EUR: 1,
  USD: 1.08,
  XAF: 655.957,
};

@Injectable()
export class FxService {
  private readonly logger = new Logger(FxService.name);
  private cache: CachedRates | null = null;

  /** Get current rates (currency units per 1 EUR). */
  async getRates(): Promise<Record<string, number>> {
    const now = Date.now();
    if (this.cache && now - this.cache.fetchedAt < CACHE_TTL_MS) {
      return this.cache.rates;
    }

    // Try real-time provider if API key configured
    const apiKey = process.env.EXCHANGE_RATE_API_KEY;
    if (apiKey) {
      try {
        const rates = await this.fetchFromProvider(apiKey);
        this.cache = { rates, fetchedAt: now };
        return rates;
      } catch (error) {
        this.logger.warn(`FX provider failed: ${String(error)}. Using fallback.`);
      }
    }

    const fallback = this.getFallbackRates();
    this.cache = { rates: fallback, fetchedAt: now };
    return fallback;
  }

  /** Convert cents between currencies using bigint math. */
  async convertCents(
    centsIn: bigint,
    fromCurrency: string,
    toCurrency: string,
  ): Promise<{ centsOut: bigint; rate: string }> {
    if (fromCurrency === toCurrency) {
      return { centsOut: centsIn, rate: '1.000000' };
    }

    const rates = await this.getRates();
    const fromRate = rates[fromCurrency];
    const toRate = rates[toCurrency];
    if (!fromRate || !toRate) {
      throw new Error(`FX rate not available for ${fromCurrency} or ${toCurrency}`);
    }

    const fromScaled = BigInt(Math.round(fromRate * 1_000_000));
    const toScaled = BigInt(Math.round(toRate * 1_000_000));
    const centsOut = (centsIn * toScaled) / fromScaled;

    const appliedScaled = (toScaled * RATE_SCALE) / fromScaled;
    const rate = `${appliedScaled / RATE_SCALE}.${String(appliedScaled % RATE_SCALE).padStart(6, '0')}`;

    return { centsOut, rate };
  }

  private async fetchFromProvider(apiKey: string): Promise<Record<string, number>> {
    const url = `https://v6.exchangerate-api.com/v6/${apiKey}/latest/EUR`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`Provider returned ${response.status}`);

    const data = (await response.json()) as {
      result: string;
      conversion_rates: Record<string, number>;
    };
    if (data.result !== 'success') throw new Error(`Provider error: ${data.result}`);

    const supported: Record<string, number> = { EUR: 1 };
    for (const currency of ['USD', 'XAF']) {
      const rate = data.conversion_rates[currency];
      if (rate) supported[currency] = rate;
    }
    return supported;
  }

  private getFallbackRates(): Record<string, number> {
    const rates: Record<string, number> = { ...FALLBACK_RATES };
    const raw = process.env.FX_RATES?.trim();
    if (raw) {
      for (const pair of raw.split(',')) {
        const [code, value] = pair.split('=').map((p) => p?.trim());
        if (code && value && /^[A-Z]{3}$/.test(code)) {
          const num = Number(value);
          if (!isNaN(num) && num > 0) rates[code] = num;
        }
      }
    }
    return rates;
  }
}

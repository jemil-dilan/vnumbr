import type { FxPort, FxRateQuote } from '../ports/fx.port.js';
import { MOCK_FX_EFFECTIVE_AT, MOCK_FX_RATES } from './fixtures.js';

export class MissingFxRateError extends Error {
  constructor(baseCurrency: string, quoteCurrency: string) {
    super(`Aucun taux FX manuel pour ${baseCurrency}/${quoteCurrency}.`);
    this.name = 'MissingFxRateError';
  }
}

/**
 * Manual FX snapshots. VNumber never converts live; a missing rate fails closed
 * so an order cannot be priced from an invented rate.
 */
export class ManualFxAdapter implements FxPort {
  readonly name = 'manual-fx';

  constructor(
    private readonly rates: Readonly<Record<string, string>> = MOCK_FX_RATES,
    private readonly effectiveAt: Date = MOCK_FX_EFFECTIVE_AT,
  ) {}

  async getRate(baseCurrency: string, quoteCurrency: string, _at?: Date): Promise<FxRateQuote> {
    const base = baseCurrency.toUpperCase();
    const quote = quoteCurrency.toUpperCase();
    if (base === quote) {
      return { baseCurrency: base, quoteCurrency: quote, rate: '1', source: 'MANUAL', effectiveAt: this.effectiveAt };
    }
    const rate = this.rates[`${base}:${quote}`];
    if (!rate) throw new MissingFxRateError(base, quote);
    return { baseCurrency: base, quoteCurrency: quote, rate, source: 'MANUAL', effectiveAt: this.effectiveAt };
  }
}

import { FxService } from '../../src/integrations/fx/fx.service.js';

/**
 * Creates a mock FxService for tests with static rates.
 * Rates are currency units per 1 EUR.
 */
export function createMockFxService(rates?: Record<string, number>): FxService {
  const mockRates = rates ?? {
    EUR: 1,
    USD: 1.08,
    XAF: 655.957,
  };

  return {
    getRates: async () => mockRates,
    convertCents: async (centsIn: bigint, fromCurrency: string, toCurrency: string) => {
      if (fromCurrency === toCurrency) {
        return { centsOut: centsIn, rate: '1.000000' };
      }
      const fromRate = mockRates[fromCurrency];
      const toRate = mockRates[toCurrency];
      if (!fromRate || !toRate) {
        throw new Error(`FX rate not available for ${fromCurrency} or ${toCurrency}`);
      }
      const RATE_SCALE = 1_000_000n;
      const fromScaled = BigInt(Math.round(fromRate * 1_000_000));
      const toScaled = BigInt(Math.round(toRate * 1_000_000));
      const centsOut = (centsIn * toScaled) / fromScaled;
      const appliedScaled = (toScaled * RATE_SCALE) / fromScaled;
      const rate = `${appliedScaled / RATE_SCALE}.${String(appliedScaled % RATE_SCALE).padStart(6, '0')}`;
      return { centsOut, rate };
    },
  } as FxService;
}

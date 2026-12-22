export interface FxRateQuote {
  baseCurrency: string;
  quoteCurrency: string;
  /** Decimal string; never a float. */
  rate: string;
  source: 'MANUAL';
  effectiveAt: Date;
}

export interface FxPort {
  readonly name: string;
  getRate(baseCurrency: string, quoteCurrency: string, at?: Date): Promise<FxRateQuote>;
}

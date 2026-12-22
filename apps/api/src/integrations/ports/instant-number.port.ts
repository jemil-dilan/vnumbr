/**
 * VNumber Instant provider contract (PVACodes shaped). The mock adapter mirrors
 * the actions documented in docs/PROVIDER_NOTES.md §1.4 without any network call.
 */

export interface InstantCountry {
  code: string;
  name: string;
  callingCode: string;
}

export interface InstantApp {
  id: string;
  name: string;
  price: string;
  currency: string;
}

export interface InstantNumberRequest {
  countryCode: string;
  /** Exact provider country spelling captured at catalogue sync, when known. */
  countryName?: string;
  appName: string;
  scenario?: string;
}

export interface InstantNumber {
  provider: string;
  providerOrderId: string;
  phoneE164: string;
  countryCode: string;
  appName: string;
  price: string;
  currency: string;
  expiresAt: Date;
}

export type InstantSmsStatus = 'PENDING' | 'RECEIVED' | 'EXPIRED';

export interface InstantSmsResult {
  providerOrderId: string;
  status: InstantSmsStatus;
  code: string | null;
  receivedAt: Date | null;
}

export interface InstantCancelResult {
  providerOrderId: string;
  cancelled: boolean;
  /** A code received during cancellation counts as CODE_RECEIVED, not a cancel. */
  code: string | null;
  receivedAt: Date | null;
}

/** Normalised state of a past provider order. Never guessed when unknown. */
export type InstantHistoryStatus = 'PENDING' | 'RECEIVED' | 'CANCELLED' | 'EXPIRED' | 'UNKNOWN';

export interface InstantHistoryOrder {
  providerOrderId: string | null;
  phoneE164: string | null;
  countryCode: string | null;
  appName: string | null;
  status: InstantHistoryStatus;
  code: string | null;
  createdAt: Date | null;
}

export interface InstantHistoryFilter {
  countryCode?: string;
  appName?: string;
}

export interface InstantNumberPort {
  readonly name: string;
  isConfigured(): boolean;
  getCountries(): Promise<InstantCountry[]>;
  getApps(countryCode: string, countryName?: string): Promise<InstantApp[]>;
  getPrice(countryCode: string, appName: string): Promise<{ amount: string; currency: string }>;
  /** `check_balance` ne documente pas toujours la devise ; null = inconnue. */
  getBalance(): Promise<{ amount: string; currency: string | null }>;
  /** Bypass the adapter cache before an operator-triggered catalogue sync. */
  clearCache(): void;
  requestNumber(input: InstantNumberRequest): Promise<InstantNumber>;
  getSms(providerOrderId: string, context?: string | { scenario?: string; countryCode?: string; countryName?: string; appName?: string; number?: string }): Promise<InstantSmsResult>;
  cancelNumber(providerOrderId: string, context?: string | { scenario?: string }): Promise<InstantCancelResult>;
  getHistory(filter?: InstantHistoryFilter): Promise<InstantHistoryOrder[]>;
}

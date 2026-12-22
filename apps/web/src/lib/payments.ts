export interface PaymentMethod {
  provider: string;
  label: string;
  description: string;
  method: string;
  currencies: string[];
}

export interface WalletBalance {
  customerId: string;
  currency: string;
  available: string;
  reserved: string;
  version: number;
  exists: boolean;
}

/** MVP currencies; kept in step with SUPPORTED_CURRENCIES in `.env.example`. */
export const WALLET_CURRENCIES = ['EUR', 'XAF', 'USD'] as const;

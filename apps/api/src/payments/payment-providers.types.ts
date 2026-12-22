import type { PaymentPort } from '../integrations/ports/payment.port.js';

export const PAYMENT_ADAPTERS = Symbol('PAYMENT_ADAPTERS');

export interface PaymentMethodOption {
  provider: string;
  label: string;
  description: string;
  method: string;
  currencies: string[];
}

export interface ResolvedPaymentMethod {
  adapter: PaymentPort;
  method: string;
}

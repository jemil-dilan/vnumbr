import { BadRequestException, Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { IntegrationMode } from '../config/integrations.js';
import { config } from '../config/configuration.js';
import type { PaymentPort } from '../integrations/ports/payment.port.js';
import { normalizeCurrency } from '../wallet/money.js';
import {
  PAYMENT_ADAPTERS,
  type PaymentMethodOption,
  type ResolvedPaymentMethod,
} from './payment-providers.types.js';

interface CatalogEntry extends PaymentMethodOption {
  modes: IntegrationMode[];
}

/**
 * Provider selection rules are data, not scattered `if` statements.
 *
 * - Mock mode exposes only the simulated provider so local tests never depend
 *   on a real key.
 * - Each provider has a set of currencies it can process natively. When a
 *   customer selects a different display currency, the amount is converted
 *   to the provider's required currency before the intent is created.
 * - CinetPay processes XAF natively. Stripe processes EUR/USD natively.
 */
const CATALOG: CatalogEntry[] = [
  {
    provider: 'mock-payment',
    label: 'Paiement simulé',
    description: 'Aucun débit réel. Utilisé en développement et dans les tests.',
    method: 'MOCK',
    currencies: ['*'],
    modes: ['mock'],
  },
  {
    provider: 'cinetpay',
    label: 'Mobile Money',
    description: 'Orange Money et MTN Mobile Money via CinetPay. Montants convertis en XAF.',
    method: 'MOBILE_MONEY',
    currencies: ['XAF'],
    modes: ['sandbox', 'live'],
  },
  {
    provider: 'stripe',
    label: 'Carte bancaire',
    description: 'Visa, Mastercard et American Express via Stripe. Montants en EUR ou USD.',
    method: 'CARD',
    currencies: ['EUR', 'USD'],
    modes: ['sandbox', 'live'],
  },
];

function normalizeProvider(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) throw new BadRequestException('Moyen de paiement invalide.');
  return value.trim().toLowerCase();
}

@Injectable()
export class PaymentProvidersService {
  constructor(
    @Inject(PAYMENT_ADAPTERS) private readonly adapters: Map<string, PaymentPort>,
  ) {}

  /** All enabled providers; the checkout shows every option regardless of currency. */
  methods(currencyInput: unknown): { currency: string; methods: PaymentMethodOption[] } {
    const currency = normalizeCurrency(currencyInput);
    const methods = CATALOG
      .filter((entry) => entry.modes.includes(config.integrationMode))
      .filter((entry) => this.adapters.get(entry.provider)?.isConfigured())
      .map((entry) => ({
        provider: entry.provider,
        label: entry.label,
        description: entry.description,
        method: entry.method,
        // Native currencies the provider processes; '*' means any currency
        currencies: entry.currencies.includes('*') ? [...config.supportedCurrencies] : entry.currencies,
      }));
    return { currency, methods };
  }

  /**
   * Resolves a provider for a new payment. Any configured provider can be
   * used regardless of the customer's display currency — the amount will be
   * converted to the provider's native currency before the intent is created.
   */
  resolve(providerInput: unknown): ResolvedPaymentMethod & { provider: string; nativeCurrencies: string[] } {
    const provider = normalizeProvider(providerInput);
    const entry = CATALOG.find((item) => item.provider === provider);
    if (!entry || !entry.modes.includes(config.integrationMode)) {
      throw new BadRequestException('Moyen de paiement indisponible.');
    }
    const adapter = this.adapters.get(provider);
    if (!adapter) throw new BadRequestException('Moyen de paiement indisponible.');
    if (!adapter.isConfigured()) throw new ServiceUnavailableException('Ce moyen de paiement n’est pas configuré.');
    const nativeCurrencies = entry.currencies.includes('*') ? [...config.supportedCurrencies] : entry.currencies;
    return { provider, adapter, method: entry.method, nativeCurrencies };
  }

  /** Used when verifying an existing payment, even if the provider is now disabled. */
  adapterFor(providerInput: string): PaymentPort | null {
    return this.adapters.get(providerInput) ?? null;
  }
}

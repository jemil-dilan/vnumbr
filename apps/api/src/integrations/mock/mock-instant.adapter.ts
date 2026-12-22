import type {
  InstantApp,
  InstantCancelResult,
  InstantCountry,
  InstantHistoryFilter,
  InstantHistoryOrder,
  InstantNumber,
  InstantNumberPort,
  InstantNumberRequest,
  InstantSmsResult,
} from '../ports/instant-number.port.js';
import {
  MOCK_INSTANT_APPS,
  MOCK_INSTANT_COUNTRIES,
  MOCK_INSTANT_NUMBERS,
} from './fixtures.js';
import { MockProviderError, resolveScenario } from './scenario.js';

const CREATE_SCENARIOS = [
  'success',
  'out-of-stock',
  'refused',
  'rate-limited',
  'insufficient-balance',
  'provider-error',
] as const;
const SMS_SCENARIOS = ['success', 'no-code', 'timeout', 'provider-error'] as const;
const CANCEL_SCENARIOS = ['success', 'provider-error'] as const;

export class MockInstantAdapter implements InstantNumberPort {
  readonly name = 'mock-pvacodes';
  private sequence = 0;
  private readonly scenarios = new Map<string, string>();
  private readonly history: InstantHistoryOrder[] = [];

  constructor(private readonly clock: () => Date = () => new Date()) {}

  isConfigured(): boolean {
    return true;
  }

  async getCountries(): Promise<InstantCountry[]> {
    return MOCK_INSTANT_COUNTRIES.map((country) => ({ ...country }));
  }

  async getApps(countryCode: string): Promise<InstantApp[]> {
    const apps = MOCK_INSTANT_APPS[countryCode.toUpperCase()];
    if (!apps) throw new MockProviderError(`Pays inconnu : ${countryCode}`, 'INVALID_PARAMETERS');
    return apps.map((app) => ({ ...app }));
  }

  async getBalance(): Promise<{ amount: string; currency: string | null }> {
    return { amount: '250.00', currency: 'EUR' };
  }

  async getPrice(countryCode: string, appName: string): Promise<{ amount: string; currency: string }> {
    const wanted = appName.trim().toLowerCase();
    const app = (await this.getApps(countryCode)).find((item) => item.name.toLowerCase() === wanted);
    if (!app) throw new MockProviderError('Service inconnu pour ce pays.', 'INVALID_PARAMETERS');
    return { amount: app.price, currency: app.currency };
  }

  clearCache(): void {
    // The mock fixtures are static; there is no provider cache to clear.
  }

  async requestNumber(input: InstantNumberRequest): Promise<InstantNumber> {
    const scenario = resolveScenario(input.scenario, CREATE_SCENARIOS);
    if (scenario === 'out-of-stock') throw new MockProviderError('Aucun numéro disponible pour ce service.', 'OUT_OF_STOCK');
    if (scenario === 'refused') throw new MockProviderError('PVACodes mock a refusé la demande.', 'REFUSED');
    if (scenario === 'rate-limited') throw new MockProviderError('PVACodes mock limite les requêtes.', 'RATE_LIMITED');
    if (scenario === 'insufficient-balance') throw new MockProviderError('Solde PVACodes mock insuffisant.', 'INSUFFICIENT_BALANCE');
    if (scenario === 'provider-error') throw new MockProviderError('PVACodes mock est indisponible.', 'PROVIDER_ERROR');

    const countryCode = input.countryCode.toUpperCase();
    const apps = MOCK_INSTANT_APPS[countryCode];
    const app = apps?.find((item) => item.name.toLowerCase() === input.appName.toLowerCase());
    if (!app) throw new MockProviderError('Service inconnu pour ce pays.', 'INVALID_PARAMETERS');

    const pool = MOCK_INSTANT_NUMBERS[countryCode];
    if (!pool?.length) throw new MockProviderError('Aucun numéro disponible pour ce pays.', 'OUT_OF_STOCK');

    this.sequence += 1;
    const providerOrderId = `mock-pva-${String(this.sequence).padStart(4, '0')}`;
    this.scenarios.set(providerOrderId, 'success');
    const now = this.clock();
    const order: InstantNumber = {
      provider: this.name,
      providerOrderId,
      phoneE164: pool[(this.sequence - 1) % pool.length]!,
      countryCode,
      appName: app.name,
      price: app.price,
      currency: app.currency,
      expiresAt: new Date(now.getTime() + 20 * 60_000),
    };

    this.history.unshift({
      providerOrderId,
      phoneE164: order.phoneE164,
      countryCode,
      appName: app.name,
      status: 'PENDING',
      code: null,
      createdAt: now,
    });

    return order;
  }

  async getSms(
    providerOrderId: string,
    context?: string | { scenario?: string; countryCode?: string; countryName?: string; appName?: string; number?: string },
  ): Promise<InstantSmsResult> {
    const scenario = typeof context === 'string' ? context : context?.scenario;
    const resolved = resolveScenario(scenario ?? this.scenarios.get(providerOrderId), SMS_SCENARIOS);
    if (resolved === 'provider-error') throw new MockProviderError('PVACodes mock est indisponible.', 'PROVIDER_ERROR');
    if (resolved === 'no-code') return { providerOrderId, status: 'PENDING', code: null, receivedAt: null };
    if (resolved === 'timeout') {
      this.updateHistory(providerOrderId, { status: 'EXPIRED', code: null });
      return { providerOrderId, status: 'EXPIRED', code: null, receivedAt: null };
    }
    const receivedAt = this.clock();
    this.updateHistory(providerOrderId, { status: 'RECEIVED', code: '123456' });
    return { providerOrderId, status: 'RECEIVED', code: '123456', receivedAt };
  }

  async cancelNumber(providerOrderId: string, context?: string | { scenario?: string }): Promise<InstantCancelResult> {
    const scenario = typeof context === 'string' ? context : context?.scenario;
    const resolved = resolveScenario(scenario, CANCEL_SCENARIOS);
    if (resolved === 'provider-error') throw new MockProviderError('PVACodes mock est indisponible.', 'PROVIDER_ERROR');
    this.scenarios.delete(providerOrderId);
    this.updateHistory(providerOrderId, { status: 'CANCELLED', code: null });
    return { providerOrderId, cancelled: true, code: null, receivedAt: null };
  }

  async getHistory(filter: InstantHistoryFilter = {}): Promise<InstantHistoryOrder[]> {
    const countryCode = filter.countryCode?.trim().toUpperCase();
    const appName = filter.appName?.trim().toLowerCase();
    return this.history
      .filter((order) => !countryCode || order.countryCode === countryCode)
      .filter((order) => !appName || order.appName?.toLowerCase() === appName)
      .map((order) => ({ ...order }));
  }

  private updateHistory(
    providerOrderId: string,
    patch: Partial<Pick<InstantHistoryOrder, 'status' | 'code'>>,
  ): void {
    const entry = this.history.find((order) => order.providerOrderId === providerOrderId);
    if (entry) Object.assign(entry, patch);
  }
}

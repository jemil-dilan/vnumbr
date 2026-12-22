import type {
  RentalCandidate,
  RentalCatalogSnapshot,
  RentalNumberPort,
  RentalProvisionInput,
  RentalProvisionResult,
  RentalProvisionStatusInput,
  RentalProvisionStatusResult,
  RentalSearchInput,
} from '../ports/rental-number.port.js';
import { MOCK_RENTAL_COUNTRIES, MOCK_RENTAL_NUMBERS } from './fixtures.js';
import { MockProviderError, resolveScenario } from './scenario.js';

const SEARCH_SCENARIOS = ['success', 'out-of-stock', 'provider-error'] as const;
const PROVISION_SCENARIOS = ['success', 'provisioning-failure', 'provider-error'] as const;
const RELEASE_SCENARIOS = ['success', 'provider-error'] as const;

export class MockRentalAdapter implements RentalNumberPort {
  readonly name = 'mock-didww';
  private sequence = 0;

  constructor(private readonly clock: () => Date = () => new Date()) {}

  isConfigured(): boolean {
    return true;
  }

  async getCatalog(): Promise<RentalCatalogSnapshot> {
    return {
      countries: MOCK_RENTAL_COUNTRIES.map((country) => ({ ...country })),
      numbers: MOCK_RENTAL_NUMBERS.map((number) => ({
        ...number,
        capabilities: { ...number.capabilities },
      })),
      mobileGroups: MOCK_RENTAL_COUNTRIES.length,
      availableDidsEnabled: true,
      availableDidsBlocked: false,
      skipped: { unknownCountry: 0, unknownGroup: 0, invalidNumber: 0, missingPrice: 0 },
    };
  }

  async searchNumbers(input: RentalSearchInput): Promise<RentalCandidate[]> {
    const scenario = resolveScenario(input.scenario, SEARCH_SCENARIOS);
    if (scenario === 'out-of-stock') return [];
    if (scenario === 'provider-error') throw new MockProviderError('DIDWW mock est indisponible.', 'PROVIDER_ERROR');

    const countryCode = input.countryCode.toUpperCase();
    return MOCK_RENTAL_NUMBERS
      .filter((number) => number.countryCode === countryCode && number.type === (input.type ?? 'MOBILE'))
      .map((number) => ({ ...number, capabilities: { ...number.capabilities } }));
  }

  async provisionNumber(input: RentalProvisionInput): Promise<RentalProvisionResult> {
    const scenario = resolveScenario(input.scenario, PROVISION_SCENARIOS);
    if (scenario === 'provisioning-failure') throw new MockProviderError('Le fournisseur a refusé le provisionnement.', 'PROVISIONING_FAILED');
    if (scenario === 'provider-error') throw new MockProviderError('DIDWW mock est indisponible.', 'PROVIDER_ERROR');
    if (!Number.isInteger(input.termMonths) || input.termMonths < 1 || input.termMonths > 24) {
      throw new MockProviderError('Durée de location invalide.', 'INVALID_PARAMETERS');
    }

    const candidate = MOCK_RENTAL_NUMBERS.find((number) => number.providerNumberId === input.providerNumberId);
    if (!candidate) throw new MockProviderError('Numéro inconnu dans le mock.', 'INVALID_PARAMETERS');

    this.sequence += 1;
    const periodStart = this.clock();
    const periodEnd = new Date(periodStart);
    periodEnd.setUTCMonth(periodEnd.getUTCMonth() + input.termMonths);

    return {
      provider: this.name,
      providerOrderId: `mock-didww-order-${String(this.sequence).padStart(4, '0')}`,
      providerDidId: candidate.providerNumberId,
      phoneE164: candidate.phoneE164,
      status: 'ACTIVE',
      periodStart,
      periodEnd,
    };
  }

  async getProvisionStatus(input: RentalProvisionStatusInput): Promise<RentalProvisionStatusResult> {
    const scenario = resolveScenario(input.scenario, PROVISION_SCENARIOS);
    if (scenario === 'provisioning-failure') {
      return {
        provider: this.name,
        providerOrderId: input.providerOrderId,
        providerDidId: null,
        phoneE164: input.phoneE164,
        status: 'FAILED',
        periodStart: null,
        periodEnd: null,
        failureCode: 'PROVISIONING_FAILED',
      };
    }
    if (scenario === 'provider-error') throw new MockProviderError('DIDWW mock est indisponible.', 'PROVIDER_ERROR');
    const periodStart = this.clock();
    const periodEnd = new Date(periodStart);
    periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 1);
    return {
      provider: this.name,
      providerOrderId: input.providerOrderId,
      providerDidId: input.providerOrderId,
      phoneE164: input.phoneE164,
      status: 'ACTIVE',
      periodStart,
      periodEnd,
      failureCode: null,
    };
  }

  async configureInboundSms(_providerDidId: string, _trunkId: string): Promise<void> {
    // The mock has no provider-side trunk routing to configure.
  }

  async sendSms(input: { providerDidId: string; toE164: string; body: string }): Promise<{ providerRef: string }> {
    this.sequence += 1;
    return { providerRef: `mock-sms-${String(this.sequence).padStart(4, '0')}` };
  }

  async releaseNumber(providerNumberId: string, scenario?: string): Promise<void> {
    const resolved = resolveScenario(scenario, RELEASE_SCENARIOS);
    if (resolved === 'provider-error') throw new MockProviderError('DIDWW mock est indisponible.', 'PROVIDER_ERROR');
    if (!MOCK_RENTAL_NUMBERS.some((number) => number.providerNumberId === providerNumberId)) {
      throw new MockProviderError('Numéro inconnu dans le mock.', 'INVALID_PARAMETERS');
    }
  }
}

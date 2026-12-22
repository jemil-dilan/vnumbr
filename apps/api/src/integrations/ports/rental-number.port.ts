/**
 * VNumber Rent provider contract (DIDWW shaped). Only mobile numbers with
 * provider-confirmed capabilities may be returned; the mock fixtures follow
 * that rule so the rental flow can be built without inventing inventory.
 */

export interface RentalCapabilities {
  smsInbound: boolean;
  voiceInbound: boolean;
}

export interface RentalCandidate {
  provider: string;
  providerNumberId: string;
  /** DIDWW `stock_keeping_units.id` needed to order this number. */
  providerSkuId?: string;
  phoneE164: string;
  countryCode: string;
  type: 'MOBILE';
  capabilities: RentalCapabilities;
  monthlyCost: string;
  setupCost: string;
  currency: string;
  registrationRequired: boolean;
}

export interface RentalSearchInput {
  countryCode: string;
  type?: 'MOBILE';
  scenario?: string;
}

export interface RentalProvisionInput {
  /** Provider inventory id (DIDWW `available_dids.id`). */
  providerNumberId: string;
  /** DIDWW `stock_keeping_units.id`; required by the real provider. */
  providerSkuId?: string;
  phoneE164: string;
  customerReference: string;
  termMonths: number;
  scenario?: string;
}

export interface RentalProvisionResult {
  provider: string;
  providerOrderId: string;
  providerDidId: string | null;
  phoneE164: string | null;
  status: 'ACTIVE' | 'PENDING';
  periodStart: Date | null;
  periodEnd: Date | null;
}

export interface RentalProvisionStatusInput {
  providerOrderId: string;
  phoneE164: string;
  scenario?: string;
}

export type RentalProvisionStatus = 'ACTIVE' | 'PENDING' | 'FAILED';

export interface RentalProvisionStatusResult {
  provider: string;
  providerOrderId: string;
  providerDidId: string | null;
  phoneE164: string | null;
  status: RentalProvisionStatus;
  periodStart: Date | null;
  periodEnd: Date | null;
  failureCode: string | null;
}

export interface RentalCountry {
  code: string;
  name: string;
  callingCode: string;
}

export interface RentalCatalogSkipped {
  /** Provider rows whose country is missing or not a valid ISO code. */
  unknownCountry: number;
  /** Available DIDs that do not belong to a usable mobile DID group. */
  unknownGroup: number;
  /** Numbers that are not a plausible E.164 value. */
  invalidNumber: number;
  /** Groups or DIDs without a usable SKU price. */
  missingPrice: number;
}

/**
 * One read-only snapshot of the provider inventory. It is intentionally
 * separate from `searchNumbers`: the sync needs the whole catalogue in two
 * bulk requests instead of one request per country.
 */
export interface RentalCatalogSnapshot {
  countries: RentalCountry[];
  numbers: RentalCandidate[];
  /** Number of available mobile DID groups returned by the provider. */
  mobileGroups: number;
  /** At least one mobile DID group supports specific-number selection. */
  availableDidsEnabled: boolean;
  /** The account was refused access to `/available_dids` (B-004). */
  availableDidsBlocked: boolean;
  skipped: RentalCatalogSkipped;
}

export interface RentalNumberPort {
  readonly name: string;
  isConfigured(): boolean;
  /** Full provider inventory for the admin catalogue sync. */
  getCatalog(): Promise<RentalCatalogSnapshot>;
  searchNumbers(input: RentalSearchInput): Promise<RentalCandidate[]>;
  provisionNumber(input: RentalProvisionInput): Promise<RentalProvisionResult>;
  getProvisionStatus(input: RentalProvisionStatusInput): Promise<RentalProvisionStatusResult>;
  /** Route inbound SMS to the VNumber trunk once a DID is active. */
  configureInboundSms?(providerDidId: string, trunkId: string): Promise<void>;
  /** Send an outbound SMS from a rented number. */
  sendSms?(input: { providerDidId: string; toE164: string; body: string }): Promise<{ providerRef: string }>;
  /** Terminate the active DID at the provider (the rented number, not the SKU). */
  releaseNumber(providerDidId: string, scenario?: string): Promise<void>;
}

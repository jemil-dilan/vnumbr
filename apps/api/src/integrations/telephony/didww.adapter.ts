import { createHmac, timingSafeEqual } from 'node:crypto';
import { parseProviderAmount } from './catalog-normalize.js';
import type {
  RentalCandidate,
  RentalCatalogSkipped,
  RentalCatalogSnapshot,
  RentalCountry,
  RentalNumberPort,
  RentalProvisionInput,
  RentalProvisionResult,
  RentalProvisionStatusInput,
  RentalProvisionStatusResult,
  RentalSearchInput,
} from '../ports/rental-number.port.js';

/**
 * DIDWW — fournisseur de numéros loués (VNumber Rent).
 *
 * Contrat vérifié dans `docs/PROVIDER_NOTES.md` §2 et la documentation
 * officielle API v2026-11-19 :
 * - `POST {auth}` avec `Api-Key` et un corps JSON (jamais l'URL) rend un token
 *   Bearer de 60 à 3600 secondes, non rafraîchissable.
 * - Les ressources sont du JSON:API (`application/vnd.api+json`).
 * - `did_groups` expose `features` (`sms_in`, `voice_in`, ...), `number_type`,
 *   `meta.needs_registration`, `meta.available_dids_enabled` et
 *   `meta.is_available`; les prix viennent des `stock_keeping_units`.
 * - `/available_dids` n'est pas activé par défaut (B-004).
 * - Les prix DIDWW sont en USD hors taxes.
 *
 * Sécurité : l'API key et le token restent en mémoire serveur. Aucun message
 * d'erreur ne reprend l'URL, l'en-tête ou le corps de la réponse provider.
 *
 * Périmètre M3-02 : catalogue en lecture.
 * Périmètre M5-05 : réservations, commandes, DIDs, solde, trunks SMS et
 * vérification des callbacks, d'après la documentation officielle
 * v2026-11-19.
 * Périmètre M5-07 : `provisionNumber` commande le DID disponible, suit la
 * commande jusqu'à `completed`, retrouve le DID acheté par son numéro et route
 * le SMS entrant vers le trunk VNumber quand il est configuré.
 */

export type DidwwErrorCode =
  | 'NOT_CONFIGURED'
  | 'AUTH_FAILED'
  | 'INVALID_TOKEN'
  | 'FORBIDDEN'
  | 'AVAILABLE_DIDS_DISABLED'
  | 'RATE_LIMITED'
  | 'NOT_FOUND'
  | 'INVALID_RESPONSE'
  | 'INSUFFICIENT_BALANCE'
  | 'VALIDATION_FAILED'
  | 'PROVISIONING_FAILED'
  | 'PROVIDER_UNAVAILABLE'
  | 'PROVIDER_ERROR'
  | 'NOT_IMPLEMENTED';

export class DidwwError extends Error {
  constructor(
    readonly code: DidwwErrorCode,
    message: string,
    readonly retryable = false,
    readonly retryAfterSeconds?: number,
    readonly details?: Readonly<Record<string, string>>,
  ) {
    super(message);
    this.name = 'DidwwError';
  }
}

export interface DidwwOptions {
  apiKey?: string;
  /** D-017: sync secret resolver (stored credentials first, env fallback). */
  resolveSecret?: (variable: string) => string;
  authUrl?: string;
  apiBaseUrl?: string;
  smsOutBaseUrl?: string;
  smsOutUsername?: string;
  smsOutPassword?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** ISO 4217 code of DIDWW account prices; documented as USD. */
  catalogCurrency?: string;
  now?: () => number;
  /** Renew a token this many seconds before it expires (capped at half its life). */
  tokenSafetySeconds?: number;
  scope?: 'read' | 'full';
  /** The single DIDWW callback secret used to sign `X-DIDWW-Signature`. */
  callbackSecret?: string;
}

/** Normalised `did_reservations` resource. */
export interface DidwwReservation {
  id: string;
  availableDidId: string | null;
  availableDidNumber: string | null;
  expiresAt: Date | null;
  createdAt: Date | null;
  description: string | null;
  /** Provider-reported remaining reservation allowance (`meta.available_count`). */
  availableCount: number | null;
}

export interface DidwwReserveInput {
  availableDidId: string;
  description?: string;
}

export type DidwwOrderStatus = 'pending' | 'completed' | 'canceled' | 'UNKNOWN';

export interface DidwwOrderItem {
  type: string;
  qty: number | null;
  nrc: string | null;
  mrc: string | null;
  setupPrice: string | null;
  monthlyPrice: string | null;
  billedFrom: string | null;
  billedTo: string | null;
  didGroupId: string | null;
}

export interface DidwwOrder {
  id: string;
  reference: string | null;
  externalReferenceId: string | null;
  amount: string | null;
  status: DidwwOrderStatus;
  description: string | null;
  callbackUrl: string | null;
  callbackMethod: 'post' | 'get' | null;
  createdAt: Date | null;
  items: DidwwOrderItem[];
}

export interface DidwwCreateOrderInput {
  skuId: string;
  /** Defaults to one number at the provider when omitted. */
  qty?: number;
  didReservationId?: string;
  availableDidId?: string;
  billingCyclesCount?: number | null;
  /** VNumber never back-orders: defaults to `false`. */
  allowBackOrdering?: boolean;
  callbackUrl?: string;
  callbackMethod?: 'post' | 'get';
  /** Provider-side reference (max 100 chars). */
  externalReferenceId?: string;
}

export interface DidwwDid {
  id: string;
  number: string | null;
  blocked: boolean | null;
  terminated: boolean | null;
  awaitingRegistration: boolean | null;
  capacityLimit: number | null;
  /** `null` means unlimited auto-renewal; `0` disables auto-renewal. */
  billingCyclesCount: number | null;
  expiresAt: Date | null;
  createdAt: Date | null;
  description: string | null;
  smsTrunkId: string | null;
  smsTrunkGroupId: string | null;
}

export interface DidwwDidFilter {
  id?: string;
  number?: string;
  terminated?: boolean;
}

export interface DidwwUpdateDidInput {
  /** `true` cancels the DID; `false` renews or restores it. */
  terminated?: boolean;
  description?: string;
  billingCyclesCount?: number | null;
  capacityLimit?: number | null;
  /** Route inbound SMS to one trunk or one trunk group, never both. */
  smsTrunkId?: string | null;
  smsTrunkGroupId?: string | null;
}

export interface DidwwBalance {
  balance: string | null;
  credit: string | null;
  totalBalance: string | null;
}

export interface DidwwSmsTrunk {
  id: string;
  name: string | null;
  blocked: boolean | null;
  /** Read-only provider flag; `http_out` trunks cannot receive inbound SMS. */
  allowInbound: boolean | null;
  configurationType: string | null;
}

export interface DidwwWebhookInput {
  /** Full request URL as received (scheme, host, path, query, fragment). */
  url: string;
  /** Form-encoded POST body fields, or the query parameters of a `get` callback. */
  fields: Record<string, string>;
  /** True when `fields` are the query parameters of a `get` callback. */
  fromQuery?: boolean;
  /** The configured `callback_url`; its query parameters are excluded from `fromQuery` fields. */
  callbackUrl?: string;
  /** Raw `X-DIDWW-Signature` header value. */
  signature: string | null;
}

interface JsonApiResource {
  id?: unknown;
  type?: unknown;
  attributes?: unknown;
  relationships?: unknown;
  meta?: unknown;
}

interface SkuOption {
  id: string;
  monthlyPrice: string;
  setupPrice: string;
  channelsIncluded: number;
}

interface DidGroupInfo {
  id: string;
  countryCode: string;
  features: string[];
  needsRegistration: boolean;
  availableDidsEnabled: boolean;
  skus: SkuOption[];
}

interface CachedToken {
  value: string;
  expiresAt: number;
}

const DEFAULT_AUTH_URL = 'https://auth-sandbox.didww.com/token';
const DEFAULT_API_BASE_URL = 'https://sandbox-api.didww.com/v3';
const DEFAULT_SMS_OUT_BASE_URL = 'https://sms-out-sandbox.didww.com';
const DEFAULT_TIMEOUT_MS = 30_000;
const TOKEN_AUDIENCE = 'api.didww.com';
const API_VERSION = '2026-11-19';
const MAX_PAGES = 50;
const JSON_API_CONTENT_TYPE = 'application/vnd.api+json';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function readNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) return Number(value);
  return undefined;
}

function readBoolean(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function asResource(value: unknown): JsonApiResource | null {
  if (!isRecord(value) || typeof value.id !== 'string') return null;
  return value as JsonApiResource;
}

function includedIndex(included: JsonApiResource[]): Map<string, JsonApiResource> {
  const index = new Map<string, JsonApiResource>();
  for (const resource of included) {
    const type = readString(resource.type);
    if (!type) continue;
    index.set(`${type}:${resource.id}`, resource);
  }
  return index;
}

function relationshipId(resource: JsonApiResource, name: string): string | undefined {
  const relationships = isRecord(resource.relationships) ? resource.relationships : undefined;
  const relation = relationships && isRecord(relationships[name]) ? relationships[name] : undefined;
  const data = relation && isRecord(relation) ? relation.data : undefined;
  return isRecord(data) ? readString(data.id) : undefined;
}

function relationshipIds(resource: JsonApiResource, name: string): string[] {
  const relationships = isRecord(resource.relationships) ? resource.relationships : undefined;
  const relation = relationships && isRecord(relationships[name]) ? relationships[name] : undefined;
  const data = relation && isRecord(relation) ? relation.data : undefined;
  if (!Array.isArray(data)) return [];
  return data
    .map((item) => (isRecord(item) ? readString(item.id) : undefined))
    .filter((item): item is string => Boolean(item));
}

/** Keeps the configured environment while rejecting provider-controlled hosts. */
function withinApiPath(root: URL, candidate: URL): boolean {
  return candidate.pathname.startsWith(root.pathname);
}

function toE164(value: string): string | null {
  const trimmed = value.trim();
  if (!/^\+?[0-9][0-9\s()-]*$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, '');
  // DIDWW returns the full number without the plus sign. A leading zero would
  // be a national format, which we refuse to prefix by guessing a country.
  if (digits.startsWith('0') || digits.length < 8 || digits.length > 15) return null;
  return `+${digits}`;
}

function parseSku(resource: JsonApiResource): SkuOption | null {
  const attributes = isRecord(resource.attributes) ? resource.attributes : undefined;
  if (!attributes) return null;
  const monthlyPrice = readString(attributes.monthly_price) ?? '';
  const setupPrice = readString(attributes.setup_price) ?? '';
  const channelsIncluded = readNumber(attributes.channels_included_count) ?? 0;
  return { id: resource.id as string, monthlyPrice, setupPrice, channelsIncluded };
}

function chooseSku(skus: SkuOption[]): SkuOption | null {
  const priced = skus.filter((sku) => parseProviderAmount(sku.monthlyPrice) !== null);
  if (priced.length === 0) return null;
  priced.sort((left, right) => {
    if (left.channelsIncluded !== right.channelsIncluded) {
      return left.channelsIncluded - right.channelsIncluded;
    }
    return Number(parseProviderAmount(left.monthlyPrice)) - Number(parseProviderAmount(right.monthlyPrice));
  });
  return priced[0] ?? null;
}

function isoCurrency(value: string | undefined): string {
  const currency = (value ?? '').trim().toUpperCase();
  return /^[A-Z]{3}$/.test(currency) ? currency : 'USD';
}

export class DidwwAdapter implements RentalNumberPort {
  readonly name = 'didww';
  private readonly apiKey: string;
  private readonly resolveSecret?: (variable: string) => string;
  private readonly authUrl: string;
  private readonly apiBaseUrl: string;
  private readonly smsOutBaseUrl: string;
  private readonly smsOutUsername: string;
  private readonly smsOutPassword: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly catalogCurrency: string;
  private readonly now: () => number;
  private readonly tokenSafetySeconds: number;
  private readonly scope: 'read' | 'full';
  private readonly callbackSecret: string;
  private token: CachedToken | null = null;
  private tokenPromise: Promise<CachedToken> | null = null;

  constructor(options: DidwwOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.DIDWW_API_KEY ?? '';
    this.resolveSecret = options.resolveSecret;
    this.authUrl = (options.authUrl ?? process.env.DIDWW_AUTH_URL ?? DEFAULT_AUTH_URL).trim();
    this.apiBaseUrl = (options.apiBaseUrl ?? process.env.DIDWW_API_BASE_URL ?? DEFAULT_API_BASE_URL).replace(/\/+$/, '');
    this.smsOutBaseUrl = (options.smsOutBaseUrl ?? process.env.DIDWW_SMS_OUT_BASE_URL ?? DEFAULT_SMS_OUT_BASE_URL).replace(/\/+$/, '');
    this.smsOutUsername = (options.smsOutUsername ?? process.env.DIDWW_SMS_OUT_USERNAME ?? '').trim();
    this.smsOutPassword = options.smsOutPassword ?? process.env.DIDWW_SMS_OUT_PASSWORD ?? '';
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? timeoutFromEnv();
    this.catalogCurrency = isoCurrency(options.catalogCurrency ?? process.env.DIDWW_CATALOG_CURRENCY);
    this.now = options.now ?? Date.now;
    this.tokenSafetySeconds = options.tokenSafetySeconds ?? 60;
    this.scope = options.scope ?? 'read';
    this.callbackSecret = (options.callbackSecret ?? process.env.DIDWW_CALLBACK_SECRET ?? '').trim();
  }

  isConfigured(): boolean {
    return Boolean(this.currentApiKey() && this.authUrl && this.apiBaseUrl);
  }

  /** Stored credential (D-017) first, then the captured environment key. */
  private currentApiKey(): string {
    if (this.resolveSecret) return this.resolveSecret('DIDWW_API_KEY');
    return this.apiKey;
  }

  async getCountries(): Promise<RentalCountry[]> {
    const { countries } = await this.fetchCountryIndex();
    return countries;
  }

  async getCatalog(): Promise<RentalCatalogSnapshot> {
    const skipped: RentalCatalogSkipped = {
      unknownCountry: 0,
      unknownGroup: 0,
      invalidNumber: 0,
      missingPrice: 0,
    };
    const { countries, byProviderId } = await this.fetchCountryIndex();

    const groupParams = new URLSearchParams();
    groupParams.set('filter[number_type]', 'mobile');
    groupParams.set('filter[is_available]', 'true');
    groupParams.set('include', 'country,stock_keeping_units');
    groupParams.set('page[size]', '100');
    const groupsPage = await this.getAll('/did_groups', groupParams);
    const groupIncluded = includedIndex(groupsPage.included);
    const groups = new Map<string, DidGroupInfo>();

    for (const resource of groupsPage.resources) {
      const attributes = isRecord(resource.attributes) ? resource.attributes : undefined;
      const meta = isRecord(resource.meta) ? resource.meta : undefined;
      const numberType = readString(attributes?.number_type)?.toLowerCase();
      if (numberType && numberType !== 'mobile') continue;
      if (readBoolean(meta?.is_available) === false) continue;

      const countryId = relationshipId(resource, 'country');
      const countryCode = countryId ? byProviderId.get(countryId) : undefined;
      if (!countryCode) {
        skipped.unknownCountry += 1;
        continue;
      }

      const skus = relationshipIds(resource, 'stock_keeping_units')
        .map((id) => {
          const sku = groupIncluded.get(`stock_keeping_units:${id}`);
          return sku ? parseSku(sku) : null;
        })
        .filter((sku): sku is SkuOption => sku !== null);

      groups.set(resource.id as string, {
        id: resource.id as string,
        countryCode,
        features: readStringArray(attributes?.features).map((feature) => feature.toLowerCase()),
        needsRegistration: readBoolean(meta?.needs_registration) ?? false,
        availableDidsEnabled: readBoolean(meta?.available_dids_enabled) ?? false,
        skus,
      });
      if (process.env.DIDWW_DEBUG) {
        console.log(`[DIDWW DEBUG] Group ${resource.id}: country=${countryCode}, availableDidsEnabled=${readBoolean(meta?.available_dids_enabled)}, skus=${skus.length}`);
      }
    }

    const availableDidsEnabled = [...groups.values()].some((group) => group.availableDidsEnabled);
    if (!availableDidsEnabled) {
      return {
        countries,
        numbers: [],
        mobileGroups: groups.size,
        availableDidsEnabled: false,
        availableDidsBlocked: false,
        skipped,
      };
    }

    const didParams = new URLSearchParams();
    didParams.set('filter[did_group.number_type]', 'mobile');
    didParams.set('include', 'did_group.stock_keeping_units');

    let availablePage: { resources: JsonApiResource[]; included: JsonApiResource[] };
    try {
      availablePage = await this.getAll('/available_dids', didParams);
    } catch (error) {
      if (error instanceof DidwwError && error.code === 'AVAILABLE_DIDS_DISABLED') {
        return {
          countries,
          numbers: [],
          mobileGroups: groups.size,
          availableDidsEnabled: false,
          availableDidsBlocked: true,
          skipped,
        };
      }
      throw error;
    }

    const didIncluded = includedIndex(availablePage.included);
    const numbers = new Map<string, RentalCandidate>();

    for (const resource of availablePage.resources) {
      const groupId = relationshipId(resource, 'did_group');
      const group = groupId ? groups.get(groupId) : undefined;
      if (!group || !group.availableDidsEnabled) {
        skipped.unknownGroup += 1;
        if (process.env.DIDWW_DEBUG) {
          console.log(`[DIDWW DEBUG] Skipped DID ${resource.id}: groupId=${groupId}, groupFound=${!!group}, availableDidsEnabled=${group?.availableDidsEnabled}`);
        }
        continue;
      }

      const attributes = isRecord(resource.attributes) ? resource.attributes : undefined;
      const rawNumber = readString(attributes?.number);
      const phoneE164 = rawNumber ? toE164(rawNumber) : null;
      if (!phoneE164) {
        skipped.invalidNumber += 1;
        continue;
      }

      let sku = chooseSku(group.skus);
      if (!sku && groupId) {
        const includedGroup = didIncluded.get(`did_groups:${groupId}`);
        if (includedGroup) {
          sku = chooseSku(
            relationshipIds(includedGroup, 'stock_keeping_units')
              .map((id) => {
                const resourceSku = didIncluded.get(`stock_keeping_units:${id}`);
                return resourceSku ? parseSku(resourceSku) : null;
              })
              .filter((candidate): candidate is SkuOption => candidate !== null),
          );
        }
      }
      if (!sku) {
        skipped.missingPrice += 1;
        continue;
      }

      const monthlyCost = parseProviderAmount(sku.monthlyPrice);
      if (!monthlyCost) {
        skipped.missingPrice += 1;
        continue;
      }
      const setupCost = parseProviderAmount(sku.setupPrice) ?? '0.00';

      numbers.set(resource.id as string, {
        provider: this.name,
        providerNumberId: resource.id as string,
        providerSkuId: sku.id,
        phoneE164,
        countryCode: group.countryCode,
        type: 'MOBILE',
        capabilities: {
          smsInbound: group.features.includes('sms_in'),
          voiceInbound: group.features.includes('voice_in'),
        },
        monthlyCost,
        setupCost,
        currency: this.catalogCurrency,
        registrationRequired: group.needsRegistration,
      });
    }

    if (process.env.DIDWW_DEBUG) {
      const countryCounts: Record<string, number> = {};
      for (const n of numbers.values()) {
        countryCounts[n.countryCode] = (countryCounts[n.countryCode] || 0) + 1;
      }
      console.log(`[DIDWW DEBUG] Catalog result: ${numbers.size} numbers, groups=${groups.size}, skipped=${JSON.stringify(skipped)}`);
      console.log(`[DIDWW DEBUG] Numbers by country: ${JSON.stringify(countryCounts)}`);
    }

    return {
      countries,
      numbers: [...numbers.values()].sort(
        (left, right) => left.countryCode.localeCompare(right.countryCode) || left.phoneE164.localeCompare(right.phoneE164),
      ),
      mobileGroups: groups.size,
      availableDidsEnabled: true,
      availableDidsBlocked: false,
      skipped,
    };
  }

  async searchNumbers(input: RentalSearchInput): Promise<RentalCandidate[]> {
    const countryCode = input.countryCode.trim().toUpperCase();
    if (!countryCode) return [];
    if (input.type && input.type !== 'MOBILE') return [];
    const snapshot = await this.getCatalog();
    return snapshot.numbers.filter((number) => number.countryCode === countryCode);
  }

  async provisionNumber(input: RentalProvisionInput): Promise<RentalProvisionResult> {
    const skuId = input.providerSkuId?.trim();
    if (!skuId) {
      throw new DidwwError('VALIDATION_FAILED', 'Le sku_id DIDWW est requis pour provisionner ce numéro.');
    }
    if (!input.providerNumberId.trim()) {
      throw new DidwwError('VALIDATION_FAILED', 'Le DID disponible DIDWW est requis.');
    }

    // Order directly against the available DID: DIDWW requires at most one of
    // qty / did_reservation_id / available_did_id, and VNumber already holds the
    // local reservation. Polling then follows GET /orders/{id}.
    const order = await this.createOrder({
      skuId,
      availableDidId: input.providerNumberId,
      billingCyclesCount: input.termMonths,
      externalReferenceId: input.customerReference,
    });
    return this.toProvisionResult(order, input.phoneE164);
  }

  async getProvisionStatus(input: RentalProvisionStatusInput): Promise<RentalProvisionStatusResult> {
    const order = await this.getOrder(input.providerOrderId);
    if (order.status === 'canceled') {
      return {
        provider: this.name,
        providerOrderId: order.id,
        providerDidId: null,
        phoneE164: input.phoneE164,
        status: 'FAILED',
        periodStart: null,
        periodEnd: null,
        failureCode: 'PROVIDER_CANCELED',
      };
    }
    if (order.status !== 'completed') {
      return {
        provider: this.name,
        providerOrderId: order.id,
        providerDidId: null,
        phoneE164: input.phoneE164,
        status: 'PENDING',
        periodStart: null,
        periodEnd: null,
        failureCode: null,
      };
    }

    const did = await this.findDidByNumber(input.phoneE164);
    if (!did) {
      // The order completed but the DID list is not consistent yet; keep polling.
      return {
        provider: this.name,
        providerOrderId: order.id,
        providerDidId: null,
        phoneE164: input.phoneE164,
        status: 'PENDING',
        periodStart: null,
        periodEnd: null,
        failureCode: null,
      };
    }
    const period = periodFromOrder(order);
    return {
      provider: this.name,
      providerOrderId: order.id,
      providerDidId: did.id,
      phoneE164: did.number ?? input.phoneE164,
      status: 'ACTIVE',
      periodStart: period.start,
      periodEnd: period.end,
      failureCode: null,
    };
  }

  async configureInboundSms(providerDidId: string, trunkId: string): Promise<void> {
    if (!providerDidId.trim() || !trunkId.trim()) {
      throw new DidwwError('VALIDATION_FAILED', 'Un DID et un trunk SMS DIDWW sont requis.');
    }
    await this.updateDid(providerDidId, { smsTrunkId: trunkId.trim() });
  }

  /**
   * Envoie un SMS sortant via l'API DIDWW Outbound Messages.
   * Utilise Basic Auth avec les identifiants du trunk HTTP OUT (distincts de l'API key OAuth2).
   * Endpoint sandbox : https://sms-out-sandbox.didww.com/outbound_messages
   * Endpoint production : https://sms-out.didww.com/outbound_messages
   */
  async sendSms(input: { providerDidId: string; toE164: string; body: string }): Promise<{ providerRef: string }> {
    const username = this.smsOutUsername;
    const password = this.smsOutPassword;
    if (!username || !password) {
      throw new DidwwError('NOT_CONFIGURED', 'Les identifiants SMS OUT DIDWW ne sont pas configurés.');
    }
    const baseUrl = this.smsOutBaseUrl;
    const url = new URL(`${baseUrl}/outbound_messages`);
    const payload = {
      data: {
        type: 'outbound_messages',
        attributes: {
          destination: input.toE164,
          source: input.providerDidId,
          content: input.body,
        },
      },
    };
    const auth = Buffer.from(`${username}:${password}`).toString('base64');
    const response = await this.fetchWithTimeout(url, {
      method: 'POST',
      headers: {
        Accept: JSON_API_CONTENT_TYPE,
        'Content-Type': JSON_API_CONTENT_TYPE,
        Authorization: `Basic ${auth}`,
      },
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      throw await this.httpError(response, url);
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new DidwwError('INVALID_RESPONSE', 'DIDWW a renvoyé une réponse illisible.');
    }
    if (!isRecord(body) || !isRecord(body.data) || typeof body.data.id !== 'string') {
      throw new DidwwError('INVALID_RESPONSE', 'DIDWW a renvoyé une réponse inattendue.');
    }
    return { providerRef: body.data.id };
  }

  private async toProvisionResult(order: DidwwOrder, phoneE164: string): Promise<RentalProvisionResult> {
    if (order.status === 'canceled') {
      throw new DidwwError('PROVISIONING_FAILED', 'DIDWW a annulé la commande de provisionnement.');
    }
    if (order.status !== 'completed') {
      return {
        provider: this.name,
        providerOrderId: order.id,
        providerDidId: null,
        phoneE164,
        status: 'PENDING',
        periodStart: null,
        periodEnd: null,
      };
    }
    const did = await this.findDidByNumber(phoneE164);
    if (!did) {
      return {
        provider: this.name,
        providerOrderId: order.id,
        providerDidId: null,
        phoneE164,
        status: 'PENDING',
        periodStart: null,
        periodEnd: null,
      };
    }
    const period = periodFromOrder(order);
    return {
      provider: this.name,
      providerOrderId: order.id,
      providerDidId: did.id,
      phoneE164: did.number ?? phoneE164,
      status: 'ACTIVE',
      periodStart: period.start,
      periodEnd: period.end,
    };
  }

  /** DIDWW stores numbers without `+`; compare both normalised forms. */
  private async findDidByNumber(phoneE164: string): Promise<DidwwDid | null> {
    const number = phoneE164.trim().replace(/^\+/, '');
    if (!number) return null;
    const dids = await this.listDids({ number });
    return dids.find((did) => did.number === number || did.number === phoneE164) ?? null;
  }

  async releaseNumber(providerDidId: string, _scenario?: string): Promise<void> {
    const id = providerDidId.trim();
    if (!id) {
      throw new DidwwError('VALIDATION_FAILED', 'L’identifiant du DID DIDWW est requis pour libérer le numéro.');
    }
    // `terminated: true` cancels the DID at the next billing boundary; DIDWW
    // keeps the number reserved for the account until the current cycle ends.
    await this.updateDid(id, { terminated: true });
  }

  /**
   * `POST /v3/did_reservations` — reserves one available DID before ordering.
   * Requires the `full` scope and specific-number selection enabled (B-004).
   */
  async reserveDid(input: DidwwReserveInput): Promise<DidwwReservation> {
    const availableDidId = input.availableDidId.trim();
    if (!availableDidId) {
      throw new DidwwError('VALIDATION_FAILED', 'L’identifiant du DID disponible est requis.');
    }
    const attributes: Record<string, unknown> = {};
    if (input.description !== undefined) attributes.description = input.description;
    const body = await this.sendJson(this.endpoint('/did_reservations'), 'POST', {
      data: {
        type: 'did_reservations',
        attributes,
        relationships: {
          available_did: { data: { type: 'available_dids', id: availableDidId } },
        },
      },
    });
    return parseReservation(body);
  }

  /** `GET /v3/did_reservations/{id}` — tracks a reservation until it is ordered or deleted. */
  async getDidReservation(id: string, options: { includeAvailableDid?: boolean } = {}): Promise<DidwwReservation> {
    const url = this.endpoint(`/did_reservations/${encodeURIComponent(id)}`);
    if (options.includeAvailableDid) url.searchParams.set('include', 'available_did');
    const body = await this.sendJson(url, 'GET');
    return parseReservation(body);
  }

  /** `DELETE /v3/did_reservations/{id}` — releases a reservation that will not be ordered. */
  async deleteDidReservation(id: string): Promise<void> {
    await this.sendEmpty(this.endpoint(`/did_reservations/${encodeURIComponent(id)}`), 'DELETE');
  }

  /**
   * `POST /v3/orders` — creates a DID order. Back-ordering is refused by
   * default so an out-of-stock request can never silently provision another
   * number than the one the customer saw.
   */
  async createOrder(input: DidwwCreateOrderInput): Promise<DidwwOrder> {
    const skuId = input.skuId.trim();
    if (!skuId) {
      throw new DidwwError('VALIDATION_FAILED', 'Le sku_id DIDWW est requis pour créer une commande.');
    }
    const selectors = [input.qty !== undefined, input.didReservationId !== undefined, input.availableDidId !== undefined]
      .filter(Boolean).length;
    if (selectors > 1) {
      throw new DidwwError('VALIDATION_FAILED', 'Une commande DIDWW accepte au plus un de qty, did_reservation_id ou available_did_id.');
    }

    const itemAttributes: Record<string, unknown> = { sku_id: skuId };
    if (input.qty !== undefined) itemAttributes.qty = input.qty;
    if (input.didReservationId !== undefined) itemAttributes.did_reservation_id = input.didReservationId;
    if (input.availableDidId !== undefined) itemAttributes.available_did_id = input.availableDidId;
    if (input.billingCyclesCount !== undefined && input.billingCyclesCount !== null) {
      itemAttributes.billing_cycles_count = input.billingCyclesCount;
    }

    const attributes: Record<string, unknown> = {
      allow_back_ordering: input.allowBackOrdering ?? false,
      items: [{ type: 'did_order_items', attributes: itemAttributes }],
    };
    if (input.callbackUrl) {
      attributes.callback_url = input.callbackUrl;
      attributes.callback_method = input.callbackMethod ?? 'post';
    }
    if (input.externalReferenceId) {
      attributes.external_reference_id = input.externalReferenceId.slice(0, 100);
    }

    const body = await this.sendJson(this.endpoint('/orders'), 'POST', { data: { type: 'orders', attributes } });
    return parseOrder(body);
  }

  /** `GET /v3/orders/{id}` — polls an order until it completes or is canceled. */
  async getOrder(id: string): Promise<DidwwOrder> {
    const body = await this.sendJson(this.endpoint(`/orders/${encodeURIComponent(id)}`), 'GET');
    return parseOrder(body);
  }

  /** `DELETE /v3/orders/{id}` — cancels a still-pending provider order. */
  async cancelOrder(id: string): Promise<void> {
    await this.sendEmpty(this.endpoint(`/orders/${encodeURIComponent(id)}`), 'DELETE');
  }

  /** `GET /v3/dids` — one scalar filter per call; the docs give no array syntax. */
  async listDids(filter: DidwwDidFilter = {}): Promise<DidwwDid[]> {
    const params = new URLSearchParams();
    if (filter.id) params.set('filter[id]', filter.id);
    if (filter.number) params.set('filter[number]', filter.number);
    if (filter.terminated !== undefined) params.set('filter[terminated]', String(filter.terminated));
    const page = await this.getAll('/dids', params);
    return page.resources
      .map((resource) => parseDid(resource))
      .filter((did): did is DidwwDid => did !== null);
  }

  /** `PATCH /v3/dids/{id}` — terminate, renew, describe, or route a purchased DID. */
  async updateDid(id: string, patch: DidwwUpdateDidInput): Promise<DidwwDid> {
    if ((patch.smsTrunkId !== undefined && patch.smsTrunkId !== null) && (patch.smsTrunkGroupId !== undefined && patch.smsTrunkGroupId !== null)) {
      throw new DidwwError('VALIDATION_FAILED', 'Un DID DIDWW est routé vers un trunk SMS ou un groupe, jamais les deux.');
    }
    const attributes: Record<string, unknown> = {};
    if (patch.terminated !== undefined) attributes.terminated = patch.terminated;
    if (patch.description !== undefined) attributes.description = patch.description;
    if (patch.billingCyclesCount !== undefined) attributes.billing_cycles_count = patch.billingCyclesCount;
    if (patch.capacityLimit !== undefined) attributes.capacity_limit = patch.capacityLimit;

    const relationships: Record<string, unknown> = {};
    if (patch.smsTrunkId !== undefined) {
      relationships.sms_trunk = { data: patch.smsTrunkId === null ? null : { type: 'sms_trunks', id: patch.smsTrunkId } };
    }
    if (patch.smsTrunkGroupId !== undefined) {
      relationships.sms_trunk_group = { data: patch.smsTrunkGroupId === null ? null : { type: 'sms_trunk_groups', id: patch.smsTrunkGroupId } };
    }

    const data: Record<string, unknown> = { id, type: 'dids', attributes };
    if (Object.keys(relationships).length > 0) data.relationships = relationships;

    const body = await this.sendJson(this.endpoint(`/dids/${encodeURIComponent(id)}`), 'PATCH', { data });
    const resource = asResource(body.data);
    const parsed = resource ? parseDid(resource) : null;
    if (!parsed) throw new DidwwError('INVALID_RESPONSE', 'DIDWW a renvoyé un DID illisible.');
    return parsed;
  }

  /** `GET /v3/balance` — amounts are strings without a documented currency. */
  async getBalance(): Promise<DidwwBalance> {
    const body = await this.sendJson(this.endpoint('/balance'), 'GET');
    const data = asResource(body.data);
    const attributes = data && isRecord(data.attributes) ? data.attributes : undefined;
    return {
      balance: readString(attributes?.balance) ?? null,
      credit: readString(attributes?.credit) ?? null,
      totalBalance: readString(attributes?.total_balance) ?? null,
    };
  }

  /** `GET /v3/sms_trunks` — inbound capability is the provider's own `allow_in` flag. */
  async listSmsTrunks(): Promise<DidwwSmsTrunk[]> {
    const page = await this.getAll('/sms_trunks', new URLSearchParams());
    return page.resources
      .map((resource) => parseSmsTrunk(resource))
      .filter((trunk): trunk is DidwwSmsTrunk => trunk !== null);
  }

  /**
   * Verifies `X-DIDWW-Signature`: hex HMAC-SHA1 of the normalized callback URL
   * followed by the sorted `name+value` payload, keyed with the callback
   * secret. Fails closed when no secret is configured or the header is absent.
   */
  verifyWebhook(input: DidwwWebhookInput): boolean {
    if (!this.callbackSecret || !input.signature) return false;

    let url: URL;
    try {
      url = new URL(input.url);
    } catch {
      return false;
    }
    const normalizedUrl = normalizeCallbackUrl(url);

    let fields = input.fields;
    if (input.fromQuery && input.callbackUrl) {
      const configured = new Set<string>();
      try {
        for (const name of new URL(input.callbackUrl).searchParams.keys()) configured.add(name);
      } catch {
        return false;
      }
      fields = Object.fromEntries(Object.entries(fields).filter(([name]) => !configured.has(name)));
    }

    const normalizedPayload = normalizeFields(fields);

    const expected = createHmac('sha1', this.callbackSecret).update(`${normalizedUrl}${normalizedPayload}`).digest('hex');
    const provided = input.signature.trim().toLowerCase();
    if (provided.length !== expected.length) return false;
    return timingSafeEqual(Buffer.from(provided), Buffer.from(expected));
  }

  private endpoint(path: string): URL {
    return new URL(`${this.apiBaseUrl}${path}`);
  }

  private async fetchCountryIndex(): Promise<{
    countries: RentalCountry[];
    byProviderId: Map<string, string>;
  }> {
    const page = await this.getAll('/countries', new URLSearchParams());
    const byProviderId = new Map<string, string>();
    const byCode = new Map<string, RentalCountry>();

    for (const resource of page.resources) {
      const attributes = isRecord(resource.attributes) ? resource.attributes : undefined;
      const iso = readString(attributes?.iso)?.trim().toUpperCase();
      const name = readString(attributes?.name)?.trim();
      const rawPrefix = attributes?.prefix;
      const prefix = (typeof rawPrefix === 'number' ? String(rawPrefix) : readString(rawPrefix))?.replace(/\D/g, '');
      if (!iso || !/^[A-Z]{2}$/.test(iso) || !name) continue;
      if (!byCode.has(iso)) {
        byCode.set(iso, {
          code: iso,
          name,
          callingCode: prefix ? `+${prefix}` : '',
        });
      }
      byProviderId.set(resource.id as string, iso);
    }

    const countries = [...byCode.values()].sort((left, right) => left.code.localeCompare(right.code));
    return { countries, byProviderId };
  }

  private async getAll(
    path: string,
    params: URLSearchParams,
  ): Promise<{ resources: JsonApiResource[]; included: JsonApiResource[] }> {
    const base = new URL(`${this.apiBaseUrl}${path}`);
    base.search = params.toString();
    const seen = new Set<string>();
    const resources: JsonApiResource[] = [];
    const included: JsonApiResource[] = [];
    let url: URL | null = base;

    for (let pageNumber = 0; pageNumber < MAX_PAGES && url; pageNumber += 1) {
      seen.add(url.toString());
      const body = await this.requestJson(url);
      const data = body.data;
      const dataItems = Array.isArray(data) ? data : data === undefined ? [] : [data];
      for (const item of dataItems) {
        const resource = asResource(item);
        if (resource) resources.push(resource);
      }
      const rawIncluded = body.included;
      if (Array.isArray(rawIncluded)) {
        for (const item of rawIncluded) {
          const resource = asResource(item);
          if (resource) included.push(resource);
        }
      }

      const links = isRecord(body.links) ? body.links : undefined;
      const next = links ? readString(links.next) : undefined;
      url = next ? this.resolveNext(next, base) : null;
      if (url && seen.has(url.toString())) url = null;
    }

    if (url) {
      // Never treat a truncated pagination as a complete inventory: that would
      // let the sync mark real numbers unavailable.
      throw new DidwwError('INVALID_RESPONSE', 'DIDWW a renvoyé trop de pages pour cette ressource.');
    }

    return { resources, included };
  }

  private resolveNext(value: string, base: URL): URL | null {
    let candidate: URL;
    try {
      candidate = new URL(value, base);
    } catch {
      return null;
    }
    const root = new URL(this.apiBaseUrl);
    if (!withinApiPath(root, candidate)) return null;
    const relative = candidate.pathname.slice(root.pathname.length);
    return new URL(`${this.apiBaseUrl}${relative}${candidate.search}`);
  }

  private async requestJson(url: URL): Promise<Record<string, unknown>> {
    const body = await this.sendJson(url, 'GET');
    return body;
  }

  /** Sends one request with a fresh-or-renewed bearer token; retries once on 401. */
  private async send(
    url: URL,
    init: { method: 'GET' | 'POST' | 'PATCH' | 'DELETE'; headers?: Record<string, string>; body?: string },
  ): Promise<Record<string, unknown> | null> {
    let token = await this.getToken();

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await this.fetchWithTimeout(url, {
        method: init.method,
        headers: {
          Accept: JSON_API_CONTENT_TYPE,
          ...(init.body !== undefined ? { 'Content-Type': JSON_API_CONTENT_TYPE } : {}),
          ...init.headers,
          Authorization: `Bearer ${token}`,
        },
        ...(init.body !== undefined ? { body: init.body } : {}),
      });

      if (response.status === 401 && attempt === 0) {
        this.token = null;
        token = await this.getToken();
        continue;
      }
      if (!response.ok) throw await this.httpError(response, url);
      if (response.status === 204) return null;

      let body: unknown;
      try {
        body = await response.json();
      } catch {
        throw new DidwwError('INVALID_RESPONSE', 'DIDWW a renvoyé une réponse illisible.');
      }
      if (!isRecord(body)) {
        throw new DidwwError('INVALID_RESPONSE', 'DIDWW a renvoyé une réponse inattendue.');
      }
      return body;
    }

    throw new DidwwError('INVALID_TOKEN', 'Le jeton DIDWW a été refusé.');
  }

  private async sendJson(url: URL, method: 'GET' | 'POST' | 'PATCH', payload?: unknown): Promise<Record<string, unknown>> {
    const body = await this.send(url, {
      method,
      ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
    });
    if (!body) {
      throw new DidwwError('INVALID_RESPONSE', 'DIDWW a renvoyé une réponse vide inattendue.');
    }
    return body;
  }

  private async sendEmpty(url: URL, method: 'DELETE'): Promise<void> {
    await this.send(url, { method });
  }

  private async getToken(): Promise<string> {
    if (this.token && this.now() < this.token.expiresAt) return this.token.value;

    if (!this.tokenPromise) {
      this.tokenPromise = (async () => {
        try {
          const token = await this.mintToken();
          this.token = token;
          return token;
        } finally {
          this.tokenPromise = null;
        }
      })();
    }

    return (await this.tokenPromise).value;
  }

  private async mintToken(): Promise<CachedToken> {
    if (!this.isConfigured()) {
      throw new DidwwError(
        'NOT_CONFIGURED',
        'DIDWW n’est pas configuré : renseignez DIDWW_API_KEY côté serveur.',
      );
    }

    const response = await this.fetchWithTimeout(new URL(this.authUrl), {
      method: 'POST',
      headers: {
        'Api-Key': this.currentApiKey(),
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        aud: TOKEN_AUDIENCE,
        api_version: API_VERSION,
        scope: this.scope,
      }),
    });

    if (!response.ok) {
      if (response.status === 401) {
        throw new DidwwError('AUTH_FAILED', 'DIDWW a refusé la clé API.');
      }
      if (response.status === 429) {
        throw new DidwwError(
          'RATE_LIMITED',
          'DIDWW limite les demandes de jeton.',
          true,
          retryAfterSeconds(response),
        );
      }
      throw new DidwwError('AUTH_FAILED', 'DIDWW n’a pas pu délivrer de jeton.');
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new DidwwError('INVALID_RESPONSE', 'DIDWW a renvoyé un jeton illisible.');
    }
    if (!isRecord(body)) {
      throw new DidwwError('INVALID_RESPONSE', 'DIDWW a renvoyé un jeton inattendu.');
    }

    const value = readString(body.access_token);
    const expiresIn = readNumber(body.expires_in);
    if (!value || !expiresIn || expiresIn <= 0) {
      throw new DidwwError('INVALID_RESPONSE', 'DIDWW a renvoyé un jeton incomplet.');
    }

    const lifetime = Math.floor(expiresIn);
    const safety = Math.min(this.tokenSafetySeconds, Math.floor(lifetime / 2));
    return { value, expiresAt: this.now() + (lifetime - safety) * 1000 };
  }

  private async fetchWithTimeout(url: URL, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(url, { ...init, signal: controller.signal });
    } catch {
      throw new DidwwError('PROVIDER_UNAVAILABLE', 'DIDWW est injoignable.', true);
    } finally {
      clearTimeout(timer);
    }
  }

  private async httpError(response: Response, url: URL): Promise<DidwwError> {
    // Drain the body so the connection can be reused; its content is never
    // surfaced because it may echo request context.
    const raw = await response.text().catch(() => '');
    let errorBody: unknown = null;
    if (raw) {
      try {
        errorBody = JSON.parse(raw);
      } catch {
        errorBody = null;
      }
    }

    if (response.status === 400) {
      const balance = readInsufficientBalance(errorBody);
      if (balance) {
        return new DidwwError(
          'INSUFFICIENT_BALANCE',
          'Le solde DIDWW ne couvre pas cette commande.',
          false,
          undefined,
          balance,
        );
      }
      return new DidwwError('PROVIDER_ERROR', 'DIDWW a rejeté la requête.');
    }
    if (response.status === 401) {
      return new DidwwError('INVALID_TOKEN', 'Le jeton DIDWW a été refusé.');
    }
    if (response.status === 403) {
      if (url.pathname.includes('/available_dids')) {
        return new DidwwError(
          'AVAILABLE_DIDS_DISABLED',
          'La sélection de DIDs DIDWW n’est pas activée pour ce compte (B-004).',
        );
      }
      const wwwAuth = response.headers.get('www-authenticate') ?? '';
      if (wwwAuth.includes('insufficient_scope')) {
        return new DidwwError(
          'FORBIDDEN',
          'Le jeton DIDWW n’a pas le scope requis pour cette opération.',
        );
      }
      return new DidwwError('FORBIDDEN', 'DIDWW a refusé cette opération pour ce compte.');
    }
    if (response.status === 404) {
      return new DidwwError('NOT_FOUND', 'La ressource DIDWW demandée est introuvable.');
    }
    if (response.status === 422) {
      return new DidwwError('VALIDATION_FAILED', 'DIDWW a refusé cette opération (validation).');
    }
    if (response.status === 429) {
      return new DidwwError(
        'RATE_LIMITED',
        'DIDWW limite les demandes pour ce compte.',
        true,
        retryAfterSeconds(response),
      );
    }
    if (response.status >= 500) {
      return new DidwwError('PROVIDER_UNAVAILABLE', 'DIDWW est temporairement indisponible.', true);
    }
    return new DidwwError('PROVIDER_ERROR', 'DIDWW a renvoyé une erreur inattendue.');
  }
}

/** Extracts the Insufficient Balance Error Object meta without echoing the body. */
function readInsufficientBalance(errorBody: unknown): Record<string, string> | null {
  if (!isRecord(errorBody) || !Array.isArray(errorBody.errors)) return null;
  for (const entry of errorBody.errors) {
    if (!isRecord(entry) || !isRecord(entry.meta)) continue;
    const totalCost = readString(entry.meta.total_cost);
    const availableBalance = readString(entry.meta.available_balance);
    if (totalCost !== undefined || availableBalance !== undefined) {
      const details: Record<string, string> = {};
      if (totalCost !== undefined) details.totalCost = totalCost;
      if (availableBalance !== undefined) details.availableBalance = availableBalance;
      return details;
    }
  }
  return null;
}

function parseReservation(body: Record<string, unknown>): DidwwReservation {
  const data = asResource(body.data);
  if (!data) throw new DidwwError('INVALID_RESPONSE', 'DIDWW a renvoyé une réservation illisible.');
  const attributes = isRecord(data.attributes) ? data.attributes : undefined;
  const included = Array.isArray(body.included) ? body.included.map(asResource).filter((r): r is JsonApiResource => r !== null) : [];
  const index = includedIndex(included);
  const availableDidId = relationshipId(data, 'available_did');
  const availableDidResource = availableDidId ? index.get(`available_dids:${availableDidId}`) : undefined;
  const availableDidNumber = availableDidResource ? readString(availableDidResource.attributes && isRecord(availableDidResource.attributes) ? availableDidResource.attributes.number : undefined) ?? null : null;
  const meta = isRecord(body.meta) ? body.meta : undefined;
  return {
    id: data.id as string,
    availableDidId: availableDidId ?? null,
    availableDidNumber,
    expiresAt: parseDate(readString(attributes?.expires_at)),
    createdAt: parseDate(readString(attributes?.created_at)),
    description: readString(attributes?.description) ?? null,
    availableCount: readNumber(meta?.available_count) ?? null,
  };
}

function parseOrder(body: Record<string, unknown>): DidwwOrder {
  const data = asResource(body.data);
  if (!data) throw new DidwwError('INVALID_RESPONSE', 'DIDWW a renvoyé une commande illisible.');
  const attributes = isRecord(data.attributes) ? data.attributes : undefined;
  const rawStatus = readString(attributes?.status);
  const status: DidwwOrderStatus = rawStatus === 'pending' || rawStatus === 'completed' || rawStatus === 'canceled'
    ? rawStatus
    : 'UNKNOWN';
  const rawMethod = readString(attributes?.callback_method);
  const items = Array.isArray(attributes?.items) ? attributes.items : [];
  return {
    id: data.id as string,
    reference: readString(attributes?.reference) ?? null,
    externalReferenceId: readString(attributes?.external_reference_id) ?? null,
    amount: readString(attributes?.amount) ?? null,
    status,
    description: readString(attributes?.description) ?? null,
    callbackUrl: readString(attributes?.callback_url) ?? null,
    callbackMethod: rawMethod === 'post' || rawMethod === 'get' ? rawMethod : null,
    createdAt: parseDate(readString(attributes?.created_at)),
    items: items.map((item): DidwwOrderItem => {
      if (!isRecord(item)) return emptyOrderItem('UNKNOWN');
      const type = readString(item.type) ?? 'UNKNOWN';
      const itemAttributes = isRecord(item.attributes) ? item.attributes : undefined;
      return {
        type,
        qty: readNumber(itemAttributes?.qty) ?? null,
        nrc: readString(itemAttributes?.nrc) ?? null,
        mrc: readString(itemAttributes?.mrc) ?? null,
        setupPrice: readString(itemAttributes?.setup_price) ?? null,
        monthlyPrice: readString(itemAttributes?.monthly_price) ?? null,
        billedFrom: readString(itemAttributes?.billed_from) ?? null,
        billedTo: readString(itemAttributes?.billed_to) ?? null,
        didGroupId: readString(itemAttributes?.did_group_id) ?? null,
      };
    }),
  };
}

function emptyOrderItem(type: string): DidwwOrderItem {  return {
    type,
    qty: null,
    nrc: null,
    mrc: null,
    setupPrice: null,
    monthlyPrice: null,
    billedFrom: null,
    billedTo: null,
    didGroupId: null,
  };
}

function parseDid(resource: JsonApiResource): DidwwDid | null {
  const attributes = isRecord(resource.attributes) ? resource.attributes : undefined;
  if (attributes === undefined) return null;
  return {
    id: resource.id as string,
    number: readString(attributes.number) ?? null,
    blocked: readBoolean(attributes.blocked) ?? null,
    terminated: readBoolean(attributes.terminated) ?? null,
    awaitingRegistration: readBoolean(attributes.awaiting_registration) ?? null,
    capacityLimit: readNumber(attributes.capacity_limit) ?? null,
    billingCyclesCount: readNumber(attributes.billing_cycles_count) ?? null,
    expiresAt: parseDate(readString(attributes.expires_at)),
    createdAt: parseDate(readString(attributes.created_at)),
    description: readString(attributes.description) ?? null,
    smsTrunkId: relationshipId(resource, 'sms_trunk') ?? null,
    smsTrunkGroupId: relationshipId(resource, 'sms_trunk_group') ?? null,
  };
}

function parseSmsTrunk(resource: JsonApiResource): DidwwSmsTrunk | null {
  const attributes = isRecord(resource.attributes) ? resource.attributes : undefined;
  if (attributes === undefined) return null;
  const configuration = isRecord(attributes.configuration) ? attributes.configuration : undefined;
  return {
    id: resource.id as string,
    name: readString(attributes.name) ?? null,
    blocked: readBoolean(attributes.blocked) ?? null,
    allowInbound: readBoolean(attributes.allow_in) ?? null,
    configurationType: readString(configuration?.type) ?? null,
  };
}

function periodFromOrder(order: DidwwOrder): { start: Date | null; end: Date | null } {
  for (const item of order.items) {
    const start = parseDate(item.billedFrom ?? undefined);
    const end = parseDate(item.billedTo ?? undefined);
    if (start && end) return { start, end };
  }
  return { start: null, end: null };
}

function parseDate(value: string | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** Sorts field names case-sensitively and concatenates `name+value` with no delimiter. */
function normalizeFields(fields: Record<string, string>): string {
  return Object.keys(fields)
    .sort()
    .map((name) => `${name}${fields[name]}`)
    .join('');
}

/** Makes the default port explicit, as required by the DIDWW signature scheme. */
function normalizeCallbackUrl(url: URL): string {
  const port = url.port !== '' ? url.port : url.protocol === 'https:' ? '443' : '80';
  return `${url.protocol}//${url.hostname}:${port}${url.pathname}${url.search}${url.hash}`;
}

function retryAfterSeconds(response: Response): number | undefined {
  const value = response.headers.get('retry-after');
  if (!value) return undefined;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : undefined;
}

function timeoutFromEnv(): number {
  const raw = Number(process.env.DIDWW_TIMEOUT_SECONDS);
  if (Number.isFinite(raw) && raw >= 5 && raw <= 120) return Math.floor(raw * 1000);
  return DEFAULT_TIMEOUT_MS;
}

import { providerCountryName, resolveCountryCode } from './country-map.js';
import { parseProviderAmount, slugifyAppName } from './catalog-normalize.js';
import type {
  InstantApp,
  InstantCancelResult,
  InstantCountry,
  InstantHistoryFilter,
  InstantHistoryOrder,
  InstantHistoryStatus,
  InstantNumber,
  InstantNumberPort,
  InstantNumberRequest,
  InstantSmsResult,
} from '../ports/instant-number.port.js';

/**
 * PVACodes — fournisseur de numéros temporaires (VNumber Instant).
 *
 * Contrat vérifié dans `docs/PROVIDER_NOTES.md` §1 et l'OpenAPI officiel
 * (`https://pvacodes.com/openapi.json`, revu le 2026-12-07) :
 * - `GET {base}?do=<action>&key=<clé>` ; la clé voyage dans l'URL.
 * - Enveloppe `{ status: { code, message }, data, id }`.
 * - `1000` = succès.
 *
 * Sécurité : la clé ne doit jamais apparaître dans un log, une erreur, une
 * réponse d'API ou une exception. Ce module ne construit donc jamais de message
 * à partir de l'URL complète et expose `redactPvacodesUrl` pour les rares
 * endroits qui doivent afficher une URL.
 *
 * Périmètre M5-01 : catalogue, commande, interrogation du code, annulation,
 * historique et erreurs stables. Le polling et le provisionnement sont
 * orchestrés par M5-02 ; cet adaptateur ne fait qu'un appel provider par action.
 */

export type PvacodesErrorCode =
  | 'NOT_CONFIGURED'
  | 'INVALID_KEY'
  | 'INSUFFICIENT_BALANCE'
  | 'SERVICE_UNAVAILABLE'
  | 'INVALID_PARAMETERS'
  | 'OUT_OF_STOCK'
  | 'REFUSED'
  | 'RATE_LIMITED'
  | 'PROVIDER_ERROR'
  | 'NOT_IMPLEMENTED';

export class PvacodesError extends Error {
  constructor(
    readonly code: PvacodesErrorCode,
    message: string,
    readonly retryable = false,
  ) {
    super(message);
    this.name = 'PvacodesError';
  }
}

export interface PvacodesOptions {
  apiKey?: string;
  /** D-017: sync secret resolver (stored credentials first, env fallback). */
  resolveSecret?: (variable: string) => string;
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  cacheTtlMs?: number;
  /** Devise du prix catalogue quand `get_apps` n'en renvoie pas. */
  catalogCurrency?: string;
  now?: () => number;
  /** Injectable timer so retry/backoff tests never wait in real time. */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable jitter source; must return a number in [0, 1). */
  random?: () => number;
}

const DEFAULT_BASE_URL = 'https://beta.pvacodes.com/app/api.php';
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_CACHE_TTL_MS = 5 * 60_000;

const PROVIDER_CODES: Record<string, { code: PvacodesErrorCode; retryable: boolean }> = {
  '1001': { code: 'PROVIDER_ERROR', retryable: false },
  '1002': { code: 'INVALID_KEY', retryable: false },
  '1003': { code: 'INSUFFICIENT_BALANCE', retryable: false },
  '1004': { code: 'SERVICE_UNAVAILABLE', retryable: true },
  '1005': { code: 'INVALID_PARAMETERS', retryable: false },
  '2000': { code: 'OUT_OF_STOCK', retryable: false },
  '2001': { code: 'REFUSED', retryable: false },
  '2002': { code: 'INSUFFICIENT_BALANCE', retryable: false },
  '2003': { code: 'RATE_LIMITED', retryable: true },
  '429': { code: 'RATE_LIMITED', retryable: true },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Masks the `key` query parameter of any PVACodes URL before it is printed. */
export function redactPvacodesUrl(value: string): string {
  return value.replace(/([?&]key=)[^&\s]*/gi, '$1***');
}

function isoCurrency(value: string): string {
  const currency = value.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(currency) ? currency : 'EUR';
}

function asText(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function asDate(value: unknown): Date | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function mapHistoryStatus(raw: string | null, code: string | null): InstantHistoryStatus {
  if (code) return 'RECEIVED';
  const value = (raw ?? '').toLowerCase();
  if (!value) return 'UNKNOWN';
  if (/(cancel|annul)/.test(value)) return 'CANCELLED';
  if (/(expire|timeout|timed out)/.test(value)) return 'EXPIRED';
  if (/(received|success|complete|done|delivered)/.test(value)) return 'RECEIVED';
  if (/(pending|wait|active|open|process|created)/.test(value)) return 'PENDING';
  return 'UNKNOWN';
}

/**
 * `get_history` row shape is not described beyond "array". Normalise only
 * fields we can recognise and never invent a missing value.
 */
function normalizeHistoryOrder(row: unknown): InstantHistoryOrder | null {
  if (!isRecord(row)) return null;
  const code = asText(row.code) ?? asText(row.sms);
  const explicitCountry = asText(row.country_code) ?? asText(row.countryCode) ?? asText(row.country);
  let countryCode: string | null = null;
  if (explicitCountry) {
    countryCode = resolveCountryCode(explicitCountry)
      ?? (/^[A-Za-z]{2}$/.test(explicitCountry) ? explicitCountry.toUpperCase() : null);
  }

  return {
    providerOrderId: asText(row.id) ?? asText(row.number_id) ?? asText(row.order_id),
    phoneE164: asText(row.number) ?? asText(row.phone) ?? asText(row.phone_number),
    countryCode,
    appName: asText(row.app) ?? asText(row.app_name) ?? asText(row.service),
    status: mapHistoryStatus(asText(row.status) ?? asText(row.state), code),
    code,
    createdAt: asDate(row.created_at ?? row.createdAt ?? row.date ?? row.created),
  };
}

export class PvacodesAdapter implements InstantNumberPort {
  readonly name = 'pvacodes';
  private readonly apiKey: string;
  private readonly resolveSecret?: (variable: string) => string;
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly catalogCurrency: string;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly cache = new Map<string, { expiresAt: number; value: unknown }>();

  constructor(options: PvacodesOptions = {}) {
    this.apiKey = options.apiKey ?? process.env.PVACODES_API_KEY ?? '';
    this.resolveSecret = options.resolveSecret;
    this.baseUrl = (options.baseUrl ?? process.env.PVACODES_BASE_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.catalogCurrency = isoCurrency(options.catalogCurrency ?? process.env.PVACODES_CATALOG_CURRENCY ?? 'EUR');
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.random = options.random ?? Math.random;
  }

  isConfigured(): boolean {
    return Boolean(this.currentApiKey() && this.baseUrl);
  }

  /** Stored credential (D-017) first, then the captured environment key. */
  private currentApiKey(): string {
    if (this.resolveSecret) return this.resolveSecret('PVACODES_API_KEY');
    return this.apiKey;
  }

  clearCache(): void {
    this.cache.clear();
  }

  async getCountries(): Promise<InstantCountry[]> {
    const cached = this.readCache<InstantCountry[]>('countries');
    if (cached) return cached.map((country) => ({ ...country }));

    const body = await this.request('get_countries');
    if (!Array.isArray(body.data)) {
      throw new PvacodesError('PROVIDER_ERROR', 'PVACodes a renvoyé une liste de pays invalide.');
    }

    const byCode = new Map<string, InstantCountry>();
    for (const row of body.data) {
      if (!isRecord(row) || typeof row.name !== 'string' || !row.name.trim()) continue;
      const code = resolveCountryCode(row.name);
      if (!code || byCode.has(code)) continue;
      const providerName = row.name.trim().slice(0, 120);
      // PVACodes only returns a display name. `getCountries` maps every
      // recognised ISO-3166-1 name (not just the launch markets) and keeps the
      // exact provider spelling for the follow-up calls.
      byCode.set(code, { code, name: providerName, callingCode: '' });
    }

    const countries = [...byCode.values()];
    this.writeCache('countries', countries);
    return countries.map((country) => ({ ...country }));
  }

  private providerNameFor(countryCode: string, explicitName?: string): string {
    const code = countryCode.trim().toUpperCase();
    const fromCaller = explicitName?.trim();
    const providerName = (fromCaller ? fromCaller : null)
      ?? this.readCache<InstantCountry[]>('countries')?.find((country) => country.code === code)?.name
      ?? providerCountryName(code);
    if (!providerName) {
      throw new PvacodesError('INVALID_PARAMETERS', 'Pays inconnu chez PVACodes.');
    }
    return providerName;
  }

  async getApps(countryCode: string, countryName?: string): Promise<InstantApp[]> {
    const code = countryCode.trim().toUpperCase();
    // Prefer the exact spelling returned by `get_countries` (passed by the
    // sync or kept in cache); fall back to the ISO name only when cold.
    const providerName = this.providerNameFor(code, countryName);

    const cacheKey = `apps:${code}`;
    const cached = this.readCache<InstantApp[]>(cacheKey);
    if (cached) return cached.map((app) => ({ ...app }));

    const body = await this.request('get_apps', { country: providerName });
    if (!Array.isArray(body.data)) {
      throw new PvacodesError('PROVIDER_ERROR', 'PVACodes a renvoyé une liste de services invalide.');
    }

    const apps: InstantApp[] = [];
    for (const row of body.data) {
      if (!isRecord(row) || typeof row.name !== 'string' || !row.name.trim()) continue;
      const price = parseProviderAmount(row.price);
      if (!price) continue;
      const rowCurrency = typeof row.currency === 'string' ? isoCurrency(row.currency) : this.catalogCurrency;
      apps.push({
        id: `${code}:${slugifyAppName(row.name)}`,
        name: row.name.trim().slice(0, 120),
        price,
        currency: rowCurrency,
      });
    }

    this.writeCache(cacheKey, apps);
    return apps.map((app) => ({ ...app }));
  }

  async getPrice(countryCode: string, appName: string): Promise<{ amount: string; currency: string }> {
    const wanted = appName.trim().toLowerCase();
    const app = (await this.getApps(countryCode)).find((item) => item.name.toLowerCase() === wanted);
    if (!app) {
      throw new PvacodesError('INVALID_PARAMETERS', 'Service introuvable pour ce pays.');
    }
    return { amount: app.price, currency: app.currency };
  }

  async getBalance(): Promise<{ amount: string; currency: string | null }> {
    const body = await this.request('check_balance');
    const raw = isRecord(body.data) ? body.data.balance : body.data;
    const amount = parseProviderAmount(raw);
    if (!amount) {
      throw new PvacodesError('PROVIDER_ERROR', 'PVACodes a renvoyé un solde illisible.');
    }
    // `check_balance` ne documente pas la devise. On ne l'invente pas.
    return { amount, currency: null };
  }

  async requestNumber(input: InstantNumberRequest): Promise<InstantNumber> {
    const countryCode = input.countryCode.trim().toUpperCase();
    const providerName = this.providerNameFor(countryCode, input.countryName);

    const body = await this.requestWithRetry('get_number', { country: providerName, app: input.appName.trim() }, { retries: 0 });
    const data = isRecord(body.data) ? body.data : { number: body.data };
    const phone = typeof (data as any).number === 'string' ? (data as any).number
      : typeof body.data === 'string' ? body.data
      : null;
    const providerOrderId = body.id != null ? String(body.id) : (typeof (data as any).id === 'string' || typeof (data as any).id === 'number' ? String((data as any).id) : null);
    if (!phone || !providerOrderId) {
      throw new PvacodesError('PROVIDER_ERROR', 'PVACodes a renvoyé une réponse de commande invalide.');
    }

    let price = '0.00';
    let currency = this.catalogCurrency;
    try {
      const priced = await this.getPrice(countryCode, input.appName);
      price = priced.amount;
      currency = priced.currency;
    } catch {
      // Keep order creation possible; billing uses server-side quote, not this value.
    }

    return {
      provider: this.name,
      providerOrderId,
      phoneE164: phone.trim(),
      countryCode,
      appName: input.appName.trim(),
      price,
      currency,
      expiresAt: new Date(this.now() + 20 * 60_000),
    };
  }

  async getSms(providerOrderId: string, context?: string | { scenario?: string; countryCode?: string; countryName?: string; appName?: string; number?: string }): Promise<InstantSmsResult> {
    const ctx = typeof context === 'string' ? { scenario: context } : context;
    const countryCode = ctx?.countryCode?.trim().toUpperCase();
    const appName = ctx?.appName?.trim();
    const number = ctx?.number?.trim();
    if (!countryCode || !appName || !number) {
      return { providerOrderId, status: 'PENDING', code: null, receivedAt: null };
    }
    const providerName = this.providerNameFor(countryCode, ctx?.countryName);

    const body = await this.requestWithRetry('get_sms', { country: providerName, app: appName, number }, { retries: 2 });
    const raw = typeof body.data === 'string' ? body.data.trim()
      : isRecord(body.data) && typeof (body.data as any).sms === 'string' ? String((body.data as any).sms).trim()
      : isRecord(body.data) && typeof (body.data as any).code === 'string' ? String((body.data as any).code).trim()
      : '';
    if (!raw) {
      return { providerOrderId, status: 'PENDING', code: null, receivedAt: null };
    }
    const normalized = raw.toLowerCase();
    if (['pending', 'waiting', 'no sms', 'no code', 'null', 'none'].includes(normalized)) {
      return { providerOrderId, status: 'PENDING', code: null, receivedAt: null };
    }
    return { providerOrderId, status: 'RECEIVED', code: raw, receivedAt: new Date(this.now()) };
  }

  async cancelNumber(providerOrderId: string, _context?: string | { scenario?: string }): Promise<InstantCancelResult> {
    const body = await this.requestWithRetry('cancel_number', { number_id: providerOrderId }, { retries: 1 });
    const raw = typeof body.data === 'string' ? body.data.trim()
      : isRecord(body.data) && typeof (body.data as any).code === 'string' ? String((body.data as any).code).trim()
      : '';
    if (raw) {
      const normalized = raw.toLowerCase();
      const looksPending = ['pending', 'waiting', 'cancelled', 'canceled', 'success', 'ok', 'null', 'none', ''].includes(normalized);
      if (!looksPending) {
        return { providerOrderId, cancelled: false, code: raw, receivedAt: new Date(this.now()) };
      }
    }
    return { providerOrderId, cancelled: true, code: null, receivedAt: null };
  }

  async getHistory(filter: InstantHistoryFilter = {}): Promise<InstantHistoryOrder[]> {
    const params: Record<string, string> = {};
    const countryCode = filter.countryCode?.trim().toUpperCase();
    if (countryCode) {
      params.country = this.providerNameFor(countryCode);
    }
    const appName = filter.appName?.trim();
    if (appName) params.app = appName;

    const body = await this.requestWithRetry('get_history', params, { retries: 1 });
    if (!Array.isArray(body.data)) {
      throw new PvacodesError('PROVIDER_ERROR', 'PVACodes a renvoyé un historique invalide.');
    }

    const orders: InstantHistoryOrder[] = [];
    for (const row of body.data) {
      const normalized = normalizeHistoryOrder(row);
      if (normalized) orders.push(normalized);
    }
    return orders;
  }

  private async requestWithRetry(
    action: string,
    params: Record<string, string> = {},
    options: { retries?: number } = {},
  ): Promise<Record<string, unknown>> {
    const retries = Math.max(0, options.retries ?? 0);
    let attempt = 0;
    for (;;) {
      try {
        return await this.request(action, params);
      } catch (error) {
        const retryable = error instanceof PvacodesError && error.retryable;
        if (!retryable || attempt >= retries) throw error;
        attempt += 1;
        const base = Math.min(500 * 2 ** (attempt - 1), 2000);
        const jitter = Math.floor(this.random() * Math.max(1, Math.floor(base / 4)));
        await this.sleep(base + jitter);
      }
    }
  }

  private async request(
    action: string,
    params: Record<string, string> = {},
  ): Promise<Record<string, unknown>> {
    if (!this.isConfigured()) {
      throw new PvacodesError('NOT_CONFIGURED', 'PVACodes n’est pas configuré : la clé API est absente.');
    }

    let url: URL;
    try {
      url = new URL(this.baseUrl);
    } catch {
      throw new PvacodesError('NOT_CONFIGURED', 'L’URL de base PVACodes est invalide.');
    }
    url.searchParams.set('do', action);
    url.searchParams.set('key', this.currentApiKey());
    for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      // Never echo the fetch error: it may contain the request URL, including the key.
      throw new PvacodesError('PROVIDER_ERROR', 'PVACodes est injoignable.', true);
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = {};
    }

    if (!response.ok) {
      const mapped = PROVIDER_CODES[String(response.status)];
      throw new PvacodesError(
        mapped?.code ?? 'PROVIDER_ERROR',
        `PVACodes a refusé la requête (HTTP ${response.status}).`,
        mapped?.retryable ?? false,
      );
    }

    if (!isRecord(body) || !isRecord(body.status)) {
      throw new PvacodesError('PROVIDER_ERROR', 'PVACodes a renvoyé une réponse invalide.');
    }

    const statusCode = String(body.status.code ?? '');
    if (statusCode !== '1000') {
      const mapped = PROVIDER_CODES[statusCode] ?? { code: 'PROVIDER_ERROR' as const, retryable: false };
      throw new PvacodesError(
        mapped.code,
        `PVACodes a refusé l’action ${action} (code ${statusCode || 'inconnu'}).`,
        mapped.retryable,
      );
    }

    return body;
  }

  private readCache<T>(key: string): T | null {
    if (this.cacheTtlMs <= 0) return null;
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.cache.delete(key);
      return null;
    }
    return entry.value as T;
  }

  private writeCache(key: string, value: unknown): void {
    if (this.cacheTtlMs <= 0) return;
    this.cache.set(key, { expiresAt: this.now() + this.cacheTtlMs, value });
  }
}

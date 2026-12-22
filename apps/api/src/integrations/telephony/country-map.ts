import { COUNTRY_NAMES } from './country-catalog.js';

/**
 * Provider country names mapped to ISO-3166 alpha-2 codes.
 *
 * Providers return display names (PVACodes: `USA`, `France`, `Côte d’Ivoire`;
 * DIDWW: ISO codes directly). VNumber stores ISO codes but must forward the
 * provider's exact spelling when calling it back (`get_apps`, `get_number`,
 * `get_sms`). The catalogue below is the complete ISO-3166-1 list plus common
 * provider spellings; unknown names are still skipped rather than guessed.
 */
const MANUAL_ALIASES: Record<string, readonly string[]> = {
  AE: ['uae'],
  BA: ['bosnia and herzegovina', 'bosnia herzegovina'],
  BN: ['brunei'],
  BO: ['bolivia', 'plurinational state of bolivia'],
  BQ: ['caribbean netherlands', 'bonaire saint eustatius and saba'],
  CD: ['dr congo', 'drc', 'democratic republic of the congo', 'congo democratic republic', 'zaire'],
  CF: ['central african republic'],
  CG: ['congo', 'republic of the congo', 'congo brazzaville'],
  CI: ['ivory coast'],
  CV: ['cape verde', 'cabo verde'],
  CZ: ['czech republic'],
  FM: ['micronesia', 'federated states of micronesia'],
  GB: ['uk', 'great britain', 'britain', 'england', 'scotland', 'wales', 'northern ireland'],
  GS: ['south georgia and the south sandwich islands'],
  HK: ['hong kong', 'hong kong sar'],
  HM: ['heard island and mcdonald islands'],
  IR: ['iran', 'islamic republic of iran'],
  KR: ['korea south', 'republic of korea'],
  KP: ['korea north', 'dprk', 'democratic people s republic of korea'],
  LA: ['laos', 'lao pdr', "lao people's democratic republic"],
  MD: ['moldova', 'republic of moldova'],
  MF: ['saint martin', 'st martin'],
  MK: ['macedonia', 'north macedonia'],
  MM: ['burma', 'myanmar'],
  MO: ['macao', 'macau'],
  PS: ['palestine', 'state of palestine'],
  RU: ['russian federation'],
  SB: ['solomon islands'],
  SX: ['sint maarten', 'st maarten'],
  SY: ['syria', 'syrian arab republic'],
  SZ: ['swaziland', 'eswatini'],
  TF: ['french southern territories'],
  TL: ['east timor', 'timor leste'],
  TR: ['turkey', 'turkiye'],
  TW: ['taiwan', 'taiwan province of china', 'chinese taipei'],
  TZ: ['tanzania', 'united republic of tanzania'],
  UM: ['us minor outlying islands', 'united states minor outlying islands'],
  US: ['usa', 'united states of america', 'the united states', 'america'],
  VA: ['vatican', 'vatican city', 'holy see'],
  VC: ['saint vincent and the grenadines', 'st vincent'],
  VE: ['venezuela', 'bolivarian republic of venezuela'],
  VG: ['british virgin islands', 'virgin islands uk'],
  VI: ['us virgin islands', 'virgin islands us'],
  VN: ['viet nam'],
  WS: ['samoa'],
};

/** Lowercase, sans accents, espaces et ponctuation normalisés. */
export function normalizeCountryName(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

const LOOKUP = new Map<string, string>();
const NAMES_BY_CODE = new Map<string, { en: string; fr: string; official?: string }>();
const ALIASES_BY_CODE = new Map<string, Set<string>>();

function addAlias(code: string, raw: string): void {
  const variants = [raw];
  if (raw.includes('&')) variants.push(raw.replace(/&/g, ' and '));
  for (const variant of variants) {
    const normalized = normalizeCountryName(variant);
    if (!normalized) continue;
    if (!LOOKUP.has(normalized)) LOOKUP.set(normalized, code);
    if (LOOKUP.get(normalized) === code) {
      const aliases = ALIASES_BY_CODE.get(code) ?? new Set<string>();
      aliases.add(normalized);
      ALIASES_BY_CODE.set(code, aliases);
    }
  }
}

for (const country of COUNTRY_NAMES) {
  NAMES_BY_CODE.set(country.code, {
    en: country.en,
    fr: country.fr,
    official: country.official,
  });
  addAlias(country.code, country.code);
  addAlias(country.code, country.en);
  addAlias(country.code, country.fr);
  if (country.official) addAlias(country.code, country.official);
  for (const alias of MANUAL_ALIASES[country.code] ?? []) addAlias(country.code, alias);
}

/** Resolves a provider country name to a supported ISO code, or null. */
export function resolveCountryCode(providerName: string): string | null {
  if (!providerName.trim()) return null;
  return LOOKUP.get(normalizeCountryName(providerName)) ?? null;
}

/** True when the value is an ISO-3166-1 alpha-2 code present in the catalogue. */
export function isKnownCountryCode(countryCode: string): boolean {
  return NAMES_BY_CODE.has(countryCode.trim().toUpperCase());
}

/** French display name for an ISO code, or null when unknown. */
export function countryDisplayName(countryCode: string): string | null {
  const entry = NAMES_BY_CODE.get(countryCode.trim().toUpperCase());
  return entry?.fr ?? entry?.en ?? null;
}

/**
 * Name sent back to the provider for a country code when the provider's exact
 * `get_countries` spelling is not available. PVACodes `get_apps` expects the
 * country name it returned, not an ISO code, so callers should prefer the
 * cached provider name over this fallback.
 */
export function providerCountryName(countryCode: string): string | null {
  const code = countryCode.trim().toUpperCase();
  return NAMES_BY_CODE.get(code)?.en ?? null;
}

/** Aliases accepted by the sync, exposed for tests and admin diagnostics. */
export function supportedCountryAliases(): Readonly<Record<string, readonly string[]>> {
  const result: Record<string, readonly string[]> = {};
  for (const [code, aliases] of ALIASES_BY_CODE) {
    result[code] = [...aliases].sort();
  }
  return result;
}

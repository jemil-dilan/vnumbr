export type IntegrationMode = 'mock' | 'sandbox' | 'live';

export type IntegrationName =
  | 'cinetpay'
  | 'stripe'
  | 'pvacodes'
  | 'didww'
  | 'brevo'
  | 'storage';

export type IntegrationCategory = 'PAYMENTS' | 'TELEPHONY' | 'EMAIL' | 'STORAGE';

export interface IntegrationDefinition {
  name: IntegrationName;
  label: string;
  description: string;
  category: IntegrationCategory;
  /** Variable names that must be present for the integration to be usable. */
  required: (env: NodeJS.ProcessEnv) => string[];
  /** Optional variable names shown to the operator, never values. */
  optional?: string[];
  /** Required before a live sale can be enabled. */
  requiredForLive: boolean;
}

const STORAGE_DRIVER = 'STORAGE_DRIVER';

/**
 * D-017 — secret variables that an admin may store encrypted in the database
 * (ProviderCredential) instead of the server environment. Non-secret
 * configuration (URLs, site ids, timeouts) always stays in the environment.
 */
export const INTEGRATION_SECRET_VARIABLES: Record<IntegrationName, string[]> = {
  cinetpay: ['CINETPAY_API_KEY', 'CINETPAY_API_PASSWORD'],
  stripe: ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'],
  pvacodes: ['PVACODES_API_KEY'],
  didww: ['DIDWW_API_KEY'],
  brevo: ['BREVO_API_KEY'],
  storage: ['STORAGE_SECRET_ACCESS_KEY'],
};

export function integrationSecretVariables(name: IntegrationName): string[] {
  return INTEGRATION_SECRET_VARIABLES[name] ?? [];
}

export function isIntegrationSecretVariable(name: IntegrationName, variable: string): boolean {
  return integrationSecretVariables(name).includes(variable);
}

export const INTEGRATION_DEFINITIONS: IntegrationDefinition[] = [
  {
    name: 'cinetpay',
    label: 'CinetPay',
    description: 'Encaissement mobile money et cartes en Afrique de l’Ouest et centrale.',
    category: 'PAYMENTS',
    required: () => ['CINETPAY_API_KEY', 'CINETPAY_API_PASSWORD'],
    optional: ['CINETPAY_BASE_URL'],
    requiredForLive: false,
  },
  {
    name: 'stripe',
    label: 'Stripe',
    description: 'Encaissement par carte bancaire pour les clients internationaux.',
    category: 'PAYMENTS',
    required: () => ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'],
    requiredForLive: false,
  },
  {
    name: 'pvacodes',
    label: 'PVACodes',
    description: 'Numéros temporaires et codes SMS à usage unique pour VNumber Instant.',
    category: 'TELEPHONY',
    required: () => ['PVACODES_API_KEY', 'PVACODES_BASE_URL'],
    optional: ['PVACODES_TIMEOUT_SECONDS', 'PVACODES_CATALOG_CURRENCY'],
    requiredForLive: true,
  },
  {
    name: 'didww',
    label: 'DIDWW',
    description: 'Numéros loués au mois et réception SMS pour VNumber Rent.',
    category: 'TELEPHONY',
    required: () => ['DIDWW_API_KEY', 'DIDWW_API_BASE_URL', 'DIDWW_AUTH_URL'],
    optional: ['DIDWW_TIMEOUT_SECONDS', 'DIDWW_CATALOG_CURRENCY', 'DIDWW_CALLBACK_SECRET'],
    requiredForLive: true,
  },
  {
    name: 'brevo',
    label: 'Brevo',
    description: 'Courriels transactionnels : confirmation, réinitialisation, factures.',
    category: 'EMAIL',
    required: () => ['BREVO_API_KEY', 'EMAIL_FROM'],
    optional: ['EMAIL_FROM_NAME', 'ADMIN_EMAILS'],
    requiredForLive: true,
  },
  {
    name: 'storage',
    label: 'Stockage documentaire',
    description: 'Stockage privé des pièces justificatives et des factures PDF.',
    category: 'STORAGE',
    required: (env) => env[STORAGE_DRIVER] === 'local'
      ? [STORAGE_DRIVER, 'STORAGE_LOCAL_PATH']
      : [STORAGE_DRIVER, 'STORAGE_BUCKET', 'STORAGE_ACCESS_KEY_ID', 'STORAGE_SECRET_ACCESS_KEY'],
    optional: ['STORAGE_ENDPOINT', 'STORAGE_REGION'],
    requiredForLive: true,
  },
];

export interface IntegrationStatus {
  name: IntegrationName;
  label: string;
  description: string;
  category: IntegrationCategory;
  mode: IntegrationMode;
  configured: boolean;
  missing: string[];
  required: string[];
  optional: string[];
  requiredForLive: boolean;
  /** Secret variables replaced by a credential stored in the database (D-017). */
  stored: string[];
  /** Secret variable names an admin may manage from the integrations screen. */
  secrets: string[];
}

function isPresent(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

export function missingVariables(names: string[], env: NodeJS.ProcessEnv): string[] {
  return names.filter((name) => !isPresent(env[name]));
}

export function integrationStatus(
  definition: IntegrationDefinition,
  env: NodeJS.ProcessEnv,
  mode: IntegrationMode,
  stored: Set<string> = new Set(),
): IntegrationStatus {
  const required = definition.required(env);
  const secrets = integrationSecretVariables(definition.name);
  // A secret variable counts as present when it comes from the environment or
  // from an encrypted credential stored by an admin (D-017).
  const missing = required.filter((name) => {
    if (isPresent(env[name])) return false;
    if (secrets.includes(name) && stored.has(name)) return false;
    return true;
  });
  return {
    name: definition.name,
    label: definition.label,
    description: definition.description,
    category: definition.category,
    mode,
    configured: missing.length === 0,
    missing,
    required,
    optional: definition.optional ?? [],
    requiredForLive: definition.requiredForLive,
    stored: secrets.filter((name) => stored.has(name)),
    secrets,
  };
}

export function integrationStatuses(env: NodeJS.ProcessEnv, mode: IntegrationMode, stored: Set<string> = new Set()): IntegrationStatus[] {
  return INTEGRATION_DEFINITIONS.map((definition) => integrationStatus(definition, env, mode, stored));
}

export function findIntegration(name: string): IntegrationDefinition | undefined {
  return INTEGRATION_DEFINITIONS.find((definition) => definition.name === name);
}

/** At least one payment provider must be complete before live sales. Secret
 * variables may be stored encrypted at runtime from the admin screen (D-017):
 * a provider counts as ready when its non-secret variables are present and its
 * secrets come from the environment or from a configured master key. */
export function paymentProviderMissing(env: NodeJS.ProcessEnv): string[] {
  const paymentDefinitions = INTEGRATION_DEFINITIONS.filter((definition) => definition.category === 'PAYMENTS');
  const credentialsEnabled = isPresent(env.PROVIDER_KEYS_ENCRYPTION_KEY);
  const ready = paymentDefinitions.filter((definition) => {
    const secretVariables = new Set(integrationSecretVariables(definition.name));
    const names = definition.required(env);
    if (!names.filter((name) => !secretVariables.has(name)).every((name) => isPresent(env[name]))) return false;
    const secrets = names.filter((name) => secretVariables.has(name));
    return secrets.length === 0 || secrets.every((name) => isPresent(env[name])) || credentialsEnabled;
  });
  if (ready.length > 0) return [];
  return paymentDefinitions
    .flatMap((definition) => definition.required(env).map((name) => `${name} (${definition.label})`));
}

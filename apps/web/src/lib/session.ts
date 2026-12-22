export interface SessionMembership {
  customerId: string;
  role: string;
  customer: { name: string; status: string; countryCode: string | null };
}

export interface SessionProfile {
  user: {
    id: string;
    email: string;
    name: string;
    status: string;
    emailVerifiedAt: string | null;
    mfaEnabled: boolean;
    memberships: SessionMembership[];
  };
  activeCustomerId: string | null;
  roles: string[];
  globalRoles: string[];
}

const ADMIN_ROLES = ['SUPER_ADMIN', 'ADMIN', 'SUPPORT'];

export function isAdminProfile(profile: SessionProfile | null | undefined): boolean {
  return Boolean(profile?.globalRoles.some((role) => ADMIN_ROLES.includes(role)));
}

export function defaultPathFor(profile: SessionProfile | null | undefined): '/admin' | '/account' {
  return isAdminProfile(profile) ? '/admin' : '/account';
}

/**
 * Only same-site absolute paths are accepted. `//evil.example` and
 * `/\\evil.example` would be treated as protocol-relative URLs by browsers.
 */
export function safeReturnPath(value: string | null | undefined, fallback = '/account'): string {
  if (!value) return fallback;
  const candidate = value.trim();
  if (!candidate.startsWith('/')) return fallback;
  if (candidate.startsWith('//') || candidate.startsWith('/\\') || candidate.includes('://')) return fallback;
  return candidate;
}

export function loginHref(returnTo: string, expired = false): string {
  const params = new URLSearchParams({ next: safeReturnPath(returnTo) });
  if (expired) params.set('expired', '1');
  return `/login?${params.toString()}`;
}

export function readLoginContext(search: string): { next: string | null; expired: boolean } {
  const params = new URLSearchParams(search);
  const requested = params.get('next');
  return {
    next: requested ? safeReturnPath(requested, '/account') : null,
    expired: params.get('expired') === '1',
  };
}

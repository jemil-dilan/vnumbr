/**
 * Launch markets known to the application.
 *
 * A market is only sellable once the matching `CountryRule` is enabled with
 * commercial, regulatory and provider-capability approvals. The provider
 * catalogue itself is verified per market in `docs/PROVIDER_NOTES.md`.
 */
export const MARKETS: Record<string, { country: string; callingCode: string }> = {
  FR: { country: 'France', callingCode: '+33' },
  BE: { country: 'Belgique', callingCode: '+32' },
  DE: { country: 'Allemagne', callingCode: '+49' },
};

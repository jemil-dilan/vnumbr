import { config } from '../config/configuration.js';

/**
 * One rule for every screen: the customer's chosen currency when it is still
 * supported, otherwise the first currency of the platform configuration.
 */
export function displayCurrency(preferred: string | null | undefined): string {
  if (preferred && config.supportedCurrencies.includes(preferred)) return preferred;
  return config.supportedCurrencies[0] ?? 'EUR';
}

/** Supported currencies with the display currency first. */
export function orderedCurrencies(preferred: string | null | undefined): string[] {
  const display = displayCurrency(preferred);
  return [display, ...config.supportedCurrencies.filter((currency) => currency !== display)];
}

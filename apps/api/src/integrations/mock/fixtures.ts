import type { InstantApp, InstantCountry } from '../ports/instant-number.port.js';
import type { RentalCandidate, RentalCountry } from '../ports/rental-number.port.js';

export const MOCK_INSTANT_COUNTRIES: readonly InstantCountry[] = [
  { code: 'FR', name: 'France', callingCode: '+33' },
  { code: 'BE', name: 'Belgique', callingCode: '+32' },
  { code: 'DE', name: 'Allemagne', callingCode: '+49' },
  { code: 'US', name: 'USA', callingCode: '+1' },
  { code: 'GB', name: 'Royaume-Uni', callingCode: '+44' },
  { code: 'CI', name: 'Côte d’Ivoire', callingCode: '+225' },
];

export const MOCK_RENTAL_COUNTRIES: readonly RentalCountry[] = [
  { code: 'FR', name: 'France', callingCode: '+33' },
  { code: 'BE', name: 'Belgique', callingCode: '+32' },
  { code: 'DE', name: 'Allemagne', callingCode: '+49' },
  { code: 'US', name: 'États-Unis', callingCode: '+1' },
  { code: 'GB', name: 'Royaume-Uni', callingCode: '+44' },
  { code: 'CI', name: 'Côte d’Ivoire', callingCode: '+225' },
];

export const MOCK_INSTANT_APPS: Readonly<Record<string, readonly InstantApp[]>> = {
  FR: [
    { id: 'fr-whatsapp', name: 'WhatsApp', price: '0.45', currency: 'EUR' },
    { id: 'fr-telegram', name: 'Telegram', price: '0.40', currency: 'EUR' },
    { id: 'fr-instagram', name: 'Instagram', price: '0.55', currency: 'EUR' },
    { id: 'fr-google', name: 'Google', price: '0.60', currency: 'EUR' },
  ],
  BE: [
    { id: 'be-whatsapp', name: 'WhatsApp', price: '0.50', currency: 'EUR' },
    { id: 'be-telegram', name: 'Telegram', price: '0.45', currency: 'EUR' },
    { id: 'be-tiktok', name: 'TikTok', price: '0.58', currency: 'EUR' },
  ],
  DE: [
    { id: 'de-whatsapp', name: 'WhatsApp', price: '0.48', currency: 'EUR' },
    { id: 'de-google', name: 'Google', price: '0.62', currency: 'EUR' },
    { id: 'de-amazon', name: 'Amazon', price: '0.52', currency: 'EUR' },
  ],
  US: [
    { id: 'us-whatsapp', name: 'WhatsApp', price: '0.35', currency: 'EUR' },
    { id: 'us-telegram', name: 'Telegram', price: '0.30', currency: 'EUR' },
    { id: 'us-google', name: 'Google', price: '0.50', currency: 'EUR' },
  ],
  GB: [
    { id: 'gb-whatsapp', name: 'WhatsApp', price: '0.55', currency: 'EUR' },
    { id: 'gb-telegram', name: 'Telegram', price: '0.50', currency: 'EUR' },
    { id: 'gb-instagram', name: 'Instagram', price: '0.62', currency: 'EUR' },
  ],
  CI: [
    { id: 'ci-whatsapp', name: 'WhatsApp', price: '0.75', currency: 'EUR' },
    { id: 'ci-telegram', name: 'Telegram', price: '0.70', currency: 'EUR' },
    { id: 'ci-tiktok', name: 'TikTok', price: '0.80', currency: 'EUR' },
  ],
};

export const MOCK_INSTANT_NUMBERS: Readonly<Record<string, readonly string[]>> = {
  FR: ['+33639980101', '+33639980102', '+33639980103', '+33639980104'],
  BE: ['+32460000301', '+32460000302', '+32460000303'],
  DE: ['+491510000401', '+491510000402', '+491510000403'],
  US: ['+12025550101', '+12025550102', '+12025550103'],
  GB: ['+447700900101', '+447700900102', '+447700900103'],
  CI: ['+2250102030401', '+2250102030402', '+2250102030403'],
};

export const MOCK_RENTAL_NUMBERS: readonly RentalCandidate[] = [
  {
    provider: 'mock-didww',
    providerNumberId: 'mock-did-fr-001',
    phoneE164: '+33639980201',
    countryCode: 'FR',
    type: 'MOBILE',
    capabilities: { smsInbound: true, voiceInbound: false },
    monthlyCost: '4.50',
    setupCost: '1.00',
    currency: 'EUR',
    registrationRequired: false,
  },
  {
    provider: 'mock-didww',
    providerNumberId: 'mock-did-fr-002',
    phoneE164: '+33639980202',
    countryCode: 'FR',
    type: 'MOBILE',
    capabilities: { smsInbound: true, voiceInbound: true },
    monthlyCost: '5.20',
    setupCost: '1.00',
    currency: 'EUR',
    registrationRequired: true,
  },
  {
    provider: 'mock-didww',
    providerNumberId: 'mock-did-be-001',
    phoneE164: '+32460000401',
    countryCode: 'BE',
    type: 'MOBILE',
    capabilities: { smsInbound: true, voiceInbound: false },
    monthlyCost: '4.80',
    setupCost: '1.00',
    currency: 'EUR',
    registrationRequired: false,
  },
  {
    provider: 'mock-didww',
    providerNumberId: 'mock-did-de-001',
    phoneE164: '+491510000501',
    countryCode: 'DE',
    type: 'MOBILE',
    capabilities: { smsInbound: true, voiceInbound: false },
    monthlyCost: '5.00',
    setupCost: '1.00',
    currency: 'EUR',
    registrationRequired: true,
  },
  {
    provider: 'mock-didww',
    providerNumberId: 'mock-did-us-001',
    phoneE164: '+12025550201',
    countryCode: 'US',
    type: 'MOBILE',
    capabilities: { smsInbound: true, voiceInbound: false },
    monthlyCost: '3.80',
    setupCost: '1.00',
    currency: 'EUR',
    registrationRequired: false,
  },
  {
    provider: 'mock-didww',
    providerNumberId: 'mock-did-gb-001',
    phoneE164: '+447700900201',
    countryCode: 'GB',
    type: 'MOBILE',
    capabilities: { smsInbound: true, voiceInbound: false },
    monthlyCost: '4.10',
    setupCost: '1.00',
    currency: 'EUR',
    registrationRequired: false,
  },
  {
    provider: 'mock-didww',
    providerNumberId: 'mock-did-ci-001',
    phoneE164: '+2250102030405',
    countryCode: 'CI',
    type: 'MOBILE',
    capabilities: { smsInbound: true, voiceInbound: false },
    monthlyCost: '6.50',
    setupCost: '2.00',
    currency: 'EUR',
    registrationRequired: false,
  },
];

/** Manual FX snapshots are fixed so pricing tests never depend on a live feed. */
export const MOCK_FX_RATES: Readonly<Record<string, string>> = {
  'EUR:XAF': '655.957',
  'XAF:EUR': '0.001524',
  'EUR:USD': '1.08',
  'USD:EUR': '0.925900',
  'USD:XAF': '607.367',
  'XAF:USD': '0.001646',
};

export const MOCK_FX_EFFECTIVE_AT = new Date('2026-01-01T00:00:00.000Z');

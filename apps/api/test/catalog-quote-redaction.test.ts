import assert from 'node:assert/strict';
import test from 'node:test';
import { InstantCatalogController } from '../src/catalog/instant-catalog.controller.js';
import { RentalCatalogController } from '../src/catalog/rental-catalog.controller.js';
import type { InstantCatalogService } from '../src/catalog/instant-catalog.service.js';
import type { RentalCatalogService } from '../src/catalog/rental-catalog.service.js';

test('public instant quote redacts provider identity, cost and pricing snapshot', async () => {
  const catalog = {
    quote: async () => ({
      product: 'INSTANT',
      currency: 'EUR',
      catalogItemId: '00000000-0000-4000-8000-000000000001',
      countryCode: 'FR',
      countryName: 'France',
      appName: 'WhatsApp',
      pricing: {
        breakdown: {
          providerCostConverted: '0.45',
          markupPercent: '25.00',
          markupAmount: '0.11',
          fixedFee: '0.10',
          minimumMargin: null,
          minimumMarginAdjustment: '0.00',
          rounding: 'NONE',
          roundingAdjustment: '0.00',
          subtotal: '0.66',
          taxPercent: '20.00',
          tax: '0.13',
          total: '0.79',
          margin: '0.21',
        },
        providerCost: { amount: '0.45', currency: 'EUR' },
        provider: 'PVACODES',
        fx: { source: 'IDENTITY' },
      },
      snapshot: {
        provider: 'PVACODES',
        providerCost: { amount: '0.45' },
      },
    }),
  } as unknown as InstantCatalogService;
  const controller = new InstantCatalogController(catalog);

  const result = await controller.quote({ catalogItemId: '00000000-0000-4000-8000-000000000001', currency: 'EUR' });

  assert.deepEqual(result, {
    product: 'INSTANT',
    currency: 'EUR',
    catalogItemId: '00000000-0000-4000-8000-000000000001',
    countryCode: 'FR',
    countryName: 'France',
    appName: 'WhatsApp',
    pricing: {
      breakdown: {
        subtotal: '0.66',
        taxPercent: '20.00',
        tax: '0.13',
        total: '0.79',
      },
    },
  });
  const payload = JSON.stringify(result);
  assert.equal(payload.includes('PVACODES'), false);
  assert.equal(payload.includes('providerCost'), false);
  assert.equal(payload.includes('snapshot'), false);
});

test('public rental quote exposes confirmed capabilities and redacts provider data', async () => {
  const providerNumberId = '00000000-0000-4000-8000-000000000002';
  const catalog = {
    quote: async () => ({
      product: 'RENTAL',
      currency: 'EUR',
      providerNumberId,
      countryCode: 'AU',
      phoneE164: '+61255501234',
      registrationRequired: true,
      capabilities: { smsIn: true, voiceIn: false },
      termMonths: 1,
      monthly: {
        breakdown: {
          providerCostConverted: '2.30',
          markupPercent: '25.00',
          markupAmount: '0.58',
          fixedFee: '0.10',
          minimumMargin: null,
          minimumMarginAdjustment: '0.00',
          rounding: 'NONE',
          roundingAdjustment: '0.00',
          subtotal: '2.98',
          taxPercent: '20.00',
          tax: '0.60',
          total: '3.58',
          margin: '0.68',
        },
        providerCost: { amount: '2.50', currency: 'USD' },
        provider: 'DIDWW',
        fx: { source: 'TEST' },
      },
      setup: null,
      firstPayment: { subtotal: '2.98', tax: '0.60', total: '3.58', currency: 'EUR', termMonths: 1 },
      snapshot: { provider: 'DIDWW', providerCost: { amount: '2.50' }, fx: { source: 'TEST' } },
    }),
  } as unknown as RentalCatalogService;
  const controller = new RentalCatalogController(catalog);

  const result = await controller.quote({ providerNumberId, currency: 'EUR' });

  assert.deepEqual(result, {
    product: 'RENTAL',
    currency: 'EUR',
    providerNumberId,
    countryCode: 'AU',
    phoneE164: '+61255501234',
    registrationRequired: true,
    capabilities: { smsIn: true, voiceIn: false },
    termMonths: 1,
    monthly: {
      breakdown: {
        subtotal: '2.98',
        taxPercent: '20.00',
        tax: '0.60',
        total: '3.58',
      },
    },
    setup: null,
    firstPayment: { subtotal: '2.98', tax: '0.60', total: '3.58', currency: 'EUR', termMonths: 1 },
  });
  const payload = JSON.stringify(result);
  assert.equal(payload.includes('DIDWW'), false);
  assert.equal(payload.includes('providerCost'), false);
  assert.equal(payload.includes('snapshot'), false);
});

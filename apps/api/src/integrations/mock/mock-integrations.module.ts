import { Module } from '@nestjs/common';
import {
  EMAIL_PORT,
  FX_PORT,
  INSTANT_NUMBER_PORT,
  PAYMENT_PORT,
  RENTAL_NUMBER_PORT,
  STORAGE_PORT,
} from '../ports/tokens.js';
import { LocalStorageAdapter } from './local-storage.adapter.js';
import { ManualFxAdapter } from './manual-fx.adapter.js';
import { MockEmailAdapter } from './mock-email.adapter.js';
import { MockInstantAdapter } from './mock-instant.adapter.js';
import { MockPaymentAdapter } from './mock-payment.adapter.js';
import { MockRentalAdapter } from './mock-rental.adapter.js';

const adapters = [
  { provide: INSTANT_NUMBER_PORT, useFactory: () => new MockInstantAdapter() },
  { provide: RENTAL_NUMBER_PORT, useFactory: () => new MockRentalAdapter() },
  { provide: PAYMENT_PORT, useFactory: () => new MockPaymentAdapter() },
  { provide: EMAIL_PORT, useFactory: () => new MockEmailAdapter() },
  { provide: STORAGE_PORT, useFactory: () => new LocalStorageAdapter() },
  { provide: FX_PORT, useFactory: () => new ManualFxAdapter() },
];

/**
 * Mock adapters are only imported when `INTEGRATION_MODE=mock`. Sandbox and live
 * modes must bind their real adapter in the relevant provider module.
 */
@Module({
  providers: adapters,
  exports: adapters,
})
export class MockIntegrationsModule {}

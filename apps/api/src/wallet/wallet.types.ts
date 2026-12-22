import type { WalletMovementType } from './money.js';

export interface WalletMovementInput {
  customerId: string;
  currency: string;
  amount: string;
  idempotencyKey: string;
  referenceType?: string | null;
  referenceId?: string | null;
}

export interface WalletAdjustInput {
  customerId: string;
  currency: string;
  amount: string;
  idempotencyKey: string;
  direction: 'CREDIT' | 'DEBIT';
  reason: string;
}

export interface WalletSnapshot {
  customerId: string;
  currency: string;
  available: string;
  reserved: string;
  version: number;
  exists: boolean;
}

export interface WalletEntrySnapshot {
  id: string;
  type: WalletMovementType;
  amount: string;
  availableAfter: string;
  reservedAfter: string;
  currency: string;
  referenceType: string | null;
  referenceId: string | null;
  idempotencyKey: string;
  originalCurrency: string | null;
  originalAmount: string | null;
  fxRate: string | null;
  createdAt: string;
}

export interface WalletMovementResult {
  idempotent: boolean;
  wallet: WalletSnapshot;
  entry: WalletEntrySnapshot;
}

export interface WalletReconciliation {
  customerId: string;
  currency: string;
  storedAvailable: string;
  storedReserved: string;
  ledgerAvailable: string;
  ledgerReserved: string;
  consistent: boolean;
}

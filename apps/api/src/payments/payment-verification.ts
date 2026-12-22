import { ConflictException } from '@nestjs/common';
import type { PaymentVerification } from '../integrations/ports/payment.port.js';
import { centsFromDb, formatCents, parseCents } from '../wallet/money.js';

export interface PaymentAmountExpectation {
  amount: unknown;
  currency: string;
  providerReference?: string | null;
}

/**
 * A provider confirmation is only usable when it is bound to the local payment.
 *
 * - Providers that report amount and currency must match both exactly.
 * - CinetPay v1 reports only the transaction status, keyed by our unique
 *   merchant transaction reference; that reference must match the stored
 *   `providerReference` exactly before the wallet is called.
 */
export function assertVerificationMatches(
  payment: PaymentAmountExpectation,
  verification: PaymentVerification,
): void {
  if (verification.binding === 'MERCHANT_REFERENCE') {
    const expectedReference = typeof payment.providerReference === 'string'
      ? payment.providerReference.trim()
      : '';
    if (!expectedReference || verification.reference !== expectedReference) {
      throw mismatch();
    }
    return;
  }

  if (verification.amount === null || verification.currency === null) throw mismatch();
  let verifiedAmount: string;
  try {
    verifiedAmount = formatCents(parseCents(verification.amount, { field: 'amount', allowZero: true }));
  } catch {
    throw mismatch();
  }
  const expectedAmount = formatCents(centsFromDb(payment.amount));
  if (
    verification.currency.toUpperCase() !== payment.currency.toUpperCase()
    || verifiedAmount !== expectedAmount
  ) {
    throw mismatch();
  }
}

function mismatch(): ConflictException {
  return new ConflictException('Le montant ou la devise confirmé ne correspond pas au paiement.');
}

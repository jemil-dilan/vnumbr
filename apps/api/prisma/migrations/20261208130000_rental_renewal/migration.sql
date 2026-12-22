-- M5-08: direct wallet debit and rental renewal bookkeeping.

ALTER TYPE "WalletEntryType" ADD VALUE IF NOT EXISTS 'DEBIT';

ALTER TABLE "RentalSubscription"
  ADD COLUMN "cancelRequestedAt" TIMESTAMP(3),
  ADD COLUMN "renewalLeaseAt" TIMESTAMP(3),
  ADD COLUMN "renewalReminderFor" TIMESTAMP(3),
  ADD COLUMN "renewalAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "lastRenewedAt" TIMESTAMP(3),
  ADD COLUMN "lastRenewalError" TEXT;

CREATE INDEX "RentalSubscription_status_periodEnd_idx"
  ON "RentalSubscription"("status", "periodEnd");

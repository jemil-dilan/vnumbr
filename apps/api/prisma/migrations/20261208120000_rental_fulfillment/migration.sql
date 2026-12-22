-- Add a retryable provisioning failure state and lease/polling columns.
ALTER TYPE "RentalStatus" ADD VALUE IF NOT EXISTS 'FAILED';

ALTER TABLE "RentalSubscription"
  ADD COLUMN "provisioningStartedAt" TIMESTAMP(3),
  ADD COLUMN "lastPolledAt" TIMESTAMP(3),
  ADD COLUMN "nextPollAt" TIMESTAMP(3),
  ADD COLUMN "pollAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "failureCode" TEXT;

CREATE INDEX "RentalSubscription_status_nextPollAt_idx"
  ON "RentalSubscription"("status", "nextPollAt");

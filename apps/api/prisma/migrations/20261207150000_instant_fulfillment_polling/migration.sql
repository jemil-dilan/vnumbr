-- Polling state for the Instant fulfillment worker (M5-02).
ALTER TABLE "InstantOrder"
  ADD COLUMN "countryCode" VARCHAR(2),
  ADD COLUMN "pollAttempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "nextPollAt" TIMESTAMP(3),
  ADD COLUMN "lastPolledAt" TIMESTAMP(3),
  ADD COLUMN "provisioningStartedAt" TIMESTAMP(3);

CREATE INDEX "InstantOrder_status_nextPollAt_idx" ON "InstantOrder"("status", "nextPollAt");

-- M6-09 abuse guardrails (D-011)
-- BlocklistEntry: countries/apps admins must not be sold.
-- AbuseFlag: customers automatically flagged for manual review.

CREATE TYPE "BlocklistKind" AS ENUM ('COUNTRY', 'APP');
CREATE TYPE "AbuseFlagStatus" AS ENUM ('OPEN', 'REVIEWED');

CREATE TABLE "BlocklistEntry" (
    "id" UUID NOT NULL,
    "kind" "BlocklistKind" NOT NULL,
    "value" VARCHAR(64) NOT NULL,
    "reason" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BlocklistEntry_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AbuseFlag" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "reason" TEXT NOT NULL,
    "detail" JSONB NOT NULL DEFAULT '{}',
    "status" "AbuseFlagStatus" NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "AbuseFlag_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BlocklistEntry_kind_value_key" ON "BlocklistEntry"("kind", "value");
CREATE INDEX "BlocklistEntry_kind_enabled_idx" ON "BlocklistEntry"("kind", "enabled");
CREATE INDEX "AbuseFlag_customerId_status_idx" ON "AbuseFlag"("customerId", "status");
CREATE INDEX "AbuseFlag_status_createdAt_idx" ON "AbuseFlag"("status", "createdAt");

ALTER TABLE "AbuseFlag" ADD CONSTRAINT "AbuseFlag_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- M6-05 support tickets (D-014)
-- The pre-existing SupportTicket table is empty in every environment, but the
-- migration still backfills `reference` and converts `status` in place so it
-- stays safe if a row exists.

-- CreateEnum
CREATE TYPE "SupportTicketStatus" AS ENUM ('OPEN', 'ANSWERED', 'RESOLVED', 'CLOSED');

-- CreateEnum
CREATE TYPE "SupportAuthorRole" AS ENUM ('CUSTOMER', 'ADMIN');

-- DropIndex
DROP INDEX "SupportTicket_customerId_status_createdAt_idx";

-- AlterTable: keep existing status values while switching to the enum
ALTER TABLE "SupportTicket" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "SupportTicket" ALTER COLUMN "status" TYPE "SupportTicketStatus" USING ("status"::"SupportTicketStatus");
ALTER TABLE "SupportTicket" ALTER COLUMN "status" SET DEFAULT 'OPEN';

ALTER TABLE "SupportTicket"
ADD COLUMN "lastMessageAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN "numberId" UUID,
ADD COLUMN "orderId" UUID,
ADD COLUMN "reference" VARCHAR(16);

UPDATE "SupportTicket"
SET "reference" = 'SUP-' || upper(substr(replace("id"::text, '-', ''), 1, 8))
WHERE "reference" IS NULL;

ALTER TABLE "SupportTicket" ALTER COLUMN "reference" SET NOT NULL;

-- CreateTable
CREATE TABLE "SupportMessage" (
    "id" UUID NOT NULL,
    "ticketId" UUID NOT NULL,
    "authorRole" "SupportAuthorRole" NOT NULL,
    "authorId" UUID,
    "body" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SupportMessage_ticketId_createdAt_idx" ON "SupportMessage"("ticketId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "SupportTicket_reference_key" ON "SupportTicket"("reference");

-- CreateIndex
CREATE INDEX "SupportTicket_customerId_status_lastMessageAt_idx" ON "SupportTicket"("customerId", "status", "lastMessageAt");

-- CreateIndex
CREATE INDEX "SupportTicket_status_lastMessageAt_idx" ON "SupportTicket"("status", "lastMessageAt");

-- AddForeignKey
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_numberId_fkey" FOREIGN KEY ("numberId") REFERENCES "NumberAssignment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportMessage" ADD CONSTRAINT "SupportMessage_ticketId_fkey" FOREIGN KEY ("ticketId") REFERENCES "SupportTicket"("id") ON DELETE CASCADE ON UPDATE CASCADE;

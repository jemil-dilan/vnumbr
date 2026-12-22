-- CreateEnum
CREATE TYPE "VerificationCaseStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "CustomerDocument" ADD COLUMN     "caseId" UUID;

-- CreateTable
CREATE TABLE "VerificationCase" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "countryCode" VARCHAR(2) NOT NULL,
    "providerName" TEXT NOT NULL,
    "requiredDocumentTypes" TEXT[],
    "status" "VerificationCaseStatus" NOT NULL DEFAULT 'PENDING',
    "decidedById" UUID,
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "VerificationCase_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "VerificationCase_customerId_status_idx" ON "VerificationCase"("customerId", "status");

-- CreateIndex
CREATE INDEX "VerificationCase_status_createdAt_idx" ON "VerificationCase"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "VerificationCase_customerId_countryCode_providerName_key" ON "VerificationCase"("customerId", "countryCode", "providerName");

-- CreateIndex
CREATE INDEX "CustomerDocument_caseId_status_idx" ON "CustomerDocument"("caseId", "status");

-- AddForeignKey
ALTER TABLE "CustomerDocument" ADD CONSTRAINT "CustomerDocument_caseId_fkey" FOREIGN KEY ("caseId") REFERENCES "VerificationCase"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VerificationCase" ADD CONSTRAINT "VerificationCase_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "VerificationCase" ADD CONSTRAINT "VerificationCase_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

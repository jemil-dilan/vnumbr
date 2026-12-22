-- Pre-launch schema v2 (M1-03).
-- No production data exists yet, so Transaction is replaced by Payment
-- and the old table is dropped rather than renamed in place.

-- CreateEnum
CREATE TYPE "OrderKind" AS ENUM ('INSTANT', 'RENTAL');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('AWAITING_PAYMENT', 'PAID', 'PROVISIONING', 'FULFILLED', 'FAILED', 'CANCELLED', 'EXPIRED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "OrderItemKind" AS ENUM ('INSTANT_NUMBER', 'RENTAL_SETUP', 'RENTAL_PERIOD', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "InstantOrderStatus" AS ENUM ('PENDING', 'NUMBER_ASSIGNED', 'CODE_RECEIVED', 'CANCELLED', 'EXPIRED', 'FAILED');

-- CreateEnum
CREATE TYPE "WalletEntryType" AS ENUM ('TOP_UP', 'RESERVE', 'CAPTURE', 'RELEASE', 'REFUND', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "PaymentPurpose" AS ENUM ('ORDER', 'TOP_UP', 'RENEWAL');

-- CreateEnum
CREATE TYPE "InvoiceStatus" AS ENUM ('DRAFT', 'ISSUED', 'PAID', 'VOID');

-- CreateEnum
CREATE TYPE "PriceRuleProduct" AS ENUM ('INSTANT', 'RENTAL');

-- AlterEnum
ALTER TYPE "NumberStatus" ADD VALUE 'PAUSED';

-- AlterEnum
ALTER TYPE "RentalStatus" ADD VALUE 'PAYMENT_DUE';

-- DropForeignKey
ALTER TABLE "Invoice" DROP CONSTRAINT "Invoice_transactionId_customerId_fkey";

-- DropForeignKey
ALTER TABLE "Transaction" DROP CONSTRAINT "Transaction_customerId_fkey";

-- DropForeignKey
ALTER TABLE "Transaction" DROP CONSTRAINT "Transaction_rentalId_customerId_fkey";

-- DropIndex
DROP INDEX "Invoice_transactionId_customerId_key";

-- DropIndex
DROP INDEX "Invoice_transactionId_key";

-- DropIndex
DROP INDEX "PaymentWebhook_status_receivedAt_idx";

-- DropIndex
DROP INDEX "ProviderWebhook_status_receivedAt_idx";

-- AlterTable
ALTER TABLE "CustomerDocument" ADD COLUMN     "checksum" TEXT,
ADD COLUMN     "encryptionVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "mimeType" TEXT,
ADD COLUMN     "sizeBytes" INTEGER,
ADD COLUMN     "storageDriver" TEXT NOT NULL DEFAULT 's3';

-- AlterTable
ALTER TABLE "Invoice" DROP COLUMN "transactionId",
ADD COLUMN     "dueAt" TIMESTAMP(3),
ADD COLUMN     "lines" JSONB NOT NULL DEFAULT '[]',
ADD COLUMN     "orderId" UUID,
ADD COLUMN     "paidAt" TIMESTAMP(3),
ADD COLUMN     "paymentId" UUID,
ADD COLUMN     "pdfKey" TEXT,
ADD COLUMN     "status" "InvoiceStatus" NOT NULL DEFAULT 'ISSUED';

-- AlterTable
ALTER TABLE "NumberAssignment" ADD COLUMN     "reservationExpiresAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "PaymentWebhook" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "nextRetryAt" TIMESTAMP(3),
ADD COLUMN     "signatureValid" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "ProviderNumber" ADD COLUMN     "providerSkuId" TEXT,
ADD COLUMN     "registrationRequired" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "setupCost" DECIMAL(12,2);

-- AlterTable
ALTER TABLE "ProviderWebhook" ADD COLUMN     "attempts" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "nextRetryAt" TIMESTAMP(3),
ADD COLUMN     "signatureValid" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "RentalSubscription" ADD COLUMN     "graceEndsAt" TIMESTAMP(3),
ADD COLUMN     "orderId" UUID,
ADD COLUMN     "providerDidId" TEXT,
ADD COLUMN     "providerOrderId" TEXT,
ADD COLUMN     "releaseAt" TIMESTAMP(3),
ADD COLUMN     "setupAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
ADD COLUMN     "termMonths" INTEGER NOT NULL DEFAULT 1;

-- DropTable
DROP TABLE "Transaction";

-- CreateTable
CREATE TABLE "ProviderCatalogItem" (
    "id" UUID NOT NULL,
    "providerId" UUID NOT NULL,
    "externalId" TEXT NOT NULL,
    "countryCode" VARCHAR(2) NOT NULL,
    "countryName" TEXT NOT NULL,
    "appName" TEXT NOT NULL,
    "providerPrice" DECIMAL(12,2) NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "lastSyncedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderCatalogItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Order" (
    "id" UUID NOT NULL,
    "orderNumber" TEXT NOT NULL,
    "customerId" UUID NOT NULL,
    "kind" "OrderKind" NOT NULL,
    "status" "OrderStatus" NOT NULL DEFAULT 'AWAITING_PAYMENT',
    "currency" VARCHAR(3) NOT NULL,
    "subtotal" DECIMAL(12,2) NOT NULL,
    "tax" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "total" DECIMAL(12,2) NOT NULL,
    "provider" TEXT,
    "providerReference" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "fulfilledAt" TIMESTAMP(3),
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderItem" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "kind" "OrderItemKind" NOT NULL,
    "description" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unitAmount" DECIMAL(12,2) NOT NULL,
    "totalAmount" DECIMAL(12,2) NOT NULL,
    "providerCost" DECIMAL(12,2),
    "currency" VARCHAR(3) NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InstantOrder" (
    "id" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "providerId" UUID,
    "countryName" TEXT NOT NULL,
    "appName" TEXT NOT NULL,
    "providerOrderId" TEXT,
    "phoneE164" TEXT,
    "status" "InstantOrderStatus" NOT NULL DEFAULT 'PENDING',
    "codeCiphertext" TEXT,
    "codeReceivedAt" TIMESTAMP(3),
    "timeoutAt" TIMESTAMP(3) NOT NULL,
    "failureCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InstantOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Wallet" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "available" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "reserved" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Wallet_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletLedger" (
    "id" UUID NOT NULL,
    "walletId" UUID NOT NULL,
    "type" "WalletEntryType" NOT NULL,
    "amount" DECIMAL(12,2) NOT NULL,
    "availableAfter" DECIMAL(12,2) NOT NULL,
    "reservedAfter" DECIMAL(12,2) NOT NULL,
    "referenceType" TEXT,
    "referenceId" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WalletLedger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Payment" (
    "id" UUID NOT NULL,
    "customerId" UUID NOT NULL,
    "orderId" UUID,
    "walletId" UUID,
    "rentalId" UUID,
    "purpose" "PaymentPurpose" NOT NULL DEFAULT 'ORDER',
    "provider" TEXT NOT NULL,
    "providerReference" TEXT,
    "idempotencyKey" TEXT NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "amount" DECIMAL(12,2) NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "method" TEXT NOT NULL,
    "failureCode" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Payment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PriceRule" (
    "id" UUID NOT NULL,
    "product" "PriceRuleProduct" NOT NULL,
    "countryCode" VARCHAR(2) NOT NULL,
    "provider" TEXT NOT NULL,
    "currency" VARCHAR(3) NOT NULL,
    "markupPercent" DECIMAL(6,2) NOT NULL DEFAULT 0,
    "fixedFee" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "minimumMargin" DECIMAL(12,2),
    "rounding" TEXT NOT NULL DEFAULT 'NONE',
    "taxPercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PriceRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FxRate" (
    "id" UUID NOT NULL,
    "baseCurrency" VARCHAR(3) NOT NULL,
    "quoteCurrency" VARCHAR(3) NOT NULL,
    "rate" DECIMAL(18,8) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FxRate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProviderCatalogItem_countryCode_appName_enabled_idx" ON "ProviderCatalogItem"("countryCode", "appName", "enabled");

-- CreateIndex
CREATE INDEX "ProviderCatalogItem_lastSyncedAt_idx" ON "ProviderCatalogItem"("lastSyncedAt");

-- CreateIndex
CREATE UNIQUE INDEX "ProviderCatalogItem_providerId_externalId_key" ON "ProviderCatalogItem"("providerId", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_orderNumber_key" ON "Order"("orderNumber");

-- CreateIndex
CREATE UNIQUE INDEX "Order_idempotencyKey_key" ON "Order"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Order_customerId_status_createdAt_idx" ON "Order"("customerId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "Order_kind_status_expiresAt_idx" ON "Order"("kind", "status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "Order_id_customerId_key" ON "Order"("id", "customerId");

-- CreateIndex
CREATE INDEX "OrderItem_orderId_idx" ON "OrderItem"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "InstantOrder_orderId_key" ON "InstantOrder"("orderId");

-- CreateIndex
CREATE INDEX "InstantOrder_customerId_status_createdAt_idx" ON "InstantOrder"("customerId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "InstantOrder_providerId_providerOrderId_idx" ON "InstantOrder"("providerId", "providerOrderId");

-- CreateIndex
CREATE INDEX "InstantOrder_status_timeoutAt_idx" ON "InstantOrder"("status", "timeoutAt");

-- CreateIndex
CREATE INDEX "Wallet_customerId_idx" ON "Wallet"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "Wallet_customerId_currency_key" ON "Wallet"("customerId", "currency");

-- CreateIndex
CREATE UNIQUE INDEX "WalletLedger_idempotencyKey_key" ON "WalletLedger"("idempotencyKey");

-- CreateIndex
CREATE INDEX "WalletLedger_walletId_createdAt_idx" ON "WalletLedger"("walletId", "createdAt");

-- CreateIndex
CREATE INDEX "WalletLedger_referenceType_referenceId_idx" ON "WalletLedger"("referenceType", "referenceId");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_idempotencyKey_key" ON "Payment"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Payment_customerId_status_createdAt_idx" ON "Payment"("customerId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "Payment_orderId_idx" ON "Payment"("orderId");

-- CreateIndex
CREATE INDEX "Payment_walletId_createdAt_idx" ON "Payment"("walletId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_provider_providerReference_key" ON "Payment"("provider", "providerReference");

-- CreateIndex
CREATE UNIQUE INDEX "Payment_id_customerId_key" ON "Payment"("id", "customerId");

-- CreateIndex
CREATE INDEX "PriceRule_product_countryCode_enabled_idx" ON "PriceRule"("product", "countryCode", "enabled");

-- CreateIndex
CREATE INDEX "PriceRule_currency_enabled_idx" ON "PriceRule"("currency", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "PriceRule_product_countryCode_provider_currency_key" ON "PriceRule"("product", "countryCode", "provider", "currency");

-- CreateIndex
CREATE INDEX "FxRate_baseCurrency_quoteCurrency_effectiveAt_idx" ON "FxRate"("baseCurrency", "quoteCurrency", "effectiveAt");

-- CreateIndex
CREATE UNIQUE INDEX "FxRate_baseCurrency_quoteCurrency_effectiveAt_key" ON "FxRate"("baseCurrency", "quoteCurrency", "effectiveAt");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_paymentId_key" ON "Invoice"("paymentId");

-- CreateIndex
CREATE INDEX "Invoice_orderId_idx" ON "Invoice"("orderId");

-- CreateIndex
CREATE INDEX "NumberAssignment_status_reservationExpiresAt_idx" ON "NumberAssignment"("status", "reservationExpiresAt");

-- CreateIndex
CREATE INDEX "PaymentWebhook_status_nextRetryAt_idx" ON "PaymentWebhook"("status", "nextRetryAt");

-- CreateIndex
CREATE INDEX "PaymentWebhook_receivedAt_idx" ON "PaymentWebhook"("receivedAt");

-- CreateIndex
CREATE INDEX "ProviderWebhook_status_nextRetryAt_idx" ON "ProviderWebhook"("status", "nextRetryAt");

-- CreateIndex
CREATE INDEX "ProviderWebhook_receivedAt_idx" ON "ProviderWebhook"("receivedAt");

-- CreateIndex
CREATE UNIQUE INDEX "RentalSubscription_orderId_key" ON "RentalSubscription"("orderId");

-- AddForeignKey
ALTER TABLE "ProviderCatalogItem" ADD CONSTRAINT "ProviderCatalogItem_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InstantOrder" ADD CONSTRAINT "InstantOrder_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InstantOrder" ADD CONSTRAINT "InstantOrder_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InstantOrder" ADD CONSTRAINT "InstantOrder_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "Provider"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RentalSubscription" ADD CONSTRAINT "RentalSubscription_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Wallet" ADD CONSTRAINT "Wallet_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletLedger" ADD CONSTRAINT "WalletLedger_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "Wallet"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Payment" ADD CONSTRAINT "Payment_rentalId_customerId_fkey" FOREIGN KEY ("rentalId", "customerId") REFERENCES "RentalSubscription"("id", "customerId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Invoice" ADD CONSTRAINT "Invoice_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Partial unique index: one active/reserved assignment per phone number.
-- PAUSED is added by the next migration, after this transaction commits the
-- enum value (PostgreSQL cannot use a new enum value in the same transaction).
CREATE UNIQUE INDEX "number_assignment_active_unique"
ON "NumberAssignment" ("phoneNumberId")
WHERE "status" IN ('RESERVED','PENDING_PAYMENT','PENDING_DOCUMENTATION','ACTIVE','SUSPENDED');

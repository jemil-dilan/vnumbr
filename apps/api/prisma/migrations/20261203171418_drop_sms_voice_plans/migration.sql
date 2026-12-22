/*
  Warnings:

  - You are about to drop the column `subscriptionId` on the `Transaction` table. All the data in the column will be lost.
  - You are about to drop the `Call` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `SmsMessage` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `SmsPlan` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `Subscription` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `UsageRecord` table. If the table is not empty, all the data it contains will be lost.
  - You are about to drop the `VoicePlan` table. If the table is not empty, all the data it contains will be lost.

*/
-- DropForeignKey
ALTER TABLE "Call" DROP CONSTRAINT "Call_assignmentId_customerId_fkey";

-- DropForeignKey
ALTER TABLE "Call" DROP CONSTRAINT "Call_customerId_fkey";

-- DropForeignKey
ALTER TABLE "SmsMessage" DROP CONSTRAINT "SmsMessage_assignmentId_customerId_fkey";

-- DropForeignKey
ALTER TABLE "SmsMessage" DROP CONSTRAINT "SmsMessage_customerId_fkey";

-- DropForeignKey
ALTER TABLE "Subscription" DROP CONSTRAINT "Subscription_assignmentId_customerId_fkey";

-- DropForeignKey
ALTER TABLE "Subscription" DROP CONSTRAINT "Subscription_customerId_fkey";

-- DropForeignKey
ALTER TABLE "Subscription" DROP CONSTRAINT "Subscription_smsPlanId_fkey";

-- DropForeignKey
ALTER TABLE "Subscription" DROP CONSTRAINT "Subscription_voicePlanId_fkey";

-- DropForeignKey
ALTER TABLE "Transaction" DROP CONSTRAINT "Transaction_subscriptionId_customerId_fkey";

-- DropForeignKey
ALTER TABLE "UsageRecord" DROP CONSTRAINT "UsageRecord_customerId_fkey";

-- DropForeignKey
ALTER TABLE "UsageRecord" DROP CONSTRAINT "UsageRecord_subscriptionId_customerId_fkey";

-- AlterTable
ALTER TABLE "Transaction" DROP COLUMN "subscriptionId";

-- DropTable
DROP TABLE "Call";

-- DropTable
DROP TABLE "SmsMessage";

-- DropTable
DROP TABLE "SmsPlan";

-- DropTable
DROP TABLE "Subscription";

-- DropTable
DROP TABLE "UsageRecord";

-- DropTable
DROP TABLE "VoicePlan";

-- DropEnum
DROP TYPE "CallDirection";

-- DropEnum
DROP TYPE "CallStatus";

-- DropEnum
DROP TYPE "MessageDirection";

-- DropEnum
DROP TYPE "MessageStatus";

-- DropEnum
DROP TYPE "ServiceKind";

-- DropEnum
DROP TYPE "SubscriptionStatus";

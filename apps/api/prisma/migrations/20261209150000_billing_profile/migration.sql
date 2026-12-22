-- M6-06 billing profile (D-013)
-- Optional billing fields on Customer. `countryCode` already exists and stays
-- the billing country; invoices snapshot these values at issuance.

ALTER TABLE "Customer" ADD COLUMN "billingName" TEXT;
ALTER TABLE "Customer" ADD COLUMN "billingAddress" TEXT;
ALTER TABLE "Customer" ADD COLUMN "billingCity" TEXT;
ALTER TABLE "Customer" ADD COLUMN "billingPostalCode" TEXT;
ALTER TABLE "Customer" ADD COLUMN "billingVatId" TEXT;
ALTER TABLE "Customer" ADD COLUMN "billingPhone" TEXT;

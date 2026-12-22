ALTER TABLE "CountryRule"
  ADD COLUMN "commercialApprovalReference" TEXT,
  ADD COLUMN "commercialApprovedAt" TIMESTAMP(3),
  ADD COLUMN "regulatoryApprovedAt" TIMESTAMP(3),
  ADD COLUMN "providerCapabilitiesVerifiedAt" TIMESTAMP(3);

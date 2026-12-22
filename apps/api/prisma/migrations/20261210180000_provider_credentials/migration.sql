-- D-017: admin-managed provider secrets, encrypted at rest.
CREATE TABLE "ProviderCredential" (
    "id" UUID NOT NULL,
    "provider" VARCHAR(32) NOT NULL,
    "variable" VARCHAR(64) NOT NULL,
    "ciphertext" TEXT NOT NULL,
    "updatedBy" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProviderCredential_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ProviderCredential_provider_variable_key" ON "ProviderCredential"("provider", "variable");
CREATE INDEX "ProviderCredential_provider_idx" ON "ProviderCredential"("provider");

-- D-019: Single wallet with EUR base currency
-- Supersedes multi-currency wallets (D-004) and wallet-to-wallet conversion (D-016)

-- Step 1: Drop the old unique constraint on (customerId, currency)
ALTER TABLE "Wallet" DROP CONSTRAINT IF EXISTS "Wallet_customerId_currency_key";

-- Step 2: Merge existing wallets into a single EUR wallet per customer
-- For customers with multiple wallets or non-EUR wallets, sum balances into EUR.
-- NOTE: This is a simplification. In production with real data, each currency
-- should be converted to EUR using the FX rate at the time of each transaction.
-- This migration assumes a test/empty database or that balances are already
-- in comparable units.
DO $$
DECLARE
  customer_record RECORD;
  total_available NUMERIC(12,2);
  total_reserved NUMERIC(12,2);
  eur_wallet_id UUID;
BEGIN
  FOR customer_record IN
    SELECT "customerId"
    FROM "Wallet"
    GROUP BY "customerId"
    HAVING COUNT(*) > 1 OR BOOL_OR("currency" != 'EUR')
  LOOP
    SELECT
      COALESCE(SUM("available"), 0),
      COALESCE(SUM("reserved"), 0)
    INTO total_available, total_reserved
    FROM "Wallet"
    WHERE "customerId" = customer_record."customerId";

    SELECT "id" INTO eur_wallet_id
    FROM "Wallet"
    WHERE "customerId" = customer_record."customerId" AND "currency" = 'EUR';

    IF eur_wallet_id IS NOT NULL THEN
      UPDATE "Wallet"
      SET
        "available" = total_available,
        "reserved" = total_reserved,
        "version" = "version" + 1,
        "updatedAt" = NOW()
      WHERE "id" = eur_wallet_id;

      -- Delete other wallets. Ledger entries and payments referencing them
      -- will need manual cleanup in production.
      DELETE FROM "Wallet"
      WHERE "customerId" = customer_record."customerId" AND "currency" != 'EUR';
    ELSE
      DELETE FROM "Wallet" WHERE "customerId" = customer_record."customerId";
      INSERT INTO "Wallet" ("id", "customerId", "currency", "available", "reserved", "version", "createdAt", "updatedAt")
      VALUES (gen_random_uuid(), customer_record."customerId", 'EUR', total_available, total_reserved, 0, NOW(), NOW());
    END IF;
  END LOOP;
END $$;

-- Step 3: Add unique constraint on customerId only
ALTER TABLE "Wallet" ADD CONSTRAINT "Wallet_customerId_key" UNIQUE ("customerId");

-- Step 4: Set default currency to EUR
ALTER TABLE "Wallet" ALTER COLUMN "currency" SET DEFAULT 'EUR';

-- Step 5: Add metadata columns to WalletLedger
ALTER TABLE "WalletLedger" ADD COLUMN IF NOT EXISTS "originalCurrency" VARCHAR(3);
ALTER TABLE "WalletLedger" ADD COLUMN IF NOT EXISTS "originalAmount" DECIMAL(12, 2);
ALTER TABLE "WalletLedger" ADD COLUMN IF NOT EXISTS "fxRate" DECIMAL(18, 6);

-- Step 6: Backfill original currency info for existing TOP_UP/REFUND entries
UPDATE "WalletLedger" wl
SET
  "originalCurrency" = w.currency,
  "originalAmount" = wl.amount
FROM "Wallet" w
WHERE wl."walletId" = w.id
  AND wl.type IN ('TOP_UP', 'REFUND')
  AND wl."originalCurrency" IS NULL;

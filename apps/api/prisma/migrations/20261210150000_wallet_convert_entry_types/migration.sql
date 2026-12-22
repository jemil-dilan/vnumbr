-- Customer-initiated wallet conversion: one debit leg on the source wallet and
-- one credit leg on the destination wallet, both written in one transaction.

ALTER TYPE "WalletEntryType" ADD VALUE 'CONVERT_IN';
ALTER TYPE "WalletEntryType" ADD VALUE 'CONVERT_OUT';

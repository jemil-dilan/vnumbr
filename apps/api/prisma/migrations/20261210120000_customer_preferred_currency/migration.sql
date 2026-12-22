-- Balance-first dashboard: the customer chooses the currency shown first.
-- NULL means "use the platform default" (first supported currency).

ALTER TABLE "Customer" ADD COLUMN "preferredCurrency" VARCHAR(3);

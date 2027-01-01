-- Supplier batch codes are normally unique per supplier and item; some suppliers legitimately reuse them.
ALTER TABLE "Supplier" ADD COLUMN "reusesBatchCodes" BOOLEAN NOT NULL DEFAULT false;

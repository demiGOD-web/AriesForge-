-- Bank reconciliation guards. Triggers only; the table and column are in 0000_baseline.
-- A statement line is matched to a journal that really moved the bank's ledger account by the same amount, a reconciliation is recorded only when it balances, and reconciled lines never change.

-- A bank account's ledger account is an active asset account, and the account is in the company's base currency (statements are compared with the ledger in that currency).
CREATE OR REPLACE FUNCTION guard_bank_account()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE kind text; active boolean; base text;
BEGIN
  IF NEW."accountId" IS NOT NULL THEN
    SELECT a."type"::text, a."isActive" INTO kind, active FROM "Account" a WHERE a."id" = NEW."accountId" AND a."tenantId" = NEW."tenantId";
    IF kind IS NULL OR kind <> 'ASSET' OR NOT active THEN RAISE EXCEPTION 'A bank account is kept in an active asset account' USING ERRCODE = '23514'; END IF;
    SELECT t."baseCurrencyCode" INTO base FROM "Tenant" t WHERE t."id" = NEW."tenantId";
    IF NEW."currencyCode" <> base THEN RAISE EXCEPTION 'Bank accounts are reconciled in the company''s base currency (%)', base USING ERRCODE = '23514'; END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD."accountId" IS NOT NULL AND NEW."accountId" IS DISTINCT FROM OLD."accountId"
     AND EXISTS (SELECT 1 FROM "BankTransaction" x WHERE x."tenantId" = OLD."tenantId" AND x."bankAccountId" = OLD."id" AND x."status"::text IN ('MATCHED', 'RECONCILED')) THEN
    RAISE EXCEPTION 'The ledger account cannot change once statement lines are matched' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS bank_account_guard ON "BankAccount";
CREATE TRIGGER bank_account_guard BEFORE INSERT OR UPDATE ON "BankAccount" FOR EACH ROW EXECUTE FUNCTION guard_bank_account();

CREATE OR REPLACE FUNCTION guard_bank_transaction()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  ledger text; ccy text; moved numeric; r record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status"::text IN ('MATCHED', 'RECONCILED') THEN RAISE EXCEPTION 'A matched statement line cannot be deleted; unmatch it first' USING ERRCODE = '23514'; END IF;
    RETURN OLD;
  END IF;
  SELECT b."accountId", b."currencyCode" INTO ledger, ccy FROM "BankAccount" b WHERE b."id" = NEW."bankAccountId" AND b."tenantId" = NEW."tenantId";
  IF TG_OP = 'INSERT' THEN
    IF NEW."amount" = 0 THEN RAISE EXCEPTION 'A statement line has an amount' USING ERRCODE = '23514'; END IF;
    IF NEW."currencyCode" <> ccy THEN RAISE EXCEPTION 'A statement line is in its bank account''s currency' USING ERRCODE = '23514'; END IF;
    IF NEW."status"::text NOT IN ('UNMATCHED', 'IGNORED') OR NEW."matchedJournalEntryId" IS NOT NULL OR NEW."reconciliationId" IS NOT NULL THEN
      RAISE EXCEPTION 'A statement line arrives unmatched' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."status"::text = 'RECONCILED' THEN RAISE EXCEPTION 'A reconciled statement line is final' USING ERRCODE = '23514'; END IF;
  IF NEW."bankAccountId" <> OLD."bankAccountId" OR NEW."externalId" IS DISTINCT FROM OLD."externalId" OR NEW."transactionDate" <> OLD."transactionDate"
     OR NEW."description" <> OLD."description" OR NEW."amount" <> OLD."amount" OR NEW."currencyCode" <> OLD."currencyCode" OR NEW."importedAt" <> OLD."importedAt" THEN
    RAISE EXCEPTION 'A statement line is a copy of what the bank said and is not edited' USING ERRCODE = '23514';
  END IF;
  IF NEW."status"::text = 'MATCHED' THEN
    IF ledger IS NULL THEN RAISE EXCEPTION 'The bank account has no ledger account to match against' USING ERRCODE = '23514'; END IF;
    IF NEW."matchedJournalEntryId" IS NULL OR NEW."reconciliationId" IS NOT NULL THEN RAISE EXCEPTION 'A matched line names its journal' USING ERRCODE = '23514'; END IF;
    IF NOT EXISTS (SELECT 1 FROM "JournalEntry" j WHERE j."id" = NEW."matchedJournalEntryId" AND j."tenantId" = NEW."tenantId" AND j."status"::text = 'POSTED') THEN
      RAISE EXCEPTION 'A line is matched to a posted journal' USING ERRCODE = '23514';
    END IF;
    SELECT COALESCE(SUM(l."baseDebit" - l."baseCredit"), 0) INTO moved FROM "JournalLine" l WHERE l."tenantId" = NEW."tenantId" AND l."journalEntryId" = NEW."matchedJournalEntryId" AND l."accountId" = ledger;
    IF moved <> NEW."amount" THEN RAISE EXCEPTION 'The journal moved the bank account by %, the statement line is %', moved, NEW."amount" USING ERRCODE = '23514'; END IF;
    IF EXISTS (SELECT 1 FROM "BankTransaction" x WHERE x."tenantId" = NEW."tenantId" AND x."bankAccountId" = NEW."bankAccountId" AND x."matchedJournalEntryId" = NEW."matchedJournalEntryId" AND x."id" <> NEW."id") THEN
      RAISE EXCEPTION 'That journal is already matched to another statement line' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."status"::text = 'RECONCILED' THEN
    IF OLD."status"::text <> 'MATCHED' AND OLD."status"::text <> 'IGNORED' THEN RAISE EXCEPTION 'Only a matched or ignored line is reconciled' USING ERRCODE = '23514'; END IF;
    SELECT * INTO r FROM "BankReconciliation" x WHERE x."id" = NEW."reconciliationId" AND x."tenantId" = NEW."tenantId" AND x."bankAccountId" = NEW."bankAccountId";
    IF r IS NULL OR NEW."reconciledAt" IS NULL THEN RAISE EXCEPTION 'A line is reconciled by a reconciliation of its own bank account' USING ERRCODE = '23514'; END IF;
    IF NEW."transactionDate" >= r."statementDate" + interval '1 day' THEN RAISE EXCEPTION 'A line after the statement date cannot be reconciled by it' USING ERRCODE = '23514'; END IF;
    IF NEW."matchedJournalEntryId" IS DISTINCT FROM OLD."matchedJournalEntryId" THEN RAISE EXCEPTION 'A line is reconciled as it was matched' USING ERRCODE = '23514'; END IF;
  ELSIF NEW."status"::text = 'UNMATCHED' THEN
    IF NEW."matchedJournalEntryId" IS NOT NULL OR NEW."reconciliationId" IS NOT NULL THEN RAISE EXCEPTION 'An unmatched line names no journal' USING ERRCODE = '23514'; END IF;
  ELSIF NEW."status"::text = 'IGNORED' THEN
    IF OLD."status"::text = 'MATCHED' THEN RAISE EXCEPTION 'Unmatch the line before ignoring it' USING ERRCODE = '23514'; END IF;
    IF NEW."matchedJournalEntryId" IS NOT NULL OR NEW."reconciliationId" IS NOT NULL THEN RAISE EXCEPTION 'An ignored line names no journal' USING ERRCODE = '23514'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS bank_transaction_guard ON "BankTransaction";
CREATE TRIGGER bank_transaction_guard BEFORE INSERT OR UPDATE OR DELETE ON "BankTransaction" FOR EACH ROW EXECUTE FUNCTION guard_bank_transaction();

-- A reconciliation is recorded only when it balances and nothing on the statement is left unexplained, and never changes.
CREATE OR REPLACE FUNCTION guard_bank_reconciliation()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE last_date timestamp;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'A reconciliation is never changed or removed' USING ERRCODE = '23514'; END IF;
  IF NEW."statementBalance" <> NEW."bookBalance" - NEW."outstandingNet" THEN
    RAISE EXCEPTION 'The statement does not agree with the books: statement %, books % less outstanding %', NEW."statementBalance", NEW."bookBalance", NEW."outstandingNet" USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM "BankTransaction" x WHERE x."tenantId" = NEW."tenantId" AND x."bankAccountId" = NEW."bankAccountId" AND x."status"::text = 'UNMATCHED' AND x."transactionDate" < NEW."statementDate" + interval '1 day') THEN
    RAISE EXCEPTION 'Statement lines up to that date are still unmatched' USING ERRCODE = '23514';
  END IF;
  SELECT MAX(x."statementDate") INTO last_date FROM "BankReconciliation" x WHERE x."tenantId" = NEW."tenantId" AND x."bankAccountId" = NEW."bankAccountId";
  IF last_date IS NOT NULL AND NEW."statementDate" <= last_date THEN RAISE EXCEPTION 'A reconciliation is later than the last one' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS bank_reconciliation_guard ON "BankReconciliation";
CREATE TRIGGER bank_reconciliation_guard BEFORE INSERT OR UPDATE OR DELETE ON "BankReconciliation" FOR EACH ROW EXECUTE FUNCTION guard_bank_reconciliation();

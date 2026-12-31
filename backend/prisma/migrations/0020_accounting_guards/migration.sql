-- Step 6 guards: account roles, the lock date, documents that make journals, and reversals. Triggers only; the tables and columns are in 0000_baseline.
-- Journals still cannot be edited once posted (0011); these add what accounting needs on top.

-- Which kind of account may play which role. A company cannot point "cash" at a revenue account.
CREATE OR REPLACE FUNCTION guard_account_mapping()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  kind text;
  active boolean;
  want text;
BEGIN
  SELECT a."type"::text, a."isActive" INTO kind, active FROM "Account" a WHERE a."id" = NEW."accountId" AND a."tenantId" = NEW."tenantId";
  IF kind IS NULL THEN RAISE EXCEPTION 'The account does not exist' USING ERRCODE = '23514'; END IF;
  IF NOT active THEN RAISE EXCEPTION 'An inactive account cannot be used for a role' USING ERRCODE = '23514'; END IF;
  want := CASE NEW."role"::text
    WHEN 'CASH' THEN 'ASSET' WHEN 'CARD_CLEARING' THEN 'ASSET' WHEN 'TRANSFER_CLEARING' THEN 'ASSET' WHEN 'MOBILE_CLEARING' THEN 'ASSET'
    WHEN 'OTHER_CLEARING' THEN 'ASSET' WHEN 'CASH_IN_TRANSIT' THEN 'ASSET' WHEN 'INVENTORY' THEN 'ASSET'
    WHEN 'GOODS_RECEIVED_NOT_INVOICED' THEN 'LIABILITY' WHEN 'SALES_TAX_PAYABLE' THEN 'LIABILITY'
    WHEN 'SALES_REVENUE' THEN 'REVENUE'
    WHEN 'COST_OF_GOODS_SOLD' THEN 'EXPENSE' WHEN 'CASH_OVER_SHORT' THEN 'EXPENSE' WHEN 'TILL_EXPENSE' THEN 'EXPENSE'
    WHEN 'RETAINED_EARNINGS' THEN 'EQUITY' END;
  IF kind <> want THEN
    RAISE EXCEPTION '% must be an % account, not %', NEW."role", lower(want), lower(kind) USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS account_mapping_guard ON "AccountMapping";
CREATE TRIGGER account_mapping_guard BEFORE INSERT OR UPDATE ON "AccountMapping" FOR EACH ROW EXECUTE FUNCTION guard_account_mapping();

-- Journals made by the system: the document must exist (and a till session must be closed), and the journal says which document it is for.
CREATE OR REPLACE FUNCTION guard_journal_source()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW."sourceType" IS NULL) <> (NEW."sourceId" IS NULL) THEN
    RAISE EXCEPTION 'A journal''s source type and source id go together' USING ERRCODE = '23514';
  END IF;
  IF NEW."sourceType" IS NULL THEN RETURN NEW; END IF;
  IF NEW."sourceType" = 'TILL_SESSION' THEN
    IF NOT EXISTS (SELECT 1 FROM "TillSession" s WHERE s."id" = NEW."sourceId" AND s."tenantId" = NEW."tenantId" AND s."status" = 'CLOSED') THEN
      RAISE EXCEPTION 'A till session is posted to the books only after it is closed' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."sourceType" = 'GOODS_RECEIPT' THEN
    IF NOT EXISTS (SELECT 1 FROM "GoodsReceipt" r WHERE r."id" = NEW."sourceId" AND r."tenantId" = NEW."tenantId") THEN
      RAISE EXCEPTION 'The goods receipt does not exist' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."sourceType" = 'YEAR_END' THEN
    IF NOT NEW."isClosing" THEN RAISE EXCEPTION 'A year-end journal is a closing journal' USING ERRCODE = '23514'; END IF;
  ELSE
    RAISE EXCEPTION 'Unknown journal source %', NEW."sourceType" USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS journal_source_guard ON "JournalEntry";
CREATE TRIGGER journal_source_guard BEFORE INSERT ON "JournalEntry" FOR EACH ROW EXECUTE FUNCTION guard_journal_source();

-- Posting: not into a locked period; a reversal must exactly cancel the journal it reverses; a closing journal touches only profit-and-loss accounts and equity.
-- Reversing: the original can be marked reversed only once a posted journal that cancels it exists.
CREATE OR REPLACE FUNCTION guard_journal_posting()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  locked timestamp;
  orig record;
BEGIN
  IF NEW."status"::text = 'POSTED' AND OLD."status"::text = 'DRAFT' THEN
    SELECT s."lockedThrough" INTO locked FROM "AccountingSetting" s WHERE s."tenantId" = NEW."tenantId";
    IF locked IS NOT NULL AND NEW."transactionDate" < locked + interval '1 day' THEN
      RAISE EXCEPTION 'The books are closed through %; post into an open period instead', to_char(locked, 'YYYY-MM-DD') USING ERRCODE = '23514';
    END IF;
    IF NEW."reversalOfId" IS NOT NULL THEN
      SELECT o."status"::text AS status, o."isClosing" AS closing INTO orig FROM "JournalEntry" o WHERE o."id" = NEW."reversalOfId" AND o."tenantId" = NEW."tenantId";
      IF orig IS NULL OR orig.status <> 'POSTED' THEN RAISE EXCEPTION 'Only a posted journal can be reversed' USING ERRCODE = '23514'; END IF;
      IF EXISTS (
        SELECT 1 FROM (SELECT l."accountId", SUM(l."baseDebit" - l."baseCredit") AS net FROM "JournalLine" l
                       WHERE l."tenantId" = NEW."tenantId" AND l."journalEntryId" IN (NEW."id", NEW."reversalOfId") GROUP BY l."accountId") x
        WHERE x.net <> 0
      ) THEN
        RAISE EXCEPTION 'A reversal must cancel the original journal exactly, account by account' USING ERRCODE = '23514';
      END IF;
    END IF;
    IF NEW."isClosing" AND EXISTS (
      SELECT 1 FROM "JournalLine" l JOIN "Account" a ON a."id" = l."accountId" AND a."tenantId" = l."tenantId"
      WHERE l."tenantId" = NEW."tenantId" AND l."journalEntryId" = NEW."id" AND a."type"::text NOT IN ('REVENUE', 'EXPENSE', 'EQUITY')
    ) THEN
      RAISE EXCEPTION 'A closing journal moves profit and loss into equity and touches nothing else' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."status"::text = 'REVERSED' AND OLD."status"::text = 'POSTED' THEN
    IF NOT EXISTS (SELECT 1 FROM "JournalEntry" r WHERE r."tenantId" = OLD."tenantId" AND r."reversalOfId" = OLD."id" AND r."status"::text = 'POSTED') THEN
      RAISE EXCEPTION 'A journal is marked reversed only when a posted journal cancels it' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS journal_posting_guard ON "JournalEntry";
CREATE TRIGGER journal_posting_guard BEFORE UPDATE ON "JournalEntry" FOR EACH ROW EXECUTE FUNCTION guard_journal_posting();

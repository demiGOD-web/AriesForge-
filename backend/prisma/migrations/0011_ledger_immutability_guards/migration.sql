-- Ledger integrity guards: journals, journal lines and stock movements.
-- Additive (functions + triggers only; no tables or enums). Requires the baseline schema.
-- Moved here from the RLS template so they are part of the executable migration chain.
-- Superusers / table owners can still disable triggers; runtime roles must not own these tables.

-- ---------------------------------------------------------------------------
-- Journal entries: DRAFT is editable; POSTED may only be marked REVERSED
-- (nothing else changes); REVERSED is final. Posting is validated in the database.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION prevent_posted_journal_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  debit_total numeric;
  credit_total numeric;
  line_count bigint;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status"::text <> 'DRAFT' THEN
      RAISE EXCEPTION 'Only draft journal entries may be deleted' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD."status"::text = 'REVERSED' THEN
    RAISE EXCEPTION 'Reversed journal entries are immutable' USING ERRCODE = '23514';
  END IF;

  IF OLD."status"::text = 'POSTED' THEN
    -- The only permitted change is status POSTED -> REVERSED with every other column
    -- (except updatedAt) untouched.
    IF NEW."status"::text = 'REVERSED'
       AND (to_jsonb(NEW) - 'status' - 'updatedAt') = (to_jsonb(OLD) - 'status' - 'updatedAt') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Posted journal entries are immutable' USING ERRCODE = '23514';
  END IF;

  -- OLD is DRAFT.
  IF NEW."status"::text = 'REVERSED' THEN
    RAISE EXCEPTION 'A draft journal entry cannot be reversed' USING ERRCODE = '23514';
  END IF;

  IF NEW."status"::text = 'POSTED' THEN
    SELECT COALESCE(SUM("baseDebit"), 0), COALESCE(SUM("baseCredit"), 0), COUNT(*)
      INTO debit_total, credit_total, line_count
      FROM "JournalLine"
     WHERE "tenantId" = OLD."tenantId" AND "journalEntryId" = OLD."id";
    IF line_count < 2 OR debit_total <> credit_total OR debit_total = 0 THEN
      RAISE EXCEPTION 'A journal needs at least two lines and must balance to a non-zero amount before posting'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END $$;

-- ---------------------------------------------------------------------------
-- Journal lines: only editable while the parent journal is DRAFT. On UPDATE both the
-- old and the new parent are checked, so a line cannot be moved out of a posted journal.
-- A missing parent (cascade delete of a draft journal) is allowed.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION assert_journal_lines_editable(target_tenant text, target_journal text)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE journal_status text;
BEGIN
  SELECT "status"::text INTO journal_status FROM "JournalEntry"
   WHERE "tenantId" = target_tenant AND "id" = target_journal;
  IF journal_status IS NOT NULL AND journal_status <> 'DRAFT' THEN
    RAISE EXCEPTION 'Lines of a posted or reversed journal entry are immutable' USING ERRCODE = '23514';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION prevent_posted_journal_line_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    PERFORM assert_journal_lines_editable(OLD."tenantId", OLD."journalEntryId");
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') THEN
    PERFORM assert_journal_lines_editable(NEW."tenantId", NEW."journalEntryId");
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS journal_entry_immutable ON "JournalEntry";
CREATE TRIGGER journal_entry_immutable BEFORE UPDATE OR DELETE ON "JournalEntry"
  FOR EACH ROW EXECUTE FUNCTION prevent_posted_journal_mutation();

DROP TRIGGER IF EXISTS journal_line_immutable ON "JournalLine";
CREATE TRIGGER journal_line_immutable BEFORE INSERT OR UPDATE OR DELETE ON "JournalLine"
  FOR EACH ROW EXECUTE FUNCTION prevent_posted_journal_line_mutation();

-- ---------------------------------------------------------------------------
-- Stock movements are an append-only ledger; corrections use compensating movements.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION prevent_stock_movement_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Stock movements are immutable; create a compensating movement' USING ERRCODE = '23514';
END $$;

DROP TRIGGER IF EXISTS stock_movement_immutable ON "StockMovement";
CREATE TRIGGER stock_movement_immutable BEFORE UPDATE OR DELETE ON "StockMovement"
  FOR EACH ROW EXECUTE FUNCTION prevent_stock_movement_mutation();

-- ---------------------------------------------------------------------------
-- TRUNCATE would bypass the row-level triggers above (and 0010's AuditLog trigger).
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION prevent_ledger_truncate()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is an append-only/ledger table and cannot be truncated', TG_TABLE_NAME USING ERRCODE = '23514';
END $$;

DROP TRIGGER IF EXISTS journal_entry_no_truncate ON "JournalEntry";
CREATE TRIGGER journal_entry_no_truncate BEFORE TRUNCATE ON "JournalEntry"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_ledger_truncate();
DROP TRIGGER IF EXISTS journal_line_no_truncate ON "JournalLine";
CREATE TRIGGER journal_line_no_truncate BEFORE TRUNCATE ON "JournalLine"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_ledger_truncate();
DROP TRIGGER IF EXISTS stock_movement_no_truncate ON "StockMovement";
CREATE TRIGGER stock_movement_no_truncate BEFORE TRUNCATE ON "StockMovement"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_ledger_truncate();
DROP TRIGGER IF EXISTS audit_log_no_truncate ON "AuditLog";
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON "AuditLog"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_ledger_truncate();

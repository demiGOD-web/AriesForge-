-- Payroll integrity hardening. Requires the baseline schema (which includes the payroll tables).
-- This is deliberately additive; it does not enable tenant RLS.

CREATE OR REPLACE FUNCTION prevent_payroll_run_invalid_transition()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."status"::text <> 'DRAFT' THEN
      RAISE EXCEPTION 'Only draft payroll runs may be deleted' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD."status"::text IN ('PAID', 'CANCELLED') THEN
    RAISE EXCEPTION 'Paid or cancelled payroll runs are immutable' USING ERRCODE = '23514';
  END IF;

  IF OLD."status"::text = 'DRAFT' AND NEW."status"::text NOT IN ('DRAFT', 'APPROVED', 'CANCELLED') THEN
    RAISE EXCEPTION 'Invalid payroll status transition from DRAFT' USING ERRCODE = '23514';
  ELSIF OLD."status"::text = 'APPROVED' AND NEW."status"::text NOT IN ('APPROVED', 'PAID') THEN
    RAISE EXCEPTION 'Invalid payroll status transition from APPROVED' USING ERRCODE = '23514';
  END IF;

  IF OLD."status"::text <> 'DRAFT' AND (
    NEW."periodStart" IS DISTINCT FROM OLD."periodStart" OR
    NEW."periodEnd" IS DISTINCT FROM OLD."periodEnd" OR
    NEW."currencyCode" IS DISTINCT FROM OLD."currencyCode" OR
    NEW."baseCurrencyCode" IS DISTINCT FROM OLD."baseCurrencyCode" OR
    NEW."exchangeRateToBase" IS DISTINCT FROM OLD."exchangeRateToBase" OR
    NEW."grossTotal" IS DISTINCT FROM OLD."grossTotal" OR
    NEW."deductionsTotal" IS DISTINCT FROM OLD."deductionsTotal" OR
    NEW."employerContributionsTotal" IS DISTINCT FROM OLD."employerContributionsTotal" OR
    NEW."netTotal" IS DISTINCT FROM OLD."netTotal" OR
    NEW."baseNetTotal" IS DISTINCT FROM OLD."baseNetTotal"
  ) THEN
    RAISE EXCEPTION 'Approved payroll financial data is immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS payroll_run_integrity_guard ON "PayrollRun";
CREATE TRIGGER payroll_run_integrity_guard
BEFORE UPDATE OR DELETE ON "PayrollRun"
FOR EACH ROW EXECUTE FUNCTION prevent_payroll_run_invalid_transition();

CREATE OR REPLACE FUNCTION prevent_non_draft_payroll_line_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE run_status text;
DECLARE run_id text;
BEGIN
  run_id := CASE WHEN TG_OP = 'DELETE' THEN OLD."payrollRunId" ELSE NEW."payrollRunId" END;
  SELECT "status"::text INTO run_status FROM "PayrollRun" WHERE "id" = run_id;
  IF run_status IS NULL AND TG_OP = 'DELETE' THEN
    -- Permit the FK cascade after a draft parent has been deleted; the parent
    -- trigger independently rejects deletion of every non-draft run.
    RETURN OLD;
  END IF;
  IF run_status IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'Payroll lines can only be changed while the run is DRAFT' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS payroll_line_draft_guard ON "PayrollLine";
CREATE TRIGGER payroll_line_draft_guard
BEFORE INSERT OR UPDATE OR DELETE ON "PayrollLine"
FOR EACH ROW EXECUTE FUNCTION prevent_non_draft_payroll_line_mutation();

CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only' USING ERRCODE = '23514';
END;
$$;
DROP TRIGGER IF EXISTS audit_log_append_only ON "AuditLog";
CREATE TRIGGER audit_log_append_only
BEFORE UPDATE OR DELETE ON "AuditLog"
FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_mutation();

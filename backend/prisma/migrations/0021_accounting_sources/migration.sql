-- Stage A of the accounting gaps: more account roles and more documents that make journals. Triggers only; the enum values are in 0000_baseline.
-- Replaces the two functions from 0020 (the triggers that call them stay as they are).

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
    WHEN 'BANK' THEN 'ASSET' WHEN 'ACCOUNTS_RECEIVABLE' THEN 'ASSET' WHEN 'PURCHASE_TAX_RECEIVABLE' THEN 'ASSET'
    WHEN 'GOODS_RECEIVED_NOT_INVOICED' THEN 'LIABILITY' WHEN 'SALES_TAX_PAYABLE' THEN 'LIABILITY'
    WHEN 'ACCOUNTS_PAYABLE' THEN 'LIABILITY' WHEN 'SALARIES_PAYABLE' THEN 'LIABILITY' WHEN 'PAYROLL_LIABILITIES' THEN 'LIABILITY'
    WHEN 'SALES_REVENUE' THEN 'REVENUE'
    WHEN 'COST_OF_GOODS_SOLD' THEN 'EXPENSE' WHEN 'CASH_OVER_SHORT' THEN 'EXPENSE' WHEN 'TILL_EXPENSE' THEN 'EXPENSE'
    WHEN 'STOCK_ADJUSTMENT_EXPENSE' THEN 'EXPENSE' WHEN 'PRODUCTION_OVERHEAD_ABSORBED' THEN 'EXPENSE' WHEN 'PAYROLL_EXPENSE' THEN 'EXPENSE' WHEN 'FX_GAIN_LOSS' THEN 'EXPENSE'
    WHEN 'RETAINED_EARNINGS' THEN 'EQUITY' END;
  IF kind <> want THEN
    RAISE EXCEPTION '% must be an % account, not %', NEW."role", lower(want), lower(kind) USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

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
  ELSIF NEW."sourceType" = 'SUPPLIER_INVOICE' THEN
    IF NOT EXISTS (SELECT 1 FROM "SupplierInvoice" i WHERE i."id" = NEW."sourceId" AND i."tenantId" = NEW."tenantId" AND i."status"::text IN ('APPROVED', 'PARTIALLY_PAID', 'PAID')) THEN
      RAISE EXCEPTION 'A supplier invoice is posted only after it is approved' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."sourceType" = 'SUPPLIER_PAYMENT' THEN
    IF NOT EXISTS (SELECT 1 FROM "SupplierPayment" p WHERE p."id" = NEW."sourceId" AND p."tenantId" = NEW."tenantId") THEN
      RAISE EXCEPTION 'The supplier payment does not exist' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."sourceType" = 'PAYROLL_RUN' THEN
    IF NOT EXISTS (SELECT 1 FROM "PayrollRun" r WHERE r."id" = NEW."sourceId" AND r."tenantId" = NEW."tenantId" AND r."status"::text IN ('APPROVED', 'PAID')) THEN
      RAISE EXCEPTION 'A payroll run is posted only after it is approved' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."sourceType" = 'PAYROLL_PAYMENT' THEN
    IF NOT EXISTS (SELECT 1 FROM "PayrollRun" r WHERE r."id" = NEW."sourceId" AND r."tenantId" = NEW."tenantId" AND r."status"::text = 'PAID') THEN
      RAISE EXCEPTION 'A payroll payment is posted only after the run is marked paid' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."sourceType" = 'STOCK_MOVEMENT' THEN
    IF NOT EXISTS (SELECT 1 FROM "StockMovement" m WHERE m."id" = NEW."sourceId" AND m."tenantId" = NEW."tenantId" AND m."movementType"::text IN ('ADJUSTMENT', 'ISSUE')) THEN
      RAISE EXCEPTION 'Only a stock adjustment or write-off is posted this way' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."sourceType" = 'PRODUCTION_RUN' THEN
    IF NOT EXISTS (SELECT 1 FROM "ProductionRun" r WHERE r."id" = NEW."sourceId" AND r."tenantId" = NEW."tenantId") THEN
      RAISE EXCEPTION 'The production run does not exist' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."sourceType" = 'YEAR_END' THEN
    IF NOT NEW."isClosing" THEN RAISE EXCEPTION 'A year-end journal is a closing journal' USING ERRCODE = '23514'; END IF;
  ELSE
    RAISE EXCEPTION 'Unknown journal source %', NEW."sourceType" USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

-- Supplier bills: the amounts add up, a bill cannot be paid beyond its total, and after it is approved only its payment state moves.
CREATE OR REPLACE FUNCTION guard_supplier_invoice()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."subtotal" <= 0 OR NEW."taxAmount" < 0 OR NEW."total" <> NEW."subtotal" + NEW."taxAmount" THEN
    RAISE EXCEPTION 'A bill''s total must equal its subtotal plus tax, and be above zero' USING ERRCODE = '23514';
  END IF;
  IF NEW."amountPaid" < 0 OR NEW."amountPaid" > NEW."total" THEN
    RAISE EXCEPTION 'A bill cannot be paid beyond its total' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status"::text <> 'DRAFT' OR NEW."amountPaid" <> 0 THEN RAISE EXCEPTION 'A bill starts as an unpaid draft' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD."status"::text = 'VOID' THEN RAISE EXCEPTION 'A voided bill is final' USING ERRCODE = '23514'; END IF;
  IF OLD."status"::text <> 'DRAFT' AND (to_jsonb(NEW) - ARRAY['status', 'amountPaid', 'updatedAt']) <> (to_jsonb(OLD) - ARRAY['status', 'amountPaid', 'updatedAt']) THEN
    RAISE EXCEPTION 'An approved bill cannot be changed; void it and enter it again' USING ERRCODE = '23514';
  END IF;
  IF OLD."status"::text <> NEW."status"::text AND NOT (
       (OLD."status"::text = 'DRAFT' AND NEW."status"::text IN ('APPROVED', 'VOID'))
    OR (OLD."status"::text = 'APPROVED' AND NEW."status"::text IN ('PARTIALLY_PAID', 'PAID', 'VOID'))
    OR (OLD."status"::text = 'PARTIALLY_PAID' AND NEW."status"::text = 'PAID')) THEN
    RAISE EXCEPTION 'A bill cannot go from % to %', OLD."status", NEW."status" USING ERRCODE = '23514';
  END IF;
  IF NEW."status"::text = 'APPROVED' AND (NEW."approvedBy" IS NULL OR NEW."approvedBy" = NEW."createdBy") THEN
    RAISE EXCEPTION 'A bill is approved by someone other than the person who entered it' USING ERRCODE = '23514';
  END IF;
  IF NEW."status"::text = 'VOID' AND NEW."amountPaid" <> 0 THEN RAISE EXCEPTION 'A bill with payments cannot be voided' USING ERRCODE = '23514'; END IF;
  IF NEW."status"::text = 'PAID' AND NEW."amountPaid" <> NEW."total" THEN RAISE EXCEPTION 'A bill is paid only when it is paid in full' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS supplier_invoice_guard ON "SupplierInvoice";
CREATE TRIGGER supplier_invoice_guard BEFORE INSERT OR UPDATE ON "SupplierInvoice" FOR EACH ROW EXECUTE FUNCTION guard_supplier_invoice();

-- Payments are a record of money that left: added, never changed or removed, and only against an approved bill.
CREATE OR REPLACE FUNCTION guard_supplier_payment()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE st text;
BEGIN
  IF TG_OP <> 'INSERT' THEN RAISE EXCEPTION 'Supplier payments are never changed or removed' USING ERRCODE = '23514'; END IF;
  IF NEW."amount" <= 0 OR NEW."baseAmount" <= 0 THEN RAISE EXCEPTION 'A payment must be above zero' USING ERRCODE = '23514'; END IF;
  SELECT i."status"::text INTO st FROM "SupplierInvoice" i WHERE i."id" = NEW."supplierInvoiceId" AND i."tenantId" = NEW."tenantId" AND i."supplierId" = NEW."supplierId" AND i."currencyCode" = NEW."currencyCode";
  IF st IS NULL OR st NOT IN ('APPROVED', 'PARTIALLY_PAID', 'PAID') THEN RAISE EXCEPTION 'A payment goes against an approved bill of the same supplier and currency' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS supplier_payment_guard ON "SupplierPayment";
CREATE TRIGGER supplier_payment_guard BEFORE INSERT OR UPDATE OR DELETE ON "SupplierPayment" FOR EACH ROW EXECUTE FUNCTION guard_supplier_payment();

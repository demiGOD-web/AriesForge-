-- Approved fuel entries can be posted to the books.
ALTER TYPE "AccountRole" ADD VALUE IF NOT EXISTS 'FUEL_EXPENSE';
ALTER TYPE "AccountRole" ADD VALUE IF NOT EXISTS 'OWNER_FUNDS';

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
    WHEN 'RETAINED_EARNINGS' THEN 'EQUITY' WHEN 'OWNER_FUNDS' THEN 'EQUITY' WHEN 'FUEL_EXPENSE' THEN 'EXPENSE' END;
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
  ELSIF NEW."sourceType" = 'CUSTOMER_PAYMENT' THEN
    IF NOT EXISTS (SELECT 1 FROM "CustomerPayment" p WHERE p."id" = NEW."sourceId" AND p."tenantId" = NEW."tenantId" AND p."voidedAt" IS NULL) THEN
      RAISE EXCEPTION 'A customer payment is posted only while it stands (not voided)' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."sourceType" = 'INVOICE' THEN
    IF NOT EXISTS (SELECT 1 FROM "Invoice" i WHERE i."id" = NEW."sourceId" AND i."tenantId" = NEW."tenantId" AND i."status"::text NOT IN ('DRAFT', 'VOID')) THEN
      RAISE EXCEPTION 'An invoice is posted only while it is issued' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."sourceType" = 'FUEL_LOG' THEN
    IF NOT EXISTS (SELECT 1 FROM "FuelLog" f WHERE f."id" = NEW."sourceId" AND f."tenantId" = NEW."tenantId" AND f."status"::text = 'APPROVED') THEN
      RAISE EXCEPTION 'A fuel entry is posted only after it is approved' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW."sourceType" = 'YEAR_END' THEN
    IF NOT NEW."isClosing" THEN RAISE EXCEPTION 'A year-end journal is a closing journal' USING ERRCODE = '23514'; END IF;
  ELSE
    RAISE EXCEPTION 'Unknown journal source %', NEW."sourceType" USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

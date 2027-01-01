ALTER TABLE "Invoice" ADD COLUMN "taxConfigurationId" TEXT, ADD COLUMN "taxRate" DECIMAL(9,4), ADD COLUMN "issuedAt" TIMESTAMP(3), ADD COLUMN "voidedAt" TIMESTAMP(3), ADD COLUMN "voidReason" TEXT;

CREATE OR REPLACE FUNCTION customer_account_balance(t text, c text)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT SUM(p."amount") FROM "SalePayment" p JOIN "Sale" s ON s."id" = p."saleId" AND s."tenantId" = p."tenantId"
                   WHERE p."tenantId" = t AND s."customerId" = c AND p."method"::text = 'ACCOUNT'), 0)
       - COALESCE((SELECT SUM(r."refundTotal") FROM "SaleReturn" r JOIN "Sale" s ON s."id" = r."saleId" AND s."tenantId" = r."tenantId"
                   WHERE r."tenantId" = t AND s."customerId" = c AND r."refundMethod"::text = 'ACCOUNT'), 0)
       - COALESCE((SELECT SUM(x."amount") FROM "CustomerPayment" x WHERE x."tenantId" = t AND x."customerId" = c AND x."voidedAt" IS NULL), 0)
       + COALESCE((SELECT SUM(i."baseTotal") FROM "Invoice" i
                   WHERE i."tenantId" = t AND i."customerId" = c AND i."issuedAt" IS NOT NULL AND i."status"::text NOT IN ('DRAFT', 'VOID')), 0);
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
  ELSIF NEW."sourceType" = 'YEAR_END' THEN
    IF NOT NEW."isClosing" THEN RAISE EXCEPTION 'A year-end journal is a closing journal' USING ERRCODE = '23514'; END IF;
  ELSE
    RAISE EXCEPTION 'Unknown journal source %', NEW."sourceType" USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

-- Once issued, the money on an invoice is fixed. It can be voided, not edited or deleted.
CREATE OR REPLACE FUNCTION guard_issued_invoice() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status"::text = 'DRAFT' THEN RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END; END IF;
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'An issued invoice cannot be deleted' USING ERRCODE = '23514'; END IF;
  IF OLD."status"::text = 'VOID' OR NEW."status"::text = 'DRAFT'
     OR (NEW."customerId", NEW."invoiceNumber", NEW."subtotal", NEW."taxAmount", NEW."total", NEW."baseTotal", NEW."issuedAt")
        IS DISTINCT FROM (OLD."customerId", OLD."invoiceNumber", OLD."subtotal", OLD."taxAmount", OLD."total", OLD."baseTotal", OLD."issuedAt") THEN
    RAISE EXCEPTION 'An issued invoice cannot be changed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER invoice_issued_guard BEFORE UPDATE OR DELETE ON "Invoice" FOR EACH ROW EXECUTE FUNCTION guard_issued_invoice();

-- 0023: customer credit (sales on account). Triggers and functions only; the table, column and enum value are in the baseline.
-- Existing databases need, by hand first: ALTER TYPE "PaymentMethod" ADD VALUE 'ACCOUNT'; ALTER TABLE "Customer" ADD COLUMN "creditLimit" DECIMAL(20,6);
-- and the CustomerPayment table (see the baseline). Run this file in a separate step after the enum value is committed.

-- What a customer owes on account: everything sold on account, less what returns credited back, less payments that are not voided.
CREATE OR REPLACE FUNCTION customer_account_balance(t text, c text)
RETURNS numeric LANGUAGE sql STABLE AS $$
  SELECT COALESCE((SELECT SUM(p."amount") FROM "SalePayment" p JOIN "Sale" s ON s."id" = p."saleId" AND s."tenantId" = p."tenantId"
                   WHERE p."tenantId" = t AND s."customerId" = c AND p."method"::text = 'ACCOUNT'), 0)
       - COALESCE((SELECT SUM(r."refundTotal") FROM "SaleReturn" r JOIN "Sale" s ON s."id" = r."saleId" AND s."tenantId" = r."tenantId"
                   WHERE r."tenantId" = t AND s."customerId" = c AND r."refundMethod"::text = 'ACCOUNT'), 0)
       - COALESCE((SELECT SUM(x."amount") FROM "CustomerPayment" x WHERE x."tenantId" = t AND x."customerId" = c AND x."voidedAt" IS NULL), 0);
$$;


-- A credit limit is not negative.
CREATE OR REPLACE FUNCTION guard_customer_credit()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."creditLimit" IS NOT NULL AND NEW."creditLimit" < 0 THEN RAISE EXCEPTION 'A credit limit cannot be negative' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS customer_credit_guard ON "Customer";
CREATE TRIGGER customer_credit_guard BEFORE INSERT OR UPDATE OF "creditLimit" ON "Customer" FOR EACH ROW EXECUTE FUNCTION guard_customer_credit();

-- A sale on account: it needs a customer with a credit account, is made in the company's base currency, and may not take the customer over their limit.
CREATE OR REPLACE FUNCTION guard_sale_payment_account()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  lim numeric;
BEGIN
  IF NEW."method"::text <> 'ACCOUNT' THEN RETURN NEW; END IF;
  SELECT sa."customerId", sa."currencyCode", sa."baseCurrencyCode" INTO s FROM "Sale" sa WHERE sa."id" = NEW."saleId" AND sa."tenantId" = NEW."tenantId";
  IF s IS NULL OR s."customerId" IS NULL THEN RAISE EXCEPTION 'A sale on account needs a customer' USING ERRCODE = '23514'; END IF;
  IF s."currencyCode" <> s."baseCurrencyCode" THEN RAISE EXCEPTION 'Sales on account are made in the company''s base currency' USING ERRCODE = '23514'; END IF;
  IF NEW."tendered" <> NEW."amount" THEN RAISE EXCEPTION 'A sale on account is for the exact amount' USING ERRCODE = '23514'; END IF;
  SELECT c."creditLimit" INTO lim FROM "Customer" c WHERE c."id" = s."customerId" AND c."tenantId" = NEW."tenantId";
  IF lim IS NULL THEN RAISE EXCEPTION 'This customer has no credit account' USING ERRCODE = '23514'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('custcredit:' || NEW."tenantId" || ':' || s."customerId"));
  IF customer_account_balance(NEW."tenantId", s."customerId") + NEW."amount" > lim THEN
    RAISE EXCEPTION 'This sale would take the customer over their credit limit' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS sale_payment_account_guard ON "SalePayment";
CREATE TRIGGER sale_payment_account_guard BEFORE INSERT ON "SalePayment" FOR EACH ROW EXECUTE FUNCTION guard_sale_payment_account();

-- Crediting a return back to the account: only for sales that were put on the account, and never for more than was put there.
CREATE OR REPLACE FUNCTION guard_sale_return_account()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  onacct numeric;
  before numeric;
BEGIN
  IF NEW."refundMethod"::text <> 'ACCOUNT' THEN RETURN NEW; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('custcredit:' || NEW."tenantId" || ':' || COALESCE((SELECT s."customerId" FROM "Sale" s WHERE s."id" = NEW."saleId" AND s."tenantId" = NEW."tenantId"), '')));
  SELECT COALESCE(SUM(p."amount"), 0) INTO onacct FROM "SalePayment" p WHERE p."saleId" = NEW."saleId" AND p."tenantId" = NEW."tenantId" AND p."method"::text = 'ACCOUNT';
  SELECT COALESCE(SUM(r."refundTotal"), 0) INTO before FROM "SaleReturn" r WHERE r."saleId" = NEW."saleId" AND r."tenantId" = NEW."tenantId" AND r."refundMethod"::text = 'ACCOUNT';
  IF before + NEW."refundTotal" > onacct THEN
    RAISE EXCEPTION 'Only what was sold on account can be credited back to the account' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS sale_return_account_guard ON "SaleReturn";
CREATE TRIGGER sale_return_account_guard BEFORE INSERT ON "SaleReturn" FOR EACH ROW EXECUTE FUNCTION guard_sale_return_account();

-- A till count is for money in the drawer or terminal; a debt is not counted.
CREATE OR REPLACE FUNCTION guard_till_count_not_account()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."method"::text = 'ACCOUNT' THEN RAISE EXCEPTION 'Sales on account are not counted at the till' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS till_count_not_account ON "TillSessionCount";
CREATE TRIGGER till_count_not_account BEFORE INSERT ON "TillSessionCount" FOR EACH ROW EXECUTE FUNCTION guard_till_count_not_account();

-- Payments received from customers: base currency, above zero, never more than is owed, and never edited. The only change allowed is voiding, once.
CREATE OR REPLACE FUNCTION guard_customer_payment()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  base text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."amount" <= 0 THEN RAISE EXCEPTION 'A payment is for an amount above zero' USING ERRCODE = '23514'; END IF;
    IF NEW."method"::text = 'ACCOUNT' THEN RAISE EXCEPTION 'A payment is made with cash, card, transfer, mobile or another method' USING ERRCODE = '23514'; END IF;
    IF NEW."voidedAt" IS NOT NULL OR NEW."voidedBy" IS NOT NULL OR NEW."voidReason" IS NOT NULL THEN RAISE EXCEPTION 'A payment starts out not voided' USING ERRCODE = '23514'; END IF;
    SELECT t."baseCurrencyCode" INTO base FROM "Tenant" t WHERE t."id" = NEW."tenantId";
    IF NEW."currencyCode" <> base THEN RAISE EXCEPTION 'Customer payments are in the company''s base currency' USING ERRCODE = '23514'; END IF;
    PERFORM pg_advisory_xact_lock(hashtext('custcredit:' || NEW."tenantId" || ':' || NEW."customerId"));
    IF NEW."amount" > customer_account_balance(NEW."tenantId", NEW."customerId") THEN
      RAISE EXCEPTION 'A payment cannot be more than the customer owes' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."voidedAt" IS NOT NULL THEN RAISE EXCEPTION 'A voided payment cannot change' USING ERRCODE = '23514'; END IF;
  IF NEW."voidedAt" IS NULL OR NEW."voidedBy" IS NULL OR length(btrim(COALESCE(NEW."voidReason", ''))) = 0 THEN
    RAISE EXCEPTION 'A payment can only be voided, with the person and the reason' USING ERRCODE = '23514';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."no" <> OLD."no" OR NEW."customerId" <> OLD."customerId" OR NEW."branchId" <> OLD."branchId"
     OR NEW."method" <> OLD."method" OR NEW."currencyCode" <> OLD."currencyCode" OR NEW."amount" <> OLD."amount" OR NEW."receivedAt" <> OLD."receivedAt"
     OR NEW."receivedBy" <> OLD."receivedBy" OR NEW."reference" IS DISTINCT FROM OLD."reference" OR NEW."clientRef" IS DISTINCT FROM OLD."clientRef" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'A payment cannot be edited; void it and record it again' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS customer_payment_guard ON "CustomerPayment";
CREATE TRIGGER customer_payment_guard BEFORE INSERT OR UPDATE ON "CustomerPayment" FOR EACH ROW EXECUTE FUNCTION guard_customer_payment();

CREATE OR REPLACE FUNCTION prevent_customer_payment_delete()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Deleting a whole company takes its payments with it; nothing else may delete one.
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "Tenant" t WHERE t."id" = OLD."tenantId") THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Customer payments are never deleted; void the payment instead' USING ERRCODE = '23514';
END;
$$;
DROP TRIGGER IF EXISTS customer_payment_no_delete ON "CustomerPayment";
CREATE TRIGGER customer_payment_no_delete BEFORE DELETE ON "CustomerPayment" FOR EACH ROW EXECUTE FUNCTION prevent_customer_payment_delete();
DROP TRIGGER IF EXISTS customer_payment_no_truncate ON "CustomerPayment";
CREATE TRIGGER customer_payment_no_truncate BEFORE TRUNCATE ON "CustomerPayment" FOR EACH STATEMENT EXECUTE FUNCTION prevent_customer_payment_delete();

-- Journal sources: customer payments are now one.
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
  ELSIF NEW."sourceType" = 'YEAR_END' THEN
    IF NOT NEW."isClosing" THEN RAISE EXCEPTION 'A year-end journal is a closing journal' USING ERRCODE = '23514'; END IF;
  ELSE
    RAISE EXCEPTION 'Unknown journal source %', NEW."sourceType" USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

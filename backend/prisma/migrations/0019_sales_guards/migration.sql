-- Step 5 guards: till sessions, sales, payments, returns and counts. Triggers only; the tables are in 0000_baseline.
-- The service enforces the same rules first; these make the database refuse a wrong or edited record even if some code path forgets.

-- Records of what happened are never edited or emptied out. (Rows can still go when a whole company is deleted.)
CREATE OR REPLACE FUNCTION prevent_sales_record_change()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Sales records cannot be changed; record a return or a correction instead' USING ERRCODE = '23514';
END;
$$;

-- A till's stock location cannot move once the till has been used.
CREATE OR REPLACE FUNCTION guard_till()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."warehouseId" <> OLD."warehouseId" AND EXISTS (SELECT 1 FROM "TillSession" s WHERE s."tenantId" = OLD."tenantId" AND s."tillId" = OLD."id") THEN
    RAISE EXCEPTION 'A till that has been used cannot move to another location' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS till_guard ON "Till";
CREATE TRIGGER till_guard BEFORE UPDATE ON "Till" FOR EACH ROW EXECUTE FUNCTION guard_till();

-- Till session: starts open with a float, at most one open per till, and can only go from open to closed, once.
CREATE OR REPLACE FUNCTION guard_till_session()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."openingFloat" < 0 THEN RAISE EXCEPTION 'The opening float cannot be negative' USING ERRCODE = '23514'; END IF;
    IF NEW."status" <> 'OPEN' OR NEW."closedAt" IS NOT NULL OR NEW."closedBy" IS NOT NULL THEN
      RAISE EXCEPTION 'A till session starts open' USING ERRCODE = '23514';
    END IF;
    -- Two people opening the same till at once queue here, so the second one sees the first.
    PERFORM pg_advisory_xact_lock(hashtext('till:' || NEW."tenantId" || ':' || NEW."tillId"));
    IF EXISTS (SELECT 1 FROM "TillSession" s WHERE s."tenantId" = NEW."tenantId" AND s."tillId" = NEW."tillId" AND s."status" = 'OPEN' AND s."id" <> NEW."id") THEN
      RAISE EXCEPTION 'This till already has an open session' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD."status" = 'CLOSED' THEN RAISE EXCEPTION 'A closed till session cannot be changed' USING ERRCODE = '23514'; END IF;
  IF NEW."tenantId" <> OLD."tenantId" OR NEW."tillId" <> OLD."tillId" OR NEW."no" <> OLD."no" OR NEW."openingFloat" <> OLD."openingFloat"
     OR NEW."openedBy" <> OLD."openedBy" OR NEW."openedAt" <> OLD."openedAt" THEN
    RAISE EXCEPTION 'How a till session was opened cannot be changed' USING ERRCODE = '23514';
  END IF;
  IF NEW."status" <> 'CLOSED' THEN RAISE EXCEPTION 'An open till session can only be closed' USING ERRCODE = '23514'; END IF;
  IF NEW."closedBy" IS NULL OR NEW."closedAt" IS NULL THEN RAISE EXCEPTION 'Closing a till session records who closed it and when' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS till_session_guard ON "TillSession";
CREATE TRIGGER till_session_guard BEFORE INSERT OR UPDATE ON "TillSession" FOR EACH ROW EXECUTE FUNCTION guard_till_session();
DROP TRIGGER IF EXISTS till_session_no_truncate ON "TillSession";
CREATE TRIGGER till_session_no_truncate BEFORE TRUNCATE ON "TillSession" FOR EACH STATEMENT EXECUTE FUNCTION prevent_sales_record_change();

-- A session is not closed until its cash has been counted.
CREATE OR REPLACE FUNCTION check_till_session_counted()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "TillSessionCount" c WHERE c."tenantId" = NEW."tenantId" AND c."sessionId" = NEW."id" AND c."method" = 'CASH') THEN
    RAISE EXCEPTION 'A till session cannot close without a cash count' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS till_session_counted ON "TillSession";
CREATE CONSTRAINT TRIGGER till_session_counted AFTER UPDATE ON "TillSession" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  WHEN (OLD."status" = 'OPEN' AND NEW."status" = 'CLOSED') EXECUTE FUNCTION check_till_session_counted();

-- Counts are written as the session closes, and what was expected must be exactly what the records add up to.
CREATE OR REPLACE FUNCTION guard_till_session_count()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
  want numeric;
BEGIN
  SELECT t."status", t."openingFloat" INTO s FROM "TillSession" t WHERE t."id" = NEW."sessionId" AND t."tenantId" = NEW."tenantId";
  IF s IS NULL OR s."status" <> 'CLOSED' THEN RAISE EXCEPTION 'Counts belong to a closed till session' USING ERRCODE = '23514'; END IF;
  IF NEW."counted" < 0 THEN RAISE EXCEPTION 'A count cannot be negative' USING ERRCODE = '23514'; END IF;
  IF NEW."difference" <> NEW."counted" - NEW."expected" THEN RAISE EXCEPTION 'The difference must be counted minus expected' USING ERRCODE = '23514'; END IF;
  want := CASE WHEN NEW."method" = 'CASH' THEN s."openingFloat" ELSE 0 END
    + COALESCE((SELECT SUM(p."amount") FROM "SalePayment" p JOIN "Sale" sa ON sa."id" = p."saleId" AND sa."tenantId" = p."tenantId"
                WHERE sa."sessionId" = NEW."sessionId" AND sa."tenantId" = NEW."tenantId" AND p."method" = NEW."method"), 0)
    - COALESCE((SELECT SUM(r."refundTotal") FROM "SaleReturn" r WHERE r."sessionId" = NEW."sessionId" AND r."tenantId" = NEW."tenantId" AND r."refundMethod" = NEW."method"), 0)
    + CASE WHEN NEW."method" = 'CASH' THEN COALESCE((SELECT SUM(CASE WHEN m."kind" = 'PAID_IN' THEN m."amount" ELSE -m."amount" END)
                FROM "TillCashMovement" m WHERE m."sessionId" = NEW."sessionId" AND m."tenantId" = NEW."tenantId"), 0) ELSE 0 END;
  IF NEW."expected" <> want THEN
    RAISE EXCEPTION 'The expected amount does not match the sales, refunds and cash movements of the session' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS till_session_count_guard ON "TillSessionCount";
CREATE TRIGGER till_session_count_guard BEFORE INSERT ON "TillSessionCount" FOR EACH ROW EXECUTE FUNCTION guard_till_session_count();
DROP TRIGGER IF EXISTS till_session_count_no_update ON "TillSessionCount";
CREATE TRIGGER till_session_count_no_update BEFORE UPDATE ON "TillSessionCount" FOR EACH ROW EXECUTE FUNCTION prevent_sales_record_change();
DROP TRIGGER IF EXISTS till_session_count_no_truncate ON "TillSessionCount";
CREATE TRIGGER till_session_count_no_truncate BEFORE TRUNCATE ON "TillSessionCount" FOR EACH STATEMENT EXECUTE FUNCTION prevent_sales_record_change();

-- Cash in and out of the drawer: only while the session is open, always with an amount above zero and a reason.
CREATE OR REPLACE FUNCTION guard_till_cash_movement()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."amount" <= 0 THEN RAISE EXCEPTION 'A cash movement needs an amount above zero' USING ERRCODE = '23514'; END IF;
  IF length(btrim(NEW."reason")) = 0 THEN RAISE EXCEPTION 'A cash movement needs a reason' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM "TillSession" s WHERE s."id" = NEW."sessionId" AND s."tenantId" = NEW."tenantId" AND s."status" = 'OPEN') THEN
    RAISE EXCEPTION 'Cash can only be moved in an open till session' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS till_cash_movement_guard ON "TillCashMovement";
CREATE TRIGGER till_cash_movement_guard BEFORE INSERT ON "TillCashMovement" FOR EACH ROW EXECUTE FUNCTION guard_till_cash_movement();
DROP TRIGGER IF EXISTS till_cash_movement_no_update ON "TillCashMovement";
CREATE TRIGGER till_cash_movement_no_update BEFORE UPDATE ON "TillCashMovement" FOR EACH ROW EXECUTE FUNCTION prevent_sales_record_change();
DROP TRIGGER IF EXISTS till_cash_movement_no_truncate ON "TillCashMovement";
CREATE TRIGGER till_cash_movement_no_truncate BEFORE TRUNCATE ON "TillCashMovement" FOR EACH STATEMENT EXECUTE FUNCTION prevent_sales_record_change();

-- A sale: rung on an open session of a till at the sale's own location, with totals that agree with each other.
CREATE OR REPLACE FUNCTION guard_sale()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  s record;
BEGIN
  SELECT t."status", k."warehouseId" INTO s FROM "TillSession" t JOIN "Till" k ON k."id" = t."tillId" AND k."tenantId" = t."tenantId"
    WHERE t."id" = NEW."sessionId" AND t."tenantId" = NEW."tenantId";
  IF s IS NULL OR s."status" <> 'OPEN' THEN RAISE EXCEPTION 'Sales can only be rung on an open till session' USING ERRCODE = '23514'; END IF;
  IF s."warehouseId" <> NEW."warehouseId" THEN RAISE EXCEPTION 'The sale is not at the till''s location' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM "Warehouse" w WHERE w."id" = NEW."warehouseId" AND w."tenantId" = NEW."tenantId" AND w."branchId" = NEW."branchId") THEN
    RAISE EXCEPTION 'The sale''s branch is not the branch of its location' USING ERRCODE = '23514';
  END IF;
  IF NEW."subtotal" < 0 OR NEW."discountTotal" < 0 OR NEW."taxTotal" < 0 OR NEW."total" < 0 OR NEW."changeGiven" < 0 OR NEW."baseTotal" < 0 OR NEW."exchangeRateToBase" <= 0 THEN
    RAISE EXCEPTION 'Sale amounts cannot be negative' USING ERRCODE = '23514';
  END IF;
  IF NEW."total" <> NEW."subtotal" + NEW."taxTotal" THEN RAISE EXCEPTION 'A sale total is its subtotal plus its tax' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS sale_guard ON "Sale";
CREATE TRIGGER sale_guard BEFORE INSERT ON "Sale" FOR EACH ROW EXECUTE FUNCTION guard_sale();
DROP TRIGGER IF EXISTS sale_no_update ON "Sale";
CREATE TRIGGER sale_no_update BEFORE UPDATE ON "Sale" FOR EACH ROW EXECUTE FUNCTION prevent_sales_record_change();
DROP TRIGGER IF EXISTS sale_no_truncate ON "Sale";
CREATE TRIGGER sale_no_truncate BEFORE TRUNCATE ON "Sale" FOR EACH STATEMENT EXECUTE FUNCTION prevent_sales_record_change();

CREATE OR REPLACE FUNCTION guard_sale_line()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."quantity" <= 0 THEN RAISE EXCEPTION 'A sale line needs a quantity above zero' USING ERRCODE = '23514'; END IF;
  IF NEW."listPrice" < 0 OR NEW."unitPrice" < 0 OR NEW."discountAmount" < 0 OR NEW."taxAmount" < 0 OR NEW."lineNet" < 0 OR NEW."taxRate" < 0 THEN
    RAISE EXCEPTION 'Sale line amounts cannot be negative' USING ERRCODE = '23514';
  END IF;
  IF NEW."lineTotal" <> NEW."lineNet" + NEW."taxAmount" THEN RAISE EXCEPTION 'A line total is its net amount plus its tax' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM "Sale" s WHERE s."id" = NEW."saleId" AND s."tenantId" = NEW."tenantId") THEN
    RAISE EXCEPTION 'The sale line has no sale' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS sale_line_guard ON "SaleLine";
CREATE TRIGGER sale_line_guard BEFORE INSERT ON "SaleLine" FOR EACH ROW EXECUTE FUNCTION guard_sale_line();
DROP TRIGGER IF EXISTS sale_line_no_update ON "SaleLine";
CREATE TRIGGER sale_line_no_update BEFORE UPDATE ON "SaleLine" FOR EACH ROW EXECUTE FUNCTION prevent_sales_record_change();
DROP TRIGGER IF EXISTS sale_line_no_truncate ON "SaleLine";
CREATE TRIGGER sale_line_no_truncate BEFORE TRUNCATE ON "SaleLine" FOR EACH STATEMENT EXECUTE FUNCTION prevent_sales_record_change();

-- Only cash can be handed over in excess; every other method is for the exact amount.
CREATE OR REPLACE FUNCTION guard_sale_payment()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."amount" <= 0 THEN RAISE EXCEPTION 'A payment needs an amount above zero' USING ERRCODE = '23514'; END IF;
  IF NEW."tendered" < NEW."amount" THEN RAISE EXCEPTION 'A payment cannot hand over less than it pays' USING ERRCODE = '23514'; END IF;
  IF NEW."method" <> 'CASH' AND NEW."tendered" <> NEW."amount" THEN RAISE EXCEPTION 'Only cash can be handed over in excess' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM "Sale" s WHERE s."id" = NEW."saleId" AND s."tenantId" = NEW."tenantId") THEN
    RAISE EXCEPTION 'The payment has no sale' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS sale_payment_guard ON "SalePayment";
CREATE TRIGGER sale_payment_guard BEFORE INSERT ON "SalePayment" FOR EACH ROW EXECUTE FUNCTION guard_sale_payment();
DROP TRIGGER IF EXISTS sale_payment_no_update ON "SalePayment";
CREATE TRIGGER sale_payment_no_update BEFORE UPDATE ON "SalePayment" FOR EACH ROW EXECUTE FUNCTION prevent_sales_record_change();
DROP TRIGGER IF EXISTS sale_payment_no_truncate ON "SalePayment";
CREATE TRIGGER sale_payment_no_truncate BEFORE TRUNCATE ON "SalePayment" FOR EACH STATEMENT EXECUTE FUNCTION prevent_sales_record_change();

-- At the end of the transaction that makes a sale, its lines and payments must add up to it. A sale that does not balance cannot be saved.
CREATE OR REPLACE FUNCTION check_sale_balanced()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  l record;
  p record;
BEGIN
  SELECT COUNT(*) AS n, COALESCE(SUM("lineNet"), 0) AS net, COALESCE(SUM("taxAmount"), 0) AS tax, COALESCE(SUM("lineTotal"), 0) AS total, COALESCE(SUM("discountAmount"), 0) AS disc
    INTO l FROM "SaleLine" WHERE "saleId" = NEW."id" AND "tenantId" = NEW."tenantId";
  IF l.n = 0 THEN RAISE EXCEPTION 'A sale needs at least one line' USING ERRCODE = '23514'; END IF;
  IF l.net <> NEW."subtotal" OR l.tax <> NEW."taxTotal" OR l.total <> NEW."total" OR l.disc <> NEW."discountTotal" THEN
    RAISE EXCEPTION 'The sale totals do not match its lines' USING ERRCODE = '23514';
  END IF;
  SELECT COALESCE(SUM("amount"), 0) AS amount, COALESCE(SUM(CASE WHEN "method" = 'CASH' THEN "tendered" - "amount" ELSE 0 END), 0) AS change
    INTO p FROM "SalePayment" WHERE "saleId" = NEW."id" AND "tenantId" = NEW."tenantId";
  IF p.amount <> NEW."total" THEN RAISE EXCEPTION 'The payments do not add up to the sale total' USING ERRCODE = '23514'; END IF;
  IF p.change <> NEW."changeGiven" THEN RAISE EXCEPTION 'The change given does not match the cash handed over' USING ERRCODE = '23514'; END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS sale_balanced ON "Sale";
CREATE CONSTRAINT TRIGGER sale_balanced AFTER INSERT ON "Sale" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_sale_balanced();

-- A return: paid back at an open till session, for a sale that exists.
CREATE OR REPLACE FUNCTION guard_sale_return()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."refundTotal" <= 0 THEN RAISE EXCEPTION 'A return pays back an amount above zero' USING ERRCODE = '23514'; END IF;
  IF length(btrim(NEW."reason")) = 0 THEN RAISE EXCEPTION 'A return needs a reason' USING ERRCODE = '23514'; END IF;
  IF NOT EXISTS (SELECT 1 FROM "Sale" s WHERE s."id" = NEW."saleId" AND s."tenantId" = NEW."tenantId") THEN
    RAISE EXCEPTION 'The return has no sale' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "TillSession" t WHERE t."id" = NEW."sessionId" AND t."tenantId" = NEW."tenantId" AND t."status" = 'OPEN') THEN
    RAISE EXCEPTION 'Returns can only be paid out in an open till session' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS sale_return_guard ON "SaleReturn";
CREATE TRIGGER sale_return_guard BEFORE INSERT ON "SaleReturn" FOR EACH ROW EXECUTE FUNCTION guard_sale_return();
DROP TRIGGER IF EXISTS sale_return_no_update ON "SaleReturn";
CREATE TRIGGER sale_return_no_update BEFORE UPDATE ON "SaleReturn" FOR EACH ROW EXECUTE FUNCTION prevent_sales_record_change();
DROP TRIGGER IF EXISTS sale_return_no_truncate ON "SaleReturn";
CREATE TRIGGER sale_return_no_truncate BEFORE TRUNCATE ON "SaleReturn" FOR EACH STATEMENT EXECUTE FUNCTION prevent_sales_record_change();

-- Return lines: the line is on the return's own sale, and across all returns nothing comes back that was not sold
-- or is paid back that was not paid. Returns of the same line queue on a lock so two cannot both pass.
CREATE OR REPLACE FUNCTION guard_sale_return_line()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  r record;
  ln record;
  already record;
BEGIN
  IF NEW."quantity" <= 0 THEN RAISE EXCEPTION 'A returned line needs a quantity above zero' USING ERRCODE = '23514'; END IF;
  IF NEW."amount" < 0 THEN RAISE EXCEPTION 'A refund cannot be negative' USING ERRCODE = '23514'; END IF;
  SELECT x."saleId" INTO r FROM "SaleReturn" x WHERE x."id" = NEW."returnId" AND x."tenantId" = NEW."tenantId";
  SELECT l."saleId", l."quantity", l."lineTotal" INTO ln FROM "SaleLine" l WHERE l."id" = NEW."saleLineId" AND l."tenantId" = NEW."tenantId";
  IF r IS NULL OR ln IS NULL OR ln."saleId" <> r."saleId" THEN RAISE EXCEPTION 'The line is not on this return''s sale' USING ERRCODE = '23514'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('saleline:' || NEW."tenantId" || ':' || NEW."saleLineId"));
  SELECT COALESCE(SUM(x."quantity"), 0) AS qty, COALESCE(SUM(x."amount"), 0) AS amount INTO already
    FROM "SaleReturnLine" x WHERE x."saleLineId" = NEW."saleLineId" AND x."tenantId" = NEW."tenantId";
  IF already.qty + NEW."quantity" > ln."quantity" THEN RAISE EXCEPTION 'More returned than was sold' USING ERRCODE = '23514'; END IF;
  IF already.amount + NEW."amount" > ln."lineTotal" THEN RAISE EXCEPTION 'More paid back than the line cost' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS sale_return_line_guard ON "SaleReturnLine";
CREATE TRIGGER sale_return_line_guard BEFORE INSERT ON "SaleReturnLine" FOR EACH ROW EXECUTE FUNCTION guard_sale_return_line();
DROP TRIGGER IF EXISTS sale_return_line_no_update ON "SaleReturnLine";
CREATE TRIGGER sale_return_line_no_update BEFORE UPDATE ON "SaleReturnLine" FOR EACH ROW EXECUTE FUNCTION prevent_sales_record_change();
DROP TRIGGER IF EXISTS sale_return_line_no_truncate ON "SaleReturnLine";
CREATE TRIGGER sale_return_line_no_truncate BEFORE TRUNCATE ON "SaleReturnLine" FOR EACH STATEMENT EXECUTE FUNCTION prevent_sales_record_change();

-- At the end of the transaction that makes a return, its lines must add up to the amount paid back.
CREATE OR REPLACE FUNCTION check_sale_return_balanced()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  l record;
BEGIN
  SELECT COUNT(*) AS n, COALESCE(SUM("amount"), 0) AS amount INTO l FROM "SaleReturnLine" WHERE "returnId" = NEW."id" AND "tenantId" = NEW."tenantId";
  IF l.n = 0 THEN RAISE EXCEPTION 'A return needs at least one line' USING ERRCODE = '23514'; END IF;
  IF l.amount <> NEW."refundTotal" THEN RAISE EXCEPTION 'The amount paid back does not match the returned lines' USING ERRCODE = '23514'; END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS sale_return_balanced ON "SaleReturn";
CREATE CONSTRAINT TRIGGER sale_return_balanced AFTER INSERT ON "SaleReturn" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_sale_return_balanced();

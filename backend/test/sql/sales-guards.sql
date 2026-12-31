-- Real-database checks for migration 0019 (sales at the till). Run as the database owner after the migration chain.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f test/sql/sales-guards.sql
-- Test rows use ids starting "pgtest-" and are removed at the end.
CREATE OR REPLACE FUNCTION pg_temp.expect(label text, ok boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF NOT ok THEN RAISE EXCEPTION 'CHECK FAILED: %', label; END IF; RAISE NOTICE 'ok  %', label; END $$;
CREATE OR REPLACE FUNCTION pg_temp.refused(label text, stmt text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE stmt; EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'ok  % (%)', label, SQLERRM; RETURN; END;
  RAISE EXCEPTION 'CHECK FAILED: % was allowed', label;
END $$;
-- Runs several statements in one go (a sale needs its lines and payments) and then forces the end-of-transaction checks.
CREATE OR REPLACE FUNCTION pg_temp.refused_all(label text, stmts text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE s text;
BEGIN
  BEGIN
    FOREACH s IN ARRAY stmts LOOP EXECUTE s; END LOOP;
    EXECUTE 'SET CONSTRAINTS ALL IMMEDIATE';
  EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'ok  % (%)', label, SQLERRM; RETURN; END;
  RAISE EXCEPTION 'CHECK FAILED: % was allowed', label;
END $$;

INSERT INTO "Currency"(code, name) VALUES ('ZZS', 'Sales test') ON CONFLICT DO NOTHING;
INSERT INTO "Country"(code, name, "updatedAt") VALUES ('ZS', 'Sales test land', now()) ON CONFLICT DO NOTHING;
INSERT INTO "Tenant"(id, name, slug, "baseCurrencyCode", "updatedAt") VALUES ('pgtest-A', 'A', 'pgtest-sales-a', 'ZZS', now());
INSERT INTO "TenantCountry"("tenantId", "countryCode", "updatedAt") VALUES ('pgtest-A', 'ZS', now());
INSERT INTO "Branch"(id, "tenantId", "countryCode", name, code, "operatingCurrencyCode", "updatedAt") VALUES ('pgtest-br', 'pgtest-A', 'ZS', 'HQ', 'HQ', 'ZZS', now());
INSERT INTO "Warehouse"(id, "tenantId", "branchId", code, name, type, "updatedAt") VALUES ('pgtest-w', 'pgtest-A', 'pgtest-br', 'OUT-01', 'Shop', 'OUTLET', now()), ('pgtest-w2', 'pgtest-A', 'pgtest-br', 'OUT-02', 'Other shop', 'OUTLET', now());
INSERT INTO "Product"(id, "tenantId", sku, name, "updatedAt") VALUES ('pgtest-p', 'pgtest-A', 'PRD-001', 'Cake', now());
INSERT INTO "Till"(id, "tenantId", "warehouseId", code, name, "updatedAt") VALUES ('pgtest-t', 'pgtest-A', 'pgtest-w', 'T1', 'Till 1', now()), ('pgtest-t2', 'pgtest-A', 'pgtest-w2', 'T2', 'Till 2', now());
SELECT pg_temp.refused('two tills with the same code', $$INSERT INTO "Till"(id,"tenantId","warehouseId",code,name,"updatedAt") VALUES ('pgtest-t3','pgtest-A','pgtest-w','T1','Dup',now())$$);

-- Till sessions
SELECT pg_temp.refused('a negative opening float', $$INSERT INTO "TillSession"(id,"tenantId","tillId",no,"openingFloat","openedBy") VALUES ('pgtest-sx','pgtest-A','pgtest-t','TSN-X',-1,'u')$$);
SELECT pg_temp.refused('a session that starts closed', $$INSERT INTO "TillSession"(id,"tenantId","tillId",no,status,"openingFloat","openedBy","closedAt","closedBy") VALUES ('pgtest-sx','pgtest-A','pgtest-t','TSN-X','CLOSED',0,'u',now(),'u')$$);
INSERT INTO "TillSession"(id,"tenantId","tillId",no,"openingFloat","openedBy") VALUES ('pgtest-s1','pgtest-A','pgtest-t','TSN-00001',100,'cashier');
SELECT pg_temp.refused('a second open session on the same till', $$INSERT INTO "TillSession"(id,"tenantId","tillId",no,"openingFloat","openedBy") VALUES ('pgtest-s2','pgtest-A','pgtest-t','TSN-00002',0,'u')$$);
INSERT INTO "TillSession"(id,"tenantId","tillId",no,"openingFloat","openedBy") VALUES ('pgtest-s9','pgtest-A','pgtest-t2','TSN-00009',0,'u');
SELECT pg_temp.expect('another till can have its own open session', (SELECT count(*) = 2 FROM "TillSession" WHERE "tenantId" = 'pgtest-A' AND status = 'OPEN'));
SELECT pg_temp.refused('changing the opening float', $$UPDATE "TillSession" SET "openingFloat" = 500 WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('a till that has been used moving to another location', $$UPDATE "Till" SET "warehouseId" = 'pgtest-w2' WHERE id = 'pgtest-t'$$);
UPDATE "Till" SET name = 'Till one' WHERE id = 'pgtest-t';
SELECT pg_temp.refused('emptying out the sessions', $$TRUNCATE "TillSession"$$);

-- Cash movements
INSERT INTO "TillCashMovement"(id,"tenantId","sessionId",kind,amount,reason,"createdBy") VALUES ('pgtest-m1','pgtest-A','pgtest-s1','PAID_IN',20,'Float top-up','u');
SELECT pg_temp.refused('a cash movement of nothing', $$INSERT INTO "TillCashMovement"(id,"tenantId","sessionId",kind,amount,reason,"createdBy") VALUES ('pgtest-m2','pgtest-A','pgtest-s1','DROP',0,'x','u')$$);
SELECT pg_temp.refused('a cash movement without a reason', $$INSERT INTO "TillCashMovement"(id,"tenantId","sessionId",kind,amount,reason,"createdBy") VALUES ('pgtest-m2','pgtest-A','pgtest-s1','DROP',5,'  ','u')$$);
SELECT pg_temp.refused('editing a cash movement', $$UPDATE "TillCashMovement" SET amount = 1 WHERE id = 'pgtest-m1'$$);

-- A sale needs a place to be rung
SELECT pg_temp.refused('a sale on a session that does not exist', $$INSERT INTO "Sale"(id,"tenantId",no,"sessionId","branchId","warehouseId","currencyCode","baseCurrencyCode","exchangeRateToBase","pricesIncludeTax",subtotal,"discountTotal","taxTotal",total,"baseTotal","soldBy") VALUES ('pgtest-x','pgtest-A','SAL-X','nope','pgtest-br','pgtest-w','ZZS','ZZS',1,true,1,0,0,1,1,'u')$$);
SELECT pg_temp.refused('a sale at another location than the till''s', $$INSERT INTO "Sale"(id,"tenantId",no,"sessionId","branchId","warehouseId","currencyCode","baseCurrencyCode","exchangeRateToBase","pricesIncludeTax",subtotal,"discountTotal","taxTotal",total,"baseTotal","soldBy") VALUES ('pgtest-x','pgtest-A','SAL-X','pgtest-s1','pgtest-br','pgtest-w2','ZZS','ZZS',1,true,1,0,0,1,1,'u')$$);
SELECT pg_temp.refused('a sale total that is not subtotal plus tax', $$INSERT INTO "Sale"(id,"tenantId",no,"sessionId","branchId","warehouseId","currencyCode","baseCurrencyCode","exchangeRateToBase","pricesIncludeTax",subtotal,"discountTotal","taxTotal",total,"baseTotal","soldBy") VALUES ('pgtest-x','pgtest-A','SAL-X','pgtest-s1','pgtest-br','pgtest-w','ZZS','ZZS',1,true,1,0,0,2,2,'u')$$);

-- A sale that balances: lines 20 + 10 (tax 2), paid 10 by card and 20 in cash from 25 handed over
BEGIN;
INSERT INTO "Sale"(id,"tenantId",no,"clientRef","sessionId","branchId","warehouseId","currencyCode","baseCurrencyCode","exchangeRateToBase","pricesIncludeTax",subtotal,"discountTotal","taxTotal",total,"changeGiven","baseTotal","soldBy")
  VALUES ('pgtest-sa1','pgtest-A','SAL-00001','ref-1','pgtest-s1','pgtest-br','pgtest-w','ZZS','ZZS',1,true,28,0,2,30,5,30,'cashier');
INSERT INTO "SaleLine"(id,"tenantId","saleId","productId",sku,"productName",quantity,"listPrice","unitPrice","taxRate","taxAmount","lineNet","lineTotal") VALUES ('pgtest-l1','pgtest-A','pgtest-sa1','pgtest-p','PRD-001','Cake',2,10,10,0.1,2,18,20);
INSERT INTO "SaleLine"(id,"tenantId","saleId","productId",sku,"productName",quantity,"listPrice","unitPrice","taxRate","taxAmount","lineNet","lineTotal") VALUES ('pgtest-l2','pgtest-A','pgtest-sa1','pgtest-p','PRD-001','Cake',1,10,10,0,0,10,10);
INSERT INTO "SalePayment"(id,"tenantId","saleId",method,amount,tendered) VALUES ('pgtest-pay1','pgtest-A','pgtest-sa1','CARD',10,10), ('pgtest-pay2','pgtest-A','pgtest-sa1','CASH',20,25);
COMMIT;
SELECT pg_temp.expect('a balanced sale is saved', (SELECT total = 30 AND "changeGiven" = 5 FROM "Sale" WHERE id = 'pgtest-sa1'));
SELECT pg_temp.refused('the same till sending the same sale again', $$INSERT INTO "Sale"(id,"tenantId",no,"clientRef","sessionId","branchId","warehouseId","currencyCode","baseCurrencyCode","exchangeRateToBase","pricesIncludeTax",subtotal,"discountTotal","taxTotal",total,"baseTotal","soldBy") VALUES ('pgtest-sa9','pgtest-A','SAL-00009','ref-1','pgtest-s1','pgtest-br','pgtest-w','ZZS','ZZS',1,true,1,0,0,1,1,'u')$$);

-- Sales that do not balance are refused when the transaction ends
SELECT pg_temp.refused_all('a sale with no lines', ARRAY[
  $$INSERT INTO "Sale"(id,"tenantId",no,"sessionId","branchId","warehouseId","currencyCode","baseCurrencyCode","exchangeRateToBase","pricesIncludeTax",subtotal,"discountTotal","taxTotal",total,"baseTotal","soldBy") VALUES ('pgtest-b1','pgtest-A','SAL-B1','pgtest-s1','pgtest-br','pgtest-w','ZZS','ZZS',1,true,0,0,0,0,0,'u')$$]);
SELECT pg_temp.refused_all('totals that do not match the lines', ARRAY[
  $$INSERT INTO "Sale"(id,"tenantId",no,"sessionId","branchId","warehouseId","currencyCode","baseCurrencyCode","exchangeRateToBase","pricesIncludeTax",subtotal,"discountTotal","taxTotal",total,"baseTotal","soldBy") VALUES ('pgtest-b2','pgtest-A','SAL-B2','pgtest-s1','pgtest-br','pgtest-w','ZZS','ZZS',1,true,10,0,0,10,10,'u')$$,
  $$INSERT INTO "SaleLine"(id,"tenantId","saleId","productId",sku,"productName",quantity,"listPrice","unitPrice","taxAmount","lineNet","lineTotal") VALUES ('pgtest-bl2','pgtest-A','pgtest-b2','pgtest-p','PRD-001','Cake',1,9,9,0,9,9)$$,
  $$INSERT INTO "SalePayment"(id,"tenantId","saleId",method,amount,tendered) VALUES ('pgtest-bp2','pgtest-A','pgtest-b2','CARD',10,10)$$]);
SELECT pg_temp.refused_all('payments that fall short of the total', ARRAY[
  $$INSERT INTO "Sale"(id,"tenantId",no,"sessionId","branchId","warehouseId","currencyCode","baseCurrencyCode","exchangeRateToBase","pricesIncludeTax",subtotal,"discountTotal","taxTotal",total,"baseTotal","soldBy") VALUES ('pgtest-b3','pgtest-A','SAL-B3','pgtest-s1','pgtest-br','pgtest-w','ZZS','ZZS',1,true,10,0,0,10,10,'u')$$,
  $$INSERT INTO "SaleLine"(id,"tenantId","saleId","productId",sku,"productName",quantity,"listPrice","unitPrice","taxAmount","lineNet","lineTotal") VALUES ('pgtest-bl3','pgtest-A','pgtest-b3','pgtest-p','PRD-001','Cake',1,10,10,0,10,10)$$,
  $$INSERT INTO "SalePayment"(id,"tenantId","saleId",method,amount,tendered) VALUES ('pgtest-bp3','pgtest-A','pgtest-b3','CARD',9,9)$$]);
SELECT pg_temp.refused_all('change that does not match the cash handed over', ARRAY[
  $$INSERT INTO "Sale"(id,"tenantId",no,"sessionId","branchId","warehouseId","currencyCode","baseCurrencyCode","exchangeRateToBase","pricesIncludeTax",subtotal,"discountTotal","taxTotal",total,"changeGiven","baseTotal","soldBy") VALUES ('pgtest-b4','pgtest-A','SAL-B4','pgtest-s1','pgtest-br','pgtest-w','ZZS','ZZS',1,true,10,0,0,10,1,10,'u')$$,
  $$INSERT INTO "SaleLine"(id,"tenantId","saleId","productId",sku,"productName",quantity,"listPrice","unitPrice","taxAmount","lineNet","lineTotal") VALUES ('pgtest-bl4','pgtest-A','pgtest-b4','pgtest-p','PRD-001','Cake',1,10,10,0,10,10)$$,
  $$INSERT INTO "SalePayment"(id,"tenantId","saleId",method,amount,tendered) VALUES ('pgtest-bp4','pgtest-A','pgtest-b4','CASH',10,15)$$]);
SELECT pg_temp.refused('a line of nothing', $$INSERT INTO "SaleLine"(id,"tenantId","saleId","productId",sku,"productName",quantity,"listPrice","unitPrice","taxAmount","lineNet","lineTotal") VALUES ('pgtest-bl5','pgtest-A','pgtest-sa1','pgtest-p','PRD-001','Cake',0,1,1,0,0,0)$$);
SELECT pg_temp.refused('a line total that is not net plus tax', $$INSERT INTO "SaleLine"(id,"tenantId","saleId","productId",sku,"productName",quantity,"listPrice","unitPrice","taxAmount","lineNet","lineTotal") VALUES ('pgtest-bl6','pgtest-A','pgtest-sa1','pgtest-p','PRD-001','Cake',1,1,1,1,1,3)$$);
SELECT pg_temp.refused('a card payment handed over in excess', $$INSERT INTO "SalePayment"(id,"tenantId","saleId",method,amount,tendered) VALUES ('pgtest-bp7','pgtest-A','pgtest-sa1','CARD',5,6)$$);
SELECT pg_temp.refused('a payment of nothing', $$INSERT INTO "SalePayment"(id,"tenantId","saleId",method,amount,tendered) VALUES ('pgtest-bp8','pgtest-A','pgtest-sa1','CASH',0,0)$$);
SELECT pg_temp.refused('editing a sale', $$UPDATE "Sale" SET total = 1 WHERE id = 'pgtest-sa1'$$);
SELECT pg_temp.refused('editing a sale line', $$UPDATE "SaleLine" SET quantity = 1 WHERE id = 'pgtest-l1'$$);
SELECT pg_temp.refused('editing a payment', $$UPDATE "SalePayment" SET amount = 1 WHERE id = 'pgtest-pay1'$$);
SELECT pg_temp.refused('emptying out the sales', $$TRUNCATE "Sale"$$);
SELECT pg_temp.refused('emptying out the sale lines', $$TRUNCATE "SaleLine"$$);

-- Returns: refund 10 for one of the two cakes on line 1, paid back in cash
BEGIN;
INSERT INTO "SaleReturn"(id,"tenantId",no,"saleId","sessionId",reason,"refundMethod","refundTotal","processedBy") VALUES ('pgtest-r1','pgtest-A','RTN-00001','pgtest-sa1','pgtest-s1','Wrong flavour','CASH',10,'manager');
INSERT INTO "SaleReturnLine"(id,"tenantId","returnId","saleLineId",quantity,disposition,amount) VALUES ('pgtest-rl1','pgtest-A','pgtest-r1','pgtest-l1',1,'WASTE',10);
COMMIT;
SELECT pg_temp.expect('a balanced return is saved', (SELECT "refundTotal" = 10 FROM "SaleReturn" WHERE id = 'pgtest-r1'));
SELECT pg_temp.refused_all('returning more than was sold across two returns', ARRAY[
  $$INSERT INTO "SaleReturn"(id,"tenantId",no,"saleId","sessionId",reason,"refundMethod","refundTotal","processedBy") VALUES ('pgtest-r2','pgtest-A','RTN-00002','pgtest-sa1','pgtest-s1','Again','CASH',20,'manager')$$,
  $$INSERT INTO "SaleReturnLine"(id,"tenantId","returnId","saleLineId",quantity,disposition,amount) VALUES ('pgtest-rl2','pgtest-A','pgtest-r2','pgtest-l1',2,'WASTE',20)$$]);
SELECT pg_temp.refused_all('paying back more than the line cost', ARRAY[
  $$INSERT INTO "SaleReturn"(id,"tenantId",no,"saleId","sessionId",reason,"refundMethod","refundTotal","processedBy") VALUES ('pgtest-r3','pgtest-A','RTN-00003','pgtest-sa1','pgtest-s1','Greedy','CASH',11,'manager')$$,
  $$INSERT INTO "SaleReturnLine"(id,"tenantId","returnId","saleLineId",quantity,disposition,amount) VALUES ('pgtest-rl3','pgtest-A','pgtest-r3','pgtest-l1',1,'WASTE',11)$$]);
SELECT pg_temp.refused_all('a return whose lines do not add up to the refund', ARRAY[
  $$INSERT INTO "SaleReturn"(id,"tenantId",no,"saleId","sessionId",reason,"refundMethod","refundTotal","processedBy") VALUES ('pgtest-r4','pgtest-A','RTN-00004','pgtest-sa1','pgtest-s1','Odd','CASH',9,'manager')$$,
  $$INSERT INTO "SaleReturnLine"(id,"tenantId","returnId","saleLineId",quantity,disposition,amount) VALUES ('pgtest-rl4','pgtest-A','pgtest-r4','pgtest-l2',1,'WASTE',10)$$]);
SELECT pg_temp.refused_all('a return with no lines', ARRAY[
  $$INSERT INTO "SaleReturn"(id,"tenantId",no,"saleId","sessionId",reason,"refundMethod","refundTotal","processedBy") VALUES ('pgtest-r5','pgtest-A','RTN-00005','pgtest-sa1','pgtest-s1','Empty','CASH',5,'manager')$$]);
SELECT pg_temp.refused('a return without a reason', $$INSERT INTO "SaleReturn"(id,"tenantId",no,"saleId","sessionId",reason,"refundMethod","refundTotal","processedBy") VALUES ('pgtest-r6','pgtest-A','RTN-00006','pgtest-sa1','pgtest-s1',' ','CASH',5,'manager')$$);
SELECT pg_temp.refused('editing a return', $$UPDATE "SaleReturn" SET reason = 'x' WHERE id = 'pgtest-r1'$$);
SELECT pg_temp.refused('editing a returned line', $$UPDATE "SaleReturnLine" SET quantity = 2 WHERE id = 'pgtest-rl1'$$);

-- Closing the session. Expected cash: float 100 + cash sale 20 - cash refund 10 + paid in 20 = 130. Expected card: 10.
SELECT pg_temp.refused('counts for a session that is still open', $$INSERT INTO "TillSessionCount"(id,"tenantId","sessionId",method,expected,counted,difference) VALUES ('pgtest-c0','pgtest-A','pgtest-s1','CASH',130,130,0)$$);
SELECT pg_temp.refused_all('closing without a cash count', ARRAY[
  $$UPDATE "TillSession" SET status = 'CLOSED', "closedBy" = 'u', "closedAt" = now() WHERE id = 'pgtest-s9'$$]);
SELECT pg_temp.refused('closing without saying who closed it', $$UPDATE "TillSession" SET status = 'CLOSED' WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused_all('an expected amount that the records do not support', ARRAY[
  $$UPDATE "TillSession" SET status = 'CLOSED', "closedBy" = 'u', "closedAt" = now() WHERE id = 'pgtest-s1'$$,
  $$INSERT INTO "TillSessionCount"(id,"tenantId","sessionId",method,expected,counted,difference) VALUES ('pgtest-c1','pgtest-A','pgtest-s1','CASH',131,131,0)$$]);
SELECT pg_temp.refused_all('a difference that is not counted minus expected', ARRAY[
  $$UPDATE "TillSession" SET status = 'CLOSED', "closedBy" = 'u', "closedAt" = now() WHERE id = 'pgtest-s1'$$,
  $$INSERT INTO "TillSessionCount"(id,"tenantId","sessionId",method,expected,counted,difference) VALUES ('pgtest-c1','pgtest-A','pgtest-s1','CASH',130,128,0)$$]);
BEGIN;
UPDATE "TillSession" SET status = 'CLOSED', "closedBy" = 'cashier', "closedAt" = now(), "closingNotes" = 'Short by 2' WHERE id = 'pgtest-s1';
INSERT INTO "TillSessionCount"(id,"tenantId","sessionId",method,expected,counted,difference) VALUES ('pgtest-c1','pgtest-A','pgtest-s1','CASH',130,128,-2), ('pgtest-c2','pgtest-A','pgtest-s1','CARD',10,10,0);
COMMIT;
SELECT pg_temp.expect('a session closes with its counts', (SELECT status = 'CLOSED' FROM "TillSession" WHERE id = 'pgtest-s1') AND (SELECT sum(difference) = -2 FROM "TillSessionCount" WHERE "sessionId" = 'pgtest-s1'));
SELECT pg_temp.refused('counting the same method twice', $$INSERT INTO "TillSessionCount"(id,"tenantId","sessionId",method,expected,counted,difference) VALUES ('pgtest-c3','pgtest-A','pgtest-s1','CARD',10,10,0)$$);
SELECT pg_temp.refused('reopening a closed session', $$UPDATE "TillSession" SET status = 'OPEN' WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('editing a closed session', $$UPDATE "TillSession" SET "closingNotes" = 'changed' WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('editing a count', $$UPDATE "TillSessionCount" SET counted = 130 WHERE id = 'pgtest-c1'$$);
SELECT pg_temp.refused('ringing a sale on a closed session', $$INSERT INTO "Sale"(id,"tenantId",no,"sessionId","branchId","warehouseId","currencyCode","baseCurrencyCode","exchangeRateToBase","pricesIncludeTax",subtotal,"discountTotal","taxTotal",total,"baseTotal","soldBy") VALUES ('pgtest-z1','pgtest-A','SAL-Z1','pgtest-s1','pgtest-br','pgtest-w','ZZS','ZZS',1,true,1,0,0,1,1,'u')$$);
SELECT pg_temp.refused('moving cash in a closed session', $$INSERT INTO "TillCashMovement"(id,"tenantId","sessionId",kind,amount,reason,"createdBy") VALUES ('pgtest-m9','pgtest-A','pgtest-s1','PAID_IN',5,'late','u')$$);
SELECT pg_temp.refused('paying out a return in a closed session', $$INSERT INTO "SaleReturn"(id,"tenantId",no,"saleId","sessionId",reason,"refundMethod","refundTotal","processedBy") VALUES ('pgtest-z2','pgtest-A','RTN-Z2','pgtest-sa1','pgtest-s1','late','CASH',5,'u')$$);
SELECT pg_temp.expect('the till can be opened again after the session closed', (SELECT true FROM (SELECT 1) x WHERE NOT EXISTS (SELECT 1 FROM "TillSession" WHERE "tillId" = 'pgtest-t' AND status = 'OPEN')));
INSERT INTO "TillSession"(id,"tenantId","tillId",no,"openingFloat","openedBy") VALUES ('pgtest-s3','pgtest-A','pgtest-t','TSN-00003',50,'next');

-- Clean up
DELETE FROM "TillSessionCount" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "SaleReturnLine" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "SaleReturn" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "SalePayment" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "SaleLine" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "Sale" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "TillCashMovement" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "TillSession" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "Till" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "Product" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "Warehouse" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "Branch" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "TenantCountry" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "DocumentSequence" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "Tenant" WHERE id = 'pgtest-A';

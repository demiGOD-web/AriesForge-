-- Real-database checks for migration 0023 (customer credit: sales on account, payments from customers). Run as the database owner after the migration chain.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f test/sql/customer-credit-guards.sql
-- Test rows use ids starting "pgtest-" and are removed at the end.
CREATE OR REPLACE FUNCTION pg_temp.expect(label text, ok boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF NOT ok THEN RAISE EXCEPTION 'CHECK FAILED: %', label; END IF; RAISE NOTICE 'ok  %', label; END $$;
CREATE OR REPLACE FUNCTION pg_temp.refused(label text, stmt text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE stmt; EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'ok  % (%)', label, SQLERRM; RETURN; END;
  RAISE EXCEPTION 'CHECK FAILED: % was allowed', label;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.refused_all(label text, stmts text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE s text;
BEGIN
  BEGIN
    FOREACH s IN ARRAY stmts LOOP EXECUTE s; END LOOP;
    EXECUTE 'SET CONSTRAINTS ALL IMMEDIATE';
  EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'ok  % (%)', label, SQLERRM; RETURN; END;
  RAISE EXCEPTION 'CHECK FAILED: % was allowed', label;
END $$;

INSERT INTO "Currency"(code, name) VALUES ('ZZC', 'Credit test'), ('ZZD', 'Other credit test') ON CONFLICT DO NOTHING;
INSERT INTO "Country"(code, name, "updatedAt") VALUES ('ZC', 'Credit test land', now()) ON CONFLICT DO NOTHING;
INSERT INTO "Tenant"(id, name, slug, "baseCurrencyCode", "updatedAt") VALUES ('pgtest-C', 'C', 'pgtest-credit-c', 'ZZC', now());
INSERT INTO "TenantCountry"("tenantId", "countryCode", "updatedAt") VALUES ('pgtest-C', 'ZC', now());
INSERT INTO "Branch"(id, "tenantId", "countryCode", name, code, "operatingCurrencyCode", "updatedAt") VALUES ('pgtest-br', 'pgtest-C', 'ZC', 'HQ', 'HQ', 'ZZC', now());
INSERT INTO "Warehouse"(id, "tenantId", "branchId", code, name, type, "updatedAt") VALUES ('pgtest-w', 'pgtest-C', 'pgtest-br', 'OUT-01', 'Shop', 'OUTLET', now());
INSERT INTO "Product"(id, "tenantId", sku, name, "updatedAt") VALUES ('pgtest-p', 'pgtest-C', 'PRD-001', 'Cake', now());
INSERT INTO "Till"(id, "tenantId", "warehouseId", code, name, "updatedAt") VALUES ('pgtest-t', 'pgtest-C', 'pgtest-w', 'T1', 'Till 1', now());
INSERT INTO "TillSession"(id,"tenantId","tillId",no,"openingFloat","openedBy") VALUES ('pgtest-s1','pgtest-C','pgtest-t','TSN-00001',0,'cashier');

-- Credit limits
INSERT INTO "Customer"(id,"tenantId",name,"creditLimit","updatedAt") VALUES ('pgtest-cu1','pgtest-C','Cafe One',100,now()), ('pgtest-cu2','pgtest-C','Cafe Two',NULL,now());
SELECT pg_temp.refused('a negative credit limit', $$UPDATE "Customer" SET "creditLimit" = -1 WHERE id = 'pgtest-cu1'$$);
SELECT pg_temp.expect('nothing is owed to start with', customer_account_balance('pgtest-C','pgtest-cu1') = 0);

-- Sales on account
BEGIN;
INSERT INTO "Sale"(id,"tenantId",no,"sessionId","branchId","warehouseId","customerId","currencyCode","baseCurrencyCode","exchangeRateToBase","pricesIncludeTax",subtotal,"discountTotal","taxTotal",total,"baseTotal","soldBy") VALUES ('pgtest-a1','pgtest-C','SAL-A1','pgtest-s1','pgtest-br','pgtest-w','pgtest-cu1','ZZC','ZZC',1,true,60,0,0,60,60,'u');
INSERT INTO "SaleLine"(id,"tenantId","saleId","productId",sku,"productName",quantity,"listPrice","unitPrice","taxAmount","lineNet","lineTotal") VALUES ('pgtest-a1-l','pgtest-C','pgtest-a1','pgtest-p','PRD-001','Cake',1,60,60,0,60,60);
INSERT INTO "SalePayment"(id,"tenantId","saleId",method,amount,tendered) VALUES ('pgtest-a1-p','pgtest-C','pgtest-a1','ACCOUNT',60,60);
COMMIT;
SELECT pg_temp.expect('a sale on account within the limit is saved', customer_account_balance('pgtest-C','pgtest-cu1') = 60);
SELECT pg_temp.refused_all('a sale that takes the customer over the limit', ARRAY[
  $$INSERT INTO "Sale"(id,"tenantId",no,"sessionId","branchId","warehouseId","customerId","currencyCode","baseCurrencyCode","exchangeRateToBase","pricesIncludeTax",subtotal,"discountTotal","taxTotal",total,"baseTotal","soldBy") VALUES ('pgtest-a2','pgtest-C','pgtest-a2','pgtest-s1','pgtest-br','pgtest-w','pgtest-cu1','ZZC','ZZC',1,true,41,0,0,41,41,'u')$$,
  $$INSERT INTO "SaleLine"(id,"tenantId","saleId","productId",sku,"productName",quantity,"listPrice","unitPrice","taxAmount","lineNet","lineTotal") VALUES ('pgtest-a2-l','pgtest-C','pgtest-a2','pgtest-p','PRD-001','Cake',1,41,41,0,41,41)$$,
  $$INSERT INTO "SalePayment"(id,"tenantId","saleId",method,amount,tendered) VALUES ('pgtest-a2-p','pgtest-C','pgtest-a2','ACCOUNT',41,41)$$]);
SELECT pg_temp.refused_all('a sale on account without a customer', ARRAY[
  $$INSERT INTO "Sale"(id,"tenantId",no,"sessionId","branchId","warehouseId","customerId","currencyCode","baseCurrencyCode","exchangeRateToBase","pricesIncludeTax",subtotal,"discountTotal","taxTotal",total,"baseTotal","soldBy") VALUES ('pgtest-a3','pgtest-C','pgtest-a3','pgtest-s1','pgtest-br','pgtest-w',NULL,'ZZC','ZZC',1,true,10,0,0,10,10,'u')$$,
  $$INSERT INTO "SaleLine"(id,"tenantId","saleId","productId",sku,"productName",quantity,"listPrice","unitPrice","taxAmount","lineNet","lineTotal") VALUES ('pgtest-a3-l','pgtest-C','pgtest-a3','pgtest-p','PRD-001','Cake',1,10,10,0,10,10)$$,
  $$INSERT INTO "SalePayment"(id,"tenantId","saleId",method,amount,tendered) VALUES ('pgtest-a3-p','pgtest-C','pgtest-a3','ACCOUNT',10,10)$$]);
SELECT pg_temp.refused_all('a sale on account to a customer with no credit account', ARRAY[
  $$INSERT INTO "Sale"(id,"tenantId",no,"sessionId","branchId","warehouseId","customerId","currencyCode","baseCurrencyCode","exchangeRateToBase","pricesIncludeTax",subtotal,"discountTotal","taxTotal",total,"baseTotal","soldBy") VALUES ('pgtest-a4','pgtest-C','pgtest-a4','pgtest-s1','pgtest-br','pgtest-w','pgtest-cu2','ZZC','ZZC',1,true,10,0,0,10,10,'u')$$,
  $$INSERT INTO "SaleLine"(id,"tenantId","saleId","productId",sku,"productName",quantity,"listPrice","unitPrice","taxAmount","lineNet","lineTotal") VALUES ('pgtest-a4-l','pgtest-C','pgtest-a4','pgtest-p','PRD-001','Cake',1,10,10,0,10,10)$$,
  $$INSERT INTO "SalePayment"(id,"tenantId","saleId",method,amount,tendered) VALUES ('pgtest-a4-p','pgtest-C','pgtest-a4','ACCOUNT',10,10)$$]);
SELECT pg_temp.refused_all('a sale on account in another currency than the base one', ARRAY[
  $$INSERT INTO "Sale"(id,"tenantId",no,"sessionId","branchId","warehouseId","customerId","currencyCode","baseCurrencyCode","exchangeRateToBase","pricesIncludeTax",subtotal,"discountTotal","taxTotal",total,"baseTotal","soldBy") VALUES ('pgtest-a5','pgtest-C','pgtest-a5','pgtest-s1','pgtest-br','pgtest-w','pgtest-cu1','ZZD','ZZC',1,true,10,0,0,10,10,'u')$$,
  $$INSERT INTO "SaleLine"(id,"tenantId","saleId","productId",sku,"productName",quantity,"listPrice","unitPrice","taxAmount","lineNet","lineTotal") VALUES ('pgtest-a5-l','pgtest-C','pgtest-a5','pgtest-p','PRD-001','Cake',1,10,10,0,10,10)$$,
  $$INSERT INTO "SalePayment"(id,"tenantId","saleId",method,amount,tendered) VALUES ('pgtest-a5-p','pgtest-C','pgtest-a5','ACCOUNT',10,10)$$]);
SELECT pg_temp.refused_all('a sale on account that claims more was handed over', ARRAY[
  $$INSERT INTO "Sale"(id,"tenantId",no,"sessionId","branchId","warehouseId","customerId","currencyCode","baseCurrencyCode","exchangeRateToBase","pricesIncludeTax",subtotal,"discountTotal","taxTotal",total,"baseTotal","soldBy") VALUES ('pgtest-a6','pgtest-C','pgtest-a6','pgtest-s1','pgtest-br','pgtest-w','pgtest-cu1','ZZC','ZZC',1,true,10,0,0,10,10,'u')$$,
  $$INSERT INTO "SaleLine"(id,"tenantId","saleId","productId",sku,"productName",quantity,"listPrice","unitPrice","taxAmount","lineNet","lineTotal") VALUES ('pgtest-a6-l','pgtest-C','pgtest-a6','pgtest-p','PRD-001','Cake',1,10,10,0,10,10)$$,
  $$INSERT INTO "SalePayment"(id,"tenantId","saleId",method,amount,tendered) VALUES ('pgtest-a6-p','pgtest-C','pgtest-a6','ACCOUNT',10,12)$$]);
BEGIN;
INSERT INTO "Sale"(id,"tenantId",no,"sessionId","branchId","warehouseId","customerId","currencyCode","baseCurrencyCode","exchangeRateToBase","pricesIncludeTax",subtotal,"discountTotal","taxTotal",total,"baseTotal","soldBy") VALUES ('pgtest-a7','pgtest-C','SAL-A7','pgtest-s1','pgtest-br','pgtest-w','pgtest-cu1','ZZC','ZZC',1,true,40,0,0,40,40,'u');
INSERT INTO "SaleLine"(id,"tenantId","saleId","productId",sku,"productName",quantity,"listPrice","unitPrice","taxAmount","lineNet","lineTotal") VALUES ('pgtest-a7-l','pgtest-C','pgtest-a7','pgtest-p','PRD-001','Cake',1,40,40,0,40,40);
INSERT INTO "SalePayment"(id,"tenantId","saleId",method,amount,tendered) VALUES ('pgtest-a7-p','pgtest-C','pgtest-a7','ACCOUNT',40,40);
COMMIT;
SELECT pg_temp.expect('a sale that uses exactly the last of the credit is saved', customer_account_balance('pgtest-C','pgtest-cu1') = 100);
BEGIN;
INSERT INTO "Sale"(id,"tenantId",no,"sessionId","branchId","warehouseId","customerId","currencyCode","baseCurrencyCode","exchangeRateToBase","pricesIncludeTax",subtotal,"discountTotal","taxTotal",total,"baseTotal","soldBy") VALUES ('pgtest-c1','pgtest-C','SAL-C1','pgtest-s1','pgtest-br','pgtest-w','pgtest-cu1','ZZC','ZZC',1,true,15,0,0,15,15,'u');
INSERT INTO "SaleLine"(id,"tenantId","saleId","productId",sku,"productName",quantity,"listPrice","unitPrice","taxAmount","lineNet","lineTotal") VALUES ('pgtest-c1-l','pgtest-C','pgtest-c1','pgtest-p','PRD-001','Cake',1,15,15,0,15,15);
INSERT INTO "SalePayment"(id,"tenantId","saleId",method,amount,tendered) VALUES ('pgtest-c1-p','pgtest-C','pgtest-c1','CASH',15,15);
COMMIT;
SELECT pg_temp.expect('a cash sale does not change what is owed', customer_account_balance('pgtest-C','pgtest-cu1') = 100);
SELECT pg_temp.refused('counting sales on account at the till', $$INSERT INTO "TillSessionCount"(id,"tenantId","sessionId",method,expected,counted,difference) VALUES ('pgtest-k1','pgtest-C','pgtest-s1','ACCOUNT',0,0,0)$$);

-- Credit notes
BEGIN;
INSERT INTO "SaleReturn"(id,"tenantId",no,"saleId","sessionId",reason,"refundMethod","refundTotal","processedBy") VALUES ('pgtest-r1','pgtest-C','RTN-00001','pgtest-a1','pgtest-s1','Wrong flavour','ACCOUNT',20,'manager');
INSERT INTO "SaleReturnLine"(id,"tenantId","returnId","saleLineId",quantity,disposition,amount) VALUES ('pgtest-rl1','pgtest-C','pgtest-r1','pgtest-a1-l',0.5,'WASTE',20);
COMMIT;
SELECT pg_temp.expect('a credit note lowers what is owed', customer_account_balance('pgtest-C','pgtest-cu1') = 80);
SELECT pg_temp.refused_all('crediting back more than was sold on account', ARRAY[
  $$INSERT INTO "SaleReturn"(id,"tenantId",no,"saleId","sessionId",reason,"refundMethod","refundTotal","processedBy") VALUES ('pgtest-r2','pgtest-C','RTN-00002','pgtest-a1','pgtest-s1','Again','ACCOUNT',41,'manager')$$,
  $$INSERT INTO "SaleReturnLine"(id,"tenantId","returnId","saleLineId",quantity,disposition,amount) VALUES ('pgtest-rl2','pgtest-C','pgtest-r2','pgtest-a1-l',0.5,'WASTE',41)$$]);
SELECT pg_temp.refused_all('crediting the account for a cash sale', ARRAY[
  $$INSERT INTO "SaleReturn"(id,"tenantId",no,"saleId","sessionId",reason,"refundMethod","refundTotal","processedBy") VALUES ('pgtest-r3','pgtest-C','RTN-00003','pgtest-c1','pgtest-s1','No','ACCOUNT',5,'manager')$$,
  $$INSERT INTO "SaleReturnLine"(id,"tenantId","returnId","saleLineId",quantity,disposition,amount) VALUES ('pgtest-rl3','pgtest-C','pgtest-r3','pgtest-c1-l',0.1,'WASTE',5)$$]);

-- Payments from customers
INSERT INTO "CustomerPayment"(id,"tenantId",no,"customerId","branchId",method,"currencyCode",amount,"receivedAt","receivedBy") VALUES ('pgtest-y1','pgtest-C','RCP-00001','pgtest-cu1','pgtest-br','TRANSFER','ZZC',30,now(),'acct');
SELECT pg_temp.expect('a payment lowers what is owed', customer_account_balance('pgtest-C','pgtest-cu1') = 50);
SELECT pg_temp.refused('a payment of nothing', $$INSERT INTO "CustomerPayment"(id,"tenantId",no,"customerId","branchId",method,"currencyCode",amount,"receivedAt","receivedBy") VALUES ('pgtest-y2','pgtest-C','RCP-00002','pgtest-cu1','pgtest-br','CASH','ZZC',0,now(),'acct')$$);
SELECT pg_temp.refused('a payment by "account"', $$INSERT INTO "CustomerPayment"(id,"tenantId",no,"customerId","branchId",method,"currencyCode",amount,"receivedAt","receivedBy") VALUES ('pgtest-y2','pgtest-C','RCP-00002','pgtest-cu1','pgtest-br','ACCOUNT','ZZC',1,now(),'acct')$$);
SELECT pg_temp.refused('a payment in another currency than the base one', $$INSERT INTO "CustomerPayment"(id,"tenantId",no,"customerId","branchId",method,"currencyCode",amount,"receivedAt","receivedBy") VALUES ('pgtest-y2','pgtest-C','RCP-00002','pgtest-cu1','pgtest-br','CASH','ZZD',1,now(),'acct')$$);
SELECT pg_temp.refused('a payment of more than is owed', $$INSERT INTO "CustomerPayment"(id,"tenantId",no,"customerId","branchId",method,"currencyCode",amount,"receivedAt","receivedBy") VALUES ('pgtest-y2','pgtest-C','RCP-00002','pgtest-cu1','pgtest-br','CASH','ZZC',50.01,now(),'acct')$$);
SELECT pg_temp.refused('a payment that is born voided', $$INSERT INTO "CustomerPayment"(id,"tenantId",no,"customerId","branchId",method,"currencyCode",amount,"receivedAt","receivedBy","voidedAt","voidedBy","voidReason") VALUES ('pgtest-y2','pgtest-C','RCP-00002','pgtest-cu1','pgtest-br','CASH','ZZC',1,now(),'acct',now(),'u','x')$$);
SELECT pg_temp.refused('editing the amount of a payment', $$UPDATE "CustomerPayment" SET amount = 1 WHERE id = 'pgtest-y1'$$);
SELECT pg_temp.refused('moving a payment to another customer', $$UPDATE "CustomerPayment" SET "customerId" = 'pgtest-cu2' WHERE id = 'pgtest-y1'$$);
SELECT pg_temp.refused('voiding without a reason', $$UPDATE "CustomerPayment" SET "voidedAt" = now(), "voidedBy" = 'u', "voidReason" = ' ' WHERE id = 'pgtest-y1'$$);
SELECT pg_temp.refused('deleting a payment', $$DELETE FROM "CustomerPayment" WHERE id = 'pgtest-y1'$$);
SELECT pg_temp.refused('emptying out the payments', $$TRUNCATE "CustomerPayment"$$);
INSERT INTO "CustomerPayment"(id,"tenantId",no,"customerId","branchId",method,"currencyCode",amount,"receivedAt","receivedBy") VALUES ('pgtest-y3','pgtest-C','RCP-00003','pgtest-cu1','pgtest-br','CASH','ZZC',50,now(),'acct');
SELECT pg_temp.expect('paying the whole debt leaves nothing owed', customer_account_balance('pgtest-C','pgtest-cu1') = 0);
UPDATE "CustomerPayment" SET "voidedAt" = now(), "voidedBy" = 'boss', "voidReason" = 'Entered twice' WHERE id = 'pgtest-y3';
SELECT pg_temp.expect('a voided payment is owed again', customer_account_balance('pgtest-C','pgtest-cu1') = 50);
SELECT pg_temp.refused('changing a voided payment', $$UPDATE "CustomerPayment" SET "voidReason" = 'other' WHERE id = 'pgtest-y3'$$);
SELECT pg_temp.refused('a second payment with the same number', $$INSERT INTO "CustomerPayment"(id,"tenantId",no,"customerId","branchId",method,"currencyCode",amount,"receivedAt","receivedBy") VALUES ('pgtest-y4','pgtest-C','RCP-00001','pgtest-cu1','pgtest-br','CASH','ZZC',1,now(),'acct')$$);

-- Journal sources
INSERT INTO "Account"(id,"tenantId",code,name,type,"updatedAt") VALUES ('pgtest-ac1','pgtest-C','1','Cash','ASSET',now()), ('pgtest-ac2','pgtest-C','2','Receivable','ASSET',now());
SELECT pg_temp.refused('a journal for a voided customer payment', $$INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"sourceType","sourceId","createdBy","updatedAt") VALUES ('pgtest-j1','pgtest-C','pgtest-br','JNL-1',now(),'x','CUSTOMER_PAYMENT','pgtest-y3','u',now())$$);
INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"sourceType","sourceId","createdBy","updatedAt") VALUES ('pgtest-j2','pgtest-C','pgtest-br','JNL-2',now(),'x','CUSTOMER_PAYMENT','pgtest-y1','u',now());
SELECT pg_temp.expect('a journal for a customer payment is allowed', (SELECT count(*) = 1 FROM "JournalEntry" WHERE id = 'pgtest-j2'));

-- Cleaning up: deleting the company removes its payments as well
DELETE FROM "JournalEntry" WHERE "tenantId" = 'pgtest-C';
DELETE FROM "Account" WHERE "tenantId" = 'pgtest-C';
DELETE FROM "SaleReturnLine" WHERE "tenantId" = 'pgtest-C';
DELETE FROM "SaleReturn" WHERE "tenantId" = 'pgtest-C';
DELETE FROM "SalePayment" WHERE "tenantId" = 'pgtest-C';
DELETE FROM "SaleLine" WHERE "tenantId" = 'pgtest-C';
DELETE FROM "Sale" WHERE "tenantId" = 'pgtest-C';
DELETE FROM "TillSession" WHERE "tenantId" = 'pgtest-C';
DELETE FROM "Till" WHERE "tenantId" = 'pgtest-C';
DELETE FROM "Product" WHERE "tenantId" = 'pgtest-C';
DELETE FROM "Warehouse" WHERE "tenantId" = 'pgtest-C';
DELETE FROM "DocumentSequence" WHERE "tenantId" = 'pgtest-C';
DELETE FROM "Tenant" WHERE id = 'pgtest-C';
SELECT pg_temp.expect('deleting the company took its payments and branch with it', (SELECT count(*) = 0 FROM "CustomerPayment" WHERE "tenantId" = 'pgtest-C') AND (SELECT count(*) = 0 FROM "Branch" WHERE "tenantId" = 'pgtest-C'));

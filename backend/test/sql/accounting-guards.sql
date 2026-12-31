-- Real-database checks for migration 0020 (accounting). Run as the database owner after the migration chain.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f test/sql/accounting-guards.sql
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

INSERT INTO "Currency"(code, name) VALUES ('ZZA', 'Accounting test') ON CONFLICT DO NOTHING;
INSERT INTO "Country"(code, name, "updatedAt") VALUES ('ZA', 'Accounting test land', now()) ON CONFLICT DO NOTHING;
INSERT INTO "Tenant"(id, name, slug, "baseCurrencyCode", "updatedAt") VALUES ('pgtest-A', 'A', 'pgtest-acct-a', 'ZZA', now());
INSERT INTO "TenantCountry"("tenantId", "countryCode", "updatedAt") VALUES ('pgtest-A', 'ZA', now());
INSERT INTO "Branch"(id, "tenantId", "countryCode", name, code, "operatingCurrencyCode", "updatedAt") VALUES ('pgtest-br', 'pgtest-A', 'ZA', 'HQ', 'HQ', 'ZZA', now());
INSERT INTO "Warehouse"(id, "tenantId", "branchId", code, name, type, "updatedAt") VALUES ('pgtest-w', 'pgtest-A', 'pgtest-br', 'OUT-01', 'Shop', 'OUTLET', now());
INSERT INTO "Till"(id, "tenantId", "warehouseId", code, name, "updatedAt") VALUES ('pgtest-t', 'pgtest-A', 'pgtest-w', 'T1', 'Till 1', now());
INSERT INTO "Account"(id,"tenantId",code,name,type,"updatedAt") VALUES
  ('pgtest-cash','pgtest-A','1000','Cash','ASSET',now()),
  ('pgtest-sales','pgtest-A','4000','Sales','REVENUE',now()),
  ('pgtest-cogs','pgtest-A','5000','Cost of goods','EXPENSE',now()),
  ('pgtest-re','pgtest-A','3100','Retained earnings','EQUITY',now()),
  ('pgtest-old','pgtest-A','1999','Retired','ASSET',now());
UPDATE "Account" SET "isActive" = false WHERE id = 'pgtest-old';

-- Roles can only point at a suitable account
INSERT INTO "AccountMapping"(id,"tenantId",role,"accountId","updatedBy","updatedAt") VALUES ('pgtest-m1','pgtest-A','CASH','pgtest-cash','u',now());
SELECT pg_temp.refused('cash pointed at a revenue account', $$INSERT INTO "AccountMapping"(id,"tenantId",role,"accountId","updatedBy","updatedAt") VALUES ('pgtest-m2','pgtest-A','CARD_CLEARING','pgtest-sales','u',now())$$);
SELECT pg_temp.refused('revenue pointed at an expense account', $$INSERT INTO "AccountMapping"(id,"tenantId",role,"accountId","updatedBy","updatedAt") VALUES ('pgtest-m2','pgtest-A','SALES_REVENUE','pgtest-cogs','u',now())$$);
SELECT pg_temp.refused('a role pointed at a retired account', $$INSERT INTO "AccountMapping"(id,"tenantId",role,"accountId","updatedBy","updatedAt") VALUES ('pgtest-m2','pgtest-A','CASH_IN_TRANSIT','pgtest-old','u',now())$$);
SELECT pg_temp.refused('one role mapped twice', $$INSERT INTO "AccountMapping"(id,"tenantId",role,"accountId","updatedBy","updatedAt") VALUES ('pgtest-m2','pgtest-A','CASH','pgtest-cash','u',now())$$);
SELECT pg_temp.refused('re-pointing a role at the wrong kind of account', $$UPDATE "AccountMapping" SET "accountId" = 'pgtest-sales' WHERE id = 'pgtest-m1'$$);
INSERT INTO "AccountMapping"(id,"tenantId",role,"accountId","updatedBy","updatedAt") VALUES ('pgtest-m3','pgtest-A','SALES_REVENUE','pgtest-sales','u',now()), ('pgtest-m4','pgtest-A','RETAINED_EARNINGS','pgtest-re','u',now());

-- A balanced journal helper: 100 on each side, dated by argument
CREATE OR REPLACE FUNCTION pg_temp.journal(jid text, at timestamp, debit_acct text, credit_acct text, amt numeric, extra text DEFAULT '', post boolean DEFAULT true) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format($f$INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"createdBy","updatedAt") VALUES (%L,'pgtest-A','pgtest-br',%L,%L,'test','u',now())$f$, jid, 'JNL-' || jid, at);
  INSERT INTO "JournalLine"(id,"tenantId","journalEntryId","accountId",debit,credit,"currencyCode","exchangeRateToBase","baseDebit","baseCredit") VALUES
    (jid || '-d','pgtest-A',jid,debit_acct,amt,0,'ZZA',1,amt,0), (jid || '-c','pgtest-A',jid,credit_acct,0,amt,'ZZA',1,0,amt);
  IF post THEN UPDATE "JournalEntry" SET status = 'POSTED', "postedAt" = now(), "postedBy" = 'u' WHERE id = jid; END IF;
END $$;

-- The lock date
SELECT pg_temp.journal('pgtest-j1', '2026-01-10 12:00', 'pgtest-cash', 'pgtest-sales', 100);
SELECT pg_temp.expect('a posting before any lock date works', (SELECT status::text = 'POSTED' FROM "JournalEntry" WHERE id = 'pgtest-j1'));
INSERT INTO "AccountingSetting"(id,"tenantId","lockedThrough","updatedBy","updatedAt") VALUES ('pgtest-set','pgtest-A','2026-01-31','u',now());
SELECT pg_temp.refused('posting inside the locked period', $$SELECT pg_temp.journal('pgtest-j2', '2026-01-20 09:00', 'pgtest-cash', 'pgtest-sales', 5)$$);
SELECT pg_temp.refused('posting on the very last locked day', $$SELECT pg_temp.journal('pgtest-j2', '2026-01-31 23:59', 'pgtest-cash', 'pgtest-sales', 5)$$);
SELECT pg_temp.journal('pgtest-j3', '2026-02-01 00:00', 'pgtest-cash', 'pgtest-sales', 40);
SELECT pg_temp.expect('posting on the first open day works', (SELECT status::text = 'POSTED' FROM "JournalEntry" WHERE id = 'pgtest-j3'));
SELECT pg_temp.journal('pgtest-j4', '2026-01-15 00:00', 'pgtest-cash', 'pgtest-sales', 7, '', false);
SELECT pg_temp.expect('a draft in a locked period can still be saved as a draft', (SELECT status::text = 'DRAFT' FROM "JournalEntry" WHERE id = 'pgtest-j4'));
SELECT pg_temp.refused('posting that draft', $$UPDATE "JournalEntry" SET status = 'POSTED' WHERE id = 'pgtest-j4'$$);

-- Reversals
SELECT pg_temp.refused('marking a journal reversed with nothing that cancels it', $$UPDATE "JournalEntry" SET status = 'REVERSED' WHERE id = 'pgtest-j3'$$);
SELECT pg_temp.journal('pgtest-r1', '2026-02-02 00:00', 'pgtest-sales', 'pgtest-cash', 39, '', false);
UPDATE "JournalEntry" SET "reversalOfId" = 'pgtest-j3' WHERE id = 'pgtest-r1';
SELECT pg_temp.refused('a reversal for the wrong amount', $$UPDATE "JournalEntry" SET status = 'POSTED' WHERE id = 'pgtest-r1'$$);
DELETE FROM "JournalLine" WHERE "journalEntryId" = 'pgtest-r1';
DELETE FROM "JournalEntry" WHERE id = 'pgtest-r1';
SELECT pg_temp.journal('pgtest-r2', '2026-02-02 00:00', 'pgtest-cogs', 'pgtest-cash', 40, '', false);
UPDATE "JournalEntry" SET "reversalOfId" = 'pgtest-j3' WHERE id = 'pgtest-r2';
SELECT pg_temp.refused('a reversal that hits different accounts', $$UPDATE "JournalEntry" SET status = 'POSTED' WHERE id = 'pgtest-r2'$$);
DELETE FROM "JournalLine" WHERE "journalEntryId" = 'pgtest-r2';
DELETE FROM "JournalEntry" WHERE id = 'pgtest-r2';
SELECT pg_temp.journal('pgtest-r3', '2026-02-02 00:00', 'pgtest-sales', 'pgtest-cash', 40, '', false);
UPDATE "JournalEntry" SET "reversalOfId" = 'pgtest-j3' WHERE id = 'pgtest-r3';
UPDATE "JournalEntry" SET status = 'POSTED', "postedAt" = now(), "postedBy" = 'u' WHERE id = 'pgtest-r3';
UPDATE "JournalEntry" SET status = 'REVERSED' WHERE id = 'pgtest-j3';
SELECT pg_temp.expect('an exact reversal posts and the original is marked reversed', (SELECT status::text = 'REVERSED' FROM "JournalEntry" WHERE id = 'pgtest-j3'));
SELECT pg_temp.refused('reversing the same journal twice', $$INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"createdBy","reversalOfId","updatedAt") VALUES ('pgtest-r4','pgtest-A','pgtest-br','JNL-r4','2026-02-03','again','u','pgtest-j3',now())$$);
SELECT pg_temp.journal('pgtest-r5', '2026-03-01 00:00', 'pgtest-sales', 'pgtest-cash', 7, '', false);
UPDATE "JournalEntry" SET "reversalOfId" = 'pgtest-j4' WHERE id = 'pgtest-r5';
SELECT pg_temp.refused('posting a reversal of a journal that was never posted', $$UPDATE "JournalEntry" SET status = 'POSTED' WHERE id = 'pgtest-r5'$$);

-- Journals that come from documents
SELECT pg_temp.refused('a source type without a source id', $$INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"createdBy","sourceType","updatedAt") VALUES ('pgtest-s0','pgtest-A','pgtest-br','JNL-s0','2026-02-03','x','u','TILL_SESSION',now())$$);
SELECT pg_temp.refused('an unknown kind of source', $$INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"createdBy","sourceType","sourceId","updatedAt") VALUES ('pgtest-s0','pgtest-A','pgtest-br','JNL-s0','2026-02-03','x','u','INVOICE','abc',now())$$);
SELECT pg_temp.refused('a till session journal for a session that does not exist', $$INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"createdBy","sourceType","sourceId","updatedAt") VALUES ('pgtest-s0','pgtest-A','pgtest-br','JNL-s0','2026-02-03','x','u','TILL_SESSION','nope',now())$$);
INSERT INTO "TillSession"(id,"tenantId","tillId",no,"openingFloat","openedBy") VALUES ('pgtest-ts','pgtest-A','pgtest-t','TSN-00001',0,'u');
SELECT pg_temp.refused('a till session journal while the session is still open', $$INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"createdBy","sourceType","sourceId","updatedAt") VALUES ('pgtest-s0','pgtest-A','pgtest-br','JNL-s0','2026-02-03','x','u','TILL_SESSION','pgtest-ts',now())$$);
BEGIN;
UPDATE "TillSession" SET status = 'CLOSED', "closedBy" = 'u', "closedAt" = now() WHERE id = 'pgtest-ts';
INSERT INTO "TillSessionCount"(id,"tenantId","sessionId",method,expected,counted,difference) VALUES ('pgtest-tc','pgtest-A','pgtest-ts','CASH',0,0,0);
COMMIT;
INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"createdBy","sourceType","sourceId","updatedAt") VALUES ('pgtest-s1','pgtest-A','pgtest-br','JNL-s1','2026-02-03','x','u','TILL_SESSION','pgtest-ts',now());
SELECT pg_temp.expect('a closed session can have its journal', (SELECT count(*) = 1 FROM "JournalEntry" WHERE "sourceId" = 'pgtest-ts'));
SELECT pg_temp.refused('a second journal for the same session', $$INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"createdBy","sourceType","sourceId","updatedAt") VALUES ('pgtest-s2','pgtest-A','pgtest-br','JNL-s2','2026-02-03','x','u','TILL_SESSION','pgtest-ts',now())$$);
SELECT pg_temp.refused('a year-end journal that is not a closing journal', $$INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"createdBy","sourceType","sourceId","updatedAt") VALUES ('pgtest-s3','pgtest-A','pgtest-br','JNL-s3','2026-02-03','x','u','YEAR_END','2026-01-01..2026-12-31',now())$$);

-- Closing journals touch only profit and loss and equity
INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"createdBy","isClosing","sourceType","sourceId","updatedAt") VALUES ('pgtest-y1','pgtest-A','pgtest-br','JNL-y1','2026-12-31','Close','u',true,'YEAR_END','2026-01-01..2026-12-31',now());
INSERT INTO "JournalLine"(id,"tenantId","journalEntryId","accountId",debit,credit,"currencyCode","exchangeRateToBase","baseDebit","baseCredit") VALUES
  ('pgtest-y1-d','pgtest-A','pgtest-y1','pgtest-sales',60,0,'ZZA',1,60,0), ('pgtest-y1-c','pgtest-A','pgtest-y1','pgtest-cash',0,60,'ZZA',1,0,60);
SELECT pg_temp.refused('a closing journal that touches cash', $$UPDATE "JournalEntry" SET status = 'POSTED' WHERE id = 'pgtest-y1'$$);
UPDATE "JournalLine" SET "accountId" = 'pgtest-re' WHERE id = 'pgtest-y1-c';
UPDATE "JournalEntry" SET status = 'POSTED', "postedAt" = now(), "postedBy" = 'u' WHERE id = 'pgtest-y1';
SELECT pg_temp.expect('a proper closing journal posts', (SELECT status::text = 'POSTED' FROM "JournalEntry" WHERE id = 'pgtest-y1'));

-- Posted journals stay as they were
SELECT pg_temp.refused('changing a posted journal''s source', $$UPDATE "JournalEntry" SET "sourceId" = 'other' WHERE id = 'pgtest-j1'$$);
SELECT pg_temp.refused('deleting a posted journal', $$DELETE FROM "JournalEntry" WHERE id = 'pgtest-j1'$$);

-- Migration 0021: more roles and more kinds of source document
INSERT INTO "Account"(id,"tenantId",code,name,type,"updatedAt") VALUES ('pgtest-ap','pgtest-A','2000','Payable','LIABILITY',now()), ('pgtest-bank','pgtest-A','1050','Bank','ASSET',now());
SELECT pg_temp.refused('the bank pointed at a liability account', $$INSERT INTO "AccountMapping"(id,"tenantId",role,"accountId","updatedBy","updatedAt") VALUES ('pgtest-m5','pgtest-A','BANK','pgtest-ap','u',now())$$);
SELECT pg_temp.refused('accounts payable pointed at an asset account', $$INSERT INTO "AccountMapping"(id,"tenantId",role,"accountId","updatedBy","updatedAt") VALUES ('pgtest-m5','pgtest-A','ACCOUNTS_PAYABLE','pgtest-bank','u',now())$$);
INSERT INTO "AccountMapping"(id,"tenantId",role,"accountId","updatedBy","updatedAt") VALUES ('pgtest-m6','pgtest-A','ACCOUNTS_PAYABLE','pgtest-ap','u',now()), ('pgtest-m7','pgtest-A','BANK','pgtest-bank','u',now());
SELECT pg_temp.expect('the right kinds of account are accepted for the new roles', (SELECT count(*) = 2 FROM "AccountMapping" WHERE id IN ('pgtest-m6','pgtest-m7')));
SELECT pg_temp.refused('a journal for a supplier invoice that does not exist', $$INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"createdBy","sourceType","sourceId","updatedAt") VALUES ('pgtest-n1','pgtest-A','pgtest-br','JNL-n1','2026-02-03','x','u','SUPPLIER_INVOICE','nope',now())$$);
SELECT pg_temp.refused('a journal for a supplier payment that does not exist', $$INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"createdBy","sourceType","sourceId","updatedAt") VALUES ('pgtest-n1','pgtest-A','pgtest-br','JNL-n1','2026-02-03','x','u','SUPPLIER_PAYMENT','nope',now())$$);
SELECT pg_temp.refused('a journal for a payroll run that does not exist', $$INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"createdBy","sourceType","sourceId","updatedAt") VALUES ('pgtest-n1','pgtest-A','pgtest-br','JNL-n1','2026-02-03','x','u','PAYROLL_RUN','nope',now())$$);
SELECT pg_temp.refused('a journal for a payroll payment that does not exist', $$INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"createdBy","sourceType","sourceId","updatedAt") VALUES ('pgtest-n1','pgtest-A','pgtest-br','JNL-n1','2026-02-03','x','u','PAYROLL_PAYMENT','nope',now())$$);
SELECT pg_temp.refused('a journal for a stock movement that does not exist', $$INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"createdBy","sourceType","sourceId","updatedAt") VALUES ('pgtest-n1','pgtest-A','pgtest-br','JNL-n1','2026-02-03','x','u','STOCK_MOVEMENT','nope',now())$$);
SELECT pg_temp.refused('a journal for a production run that does not exist', $$INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"createdBy","sourceType","sourceId","updatedAt") VALUES ('pgtest-n1','pgtest-A','pgtest-br','JNL-n1','2026-02-03','x','u','PRODUCTION_RUN','nope',now())$$);

-- Supplier bills and payments
INSERT INTO "Supplier"(id,"tenantId",name,"updatedAt") VALUES ('pgtest-sup','pgtest-A','Mill Co',now());
SELECT pg_temp.refused('a bill whose total is not subtotal plus tax', $$INSERT INTO "SupplierInvoice"(id,"tenantId","supplierId","invoiceNumber","invoiceDate","currencyCode","baseCurrencyCode","exchangeRateToBase",subtotal,"taxAmount",total,"baseTotal","createdBy","updatedAt") VALUES ('pgtest-b0','pgtest-A','pgtest-sup','B0','2026-03-01','ZZA','ZZA',1,100,10,100,100,'u1',now())$$);
SELECT pg_temp.refused('a bill that starts out approved', $$INSERT INTO "SupplierInvoice"(id,"tenantId","supplierId","invoiceNumber","invoiceDate","currencyCode","baseCurrencyCode","exchangeRateToBase",subtotal,"taxAmount",total,"baseTotal",status,"createdBy","updatedAt") VALUES ('pgtest-b0','pgtest-A','pgtest-sup','B0','2026-03-01','ZZA','ZZA',1,100,10,110,110,'APPROVED','u1',now())$$);
INSERT INTO "SupplierInvoice"(id,"tenantId","supplierId","invoiceNumber","invoiceDate","currencyCode","baseCurrencyCode","exchangeRateToBase",subtotal,"taxAmount",total,"baseTotal","createdBy","updatedAt") VALUES ('pgtest-b1','pgtest-A','pgtest-sup','B1','2026-03-01','ZZA','ZZA',1,100,10,110,110,'u1',now());
SELECT pg_temp.refused('the person who entered a bill approving it', $$UPDATE "SupplierInvoice" SET status = 'APPROVED', "approvedBy" = 'u1', "approvedAt" = now() WHERE id = 'pgtest-b1'$$);
SELECT pg_temp.refused('paying a bill that is not approved', $$INSERT INTO "SupplierPayment"(id,"tenantId","supplierId","supplierInvoiceId","paymentReference","paymentDate","currencyCode",amount,"baseAmount","exchangeRateToBase","createdBy") VALUES ('pgtest-p0','pgtest-A','pgtest-sup','pgtest-b1','P0','2026-03-02','ZZA',10,10,1,'u1')$$);
UPDATE "SupplierInvoice" SET status = 'APPROVED', "approvedBy" = 'u2', "approvedAt" = now() WHERE id = 'pgtest-b1';
SELECT pg_temp.refused('changing the amount of an approved bill', $$UPDATE "SupplierInvoice" SET subtotal = 50, total = 60 WHERE id = 'pgtest-b1'$$);
SELECT pg_temp.refused('sending an approved bill back to draft', $$UPDATE "SupplierInvoice" SET status = 'DRAFT' WHERE id = 'pgtest-b1'$$);
SELECT pg_temp.refused('paying a bill beyond its total', $$UPDATE "SupplierInvoice" SET "amountPaid" = 111, status = 'PAID' WHERE id = 'pgtest-b1'$$);
SELECT pg_temp.refused('marking a bill paid when it is only part paid', $$UPDATE "SupplierInvoice" SET "amountPaid" = 50, status = 'PAID' WHERE id = 'pgtest-b1'$$);
UPDATE "SupplierInvoice" SET "amountPaid" = 50, status = 'PARTIALLY_PAID' WHERE id = 'pgtest-b1';
INSERT INTO "SupplierPayment"(id,"tenantId","supplierId","supplierInvoiceId","paymentReference","paymentDate","currencyCode",amount,"baseAmount","exchangeRateToBase","createdBy") VALUES ('pgtest-p1','pgtest-A','pgtest-sup','pgtest-b1','P1','2026-03-02','ZZA',50,50,1,'u1');
SELECT pg_temp.expect('a payment against an approved bill is recorded', (SELECT count(*) = 1 FROM "SupplierPayment" WHERE id = 'pgtest-p1'));
SELECT pg_temp.refused('a payment in another currency than its bill', $$INSERT INTO "SupplierPayment"(id,"tenantId","supplierId","supplierInvoiceId","paymentReference","paymentDate","currencyCode",amount,"baseAmount","exchangeRateToBase","createdBy") VALUES ('pgtest-p2','pgtest-A','pgtest-sup','pgtest-b1','P2','2026-03-02','USD',10,10,1,'u1')$$);
SELECT pg_temp.refused('changing a payment', $$UPDATE "SupplierPayment" SET amount = 1 WHERE id = 'pgtest-p1'$$);
SELECT pg_temp.refused('deleting a payment', $$DELETE FROM "SupplierPayment" WHERE id = 'pgtest-p1'$$);
SELECT pg_temp.refused('voiding a bill that has payments', $$UPDATE "SupplierInvoice" SET status = 'VOID' WHERE id = 'pgtest-b1'$$);

-- Clean up
DO $$ BEGIN
  ALTER TABLE "JournalLine" DISABLE TRIGGER USER; ALTER TABLE "JournalEntry" DISABLE TRIGGER USER;
  ALTER TABLE "SupplierPayment" DISABLE TRIGGER USER;
  DELETE FROM "SupplierPayment" WHERE "tenantId" = 'pgtest-A';
  ALTER TABLE "SupplierPayment" ENABLE TRIGGER USER;
  DELETE FROM "JournalLine" WHERE "tenantId" = 'pgtest-A';
  DELETE FROM "JournalEntry" WHERE "tenantId" = 'pgtest-A';
  ALTER TABLE "JournalEntry" ENABLE TRIGGER USER; ALTER TABLE "JournalLine" ENABLE TRIGGER USER;
END $$;
DELETE FROM "Tenant" WHERE id = 'pgtest-A';

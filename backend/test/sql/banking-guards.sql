-- Real-database checks for migration 0022 (bank reconciliation). Run as the database owner after the migration chain.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f test/sql/banking-guards.sql
-- Test rows use ids starting "pgtest-" and are removed at the end.
CREATE OR REPLACE FUNCTION pg_temp.expect(label text, ok boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF NOT ok THEN RAISE EXCEPTION 'CHECK FAILED: %', label; END IF; RAISE NOTICE 'ok  %', label; END $$;
CREATE OR REPLACE FUNCTION pg_temp.refused(label text, stmt text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE stmt; EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'ok  % (%)', label, SQLERRM; RETURN; END;
  RAISE EXCEPTION 'CHECK FAILED: % was allowed', label;
END $$;

INSERT INTO "Currency"(code, name) VALUES ('ZZB', 'Banking test') ON CONFLICT DO NOTHING;
INSERT INTO "Currency"(code, name) VALUES ('ZZC', 'Banking test other') ON CONFLICT DO NOTHING;
INSERT INTO "Country"(code, name, "updatedAt") VALUES ('ZB', 'Banking test land', now()) ON CONFLICT DO NOTHING;
INSERT INTO "Tenant"(id, name, slug, "baseCurrencyCode", "updatedAt") VALUES ('pgtest-B', 'B', 'pgtest-bank-b', 'ZZB', now());
INSERT INTO "TenantCountry"("tenantId", "countryCode", "updatedAt") VALUES ('pgtest-B', 'ZB', now());
INSERT INTO "Branch"(id, "tenantId", "countryCode", name, code, "operatingCurrencyCode", "updatedAt") VALUES ('pgtest-bbr', 'pgtest-B', 'ZB', 'HQ', 'HQ', 'ZZB', now());
INSERT INTO "Account"(id,"tenantId",code,name,type,"updatedAt") VALUES
  ('pgtest-bank','pgtest-B','1050','Bank','ASSET',now()), ('pgtest-bsales','pgtest-B','4000','Sales','REVENUE',now()), ('pgtest-bfee','pgtest-B','6100','Fees','EXPENSE',now());

SELECT pg_temp.refused('a bank account kept in a revenue account', $$INSERT INTO "BankAccount"(id,"tenantId","branchId","accountId",name,"bankName","currencyCode") VALUES ('pgtest-ba0','pgtest-B','pgtest-bbr','pgtest-bsales','X','Y','ZZB')$$);
SELECT pg_temp.refused('a bank account in a foreign currency', $$INSERT INTO "BankAccount"(id,"tenantId","branchId","accountId",name,"bankName","currencyCode") VALUES ('pgtest-ba0','pgtest-B','pgtest-bbr','pgtest-bank','X','Y','ZZC')$$);
INSERT INTO "BankAccount"(id,"tenantId","branchId","accountId",name,"bankName","currencyCode") VALUES ('pgtest-ba','pgtest-B','pgtest-bbr','pgtest-bank','Current','First Bank','ZZB');

-- Two posted journals that moved the bank: +100 deposit, -5 fee
CREATE OR REPLACE FUNCTION pg_temp.journal(jid text, at timestamp, debit_acct text, credit_acct text, amt numeric) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"createdBy","updatedAt") VALUES (jid,'pgtest-B','pgtest-bbr','JNL-' || jid,at,'test','u',now());
  INSERT INTO "JournalLine"(id,"tenantId","journalEntryId","accountId",debit,credit,"currencyCode","exchangeRateToBase","baseDebit","baseCredit") VALUES
    (jid || '-d','pgtest-B',jid,debit_acct,amt,0,'ZZB',1,amt,0), (jid || '-c','pgtest-B',jid,credit_acct,0,amt,'ZZB',1,0,amt);
  UPDATE "JournalEntry" SET status = 'POSTED', "postedAt" = now(), "postedBy" = 'u' WHERE id = jid;
END $$;
SELECT pg_temp.journal('pgtest-bj1', '2026-04-02 10:00', 'pgtest-bank', 'pgtest-bsales', 100);
SELECT pg_temp.journal('pgtest-bj2', '2026-04-05 10:00', 'pgtest-bfee', 'pgtest-bank', 5);
SELECT pg_temp.journal('pgtest-bj3', '2026-04-09 10:00', 'pgtest-bank', 'pgtest-bsales', 40);
INSERT INTO "JournalEntry"(id,"tenantId","branchId","journalNumber","transactionDate",description,"createdBy","updatedAt") VALUES ('pgtest-bj4','pgtest-B','pgtest-bbr','JNL-bj4','2026-04-02','draft','u',now());

-- Statement lines
SELECT pg_temp.refused('a zero line', $$INSERT INTO "BankTransaction"(id,"tenantId","bankAccountId","externalId","transactionDate",description,amount,"currencyCode") VALUES ('pgtest-t0','pgtest-B','pgtest-ba','x0','2026-04-02','z',0,'ZZB')$$);
SELECT pg_temp.refused('a line in another currency', $$INSERT INTO "BankTransaction"(id,"tenantId","bankAccountId","externalId","transactionDate",description,amount,"currencyCode") VALUES ('pgtest-t0','pgtest-B','pgtest-ba','x0','2026-04-02','z',5,'ZZC')$$);
SELECT pg_temp.refused('a line that arrives already matched', $$INSERT INTO "BankTransaction"(id,"tenantId","bankAccountId","externalId","transactionDate",description,amount,"currencyCode",status,"matchedJournalEntryId") VALUES ('pgtest-t0','pgtest-B','pgtest-ba','x0','2026-04-02','z',100,'ZZB','MATCHED','pgtest-bj1')$$);
INSERT INTO "BankTransaction"(id,"tenantId","bankAccountId","externalId","transactionDate",description,amount,"currencyCode") VALUES
  ('pgtest-t1','pgtest-B','pgtest-ba','x1','2026-04-02','Deposit',100,'ZZB'), ('pgtest-t2','pgtest-B','pgtest-ba','x2','2026-04-05','Bank fee',-5,'ZZB'), ('pgtest-t3','pgtest-B','pgtest-ba','x3','2026-04-06','Mystery',-7,'ZZB');
SELECT pg_temp.refused('the same external id twice', $$INSERT INTO "BankTransaction"(id,"tenantId","bankAccountId","externalId","transactionDate",description,amount,"currencyCode") VALUES ('pgtest-t0','pgtest-B','pgtest-ba','x1','2026-04-02','dup',100,'ZZB')$$);
SELECT pg_temp.refused('editing what the bank said', $$UPDATE "BankTransaction" SET amount = 101 WHERE id = 'pgtest-t1'$$);

-- Matching
SELECT pg_temp.refused('matching to a journal that moved a different amount', $$UPDATE "BankTransaction" SET status = 'MATCHED', "matchedJournalEntryId" = 'pgtest-bj3' WHERE id = 'pgtest-t1'$$);
SELECT pg_temp.refused('matching to a draft journal', $$UPDATE "BankTransaction" SET status = 'MATCHED', "matchedJournalEntryId" = 'pgtest-bj4' WHERE id = 'pgtest-t1'$$);
SELECT pg_temp.refused('matching without naming a journal', $$UPDATE "BankTransaction" SET status = 'MATCHED' WHERE id = 'pgtest-t1'$$);
UPDATE "BankTransaction" SET status = 'MATCHED', "matchedJournalEntryId" = 'pgtest-bj1' WHERE id = 'pgtest-t1';
UPDATE "BankTransaction" SET status = 'MATCHED', "matchedJournalEntryId" = 'pgtest-bj2' WHERE id = 'pgtest-t2';
SELECT pg_temp.expect('exact matches are accepted', (SELECT count(*) = 2 FROM "BankTransaction" WHERE status = 'MATCHED' AND "tenantId" = 'pgtest-B'));
INSERT INTO "BankTransaction"(id,"tenantId","bankAccountId","externalId","transactionDate",description,amount,"currencyCode") VALUES ('pgtest-t4','pgtest-B','pgtest-ba','x4','2026-04-02','Second deposit',100,'ZZB');
SELECT pg_temp.refused('one journal matched to two lines', $$UPDATE "BankTransaction" SET status = 'MATCHED', "matchedJournalEntryId" = 'pgtest-bj1' WHERE id = 'pgtest-t4'$$);
SELECT pg_temp.refused('deleting a matched line', $$DELETE FROM "BankTransaction" WHERE id = 'pgtest-t1'$$);
SELECT pg_temp.refused('ignoring a matched line', $$UPDATE "BankTransaction" SET status = 'IGNORED', "matchedJournalEntryId" = NULL WHERE id = 'pgtest-t2'$$);
DELETE FROM "BankTransaction" WHERE id = 'pgtest-t4';
UPDATE "BankTransaction" SET status = 'UNMATCHED', "matchedJournalEntryId" = NULL WHERE id = 'pgtest-t2';
UPDATE "BankTransaction" SET status = 'MATCHED', "matchedJournalEntryId" = 'pgtest-bj2' WHERE id = 'pgtest-t2';
SELECT pg_temp.expect('unmatching and matching again works', (SELECT status::text = 'MATCHED' FROM "BankTransaction" WHERE id = 'pgtest-t2'));
UPDATE "BankTransaction" SET status = 'IGNORED' WHERE id = 'pgtest-t3';

-- Reconciliation: statement 95 = books 135 (100 - 5 + 40) less 40 outstanding (the 9th has not reached the bank)
SELECT pg_temp.refused('a reconciliation that does not balance', $$INSERT INTO "BankReconciliation"(id,"tenantId","bankAccountId","statementDate","statementBalance","bookBalance","outstandingNet",since,"createdBy") VALUES ('pgtest-r0','pgtest-B','pgtest-ba','2026-04-08',96,135,40,'2026-04-01','u')$$);
INSERT INTO "BankTransaction"(id,"tenantId","bankAccountId","externalId","transactionDate",description,amount,"currencyCode") VALUES ('pgtest-t5','pgtest-B','pgtest-ba','x5','2026-04-07','Unexplained',-1,'ZZB');
SELECT pg_temp.refused('reconciling with an unmatched line before the date', $$INSERT INTO "BankReconciliation"(id,"tenantId","bankAccountId","statementDate","statementBalance","bookBalance","outstandingNet",since,"createdBy") VALUES ('pgtest-r0','pgtest-B','pgtest-ba','2026-04-08',95,135,40,'2026-04-01','u')$$);
UPDATE "BankTransaction" SET status = 'IGNORED' WHERE id = 'pgtest-t5';
INSERT INTO "BankReconciliation"(id,"tenantId","bankAccountId","statementDate","statementBalance","bookBalance","outstandingNet",since,"createdBy") VALUES ('pgtest-r1','pgtest-B','pgtest-ba','2026-04-08',95,135,40,'2026-04-01','u');
SELECT pg_temp.refused('reconciling a line with another bank account''s reconciliation id', $$UPDATE "BankTransaction" SET status = 'RECONCILED', "reconciliationId" = 'nope', "reconciledAt" = now() WHERE id = 'pgtest-t1'$$);
INSERT INTO "BankTransaction"(id,"tenantId","bankAccountId","externalId","transactionDate",description,amount,"currencyCode") VALUES ('pgtest-t6','pgtest-B','pgtest-ba','x6','2026-04-09','Later deposit',40,'ZZB');
UPDATE "BankTransaction" SET status = 'MATCHED', "matchedJournalEntryId" = 'pgtest-bj3' WHERE id = 'pgtest-t6';
SELECT pg_temp.refused('reconciling a line dated after the statement', $$UPDATE "BankTransaction" SET status = 'RECONCILED', "reconciliationId" = 'pgtest-r1', "reconciledAt" = now() WHERE id = 'pgtest-t6'$$);
UPDATE "BankTransaction" SET status = 'RECONCILED', "reconciliationId" = 'pgtest-r1', "reconciledAt" = now() WHERE "tenantId" = 'pgtest-B' AND status::text IN ('MATCHED', 'IGNORED') AND "transactionDate" < '2026-04-09';
SELECT pg_temp.expect('matched and ignored lines are reconciled', (SELECT count(*) = 4 FROM "BankTransaction" WHERE "reconciliationId" = 'pgtest-r1'));
SELECT pg_temp.refused('changing a reconciled line', $$UPDATE "BankTransaction" SET status = 'UNMATCHED', "matchedJournalEntryId" = NULL, "reconciliationId" = NULL WHERE id = 'pgtest-t1'$$);
SELECT pg_temp.refused('deleting a reconciled line', $$DELETE FROM "BankTransaction" WHERE id = 'pgtest-t1'$$);
SELECT pg_temp.refused('changing a reconciliation', $$UPDATE "BankReconciliation" SET "statementBalance" = 1 WHERE id = 'pgtest-r1'$$);
SELECT pg_temp.refused('deleting a reconciliation', $$DELETE FROM "BankReconciliation" WHERE id = 'pgtest-r1'$$);
SELECT pg_temp.refused('a reconciliation that is not later than the last', $$INSERT INTO "BankReconciliation"(id,"tenantId","bankAccountId","statementDate","statementBalance","bookBalance","outstandingNet",since,"createdBy") VALUES ('pgtest-r2','pgtest-B','pgtest-ba','2026-04-08',95,135,40,'2026-04-01','u')$$);
SELECT pg_temp.refused('moving the bank to another ledger account after matching', $$UPDATE "BankAccount" SET "accountId" = 'pgtest-bfee' WHERE id = 'pgtest-ba'$$);

-- Clean up (the guards are on purpose in the way)
DO $$ BEGIN
  ALTER TABLE "BankTransaction" DISABLE TRIGGER USER; ALTER TABLE "BankReconciliation" DISABLE TRIGGER USER;
  ALTER TABLE "JournalLine" DISABLE TRIGGER USER; ALTER TABLE "JournalEntry" DISABLE TRIGGER USER;
  DELETE FROM "BankTransaction" WHERE "tenantId" = 'pgtest-B'; DELETE FROM "BankReconciliation" WHERE "tenantId" = 'pgtest-B';
  DELETE FROM "JournalLine" WHERE "tenantId" = 'pgtest-B'; DELETE FROM "JournalEntry" WHERE "tenantId" = 'pgtest-B';
  ALTER TABLE "JournalEntry" ENABLE TRIGGER USER; ALTER TABLE "JournalLine" ENABLE TRIGGER USER;
  ALTER TABLE "BankReconciliation" ENABLE TRIGGER USER; ALTER TABLE "BankTransaction" ENABLE TRIGGER USER;
END $$;
DELETE FROM "Tenant" WHERE id = 'pgtest-B';

-- Real-database checks for migration 0025 (CRM). Run as the database owner after the migration chain.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f test/sql/crm-guards.sql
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

INSERT INTO "Currency"(code, name) VALUES ('ZZR', 'CRM test') ON CONFLICT DO NOTHING;
INSERT INTO "Tenant"(id, name, slug, "baseCurrencyCode", "updatedAt") VALUES ('pgtest-R', 'R', 'pgtest-crm-r', 'ZZR', now());
INSERT INTO "Customer"(id,"tenantId",name,"updatedAt") VALUES ('pgtest-cu','pgtest-R','Existing Cafe',now());
INSERT INTO "CrmLead"(id,"tenantId",name,email,"createdBy","updatedAt") VALUES ('pgtest-l1','pgtest-R','Bakery Fans','a@b.co','u',now());

-- Leads
SELECT pg_temp.refused('a lead with no name', $$INSERT INTO "CrmLead"(id,"tenantId",name,"createdBy","updatedAt") VALUES ('pgtest-l0','pgtest-R',' ','u',now())$$);
SELECT pg_temp.refused('a lead with a bad email', $$INSERT INTO "CrmLead"(id,"tenantId",name,email,"createdBy","updatedAt") VALUES ('pgtest-l0','pgtest-R','X','nope','u',now())$$);
SELECT pg_temp.refused('a lead with a negative value', $$INSERT INTO "CrmLead"(id,"tenantId",name,value,"createdBy","updatedAt") VALUES ('pgtest-l0','pgtest-R','X',-1,'u',now())$$);
SELECT pg_temp.refused('a lead that starts out won', $$INSERT INTO "CrmLead"(id,"tenantId",name,stage,"createdBy","updatedAt") VALUES ('pgtest-l0','pgtest-R','X','WON','u',now())$$);
UPDATE "CrmLead" SET stage = 'QUALIFIED' WHERE id = 'pgtest-l1';
SELECT pg_temp.expect('a lead moves through the stages', (SELECT stage::text = 'QUALIFIED' FROM "CrmLead" WHERE id = 'pgtest-l1'));
SELECT pg_temp.refused('winning a lead without a customer', $$UPDATE "CrmLead" SET stage = 'WON', "wonAt" = now() WHERE id = 'pgtest-l1'$$);
SELECT pg_temp.refused('losing a lead without a reason', $$UPDATE "CrmLead" SET stage = 'LOST', "lostAt" = now() WHERE id = 'pgtest-l1'$$);
SELECT pg_temp.refused('a customer on a lead that is not won', $$UPDATE "CrmLead" SET "convertedCustomerId" = 'pgtest-cu' WHERE id = 'pgtest-l1'$$);
UPDATE "CrmLead" SET stage = 'LOST', "lostAt" = now(), "lostReason" = 'No response' WHERE id = 'pgtest-l1';
SELECT pg_temp.refused('a lost reason on a lead that is not lost', $$UPDATE "CrmLead" SET stage = 'NEW' WHERE id = 'pgtest-l1'$$);
SELECT pg_temp.refused('winning a lost lead directly', $$UPDATE "CrmLead" SET stage = 'WON', "wonAt" = now(), "convertedCustomerId" = 'pgtest-cu', "lostAt" = NULL, "lostReason" = NULL WHERE id = 'pgtest-l1'$$);
UPDATE "CrmLead" SET stage = 'CONTACTED', "lostAt" = NULL, "lostReason" = NULL WHERE id = 'pgtest-l1';
UPDATE "CrmLead" SET stage = 'WON', "wonAt" = now(), "convertedCustomerId" = 'pgtest-cu' WHERE id = 'pgtest-l1';
SELECT pg_temp.expect('a lead is won by converting it to a customer', (SELECT "convertedCustomerId" = 'pgtest-cu' FROM "CrmLead" WHERE id = 'pgtest-l1'));
SELECT pg_temp.refused('moving a won lead back', $$UPDATE "CrmLead" SET stage = 'NEW', "wonAt" = NULL, "convertedCustomerId" = NULL WHERE id = 'pgtest-l1'$$);
SELECT pg_temp.refused('deleting a lead', $$DELETE FROM "CrmLead" WHERE id = 'pgtest-l1'$$);
SELECT pg_temp.refused('winning a lead with a customer from elsewhere', $$INSERT INTO "CrmLead"(id,"tenantId",name,"createdBy","updatedAt") VALUES ('pgtest-l2','pgtest-R','Y','u',now()); UPDATE "CrmLead" SET stage = 'WON', "wonAt" = now(), "convertedCustomerId" = 'nobody' WHERE id = 'pgtest-l2'$$);

-- Tasks
INSERT INTO "CrmLead"(id,"tenantId",name,"createdBy","updatedAt") VALUES ('pgtest-l3','pgtest-R','Third','u',now());
INSERT INTO "CrmTask"(id,"tenantId",title,"entityType","entityId","ownerId","createdBy","updatedAt") VALUES ('pgtest-t1','pgtest-R','Call back','LEAD','pgtest-l3','u','u',now());
SELECT pg_temp.refused('a task for a lead that does not exist', $$INSERT INTO "CrmTask"(id,"tenantId",title,"entityType","entityId","ownerId","createdBy","updatedAt") VALUES ('pgtest-t0','pgtest-R','x','LEAD','nobody','u','u',now())$$);
SELECT pg_temp.refused('a task that starts out done', $$INSERT INTO "CrmTask"(id,"tenantId",title,"entityType","entityId",status,"completedAt","completedBy","ownerId","createdBy","updatedAt") VALUES ('pgtest-t0','pgtest-R','x','LEAD','pgtest-l3','DONE',now(),'u','u','u',now())$$);
UPDATE "CrmTask" SET "entityType" = 'CUSTOMER', "entityId" = 'pgtest-cu' WHERE id = 'pgtest-t1';
SELECT pg_temp.expect('a task moves from the lead to the customer', (SELECT "entityType"::text = 'CUSTOMER' FROM "CrmTask" WHERE id = 'pgtest-t1'));
SELECT pg_temp.refused('finishing a task without saying who', $$UPDATE "CrmTask" SET status = 'DONE', "completedAt" = now() WHERE id = 'pgtest-t1'$$);
UPDATE "CrmTask" SET status = 'DONE', "completedAt" = now(), "completedBy" = 'u' WHERE id = 'pgtest-t1';
SELECT pg_temp.refused('reopening a finished task', $$UPDATE "CrmTask" SET status = 'OPEN', "completedAt" = NULL, "completedBy" = NULL WHERE id = 'pgtest-t1'$$);
SELECT pg_temp.refused('deleting a task', $$DELETE FROM "CrmTask" WHERE id = 'pgtest-t1'$$);

-- Interactions
INSERT INTO "CrmActivity"(id,"tenantId","entityType","entityId",kind,note,at,"createdBy") VALUES ('pgtest-a1','pgtest-R','CUSTOMER','pgtest-cu','CALL','Asked for a quote',now(),'u');
SELECT pg_temp.refused('an interaction with an empty note', $$INSERT INTO "CrmActivity"(id,"tenantId","entityType","entityId",kind,note,at,"createdBy") VALUES ('pgtest-a0','pgtest-R','CUSTOMER','pgtest-cu','CALL',' ',now(),'u')$$);
SELECT pg_temp.refused('an interaction for nobody', $$INSERT INTO "CrmActivity"(id,"tenantId","entityType","entityId",kind,note,at,"createdBy") VALUES ('pgtest-a0','pgtest-R','CUSTOMER','nobody','CALL','x',now(),'u')$$);
SELECT pg_temp.refused('an interaction dated in the future', $$INSERT INTO "CrmActivity"(id,"tenantId","entityType","entityId",kind,note,at,"createdBy") VALUES ('pgtest-a0','pgtest-R','CUSTOMER','pgtest-cu','CALL','x',now() + interval '4 days','u')$$);
SELECT pg_temp.refused('editing an interaction', $$UPDATE "CrmActivity" SET note = 'changed' WHERE id = 'pgtest-a1'$$);
SELECT pg_temp.refused('deleting an interaction', $$DELETE FROM "CrmActivity" WHERE id = 'pgtest-a1'$$);
SELECT pg_temp.refused('emptying out the interactions', $$TRUNCATE "CrmActivity"$$);

DELETE FROM "Tenant" WHERE id = 'pgtest-R';
SELECT pg_temp.expect('deleting the company removed its CRM records', (SELECT count(*) = 0 FROM "CrmLead" WHERE "tenantId" = 'pgtest-R') AND (SELECT count(*) = 0 FROM "CrmActivity" WHERE "tenantId" = 'pgtest-R'));

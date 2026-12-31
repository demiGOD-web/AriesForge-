-- Real-database checks for migration 0027 (maintenance). Run as the database owner after the migration chain.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f test/sql/maintenance-guards.sql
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

INSERT INTO "Currency"(code, name) VALUES ('ZZM', 'Maintenance test') ON CONFLICT DO NOTHING;
INSERT INTO "Country"(code, name, "updatedAt") VALUES ('ZM', 'Maintenance test land', now()) ON CONFLICT DO NOTHING;
INSERT INTO "Tenant"(id, name, slug, "baseCurrencyCode", "updatedAt") VALUES ('pgtest-M', 'M', 'pgtest-maint-m', 'ZZM', now());
INSERT INTO "TenantCountry"("tenantId", "countryCode", "updatedAt") VALUES ('pgtest-M', 'ZM', now());
INSERT INTO "Branch"(id, "tenantId", "countryCode", name, code, "operatingCurrencyCode", "updatedAt") VALUES ('pgtest-br', 'pgtest-M', 'ZM', 'HQ', 'HQ', 'ZZM', now());
INSERT INTO "Warehouse"(id, "tenantId", "branchId", code, name, "updatedAt") VALUES ('pgtest-w1','pgtest-M','pgtest-br','BK-1','Bakery 1',now());

-- Equipment
SELECT pg_temp.refused('equipment with no name', $$INSERT INTO "Equipment"(id,"tenantId",code,name,type,"warehouseId","everyDays","createdBy","updatedAt") VALUES ('pgtest-e0','pgtest-M','EQP-0',' ','Oven','pgtest-w1',90,'u',now())$$);
SELECT pg_temp.refused('equipment with no type', $$INSERT INTO "Equipment"(id,"tenantId",code,name,type,"warehouseId","everyDays","createdBy","updatedAt") VALUES ('pgtest-e0','pgtest-M','EQP-0','Oven',' ','pgtest-w1',90,'u',now())$$);
SELECT pg_temp.refused('a service interval of zero', $$INSERT INTO "Equipment"(id,"tenantId",code,name,type,"warehouseId","everyDays","createdBy","updatedAt") VALUES ('pgtest-e0','pgtest-M','EQP-0','Oven','Oven','pgtest-w1',0,'u',now())$$);
SELECT pg_temp.refused('a service interval over ten years', $$INSERT INTO "Equipment"(id,"tenantId",code,name,type,"warehouseId","everyDays","createdBy","updatedAt") VALUES ('pgtest-e0','pgtest-M','EQP-0','Oven','Oven','pgtest-w1',4000,'u',now())$$);
SELECT pg_temp.refused('a last service in the future', $$INSERT INTO "Equipment"(id,"tenantId",code,name,type,"warehouseId","everyDays","lastServiceOn","createdBy","updatedAt") VALUES ('pgtest-e0','pgtest-M','EQP-0','Oven','Oven','pgtest-w1',90,CURRENT_DATE+30,'u',now())$$);
INSERT INTO "Equipment"(id,"tenantId",code,name,type,"warehouseId","everyDays","lastServiceOn","createdBy","updatedAt") VALUES ('pgtest-e1','pgtest-M','EQP-1','Deck oven','Oven','pgtest-w1',90,CURRENT_DATE-100,'u',now()), ('pgtest-e2','pgtest-M','EQP-2','Mixer','Mixer','pgtest-w1',60,NULL,'u',now()), ('pgtest-e3','pgtest-M','EQP-3','Old proofer','Proofer','pgtest-w1',90,NULL,'u',now());
UPDATE "Equipment" SET "isActive" = false WHERE id = 'pgtest-e3';
SELECT pg_temp.refused('two pieces of equipment with the same code', $$INSERT INTO "Equipment"(id,"tenantId",code,name,type,"warehouseId","everyDays","createdBy","updatedAt") VALUES ('pgtest-e0','pgtest-M','EQP-1','Copy','Oven','pgtest-w1',90,'u',now())$$);
SELECT pg_temp.refused('changing an equipment code', $$UPDATE "Equipment" SET code = 'EQP-9' WHERE id = 'pgtest-e1'$$);
SELECT pg_temp.refused('moving the last service back', $$UPDATE "Equipment" SET "lastServiceOn" = CURRENT_DATE-200 WHERE id = 'pgtest-e1'$$);
SELECT pg_temp.refused('clearing the last service', $$UPDATE "Equipment" SET "lastServiceOn" = NULL WHERE id = 'pgtest-e1'$$);
SELECT pg_temp.refused('deleting equipment', $$DELETE FROM "Equipment" WHERE id = 'pgtest-e1'$$);

-- Work orders
SELECT pg_temp.refused('a job with no title', $$INSERT INTO "WorkOrder"(id,"tenantId",no,"equipmentId",kind,title,"openedBy","updatedAt") VALUES ('pgtest-j0','pgtest-M','MNT-0','pgtest-e1','PLANNED',' ','u',now())$$);
SELECT pg_temp.refused('a job on equipment that is not in use', $$INSERT INTO "WorkOrder"(id,"tenantId",no,"equipmentId",kind,title,"openedBy","updatedAt") VALUES ('pgtest-j0','pgtest-M','MNT-0','pgtest-e3','BREAKDOWN','Broken','u',now())$$);
SELECT pg_temp.refused('a job that starts out started', $$INSERT INTO "WorkOrder"(id,"tenantId",no,"equipmentId",kind,title,status,"startedAt","startedBy","openedBy","updatedAt") VALUES ('pgtest-j0','pgtest-M','MNT-0','pgtest-e1','PLANNED','Service','IN_PROGRESS',now(),'u','u',now())$$);
SELECT pg_temp.refused('a job with a cost before it is done', $$INSERT INTO "WorkOrder"(id,"tenantId",no,"equipmentId",kind,title,cost,"openedBy","updatedAt") VALUES ('pgtest-j0','pgtest-M','MNT-0','pgtest-e1','PLANNED','Service',50,'u',now())$$);
INSERT INTO "WorkOrder"(id,"tenantId",no,"equipmentId",kind,title,"openedBy","updatedAt") VALUES ('pgtest-j1','pgtest-M','MNT-1','pgtest-e1','PLANNED','Routine service','u',now());
SELECT pg_temp.refused('a second open planned service on the same equipment', $$INSERT INTO "WorkOrder"(id,"tenantId",no,"equipmentId",kind,title,"openedBy","updatedAt") VALUES ('pgtest-j0','pgtest-M','MNT-0','pgtest-e1','PLANNED','Another','u',now())$$);
INSERT INTO "WorkOrder"(id,"tenantId",no,"equipmentId",kind,title,"openedBy","updatedAt") VALUES ('pgtest-j2','pgtest-M','MNT-2','pgtest-e1','BREAKDOWN','Motor will not start','u',now());
SELECT pg_temp.expect('breakdowns can stack up next to a planned service', (SELECT count(*) = 2 FROM "WorkOrder" WHERE "equipmentId" = 'pgtest-e1'));
SELECT pg_temp.refused('two jobs with the same number', $$INSERT INTO "WorkOrder"(id,"tenantId",no,"equipmentId",kind,title,"openedBy","updatedAt") VALUES ('pgtest-j0','pgtest-M','MNT-1','pgtest-e2','PLANNED','Service','u',now())$$);
SELECT pg_temp.refused('retiring equipment with an open job', $$UPDATE "Equipment" SET "isActive" = false WHERE id = 'pgtest-e1'$$);
SELECT pg_temp.refused('rewriting a job title', $$UPDATE "WorkOrder" SET title = 'Other' WHERE id = 'pgtest-j1'$$);
SELECT pg_temp.refused('moving a job to other equipment', $$UPDATE "WorkOrder" SET "equipmentId" = 'pgtest-e2' WHERE id = 'pgtest-j1'$$);
SELECT pg_temp.refused('finishing a job that was never started', $$UPDATE "WorkOrder" SET status = 'DONE', "doneAt" = now(), "doneBy" = 'u', cost = 10 WHERE id = 'pgtest-j1'$$);
SELECT pg_temp.refused('starting a job without saying who', $$UPDATE "WorkOrder" SET status = 'IN_PROGRESS', "startedAt" = now() WHERE id = 'pgtest-j1'$$);
UPDATE "WorkOrder" SET priority = 'HIGH', notes = 'Order the belt', "dueOn" = CURRENT_DATE + 3 WHERE id = 'pgtest-j1';
SELECT pg_temp.expect('priority, due date and notes can change while the job is open', (SELECT priority::text = 'HIGH' FROM "WorkOrder" WHERE id = 'pgtest-j1'));
UPDATE "WorkOrder" SET status = 'IN_PROGRESS', "startedAt" = now(), "startedBy" = 'u' WHERE id = 'pgtest-j1';
SELECT pg_temp.refused('changing when a job started', $$UPDATE "WorkOrder" SET "startedAt" = now() - interval '2 days' WHERE id = 'pgtest-j1'$$);
SELECT pg_temp.refused('going back from in progress to open', $$UPDATE "WorkOrder" SET status = 'OPEN' WHERE id = 'pgtest-j1'$$);
SELECT pg_temp.refused('finishing without saying who', $$UPDATE "WorkOrder" SET status = 'DONE', "doneAt" = now() WHERE id = 'pgtest-j1'$$);
SELECT pg_temp.refused('a negative cost', $$UPDATE "WorkOrder" SET status = 'DONE', "doneAt" = now(), "doneBy" = 'u', cost = -1 WHERE id = 'pgtest-j1'$$);
SELECT pg_temp.refused('finishing before it started', $$UPDATE "WorkOrder" SET status = 'DONE', "doneAt" = now() - interval '1 day', "doneBy" = 'u' WHERE id = 'pgtest-j1'$$);
SELECT pg_temp.refused('cancelling without a reason', $$UPDATE "WorkOrder" SET status = 'CANCELLED', "cancelledAt" = now(), "cancelledBy" = 'u' WHERE id = 'pgtest-j2'$$);
SELECT pg_temp.refused('a cancellation on a job that is not cancelled', $$UPDATE "WorkOrder" SET "cancelReason" = 'x' WHERE id = 'pgtest-j2'$$);
UPDATE "WorkOrder" SET status = 'DONE', "doneAt" = now(), "doneBy" = 'u', cost = 125.5 WHERE id = 'pgtest-j1';
SELECT pg_temp.expect('finishing a planned service restarts the service clock', (SELECT "lastServiceOn" = CURRENT_DATE FROM "Equipment" WHERE id = 'pgtest-e1'));
SELECT pg_temp.refused('changing a finished job', $$UPDATE "WorkOrder" SET notes = 'late' WHERE id = 'pgtest-j1'$$);
SELECT pg_temp.refused('cancelling a finished job', $$UPDATE "WorkOrder" SET status = 'CANCELLED', "cancelledAt" = now(), "cancelledBy" = 'u', "cancelReason" = 'x' WHERE id = 'pgtest-j1'$$);
UPDATE "WorkOrder" SET status = 'IN_PROGRESS', "startedAt" = now() - interval '5 hours', "startedBy" = 'u' WHERE id = 'pgtest-j2';
UPDATE "WorkOrder" SET status = 'DONE', "doneAt" = now(), "doneBy" = 'u', cost = 40 WHERE id = 'pgtest-j2';
SELECT pg_temp.expect('a repair does not restart the service clock', (SELECT "lastServiceOn" = CURRENT_DATE FROM "Equipment" WHERE id = 'pgtest-e1'));
INSERT INTO "WorkOrder"(id,"tenantId",no,"equipmentId",kind,title,"openedBy","updatedAt") VALUES ('pgtest-j3','pgtest-M','MNT-3','pgtest-e2','BREAKDOWN','Belt snapped','u',now());
UPDATE "WorkOrder" SET status = 'CANCELLED', "cancelledAt" = now(), "cancelledBy" = 'u', "cancelReason" = 'Reported twice' WHERE id = 'pgtest-j3';
SELECT pg_temp.expect('an open job can be cancelled with a reason', (SELECT status::text = 'CANCELLED' FROM "WorkOrder" WHERE id = 'pgtest-j3'));
SELECT pg_temp.expect('a cancelled repair leaves the clock alone', (SELECT "lastServiceOn" IS NULL FROM "Equipment" WHERE id = 'pgtest-e2'));
SELECT pg_temp.refused('reopening a cancelled job', $$UPDATE "WorkOrder" SET status = 'OPEN', "cancelledAt" = NULL, "cancelledBy" = NULL, "cancelReason" = NULL WHERE id = 'pgtest-j3'$$);
UPDATE "Equipment" SET "isActive" = false WHERE id = 'pgtest-e2';
SELECT pg_temp.expect('equipment with no open jobs can be retired', (SELECT NOT "isActive" FROM "Equipment" WHERE id = 'pgtest-e2'));
SELECT pg_temp.refused('deleting a job', $$DELETE FROM "WorkOrder" WHERE id = 'pgtest-j1'$$);
SELECT pg_temp.refused('emptying out the jobs', $$TRUNCATE "WorkOrder"$$);

DELETE FROM "Tenant" WHERE id = 'pgtest-M';
SELECT pg_temp.expect('deleting the company removed its maintenance records', (SELECT count(*) = 0 FROM "Equipment" WHERE "tenantId" = 'pgtest-M') AND (SELECT count(*) = 0 FROM "WorkOrder" WHERE "tenantId" = 'pgtest-M'));

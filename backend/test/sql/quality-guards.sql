-- Real-database checks for migration 0024 (quality and food safety). Run as the database owner after the migration chain.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f test/sql/quality-guards.sql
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

INSERT INTO "Currency"(code, name) VALUES ('ZZQ', 'Quality test') ON CONFLICT DO NOTHING;
INSERT INTO "Tenant"(id, name, slug, "baseCurrencyCode", "updatedAt") VALUES ('pgtest-Q', 'Q', 'pgtest-quality-q', 'ZZQ', now());
INSERT INTO "Product"(id, "tenantId", sku, name, "updatedAt") VALUES ('pgtest-p1', 'pgtest-Q', 'QP-1', 'Loaf', now()), ('pgtest-p2', 'pgtest-Q', 'QP-2', 'Cake', now());
INSERT INTO "ProductVariant"(id, "tenantId", "productId", label, "updatedAt") VALUES ('pgtest-v2', 'pgtest-Q', 'pgtest-p2', 'Large', now());

-- Control points
SELECT pg_temp.refused('a control point with no limit', $$INSERT INTO "CcpPoint"(id,"tenantId",name,"limitType",frequency,"createdBy","updatedAt") VALUES ('pgtest-c0','pgtest-Q','Bake','TEMPERATURE','PER_BATCH','u',now())$$);
SELECT pg_temp.refused('a control point whose lower limit is above the upper', $$INSERT INTO "CcpPoint"(id,"tenantId",name,"limitType","limitMin","limitMax",frequency,"createdBy","updatedAt") VALUES ('pgtest-c0','pgtest-Q','Bake','TEMPERATURE',90,80,'PER_BATCH','u',now())$$);
INSERT INTO "CcpPoint"(id,"tenantId",name,"limitType","limitMin","limitMax","limitUnit",frequency,"createdBy","updatedAt") VALUES ('pgtest-c1','pgtest-Q','Core temperature','TEMPERATURE',75,NULL,'C','PER_BATCH','u',now());
SELECT pg_temp.refused('deleting a control point', $$DELETE FROM "CcpPoint" WHERE id = 'pgtest-c1'$$);

-- Checks
INSERT INTO "CcpCheck"(id,"tenantId","ccpId","checkedAt",value,result,"checkedBy") VALUES ('pgtest-k1','pgtest-Q','pgtest-c1',now(),76,'PASS','op1');
SELECT pg_temp.refused('a pass for a reading below the limit', $$INSERT INTO "CcpCheck"(id,"tenantId","ccpId","checkedAt",value,result,"checkedBy") VALUES ('pgtest-k2','pgtest-Q','pgtest-c1',now(),70,'PASS','op1')$$);
SELECT pg_temp.refused('a failure for a reading within the limit', $$INSERT INTO "CcpCheck"(id,"tenantId","ccpId","checkedAt",value,result,"checkedBy","correctiveAction") VALUES ('pgtest-k2','pgtest-Q','pgtest-c1',now(),80,'FAIL','op1','x')$$);
SELECT pg_temp.refused('a failure without the corrective action', $$INSERT INTO "CcpCheck"(id,"tenantId","ccpId","checkedAt",value,result,"checkedBy") VALUES ('pgtest-k2','pgtest-Q','pgtest-c1',now(),70,'FAIL','op1')$$);
SELECT pg_temp.refused('a check without a value', $$INSERT INTO "CcpCheck"(id,"tenantId","ccpId","checkedAt",result,"checkedBy") VALUES ('pgtest-k2','pgtest-Q','pgtest-c1',now(),'PASS','op1')$$);
SELECT pg_temp.refused('a check dated in the future', $$INSERT INTO "CcpCheck"(id,"tenantId","ccpId","checkedAt",value,result,"checkedBy") VALUES ('pgtest-k2','pgtest-Q','pgtest-c1',now() + interval '3 days',76,'PASS','op1')$$);
INSERT INTO "CcpCheck"(id,"tenantId","ccpId","checkedAt",value,result,"checkedBy","correctiveAction") VALUES ('pgtest-k3','pgtest-Q','pgtest-c1',now(),70,'FAIL','op1','Baked 10 more minutes');
SELECT pg_temp.refused('verifying a pass', $$UPDATE "CcpCheck" SET "verifiedAt" = now(), "verifiedBy" = 'boss' WHERE id = 'pgtest-k1'$$);
SELECT pg_temp.refused('verifying a failure by the person who recorded it', $$UPDATE "CcpCheck" SET "verifiedAt" = now(), "verifiedBy" = 'op1' WHERE id = 'pgtest-k3'$$);
SELECT pg_temp.refused('changing the reading on a check', $$UPDATE "CcpCheck" SET value = 80, result = 'PASS', "verifiedAt" = now(), "verifiedBy" = 'boss' WHERE id = 'pgtest-k3'$$);
UPDATE "CcpCheck" SET "verifiedAt" = now(), "verifiedBy" = 'boss', "verifyNote" = 'Seen' WHERE id = 'pgtest-k3';
SELECT pg_temp.expect('a failure is verified by someone else', (SELECT "verifiedBy" = 'boss' FROM "CcpCheck" WHERE id = 'pgtest-k3'));
SELECT pg_temp.refused('verifying twice', $$UPDATE "CcpCheck" SET "verifiedAt" = now(), "verifiedBy" = 'boss2' WHERE id = 'pgtest-k3'$$);
SELECT pg_temp.refused('deleting a check', $$DELETE FROM "CcpCheck" WHERE id = 'pgtest-k1'$$);
SELECT pg_temp.refused('emptying out the checks', $$TRUNCATE "CcpCheck"$$);
UPDATE "CcpPoint" SET "isActive" = false WHERE id = 'pgtest-c1';
SELECT pg_temp.refused('a check on a retired control point', $$INSERT INTO "CcpCheck"(id,"tenantId","ccpId","checkedAt",value,result,"checkedBy") VALUES ('pgtest-k4','pgtest-Q','pgtest-c1',now(),76,'PASS','op1')$$);

-- Cold chain
SELECT pg_temp.refused('a unit with no range', $$INSERT INTO "ColdUnit"(id,"tenantId",name,kind,frequency,"createdBy","updatedAt") VALUES ('pgtest-u0','pgtest-Q','Chiller','CHILLER','DAILY','u',now())$$);
INSERT INTO "ColdUnit"(id,"tenantId",name,kind,"minC","maxC",frequency,"createdBy","updatedAt") VALUES ('pgtest-u1','pgtest-Q','Chiller 1','CHILLER',0,5,'DAILY','u',now());
INSERT INTO "TempLog"(id,"tenantId","unitId","loggedAt","tempC",result,"loggedBy") VALUES ('pgtest-t1','pgtest-Q','pgtest-u1',now(),3.5,'IN_RANGE','op1');
SELECT pg_temp.refused('in range for a warm reading', $$INSERT INTO "TempLog"(id,"tenantId","unitId","loggedAt","tempC",result,"loggedBy") VALUES ('pgtest-t2','pgtest-Q','pgtest-u1',now(),9,'IN_RANGE','op1')$$);
SELECT pg_temp.refused('an excursion for a reading in range', $$INSERT INTO "TempLog"(id,"tenantId","unitId","loggedAt","tempC",result,"loggedBy",action) VALUES ('pgtest-t2','pgtest-Q','pgtest-u1',now(),3,'EXCURSION','op1','x')$$);
SELECT pg_temp.refused('an excursion without the action', $$INSERT INTO "TempLog"(id,"tenantId","unitId","loggedAt","tempC",result,"loggedBy") VALUES ('pgtest-t2','pgtest-Q','pgtest-u1',now(),9,'EXCURSION','op1')$$);
INSERT INTO "TempLog"(id,"tenantId","unitId","loggedAt","tempC",result,"loggedBy",action) VALUES ('pgtest-t3','pgtest-Q','pgtest-u1',now(),9,'EXCURSION','op1','Moved stock to chiller 2');
SELECT pg_temp.refused('resolving a normal reading', $$UPDATE "TempLog" SET "resolvedAt" = now(), "resolvedBy" = 'b', resolution = 'x' WHERE id = 'pgtest-t1'$$);
SELECT pg_temp.refused('resolving without saying what was done', $$UPDATE "TempLog" SET "resolvedAt" = now(), "resolvedBy" = 'b', resolution = ' ' WHERE id = 'pgtest-t3'$$);
SELECT pg_temp.refused('editing the temperature of a reading', $$UPDATE "TempLog" SET "tempC" = 4, "resolvedAt" = now(), "resolvedBy" = 'b', resolution = 'x' WHERE id = 'pgtest-t3'$$);
UPDATE "TempLog" SET "resolvedAt" = now(), "resolvedBy" = 'boss', resolution = 'Door seal replaced' WHERE id = 'pgtest-t3';
SELECT pg_temp.refused('resolving twice', $$UPDATE "TempLog" SET "resolvedAt" = now(), "resolvedBy" = 'b', resolution = 'again' WHERE id = 'pgtest-t3'$$);
SELECT pg_temp.refused('deleting a reading', $$DELETE FROM "TempLog" WHERE id = 'pgtest-t1'$$);

-- Instruments and calibration
SELECT pg_temp.refused('a calibration interval of zero', $$INSERT INTO "Instrument"(id,"tenantId",name,kind,"intervalDays","createdBy","updatedAt") VALUES ('pgtest-i0','pgtest-Q','Scale','SCALE',0,'u',now())$$);
INSERT INTO "Instrument"(id,"tenantId",name,kind,"intervalDays","createdBy","updatedAt") VALUES ('pgtest-i1','pgtest-Q','Scale 1','SCALE',90,'u',now());
INSERT INTO "Calibration"(id,"tenantId","instrumentId","calibratedAt",result,"calibratedBy") VALUES ('pgtest-l1','pgtest-Q','pgtest-i1',now(),'PASS','tech');
SELECT pg_temp.refused('editing a calibration', $$UPDATE "Calibration" SET result = 'FAIL' WHERE id = 'pgtest-l1'$$);
SELECT pg_temp.refused('deleting a calibration', $$DELETE FROM "Calibration" WHERE id = 'pgtest-l1'$$);
SELECT pg_temp.refused('a calibration dated in the future', $$INSERT INTO "Calibration"(id,"tenantId","instrumentId","calibratedAt",result,"calibratedBy") VALUES ('pgtest-l2','pgtest-Q','pgtest-i1',now() + interval '5 days','PASS','tech')$$);
UPDATE "Instrument" SET status = 'RETIRED' WHERE id = 'pgtest-i1';
SELECT pg_temp.refused('bringing a retired instrument back', $$UPDATE "Instrument" SET status = 'ACTIVE' WHERE id = 'pgtest-i1'$$);
SELECT pg_temp.refused('calibrating a retired instrument', $$INSERT INTO "Calibration"(id,"tenantId","instrumentId","calibratedAt",result,"calibratedBy") VALUES ('pgtest-l2','pgtest-Q','pgtest-i1',now(),'PASS','tech')$$);

-- Product specifications
INSERT INTO "ProductSpec"(id,"tenantId","productId","declaredNetWeight",unit,"toleranceType","toleranceValue","sampleSize","acceptNumber","effectiveFrom","createdBy") VALUES ('pgtest-s1','pgtest-Q','pgtest-p1',500,'g','PCT',3,5,0,now(),'u');
SELECT pg_temp.refused('a spec with no weight', $$INSERT INTO "ProductSpec"(id,"tenantId","productId","declaredNetWeight",unit,"toleranceType","toleranceValue","sampleSize","acceptNumber","effectiveFrom","createdBy") VALUES ('pgtest-s2','pgtest-Q','pgtest-p1',0,'g','PCT',3,5,0,now(),'u')$$);
SELECT pg_temp.refused('a tolerance above 100 percent', $$INSERT INTO "ProductSpec"(id,"tenantId","productId","declaredNetWeight",unit,"toleranceType","toleranceValue","sampleSize","acceptNumber","effectiveFrom","createdBy") VALUES ('pgtest-s2','pgtest-Q','pgtest-p1',500,'g','PCT',101,5,0,now(),'u')$$);
SELECT pg_temp.refused('accepting more defects than the sample', $$INSERT INTO "ProductSpec"(id,"tenantId","productId","declaredNetWeight",unit,"toleranceType","toleranceValue","sampleSize","acceptNumber","effectiveFrom","createdBy") VALUES ('pgtest-s2','pgtest-Q','pgtest-p1',500,'g','PCT',3,5,6,now(),'u')$$);
SELECT pg_temp.refused('a size that belongs to another item', $$INSERT INTO "ProductSpec"(id,"tenantId","productId","variantId","declaredNetWeight",unit,"toleranceType","toleranceValue","sampleSize","acceptNumber","effectiveFrom","createdBy") VALUES ('pgtest-s2','pgtest-Q','pgtest-p1','pgtest-v2',500,'g','PCT',3,5,0,now(),'u')$$);
SELECT pg_temp.refused('editing a spec', $$UPDATE "ProductSpec" SET "declaredNetWeight" = 400 WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('deleting a spec', $$DELETE FROM "ProductSpec" WHERE id = 'pgtest-s1'$$);

-- Deleting a company takes its records with it
DELETE FROM "Tenant" WHERE id = 'pgtest-Q';
SELECT pg_temp.expect('deleting the company removed its quality records', (SELECT count(*) = 0 FROM "CcpCheck" WHERE "tenantId" = 'pgtest-Q') AND (SELECT count(*) = 0 FROM "Calibration" WHERE "tenantId" = 'pgtest-Q'));

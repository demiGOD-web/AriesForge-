-- Real-database checks for migration 0028 (shifts). Run as the database owner after the migration chain.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f test/sql/shifts-guards.sql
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

INSERT INTO "Currency"(code, name) VALUES ('ZZS', 'Shifts test') ON CONFLICT DO NOTHING;
INSERT INTO "Country"(code, name, "updatedAt") VALUES ('ZS', 'Shifts test land', now()) ON CONFLICT DO NOTHING;
INSERT INTO "Tenant"(id, name, slug, "baseCurrencyCode", "updatedAt") VALUES ('pgtest-S', 'S', 'pgtest-shifts-s', 'ZZS', now());
INSERT INTO "TenantCountry"("tenantId", "countryCode", "updatedAt") VALUES ('pgtest-S', 'ZS', now());
INSERT INTO "Branch"(id, "tenantId", "countryCode", name, code, "operatingCurrencyCode", "updatedAt") VALUES ('pgtest-br', 'pgtest-S', 'ZS', 'HQ', 'HQ', 'ZZS', now());
INSERT INTO "Warehouse"(id, "tenantId", "branchId", code, name, "updatedAt") VALUES ('pgtest-w1','pgtest-S','pgtest-br','BK-1','Bakery 1',now()), ('pgtest-w2','pgtest-S','pgtest-br','OT-1','Outlet 1',now());
INSERT INTO "Employee"(id,"tenantId","branchId","employeeNumber","firstName","lastName","countryCode","hireDate","salaryAmount","salaryCurrencyCode","updatedAt") VALUES
 ('pgtest-p1','pgtest-S','pgtest-br','E1','Ann','One','ZS', CURRENT_DATE - 200, 100, 'ZZS', now()),
 ('pgtest-p2','pgtest-S','pgtest-br','E2','Bob','Two','ZS', CURRENT_DATE - 200, 100, 'ZZS', now()),
 ('pgtest-p3','pgtest-S','pgtest-br','E3','Cy','Three','ZS', CURRENT_DATE + 10, 100, 'ZZS', now());
INSERT INTO "Employee"(id,"tenantId","branchId","employeeNumber","firstName","lastName","countryCode","hireDate","terminationDate","salaryAmount","salaryCurrencyCode",status,"updatedAt") VALUES
 ('pgtest-p4','pgtest-S','pgtest-br','E4','Di','Four','ZS', CURRENT_DATE - 200, CURRENT_DATE - 20, 100, 'ZZS','TERMINATED', now());

CREATE OR REPLACE FUNCTION pg_temp.sh(id text, emp text, d date, startm int, dur int) RETURNS text LANGUAGE sql AS $f$
  INSERT INTO "Shift"(id,"tenantId","employeeId","warehouseId","shiftDate","startMinute","durationMinutes",label,"createdBy","updatedAt") VALUES (id,'pgtest-S',emp,'pgtest-w1',d,startm,dur,'Morning','u',now()) RETURNING id $f$;

-- Rostering
SELECT pg_temp.sh('pgtest-s1','pgtest-p1', CURRENT_DATE - 10, 360, 480);
SELECT pg_temp.expect('a shift can be rostered', (SELECT count(*) = 1 FROM "Shift" WHERE id = 'pgtest-s1'));
SELECT pg_temp.refused('a shift with no label', $$INSERT INTO "Shift"(id,"tenantId","employeeId","warehouseId","shiftDate","startMinute","durationMinutes",label,"createdBy","updatedAt") VALUES ('pgtest-x','pgtest-S','pgtest-p1','pgtest-w1',CURRENT_DATE-9,360,480,' ','u',now())$$);
SELECT pg_temp.refused('a start after the day ends', $$SELECT pg_temp.sh('pgtest-x','pgtest-p1', CURRENT_DATE - 9, 1440, 480)$$);
SELECT pg_temp.refused('a negative start', $$SELECT pg_temp.sh('pgtest-x','pgtest-p1', CURRENT_DATE - 9, -1, 480)$$);
SELECT pg_temp.refused('a shift of 10 minutes', $$SELECT pg_temp.sh('pgtest-x','pgtest-p1', CURRENT_DATE - 9, 360, 10)$$);
SELECT pg_temp.refused('a shift of 17 hours', $$SELECT pg_temp.sh('pgtest-x','pgtest-p1', CURRENT_DATE - 9, 360, 1020)$$);
SELECT pg_temp.refused('the same person at an overlapping time', $$SELECT pg_temp.sh('pgtest-x','pgtest-p1', CURRENT_DATE - 10, 600, 240)$$);
SELECT pg_temp.refused('the same person starting before another ends', $$SELECT pg_temp.sh('pgtest-x','pgtest-p1', CURRENT_DATE - 10, 300, 120)$$);
SELECT pg_temp.sh('pgtest-s2','pgtest-p1', CURRENT_DATE - 10, 840, 120);
SELECT pg_temp.expect('a shift straight after another is allowed', (SELECT count(*) = 2 FROM "Shift" WHERE "employeeId" = 'pgtest-p1'));
SELECT pg_temp.sh('pgtest-n1','pgtest-p2', CURRENT_DATE - 8, 1320, 480);
SELECT pg_temp.refused('a morning shift that overlaps the night shift of the day before', $$SELECT pg_temp.sh('pgtest-x','pgtest-p2', CURRENT_DATE - 7, 300, 120)$$);
SELECT pg_temp.sh('pgtest-n2','pgtest-p2', CURRENT_DATE - 7, 480, 120);
SELECT pg_temp.expect('a morning shift after the night shift ends is allowed', (SELECT count(*) = 2 FROM "Shift" WHERE "employeeId" = 'pgtest-p2'));
SELECT pg_temp.sh('pgtest-o1','pgtest-p2', CURRENT_DATE - 10, 360, 480);
SELECT pg_temp.expect('two people can share a time', (SELECT count(*) = 2 FROM "Shift" WHERE "shiftDate" = CURRENT_DATE - 10 AND "startMinute" = 360));
SELECT pg_temp.refused('a shift before the hire date', $$SELECT pg_temp.sh('pgtest-x','pgtest-p3', CURRENT_DATE + 5, 360, 480)$$);
SELECT pg_temp.refused('a shift after the last working day', $$SELECT pg_temp.sh('pgtest-x','pgtest-p4', CURRENT_DATE - 5, 360, 480)$$);
SELECT pg_temp.refused('rostering someone who has left', $$SELECT pg_temp.sh('pgtest-x','pgtest-p4', CURRENT_DATE - 30, 360, 480)$$);
SELECT pg_temp.refused('a shift for a person that does not exist', $$SELECT pg_temp.sh('pgtest-x','pgtest-nobody', CURRENT_DATE - 9, 360, 480)$$);

-- Moving a shift
UPDATE "Shift" SET "startMinute" = 300 WHERE id = 'pgtest-s1';
SELECT pg_temp.expect('a scheduled shift can be moved', (SELECT "startMinute" = 300 FROM "Shift" WHERE id = 'pgtest-s1'));
SELECT pg_temp.refused('moving it onto another shift of the same person', $$UPDATE "Shift" SET "startMinute" = 840 WHERE id = 'pgtest-s1'$$);

-- Attendance
SELECT pg_temp.refused('present with nobody recorded as marking it', $$UPDATE "Shift" SET attendance = 'PRESENT' WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('late with no minutes', $$UPDATE "Shift" SET attendance = 'LATE', "markedBy" = 'm', "markedAt" = now() WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('late minutes longer than the shift', $$UPDATE "Shift" SET attendance = 'LATE', "lateMinutes" = 600, "markedBy" = 'm', "markedAt" = now() WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('late minutes on a present person', $$UPDATE "Shift" SET attendance = 'PRESENT', "lateMinutes" = 10, "markedBy" = 'm', "markedAt" = now() WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('overtime on an absent person', $$UPDATE "Shift" SET attendance = 'ABSENT', "overtimeMinutes" = 30, "markedBy" = 'm', "markedAt" = now() WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('overtime over 12 hours', $$UPDATE "Shift" SET attendance = 'PRESENT', "overtimeMinutes" = 721, "markedBy" = 'm', "markedAt" = now() WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('clocking out before clocking in', $$UPDATE "Shift" SET attendance = 'PRESENT', "clockInAt" = now(), "clockOutAt" = now() - interval '1 hour', "markedBy" = 'm', "markedAt" = now() WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('a mark with no status change', $$UPDATE "Shift" SET "markedBy" = 'm', "markedAt" = now() WHERE id = 'pgtest-s1'$$);
UPDATE "Shift" SET attendance = 'LATE', "lateMinutes" = 30, "overtimeMinutes" = 60, "markedBy" = 'm', "markedAt" = now() WHERE id = 'pgtest-s1';
UPDATE "Shift" SET attendance = 'PRESENT', "markedBy" = 'm', "markedAt" = now() WHERE id = 'pgtest-s2';
SELECT pg_temp.expect('attendance can be marked', (SELECT attendance = 'LATE' AND "lateMinutes" = 30 FROM "Shift" WHERE id = 'pgtest-s1'));
SELECT pg_temp.refused('taking a mark back to scheduled', $$UPDATE "Shift" SET attendance = 'SCHEDULED', "lateMinutes" = 0, "overtimeMinutes" = 0, "markedBy" = NULL, "markedAt" = NULL WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('moving a shift that has been marked', $$UPDATE "Shift" SET "startMinute" = 360 WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('deleting a shift that has been marked', $$DELETE FROM "Shift" WHERE id = 'pgtest-s1'$$);
UPDATE "Shift" SET attendance = 'ABSENT', "lateMinutes" = 0, "overtimeMinutes" = 0, "markedBy" = 'm2', "markedAt" = now() WHERE id = 'pgtest-s1';
SELECT pg_temp.expect('a mark can be corrected before the timesheet', (SELECT attendance = 'ABSENT' FROM "Shift" WHERE id = 'pgtest-s1'));
UPDATE "Shift" SET attendance = 'LATE', "lateMinutes" = 30, "overtimeMinutes" = 60, "markedBy" = 'm', "markedAt" = now() WHERE id = 'pgtest-s1';
SELECT pg_temp.sh('pgtest-f1','pgtest-p2', CURRENT_DATE + 20, 360, 480);
SELECT pg_temp.refused('marking attendance for a day far ahead', $$UPDATE "Shift" SET attendance = 'PRESENT', "markedBy" = 'm', "markedAt" = now() WHERE id = 'pgtest-f1'$$);
DELETE FROM "Shift" WHERE id = 'pgtest-f1';
SELECT pg_temp.expect('a scheduled shift can be removed', (SELECT count(*) = 0 FROM "Shift" WHERE id = 'pgtest-f1'));

-- Timesheets
SELECT pg_temp.refused('a timesheet with an unmarked shift in it', $$INSERT INTO "Timesheet"(id,"tenantId","employeeId","periodStart","periodEnd","submittedBy","updatedAt") VALUES ('pgtest-t0','pgtest-S','pgtest-p2',CURRENT_DATE-12,CURRENT_DATE-5,'sub',now())$$);
UPDATE "Shift" SET attendance = 'PRESENT', "overtimeMinutes" = 0, "markedBy" = 'm', "markedAt" = now() WHERE "employeeId" = 'pgtest-p2';
SELECT pg_temp.refused('a period that ends in the future', $$INSERT INTO "Timesheet"(id,"tenantId","employeeId","periodStart","periodEnd","submittedBy","updatedAt") VALUES ('pgtest-t0','pgtest-S','pgtest-p1',CURRENT_DATE-12,CURRENT_DATE+1,'sub',now())$$);
SELECT pg_temp.refused('a period that ends before it starts', $$INSERT INTO "Timesheet"(id,"tenantId","employeeId","periodStart","periodEnd","submittedBy","updatedAt") VALUES ('pgtest-t0','pgtest-S','pgtest-p1',CURRENT_DATE-5,CURRENT_DATE-12,'sub',now())$$);
SELECT pg_temp.refused('a period longer than 62 days', $$INSERT INTO "Timesheet"(id,"tenantId","employeeId","periodStart","periodEnd","submittedBy","updatedAt") VALUES ('pgtest-t0','pgtest-S','pgtest-p1',CURRENT_DATE-100,CURRENT_DATE-5,'sub',now())$$);
SELECT pg_temp.refused('a period with no shifts', $$INSERT INTO "Timesheet"(id,"tenantId","employeeId","periodStart","periodEnd","submittedBy","updatedAt") VALUES ('pgtest-t0','pgtest-S','pgtest-p1',CURRENT_DATE-60,CURRENT_DATE-50,'sub',now())$$);
SELECT pg_temp.refused('a timesheet that starts already approved', $$INSERT INTO "Timesheet"(id,"tenantId","employeeId","periodStart","periodEnd",status,"submittedBy","decidedBy","decidedAt","updatedAt") VALUES ('pgtest-t0','pgtest-S','pgtest-p1',CURRENT_DATE-12,CURRENT_DATE-5,'APPROVED','sub','x',now(),now())$$);
INSERT INTO "Timesheet"(id,"tenantId","employeeId","periodStart","periodEnd","submittedBy","shiftCount","workedMinutes","updatedAt") VALUES ('pgtest-t1','pgtest-S','pgtest-p1',CURRENT_DATE-12,CURRENT_DATE-5,'sub',99,99999,now());
SELECT pg_temp.expect('totals are worked out by the database, whatever was sent', (SELECT "shiftCount" = 2 AND "daysWorked" = 2 AND "lateCount" = 1 AND "absentCount" = 0 AND "overtimeMinutes" = 60 AND "workedMinutes" = (480 - 30 + 60) + 120 FROM "Timesheet" WHERE id = 'pgtest-t1'));
SELECT pg_temp.refused('a second timesheet over the same days', $$INSERT INTO "Timesheet"(id,"tenantId","employeeId","periodStart","periodEnd","submittedBy","updatedAt") VALUES ('pgtest-t0','pgtest-S','pgtest-p1',CURRENT_DATE-11,CURRENT_DATE-6,'sub',now())$$);
SELECT pg_temp.refused('changing a shift on a submitted timesheet', $$UPDATE "Shift" SET attendance = 'ABSENT', "lateMinutes" = 0, "overtimeMinutes" = 0, "markedBy" = 'm', "markedAt" = now() WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('adding a shift inside a submitted timesheet', $$SELECT pg_temp.sh('pgtest-x','pgtest-p1', CURRENT_DATE - 9, 360, 480)$$);
SELECT pg_temp.refused('removing a shift inside a submitted timesheet', $$DELETE FROM "Shift" WHERE id = 'pgtest-s2'$$);
SELECT pg_temp.refused('editing the totals', $$UPDATE "Timesheet" SET "workedMinutes" = 1 WHERE id = 'pgtest-t1'$$);
SELECT pg_temp.refused('changing the period', $$UPDATE "Timesheet" SET "periodEnd" = CURRENT_DATE - 4 WHERE id = 'pgtest-t1'$$);
SELECT pg_temp.refused('approving your own timesheet', $$UPDATE "Timesheet" SET status = 'APPROVED', "decidedBy" = 'sub', "decidedAt" = now() WHERE id = 'pgtest-t1'$$);
SELECT pg_temp.refused('approving with no name on it', $$UPDATE "Timesheet" SET status = 'APPROVED' WHERE id = 'pgtest-t1'$$);
SELECT pg_temp.refused('rejecting with no reason', $$UPDATE "Timesheet" SET status = 'REJECTED', "decidedBy" = 'boss', "decidedAt" = now() WHERE id = 'pgtest-t1'$$);
SELECT pg_temp.refused('approving with a reason attached', $$UPDATE "Timesheet" SET status = 'APPROVED', "decidedBy" = 'boss', "decidedAt" = now(), "rejectReason" = 'x' WHERE id = 'pgtest-t1'$$);
UPDATE "Timesheet" SET status = 'REJECTED', "decidedBy" = 'boss', "decidedAt" = now(), "rejectReason" = 'Wrong hours' WHERE id = 'pgtest-t1';
SELECT pg_temp.expect('a timesheet can be rejected by someone else', (SELECT status = 'REJECTED' FROM "Timesheet" WHERE id = 'pgtest-t1'));
SELECT pg_temp.refused('approving after rejecting', $$UPDATE "Timesheet" SET status = 'APPROVED', "rejectReason" = NULL WHERE id = 'pgtest-t1'$$);
UPDATE "Shift" SET attendance = 'PRESENT', "lateMinutes" = 0, "overtimeMinutes" = 0, "markedBy" = 'm3', "markedAt" = now() WHERE id = 'pgtest-s1';
SELECT pg_temp.expect('a rejected timesheet frees its shifts to be corrected', (SELECT attendance = 'PRESENT' FROM "Shift" WHERE id = 'pgtest-s1'));
INSERT INTO "Timesheet"(id,"tenantId","employeeId","periodStart","periodEnd","submittedBy","updatedAt") VALUES ('pgtest-t2','pgtest-S','pgtest-p1',CURRENT_DATE-12,CURRENT_DATE-5,'sub',now());
SELECT pg_temp.expect('the period can be submitted again after a rejection', (SELECT "workedMinutes" = 600 AND "lateCount" = 0 FROM "Timesheet" WHERE id = 'pgtest-t2'));
UPDATE "Timesheet" SET status = 'APPROVED', "decidedBy" = 'boss', "decidedAt" = now() WHERE id = 'pgtest-t2';
SELECT pg_temp.expect('a timesheet can be approved by someone else', (SELECT status = 'APPROVED' FROM "Timesheet" WHERE id = 'pgtest-t2'));
SELECT pg_temp.refused('changing an approved timesheet', $$UPDATE "Timesheet" SET status = 'REJECTED', "rejectReason" = 'x' WHERE id = 'pgtest-t2'$$);
SELECT pg_temp.refused('changing a shift on an approved timesheet', $$UPDATE "Shift" SET attendance = 'ABSENT', "markedBy" = 'm', "markedAt" = now() WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('deleting a timesheet', $$DELETE FROM "Timesheet" WHERE id = 'pgtest-t2'$$);
SELECT pg_temp.refused('emptying out the timesheets', $$TRUNCATE "Timesheet"$$);
SELECT pg_temp.refused('emptying out the shifts', $$TRUNCATE "Shift"$$);

DELETE FROM "Tenant" WHERE id = 'pgtest-S';
SELECT pg_temp.expect('deleting the company removed its shift records', (SELECT count(*) = 0 FROM "Shift" WHERE "tenantId" = 'pgtest-S') AND (SELECT count(*) = 0 FROM "Timesheet" WHERE "tenantId" = 'pgtest-S'));

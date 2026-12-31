-- 0028: staff shifts (roster, attendance, timesheets). Triggers and functions only; tables and enums are in the baseline.

CREATE OR REPLACE FUNCTION shifts_no_delete()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "Tenant" t WHERE t."id" = OLD."tenantId") THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Timesheets are never deleted' USING ERRCODE = '23514';
END;
$$;

-- Minutes since 2000-01-01 for the start of a shift; used to compare shifts that run past midnight.
CREATE OR REPLACE FUNCTION shift_start_abs(d date, m integer)
RETURNS bigint LANGUAGE sql IMMUTABLE AS $$ SELECT ((d - DATE '2000-01-01')::bigint * 1440) + m $$;

-- A shift: real person on the roster, no double booking, attendance details that add up, and nothing changes once the period is on a submitted or approved timesheet.
CREATE OR REPLACE FUNCTION guard_shift()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE emp record; s bigint; e bigint; locked boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM "Tenant" t WHERE t."id" = OLD."tenantId") THEN RETURN OLD; END IF;
    IF OLD."attendance" <> 'SCHEDULED' THEN RAISE EXCEPTION 'A shift with attendance marked cannot be removed' USING ERRCODE = '23514'; END IF;
    IF EXISTS (SELECT 1 FROM "Timesheet" t WHERE t."tenantId" = OLD."tenantId" AND t."employeeId" = OLD."employeeId" AND t."status" IN ('SUBMITTED','APPROVED') AND OLD."shiftDate" BETWEEN t."periodStart" AND t."periodEnd") THEN
      RAISE EXCEPTION 'This shift is on a timesheet and cannot be removed' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;

  IF length(btrim(NEW."label")) = 0 THEN RAISE EXCEPTION 'A shift needs a label' USING ERRCODE = '23514'; END IF;
  IF NEW."startMinute" < 0 OR NEW."startMinute" > 1439 THEN RAISE EXCEPTION 'The start must be within the day (0 to 1439 minutes)' USING ERRCODE = '23514'; END IF;
  IF NEW."durationMinutes" < 30 OR NEW."durationMinutes" > 960 THEN RAISE EXCEPTION 'A shift lasts between 30 minutes and 16 hours' USING ERRCODE = '23514'; END IF;
  IF NEW."lateMinutes" < 0 OR NEW."lateMinutes" > NEW."durationMinutes" THEN RAISE EXCEPTION 'Late minutes must be between 0 and the length of the shift' USING ERRCODE = '23514'; END IF;
  IF NEW."overtimeMinutes" < 0 OR NEW."overtimeMinutes" > 720 THEN RAISE EXCEPTION 'Overtime must be between 0 and 12 hours' USING ERRCODE = '23514'; END IF;
  IF NEW."attendance" = 'LATE' AND NEW."lateMinutes" = 0 THEN RAISE EXCEPTION 'A late arrival needs the minutes late' USING ERRCODE = '23514'; END IF;
  IF NEW."attendance" <> 'LATE' AND NEW."lateMinutes" <> 0 THEN RAISE EXCEPTION 'Late minutes only go with a late arrival' USING ERRCODE = '23514'; END IF;
  IF NEW."attendance" NOT IN ('PRESENT','LATE') AND (NEW."overtimeMinutes" <> 0 OR NEW."clockInAt" IS NOT NULL OR NEW."clockOutAt" IS NOT NULL) THEN
    RAISE EXCEPTION 'Overtime and clock times only go with someone who came in' USING ERRCODE = '23514';
  END IF;
  IF NEW."clockInAt" IS NOT NULL AND NEW."clockOutAt" IS NOT NULL AND NEW."clockOutAt" <= NEW."clockInAt" THEN RAISE EXCEPTION 'Clock out must be after clock in' USING ERRCODE = '23514'; END IF;
  IF (NEW."attendance" = 'SCHEDULED') <> (NEW."markedBy" IS NULL AND NEW."markedAt" IS NULL) THEN RAISE EXCEPTION 'Attendance needs who marked it and when, and only when it is marked' USING ERRCODE = '23514'; END IF;
  IF NEW."attendance" <> 'SCHEDULED' AND NEW."shiftDate" > CURRENT_DATE + 1 THEN RAISE EXCEPTION 'Attendance cannot be marked before the shift day' USING ERRCODE = '23514'; END IF;

  SELECT "status", "hireDate", "terminationDate" INTO emp FROM "Employee" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."employeeId";
  IF NOT FOUND THEN RAISE EXCEPTION 'Employee not found' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'INSERT' OR NEW."employeeId" <> OLD."employeeId" OR NEW."shiftDate" <> OLD."shiftDate" THEN
    IF emp."status" <> 'ACTIVE' THEN RAISE EXCEPTION 'Only active staff can be rostered' USING ERRCODE = '23514'; END IF;
    IF NEW."shiftDate" < emp."hireDate"::date THEN RAISE EXCEPTION 'The shift is before the hire date' USING ERRCODE = '23514'; END IF;
    IF emp."terminationDate" IS NOT NULL AND NEW."shiftDate" > emp."terminationDate"::date THEN RAISE EXCEPTION 'The shift is after the last working day' USING ERRCODE = '23514'; END IF;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('shift:' || NEW."tenantId" || ':' || NEW."employeeId"));
  s := shift_start_abs(NEW."shiftDate", NEW."startMinute"); e := s + NEW."durationMinutes";
  IF EXISTS (SELECT 1 FROM "Shift" o WHERE o."tenantId" = NEW."tenantId" AND o."employeeId" = NEW."employeeId" AND o."id" <> NEW."id"
             AND o."shiftDate" BETWEEN NEW."shiftDate" - 2 AND NEW."shiftDate" + 2
             AND shift_start_abs(o."shiftDate", o."startMinute") < e AND s < shift_start_abs(o."shiftDate", o."startMinute") + o."durationMinutes") THEN
    RAISE EXCEPTION 'This person is already on another shift at that time' USING ERRCODE = '23514';
  END IF;

  SELECT EXISTS (SELECT 1 FROM "Timesheet" t WHERE t."tenantId" = NEW."tenantId" AND t."employeeId" = NEW."employeeId" AND t."status" IN ('SUBMITTED','APPROVED')
                 AND (NEW."shiftDate" BETWEEN t."periodStart" AND t."periodEnd" OR (TG_OP = 'UPDATE' AND OLD."shiftDate" BETWEEN t."periodStart" AND t."periodEnd"))) INTO locked;
  IF locked THEN RAISE EXCEPTION 'This shift is on a submitted or approved timesheet and cannot change' USING ERRCODE = '23514'; END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."createdBy" <> OLD."createdBy" THEN RAISE EXCEPTION 'Shift identity cannot be changed' USING ERRCODE = '23514'; END IF;
    IF OLD."attendance" <> 'SCHEDULED' AND NEW."attendance" = 'SCHEDULED' THEN RAISE EXCEPTION 'Marked attendance cannot be taken back to scheduled' USING ERRCODE = '23514'; END IF;
    IF OLD."attendance" <> 'SCHEDULED' AND (NEW."employeeId" <> OLD."employeeId" OR NEW."warehouseId" <> OLD."warehouseId" OR NEW."shiftDate" <> OLD."shiftDate" OR NEW."startMinute" <> OLD."startMinute" OR NEW."durationMinutes" <> OLD."durationMinutes") THEN
      RAISE EXCEPTION 'A shift with attendance marked cannot be moved' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS shift_guard ON "Shift";
CREATE TRIGGER shift_guard BEFORE INSERT OR UPDATE OR DELETE ON "Shift" FOR EACH ROW EXECUTE FUNCTION guard_shift();
DROP TRIGGER IF EXISTS shift_no_truncate ON "Shift";
CREATE TRIGGER shift_no_truncate BEFORE TRUNCATE ON "Shift" FOR EACH STATEMENT EXECUTE FUNCTION shifts_no_delete();

-- Timesheets: totals are worked out here from the shifts, so nobody can submit different numbers. Approval is by someone other than the person who submitted it.
CREATE OR REPLACE FUNCTION guard_timesheet()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE t record;
BEGIN
  IF NEW."periodEnd" < NEW."periodStart" THEN RAISE EXCEPTION 'The period ends before it starts' USING ERRCODE = '23514'; END IF;
  IF NEW."periodEnd" - NEW."periodStart" > 61 THEN RAISE EXCEPTION 'A timesheet covers at most 62 days' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status" <> 'SUBMITTED' OR NEW."decidedBy" IS NOT NULL OR NEW."decidedAt" IS NOT NULL OR NEW."rejectReason" IS NOT NULL THEN RAISE EXCEPTION 'A timesheet starts as submitted' USING ERRCODE = '23514'; END IF;
    IF NEW."periodEnd" > CURRENT_DATE THEN RAISE EXCEPTION 'The period has not ended yet' USING ERRCODE = '23514'; END IF;
    PERFORM pg_advisory_xact_lock(hashtext('timesheet:' || NEW."tenantId" || ':' || NEW."employeeId"));
    IF EXISTS (SELECT 1 FROM "Timesheet" o WHERE o."tenantId" = NEW."tenantId" AND o."employeeId" = NEW."employeeId" AND o."status" <> 'REJECTED' AND o."id" <> NEW."id" AND o."periodStart" <= NEW."periodEnd" AND NEW."periodStart" <= o."periodEnd") THEN
      RAISE EXCEPTION 'This person already has a timesheet covering part of that period' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM "Shift" x WHERE x."tenantId" = NEW."tenantId" AND x."employeeId" = NEW."employeeId" AND x."shiftDate" BETWEEN NEW."periodStart" AND NEW."periodEnd" AND x."attendance" = 'SCHEDULED') THEN
      RAISE EXCEPTION 'Mark attendance on every shift in the period first' USING ERRCODE = '23514';
    END IF;
    SELECT count(*)::int AS shifts,
           count(*) FILTER (WHERE x."attendance" IN ('PRESENT','LATE'))::int AS worked,
           count(*) FILTER (WHERE x."attendance" = 'LATE')::int AS late,
           count(*) FILTER (WHERE x."attendance" = 'ABSENT')::int AS absent,
           count(*) FILTER (WHERE x."attendance" = 'ON_LEAVE')::int AS leave,
           COALESCE(sum(x."overtimeMinutes"), 0)::int AS ot,
           COALESCE(sum(CASE WHEN x."attendance" IN ('PRESENT','LATE') THEN x."durationMinutes" - x."lateMinutes" + x."overtimeMinutes" ELSE 0 END), 0)::int AS mins
      INTO t FROM "Shift" x WHERE x."tenantId" = NEW."tenantId" AND x."employeeId" = NEW."employeeId" AND x."shiftDate" BETWEEN NEW."periodStart" AND NEW."periodEnd";
    IF t.shifts = 0 THEN RAISE EXCEPTION 'There are no shifts in that period' USING ERRCODE = '23514'; END IF;
    NEW."shiftCount" := t.shifts; NEW."daysWorked" := t.worked; NEW."lateCount" := t.late; NEW."absentCount" := t.absent; NEW."leaveCount" := t.leave; NEW."overtimeMinutes" := t.ot; NEW."workedMinutes" := t.mins;
    RETURN NEW;
  END IF;

  IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."employeeId" <> OLD."employeeId" OR NEW."periodStart" <> OLD."periodStart" OR NEW."periodEnd" <> OLD."periodEnd"
     OR NEW."shiftCount" <> OLD."shiftCount" OR NEW."daysWorked" <> OLD."daysWorked" OR NEW."lateCount" <> OLD."lateCount" OR NEW."absentCount" <> OLD."absentCount" OR NEW."leaveCount" <> OLD."leaveCount"
     OR NEW."overtimeMinutes" <> OLD."overtimeMinutes" OR NEW."workedMinutes" <> OLD."workedMinutes" OR NEW."submittedBy" <> OLD."submittedBy" OR NEW."submittedAt" <> OLD."submittedAt" THEN
    RAISE EXCEPTION 'A timesheet cannot be changed, only decided' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" <> 'SUBMITTED' THEN RAISE EXCEPTION 'A decided timesheet is final' USING ERRCODE = '23514'; END IF;
  IF NEW."status" NOT IN ('APPROVED','REJECTED') THEN RAISE EXCEPTION 'A submitted timesheet is approved or rejected' USING ERRCODE = '23514'; END IF;
  IF NEW."decidedBy" IS NULL OR NEW."decidedAt" IS NULL THEN RAISE EXCEPTION 'A decision needs who made it and when' USING ERRCODE = '23514'; END IF;
  IF NEW."decidedBy" = OLD."submittedBy" THEN RAISE EXCEPTION 'A timesheet must be decided by someone other than the person who submitted it' USING ERRCODE = '23514'; END IF;
  IF NEW."status" = 'REJECTED' AND (NEW."rejectReason" IS NULL OR length(btrim(NEW."rejectReason")) = 0) THEN RAISE EXCEPTION 'Rejecting a timesheet needs a reason' USING ERRCODE = '23514'; END IF;
  IF NEW."status" = 'APPROVED' AND NEW."rejectReason" IS NOT NULL THEN RAISE EXCEPTION 'A reason only goes with a rejection' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS timesheet_guard ON "Timesheet";
CREATE TRIGGER timesheet_guard BEFORE INSERT OR UPDATE ON "Timesheet" FOR EACH ROW EXECUTE FUNCTION guard_timesheet();
DROP TRIGGER IF EXISTS timesheet_no_delete ON "Timesheet";
CREATE TRIGGER timesheet_no_delete BEFORE DELETE ON "Timesheet" FOR EACH ROW EXECUTE FUNCTION shifts_no_delete();
DROP TRIGGER IF EXISTS timesheet_no_truncate ON "Timesheet";
CREATE TRIGGER timesheet_no_truncate BEFORE TRUNCATE ON "Timesheet" FOR EACH STATEMENT EXECUTE FUNCTION shifts_no_delete();

-- 0027: maintenance (equipment and work orders). Triggers and functions only; tables and enums are in the baseline.

CREATE OR REPLACE FUNCTION maint_no_delete()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "Tenant" t WHERE t."id" = OLD."tenantId") THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Maintenance records are never deleted; make equipment inactive or cancel the job instead' USING ERRCODE = '23514';
END;
$$;

-- Equipment: a name and type, a service interval of 1 to 3650 days, a last-service date that never goes back, and no retiring equipment that has a job open.
CREATE OR REPLACE FUNCTION guard_equipment()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF length(btrim(NEW."name")) = 0 OR length(btrim(NEW."type")) = 0 THEN RAISE EXCEPTION 'Equipment needs a name and a type' USING ERRCODE = '23514'; END IF;
  IF NEW."everyDays" < 1 OR NEW."everyDays" > 3650 THEN RAISE EXCEPTION 'The service interval must be between 1 and 3650 days' USING ERRCODE = '23514'; END IF;
  IF NEW."lastServiceOn" IS NOT NULL AND NEW."lastServiceOn" > CURRENT_DATE + 1 THEN RAISE EXCEPTION 'The last service cannot be in the future' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."code" <> OLD."code" OR NEW."createdBy" <> OLD."createdBy" THEN RAISE EXCEPTION 'Equipment cannot be rewritten' USING ERRCODE = '23514'; END IF;
    IF OLD."lastServiceOn" IS NOT NULL AND (NEW."lastServiceOn" IS NULL OR NEW."lastServiceOn" < OLD."lastServiceOn") THEN RAISE EXCEPTION 'The last service date cannot go back' USING ERRCODE = '23514'; END IF;
    IF OLD."isActive" AND NOT NEW."isActive" AND EXISTS (SELECT 1 FROM "WorkOrder" w WHERE w."tenantId" = NEW."tenantId" AND w."equipmentId" = NEW."id" AND w."status"::text IN ('OPEN', 'IN_PROGRESS')) THEN
      RAISE EXCEPTION 'Finish or cancel the open jobs before retiring this equipment' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS equipment_guard ON "Equipment";
CREATE TRIGGER equipment_guard BEFORE INSERT OR UPDATE ON "Equipment" FOR EACH ROW EXECUTE FUNCTION guard_equipment();
DROP TRIGGER IF EXISTS equipment_no_delete ON "Equipment";
CREATE TRIGGER equipment_no_delete BEFORE DELETE ON "Equipment" FOR EACH ROW EXECUTE FUNCTION maint_no_delete();

-- Work orders: open -> in progress -> done, or cancelled with a reason while not finished.
-- Equipment has at most one open planned service; a job is made only for equipment in use; a finished job is final.
CREATE OR REPLACE FUNCTION guard_work_order()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE live boolean;
BEGIN
  IF length(btrim(NEW."title")) = 0 THEN RAISE EXCEPTION 'A job needs a title' USING ERRCODE = '23514'; END IF;
  IF NEW."cost" < 0 THEN RAISE EXCEPTION 'The cost cannot be negative' USING ERRCODE = '23514'; END IF;
  IF NEW."status"::text <> 'CANCELLED' AND (NEW."cancelledAt" IS NOT NULL OR NEW."cancelledBy" IS NOT NULL OR NEW."cancelReason" IS NOT NULL) THEN RAISE EXCEPTION 'Only a cancelled job has a cancellation' USING ERRCODE = '23514'; END IF;
  IF NEW."status"::text <> 'DONE' AND (NEW."doneAt" IS NOT NULL OR NEW."doneBy" IS NOT NULL OR NEW."cost" <> 0) THEN RAISE EXCEPTION 'Only a finished job has a finish time and a cost' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status"::text <> 'OPEN' OR NEW."startedAt" IS NOT NULL OR NEW."startedBy" IS NOT NULL THEN RAISE EXCEPTION 'A job starts out open' USING ERRCODE = '23514'; END IF;
    SELECT e."isActive" INTO live FROM "Equipment" e WHERE e."tenantId" = NEW."tenantId" AND e."id" = NEW."equipmentId";
    IF NOT live THEN RAISE EXCEPTION 'That equipment is not in use' USING ERRCODE = '23514'; END IF;
    IF NEW."kind"::text = 'PLANNED' THEN
      PERFORM pg_advisory_xact_lock(hashtext('maint:' || NEW."tenantId" || ':' || NEW."equipmentId"));
      IF EXISTS (SELECT 1 FROM "WorkOrder" w WHERE w."tenantId" = NEW."tenantId" AND w."equipmentId" = NEW."equipmentId" AND w."kind"::text = 'PLANNED' AND w."status"::text IN ('OPEN', 'IN_PROGRESS')) THEN
        RAISE EXCEPTION 'This equipment already has a planned service open' USING ERRCODE = '23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."no" <> OLD."no" OR NEW."equipmentId" <> OLD."equipmentId" OR NEW."kind" <> OLD."kind" OR NEW."title" <> OLD."title" OR NEW."openedBy" <> OLD."openedBy" OR NEW."openedAt" <> OLD."openedAt" THEN
    RAISE EXCEPTION 'A job cannot be rewritten' USING ERRCODE = '23514';
  END IF;
  IF OLD."status"::text IN ('DONE', 'CANCELLED') THEN RAISE EXCEPTION 'A finished or cancelled job cannot change' USING ERRCODE = '23514'; END IF;
  IF NEW."status" = OLD."status" THEN
    IF NEW."startedAt" IS DISTINCT FROM OLD."startedAt" OR NEW."startedBy" IS DISTINCT FROM OLD."startedBy" THEN RAISE EXCEPTION 'The start of a job cannot change' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF NOT ((OLD."status"::text = 'OPEN' AND NEW."status"::text IN ('IN_PROGRESS', 'CANCELLED')) OR (OLD."status"::text = 'IN_PROGRESS' AND NEW."status"::text IN ('DONE', 'CANCELLED'))) THEN
    RAISE EXCEPTION 'A job cannot go from % to %', OLD."status", NEW."status" USING ERRCODE = '23514';
  END IF;
  IF NEW."status"::text = 'IN_PROGRESS' THEN
    IF NEW."startedAt" IS NULL OR NEW."startedBy" IS NULL THEN RAISE EXCEPTION 'A started job records when and by whom' USING ERRCODE = '23514'; END IF;
  ELSIF NEW."status"::text = 'DONE' THEN
    IF NEW."doneAt" IS NULL OR NEW."doneBy" IS NULL THEN RAISE EXCEPTION 'A finished job records when and by whom' USING ERRCODE = '23514'; END IF;
    IF NEW."doneAt" < NEW."startedAt" THEN RAISE EXCEPTION 'A job cannot finish before it started' USING ERRCODE = '23514'; END IF;
  ELSIF NEW."status"::text = 'CANCELLED' THEN
    IF NEW."cancelledAt" IS NULL OR NEW."cancelledBy" IS NULL OR length(btrim(COALESCE(NEW."cancelReason", ''))) = 0 THEN RAISE EXCEPTION 'A cancelled job records when, by whom and why' USING ERRCODE = '23514'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS work_order_guard ON "WorkOrder";
CREATE TRIGGER work_order_guard BEFORE INSERT OR UPDATE ON "WorkOrder" FOR EACH ROW EXECUTE FUNCTION guard_work_order();
DROP TRIGGER IF EXISTS work_order_no_delete ON "WorkOrder";
CREATE TRIGGER work_order_no_delete BEFORE DELETE ON "WorkOrder" FOR EACH ROW EXECUTE FUNCTION maint_no_delete();
DROP TRIGGER IF EXISTS work_order_no_truncate ON "WorkOrder";
CREATE TRIGGER work_order_no_truncate BEFORE TRUNCATE ON "WorkOrder" FOR EACH STATEMENT EXECUTE FUNCTION maint_no_delete();

-- Finishing a planned service restarts the service clock for that equipment (a repair does not).
CREATE OR REPLACE FUNCTION work_order_done_resets_clock()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."status"::text = 'DONE' AND OLD."status"::text <> 'DONE' AND NEW."kind"::text = 'PLANNED' THEN
    UPDATE "Equipment" SET "lastServiceOn" = GREATEST(COALESCE("lastServiceOn", (NEW."doneAt" AT TIME ZONE 'UTC')::date), (NEW."doneAt" AT TIME ZONE 'UTC')::date), "updatedAt" = now()
      WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."equipmentId";
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS work_order_clock ON "WorkOrder";
CREATE TRIGGER work_order_clock AFTER UPDATE ON "WorkOrder" FOR EACH ROW EXECUTE FUNCTION work_order_done_resets_clock();

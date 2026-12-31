-- 0025: CRM (leads, follow-up tasks, interaction log). Triggers and functions only; the tables and enums are in the baseline.

CREATE OR REPLACE FUNCTION crm_no_delete()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "Tenant" t WHERE t."id" = OLD."tenantId") THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'CRM records are never deleted' USING ERRCODE = '23514';
END;
$$;
CREATE OR REPLACE FUNCTION crm_no_update()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'The interaction log is never edited' USING ERRCODE = '23514';
END;
$$;

-- Does the thing a task or interaction points at exist in this company?
CREATE OR REPLACE FUNCTION crm_entity_exists(p_tenant text, p_kind text, p_id text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE p_kind WHEN 'LEAD' THEN EXISTS (SELECT 1 FROM "CrmLead" l WHERE l."id" = p_id AND l."tenantId" = p_tenant)
                     WHEN 'CUSTOMER' THEN EXISTS (SELECT 1 FROM "Customer" c WHERE c."id" = p_id AND c."tenantId" = p_tenant) ELSE false END;
$$;

-- Leads: a valid contact, start as an open lead, Won only through conversion to a customer (and then final), Lost only with a reason.
CREATE OR REPLACE FUNCTION guard_crm_lead()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF length(btrim(NEW."name")) = 0 THEN RAISE EXCEPTION 'A lead needs a name' USING ERRCODE = '23514'; END IF;
  IF NEW."email" IS NOT NULL AND NEW."email" !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN RAISE EXCEPTION 'The email address is not valid' USING ERRCODE = '23514'; END IF;
  IF NEW."value" IS NOT NULL AND NEW."value" < 0 THEN RAISE EXCEPTION 'The estimated value cannot be negative' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."stage"::text IN ('WON', 'LOST') OR NEW."convertedCustomerId" IS NOT NULL OR NEW."wonAt" IS NOT NULL OR NEW."lostAt" IS NOT NULL THEN RAISE EXCEPTION 'A lead starts out open' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD."stage"::text = 'WON' AND (NEW."stage" <> OLD."stage" OR NEW."convertedCustomerId" IS DISTINCT FROM OLD."convertedCustomerId" OR NEW."wonAt" IS DISTINCT FROM OLD."wonAt") THEN
    RAISE EXCEPTION 'A lead that became a customer cannot change stage' USING ERRCODE = '23514';
  END IF;
  IF NEW."stage"::text = 'WON' AND OLD."stage"::text <> 'WON' THEN
    IF OLD."stage"::text = 'LOST' THEN RAISE EXCEPTION 'A lost lead is reopened before it can be converted' USING ERRCODE = '23514'; END IF;
    IF NEW."convertedCustomerId" IS NULL OR NEW."wonAt" IS NULL THEN RAISE EXCEPTION 'A lead is won by converting it to a customer' USING ERRCODE = '23514'; END IF;
  END IF;
  IF NEW."stage"::text <> 'WON' AND (NEW."convertedCustomerId" IS NOT NULL OR NEW."wonAt" IS NOT NULL) THEN RAISE EXCEPTION 'Only a won lead has a customer' USING ERRCODE = '23514'; END IF;
  IF NEW."stage"::text = 'LOST' THEN
    IF NEW."lostAt" IS NULL OR length(btrim(COALESCE(NEW."lostReason", ''))) = 0 THEN RAISE EXCEPTION 'A lost lead needs the reason' USING ERRCODE = '23514'; END IF;
  ELSIF NEW."lostAt" IS NOT NULL OR NEW."lostReason" IS NOT NULL THEN
    RAISE EXCEPTION 'Only a lost lead has a lost reason' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_lead_guard ON "CrmLead";
CREATE TRIGGER crm_lead_guard BEFORE INSERT OR UPDATE ON "CrmLead" FOR EACH ROW EXECUTE FUNCTION guard_crm_lead();
DROP TRIGGER IF EXISTS crm_lead_no_delete ON "CrmLead";
CREATE TRIGGER crm_lead_no_delete BEFORE DELETE ON "CrmLead" FOR EACH ROW EXECUTE FUNCTION crm_no_delete();

-- Tasks: open when created, point at a real lead or customer, done once and for good.
CREATE OR REPLACE FUNCTION guard_crm_task()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF length(btrim(NEW."title")) = 0 THEN RAISE EXCEPTION 'A task needs a title' USING ERRCODE = '23514'; END IF;
  IF NOT crm_entity_exists(NEW."tenantId", NEW."entityType"::text, NEW."entityId") THEN RAISE EXCEPTION 'The lead or customer for this task does not exist' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status"::text <> 'OPEN' OR NEW."completedAt" IS NOT NULL OR NEW."completedBy" IS NOT NULL THEN RAISE EXCEPTION 'A task starts out open' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD."status"::text = 'DONE' THEN RAISE EXCEPTION 'A finished task cannot change' USING ERRCODE = '23514'; END IF;
  IF NEW."status"::text = 'DONE' AND (NEW."completedAt" IS NULL OR NEW."completedBy" IS NULL) THEN RAISE EXCEPTION 'A finished task records when and by whom' USING ERRCODE = '23514'; END IF;
  IF NEW."status"::text = 'OPEN' AND (NEW."completedAt" IS NOT NULL OR NEW."completedBy" IS NOT NULL) THEN RAISE EXCEPTION 'An open task is not completed' USING ERRCODE = '23514'; END IF;
  IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."createdBy" <> OLD."createdBy" OR NEW."createdAt" <> OLD."createdAt" THEN RAISE EXCEPTION 'A task cannot be rewritten' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_task_guard ON "CrmTask";
CREATE TRIGGER crm_task_guard BEFORE INSERT OR UPDATE ON "CrmTask" FOR EACH ROW EXECUTE FUNCTION guard_crm_task();
DROP TRIGGER IF EXISTS crm_task_no_delete ON "CrmTask";
CREATE TRIGGER crm_task_no_delete BEFORE DELETE ON "CrmTask" FOR EACH ROW EXECUTE FUNCTION crm_no_delete();

-- Interactions: a note on a real lead or customer; added, never changed or removed.
CREATE OR REPLACE FUNCTION guard_crm_activity()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF length(btrim(NEW."note")) = 0 THEN RAISE EXCEPTION 'An interaction needs a note' USING ERRCODE = '23514'; END IF;
  IF NOT crm_entity_exists(NEW."tenantId", NEW."entityType"::text, NEW."entityId") THEN RAISE EXCEPTION 'The lead or customer for this interaction does not exist' USING ERRCODE = '23514'; END IF;
  IF NEW."at" > now() + interval '1 hour' THEN RAISE EXCEPTION 'An interaction cannot be dated in the future' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS crm_activity_guard ON "CrmActivity";
CREATE TRIGGER crm_activity_guard BEFORE INSERT ON "CrmActivity" FOR EACH ROW EXECUTE FUNCTION guard_crm_activity();
DROP TRIGGER IF EXISTS crm_activity_no_update ON "CrmActivity";
CREATE TRIGGER crm_activity_no_update BEFORE UPDATE ON "CrmActivity" FOR EACH ROW EXECUTE FUNCTION crm_no_update();
DROP TRIGGER IF EXISTS crm_activity_no_delete ON "CrmActivity";
CREATE TRIGGER crm_activity_no_delete BEFORE DELETE ON "CrmActivity" FOR EACH ROW EXECUTE FUNCTION crm_no_delete();
DROP TRIGGER IF EXISTS crm_activity_no_truncate ON "CrmActivity";
CREATE TRIGGER crm_activity_no_truncate BEFORE TRUNCATE ON "CrmActivity" FOR EACH STATEMENT EXECUTE FUNCTION crm_no_delete();

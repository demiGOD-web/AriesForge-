-- 0024: quality and food safety. Triggers and functions only; the tables and enums are in the baseline.
-- The database decides pass or fail from the limits, so nobody can record a pass for a reading outside the limit,
-- a failure or excursion always carries the action taken, and records are never edited or deleted (only verified or resolved, once).

-- Records that are never deleted (a whole company can still be removed) or edited.
CREATE OR REPLACE FUNCTION quality_no_delete()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "Tenant" t WHERE t."id" = OLD."tenantId") THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Quality records are never deleted' USING ERRCODE = '23514';
END;
$$;
CREATE OR REPLACE FUNCTION quality_no_update()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'This record is never edited; record a new one' USING ERRCODE = '23514';
END;
$$;

-- HACCP control points: at least one limit, and the lower one is not above the upper one.
CREATE OR REPLACE FUNCTION guard_ccp_point()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."limitMin" IS NULL AND NEW."limitMax" IS NULL THEN RAISE EXCEPTION 'A control point needs a critical limit' USING ERRCODE = '23514'; END IF;
  IF NEW."limitMin" IS NOT NULL AND NEW."limitMax" IS NOT NULL AND NEW."limitMin" > NEW."limitMax" THEN RAISE EXCEPTION 'The lower limit is above the upper limit' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS ccp_point_guard ON "CcpPoint";
CREATE TRIGGER ccp_point_guard BEFORE INSERT OR UPDATE ON "CcpPoint" FOR EACH ROW EXECUTE FUNCTION guard_ccp_point();
DROP TRIGGER IF EXISTS ccp_point_no_delete ON "CcpPoint";
CREATE TRIGGER ccp_point_no_delete BEFORE DELETE ON "CcpPoint" FOR EACH ROW EXECUTE FUNCTION quality_no_delete();

-- A monitoring check: the result follows from the limits, a failure needs the corrective action, and only verification changes it later.
CREATE OR REPLACE FUNCTION guard_ccp_check()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  c record;
  outside boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT p."limitMin", p."limitMax", p."isActive" INTO c FROM "CcpPoint" p WHERE p."id" = NEW."ccpId" AND p."tenantId" = NEW."tenantId";
    IF c IS NULL OR NOT c."isActive" THEN RAISE EXCEPTION 'This control point is not in use' USING ERRCODE = '23514'; END IF;
    IF NEW."value" IS NULL THEN RAISE EXCEPTION 'A check needs the measured value' USING ERRCODE = '23514'; END IF;
    IF NEW."checkedAt" > now() + interval '1 hour' THEN RAISE EXCEPTION 'A check cannot be dated in the future' USING ERRCODE = '23514'; END IF;
    outside := (c."limitMin" IS NOT NULL AND NEW."value" < c."limitMin") OR (c."limitMax" IS NOT NULL AND NEW."value" > c."limitMax");
    IF outside AND NEW."result"::text <> 'FAIL' THEN RAISE EXCEPTION 'A reading outside the critical limit is a failure' USING ERRCODE = '23514'; END IF;
    IF NOT outside AND NEW."result"::text <> 'PASS' THEN RAISE EXCEPTION 'A reading within the critical limit is a pass' USING ERRCODE = '23514'; END IF;
    IF NEW."result"::text = 'FAIL' AND length(btrim(COALESCE(NEW."correctiveAction", ''))) = 0 THEN RAISE EXCEPTION 'A failed check needs the corrective action taken' USING ERRCODE = '23514'; END IF;
    IF NEW."verifiedAt" IS NOT NULL OR NEW."verifiedBy" IS NOT NULL OR NEW."verifyNote" IS NOT NULL THEN RAISE EXCEPTION 'A check starts out unverified' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  -- Update: only a first verification of a failed check, by someone other than the person who made it.
  IF OLD."verifiedAt" IS NOT NULL THEN RAISE EXCEPTION 'A verified check cannot change' USING ERRCODE = '23514'; END IF;
  IF OLD."result"::text <> 'FAIL' THEN RAISE EXCEPTION 'Only a failed check is verified' USING ERRCODE = '23514'; END IF;
  IF NEW."verifiedAt" IS NULL OR NEW."verifiedBy" IS NULL THEN RAISE EXCEPTION 'A check can only be verified' USING ERRCODE = '23514'; END IF;
  IF NEW."verifiedBy" = OLD."checkedBy" THEN RAISE EXCEPTION 'A failure is verified by someone other than the person who recorded it' USING ERRCODE = '23514'; END IF;
  IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."ccpId" <> OLD."ccpId" OR NEW."checkedAt" <> OLD."checkedAt" OR NEW."value" IS DISTINCT FROM OLD."value" OR NEW."result" <> OLD."result"
     OR NEW."batchRef" IS DISTINCT FROM OLD."batchRef" OR NEW."checkedBy" <> OLD."checkedBy" OR NEW."notes" IS DISTINCT FROM OLD."notes" OR NEW."correctiveAction" IS DISTINCT FROM OLD."correctiveAction" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'A check cannot be edited' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS ccp_check_guard ON "CcpCheck";
CREATE TRIGGER ccp_check_guard BEFORE INSERT OR UPDATE ON "CcpCheck" FOR EACH ROW EXECUTE FUNCTION guard_ccp_check();
DROP TRIGGER IF EXISTS ccp_check_no_delete ON "CcpCheck";
CREATE TRIGGER ccp_check_no_delete BEFORE DELETE ON "CcpCheck" FOR EACH ROW EXECUTE FUNCTION quality_no_delete();
DROP TRIGGER IF EXISTS ccp_check_no_truncate ON "CcpCheck";
CREATE TRIGGER ccp_check_no_truncate BEFORE TRUNCATE ON "CcpCheck" FOR EACH STATEMENT EXECUTE FUNCTION quality_no_delete();

-- Cold-chain units need a temperature range.
CREATE OR REPLACE FUNCTION guard_cold_unit()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."minC" IS NULL AND NEW."maxC" IS NULL THEN RAISE EXCEPTION 'A unit needs a temperature range' USING ERRCODE = '23514'; END IF;
  IF NEW."minC" IS NOT NULL AND NEW."maxC" IS NOT NULL AND NEW."minC" > NEW."maxC" THEN RAISE EXCEPTION 'The lowest temperature is above the highest' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS cold_unit_guard ON "ColdUnit";
CREATE TRIGGER cold_unit_guard BEFORE INSERT OR UPDATE ON "ColdUnit" FOR EACH ROW EXECUTE FUNCTION guard_cold_unit();
DROP TRIGGER IF EXISTS cold_unit_no_delete ON "ColdUnit";
CREATE TRIGGER cold_unit_no_delete BEFORE DELETE ON "ColdUnit" FOR EACH ROW EXECUTE FUNCTION quality_no_delete();

-- A temperature log: in range or excursion follows from the unit's range, an excursion needs the action taken, and it is resolved once.
CREATE OR REPLACE FUNCTION guard_temp_log()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  u record;
  outside boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT c."minC", c."maxC", c."isActive" INTO u FROM "ColdUnit" c WHERE c."id" = NEW."unitId" AND c."tenantId" = NEW."tenantId";
    IF u IS NULL OR NOT u."isActive" THEN RAISE EXCEPTION 'This unit is not in use' USING ERRCODE = '23514'; END IF;
    IF NEW."loggedAt" > now() + interval '1 hour' THEN RAISE EXCEPTION 'A reading cannot be dated in the future' USING ERRCODE = '23514'; END IF;
    outside := (u."minC" IS NOT NULL AND NEW."tempC" < u."minC") OR (u."maxC" IS NOT NULL AND NEW."tempC" > u."maxC");
    IF outside AND NEW."result"::text <> 'EXCURSION' THEN RAISE EXCEPTION 'A reading outside the range is an excursion' USING ERRCODE = '23514'; END IF;
    IF NOT outside AND NEW."result"::text <> 'IN_RANGE' THEN RAISE EXCEPTION 'A reading within the range is in range' USING ERRCODE = '23514'; END IF;
    IF NEW."result"::text = 'EXCURSION' AND length(btrim(COALESCE(NEW."action", ''))) = 0 THEN RAISE EXCEPTION 'An excursion needs the action taken' USING ERRCODE = '23514'; END IF;
    IF NEW."resolvedAt" IS NOT NULL OR NEW."resolvedBy" IS NOT NULL OR NEW."resolution" IS NOT NULL THEN RAISE EXCEPTION 'A reading starts out unresolved' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF OLD."resolvedAt" IS NOT NULL THEN RAISE EXCEPTION 'A resolved excursion cannot change' USING ERRCODE = '23514'; END IF;
  IF OLD."result"::text <> 'EXCURSION' THEN RAISE EXCEPTION 'Only an excursion is resolved' USING ERRCODE = '23514'; END IF;
  IF NEW."resolvedAt" IS NULL OR NEW."resolvedBy" IS NULL OR length(btrim(COALESCE(NEW."resolution", ''))) = 0 THEN RAISE EXCEPTION 'An excursion is resolved with the person and what was done' USING ERRCODE = '23514'; END IF;
  IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."unitId" <> OLD."unitId" OR NEW."loggedAt" <> OLD."loggedAt" OR NEW."tempC" <> OLD."tempC" OR NEW."result" <> OLD."result"
     OR NEW."loggedBy" <> OLD."loggedBy" OR NEW."action" IS DISTINCT FROM OLD."action" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'A reading cannot be edited' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS temp_log_guard ON "TempLog";
CREATE TRIGGER temp_log_guard BEFORE INSERT OR UPDATE ON "TempLog" FOR EACH ROW EXECUTE FUNCTION guard_temp_log();
DROP TRIGGER IF EXISTS temp_log_no_delete ON "TempLog";
CREATE TRIGGER temp_log_no_delete BEFORE DELETE ON "TempLog" FOR EACH ROW EXECUTE FUNCTION quality_no_delete();
DROP TRIGGER IF EXISTS temp_log_no_truncate ON "TempLog";
CREATE TRIGGER temp_log_no_truncate BEFORE TRUNCATE ON "TempLog" FOR EACH STATEMENT EXECUTE FUNCTION quality_no_delete();

-- Instruments: a sensible calibration interval; once retired, always retired.
CREATE OR REPLACE FUNCTION guard_instrument()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."intervalDays" < 1 OR NEW."intervalDays" > 3650 THEN RAISE EXCEPTION 'The calibration interval is between 1 and 3650 days' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'UPDATE' AND OLD."status"::text = 'RETIRED' AND NEW."status"::text <> 'RETIRED' THEN RAISE EXCEPTION 'A retired instrument stays retired' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS instrument_guard ON "Instrument";
CREATE TRIGGER instrument_guard BEFORE INSERT OR UPDATE ON "Instrument" FOR EACH ROW EXECUTE FUNCTION guard_instrument();
DROP TRIGGER IF EXISTS instrument_no_delete ON "Instrument";
CREATE TRIGGER instrument_no_delete BEFORE DELETE ON "Instrument" FOR EACH ROW EXECUTE FUNCTION quality_no_delete();

-- Calibrations are a record: added, never edited or deleted, and not for a retired instrument.
CREATE OR REPLACE FUNCTION guard_calibration()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  st text;
BEGIN
  SELECT i."status"::text INTO st FROM "Instrument" i WHERE i."id" = NEW."instrumentId" AND i."tenantId" = NEW."tenantId";
  IF st IS NULL OR st = 'RETIRED' THEN RAISE EXCEPTION 'This instrument is retired' USING ERRCODE = '23514'; END IF;
  IF NEW."calibratedAt" > now() + interval '1 hour' THEN RAISE EXCEPTION 'A calibration cannot be dated in the future' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS calibration_guard ON "Calibration";
CREATE TRIGGER calibration_guard BEFORE INSERT ON "Calibration" FOR EACH ROW EXECUTE FUNCTION guard_calibration();
DROP TRIGGER IF EXISTS calibration_no_update ON "Calibration";
CREATE TRIGGER calibration_no_update BEFORE UPDATE ON "Calibration" FOR EACH ROW EXECUTE FUNCTION quality_no_update();
DROP TRIGGER IF EXISTS calibration_no_delete ON "Calibration";
CREATE TRIGGER calibration_no_delete BEFORE DELETE ON "Calibration" FOR EACH ROW EXECUTE FUNCTION quality_no_delete();
DROP TRIGGER IF EXISTS calibration_no_truncate ON "Calibration";
CREATE TRIGGER calibration_no_truncate BEFORE TRUNCATE ON "Calibration" FOR EACH STATEMENT EXECUTE FUNCTION quality_no_delete();

-- Product specifications are versioned: a change is a new row with a later date. The size belongs to the product.
CREATE OR REPLACE FUNCTION guard_product_spec()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."declaredNetWeight" <= 0 THEN RAISE EXCEPTION 'The declared net weight is above zero' USING ERRCODE = '23514'; END IF;
  IF NEW."toleranceValue" < 0 OR (NEW."toleranceType"::text = 'PCT' AND NEW."toleranceValue" > 100) THEN RAISE EXCEPTION 'The tolerance is not valid' USING ERRCODE = '23514'; END IF;
  IF NEW."sampleSize" < 1 OR NEW."acceptNumber" < 0 OR NEW."acceptNumber" > NEW."sampleSize" THEN RAISE EXCEPTION 'The sampling plan is not valid' USING ERRCODE = '23514'; END IF;
  IF NEW."variantId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "ProductVariant" v WHERE v."id" = NEW."variantId" AND v."tenantId" = NEW."tenantId" AND v."productId" = NEW."productId") THEN
    RAISE EXCEPTION 'That size belongs to another item' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS product_spec_guard ON "ProductSpec";
CREATE TRIGGER product_spec_guard BEFORE INSERT ON "ProductSpec" FOR EACH ROW EXECUTE FUNCTION guard_product_spec();
DROP TRIGGER IF EXISTS product_spec_no_update ON "ProductSpec";
CREATE TRIGGER product_spec_no_update BEFORE UPDATE ON "ProductSpec" FOR EACH ROW EXECUTE FUNCTION quality_no_update();
DROP TRIGGER IF EXISTS product_spec_no_delete ON "ProductSpec";
CREATE TRIGGER product_spec_no_delete BEFORE DELETE ON "ProductSpec" FOR EACH ROW EXECUTE FUNCTION quality_no_delete();

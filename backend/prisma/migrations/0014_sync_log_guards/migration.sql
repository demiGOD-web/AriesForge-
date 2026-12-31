-- Sync log guards. Requires the baseline (which creates SyncChange). Additive triggers only.

-- A change that has been stored is never edited: devices rely on the log being stable.
-- (Deleting is still allowed, so removing a company or purging very old entries works.)
CREATE OR REPLACE FUNCTION prevent_sync_change_update()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Sync log entries cannot be changed' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER sync_change_no_update BEFORE UPDATE ON "SyncChange"
  FOR EACH ROW EXECUTE FUNCTION prevent_sync_change_update();

CREATE TRIGGER sync_change_no_truncate BEFORE TRUNCATE ON "SyncChange"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_sync_change_update();

-- The counter may only go up.
CREATE OR REPLACE FUNCTION prevent_sync_counter_decrease()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."lastSeq" < OLD."lastSeq" OR NEW."tenantId" IS DISTINCT FROM OLD."tenantId" THEN
    RAISE EXCEPTION 'The sync counter can only increase' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER sync_counter_monotonic BEFORE UPDATE ON "SyncCounter"
  FOR EACH ROW EXECUTE FUNCTION prevent_sync_counter_decrease();

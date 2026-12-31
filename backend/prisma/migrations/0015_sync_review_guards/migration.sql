-- Decisions on synced stock counts are final. Requires the baseline (which creates SyncCountReview). Additive triggers only.

-- A decision is never edited. (Deleting is still allowed so removing a company, or purging very old rows, works.)
CREATE OR REPLACE FUNCTION prevent_sync_review_update()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A stock count decision cannot be changed' USING ERRCODE = '23514';
END;
$$;

CREATE TRIGGER sync_count_review_no_update BEFORE UPDATE ON "SyncCountReview"
  FOR EACH ROW EXECUTE FUNCTION prevent_sync_review_update();

CREATE TRIGGER sync_count_review_no_truncate BEFORE TRUNCATE ON "SyncCountReview"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_sync_review_update();

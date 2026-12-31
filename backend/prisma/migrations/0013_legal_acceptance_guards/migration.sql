-- Legal evidence guards. Requires the baseline (which creates LegalDocumentVersion and LegalAcceptance). Additive triggers only.

-- A published document version is never deleted and its content never changes; only isActive may be switched.
CREATE OR REPLACE FUNCTION prevent_legal_version_tampering()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Published legal document versions cannot be deleted' USING ERRCODE = '23514';
  END IF;
  IF NEW."documentType" IS DISTINCT FROM OLD."documentType"
     OR NEW."version" IS DISTINCT FROM OLD."version"
     OR NEW."contentUrl" IS DISTINCT FROM OLD."contentUrl"
     OR NEW."contentSha256" IS DISTINCT FROM OLD."contentSha256"
     OR NEW."effectiveAt" IS DISTINCT FROM OLD."effectiveAt"
     OR NEW."publishedAt" IS DISTINCT FROM OLD."publishedAt" THEN
    RAISE EXCEPTION 'A published legal document version is immutable; publish a new version instead' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS legal_version_immutable ON "LegalDocumentVersion";
CREATE TRIGGER legal_version_immutable
BEFORE UPDATE OR DELETE ON "LegalDocumentVersion"
FOR EACH ROW EXECUTE FUNCTION prevent_legal_version_tampering();

-- Acceptances are append-only. The one allowed change is the foreign key clearing itself when a company is deleted.
CREATE OR REPLACE FUNCTION prevent_legal_acceptance_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND NEW."onBehalfOfTenantId" IS NULL
     AND NEW."id" = OLD."id" AND NEW."userId" = OLD."userId" AND NEW."documentVersionId" = OLD."documentVersionId"
     AND NEW."acceptedName" = OLD."acceptedName" AND NEW."acceptedAt" = OLD."acceptedAt"
     AND NEW."ipHash" IS NOT DISTINCT FROM OLD."ipHash" AND NEW."userAgent" IS NOT DISTINCT FROM OLD."userAgent" THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'LegalAcceptance is append-only' USING ERRCODE = '23514';
END;
$$;
DROP TRIGGER IF EXISTS legal_acceptance_append_only ON "LegalAcceptance";
CREATE TRIGGER legal_acceptance_append_only
BEFORE UPDATE OR DELETE ON "LegalAcceptance"
FOR EACH ROW EXECUTE FUNCTION prevent_legal_acceptance_mutation();

DROP TRIGGER IF EXISTS legal_acceptance_no_truncate ON "LegalAcceptance";
CREATE TRIGGER legal_acceptance_no_truncate
BEFORE TRUNCATE ON "LegalAcceptance"
FOR EACH STATEMENT EXECUTE FUNCTION prevent_legal_acceptance_mutation();

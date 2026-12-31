-- Platform audit log is append-only. Additive (function + triggers only; no tables or enums):
-- the PlatformAdmin / PlatformAuditLog tables and the Tenant licensing columns come from the
-- generated baseline (prisma/schema.prisma). Requires the baseline schema.
-- Superusers / table owners can still disable triggers; runtime roles must not own these tables.

CREATE OR REPLACE FUNCTION prevent_platform_audit_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- ON DELETE SET NULL on adminId fires an UPDATE of that one column when an admin is removed;
  -- allow exactly that and nothing else.
  IF TG_OP = 'UPDATE' THEN
    IF NEW."adminId" IS NULL AND (to_jsonb(NEW) - 'adminId') = (to_jsonb(OLD) - 'adminId') THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'The platform audit log is append-only' USING ERRCODE = '23514';
END $$;

DROP TRIGGER IF EXISTS platform_audit_no_update ON "PlatformAuditLog";
CREATE TRIGGER platform_audit_no_update BEFORE UPDATE ON "PlatformAuditLog"
  FOR EACH ROW EXECUTE FUNCTION prevent_platform_audit_mutation();

DROP TRIGGER IF EXISTS platform_audit_no_delete ON "PlatformAuditLog";
CREATE TRIGGER platform_audit_no_delete BEFORE DELETE ON "PlatformAuditLog"
  FOR EACH ROW EXECUTE FUNCTION prevent_platform_audit_mutation();

DROP TRIGGER IF EXISTS platform_audit_no_truncate ON "PlatformAuditLog";
CREATE TRIGGER platform_audit_no_truncate BEFORE TRUNCATE ON "PlatformAuditLog"
  FOR EACH STATEMENT EXECUTE FUNCTION prevent_platform_audit_mutation();

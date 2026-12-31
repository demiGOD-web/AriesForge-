-- Role the API uses for all company work (DATABASE_URL). Run as the database owner after the migrations and the RLS template.
-- Safe to run again. Replace the placeholder password out-of-band. It must never be a superuser or have BYPASSRLS: every
-- table that holds company data forces row-level security, and the API sets app.tenant_id inside each transaction.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ariesforge_app') THEN
    CREATE ROLE ariesforge_app LOGIN PASSWORD 'REPLACE_OUT_OF_BAND' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO ariesforge_app', current_database());
END $$;
GRANT USAGE ON SCHEMA public TO ariesforge_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ariesforge_app;
-- Things company code must never touch: the operator console's tables and the sign-in tokens.
REVOKE ALL ON "PlatformAdmin", "PlatformAuditLog", "PlatformAiProposal", "PlatformAiUsage", "RefreshToken", "PasswordResetToken" FROM ariesforge_app;
-- Tables created later by a migration are not covered by "ALL TABLES" above: re-run this file after each migration that adds one.

-- Role for the operator console (PLATFORM_DATABASE_URL). Run as the database owner after the migrations and the RLS template.
-- Safe to run again. Replace the placeholder password out-of-band. It reads across companies, so it bypasses row-level
-- security, and is therefore limited by grants instead: no business data, and no password hashes.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ariesforge_platform') THEN
    CREATE ROLE ariesforge_platform LOGIN PASSWORD 'REPLACE_OUT_OF_BAND' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT BYPASSRLS;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO ariesforge_platform', current_database());
END $$;
GRANT USAGE ON SCHEMA public TO ariesforge_platform;
GRANT SELECT, UPDATE ON "Tenant", "RefreshToken" TO ariesforge_platform;
GRANT SELECT ON "Branch", "TenantCountry" TO ariesforge_platform;
GRANT SELECT, UPDATE ON "TenantMembership" TO ariesforge_platform;
-- Names and emails only: this role cannot read password hashes.
GRANT SELECT ("id", "email", "firstName", "lastName") ON "User" TO ariesforge_platform;
GRANT SELECT, INSERT, UPDATE ON "PlatformAdmin", "PlatformAiProposal", "PlatformAiUsage", "LegalDocumentVersion" TO ariesforge_platform;
GRANT SELECT, INSERT ON "PlatformAuditLog" TO ariesforge_platform;
-- Usage figures shown next to each company, and which documents each company accepted.
GRANT SELECT ON "TenantAiUsage", "LegalAcceptance" TO ariesforge_platform;

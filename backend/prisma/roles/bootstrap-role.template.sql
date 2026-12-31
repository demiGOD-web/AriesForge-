-- Role for sign-up, sign-in, refresh and password reset (AUTH_DATABASE_URL). Run as the database owner, once per database,
-- AFTER the migrations and prisma/security/rls-template/tenant_policies.sql. Safe to run again.
-- Replace the placeholder password out-of-band (ALTER ROLE ariesforge_auth PASSWORD '...') before anyone can connect.
-- This role does NOT bypass row-level security. It has explicit policies, below, on exactly the tables sign-in needs, and
-- no grant at all on business data, so a leak of its credential does not expose customers, stock, invoices or payroll.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ariesforge_auth') THEN
    CREATE ROLE ariesforge_auth LOGIN PASSWORD 'REPLACE_OUT_OF_BAND' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO ariesforge_auth', current_database());
END $$;
GRANT USAGE ON SCHEMA public TO ariesforge_auth;
GRANT SELECT, INSERT, UPDATE ON TABLE "User" TO ariesforge_auth;
GRANT SELECT, INSERT, UPDATE ON TABLE "Tenant" TO ariesforge_auth;
GRANT SELECT, INSERT ON TABLE "TenantCountry", "Branch", "TenantMembership" TO ariesforge_auth;
GRANT SELECT, INSERT, UPDATE ON TABLE "RefreshToken", "PasswordResetToken" TO ariesforge_auth;
GRANT SELECT ON TABLE "Country", "Currency" TO ariesforge_auth;

-- Registration creates the company before any company id exists to put in a session setting, and sign-in looks a person's
-- memberships up before it knows the company, so these four tables need a policy that names this role. Permissive policies
-- are OR-ed with the tenant policy, so nobody else gets wider access. RefreshToken's deny-all policy still applies to everyone else.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['Tenant','TenantCountry','Branch','TenantMembership','RefreshToken'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS auth_bootstrap ON %I', t);
    EXECUTE format('CREATE POLICY auth_bootstrap ON %I TO ariesforge_auth USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;

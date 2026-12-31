-- Real-database checks. Run by CI against a database that has the full migration chain and the RLS template applied:
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f test/sql/rls-isolation.sql
-- Every check raises an exception on failure, so a red CI job means a real isolation or permission problem.
-- Roles are created inside the test and removed at the end. Test rows use ids starting "rlstest-".

CREATE OR REPLACE FUNCTION pg_temp.expect(label text, ok boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF NOT ok THEN RAISE EXCEPTION 'CHECK FAILED: %', label; END IF; RAISE NOTICE 'ok  %', label; END $$;

-- 0. Every table that has a tenantId column must have row-level security switched on and forced.
DO $$ DECLARE missing text; BEGIN
  SELECT string_agg(c.relname, ', ') INTO missing
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
  JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenantId' AND NOT a.attisdropped
  WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT (c.relrowsecurity AND c.relforcerowsecurity);
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'CHECK FAILED: tables with tenantId but no forced row-level security: %', missing; END IF;
  RAISE NOTICE 'ok  every table with a tenantId has forced row-level security';
END $$;

DROP ROLE IF EXISTS rlstest_app; DROP ROLE IF EXISTS rlstest_platform;
CREATE ROLE rlstest_app NOLOGIN NOBYPASSRLS;
CREATE ROLE rlstest_platform NOLOGIN BYPASSRLS;
GRANT USAGE ON SCHEMA public TO rlstest_app, rlstest_platform;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO rlstest_app;
REVOKE ALL ON "PlatformAdmin", "PlatformAuditLog" FROM rlstest_app;
-- Same grants as backend/docs/SECURITY.md gives the platform role.
GRANT SELECT, UPDATE ON "Tenant", "RefreshToken" TO rlstest_platform;
GRANT SELECT ON "Branch", "TenantCountry" TO rlstest_platform;
GRANT SELECT, UPDATE ON "TenantMembership" TO rlstest_platform;
GRANT SELECT ("id", "email", "firstName", "lastName") ON "User" TO rlstest_platform;
GRANT SELECT, INSERT, UPDATE ON "PlatformAdmin" TO rlstest_platform;
GRANT SELECT, INSERT ON "PlatformAuditLog" TO rlstest_platform;

INSERT INTO "Currency"(code, name) VALUES ('ZZT', 'Test currency') ON CONFLICT DO NOTHING;
INSERT INTO "Tenant"(id, name, slug, "baseCurrencyCode", "updatedAt") VALUES
  ('rlstest-A', 'Company A', 'rlstest-a', 'ZZT', now()), ('rlstest-B', 'Company B', 'rlstest-b', 'ZZT', now());
INSERT INTO "User"(id, email, "passwordHash", "firstName", "lastName", "updatedAt") VALUES ('rlstest-uA', 'rlstest-a@x.test', 'SECRETHASH', 'A', 'A', now());
INSERT INTO "TenantMembership"(id, "tenantId", "userId", role, "updatedAt") VALUES ('rlstest-mA', 'rlstest-A', 'rlstest-uA', 'OWNER', now());
INSERT INTO "Customer"(id, "tenantId", name, "updatedAt") VALUES ('rlstest-c1', 'rlstest-A', 'Alice customer', now()), ('rlstest-c2', 'rlstest-B', 'Bob customer', now());

INSERT INTO "DocumentSequence"(id, "tenantId", key, prefix, padding, "nextValue", "updatedAt") VALUES
  ('rlstest-s1', 'rlstest-A', 'PURCHASE_ORDER', 'PO-', 5, 7, now()), ('rlstest-s2', 'rlstest-B', 'PURCHASE_ORDER', 'PO-', 5, 99, now());
INSERT INTO "Product"(id, "tenantId", sku, name, "updatedAt") VALUES ('rlstest-pA', 'rlstest-A', 'PRD-001', 'A cake', now()), ('rlstest-pB', 'rlstest-B', 'PRD-001', 'B cake', now());
INSERT INTO "ProductVariant"(id, "tenantId", "productId", label, "updatedAt") VALUES ('rlstest-vA', 'rlstest-A', 'rlstest-pA', '8 inch', now()), ('rlstest-vB', 'rlstest-B', 'rlstest-pB', '8 inch', now());

-- 1. Isolation for the tenant runtime role
SET ROLE rlstest_app;
BEGIN;
SELECT set_config('app.tenant_id', 'rlstest-A', true);
SELECT pg_temp.expect('tenant A sees only its own customer', (SELECT count(*) = 1 AND min(name) = 'Alice customer' FROM "Customer" WHERE id LIKE 'rlstest-%'));
SELECT pg_temp.expect('tenant A sees only its own number series', (SELECT count(*) = 1 AND min("nextValue") = 7 FROM "DocumentSequence" WHERE id LIKE 'rlstest-%'));
SELECT pg_temp.expect('tenant A sees only its own sizes', (SELECT count(*) = 1 AND min(id) = 'rlstest-vA' FROM "ProductVariant" WHERE id LIKE 'rlstest-%'));
UPDATE "DocumentSequence" SET "nextValue" = 1 WHERE id = 'rlstest-s2';
SELECT pg_temp.expect('tenant A sees only its own company row', (SELECT count(*) = 1 FROM "Tenant" WHERE id LIKE 'rlstest-%'));
UPDATE "Customer" SET name = 'hacked' WHERE id = 'rlstest-c2';
SELECT pg_temp.expect('tenant A cannot change tenant B data', (SELECT count(*) = 0 FROM "Customer" WHERE name = 'hacked'));
COMMIT;
BEGIN;
SELECT pg_temp.expect('no tenant context means no rows', (SELECT count(*) = 0 FROM "Customer" WHERE id LIKE 'rlstest-%'));
COMMIT;
DO $$ BEGIN
  PERFORM set_config('app.tenant_id', 'rlstest-A', false);
  BEGIN
    INSERT INTO "Customer"(id, "tenantId", name, "updatedAt") VALUES ('rlstest-c3', 'rlstest-B', 'sneaky', now());
    RAISE EXCEPTION 'CHECK FAILED: tenant A wrote a row for tenant B';
  EXCEPTION WHEN insufficient_privilege OR check_violation THEN RAISE NOTICE 'ok  tenant A cannot insert a row for tenant B'; END;
  PERFORM set_config('app.tenant_id', '', false);
END $$;
DO $$ BEGIN
  PERFORM 1 FROM "PlatformAdmin";
  RAISE EXCEPTION 'CHECK FAILED: tenant role can read the operator table';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok  tenant role cannot read operator accounts'; END $$;
SELECT pg_temp.expect('tenant role sees no refresh tokens', (SELECT count(*) = 0 FROM "RefreshToken"));
RESET ROLE;

-- 2. The operator (platform) role
SET ROLE rlstest_platform;
SELECT pg_temp.expect('platform role sees both companies', (SELECT count(*) = 2 FROM "Tenant" WHERE id LIKE 'rlstest-%'));
SELECT pg_temp.expect('platform role can read names and emails', (SELECT email FROM "User" WHERE id = 'rlstest-uA') = 'rlstest-a@x.test');
DO $$ BEGIN
  PERFORM "passwordHash" FROM "User";
  RAISE EXCEPTION 'CHECK FAILED: platform role can read password hashes';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok  platform role cannot read password hashes'; END $$;
DO $$ BEGIN
  PERFORM 1 FROM "Customer";
  RAISE EXCEPTION 'CHECK FAILED: platform role can read business data';
EXCEPTION WHEN insufficient_privilege THEN RAISE NOTICE 'ok  platform role cannot read business data'; END $$;
UPDATE "TenantMembership" SET "isActive" = false, "lockedAt" = now(), "lockedReason" = 'test', "sessionsRevokedAt" = now() WHERE id = 'rlstest-mA';
UPDATE "Tenant" SET status = 'CANCELLED', "deletedAt" = now(), "deletedReason" = 'test', "sessionsRevokedAt" = now() WHERE id = 'rlstest-A';
SELECT pg_temp.expect('platform role can lock a person and soft-delete a company', (SELECT count(*) = 1 FROM "Tenant" WHERE id = 'rlstest-A' AND "deletedAt" IS NOT NULL));
RESET ROLE;

-- 3. Clean up (the ledger guards stay in force, so only rows this test created are touched)
SELECT pg_temp.expect('tenant A could not change tenant B number series', (SELECT "nextValue" = 99 FROM "DocumentSequence" WHERE id = 'rlstest-s2'));
DELETE FROM "ProductVariant" WHERE id LIKE 'rlstest-%';
DELETE FROM "Product" WHERE id LIKE 'rlstest-%';
DELETE FROM "DocumentSequence" WHERE id LIKE 'rlstest-%';
DELETE FROM "Customer" WHERE id LIKE 'rlstest-%';
DELETE FROM "TenantMembership" WHERE id LIKE 'rlstest-%';
DELETE FROM "User" WHERE id LIKE 'rlstest-%';
DELETE FROM "Tenant" WHERE id LIKE 'rlstest-%';
DELETE FROM "Currency" WHERE code = 'ZZT';
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM rlstest_app, rlstest_platform;
REVOKE USAGE ON SCHEMA public FROM rlstest_app, rlstest_platform;
DROP ROLE rlstest_app; DROP ROLE rlstest_platform;

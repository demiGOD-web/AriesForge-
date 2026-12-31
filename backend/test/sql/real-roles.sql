-- Checks the REAL role templates in prisma/roles/ on a real PostgreSQL. Run after the migration chain, the RLS template and
-- the three role templates:
--   for f in bootstrap runtime platform; do psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -f prisma/roles/$f-role.template.sql; done
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f test/sql/real-roles.sql
-- Run as a superuser or the database owner (it switches into each role with SET ROLE). Test rows use ids starting "rrtest-".

CREATE OR REPLACE FUNCTION pg_temp.expect(label text, ok boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF NOT ok THEN RAISE EXCEPTION 'CHECK FAILED: %', label; END IF; RAISE NOTICE 'ok  %', label; END $$;
-- Runs a statement as a role; it must be refused (permission denied or row-level security).
CREATE OR REPLACE FUNCTION pg_temp.refused_as(label text, r text, stmt text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  EXECUTE format('SET LOCAL ROLE %I', r);
  BEGIN EXECUTE stmt; EXCEPTION WHEN OTHERS THEN RESET ROLE; RAISE NOTICE 'ok  % (%)', label, SQLERRM; RETURN; END;
  RESET ROLE; RAISE EXCEPTION 'CHECK FAILED: % was allowed', label;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.count_as(r text, q text) RETURNS bigint LANGUAGE plpgsql AS $$
DECLARE n bigint;
BEGIN EXECUTE format('SET LOCAL ROLE %I', r); EXECUTE q INTO n; RESET ROLE; RETURN n; END $$;

SELECT pg_temp.expect('the three roles exist and none can bypass row-level security except the console role',
  (SELECT count(*) = 3 FROM pg_roles WHERE rolname IN ('ariesforge_auth','ariesforge_app','ariesforge_platform') AND NOT rolsuper)
  AND (SELECT NOT rolbypassrls FROM pg_roles WHERE rolname = 'ariesforge_auth')
  AND (SELECT NOT rolbypassrls FROM pg_roles WHERE rolname = 'ariesforge_app')
  AND (SELECT rolbypassrls FROM pg_roles WHERE rolname = 'ariesforge_platform'));

INSERT INTO "Currency"(code, name) VALUES ('ZZR', 'Role test') ON CONFLICT DO NOTHING;
INSERT INTO "Country"(code, name, "updatedAt") VALUES ('ZR', 'Role test land', now()) ON CONFLICT DO NOTHING;
INSERT INTO "Tenant"(id, name, slug, "baseCurrencyCode", "updatedAt") VALUES ('rrtest-B', 'B', 'rrtest-b', 'ZZR', now());
INSERT INTO "Customer"(id, "tenantId", name, "updatedAt") VALUES ('rrtest-cB', 'rrtest-B', 'B customer', now());
INSERT INTO "PlatformAdmin"(id, email, name, "passwordHash", "totpSecret", "updatedAt") VALUES ('rrtest-pa', 'rrtest-op@x.test', 'Op', 'OPHASH', 'TOTP', now());

-- Sign-up path: the auth role creates a whole company in one transaction, with no company id set beforehand.
BEGIN;
SET LOCAL ROLE ariesforge_auth;
INSERT INTO "Tenant"(id, name, slug, "baseCurrencyCode", "updatedAt") VALUES ('rrtest-A', 'A', 'rrtest-a', 'ZZR', now());
INSERT INTO "TenantCountry"("tenantId", "countryCode", "updatedAt") VALUES ('rrtest-A', 'ZR', now());
INSERT INTO "Branch"(id, "tenantId", "countryCode", name, code, "operatingCurrencyCode", "isHeadOffice", "updatedAt") VALUES ('rrtest-br', 'rrtest-A', 'ZR', 'HQ', 'HQ', 'ZZR', true, now());
INSERT INTO "User"(id, email, "passwordHash", "firstName", "lastName", "updatedAt") VALUES ('rrtest-uA', 'rrtest-a@x.test', 'SECRETHASH', 'A', 'A', now());
INSERT INTO "TenantMembership"(id, "tenantId", "userId", role, "updatedAt") VALUES ('rrtest-mA', 'rrtest-A', 'rrtest-uA', 'OWNER', now());
SELECT pg_temp.expect('auth role can create a company, its head office and its owner', (SELECT count(*) = 1 FROM "Tenant" WHERE id = 'rrtest-A') AND (SELECT count(*) = 1 FROM "TenantMembership" WHERE "userId" = 'rrtest-uA'));
COMMIT;

-- Sign-in path: look a person up, find their memberships with no company set, keep refresh tokens.
SET ROLE ariesforge_auth;
SELECT pg_temp.expect('auth role finds a membership by person without a company set', (SELECT count(*) = 1 FROM "TenantMembership" WHERE "userId" = 'rrtest-uA'));
SELECT pg_temp.expect('auth role reads the person and the company status', (SELECT count(*) = 1 FROM "User" WHERE email = 'rrtest-a@x.test') AND (SELECT count(*) = 2 FROM "Tenant" WHERE id IN ('rrtest-A','rrtest-B')));
INSERT INTO "RefreshToken"(id, "tenantId", "userId", "tokenHash", "expiresAt") VALUES ('rrtest-rt', 'rrtest-A', 'rrtest-uA', 'h1', now() + interval '1 day');
UPDATE "RefreshToken" SET "revokedAt" = now() WHERE id = 'rrtest-rt';
UPDATE "User" SET "passwordHash" = 'NEWHASH' WHERE id = 'rrtest-uA';
INSERT INTO "PasswordResetToken"(id, "tokenHash", "userId", "expiresAt") VALUES ('rrtest-pr', 'h2', 'rrtest-uA', now() + interval '1 hour');
SELECT pg_temp.expect('auth role can issue, revoke and read refresh and reset tokens', (SELECT count(*) = 1 FROM "RefreshToken" WHERE id = 'rrtest-rt') AND (SELECT count(*) = 1 FROM "PasswordResetToken" WHERE id = 'rrtest-pr'));
RESET ROLE;
SELECT pg_temp.refused_as('auth role cannot read customers', 'ariesforge_auth', 'SELECT 1 FROM "Customer"');
SELECT pg_temp.refused_as('auth role cannot read stock', 'ariesforge_auth', 'SELECT 1 FROM "StockMovement"');
SELECT pg_temp.refused_as('auth role cannot read the operator table', 'ariesforge_auth', 'SELECT 1 FROM "PlatformAdmin"');
SELECT pg_temp.refused_as('auth role cannot delete a company', 'ariesforge_auth', $$DELETE FROM "Tenant" WHERE id = 'rrtest-A'$$);
SELECT pg_temp.refused_as('auth role cannot delete a membership', 'ariesforge_auth', $$DELETE FROM "TenantMembership" WHERE id = 'rrtest-mA'$$);

-- Company runtime role.
INSERT INTO "Customer"(id, "tenantId", name, "updatedAt") VALUES ('rrtest-cA', 'rrtest-A', 'A customer', now());
BEGIN;
SET LOCAL ROLE ariesforge_app;
SELECT set_config('app.tenant_id', 'rrtest-A', true);
SELECT pg_temp.expect('runtime role sees only its own company data', (SELECT count(*) = 1 FROM "Customer") AND (SELECT count(*) = 1 FROM "Tenant"));
COMMIT;
SELECT pg_temp.expect('runtime role with no company set sees nothing', pg_temp.count_as('ariesforge_app', 'SELECT count(*) FROM "Customer"') = 0);
SELECT pg_temp.refused_as('runtime role cannot create a company for another', 'ariesforge_app', $$SELECT set_config('app.tenant_id','rrtest-A', true); INSERT INTO "Customer"(id,"tenantId",name,"updatedAt") VALUES ('rrtest-x','rrtest-B','x',now())$$);
SELECT pg_temp.refused_as('runtime role cannot read the operator table', 'ariesforge_app', 'SELECT 1 FROM "PlatformAdmin"');
SELECT pg_temp.refused_as('runtime role cannot read refresh tokens', 'ariesforge_app', 'SELECT 1 FROM "RefreshToken"');
SELECT pg_temp.refused_as('runtime role cannot read reset tokens', 'ariesforge_app', 'SELECT 1 FROM "PasswordResetToken"');
INSERT INTO "Warehouse"(id, "tenantId", "branchId", code, name, "updatedAt") VALUES ('rrtest-w', 'rrtest-A', 'rrtest-br', 'BAK-01', 'Bakery', now());
INSERT INTO "Product"(id, "tenantId", sku, name, "updatedAt") VALUES ('rrtest-p', 'rrtest-A', 'PRD-001', 'Cake', now());
INSERT INTO "StockMovement"(id, "tenantId", "warehouseId", "productId", "movementType", quantity, "occurredAt", "createdBy") VALUES ('rrtest-sm', 'rrtest-A', 'rrtest-w', 'rrtest-p', 'RECEIPT', 5, now(), 'u');
SELECT pg_temp.refused_as('runtime role cannot rewrite the stock ledger', 'ariesforge_app', $$SELECT set_config('app.tenant_id','rrtest-A', true); UPDATE "StockMovement" SET quantity = 1 WHERE id = 'rrtest-sm'$$);
SELECT pg_temp.refused_as('runtime role cannot delete from the stock ledger', 'ariesforge_app', $$SELECT set_config('app.tenant_id','rrtest-A', true); DELETE FROM "StockMovement" WHERE id = 'rrtest-sm'$$);

-- Operator console role.
SELECT pg_temp.expect('console role sees every company with no company set', pg_temp.count_as('ariesforge_platform', $$SELECT count(*) FROM "Tenant" WHERE id LIKE 'rrtest-%'$$) = 2);
SELECT pg_temp.expect('console role can read names and emails', pg_temp.count_as('ariesforge_platform', $$SELECT count(*) FROM (SELECT "email","firstName" FROM "User" WHERE id = 'rrtest-uA') q$$) = 1);
SELECT pg_temp.refused_as('console role cannot read password hashes', 'ariesforge_platform', 'SELECT "passwordHash" FROM "User"');
SELECT pg_temp.refused_as('console role cannot read customers', 'ariesforge_platform', 'SELECT 1 FROM "Customer"');
SELECT pg_temp.refused_as('console role cannot read stock', 'ariesforge_platform', 'SELECT 1 FROM "StockMovement"');
SELECT pg_temp.refused_as('console role cannot delete a company', 'ariesforge_platform', $$DELETE FROM "Tenant" WHERE id = 'rrtest-A'$$);
SET ROLE ariesforge_platform;
UPDATE "Tenant" SET status = 'SUSPENDED' WHERE id = 'rrtest-A';
UPDATE "RefreshToken" SET "revokedAt" = now() WHERE "tenantId" = 'rrtest-A';
UPDATE "TenantMembership" SET "isActive" = false WHERE id = 'rrtest-mA';
INSERT INTO "PlatformAuditLog"(id, "adminId", action) VALUES ('rrtest-log', 'rrtest-pa', 'TEST');
INSERT INTO "PlatformAiUsage"(id, "adminId", day, "updatedAt") VALUES ('rrtest-au', 'rrtest-pa', '2099-01-01', now());
SELECT pg_temp.expect('console role can suspend a company, sign people out, lock a person, write its audit trail and AI usage', true);
SELECT pg_temp.expect('console role reads company usage and legal acceptance', (SELECT count(*) >= 0 FROM "TenantAiUsage") AND (SELECT count(*) >= 0 FROM "LegalAcceptance"));
RESET ROLE;

-- Clean up as owner.
ALTER TABLE "StockMovement" DISABLE TRIGGER USER;
ALTER TABLE "PlatformAuditLog" DISABLE TRIGGER USER;
DELETE FROM "PlatformAuditLog" WHERE id = 'rrtest-log';
DELETE FROM "PlatformAiUsage" WHERE id = 'rrtest-au';
DELETE FROM "PlatformAdmin" WHERE id = 'rrtest-pa';
DELETE FROM "StockMovement" WHERE "tenantId" LIKE 'rrtest-%';
DELETE FROM "Product" WHERE "tenantId" LIKE 'rrtest-%';
DELETE FROM "Warehouse" WHERE "tenantId" LIKE 'rrtest-%';
DELETE FROM "Customer" WHERE "tenantId" LIKE 'rrtest-%';
DELETE FROM "RefreshToken" WHERE id = 'rrtest-rt';
DELETE FROM "PasswordResetToken" WHERE id = 'rrtest-pr';
DELETE FROM "TenantMembership" WHERE "tenantId" LIKE 'rrtest-%';
DELETE FROM "User" WHERE id = 'rrtest-uA';
DELETE FROM "Branch" WHERE "tenantId" LIKE 'rrtest-%';
DELETE FROM "TenantCountry" WHERE "tenantId" LIKE 'rrtest-%';
DELETE FROM "Tenant" WHERE id LIKE 'rrtest-%';
DELETE FROM "Country" WHERE code = 'ZR';
DELETE FROM "Currency" WHERE code = 'ZZR';
ALTER TABLE "StockMovement" ENABLE TRIGGER USER;
ALTER TABLE "PlatformAuditLog" ENABLE TRIGGER USER;
DO $$ BEGIN RAISE NOTICE 'real roles: all checks passed'; END $$;

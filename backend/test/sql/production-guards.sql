-- Real-database checks for migration 0016 (recipe rules and immutable production runs).
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f test/sql/production-guards.sql
-- Run as the database owner (the triggers must hold even for the owner). Test rows use ids starting "pgtest-" and are removed at the end.

CREATE OR REPLACE FUNCTION pg_temp.expect(label text, ok boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF NOT ok THEN RAISE EXCEPTION 'CHECK FAILED: %', label; END IF; RAISE NOTICE 'ok  %', label; END $$;
-- Runs a statement that must be refused by the database.
CREATE OR REPLACE FUNCTION pg_temp.refused(label text, stmt text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE stmt; EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'ok  % (%)', label, SQLERRM; RETURN; END;
  RAISE EXCEPTION 'CHECK FAILED: % was allowed', label;
END $$;

INSERT INTO "Currency"(code, name) VALUES ('ZZP', 'Production test') ON CONFLICT DO NOTHING;
INSERT INTO "Country"(code, name, "updatedAt") VALUES ('ZP', 'Production test land', now()) ON CONFLICT DO NOTHING;
INSERT INTO "Tenant"(id, name, slug, "baseCurrencyCode", "updatedAt") VALUES ('pgtest-A', 'A', 'pgtest-a', 'ZZP', now()), ('pgtest-B', 'B', 'pgtest-b', 'ZZP', now());
INSERT INTO "TenantCountry"("tenantId", "countryCode", "updatedAt") VALUES ('pgtest-A', 'ZP', now());
INSERT INTO "Branch"(id, "tenantId", "countryCode", name, code, "operatingCurrencyCode", "updatedAt") VALUES ('pgtest-br', 'pgtest-A', 'ZP', 'HQ', 'HQ', 'ZZP', now());
INSERT INTO "Warehouse"(id, "tenantId", "branchId", code, name, "updatedAt") VALUES ('pgtest-w', 'pgtest-A', 'pgtest-br', 'BAK-01', 'Bakery', now());
INSERT INTO "Product"(id, "tenantId", sku, name, kind, "updatedAt") VALUES
  ('pgtest-flour', 'pgtest-A', 'MAT-001', 'Flour', 'MATERIAL', now()),
  ('pgtest-cake', 'pgtest-A', 'PRD-001', 'Cake', 'PRODUCT', now()),
  ('pgtest-bflour', 'pgtest-B', 'MAT-001', 'Other flour', 'MATERIAL', now());
INSERT INTO "ProductVariant"(id, "tenantId", "productId", label, "updatedAt") VALUES ('pgtest-v8', 'pgtest-A', 'pgtest-cake', '8 inch', now());

-- Recipe rules
SELECT pg_temp.refused('a recipe that makes nothing', $$INSERT INTO "Recipe"(id,"tenantId",kind,"productId","batchQty","updatedAt") VALUES ('pgtest-r0','pgtest-A','PRODUCT','pgtest-cake',0,now())$$);
SELECT pg_temp.refused('a product recipe with no product', $$INSERT INTO "Recipe"(id,"tenantId",kind,"batchQty","updatedAt") VALUES ('pgtest-r0','pgtest-A','PRODUCT',1,now())$$);
SELECT pg_temp.refused('a sub-recipe with no name', $$INSERT INTO "Recipe"(id,"tenantId",kind,"batchQty","updatedAt") VALUES ('pgtest-r0','pgtest-A','SUB_RECIPE',1,now())$$);
SELECT pg_temp.refused('a size that belongs to another product', $$INSERT INTO "Product"(id,"tenantId",sku,name,"updatedAt") VALUES ('pgtest-bun','pgtest-A','PRD-002','Bun',now()); INSERT INTO "Recipe"(id,"tenantId",kind,"productId","variantId","batchQty","updatedAt") VALUES ('pgtest-r0','pgtest-A','PRODUCT','pgtest-bun','pgtest-v8',1,now())$$);
INSERT INTO "Recipe"(id,"tenantId",kind,"productId","batchQty","otherCost","updatedAt") VALUES ('pgtest-r1','pgtest-A','PRODUCT','pgtest-cake',2,3,now());
INSERT INTO "Recipe"(id,"tenantId",kind,name,unit,"batchQty","updatedAt") VALUES ('pgtest-sub','pgtest-A','SUB_RECIPE','Icing','kg',1,now());
SELECT pg_temp.expect('a valid product recipe and sub-recipe are accepted', (SELECT count(*) = 2 FROM "Recipe" WHERE id LIKE 'pgtest-%'));

-- Line rules
SELECT pg_temp.refused('a line with no quantity', $$INSERT INTO "RecipeLine"(id,"tenantId","recipeId","materialId",qty) VALUES ('pgtest-l','pgtest-A','pgtest-r1','pgtest-flour',0)$$);
SELECT pg_temp.refused('a line that is both a material and a sub-recipe', $$INSERT INTO "RecipeLine"(id,"tenantId","recipeId","materialId","componentId",qty) VALUES ('pgtest-l','pgtest-A','pgtest-r1','pgtest-flour','pgtest-sub',1)$$);
SELECT pg_temp.refused('a line that is neither', $$INSERT INTO "RecipeLine"(id,"tenantId","recipeId",qty) VALUES ('pgtest-l','pgtest-A','pgtest-r1',1)$$);
SELECT pg_temp.refused('a finished product used as an ingredient', $$INSERT INTO "RecipeLine"(id,"tenantId","recipeId","materialId",qty) VALUES ('pgtest-l','pgtest-A','pgtest-r1','pgtest-cake',1)$$);
SELECT pg_temp.refused('a product recipe used as a component', $$INSERT INTO "RecipeLine"(id,"tenantId","recipeId","componentId",qty) VALUES ('pgtest-l','pgtest-A','pgtest-sub','pgtest-r1',1)$$);
SELECT pg_temp.refused('a recipe using itself', $$INSERT INTO "RecipeLine"(id,"tenantId","recipeId","componentId",qty) VALUES ('pgtest-l','pgtest-A','pgtest-sub','pgtest-sub',1)$$);
SELECT pg_temp.refused('another company''s material', $$INSERT INTO "RecipeLine"(id,"tenantId","recipeId","materialId",qty) VALUES ('pgtest-l','pgtest-A','pgtest-r1','pgtest-bflour',1)$$);
INSERT INTO "RecipeLine"(id,"tenantId","recipeId","materialId",qty) VALUES ('pgtest-l1','pgtest-A','pgtest-r1','pgtest-flour',1);
INSERT INTO "RecipeLine"(id,"tenantId","recipeId","componentId",qty) VALUES ('pgtest-l2','pgtest-A','pgtest-r1','pgtest-sub',0.5);
SELECT pg_temp.expect('valid lines are accepted', (SELECT count(*) = 2 FROM "RecipeLine" WHERE id LIKE 'pgtest-%'));

-- Production runs are append-only
INSERT INTO "ProductionRun"(id,"tenantId",no,"warehouseId","productId","variantId","recipeId","qtyOut","materialCost","otherCost","totalCost","unitCost","producedAt","createdBy") VALUES ('pgtest-run','pgtest-A','PRD-00001','pgtest-w','pgtest-cake','pgtest-v8','pgtest-r1',4,31,6,37,9.25,now(),'pgtest-u');
INSERT INTO "ProductionRunLine"(id,"tenantId","runId","materialId","plannedQty","actualQty","unitCost") VALUES ('pgtest-rl','pgtest-A','pgtest-run','pgtest-flour',2,2,10);
SELECT pg_temp.refused('editing a production run', $$UPDATE "ProductionRun" SET "totalCost" = 1 WHERE id = 'pgtest-run'$$);
SELECT pg_temp.refused('editing a production run line', $$UPDATE "ProductionRunLine" SET "actualQty" = 1 WHERE id = 'pgtest-rl'$$);
SELECT pg_temp.refused('emptying the production runs', $$TRUNCATE "ProductionRun" CASCADE$$);
SELECT pg_temp.refused('a duplicate run number in one company', $$INSERT INTO "ProductionRun"(id,"tenantId",no,"warehouseId","productId","qtyOut","materialCost","otherCost","totalCost","unitCost","producedAt","createdBy") VALUES ('pgtest-run2','pgtest-A','PRD-00001','pgtest-w','pgtest-cake',1,0,0,0,0,now(),'u')$$);
SELECT pg_temp.refused('deleting a recipe that a run used', $$DELETE FROM "Recipe" WHERE id = 'pgtest-r1'$$);

-- Clean up (children first; deleting is still allowed so a company can be removed)
DELETE FROM "ProductionRunLine" WHERE id LIKE 'pgtest-%';
DELETE FROM "ProductionRun" WHERE id LIKE 'pgtest-%';
DELETE FROM "RecipeLine" WHERE id LIKE 'pgtest-%';
DELETE FROM "Recipe" WHERE id LIKE 'pgtest-%';
DELETE FROM "ProductVariant" WHERE id LIKE 'pgtest-%';
DELETE FROM "Product" WHERE id LIKE 'pgtest-%';
DELETE FROM "Warehouse" WHERE id LIKE 'pgtest-%';
DELETE FROM "Branch" WHERE id LIKE 'pgtest-%';
DELETE FROM "TenantCountry" WHERE "tenantId" LIKE 'pgtest-%';
DELETE FROM "Tenant" WHERE id LIKE 'pgtest-%';
DELETE FROM "Country" WHERE code = 'ZP';
DELETE FROM "Currency" WHERE code = 'ZZP';
DO $$ BEGIN RAISE NOTICE 'production guards: all checks passed'; END $$;

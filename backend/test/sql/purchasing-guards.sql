-- Real-database checks for migration 0018 (purchasing). Run as the database owner after the migration chain.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f test/sql/purchasing-guards.sql
-- Test rows use ids starting "pgtest-" and are removed at the end.
CREATE OR REPLACE FUNCTION pg_temp.expect(label text, ok boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF NOT ok THEN RAISE EXCEPTION 'CHECK FAILED: %', label; END IF; RAISE NOTICE 'ok  %', label; END $$;
CREATE OR REPLACE FUNCTION pg_temp.refused(label text, stmt text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE stmt; EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'ok  % (%)', label, SQLERRM; RETURN; END;
  RAISE EXCEPTION 'CHECK FAILED: % was allowed', label;
END $$;

INSERT INTO "Currency"(code, name) VALUES ('ZZP', 'Purchasing test') ON CONFLICT DO NOTHING;
INSERT INTO "Country"(code, name, "updatedAt") VALUES ('ZP', 'Purchasing test land', now()) ON CONFLICT DO NOTHING;
INSERT INTO "Tenant"(id, name, slug, "baseCurrencyCode", "updatedAt") VALUES ('pgtest-A', 'A', 'pgtest-a', 'ZZP', now());
INSERT INTO "TenantCountry"("tenantId", "countryCode", "updatedAt") VALUES ('pgtest-A', 'ZP', now());
INSERT INTO "Branch"(id, "tenantId", "countryCode", name, code, "operatingCurrencyCode", "updatedAt") VALUES ('pgtest-br', 'pgtest-A', 'ZP', 'HQ', 'HQ', 'ZZP', now());
INSERT INTO "Warehouse"(id, "tenantId", "branchId", code, name, "updatedAt") VALUES ('pgtest-w', 'pgtest-A', 'pgtest-br', 'WH-01', 'Store', now());
INSERT INTO "Product"(id, "tenantId", sku, name, "updatedAt") VALUES ('pgtest-p', 'pgtest-A', 'MAT-001', 'Flour', now()), ('pgtest-q', 'pgtest-A', 'MAT-002', 'Sugar', now());
INSERT INTO "Supplier"(id, "tenantId", code, name, "updatedAt") VALUES ('pgtest-s', 'pgtest-A', 'SUP-01', 'Mill', now());
SELECT pg_temp.refused('two suppliers with the same code', $$INSERT INTO "Supplier"(id,"tenantId",code,name,"updatedAt") VALUES ('pgtest-s2','pgtest-A','SUP-01','Other',now())$$);
INSERT INTO "Supplier"(id, "tenantId", name, "updatedAt") VALUES ('pgtest-s3', 'pgtest-A', 'Old A', now()), ('pgtest-s4', 'pgtest-A', 'Old B', now());
SELECT pg_temp.expect('suppliers from before step 4 (no code) can coexist', (SELECT count(*) = 2 FROM "Supplier" WHERE "tenantId" = 'pgtest-A' AND code IS NULL));

INSERT INTO "PurchaseOrder"(id,"tenantId","branchId","supplierId","orderNumber",status,"currencyCode","baseCurrencyCode","exchangeRateToBase","createdBy","updatedAt") VALUES ('pgtest-po','pgtest-A','pgtest-br','pgtest-s','PO-00001','APPROVED','ZZP','ZZP',1,'u',now());
SELECT pg_temp.refused('an order line of nothing', $$INSERT INTO "PurchaseOrderItem"(id,"tenantId","purchaseOrderId","productId","productName",quantity,"unitPrice","lineTotal") VALUES ('pgtest-i0','pgtest-A','pgtest-po','pgtest-p','Flour',0,1,0)$$);
INSERT INTO "PurchaseOrderItem"(id,"tenantId","purchaseOrderId","productId","productName",quantity,"unitPrice","lineTotal") VALUES ('pgtest-i1','pgtest-A','pgtest-po','pgtest-p','Flour',10,2,20), ('pgtest-i2','pgtest-A','pgtest-po','pgtest-q','Sugar',5,1,5);
SELECT pg_temp.refused('changing the price on an order line', $$UPDATE "PurchaseOrderItem" SET "unitPrice" = 9 WHERE id = 'pgtest-i1'$$);
SELECT pg_temp.refused('receiving more than ordered on the line itself', $$UPDATE "PurchaseOrderItem" SET "receivedQuantity" = 11 WHERE id = 'pgtest-i1'$$);

INSERT INTO "GoodsReceipt"(id,"tenantId",no,"purchaseOrderId","warehouseId","receivedAt","receivedBy") VALUES ('pgtest-g1','pgtest-A','GRN-00001','pgtest-po','pgtest-w',now(),'u');
INSERT INTO "GoodsReceiptLine"(id,"tenantId","receiptId","purchaseOrderItemId","productId",quantity,"unitCost") VALUES ('pgtest-gl1','pgtest-A','pgtest-g1','pgtest-i1','pgtest-p',6,2);
UPDATE "PurchaseOrderItem" SET "receivedQuantity" = 6 WHERE id = 'pgtest-i1';
SELECT pg_temp.refused('a receipt line for the wrong item', $$INSERT INTO "GoodsReceiptLine"(id,"tenantId","receiptId","purchaseOrderItemId","productId",quantity,"unitCost") VALUES ('pgtest-gl2','pgtest-A','pgtest-g1','pgtest-i1','pgtest-q',1,2)$$);
SELECT pg_temp.refused('receipts past the ordered quantity across deliveries', $$INSERT INTO "GoodsReceiptLine"(id,"tenantId","receiptId","purchaseOrderItemId","productId",quantity,"unitCost") VALUES ('pgtest-gl3','pgtest-A','pgtest-g1','pgtest-i1','pgtest-p',5,2)$$);
INSERT INTO "GoodsReceiptLine"(id,"tenantId","receiptId","purchaseOrderItemId","productId",quantity,"unitCost") VALUES ('pgtest-gl4','pgtest-A','pgtest-g1','pgtest-i1','pgtest-p',4,2);
SELECT pg_temp.expect('exactly the ordered quantity is allowed in total', (SELECT sum(quantity) = 10 FROM "GoodsReceiptLine" WHERE "purchaseOrderItemId" = 'pgtest-i1'));
SELECT pg_temp.refused('a receipt line of nothing', $$INSERT INTO "GoodsReceiptLine"(id,"tenantId","receiptId","purchaseOrderItemId","productId",quantity,"unitCost") VALUES ('pgtest-gl5','pgtest-A','pgtest-g1','pgtest-i2','pgtest-q',0,1)$$);
SELECT pg_temp.refused('editing a receipt', $$UPDATE "GoodsReceipt" SET notes = 'x' WHERE id = 'pgtest-g1'$$);
SELECT pg_temp.refused('editing a receipt line', $$UPDATE "GoodsReceiptLine" SET quantity = 1 WHERE id = 'pgtest-gl1'$$);
SELECT pg_temp.refused('emptying out the receipts', $$TRUNCATE "GoodsReceipt"$$);
INSERT INTO "PurchaseOrder"(id,"tenantId","branchId","supplierId","orderNumber",status,"currencyCode","baseCurrencyCode","exchangeRateToBase","createdBy","updatedAt") VALUES ('pgtest-po2','pgtest-A','pgtest-br','pgtest-s','PO-00002','DRAFT','ZZP','ZZP',1,'u',now());
UPDATE "PurchaseOrder" SET status = 'CANCELLED' WHERE id = 'pgtest-po2';
SELECT pg_temp.refused('reviving a cancelled order', $$UPDATE "PurchaseOrder" SET status = 'APPROVED' WHERE id = 'pgtest-po2'$$);

ALTER TABLE "GoodsReceiptLine" DISABLE TRIGGER USER; ALTER TABLE "GoodsReceipt" DISABLE TRIGGER USER;
DELETE FROM "GoodsReceiptLine" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "GoodsReceipt" WHERE "tenantId" = 'pgtest-A';
ALTER TABLE "GoodsReceiptLine" ENABLE TRIGGER USER; ALTER TABLE "GoodsReceipt" ENABLE TRIGGER USER;
DELETE FROM "PurchaseOrderItem" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "PurchaseOrder" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "Supplier" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "Product" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "Warehouse" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "Branch" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "TenantCountry" WHERE "tenantId" = 'pgtest-A';
DELETE FROM "Tenant" WHERE id = 'pgtest-A';
DELETE FROM "Country" WHERE code = 'ZP';
DELETE FROM "Currency" WHERE code = 'ZZP';

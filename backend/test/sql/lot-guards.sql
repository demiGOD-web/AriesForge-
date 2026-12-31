-- Real-database checks for migration 0017 (lots and transfers).
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f test/sql/lot-guards.sql
-- Run as the database owner (the triggers must hold even for the owner). Test rows use ids starting "lgtest-" and are removed at the end.

CREATE OR REPLACE FUNCTION pg_temp.expect(label text, ok boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF NOT ok THEN RAISE EXCEPTION 'CHECK FAILED: %', label; END IF; RAISE NOTICE 'ok  %', label; END $$;
CREATE OR REPLACE FUNCTION pg_temp.refused(label text, stmt text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE stmt; EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'ok  % (%)', label, SQLERRM; RETURN; END;
  RAISE EXCEPTION 'CHECK FAILED: % was allowed', label;
END $$;

INSERT INTO "Currency"(code, name) VALUES ('ZZL', 'Lot test') ON CONFLICT DO NOTHING;
INSERT INTO "Country"(code, name, "updatedAt") VALUES ('ZL', 'Lot test land', now()) ON CONFLICT DO NOTHING;
INSERT INTO "Tenant"(id, name, slug, "baseCurrencyCode", "updatedAt") VALUES ('lgtest-A', 'A', 'lgtest-a', 'ZZL', now());
INSERT INTO "TenantCountry"("tenantId", "countryCode", "updatedAt") VALUES ('lgtest-A', 'ZL', now());
INSERT INTO "Branch"(id, "tenantId", "countryCode", name, code, "operatingCurrencyCode", "updatedAt") VALUES ('lgtest-br', 'lgtest-A', 'ZL', 'HQ', 'HQ', 'ZZL', now());
INSERT INTO "Warehouse"(id, "tenantId", "branchId", code, name, "updatedAt") VALUES ('lgtest-w1', 'lgtest-A', 'lgtest-br', 'BAK-01', 'Bakery', now()), ('lgtest-w2', 'lgtest-A', 'lgtest-br', 'OUT-01', 'Outlet', now());
INSERT INTO "Product"(id, "tenantId", sku, name, kind, "tracksLots", "updatedAt") VALUES
  ('lgtest-flour', 'lgtest-A', 'MAT-001', 'Flour', 'MATERIAL', true, now()),
  ('lgtest-sugar', 'lgtest-A', 'MAT-002', 'Sugar', 'MATERIAL', false, now());

-- Lots
SELECT pg_temp.refused('a lot for an item that does not track lots', $$INSERT INTO "StockLot"(id,"tenantId",no,"productId","warehouseId",source,"receivedAt","updatedAt") VALUES ('lgtest-bad','lgtest-A','LOT-X','lgtest-sugar','lgtest-w1','RECEIPT',now(),now())$$);
INSERT INTO "StockLot"(id,"tenantId",no,"productId","warehouseId",source,"receivedAt","expiryAt","updatedAt") VALUES ('lgtest-lot1','lgtest-A','LOT-00001','lgtest-flour','lgtest-w1','RECEIPT',now(),now() + interval '30 days',now());
SELECT pg_temp.refused('a second lot with the same number', $$INSERT INTO "StockLot"(id,"tenantId",no,"productId","warehouseId",source,"receivedAt","updatedAt") VALUES ('lgtest-dup','lgtest-A','LOT-00001','lgtest-flour','lgtest-w1','RECEIPT',now(),now())$$);
SELECT pg_temp.refused('a lot split from a lot of another item', $$INSERT INTO "Product"(id,"tenantId",sku,name,kind,"tracksLots","updatedAt") VALUES ('lgtest-yeast','lgtest-A','MAT-003','Yeast','MATERIAL',true,now()); INSERT INTO "StockLot"(id,"tenantId",no,"productId","warehouseId",source,"receivedAt","parentId","updatedAt") VALUES ('lgtest-c','lgtest-A','LOT-00009','lgtest-yeast','lgtest-w2','TRANSFER',now(),'lgtest-lot1',now())$$);

-- Movements
INSERT INTO "StockMovement"(id,"tenantId","warehouseId","productId","lotId","movementType",quantity,"occurredAt","createdBy") VALUES ('lgtest-m1','lgtest-A','lgtest-w1','lgtest-flour','lgtest-lot1','RECEIPT',10,now(),'u');
SELECT pg_temp.refused('stock of a lot-tracked item without a lot', $$INSERT INTO "StockMovement"(id,"tenantId","warehouseId","productId","movementType",quantity,"occurredAt","createdBy") VALUES ('lgtest-m2','lgtest-A','lgtest-w1','lgtest-flour','RECEIPT',1,now(),'u')$$);
SELECT pg_temp.refused('a lot on an item that does not track lots', $$INSERT INTO "StockMovement"(id,"tenantId","warehouseId","productId","lotId","movementType",quantity,"occurredAt","createdBy") VALUES ('lgtest-m3','lgtest-A','lgtest-w1','lgtest-sugar','lgtest-lot1','RECEIPT',1,now(),'u')$$);
SELECT pg_temp.refused('a movement in a different place than its lot', $$INSERT INTO "StockMovement"(id,"tenantId","warehouseId","productId","lotId","movementType",quantity,"occurredAt","createdBy") VALUES ('lgtest-m4','lgtest-A','lgtest-w2','lgtest-flour','lgtest-lot1','RECEIPT',1,now(),'u')$$);
INSERT INTO "StockMovement"(id,"tenantId","warehouseId","productId","movementType",quantity,"occurredAt","createdBy") VALUES ('lgtest-m5','lgtest-A','lgtest-w1','lgtest-sugar','RECEIPT',1,now(),'u');
SELECT pg_temp.expect('an item without lots still moves without one', (SELECT count(*) = 1 FROM "StockMovement" WHERE id = 'lgtest-m5'));

-- Lot changes
UPDATE "StockLot" SET quality = 'HOLD', "qualityNote" = 'check' WHERE id = 'lgtest-lot1';
SELECT pg_temp.expect('quality can be changed', (SELECT quality = 'HOLD' FROM "StockLot" WHERE id = 'lgtest-lot1'));
SELECT pg_temp.refused('changing the expiry date of a lot', $$UPDATE "StockLot" SET "expiryAt" = now() + interval '90 days' WHERE id = 'lgtest-lot1'$$);
SELECT pg_temp.refused('moving a lot to another place', $$UPDATE "StockLot" SET "warehouseId" = 'lgtest-w2' WHERE id = 'lgtest-lot1'$$);
UPDATE "StockLot" SET quality = 'REJECTED' WHERE id = 'lgtest-lot1';
SELECT pg_temp.refused('releasing a rejected lot', $$UPDATE "StockLot" SET quality = 'RELEASED' WHERE id = 'lgtest-lot1'$$);
SELECT pg_temp.refused('emptying out the lots', $$TRUNCATE "StockLot"$$);

-- Transfers
SELECT pg_temp.refused('a transfer to the same place', $$INSERT INTO "StockTransfer"(id,"tenantId",no,"fromWarehouseId","toWarehouseId","sentBy","sentAt","updatedAt") VALUES ('lgtest-t0','lgtest-A','STX-0','lgtest-w1','lgtest-w1','u',now(),now())$$);
SELECT pg_temp.refused('a transfer that starts as received', $$INSERT INTO "StockTransfer"(id,"tenantId",no,"fromWarehouseId","toWarehouseId",status,"sentBy","sentAt","updatedAt") VALUES ('lgtest-t0','lgtest-A','STX-0','lgtest-w1','lgtest-w2','RECEIVED','u',now(),now())$$);
INSERT INTO "StockTransfer"(id,"tenantId",no,"fromWarehouseId","toWarehouseId","sentBy","sentAt","updatedAt") VALUES ('lgtest-t1','lgtest-A','STX-00001','lgtest-w1','lgtest-w2','u',now(),now());
INSERT INTO "StockTransferLine"(id,"tenantId","transferId","productId","qtySent") VALUES ('lgtest-tl1','lgtest-A','lgtest-t1','lgtest-sugar',5);
SELECT pg_temp.refused('a line with nothing sent', $$INSERT INTO "StockTransferLine"(id,"tenantId","transferId","productId","qtySent") VALUES ('lgtest-tl0','lgtest-A','lgtest-t1','lgtest-sugar',0)$$);
SELECT pg_temp.refused('more received than sent', $$UPDATE "StockTransferLine" SET "qtyReceived" = 6 WHERE id = 'lgtest-tl1'$$);
SELECT pg_temp.refused('changing the quantity sent', $$UPDATE "StockTransferLine" SET "qtySent" = 9 WHERE id = 'lgtest-tl1'$$);
UPDATE "StockTransferLine" SET "qtyReceived" = 3 WHERE id = 'lgtest-tl1';
SELECT pg_temp.refused('changing the received quantity twice', $$UPDATE "StockTransferLine" SET "qtyReceived" = 4 WHERE id = 'lgtest-tl1'$$);
SELECT pg_temp.refused('resolving before it is received', $$UPDATE "StockTransfer" SET discrepancy = 'RESOLVED', resolution = 'WRITTEN_OFF', "resolvedBy" = 'u', "resolutionNote" = 'x' WHERE id = 'lgtest-t1'$$);
SELECT pg_temp.refused('changing where a transfer goes', $$UPDATE "StockTransfer" SET "toWarehouseId" = 'lgtest-w1' WHERE id = 'lgtest-t1'$$);
UPDATE "StockTransfer" SET status = 'RECEIVED', "receivedBy" = 'u', "receivedAt" = now(), discrepancy = 'OPEN', "discrepancyNote" = 'short' WHERE id = 'lgtest-t1';
SELECT pg_temp.refused('cancelling a received transfer', $$UPDATE "StockTransfer" SET status = 'CANCELLED' WHERE id = 'lgtest-t1'$$);
SELECT pg_temp.refused('resolving without a note', $$UPDATE "StockTransfer" SET discrepancy = 'RESOLVED', resolution = 'WRITTEN_OFF', "resolvedBy" = 'u' WHERE id = 'lgtest-t1'$$);
UPDATE "StockTransfer" SET discrepancy = 'RESOLVED', resolution = 'WRITTEN_OFF', "resolvedBy" = 'u', "resolvedAt" = now(), "resolutionNote" = 'lost' WHERE id = 'lgtest-t1';
SELECT pg_temp.refused('reopening a resolved discrepancy', $$UPDATE "StockTransfer" SET discrepancy = 'OPEN' WHERE id = 'lgtest-t1'$$);
SELECT pg_temp.refused('emptying out the transfers', $$TRUNCATE "StockTransfer"$$);

-- Lot allocations
INSERT INTO "StockLot"(id,"tenantId",no,"productId","warehouseId",source,"receivedAt","expiryAt","updatedAt") VALUES ('lgtest-lot2','lgtest-A','LOT-00002','lgtest-flour','lgtest-w1','RECEIPT',now(),now() + interval '10 days',now());
INSERT INTO "StockTransfer"(id,"tenantId",no,"fromWarehouseId","toWarehouseId","sentBy","sentAt","updatedAt") VALUES ('lgtest-t2','lgtest-A','STX-00002','lgtest-w1','lgtest-w2','u',now(),now());
INSERT INTO "StockTransferLine"(id,"tenantId","transferId","productId","qtySent") VALUES ('lgtest-tl2','lgtest-A','lgtest-t2','lgtest-flour',4);
INSERT INTO "StockTransferLot"(id,"tenantId","lineId","lotId",qty) VALUES ('lgtest-tp1','lgtest-A','lgtest-tl2','lgtest-lot2',4);
SELECT pg_temp.refused('an allocation of nothing', $$INSERT INTO "StockTransferLot"(id,"tenantId","lineId","lotId",qty) VALUES ('lgtest-tp0','lgtest-A','lgtest-tl2','lgtest-lot2',0)$$);
SELECT pg_temp.refused('changing what an allocation took', $$UPDATE "StockTransferLot" SET qty = 5 WHERE id = 'lgtest-tp1'$$);
UPDATE "StockTransferLot" SET "qtyReceived" = 4 WHERE id = 'lgtest-tp1';
SELECT pg_temp.refused('changing a received allocation', $$UPDATE "StockTransferLot" SET "qtyReceived" = 2 WHERE id = 'lgtest-tp1'$$);

-- Clean up (deleting stays possible so removing a company works)
ALTER TABLE "StockMovement" DISABLE TRIGGER USER;
DELETE FROM "StockMovement" WHERE "tenantId" = 'lgtest-A';
ALTER TABLE "StockMovement" ENABLE TRIGGER USER;
DELETE FROM "StockTransferLot" WHERE "tenantId" = 'lgtest-A';
DELETE FROM "StockTransferLine" WHERE "tenantId" = 'lgtest-A';
DELETE FROM "StockTransfer" WHERE "tenantId" = 'lgtest-A';
DELETE FROM "StockLot" WHERE "tenantId" = 'lgtest-A';
DELETE FROM "Product" WHERE "tenantId" = 'lgtest-A';
DELETE FROM "Warehouse" WHERE "tenantId" = 'lgtest-A';
DELETE FROM "Branch" WHERE "tenantId" = 'lgtest-A';
DELETE FROM "TenantCountry" WHERE "tenantId" = 'lgtest-A';
DELETE FROM "Tenant" WHERE id = 'lgtest-A';
DELETE FROM "Country" WHERE code = 'ZL';
DELETE FROM "Currency" WHERE code = 'ZZL';

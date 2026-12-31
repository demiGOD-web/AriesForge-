-- Step 3 guards: lots and transfers. Triggers only; the tables themselves are in 0000_baseline.
-- Prisma ignores triggers when it compares the schema with the migrations, so these do not show up as drift.

-- A movement that carries a lot must match the lot's item, size and place. An item that tracks lots can only move through a lot.
CREATE OR REPLACE FUNCTION validate_movement_lot()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  tracks boolean;
  l record;
BEGIN
  SELECT p."tracksLots" INTO tracks FROM "Product" p WHERE p."id" = NEW."productId" AND p."tenantId" = NEW."tenantId";
  IF NEW."lotId" IS NULL THEN
    IF tracks THEN RAISE EXCEPTION 'This item tracks lots: stock must move through a lot' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF NOT COALESCE(tracks, false) THEN RAISE EXCEPTION 'This item does not track lots' USING ERRCODE = '23514'; END IF;
  SELECT s."productId", s."variantId", s."warehouseId" INTO l FROM "StockLot" s WHERE s."id" = NEW."lotId" AND s."tenantId" = NEW."tenantId";
  IF NOT FOUND OR l."productId" <> NEW."productId" OR l."variantId" IS DISTINCT FROM NEW."variantId" OR l."warehouseId" <> NEW."warehouseId" THEN
    RAISE EXCEPTION 'The lot is not this item and size at this place' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS stock_movement_lot_validate ON "StockMovement";
CREATE TRIGGER stock_movement_lot_validate BEFORE INSERT ON "StockMovement"
  FOR EACH ROW EXECUTE FUNCTION validate_movement_lot();

-- A lot keeps its identity for good. Only its quality status and note can change (its quantity is never stored).
CREATE OR REPLACE FUNCTION guard_stock_lot()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN RAISE EXCEPTION 'Lots cannot be emptied out' USING ERRCODE = '23514'; END IF;
  IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."no" <> OLD."no" OR NEW."productId" <> OLD."productId"
     OR NEW."variantId" IS DISTINCT FROM OLD."variantId" OR NEW."warehouseId" <> OLD."warehouseId" OR NEW."source" <> OLD."source"
     OR NEW."sourceRef" IS DISTINCT FROM OLD."sourceRef" OR NEW."supplierRef" IS DISTINCT FROM OLD."supplierRef"
     OR NEW."supplierLot" IS DISTINCT FROM OLD."supplierLot" OR NEW."receivedAt" <> OLD."receivedAt"
     OR NEW."expiryAt" IS DISTINCT FROM OLD."expiryAt" OR NEW."parentId" IS DISTINCT FROM OLD."parentId" THEN
    RAISE EXCEPTION 'Only the quality status of a lot can change' USING ERRCODE = '23514';
  END IF;
  IF OLD."quality" = 'REJECTED' AND NEW."quality" <> 'REJECTED' THEN
    RAISE EXCEPTION 'A rejected lot cannot be changed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION validate_stock_lot()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."parentId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "StockLot" s WHERE s."id" = NEW."parentId" AND s."tenantId" = NEW."tenantId" AND s."productId" = NEW."productId" AND s."variantId" IS NOT DISTINCT FROM NEW."variantId") THEN
    RAISE EXCEPTION 'A lot can only be split from a lot of the same item and size' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM "Product" p WHERE p."id" = NEW."productId" AND p."tenantId" = NEW."tenantId" AND p."tracksLots") THEN
    RAISE EXCEPTION 'This item does not track lots' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS stock_lot_validate ON "StockLot";
CREATE TRIGGER stock_lot_validate BEFORE INSERT ON "StockLot" FOR EACH ROW EXECUTE FUNCTION validate_stock_lot();
DROP TRIGGER IF EXISTS stock_lot_guard ON "StockLot";
CREATE TRIGGER stock_lot_guard BEFORE UPDATE ON "StockLot" FOR EACH ROW EXECUTE FUNCTION guard_stock_lot();
DROP TRIGGER IF EXISTS stock_lot_no_truncate ON "StockLot";
CREATE TRIGGER stock_lot_no_truncate BEFORE TRUNCATE ON "StockLot" FOR EACH STATEMENT EXECUTE FUNCTION guard_stock_lot();

-- A transfer goes between two different places, starts in transit, and only moves forward:
-- in transit to received or cancelled, and an open discrepancy to resolved. Who, what and where never change.
CREATE OR REPLACE FUNCTION guard_stock_transfer()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."fromWarehouseId" = NEW."toWarehouseId" THEN RAISE EXCEPTION 'A transfer needs two different places' USING ERRCODE = '23514'; END IF;
    IF NEW."status" <> 'IN_TRANSIT' OR NEW."discrepancy" <> 'NONE' THEN RAISE EXCEPTION 'A transfer starts in transit' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'TRUNCATE' THEN RAISE EXCEPTION 'Transfers cannot be emptied out' USING ERRCODE = '23514'; END IF;
  IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."no" <> OLD."no" OR NEW."fromWarehouseId" <> OLD."fromWarehouseId"
     OR NEW."toWarehouseId" <> OLD."toWarehouseId" OR NEW."sentBy" <> OLD."sentBy" OR NEW."sentAt" <> OLD."sentAt" THEN
    RAISE EXCEPTION 'A transfer''s places, number and sender cannot change' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" <> 'IN_TRANSIT' AND (NEW."status" <> OLD."status" OR NEW."receivedBy" IS DISTINCT FROM OLD."receivedBy" OR NEW."receivedAt" IS DISTINCT FROM OLD."receivedAt"
     OR NEW."cancelledBy" IS DISTINCT FROM OLD."cancelledBy" OR NEW."cancelledAt" IS DISTINCT FROM OLD."cancelledAt") THEN
    RAISE EXCEPTION 'A finished transfer cannot be changed' USING ERRCODE = '23514';
  END IF;
  IF OLD."status" = 'IN_TRANSIT' AND NEW."status" NOT IN ('IN_TRANSIT', 'RECEIVED', 'CANCELLED') THEN RAISE EXCEPTION 'Invalid transfer status' USING ERRCODE = '23514'; END IF;
  IF OLD."status" = 'IN_TRANSIT' AND NEW."discrepancy" = 'RESOLVED' THEN RAISE EXCEPTION 'Nothing to resolve yet' USING ERRCODE = '23514'; END IF;
  IF NEW."discrepancy" = 'OPEN' AND NEW."status" <> 'RECEIVED' THEN RAISE EXCEPTION 'Only a received transfer can have a discrepancy' USING ERRCODE = '23514'; END IF;
  IF OLD."discrepancy" <> 'OPEN' AND NEW."discrepancy" <> OLD."discrepancy" AND NOT (OLD."discrepancy" = 'NONE' AND NEW."discrepancy" = 'OPEN' AND OLD."status" = 'IN_TRANSIT') THEN
    RAISE EXCEPTION 'A closed discrepancy cannot be reopened' USING ERRCODE = '23514';
  END IF;
  IF OLD."discrepancy" = 'OPEN' AND NEW."discrepancy" NOT IN ('OPEN', 'RESOLVED') THEN RAISE EXCEPTION 'An open discrepancy is resolved, not removed' USING ERRCODE = '23514'; END IF;
  IF NEW."discrepancy" = 'RESOLVED' AND (NEW."resolution" IS NULL OR NEW."resolvedBy" IS NULL OR NEW."resolutionNote" IS NULL) THEN
    RAISE EXCEPTION 'A resolved discrepancy needs a resolution, a person and a note' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS stock_transfer_guard ON "StockTransfer";
CREATE TRIGGER stock_transfer_guard BEFORE INSERT OR UPDATE ON "StockTransfer" FOR EACH ROW EXECUTE FUNCTION guard_stock_transfer();
DROP TRIGGER IF EXISTS stock_transfer_no_truncate ON "StockTransfer";
CREATE TRIGGER stock_transfer_no_truncate BEFORE TRUNCATE ON "StockTransfer" FOR EACH STATEMENT EXECUTE FUNCTION guard_stock_transfer();

-- Lines: positive quantity sent; the received quantity is set once and never above what was sent.
CREATE OR REPLACE FUNCTION guard_stock_transfer_line()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN RAISE EXCEPTION 'Transfer lines cannot be emptied out' USING ERRCODE = '23514'; END IF;
  IF NEW."qtySent" <= 0 THEN RAISE EXCEPTION 'A transfer line needs a quantity above zero' USING ERRCODE = '23514'; END IF;
  IF NEW."qtyReceived" IS NOT NULL AND (NEW."qtyReceived" < 0 OR NEW."qtyReceived" > NEW."qtySent") THEN
    RAISE EXCEPTION 'Received quantity must be between zero and the quantity sent' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW."qtySent" <> OLD."qtySent" OR NEW."productId" <> OLD."productId" OR NEW."variantId" IS DISTINCT FROM OLD."variantId" OR NEW."transferId" <> OLD."transferId" THEN
      RAISE EXCEPTION 'A sent transfer line cannot be changed' USING ERRCODE = '23514';
    END IF;
    IF OLD."qtyReceived" IS NOT NULL AND NEW."qtyReceived" IS DISTINCT FROM OLD."qtyReceived" THEN
      RAISE EXCEPTION 'The received quantity is set once' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS stock_transfer_line_guard ON "StockTransferLine";
CREATE TRIGGER stock_transfer_line_guard BEFORE INSERT OR UPDATE ON "StockTransferLine" FOR EACH ROW EXECUTE FUNCTION guard_stock_transfer_line();
DROP TRIGGER IF EXISTS stock_transfer_line_no_truncate ON "StockTransferLine";
CREATE TRIGGER stock_transfer_line_no_truncate BEFORE TRUNCATE ON "StockTransferLine" FOR EACH STATEMENT EXECUTE FUNCTION guard_stock_transfer_line();

-- Lot allocations: what was taken from which lot never changes; the receiving side is filled in once.
CREATE OR REPLACE FUNCTION guard_stock_transfer_lot()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'TRUNCATE' THEN RAISE EXCEPTION 'Transfer lots cannot be emptied out' USING ERRCODE = '23514'; END IF;
  IF NEW."qty" <= 0 THEN RAISE EXCEPTION 'A transfer lot needs a quantity above zero' USING ERRCODE = '23514'; END IF;
  IF NEW."qtyReceived" IS NOT NULL AND (NEW."qtyReceived" < 0 OR NEW."qtyReceived" > NEW."qty") THEN
    RAISE EXCEPTION 'Received quantity must be between zero and the quantity sent' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW."qty" <> OLD."qty" OR NEW."lotId" <> OLD."lotId" OR NEW."lineId" <> OLD."lineId" THEN
      RAISE EXCEPTION 'A sent transfer lot cannot be changed' USING ERRCODE = '23514';
    END IF;
    IF OLD."qtyReceived" IS NOT NULL AND (NEW."qtyReceived" IS DISTINCT FROM OLD."qtyReceived" OR NEW."receivedLotId" IS DISTINCT FROM OLD."receivedLotId") THEN
      RAISE EXCEPTION 'The received side is set once' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS stock_transfer_lot_guard ON "StockTransferLot";
CREATE TRIGGER stock_transfer_lot_guard BEFORE INSERT OR UPDATE ON "StockTransferLot" FOR EACH ROW EXECUTE FUNCTION guard_stock_transfer_lot();
DROP TRIGGER IF EXISTS stock_transfer_lot_no_truncate ON "StockTransferLot";
CREATE TRIGGER stock_transfer_lot_no_truncate BEFORE TRUNCATE ON "StockTransferLot" FOR EACH STATEMENT EXECUTE FUNCTION guard_stock_transfer_lot();

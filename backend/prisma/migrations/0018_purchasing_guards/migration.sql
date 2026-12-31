-- Step 4 guards: goods receipts and purchase order lines. Triggers only; the tables are in 0000_baseline.

-- A purchase order line keeps its item, size, quantity and price for good. Only the received quantity moves, only upward, never past the ordered quantity.
CREATE OR REPLACE FUNCTION guard_purchase_order_item()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."quantity" <= 0 THEN RAISE EXCEPTION 'A purchase order line needs a quantity above zero' USING ERRCODE = '23514'; END IF;
  IF NEW."receivedQuantity" < 0 OR NEW."receivedQuantity" > NEW."quantity" THEN
    RAISE EXCEPTION 'Received quantity must be between zero and the quantity ordered' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW."quantity" <> OLD."quantity" OR NEW."unitPrice" <> OLD."unitPrice" OR NEW."lineTotal" <> OLD."lineTotal"
       OR NEW."productId" IS DISTINCT FROM OLD."productId" OR NEW."variantId" IS DISTINCT FROM OLD."variantId"
       OR NEW."purchaseOrderId" <> OLD."purchaseOrderId" THEN
      RAISE EXCEPTION 'A purchase order line cannot be changed' USING ERRCODE = '23514';
    END IF;
    IF NEW."receivedQuantity" < OLD."receivedQuantity" THEN
      RAISE EXCEPTION 'Received quantity cannot go down' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS purchase_order_item_guard ON "PurchaseOrderItem";
CREATE TRIGGER purchase_order_item_guard BEFORE INSERT OR UPDATE ON "PurchaseOrderItem" FOR EACH ROW EXECUTE FUNCTION guard_purchase_order_item();

-- A finished or cancelled order stays that way.
CREATE OR REPLACE FUNCTION guard_purchase_order_status()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."status" IN ('RECEIVED', 'CANCELLED') AND NEW."status" <> OLD."status" THEN
    RAISE EXCEPTION 'A % purchase order cannot change status', lower(OLD."status"::text) USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS purchase_order_status_guard ON "PurchaseOrder";
CREATE TRIGGER purchase_order_status_guard BEFORE UPDATE ON "PurchaseOrder" FOR EACH ROW EXECUTE FUNCTION guard_purchase_order_status();

-- Receipt lines: positive quantity, the line belongs to the receipt's own order, item and size match the order line,
-- and what has been received in total on a line can never pass what was ordered.
CREATE OR REPLACE FUNCTION validate_goods_receipt_line()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  item record;
  r record;
  already numeric;
BEGIN
  IF NEW."quantity" <= 0 THEN RAISE EXCEPTION 'A receipt line needs a quantity above zero' USING ERRCODE = '23514'; END IF;
  SELECT g."purchaseOrderId" INTO r FROM "GoodsReceipt" g WHERE g."id" = NEW."receiptId" AND g."tenantId" = NEW."tenantId";
  SELECT i."purchaseOrderId", i."productId", i."variantId", i."quantity" INTO item FROM "PurchaseOrderItem" i WHERE i."id" = NEW."purchaseOrderItemId" AND i."tenantId" = NEW."tenantId";
  IF r IS NULL OR item IS NULL OR item."purchaseOrderId" <> r."purchaseOrderId" THEN
    RAISE EXCEPTION 'The line is not on this receipt''s purchase order' USING ERRCODE = '23514';
  END IF;
  IF item."productId" IS DISTINCT FROM NEW."productId" OR item."variantId" IS DISTINCT FROM NEW."variantId" THEN
    RAISE EXCEPTION 'The receipt line does not match the item and size ordered' USING ERRCODE = '23514';
  END IF;
  SELECT COALESCE(SUM(l."quantity"), 0) INTO already FROM "GoodsReceiptLine" l WHERE l."purchaseOrderItemId" = NEW."purchaseOrderItemId" AND l."tenantId" = NEW."tenantId";
  IF already + NEW."quantity" > item."quantity" THEN
    RAISE EXCEPTION 'More received than was ordered' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS goods_receipt_line_validate ON "GoodsReceiptLine";
CREATE TRIGGER goods_receipt_line_validate BEFORE INSERT ON "GoodsReceiptLine" FOR EACH ROW EXECUTE FUNCTION validate_goods_receipt_line();

-- Receipts are records of what happened: never edited or emptied out.
CREATE OR REPLACE FUNCTION prevent_goods_receipt_change()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Goods receipts cannot be changed; record a correction instead' USING ERRCODE = '23514';
END;
$$;
DROP TRIGGER IF EXISTS goods_receipt_no_update ON "GoodsReceipt";
CREATE TRIGGER goods_receipt_no_update BEFORE UPDATE ON "GoodsReceipt" FOR EACH ROW EXECUTE FUNCTION prevent_goods_receipt_change();
DROP TRIGGER IF EXISTS goods_receipt_no_truncate ON "GoodsReceipt";
CREATE TRIGGER goods_receipt_no_truncate BEFORE TRUNCATE ON "GoodsReceipt" FOR EACH STATEMENT EXECUTE FUNCTION prevent_goods_receipt_change();
DROP TRIGGER IF EXISTS goods_receipt_line_no_update ON "GoodsReceiptLine";
CREATE TRIGGER goods_receipt_line_no_update BEFORE UPDATE ON "GoodsReceiptLine" FOR EACH ROW EXECUTE FUNCTION prevent_goods_receipt_change();
DROP TRIGGER IF EXISTS goods_receipt_line_no_truncate ON "GoodsReceiptLine";
CREATE TRIGGER goods_receipt_line_no_truncate BEFORE TRUNCATE ON "GoodsReceiptLine" FOR EACH STATEMENT EXECUTE FUNCTION prevent_goods_receipt_change();

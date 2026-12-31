-- 0026: fleet and logistics (vehicles, routes, deliveries with proof of receipt, fuel logs). Triggers and functions only; tables and enums are in the baseline.

CREATE OR REPLACE FUNCTION fleet_no_delete()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND NOT EXISTS (SELECT 1 FROM "Tenant" t WHERE t."id" = OLD."tenantId") THEN RETURN OLD; END IF;
  RAISE EXCEPTION 'Fleet records are never deleted; make a vehicle or route inactive instead' USING ERRCODE = '23514';
END;
$$;

-- Vehicles: a name and plate (plates are stored upper case without spaces), a real capacity, and no retiring a vehicle that is out on a delivery.
CREATE OR REPLACE FUNCTION guard_vehicle()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF length(btrim(NEW."name")) = 0 THEN RAISE EXCEPTION 'A vehicle needs a name' USING ERRCODE = '23514'; END IF;
  IF length(NEW."plate") = 0 OR NEW."plate" <> upper(regexp_replace(NEW."plate", '\s', '', 'g')) THEN RAISE EXCEPTION 'The plate number is stored upper case without spaces' USING ERRCODE = '23514'; END IF;
  IF NEW."capacity" IS NOT NULL AND NEW."capacity" <= 0 THEN RAISE EXCEPTION 'Capacity must be more than zero' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'UPDATE' THEN
    IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."code" <> OLD."code" OR NEW."createdBy" <> OLD."createdBy" THEN RAISE EXCEPTION 'A vehicle cannot be rewritten' USING ERRCODE = '23514'; END IF;
    IF OLD."isActive" AND NOT NEW."isActive" AND EXISTS (SELECT 1 FROM "Delivery" d WHERE d."tenantId" = NEW."tenantId" AND d."vehicleId" = NEW."id" AND d."status"::text = 'OUT') THEN
      RAISE EXCEPTION 'The vehicle is out on a delivery' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS vehicle_guard ON "Vehicle";
CREATE TRIGGER vehicle_guard BEFORE INSERT OR UPDATE ON "Vehicle" FOR EACH ROW EXECUTE FUNCTION guard_vehicle();
DROP TRIGGER IF EXISTS vehicle_no_delete ON "Vehicle";
CREATE TRIGGER vehicle_no_delete BEFORE DELETE ON "Vehicle" FOR EACH ROW EXECUTE FUNCTION fleet_no_delete();

-- Routes: a stop is never the place the route leaves from.
CREATE OR REPLACE FUNCTION guard_route()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF length(btrim(NEW."name")) = 0 THEN RAISE EXCEPTION 'A route needs a name' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'UPDATE' AND (NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."code" <> OLD."code" OR NEW."fromWarehouseId" <> OLD."fromWarehouseId" OR NEW."createdBy" <> OLD."createdBy") THEN
    RAISE EXCEPTION 'A route cannot be rewritten' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS route_guard ON "Route";
CREATE TRIGGER route_guard BEFORE INSERT OR UPDATE ON "Route" FOR EACH ROW EXECUTE FUNCTION guard_route();
DROP TRIGGER IF EXISTS route_no_delete ON "Route";
CREATE TRIGGER route_no_delete BEFORE DELETE ON "Route" FOR EACH ROW EXECUTE FUNCTION fleet_no_delete();

CREATE OR REPLACE FUNCTION guard_route_stop()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."position" < 1 THEN RAISE EXCEPTION 'Stops are numbered from 1' USING ERRCODE = '23514'; END IF;
  IF EXISTS (SELECT 1 FROM "Route" r WHERE r."tenantId" = NEW."tenantId" AND r."id" = NEW."routeId" AND r."fromWarehouseId" = NEW."warehouseId") THEN
    RAISE EXCEPTION 'A route cannot stop where it starts' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS route_stop_guard ON "RouteStop";
CREATE TRIGGER route_stop_guard BEFORE INSERT OR UPDATE ON "RouteStop" FOR EACH ROW EXECUTE FUNCTION guard_route_stop();

-- Deliveries: planned -> ready -> out -> completed, or cancelled before anything was delivered.
-- Going out needs a vehicle and a driver, a vehicle whose licence and insurance have not expired, and neither of them already out on another delivery.
CREATE OR REPLACE FUNCTION guard_delivery()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v "Vehicle"%ROWTYPE; stops int; pending int; decided int;
BEGIN
  IF NEW."vehicleId" IS NOT NULL AND (TG_OP = 'INSERT' OR NEW."vehicleId" IS DISTINCT FROM OLD."vehicleId") THEN
    SELECT * INTO v FROM "Vehicle" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."vehicleId";
    IF NOT v."isActive" THEN RAISE EXCEPTION 'That vehicle is not in use' USING ERRCODE = '23514'; END IF;
  END IF;
  IF NEW."driverId" IS NOT NULL AND (TG_OP = 'INSERT' OR NEW."driverId" IS DISTINCT FROM OLD."driverId") THEN
    IF NOT EXISTS (SELECT 1 FROM "Employee" e WHERE e."tenantId" = NEW."tenantId" AND e."id" = NEW."driverId" AND e."status"::text = 'ACTIVE') THEN RAISE EXCEPTION 'The driver must be an active employee' USING ERRCODE = '23514'; END IF;
  END IF;
  IF NEW."status"::text <> 'CANCELLED' AND (NEW."cancelledAt" IS NOT NULL OR NEW."cancelledBy" IS NOT NULL OR NEW."cancelReason" IS NOT NULL) THEN RAISE EXCEPTION 'Only a cancelled delivery has a cancellation' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."status"::text <> 'PLANNED' OR NEW."readyAt" IS NOT NULL OR NEW."dispatchedAt" IS NOT NULL OR NEW."completedAt" IS NOT NULL THEN RAISE EXCEPTION 'A delivery starts out planned' USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."no" <> OLD."no" OR NEW."fromWarehouseId" <> OLD."fromWarehouseId" OR NEW."routeId" IS DISTINCT FROM OLD."routeId" OR NEW."createdBy" <> OLD."createdBy" THEN
    RAISE EXCEPTION 'A delivery cannot be rewritten' USING ERRCODE = '23514';
  END IF;
  IF OLD."status"::text IN ('COMPLETED', 'CANCELLED') THEN RAISE EXCEPTION 'A completed or cancelled delivery cannot change' USING ERRCODE = '23514'; END IF;
  IF NEW."status" = OLD."status" THEN
    IF OLD."status"::text = 'OUT' AND (NEW."vehicleId" IS DISTINCT FROM OLD."vehicleId" OR NEW."driverId" IS DISTINCT FROM OLD."driverId" OR NEW."date" <> OLD."date") THEN
      RAISE EXCEPTION 'A delivery that is out keeps its vehicle, driver and date' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NOT ((OLD."status"::text = 'PLANNED' AND NEW."status"::text IN ('READY', 'OUT', 'CANCELLED'))
       OR (OLD."status"::text = 'READY' AND NEW."status"::text IN ('OUT', 'CANCELLED'))
       OR (OLD."status"::text = 'OUT' AND NEW."status"::text IN ('COMPLETED', 'CANCELLED'))) THEN
    RAISE EXCEPTION 'A delivery cannot go from % to %', OLD."status", NEW."status" USING ERRCODE = '23514';
  END IF;
  SELECT count(*), count(*) FILTER (WHERE s."status"::text = 'PENDING'), count(*) FILTER (WHERE s."status"::text <> 'PENDING') INTO stops, pending, decided
    FROM "DeliveryStop" s WHERE s."tenantId" = NEW."tenantId" AND s."deliveryId" = NEW."id";
  IF NEW."status"::text = 'READY' THEN
    IF stops = 0 THEN RAISE EXCEPTION 'A delivery needs at least one stop before it is ready' USING ERRCODE = '23514'; END IF;
    IF NEW."readyAt" IS NULL THEN RAISE EXCEPTION 'Say when the load was ready' USING ERRCODE = '23514'; END IF;
  ELSIF NEW."status"::text = 'OUT' THEN
    IF stops = 0 THEN RAISE EXCEPTION 'A delivery needs at least one stop' USING ERRCODE = '23514'; END IF;
    IF NEW."vehicleId" IS NULL OR NEW."driverId" IS NULL THEN RAISE EXCEPTION 'A delivery needs a vehicle and a driver before it goes out' USING ERRCODE = '23514'; END IF;
    IF NEW."dispatchedAt" IS NULL THEN RAISE EXCEPTION 'Say when the delivery went out' USING ERRCODE = '23514'; END IF;
    PERFORM pg_advisory_xact_lock(hashtext('fleet:' || NEW."tenantId" || ':' || NEW."vehicleId"));
    PERFORM pg_advisory_xact_lock(hashtext('fleet:' || NEW."tenantId" || ':' || NEW."driverId"));
    SELECT * INTO v FROM "Vehicle" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."vehicleId";
    IF v."licenceExpiresOn" IS NOT NULL AND v."licenceExpiresOn" < CURRENT_DATE THEN RAISE EXCEPTION 'The vehicle licence has expired' USING ERRCODE = '23514'; END IF;
    IF v."insuranceExpiresOn" IS NOT NULL AND v."insuranceExpiresOn" < CURRENT_DATE THEN RAISE EXCEPTION 'The vehicle insurance has expired' USING ERRCODE = '23514'; END IF;
    IF EXISTS (SELECT 1 FROM "Delivery" d WHERE d."tenantId" = NEW."tenantId" AND d."id" <> NEW."id" AND d."status"::text = 'OUT' AND d."vehicleId" = NEW."vehicleId") THEN RAISE EXCEPTION 'The vehicle is already out on another delivery' USING ERRCODE = '23514'; END IF;
    IF EXISTS (SELECT 1 FROM "Delivery" d WHERE d."tenantId" = NEW."tenantId" AND d."id" <> NEW."id" AND d."status"::text = 'OUT' AND d."driverId" = NEW."driverId") THEN RAISE EXCEPTION 'The driver is already out on another delivery' USING ERRCODE = '23514'; END IF;
  ELSIF NEW."status"::text = 'COMPLETED' THEN
    IF pending > 0 THEN RAISE EXCEPTION 'Every stop must be delivered or failed before the delivery is completed' USING ERRCODE = '23514'; END IF;
    IF NEW."completedAt" IS NULL THEN RAISE EXCEPTION 'Say when the delivery was completed' USING ERRCODE = '23514'; END IF;
  ELSIF NEW."status"::text = 'CANCELLED' THEN
    IF decided > 0 THEN RAISE EXCEPTION 'A delivery with decided stops cannot be cancelled' USING ERRCODE = '23514'; END IF;
    IF NEW."cancelledAt" IS NULL OR NEW."cancelledBy" IS NULL OR length(btrim(COALESCE(NEW."cancelReason", ''))) = 0 THEN RAISE EXCEPTION 'A cancelled delivery records when, by whom and why' USING ERRCODE = '23514'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS delivery_guard ON "Delivery";
CREATE TRIGGER delivery_guard BEFORE INSERT OR UPDATE ON "Delivery" FOR EACH ROW EXECUTE FUNCTION guard_delivery();
DROP TRIGGER IF EXISTS delivery_no_delete ON "Delivery";
CREATE TRIGGER delivery_no_delete BEFORE DELETE ON "Delivery" FOR EACH ROW EXECUTE FUNCTION fleet_no_delete();
DROP TRIGGER IF EXISTS delivery_no_truncate ON "Delivery";
CREATE TRIGGER delivery_no_truncate BEFORE TRUNCATE ON "Delivery" FOR EACH STATEMENT EXECUTE FUNCTION fleet_no_delete();

-- Stops: fixed when the delivery is made; later only decided, once: delivered (with who signed) or failed (with why), while the delivery is out.
CREATE OR REPLACE FUNCTION guard_delivery_stop()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d "Delivery"%ROWTYPE; t "StockTransfer"%ROWTYPE;
BEGIN
  SELECT * INTO d FROM "Delivery" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."deliveryId";
  IF TG_OP = 'INSERT' THEN
    IF d."status"::text <> 'PLANNED' THEN RAISE EXCEPTION 'Stops are set when the delivery is made' USING ERRCODE = '23514'; END IF;
    IF NEW."position" < 1 THEN RAISE EXCEPTION 'Stops are numbered from 1' USING ERRCODE = '23514'; END IF;
    IF NEW."status"::text <> 'PENDING' OR NEW."decidedAt" IS NOT NULL OR NEW."decidedBy" IS NOT NULL OR NEW."receivedByName" IS NOT NULL OR NEW."failedReason" IS NOT NULL THEN RAISE EXCEPTION 'A stop starts out pending' USING ERRCODE = '23514'; END IF;
    IF NEW."warehouseId" = d."fromWarehouseId" THEN RAISE EXCEPTION 'A delivery cannot stop where it starts' USING ERRCODE = '23514'; END IF;
    IF NEW."transferId" IS NOT NULL THEN
      SELECT * INTO t FROM "StockTransfer" WHERE "tenantId" = NEW."tenantId" AND "id" = NEW."transferId";
      IF t."fromWarehouseId" <> d."fromWarehouseId" OR t."toWarehouseId" <> NEW."warehouseId" THEN RAISE EXCEPTION 'The stock transfer does not go from where the delivery starts to this stop' USING ERRCODE = '23514'; END IF;
      IF t."status"::text = 'CANCELLED' THEN RAISE EXCEPTION 'The stock transfer was cancelled' USING ERRCODE = '23514'; END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."deliveryId" <> OLD."deliveryId" OR NEW."position" <> OLD."position" OR NEW."warehouseId" <> OLD."warehouseId" OR NEW."transferId" IS DISTINCT FROM OLD."transferId" THEN
    RAISE EXCEPTION 'A stop cannot be rewritten' USING ERRCODE = '23514';
  END IF;
  IF OLD."status"::text <> 'PENDING' THEN RAISE EXCEPTION 'A decided stop cannot change' USING ERRCODE = '23514'; END IF;
  IF NEW."status"::text = 'PENDING' THEN RETURN NEW; END IF;
  IF d."status"::text <> 'OUT' THEN RAISE EXCEPTION 'Stops are decided while the delivery is out' USING ERRCODE = '23514'; END IF;
  IF NEW."decidedAt" IS NULL OR NEW."decidedBy" IS NULL THEN RAISE EXCEPTION 'A decided stop records when and by whom' USING ERRCODE = '23514'; END IF;
  IF NEW."status"::text = 'DELIVERED' THEN
    IF length(btrim(COALESCE(NEW."receivedByName", ''))) = 0 THEN RAISE EXCEPTION 'Record who received the goods' USING ERRCODE = '23514'; END IF;
    IF NEW."failedReason" IS NOT NULL THEN RAISE EXCEPTION 'A delivered stop has no failure reason' USING ERRCODE = '23514'; END IF;
  ELSE
    IF length(btrim(COALESCE(NEW."failedReason", ''))) = 0 THEN RAISE EXCEPTION 'Say why the stop failed' USING ERRCODE = '23514'; END IF;
    IF NEW."receivedByName" IS NOT NULL THEN RAISE EXCEPTION 'A failed stop has no receiver' USING ERRCODE = '23514'; END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS delivery_stop_guard ON "DeliveryStop";
CREATE TRIGGER delivery_stop_guard BEFORE INSERT OR UPDATE ON "DeliveryStop" FOR EACH ROW EXECUTE FUNCTION guard_delivery_stop();
DROP TRIGGER IF EXISTS delivery_stop_no_delete ON "DeliveryStop";
CREATE TRIGGER delivery_stop_no_delete BEFORE DELETE ON "DeliveryStop" FOR EACH ROW EXECUTE FUNCTION fleet_no_delete();
DROP TRIGGER IF EXISTS delivery_stop_no_truncate ON "DeliveryStop";
CREATE TRIGGER delivery_stop_no_truncate BEFORE TRUNCATE ON "DeliveryStop" FOR EACH STATEMENT EXECUTE FUNCTION fleet_no_delete();

-- Fuel logs: real numbers, an odometer that never goes backwards in date order, never edited; a decision once, by someone other than the person who entered it.
CREATE OR REPLACE FUNCTION guard_fuel_log()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE before_max int; after_min int; active boolean;
BEGIN
  IF NEW."litres" <= 0 THEN RAISE EXCEPTION 'Litres must be more than zero' USING ERRCODE = '23514'; END IF;
  IF NEW."cost" < 0 THEN RAISE EXCEPTION 'The cost cannot be negative' USING ERRCODE = '23514'; END IF;
  IF NEW."odometer" < 0 THEN RAISE EXCEPTION 'The odometer cannot be negative' USING ERRCODE = '23514'; END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW."loggedOn" > CURRENT_DATE + 1 THEN RAISE EXCEPTION 'A fuel purchase cannot be dated in the future' USING ERRCODE = '23514'; END IF;
    IF NEW."status"::text <> 'PENDING' OR NEW."decidedBy" IS NOT NULL OR NEW."decidedAt" IS NOT NULL OR NEW."rejectReason" IS NOT NULL THEN RAISE EXCEPTION 'A fuel entry starts out waiting for approval' USING ERRCODE = '23514'; END IF;
    SELECT v."isActive" INTO active FROM "Vehicle" v WHERE v."tenantId" = NEW."tenantId" AND v."id" = NEW."vehicleId";
    IF NOT active THEN RAISE EXCEPTION 'That vehicle is not in use' USING ERRCODE = '23514'; END IF;
    PERFORM pg_advisory_xact_lock(hashtext('fuel:' || NEW."tenantId" || ':' || NEW."vehicleId"));
    SELECT max(f."odometer") INTO before_max FROM "FuelLog" f WHERE f."tenantId" = NEW."tenantId" AND f."vehicleId" = NEW."vehicleId" AND f."status"::text <> 'REJECTED' AND f."loggedOn" < NEW."loggedOn";
    SELECT min(f."odometer") INTO after_min FROM "FuelLog" f WHERE f."tenantId" = NEW."tenantId" AND f."vehicleId" = NEW."vehicleId" AND f."status"::text <> 'REJECTED' AND f."loggedOn" > NEW."loggedOn";
    IF before_max IS NOT NULL AND NEW."odometer" < before_max THEN RAISE EXCEPTION 'The odometer is lower than an earlier reading (% km)', before_max USING ERRCODE = '23514'; END IF;
    IF after_min IS NOT NULL AND NEW."odometer" > after_min THEN RAISE EXCEPTION 'The odometer is higher than a later reading (% km)', after_min USING ERRCODE = '23514'; END IF;
    RETURN NEW;
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."tenantId" <> OLD."tenantId" OR NEW."vehicleId" <> OLD."vehicleId" OR NEW."loggedOn" <> OLD."loggedOn" OR NEW."litres" <> OLD."litres" OR NEW."cost" <> OLD."cost" OR NEW."odometer" <> OLD."odometer"
     OR NEW."paidWith" IS DISTINCT FROM OLD."paidWith" OR NEW."note" IS DISTINCT FROM OLD."note" OR NEW."enteredBy" <> OLD."enteredBy" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'A fuel entry is never edited' USING ERRCODE = '23514';
  END IF;
  IF OLD."status"::text <> 'PENDING' THEN RAISE EXCEPTION 'A decided fuel entry cannot change' USING ERRCODE = '23514'; END IF;
  IF NEW."status"::text = 'PENDING' THEN RETURN NEW; END IF;
  IF NEW."decidedBy" IS NULL OR NEW."decidedAt" IS NULL THEN RAISE EXCEPTION 'A decision records when and by whom' USING ERRCODE = '23514'; END IF;
  IF NEW."decidedBy" = NEW."enteredBy" THEN RAISE EXCEPTION 'Someone else decides on a fuel entry' USING ERRCODE = '23514'; END IF;
  IF NEW."status"::text = 'REJECTED' AND length(btrim(COALESCE(NEW."rejectReason", ''))) = 0 THEN RAISE EXCEPTION 'Say why the fuel entry was rejected' USING ERRCODE = '23514'; END IF;
  IF NEW."status"::text = 'APPROVED' AND NEW."rejectReason" IS NOT NULL THEN RAISE EXCEPTION 'An approved entry has no rejection reason' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS fuel_log_guard ON "FuelLog";
CREATE TRIGGER fuel_log_guard BEFORE INSERT OR UPDATE ON "FuelLog" FOR EACH ROW EXECUTE FUNCTION guard_fuel_log();
DROP TRIGGER IF EXISTS fuel_log_no_delete ON "FuelLog";
CREATE TRIGGER fuel_log_no_delete BEFORE DELETE ON "FuelLog" FOR EACH ROW EXECUTE FUNCTION fleet_no_delete();
DROP TRIGGER IF EXISTS fuel_log_no_truncate ON "FuelLog";
CREATE TRIGGER fuel_log_no_truncate BEFORE TRUNCATE ON "FuelLog" FOR EACH STATEMENT EXECUTE FUNCTION fleet_no_delete();

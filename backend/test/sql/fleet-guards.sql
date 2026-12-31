-- Real-database checks for migration 0026 (fleet and logistics). Run as the database owner after the migration chain.
--   psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f test/sql/fleet-guards.sql
-- Test rows use ids starting "pgtest-" and are removed at the end.
CREATE OR REPLACE FUNCTION pg_temp.expect(label text, ok boolean) RETURNS void LANGUAGE plpgsql AS $$
BEGIN IF NOT ok THEN RAISE EXCEPTION 'CHECK FAILED: %', label; END IF; RAISE NOTICE 'ok  %', label; END $$;
CREATE OR REPLACE FUNCTION pg_temp.refused(label text, stmt text) RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  BEGIN EXECUTE stmt; EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'ok  % (%)', label, SQLERRM; RETURN; END;
  RAISE EXCEPTION 'CHECK FAILED: % was allowed', label;
END $$;
CREATE OR REPLACE FUNCTION pg_temp.refused_all(label text, stmts text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE s text;
BEGIN
  BEGIN
    FOREACH s IN ARRAY stmts LOOP EXECUTE s; END LOOP;
    EXECUTE 'SET CONSTRAINTS ALL IMMEDIATE';
  EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'ok  % (%)', label, SQLERRM; RETURN; END;
  RAISE EXCEPTION 'CHECK FAILED: % was allowed', label;
END $$;

INSERT INTO "Currency"(code, name) VALUES ('ZZF', 'Fleet test') ON CONFLICT DO NOTHING;
INSERT INTO "Country"(code, name, "updatedAt") VALUES ('ZF', 'Fleet test land', now()) ON CONFLICT DO NOTHING;
INSERT INTO "Tenant"(id, name, slug, "baseCurrencyCode", "updatedAt") VALUES ('pgtest-F', 'F', 'pgtest-fleet-f', 'ZZF', now());
INSERT INTO "TenantCountry"("tenantId", "countryCode", "updatedAt") VALUES ('pgtest-F', 'ZF', now());
INSERT INTO "Branch"(id, "tenantId", "countryCode", name, code, "operatingCurrencyCode", "updatedAt") VALUES ('pgtest-br', 'pgtest-F', 'ZF', 'HQ', 'HQ', 'ZZF', now());
INSERT INTO "Warehouse"(id, "tenantId", "branchId", code, name, "updatedAt") VALUES ('pgtest-w1','pgtest-F','pgtest-br','WH-1','Central',now()), ('pgtest-w2','pgtest-F','pgtest-br','OUT-1','Outlet 1',now()), ('pgtest-w3','pgtest-F','pgtest-br','OUT-2','Outlet 2',now());
INSERT INTO "Employee"(id,"tenantId","branchId","employeeNumber","firstName","lastName","countryCode","hireDate","salaryAmount","salaryCurrencyCode","updatedAt") VALUES
 ('pgtest-d1','pgtest-F','pgtest-br','E1','Dan','Driver','ZF',now(),1,'ZZF',now()), ('pgtest-d2','pgtest-F','pgtest-br','E2','Dee','Driver','ZF',now(),1,'ZZF',now());
UPDATE "Employee" SET status = 'TERMINATED' WHERE id = 'pgtest-d2';

-- Vehicles
SELECT pg_temp.refused('a vehicle with no name', $$INSERT INTO "Vehicle"(id,"tenantId",code,name,plate,"createdBy","updatedAt") VALUES ('pgtest-v0','pgtest-F','VEH-0',' ','AB1','u',now())$$);
SELECT pg_temp.refused('a plate with spaces or lower case', $$INSERT INTO "Vehicle"(id,"tenantId",code,name,plate,"createdBy","updatedAt") VALUES ('pgtest-v0','pgtest-F','VEH-0','X','ab 1','u',now())$$);
SELECT pg_temp.refused('a vehicle with no capacity at all', $$INSERT INTO "Vehicle"(id,"tenantId",code,name,plate,capacity,"createdBy","updatedAt") VALUES ('pgtest-v0','pgtest-F','VEH-0','X','AB1',0,'u',now())$$);
INSERT INTO "Vehicle"(id,"tenantId",code,name,plate,capacity,"insuranceExpiresOn","licenceExpiresOn","createdBy","updatedAt") VALUES ('pgtest-v1','pgtest-F','VEH-1','Van 1','AB123',200,CURRENT_DATE+90,CURRENT_DATE+90,'u',now());
INSERT INTO "Vehicle"(id,"tenantId",code,name,plate,"licenceExpiresOn","createdBy","updatedAt") VALUES ('pgtest-v2','pgtest-F','VEH-2','Van 2','CD456',CURRENT_DATE-1,'u',now());
INSERT INTO "Vehicle"(id,"tenantId",code,name,plate,"insuranceExpiresOn","createdBy","updatedAt") VALUES ('pgtest-v3','pgtest-F','VEH-3','Van 3','EF789',CURRENT_DATE-5,'u',now());
INSERT INTO "Vehicle"(id,"tenantId",code,name,plate,"createdBy","updatedAt") VALUES ('pgtest-v4','pgtest-F','VEH-4','Van 4','GH012','u',now());
SELECT pg_temp.refused('two vehicles with the same plate', $$INSERT INTO "Vehicle"(id,"tenantId",code,name,plate,"createdBy","updatedAt") VALUES ('pgtest-v0','pgtest-F','VEH-0','Dup','AB123','u',now())$$);
SELECT pg_temp.refused('changing a vehicle code', $$UPDATE "Vehicle" SET code = 'VEH-9' WHERE id = 'pgtest-v1'$$);
SELECT pg_temp.refused('deleting a vehicle', $$DELETE FROM "Vehicle" WHERE id = 'pgtest-v1'$$);

-- Routes
INSERT INTO "Route"(id,"tenantId",code,name,"fromWarehouseId","vehicleId","driverId","createdBy","updatedAt") VALUES ('pgtest-r1','pgtest-F','RTE-1','North','pgtest-w1','pgtest-v1','pgtest-d1','u',now());
SELECT pg_temp.refused('a route stop where the route starts', $$INSERT INTO "RouteStop"(id,"tenantId","routeId",position,"warehouseId") VALUES ('pgtest-rs0','pgtest-F','pgtest-r1',1,'pgtest-w1')$$);
INSERT INTO "RouteStop"(id,"tenantId","routeId",position,"warehouseId") VALUES ('pgtest-rs1','pgtest-F','pgtest-r1',1,'pgtest-w2'), ('pgtest-rs2','pgtest-F','pgtest-r1',2,'pgtest-w3');
SELECT pg_temp.refused('the same stop twice on a route', $$INSERT INTO "RouteStop"(id,"tenantId","routeId",position,"warehouseId") VALUES ('pgtest-rs0','pgtest-F','pgtest-r1',3,'pgtest-w2')$$);
SELECT pg_temp.refused('moving where a route starts', $$UPDATE "Route" SET "fromWarehouseId" = 'pgtest-w2' WHERE id = 'pgtest-r1'$$);
SELECT pg_temp.refused('deleting a route', $$DELETE FROM "Route" WHERE id = 'pgtest-r1'$$);

-- Deliveries
SELECT pg_temp.refused('a delivery that starts out already out', $$INSERT INTO "Delivery"(id,"tenantId",no,"fromWarehouseId",date,status,"createdBy","updatedAt") VALUES ('pgtest-x0','pgtest-F','DEL-0','pgtest-w1',CURRENT_DATE,'OUT','u',now())$$);
SELECT pg_temp.refused('a delivery with a retired driver', $$INSERT INTO "Delivery"(id,"tenantId",no,"fromWarehouseId","driverId",date,"createdBy","updatedAt") VALUES ('pgtest-x0','pgtest-F','DEL-0','pgtest-w1','pgtest-d2',CURRENT_DATE,'u',now())$$);
INSERT INTO "Delivery"(id,"tenantId",no,"routeId","fromWarehouseId","vehicleId","driverId",date,"createdBy","updatedAt") VALUES ('pgtest-x1','pgtest-F','DEL-1','pgtest-r1','pgtest-w1','pgtest-v1','pgtest-d1',CURRENT_DATE,'u',now());
SELECT pg_temp.refused('a delivery going ready with no stops', $$UPDATE "Delivery" SET status = 'READY', "readyAt" = now() WHERE id = 'pgtest-x1'$$);
SELECT pg_temp.refused('a delivery going out with no stops', $$UPDATE "Delivery" SET status = 'OUT', "dispatchedAt" = now() WHERE id = 'pgtest-x1'$$);
SELECT pg_temp.refused('a stop where the delivery starts', $$INSERT INTO "DeliveryStop"(id,"tenantId","deliveryId",position,"warehouseId") VALUES ('pgtest-s0','pgtest-F','pgtest-x1',1,'pgtest-w1')$$);
INSERT INTO "StockTransfer"(id,"tenantId",no,"fromWarehouseId","toWarehouseId","sentBy","sentAt","updatedAt") VALUES ('pgtest-tr1','pgtest-F','STX-1','pgtest-w1','pgtest-w2','u',now(),now()), ('pgtest-tr2','pgtest-F','STX-2','pgtest-w2','pgtest-w3','u',now(),now());
SELECT pg_temp.refused('a stop with a transfer that goes somewhere else', $$INSERT INTO "DeliveryStop"(id,"tenantId","deliveryId",position,"warehouseId","transferId") VALUES ('pgtest-s0','pgtest-F','pgtest-x1',1,'pgtest-w3','pgtest-tr1')$$);
SELECT pg_temp.refused('a stop with a transfer from another start', $$INSERT INTO "DeliveryStop"(id,"tenantId","deliveryId",position,"warehouseId","transferId") VALUES ('pgtest-s0','pgtest-F','pgtest-x1',1,'pgtest-w3','pgtest-tr2')$$);
INSERT INTO "DeliveryStop"(id,"tenantId","deliveryId",position,"warehouseId","transferId") VALUES ('pgtest-s1','pgtest-F','pgtest-x1',1,'pgtest-w2','pgtest-tr1');
INSERT INTO "DeliveryStop"(id,"tenantId","deliveryId",position,"warehouseId") VALUES ('pgtest-s2','pgtest-F','pgtest-x1',2,'pgtest-w3');
SELECT pg_temp.refused('the same transfer on two stops', $$INSERT INTO "Delivery"(id,"tenantId",no,"fromWarehouseId",date,"createdBy","updatedAt") VALUES ('pgtest-x9','pgtest-F','DEL-9','pgtest-w1',CURRENT_DATE,'u',now()); INSERT INTO "DeliveryStop"(id,"tenantId","deliveryId",position,"warehouseId","transferId") VALUES ('pgtest-s9','pgtest-F','pgtest-x9',1,'pgtest-w2','pgtest-tr1')$$);
UPDATE "Delivery" SET status = 'READY', "readyAt" = now() WHERE id = 'pgtest-x1';
SELECT pg_temp.expect('a delivery with stops goes ready', (SELECT status::text = 'READY' FROM "Delivery" WHERE id = 'pgtest-x1'));
SELECT pg_temp.refused('adding a stop once the delivery is ready', $$INSERT INTO "DeliveryStop"(id,"tenantId","deliveryId",position,"warehouseId") VALUES ('pgtest-s0','pgtest-F','pgtest-x1',3,'pgtest-w2')$$);
SELECT pg_temp.refused('going back from ready to planned', $$UPDATE "Delivery" SET status = 'PLANNED' WHERE id = 'pgtest-x1'$$);
SELECT pg_temp.refused('going out without a vehicle', $$UPDATE "Delivery" SET status = 'OUT', "dispatchedAt" = now(), "vehicleId" = NULL WHERE id = 'pgtest-x1'$$);
SELECT pg_temp.refused('going out without a driver', $$UPDATE "Delivery" SET status = 'OUT', "dispatchedAt" = now(), "driverId" = NULL WHERE id = 'pgtest-x1'$$);
SELECT pg_temp.refused('going out with an expired licence', $$UPDATE "Delivery" SET status = 'OUT', "dispatchedAt" = now(), "vehicleId" = 'pgtest-v2' WHERE id = 'pgtest-x1'$$);
SELECT pg_temp.refused('going out with expired insurance', $$UPDATE "Delivery" SET status = 'OUT', "dispatchedAt" = now(), "vehicleId" = 'pgtest-v3' WHERE id = 'pgtest-x1'$$);
SELECT pg_temp.refused('going out without saying when', $$UPDATE "Delivery" SET status = 'OUT' WHERE id = 'pgtest-x1'$$);
UPDATE "Vehicle" SET "isActive" = false WHERE id = 'pgtest-v4';
SELECT pg_temp.refused('a delivery on a vehicle that is not in use', $$UPDATE "Delivery" SET "vehicleId" = 'pgtest-v4' WHERE id = 'pgtest-x1'$$);
UPDATE "Delivery" SET status = 'OUT', "dispatchedAt" = now() WHERE id = 'pgtest-x1';
SELECT pg_temp.expect('a ready delivery with vehicle and driver goes out', (SELECT status::text = 'OUT' FROM "Delivery" WHERE id = 'pgtest-x1'));
SELECT pg_temp.refused('retiring a vehicle that is out', $$UPDATE "Vehicle" SET "isActive" = false WHERE id = 'pgtest-v1'$$);
SELECT pg_temp.refused('changing the vehicle of a delivery that is out', $$UPDATE "Delivery" SET "vehicleId" = 'pgtest-v4' WHERE id = 'pgtest-x1'$$);
INSERT INTO "Delivery"(id,"tenantId",no,"fromWarehouseId","vehicleId","driverId",date,"createdBy","updatedAt") VALUES ('pgtest-x2','pgtest-F','DEL-2','pgtest-w1','pgtest-v1',NULL,CURRENT_DATE,'u',now());
INSERT INTO "DeliveryStop"(id,"tenantId","deliveryId",position,"warehouseId") VALUES ('pgtest-s3','pgtest-F','pgtest-x2',1,'pgtest-w2');
SELECT pg_temp.refused('the same vehicle out on two deliveries', $$UPDATE "Delivery" SET "driverId" = 'pgtest-d1', status = 'OUT', "dispatchedAt" = now() WHERE id = 'pgtest-x2'$$);
INSERT INTO "Vehicle"(id,"tenantId",code,name,plate,"createdBy","updatedAt") VALUES ('pgtest-v5','pgtest-F','VEH-5','Van 5','JK345','u',now());
SELECT pg_temp.refused('the same driver out on two deliveries', $$UPDATE "Delivery" SET "vehicleId" = 'pgtest-v5', "driverId" = 'pgtest-d1', status = 'OUT', "dispatchedAt" = now() WHERE id = 'pgtest-x2'$$);
SELECT pg_temp.refused('completing with stops still pending', $$UPDATE "Delivery" SET status = 'COMPLETED', "completedAt" = now() WHERE id = 'pgtest-x1'$$);
SELECT pg_temp.refused('a delivered stop with no receiver', $$UPDATE "DeliveryStop" SET status = 'DELIVERED', "decidedAt" = now(), "decidedBy" = 'u' WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('a failed stop with no reason', $$UPDATE "DeliveryStop" SET status = 'FAILED', "decidedAt" = now(), "decidedBy" = 'u' WHERE id = 'pgtest-s2'$$);
SELECT pg_temp.refused('a delivered stop that also failed', $$UPDATE "DeliveryStop" SET status = 'DELIVERED', "decidedAt" = now(), "decidedBy" = 'u', "receivedByName" = 'Sam', "failedReason" = 'x' WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('moving a stop to another place', $$UPDATE "DeliveryStop" SET "warehouseId" = 'pgtest-w3' WHERE id = 'pgtest-s1'$$);
UPDATE "DeliveryStop" SET status = 'DELIVERED', "decidedAt" = now(), "decidedBy" = 'u', "receivedByName" = 'Sam' WHERE id = 'pgtest-s1';
SELECT pg_temp.refused('changing a decided stop', $$UPDATE "DeliveryStop" SET status = 'FAILED', "failedReason" = 'x', "receivedByName" = NULL WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('cancelling a delivery with a decided stop', $$UPDATE "Delivery" SET status = 'CANCELLED', "cancelledAt" = now(), "cancelledBy" = 'u', "cancelReason" = 'x' WHERE id = 'pgtest-x1'$$);
UPDATE "DeliveryStop" SET status = 'FAILED', "decidedAt" = now(), "decidedBy" = 'u', "failedReason" = 'Shop closed' WHERE id = 'pgtest-s2';
UPDATE "Delivery" SET status = 'COMPLETED', "completedAt" = now() WHERE id = 'pgtest-x1';
SELECT pg_temp.expect('a delivery completes once every stop is decided', (SELECT status::text = 'COMPLETED' FROM "Delivery" WHERE id = 'pgtest-x1'));
SELECT pg_temp.refused('changing a completed delivery', $$UPDATE "Delivery" SET notes = 'late' WHERE id = 'pgtest-x1'$$);
SELECT pg_temp.refused('deleting a delivery', $$DELETE FROM "Delivery" WHERE id = 'pgtest-x1'$$);
SELECT pg_temp.refused('deleting a stop', $$DELETE FROM "DeliveryStop" WHERE id = 'pgtest-s1'$$);
SELECT pg_temp.refused('emptying out the deliveries', $$TRUNCATE "Delivery" CASCADE$$);
SELECT pg_temp.refused('cancelling without a reason', $$UPDATE "Delivery" SET status = 'CANCELLED', "cancelledAt" = now(), "cancelledBy" = 'u' WHERE id = 'pgtest-x2'$$);
UPDATE "Delivery" SET status = 'CANCELLED', "cancelledAt" = now(), "cancelledBy" = 'u', "cancelReason" = 'Van broke down' WHERE id = 'pgtest-x2';
SELECT pg_temp.expect('a planned delivery can be cancelled with a reason', (SELECT status::text = 'CANCELLED' FROM "Delivery" WHERE id = 'pgtest-x2'));
SELECT pg_temp.refused('a cancellation on a delivery that is not cancelled', $$UPDATE "Delivery" SET "cancelReason" = 'x' WHERE id = 'pgtest-x1'$$);

-- Fuel logs
SELECT pg_temp.refused('fuel with no litres', $$INSERT INTO "FuelLog"(id,"tenantId","vehicleId","loggedOn",litres,cost,odometer,"enteredBy") VALUES ('pgtest-f0','pgtest-F','pgtest-v1',CURRENT_DATE,0,10,100,'u')$$);
SELECT pg_temp.refused('fuel with a negative cost', $$INSERT INTO "FuelLog"(id,"tenantId","vehicleId","loggedOn",litres,cost,odometer,"enteredBy") VALUES ('pgtest-f0','pgtest-F','pgtest-v1',CURRENT_DATE,5,-1,100,'u')$$);
SELECT pg_temp.refused('fuel dated in the future', $$INSERT INTO "FuelLog"(id,"tenantId","vehicleId","loggedOn",litres,cost,odometer,"enteredBy") VALUES ('pgtest-f0','pgtest-F','pgtest-v1',CURRENT_DATE+10,5,10,100,'u')$$);
SELECT pg_temp.refused('fuel for a vehicle that is not in use', $$INSERT INTO "FuelLog"(id,"tenantId","vehicleId","loggedOn",litres,cost,odometer,"enteredBy") VALUES ('pgtest-f0','pgtest-F','pgtest-v4',CURRENT_DATE,5,10,100,'u')$$);
SELECT pg_temp.refused('fuel that starts out approved', $$INSERT INTO "FuelLog"(id,"tenantId","vehicleId","loggedOn",litres,cost,odometer,status,"enteredBy") VALUES ('pgtest-f0','pgtest-F','pgtest-v1',CURRENT_DATE,5,10,100,'APPROVED','u')$$);
INSERT INTO "FuelLog"(id,"tenantId","vehicleId","loggedOn",litres,cost,odometer,"enteredBy") VALUES ('pgtest-f1','pgtest-F','pgtest-v1',CURRENT_DATE-10,40,80,10000,'u');
INSERT INTO "FuelLog"(id,"tenantId","vehicleId","loggedOn",litres,cost,odometer,"enteredBy") VALUES ('pgtest-f2','pgtest-F','pgtest-v1',CURRENT_DATE-2,30,60,10400,'u');
SELECT pg_temp.refused('an odometer lower than an earlier reading', $$INSERT INTO "FuelLog"(id,"tenantId","vehicleId","loggedOn",litres,cost,odometer,"enteredBy") VALUES ('pgtest-f0','pgtest-F','pgtest-v1',CURRENT_DATE-1,20,40,10300,'u')$$);
SELECT pg_temp.refused('an odometer higher than a later reading', $$INSERT INTO "FuelLog"(id,"tenantId","vehicleId","loggedOn",litres,cost,odometer,"enteredBy") VALUES ('pgtest-f0','pgtest-F','pgtest-v1',CURRENT_DATE-5,20,40,10500,'u')$$);
INSERT INTO "FuelLog"(id,"tenantId","vehicleId","loggedOn",litres,cost,odometer,"enteredBy") VALUES ('pgtest-f3','pgtest-F','pgtest-v1',CURRENT_DATE-5,20,40,10200,'u');
SELECT pg_temp.expect('a back-dated fill-up between two readings is accepted', (SELECT count(*) = 3 FROM "FuelLog" WHERE "vehicleId" = 'pgtest-v1'));
SELECT pg_temp.refused('editing a fuel entry', $$UPDATE "FuelLog" SET litres = 1 WHERE id = 'pgtest-f1'$$);
SELECT pg_temp.refused('approving without saying who', $$UPDATE "FuelLog" SET status = 'APPROVED', "decidedAt" = now() WHERE id = 'pgtest-f1'$$);
SELECT pg_temp.refused('approving your own entry', $$UPDATE "FuelLog" SET status = 'APPROVED', "decidedAt" = now(), "decidedBy" = 'u' WHERE id = 'pgtest-f1'$$);
SELECT pg_temp.refused('rejecting without a reason', $$UPDATE "FuelLog" SET status = 'REJECTED', "decidedAt" = now(), "decidedBy" = 'boss' WHERE id = 'pgtest-f1'$$);
UPDATE "FuelLog" SET status = 'APPROVED', "decidedAt" = now(), "decidedBy" = 'boss' WHERE id = 'pgtest-f1';
SELECT pg_temp.expect('someone else approves a fuel entry', (SELECT status::text = 'APPROVED' FROM "FuelLog" WHERE id = 'pgtest-f1'));
SELECT pg_temp.refused('changing a decided fuel entry', $$UPDATE "FuelLog" SET status = 'REJECTED', "rejectReason" = 'x' WHERE id = 'pgtest-f1'$$);
UPDATE "FuelLog" SET status = 'REJECTED', "decidedAt" = now(), "decidedBy" = 'boss', "rejectReason" = 'No receipt' WHERE id = 'pgtest-f3';
INSERT INTO "FuelLog"(id,"tenantId","vehicleId","loggedOn",litres,cost,odometer,"enteredBy") VALUES ('pgtest-f4','pgtest-F','pgtest-v1',CURRENT_DATE-5,20,40,10100,'u');
SELECT pg_temp.expect('a rejected entry no longer holds the odometer', (SELECT count(*) = 1 FROM "FuelLog" WHERE id = 'pgtest-f4'));
SELECT pg_temp.refused('deleting a fuel entry', $$DELETE FROM "FuelLog" WHERE id = 'pgtest-f1'$$);
SELECT pg_temp.refused('emptying out the fuel entries', $$TRUNCATE "FuelLog"$$);

DELETE FROM "Tenant" WHERE id = 'pgtest-F';
SELECT pg_temp.expect('deleting the company removed its fleet records', (SELECT count(*) = 0 FROM "Vehicle" WHERE "tenantId" = 'pgtest-F') AND (SELECT count(*) = 0 FROM "Delivery" WHERE "tenantId" = 'pgtest-F') AND (SELECT count(*) = 0 FROM "FuelLog" WHERE "tenantId" = 'pgtest-F'));

// Fleet and logistics: the rules as sums, and the service against in-memory stand-ins.
// Database rules are in test/sql/fleet-guards.sql.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');
const M = loadTs('src/fleet/fleet-math.ts', {});
const day = 86_400_000;
const NOW = new Date(Date.UTC(2026, 5, 15, 12));
const on = (n) => new Date(Date.UTC(2026, 5, 15) + n * day);

test('papers: overdue the day after, soon within 30 days, none when not recorded', () => {
  assert.equal(M.dueState(null, NOW).key, 'none');
  assert.deepEqual([M.dueState(on(0), NOW).key, M.dueState(on(0), NOW).days], ['soon', 0]);
  assert.equal(M.dueState(on(-1), NOW).key, 'overdue'); assert.equal(M.dueState(on(30), NOW).key, 'soon'); assert.equal(M.dueState(on(31), NOW).key, 'ok');
  assert.equal(M.dueState('2026-06-14', NOW).key, 'overdue');
});
test('a vehicle goes out unless it is retired or its licence or insurance has run out', () => {
  assert.equal(M.mayDispatch({ isActive: true }, NOW), null);
  assert.match(M.mayDispatch({ isActive: false }, NOW), /not in use/);
  assert.match(M.mayDispatch({ isActive: true, licenceExpiresOn: on(-1) }, NOW), /licence/);
  assert.match(M.mayDispatch({ isActive: true, insuranceExpiresOn: on(-1) }, NOW), /insurance/);
  assert.equal(M.mayDispatch({ isActive: true, licenceExpiresOn: on(0), insuranceExpiresOn: on(5) }, NOW), null);
});
test('fuel economy leaves out the first fill-up and needs two fills', () => {
  assert.equal(M.fuelStats([]).kmPerLitre, null);
  const one = M.fuelStats([{ loggedOn: on(-9), litres: 40, cost: 80, odometer: 1000 }]); assert.equal(one.kmPerLitre, null); assert.equal(one.cost, 80);
  const s = M.fuelStats([{ loggedOn: on(-2), litres: 30, cost: 60, odometer: 1400 }, { loggedOn: on(-9), litres: 40, cost: 80, odometer: 1000 }, { loggedOn: on(-5), litres: 20, cost: 40, odometer: 1200 }]);
  assert.equal(s.km, 400); assert.equal(s.kmPerLitre, 8); assert.equal(s.costPerKm, 0.25); assert.equal(s.litres, 90); assert.equal(s.cost, 180);
});
test('stop success, plates and the next actions', () => {
  assert.deepEqual(M.stopSuccess([{ status: 'DELIVERED' }, { status: 'DELIVERED' }, { status: 'FAILED' }, { status: 'PENDING' }]), { delivered: 2, failed: 1, rate: 66.7 });
  assert.equal(M.stopSuccess([]).rate, null);
  assert.equal(M.normalisePlate(' ab 12-c '), 'AB12-C');
  assert.deepEqual(M.nextActions('PLANNED', true, true), ['assign', 'ready', 'dispatch', 'cancel']);
  assert.ok(!M.nextActions('READY', true, false).includes('dispatch'));
  assert.deepEqual(M.nextActions('COMPLETED', true, true), []);
});

class Dec { constructor(v) { this.s = String(v); } toString() { return this.s; } }
const stable = new Map();
const nest = new Proxy({}, { get: (_t, name) => { if (name === '__esModule') return undefined; if (!stable.has(name)) stable.set(name, name === 'Injectable' ? nestCommon.Injectable : class extends Error { constructor(m) { super(typeof m === 'string' ? m : m.message); this.name = String(name); } }); return stable.get(name); } });
const Svc = loadTs('src/fleet/fleet.service.ts', { '@nestjs/common': nest, '@prisma/client': { Prisma: { Decimal: Dec } }, '../database/tenant-prisma.service': { TenantPrismaService: class {} }, '../numbering/document-number.service': { DocumentNumberService: class {} }, './fleet-math': M });
function world() {
  const S = { vehicles: [{ id: 'v1', tenantId: 'T', code: 'VEH-01', name: 'Van 1', plate: 'AB1', isActive: true, licenceExpiresOn: null, insuranceExpiresOn: null }, { id: 'v2', tenantId: 'T', code: 'VEH-02', name: 'Van 2', plate: 'CD2', isActive: true, licenceExpiresOn: new Date('2020-01-01') }],
    deliveries: [], stops: [], fuel: [], n: 0, audited: [], transfers: [{ id: 'tr1', tenantId: 'T', fromWarehouseId: 'w1', toWarehouseId: 'w2', status: 'IN_TRANSIT' }],
    route: { id: 'r1', tenantId: 'T', isActive: true, fromWarehouseId: 'w1', vehicleId: 'v1', driverId: 'e1', stops: [{ warehouseId: 'w2' }, { warehouseId: 'w3' }] } };
  const match = (r, w) => Object.entries(w).every(([k, v]) => k === 'NOT' ? r.id !== v.id : (v && typeof v === 'object' && !(v instanceof Date) ? ('in' in v ? v.in.includes(r[k]) : 'not' in v ? r[k] !== v.not : 'lt' in v ? r[k] < v.lt : 'gt' in v ? r[k] > v.gt : true) : r[k] === v));
  const find = (l, w) => l.find((r) => match(r, w)) ?? null;
  const upd = (l) => async ({ where, data }) => { const rs = l.filter((r) => match(r, where)); rs.forEach((r) => Object.assign(r, data)); return { count: rs.length }; };
  const withInclude = (d) => d && { ...d, stops: S.stops.filter((s) => s.deliveryId === d.id).sort((a, b) => a.position - b.position) };
  const tx = {
    $executeRaw: async () => 0,
    warehouse: { findFirst: async ({ where }) => (['w1', 'w2', 'w3'].includes(where.id) ? { id: where.id } : null) },
    employee: { findFirst: async ({ where }) => (where.id === 'e1' || where.id === 'e2' ? { id: where.id } : null) },
    vehicle: { findFirst: async ({ where }) => find(S.vehicles, where), create: async ({ data }) => { if (S.vehicles.some((v) => v.plate === data.plate)) { const e = new Error('dup'); e.code = 'P2002'; throw e; } const r = { id: 'v' + ++S.n + 'x', ...data }; S.vehicles.push(r); return r; } },
    route: { findFirst: async ({ where }) => (where.id === 'r1' ? S.route : null) },
    stockTransfer: { findFirst: async ({ where }) => find(S.transfers, where) },
    delivery: { create: async ({ data }) => { const r = { id: 'd' + ++S.n, status: 'PLANNED', ...data }; S.deliveries.push(r); return r; }, findFirst: async ({ where, include }) => { const d = find(S.deliveries, where); return include ? withInclude(d) : d; }, updateMany: upd(S.deliveries) },
    deliveryStop: { createMany: async ({ data }) => { data.forEach((d) => S.stops.push({ id: 's' + ++S.n, status: 'PENDING', ...d })); }, findFirst: async ({ where }) => find(S.stops, where), updateMany: upd(S.stops), count: async ({ where }) => S.stops.filter((s) => match(s, where)).length },
    fuelLog: { create: async ({ data }) => { const r = { id: 'f' + ++S.n, status: 'PENDING', ...data }; S.fuel.push(r); return r; }, findFirst: async ({ where, orderBy }) => { const l = S.fuel.filter((r) => match(r, Object.fromEntries(Object.entries(where).filter(([k]) => k !== 'loggedOn')))).filter((r) => !where.loggedOn || ('lt' in where.loggedOn ? r.loggedOn < where.loggedOn.lt : r.loggedOn > where.loggedOn.gt)); l.sort((a, b) => (orderBy?.odometer === 'desc' ? b.odometer - a.odometer : a.odometer - b.odometer)); return l[0] ?? null; }, findFirstOrThrow: async ({ where }) => find(S.fuel, where), updateMany: upd(S.fuel) },
  };
  const db = { run: async (t, w) => w(tx), runAudited: async (t, u, w, a) => { const r = await w(tx); S.audited.push(a.action); return r; } };
  const numbers = { issue: async (_tx, _t, key) => ({ number: key + '-' + ++S.n }) };
  return { S, svc: new Svc.FleetService(db, numbers) };
}
const boss = { tenantId: 'T', userId: 'boss', role: 'MANAGER' }, clerk = { tenantId: 'T', userId: 'clerk', role: 'STAFF' };
const FAR = new Date(Date.now() - 2 * day).toISOString().slice(0, 10);

test('a plate typed with spaces and lower case is the same vehicle', async () => {
  const w = world();
  const v = await w.svc.createVehicle(boss, { name: 'Van 3', plate: ' ef 3 ' }); assert.equal(v.plate, 'EF3'); assert.ok(v.code.startsWith('VEHICLE'));
  await assert.rejects(() => w.svc.createVehicle(boss, { name: 'Copy', plate: 'e f3' }), /already exists/);
});
test('a delivery made from a route takes its stops, vehicle and driver', async () => {
  const w = world();
  const d = await w.svc.createDelivery(boss, { routeId: 'r1' });
  assert.equal(d.stops.length, 2); assert.equal(d.vehicleId, 'v1'); assert.equal(d.driverId, 'e1'); assert.equal(d.status, 'PLANNED'); assert.ok(d.actions.includes('dispatch'));
  await assert.rejects(() => w.svc.createDelivery(boss, {}), /starts, or choose a route/);
  await assert.rejects(() => w.svc.createDelivery(boss, { fromWarehouseId: 'w1', stops: [{ warehouseId: 'w1' }] }), /where it starts/);
  await assert.rejects(() => w.svc.createDelivery(boss, { fromWarehouseId: 'w1', stops: [{ warehouseId: 'w2' }, { warehouseId: 'w2' }] }), /twice/);
});
test('a stop can carry a stock transfer, once, and only the right one', async () => {
  const w = world();
  const d = await w.svc.createDelivery(boss, { fromWarehouseId: 'w1', stops: [{ warehouseId: 'w2', transferId: 'tr1' }] }); assert.equal(d.stops[0].transferId, 'tr1');
  await assert.rejects(() => w.svc.createDelivery(boss, { fromWarehouseId: 'w1', stops: [{ warehouseId: 'w2', transferId: 'tr1' }] }), /already on a delivery/);
  await assert.rejects(() => w.svc.createDelivery(boss, { fromWarehouseId: 'w1', stops: [{ warehouseId: 'w3', transferId: 'tr1' }] }), /does not go from/);
});
test('going out needs vehicle, driver and valid papers, and the vehicle cannot be out twice', async () => {
  const w = world();
  const bare = await w.svc.createDelivery(boss, { fromWarehouseId: 'w1', stops: [{ warehouseId: 'w2' }] });
  await assert.rejects(() => w.svc.dispatchDelivery(boss, bare.id), /vehicle and a driver/);
  await w.svc.assignDelivery(boss, bare.id, { vehicleId: 'v2', driverId: 'e1' });
  await assert.rejects(() => w.svc.dispatchDelivery(boss, bare.id), /licence has expired/);
  await w.svc.assignDelivery(boss, bare.id, { vehicleId: 'v1' });
  const out = await w.svc.dispatchDelivery(boss, bare.id); assert.equal(out.status, 'OUT');
  const second = await w.svc.createDelivery(boss, { fromWarehouseId: 'w1', stops: [{ warehouseId: 'w3' }], vehicleId: 'v1', driverId: 'e2' });
  await assert.rejects(() => w.svc.dispatchDelivery(boss, second.id), /vehicle is already out/);
  await assert.rejects(() => w.svc.assignDelivery(boss, bare.id, { driverId: 'e2' }), /before the delivery goes out/);
});
test('stops are decided with proof, and the delivery completes itself after the last one', async () => {
  const w = world();
  const d = await w.svc.createDelivery(boss, { routeId: 'r1' }); await w.svc.dispatchDelivery(boss, d.id);
  const [a, b] = d.stops;
  await assert.rejects(() => w.svc.decideDeliveryStop(clerk, d.id, a.id, { outcome: 'DELIVERED' }), /who received/);
  await assert.rejects(() => w.svc.decideDeliveryStop(clerk, d.id, a.id, { outcome: 'FAILED' }), /why the stop failed/);
  const half = await w.svc.decideDeliveryStop(clerk, d.id, a.id, { outcome: 'DELIVERED', receivedByName: ' Sam ' });
  assert.equal(half.status, 'OUT'); assert.equal(half.stops[0].receivedByName, 'Sam');
  await assert.rejects(() => w.svc.decideDeliveryStop(clerk, d.id, a.id, { outcome: 'FAILED', failedReason: 'x' }), /already decided/);
  await assert.rejects(() => w.svc.cancelDelivery(boss, d.id, { reason: 'x' }), /decided stops/);
  const done = await w.svc.decideDeliveryStop(clerk, d.id, b.id, { outcome: 'FAILED', failedReason: 'Shop closed' });
  assert.equal(done.status, 'COMPLETED'); assert.equal(done.stopSuccess.rate, 50); assert.deepEqual(done.actions, []);
  await assert.rejects(() => w.svc.decideDeliveryStop(clerk, d.id, b.id, { outcome: 'DELIVERED', receivedByName: 'x' }), /while the delivery is out/);
});
test('an undelivered load can be cancelled with a reason, once', async () => {
  const w = world();
  const d = await w.svc.createDelivery(boss, { routeId: 'r1' });
  const c = await w.svc.cancelDelivery(boss, d.id, { reason: ' Van broke down ' }); assert.equal(c.status, 'CANCELLED'); assert.equal(c.cancelReason, 'Van broke down');
  await assert.rejects(() => w.svc.cancelDelivery(boss, d.id, { reason: 'again' }), /cannot be cancelled/);
  await assert.rejects(() => w.svc.markDeliveryReady(boss, d.id), /planned delivery/);
});
test('fuel: the odometer cannot go backwards in date order, and nobody approves their own entry', async () => {
  const w = world();
  const iso = (n) => new Date(Date.now() - n * day).toISOString().slice(0, 10);
  await w.svc.logFuel(clerk, { vehicleId: 'v1', litres: 40, cost: 80, odometer: 10000, loggedOn: iso(10) });
  const f2 = await w.svc.logFuel(clerk, { vehicleId: 'v1', litres: 30, cost: 60, odometer: 10400, loggedOn: iso(2) });
  await assert.rejects(() => w.svc.logFuel(clerk, { vehicleId: 'v1', litres: 20, cost: 40, odometer: 9000, loggedOn: iso(5) }), /lower than an earlier/);
  await assert.rejects(() => w.svc.logFuel(clerk, { vehicleId: 'v1', litres: 20, cost: 40, odometer: 10500, loggedOn: iso(5) }), /higher than a later/);
  await assert.rejects(() => w.svc.logFuel(clerk, { vehicleId: 'v1', litres: 20, cost: 40, odometer: 10100, loggedOn: new Date(Date.now() + 5 * day).toISOString().slice(0, 10) }), /future/);
  await assert.rejects(() => w.svc.approveFuelEntry(clerk, f2.id), /Someone else/);
  const ok = await w.svc.approveFuelEntry(boss, f2.id); assert.equal(ok.status, 'APPROVED'); assert.equal(ok.decidedBy, 'boss');
  await assert.rejects(() => w.svc.rejectFuelEntry(boss, f2.id, 'late'), /already decided/);
  assert.equal(FAR.length, 10);
});
test('the controller keeps set-up to managers and every change is audited by the service', () => {
  const c = fs.readFileSync(path.join(root, 'src/fleet/fleet.controller.ts'), 'utf8');
  assert.match(c, /const SETUP[^\n]*OWNER[^\n]*ADMIN[^\n]*MANAGER/);
  assert.match(c, /@Post\('vehicles'\) @Roles\(\.\.\.SETUP\)/); assert.match(c, /@Post\('deliveries\/:id\/dispatch'\) @Roles\(\.\.\.SETUP\)/);
  assert.match(c, /@Post\('fuel-logs\/:id\/approve'\) @Roles\(\.\.\.REVIEW\)/);
  const s = fs.readFileSync(path.join(root, 'src/fleet/fleet.service.ts'), 'utf8');
  assert.equal((s.match(/runAudited\(/g) || []).length, 13);
});

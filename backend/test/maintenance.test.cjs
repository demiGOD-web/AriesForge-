// Maintenance: the rules as sums, and the service against in-memory stand-ins.
// Database rules are in test/sql/maintenance-guards.sql.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');
const M = loadTs('src/maintenance/maintenance-math.ts', {});
const day = 86_400_000;
const NOW = new Date(Date.UTC(2026, 5, 15, 12));
const on = (n) => new Date(Date.UTC(2026, 5, 15) + n * day);

test('service is due interval days after the last one: overdue the day after, soon within 14 days, never serviced counts as due', () => {
  assert.equal(M.dueState(null, 90, NOW).key, 'never');
  const s = M.dueState(on(-80), 90, NOW); assert.deepEqual([s.key, s.days], ['soon', 10]);
  assert.equal(M.dueState(on(-91), 90, NOW).key, 'overdue'); assert.equal(M.dueState(on(-90), 90, NOW).key, 'soon');
  assert.equal(M.dueState(on(-60), 90, NOW).key, 'ok'); assert.equal(M.dueState(on(-76), 90, NOW).key, 'soon'); assert.equal(M.dueState(on(-75), 90, NOW).days, 15);
});
test('a machine is servicing if a job is under way, down if a breakdown waits, otherwise running', () => {
  assert.equal(M.equipmentStatus([]), 'RUNNING');
  assert.equal(M.equipmentStatus([{ kind: 'PLANNED', status: 'OPEN' }]), 'RUNNING');
  assert.equal(M.equipmentStatus([{ kind: 'BREAKDOWN', status: 'OPEN' }]), 'DOWN');
  assert.equal(M.equipmentStatus([{ kind: 'BREAKDOWN', status: 'OPEN' }, { kind: 'PLANNED', status: 'IN_PROGRESS' }]), 'SERVICING');
  assert.equal(M.equipmentStatus([{ kind: 'BREAKDOWN', status: 'IN_PROGRESS' }]), 'SERVICING');
});
test('planning picks active equipment that is due and has no planned service open', () => {
  const eq = [{ id: 'a', isActive: true, lastServiceOn: on(-100), everyDays: 90 }, { id: 'b', isActive: true, lastServiceOn: on(-10), everyDays: 90 }, { id: 'c', isActive: false, lastServiceOn: null, everyDays: 90 }, { id: 'd', isActive: true, lastServiceOn: null, everyDays: 30 }, { id: 'e', isActive: true, lastServiceOn: on(-95), everyDays: 90 }, { id: 'f', isActive: true, lastServiceOn: on(-95), everyDays: 90 }];
  const picked = M.dueForPlanning(eq, [{ equipmentId: 'e', kind: 'PLANNED' }, { equipmentId: 'f', kind: 'BREAKDOWN' }], NOW).map((x) => x.id);
  assert.deepEqual(picked, ['a', 'd', 'f']);
});
test('job stats: only finished jobs count; downtime runs from report to repair', () => {
  const h = 3_600_000, t = new Date(NOW);
  const s = M.jobStats([{ kind: 'PLANNED', status: 'DONE', openedAt: new Date(+t - 5 * h), doneAt: t, cost: '100.5' }, { kind: 'BREAKDOWN', status: 'DONE', openedAt: new Date(+t - 10 * h), doneAt: t, cost: 40 }, { kind: 'BREAKDOWN', status: 'DONE', openedAt: new Date(+t - 2 * h), doneAt: t, cost: 0 }, { kind: 'BREAKDOWN', status: 'OPEN', openedAt: t, cost: 0 }, { kind: 'PLANNED', status: 'CANCELLED', openedAt: t, cost: 0 }]);
  assert.deepEqual(s, { jobs: 3, planned: 1, breakdowns: 2, downtimeHours: 12, meanHoursToRepair: 6, cost: 140.5 });
  assert.equal(M.jobStats([]).meanHoursToRepair, null);
});

class Dec { constructor(v) { this.s = String(v); } toString() { return this.s; } }
const stable = new Map();
const nest = new Proxy({}, { get: (_t, name) => { if (name === '__esModule') return undefined; if (!stable.has(name)) stable.set(name, name === 'Injectable' ? nestCommon.Injectable : class extends Error { constructor(m) { super(typeof m === 'string' ? m : m.message); this.name = String(name); } }); return stable.get(name); } });
const Svc = loadTs('src/maintenance/maintenance.service.ts', { '@nestjs/common': nest, '@prisma/client': { Prisma: { Decimal: Dec } }, '../database/tenant-prisma.service': { TenantPrismaService: class {} }, '../numbering/document-number.service': { DocumentNumberService: class {} }, './maintenance-math': M });
function world() {
  const S = { eq: [], jobs: [], n: 0, audited: [] };
  const match = (r, w) => Object.entries(w).every(([k, v]) => (v && typeof v === 'object' && !(v instanceof Date) ? ('in' in v ? v.in.includes(r[k]) : true) : r[k] === v));
  const find = (l, w) => l.find((r) => match(r, w)) ?? null;
  const upd = (l) => async ({ where, data }) => { const rs = l.filter((r) => match(r, where)); rs.forEach((r) => Object.assign(r, data)); return { count: rs.length }; };
  const tx = {
    warehouse: { findFirst: async ({ where }) => (where.id === 'w1' ? { id: 'w1' } : null) },
    equipment: { create: async ({ data }) => { const r = { id: 'e' + ++S.n, isActive: true, ...data }; S.eq.push(r); return r; }, findFirst: async ({ where }) => find(S.eq, where), findMany: async () => S.eq, update: async ({ where, data }) => { const r = find(S.eq, where); Object.assign(r, data); return r; } },
    workOrder: { create: async ({ data }) => { const r = { id: 'j' + ++S.n, status: 'OPEN', cost: 0, openedAt: new Date(), ...data }; S.jobs.push(r); if (r.kind === 'PLANNED') { /* the database clock trigger is covered in SQL */ } return r; }, findFirst: async ({ where }) => find(S.jobs, where), findMany: async () => S.jobs, updateMany: upd(S.jobs) },
  };
  const db = { run: async (t, w) => w(tx), runAudited: async (t, u, w, a) => { const r = await w(tx); S.audited.push(a.action); return r; } };
  const numbers = { issue: async (_tx, _t, key) => ({ number: key + '-' + ++S.n }) };
  return { S, svc: new Svc.MaintenanceService(db, numbers) };
}
const boss = { tenantId: 'T', userId: 'boss' };

test('equipment needs a real location and a past last-service date', async () => {
  const w = world();
  await assert.rejects(() => w.svc.createEquipment(boss, { name: 'Oven', type: 'Oven', warehouseId: 'nope', everyDays: 90 }), /Location not found/);
  await assert.rejects(() => w.svc.createEquipment(boss, { name: 'Oven', type: 'Oven', warehouseId: 'w1', everyDays: 90, lastServiceOn: new Date(Date.now() + 30 * day).toISOString().slice(0, 10) }), /future/);
  const e = await w.svc.createEquipment(boss, { name: ' Oven ', type: 'Oven', warehouseId: 'w1', everyDays: 90 }); assert.equal(e.name, 'Oven'); assert.ok(e.code.startsWith('EQUIPMENT'));
});
test('a breakdown takes the machine down; starting the job makes it servicing; finishing makes it run again', async () => {
  const w = world();
  const e = await w.svc.createEquipment(boss, { name: 'Mixer', type: 'Mixer', warehouseId: 'w1', everyDays: 60 });
  const j = await w.svc.reportBreakdown({ tenantId: 'T', userId: 'clerk' }, { equipmentId: e.id, title: 'Motor will not start' });
  assert.equal(j.kind, 'BREAKDOWN'); assert.equal(j.priority, 'HIGH'); assert.equal(j.openedBy, 'clerk');
  assert.equal((await w.svc.equipment('T'))[0].status, 'DOWN');
  await assert.rejects(() => w.svc.completeWorkOrder(boss, j.id, { cost: 10 }), /Start the job/);
  await w.svc.startWorkOrder(boss, j.id); assert.equal((await w.svc.equipment('T'))[0].status, 'SERVICING');
  await assert.rejects(() => w.svc.startWorkOrder(boss, j.id), /Only an open job/);
  const done = await w.svc.completeWorkOrder(boss, j.id, { cost: 40.5, notes: ' Replaced the motor ' });
  assert.equal(done.status, 'DONE'); assert.equal(String(done.cost), '40.5'); assert.equal(done.notes, 'Replaced the motor'); assert.equal(done.doneBy, 'boss');
  assert.equal((await w.svc.equipment('T'))[0].status, 'RUNNING');
  await assert.rejects(() => w.svc.cancelWorkOrder(boss, j.id, { reason: 'x' }), /cannot be cancelled/);
  await assert.rejects(() => w.svc.updateWorkOrder(boss, j.id, { notes: 'late' }), /cannot be changed/);
});
test('only one planned service can be open on a machine, and retired equipment takes no jobs', async () => {
  const w = world();
  const e = await w.svc.createEquipment(boss, { name: 'Proofer', type: 'Proofer', warehouseId: 'w1', everyDays: 90 });
  await w.svc.openWorkOrder(boss, { equipmentId: e.id, kind: 'PLANNED', title: 'Service' });
  await assert.rejects(() => w.svc.openWorkOrder(boss, { equipmentId: e.id, kind: 'PLANNED', title: 'Again' }), /already has a planned service/);
  await w.svc.openWorkOrder(boss, { equipmentId: e.id, kind: 'BREAKDOWN', title: 'Door stuck' });
  await assert.rejects(() => w.svc.updateEquipment(boss, e.id, { isActive: false }), /open jobs/);
  const r = world(); const e2 = await r.svc.createEquipment(boss, { name: 'Old', type: 'Oven', warehouseId: 'w1', everyDays: 30 });
  await r.svc.updateEquipment(boss, e2.id, { isActive: false });
  await assert.rejects(() => r.svc.reportBreakdown(boss, { equipmentId: e2.id, title: 'x' }), /not in use/);
  await assert.rejects(() => r.svc.updateEquipment(boss, e2.id, {}), /Nothing to change/);
});
test('cancelling needs the job to be live, and changing a live job keeps its status', async () => {
  const w = world();
  const e = await w.svc.createEquipment(boss, { name: 'Slicer', type: 'Slicer', warehouseId: 'w1', everyDays: 90 });
  const j = await w.svc.openWorkOrder(boss, { equipmentId: e.id, kind: 'PLANNED', title: 'Service' });
  const u = await w.svc.updateWorkOrder(boss, j.id, { priority: 'LOW', notes: ' parts ordered ' }); assert.equal(u.priority, 'LOW'); assert.equal(u.notes, 'parts ordered'); assert.equal(u.status, 'OPEN');
  await assert.rejects(() => w.svc.updateWorkOrder(boss, j.id, {}), /Nothing to change/);
  const c = await w.svc.cancelWorkOrder(boss, j.id, { reason: ' Not needed ' }); assert.equal(c.status, 'CANCELLED'); assert.equal(c.cancelReason, 'Not needed');
  await assert.rejects(() => w.svc.startWorkOrder(boss, j.id), /Only an open job/);
});
test('planning due services opens one planned job per due machine and is safe to run twice', async () => {
  const w = world();
  const old = new Date(Date.now() - 100 * day).toISOString().slice(0, 10), fresh = new Date(Date.now() - 5 * day).toISOString().slice(0, 10);
  const a = await w.svc.createEquipment(boss, { name: 'A', type: 'Oven', warehouseId: 'w1', everyDays: 90, lastServiceOn: old });
  await w.svc.createEquipment(boss, { name: 'B', type: 'Oven', warehouseId: 'w1', everyDays: 90, lastServiceOn: fresh });
  await w.svc.createEquipment(boss, { name: 'C', type: 'Oven', warehouseId: 'w1', everyDays: 90 });
  const first = await w.svc.planDueServices(boss); assert.equal(first.created, 2); assert.ok(first.jobs.every((j) => j.kind === 'PLANNED'));
  assert.ok(first.jobs.find((j) => j.equipmentId === a.id).dueOn);
  assert.equal((await w.svc.planDueServices(boss)).created, 0);
});
test('attention lists overdue, soon, down and servicing machines', async () => {
  const w = world();
  const iso = (n) => new Date(Date.now() - n * day).toISOString().slice(0, 10);
  await w.svc.createEquipment(boss, { name: 'Overdue', type: 'Oven', warehouseId: 'w1', everyDays: 90, lastServiceOn: iso(120) });
  await w.svc.createEquipment(boss, { name: 'Soon', type: 'Oven', warehouseId: 'w1', everyDays: 90, lastServiceOn: iso(85) });
  const d = await w.svc.createEquipment(boss, { name: 'Broken', type: 'Oven', warehouseId: 'w1', everyDays: 90, lastServiceOn: iso(10) });
  await w.svc.reportBreakdown(boss, { equipmentId: d.id, title: 'Burner out' });
  const a = await w.svc.attention('T');
  assert.deepEqual([a.overdue.map((x) => x.name), a.dueSoon.map((x) => x.name), a.down.map((x) => x.name), a.openJobs], [['Overdue'], ['Soon'], ['Broken'], 1]);
});
test('equipment is set up by managers, any signed-in user can report a breakdown, and every change is audited', () => {
  const c = fs.readFileSync(path.join(root, 'src/maintenance/maintenance.controller.ts'), 'utf8');
  assert.match(c, /const SETUP[^\n]*OWNER[^\n]*ADMIN[^\n]*MANAGER/);
  assert.match(c, /@Post\('equipment'\) @Roles\(\.\.\.SETUP\)/); assert.match(c, /@Post\('breakdowns'\) @Roles\(\.\.\.ALL\)/); assert.match(c, /@Post\('work-orders\/:id\/complete'\) @Roles\(\.\.\.SETUP\)/);
  const s = fs.readFileSync(path.join(root, 'src/maintenance/maintenance.service.ts'), 'utf8');
  assert.equal((s.match(/runAudited\(/g) || []).length, 9);
});

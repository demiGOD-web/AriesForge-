// Manufacturing planning and production reports, against in-memory stand-ins (the real database is not exercised here).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');

class Dec { constructor(v) { this.s = String(v?.s ?? v); } toString() { return this.s; } toFixed(k = 6) { return Number(this.s).toFixed(k); } }
const enums = (...v) => Object.fromEntries(v.map((x) => [x, x]));
const stubs = {
  '@nestjs/common': nestCommon,
  '@prisma/client': { Prisma: { Decimal: Dec }, ItemKind: enums('MATERIAL', 'PRODUCT'), RecipeKind: enums('PRODUCT', 'SUB_RECIPE'), LotQuality: enums('RELEASED'), LotSource: {}, StockMovementType: {} },
};
const planningMod = () => loadTs('src/production/planning.service.ts', stubs);
const reportsMod = () => loadTs('src/production/reports.service.ts', stubs);
const wrap = (tx) => ({ run: (_t, f) => f(tx), runAudited: (_t, _u, f) => f(tx) });

function world() {
  const plans = [];
  const warehouse = { id: 'w1', code: 'BAK-01', name: 'Bakery' };
  const where = (row, w) => Object.entries(w).every(([k, v]) => (v && v.in ? v.in.includes(row[k]) : row[k] === v));
  const tx = {
    warehouse: { findFirst: async ({ where: w }) => (w.tenantId === 't1' && w.id === 'w1' ? warehouse : null) },
    product: {
      findFirst: async ({ where: w }) => ({ bread: { id: 'bread', kind: 'PRODUCT' }, flour: { id: 'flour', kind: 'MATERIAL' } })[w.id] ?? null,
      findMany: async () => [{ id: 'flour', name: 'Flour', unit: 'kg', tracksLots: false }, { id: 'milk', name: 'Milk', unit: 'L', tracksLots: true }],
    },
    productVariant: { findMany: async () => [] },
    productionPlan: {
      create: async ({ data }) => { const r = { id: 'p' + (plans.length + 1), status: 'DRAFT', createdAt: new Date(), ...data }; plans.push(r); return r; },
      findFirst: async ({ where: w }) => plans.find((p) => where(p, w)) ?? null,
      findMany: async ({ where: w }) => plans.filter((p) => where(p, w)).map((p) => ({ ...p, runs: [], warehouse, product: { id: 'bread', name: 'Bread', unit: 'each' }, variant: null })),
      updateMany: async ({ where: w, data }) => { const hit = plans.filter((p) => where(p, w)); hit.forEach((p) => Object.assign(p, data)); return { count: hit.length }; },
    },
    recipe: { findMany: async () => [{ id: 'r1', productId: 'bread', variantId: null, isActive: true }] },
    stockLot: { findMany: async () => [
      { id: 'good', quality: 'RELEASED', expiryAt: new Date('2999-01-01') },
      { id: 'old', quality: 'RELEASED', expiryAt: new Date('2000-01-01') },
      { id: 'held', quality: 'HOLD', expiryAt: null },
    ] },
  };
  const recipes = { loadGraph: async () => new Map([['r1', { id: 'r1', batchQty: 100000000n, lines: [{ materialId: 'flour', qty: 20000000n }, { materialId: 'milk', qty: 5000000n }] }]]) };
  const ledger = { onHand: async () => '30', lotBalances: async () => new Map([['good', 3000000n], ['old', 9000000n], ['held', 9000000n]]) };
  let n = 0;
  const { PlanningService } = planningMod();
  return { plans, service: new PlanningService(wrap(tx), recipes, ledger, { issue: async () => ({ number: 'PLN-' + ++n }) }) };
}
const n6 = (...v) => v.map((x) => Number(x));
const make = (s, qty = 100) => s.create('t1', 'u1', { warehouseId: 'w1', productId: 'bread', qty, dueDate: '2027-01-02' });

test('a plan is only made for a finished product at a known location', async () => {
  const { service } = world();
  await assert.rejects(service.create('t1', 'u1', { warehouseId: 'nope', productId: 'bread', qty: 1, dueDate: '2027-01-01' }), /Location not found/);
  await assert.rejects(service.create('t1', 'u1', { warehouseId: 'w1', productId: 'flour', qty: 1, dueDate: '2027-01-01' }), /finished product/);
  await assert.rejects(service.create('t2', 'u1', { warehouseId: 'w1', productId: 'bread', qty: 1, dueDate: '2027-01-01' }), /Location not found/, 'another company');
});

test('status moves one way and closed plans stay closed', async () => {
  const { service } = world();
  const p = await make(service);
  await assert.rejects(service.setStatus('t1', 'u1', p.id, 'COMPLETED'), /cannot be changed/);
  for (const s of ['PLANNED', 'IN_PROGRESS', 'COMPLETED']) await service.setStatus('t1', 'u1', p.id, s);
  await assert.rejects(service.setStatus('t1', 'u1', p.id, 'CANCELLED'), /cannot be changed/);
  await assert.rejects(service.setStatus('t2', 'u1', p.id, 'PLANNED'), /not found/);
});

test('requirements are combined across plans before comparing with usable stock', async () => {
  const { service } = world();
  await make(service); await make(service);
  const o = await service.overview('t1');
  assert.equal(Number(o.plans[0].materials.find((m) => m.name === 'Flour').shortage), 0, 'one plan alone fits');
  const flour = o.combined.find((m) => m.materialId === 'flour');
  assert.deepEqual(n6(flour.need, flour.available, flour.shortage), [40, 30, 10]);
  const milk = o.combined.find((m) => m.materialId === 'milk');
  assert.equal(Number(milk.available), 3, 'expired and held lots do not count');
  assert.equal(Number(milk.shortage), 7);
});

const run = (id, at, qtyOut, plannedQty, lines = []) => ({ id, warehouseId: 'w1', productId: 'bread', variantId: null, producedAt: new Date(at), qtyOut, plannedQty, rejectedQty: '1', product: { name: 'Bread' }, variant: null, warehouse: { name: 'Bakery' }, lines });
const line = (actual) => ({ materialId: 'flour', plannedQty: '2', actualQty: actual, unitCost: '10', material: { name: 'Flour', unit: 'kg' } });
function reports(runs) {
  const { ReportsService } = reportsMod();
  return new ReportsService(wrap({ productionRun: { findMany: async ({ where: w, skip, take }) => runs.filter((r) => r.producedAt >= w.producedAt.gte && r.producedAt < w.producedAt.lt).slice(skip, skip + take) } }));
}

test('consumption: totals, previous period, and more than one page of runs', async () => {
  const runs = [run('old', '2026-12-30T10:00:00Z', '1', null, [line('4')])];
  for (let i = 0; i < 501; i++) runs.push(run('n' + i, '2026-12-31T10:00:00Z', '1', null, [line('3')]));
  const r = await reports(runs).consumption('t1', { from: '2026-12-31T00:00:00Z', to: '2027-01-01T00:00:00Z' });
  assert.equal(r.runCount, 501);
  const [row] = r.rows;
  assert.deepEqual(n6(row.usedQty, row.cost, row.plannedCost, row.previousQty, row.previousCost), [1503, 15030, 10020, 4, 40]);
});

test('yield: runs without a planned quantity are not counted as over-production', async () => {
  const r = await reports([run('a', '2026-12-31T08:00:00Z', '90', '100'), run('b', '2026-12-31T09:00:00Z', '500', null)])
    .yield('t1', { from: '2026-12-01T00:00:00Z', to: '2027-01-01T00:00:00Z' });
  const [row] = r.rows;
  assert.deepEqual(n6(row.plannedQty, row.goodOfPlannedQty, row.goodQty, row.unplannedRuns), [100, 90, 590, 1]);
});

test('report periods are bounded', () => {
  assert.throws(() => reports([]).yield('t1', { from: '2027-01-01', to: '2026-01-01' }), /after its start/);
  assert.throws(() => reports([]).consumption('t1', { from: '2020-01-01', to: '2026-01-01' }), /one year/);
});

test('wiring: routes are role-guarded and the new table has RLS, export and migration SQL', () => {
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const c = read('src/production/planning.controller.ts');
  for (const route of ["@Post()", "@Patch(':id/status')"]) {
    const l = c.split('\n').find((x) => x.includes(route));
    assert.match(l, /@Roles\(UserRole\.OWNER, UserRole\.ADMIN, UserRole\.MANAGER\)/, route);
  }
  assert.ok(read('prisma/security/rls-template/tenant_policies.sql').includes("'ProductionPlan'"));
  assert.ok(read('src/tenant/company-export.service.ts').includes("'ProductionPlan'"));
  for (const f of ['prisma/migrations/0000_baseline/migration.sql', 'prisma/docs/upgrade-production-plans.sql']) assert.match(read(f), /CREATE TABLE "ProductionPlan"/);
});

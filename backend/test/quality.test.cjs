// Quality and food safety: the rules as sums, and the service against in-memory stand-ins.
// Database rules are in test/sql/quality-guards.sql.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const M = loadTs('src/quality/quality-math.ts', {});
const day = 86_400_000;
const NOW = Date.UTC(2026, 5, 15, 12);

test('a reading on the limit is within it, one beyond is not, and no reading cannot be judged', () => {
  const l = { min: 75, max: null };
  assert.equal(M.withinLimits(75, l), true); assert.equal(M.withinLimits(74.99, l), false); assert.equal(M.withinLimits(null, l), null);
  assert.equal(M.withinLimits(5, { min: 0, max: 5 }), true); assert.equal(M.withinLimits(5.01, { min: 0, max: 5 }), false);
  assert.equal(M.withinLimits(NaN, l), null);
});
test('how many checks a control point should have in 30 days', () => {
  assert.equal(M.requiredChecks('PER_BATCH', 30), null); assert.equal(M.requiredChecks('DAILY', 30), 30);
  assert.equal(M.requiredChecks('PER_SHIFT', 30), 90); assert.equal(M.requiredChecks('WEEKLY', 30), 4); assert.equal(M.requiredChecks('MONTHLY', 30), 1);
});
test('a control point is flagged for unverified failures first, then for thin monitoring', () => {
  const pass = { result: 'PASS', verifiedAt: null }, fail = { result: 'FAIL', verifiedAt: null }, seen = { result: 'FAIL', verifiedAt: new Date() };
  assert.equal(M.ccpStatus({ isActive: true, frequency: 'DAILY' }, [fail, ...Array(29).fill(pass)]).key, 'unverified');
  assert.equal(M.ccpStatus({ isActive: true, frequency: 'DAILY' }, [seen, ...Array(29).fill(pass)]).key, 'ok');
  assert.equal(M.ccpStatus({ isActive: true, frequency: 'DAILY' }, Array(10).fill(pass)).key, 'low');
  assert.equal(M.ccpStatus({ isActive: false, frequency: 'DAILY' }, []).key, 'retired');
  assert.equal(M.ccpStatus({ isActive: true, frequency: 'PER_BATCH' }, []).key, 'ok');
});
test('a cold unit is overdue after its interval, and an open excursion comes first', () => {
  const at = (h) => new Date(NOW - h * 3_600_000);
  assert.equal(M.unitStatus('DAILY', null, NOW).key, 'none');
  assert.equal(M.unitStatus('DAILY', { loggedAt: at(25), result: 'IN_RANGE', resolvedAt: null }, NOW).key, 'ok');
  assert.equal(M.unitStatus('DAILY', { loggedAt: at(27), result: 'IN_RANGE', resolvedAt: null }, NOW).key, 'overdue');
  assert.equal(M.unitStatus('HOURLY', { loggedAt: at(3), result: 'IN_RANGE', resolvedAt: null }, NOW).key, 'overdue');
  assert.equal(M.unitStatus('DAILY', { loggedAt: at(1), result: 'EXCURSION', resolvedAt: null }, NOW).key, 'excursion');
  assert.equal(M.unitStatus('DAILY', { loggedAt: at(1), result: 'EXCURSION', resolvedAt: new Date() }, NOW).key, 'ok');
});
test('an instrument is usable only while in calibration', () => {
  const i = { status: 'ACTIVE', intervalDays: 90 };
  const ago = (d) => new Date(NOW - d * day);
  assert.deepEqual([M.instrumentState(i, null, NOW).key, M.instrumentState(i, null, NOW).usable], ['never', false]);
  assert.equal(M.instrumentState(i, ago(10), NOW).key, 'ok');
  assert.equal(M.instrumentState(i, ago(80), NOW).key, 'due'); assert.equal(M.instrumentState(i, ago(80), NOW).usable, true);
  assert.equal(M.instrumentState(i, ago(91), NOW).key, 'overdue'); assert.equal(M.instrumentState(i, ago(91), NOW).usable, false);
  assert.equal(M.instrumentState({ ...i, status: 'OUT_OF_SERVICE' }, ago(1), NOW).key, 'out-of-service');
  assert.equal(M.instrumentState({ ...i, status: 'RETIRED' }, ago(1), NOW).usable, false);
});
test('weight limits from a percentage or an absolute tolerance, and the sample verdict', () => {
  const pct = { declaredNetWeight: 500, toleranceType: 'PCT', toleranceValue: 3, sampleSize: 5, acceptNumber: 0, unit: 'g' };
  assert.deepEqual(M.specLimits(pct), { target: 500, lower: 485, upper: 515, unit: 'g' });
  assert.deepEqual(M.specLimits({ ...pct, toleranceType: 'ABS', toleranceValue: 10 }), { target: 500, lower: 490, upper: 510, unit: 'g' });
  const good = M.evaluateSample(pct, [500, 498, 503, 510, 489]);
  assert.equal(good.pass, true); assert.equal(good.defects, 0); assert.equal(good.mean, 500); assert.equal(good.sampleOk, true);
  const bad = M.evaluateSample(pct, [500, 480, 503, 510, 489]);
  assert.equal(bad.pass, false); assert.equal(bad.defects, 1);
  assert.equal(M.evaluateSample({ ...pct, acceptNumber: 1 }, [500, 480, 503, 510, 489]).pass, true);
  assert.equal(M.evaluateSample(pct, [500, 500]).sampleOk, false, 'a sample smaller than the plan says so');
  assert.equal(M.evaluateSample(pct, []), null);
});

// ---- the service ----
class Dec { constructor(v) { this.s = String(v); } toString() { return this.s; } }
const stable = new Map();
const nest = new Proxy({}, { get: (_t, name) => { if (name === '__esModule') return undefined; if (!stable.has(name)) stable.set(name, name === 'Injectable' ? nestCommon.Injectable : class extends Error { constructor(m) { super(m); this.name = String(name); } }); return stable.get(name); } });
const Svc = loadTs('src/quality/quality.service.ts', { '@nestjs/common': nest, '@prisma/client': { Prisma: { Decimal: Dec } }, '../database/tenant-prisma.service': { TenantPrismaService: class {} }, './quality-math': M });
const num = (v) => Number(String(v));
function world() {
  const S = { ccp: { id: 'c1', tenantId: 'T', isActive: true, limitMin: new Dec('75'), limitMax: null, frequency: 'PER_BATCH' }, unit: { id: 'u1', tenantId: 'T', isActive: true, minC: new Dec('0'), maxC: new Dec('5'), frequency: 'DAILY' }, checks: [], logs: [], audited: [], instr: { id: 'i1', tenantId: 'T', status: 'ACTIVE', intervalDays: 90 }, cals: [], n: 0 };
  const find = (list, where) => list.find((x) => x.id === where.id) ?? null;
  const tx = {
    warehouse: { findFirst: async () => ({ id: 'w' }) },
    ccpPoint: { findFirst: async ({ where }) => (where.id === 'c1' ? S.ccp : null) },
    ccpCheck: { create: async ({ data }) => { const r = { id: 'k' + ++S.n, ...data }; S.checks.push(r); return r; }, findFirst: async ({ where }) => find(S.checks, where), findFirstOrThrow: async ({ where }) => find(S.checks, where),
      updateMany: async ({ where, data }) => { const r = find(S.checks, where); if (!r || r.verifiedAt) return { count: 0 }; Object.assign(r, data); return { count: 1 }; } },
    coldUnit: { findFirst: async ({ where }) => (where.id === 'u1' ? S.unit : null) },
    tempLog: { create: async ({ data }) => { const r = { id: 'l' + ++S.n, ...data }; S.logs.push(r); return r; }, findFirst: async ({ where }) => find(S.logs, where), findFirstOrThrow: async ({ where }) => find(S.logs, where),
      updateMany: async ({ where, data }) => { const r = find(S.logs, where); if (!r || r.resolvedAt) return { count: 0 }; Object.assign(r, data); return { count: 1 }; } },
    instrument: { findFirst: async ({ where }) => (where.id === 'i1' ? S.instr : null), updateMany: async ({ data }) => { Object.assign(S.instr, data); return { count: 1 }; } },
    calibration: { create: async ({ data }) => { const r = { id: 'a' + ++S.n, ...data }; S.cals.push(r); return r; } },
  };
  const db = { run: async (t, w) => w(tx), runAudited: async (t, u, w, a) => { const r = await w(tx); S.audited.push(a.action); return r; } };
  return { S, svc: new Svc.QualityService(db) };
}
const maker = { tenantId: 'T', userId: 'op1', role: 'STAFF' }, boss = { tenantId: 'T', userId: 'boss', role: 'MANAGER' };

test('a reading within the limit is a pass; the server decides, not the caller', async () => {
  const w = world();
  const r = await w.svc.recordCcpCheck(maker, 'c1', { value: 76 });
  assert.equal(r.result, 'PASS'); assert.equal(r.correctiveAction, null); assert.equal(r.checkedBy, 'op1'); assert.deepEqual(w.S.audited, ['CCP_CHECK_RECORDED']);
});
test('a reading outside the limit is a failure and needs the corrective action', async () => {
  const w = world();
  await assert.rejects(() => w.svc.recordCcpCheck(maker, 'c1', { value: 70 }), /say what was done/);
  const r = await w.svc.recordCcpCheck(maker, 'c1', { value: 70, correctiveAction: 'Baked 10 more minutes' });
  assert.equal(r.result, 'FAIL'); assert.equal(r.correctiveAction, 'Baked 10 more minutes');
  assert.equal(w.S.checks.length, 1);
});
test('checks are refused for retired points, unknown points and future dates', async () => {
  const w = world();
  await assert.rejects(() => w.svc.recordCcpCheck(maker, 'nope', { value: 80 }), /not found/);
  await assert.rejects(() => w.svc.recordCcpCheck(maker, 'c1', { value: 80, checkedAt: new Date(Date.now() + 3 * day).toISOString() }), /future/);
  w.S.ccp.isActive = false;
  await assert.rejects(() => w.svc.recordCcpCheck(maker, 'c1', { value: 80 }), /retired/);
});
test('a failure is verified by a second person, once', async () => {
  const w = world();
  const f = await w.svc.recordCcpCheck(maker, 'c1', { value: 70, correctiveAction: 'Rebaked' });
  await assert.rejects(() => w.svc.verifyCcpCheck(maker, f.id), /someone other than/);
  const v = await w.svc.verifyCcpCheck(boss, f.id, ' Seen ');
  assert.equal(v.verifiedBy, 'boss'); assert.equal(v.verifyNote, 'Seen');
  await assert.rejects(() => w.svc.verifyCcpCheck(boss, f.id), /already verified/);
  const p = await w.svc.recordCcpCheck(maker, 'c1', { value: 80 });
  await assert.rejects(() => w.svc.verifyCcpCheck(boss, p.id), /Only a failed check/);
});
test('an excursion needs the action taken and is resolved once', async () => {
  const w = world();
  await assert.rejects(() => w.svc.recordTempReading(maker, 'u1', { tempC: 9 }), /say what was done/);
  const ok = await w.svc.recordTempReading(maker, 'u1', { tempC: 3.5 });
  assert.equal(ok.result, 'IN_RANGE');
  await assert.rejects(() => w.svc.resolveExcursion(boss, ok.id, 'x'), /Only an excursion/);
  const ex = await w.svc.recordTempReading(maker, 'u1', { tempC: 9, action: 'Moved the stock' });
  assert.equal(ex.result, 'EXCURSION');
  const r = await w.svc.resolveExcursion(boss, ex.id, ' Door seal replaced ');
  assert.equal(r.resolution, 'Door seal replaced');
  await assert.rejects(() => w.svc.resolveExcursion(boss, ex.id, 'again'), /already resolved/);
  w.S.unit.isActive = false;
  await assert.rejects(() => w.svc.recordTempReading(maker, 'u1', { tempC: 3 }), /not in use/);
});
test('a failed calibration takes the instrument out of service; a pass puts it back', async () => {
  const w = world();
  await w.svc.recordCalibration(boss, 'i1', { result: 'FAIL', notes: 'Drifts' });
  assert.equal(w.S.instr.status, 'OUT_OF_SERVICE');
  await w.svc.recordCalibration(boss, 'i1', { result: 'PASS', certificateRef: 'CERT-1' });
  assert.equal(w.S.instr.status, 'ACTIVE');
  w.S.instr.status = 'RETIRED';
  await assert.rejects(() => w.svc.recordCalibration(boss, 'i1', { result: 'PASS' }), /retired/);
  await assert.rejects(() => w.svc.recordCalibration(boss, 'nope', { result: 'PASS' }), /not found/);
});
test('limits are checked when a control point or unit is set up', async () => {
  const w = world();
  await assert.rejects(() => w.svc.createCcpPoint(boss, { name: 'x', limitType: 'TEMPERATURE', frequency: 'DAILY' }), /at least one limit/);
  await assert.rejects(() => w.svc.createCcpPoint(boss, { name: 'x', limitType: 'TEMPERATURE', limitMin: 90, limitMax: 80, frequency: 'DAILY' }), /above the upper/);
  await assert.rejects(() => w.svc.createColdUnit(boss, { name: 'x', kind: 'CHILLER', frequency: 'DAILY' }), /at least one limit/);
  await assert.rejects(() => w.svc.createProductSpec(boss, { productId: 'p', declaredNetWeight: 500, unit: 'g', toleranceType: 'PCT', toleranceValue: 101, sampleSize: 5, acceptNumber: 0 }), /at most 100/);
  await assert.rejects(() => w.svc.createProductSpec(boss, { productId: 'p', declaredNetWeight: 500, unit: 'g', toleranceType: 'PCT', toleranceValue: 3, sampleSize: 5, acceptNumber: 6 }), /accept number/);
});
test('a weight check needs a plausible list of weights', () => {
  const w = world();
  for (const bad of [undefined, '', 'a,b', '1,-2', Array(201).fill('1').join(',')]) assert.throws(() => w.svc.checkWeights('T', { productId: 'p', weights: bad }), /1 to 200 weights/);
});

// ---- wiring ----
test('the quality routes: floor staff record, managers set up and verify, every change is audited', () => {
  const c = read('src/quality/quality.controller.ts');
  for (const r of ["@Post('ccp-points/:id/checks') @Roles(...ALL)", "@Post('cold-units/:id/logs') @Roles(...ALL)", "@Post('ccp-points') @Roles(...SETUP)", "@Post('ccp-checks/:id/verify') @Roles(...SETUP)", "@Post('temp-logs/:id/resolve') @Roles(...SETUP)", "@Post('instruments/:id/calibrations') @Roles(...SETUP)", "@Post('specs') @Roles(...SETUP)", "@Get('attention') @Roles(...SETUP)"]) assert.ok(c.includes(r), r);
  const s = read('src/quality/quality.service.ts');
  for (const m of ['createCcpPoint', 'updateCcpPoint', 'recordCcpCheck', 'verifyCcpCheck', 'createColdUnit', 'updateColdUnit', 'recordTempReading', 'resolveExcursion', 'createInstrument', 'updateInstrument', 'recordCalibration', 'createProductSpec']) assert.match(s.slice(s.indexOf(`async ${m}(`)), /runAudited\(/, m);
});
test('the 0024 migration changes triggers and functions only', () => {
  assert.ok(!/CREATE TABLE|CREATE TYPE|ALTER TYPE|ALTER TABLE/i.test(read('prisma/migrations/0024_quality_food_safety/migration.sql').replace(/^--.*$/gm, '')));
});

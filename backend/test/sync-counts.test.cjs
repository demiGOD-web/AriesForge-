// Stock counts sent by devices: schema, migration guards, payload checks, who may do what, and the real services
// (NestJS, Prisma and the database are stubbed).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');

const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const schema = read('prisma/schema.prisma');
const model = (n) => (schema.match(new RegExp(`^model ${n} \\{([\\s\\S]*?)^\\}`, 'm')) || [])[1] || '';

const { parseCountPayload, micro, fromMicro } = loadTs('src/sync/sync-count.parse.ts');
const access = loadTs('src/sync/count-access.ts');
const { SyncCountsService } = loadTs('src/sync/sync-counts.service.ts', { '@nestjs/common': nestCommon });
const { SyncAccessService } = loadTs('src/sync/sync-access.service.ts', { '@nestjs/common': nestCommon });
const policyLib = loadTs('src/sync/count-policy.ts');
const { SyncPolicyService } = loadTs('src/sync/sync-policy.service.ts', { '@nestjs/common': nestCommon });
const { SyncSheetsService } = loadTs('src/sync/sync-sheets.service.ts', { '@nestjs/common': nestCommon });

test('schema: one decision per count, jobs and places per person, all under row-level security', () => {
  const m = model('SyncCountReview');
  for (const f of ['tenantId', 'syncChangeId', 'decision', 'decidedBy', 'decidedAt', 'stockMovementId']) assert.match(m, new RegExp(`^\\s*${f}\\s`, 'm'), f);
  assert.match(m, /syncChangeId\s+String\s+@unique/);
  assert.match(model('TenantMembership'), /jobRole\s+String\?/);
  assert.match(model('MembershipLocation'), /@@unique\(\[membershipId, warehouseId\]\)/);
  const sql = read('prisma/migrations/0000_baseline/migration.sql');
  assert.match(sql, /CREATE TYPE "SyncReviewDecision" AS ENUM \('APPROVED', 'REJECTED', 'RECOUNT'\)/);
  assert.match(sql, /CREATE TABLE "SyncCountReview"/);
  assert.match(sql, /CREATE TABLE "MembershipLocation"/);
  assert.match(sql, /"jobRole" VARCHAR\(40\)/);
  assert.ok(sql.indexOf('CREATE TYPE "SyncReviewDecision"') < sql.indexOf('CREATE TABLE "SyncCountReview"'));
  const rls = read('prisma/security/rls-template/tenant_policies.sql');
  assert.match(rls, /'SyncCountReview'/); assert.match(rls, /'MembershipLocation'/);
  const g = read('prisma/migrations/0015_sync_review_guards/migration.sql');
  assert.ok(!/CREATE TABLE|CREATE TYPE/.test(g));
  assert.match(g, /BEFORE UPDATE ON "SyncCountReview"/); assert.match(g, /BEFORE TRUNCATE ON "SyncCountReview"/);
});

test('controllers: review is checked per person in the service, access management is owner/admin only, the module registers all', () => {
  const c = read('src/sync/sync-counts.controller.ts');
  assert.match(c, /@UseGuards\(JwtAuthGuard, TenantGuard\)/);
  assert.ok(!/@Roles/.test(c), 'no coarse role limit: the job decides');
  const a = read('src/sync/sync-access.controller.ts');
  assert.match(a, /@UseGuards\(JwtAuthGuard, TenantGuard, RolesGuard\)/);
  assert.match(a, /@Roles\(UserRole\.OWNER, UserRole\.ADMIN\)/);
  const m = read('src/sync/sync.module.ts');
  for (const n of ['SyncCountsController', 'SyncAccessController', 'SyncAccessService', 'SyncCountsService']) assert.match(m, new RegExp(n));
  assert.match(read('src/sync/sync.controller.ts'), /@Get\('counts\/mine'\)/);
});

test('payload check accepts a good count and refuses bad codes and quantities', () => {
  const good = { itemCode: 'SD-01', locationCode: 'MAIN', countedQty: 8.5, reference: 'ADJ-00007', countedBy: 'Ada' };
  assert.equal(parseCountPayload(good).ok, true);
  for (const bad of [null, [], 'x', { ...good, itemCode: '' }, { ...good, itemCode: '<script>' }, { ...good, locationCode: undefined },
    { ...good, countedQty: -1 }, { ...good, countedQty: NaN }, { ...good, countedQty: '5' }, { ...good, countedQty: 2e9 }]) {
    assert.equal(parseCountPayload(bad).ok, false, JSON.stringify(bad));
  }
});

test('exact decimal helpers', () => {
  assert.equal(micro('12.5'), 12500000n);
  assert.equal(micro(0.1) + micro(0.2), micro(0.3));
  assert.equal(micro({ toFixed: () => '-3.250000' }), -3250000n);
  assert.equal(fromMicro(-3250000n), '-3.250000');
  assert.equal(fromMicro(5n), '0.000005');
});

test('job roles: the same 15 as the apps, each with the agreed rights', () => {
  assert.equal(access.JOB_ROLES.length, 15);
  const can = (job, cap) => access.accessFor('MANAGER', job, []).caps.has(cap);
  for (const j of ['Bakery Manager', 'Outlet Manager', 'Warehouse Manager', 'Logistics Manager']) { assert.ok(can(j, 'APPROVE'), j); assert.ok(can(j, 'COUNT')); }
  for (const j of ['Supervisor', 'Quality Control', 'Quality Assurance']) { assert.ok(can(j, 'REVIEW') && can(j, 'COUNT')); assert.ok(!can(j, 'APPROVE'), j + ' cannot approve'); }
  assert.ok(can('Finance Officer', 'FINANCE') && can('Finance Officer', 'REVIEW') && !can('Finance Officer', 'COUNT'));
  assert.ok(can('Auditor', 'AUDIT') && !can('Auditor', 'APPROVE') && !can('Auditor', 'FINANCE') && !can('Auditor', 'SETTINGS'));
  assert.ok(can('Procurement Officer', 'REVIEW') && !can('Procurement Officer', 'APPROVE'));
  for (const j of ['Baker', 'Till Operator', 'Delivery Runner']) assert.deepEqual([...access.accessFor('STAFF', j, []).caps], ['COUNT']);
  assert.equal(access.accessFor('MANAGER', 'HR Manager', []).caps.size, 0);
  assert.ok(can('Admin', 'SETTINGS'));
});

test('who sees which places, and the safe defaults', () => {
  const sees = (c, j, places = []) => access.accessFor(c, j, places).allPlaces;
  assert.ok(sees('MANAGER', 'Admin') && sees('MANAGER', 'Finance Officer') && sees('MANAGER', 'Auditor'));
  assert.ok(!sees('MANAGER', 'Outlet Manager', ['w1']));
  const owner = access.accessFor('OWNER', null, []);
  assert.ok(owner.allPlaces && owner.caps.has('APPROVE') && owner.caps.has('SETTINGS'), 'a single owner can run everything');
  assert.equal(access.accessFor('ADMIN', null, []).jobRole, 'Admin');
  assert.equal(access.accessFor('ACCOUNTANT', null, []).jobRole, 'Finance Officer');
  assert.equal(access.accessFor('MANAGER', null, []).caps.size, 0, 'a manager account with no job set has no count rights');
  assert.equal(access.accessFor('MANAGER', 'Not A Job', []).caps.size, 0, 'an unknown job gets nothing');
  assert.equal(access.placeAllowed(access.accessFor('MANAGER', 'Outlet Manager', ['w1']), null), false, 'a count with no matched place is not scoped to anyone');
});

// ---------------- the service, with a stand-in database ----------------
const NOW = Date.now();
const T0 = new Date(NOW - 3600_000);                       // the count was taken an hour ago
const at = (ms) => new Date(T0.getTime() + ms);            // a time relative to the count
const BEFORE = -86400_000, AFTER = 600_000;
const count = (seq, over = {}, by = 'dev-user', when = T0) => ({
  id: `c${seq}`, serverSeq: BigInt(seq), deviceId: 'd1', userId: by, clientTime: when, receivedAt: when,
  payload: { itemCode: 'SD-01', locationCode: 'MAIN', countedQty: 8, reference: `ADJ-${seq}`, countedBy: 'Ada', ...over },
});
const M = (type, qty, when = at(BEFORE)) => ({ movementType: type, quantity: qty, occurredAt: when });

const MEMBERS = () => ({
  mgr: { id: 'm-mgr', role: 'MANAGER', jobRole: 'Outlet Manager', places: ['w1'], user: { firstName: 'Mo', lastName: 'Manager', email: 'mo@x.co' } },
  mgr2: { id: 'm-mgr2', role: 'MANAGER', jobRole: 'Outlet Manager', places: ['w2'], user: { firstName: 'Mia', lastName: 'Two', email: 'mia@x.co' } },
  fin: { id: 'm-fin', role: 'ACCOUNTANT', jobRole: 'Finance Officer', places: [], user: { firstName: 'Fi', lastName: 'Nance', email: 'fi@x.co' } },
  aud: { id: 'm-aud', role: 'STAFF', jobRole: 'Auditor', places: [], user: { firstName: 'Au', lastName: 'Ditor', email: 'au@x.co' } },
  sup: { id: 'm-sup', role: 'STAFF', jobRole: 'Supervisor', places: ['w1'], user: { firstName: 'Su', lastName: 'Pervisor', email: 'su@x.co' } },
  baker: { id: 'm-bak', role: 'STAFF', jobRole: 'Baker', places: ['w1'], user: { firstName: 'Ba', lastName: 'Ker', email: 'ba@x.co' } },
  bare: { id: 'm-bare', role: 'MANAGER', jobRole: null, places: [], user: { firstName: 'No', lastName: 'Job', email: 'nj@x.co' } },
  own: { id: 'm-own', role: 'OWNER', jobRole: null, places: [], user: { firstName: 'Ow', lastName: 'Ner', email: 'ow@x.co' } },
  adm: { id: 'm-adm', role: 'ADMIN', jobRole: null, places: [], user: { firstName: 'Ad', lastName: 'Min', email: 'ad@x.co' } },
});
const who = (id) => ({ userId: id, tenantId: 't1', role: MEMBERS()[id].role });

function world(changes, moves, opts = {}) {
  const reviews = []; const audits = []; const posted = []; const members = MEMBERS(); const placeWrites = [];
  const products = [{ id: 'p1', sku: 'SD-01', name: 'Sourdough', isActive: true, costPrice: 'cost' in opts ? opts.cost : '5' }];
  const warehouses = [{ id: 'w1', code: 'MAIN', name: 'Main bakery', isActive: true }, { id: 'w2', code: 'OUT1', name: 'Outlet 1', isActive: true }];
  const mv = moves.map((m, i) => ({ id: `m${i}`, productId: 'p1', warehouseId: 'w1', ...m }));
  const inList = (f, v) => (f && f.in ? f.in.includes(v) : f === v);
  const memberRow = (k) => ({ id: members[k].id, role: members[k].role, jobRole: members[k].jobRole, locations: members[k].places.map((warehouseId) => ({ warehouseId })) });
  const tx = {
    tenantMembership: {
      findFirst: async ({ where }) => (members[where.userId] ? memberRow(where.userId) : null),
      findMany: async ({ where } = {}) => Object.entries(members).filter(([, m]) => !where || !where.jobRole || m.jobRole === where.jobRole).map(([k, m]) => ({ userId: k, role: m.role, jobRole: m.jobRole, user: m.user, locations: m.places.map((warehouseId) => ({ warehouseId })) })),
      update: async ({ where, data }) => { const k = Object.keys(members).find((x) => members[x].id === where.id); members[k].jobRole = data.jobRole; return {}; },
    },
    membershipLocation: {
      deleteMany: async ({ where }) => { const k = Object.keys(members).find((x) => members[x].id === where.membershipId); members[k].places = []; return {}; },
      createMany: async ({ data }) => { const k = Object.keys(members).find((x) => members[x].id === data[0].membershipId); members[k].places = data.map((d) => d.warehouseId); placeWrites.push(data); return {}; },
    },
    syncChange: {
      findMany: async ({ where, take }) => (where.userId && where.userId.in
        ? changes.filter((c) => where.userId.in.includes(c.userId)).sort((a, b) => Number(b.serverSeq - a.serverSeq)).map((c) => ({ ...c, review: null }))
        : where.NOT ? changes.filter((c) => !where.NOT.userId.in.includes(c.userId)).sort((a, b) => (where.review === null ? Number(a.serverSeq - b.serverSeq) : Number(b.serverSeq - a.serverSeq))).map((c) => ({ ...c, review: reviews.find((r) => r.syncChangeId === c.id) || null })).filter((c) => where.review !== null || !c.review).slice(0, take)
        : where.userId
        ? changes.filter((c) => c.userId === where.userId).sort((a, b) => Number(b.serverSeq - a.serverSeq)).map((c) => ({ ...c, review: reviews.find((r) => r.syncChangeId === c.id) || null }))
        : changes.filter((c) => !reviews.find((r) => r.syncChangeId === c.id))).slice(0, take),
      findFirst: async ({ where }) => { const c = changes.find((x) => x.serverSeq === where.serverSeq); return c ? { ...c, review: reviews.find((r) => r.syncChangeId === c.id) ? { id: 'r' } : null } : null; },
    },
    product: { findMany: async ({ where }) => products.filter((p) => where.sku.in.includes(p.sku)), findFirst: async ({ where }) => products.find((p) => p.sku === where.sku) || null },
    productVariant: { count: async () => (opts && opts.sizedItem ? 1 : 0) },
    warehouse: {
      findMany: async ({ where }) => warehouses.filter((w) => (where.code ? where.code.in.includes(w.code) : where.id ? where.id.in.includes(w.id) : true)),
      findFirst: async ({ where }) => warehouses.find((w) => w.code === where.code) || null,
    },
    stockMovement: {
      findMany: async ({ where }) => mv.filter((m) => inList(where.productId, m.productId) && inList(where.warehouseId, m.warehouseId)),
      create: async ({ data }) => { const m = { id: `new${posted.length}`, ...data, occurredAt: new Date() }; posted.push(m); mv.push(m); return { id: m.id }; },
    },
    syncCountReview: {
      create: async ({ data }) => {
        if (reviews.find((r) => r.syncChangeId === data.syncChangeId)) { const e = new Error('dup'); e.code = 'P2002'; throw e; }
        const r = { id: `rv${reviews.length}`, ...data }; reviews.push(r); return { id: r.id };
      },
    },
    countPolicy: { findUnique: async () => opts.policy || null },
    $queryRaw: async () => [], $executeRaw: async () => 0,
  };
  const db = {
    run: async (t, work) => work(tx),
    runAudited: async (t, actor, work, spec) => { const meta = {}; const r = await work(tx, { set: (x) => Object.assign(meta, x) }); audits.push({ actor, action: spec.action, entity: spec.entityId(r), meta: spec.metadata(r), extra: meta }); return r; },
  };
  return { svc: new SyncCountsService(db), acc: new SyncAccessService(db), reviews, audits, posted, members, placeWrites };
}

test('the difference is measured from the stock at count time, so later sales are kept', async () => {
  // 10 in stock when counted, counted 8 (2 short). Afterwards 3 were sold, so 7 are on the shelf now.
  const w = world([count(1)], [M('OPENING', '10'), M('ISSUE', '3', at(AFTER))]);
  const row = (await w.svc.pending(who('mgr')))[0];
  assert.deepEqual([row.status, row.serverAtCount, row.serverNow, row.change, row.stockMovedSinceCount], ['READY', '10.000000', '7.000000', '-2.000000', true]);
  const r = await w.svc.approve(who('mgr'), '1', {});
  assert.equal(r.change, '-2.000000');
  assert.deepEqual([w.posted[0].movementType, w.posted[0].quantity], ['ISSUE', '2.000000']);
  assert.equal(r.stockNow, '5.000000', '7 on the shelf now, minus the 2 that were missing. Not overwritten to 8.');
  assert.match(w.posted[0].notes, /at count time/);
});

test('a surplus is an adjustment, and equal posts nothing but is still recorded', async () => {
  const w = world([count(1, { countedQty: 12 }), count(2, { countedQty: 10 })], [M('OPENING', '10')]);
  const a = await w.svc.approve(who('mgr'), '1', {});
  assert.equal(a.change, '2.000000'); assert.equal(w.posted[0].movementType, 'ADJUSTMENT');
  const b = await w.svc.approve(who('mgr'), '2', {});     // count 2 was taken before the adjustment of count 1, so it is still equal
  assert.equal(b.stockMovementId, null); assert.equal(w.reviews.length, 2);
});

test('a count that would make stock negative, or is over 7 days old, is blocked and must be recounted', async () => {
  const w = world([count(1, { countedQty: 0 }), count(2, {}, 'dev-user', new Date(NOW - 8 * 86400_000))], [M('OPENING', '10', new Date(NOW - 9 * 86400_000)), M('ISSUE', '10', at(AFTER))]);
  const rows = await w.svc.pending(who('mgr'));
  assert.deepEqual(rows.map((r) => [r.serverSeq, r.status]), [[1, 'BLOCKED'], [2, 'BLOCKED']]);
  assert.match(rows[0].problem, /negative/); assert.match(rows[1].problem, /7 days/);
  await assert.rejects(w.svc.approve(who('mgr'), '1', {}), /ConflictException/);
  await assert.rejects(w.svc.approve(who('mgr'), '2', {}), /ConflictException/);
  assert.equal(w.posted.length, 0);
  await w.svc.recount(who('mgr'), '1', { note: 'count again' });      // sending back is always possible
});

test('a device clock running fast cannot make the snapshot later than when the server received the count', async () => {
  const fast = { ...count(1), clientTime: new Date(NOW + 3600_000), receivedAt: T0 };
  const w = world([fast], [M('OPENING', '10'), M('ISSUE', '4', at(AFTER))]);
  const row = (await w.svc.pending(who('mgr')))[0];
  assert.equal(row.serverAtCount, '10.000000', 'the sale after receipt is not part of the snapshot');
});

test('outlet managers only see and decide counts for their own places; finance and auditors see all', async () => {
  const ch = [count(1), count(2, { locationCode: 'OUT1' }), count(3, { itemCode: 'NOPE' })];
  const w = world(ch, [M('OPENING', '10')]);
  assert.deepEqual((await w.svc.pending(who('mgr'))).map((x) => [x.serverSeq, x.status]), [[1, 'READY'], [3, 'UNMATCHED']], 'MAIN only (the unknown item is for MAIN, so MAIN sees it)');
  assert.deepEqual((await w.svc.pending(who('mgr2'))).map((x) => [x.serverSeq, x.status]), [[2, 'READY']], 'OUT1 only');
  assert.deepEqual((await w.svc.pending(who('fin'))).map((x) => x.serverSeq), [1, 2, 3]);
  assert.deepEqual((await w.svc.pending(who('aud'))).map((x) => x.serverSeq), [1, 2, 3]);
  await assert.rejects(w.svc.approve(who('mgr2'), '1', {}), /ForbiddenException/);
  await assert.rejects(w.svc.reject(who('mgr2'), '1', {}), /ForbiddenException/);
  await assert.rejects(w.svc.recount(who('mgr2'), '1', { note: 'not mine' }), /ForbiddenException/);
  assert.equal(w.posted.length, 0);
  await w.svc.approve(who('mgr'), '1', {});
  await w.svc.approve(who('fin'), '2', {});                           // finance may decide anywhere
  assert.equal(w.posted.length, 2);
});

test('auditors, supervisors, bakers and people with no job can look or send counts but never decide', async () => {
  const w = world([count(1)], [M('OPENING', '10')]);
  assert.equal((await w.svc.pending(who('aud'))).length, 1);
  assert.equal((await w.svc.pending(who('sup'))).length, 1, 'a supervisor can review');
  for (const k of ['aud', 'sup', 'baker', 'bare']) await assert.rejects(w.svc.approve(who(k), '1', {}), /ForbiddenException/, k);
  for (const k of ['baker', 'bare']) await assert.rejects(w.svc.pending(who(k)), /ForbiddenException/, k);
  await assert.rejects(w.svc.reject(who('aud'), '1', {}), /ForbiddenException/);
  assert.equal(w.posted.length, 0); assert.equal(w.reviews.length, 0);
});

test('finance, admin and the owner can approve anywhere; nobody approves their own count except the owner', async () => {
  const w = world([count(1), count(2, {}, 'fin'), count(3, {}, 'mgr'), count(4, {}, 'own')], [M('OPENING', '10', at(BEFORE))]);
  await w.svc.approve(who('fin'), '1', {});
  await assert.rejects(w.svc.approve(who('fin'), '2', {}), /ForbiddenException/);
  await assert.rejects(w.svc.approve(who('mgr'), '3', {}), /ForbiddenException/);
  await w.svc.approve(who('adm'), '3', {});
  await w.svc.approve(who('own'), '4', { note: 'checked myself' });
  assert.equal(w.reviews.length, 3);
});

test('a count can be decided once, even by two people', async () => {
  const w = world([count(1)], [M('OPENING', '10')]);
  await w.svc.approve(who('mgr'), '1', {});
  await assert.rejects(w.svc.approve(who('fin'), '1', {}), /ConflictException/);
  await assert.rejects(w.svc.reject(who('fin'), '1', {}), /ConflictException/);
  await assert.rejects(w.svc.approve(who('fin'), '99', {}), /NotFoundException/);
  await assert.rejects(w.svc.approve(who('fin'), '1; DROP TABLE', {}), /BadRequestException/);
});

test('reject posts nothing; recount needs a note and shows the counter what to check', async () => {
  const w = world([count(1, {}, 'ada'), count(2, {}, 'bob')], [M('OPENING', '10')]);
  await w.svc.reject(who('mgr'), '2', { note: 'duplicate' });
  const r = await w.svc.recount(who('mgr'), '1', { note: 'Check the back shelf too' });
  assert.equal(r.decision, 'RECOUNT'); assert.equal(w.posted.length, 0);
  assert.deepEqual(w.audits.map((x) => x.action), ['SYNC_COUNT_REJECTED', 'SYNC_COUNT_RECOUNT']);
  assert.equal((await w.svc.pending(who('mgr'))).length, 0, 'decided counts leave the list');
  const mine = await w.svc.mine({ userId: 'ada', tenantId: 't1', role: 'STAFF' });
  assert.deepEqual(mine.map((x) => [x.serverSeq, x.status, x.note]), [[1, 'RECOUNT', 'Check the back shelf too']]);
});

test('every decision is audited with the person, the change and their job', async () => {
  const w = world([count(1)], [M('OPENING', '10')]);
  await w.svc.approve(who('mgr'), '1', {});
  assert.equal(w.audits[0].actor, 'mgr'); assert.equal(w.audits[0].action, 'SYNC_COUNT_APPROVED');
  assert.equal(w.audits[0].meta.change, '-2.000000'); assert.equal(w.audits[0].extra.job, 'Outlet Manager');
});

test('access management: owner and admin set a person\'s job and places; bad input and privilege grabs are refused', async () => {
  const w = world([], []);
  const list = await w.acc.list(who('own'));
  assert.equal(list.jobRoles.length, 15); assert.equal(list.warehouses.length, 2);
  assert.deepEqual(list.members.find((m) => m.userId === 'mgr').warehouseIds, ['w1']);
  const r = await w.acc.update(who('adm'), 'bare', { jobRole: 'Warehouse Manager', warehouseIds: ['w1', 'w2'] });
  assert.deepEqual([r.jobRole, w.members.bare.places], ['Warehouse Manager', ['w1', 'w2']]);
  await w.acc.update(who('adm'), 'bare', { jobRole: null, warehouseIds: [] });
  assert.deepEqual([w.members.bare.jobRole, w.members.bare.places], [null, []]);
  await assert.rejects(w.acc.update(who('adm'), 'bare', { jobRole: 'Emperor', warehouseIds: [] }), /BadRequestException/);
  await assert.rejects(w.acc.update(who('adm'), 'bare', { jobRole: 'Baker', warehouseIds: ['w9'] }), /BadRequestException/);
  await assert.rejects(w.acc.update(who('adm'), 'ghost', { jobRole: 'Baker', warehouseIds: [] }), /NotFoundException/);
  await assert.rejects(w.acc.update(who('adm'), 'own', { jobRole: 'Baker', warehouseIds: [] }), /ForbiddenException/, 'only the owner can change the owner');
  assert.ok(w.audits.every((a) => a.action === 'SYNC_ACCESS_UPDATED'));
});

// ---------------- limits: small differences and the finance limit ----------------
test('limits: value is |difference| x cost, a limit of 0 is off, an unknown cost fails closed only while a limit is on', () => {
  const L = (small, fin) => ({ smallLimit: micro(small), financeLimit: micro(fin) });
  assert.equal(policyLib.valueOf(micro('-2'), '5'), micro('10'));
  assert.equal(policyLib.valueOf(micro('2'), null), null);
  assert.deepEqual(policyLib.judge(L('0', '0'), micro('999999')), { small: false, needsFinance: false });
  assert.deepEqual(policyLib.judge(L('20', '100'), micro('10')), { small: true, needsFinance: false });
  assert.deepEqual(policyLib.judge(L('20', '100'), micro('20')), { small: true, needsFinance: false }, 'exactly at the limit is still small');
  assert.deepEqual(policyLib.judge(L('20', '100'), micro('100.000001')), { small: false, needsFinance: true });
  assert.deepEqual(policyLib.judge(L('20', '100'), null), { small: false, needsFinance: true });
  assert.deepEqual(policyLib.judge(L('20', '0'), null), { small: false, needsFinance: false });
});

test('limits: with no policy set nothing changes; a manager cannot approve above the finance limit, finance and the owner can', async () => {
  const none = world([count(1)], [M('OPENING', '10')]);
  const r0 = (await none.svc.pending(who('mgr')))[0];
  assert.deepEqual([r0.value, r0.small, r0.needsFinance, r0.canApprove], ['10.000000', false, false, true]);

  const policy = { smallLimit: '20', financeLimit: '5' };      // the difference here is worth 10
  const w = world([count(1), count(2)], [M('OPENING', '10')], { policy });
  const row = (await w.svc.pending(who('mgr')))[0];
  assert.deepEqual([row.small, row.needsFinance, row.canApprove], [true, true, false]);
  assert.equal((await w.svc.pending(who('fin')))[0].canApprove, true);
  await assert.rejects(w.svc.approve(who('mgr'), '1', {}), /ForbiddenException/);
  assert.equal(w.posted.length, 0, 'nothing is posted when the approval is refused');
  await w.svc.approve(who('fin'), '1', {});
  await w.svc.approve(who('own'), '2', {});
  assert.equal(w.reviews.length, 2);
});

test('limits: a product with no cost price needs finance while a finance limit is on', async () => {
  const w = world([count(1)], [M('OPENING', '10')], { policy: { smallLimit: '0', financeLimit: '100' }, cost: null });
  const row = (await w.svc.pending(who('mgr')))[0];
  assert.deepEqual([row.value, row.needsFinance, row.canApprove], [null, true, false]);
  await assert.rejects(w.svc.approve(who('mgr'), '1', {}), /ForbiddenException/);
});

test('limits: only owner/admin set them; bad numbers and a small limit above the finance limit are refused; changes are audited', async () => {
  const saved = []; const audits = [];
  const tx = { countPolicy: { findUnique: async () => ({ smallLimit: '3', financeLimit: '9' }), upsert: async (a) => { saved.push(a); return {}; } } };
  const db = { run: async (t, f) => f(tx), runAudited: async (t, actor, f, spec) => { const r = await f(tx, { set() {} }); audits.push({ actor, action: spec.action, meta: spec.metadata(r) }); return r; } };
  const svc = new SyncPolicyService(db); const p = { userId: 'adm', tenantId: 't1', role: 'ADMIN' };
  assert.deepEqual(await svc.get(p), { smallLimit: 3, financeLimit: 9 });
  await svc.set(p, { smallLimit: 5, financeLimit: 50 });
  assert.equal(saved[0].where.tenantId, 't1'); assert.equal(audits[0].action, 'SYNC_COUNT_POLICY_UPDATED');
  await assert.rejects(svc.set(p, { smallLimit: 60, financeLimit: 50 }), /BadRequestException/);
  const ctl = read('src/sync/sync-policy.controller.ts');
  assert.match(ctl, /@Roles\(UserRole\.OWNER, UserRole\.ADMIN\)/); assert.match(ctl, /@Throttle/);
  const dto = read('src/sync/dto/policy.dto.ts');
  assert.match(dto, /@Min\(0\)/); assert.match(dto, /maxDecimalPlaces: 6/);
});

test('schema: limits and count sheets are tenant tables under row-level security, created in the baseline', () => {
  for (const n of ['CountPolicy', 'CountSheet', 'CountSheetLine']) {
    assert.match(model(n), /^\s*tenantId\s/m, n);
    assert.match(read('prisma/security/rls-template/tenant_policies.sql'), new RegExp(`'${n}'`), n);
    assert.match(read('prisma/migrations/0000_baseline/migration.sql'), new RegExp(`CREATE TABLE "${n}"`), n);
  }
});

// ---------------- count sheets ----------------
function sheetWorld(changes = []) {
  const sheets = []; const lines = []; const audits = [];
  const members = MEMBERS();
  const prods = [{ id: 'p1', sku: 'SD-01', name: 'Sourdough' }, { id: 'p2', sku: 'RL-02', name: 'Roll' }];
  const whs = { w1: { id: 'w1', code: 'MAIN', name: 'Main bakery' }, w2: { id: 'w2', code: 'OUT1', name: 'Outlet 1' } };
  const tx = {
    tenantMembership: { findMany: async ({ where } = {}) => Object.entries(members).filter(([, m]) => !where || !where.jobRole || m.jobRole === where.jobRole).map(([k, m]) => ({ userId: k, jobRole: m.jobRole, user: m.user })), findFirst: async ({ where }) => (members[where.userId] ? { id: members[where.userId].id, jobRole: members[where.userId].jobRole, locations: members[where.userId].places.map((warehouseId) => ({ warehouseId })) } : null) },
    warehouse: { findFirst: async ({ where }) => whs[where.id] || null, findMany: async ({ where }) => Object.values(whs).filter((x) => !where.id || where.id.in.includes(x.id)) },
    product: { findMany: async ({ where }) => prods.filter((x) => where.id.in.includes(x.id)) },
    stockMovement: { findMany: async ({ where }) => (where.warehouseId === 'w1' ? [{ productId: 'p1' }, { productId: 'p2' }] : []) },
    countSheet: {
      count: async () => sheets.filter((s) => s.status === 'OPEN').length,
      create: async ({ data }) => { const s = { id: `s${sheets.length + 1}`, status: 'OPEN', createdAt: new Date(NOW - 1000), ...data }; sheets.push(s); return { id: s.id }; },
      findFirst: async ({ where }) => sheets.find((s) => s.id === where.id) || null,
      update: async ({ where, data }) => { Object.assign(sheets.find((s) => s.id === where.id), data); return {}; },
      findMany: async ({ where }) => sheets
        .filter((s) => !where.warehouseId && !where.OR && !where.assignedTo ? true : where.assignedTo ? s.assignedTo === where.assignedTo : where.OR ? where.OR.some((o) => (o.warehouseId ? o.warehouseId.in.includes(s.warehouseId) : s.assignedTo === o.assignedTo)) : true)
        .map((s) => ({ ...s, warehouse: whs[s.warehouseId], lines: lines.filter((l) => l.sheetId === s.id).map((l) => ({ product: prods.find((x) => x.id === l.productId) })) })),
    },
    countSheetLine: { createMany: async ({ data }) => { lines.push(...data); return {}; } },
    syncChange: { findMany: async () => changes },
  };
  const db = { run: async (t, f) => f(tx), runAudited: async (t, actor, f, spec) => { const r = await f(tx, { set() {} }); audits.push({ actor, action: spec.action }); return r; } };
  return { svc: new SyncSheetsService(db), sheets, lines, audits };
}
const due = new Date(NOW + 86400_000).toISOString();

test('sheets: a manager creates one for their own place; a baker, a supervisor and another place are refused', async () => {
  const w = sheetWorld();
  const r = await w.svc.create(who('mgr'), { warehouseId: 'w1', title: 'Weekly count', dueDate: due, assignedTo: 'baker' });
  assert.equal(r.lines, 2, 'with no products named, it uses the products that have stock at that place');
  await assert.rejects(w.svc.create(who('baker'), { warehouseId: 'w1', title: 'x', dueDate: due }), /ForbiddenException/);
  await assert.rejects(w.svc.create(who('sup'), { warehouseId: 'w1', title: 'x', dueDate: due }), /ForbiddenException/, 'a supervisor reviews but does not manage sheets');
  await assert.rejects(w.svc.create(who('mgr'), { warehouseId: 'w2', title: 'x', dueDate: due }), /ForbiddenException/, 'not their place');
  await assert.rejects(w.svc.create(who('mgr'), { warehouseId: 'w1', title: 'x', dueDate: due, assignedTo: 'ghost' }), /BadRequestException/);
  await assert.rejects(w.svc.create(who('mgr'), { warehouseId: 'w1', title: 'x', dueDate: 'soon' }), /BadRequestException/);
  await assert.rejects(w.svc.create(who('mgr'), { warehouseId: 'w1', title: 'x', dueDate: due, productIds: ['p1', 'nope'] }), /BadRequestException/);
  const empty = await w.svc.create(who('fin'), { warehouseId: 'w1', title: 'Finance spot check', dueDate: due, productIds: ['p1'] });
  assert.equal(empty.lines, 1);
  await assert.rejects(w.svc.create(who('fin'), { warehouseId: 'w2', title: 'Empty place', dueDate: due }), /BadRequestException/, 'a place with no stock has nothing to count');
  assert.deepEqual(w.audits.map((a) => a.action), ['COUNT_SHEET_CREATED', 'COUNT_SHEET_CREATED']);
});

test('sheets: progress is read from the counts that arrived, and each person sees only what is theirs', async () => {
  const w = sheetWorld([{ payload: { itemCode: 'SD-01', locationCode: 'MAIN', countedQty: 4, reference: 'CNT-1' }, receivedAt: new Date(NOW) }]);
  await w.svc.create(who('mgr'), { warehouseId: 'w1', title: 'Weekly count', dueDate: due, assignedTo: 'baker' });
  const mine = await w.svc.list(who('baker'));
  assert.equal(mine.length, 1);
  assert.deepEqual([mine[0].total, mine[0].counted, mine[0].missing.map((m) => m.sku), mine[0].overdue], [2, 1, ['RL-02'], false]);
  assert.equal((await w.svc.list(who('mgr'))).length, 1);
  assert.equal((await w.svc.list(who('mgr2'))).length, 0, 'a manager of another place does not see it');
  assert.equal((await w.svc.list(who('aud'))).length, 1, 'an auditor sees every place');
  assert.equal((await w.svc.list(who('bare'))).length, 0, 'someone with no job and nothing assigned sees nothing');
  w.sheets[0].dueDate = new Date(NOW - 1000);
  assert.equal((await w.svc.list(who('mgr')))[0].overdue, true, 'past due with items still missing');
});

test('sheets: the create form lists only the places the person may use, and nothing for people who cannot create', async () => {
  const w = sheetWorld();
  assert.deepEqual(await w.svc.options(who('baker')), { places: [], people: [] });
  assert.deepEqual((await w.svc.options(who('mgr'))).places.map((x) => x.id), ['w1']);
});

test('sheets: closing needs approval rights for that place; closing twice is harmless', async () => {
  const w = sheetWorld();
  await w.svc.create(who('mgr'), { warehouseId: 'w1', title: 'Weekly count', dueDate: due });
  await assert.rejects(w.svc.close(who('baker'), 's1'), /ForbiddenException/);
  await assert.rejects(w.svc.close(who('mgr2'), 's1'), /ForbiddenException/);
  await assert.rejects(w.svc.close(who('mgr'), 'nope'), /NotFoundException/);
  assert.equal((await w.svc.close(who('mgr'), 's1')).status, 'CLOSED');
  assert.equal((await w.svc.close(who('mgr'), 's1')).status, 'CLOSED');
  const ctl = read('src/sync/sync-sheets.controller.ts');
  assert.match(ctl, /JwtAuthGuard, TenantGuard/); assert.equal((ctl.match(/@Throttle/g) || []).length, 5);
});

// ---------------- auditor spot checks and the overview ----------------
test('an auditor\'s count is a spot check: it never waits for approval and cannot be approved, and it is compared with the server and the regular count', async () => {
  const regular = count(1, { countedQty: 9, reference: 'R-1' }, 'baker', at(-120_000));
  const spotCount = count(2, { countedQty: 7, reference: 'A-1', countedBy: 'Au' }, 'aud', T0);
  const w = world([regular, spotCount], [M('OPENING', '10')]);
  const waiting = await w.svc.pending(who('mgr'));
  assert.deepEqual(waiting.map((r) => r.serverSeq), [1], 'only the regular count waits for approval');
  await assert.rejects(w.svc.approve(who('own'), '2', {}), /BadRequestException/);
  await assert.rejects(w.svc.reject(who('own'), '2', {}), /BadRequestException/);
  await assert.rejects(w.svc.recount(who('own'), '2', { note: 'again please' }), /BadRequestException/);
  assert.equal(w.posted.length, 0, 'a spot check posts nothing');
  const rows = await w.svc.spotChecks(who('mgr'));
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].counted, rows[0].serverAtCount, rows[0].difference, rows[0].matches], [7, '10.000000', '-3.000000', false]);
  assert.deepEqual([rows[0].lastRegular.counted, rows[0].lastRegular.decision], [9, 'WAITING']);
  await assert.rejects(w.svc.spotChecks(who('baker')), /ForbiddenException/);
  assert.equal((await w.svc.spotChecks(who('mgr2'))).length, 0, 'a manager of another place does not see it');
  assert.equal((await w.svc.spotChecks(who('aud'))).length, 1, 'auditors see every place');
});

test('a spot check that matches the server is marked as matching', async () => {
  const w = world([count(1, { countedQty: 10 }, 'aud')], [M('OPENING', '10')]);
  assert.equal((await w.svc.spotChecks(who('fin')))[0].matches, true);
});

test('the overview needs a job that can see counts, and counts waiting and sheets per place', async () => {
  const w = sheetWorld([
    { payload: { itemCode: 'SD-01', locationCode: 'MAIN', countedQty: 4, reference: 'CNT-1' }, receivedAt: new Date(NOW), userId: 'baker', review: null },
    { payload: { itemCode: 'RL-02', locationCode: 'MAIN', countedQty: 4, reference: 'CNT-2' }, receivedAt: new Date(NOW - 5000), userId: 'baker', review: { id: 'r' } },
    { payload: { itemCode: 'RL-02', locationCode: 'MAIN', countedQty: 4, reference: 'A-1' }, receivedAt: new Date(NOW + 5000), userId: 'aud', review: null },
  ]);
  await w.svc.create(who('mgr'), { warehouseId: 'w1', title: 'Weekly count', dueDate: due, assignedTo: 'baker' });
  await assert.rejects(w.svc.overview(who('baker')), /ForbiddenException/);
  const rows = await w.svc.overview(who('mgr'));
  assert.equal(rows.length, 1, 'a manager sees only their own place');
  assert.deepEqual([rows[0].warehouse.code, rows[0].waitingForReview, rows[0].openSheets, rows[0].itemsTotal], ['MAIN', 1, 1, 2]);
  assert.equal(rows[0].lastCountAt.getTime(), NOW, 'the auditor\'s later spot check is not a regular count');
  assert.equal(rows[0].itemsCounted, 2, 'both items were counted by a regular counter; the auditor does not count');
  assert.equal((await w.svc.overview(who('fin'))).length, 2, 'finance sees every place');
  const ctl = read('src/sync/sync-sheets.controller.ts');
  assert.match(ctl, /@Get\('overview'\)/);
  assert.match(read('src/sync/sync-counts.controller.ts'), /@Get\('spot-checks'\)/);
});

test('a count for an item that has sizes is refused instead of being posted against "no size"', async () => {
  const w = world([count(1)], [M('OPENING', '10')], { sizedItem: true });
  await assert.rejects(w.svc.approve(who('mgr'), '1', {}), /has sizes/);
  assert.equal(w.posted.length, 0, 'nothing was posted');
});

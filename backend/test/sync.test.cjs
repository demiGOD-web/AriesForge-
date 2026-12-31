// Offline sync log: schema, migration guards and the real SyncService (NestJS, Prisma and the database are stubbed).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');

const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const schema = read('prisma/schema.prisma');
const model = (n) => (schema.match(new RegExp(`^model ${n} \\{([\\s\\S]*?)^\\}`, 'm')) || [])[1] || '';
const enumVals = (n) => ((schema.match(new RegExp(`^enum ${n} \\{([\\s\\S]*?)^\\}`, 'm')) || [])[1] || '').split('\n').map((l) => l.trim()).filter((l) => /^[A-Z_]+$/.test(l));

test('schema: the log is per company, idempotent per device and ordered by a server position', () => {
  const c = model('SyncChange');
  for (const f of ['tenantId', 'serverSeq', 'deviceId', 'deviceSeq', 'userId', 'entityType', 'entityId', 'op', 'payload', 'clientTime']) assert.match(c, new RegExp(`^\\s*${f}\\s`, 'm'), f);
  assert.match(c, /@@unique\(\[tenantId, deviceId, deviceSeq\]\)/, 'a retried push cannot create a second row');
  assert.match(c, /@@unique\(\[tenantId, serverSeq\]\)/);
  assert.match(model('SyncCounter'), /tenantId\s+String\s+@id/);
  assert.match(model('Tenant'), /syncChanges SyncChange\[\]/);
});

test('schema enums, the DTO lists and the baseline SQL agree', () => {
  const dto = read('src/sync/dto/push-sync.dto.ts');
  const list = (name) => [...(dto.match(new RegExp(`${name} = \\[([^\\]]*)\\]`)) || [, ''])[1].matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]);
  assert.deepEqual(list('SYNC_ENTITY_TYPES'), enumVals('SyncEntityType'));
  assert.deepEqual(list('SYNC_OPS'), enumVals('SyncOp'));
  const sql = read('prisma/migrations/0000_baseline/migration.sql');
  assert.match(sql, /CREATE TABLE "SyncChange"/);
  assert.match(sql, /CREATE TABLE "SyncCounter"/);
  assert.match(sql, /CREATE UNIQUE INDEX "SyncChange_tenantId_deviceId_deviceSeq_key"/);
  assert.ok(sql.indexOf('CREATE TYPE "SyncEntityType"') < sql.indexOf('CREATE TABLE "SyncChange"'), 'enum before the table that uses it');
});

test('both sync tables are under tenant row-level security', () => {
  const sql = read('prisma/security/rls-template/tenant_policies.sql');
  assert.match(sql, /'SyncChange','SyncCounter'/);
});

test('migration 0014 holds only guards: no edits to the log, no truncate, a counter that only goes up', () => {
  const sql = read('prisma/migrations/0014_sync_log_guards/migration.sql');
  assert.ok(!/CREATE TABLE|CREATE TYPE/.test(sql));
  assert.match(sql, /BEFORE UPDATE ON "SyncChange"/);
  assert.match(sql, /BEFORE TRUNCATE ON "SyncChange"/);
  assert.match(sql, /BEFORE UPDATE ON "SyncCounter"/);
  assert.match(sql, /can only increase/);
});

test('the controller needs a signed-in company member and is rate limited', () => {
  const c = read('src/sync/sync.controller.ts');
  assert.match(c, /@UseGuards\(JwtAuthGuard, TenantGuard\)/);
  assert.equal((c.match(/@Throttle\(/g) || []).length, 3);   // push, pull, counts/mine
  assert.match(read('src/app.module.ts'), /SyncModule\]/);
});

// ---------- SyncService behaviour ----------
const { SyncService } = loadTs('src/sync/sync.service.ts', {
  '@nestjs/common': nestCommon, '../database/tenant-prisma.service': { TenantPrismaService: class {} },
  './dto/push-sync.dto': { MAX_PAYLOAD_BYTES: 16384 },
});

function world() {
  const rows = []; const audits = []; const calls = []; let last = 0;
  const tx = {
    syncChange: {
      findFirst: async ({ where }) => { const r = rows.find((x) => x.deviceId === where.deviceId); return r ? { userId: r.userId } : null; },
      findMany: async ({ where, take, select }) => {
        let out = rows.filter((r) => (where.deviceId?.not ? r.deviceId !== where.deviceId.not : where.deviceId ? r.deviceId === where.deviceId : true)
          && (!where.deviceSeq || where.deviceSeq.in.includes(r.deviceSeq))
          && (!where.serverSeq || (r.serverSeq > where.serverSeq.gt && r.serverSeq <= where.serverSeq.lte)));
        out = out.sort((a, b) => Number(a.serverSeq - b.serverSeq));
        const pick = (r) => (select ? Object.fromEntries(Object.keys(select).map((k) => [k, r[k]])) : { ...r });
        return (take ? out.slice(0, take) : out).map(pick);
      },
      createMany: async ({ data }) => { rows.push(...data.map((d) => ({ ...d }))); return { count: data.length }; },
    },
    syncCounter: { findUnique: async () => (last ? { lastSeq: BigInt(last) } : null) },
    $queryRaw: async (strings, ...values) => { assert.match(strings.join('?'), /INSERT INTO "SyncCounter"[\s\S]*ON CONFLICT[\s\S]*RETURNING "lastSeq"/); last += values[1]; return [{ lastSeq: BigInt(last) }]; },
  };
  const db = {
    run: async (tenantId, work) => { calls.push(tenantId); assert.ok(tenantId); return work(tx); },
    runAudited: async (tenantId, actor, work, spec) => {
      calls.push(tenantId); const meta = {}; const r = await work(tx, { set: (x) => Object.assign(meta, x) });
      audits.push({ tenantId, actor, action: typeof spec.action === 'function' ? spec.action(r) : spec.action, entityType: spec.entityType, meta }); return r;
    },
  };
  return { svc: new SyncService(db), rows, audits, calls, counter: () => last };
}
const P = { userId: 'u1', tenantId: 't1', role: 'STAFF' };
const D1 = '11111111-1111-4111-8111-111111111111', D2 = '22222222-2222-4222-8222-222222222222';
const entry = (n, extra = {}) => ({ deviceSeq: n, entityType: 'SALE', entityId: `R-${n}`, op: 'CREATE', payload: { total: n * 10 }, clientTime: new Date(Date.now() - 1000).toISOString(), ...extra });

test('push: stores new changes with consecutive server positions, in the caller\'s company, and audits it', async () => {
  const w = world();
  const r = await w.svc.push(P, { deviceId: D1, entries: [entry(2), entry(1), entry(3)] });
  assert.deepEqual(r, { accepted: 3, duplicates: 0, serverSeq: 3 });
  assert.deepEqual(w.rows.map((x) => [x.deviceSeq, Number(x.serverSeq), x.tenantId, x.userId]), [[1, 1, 't1', 'u1'], [2, 2, 't1', 'u1'], [3, 3, 't1', 'u1']]);
  assert.equal(w.audits[0].action, 'SYNC_PUSH'); assert.equal(w.audits[0].tenantId, 't1'); assert.equal(w.audits[0].actor, 'u1');
});

test('push: sending the same batch again (a retry after a dropped connection) changes nothing', async () => {
  const w = world();
  await w.svc.push(P, { deviceId: D1, entries: [entry(1), entry(2)] });
  const again = await w.svc.push(P, { deviceId: D1, entries: [entry(1), entry(2)] });
  assert.deepEqual(again, { accepted: 0, duplicates: 2, serverSeq: 0 });
  assert.equal(w.rows.length, 2); assert.equal(w.counter(), 2);
  assert.equal(w.audits[1].action, 'SYNC_PUSH_NOOP');
});

test('push: a partly repeated batch stores only the new changes', async () => {
  const w = world();
  await w.svc.push(P, { deviceId: D1, entries: [entry(1), entry(2)] });
  const r = await w.svc.push(P, { deviceId: D1, entries: [entry(2), entry(3), entry(4)] });
  assert.deepEqual(r, { accepted: 2, duplicates: 1, serverSeq: 4 });
  assert.deepEqual(w.rows.map((x) => Number(x.serverSeq)), [1, 2, 3, 4]);
});

test('push: a device id cannot be used by a second user', async () => {
  const w = world();
  await w.svc.push(P, { deviceId: D1, entries: [entry(1)] });
  await assert.rejects(w.svc.push({ ...P, userId: 'u2' }, { deviceId: D1, entries: [entry(2)] }), /ForbiddenException/);
  assert.equal(w.rows.length, 1);
});

test('push: refuses repeated numbers in one request, oversized payloads and times in the future, and stores nothing', async () => {
  const w = world();
  await assert.rejects(w.svc.push(P, { deviceId: D1, entries: [entry(1), entry(1)] }), /BadRequestException/);
  await assert.rejects(w.svc.push(P, { deviceId: D1, entries: [entry(1, { payload: { blob: 'x'.repeat(20000) } })] }), /BadRequestException/);
  await assert.rejects(w.svc.push(P, { deviceId: D1, entries: [entry(1, { clientTime: new Date(Date.now() + 3 * 86400000).toISOString() })] }), /BadRequestException/);
  assert.equal(w.rows.length, 0); assert.equal(w.counter(), 0);
});

test('pull: gives a device the other devices\' changes in order, never its own, and pages with a cursor', async () => {
  const w = world();
  await w.svc.push(P, { deviceId: D1, entries: [entry(1), entry(2)] });
  await w.svc.push({ ...P, userId: 'u2' }, { deviceId: D2, entries: [entry(1), entry(2), entry(3)] });
  const first = await w.svc.pull(P, { deviceId: D1, since: 0, limit: 2 });
  assert.deepEqual(first.entries.map((e) => e.serverSeq), [3, 4]);
  assert.equal(first.hasMore, true); assert.equal(first.nextSince, 4);
  assert.ok(first.entries.every((e) => e.deviceId === D2) && !('userId' in first.entries[0]));
  const second = await w.svc.pull(P, { deviceId: D1, since: first.nextSince, limit: 2 });
  assert.deepEqual(second.entries.map((e) => e.serverSeq), [5]);
  assert.equal(second.hasMore, false); assert.equal(second.nextSince, 5);
});

test('pull: when only the device\'s own changes are new, the cursor still moves forward and nothing is sent', async () => {
  const w = world();
  await w.svc.push(P, { deviceId: D1, entries: [entry(1), entry(2)] });
  const r = await w.svc.pull(P, { deviceId: D1, since: 0 });
  assert.deepEqual(r, { entries: [], nextSince: 2, hasMore: false });
  assert.deepEqual(await w.svc.pull(P, { deviceId: D1, since: 2 }), { entries: [], nextSince: 2, hasMore: false });
  assert.deepEqual(await world().svc.pull(P, { deviceId: D1 }), { entries: [], nextSince: 0, hasMore: false });
});

test('every database call runs inside the caller\'s own company context', async () => {
  const w = world();
  await w.svc.push(P, { deviceId: D1, entries: [entry(1)] });
  await w.svc.pull(P, { deviceId: D2 });
  assert.deepEqual([...new Set(w.calls)], ['t1']);
});

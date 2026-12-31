// Customer relations: the pipeline rules as sums, and the service against in-memory stand-ins.
// Database rules are in test/sql/crm-guards.sql.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');
const M = loadTs('src/crm/crm-math.ts', {});
const day = 86_400_000;

test('phones written differently match; short numbers are not compared', () => {
  assert.equal(M.phoneKey('+1 (555) 010-0123'), M.phoneKey('0555 0100123'.replace(/^0555 /, '555 ')) );
  assert.equal(M.phoneKey('12345'), null); assert.equal(M.phoneKey(null), null);
  assert.equal(M.phoneKey('+44 20 7946 0958'), '794609580'.length === 9 ? M.phoneKey('020-7946-0958') : null);
});
test('duplicates: same email, same phone, same name; a different company keeps two same-named people apart', () => {
  const others = [{ id: 'a', name: 'Ann Lee', company: 'Sweet Co', email: 'ann@x.com', phone: '+1 555 0100 123' }, { id: 'b', name: 'Bob', company: null, email: null, phone: null }];
  assert.equal(M.findDuplicates({ id: '', name: 'Someone', email: ' ANN@x.com ' }, others)[0].why, 'same email');
  assert.equal(M.findDuplicates({ id: '', name: 'Someone', phone: '555-0100-123' }, others)[0].why, 'same phone');
  assert.equal(M.findDuplicates({ id: '', name: ' ann  LEE ', company: 'Sweet Co' }, others)[0].why, 'same name');
  assert.equal(M.findDuplicates({ id: '', name: 'Ann Lee', company: 'Other Ltd' }, others).length, 0);
  assert.equal(M.findDuplicates({ id: '', name: 'Zed' }, others).length, 0);
});
test('stage moves: won only by converting, lost needs a reason, reopening is allowed', () => {
  assert.match(M.checkMove('NEW', 'WON'), /converting/);
  assert.match(M.checkMove('WON', 'NEW'), /cannot change/);
  assert.match(M.checkMove('NEW', 'LOST', '  '), /why/);
  assert.equal(M.checkMove('NEW', 'LOST', 'Too expensive'), null);
  assert.equal(M.checkMove('LOST', 'CONTACTED'), null);
  assert.match(M.checkMove('NEW', 'CONTACTED', 'x'), /only for a lost/);
  assert.match(M.checkMove('NEW', 'NEW'), /already/);
});
test('the pipeline weights open value by stage and reports the win rate', () => {
  const t = new Date();
  const s = M.pipelineSummary([{ stage: 'NEW', value: 100, updatedAt: t }, { stage: 'PROPOSAL', value: '200', updatedAt: t }, { stage: 'QUALIFIED', value: null, updatedAt: t }, { stage: 'WON', value: 50, updatedAt: t }, { stage: 'LOST', value: 10, updatedAt: t }, { stage: 'LOST', value: 0, updatedAt: t }]);
  assert.equal(s.openCount, 3); assert.equal(s.openValue, 300); assert.equal(s.forecast, 10 + 150);
  assert.equal(s.winRate, 33.3); assert.equal(M.pipelineSummary([]).winRate, null);
});
test('a lead goes stale after 30 days, and a passed follow-up date comes first', () => {
  const now = Date.UTC(2026, 5, 15);
  assert.equal(M.leadWatch({ stage: 'NEW', value: 0, updatedAt: new Date(now - 31 * day) }, now), 'stale');
  assert.equal(M.leadWatch({ stage: 'NEW', value: 0, updatedAt: new Date(now - 29 * day) }, now), null);
  assert.equal(M.leadWatch({ stage: 'NEW', value: 0, updatedAt: new Date(now), nextAt: new Date(now - day) }, now), 'follow-up due');
  assert.equal(M.leadWatch({ stage: 'WON', value: 0, updatedAt: new Date(now - 90 * day) }, now), null);
  assert.equal(M.isOverdue({ status: 'OPEN', dueAt: new Date(now - 1) }, now), true); assert.equal(M.isOverdue({ status: 'DONE', dueAt: new Date(now - 1) }, now), false);
});

class Dec { constructor(v) { this.s = String(v); } toString() { return this.s; } }
const stable = new Map();
const nest = new Proxy({}, { get: (_t, name) => { if (name === '__esModule') return undefined; if (!stable.has(name)) stable.set(name, name === 'Injectable' ? nestCommon.Injectable : class extends Error { constructor(m) { super(typeof m === 'string' ? m : m.message); this.body = m; this.name = String(name); } }); return stable.get(name); } });
const Svc = loadTs('src/crm/crm.service.ts', { '@nestjs/common': nest, '@prisma/client': { Prisma: { Decimal: Dec } }, '../database/tenant-prisma.service': { TenantPrismaService: class {} }, '../receivables/receivables-balance': { customerBalance: async () => 0n }, './crm-math': M });
function world() {
  const S = { leads: [], tasks: [], acts: [], customers: [{ id: 'c1', tenantId: 'T', name: 'Old Customer', email: 'old@x.com', phone: null }], audited: [], n: 0 };
  const match = (r, w) => Object.entries(w).every(([k, v]) => (v && typeof v === 'object' && v.in ? v.in.includes(r[k]) : v && typeof v === 'object' && v.not ? r[k] !== v.not : r[k] === v));
  const find = (list, w) => list.find((r) => match(r, w)) ?? null;
  const upd = (list) => async ({ where, data }) => { const rs = list.filter((r) => match(r, where)); rs.forEach((r) => Object.assign(r, data)); return { count: rs.length }; };
  const tx = {
    tenantMembership: { findFirst: async ({ where }) => (where.userId === 'ghost' ? null : { id: 'm' }) },
    customer: { findMany: async () => S.customers, findFirst: async ({ where }) => find(S.customers, where), create: async ({ data }) => { const r = { id: 'c' + ++S.n, ...data }; S.customers.push(r); return r; } },
    crmLead: { findMany: async () => S.leads, findFirst: async ({ where }) => find(S.leads, where), findFirstOrThrow: async ({ where }) => find(S.leads, where), create: async ({ data }) => { const r = { id: 'l' + ++S.n, stage: 'NEW', ...data }; S.leads.push(r); return r; }, updateMany: upd(S.leads) },
    crmTask: { findFirst: async ({ where }) => find(S.tasks, where), findFirstOrThrow: async ({ where }) => find(S.tasks, where), create: async ({ data }) => { const r = { id: 't' + ++S.n, status: 'OPEN', ...data }; S.tasks.push(r); return r; }, updateMany: upd(S.tasks) },
    crmActivity: { create: async ({ data }) => { const r = { id: 'a' + ++S.n, ...data }; S.acts.push(r); return r; } },
  };
  const db = { run: async (t, w) => w(tx), runAudited: async (t, u, w, a) => { const r = await w(tx); S.audited.push(a.action); return r; } };
  return { S, svc: new Svc.CrmService(db) };
}
const me = { tenantId: 'T', userId: 'u1', role: 'MANAGER' };

test('a new lead is open, owned by its creator, and starts a log', async () => {
  const w = world();
  const l = await w.svc.createLead(me, { name: ' Ann Lee ', email: 'ANN@x.com', value: 500 });
  assert.equal(l.name, 'Ann Lee'); assert.equal(l.email, 'ann@x.com'); assert.equal(l.ownerId, 'u1'); assert.equal(l.segment, 'Retail');
  assert.equal(w.S.acts.length, 1); assert.equal(w.S.acts[0].isSystem, true); assert.deepEqual(w.S.audited, ['CRM_LEAD_CREATED']);
});
test('a duplicate lead or customer is refused with the matches, unless confirmed', async () => {
  const w = world();
  await w.svc.createLead(me, { name: 'Ann Lee', email: 'ann@x.com' });
  await assert.rejects(() => w.svc.createLead(me, { name: 'Other', email: 'ANN@x.com' }), (e) => e.body.matches[0].kind === 'lead');
  await assert.rejects(() => w.svc.createLead(me, { name: 'Other', email: 'old@x.com' }), (e) => e.body.matches[0].kind === 'customer');
  const ok = await w.svc.createLead(me, { name: 'Other', email: 'old@x.com', allowDuplicate: true });
  assert.ok(ok.id);
});
test('an owner who is not in the company is refused', async () => {
  const w = world();
  await assert.rejects(() => w.svc.createLead(me, { name: 'Zed', ownerId: 'ghost' }), /not an active member/);
});
test('moving a lead: lost needs a reason, reopening clears it, and every move is logged', async () => {
  const w = world();
  const l = await w.svc.createLead(me, { name: 'Ann' });
  await assert.rejects(() => w.svc.moveStage(me, l.id, { stage: 'LOST' }), /why/);
  await assert.rejects(() => w.svc.moveStage(me, l.id, { stage: 'WON' }), /converting/);
  const lost = await w.svc.moveStage(me, l.id, { stage: 'LOST', lostReason: 'Too expensive' });
  assert.equal(lost.stage, 'LOST'); assert.equal(lost.lostReason, 'Too expensive'); assert.ok(lost.lostAt);
  const back = await w.svc.moveStage(me, l.id, { stage: 'CONTACTED' });
  assert.equal(back.lostReason, null); assert.equal(back.lostAt, null);
  assert.equal(w.S.acts.length, 3);
});
test('converting creates the customer, moves open tasks, and cannot be done twice', async () => {
  const w = world();
  const l = await w.svc.createLead(me, { name: 'Ann Lee', email: 'ann@x.com' });
  const t = await w.svc.createTask(me, { title: 'Call back', entityType: 'LEAD', entityId: l.id });
  const r = await w.svc.convertLead(me, l.id, {});
  assert.equal(r.lead.stage, 'WON'); assert.equal(r.customer.name, 'Ann Lee'); assert.equal(r.tasksMoved, 1); assert.equal(r.lead.convertedCustomerId, r.customer.id);
  assert.equal(w.S.tasks[0].entityType, 'CUSTOMER'); assert.equal(w.S.tasks[0].entityId, r.customer.id);
  await assert.rejects(() => w.svc.convertLead(me, l.id, {}), /already a customer/);
  await assert.rejects(() => w.svc.updateLead(me, l.id, { notes: 'x' }), /edit the customer/);
});
test('converting asks before duplicating a customer, and can link to the existing one', async () => {
  const w = world();
  const l = await w.svc.createLead(me, { name: 'Somebody', email: 'old@x.com', allowDuplicate: true });
  await assert.rejects(() => w.svc.convertLead(me, l.id, {}), (e) => e.body.matches[0].id === 'c1');
  const r = await w.svc.convertLead(me, l.id, { customerId: 'c1' });
  assert.equal(r.customer.id, 'c1'); assert.equal(r.linkedExisting, true); assert.equal(w.S.customers.length, 1);
  const l2 = await w.svc.createLead(me, { name: 'Again', email: 'old@x.com', allowDuplicate: true });
  const r2 = await w.svc.convertLead(me, l2.id, { createAnyway: true });
  assert.equal(w.S.customers.length, 2); assert.notEqual(r2.customer.id, 'c1');
  await assert.rejects(() => w.svc.convertLead(me, 'nope', {}), /not found/);
});
test('a lost lead is reopened before converting', async () => {
  const w = world();
  const l = await w.svc.createLead(me, { name: 'Ann' });
  await w.svc.moveStage(me, l.id, { stage: 'LOST', lostReason: 'No budget' });
  await assert.rejects(() => w.svc.convertLead(me, l.id, {}), /Reopen/);
});
test('tasks: target must exist, finish once, finished tasks are frozen', async () => {
  const w = world();
  await assert.rejects(() => w.svc.createTask(me, { title: 'x', entityType: 'LEAD', entityId: 'nope' }), /Lead not found/);
  const t = await w.svc.createTask(me, { title: 'Ring', entityType: 'CUSTOMER', entityId: 'c1' });
  const u = await w.svc.updateTask(me, t.id, { title: 'Ring again' }); assert.equal(u.title, 'Ring again');
  await assert.rejects(() => w.svc.updateTask(me, t.id, {}), /Nothing to change/);
  const d = await w.svc.completeTask(me, t.id); assert.equal(d.status, 'DONE'); assert.equal(d.completedBy, 'u1');
  await assert.rejects(() => w.svc.completeTask(me, t.id), /already finished/);
  await assert.rejects(() => w.svc.updateTask(me, t.id, { title: 'z' }), /finished task cannot/);
});
test('an interaction cannot be in the future, and logging touches an open lead', async () => {
  const w = world();
  const l = await w.svc.createLead(me, { name: 'Ann' });
  await assert.rejects(() => w.svc.logActivity(me, { entityType: 'LEAD', entityId: l.id, kind: 'CALL', note: 'x', at: new Date(Date.now() + 3 * day).toISOString() }), /future/);
  const a = await w.svc.logActivity(me, { entityType: 'LEAD', entityId: l.id, kind: 'CALL', note: ' Spoke to Ann ' });
  assert.equal(a.note, 'Spoke to Ann'); assert.equal(a.isSystem, false); assert.equal(a.createdBy, 'u1');
});
test('the CRM is for the office team only, and every change is audited by the service', () => {
  const c = fs.readFileSync(path.join(root, 'src/crm/crm.controller.ts'), 'utf8');
  assert.match(c, /const TEAM[^\n]*OWNER[^\n]*ADMIN[^\n]*MANAGER[^\n]*ACCOUNTANT/); assert.ok(!/UserRole\.STAFF/.test(c));
  const s = fs.readFileSync(path.join(root, 'src/crm/crm.service.ts'), 'utf8');
  assert.equal((s.match(/runAudited\(/g) || []).length, 8);
});

// Behavioural tests for audit coverage. The real TenantPrismaService and the real services run;
// only NestJS, Prisma, bcrypt and the database transaction are stubbed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root, ts } = require('./helpers/load-ts.cjs');

class Decimal {
  constructor(v) { this.v = Number(v?.v ?? v); }
  add(o) { return new Decimal(this.v + new Decimal(o).v); } mul(o) { return new Decimal(this.v * new Decimal(o).v); }
  equals(o) { return this.v === new Decimal(o).v; } isZero() { return this.v === 0; } lte(n) { return this.v <= n; }
  toString() { return String(this.v); }
}
const stubs = {
  '@nestjs/common': nestCommon,
  '@prisma/client': { Prisma: { Decimal }, PrismaClient: class {}, UserRole: { OWNER: 'OWNER', ADMIN: 'ADMIN', MANAGER: 'MANAGER', ACCOUNTANT: 'ACCOUNTANT', STAFF: 'STAFF' } },
  bcrypt: { hash: async () => 'hashed-secret' },
  crypto: require('node:crypto'),
};
const { TenantPrismaService } = loadTs('src/database/tenant-prisma.service.ts', stubs);
const { runWithRequestContext, requestContextMiddleware } = loadTs('src/common/request-context.ts', stubs);

/** A tx whose model methods are supplied per test; records every auditLog.create. */
function harness(models, { failAudit = false } = {}) {
  const audits = []; const queries = [];
  const tx = {
    ...models,
    $queryRaw: async (...a) => { queries.push(a); return []; },
    auditLog: { create: async ({ data }) => { if (failAudit) throw new Error('audit insert failed'); audits.push(data); return data; } },
  };
  const prisma = { $transaction: async fn => fn(tx) };
  return { db: new TenantPrismaService(prisma), audits, queries, tx };
}

// ---------- TenantPrismaService.runAudited ----------
test('runAudited writes one audit row in the same transaction, after the work, with request context', async () => {
  const { db, audits, queries } = harness({});
  const order = [];
  const result = await runWithRequestContext({ ip: '203.0.113.9', userAgent: 'jest' }, () => db.runAudited('t1', 'u1',
    async (_tx, audit) => { order.push('work'); audit.set({ from: 'A' }); return { id: 'e1', n: 5 }; },
    { action: 'THING_DONE', entityType: 'Thing', entityId: r => r.id, metadata: r => ({ n: r.n }) }));
  assert.deepEqual(result, { id: 'e1', n: 5 });
  assert.equal(queries.length, 1, 'tenant context must still be set');
  assert.deepEqual(audits, [{ tenantId: 't1', actorUserId: 'u1', action: 'THING_DONE', entityType: 'Thing', entityId: 'e1', metadata: { from: 'A', n: 5 }, ipAddress: '203.0.113.9', userAgent: 'jest' }]);
});
test('runAudited writes no audit row if the work fails, and fails the operation if the audit insert fails', async () => {
  const a = harness({});
  await assert.rejects(a.db.runAudited('t1', 'u1', async () => { throw new Error('business rule'); }, { action: 'X', entityType: 'X' }), /business rule/);
  assert.equal(a.audits.length, 0);
  const b = harness({}, { failAudit: true });
  await assert.rejects(b.db.runAudited('t1', 'u1', async () => ({ id: 1 }), { action: 'X', entityType: 'X' }), /audit insert failed/);
});
test('runAudited requires an actor and a tenant', async () => {
  const { db } = harness({});
  await assert.rejects(db.runAudited('t1', '', async () => 1, { action: 'X', entityType: 'X' }), /actor user ID/);
  await assert.rejects(db.runAudited('', 'u1', async () => 1, { action: 'X', entityType: 'X' }), /tenant ID/);
});
test('request context middleware captures ip and truncated user agent for the downstream chain', async () => {
  let seen;
  const { getRequestContext } = loadTs('src/common/request-context.ts', stubs);
  await new Promise(resolve => requestContextMiddleware({ ip: '198.51.100.7', headers: { 'user-agent': 'x'.repeat(400) } }, {}, () => { seen = getRequestContext(); setImmediate(resolve); }));
  assert.equal(seen.ip, '198.51.100.7'); assert.equal(seen.userAgent.length, 255);
});

// ---------- coverage: every state-changing route must reach an audited write ----------
function classes(dir) { // class name -> { file, sf }
  const out = {};
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith('.ts')) { const sf = ts.createSourceFile(p, fs.readFileSync(p, 'utf8'), ts.ScriptTarget.ES2021, true); sf.statements.filter(ts.isClassDeclaration).forEach(c => { if (c.name) out[c.name.text] = { file: p, node: c, sf }; }); } } })(dir);
  return out;
}
test('coverage: every POST/PATCH/PUT/DELETE handler calls a service method that writes an audit row', () => {
  const all = classes(path.join(root, 'src'));
  const EXEMPT_CONTROLLERS = new Set(['AuthController']); // auth events use the separate identity plane
  const verbs = new Set(['Post', 'Patch', 'Put', 'Delete']);
  // POST only because the cart travels in the body. It always rolls back, so there is nothing to audit.
  const READ_ONLY_POSTS = new Set(['SalesController.quote']);
  const checked = []; const failures = [];
  for (const [name, c] of Object.entries(all)) {
    if (!name.endsWith('Controller') || EXEMPT_CONTROLLERS.has(name)) continue;
    const ctor = c.node.members.find(ts.isConstructorDeclaration);
    const props = {}; // property -> service class
    ctor?.parameters.forEach(p => { if (p.type) props[p.name.getText(c.sf)] = p.type.getText(c.sf); });
    for (const m of c.node.members.filter(ts.isMethodDeclaration)) {
      const decos = (ts.getDecorators?.(m) ?? m.decorators ?? []).map(d => d.expression.getText(c.sf));
      if (!decos.some(d => verbs.has(d.split('(')[0]))) continue;
      if (READ_ONLY_POSTS.has(`${name}.${m.name.getText(c.sf)}`)) continue;
      const calls = []; (function v(n) { if (ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.expression.getText(c.sf).startsWith('this.')) calls.push(n.expression); ts.forEachChild(n, v); })(m);
      const call = calls.find(x => props[x.expression.getText(c.sf).slice(5)]);
      if (!call) { failures.push(`${name}.${m.name.getText(c.sf)}: no service call found`); continue; }
      const svc = all[props[call.expression.getText(c.sf).slice(5)]]; const method = call.name.text;
      const decl = svc?.node.members.find(x => ts.isMethodDeclaration(x) && x.name.getText(svc.sf) === method);
      if (!decl) { failures.push(`${name}.${m.name.getText(c.sf)} -> ${method}: service method not found`); continue; }
      const text = decl.getText(svc.sf);
      checked.push(`${name}.${m.name.getText(c.sf)} -> ${method}`);
      if (!/runAudited\(|auditLog\.create\(|this\.audit\.record\(/.test(text)) failures.push(`${name}.${m.name.getText(c.sf)} -> ${path.basename(svc.file)}:${method} writes no audit row`);
    }
  }
  assert.deepEqual(failures, []);
  assert.ok(checked.length >= 20, `only ${checked.length} mutating routes found; the scan is probably broken`);
});

// ---------- UsersService ----------
const { UsersService } = loadTs('src/users/users.service.ts', stubs);
test('users: role change audit records previous and new role; creation audit holds no email or password material', async () => {
  const h = harness({ tenant: { findUnique: async () => ({ maxUsers: null }) }, tenantMembership: { count: async () => 3, findUnique: async () => ({ role: 'MANAGER', userId: 'target' }), update: async ({ data }) => ({ tenantId: 't1', userId: 'target', role: data.role }), create: async ({ data }) => data }, user: { findUnique: async () => null, create: async () => ({ id: 'new-user', email: 'jane@acme.test', firstName: 'Jane', lastName: 'Doe', isActive: true }) } });
  const svc = new UsersService(h.db);
  await svc.updateRole('t1', 'target', 'actor', 'OWNER', 'ACCOUNTANT');
  assert.equal(h.audits[0].action, 'USER_ROLE_CHANGED'); assert.equal(h.audits[0].entityId, 'target');
  assert.deepEqual(h.audits[0].metadata, { from: 'MANAGER', to: 'ACCOUNTANT' });
  await svc.create('t1', 'actor', 'OWNER', { email: 'Jane@Acme.test', firstName: 'Jane', lastName: 'Doe', initialPassword: 'a-long-initial-pw', role: 'STAFF' });
  const created = h.audits[1]; assert.equal(created.action, 'USER_CREATED'); assert.equal(created.entityId, 'new-user');
  const blob = JSON.stringify(created); assert.ok(!/jane@acme|a-long-initial-pw|hashed-secret/i.test(blob), blob);
  await svc.deactivate('t1', 'target', 'actor', 'OWNER');
  assert.equal(h.audits[2].action, 'USER_DEACTIVATED');
});
test('users: a rejected role change leaves no audit row', async () => {
  const h = harness({ tenantMembership: { findUnique: async () => ({ role: 'OWNER', userId: 'target' }) } });
  await assert.rejects(new UsersService(h.db).updateRole('t1', 'target', 'actor', 'ADMIN', 'MANAGER'), /owner role cannot be changed/);
  assert.equal(h.audits.length, 0);
});

// ---------- AccountingService.postJournal ----------
const { AccountingService } = loadTs('src/accounting/accounting.service.ts', stubs);
const draft = (extra = {}) => ({ id: 'j1', tenantId: 't1', status: 'DRAFT', journalNumber: 'JRN-1', branchId: 'b1', lines: [{ baseDebit: new Decimal(100), baseCredit: new Decimal(0) }, { baseDebit: new Decimal(0), baseCredit: new Decimal(100) }], ...extra });
function journalModels(row, count = 1) {
  const calls = [];
  return { calls, models: { accountingSetting: { findFirst: async () => null }, journalEntry: { findFirst: async () => row, updateMany: async a => { calls.push(a); return { count }; }, findFirstOrThrow: async () => ({ ...row, status: 'POSTED' }) } } };
}
test('postJournal: compare-and-set from DRAFT, audited with the journal number', async () => {
  const { models, calls } = journalModels(draft()); const h = harness(models);
  await new AccountingService(h.db).postJournal('t1', 'j1', 'u1');
  assert.equal(calls[0].where.status, 'DRAFT'); assert.equal(calls[0].data.status, 'POSTED'); assert.equal(calls[0].data.postedBy, 'u1');
  assert.deepEqual(h.audits.map(a => [a.action, a.entityId, a.metadata.journalNumber]), [['JOURNAL_POSTED', 'j1', 'JRN-1']]);
});
test('postJournal: concurrent post → 409 and no audit; unbalanced/already-posted/missing → rejected and no audit', async () => {
  const raced = journalModels(draft(), 0); const h1 = harness(raced.models);
  await assert.rejects(new AccountingService(h1.db).postJournal('t1', 'j1', 'u1'), /concurrently/); assert.equal(h1.audits.length, 0);
  const unbalanced = harness(journalModels(draft({ lines: [{ baseDebit: new Decimal(100), baseCredit: new Decimal(0) }, { baseDebit: new Decimal(0), baseCredit: new Decimal(90) }] })).models);
  await assert.rejects(new AccountingService(unbalanced.db).postJournal('t1', 'j1', 'u1'), /balance/); assert.equal(unbalanced.audits.length, 0);
  const posted = harness(journalModels(draft({ status: 'POSTED' })).models);
  await assert.rejects(new AccountingService(posted.db).postJournal('t1', 'j1', 'u1'), /Only draft/); assert.equal(posted.audits.length, 0);
  const missing = harness(journalModels(null).models);
  await assert.rejects(new AccountingService(missing.db).postJournal('t1', 'j1', 'u1'), /not found/); assert.equal(missing.audits.length, 0);
});

// ---------- Products / customers: field names only, no PII or values ----------
test('customer update audit lists changed field names, never their values', async () => {
  const { CustomersService } = loadTs('src/customers/customers.service.ts', stubs);
  const h = harness({ customer: { findFirst: async () => ({ id: 'c1' }), update: async () => ({ id: 'c1' }) }, tenantCountry: { findUnique: async () => ({ isActive: true }) } });
  await new CustomersService(h.db).update('t1', 'u1', 'c1', { email: 'secret@pii.test', phone: '555-0100', name: undefined });
  assert.equal(h.audits[0].action, 'CUSTOMER_UPDATED'); assert.deepEqual(h.audits[0].metadata, { changedFields: ['email', 'phone'] });
  assert.ok(!JSON.stringify(h.audits[0]).includes('pii.test'));
});

// ---------- the migration that backs the ledger guards ----------
test('0011 ledger guards: present, trigger-only, and no longer duplicated in the RLS template', () => {
  const sql = fs.readFileSync(path.join(root, 'prisma/migrations/0011_ledger_immutability_guards/migration.sql'), 'utf8');
  for (const t of ['journal_entry_immutable', 'journal_line_immutable', 'stock_movement_immutable', 'audit_log_no_truncate']) assert.match(sql, new RegExp(`CREATE TRIGGER ${t}`));
  assert.doesNotMatch(sql, /CREATE\s+(TABLE|TYPE)/i);
  assert.match(sql, /assert_journal_lines_editable\(OLD\."tenantId", OLD\."journalEntryId"\)/, 'old parent must be checked on UPDATE/DELETE');
  assert.match(sql, /assert_journal_lines_editable\(NEW\."tenantId", NEW\."journalEntryId"\)/, 'new parent must be checked on INSERT/UPDATE');
  assert.match(sql, /line_count < 2 OR debit_total <> credit_total OR debit_total = 0/);
  const tpl = fs.readFileSync(path.join(root, 'prisma/security/rls-template/tenant_policies.sql'), 'utf8');
  assert.doesNotMatch(tpl, /CREATE TRIGGER|CREATE OR REPLACE FUNCTION prevent_/);
});

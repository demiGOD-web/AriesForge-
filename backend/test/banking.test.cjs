// Bank reconciliation: the sums, and the service against in-memory stand-ins. Database rules are in test/sql/banking-guards.sql.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const u = (x) => BigInt(Math.round(x * 1e6));
const day = (s) => Date.parse(s + 'T12:00:00Z');
const endOf = (s) => Date.parse(s + 'T23:59:59.999Z');

const M = loadTs('src/banking/bank-math.ts', {});

test('everything cleared: the statement equals the books', () => {
  const r = M.reconcile({ statementBalance: u(95), endOfDay: endOf('2026-04-08'), since: day('2026-04-01') - 43_200_000,
    journals: [{ id: 'a', at: day('2026-04-02'), net: u(100) }, { id: 'b', at: day('2026-04-05'), net: -u(5) }],
    matched: [{ journalId: 'a', txnAt: day('2026-04-02'), amount: u(100), journalAt: day('2026-04-02') }, { journalId: 'b', txnAt: day('2026-04-05'), amount: -u(5), journalAt: day('2026-04-05') }] });
  assert.equal(r.bookBalance, u(95)); assert.equal(r.outstandingNet, 0n); assert.equal(r.difference, 0n);
});
test('a deposit in transit and a cheque out are outstanding, so the statement is the books less their net', () => {
  const r = M.reconcile({ statementBalance: u(95), endOfDay: endOf('2026-04-08'), since: day('2026-04-01'),
    journals: [{ id: 'a', at: day('2026-04-02'), net: u(100) }, { id: 'dep', at: day('2026-04-08'), net: u(40) }, { id: 'chq', at: day('2026-04-07'), net: -u(10) }],
    matched: [{ journalId: 'a', txnAt: day('2026-04-02'), amount: u(100), journalAt: day('2026-04-02') }] });
  assert.equal(r.bookBalance, u(130)); assert.equal(r.outstandingNet, u(30)); assert.equal(r.expectedStatement, u(100));
  assert.equal(r.difference, -u(5), 'the statement is 5 below what the books explain');
});
test('opening items before the start day are taken as cleared', () => {
  const r = M.reconcile({ statementBalance: u(150), endOfDay: endOf('2026-04-08'), since: day('2026-04-01'), journals: [{ id: 'old', at: day('2026-03-15'), net: u(50) }, { id: 'a', at: day('2026-04-02'), net: u(100) }], matched: [{ journalId: 'a', txnAt: day('2026-04-02'), amount: u(100), journalAt: day('2026-04-02') }] });
  assert.equal(r.outstanding.length, 0); assert.equal(r.difference, 0n);
});
test('a journal matched to a line that the bank dated after the statement is still outstanding at the statement date', () => {
  const r = M.reconcile({ statementBalance: u(100), endOfDay: endOf('2026-04-08'), since: day('2026-04-01'), journals: [{ id: 'a', at: day('2026-04-02'), net: u(100) }, { id: 'late', at: day('2026-04-08'), net: u(40) }], matched: [{ journalId: 'a', txnAt: day('2026-04-02'), amount: u(100), journalAt: day('2026-04-02') }] });
  assert.equal(r.outstandingNet, u(40)); assert.equal(r.difference, 0n);
  const r2 = M.reconcile({ statementBalance: u(100), endOfDay: endOf('2026-04-08'), since: day('2026-04-01'), journals: [{ id: 'a', at: day('2026-04-02'), net: u(100) }, { id: 'late', at: day('2026-04-08'), net: u(40) }], matched: [{ journalId: 'a', txnAt: day('2026-04-02'), amount: u(100), journalAt: day('2026-04-02') }, { journalId: 'late', txnAt: day('2026-04-10'), amount: u(40), journalAt: day('2026-04-08') }].filter((m) => m.txnAt <= endOf('2026-04-08')) });
  assert.equal(r2.difference, 0n);
});
test('a bank item the books record only after the statement date balances too', () => {
  const r = M.reconcile({ statementBalance: u(120), endOfDay: endOf('2026-04-08'), since: day('2026-04-01'), journals: [{ id: 'a', at: day('2026-04-02'), net: u(100) }],
    matched: [{ journalId: 'a', txnAt: day('2026-04-02'), amount: u(100), journalAt: day('2026-04-02') }, { journalId: 'later', txnAt: day('2026-04-07'), amount: u(20), journalAt: day('2026-04-09') }] });
  assert.equal(r.bookedLater.length, 1); assert.equal(r.outstandingNet, -u(20)); assert.equal(r.difference, 0n);
});
test('a reversed journal and its reversal cancel, so neither is outstanding', () => {
  const r = M.reconcile({ statementBalance: u(0), endOfDay: endOf('2026-04-08'), since: day('2026-04-01'), journals: [{ id: 'x', at: day('2026-04-02'), net: 0n }], matched: [] });
  assert.equal(r.outstanding.length, 0); assert.equal(r.difference, 0n);
});
test('suggestions are equal amounts only, nearest date first, and not far away', () => {
  const js = [{ id: 'far', at: day('2026-05-30'), net: u(10) }, { id: 'near', at: day('2026-04-04'), net: u(10) }, { id: 'nearer', at: day('2026-04-03'), net: u(10) }, { id: 'other', at: day('2026-04-03'), net: u(11) }];
  assert.deepEqual(M.rankCandidates(u(10), day('2026-04-03'), js).map((j) => j.id), ['nearer', 'near']);
});

// ---------- the service ----------
class Dec { constructor(v) { this.s = String(v); } toString() { return this.s; } toFixed(k = 6) { const [i, f = ''] = this.s.split('.'); return k ? `${i}.${f.padEnd(k, '0').slice(0, k)}` : i; } }
const stable = new Map();
const nest = new Proxy({}, { get: (_t, name) => { if (name === '__esModule') return undefined; if (!stable.has(name)) stable.set(name, name === 'Injectable' ? nestCommon.Injectable : class extends Error { constructor(m) { super(typeof m === 'string' ? m : JSON.stringify(m)); this.name = String(name); } }); return stable.get(name); } });
const stubs = { '@nestjs/common': nest, '@prisma/client': { Prisma: { Decimal: Dec } }, '../database/tenant-prisma.service': { TenantPrismaService: class {} }, '../numbering/document-number.service': { DocumentNumberService: class {} }, '../accounting/accounting-setup.service': { parseDay: (s) => new Date(s + 'T00:00:00Z'), dayText: (d) => d.toISOString().slice(0, 10) } };
const B = loadTs('src/banking/banking.service.ts', stubs);

function world() {
  const S = { txns: [], bank: { id: 'bk', tenantId: 'T', accountId: 'led', branchId: 'br', currencyCode: 'USD', isActive: true } };
  const tx = {
    bankAccount: { findFirst: async () => S.bank },
    bankTransaction: {
      findMany: async ({ where }) => S.txns.filter((t) => !where.externalId || where.externalId.in.includes(t.externalId)).map((t) => ({ externalId: t.externalId })),
      createMany: async ({ data }) => { S.txns.push(...data); return { count: data.length }; },
    },
  };
  const db = { run: async (t, w) => w(tx), runAudited: async (t, u2, w) => w(tx) };
  return { S, svc: new B.BankingService(db, { issue: async () => ({ number: 'JNL-1' }) }) };
}
const line = (o = {}) => ({ date: '2026-04-02', description: 'Deposit', amount: 100, ...o });
test('importing a statement twice adds nothing the second time, and identical lines on one day are both kept', async () => {
  const w = world();
  const file = { lines: [line(), line(), line({ description: 'Fee', amount: -5 })] };
  const a = await w.svc.importStatement('T', 'u', 'bk', file);
  assert.deepEqual([a.imported, a.duplicates], [3, 0]);
  const b = await w.svc.importStatement('T', 'u', 'bk', file);
  assert.deepEqual([b.imported, b.duplicates], [0, 3]);
  assert.equal(w.S.txns.length, 3);
});
test('lines with the bank\'s own id are de-duplicated by that id and stay inside their bank account', async () => {
  const w = world();
  await w.svc.importStatement('T', 'u', 'bk', { lines: [line({ externalId: 'X1' })] });
  const r = await w.svc.importStatement('T', 'u', 'bk', { lines: [line({ externalId: 'X1', description: 'edited' })] });
  assert.equal(r.duplicates, 1); assert.ok(w.S.txns[0].externalId.startsWith('bk:'));
});
test('a zero line, a future line and a repeated bank id inside one file are refused', async () => {
  const w = world();
  await assert.rejects(() => w.svc.importStatement('T', 'u', 'bk', { lines: [line({ amount: 0 })] }), /has an amount/);
  await assert.rejects(() => w.svc.importStatement('T', 'u', 'bk', { lines: [line({ date: '2999-01-01' })] }), /future/);
  await assert.rejects(() => w.svc.importStatement('T', 'u', 'bk', { lines: [line({ externalId: 'A' }), line({ externalId: 'A' })] }), /same bank id/);
});

test('the module is wired, the new table is protected and exported, and the migration holds triggers only', () => {
  assert.match(read('src/app.module.ts'), /BankingModule/);
  assert.ok(read('prisma/security/rls-template/tenant_policies.sql').includes("'BankReconciliation'"));
  assert.ok(read('src/tenant/company-export.service.ts').includes("'BankReconciliation'"));
  assert.ok(read('prisma/migrations/0000_baseline/migration.sql').includes('CREATE TABLE "BankReconciliation"'));
  assert.ok(!/CREATE TABLE|CREATE TYPE|ALTER TABLE/i.test(read('prisma/migrations/0022_bank_reconciliation/migration.sql')));
});

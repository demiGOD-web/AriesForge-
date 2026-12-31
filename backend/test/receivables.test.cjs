// Customer credit: the sums, and the service against in-memory stand-ins. Database rules are in test/sql/customer-credit-guards.sql.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const u = (x) => BigInt(Math.round(x * 1e6));
const d = (s) => new Date(s + 'T12:00:00Z');

const M = loadTs('src/receivables/receivables-math.ts', {});
const Sales = loadTs('src/sales/sales-math.ts', {});

test('ageing: what is still owed is made of the newest sales, because payments clear the oldest first', () => {
  const a = M.ageing([{ at: d('2026-01-05'), amount: u(100) }, { at: d('2026-03-01'), amount: u(50) }, { at: d('2026-03-20'), amount: u(30) }], u(90), d('2026-03-31'));
  assert.equal(a.current, u(80)); assert.equal(a.days61to90, u(10)); assert.equal(a.over90, 0n);
});
test('ageing buckets: 30 days is current, 31 to 60, 61 to 90, then over 90', () => {
  const at = d('2026-06-30');
  const one = (day) => M.ageing([{ at: d(day), amount: u(10) }], u(10), at);
  assert.equal(one('2026-05-31').current, u(10));
  assert.equal(one('2026-05-30').days31to60, u(10));
  assert.equal(one('2026-05-01').days31to60, u(10));
  assert.equal(one('2026-04-30').days61to90, u(10));
  assert.equal(one('2026-03-31').over90, u(10));
  assert.equal(one('2026-03-01').over90, u(10));
});
test('ageing of nothing owed is empty, and an unexplained remainder shows as the oldest', () => {
  const a = M.ageing([{ at: d('2026-03-01'), amount: u(10) }], 0n, d('2026-03-31'));
  assert.deepEqual(a, { current: 0n, days31to60: 0n, days61to90: 0n, over90: 0n });
  assert.equal(M.ageing([], u(5), d('2026-03-31')).over90, u(5));
});
test('the statement keeps a running balance, with sales before payments on the same day', () => {
  const rows = M.runningStatement([
    { id: 'p1', at: d('2026-03-02'), kind: 'PAYMENT', ref: 'RCP-1', amount: u(30) },
    { id: 's1', at: d('2026-03-02'), kind: 'SALE', ref: 'SAL-1', amount: u(100) },
    { id: 'c1', at: d('2026-03-03'), kind: 'CREDIT_NOTE', ref: 'RTN-1', amount: u(20) },
    { id: 'p1:void', at: d('2026-03-04'), kind: 'PAYMENT_VOIDED', ref: 'RCP-1', amount: u(30) },
  ]);
  assert.deepEqual(rows.map((r) => r.kind), ['SALE', 'PAYMENT', 'CREDIT_NOTE', 'PAYMENT_VOIDED']);
  assert.deepEqual(rows.map((r) => r.balance), [u(100), u(70), u(50), u(80)]);
});

test('a sale on account is for the exact amount and never produces change', () => {
  const r = Sales.settle(u(60), [{ method: 'ACCOUNT', amount: u(60) }], 2);
  assert.equal(r.change, 0n); assert.equal(r.payments[0].method, 'ACCOUNT'); assert.equal(r.payments[0].tendered, u(60));
  assert.throws(() => Sales.settle(u(60), [{ method: 'ACCOUNT', amount: u(70) }], 2), /cannot be more than the amount due/);
});
test('a sale can be split between cash and account', () => {
  const r = Sales.settle(u(60), [{ method: 'ACCOUNT', amount: u(40) }, { method: 'CASH', amount: u(25) }], 2);
  assert.equal(r.change, u(5)); assert.equal(r.payments.find((p) => p.method === 'CASH').amount, u(20));
});
test('sales on account are never counted at the till when a session closes', () => {
  const e = Sales.expectedByMethod({ openingFloat: u(100), payments: [{ method: 'CASH', amount: u(10) }, { method: 'ACCOUNT', amount: u(50) }], refunds: [{ method: 'ACCOUNT', amount: u(5) }], movements: [] });
  assert.deepEqual(e.active, ['CASH']); assert.equal(e.expected.CASH, u(110));
  assert.ok(!Sales.METHODS.includes('ACCOUNT'));
});

// ---- the service ----
class Dec { constructor(v) { this.s = String(v); } toString() { return this.s; } toFixed(k = 6) { const [i, f = ''] = this.s.split('.'); return k ? `${i}.${f.padEnd(k, '0').slice(0, k)}` : i; } }
const stable = new Map();
const nest = new Proxy({}, { get: (_t, name) => { if (name === '__esModule') return undefined; if (!stable.has(name)) stable.set(name, name === 'Injectable' ? nestCommon.Injectable : class extends Error { constructor(m) { super(m); this.name = String(name); } }); return stable.get(name); } });
const stubs = {
  '@nestjs/common': nest, '@prisma/client': { Prisma: { Decimal: Dec } },
  '../database/tenant-prisma.service': { TenantPrismaService: class {} }, '../numbering/document-number.service': { DocumentNumberService: class {} },
  './receivables-balance': { customerBalance: async (tx) => tx.S.owed },
};
const Svc = loadTs('src/receivables/receivables.service.ts', { ...stubs,
  '../sales/sales-math': Sales, '../sync/sync-count.parse': loadTs('src/sync/sync-count.parse.ts', {}), './receivables-math': M });
function world(owed = u(50)) {
  const S = { owed, payments: [], audited: [], locks: 0, n: 0, customer: { id: 'cu1', name: 'Cafe', creditLimit: new Dec('100') } };
  const tx = { S,
    $executeRaw: async () => { S.locks++; },
    customer: { findFirst: async ({ where }) => (where.id === 'cu1' ? S.customer : null), updateMany: async ({ data }) => { S.customer.creditLimit = data.creditLimit; return { count: 1 }; }, findFirstOrThrow: async () => S.customer },
    tenant: { findUnique: async () => ({ baseCurrencyCode: 'USD' }) }, currency: { findUnique: async () => ({ decimalPlaces: 2 }) },
    branch: { findFirst: async () => ({ id: 'br1' }) },
    customerPayment: {
      findFirst: async ({ where }) => S.payments.find((p) => (where.clientRef ? p.clientRef === where.clientRef : p.id === where.id)) ?? null,
      findFirstOrThrow: async ({ where }) => S.payments.find((p) => p.id === where.id),
      create: async ({ data }) => { const p = { id: 'cp' + ++S.n, ...data }; S.payments.push(p); S.owed -= BigInt(Math.round(Number(data.amount.toString()) * 1e6)); return p; },
      updateMany: async ({ where, data }) => { const p = S.payments.find((x) => x.id === where.id && !x.voidedAt); if (!p) return { count: 0 }; Object.assign(p, data); return { count: 1 }; },
    },
  };
  const db = { run: async (t, w) => w(tx), runAudited: async (t, uid, w, a) => { const r = await w(tx); S.audited.push(a.action); return r; } };
  return { S, svc: new Svc.ReceivablesService(db, { issue: async () => ({ number: 'RCP-0000' + (S.n + 1) }) }) };
}
const acct = { tenantId: 'T', userId: 'u1', role: 'ACCOUNTANT' };
const pay = (o = {}) => ({ customerId: 'cu1', method: 'TRANSFER', amount: 20, ...o });

test('a payment is recorded in the base currency, numbered, audited, and takes the branch from the company', async () => {
  const w = world();
  const r = await w.svc.receivePayment(acct, pay());
  assert.equal(r.no, 'RCP-00001'); assert.equal(r.currencyCode, 'USD'); assert.equal(r.branchId, 'br1'); assert.equal(r.amount.toString(), '20.000000');
  assert.deepEqual(w.S.audited, ['CUSTOMER_PAYMENT_RECEIVED']); assert.ok(w.S.locks >= 1, 'the customer account is locked while the payment is checked');
});
test('a payment cannot be more than is owed, nor smaller than the smallest unit, nor in the future, nor carry a card number', async () => {
  const w = world(u(50));
  await assert.rejects(() => w.svc.receivePayment(acct, pay({ amount: 50.01 })), /cannot be more than that/);
  await assert.rejects(() => w.svc.receivePayment(acct, pay({ amount: 10.005 })), /smallest unit/);
  await assert.rejects(() => w.svc.receivePayment(acct, pay({ receivedAt: new Date(Date.now() + 5 * 86400000).toISOString() })), /future/);
  await assert.rejects(() => w.svc.receivePayment(acct, pay({ reference: '4111 1111 1111 1111' })), /card number/);
  await assert.rejects(() => w.svc.receivePayment(acct, pay({ customerId: 'nobody' })), /Customer not found/);
  assert.equal(w.S.payments.length, 0);
  await w.svc.receivePayment(acct, pay({ amount: 50 }));
});
test('sending the same payment twice records it once', async () => {
  const w = world();
  const a = await w.svc.receivePayment(acct, pay({ clientRef: 'pay-ref-0001' }));
  const b = await w.svc.receivePayment(acct, pay({ clientRef: 'pay-ref-0001' }));
  assert.equal(a.id, b.id); assert.equal(w.S.payments.length, 1);
});
test('voiding a payment works once, and the reason is kept', async () => {
  const w = world();
  const p = await w.svc.receivePayment(acct, pay());
  const v = await w.svc.voidCustomerPayment(acct, p.id, ' Entered twice ');
  assert.equal(v.voidReason, 'Entered twice'); assert.equal(v.voidedBy, 'u1');
  await assert.rejects(() => w.svc.voidCustomerPayment(acct, p.id, 'again'), /already voided/);
  await assert.rejects(() => w.svc.voidCustomerPayment(acct, 'nope', 'x'), /Payment not found/);
});
test('the credit limit can be set and switched off, and the answer says what is left', async () => {
  const w = world(u(30));
  const a = await w.svc.setCreditLimit(acct, 'cu1', 200);
  assert.equal(a.creditLimit, '200.000000'); assert.equal(a.available, '170.000000'); assert.equal(a.overLimit, false);
  const b = await w.svc.setCreditLimit(acct, 'cu1', null);
  assert.equal(b.creditLimit, null); assert.equal(b.available, null);
  const c = await w.svc.setCreditLimit(acct, 'cu1', 10);
  assert.equal(c.overLimit, true);
  await assert.rejects(() => w.svc.setCreditLimit(acct, 'nobody', 5), /Customer not found/);
  assert.deepEqual(w.S.audited, ['CUSTOMER_CREDIT_LIMIT_SET', 'CUSTOMER_CREDIT_LIMIT_SET', 'CUSTOMER_CREDIT_LIMIT_SET']);
});

// ---- wiring ----
test('the receivables routes are limited to the right roles and every change is audited', () => {
  const c = read('src/receivables/receivables.controller.ts');
  assert.match(c, /@Get\('customers\/:id\/balance'\) @Roles\(\.\.\.READERS, UserRole\.STAFF\)/, 'the till can read a balance');
  for (const route of ["@Put('customers/:id/credit-limit')", "@Post('payments')", "@Post('payments/:id/void')"]) assert.match(c, new RegExp(route.replace(/[()/:'.]/g, '\\$&') + ' @Roles\\(\\.\\.\\.BOOKKEEPERS\\)'));
  const s = read('src/receivables/receivables.service.ts');
  for (const m of ['setCreditLimit', 'receivePayment', 'voidCustomerPayment']) assert.match(s.slice(s.indexOf(`async ${m}(`)), /runAudited\(/);
});
test('selling on account checks the limit under a lock, and the sale service uses the shared balance sum', () => {
  const s = read('src/sales/sales.service.ts');
  assert.match(s, /custcredit:\$\{tenantId\}:\$\{dto\.customerId\}/); assert.match(s, /availableCredit\(tx, tenantId, dto\.customerId\)/);
  assert.match(s, /refundMethod === 'ACCOUNT'/);
});
test('the 0023 migration changes triggers and functions only', () => {
  const m = read('prisma/migrations/0023_customer_credit/migration.sql').replace(/^--.*$/gm, '');
  assert.ok(!/CREATE TABLE|CREATE TYPE|ALTER TYPE|ALTER TABLE/i.test(m));
});

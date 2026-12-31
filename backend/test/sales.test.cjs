// Step 5: money maths of the till, and the sales / returns / session services against in-memory stand-ins.
// The real database rules are covered by test/sql/sales-guards.sql and test/e2e/api.e2e.mjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');

const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const schema = read('prisma/schema.prisma');
const enumVals = (n) => ((schema.match(new RegExp(`^enum ${n} \\{([\\s\\S]*?)^\\}`, 'm')) || [])[1] || '').split('\n').map((l) => l.trim()).filter((l) => /^[A-Z_]+$/.test(l));
const enums = (n) => Object.fromEntries(enumVals(n).map((v) => [v, v]));

const S12 = 10n ** 12n;
class Dec {
  constructor(v) { if (typeof v === 'bigint') { this.n = v; return; } const m = /^(-?)(\d+)(?:\.(\d*))?$/.exec(String(v?.n !== undefined ? v.toString() : v)); const f = (m[3] || '').padEnd(12, '0').slice(0, 12); this.n = BigInt(m[2]) * S12 + BigInt(f); if (m[1]) this.n = -this.n; }
  add(o) { return new Dec(this.n + new Dec(o).n); } negated() { return new Dec(-this.n); } isZero() { return this.n === 0n; }
  mul(o) { return new Dec((this.n * new Dec(o).n) / S12); } lt(o) { return this.n < new Dec(o).n; } lte(o) { return this.n <= new Dec(o).n; }
  toDecimalPlaces(k) { const f = 10n ** BigInt(12 - k); return new Dec((this.n / f) * f); }
  toFixed(k = 6) { const f = 10n ** BigInt(12 - k); const a = this.n < 0n ? -this.n : this.n; const t = a / f; return (this.n < 0n ? '-' : '') + (t / 10n ** BigInt(k)) + (k ? '.' + (t % 10n ** BigInt(k)).toString().padStart(k, '0') : ''); }
  toString() { const a = this.n < 0n ? -this.n : this.n; const s = (this.n < 0n ? '-' : '') + (a / S12) + '.' + (a % S12).toString().padStart(12, '0'); return s.replace(/\.?0+$/, '') || '0'; }
}
const stubs = { '@nestjs/common': nestCommon, '@prisma/client': { Prisma: { Decimal: Dec } } };
const M = loadTs('src/sales/sales-math.ts', stubs);
const u = (x) => BigInt(Math.round(x * 1e6));

// ---------- the sums ----------
test('inclusive tax is taken out of the price, exclusive tax is added on, both round half-up per line', () => {
  const inc = M.priceLine({ quantity: u(2), unitPrice: u(10), discountBp: 0n, taxPercentE8: 750_000_000n, inclusive: true, dp: 2 });
  assert.deepEqual([inc.total, inc.net, inc.tax], [u(20), u(18.6), u(1.4)]);
  const exc = M.priceLine({ quantity: u(3), unitPrice: u(1.99), discountBp: 1000n, taxPercentE8: 750_000_000n, inclusive: false, dp: 2 });
  assert.deepEqual([exc.gross, exc.discount, exc.net, exc.tax, exc.total], [u(5.97), u(0.6), u(5.37), u(0.4), u(5.77)]);
});
test('a currency without decimals rounds to whole units', () => {
  const r = M.priceLine({ quantity: u(3), unitPrice: u(333.5), discountBp: 0n, taxPercentE8: 0n, inclusive: true, dp: 0 });
  assert.equal(r.total, u(1001)); // 1000.5 rounds up
});
test('bad lines are refused', () => {
  const base = { quantity: u(1), unitPrice: u(1), discountBp: 0n, taxPercentE8: 0n, inclusive: true, dp: 2 };
  assert.throws(() => M.priceLine({ ...base, quantity: 0n }), M.MoneyError);
  assert.throws(() => M.priceLine({ ...base, discountBp: 10_001n }), M.MoneyError);
  assert.throws(() => M.priceLine({ ...base, unitPrice: -1n }), M.MoneyError);
});
test('cash gives change; cards are for the exact amount', () => {
  const a = M.settle(u(87.5), [{ method: 'CASH', amount: u(100) }], 2);
  assert.equal(a.change, u(12.5)); assert.deepEqual([a.payments[0].amount, a.payments[0].tendered], [u(87.5), u(100)]);
  const b = M.settle(u(87.5), [{ method: 'CARD', amount: u(50) }, { method: 'CASH', amount: u(40) }], 2);
  assert.equal(b.change, u(2.5)); assert.equal(b.payments.reduce((s, p) => s + p.amount, 0n), u(87.5));
  assert.throws(() => M.settle(u(10), [{ method: 'CARD', amount: u(11) }], 2), /only cash can be handed back/);
  assert.throws(() => M.settle(u(10), [{ method: 'CASH', amount: u(9) }], 2), /short by 1.00/);
  assert.throws(() => M.settle(u(10), [{ method: 'CARD', amount: u(10) }, { method: 'CASH', amount: u(1) }], 2), /no cash is needed/);
  assert.throws(() => M.settle(u(10), [{ method: 'CASH', amount: u(5) }, { method: 'CASH', amount: u(5) }], 2), /once/);
  assert.throws(() => M.settle(u(10), [{ method: 'CASH', amount: u(10.001) }], 2), /smallest unit/);
  assert.equal(M.settle(0n, [], 2).change, 0n);
});
test('a line returned in parts pays back exactly what it cost, no more and no less', () => {
  const a = { lineTotal: u(10), lineQty: u(3), dp: 2 };
  const first = M.refundForLine({ ...a, returnedQty: 0n, refundedAmount: 0n, qty: u(1) });
  const second = M.refundForLine({ ...a, returnedQty: u(1), refundedAmount: first, qty: u(1) });
  const last = M.refundForLine({ ...a, returnedQty: u(2), refundedAmount: first + second, qty: u(1) });
  assert.equal(first + second + last, u(10));
  assert.throws(() => M.refundForLine({ ...a, returnedQty: u(3), refundedAmount: u(10), qty: u(1) }), /can still be returned/);
});
test('expected cash is float + cash sales (net of change) - cash refunds + paid in - paid out - drops; cards are sales - refunds', () => {
  const e = M.expectedByMethod({ openingFloat: u(100), payments: [{ method: 'CASH', amount: u(20) }, { method: 'CARD', amount: u(10) }], refunds: [{ method: 'CASH', amount: u(10) }], movements: [{ kind: 'PAID_IN', amount: u(20) }, { kind: 'PAID_OUT', amount: u(5) }, { kind: 'DROP', amount: u(40) }] });
  assert.equal(e.expected.CASH, u(85)); assert.equal(e.expected.CARD, u(10));
  assert.deepEqual(e.active, ['CASH', 'CARD']);
});
test('card numbers are spotted in references, ordinary references are not', () => {
  assert.equal(M.looksLikeCardNumber('4111 1111 1111 1111'), true);
  assert.equal(M.looksLikeCardNumber('card 4111-1111-1111-1111 ok'), true);
  assert.equal(M.looksLikeCardNumber('POS-2291'), false);
  assert.equal(M.looksLikeCardNumber('terminal 88231'), false);
});
test('percent and whole-unit helpers', () => {
  assert.equal(M.percentToE8('7.5'), 750_000_000n); assert.equal(M.percentToE8(new Dec('0.00000001')), 1n);
  assert.equal(M.isWholeUnits(u(1.25), 2), true); assert.equal(M.isWholeUnits(u(1.255), 2), false); assert.equal(M.isWholeUnits(u(3), 0), true);
});

// ---------- services ----------
const ctxStubs = { ...stubs, '@prisma/client': { Prisma: { Decimal: Dec }, ...enums('PaymentMethod') && {} } };
const { SalesService } = loadTs('src/sales/sales.service.ts', ctxStubs);
const { TillsService } = loadTs('src/sales/tills.service.ts', ctxStubs);

function world(opts = {}) {
  const S = { sales: [], lines: [], pays: [], returns: [], retLines: [], moves: [], posts: [], counts: [], sessions: [], cash: [], n: 0 };
  const id = (p) => p + ++S.n;
  S.till = { id: 't1', warehouseId: 'w1', pricesIncludeTax: opts.inclusive ?? true, isActive: true, code: 'T1' };
  S.sessions.push({ id: 's1', tenantId: 'T', tillId: 't1', no: 'TSN-1', status: 'OPEN', openingFloat: new Dec('100'), openedBy: 'cashier', till: S.till });
  S.products = [
    { id: 'cake', sku: 'PRD-1', name: 'Cake', kind: 'PRODUCT', isActive: true, unitPrice: new Dec('10'), costPrice: new Dec('4'), salesTaxCode: null },
    { id: 'flour', sku: 'MAT-1', name: 'Flour', kind: 'MATERIAL', isActive: true, unitPrice: new Dec('1'), costPrice: null, salesTaxCode: null },
  ];
  S.taxes = opts.taxes ?? [{ taxCode: 'VAT', rate: new Dec('10'), effectiveFrom: new Date(0) }];
  const sale = (x) => x && ({ ...x, lines: S.lines.filter((l) => l.saleId === x.id), payments: S.pays.filter((p) => p.saleId === x.id), returns: S.returns.filter((r) => r.saleId === x.id) });
  const ret = (x) => x && ({ ...x, lines: S.retLines.filter((l) => l.returnId === x.id) });
  const tx = {
    $executeRaw: async () => 0,
    $queryRawUnsafe: async (_s, _i, tenant, key, prefix, padding) => { const k = tenant + key; const v = S.n = S.n + 1; return [{ prefix, padding, issued: v }]; },
    tillSession: {
      findFirst: async ({ where }) => S.sessions.find((s) => (!where.id || s.id === where.id) && (!where.status || s.status === where.status) && (!where.tillId || s.tillId === where.tillId)) || null,
      findFirstOrThrow: async ({ where }) => ({ ...S.sessions.find((s) => s.id === where.id), counts: S.counts }),
      updateMany: async ({ where, data }) => { const s = S.sessions.find((x) => x.id === where.id && x.status === where.status); if (!s) return { count: 0 }; Object.assign(s, data); return { count: 1 }; },
      create: async ({ data }) => { const s = { id: id('s'), status: 'OPEN', ...data, till: S.till }; S.sessions.push(s); return s; },
    },
    tillSessionCount: { createMany: async ({ data }) => { data.forEach((d) => S.counts.push({ id: id('c'), ...d })); } },
    tillCashMovement: { findMany: async () => S.cash, create: async ({ data }) => { const m = { id: id('m'), ...data }; S.cash.push(m); return m; } },
    till: { findFirst: async () => S.till },
    warehouse: { findFirst: async () => ({ id: 'w1', branch: { id: 'b1', countryCode: 'ZZ', operatingCurrencyCode: 'ZZS' } }) },
    tenant: { findUnique: async () => ({ baseCurrencyCode: 'ZZS' }) },
    currency: { findUnique: async () => ({ decimalPlaces: 2 }) },
    exchangeRate: { findFirst: async () => null },
    customer: { findFirst: async () => ({ id: 'c1' }) },
    membershipLocation: { findMany: async () => [] },
    product: { findMany: async ({ where }) => S.products.filter((p) => where.id.in.includes(p.id)) },
    productVariant: { findMany: async () => [] },
    taxConfiguration: { findMany: async () => S.taxes },
    sale: {
      findFirst: async ({ where }) => sale(S.sales.find((x) => (!where.id || x.id === where.id) && (!where.clientRef || x.clientRef === where.clientRef))),
      findFirstOrThrow: async ({ where }) => sale(S.sales.find((x) => x.id === where.id)),
      create: async ({ data }) => { assert.ok(!data.lines && !data.payments, 'lines and payments are not nested creates'); const x = { id: id('sa'), ...data }; S.sales.push(x); return x; },
      aggregate: async () => ({ _count: { _all: S.sales.length }, _sum: { total: null } }),
    },
    saleLine: { createMany: async ({ data }) => data.forEach((d) => S.lines.push({ id: id('l'), ...d })) },
    salePayment: { createMany: async ({ data }) => data.forEach((d) => S.pays.push({ id: id('p'), ...d })), findMany: async ({ where }) => S.pays.filter((p) => !where.method || p.method === where.method).map((p) => ({ method: p.method, amount: p.amount })) },
    saleReturn: {
      findFirst: async ({ where }) => ret(S.returns.find((x) => !where.clientRef || x.clientRef === where.clientRef)),
      findFirstOrThrow: async ({ where }) => ret(S.returns.find((x) => x.id === where.id)),
      create: async ({ data }) => { const x = { id: id('r'), ...data }; S.returns.push(x); return x; },
      findMany: async ({ where }) => S.returns.filter((r) => !where.refundMethod || r.refundMethod === where.refundMethod).map((r) => ({ refundMethod: r.refundMethod, refundTotal: r.refundTotal })),
    },
    saleReturnLine: {
      groupBy: async () => { const g = new Map(); for (const l of S.retLines) { const c = g.get(l.saleLineId) ?? { saleLineId: l.saleLineId, _sum: { quantity: new Dec('0'), amount: new Dec('0') } }; c._sum.quantity = c._sum.quantity.add(l.quantity); c._sum.amount = c._sum.amount.add(l.amount); g.set(l.saleLineId, c); } return [...g.values()]; },
      createMany: async ({ data }) => data.forEach((d) => S.retLines.push({ id: id('rl'), ...d })),
    },
  };
  const db = { run: async (_t, fn) => fn(tx), runAudited: async (_t, _u, fn) => fn(tx, { set() {} }) };
  const ledger = { postMany: async (_tx, _t, _u, m) => { S.posts.push(m); return []; } };
  const numbers = { issue: async (_tx, _t, key) => ({ number: `${key}-${++S.n}` }) };
  return { S, sales: new SalesService(db, ledger, numbers), tills: new TillsService(db, numbers) };
}
const P = (role = 'STAFF', userId = 'cashier') => ({ tenantId: 'T', userId, role });
const sale = (over = {}) => ({ sessionId: 's1', lines: [{ productId: 'cake', quantity: 2 }], payments: [{ method: 'CASH', amount: 50 }], ...over });

test('a sale prices from the catalogue, takes tax out of an inclusive price, gives change and issues stock at the till location', async () => {
  const { S, sales } = world();
  const r = await sales.createSale(P(), sale());
  assert.equal(r.total.toString(), '20'); assert.equal(r.taxTotal.toString(), '1.82'); assert.equal(r.subtotal.toString(), '18.18'); assert.equal(r.changeGiven.toString(), '30');
  assert.equal(r.lines[0].taxRate.toString(), '10'); assert.equal(r.lines[0].unitCost.toString(), '4');
  assert.equal(r.payments[0].amount.toString(), '20'); assert.equal(r.payments[0].tendered.toString(), '50');
  assert.deepEqual(S.posts.map((p) => [p.warehouseId, p.productId, p.movementType, p.quantity.toString(), p.reference]), [['w1', 'cake', 'ISSUE', '2', r.no]]);
});
test('tax is added on top when the till prices exclude it', async () => {
  const { sales } = world({ inclusive: false });
  const r = await sales.createSale(P(), sale({ payments: [{ method: 'CASH', amount: 22 }] }));
  assert.equal(r.subtotal.toString(), '20'); assert.equal(r.taxTotal.toString(), '2'); assert.equal(r.total.toString(), '22');
});
test('a sale sent twice is recorded once and the second call returns the first', async () => {
  const { S, sales } = world();
  const a = await sales.createSale(P(), sale({ clientRef: 'till-1-000001' }));
  const b = await sales.createSale(P(), sale({ clientRef: 'till-1-000001' }));
  assert.equal(a.id, b.id); assert.equal(S.sales.length, 1); assert.equal(S.posts.length, 1);
  await assert.rejects(sales.createSale(P('STAFF', 'other'), sale({ clientRef: 'till-1-000001' })), /already used/);
});
test('only a manager changes a price or gives a discount; a cashier cannot', async () => {
  const { sales } = world();
  await assert.rejects(sales.createSale(P(), sale({ lines: [{ productId: 'cake', quantity: 1, discountPercent: 10 }] })), /Only a manager/);
  await assert.rejects(sales.createSale(P(), sale({ lines: [{ productId: 'cake', quantity: 1, unitPrice: 1 }] })), /Only a manager/);
  const ok = await sales.createSale(P('MANAGER', 'cashier'), sale({ lines: [{ productId: 'cake', quantity: 1, discountPercent: 50 }], payments: [{ method: 'CARD', amount: 5 }] }));
  assert.equal(ok.total.toString(), '5'); assert.equal(ok.discountTotal.toString(), '5');
});
test('a sale is refused for a materials item, a closed session, someone else\'s session, a card number in a reference, a short payment', async () => {
  const { S, sales } = world();
  await assert.rejects(sales.createSale(P(), sale({ lines: [{ productId: 'flour', quantity: 1 }] })), /not something that is sold/);
  await assert.rejects(sales.createSale(P('STAFF', 'intruder'), sale()), /opened by someone else/);
  await assert.rejects(sales.createSale(P(), sale({ payments: [{ method: 'CARD', amount: 20, reference: '4111 1111 1111 1111' }] })), /card number/);
  await assert.rejects(sales.createSale(P(), sale({ payments: [{ method: 'CASH', amount: 5 }] })), /short by/);
  assert.equal(S.sales.length, 0);
  S.sessions[0].status = 'CLOSED';
  await assert.rejects(sales.createSale(P(), sale()), /closed/);
});
test('with several sales taxes the item must say which one', async () => {
  const { sales } = world({ taxes: [{ taxCode: 'STD', rate: new Dec('10'), effectiveFrom: new Date(0) }, { taxCode: 'ZERO', rate: new Dec('0'), effectiveFrom: new Date(0) }] });
  await assert.rejects(sales.createSale(P(), sale()), /Choose a tax code/);
  const r = await sales.createSale(P(), sale({ lines: [{ productId: 'cake', quantity: 1, taxCode: 'ZERO' }], payments: [{ method: 'CASH', amount: 10 }] }));
  assert.equal(r.taxTotal.toString(), '0');
});
test('a company with no sales tax set up sells at the price with no tax', async () => {
  const { sales } = world({ taxes: [] });
  const r = await sales.createSale(P(), sale({ payments: [{ method: 'CASH', amount: 20 }] }));
  assert.equal(r.taxTotal.toString(), '0'); assert.equal(r.total.toString(), '20');
});

test('a return pays back by line, restocks or writes off, and cannot return more than was sold', async () => {
  const { S, sales } = world();
  const s = await sales.createSale(P(), sale());
  S.posts.length = 0;
  const lineId = s.lines[0].id;
  const r1 = await sales.createReturn(P('MANAGER', 'boss'), { saleId: s.id, sessionId: 's1', reason: 'Wrong flavour', refundMethod: 'CASH', lines: [{ saleLineId: lineId, quantity: 1, disposition: 'RESTOCK' }] });
  assert.equal(r1.refundTotal.toString(), '10');
  assert.deepEqual(S.posts.map((p) => [p.movementType, p.quantity.toString(), p.warehouseId]), [['RECEIPT', '1', 'w1']]);
  const r2 = await sales.createReturn(P('MANAGER', 'boss'), { saleId: s.id, sessionId: 's1', reason: 'Stale', refundMethod: 'CASH', lines: [{ saleLineId: lineId, quantity: 1, disposition: 'WASTE' }] });
  assert.equal(r2.refundTotal.toString(), '10'); assert.equal(S.posts.length, 1, 'waste does not put stock back');
  await assert.rejects(sales.createReturn(P('MANAGER', 'boss'), { saleId: s.id, sessionId: 's1', reason: 'More', refundMethod: 'CASH', lines: [{ saleLineId: lineId, quantity: 1, disposition: 'WASTE' }] }), /can still be returned/);
});
test('a return is refused when the refund would empty the drawer below zero, and twice in one return for the same line', async () => {
  const { S, sales } = world();
  S.sessions[0].openingFloat = new Dec('0');
  const s = await sales.createSale(P(), sale({ payments: [{ method: 'CARD', amount: 20 }] }));
  const line = s.lines[0].id;
  await assert.rejects(sales.createReturn(P('MANAGER', 'boss'), { saleId: s.id, sessionId: 's1', reason: 'x', refundMethod: 'CASH', lines: [{ saleLineId: line, quantity: 1, disposition: 'WASTE' }] }), /not enough cash/);
  await assert.rejects(sales.createReturn(P('MANAGER', 'boss'), { saleId: s.id, sessionId: 's1', reason: 'x', refundMethod: 'CARD', lines: [{ saleLineId: line, quantity: 1, disposition: 'WASTE' }, { saleLineId: line, quantity: 1, disposition: 'WASTE' }] }), /once in a return/);
});

test('closing counts every method used, needs a note for a difference, and records expected, counted and difference', async () => {
  const { S, sales, tills } = world();
  await sales.createSale(P(), sale({ payments: [{ method: 'CASH', amount: 50 }] }));   // cash +20
  await sales.createSale(P(), sale({ payments: [{ method: 'CARD', amount: 20 }] }));   // card +20
  const live = await tills.session(P(), 's1');
  assert.equal(live.summary.expected.CASH, '120.000000'); assert.equal(live.summary.expected.CARD, '20.000000');
  await assert.rejects(tills.closeSession(P(), 's1', { counts: [{ method: 'CASH', counted: 120 }] }), /Count everything.*card/);
  await assert.rejects(tills.closeSession(P(), 's1', { counts: [{ method: 'CASH', counted: 118 }, { method: 'CARD', counted: 20 }] }), /say why/);
  assert.equal(S.sessions[0].status, 'OPEN');
  await assert.rejects(tills.closeSession(P('STAFF', 'intruder'), 's1', { counts: [{ method: 'CASH', counted: 120 }, { method: 'CARD', counted: 20 }] }), /someone else/);
  const closed = await tills.closeSession(P(), 's1', { counts: [{ method: 'CASH', counted: 118 }, { method: 'CARD', counted: 20 }], notes: 'Two dropped on the floor' });
  assert.equal(closed.status, 'CLOSED');
  const cash = S.counts.find((c) => c.method === 'CASH');
  assert.deepEqual([cash.expected.toString(), cash.counted.toString(), cash.difference.toString()], ['120', '118', '-2']);
  await assert.rejects(tills.closeSession(P(), 's1', { counts: [{ method: 'CASH', counted: 118 }] }), /already closed/);
});
test('cash cannot be taken out of the drawer beyond what is in it', async () => {
  const { tills } = world();
  await assert.rejects(tills.cashMovement(P(), 's1', { kind: 'DROP', amount: 500, reason: 'Safe drop' }), /only 100.00 in the drawer/);
  const ok = await tills.cashMovement(P(), 's1', { kind: 'DROP', amount: 60, reason: 'Safe drop' });
  assert.equal(ok.amount.toString(), '60');
});

// ---------- wiring (static) ----------
test('the schema, baseline, RLS template and export list all know the nine new tables', () => {
  const tables = ['Till', 'TillSession', 'TillSessionCount', 'TillCashMovement', 'Sale', 'SaleLine', 'SalePayment', 'SaleReturn', 'SaleReturnLine'];
  const baseline = read('prisma/migrations/0000_baseline/migration.sql');
  const rls = read('prisma/security/rls-template/tenant_policies.sql');
  const exp = read('src/tenant/company-export.service.ts');
  for (const t of tables) {
    assert.match(schema, new RegExp(`^model ${t} \\{`, 'm'), t);
    assert.ok(baseline.includes(`CREATE TABLE "${t}"`), `baseline ${t}`);
    assert.ok(rls.includes(`'${t}'`), `rls ${t}`);
    assert.ok(exp.includes(`table: '${t}'`), `export ${t}`);
  }
  assert.ok(read('src/numbering/document-keys.ts').includes('TILL_SESSION'));
  assert.ok(read('src/app.module.ts').includes('SalesModule'));
});
test('only the first migration creates tables; 0019 is triggers only', () => {
  const m = read('prisma/migrations/0019_sales_guards/migration.sql');
  assert.doesNotMatch(m, /CREATE TABLE|CREATE TYPE|ALTER TABLE/i);
});

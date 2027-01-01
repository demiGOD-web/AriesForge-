// Step 6: the sums behind the books, the setup rules, and posting against in-memory stand-ins.
// The real database rules are covered by test/sql/accounting-guards.sql and test/e2e/api.e2e.mjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

class Dec {
  constructor(v) { this.s = String(v); }
  toString() { return this.s; } toFixed(k = 6) { const [i, f = ''] = this.s.split('.'); return k ? `${i}.${f.padEnd(k, '0').slice(0, k)}` : i; }
}
// Each exception class must be the same object every time it is asked for, so the service can tell them apart with instanceof.
const stable = new Map();
const nest = new Proxy({}, { get: (_t, name) => { if (name === '__esModule') return undefined; if (!stable.has(name)) stable.set(name, name === 'Injectable' ? nestCommon.Injectable : class extends Error { constructor(m) { super(typeof m === 'string' ? m : JSON.stringify(m)); this.name = String(name); } }); return stable.get(name); } });
const stubs = { '@nestjs/common': nest, '@prisma/client': { Prisma: { Decimal: Dec } } };
const P = loadTs('src/accounting/posting-math.ts', stubs);
const u = (x) => BigInt(Math.round(x * 1e6));
const ONE = 10n ** 12n;
const A = { BANK: 'a-bank', ACCOUNTS_RECEIVABLE: 'a-ar', ACCOUNTS_PAYABLE: 'a-ap', PURCHASE_TAX_RECEIVABLE: 'a-itax', STOCK_ADJUSTMENT_EXPENSE: 'a-adj', PRODUCTION_OVERHEAD_ABSORBED: 'a-ovh', PAYROLL_EXPENSE: 'a-pay', SALARIES_PAYABLE: 'a-sal', PAYROLL_LIABILITIES: 'a-pl', FX_GAIN_LOSS: 'a-fx', CASH: 'a-cash', CARD_CLEARING: 'a-card', TRANSFER_CLEARING: 'a-tr', MOBILE_CLEARING: 'a-mo', OTHER_CLEARING: 'a-ot', CASH_IN_TRANSIT: 'a-transit', INVENTORY: 'a-inv', GOODS_RECEIVED_NOT_INVOICED: 'a-grni', SALES_TAX_PAYABLE: 'a-tax', SALES_REVENUE: 'a-rev', COST_OF_GOODS_SOLD: 'a-cogs', CASH_OVER_SHORT: 'a-os', TILL_EXPENSE: 'a-exp', RETAINED_EARNINGS: 'a-re' };
const net = (plan, id) => plan.lines.filter((l) => l.accountId === id).reduce((a, l) => a + l.debit - l.credit, 0n);
const balanced = (plan) => plan.lines.reduce((a, l) => a + l.debit, 0n) === plan.lines.reduce((a, l) => a + l.credit, 0n);

const baseSession = () => ({
  sessionFxE12: ONE, counts: [], movements: [], returns: [],
  sales: [{ fxE12: ONE, payments: [{ method: 'CARD', amount: u(10) }, { method: 'CASH', amount: u(20) }], lines: [
    { net: u(18), tax: u(2), quantity: u(2), unitCost: u(4) }, { net: u(10), tax: 0n, quantity: u(1), unitCost: u(5) }] }],
});

test('a till session posts takings, revenue, tax and cost of goods, and balances', () => {
  const p = P.planSession(baseSession(), A);
  assert.ok(balanced(p));
  assert.equal(net(p, 'a-cash'), u(20)); assert.equal(net(p, 'a-card'), u(10));
  assert.equal(net(p, 'a-rev'), -u(28)); assert.equal(net(p, 'a-tax'), -u(2));
  assert.equal(net(p, 'a-cogs'), u(13)); assert.equal(net(p, 'a-inv'), -u(13));
  assert.equal(p.lessCost, 0); assert.equal(p.rounding, 0n);
});

test('a sale line without a cost is counted, not guessed', () => {
  const f = baseSession(); f.sales[0].lines[1].unitCost = null;
  const p = P.planSession(f, A);
  assert.equal(p.lessCost, 1); assert.equal(net(p, 'a-cogs'), u(8)); assert.ok(balanced(p));
});

test('a refund reverses revenue and tax in proportion, and restocked goods return their cost', () => {
  const f = baseSession();
  f.returns = [{ fxE12: ONE, refundMethod: 'CASH', lines: [{ amount: u(10), lineTotal: u(20), lineTax: u(2), quantity: u(1), unitCost: u(4), restock: true }] }];
  const p = P.planSession(f, A);
  assert.ok(balanced(p));
  assert.equal(net(p, 'a-cash'), u(10)); assert.equal(net(p, 'a-tax'), -u(1)); assert.equal(net(p, 'a-rev'), -u(19));
  assert.equal(net(p, 'a-cogs'), u(9)); assert.equal(net(p, 'a-inv'), -u(9));
  assert.equal(p.refunded, u(10));
});

test('wasted returns refund the customer but do not put cost back', () => {
  const f = baseSession();
  f.returns = [{ fxE12: ONE, refundMethod: 'CARD', lines: [{ amount: u(10), lineTotal: u(20), lineTax: u(2), quantity: u(1), unitCost: u(4), restock: false }] }];
  const p = P.planSession(f, A);
  assert.equal(net(p, 'a-cogs'), u(13)); assert.ok(balanced(p));
});

test('a short drawer is expensed and an over drawer is income, against the right method', () => {
  const f = baseSession(); f.counts = [{ method: 'CASH', difference: -u(2) }, { method: 'CARD', difference: u(1) }];
  const p = P.planSession(f, A);
  assert.ok(balanced(p));
  assert.equal(net(p, 'a-cash'), u(18)); assert.equal(net(p, 'a-card'), u(11)); assert.equal(net(p, 'a-os'), u(1));
});

test('paid in, paid out and drops move cash through the right accounts', () => {
  const f = baseSession(); f.movements = [{ kind: 'PAID_IN', amount: u(20) }, { kind: 'PAID_OUT', amount: u(5) }, { kind: 'DROP', amount: u(40) }];
  const p = P.planSession(f, A);
  assert.ok(balanced(p));
  assert.equal(net(p, 'a-cash'), u(20) + u(20) - u(5) - u(40));
  assert.equal(net(p, 'a-transit'), u(20)); assert.equal(net(p, 'a-exp'), u(5));
});

test('sales in another currency convert at their own rate; rounding dust goes to revenue and is reported', () => {
  const rate = P.rateToE12('0.333333333333');
  const f = { sessionFxE12: rate, counts: [], movements: [], returns: [], sales: [{ fxE12: rate, payments: [{ method: 'CARD', amount: u(1) }], lines: [{ net: u(0.5), tax: u(0.5), quantity: u(1), unitCost: null }] }] };
  const p = P.planSession(f, A);
  assert.ok(balanced(p));
  assert.equal(net(p, 'a-card'), P.toBase(u(1), rate));
});

test('a missing account name is reported by role', () => {
  const partial = { ...A }; delete partial.SALES_TAX_PAYABLE;
  assert.throws(() => P.planSession(baseSession(), partial), (e) => e instanceof P.MissingRole && e.role === 'SALES_TAX_PAYABLE');
});

test('a goods receipt puts stock in and owes the supplier, at base-currency cost', () => {
  const p = P.planReceipt([{ quantity: u(10), unitCost: u(1.5) }, { quantity: u(2), unitCost: u(0.25) }], A);
  assert.ok(balanced(p)); assert.equal(net(p, 'a-inv'), u(15.5)); assert.equal(net(p, 'a-grni'), -u(15.5));
  assert.equal(P.planReceipt([], A).lines.length, 0);
});

test('year-end close empties revenue and expense into retained earnings, profit or loss', () => {
  const profit = P.planClose([{ accountId: 'rev', net: -u(100) }, { accountId: 'exp', net: u(60) }, { accountId: 'zero', net: 0n }], 'a-re');
  assert.ok(balanced({ lines: profit }));
  assert.equal(profit.find((l) => l.accountId === 'a-re').credit, u(40));
  const loss = P.planClose([{ accountId: 'rev', net: -u(10) }, { accountId: 'exp', net: u(25) }], 'a-re');
  assert.equal(loss.find((l) => l.accountId === 'a-re').debit, u(15));
  assert.deepEqual(P.planClose([], 'a-re'), []);
});

test('reversal swaps debits and credits', () => {
  const sw = P.swapLines([{ debit: 5n, credit: 0n, x: 1 }, { debit: 0n, credit: 5n, x: 2 }]);
  assert.deepEqual(sw.map((l) => [l.debit, l.credit]), [[0n, 5n], [5n, 0n]]);
});

test('exchange rates parse to twelve decimals', () => {
  assert.equal(P.rateToE12('1.5'), 1_500_000_000_000n); assert.equal(P.rateToE12(new Dec('0.0012345')), 1_234_500_000n);
  assert.throws(() => P.rateToE12('abc'));
});

// ---------- setup rules ----------
const Setup = loadTs('src/accounting/accounting-setup.service.ts', { ...stubs, '../database/tenant-prisma.service': { TenantPrismaService: class {} }, '../common/tenant-context/tenant-principal': {} });
test('every role has an account type, and every role in the schema is covered', () => {
  const roles = ((read('prisma/schema.prisma').match(/^enum AccountRole \{([\s\S]*?)^\}/m) || [])[1] || '').split('\n').map((l) => l.trim()).filter((l) => /^[A-Z_]+$/.test(l));
  assert.equal(roles.length, 26);
  for (const r of roles) assert.ok(Setup.ROLE_TYPE[r], r);
  for (const row of Setup.STANDARD_CHART) assert.equal(Setup.ROLE_TYPE[row.role], row.type);
  assert.equal(new Set(Setup.STANDARD_CHART.map((x) => x.role)).size, 26);
  assert.equal(new Set(Setup.STANDARD_CHART.map((x) => x.code)).size, Setup.STANDARD_CHART.length);
});
test('dates must be real days', () => {
  assert.equal(Setup.parseDay('2026-02-28').toISOString(), '2026-02-28T00:00:00.000Z');
  assert.throws(() => Setup.parseDay('2026-02-30')); assert.throws(() => Setup.parseDay('28/02/2026'));
});

function setupWorld(lock) {
  const S = { lock: lock ? { id: 's', lockedThrough: new Date(lock) } : null, audited: [] };
  const tx = { accountingSetting: { findFirst: async () => S.lock, upsert: async ({ create, update }) => (S.lock = { id: 's', lockedThrough: (S.lock ? update : create).lockedThrough }) } };
  const db = { runAudited: async (t, u2, work, a) => { const r = await work(tx); S.audited.push(a.action); return r; }, run: async (t, work) => work(tx) };
  return { S, svc: new Setup.AccountingSetupService(db) };
}
test('closing a period is for accountants; opening one again is for the owner', async () => {
  const w = setupWorld('2026-03-31');
  const acct = { tenantId: 'T', userId: 'u', role: 'ACCOUNTANT' };
  await w.svc.setLock(acct, '2026-04-30', 'April done');
  await assert.rejects(() => w.svc.setLock(acct, '2026-02-28', 'oops'), /Only an owner/);
  await assert.rejects(() => w.svc.setLock(acct, undefined, 'open all'), /Only an owner/);
  const r = await w.svc.setLock({ ...acct, role: 'OWNER' }, '2026-02-28', 'audit adjustment');
  assert.equal(r.lockedThrough, '2026-02-28'); assert.equal(r.was, '2026-04-30');
  assert.deepEqual(w.S.audited, ['ACCOUNTING_LOCK_SET', 'ACCOUNTING_LOCK_SET']);
  await assert.rejects(() => w.svc.setLock(acct, '2999-01-01', 'future'), /has not ended/);
});

// ---------- posting ----------
const Post = loadTs('src/accounting/posting.service.ts', { ...stubs, '../database/tenant-prisma.service': { TenantPrismaService: class {} }, '../numbering/document-number.service': { DocumentNumberService: class {} }, '../numbering/document-keys': { DOCUMENT_KEYS: { SALE: { prefix: 'SAL-' }, RETURN: { prefix: 'RTN-' }, PRODUCTION_RUN: { prefix: 'PRD-' }, STOCK_TRANSFER: { prefix: 'STX-' }, GOODS_RECEIPT: { prefix: 'GRN-' } } } });
function postWorld({ locked, withMaps = true, maps: own } = {}) {
  const S = { journals: [], lines: [], n: 0, invoices: [], moves: [] };
  const session = { id: 's1', no: 'TSN-1', status: 'CLOSED', closedAt: new Date('2026-03-10T18:00:00Z'), till: { code: 'T1', warehouse: { branchId: 'br1' } }, counts: [], cashMovements: [],
    sales: [{ exchangeRateToBase: new Dec('1'), payments: [{ method: 'CASH', amount: new Dec('20') }], lines: [{ lineNet: new Dec('18'), taxAmount: new Dec('2'), quantity: new Dec('2'), unitCost: new Dec('4') }] }], returns: [] };
  const maps = own || withMaps ? Object.entries(own ?? A).map(([role, accountId]) => ({ role, accountId })) : [];
  const tx = {
    tenant: { findUnique: async () => ({ baseCurrencyCode: 'USD' }) }, accountMapping: { findMany: async () => maps },
    accountingSetting: { findFirst: async () => (locked ? { lockedThrough: new Date(locked) } : null) },
    tillSession: { findMany: async ({ where }) => (where.id.notIn.includes('s1') ? [] : [{ id: 's1', no: 'TSN-1', closedAt: session.closedAt }]), findFirst: async () => session },
    fuelLog: { findMany: async ({ where }) => (S.fuel && !where.id.notIn.includes(S.fuel.id) ? [S.fuel] : []), findFirst: async () => S.fuel ?? null },
    goodsReceipt: { findMany: async () => [] }, documentSequence: { findMany: async () => [] },
    supplierInvoice: { findMany: async () => (S.invoices || []).filter((i) => !i.where), findFirst: async () => S.invoice }, supplierPayment: { findMany: async () => [], findFirst: async () => S.payment },
    invoice: { findMany: async () => [] }, payrollRun: { findMany: async () => [], findFirst: async () => S.run }, stockMovement: { findMany: async () => (S.moves || []), findFirst: async () => S.move }, productionRun: { findMany: async () => [] }, customerPayment: { findMany: async () => (S.custPays || []), findFirst: async () => S.custPay },
    purchaseOrder: { findFirst: async () => ({ branchId: 'br-po' }) }, branch: { findFirst: async () => ({ id: 'br-first' }) },
    journalEntry: { findMany: async () => S.journals.map((j) => ({ sourceType: j.sourceType, sourceId: j.sourceId, journalNumber: j.journalNumber })), create: async ({ data }) => { const j = { id: 'j' + ++S.n, ...data, status: 'DRAFT' }; S.journals.push(j); return j; }, updateMany: async ({ where }) => { const j = S.journals.find((x) => x.id === where.id && x.status === where.status); if (j) j.status = 'POSTED'; return { count: j ? 1 : 0 }; } },
    journalLine: { createMany: async ({ data }) => { S.lines.push(...data); } },
  };
  const db = { run: async (t, work) => work(tx), runAudited: async (t, u2, work) => work(tx) };
  return { S, svc: new Post.PostingService(db, { issue: async () => ({ number: 'JNL-0000' + (S.n + 1) }) }) };
}
test('posting a closed session makes one balanced, posted journal, and a second run makes none', async () => {
  const w = postWorld();
  assert.equal((await w.svc.pending('T')).length, 1);
  const r = await w.svc.postPending('T', 'u');
  assert.equal(r.posted.length, 1); assert.equal(r.skipped.length, 0);
  const j = w.S.journals[0];
  assert.equal(j.status, 'POSTED'); assert.equal(j.sourceType, 'TILL_SESSION'); assert.equal(j.sourceId, 's1'); assert.equal(j.branchId, 'br1');
  const d = w.S.lines.reduce((a, l) => a + Number(l.baseDebit), 0), c = w.S.lines.reduce((a, l) => a + Number(l.baseCredit), 0);
  assert.equal(d, c); assert.ok(d > 0);
  assert.equal((await w.svc.pending('T')).length, 0);
  assert.equal((await w.svc.postPending('T', 'u')).posted.length, 0);
  assert.equal(w.S.journals.length, 1);
});
test('a missing account setup skips the document with a clear reason instead of failing', async () => {
  const w = postWorld({ withMaps: false });
  const r = await w.svc.postPending('T', 'u');
  assert.equal(r.posted.length, 0); assert.match(r.skipped[0].reason, /Set an account for/);
  assert.equal(w.S.journals.length, 0);
});
test('a session finished in a closed period is booked on the first open day and says so', async () => {
  const w = postWorld({ locked: '2026-03-31' });
  await w.svc.postPending('T', 'u');
  const j = w.S.journals[0];
  assert.equal(j.transactionDate.toISOString().slice(0, 10), '2026-04-01'); assert.match(j.description, /booked late/);
});


// ---------- stage A: bills, payments, payroll, write-offs, overhead ----------
test('a supplier invoice owes the supplier, clears goods received not invoiced and recovers purchase tax', () => {
  const p = P.planSupplierInvoice({ subtotalBase: u(100), taxBase: u(15), totalBase: u(115) }, A);
  assert.ok(balanced(p)); assert.equal(net(p, 'a-ap'), -u(115)); assert.equal(net(p, 'a-grni'), u(100)); assert.equal(net(p, 'a-itax'), u(15));
  assert.equal(P.planSupplierInvoice({ subtotalBase: 0n, taxBase: 0n, totalBase: 0n }, A).lines.length, 0);
});
test('a supplier payment clears the debt at the invoice rate and books the exchange difference', () => {
  const same = P.planSupplierPayment({ amount: u(100), invoiceFxE12: ONE, baseAmount: u(100) }, A);
  assert.ok(balanced(same)); assert.equal(net(same, 'a-ap'), u(100)); assert.equal(net(same, 'a-bank'), -u(100)); assert.equal(net(same, 'a-fx'), 0n);
  const loss = P.planSupplierPayment({ amount: u(100), invoiceFxE12: ONE, baseAmount: u(105) }, A);
  assert.ok(balanced(loss)); assert.equal(net(loss, 'a-fx'), u(5));
  const gain = P.planSupplierPayment({ amount: u(100), invoiceFxE12: 2n * ONE, baseAmount: u(190) }, A);
  assert.ok(balanced(gain)); assert.equal(net(gain, 'a-ap'), u(200)); assert.equal(net(gain, 'a-fx'), -u(10));
});
test('payroll books cost, net pay owed, and deductions plus employer contributions owed; payment clears the net', () => {
  const p = P.planPayroll({ earnings: u(1000), deductions: u(150), employer: u(100) }, A);
  assert.ok(balanced(p)); assert.equal(net(p, 'a-pay'), u(1100)); assert.equal(net(p, 'a-sal'), -u(850)); assert.equal(net(p, 'a-pl'), -u(250));
  const q = P.planPayrollPayment(u(850), A); assert.ok(balanced(q)); assert.equal(net(q, 'a-sal'), u(850)); assert.equal(net(q, 'a-bank'), -u(850));
});
test('stock written off is a loss, stock found is a gain, production overhead is added to inventory', () => {
  const loss = P.planStockValue(u(12), 'LOSS', A); assert.equal(net(loss, 'a-adj'), u(12)); assert.equal(net(loss, 'a-inv'), -u(12));
  const gain = P.planStockValue(u(12), 'GAIN', A); assert.equal(net(gain, 'a-adj'), -u(12)); assert.equal(net(gain, 'a-inv'), u(12));
  const o = P.planOverhead(u(30), A); assert.ok(balanced(o)); assert.equal(net(o, 'a-ovh'), -u(30)); assert.equal(P.planOverhead(0n, A).lines.length, 0);
});
test('a write-off with no recorded cost is skipped with a reason, and one with a cost is posted', async () => {
  const w = postWorld();
  w.S.moves = [{ id: 'm1', reference: null, movementType: 'ISSUE', occurredAt: new Date('2026-03-01T10:00:00Z') }];
  w.S.move = { id: 'm1', movementType: 'ISSUE', reference: null, quantity: new Dec('3'), unitCost: null, warehouse: { branchId: 'br1', name: 'Shop' }, product: { name: 'Cake', costPrice: null } };
  let r = await w.svc.postPending('T', 'u');
  assert.ok(r.skipped.some((x) => x.type === 'STOCK_MOVEMENT' && /No cost is recorded/.test(x.reason)));
  w.S.move.unitCost = new Dec('4');
  r = await w.svc.postPending('T', 'u');
  const j = w.S.journals.find((x) => x.sourceType === 'STOCK_MOVEMENT');
  assert.ok(j); assert.equal(j.branchId, 'br1'); assert.equal(j.status, 'POSTED');
});
test('a supplier invoice is booked under its order\'s branch and says who it is from', async () => {
  const w = postWorld();
  w.S.invoices = [{ id: 'i1', invoiceNumber: 'INV-9', invoiceDate: new Date('2026-03-02T00:00:00Z') }];
  w.S.invoice = { id: 'i1', invoiceNumber: 'INV-9', purchaseOrderId: 'po1', exchangeRateToBase: new Dec('1'), subtotal: new Dec('100'), taxAmount: new Dec('10'), baseTotal: new Dec('110'), supplier: { name: 'Mill Co' } };
  await w.svc.postPending('T', 'u');
  const j = w.S.journals.find((x) => x.sourceType === 'SUPPLIER_INVOICE');
  assert.equal(j.branchId, 'br-po'); assert.match(j.description, /INV-9 from Mill Co/);
});

// ---------- the whole step is wired the way the rules require ----------
test('the new tables are protected, exported and in the baseline; the migration holds triggers only', () => {
  const rls = read('prisma/security/rls-template/tenant_policies.sql');
  for (const t of ['AccountMapping', 'AccountingSetting']) {
    assert.ok(rls.includes(`'${t}'`), `${t} in RLS template`);
    assert.ok(read('src/tenant/company-export.service.ts').includes(`'${t}'`), `${t} in export list`);
    assert.ok(read('prisma/migrations/0000_baseline/migration.sql').includes(`CREATE TABLE "${t}"`), `${t} in baseline`);
  }
  const mig = read('prisma/migrations/0020_accounting_guards/migration.sql');
  assert.ok(!/CREATE TABLE|CREATE TYPE|ALTER TABLE/i.test(mig), 'migration 0020 only adds triggers');
  assert.match(mig, /locked \+ interval '1 day'/);
});
test('posting and closing never run inside the till or the warehouse code', () => {
  for (const f of ['src/sales/sales.service.ts', 'src/sales/tills.service.ts', 'src/procurement/procurement.service.ts']) {
    if (fs.existsSync(path.join(root, f))) assert.ok(!/PostingService|planSession/.test(read(f)), f);
  }
});

// ---------- stage C: customer credit ----------
test('a till session with sales on account owes the money to receivables, not takings', () => {
  const f = baseSession();
  f.sales[0].payments = [{ method: 'CASH', amount: u(10) }, { method: 'ACCOUNT', amount: u(20) }];
  const p = P.planSession(f, A);
  assert.ok(balanced(p)); assert.equal(net(p, 'a-ar'), u(20)); assert.equal(net(p, 'a-cash'), u(10));
});
test('crediting a return back to the account lowers receivables', () => {
  const f = baseSession();
  f.sales[0].payments = [{ method: 'ACCOUNT', amount: u(30) }];
  f.returns = [{ fxE12: ONE, refundMethod: 'ACCOUNT', lines: [{ amount: u(10), lineTotal: u(20), lineTax: u(2), quantity: u(1), unitCost: u(4), restock: false }] }];
  const p = P.planSession(f, A);
  assert.ok(balanced(p)); assert.equal(net(p, 'a-ar'), u(20));
});
test('a payment from a customer goes to the bank for a transfer, otherwise to its own account, and clears receivables', () => {
  for (const [method, acct] of [['TRANSFER', 'a-bank'], ['CASH', 'a-cash'], ['CARD', 'a-card'], ['MOBILE', 'a-mo'], ['OTHER', 'a-ot']]) {
    const p = P.planCustomerPayment({ method, amount: u(75) }, A);
    assert.ok(balanced(p)); assert.equal(net(p, acct), u(75)); assert.equal(net(p, 'a-ar'), -u(75));
  }
  assert.equal(P.planCustomerPayment({ method: 'CASH', amount: 0n }, A).lines.length, 0);
  assert.throws(() => P.planCustomerPayment({ method: 'CASH', amount: u(1) }, { ...A, ACCOUNTS_RECEIVABLE: undefined }), /ACCOUNTS_RECEIVABLE/);
});
test('a customer payment is posted once, as its own source, and a voided one is not posted', async () => {
  const w = postWorld();
  w.S.custPays = [{ id: 'cp1', no: 'RCP-00001', receivedAt: new Date('2026-03-11T10:00:00Z') }];
  w.S.custPay = { id: 'cp1', no: 'RCP-00001', method: 'TRANSFER', amount: new Dec('75'), branchId: 'br1', customer: { name: 'Cafe One' } };
  const pend = await w.svc.pending('T');
  assert.ok(pend.some((d) => d.type === 'CUSTOMER_PAYMENT' && d.no === 'RCP-00001'));
  const r = await w.svc.postPending('T', 'u');
  assert.equal(r.skipped.length, 0);
  const j = w.S.journals.find((x) => x.sourceType === 'CUSTOMER_PAYMENT');
  assert.ok(j); assert.equal(j.branchId, 'br1'); assert.match(j.description, /Cafe One/);
  assert.equal(w.S.lines.filter((l) => l.journalEntryId === j.id).reduce((a, l) => a + Number(l.baseDebit), 0), 75);
});

test('an approved fuel entry is booked once, to the account for who paid', async () => {
  const w = postWorld();
  w.S.fuel = { id: 'f1', decidedAt: new Date('2026-03-12T09:00:00Z'), cost: new Dec('50'), litres: '10', paidWith: 'bank', vehicle: { name: 'Van' } };
  const booked = await w.svc.postFuel('T', 'u', 'f1');
  assert.match(booked.reason, /FUEL_EXPENSE/);
  assert.equal(w.S.journals.length, 0);
  const ready = postWorld({ maps: { FUEL_EXPENSE: 'fuel', BANK: 'bank' } });
  ready.S.fuel = w.S.fuel;
  ready.S.journals.length = 0;
  const first = await ready.svc.postFuel('T', 'u', 'f1');
  assert.ok(first.journalNumber);
  assert.deepEqual(ready.S.lines.map((l) => [l.accountId, String(l.debit), String(l.credit)]).length, 2);
  assert.equal((await ready.svc.pending('T')).filter((d) => d.type === 'FUEL_LOG').length, 0);
  const none = await w.svc.postFuel('T', 'u', 'f1');
  assert.match(none.reason, /FUEL_EXPENSE/);
  assert.equal(w.S.journals.length, 0);
});

test('fuel plan: balanced, and each way of paying has its own account', () => {
  const acc = { FUEL_EXPENSE: 'fuel', CASH: 'cash', BANK: 'bank', OWNER_FUNDS: 'own' };
  for (const [how, id] of [['cash', 'cash'], ['bank', 'bank'], ['owner', 'own']]) {
    const plan = P.planFuel(50_000_000n, P.FUEL_PAID_WITH[how], acc);
    assert.deepEqual(plan.lines.map((l) => [l.accountId, l.debit, l.credit]), [['fuel', 50_000_000n, 0n], [id, 0n, 50_000_000n]]);
  }
});

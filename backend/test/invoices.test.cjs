// Draft invoices: numbering and due-date rules, against in-memory stand-ins.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadTs, nestCommon } = require('./helpers/load-ts.cjs');

class Dec {
  constructor(v) { this.v = Number(v); }
  add(o) { return new Dec(this.v + o.v); }
  mul(o) { return new Dec(this.v * new Dec(o).v); }
  lte(n) { return this.v <= n; }
  isNegative() { return this.v < 0; }
  toString() { return String(this.v); }
}

const { InvoicesService } = loadTs('src/invoices/invoices.service.ts', {
  '@nestjs/common': nestCommon,
  '@prisma/client': { Prisma: { Decimal: Dec } },
  '../database/tenant-prisma.service': {},
  '../numbering/document-number.service': {},
  './dto/create-invoice.dto': {},
  '../receivables/receivables-balance': { customerBalance: async () => balance },
  '../sync/sync-count.parse': { micro: (v) => BigInt(Math.round(Number(v) * 1e6)) },
});

function setup() {
  const issued = [];
  const tx = {
    tenant: { findUnique: async () => ({ baseCurrencyCode: 'NGN' }) },
    branch: { findFirst: async () => ({ id: 'b1' }) },
    customer: { findFirst: async () => ({ id: 'c1' }) },
    currency: { findUnique: async () => ({ code: 'NGN', isActive: true }) },
    invoice: { create: async ({ data }) => data },
  };
  const db = { runAudited: (_t, _u, fn) => fn(tx) };
  const numbers = { issue: async (_tx, tenantId, key) => { issued.push([tenantId, key]); return { number: `SINV-0000${issued.length}` }; } };
  return { service: new InvoicesService(db, numbers), issued };
}

const dto = (extra = {}) => ({ branchId: 'b1', customerId: 'c1', currencyCode: 'NGN', items: [{ productName: 'Cake', quantity: '2', unitPrice: '50' }], ...extra });
const day = (offset) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

test('invoice number comes from the company SALES_INVOICE series', async () => {
  const { service, issued } = setup();
  const invoice = await service.create('t1', 'u1', dto());
  assert.equal(invoice.invoiceNumber, 'SINV-00001');
  assert.deepEqual(issued, [['t1', 'SALES_INVOICE']]);
  assert.equal(invoice.total.toString(), '100');
});

test('a due date in the past is rejected and uses no number', async () => {
  const { service, issued } = setup();
  await assert.rejects(service.create('t1', 'u1', dto({ dueDate: day(-3) })), /before the issue date/);
  assert.equal(issued.length, 0);
});

test('a due date of today or later is accepted', async () => {
  const { service } = setup();
  await service.create('t1', 'u1', dto({ dueDate: day(0) }));
  await service.create('t1', 'u1', dto({ dueDate: day(30) }));
});

test('a backdated invoice is checked against its own issue date', async () => {
  const { service } = setup();
  await service.create('t1', 'u1', dto({ issueDate: '2026-01-10', dueDate: '2026-01-10' }));
  await assert.rejects(service.create('t1', 'u1', dto({ issueDate: '2026-01-10', dueDate: '2026-01-09' })), /before the issue date/);
});

Object.assign(Dec.prototype, {
  div(n) { return new Dec(this.v / Number(n)); },
  toDecimalPlaces(p) { return new Dec(Math.round(this.v * 10 ** p) / 10 ** p); },
});

let balance = 0n;
function issued({ status = 'DRAFT', currencyCode = 'NGN', limit = 1000, owed = 0n } = {}) {
  const inv = { id: 'i1', status, currencyCode, baseCurrencyCode: 'NGN', customerId: 'c1', subtotal: 100, baseTotal: 107.5 };
  balance = owed;
  const tx = {
    $executeRaw: async () => 1,
    invoice: { findFirst: async () => inv, update: async ({ data }) => ({ ...inv, ...data }) },
    branch: { findFirst: async () => ({ countryCode: 'NG' }) },
    taxConfiguration: { findFirst: async () => ({ id: 'vat', rate: 7.5, taxType: 'VAT' }) },
    currency: { findUnique: async () => ({ decimalPlaces: 2 }) },
    customer: { findFirst: async () => ({ creditLimit: limit }) },
  };
  return new InvoicesService({ runAudited: (_t, _u, fn) => fn(tx) }, {});
}

test('issuing fixes the tax and total', async () => {
  const r = await issued().issue('t1', 'u1', 'i1', 'vat');
  assert.equal(r.status, 'SENT'); assert.equal(r.taxAmount.toString(), '7.5'); assert.equal(r.total.toString(), '107.5');
});
test('issue is refused for a non-draft, a foreign currency or over the credit limit', async () => {
  await assert.rejects(issued({ status: 'SENT' }).issue('t1', 'u1', 'i1'), /Only a draft/);
  await assert.rejects(issued({ currencyCode: 'USD' }).issue('t1', 'u1', 'i1'), /Only NGN/);
  await assert.rejects(issued({ limit: 150, owed: 100_000_000n }).issue('t1', 'u1', 'i1'), /credit limit/);
});
test('void needs a reason, and cannot take a paid-up customer into credit', async () => {
  await assert.rejects(issued({ status: 'SENT' }).voidInvoice('t1', 'u1', 'i1', ' '), /why/);
  await assert.rejects(issued({ status: 'SENT' }).voidInvoice('t1', 'u1', 'i1', 'wrong'), /void the payment/);
  assert.equal((await issued({ status: 'SENT', owed: 107_500_000n }).voidInvoice('t1', 'u1', 'i1', 'wrong')).status, 'VOID');
});
test('a customer with no credit account cannot be invoiced', async () => {
  await assert.rejects(issued({ limit: null }).issue('t1', 'u1', 'i1'), /no credit account/);
});

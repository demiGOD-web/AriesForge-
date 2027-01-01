// Step 4: suppliers, purchase orders, partial goods receipts into lots, matching. In-memory stand-ins; the real database is
// covered by test/sql/purchasing-guards.sql and test/e2e/api.e2e.mjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');

const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const schema = read('prisma/schema.prisma');
const enumVals = (n) => ((schema.match(new RegExp(`^enum ${n} \\{([\\s\\S]*?)^\\}`, 'm')) || [])[1] || '').split('\n').map((l) => l.trim()).filter((l) => /^[A-Z_]+$/.test(l));
const enums = (n) => Object.fromEntries(enumVals(n).map((v) => [v, v]));

// Decimal with 12 decimal places, enough for quantities (6) and exchange rates (12).
const S12 = 10n ** 12n;
class Dec {
  constructor(v) { if (typeof v === 'bigint') { this.n = v; return; } const m = /^(-?)(\d+)(?:\.(\d*))?$/.exec(String(v?.n !== undefined ? v.toString() : v)); const f = (m[3] || '').padEnd(12, '0').slice(0, 12); this.n = BigInt(m[2]) * S12 + BigInt(f); if (m[1]) this.n = -this.n; }
  add(o) { return new Dec(this.n + o.n); } negated() { return new Dec(-this.n); }
  mul(o) { return new Dec((this.n * new Dec(o).n) / S12); } lt(o) { return this.n < o.n; } lte(o) { return this.n <= new Dec(o).n; }
  toDecimalPlaces(k) { const f = 10n ** BigInt(12 - k); return new Dec((this.n / f) * f); }
  toFixed(k = 6) { const f = 10n ** BigInt(12 - k); const a = this.n < 0n ? -this.n : this.n; const t = a / f; return (this.n < 0n ? '-' : '') + (t / 10n ** BigInt(k)) + (k ? '.' + (t % 10n ** BigInt(k)).toString().padStart(k, '0') : ''); }
  toString() { const a = this.n < 0n ? -this.n : this.n; const s = (this.n < 0n ? '-' : '') + (a / S12) + '.' + (a % S12).toString().padStart(12, '0'); return s.replace(/\.?0+$/, ''); }
}
const prismaStub = { Prisma: { Decimal: Dec }, PurchaseOrderStatus: enums('PurchaseOrderStatus'), ItemKind: enums('ItemKind'), StockMovementType: enums('StockMovementType'), LotQuality: enums('LotQuality'), LotSource: enums('LotSource') };
const stubs = { '@nestjs/common': nestCommon, '@prisma/client': prismaStub };
const day = (n) => new Date(Date.now() + n * 86400000);

function world() {
  const S = { moves: [], lots: [], pos: [], items: [], grns: [], grls: [], bills: [], counters: new Map(), warehouses: [{ id: 'w1', branchId: 'b1', isActive: true }],
    products: [{ id: 'flour', name: 'Flour', kind: 'MATERIAL', isActive: true, tracksLots: true, shelfLifeDays: 60 }, { id: 'sugar', name: 'Sugar', kind: 'MATERIAL', isActive: true, tracksLots: false, shelfLifeDays: null }],
    supplier: { id: 's1', code: 'SUP-01', name: 'Mill', isActive: true, reusesBatchCodes: false } };
  let n = 0; const id = (p) => p + ++n;
  const poView = (po) => po && ({ ...po, items: S.items.filter((i) => i.purchaseOrderId === po.id), supplier: S.supplier, receipts: S.grns.filter((g) => g.purchaseOrderId === po.id).map((g) => ({ ...g, lines: S.grls.filter((l) => l.receiptId === g.id) })) });
  const tx = {
    $executeRaw: async () => 0,
    $queryRawUnsafe: async (_s, _i, tenant, key, prefix, padding) => { const k = tenant + key; const v = S.counters.get(k) ?? 1; S.counters.set(k, v + 1); return [{ prefix, padding, issued: v }]; },
    warehouse: { findFirst: async ({ where }) => S.warehouses.find((w) => w.id === where.id && w.isActive && (!where.branchId || w.branchId === where.branchId)) || null },
    product: { findFirst: async ({ where }) => S.products.find((p) => p.id === where.id) || null },
    productVariant: { findMany: async () => [] },
    supplier: { findFirst: async () => S.supplier, create: async ({ data }) => ({ id: id('s'), isActive: true, ...data }) },
    stockLot: {
      findMany: async ({ where }) => S.lots.filter((l) => (where.warehouseId === undefined || l.warehouseId === where.warehouseId) && (where.productId === undefined || l.productId === where.productId) && (where.variantId === undefined || l.variantId === where.variantId) && (!where.id || l.id === where.id) && (where.supplierRef === undefined || l.supplierRef === where.supplierRef) && (where.supplierLot === undefined || String(l.supplierLot || '').toLowerCase() === String(where.supplierLot.equals).toLowerCase()) && (where.parentId === undefined || l.parentId === where.parentId)),
      findFirst: async ({ where }) => S.lots.find((l) => l.id === where.id) || null,
      create: async ({ data }) => { const l = { id: id('lot'), quality: 'RELEASED', ...data }; S.lots.push(l); return l; },
    },
    stockMovement: {
      create: async ({ data }) => { const m = { id: id('sm'), ...data }; S.moves.push(m); return m; },
      groupBy: async ({ by, where }) => { const g = new Map(); for (const m of S.moves) { if (where.lotId?.in ? !where.lotId.in.includes(m.lotId) : (m.warehouseId !== where.warehouseId || m.productId !== where.productId)) continue; const k = by.map((f) => m[f]).join('|'); const c = g.get(k) ?? { ...Object.fromEntries(by.map((f) => [f, m[f]])), _sum: { quantity: new Dec('0') } }; c._sum.quantity = c._sum.quantity.add(m.quantity); g.set(k, c); } return [...g.values()]; },
    },
    branch: { findFirst: async () => ({ id: 'b1', isActive: true }) },
    tenant: { findUnique: async () => ({ baseCurrencyCode: 'USD' }) },
    purchaseOrder: {
      create: async ({ data }) => { assert.ok(!data.items, 'lines are not a nested create (item and size both reference the company id)'); const p = { id: id('po'), status: 'DRAFT', notes: null, ...data }; S.pos.push(p); return p; },
      findFirst: async ({ where }) => poView(S.pos.find((p) => p.id === where.id)),
      findFirstOrThrow: async ({ where }) => poView(S.pos.find((p) => p.id === where.id)),
      update: async ({ where, data }) => Object.assign(S.pos.find((p) => p.id === where.id), data),
    },
    purchaseOrderItem: {
      createMany: async ({ data }) => data.forEach((d) => S.items.push({ id: id('i'), receivedQuantity: new Dec('0'), ...d })),
      update: async ({ where, data }) => Object.assign(S.items.find((i) => i.id === where.id), data),
      findMany: async ({ where }) => S.items.filter((i) => i.purchaseOrderId === where.purchaseOrderId),
    },
    goodsReceipt: { create: async ({ data }) => { const g = { id: id('g'), ...data }; S.grns.push(g); return g; } },
    goodsReceiptLine: { create: async ({ data }) => { const l = { id: id('gl'), ...data }; S.grls.push(l); return l; } },
    supplierInvoice: { findMany: async ({ where }) => S.bills.filter((b) => b.purchaseOrderId === where.purchaseOrderId && b.status !== 'VOID') },
  };
  const snap = () => JSON.stringify([S.moves, S.lots, S.pos, S.items, S.grns, S.grls, [...S.counters]], function (k, v) { const raw = this[k]; return raw instanceof Date ? { $d: raw.getTime() } : raw instanceof Dec ? { $n: String(raw.n) } : v; });
  const restore = (j) => { const a = JSON.parse(j, (k, v) => (v && v.$d !== undefined ? new Date(v.$d) : v && v.$n !== undefined ? new Dec(BigInt(v.$n)) : v)); [S.moves, S.lots, S.pos, S.items, S.grns, S.grls] = a; S.counters = new Map(a[6]); };
  const db = { run: async (_t, w) => w(tx), runAudited: async (_t, _u, w, spec) => { const before = snap(); try { const r = await w(tx); spec.metadata?.(r); return r; } catch (e) { restore(before); throw e; } } };
  const { StockLedgerService } = loadTs('src/inventory/stock-ledger.service.ts', stubs);
  const { DocumentNumberService } = loadTs('src/numbering/document-number.service.ts', stubs);
  const { ProcurementService } = loadTs('src/procurement/procurement.service.ts', stubs);
  const numbers = new DocumentNumberService();
  const svc = new ProcurementService(db, new StockLedgerService(numbers), numbers);
  const addPo = (status = 'APPROVED') => {
    const po = { id: 'po1', orderNumber: 'PO-00001', branchId: 'b1', supplierId: 's1', status, currencyCode: 'USD', baseCurrencyCode: 'USD', exchangeRateToBase: new Dec('1.5'), total: new Dec('70'), notes: null };
    S.pos.push(po);
    S.items.push({ id: 'i1', purchaseOrderId: 'po1', productId: 'flour', variantId: null, productName: 'Flour', quantity: new Dec('10'), receivedQuantity: new Dec('0'), unitPrice: new Dec('4') });
    S.items.push({ id: 'i2', purchaseOrderId: 'po1', productId: 'sugar', variantId: null, productName: 'Sugar', quantity: new Dec('30'), receivedQuantity: new Dec('0'), unitPrice: new Dec('1') });
    return po;
  };
  const balance = (pid) => S.moves.filter((m) => m.productId === pid).reduce((s, m) => s + Number(m.quantity.toString()), 0);
  return { S, svc, addPo, balance };
}

test('schema and docs: receipts are tenant tables, in the baseline, and 0018 is triggers only', () => {
  const baseline = read('prisma/migrations/0000_baseline/migration.sql');
  for (const t of ['GoodsReceipt', 'GoodsReceiptLine']) {
    assert.ok(baseline.includes(`CREATE TABLE "${t}"`), t);
    assert.ok(read('prisma/security/rls-template/tenant_policies.sql').includes(`'${t}'`), t + ' needs row security');
    assert.ok(read('src/tenant/company-export.service.ts').includes(`'${t}'`), t + ' needs to be in the export');
  }
  assert.ok(baseline.includes('"paymentTermsDays" INTEGER') && baseline.includes('"variantId" TEXT,\n    "productName"'));
  assert.ok(!/CREATE TABLE/.test(read('prisma/migrations/0018_purchasing_guards/migration.sql')));
});

test('receiving in two deliveries: lots with supplier lot and expiry, order moves to part then fully received', async () => {
  const w = world(); w.addPo();
  const first = await w.svc.receiveGoods('t', 'u', 'po1', { warehouseId: 'w1', deliveryNote: 'WB-77', lines: [{ itemId: 'i1', quantity: 4, expiryAt: day(30).toISOString(), supplierLot: 'MILL-A1' }] });
  assert.equal(first.status, 'PARTIALLY_RECEIVED'); assert.equal(first.receipts.length, 1); assert.equal(first.receipts[0].no, 'GRN-00001');
  assert.equal(w.S.lots.length, 1);
  assert.equal(w.S.lots[0].supplierLot, 'MILL-A1'); assert.equal(w.S.lots[0].supplierRef, 'SUP-01'); assert.equal(w.S.lots[0].sourceRef, 'PO-00001'); assert.equal(w.S.lots[0].source, 'RECEIPT');
  assert.equal(w.S.moves[0].unitCost.toString(), '6', 'cost is price times the order exchange rate (4 x 1.5)');
  assert.equal(w.balance('sugar'), 0, 'the sugar line was not part of this delivery');
  await assert.rejects(w.svc.receiveGoods('t', 'u', 'po1', { warehouseId: 'w1', lines: [{ itemId: 'i1', quantity: 7, supplierLot: 'MILL-A1', expiryAt: day(30).toISOString() }] }), /only 6 still outstanding/);
  assert.equal(w.S.grns.length, 1, 'a refused delivery leaves no receipt behind');
  const second = await w.svc.receiveGoods('t', 'u', 'po1', { warehouseId: 'w1', lines: [{ itemId: 'i1', quantity: 6, supplierLot: 'MILL-A1', expiryAt: day(30).toISOString() }, { itemId: 'i2', quantity: 30 }] });
  assert.equal(second.status, 'RECEIVED'); assert.equal(w.balance('flour'), 10); assert.equal(w.balance('sugar'), 30);
  const lot2 = w.S.lots[1];
  assert.ok(lot2.expiryAt, 'second lot took its expiry from the 60-day shelf life');
  await assert.rejects(w.svc.receiveGoods('t', 'u', 'po1', { warehouseId: 'w1' }), /approved before receiving/);
});

test('legacy supplier batch parity: inconsistent expiry is blocked before any receipt is posted', async () => {
  const w = world(); w.addPo();
  await w.svc.receiveGoods('t', 'u', 'po1', { warehouseId: 'w1', lines: [{ itemId: 'i1', quantity: 2, expiryAt: day(30).toISOString(), supplierLot: '  MILL  A1 ' }] });
  await assert.rejects(w.svc.receiveGoods('t', 'u', 'po1', { warehouseId: 'w1', lines: [{ itemId: 'i1', quantity: 2, expiryAt: day(45).toISOString(), supplierLot: 'mill a1' }] }), /One batch has one expiry date/);
  assert.equal(w.S.grns.length, 1, 'invalid second receipt creates no GRN');
  assert.equal(w.S.lots.length, 1, 'invalid second receipt creates no lot');
});

test('supplier explicitly configured to reuse batch codes may use a new expiry, with a warning', async () => {
  const w = world(); w.addPo(); w.S.supplier.reusesBatchCodes = true;
  await w.svc.receiveGoods('t', 'u', 'po1', { warehouseId: 'w1', lines: [{ itemId: 'i1', quantity: 2, expiryAt: day(30).toISOString(), supplierLot: 'MILL-A1' }] });
  const result = await w.svc.receiveGoods('t', 'u', 'po1', { warehouseId: 'w1', lines: [{ itemId: 'i1', quantity: 2, expiryAt: day(45).toISOString(), supplierLot: 'mill-a1' }] });
  assert.equal(w.S.lots.length, 2);
  assert.ok(result.receiptWarnings.some((x) => x.kind === 'supplier-code-reuse'));
});

test('tracked receipt requires supplier batch and explicit expiry when shelf life is not configured', async () => {
  const w = world(); w.addPo(); w.S.products[0].shelfLifeDays = null;
  await assert.rejects(w.svc.receiveGoods('t', 'u', 'po1', { warehouseId: 'w1', lines: [{ itemId: 'i1', quantity: 1 }] }), /supplier batch number/);
  await assert.rejects(w.svc.receiveGoods('t', 'u', 'po1', { warehouseId: 'w1', lines: [{ itemId: 'i1', quantity: 1, supplierLot: 'A-1' }] }), /expiry date/);
});

test('receiving needs an approved order, a warehouse of the order branch, and lines of this order', async () => {
  const w = world(); w.addPo('DRAFT');
  await assert.rejects(w.svc.receiveGoods('t', 'u', 'po1', { warehouseId: 'w1' }), /approved before receiving/);
  w.S.pos[0].status = 'APPROVED'; w.S.warehouses.push({ id: 'w2', branchId: 'other', isActive: true });
  await assert.rejects(w.svc.receiveGoods('t', 'u', 'po1', { warehouseId: 'w2' }), /warehouse for the purchase order branch/);
  await assert.rejects(w.svc.receiveGoods('t', 'u', 'po1', { warehouseId: 'w1', lines: [{ itemId: 'nope', quantity: 1 }] }), /does not belong/);
  await assert.rejects(w.svc.receiveGoods('t', 'u', 'po1', { warehouseId: 'w1', lines: [{ itemId: 'i1', quantity: 1 }, { itemId: 'i1', quantity: 1 }] }), /listed twice/);
});

test('cancel only before anything arrives; close short only when part delivered', async () => {
  const w = world(); w.addPo();
  await assert.rejects(w.svc.close('t', 'u', 'po1', { reason: 'x' }), /part-delivered/);
  await w.svc.receiveGoods('t', 'u', 'po1', { warehouseId: 'w1', lines: [{ itemId: 'i2', quantity: 5 }] });
  await assert.rejects(w.svc.cancel('t', 'u', 'po1', { reason: 'x' }), /nothing received/);
  const closed = await w.svc.close('t', 'u', 'po1', { reason: 'supplier out of stock' });
  assert.equal(closed.status, 'RECEIVED'); assert.match(closed.notes, /Closed short: supplier out of stock/);
  const w2 = world(); w2.addPo();
  assert.equal((await w2.svc.cancel('t', 'u', 'po1', { reason: 'ordered twice' })).status, 'CANCELLED');
});

test('match: ordered against received against billed', async () => {
  const w = world(); w.addPo();
  await w.svc.receiveGoods('t', 'u', 'po1', { warehouseId: 'w1', lines: [{ itemId: 'i1', quantity: 5, supplierLot: 'MILL-A1', expiryAt: day(30).toISOString() }] }); // 5 x 4 = 20 received
  w.S.bills.push({ id: 'b1', purchaseOrderId: 'po1', invoiceNumber: 'INV-1', total: new Dec('20'), currencyCode: 'USD', status: 'APPROVED' });
  let m = await w.svc.match('t', 'po1');
  assert.equal(m.receivedValue.toString(), '20'); assert.equal(m.billedTotal.toString(), '20'); assert.equal(m.overBilled, false);
  w.S.bills.push({ id: 'b2', purchaseOrderId: 'po1', invoiceNumber: 'INV-2', total: new Dec('15'), currencyCode: 'USD', status: 'DRAFT' }, { id: 'b3', purchaseOrderId: 'po1', invoiceNumber: 'INV-3', total: new Dec('9'), currencyCode: 'EUR', status: 'DRAFT' });
  m = await w.svc.match('t', 'po1');
  assert.equal(m.billedNotYetReceived.toString(), '15'); assert.equal(m.overBilled, true); assert.equal(m.otherCurrencyBills.length, 1, 'bills in another currency are listed, not summed');
  assert.equal(m.lines.find((l) => l.itemId === 'i2').outstanding.toString(), '30');
});

test('creating an order: number from the series, lines saved as plain rows with the order id', async () => {
  const w = world();
  const po = await w.svc.createPurchaseOrder('t', 'u', { branchId: 'b1', supplierId: 's1', currencyCode: 'usd', items: [{ productId: 'flour', productName: ' Flour ', quantity: 10, unitPrice: 2.5 }, { productName: 'Delivery', quantity: 1, unitPrice: 5 }] });
  assert.equal(po.orderNumber, 'PO-00001'); assert.equal(po.items.length, 2); assert.equal(po.total.toString(), '30');
  assert.ok(po.items.every((i) => i.purchaseOrderId === po.id && i.tenantId === 't'));
  assert.equal(po.items[0].productName, 'Flour');
  await assert.rejects(w.svc.createPurchaseOrder('t', 'u', { branchId: 'b1', supplierId: 's1', currencyCode: 'usd', items: [{ variantId: 'v', productName: 'x', quantity: 1, unitPrice: 1 }] }), /size needs an item/);
});

test('supplier gets the next SUP- code; PO number is generated when not given', async () => {
  const w = world();
  const s = await w.svc.createSupplier('t', 'u', { name: ' Mill ', reusesBatchCodes: true });
  assert.equal(s.code, 'SUP-01'); assert.equal(s.name, 'Mill'); assert.equal(s.reusesBatchCodes, true);
});

test('routes: purchasing writes are role-limited and receipts cannot be edited', () => {
  const c = read('src/procurement/procurement.controller.ts');
  assert.match(c, /@Post\('purchase-orders\/:id\/approve'\) @Roles\(UserRole.OWNER, UserRole.ADMIN\)/);
  assert.match(c, /@Post\('purchase-orders\/:id\/cancel'\) @Roles\(UserRole.OWNER, UserRole.ADMIN\)/);
  assert.ok(!/@Delete|@Put/.test(c));
});

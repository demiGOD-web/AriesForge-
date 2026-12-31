// Step 1 of the data-model migration: locations, document numbering, item kinds and sizes (variants).
// Logic runs against in-memory stand-ins; the real-database behaviour is in test/sql and test/e2e.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');

const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const schema = read('prisma/schema.prisma');
const baseline = read('prisma/migrations/0000_baseline/migration.sql');
const enumVals = (n) => ((schema.match(new RegExp(`^enum ${n} \\{([\\s\\S]*?)^\\}`, 'm')) || [])[1] || '').split('\n').map((l) => l.trim()).filter((l) => /^[A-Z_]+$/.test(l));

class Dec {
  constructor(v) { this.v = Number(v ?? 0); }
  add(o) { return new Dec(this.v + o.v); } negated() { return new Dec(-this.v); }
  lt(o) { return this.v < o.v; } lte(o) { return this.v <= (o.v ?? o); } isNegative() { return this.v < 0; }
  toString() { return String(this.v); }
}
const enums = (n) => Object.fromEntries(enumVals(n).map((v) => [v, v]));
const prismaStub = { Prisma: { Decimal: Dec }, ItemKind: enums('ItemKind'), LocationType: enums('LocationType'), StockMovementType: enums('StockMovementType') };
const stubs = { '@nestjs/common': nestCommon, '@prisma/client': prismaStub };

test('schema, baseline, RLS template and export agree on the new tables and columns', () => {
  for (const t of ['ProductVariant', 'DocumentSequence']) {
    assert.match(schema, new RegExp(`^model ${t} \\{`, 'm'));
    assert.match(baseline, new RegExp(`CREATE TABLE "${t}"`));
    assert.match(read('prisma/security/rls-template/tenant_policies.sql'), new RegExp(`'${t}'`));
  }
  assert.deepEqual(enumVals('ItemKind'), ['MATERIAL', 'PRODUCT']);
  assert.deepEqual(enumVals('LocationType'), ['BAKERY', 'OUTLET', 'WAREHOUSE', 'QC_WAREHOUSE', 'OTHER']);
  assert.match(baseline, /CREATE TYPE "ItemKind" AS ENUM \('MATERIAL', 'PRODUCT'\)/);
  assert.match(baseline, /CREATE TYPE "LocationType" AS ENUM \('BAKERY', 'OUTLET', 'WAREHOUSE', 'QC_WAREHOUSE', 'OTHER'\)/);
  for (const c of ['"kind" "ItemKind"', '"unit" TEXT', '"barcode" TEXT', '"minLevel"', '"reorderQty"', '"isCentral" BOOLEAN', '"zones" TEXT[]', '"wings" TEXT[]', '"variantId" TEXT']) assert.ok(baseline.includes(c), c);
  assert.match(baseline, /DocumentSequence_tenantId_key_key" ON "DocumentSequence"\("tenantId", "key"\)/, 'one counter per company and kind');
  assert.match(baseline, /StockMovement_tenantId_variantId_fkey/);
  const exp = read('src/tenant/company-export.service.ts');
  assert.match(exp, /'ProductVariant'/); assert.match(exp, /'DocumentSequence'/);
});

test('number series: defaults, formatting, one series per location type, valid prefixes', () => {
  const k = loadTs('src/numbering/document-keys.ts', stubs);
  assert.equal(k.formatDocumentNumber('PO-', 5, 42), 'PO-00042');
  assert.equal(k.formatDocumentNumber('PO-', 5, 1234567), 'PO-1234567', 'a long number is never cut');
  assert.equal(k.formatDocumentNumber('X', 0, 7), 'X7');
  for (const t of enumVals('LocationType')) assert.ok(k.isDocumentKey('LOCATION_' + t), 'series for ' + t);
  assert.ok(k.isDocumentKey('MATERIAL') && k.isDocumentKey('PRODUCT'));
  assert.ok(!k.isDocumentKey('constructor') && !k.isDocumentKey('__proto__'));
  for (const [key, d] of Object.entries(k.DOCUMENT_KEYS)) assert.match(d.prefix, k.PREFIX_PATTERN, key);
  for (const bad of ['po-', 'A B', '', 'A'.repeat(13), '-A', "A';--"]) assert.doesNotMatch(bad, k.PREFIX_PATTERN, bad);
});

test('the number SQL is one bound statement that locks the counter row', () => {
  const { ISSUE_NUMBER_SQL } = loadTs('src/numbering/document-number.service.ts', stubs);
  assert.match(ISSUE_NUMBER_SQL, /ON CONFLICT \("tenantId","key"\) DO UPDATE/);
  assert.match(ISSUE_NUMBER_SQL, /\$1.*\$2.*\$3.*\$4.*\$5/s);
  assert.doesNotMatch(ISSUE_NUMBER_SQL, /\$\{|'\s*\+/, 'no string building');
  const svc = read('src/numbering/numbering.controller.ts');
  assert.doesNotMatch(svc, /@(Post|Get)\([^)]*next/i, 'there is no route that hands out a number');
});

// ---- fakes ----
function counterTx(extra = {}) {
  const counters = new Map();
  return {
    counters,
    $queryRawUnsafe: async (_sql, _id, tenant, key, prefix, padding) => {
      const k = tenant + '|' + key; const n = counters.get(k) ?? 1; counters.set(k, n + 1);
      return [{ prefix, padding, issued: n }];
    },
    ...extra,
  };
}
const dbFor = (tx) => ({ run: async (_t, w) => w(tx), runAudited: async (_t, _u, w, spec) => { const r = await w(tx, { set() {}, get() { return {}; } }); spec.metadata?.(r); return r; } });
const numbersFor = () => { const { DocumentNumberService } = loadTs('src/numbering/document-number.service.ts', stubs); return new DocumentNumberService(); };

test('items: code is issued from the series, kind defaults to product, MATERIAL cannot have sizes', async () => {
  const { ProductsService } = loadTs('src/products/products.service.ts', stubs);
  const created = [], made = [];
  const tx = counterTx({
    product: { findFirst: async () => null, create: async ({ data }) => { created.push(data); return { id: 'p' + created.length, ...data }; } },
    productVariant: { findFirst: async () => null, createMany: async ({ data }) => { made.push(...data); }, findMany: async () => made.splice(0).map((v, i) => ({ id: 'v' + i, ...v })) },
  });
  const svc = new ProductsService(dbFor(tx), numbersFor());
  const a = await svc.create('t1', 'u1', { name: 'Chocolate cake', variants: [{ label: '6 inch' }, { label: '8 inch', price: 30 }] });
  assert.equal(a.sku, 'PRD-001'); assert.equal(a.kind, 'PRODUCT'); assert.equal(a.unit, 'each');
  assert.deepEqual(a.variants.map((v) => [v.label, v.sortOrder, v.productId]), [['6 inch', 0, 'p1'], ['8 inch', 1, 'p1']]);
  const m = await svc.create('t1', 'u1', { name: 'Flour', kind: 'MATERIAL', unit: 'kg' });
  assert.equal(m.sku, 'MAT-001');
  const b = await svc.create('t1', 'u1', { name: 'Brownie' });
  assert.equal(b.sku, 'PRD-002', 'the product series carries on');
  const other = await svc.create('t2', 'u1', { name: 'Other company cake' });
  assert.equal(other.sku, 'PRD-001', 'each company has its own series');
  await assert.rejects(() => svc.create('t1', 'u1', { name: 'Sugar', kind: 'MATERIAL', variants: [{ label: 'x' }] }), /Only finished products can have sizes/);
  await assert.rejects(() => svc.create('t1', 'u1', { name: 'Cake', variants: [{ label: '8 inch' }, { label: '8 INCH' }] }), /same name/);
  const custom = await svc.create('t1', 'u1', { name: 'Imported', sku: 'IMP-9' });
  assert.equal(custom.sku, 'IMP-9');
});

test('items: a generated code skips a code that an import already took', async () => {
  const { ProductsService } = loadTs('src/products/products.service.ts', stubs);
  const taken = new Set(['PRD-001', 'PRD-002']);
  const tx = counterTx({ product: { findFirst: async ({ where }) => (taken.has(where.sku) ? { id: 'x' } : null), create: async ({ data }) => ({ id: 'p', ...data }) }, productVariant: { findFirst: async () => null, findMany: async () => [] } });
  const r = await new ProductsService(dbFor(tx), numbersFor()).create('t1', 'u1', { name: 'New' });
  assert.equal(r.sku, 'PRD-003');
});

test('items: barcodes are unique across items and sizes', async () => {
  const { ProductsService } = loadTs('src/products/products.service.ts', stubs);
  const tx = counterTx({ product: { findFirst: async ({ where }) => (where.barcode === '123' ? { id: 'other' } : null), create: async () => ({}) }, productVariant: { findFirst: async ({ where }) => (where.barcode === '456' ? { id: 'v' } : null) } });
  const svc = new ProductsService(dbFor(tx), numbersFor());
  await assert.rejects(() => svc.create('t1', 'u1', { name: 'A', barcode: '123' }), /barcode is already used/);
  await assert.rejects(() => svc.create('t1', 'u1', { name: 'A', barcode: '456' }), /barcode is already used/);
});

test('items: kind and sizes are not editable through the update DTO; sizes need a product-kind item', async () => {
  assert.doesNotMatch(read('src/products/dto/update-product.dto.ts'), /kind\?/);
  assert.match(read('src/products/dto/update-product.dto.ts'), /OmitType\(CreateProductDto, \['kind', 'variants'\]/);
  const { ProductsService } = loadTs('src/products/products.service.ts', stubs);
  const tx = counterTx({ product: { findFirst: async () => ({ id: 'p1', kind: 'MATERIAL' }) }, productVariant: { findFirst: async () => null } });
  await assert.rejects(() => new ProductsService(dbFor(tx), numbersFor()).addVariant('t1', 'u1', 'p1', { label: 'Big' }), /Only finished products can have sizes/);
});

function stockTx({ sizes = [], movements = [], product = { id: 'p1', isActive: true }, wh = { id: 'w1', isActive: true } } = {}) {
  const created = [];
  return {
    created,
    $queryRaw: async () => [], $executeRaw: async () => 0,
    warehouse: { findFirst: async () => wh },
    product: { findFirst: async () => product },
    productVariant: { findMany: async () => sizes },
    stockMovement: {
      groupBy: async ({ where }) => {
        const m = movements.filter((x) => (where.variantId === undefined || x.variantId === where.variantId));
        const by = {}; for (const x of m) by[x.movementType] = (by[x.movementType] ?? 0) + x.q;
        return Object.entries(by).map(([movementType, q]) => ({ movementType, _sum: { quantity: new Dec(q) } }));
      },
      create: async ({ data }) => { created.push(data); return { id: 'sm1', ...data, occurredAt: new Date() }; },
    },
  };
}
const invSvc = (tx) => { const { InventoryService } = loadTs('src/inventory/inventory.service.ts', stubs); const { StockLedgerService } = loadTs('src/inventory/stock-ledger.service.ts', stubs); return new InventoryService(dbFor(tx), numbersFor(), new StockLedgerService(numbersFor())); };
const mv = (o) => ({ warehouseId: 'w1', productId: 'p1', movementType: 'RECEIPT', quantity: '5', ...o });

test('stock: an item with sizes needs a size, an item without sizes refuses one, a foreign size is refused', async () => {
  const sized = stockTx({ sizes: [{ id: 'v6' }, { id: 'v8' }] });
  await assert.rejects(() => invSvc(sized).createMovement('t1', 'u1', mv()), /Choose a size/);
  await assert.rejects(() => invSvc(sized).createMovement('t1', 'u1', mv({ variantId: 'vX' })), /does not belong/);
  const ok = await invSvc(sized).createMovement('t1', 'u1', mv({ variantId: 'v8' }));
  assert.equal(ok.variantId, 'v8');
  await assert.rejects(() => invSvc(stockTx()).createMovement('t1', 'u1', mv({ variantId: 'v8' })), /no sizes/);
  assert.equal((await invSvc(stockTx()).createMovement('t1', 'u1', mv())).variantId, null);
});

test('stock: on-hand is counted per size, so one size cannot be issued from another', async () => {
  const tx = stockTx({ sizes: [{ id: 'v6' }, { id: 'v8' }], movements: [{ movementType: 'RECEIPT', q: 10, variantId: 'v6' }, { movementType: 'RECEIPT', q: 2, variantId: 'v8' }] });
  await assert.rejects(() => invSvc(tx).createMovement('t1', 'u1', mv({ movementType: 'ISSUE', quantity: '5', variantId: 'v8' })), /Insufficient stock/);
  const r = await invSvc(tx).createMovement('t1', 'u1', mv({ movementType: 'ISSUE', quantity: '5', variantId: 'v6' }));
  assert.equal(r.movementType, 'ISSUE');
  await assert.rejects(() => invSvc(tx).createMovement('t1', 'u1', mv({ quantity: '0', variantId: 'v6' })), /greater than zero/);
});

test('locations: code from the type series, head office by default, only a warehouse can be central, one central only', async () => {
  const calls = { updateMany: [] };
  const tx = counterTx({
    branch: { findFirst: async ({ where }) => (where.isHeadOffice ? { id: 'b-head' } : where.id === 'b2' ? { id: 'b2' } : null) },
    warehouse: {
      findFirst: async () => null,
      create: async ({ data }) => ({ id: 'w' + data.code, ...data }),
      updateMany: async (a) => { calls.updateMany.push(a); },
    },
  });
  const svc = invSvc(tx);
  const bak = await svc.createWarehouse('t1', 'u1', { name: 'Main Bakery', type: 'BAKERY' });
  assert.equal(bak.code, 'BAK-01'); assert.equal(bak.branchId, 'b-head'); assert.deepEqual(bak.zones, []);
  const out = await svc.createWarehouse('t1', 'u1', { name: 'Outlet 1', type: 'OUTLET', branchId: 'b2', zones: [' Front ', 'Front', 'Back'] });
  assert.equal(out.code, 'OUT-01'); assert.deepEqual(out.zones, ['Front', 'Back']);
  const w = await svc.createWarehouse('t1', 'u1', { name: 'Central', isCentral: true });
  assert.equal(w.code, 'WHS-01'); assert.equal(w.type, 'WAREHOUSE'); assert.equal(calls.updateMany.length, 1, 'the old central warehouse is released');
  await assert.rejects(() => svc.createWarehouse('t1', 'u1', { name: 'Shop', type: 'OUTLET', isCentral: true }), /Only a warehouse can be the central/);
  await assert.rejects(() => svc.createWarehouse('t1', 'u1', { name: 'X', branchId: 'nope' }), /Branch not found/);
  const none = counterTx({ branch: { findFirst: async () => null }, warehouse: { findFirst: async () => null } });
  await assert.rejects(() => invSvc(none).createWarehouse('t1', 'u1', { name: 'X' }), /No head office/);
});

test('locations: the central warehouse cannot be switched off or retyped', async () => {
  const tx = counterTx({ warehouse: { findFirst: async () => ({ id: 'w1', type: 'WAREHOUSE', isCentral: true }), update: async () => ({}) } });
  await assert.rejects(() => invSvc(tx).updateWarehouse('t1', 'u1', 'w1', { isActive: false }), /cannot be switched off/);
  await assert.rejects(() => invSvc(tx).updateWarehouse('t1', 'u1', 'w1', { type: 'OUTLET' }), /Only a warehouse can be the central/);
});

test('numbering admin: the next number can be raised, never lowered; only owner/admin may edit', async () => {
  const src = read('src/numbering/numbering.controller.ts');
  assert.match(src, /@Put\(':key'\) @Roles\(UserRole\.OWNER, UserRole\.ADMIN\)/);
  assert.match(read('src/numbering/numbering.service.ts'), /GREATEST\("DocumentSequence"\."nextValue"/);
  const { NumberingService } = loadTs('src/numbering/numbering.service.ts', stubs);
  let current = 50;
  const tx = { $queryRaw: async (_s, ..._p) => [{ prefix: 'PO-', padding: 5, nextValue: current }] };
  const svc = new NumberingService(dbFor(tx));
  await assert.rejects(() => svc.update('t1', 'u1', 'PURCHASE_ORDER', { nextValue: 10 }), /cannot be lowered: it is already 50/);
  const r = await svc.update('t1', 'u1', 'PURCHASE_ORDER', { prefix: 'PO-' });
  assert.equal(r.next, 'PO-00050');
  await assert.rejects(() => svc.update('t1', 'u1', 'NOPE', {}), /Unknown number series/);
  const rows = await new NumberingService({ run: async (_t, w) => w({ documentSequence: { findMany: async () => [{ key: 'SALE', prefix: 'S-', padding: 4, nextValue: 12 }] } }) }).list('t1');
  const sale = rows.find((x) => x.key === 'SALE');
  assert.deepEqual([sale.next, sale.used], ['S-0012', true]);
  assert.ok(rows.find((x) => x.key === 'PURCHASE_ORDER').next === 'PO-00001');
});

test('advisory locks use $executeRaw: the lock function returns void, which $queryRaw cannot read', () => {
  for (const f of ['src/inventory/stock-ledger.service.ts', 'src/recipes/recipes.service.ts', 'src/payroll/payroll.service.ts', 'src/sync/sync-counts.service.ts']) {
    const src = read(f);
    assert.match(src, /\$executeRaw`SELECT pg_advisory_xact_lock/, f);
    assert.doesNotMatch(src, /\$queryRaw`SELECT pg_advisory_xact_lock/, f);
  }
});

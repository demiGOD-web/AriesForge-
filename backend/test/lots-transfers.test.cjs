// Step 3: lots, first-expiry-first-out, transfers. Logic against in-memory stand-ins; the real database is covered by
// test/sql/lot-guards.sql and test/e2e/api.e2e.mjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');

const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const schema = read('prisma/schema.prisma');
const enumVals = (n) => ((schema.match(new RegExp(`^enum ${n} \\{([\\s\\S]*?)^\\}`, 'm')) || [])[1] || '').split('\n').map((l) => l.trim()).filter((l) => /^[A-Z_]+$/.test(l));
const enums = (n) => Object.fromEntries(enumVals(n).map((v) => [v, v]));

class Dec {
  constructor(v) { const m = /^(-?)(\d+)(?:\.(\d*))?$/.exec(String(v?.s ?? v)); const f = (m[3] || '').padEnd(6, '0').slice(0, 6); this.n = BigInt(m[2]) * 1000000n + BigInt(f); if (m[1]) this.n = -this.n; }
  static of(n) { const d = new Dec('0'); d.n = n; return d; }
  add(o) { return Dec.of(this.n + o.n); } negated() { return Dec.of(-this.n); }
  lt(o) { return this.n < o.n; } lte(o) { return this.n <= (o.n ?? BigInt(o) * 1000000n); }
  toFixed(k = 6) { const a = this.n < 0n ? -this.n : this.n; return (this.n < 0n ? '-' : '') + (a / 1000000n) + '.' + (a % 1000000n).toString().padStart(6, '0').slice(0, k); }
  toString() { return this.toFixed(6).replace(/\.?0+$/, ''); }
}
const prismaStub = { Prisma: { Decimal: Dec }, ItemKind: enums('ItemKind'), StockMovementType: enums('StockMovementType'), LotQuality: enums('LotQuality'), LotSource: enums('LotSource') };
const stubs = { '@nestjs/common': nestCommon, '@prisma/client': prismaStub };
// Dates are relative to today (the service uses the real clock), so the tests do not go stale as days pass.
const T0 = new Date(); const TODAY = Date.UTC(T0.getUTCFullYear(), T0.getUTCMonth(), T0.getUTCDate());
const day = (n) => new Date(TODAY + n * 86400000);
const NOW = new Date(TODAY + 15 * 3600000);

test('schema: lot tables, enums, and the baseline agree', () => {
  assert.deepEqual(enumVals('LotQuality'), ['RELEASED', 'HOLD', 'REJECTED']);
  assert.deepEqual(enumVals('TransferStatus'), ['IN_TRANSIT', 'RECEIVED', 'CANCELLED']);
  const baseline = read('prisma/migrations/0000_baseline/migration.sql');
  for (const t of ['StockLot', 'StockTransfer', 'StockTransferLine', 'StockTransferLot']) {
    assert.ok(baseline.includes(`CREATE TABLE "${t}"`), t);
    assert.ok(read('prisma/security/rls-template/tenant_policies.sql').includes(`'${t}'`), t + ' needs row security');
    assert.ok(read('src/tenant/company-export.service.ts').includes(`'${t}'`), t + ' needs to be in the export');
  }
  assert.ok(baseline.includes('"tracksLots" BOOLEAN NOT NULL DEFAULT false') && baseline.includes('"lotId" TEXT'));
  assert.ok(!/CREATE TABLE/.test(read('prisma/migrations/0017_lot_transfer_guards/migration.sql')), '0017 is triggers only');
});

test('lot math: usable, expiry day, FEFO order and allocation', () => {
  const m = loadTs('src/inventory/lot-math.ts', stubs);
  const lot = (id, exp, q = 'RELEASED', rec = day(-10)) => ({ id, no: id, quality: q, expiryAt: exp, receivedAt: rec, balance: 10_000_000n });
  assert.equal(m.isExpired({ expiryAt: day(0) }, NOW), false, 'good through the end of its expiry day');
  assert.equal(m.isExpired({ expiryAt: day(-1) }, NOW), true);
  assert.equal(m.isExpired({ expiryAt: null }, NOW), false);
  assert.equal(m.isUsable({ quality: 'HOLD', expiryAt: day(5) }, NOW), false);
  const lots = [lot('c', null), lot('b', day(9)), lot('a', day(3)), lot('x', day(-2)), lot('h', day(1), 'HOLD'), lot('a2', day(3), 'RELEASED', day(-20))];
  const r = m.allocateFefo(lots, 25_000_000n, NOW);
  assert.deepEqual(r.parts.map((p) => [p.lot.id, p.qty]), [['a2', 10_000_000n], ['a', 10_000_000n], ['b', 5_000_000n]], 'earliest expiry, then oldest received; expired and held skipped');
  assert.equal(r.short, 0n);
  assert.equal(m.allocateFefo(lots, 45_000_000n, NOW).short, 5_000_000n, 'usable stock is 40');
  assert.equal(m.defaultExpiry(null, day(0), 10).getTime(), day(10).getTime());
  assert.equal(m.defaultExpiry(null, day(0), null), null);
});

function world() {
  const S = { moves: [], lots: [], transfers: [], tlines: [], tlots: [], counters: new Map(), products: [], warehouses: ['w1', 'w2'].map((id) => ({ id, isActive: true })) };
  let n = 0; const id = (p) => p + ++n;
  const tx = {
    $executeRaw: async () => 0,
    $queryRawUnsafe: async (_s, _i, tenant, key, prefix, padding) => { const k = tenant + key; const v = S.counters.get(k) ?? 1; S.counters.set(k, v + 1); return [{ prefix, padding, issued: v }]; },
    warehouse: { findFirst: async ({ where }) => S.warehouses.find((w) => w.id === where.id && w.isActive) || null, findMany: async ({ where }) => S.warehouses.filter((w) => where.id.in.includes(w.id) && w.isActive) },
    product: { findFirst: async ({ where }) => S.products.find((p) => p.id === where.id && (where.isActive === undefined || p.isActive === where.isActive)) || null, findMany: async ({ where }) => S.products.filter((p) => where.id.in.includes(p.id)) },
    productVariant: { findMany: async () => [] },
    stockLot: {
      findMany: async ({ where }) => S.lots.filter((l) => l.warehouseId === where.warehouseId && l.productId === where.productId && l.variantId === where.variantId && (!where.id || l.id === where.id)),
      findFirst: async ({ where }) => S.lots.find((l) => l.id === where.id) || null,
      findFirstOrThrow: async ({ where }) => S.lots.find((l) => l.id === where.id),
      create: async ({ data }) => { const l = { id: id('lot'), quality: 'RELEASED', ...data }; S.lots.push(l); return l; },
    },
    stockMovement: {
      create: async ({ data }) => { const m = { id: id('sm'), ...data }; S.moves.push(m); return m; },
      groupBy: async ({ by, where }) => {
        const g = new Map();
        for (const m of S.moves) {
          if (where.lotId?.in ? !where.lotId.in.includes(m.lotId) : (m.warehouseId !== where.warehouseId || m.productId !== where.productId || m.variantId !== where.variantId)) continue;
          const k = by.map((f) => m[f]).join('|'); const cur = g.get(k) ?? { ...Object.fromEntries(by.map((f) => [f, m[f]])), _sum: { quantity: new Dec('0') } };
          cur._sum.quantity = cur._sum.quantity.add(m.quantity); g.set(k, cur);
        }
        return [...g.values()];
      },
    },
    stockTransfer: {
      create: async ({ data }) => { const t = { id: id('t'), status: 'IN_TRANSIT', discrepancy: 'NONE', ...data }; S.transfers.push(t); return t; },
      update: async ({ where, data }) => Object.assign(S.transfers.find((t) => t.id === where.id), data),
      findFirst: async ({ where }) => build(S.transfers.find((t) => t.id === where.id)),
      findFirstOrThrow: async ({ where }) => build(S.transfers.find((t) => t.id === where.id)),
    },
    stockTransferLine: {
      create: async ({ data }) => { const l = { id: id('tl'), qtyReceived: null, ...data }; S.tlines.push(l); return l; },
      update: async ({ where, data }) => Object.assign(S.tlines.find((l) => l.id === where.id), data),
    },
    stockTransferLot: {
      createMany: async ({ data }) => data.forEach((d) => S.tlots.push({ id: id('tp'), receivedLotId: null, qtyReceived: null, ...d })),
      update: async ({ where, data }) => Object.assign(S.tlots.find((l) => l.id === where.id), data),
    },
  };
  const build = (t) => t && ({ ...t, lines: S.tlines.filter((l) => l.transferId === t.id).map((l) => ({ ...l, lots: S.tlots.filter((p) => p.lineId === l.id).map((p) => ({ ...p, lot: S.lots.find((x) => x.id === p.lotId) })) })) });
  const snap = () => JSON.stringify([S.moves, S.lots, S.transfers, S.tlines, S.tlots, [...S.counters]], function (k, v) { const raw = this[k]; return raw instanceof Date ? { $d: raw.getTime() } : raw instanceof Dec ? { $n: String(raw.n) } : v; });
  const restore = (j) => { const rev = (k, v) => (v && v.$d !== undefined ? new Date(v.$d) : v && v.$n !== undefined ? Dec.of(BigInt(v.$n)) : v); const a = JSON.parse(j, rev); S.moves = a[0]; S.lots = a[1]; S.transfers = a[2]; S.tlines = a[3]; S.tlots = a[4]; S.counters = new Map(a[5]); };
  // Like a real transaction: if the work throws, nothing it wrote is kept.
  const db = { run: async (_t, w) => w(tx), runAudited: async (_t, _u, w, spec) => { const before = snap(); try { const r = await w(tx); spec.metadata?.(r); return r; } catch (e) { restore(before); throw e; } } };
  const { StockLedgerService } = loadTs('src/inventory/stock-ledger.service.ts', stubs);
  const { DocumentNumberService } = loadTs('src/numbering/document-number.service.ts', stubs);
  const { TransfersService } = loadTs('src/transfers/transfers.service.ts', stubs);
  const numbers = new DocumentNumberService();
  const ledger = new StockLedgerService(numbers);
  const flour = { id: 'flour', name: 'Flour', kind: 'MATERIAL', isActive: true, tracksLots: true, shelfLifeDays: null, costPrice: new Dec('2') };
  const sugar = { id: 'sugar', name: 'Sugar', kind: 'MATERIAL', isActive: true, tracksLots: false, shelfLifeDays: null, costPrice: new Dec('1') };
  S.products.push(flour, sugar);
  const balance = (wh, pid) => S.moves.filter((m) => m.warehouseId === wh && m.productId === pid).reduce((s, m) => s + Number(m.quantity.toString()) * (['ISSUE', 'TRANSFER_OUT'].includes(m.movementType) ? -1 : 1), 0);
  return { S, tx, ledger, transfers: new TransfersService(db, ledger, numbers), balance };
}
const recv = (w, wh, qty, expiry, extra = {}) => w.ledger.post(w.tx, 't', 'u', { warehouseId: wh, productId: 'flour', movementType: 'RECEIPT', quantity: new Dec(qty), expiryAt: expiry, occurredAt: day(-5), ...extra });

test('a lot-tracked receipt makes a numbered lot and needs an expiry', async () => {
  const w = world();
  await assert.rejects(recv(w, 'w1', '10', null), /expiry date/);
  await recv(w, 'w1', '10', day(30));
  assert.equal(w.S.lots.length, 1); assert.equal(w.S.lots[0].no, 'LOT-00001');
  assert.equal(w.S.lots[0].expiryAt.getTime(), day(30).getTime());
});

test('issues take the earliest-expiring usable lot first and skip expired and held lots', async () => {
  const w = world();
  await recv(w, 'w1', '10', day(-1));            // expired
  await recv(w, 'w1', '10', day(40));
  await recv(w, 'w1', '10', day(5));             // earliest usable
  await recv(w, 'w1', '10', day(2));
  w.S.lots[3].quality = 'HOLD';                  // held, earlier still
  const rows = await w.ledger.postMany(w.tx, 't', 'u', { warehouseId: 'w1', productId: 'flour', movementType: 'ISSUE', quantity: new Dec('15') });
  assert.deepEqual(rows.map((r) => [r.lotId, r.quantity.toString()]), [[w.S.lots[2].id, '10'], [w.S.lots[1].id, '5']]);
  await assert.rejects(w.ledger.postMany(w.tx, 't', 'u', { warehouseId: 'w1', productId: 'flour', movementType: 'ISSUE', quantity: new Dec('6') }), /Insufficient usable stock/);
  assert.equal(w.balance('w1', 'flour'), 25, 'failed issue posted nothing');
});

test('an expired lot can only be written off by name and with a reason, never sent on', async () => {
  const w = world();
  await recv(w, 'w1', '10', day(-1));
  const lotId = w.S.lots[0].id;
  await assert.rejects(w.ledger.postMany(w.tx, 't', 'u', { warehouseId: 'w1', productId: 'flour', movementType: 'ISSUE', quantity: new Dec('4'), lotId }), /say why/);
  await assert.rejects(w.ledger.postMany(w.tx, 't', 'u', { warehouseId: 'w1', productId: 'flour', movementType: 'TRANSFER_OUT', quantity: new Dec('4'), lotId, notes: 'x' }), /cannot be sent/);
  await assert.rejects(w.ledger.postMany(w.tx, 't', 'u', { warehouseId: 'w1', productId: 'flour', movementType: 'ISSUE', quantity: new Dec('40'), lotId, notes: 'waste' }), /holds only/);
  await w.ledger.postMany(w.tx, 't', 'u', { warehouseId: 'w1', productId: 'flour', movementType: 'ISSUE', quantity: new Dec('4'), lotId, notes: 'expired: waste' });
  assert.equal(w.balance('w1', 'flour'), 6);
});

test('items without lots refuse a lot id; plain stock still works', async () => {
  const w = world();
  await assert.rejects(w.ledger.post(w.tx, 't', 'u', { warehouseId: 'w1', productId: 'sugar', movementType: 'RECEIPT', quantity: new Dec('1'), lotId: 'x' }), /does not track lots/);
  await w.ledger.post(w.tx, 't', 'u', { warehouseId: 'w1', productId: 'sugar', movementType: 'RECEIPT', quantity: new Dec('3') });
  await assert.rejects(w.ledger.post(w.tx, 't', 'u', { warehouseId: 'w1', productId: 'sugar', movementType: 'ISSUE', quantity: new Dec('4') }), /Insufficient stock/);
});

test('transfer: send takes stock out, receive makes child lots with the same expiry', async () => {
  const w = world();
  await recv(w, 'w1', '10', day(5)); await recv(w, 'w1', '10', day(20));
  await w.ledger.post(w.tx, 't', 'u', { warehouseId: 'w1', productId: 'sugar', movementType: 'RECEIPT', quantity: new Dec('8') });
  const t = await w.transfers.send('t', 'u', { fromWarehouseId: 'w1', toWarehouseId: 'w2', lines: [{ productId: 'flour', qty: 14 }, { productId: 'sugar', qty: 8 }] });
  assert.equal(t.status, 'IN_TRANSIT'); assert.equal(t.no, 'STX-00001');
  assert.equal(w.balance('w1', 'flour'), 6); assert.equal(w.balance('w2', 'flour'), 0, 'not at the receiver yet');
  await assert.rejects(w.transfers.send('t', 'u', { fromWarehouseId: 'w1', toWarehouseId: 'w1', lines: [] }), /two different places/);
  const done = await w.transfers.receive('t', 'u', t.id, {});
  assert.equal(done.status, 'RECEIVED'); assert.equal(done.discrepancy, 'NONE');
  assert.equal(w.balance('w2', 'flour'), 14); assert.equal(w.balance('w2', 'sugar'), 8);
  const child = w.S.lots.filter((l) => l.warehouseId === 'w2');
  assert.equal(child.length, 2); assert.deepEqual(child.map((l) => l.expiryAt.getTime()).sort(), [day(5).getTime(), day(20).getTime()]);
  assert.ok(child.every((l) => l.parentId && l.source === 'TRANSFER'));
  await assert.rejects(w.transfers.receive('t', 'u', t.id, {}), /no longer in transit/);
});

test('transfer: a short receipt needs a note, opens a discrepancy, and can be returned or written off', async () => {
  const w = world();
  await recv(w, 'w1', '10', day(5));
  const t = await w.transfers.send('t', 'u', { fromWarehouseId: 'w1', toWarehouseId: 'w2', lines: [{ productId: 'flour', qty: 10 }] });
  const line = w.S.tlines[0].id;
  await assert.rejects(w.transfers.receive('t', 'u', t.id, { lines: [{ lineId: line, qtyReceived: 11 }] }), /More arrived/);
  await assert.rejects(w.transfers.receive('t', 'u', t.id, { lines: [{ lineId: line, qtyReceived: 7 }] }), /discrepancy note/);
  const r = await w.transfers.receive('t', 'u', t.id, { lines: [{ lineId: line, qtyReceived: 7 }], discrepancyNote: '3 bags split' });
  assert.equal(r.discrepancy, 'OPEN'); assert.equal(w.balance('w2', 'flour'), 7); assert.equal(w.balance('w1', 'flour'), 0);
  const res = await w.transfers.resolve('t', 'u', t.id, { resolution: 'RETURNED', note: 'found in the van' });
  assert.equal(res.discrepancy, 'RESOLVED'); assert.equal(w.balance('w1', 'flour'), 3, 'missing stock back at the sender');
  await assert.rejects(w.transfers.resolve('t', 'u', t.id, { resolution: 'WRITTEN_OFF', note: 'x' }), /no open discrepancy/);
});

test('transfer: cancelling in transit puts everything back into the original lots', async () => {
  const w = world();
  await recv(w, 'w1', '10', day(5)); await recv(w, 'w1', '10', day(9));
  const lotCount = w.S.lots.length;
  const t = await w.transfers.send('t', 'u', { fromWarehouseId: 'w1', toWarehouseId: 'w2', lines: [{ productId: 'flour', qty: 12 }] });
  const c = await w.transfers.cancel('t', 'u', t.id, { reason: 'wrong van' });
  assert.equal(c.status, 'CANCELLED'); assert.equal(w.balance('w1', 'flour'), 20); assert.equal(w.S.lots.length, lotCount, 'no new lots');
  const bal = await w.ledger.lotBalances(w.tx, 't', w.S.lots.map((l) => l.id));
  assert.deepEqual(w.S.lots.map((l) => bal.get(l.id)), [10_000_000n, 10_000_000n]);
  await assert.rejects(w.transfers.cancel('t', 'u', t.id, {}), /no longer in transit/);
});

test('routes: lots and transfers are guarded and the sensitive ones are role-limited', () => {
  const c = read('src/transfers/transfers.controller.ts');
  assert.match(c, /@UseGuards\(JwtAuthGuard, TenantGuard, RolesGuard\)/);
  assert.match(c, /@Post\(':id\/resolve'\) @Roles\(UserRole.OWNER, UserRole.ADMIN\)/);
  assert.ok(!/@Delete|@Put|@Patch/.test(c), 'transfers are never edited or deleted');
  assert.match(read('src/lots/lots.controller.ts'), /@Patch\(':id\/quality'\) @Roles\(UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER\)/);
});

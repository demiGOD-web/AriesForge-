// Parity: the figures the old web app shows (stock value, stock quantities, bills owed) must equal what the importer loads, plus what it
// reports as skipped. The old figures are worked out here straight from the old company file with the old app's own rules
// (stockValues and unitCost in frontend/js/app), not through the planner, so a planner mistake cannot hide itself.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { plan } = require('../scripts/legacy-import/plan.cjs');

const demoPath = path.join(__dirname, '..', '..', 'frontend', 'data', 'demo', 'db.json');
const demo = fs.existsSync(demoPath) ? JSON.parse(fs.readFileSync(demoPath, 'utf8')).data : null;
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-6 * Math.max(1, Math.abs(a), Math.abs(b)), `${msg}: ${a} vs ${b}`);

// The old app's rules (21-home.js stockValues, 07-persistence.js unitCost)
function oldUnitCost(p, variant) {
  if (!p) return 0;
  if ((p.variants || []).length) { const v = p.variants.find((x) => x.label === variant); return v ? v.cost : 0; }
  return p.cost;
}
function oldStock(db) {
  const rows = [];
  for (const [k, q] of Object.entries(db.stock || {})) {
    const [loc, kind, id, variant = ''] = k.split('|');
    if (!(q > 0)) continue;
    const item = kind === 'm' ? (db.materials || []).find((m) => m.id === id) : (db.products || []).find((p) => p.id === id);
    const unit = kind === 'm' ? (item ? item.cost : 0) : oldUnitCost(item, variant);
    rows.push({ key: k, loc, qty: q, value: unit * q });
  }
  return rows;
}
function check(db, label) {
  const r = plan(db, { country: 'ZA', currency: 'ZAR', hourlyHours: 173, openingDate: '2026-12-01' });
  const old = oldStock(db);
  const skipped = new Set(r.skipped.filter((s) => s.domain === 'stock').map((s) => s.legacyId));
  const moved = r.steps.filter((s) => s.domain === 'stock');
  // every old position is either planned or skipped with a reason, never lost
  assert.equal(old.length, moved.length + old.filter((o) => skipped.has(o.key)).length, label + ': positions planned or skipped');
  let planned = 0, skippedValue = 0;
  for (const o of old) {
    const step = moved.find((s) => s.legacyId === o.key);
    if (!step) { assert.ok(skipped.has(o.key), label + ': ' + o.key + ' is neither planned nor skipped'); skippedValue += o.value; continue; }
    const qty = step.create.bodies.reduce((a, b) => a + Number(b.quantity), 0);
    near(qty, o.qty, `${label}: quantity of ${o.key}`);
    const value = step.create.bodies.reduce((a, b) => a + Number(b.quantity) * Number(b.unitCost || 0), 0);
    near(value, o.value, `${label}: value of ${o.key}`);
    near(r.opening.stockValues[o.key], o.value, `${label}: opening stock value of ${o.key}`);
    planned += value;
  }
  near(planned + skippedValue, old.reduce((a, o) => a + o.value, 0), label + ': total stock value is the loaded value plus what was skipped');
  // bills owed: unpaid bills loaded plus those skipped equal what the old app owes
  const owed = (db.bills || []).filter((b) => b.status === 'unpaid').reduce((a, b) => a + Number(b.amount), 0);
  const loaded = Object.values(r.opening.billAmounts).reduce((a, b) => a + b, 0);
  const skippedBills = r.skipped.filter((s) => s.domain === 'bills').reduce((a, s) => a + Number((db.bills.find((b) => b.id === s.legacyId) || {}).amount || 0), 0);
  near(loaded + skippedBills, owed, label + ': bills owed');
  return r;
}

test('the demo company: stock quantities, stock value and bills owed match the old app', { skip: !demo }, () => {
  const r = check(demo, 'demo');
  assert.equal(r.skipped.length, 0, 'nothing in the demo is lost');
});
test('sizes are valued at the size cost, as the old app does, and a size with no cost is valued at zero there and flagged here', () => {
  const db = {
    locations: [{ id: 'l1', code: 'B1', name: 'Bakery', type: 'Bakery' }],
    materials: [{ id: 'm1', code: 'M1', name: 'Flour', unit: 'kg', cost: 6.5 }],
    products: [{ id: 'p1', code: 'P1', name: 'Cake', cost: 10, price: 25, variants: [{ label: '8 inch', cost: 8, price: 20 }, { label: '6 inch', cost: 5, price: 15 }] }, { id: 'p2', code: 'P2', name: 'Bun', cost: 1.25, price: 2 }],
    suppliers: [{ id: 's1', name: 'Mill' }],
    stock: { 'l1|m|m1|': 12.5, 'l1|p|p1|8 inch': 3, 'l1|p|p1|6 inch': 4, 'l1|p|p2|': 100, 'l1|p|p1|9 inch': 2, 'l1|m|m1|bad': -2 },
    bills: [{ id: 'b1', no: 'B-1', supplierId: 's1', amount: 1000.5, status: 'unpaid' }, { id: 'b2', no: 'B-2', supplierId: 's1', amount: 75, status: 'unpaid' }, { id: 'b3', no: 'B-3', supplierId: 's1', amount: 10, status: 'paid' }, { id: 'b4', no: 'B-4', supplierId: 'gone', amount: 20, status: 'unpaid' }],
  };
  const r = check(db, 'synthetic');
  near(r.opening.stockValues['l1|p|p1|8 inch'], 24, 'an 8 inch cake is worth 3 x 8, not 3 x 10');
  assert.ok(r.skipped.some((s) => s.domain === 'stock' && /Size "9 inch"/.test(s.reason)), 'a size the item does not have is reported, not loaded');
  assert.ok(r.skipped.some((s) => s.domain === 'bills' && /supplier was not imported/.test(s.reason)));
});

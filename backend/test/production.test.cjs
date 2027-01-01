// Step 2: recipes, sub-recipes and production runs. Logic against in-memory stand-ins; the real database is covered by
// test/sql/rls-isolation.sql, test/sql/production-guards.sql and test/e2e/api.e2e.mjs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');

const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const schema = read('prisma/schema.prisma');
const enumVals = (n) => ((schema.match(new RegExp(`^enum ${n} \\{([\\s\\S]*?)^\\}`, 'm')) || [])[1] || '').split('\n').map((l) => l.trim()).filter((l) => /^[A-Z_]+$/.test(l));
const enums = (n) => Object.fromEntries(enumVals(n).map((v) => [v, v]));

// A small exact decimal (6 places) with just what the services call.
class Dec {
  constructor(v) { const m = /^(-?)(\d+)(?:\.(\d*))?$/.exec(String(v?.s ?? v)); const f = (m[3] || '').padEnd(6, '0').slice(0, 6); this.n = BigInt(m[2]) * 1000000n + BigInt(f); if (m[1]) this.n = -this.n; }
  static of(n) { const d = new Dec('0'); d.n = n; return d; }
  add(o) { return Dec.of(this.n + o.n); } negated() { return Dec.of(-this.n); }
  lt(o) { return this.n < o.n; } lte(o) { return this.n <= (o.n ?? BigInt(o) * 1000000n); } isNegative() { return this.n < 0n; }
  toFixed(k = 6) { const a = this.n < 0n ? -this.n : this.n; return (this.n < 0n ? '-' : '') + (a / 1000000n) + '.' + (a % 1000000n).toString().padStart(6, '0').slice(0, k); }
  toString() { return this.toFixed(6).replace(/\.?0+$/, ''); }
}
const prismaStub = { Prisma: { Decimal: Dec }, ItemKind: enums('ItemKind'), RecipeKind: enums('RecipeKind'), LocationType: enums('LocationType'), StockMovementType: enums('StockMovementType') };
const stubs = { '@nestjs/common': nestCommon, '@prisma/client': prismaStub };
const mathMod = () => loadTs('src/recipes/recipe-math.ts', stubs);
const M = (x) => BigInt(Math.round(x * 1e6));

test('recipe math: scaling, sub-recipes, loops, depth, size pick, cost', () => {
  const m = mathMod();
  const g = new Map([
    ['cake', { id: 'cake', batchQty: M(2), lines: [{ materialId: 'flour', qty: M(1) }, { componentId: 'icing', qty: M(0.5) }] }],
    ['icing', { id: 'icing', batchQty: M(1), lines: [{ materialId: 'sugar', qty: M(0.6) }, { materialId: 'butter', qty: M(0.4) }] }],
  ]);
  const need = m.flatten(g, 'cake', M(4)); // two batches
  assert.equal(need.get('flour'), M(2)); assert.equal(need.get('sugar'), M(0.6)); assert.equal(need.get('butter'), M(0.4));
  assert.equal(m.mulDiv(1n, 1n, 3n), 0n); assert.equal(m.mulDiv(2n, 1n, 3n), 1n, 'half up');
  g.set('icing', { id: 'icing', batchQty: M(1), lines: [{ componentId: 'cake', qty: M(1) }] });
  assert.throws(() => m.flatten(g, 'cake', M(2)), /uses itself/);
  const chain = new Map(); for (let i = 0; i < 9; i++) chain.set('r' + i, { id: 'r' + i, batchQty: M(1), lines: i < 8 ? [{ componentId: 'r' + (i + 1), qty: M(1) }] : [{ materialId: 'x', qty: M(1) }] });
  assert.throws(() => m.flatten(chain, 'r0', M(1)), /levels deep/);
  const list = [{ id: 'base', variantId: null, isActive: true }, { id: 'v8', variantId: 'v8', isActive: true }, { id: 'v6off', variantId: 'v6', isActive: false }];
  assert.equal(m.pickRecipe(list, 'v8').id, 'v8'); assert.equal(m.pickRecipe(list, 'v6').id, 'base', 'inactive is ignored, falls back to base');
  assert.equal(m.pickRecipe(list.filter((x) => x.id !== 'base'), 'v6'), null);
  const c = m.costOf(new Map([['a', M(2)], ['b', M(1)]]), new Map([['a', M(10)], ['b', null]]));
  assert.equal(c.total, M(20)); assert.deepEqual(c.missing, ['b']);
});

// ---------- in-memory store ----------
function world() {
  const S = { products: [], variants: [], recipes: [], lines: [], moves: [], runs: [], runLines: [], counters: new Map(), warehouses: [{ id: 'w1', isActive: true, code: 'BAK-01', name: 'Bakery' }] };
  let n = 0; const id = (p) => p + ++n;
  const match = (row, where = {}) => Object.entries(where).every(([k, v]) => {
    if (k === 'NOT') return !match(row, v);
    if (v && typeof v === 'object' && 'in' in v) return v.in.includes(row[k]);
    if (v && typeof v === 'object' && !(v instanceof Dec) && !Array.isArray(v)) return true; // relation filters handled by caller
    return row[k] === v;
  });
  const tx = {
    $executeRaw: async () => 0,
    $queryRawUnsafe: async (_s, _i, tenant, key, prefix, padding) => { const k = tenant + key; const v = S.counters.get(k) ?? 1; S.counters.set(k, v + 1); return [{ prefix, padding, issued: v }]; },
    warehouse: { findFirst: async ({ where }) => S.warehouses.find((w) => match(w, { id: where.id, isActive: where.isActive })) || null },
    product: {
      findFirst: async ({ where }) => S.products.find((p) => match(p, where)) || null,
      findMany: async ({ where }) => S.products.filter((p) => match(p, where)),
    },
    productVariant: { findMany: async ({ where }) => S.variants.filter((v) => match(v, where)), findFirst: async ({ where }) => S.variants.find((v) => match(v, where)) || null },
    recipe: {
      findMany: async ({ where }) => S.recipes.filter((r) => match(r, where)).map((r) => ({ ...r, lines: S.lines.filter((l) => l.recipeId === r.id) })),
      findFirst: async ({ where }) => { const r = S.recipes.find((x) => match(x, where)); return r ? { ...r, lines: S.lines.filter((l) => l.recipeId === r.id) } : null; },
      create: async ({ data }) => { const r = { id: id('rc'), isActive: true, createdAt: new Date(), ...data }; r.productId = r.productId ?? null; r.variantId = r.variantId ?? null; S.recipes.push(r); return r; },
      update: async ({ where, data }) => { const r = S.recipes.find((x) => x.id === where.id); for (const [k, v] of Object.entries(data)) if (v !== undefined) r[k] = v; return r; },
    },
    recipeLine: {
      createMany: async ({ data }) => { data.forEach((d) => S.lines.push({ id: id('ln'), ...d })); },
      deleteMany: async ({ where }) => { S.lines = S.lines.filter((l) => l.recipeId !== where.recipeId); },
      count: async ({ where }) => S.lines.filter((l) => l.componentId === where.componentId && S.recipes.find((r) => r.id === l.recipeId)?.isActive).length,
    },
    stockMovement: {
      groupBy: async ({ where }) => {
        const by = {}; for (const m of S.moves.filter((x) => x.warehouseId === where.warehouseId && x.productId === where.productId && x.variantId === where.variantId)) by[m.movementType] = (by[m.movementType] ?? new Dec('0')).add(m.quantity);
        return Object.entries(by).map(([movementType, q]) => ({ movementType, _sum: { quantity: q } }));
      },
      create: async ({ data }) => { const m = { id: id('sm'), ...data }; S.moves.push(m); return m; },
    },
    productionRun: { create: async ({ data }) => { const r = { id: id('run'), ...data }; S.runs.push(r); return r; } },
    productionRunLine: { createMany: async ({ data }) => { S.runLines.push(...data); } },
  };
  const db = { run: async (_t, w) => w(tx), runAudited: async (_t, _u, w, spec) => { const r = await w(tx); spec.metadata?.(r); return r; } };
  const add = (p) => { const row = { id: id('p'), isActive: true, kind: 'PRODUCT', costPrice: null, ...p }; S.products.push(row); return row; };
  const stock = (wh, pid, vid, q, type = 'RECEIPT') => S.moves.push({ id: id('sm'), warehouseId: wh, productId: pid, variantId: vid ?? null, movementType: type, quantity: new Dec(String(q)) });
  const onHand = (pid, vid = null) => S.moves.filter((m) => m.productId === pid && m.variantId === vid).reduce((s, m) => s + Number(m.quantity.toString()) * (m.movementType === 'ISSUE' ? -1 : 1), 0);
  return { S, tx, db, add, stock, onHand };
}
function services(w) {
  const { RecipesService } = loadTs('src/recipes/recipes.service.ts', stubs);
  const { ProductionService } = loadTs('src/production/production.service.ts', stubs);
  const { StockLedgerService } = loadTs('src/inventory/stock-ledger.service.ts', stubs);
  const { DocumentNumberService } = loadTs('src/numbering/document-number.service.ts', stubs);
  const recipes = new RecipesService(w.db);
  return { recipes, production: new ProductionService(w.db, recipes, new StockLedgerService(new DocumentNumberService()), new DocumentNumberService()) };
}
function bakery() {
  const w = world();
  const flour = w.add({ name: 'Flour', kind: 'MATERIAL', unit: 'kg', costPrice: new Dec('10') });
  const sugar = w.add({ name: 'Sugar', kind: 'MATERIAL', unit: 'kg', costPrice: new Dec('5') });
  const butter = w.add({ name: 'Butter', kind: 'MATERIAL', unit: 'kg', costPrice: new Dec('20') });
  const cake = w.add({ name: 'Vanilla cake' });
  const v6 = { id: 'v6', tenantId: 't1', productId: cake.id, label: '6 inch', isActive: true }; const v8 = { id: 'v8', tenantId: 't1', productId: cake.id, label: '8 inch', isActive: true };
  w.S.variants.push(v6, v8);
  for (const p of w.S.products) p.tenantId = 't1';
  w.S.warehouses.forEach((x) => (x.tenantId = 't1'));
  return { w, flour, sugar, butter, cake, v6, v8 };
}
const T = 't1', U = 'u1';

test('recipes: product recipe with a sub-recipe; one active recipe per product and size; kinds are checked', async () => {
  const { w, flour, sugar, butter, cake, v8 } = bakery(); const { recipes } = services(w);
  const icing = await recipes.create(T, U, { kind: 'SUB_RECIPE', name: 'Buttercream', unit: 'kg', batchQty: 1, lines: [{ materialId: sugar.id, qty: 0.6 }, { materialId: butter.id, qty: 0.4 }] });
  const base = await recipes.create(T, U, { productId: cake.id, batchQty: 2, otherCost: 3, lines: [{ materialId: flour.id, qty: 1 }, { componentId: icing.id, qty: 0.5 }] });
  assert.equal(base.kind, 'PRODUCT');
  await assert.rejects(() => recipes.create(T, U, { productId: cake.id, batchQty: 1, lines: [{ materialId: flour.id, qty: 1 }] }), /already has an active base recipe/);
  const own = await recipes.create(T, U, { productId: cake.id, variantId: v8.id, batchQty: 1, lines: [{ materialId: flour.id, qty: 2 }] });
  assert.equal(own.variantId, 'v8', 'a size can have its own recipe next to the base one');
  await assert.rejects(() => recipes.create(T, U, { productId: cake.id, variantId: 'nope', batchQty: 1, lines: [{ materialId: flour.id, qty: 1 }] }), /does not belong/);
  await assert.rejects(() => recipes.create(T, U, { productId: flour.id, batchQty: 1, lines: [{ materialId: sugar.id, qty: 1 }] }), /Only a finished product has a recipe/);
  await assert.rejects(() => recipes.create(T, U, { productId: cake.id, variantId: 'v6', batchQty: 1, lines: [{ materialId: cake.id, qty: 1 }] }), /not an active raw material/);
  await assert.rejects(() => recipes.create(T, U, { productId: cake.id, variantId: 'v6', batchQty: 1, lines: [{ materialId: flour.id, componentId: icing.id, qty: 1 }] }), /either a raw material or a sub-recipe/);
  await assert.rejects(() => recipes.create(T, U, { kind: 'SUB_RECIPE', batchQty: 1, lines: [{ materialId: flour.id, qty: 1 }] }), /name and a unit/);
  const merged = await recipes.create(T, U, { productId: cake.id, variantId: 'v6', batchQty: 1, lines: [{ materialId: flour.id, qty: 1 }, { materialId: flour.id, qty: 0.5 }] });
  assert.equal(w.S.lines.filter((l) => l.recipeId === merged.id).length, 1, 'repeats of one material are merged');
  assert.equal(Number(w.S.lines.find((l) => l.recipeId === merged.id).qty.toString()), 1.5);
});

test('recipes: loops through sub-recipes are refused; a used sub-recipe cannot be switched off', async () => {
  const { w, flour, sugar } = bakery(); const { recipes } = services(w);
  const a = await recipes.create(T, U, { kind: 'SUB_RECIPE', name: 'A', unit: 'kg', batchQty: 1, lines: [{ materialId: flour.id, qty: 1 }] });
  const b = await recipes.create(T, U, { kind: 'SUB_RECIPE', name: 'B', unit: 'kg', batchQty: 1, lines: [{ componentId: a.id, qty: 1 }] });
  await assert.rejects(() => recipes.replaceLines(T, U, a.id, { lines: [{ componentId: b.id, qty: 1 }] }), /uses itself/);
  await assert.rejects(() => recipes.replaceLines(T, U, a.id, { lines: [{ componentId: a.id, qty: 1 }] }), /uses itself/);
  await recipes.replaceLines(T, U, a.id, { lines: [{ materialId: sugar.id, qty: 2 }] });
  assert.equal(w.S.lines.filter((l) => l.recipeId === a.id).length, 1);
  await assert.rejects(() => recipes.update(T, U, a.id, { isActive: false }), /used by 1 active recipe/);
});

test('production: suggest scales the recipe and costs it; the size recipe wins over the base', async () => {
  const { w, flour, sugar, butter, cake, v6, v8 } = bakery(); const { recipes, production } = services(w);
  const icing = await recipes.create(T, U, { kind: 'SUB_RECIPE', name: 'Buttercream', unit: 'kg', batchQty: 1, lines: [{ materialId: sugar.id, qty: 0.6 }, { materialId: butter.id, qty: 0.4 }] });
  await recipes.create(T, U, { productId: cake.id, batchQty: 2, otherCost: 3, lines: [{ materialId: flour.id, qty: 1 }, { componentId: icing.id, qty: 0.5 }] });
  const s = await production.suggest(T, { productId: cake.id, variantId: v6.id, qty: 4 });
  const q = Object.fromEntries(s.lines.map((l) => [l.name, l.qty]));
  assert.deepEqual(q, { Butter: '0.400000', Flour: '2.000000', Sugar: '0.600000' });
  assert.equal(s.materialCost, '31.000000'); assert.equal(s.otherCost, '6.000000'); assert.equal(s.totalCost, '37.000000'); assert.equal(s.unitCost, '9.250000');
  await recipes.create(T, U, { productId: cake.id, variantId: v8.id, batchQty: 1, lines: [{ materialId: flour.id, qty: 3 }] });
  const s8 = await production.suggest(T, { productId: cake.id, variantId: v8.id, qty: 2 });
  assert.deepEqual(s8.lines.map((l) => [l.name, l.qty]), [['Flour', '6.000000']]);
  await assert.rejects(() => production.suggest(T, { productId: cake.id, qty: 1 }), /Choose a size/);
  await assert.rejects(() => production.suggest(T, { productId: flour.id }), /Only a finished product/);
});

test('production: a run uses the materials, receives the product at cost, and records plan versus actual', async () => {
  const { w, flour, sugar, butter, cake, v8 } = bakery(); const { recipes, production } = services(w);
  const icing = await recipes.create(T, U, { kind: 'SUB_RECIPE', name: 'Buttercream', unit: 'kg', batchQty: 1, lines: [{ materialId: sugar.id, qty: 0.6 }, { materialId: butter.id, qty: 0.4 }] });
  const rec = await recipes.create(T, U, { productId: cake.id, batchQty: 2, otherCost: 3, lines: [{ materialId: flour.id, qty: 1 }, { componentId: icing.id, qty: 0.5 }] });
  w.stock('w1', flour.id, null, 50); w.stock('w1', sugar.id, null, 20); w.stock('w1', butter.id, null, 20);
  const r = await production.createRun(T, U, { warehouseId: 'w1', productId: cake.id, variantId: v8.id, qtyOut: 4 });
  assert.equal(r.no, 'PRD-00001'); assert.equal(r.recipeId, rec.id); assert.equal(r.totalCost.toString(), '37'); assert.equal(r.unitCost.toString(), '9.25');
  assert.equal(w.onHand(flour.id), 48); assert.equal(w.onHand(sugar.id), 19.4); assert.equal(w.onHand(butter.id), 19.6);
  assert.equal(w.onHand(cake.id, v8.id), 4, 'received into the right size');
  const out = w.S.moves.find((m) => m.productId === cake.id);
  assert.equal(out.unitCost.toString(), '9.25'); assert.equal(out.reference, 'PRD-00001');
  assert.equal(w.S.runLines.length, 3);
  const second = await production.createRun(T, U, { warehouseId: 'w1', productId: cake.id, variantId: v8.id, qtyOut: 2, lines: [{ materialId: flour.id, qty: 1.5 }, { materialId: sugar.id, qty: 0.4 }] });
  assert.equal(second.no, 'PRD-00002', 'numbers come from the series');
  const fl = w.S.runLines.find((l) => l.runId === second.id && l.materialId === flour.id);
  assert.deepEqual([fl.plannedQty.toString(), fl.actualQty.toString()], ['1', '1.5']);
  assert.equal(second.materialCost.toString(), String(1.5 * 10 + 0.4 * 5), 'cost follows what was really used');
});

test('production: refuses what would be wrong, before posting the output', async () => {
  const { w, flour, sugar, cake, v8 } = bakery(); const { recipes, production } = services(w);
  await recipes.create(T, U, { productId: cake.id, batchQty: 1, lines: [{ materialId: flour.id, qty: 1 }] });
  w.stock('w1', flour.id, null, 1);
  await assert.rejects(() => production.createRun(T, U, { warehouseId: 'w1', productId: cake.id, variantId: v8.id, qtyOut: 5 }), /Insufficient stock of Flour/);
  assert.equal(w.S.moves.filter((m) => m.productId === cake.id).length, 0, 'no product was received');
  await assert.rejects(() => production.createRun(T, U, { warehouseId: 'w1', productId: cake.id, variantId: v8.id, qtyOut: 1, lines: [{ materialId: cake.id, qty: 1 }] }), /not an active raw material/);
  await assert.rejects(() => production.createRun(T, U, { warehouseId: 'w1', productId: cake.id, variantId: v8.id, qtyOut: 1, lines: [{ materialId: sugar.id, qty: 0 }] }), /No materials were used/);
  const none = world(); none.S.warehouses.forEach((x) => (x.tenantId = 't1'));
  const p = none.add({ name: 'Bun', tenantId: 't1' }); none.add({ name: 'Yeast', kind: 'MATERIAL', tenantId: 't1' });
  await assert.rejects(() => services(none).production.createRun(T, U, { warehouseId: 'w1', productId: p.id, qtyOut: 1 }), /No recipe on file/);
  const warn = await (async () => { const x = bakery(); const s = services(x.w); const nocost = x.w.add({ name: 'Sprinkles', kind: 'MATERIAL', tenantId: 't1', costPrice: null }); x.w.stock('w1', nocost.id, null, 5); return s.production.createRun(T, U, { warehouseId: 'w1', productId: x.cake.id, variantId: x.v8.id, qtyOut: 1, lines: [{ materialId: nocost.id, qty: 1 }] }); })();
  assert.equal(warn.materialsWithoutCost.length, 1, 'a material with no cost is reported, not hidden');
});

test('wiring: routes, roles, immutability and RLS/export cover the production tables', () => {
  const rc = read('src/recipes/recipes.controller.ts'), pc = read('src/production/production.controller.ts');
  assert.match(rc, /@Post\(\) @Roles\(UserRole\.OWNER, UserRole\.ADMIN, UserRole\.ACCOUNTANT\)/, 'finance writes recipes');
  assert.doesNotMatch(rc, /@Delete/, 'recipes are switched off, never deleted');
  assert.doesNotMatch(pc, /@(Patch|Put|Delete)/, 'runs cannot be edited or deleted');
  assert.match(pc, /@Post\('runs'\) @Roles\(UserRole\.OWNER, UserRole\.ADMIN, UserRole\.MANAGER\)/);
  const g = read('prisma/migrations/0016_production_guards/migration.sql');
  for (const t of ['production_run_no_update', 'production_run_line_no_update', 'production_run_no_truncate', 'recipe_line_validate', 'recipe_validate']) assert.match(g, new RegExp(t));
  assert.doesNotMatch(g, /CREATE\s+(TABLE|TYPE)/i);
  const rls = read('prisma/security/rls-template/tenant_policies.sql'), exp = read('src/tenant/company-export.service.ts');
  for (const t of ['Recipe', 'RecipeLine', 'ProductionRun', 'ProductionRunLine']) { assert.ok(rls.includes(`'${t}'`), t + ' RLS'); assert.ok(exp.includes(`'${t}'`), t + ' export'); }
  assert.match(read('src/app.module.ts'), /RecipesModule[\s\S]*ProductionModule/);
});

test('recipes: list is costed; editing replaces lines with the other changes; guards hold', async () => {
  const { w, flour, sugar, cake } = bakery(); const { recipes } = services(w);
  const icing = await recipes.create(T, U, { kind: 'SUB_RECIPE', name: 'Icing', unit: 'kg', batchQty: 1, otherCost: 1, lines: [{ materialId: sugar.id, qty: 1 }] });
  const base = await recipes.create(T, U, { productId: cake.id, batchQty: 2, otherCost: 3, lines: [{ materialId: flour.id, qty: 1 }, { componentId: icing.id, qty: 0.5 }] });
  const row = (await recipes.list(T, {})).find((r) => r.id === base.id);
  assert.equal(Number(row.cost.materialCost), 12.5); assert.equal(Number(row.cost.otherCost), 3.5); assert.equal(Number(row.cost.unitCost), 8);
  await recipes.update(T, U, base.id, { batchQty: 4, notes: '', lines: [{ materialId: flour.id, qty: 3 }] });
  assert.deepEqual(w.S.lines.filter((l) => l.recipeId === base.id).map((l) => Number(l.qty.toString())), [3]);
  await assert.rejects(() => recipes.update(T, U, icing.id, { lines: [{ componentId: icing.id, qty: 1 }] }), /uses itself/);
  await recipes.update(T, U, base.id, { lines: [{ componentId: icing.id, qty: 1 }] });
  await assert.rejects(() => recipes.update(T, U, icing.id, { unit: 'g' }), /unit cannot change/);
  await recipes.update(T, U, icing.id, { unit: 'kg', name: 'White icing' });
  await assert.rejects(() => recipes.update('other-tenant', U, base.id, { notes: 'x' }), /not found/);
});

// Legacy import, stage 1: the plan from the old company document and the runner against a stand-in API.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { plan } = require('../scripts/legacy-import/plan.cjs');
const { run, safeBase, main } = require('../scripts/legacy-import/run.cjs');

const demoPath = path.join(__dirname, '..', '..', 'frontend', 'data', 'demo', 'db.json');
const demo = fs.existsSync(demoPath) ? JSON.parse(fs.readFileSync(demoPath, 'utf8')).data : null;
const small = () => ({
  locations: [{ id: 'l1', code: 'BAK-01', name: 'Bakery 1', type: 'Bakery', active: true }, { id: 'l2', code: 'WHS-01', name: 'Warehouse 1', type: 'Warehouse', central: true, active: true }, { id: 'l3', code: 'WHS-02', name: 'Warehouse 2', type: 'Warehouse', central: true, active: false }, { id: 'l4', code: 'QC-1', name: 'QC', type: 'Quality Control Warehouse' }, { id: 'l5', code: 'X', name: 'Shed', type: 'Strange' }, { id: 'l6', code: 'BAK-01', name: 'Copy', type: 'Bakery' }],
  materials: [{ id: 'm1', code: 'MAT-001', name: 'Flour', unit: 'kg', cost: 600, shelfLifeDays: 180, minLevel: 10, reorderQty: 50 }, { id: 'm2', code: 'MAT-002', name: 'Salt', unit: 'kg', cost: 20, active: false }],
  products: [{ id: 'p1', code: 'PRD-001', name: 'Cake', category: 'Cakes', cost: 10, price: 25, variants: [{ label: '8 inch', price: 20, cost: 8 }, { label: '8 INCH' }, { label: '' }, { label: '6 inch', price: 15 }] }, { id: 'p2', code: 'PRD-001', name: 'Duplicate code' }, { id: 'p3', code: '', name: '' }],
  suppliers: [{ id: 's1', name: 'AgroMills', contact: '+1 555 1000', terms: 14 }, { id: 's2', name: 'agromills' }, { id: 's3', name: 'Dairy Co', terms: 900, email: 'bad' }],
  customers: [{ id: 'c1', name: 'Ann', phone: '+1 555 2000', email: 'ann@example.com' }, { id: 'c2', name: 'Bob', email: 'nope' }, { id: 'c3', name: ' ' }],
  staff: [{ id: 'f1', code: 'EMP-001', name: 'Ada Lovelace King', position: 'Baker', payType: 'monthly', rate: 1000, started: '2024-02-01' }, { id: 'f2', code: 'EMP-002', name: 'Cher', payType: 'hourly', rate: 10, started: '2999-01-01' }, { id: 'f3', code: 'EMP-001', name: 'Dup', payType: 'monthly', rate: 5 }, { id: 'f4', code: 'EMP-004', name: 'Eve Adams', payType: 'monthly', rate: -5 }],
});

test('master data is planned in the backend shapes, and what cannot come over is listed with a reason', () => {
  const r = plan(small(), { country: 'ZA', currency: 'ZAR', hourlyHours: 160 });
  assert.deepEqual(r.counts, { locations: 5, items: 3, suppliers: 2, customers: 2, staff: 2 });
  const loc = (id) => r.steps.find((s) => s.domain === 'locations' && s.legacyId === id);
  assert.equal(loc('l1').create.body.type, 'BAKERY'); assert.equal(loc('l4').create.body.type, 'QC_WAREHOUSE'); assert.equal(loc('l5').create.body.type, 'OTHER');
  assert.equal(loc('l2').create.body.isCentral, true); assert.equal(loc('l3').create.body.isCentral, undefined, 'only one central warehouse');
  assert.deepEqual(loc('l3').after, { method: 'PATCH', path: '/api/inventory/warehouses/:id', body: { isActive: false } });
  const flour = r.steps.find((s) => s.legacyId === 'm1').create.body; assert.deepEqual([flour.kind, flour.sku, flour.tracksLots, flour.shelfLifeDays, flour.costPrice], ['MATERIAL', 'MAT-001', true, 180, 600]);
  const cake = r.steps.find((s) => s.legacyId === 'p1').create.body; assert.deepEqual([cake.kind, cake.unitPrice, cake.costPrice], ['PRODUCT', 25, 10]); assert.deepEqual(cake.variants.map((v) => v.label), ['8 inch', '6 inch']);
  const emp = r.steps.find((s) => s.legacyId === 'f1').create.body; assert.deepEqual([emp.firstName, emp.lastName, emp.salaryAmount, emp.hireDate, emp.branchId], ['Ada Lovelace', 'King', 1000, '2024-02-01', '$defaultBranch']);
  const hourly = r.steps.find((s) => s.legacyId === 'f2').create.body; assert.equal(hourly.salaryAmount, 1600); assert.equal(hourly.lastName, '-'); assert.equal(hourly.hireDate, new Date().toISOString().slice(0, 10));
  const why = (d, id) => (r.skipped.find((s) => s.domain === d && s.legacyId === id) || {}).reason;
  assert.match(why('locations', 'l6'), /already uses the code/); assert.match(why('products', 'p2'), /already uses the code/); assert.match(why('products', 'p3'), /No name/);
  assert.match(why('suppliers', 's2'), /already has this name/); assert.match(why('customers', 'c3'), /No name/); assert.match(why('staff', 'f3'), /already has the number/); assert.match(why('staff', 'f4'), /No valid pay rate/);
  assert.ok(r.warnings.some((w) => w.legacyId === 'c2' && /email/.test(w.message)));
  assert.ok(r.warnings.some((w) => w.legacyId === 'f2' && /future/.test(w.message)));
  assert.equal(r.steps.find((s) => s.legacyId === 's3').create.body.paymentTermsDays, undefined, 'a payment term out of range is left out');
});
test('staff are not imported without a country and currency, and hourly staff need the hours in a month', () => {
  const r = plan(small(), {});
  assert.equal(r.counts.staff, undefined); assert.ok(r.skipped.filter((s) => s.domain === 'staff' && /--country/.test(s.reason)).length >= 2);
  const h = plan(small(), { country: 'ZA', currency: 'ZAR' });
  assert.match(h.skipped.find((s) => s.legacyId === 'f2').reason, /--hourly-hours/);
});
test('the demo company plans cleanly', { skip: !demo }, () => {
  const r = plan(demo, { country: 'ZA', currency: 'ZAR', hourlyHours: 173 });
  assert.equal(r.counts.locations, 7); assert.equal(r.counts.items, 20); assert.equal(r.counts.suppliers, 3); assert.equal(r.counts.staff, 37);
  assert.equal(r.steps.filter((s) => s.create.body && s.create.body.isCentral).length, 1);
  assert.equal(r.counts.recipes, 10); assert.equal(r.counts.stock, 54);
  assert.equal(r.skipped.length, 0);
});

function fakeApi(opts = {}) {
  const S = { stores: { '/api/inventory/warehouses': [], '/api/products': [], '/api/procurement/suppliers': [], '/api/customers': [], '/api/payroll/employees': [], '/api/recipes': [], '/api/inventory/stock': [], '/api/procurement/supplier-bills': [], '/api/accounting/accounts': [] }, roles: {}, journals: [], posts: [], movements: [], patches: [], logins: 0, n: 0, failName: opts.failName, failMovementAt: opts.failMovementAt };
  const server = http.createServer((req, res) => {
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x'); const send = (code, data) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
      const json = body ? JSON.parse(body) : {};
      if (req.method === 'POST' && url.pathname === '/api/auth/login') { S.logins++; return json.password === 'secret' ? send(201, { accessToken: 'tok' }) : send(401, { message: 'Invalid credentials' }); }
      if (req.headers.authorization !== 'Bearer tok') return send(401, { message: 'no' });
      if (req.method === 'GET' && url.pathname === '/api/branches') return send(200, [{ id: 'b1', name: 'HQ' }]);
      if (req.method === 'GET' && url.pathname.startsWith('/api/products/')) { const p = S.stores['/api/products'].find((x) => x.id === url.pathname.split('/').pop()); return p ? send(200, { ...p, variants: (p.variants || []).map((v, i) => ({ id: p.id + '-v' + i, label: v.label })) }) : send(404, { message: 'no' }); }
      if (req.method === 'POST' && url.pathname === '/api/inventory/movements') {
        if (S.failMovementAt !== undefined && S.movements.length === S.failMovementAt) return send(400, { message: 'expiry is bad' });
        const id = 'mv' + ++S.n; S.movements.push({ id, ...json });
        const wh = S.stores['/api/inventory/warehouses'].find((w) => w.id === json.warehouseId), pr = S.stores['/api/products'].find((x) => x.id === json.productId);
        const vid = json.variantId; const lab = vid && pr && (pr.variants || [])[Number(vid.split('-v')[1])];
        if (!S.stores['/api/inventory/stock'].some((r) => r.warehouse.id === wh.id && r.product.id === pr.id && ((r.variant && r.variant.id) || '') === (vid || ''))) S.stores['/api/inventory/stock'].push({ warehouse: { id: wh.id }, product: { id: pr.id }, variant: vid ? { id: vid, label: lab && lab.label } : null });
        return send(201, { id });
      }
      if (req.method === 'GET' && url.pathname === '/api/accounting/mappings') return send(200, { mappings: Object.entries(S.roles).map(([role, id]) => ({ role, account: { id } })), missing: [] });
      if (req.method === 'POST' && url.pathname === '/api/accounting/chart/seed') { S.seeded = (S.seeded || 0) + 1; for (const role of ['INVENTORY', 'GOODS_RECEIVED_NOT_INVOICED', 'CASH', 'BANK', 'ACCOUNTS_RECEIVABLE', 'RETAINED_EARNINGS', 'PURCHASE_TAX_RECEIVABLE', 'SALES_TAX_PAYABLE']) if (!S.roles[role]) { const row = { id: 'a' + ++S.n, code: 'S-' + role, name: role }; S.stores['/api/accounting/accounts'].push(row); S.roles[role] = row.id; } return send(201, {}); }
      if (req.method === 'GET' && url.pathname === '/api/accounting/journals') return send(200, S.journals);
      if (req.method === 'POST' && url.pathname === '/api/accounting/journals') {
        const d = json.lines.reduce((a, l) => a + Number(l.debit), 0), c = json.lines.reduce((a, l) => a + Number(l.credit), 0);
        if (Math.abs(d - c) > 1e-6) return send(400, { message: 'The journal does not balance' });
        if (json.lines.some((l) => !/^[A-Z]{3}$/.test(l.currencyCode))) return send(400, { message: 'currency' });
        const row = { id: 'jn' + ++S.n, status: 'DRAFT', ...json }; S.journals.push(row); return send(201, row);
      }
      if (req.method === 'POST' && /^\/api\/accounting\/journals\/[^/]+\/post$/.test(url.pathname)) {
        if (S.failPost) return send(400, { message: 'period is locked' });
        const j = S.journals.find((x) => x.id === url.pathname.split('/')[4]); if (!j) return send(404, { message: 'no' }); j.status = 'POSTED'; return send(201, j);
      }
      const store = S.stores[url.pathname];
      if (req.method === 'GET' && store) return send(200, url.pathname === '/api/products' ? { items: store } : store);
      if (req.method === 'POST' && store) {
        if (S.failName && json.name === S.failName) return send(400, { message: ['name is bad'] });
        S.posts.push({ path: url.pathname, body: json }); const row = { id: 'n' + ++S.n, ...json, sku: json.sku, code: json.code, employeeNumber: json.employeeNumber }; store.push(row); return send(201, row);
      }
      if (req.method === 'PATCH') { S.patches.push({ path: url.pathname, body: json }); return send(200, {}); }
      send(404, { message: 'nope' });
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ S, url: 'http://127.0.0.1:' + server.address().port, close: () => server.close() })));
}
const opts = (api, extra = {}) => ({ api, email: 'o@x.test', tenant: 'co', password: 'secret', currency: 'ZAR', ...extra });

test('the runner creates everything in order, then a second run does nothing, and a lost state file still creates no duplicates', async () => {
  const api = await fakeApi();
  try {
    const p = plan(small(), { country: 'ZA', currency: 'ZAR', hourlyHours: 160 });
    const first = await run(p, opts(api.url));
    assert.equal(first.report.failed.length, 0, JSON.stringify(first.report.failed));
    assert.equal(first.report.created, 14);
    const order = api.S.posts.map((x) => x.path); assert.ok(order.indexOf('/api/inventory/warehouses') < order.indexOf('/api/products') && order.indexOf('/api/products') < order.indexOf('/api/payroll/employees'));
    assert.equal(api.S.posts.find((x) => x.path === '/api/payroll/employees').body.branchId, 'b1', 'the placeholder branch is replaced');
    assert.equal(api.S.patches.length, 2, 'inactive items are marked inactive after creating');
    const before = api.S.posts.length;
    const second = await run(p, opts(api.url, { state: first.state }));
    assert.equal(api.S.posts.length, before); assert.equal(second.report.created, 0); assert.equal(second.report.alreadyDone, 14);
    const third = await run(p, opts(api.url));
    assert.equal(api.S.posts.length, before); assert.equal(third.report.created, 0); assert.equal(third.report.matched, 14, 'matched by code or name');
  } finally { api.close(); }
});
test('a refused row is reported and the run carries on; a dry run sends nothing', async () => {
  const api = await fakeApi({ failName: 'AgroMills' });
  try {
    const p = plan(small(), { country: 'ZA', currency: 'ZAR', hourlyHours: 160 });
    const r = await run(p, opts(api.url));
    assert.equal(r.report.failed.length, 1); assert.match(r.report.failed[0].reason, /400: name is bad/); assert.equal(r.report.failed[0].name, 'AgroMills');
    assert.ok(r.report.created >= 13);
    const dry = await fakeApi();
    try { const d = await run(p, { dryRun: true }); assert.equal(dry.S.posts.length, 0); assert.equal(dry.S.logins, 0); assert.ok(d.report.created > 0); } finally { dry.close(); }
  } finally { api.close(); }
});
test('a wrong password stops the run; a password is never sent over plain http to a remote host', async () => {
  const api = await fakeApi();
  try { await assert.rejects(() => run(plan(small(), {}), opts(api.url, { password: 'wrong' })), /Sign-in failed \(401\)/); } finally { api.close(); }
  assert.throws(() => safeBase('http://erp.example.com'), /plain http/);
  assert.equal(safeBase('https://erp.example.com/x'), 'https://erp.example.com'); assert.equal(safeBase('http://localhost:3000'), 'http://localhost:3000');
});
test('the command line reads the password from the environment, keeps the state file private and prints no secret', async () => {
  const api = await fakeApi();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'afimp-')); const dbf = path.join(dir, 'db.json'), st = path.join(dir, 'state.json');
  fs.writeFileSync(dbf, JSON.stringify({ data: small() }));
  const out = []; const orig = console.log; console.log = (...a) => out.push(a.join(' '));
  try {
    const code = await main(['--db', dbf, '--api', api.url, '--email', 'o@x.test', '--tenant', 'co', '--country', 'ZA', '--currency', 'ZAR', '--hourly-hours', '160', '--state', st], { AF_IMPORT_PASSWORD: 'secret' });
    assert.equal(code, 0);
  } finally { console.log = orig; api.close(); }
  const text = out.join('\n'); assert.ok(/created 14/.test(text)); assert.ok(!/secret|tok/.test(text.replace(/Token/gi, '')) || !/secret/.test(text));
  assert.equal((fs.statSync(st).mode & 0o777), 0o600); assert.ok(JSON.parse(fs.readFileSync(st, 'utf8')).map.locations.l1);
  await assert.rejects(() => main([], {}), /--db/);
});

const withStock = () => {
  const d = small();
  d.stock = { 'l1|m|m1|': 100, 'l1|p|p1|8 inch': 4, 'l2|m|m2|': 5, 'l1|m|m1|x': -1, 'l9|m|m1|': 3, 'l1|m|zz|': 3, 'l1|p|p1|': 0 };
  d.lots = [{ id: 'a', materialId: 'm1', locId: 'l1', qtyLeft: 30, expiryAt: Date.now() + 40 * 86400000, supplierLot: 'B1' }, { id: 'b', materialId: 'm1', locId: 'l1', qtyLeft: 50, expiryAt: Date.now() + 90 * 86400000, supplierLot: 'B2' }, { id: 'c', materialId: 'm1', locId: 'l1', qtyLeft: 80, expiryAt: Date.UTC(2026, 10, 1) }];
  d.recipes = [{ id: 'r1', productId: 'p1', batchQty: 10, other: 2, lines: [{ materialId: 'm1', qty: 3 }, { materialId: 'm1', qty: 0 }] }, { id: 'r2', productId: 'p1', batchQty: 5, lines: [{ materialId: 'm1', qty: 1 }] }, { id: 'r3', productId: 'nope', batchQty: 5, lines: [{ materialId: 'm1', qty: 1 }] }, { id: 'r4', productId: 'p1', batchQty: 0, lines: [] }];
  return d;
};
test('recipes need their product and materials, and opening stock is split over lots with expiry dates', () => {
  const r = plan(withStock(), { country: 'ZA', currency: 'ZAR', hourlyHours: 160, openingDate: '2026-12-01' });
  const rec = r.steps.filter((s) => s.domain === 'recipes'); assert.equal(rec.length, 1);
  assert.deepEqual(rec[0].create.body, { kind: 'PRODUCT', productId: '$ref:items:p1', batchQty: 10, otherCost: 2, lines: [{ materialId: '$ref:items:m1', qty: 3 }] });
  assert.ok(r.warnings.some((w) => w.domain === 'recipes' && /no quantity/.test(w.message)));
  const why = (d, id) => (r.skipped.find((s) => s.domain === d && s.legacyId === id) || {}).reason;
  const inact = plan({ ...withStock(), recipes: [{ id: 'rx', productId: 'p1', batchQty: 1, lines: [{ materialId: 'm2', qty: 1 }] }] }, {});
  assert.match(inact.skipped.find((s) => s.legacyId === 'rx').reason, /inactive/);
  assert.match(why('recipes', 'r2'), /already has a recipe/); assert.match(why('recipes', 'r3'), /product was not imported/); assert.match(why('recipes', 'r4'), /batch quantity/);
  const flour = r.steps.find((s) => s.domain === 'stock' && s.legacyId === 'l1|m|m1|').create.bodies;
  assert.deepEqual(flour.map((b) => b.quantity), ['50', '30', '20'], 'newest expiry first; the last lot has expired so it carries no expiry date');
  assert.equal(flour[0].supplierLot, 'B2'); assert.ok(flour[0].expiryAt && flour[1].expiryAt && !flour[2].expiryAt);
  assert.ok(flour.every((b) => b.movementType === 'OPENING' && b.occurredAt === '2026-12-01T00:00:00.000Z' && b.unitCost === '600'));
  const cake = r.steps.find((s) => s.legacyId === 'l1|p|p1|8 inch').create.bodies; assert.deepEqual([cake.length, cake[0].variantId, cake[0].quantity], [1, '$variant:p1:8 inch', '4']);
  assert.match(why('stock', 'l1|m|m1|x'), /Negative stock/); assert.match(why('stock', 'l9|m|m1|'), /location was not imported/); assert.match(why('stock', 'l1|m|zz|'), /item was not imported/);
  assert.equal(r.steps.some((s) => s.legacyId === 'l1|p|p1|'), false, 'zero stock is not an opening balance');
  assert.ok(r.warnings.some((w) => w.domain === 'stock' && /in the past or none/.test(w.message)));
});
test('the runner imports recipes and opening stock once, never doubles stock, and reports a half-entered position', async () => {
  const api = await fakeApi();
  try {
    const p = plan(withStock(), { country: 'ZA', currency: 'ZAR', hourlyHours: 160 });
    const first = await run(p, opts(api.url));
    assert.equal(first.report.failed.length, 0, JSON.stringify(first.report.failed));
    assert.equal(api.S.stores['/api/recipes'].length, 1); assert.equal(api.S.movements.length, 5, '3 lots + size + salt');
    const m = api.S.movements.find((x) => x.variantId); assert.equal(m.variantId.endsWith('-v0'), true, 'the size label is turned into the backend size id');
    assert.ok(api.S.movements.every((x) => x.warehouseId.startsWith('n') && x.productId.startsWith('n')), 'placeholders are replaced with backend ids');
    const lost = await run(p, opts(api.url));
    assert.equal(api.S.movements.length, 5, 'with the state file lost, stock already in the backend is not entered again'); assert.equal(lost.report.created, 0);
    assert.equal(api.S.stores['/api/recipes'].length, 1);
  } finally { api.close(); }
  const bad = await fakeApi({ failMovementAt: 1 });
  try {
    const r = await run(plan(withStock(), { country: 'ZA', currency: 'ZAR', hourlyHours: 160 }), opts(bad.url));
    const f = r.report.failed.find((x) => x.domain === 'stock'); assert.ok(f); assert.match(f.reason, /1 of 3 lots were entered/);
  } finally { bad.close(); }
  const orphan = await fakeApi({ failName: 'Import flour' });
  try {
    const d = withStock(); d.materials[0].name = 'Import flour';
    const r = await run(plan(d, { country: 'ZA', currency: 'ZAR', hourlyHours: 160 }), opts(orphan.url));
    assert.ok(r.report.failed.some((x) => x.domain === 'recipes' && /was not imported/.test(x.reason)), 'a recipe whose material failed is not entered');
    assert.ok(r.report.failed.some((x) => x.domain === 'stock' && /was not imported/.test(x.reason)));
  } finally { orphan.close(); }
});

const withBooks = () => {
  const d = withStock();
  d.accounts = [{ code: '1010', name: 'Bank account', type: 'Asset' }, { code: '3000', name: 'Owner’s equity', type: 'Equity' }, { code: '1200', name: 'Inventory, raw materials', type: 'Asset' }, { code: '2000', name: 'Accounts payable', type: 'Liability' }, { code: '1500', name: 'Fixed assets, at cost', type: 'Asset' }];
  d.journals = [{ id: 'j1', kind: 'opening', memo: 'Opening balances', lines: [{ acct: '1010', dr: 1000, cr: 0 }, { acct: '1500', dr: 500, cr: 0 }, { acct: '1200', dr: 300, cr: 0 }, { acct: '2000', dr: 0, cr: 200 }, { acct: '3000', dr: 0, cr: 1600 }] }, { id: 'j2', memo: 'A sale', lines: [{ acct: '1010', dr: 9, cr: 0 }, { acct: '4000', dr: 0, cr: 9 }] }];
  const day = Date.UTC(2026, 10, 1);
  d.bills = [{ id: 'b1', no: 'BILL-1', supplierId: 's1', amount: 200, issuedAt: day, dueAt: day + 14 * 86400000, status: 'unpaid' }, { id: 'b2', no: 'BILL-2', supplierId: 's1', amount: 50, status: 'paid' }, { id: 'b3', no: 'BILL-3', supplierId: 's9', amount: 5, status: 'unpaid' }, { id: 'b4', no: 'BILL-4', supplierId: 's1', amount: 0, status: 'unpaid' }, { id: 'b5', no: 'BILL-1', supplierId: 's1', amount: 7, status: 'unpaid' }];
  return d;
};
const plannedBooks = () => plan(withBooks(), { country: 'ZA', currency: 'ZAR', hourlyHours: 160, openingDate: '2026-12-01' });
test('open bills and the opening journal are planned: only unpaid bills, and replaced accounts are left out with a warning', () => {
  const r = plannedBooks();
  assert.equal(r.counts.bills, 1);
  const why = (id) => (r.skipped.find((s) => s.domain === 'bills' && s.legacyId === id) || {}).reason;
  assert.match(why('b3'), /supplier was not imported/); assert.match(why('b4'), /above zero/); assert.match(why('b5'), /same number/); assert.equal(why('b2'), undefined, 'a paid bill is not an open item and is not a problem');
  const bill = r.steps.find((s) => s.domain === 'bills').create.body; assert.deepEqual([bill.supplierId, bill.invoiceNumber, bill.invoiceDate, bill.dueDate, bill.subtotal, bill.currencyCode], ['$ref:suppliers:s1', 'BILL-1', '2026-11-01', '2026-11-15', 200, 'ZAR']);
  assert.deepEqual(r.opening.lines.map((l) => [l.legacyCode, l.role || null, l.amount]).sort(), [['1010', 'BANK', 1000], ['1500', null, 500], ['3000', null, -1600]]);
  assert.equal(r.warnings.filter((w) => w.domain === 'opening').length, 2, 'inventory and payable are replaced, each with a warning');
  assert.equal(r.opening.equity.legacyCode, '3000');
});
test('the opening journal balances, uses stock value and the open bills, is posted once, and a failed post is finished on the next run', async () => {
  const api = await fakeApi();
  try {
    const p = plannedBooks();
    const V = Object.values(p.opening.stockValues).reduce((a, b) => a + b, 0);
    const first = await run(p, opts(api.url));
    assert.equal(first.report.failed.length, 0, JSON.stringify(first.report.failed));
    assert.equal(api.S.stores['/api/procurement/supplier-bills'].length, 1);
    assert.equal(api.S.journals.length, 1); const j = api.S.journals[0]; assert.equal(j.status, 'POSTED'); assert.equal(j.reference, 'Opening balances (legacy import)'); assert.equal(j.transactionDate, '2026-12-01'); assert.equal(j.branchId, 'b1');
    const acc = (id) => api.S.stores['/api/accounting/accounts'].find((a) => a.id === id);
    const line = (name) => { const l = j.lines.find((x) => acc(x.accountId).name === name); return l ? Number(l.debit) - Number(l.credit) : 0; };
    assert.equal(line('BANK'), 1000); assert.equal(line('Fixed assets, at cost'), 500); assert.equal(line('INVENTORY'), V, 'inventory is entered at opening stock value'); assert.equal(line('GOODS_RECEIVED_NOT_INVOICED'), -200);
    assert.ok(Math.abs(line('Owner’s equity') + (1300 + V)) < 1e-4, 'equity is assets less what is owed');
    assert.equal(api.S.stores['/api/accounting/accounts'].find((a) => a.name === 'Fixed assets, at cost').code, 'L1500', 'a missing account is added under a legacy-prefixed code');
    assert.ok(api.S.stores['/api/accounting/accounts'].every((a) => a.name !== 'Accounts payable' && a.name !== 'Inventory, raw materials'));
    assert.ok(first.report.warnings.some((w) => w.domain === 'bills' && /second person/.test(w.message)));
    const again = await run(p, opts(api.url)); assert.equal(api.S.journals.length, 1, 'a rerun never makes a second journal'); assert.equal(again.report.failed.length, 0); assert.equal(api.S.stores['/api/procurement/supplier-bills'].length, 1);
  } finally { api.close(); }
  const lockedApi = await fakeApi({});
  try {
    lockedApi.S.failPost = true;
    const p = plannedBooks(); const r = await run(p, opts(lockedApi.url));
    assert.ok(r.report.failed.some((f) => f.domain === 'opening' && /period is locked/.test(f.reason) && /Run again to post it/.test(f.reason)));
    assert.equal(lockedApi.S.journals.length, 1); assert.equal(lockedApi.S.journals[0].status, 'DRAFT');
    lockedApi.S.failPost = false; const r2 = await run(p, opts(lockedApi.url, { state: r.state }));
    assert.equal(r2.report.failed.length, 0, JSON.stringify(r2.report.failed)); assert.equal(lockedApi.S.journals.length, 1); assert.equal(lockedApi.S.journals[0].status, 'POSTED');
  } finally { lockedApi.close(); }
  const broken = await fakeApi({ failName: 'AgroMills' });
  try {
    const r = await run(plannedBooks(), opts(broken.url));
    assert.equal(broken.S.journals.length, 0, 'no journal while stock or bills failed, so it is never short');
    assert.ok(r.report.failed.some((f) => f.domain === 'opening' && /fix those and run again/.test(f.reason)));
  } finally { broken.close(); }
});

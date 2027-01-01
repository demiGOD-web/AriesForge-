// End-to-end test of the real backend (compiled app, real PostgreSQL), run by CI after the server is started:
//   BASE_URL=http://127.0.0.1:3100 PLATFORM_TOTP_SECRET=... PLATFORM_EMAIL=... PLATFORM_PASSWORD=... node test/e2e/api.e2e.mjs
// It registers two companies, checks they cannot see each other, exercises sign-in, refresh rotation, the owner export,
// and the operator console (sign everyone out, lock/unlock, delete/restore). Any failed check ends with a non-zero exit.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:3100';
const sleep = ms => new Promise(r => setTimeout(r, ms));
let passed = 0;
const step = async (name, fn) => { try { await fn(); passed++; console.log('ok   ' + name); } catch (e) { console.error('FAIL ' + name + '\n     ' + (e && e.message || e)); process.exitCode = 1; throw e; } };

async function call(method, path, { token, body } = {}) {
  const res = await fetch(BASE + '/api' + path, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text, headers: res.headers };
}
const ok = (r, what) => assert.ok(r.status >= 200 && r.status < 300, `${what}: expected success, got ${r.status} ${r.text.slice(0, 300)}`);
const refused = (r, what, codes = [401, 403, 404]) => assert.ok(codes.includes(r.status), `${what}: expected ${codes.join('/')}, got ${r.status} ${r.text.slice(0, 200)}`);

function totp(secretB32) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = '';
  for (const ch of secretB32.replace(/=+$/, '').toUpperCase()) bits += alphabet.indexOf(ch).toString(2).padStart(5, '0');
  const key = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const h = createHmac('sha1', key).update(counter).digest(); const o = h[h.length - 1] & 15;
  return String(((h[o] & 127) << 24 | h[o + 1] << 16 | h[o + 2] << 8 | h[o + 3]) % 1_000_000).padStart(6, '0');
}

// A second pass against the same database (E2E_SUFFIX=-roles) needs its own companies and people.
const SUF = process.env.E2E_SUFFIX || '';
const A = { name: 'Alpha Bakery', slug: 'alpha-bakery' + SUF, email: `owner-a${SUF}@ci.test` };
const B = { name: 'Bravo Sweets', slug: 'bravo-sweets' + SUF, email: `owner-b${SUF}@ci.test` };
const PASSWORD = 'Correct-horse-battery-9';
const register = (c) => call('POST', '/auth/register', { body: { companyName: c.name, tenantSlug: c.slug, countryCode: 'ZA', baseCurrencyCode: 'ZAR', branchName: 'Head office', email: c.email, password: PASSWORD, firstName: 'Own', lastName: c.slug } });
const login = (c, password = PASSWORD) => call('POST', '/auth/login', { body: { email: c.email, password, tenantSlug: c.slug } });

try {
  await step('server is ready (real database reachable)', async () => {
    let last; for (let i = 0; i < 60; i++) { try { last = await call('GET', '/health/ready'); if (last.status === 200) return; } catch { /* starting */ } await sleep(1000); }
    assert.fail('server never became ready: ' + (last && last.text));
  });

  let a, b;
  await step('two companies register', async () => {
    const ra = await register(A), rb = await register(B); ok(ra, 'register A'); ok(rb, 'register B');
    a = ra.json; b = rb.json; assert.ok(a.accessToken && a.refreshToken && b.accessToken);
  });
  await step('/auth/me returns the owner and the right company', async () => {
    const me = await call('GET', '/auth/me', { token: a.accessToken }); ok(me, 'me');
    assert.equal(me.json.role, 'OWNER'); assert.equal(me.json.tenant.slug, A.slug);
  });
  await step('companies cannot see each other', async () => {
    ok(await call('POST', '/customers', { token: a.accessToken, body: { name: 'Alice customer' } }), 'create A customer');
    ok(await call('POST', '/customers', { token: b.accessToken, body: { name: 'Bob customer' } }), 'create B customer');
    const la = await call('GET', '/customers', { token: a.accessToken }), lb = await call('GET', '/customers', { token: b.accessToken });
    ok(la, 'list A'); ok(lb, 'list B');
    const names = r => (Array.isArray(r.json) ? r.json : r.json.items ?? r.json.data ?? []).map(x => x.name);
    assert.deepEqual(names(la), ['Alice customer']); assert.deepEqual(names(lb), ['Bob customer']);
    const aliceId = (Array.isArray(la.json) ? la.json : la.json.items ?? la.json.data)[0].id;
    const cross = await call('GET', '/customers/' + aliceId, { token: b.accessToken });
    refused(cross, 'B reads A customer'); assert.doesNotMatch(cross.text, /Alice/);
  });
  await step('wrong password is refused; refresh tokens rotate and cannot be reused', async () => {
    refused(await login(A, 'Wrong-password-123'), 'bad password', [401]);
    const r1 = await call('POST', '/auth/refresh', { body: { refreshToken: a.refreshToken } }); ok(r1, 'refresh');
    assert.notEqual(r1.json.refreshToken, a.refreshToken);
    refused(await call('POST', '/auth/refresh', { body: { refreshToken: a.refreshToken } }), 'old refresh token', [401, 403]);
    a = r1.json;
  });
  await step('owner export: own data only, no secrets, audited headers', async () => {
    const r = await call('GET', '/tenant/export', { token: a.accessToken }); ok(r, 'export');
    assert.match(r.headers.get('content-type') ?? '', /ndjson/); assert.match(r.headers.get('cache-control') ?? '', /no-store/);
    const rows = r.text.trim().split('\n').map(l => JSON.parse(l));
    assert.equal(rows[0].export, 'AriesForge company data'); assert.deepEqual(rows.at(-1), { end: true });
    assert.ok(rows.some(x => x.table === 'Customer' && x.row.name === 'Alice customer'), 'has own customer');
    assert.doesNotMatch(r.text, /Bob customer|passwordHash|tokenHash/);
  });

  await step('foundations: locations, item codes, sizes, size-aware stock, number series', async () => {
    const tk = a.accessToken, bt = b.accessToken;
    const mk = (path, body, t = tk) => call('POST', path, { token: t, body });
    const w1 = await mk('/inventory/warehouses', { name: 'Main warehouse', isCentral: true }); ok(w1, 'warehouse 1');
    assert.equal(w1.json.code, 'WHS-01'); assert.equal(w1.json.type, 'WAREHOUSE'); assert.equal(w1.json.isCentral, true);
    const bk = await mk('/inventory/warehouses', { name: 'Bakery 1', type: 'BAKERY', zones: ['Ovens', 'Packing'] }); ok(bk, 'bakery');
    assert.equal(bk.json.code, 'BAK-01'); assert.deepEqual(bk.json.zones, ['Ovens', 'Packing']);
    const w2 = await mk('/inventory/warehouses', { name: 'Second warehouse', isCentral: true }); ok(w2, 'warehouse 2');
    assert.equal(w2.json.code, 'WHS-02');
    const whs = await call('GET', '/inventory/warehouses', { token: tk }); ok(whs, 'list warehouses');
    assert.deepEqual(whs.json.filter(w => w.isCentral).map(w => w.code), ['WHS-02'], 'only one central warehouse');
    refused(await mk('/inventory/warehouses', { name: 'Shop', type: 'OUTLET', isCentral: true }), 'outlet as central', [400]);

    const flour = await mk('/products', { name: 'Flour', kind: 'MATERIAL', unit: 'kg' }); ok(flour, 'material');
    assert.equal(flour.json.sku, 'MAT-001'); assert.equal(flour.json.kind, 'MATERIAL');
    const cake = await mk('/products', { name: 'Vanilla cake', variants: [{ label: '6 inch', price: 20 }, { label: '8 inch', price: 30 }] }); ok(cake, 'product with sizes');
    assert.equal(cake.json.sku, 'PRD-001'); assert.equal(cake.json.variants.length, 2);
    refused(await mk('/products', { name: 'Sugar', kind: 'MATERIAL', variants: [{ label: 'big' }] }), 'sizes on a material', [400]);
    refused(await mk('/products', { name: 'Dupe', sku: 'PRD-001' }), 'duplicate code', [409]);
    const v6 = cake.json.variants.find(v => v.label === '6 inch').id, v8 = cake.json.variants.find(v => v.label === '8 inch').id;

    ok(await mk('/inventory/movements', { warehouseId: w2.json.id, productId: flour.json.id, movementType: 'RECEIPT', quantity: '100' }), 'receive flour');
    refused(await mk('/inventory/movements', { warehouseId: w2.json.id, productId: cake.json.id, movementType: 'RECEIPT', quantity: '10' }), 'cake without a size', [400]);
    ok(await mk('/inventory/movements', { warehouseId: w2.json.id, productId: cake.json.id, variantId: v8, movementType: 'RECEIPT', quantity: '10' }), 'receive 8 inch');
    refused(await mk('/inventory/movements', { warehouseId: w2.json.id, productId: cake.json.id, variantId: v6, movementType: 'ISSUE', quantity: '5' }), 'issue a size that has no stock', [400]);
    ok(await mk('/inventory/movements', { warehouseId: w2.json.id, productId: cake.json.id, variantId: v8, movementType: 'ISSUE', quantity: '4' }), 'issue 4 of the 8 inch');
    const st = await call('GET', '/inventory/stock', { token: tk }); ok(st, 'stock');
    const row = st.json.find(r => r.product.sku === 'PRD-001' && r.variant?.label === '8 inch');
    assert.equal(Number(row.quantity), 6, 'stock is kept per size');
    assert.equal(Number(st.json.find(r => r.product.sku === 'MAT-001').quantity), 100);

    const ser = await call('GET', '/numbering', { token: tk }); ok(ser, 'series');
    const by = k => ser.json.find(x => x.key === k);
    assert.equal(by('PRODUCT').nextValue, 2); assert.equal(by('MATERIAL').nextValue, 2); assert.equal(by('LOCATION_WAREHOUSE').nextValue, 3);
    const up = await call('PUT', '/numbering/PURCHASE_ORDER', { token: tk, body: { nextValue: 1000, prefix: 'PO-' } }); ok(up, 'raise next number');
    assert.equal(up.json.next, 'PO-01000');
    refused(await call('PUT', '/numbering/PURCHASE_ORDER', { token: tk, body: { nextValue: 5 } }), 'lower next number', [409]);
    refused(await call('PUT', '/numbering/PURCHASE_ORDER', { token: tk, body: { prefix: 'bad prefix!' } }), 'bad prefix', [400]);

    const other = await call('GET', '/products', { token: bt }); ok(other, 'B products');
    assert.deepEqual(other.json.map(x => x.name), [], 'company B sees none of A items');
    const bn = await call('GET', '/numbering', { token: bt }); ok(bn, 'B series');
    assert.equal(bn.json.find(x => x.key === 'PRODUCT').nextValue, 1, 'company B has its own series');
  });

  await step('recipes and production: sub-recipe, sizes, costing, posting, rollback, isolation', async () => {
    const tk = a.accessToken, bt = b.accessToken;
    const mk = (path, body, t = tk) => call('POST', path, { token: t, body });
    const bak = await mk('/inventory/warehouses', { name: 'Production bakery', type: 'BAKERY' }); ok(bak, 'bakery');
    const mat = async (name, cost) => { const r = await mk('/products', { name, kind: 'MATERIAL', unit: 'kg', costPrice: cost }); ok(r, 'material ' + name); return r.json; };
    const flour = await mat('Recipe flour', 10), sugar = await mat('Recipe sugar', 5), butter = await mat('Recipe butter', 20);
    const cake = await mk('/products', { name: 'Chocolate cake', variants: [{ label: '6 inch' }, { label: '8 inch' }] }); ok(cake, 'cake');
    const v8 = cake.json.variants.find(v => v.label === '8 inch').id;

    const icing = await mk('/recipes', { kind: 'SUB_RECIPE', name: 'Buttercream', unit: 'kg', batchQty: 1, lines: [{ materialId: sugar.id, qty: 0.6 }, { materialId: butter.id, qty: 0.4 }] }); ok(icing, 'sub-recipe');
    const rec = await mk('/recipes', { productId: cake.json.id, batchQty: 2, otherCost: 3, lines: [{ materialId: flour.id, qty: 1 }, { componentId: icing.json.id, qty: 0.5 }] }); ok(rec, 'recipe');
    refused(await mk('/recipes', { productId: cake.json.id, batchQty: 1, lines: [{ materialId: flour.id, qty: 1 }] }), 'second active base recipe', [409]);
    refused(await mk('/recipes', { productId: cake.json.id, variantId: v8, batchQty: 1, lines: [{ materialId: cake.json.id, qty: 1 }] }), 'product as ingredient', [400]);
    refused(await call('PUT', '/recipes/' + icing.json.id + '/lines', { token: tk, body: { lines: [{ componentId: icing.json.id, qty: 1 }] } }), 'recipe using itself', [400]);
    refused(await call('PATCH', '/recipes/' + icing.json.id, { token: tk, body: { isActive: false } }), 'switch off a used sub-recipe', [409]);

    const one = await call('GET', '/recipes/' + rec.json.id, { token: tk }); ok(one, 'recipe detail');
    assert.equal(Number(one.json.cost.totalCost), 18.5, 'one batch: 10 flour + 1.5 sugar + 4 butter + 3 other');
    assert.equal(Number(one.json.cost.unitCost), 9.25);
    const sug = await call('GET', `/production/suggest?productId=${cake.json.id}&variantId=${v8}&qty=4`, { token: tk }); ok(sug, 'suggest');
    assert.equal(Number(sug.json.totalCost), 37); assert.equal(sug.json.lines.length, 3);

    for (const [m, q] of [[flour, '50'], [sugar, '20'], [butter, '20']]) ok(await mk('/inventory/movements', { warehouseId: bak.json.id, productId: m.id, movementType: 'RECEIPT', quantity: q }), 'stock in');
    const run = await mk('/production/runs', { warehouseId: bak.json.id, productId: cake.json.id, variantId: v8, qtyOut: 4 }); ok(run, 'post run');
    assert.equal(run.json.no, 'PRD-00001'); assert.equal(Number(run.json.totalCost), 37); assert.equal(Number(run.json.unitCost), 9.25);
    const stock = async () => { const r = await call('GET', '/inventory/stock?warehouseId=' + bak.json.id, { token: tk }); ok(r, 'stock'); return Object.fromEntries(r.json.map(x => [x.product.name + (x.variant ? ' ' + x.variant.label : ''), Number(x.quantity)])); };
    let st = await stock();
    assert.equal(st['Recipe flour'], 48); assert.equal(st['Recipe sugar'], 19.4); assert.equal(st['Recipe butter'], 19.6); assert.equal(st['Chocolate cake 8 inch'], 4);

    // Not enough stock: nothing at all is posted (the whole run rolls back in the database).
    refused(await mk('/production/runs', { warehouseId: bak.json.id, productId: cake.json.id, variantId: v8, qtyOut: 100 }), 'run without enough stock', [400]);
    assert.deepEqual(await stock(), st, 'a refused run changes no stock and uses no run number');
    const run2 = await mk('/production/runs', { warehouseId: bak.json.id, productId: cake.json.id, variantId: v8, qtyOut: 2, lines: [{ materialId: flour.id, qty: 1.5 }] }); ok(run2, 'second run with real usage');
    assert.equal(run2.json.no, 'PRD-00002', 'the refused run did not burn a number');
    assert.equal(Number(run2.json.materialCost), 15);

    const list = await call('GET', '/production/runs', { token: tk }); ok(list, 'runs'); assert.equal(list.json.length, 2);
    const detail = await call('GET', '/production/runs/' + run.json.id, { token: tk }); ok(detail, 'run detail');
    assert.deepEqual(detail.json.lines.map(l => Number(l.actualQty)).sort((x, y) => x - y), [0.4, 0.6, 2]);
    refused(await mk('/production/runs', { warehouseId: bak.json.id, productId: flour.id, qtyOut: 1 }), 'producing a raw material', [400]);

    assert.deepEqual((await call('GET', '/recipes', { token: bt })).json, [], 'company B sees none of A recipes');
    assert.deepEqual((await call('GET', '/production/runs', { token: bt })).json, [], 'company B sees none of A runs');
    refused(await call('GET', '/recipes/' + rec.json.id, { token: bt }), 'B reads A recipe', [404]);
  });

  await step('lots and transfers: expiry, first-expiry-first-out, hold, send, short receipt, cancel, isolation', async () => {
    const tk = a.accessToken, bt = b.accessToken;
    const mk = (path, body, t = tk) => call('POST', path, { token: t, body });
    const iso = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    const bak = await mk('/inventory/warehouses', { name: 'Lot bakery', type: 'BAKERY' }); ok(bak, 'bakery');
    const out = await mk('/inventory/warehouses', { name: 'Lot outlet', type: 'OUTLET' }); ok(out, 'outlet');
    const yeast = await mk('/products', { name: 'Lot yeast', kind: 'MATERIAL', unit: 'kg', costPrice: 4, tracksLots: true, shelfLifeDays: 30 }); ok(yeast, 'tracked material');
    const y = yeast.json.id;
    const move = (wh, type, quantity, extra = {}) => mk('/inventory/movements', { warehouseId: wh, productId: y, movementType: type, quantity: String(quantity), ...extra });
    const onHand = async (wh) => { const r = await call('GET', '/inventory/stock?warehouseId=' + wh, { token: tk }); ok(r, 'stock'); return Number(r.json.find(x => x.product.id === y)?.quantity ?? 0); };
    const lotsOf = async (q = '') => { const r = await call('GET', `/lots?productId=${y}&warehouseId=${bak.json.id}${q}`, { token: tk }); ok(r, 'lots'); return r.json; };

    const l20 = await move(bak.json.id, 'RECEIPT', 10, { expiryAt: iso(20) }); ok(l20, 'receipt expiring in 20 days');
    const l5 = await move(bak.json.id, 'RECEIPT', 10, { expiryAt: iso(5) }); ok(l5, 'receipt expiring in 5 days');
    const lOld = await move(bak.json.id, 'RECEIPT', 10, { expiryAt: iso(-2) }); ok(lOld, 'receipt already expired');
    const shelf = await move(bak.json.id, 'RECEIPT', 1); ok(shelf, 'expiry from shelf life');
    assert.ok((await lotsOf()).some(l => l.no === 'LOT-00004'), 'lots are numbered from the company series');
    refused(await move(bak.json.id, 'ISSUE', 1, { lotId: 'nope' }), 'unknown lot', [400]);
    ok(await move(bak.json.id, 'ISSUE', 1), 'small issue'); // first-expiry-first-out: the 5-day lot goes from 10 to 9
    assert.deepEqual((await lotsOf('&status=expired')).map(l => Number(l.quantity)), [10], 'expired lot listed');
    assert.equal((await lotsOf('&status=usable')).length, 3);
    assert.equal((await lotsOf('&expiringInDays=7')).length, 1);

    const big = await move(bak.json.id, 'ISSUE', 12); ok(big, 'issue across lots');
    assert.equal(big.json.allocations.length, 2, 'split across the 5-day lot (9) and the 20-day lot (3 of 10)');
    const before = await onHand(bak.json.id);
    refused(await move(bak.json.id, 'ISSUE', 100), 'issue beyond usable stock', [400]);
    assert.equal(await onHand(bak.json.id), before, 'a refused issue posts nothing');
    refused(await move(bak.json.id, 'ISSUE', 8, { lotId: l20.json.lotId }), 'more than the chosen lot holds (7 left)', [400]);
    refused(await move(bak.json.id, 'ISSUE', 1, { lotId: lOld.json.lotId }), 'expired lot without a reason', [400]);
    ok(await move(bak.json.id, 'ISSUE', 2, { lotId: lOld.json.lotId, notes: 'expired: waste' }), 'write off expired stock with a reason');

    // Hold: a held lot is skipped.
    const rest = (await lotsOf()).filter(l => l.usable && Number(l.quantity) > 0);
    const target = rest[0];
    ok(await call('PATCH', `/lots/${target.id}/quality`, { token: tk, body: { quality: 'HOLD', note: 'inspection' } }), 'hold');
    refused(await call('PATCH', `/lots/${target.id}/quality`, { token: tk, body: { quality: 'REJECTED' } }), 'reject without a reason', [400]);
    const usable = (await lotsOf('&status=usable')).reduce((s, l) => s + Number(l.quantity), 0);
    refused(await move(bak.json.id, 'ISSUE', usable + 0.5), 'held stock is not used', [400]);
    ok(await call('PATCH', `/lots/${target.id}/quality`, { token: tk, body: { quality: 'RELEASED' } }), 'release');
    const detail = await call('GET', '/lots/' + target.id, { token: tk }); ok(detail, 'lot detail'); assert.ok(detail.json.movements.length >= 1);

    // Tracking cannot be switched once there is stock history.
    refused(await call('PATCH', '/products/' + y, { token: tk, body: { tracksLots: false } }), 'switching lot tracking off', [400]);

    // Transfer: send, short receipt, resolve.
    const start = await onHand(bak.json.id);
    const sent = await mk('/transfers', { fromWarehouseId: bak.json.id, toWarehouseId: out.json.id, lines: [{ productId: y, qty: 5 }] }); ok(sent, 'send');
    assert.equal(sent.json.status, 'IN_TRANSIT'); assert.match(sent.json.no, /^STX-\d{5}$/);
    assert.equal(await onHand(bak.json.id), start - 5); assert.equal(await onHand(out.json.id), 0, 'nothing at the receiver yet');
    refused(await mk('/transfers', { fromWarehouseId: bak.json.id, toWarehouseId: bak.json.id, lines: [{ productId: y, qty: 1 }] }), 'same place', [400]);
    const lineId = sent.json.lines[0].id;
    refused(await mk(`/transfers/${sent.json.id}/receive`, { lines: [{ lineId, qtyReceived: 3 }] }), 'short without a note', [400]);
    refused(await mk(`/transfers/${sent.json.id}/receive`, { lines: [{ lineId, qtyReceived: 6 }] }), 'over-receipt', [400]);
    const got = await mk(`/transfers/${sent.json.id}/receive`, { lines: [{ lineId, qtyReceived: 3 }], discrepancyNote: 'two bags split' }); ok(got, 'receive short');
    assert.equal(got.json.status, 'RECEIVED'); assert.equal(got.json.discrepancy, 'OPEN'); assert.equal(await onHand(out.json.id), 3);
    refused(await mk(`/transfers/${sent.json.id}/receive`, {}), 'receive twice', [409]);
    const open = await call('GET', '/transfers?discrepancy=open', { token: tk }); ok(open, 'open discrepancies'); assert.equal(open.json.length, 1);
    const res = await mk(`/transfers/${sent.json.id}/resolve`, { resolution: 'RETURNED', note: 'found in the van' }); ok(res, 'resolve'); assert.equal(res.json.discrepancy, 'RESOLVED');
    assert.equal(await onHand(bak.json.id), start - 3, 'the 2 missing came back to the sender');
    const child = (await call('GET', `/lots?productId=${y}&warehouseId=${out.json.id}`, { token: tk })).json;
    assert.equal(child.length, 1); assert.equal(Number(child[0].quantity), 3); assert.ok(child[0].parentId, 'received stock is a child lot with the same expiry');

    // Cancel in transit.
    const s2 = await mk('/transfers', { fromWarehouseId: bak.json.id, toWarehouseId: out.json.id, lines: [{ productId: y, qty: 2 }] }); ok(s2, 'second send');
    ok(await mk(`/transfers/${s2.json.id}/cancel`, { reason: 'wrong van' }), 'cancel');
    assert.equal(await onHand(bak.json.id), start - 3, 'cancel put the stock back');

    // Isolation.
    assert.deepEqual((await call('GET', '/lots', { token: bt })).json, [], 'company B sees no lots');
    assert.deepEqual((await call('GET', '/transfers', { token: bt })).json, [], 'company B sees no transfers');
    refused(await call('GET', '/transfers/' + sent.json.id, { token: bt }), 'B reads A transfer', [404]);
    refused(await mk(`/transfers/${s2.json.id}/cancel`, {}, bt), 'B cancels A transfer', [404, 409]);
  });

  await step('purchasing: supplier codes, order, approval by a second person, partial deliveries into lots, match, isolation', async () => {
    const tk = a.accessToken, bt = b.accessToken;
    const mk = (path, body, t = tk) => call('POST', path, { token: t, body });
    const iso = (days) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
    const approver = { email: `approver${SUF}@ci.test`, pw: 'Approver-Pass-12345!' };
    ok(await mk('/users', { email: approver.email, firstName: 'Ap', lastName: 'Prover', initialPassword: approver.pw, role: 'ADMIN' }), 'create approver');
    const al = await call('POST', '/auth/login', { body: { email: approver.email, password: approver.pw, tenantSlug: A.slug } }); ok(al, 'approver signs in');

    const sup = await mk('/procurement/suppliers', { name: 'Golden Mill', paymentTermsDays: 30 }); ok(sup, 'supplier');
    assert.match(sup.json.code, /^SUP-\d{2,}$/);
    const sup2 = await mk('/procurement/suppliers', { name: 'Sweet Co' }); ok(sup2, 'second supplier'); assert.notEqual(sup2.json.code, sup.json.code);
    ok(await call('PATCH', '/procurement/suppliers/' + sup2.json.id, { token: tk, body: { isActive: false } }), 'switch a supplier off');
    assert.ok(!(await call('GET', '/procurement/suppliers', { token: tk })).json.some(x => x.id === sup2.json.id), 'inactive suppliers are hidden');

    const branches = await call('GET', '/branches', { token: tk }); ok(branches, 'branches');
    const branchId = branches.json[0].id;
    const wh = await mk('/inventory/warehouses', { name: 'Purchasing store', type: 'OTHER', branchId }); ok(wh, 'warehouse');
    const flour = await mk('/products', { name: 'PO flour', kind: 'MATERIAL', unit: 'kg', costPrice: 1, tracksLots: true, shelfLifeDays: 90 }); ok(flour, 'tracked material');
    const sugar = await mk('/products', { name: 'PO sugar', kind: 'MATERIAL', unit: 'kg', costPrice: 1 }); ok(sugar, 'plain material');

    refused(await mk('/procurement/purchase-orders', { branchId, supplierId: sup.json.id, currencyCode: 'ZAR', items: [] }), 'order without lines', [400]);
    const po = await mk('/procurement/purchase-orders', { branchId, supplierId: sup.json.id, currencyCode: 'ZAR', items: [
      { productId: flour.json.id, productName: 'PO flour', quantity: 100, unitPrice: 2.5 },
      { productId: sugar.json.id, productName: 'PO sugar', quantity: 40, unitPrice: 1.25 }] }); ok(po, 'purchase order without a number');
    assert.match(po.json.orderNumber, /^PO-\d{5}$/);
    const poId = po.json.id;
    refused(await mk(`/procurement/purchase-orders/${poId}/receipts`, { warehouseId: wh.json.id }), 'receive before approval', [409]);
    refused(await mk(`/procurement/purchase-orders/${poId}/approve`, {}), 'creator approves own order', [409]);
    ok(await mk(`/procurement/purchase-orders/${poId}/approve`, {}, al.json.accessToken), 'a second person approves');

    const items = (await call('GET', '/procurement/purchase-orders/' + poId, { token: tk })).json.items;
    const fl = items.find(i => i.productName === 'PO flour'), su = items.find(i => i.productName === 'PO sugar');
    refused(await mk(`/procurement/purchase-orders/${poId}/receipts`, { warehouseId: wh.json.id, lines: [{ itemId: fl.id, quantity: 101 }] }), 'more than ordered', [400]);
    const d1 = await mk(`/procurement/purchase-orders/${poId}/receipts`, { warehouseId: wh.json.id, deliveryNote: 'WB-1', lines: [{ itemId: fl.id, quantity: 60, expiryAt: iso(45), supplierLot: 'GM-2026-17' }] }); ok(d1, 'first delivery');
    assert.equal(d1.json.status, 'PARTIALLY_RECEIVED'); assert.equal(d1.json.receipts.length, 1); assert.match(d1.json.receipts[0].no, /^GRN-\d{5}$/);
    const lots = (await call('GET', `/lots?productId=${flour.json.id}&warehouseId=${wh.json.id}`, { token: tk })).json;
    assert.equal(lots.length, 1); assert.equal(lots[0].supplierLot, 'GM-2026-17'); assert.equal(lots[0].supplierRef, sup.json.code); assert.equal(Number(lots[0].quantity), 60);
    assert.equal((await call('GET', `/lots?supplierRef=${sup.json.code}`, { token: tk })).json.length, 1, 'lots can be found by supplier');
    refused(await mk(`/procurement/purchase-orders/${poId}/cancel`, { reason: 'x' }), 'cancel after a delivery', [409]);
    // A batch-tracked item needs the supplier's batch number on every delivery, so "everything outstanding" is not enough.
    refused(await mk(`/procurement/purchase-orders/${poId}/receipts`, { warehouseId: wh.json.id }), 'receive tracked goods without a batch number', [400]);
    const d2 = await mk(`/procurement/purchase-orders/${poId}/receipts`, { warehouseId: wh.json.id, lines: [{ itemId: fl.id, quantity: 40, expiryAt: iso(50), supplierLot: 'GM-2026-18' }, { itemId: su.id, quantity: 40 }] }); ok(d2, 'second delivery takes everything outstanding');
    assert.equal(d2.json.status, 'RECEIVED'); assert.equal(d2.json.receipts.length, 2);
    const stock = (await call('GET', '/inventory/stock?warehouseId=' + wh.json.id, { token: tk })).json;
    assert.equal(Number(stock.find(x => x.product.id === flour.json.id).quantity), 100); assert.equal(Number(stock.find(x => x.product.id === sugar.json.id).quantity), 40);
    refused(await mk(`/procurement/purchase-orders/${poId}/receipts`, { warehouseId: wh.json.id }), 'receive a finished order', [409]);
    const m = await call('GET', `/procurement/purchase-orders/${poId}/match`, { token: tk }); ok(m, 'match report');
    assert.equal(Number(m.json.receivedValue), 300); assert.equal(Number(m.json.billedTotal), 0); assert.equal(Number(m.json.receivedNotYetBilled), 300);

    // A second order: cancelled before anything arrives.
    const po2 = await mk('/procurement/purchase-orders', { branchId, supplierId: sup.json.id, currencyCode: 'ZAR', items: [{ productId: sugar.json.id, productName: 'PO sugar', quantity: 1, unitPrice: 1 }] }); ok(po2, 'second order');
    ok(await mk(`/procurement/purchase-orders/${po2.json.id}/cancel`, { reason: 'ordered twice' }), 'cancel an untouched order');

    // Isolation.
    assert.deepEqual((await call('GET', '/procurement/purchase-orders', { token: bt })).json, [], 'company B sees no orders');
    refused(await call('GET', '/procurement/purchase-orders/' + poId, { token: bt }), 'B reads A order', [404]);
    refused(await mk(`/procurement/purchase-orders/${poId}/receipts`, { warehouseId: wh.json.id }, bt), 'B receives A order', [404]);
  });

  await step('sales: tax rates, tills, sessions, sale with change, retry safety, returns, closing counts, isolation', async () => {
    const tk = a.accessToken, bt = b.accessToken;
    const mk = (path, body, t = tk) => call('POST', path, { token: t, body });
    const branches = await call('GET', '/branches', { token: tk }); ok(branches, 'branches');
    const branchId = branches.json[0].id, country = branches.json[0].countryCode;
    const shop = await mk('/inventory/warehouses', { name: 'Sales shop' + SUF, type: 'OUTLET', branchId }); ok(shop, 'outlet');
    const cake = await mk('/products', { name: 'Sales cake' + SUF, kind: 'PRODUCT', unitPrice: 10, costPrice: 4, salesTaxCode: 'VAT-STD' }); ok(cake, 'item for sale');
    const mat = await mk('/products', { name: 'Sales flour' + SUF, kind: 'MATERIAL', unit: 'kg', costPrice: 1 }); ok(mat, 'material');
    ok(await mk('/inventory/movements', { warehouseId: shop.json.id, productId: cake.json.id, movementType: 'OPENING', quantity: '50' }), 'opening stock');

    // Tax rates
    refused(await mk('/tax-rates', { countryCode: 'ZZ', name: 'Nowhere', taxCode: 'X', taxType: 'VAT', ratePercent: 5, effectiveFrom: '2020-01-01' }), 'tax rate for a country the company is not in', [400]);
    const tax = await mk('/tax-rates', { countryCode: country, name: 'Standard VAT', taxCode: 'VAT-STD', taxType: 'VAT', ratePercent: 15, effectiveFrom: '2020-01-01' }); ok(tax, 'tax rate');
    assert.equal(Number(tax.json.rate), 15);

    // Tills and who may use them
    const till = await mk('/tills', { code: 'T1' + SUF, name: 'Counter 1', warehouseId: shop.json.id }); ok(till, 'till');
    refused(await mk('/tills', { code: 't1' + SUF, name: 'Again', warehouseId: shop.json.id }), 'same till code twice', [409]);
    const cashier = { email: `cashier${SUF}@ci.test`, pw: 'Cashier-Pass-12345!' };
    const cu = await mk('/users', { email: cashier.email, firstName: 'Cash', lastName: 'Ier', initialPassword: cashier.pw, role: 'STAFF' }); ok(cu, 'create cashier');
    let cl; for (let i = 0; i < 4; i++) { cl = await call('POST', '/auth/login', { body: { email: cashier.email, password: cashier.pw, tenantSlug: A.slug } }); if (cl.status !== 429) break; await sleep(21000); }
    ok(cl, 'cashier signs in'); const ct = cl.json.accessToken;
    refused(await mk('/till-sessions', { tillId: till.json.id, openingFloat: 100 }, ct), 'cashier opens a till at a place they are not assigned to', [403]);
    ok(await call('PUT', '/sync/access/' + cu.json.user.id, { token: tk, body: { warehouseIds: [shop.json.id] } }), 'assign the cashier to the shop');
    refused(await mk('/till-sessions', { tillId: till.json.id, openingFloat: 100.001 }, ct), 'float below the smallest unit', [400]);
    const ses = await mk('/till-sessions', { tillId: till.json.id, openingFloat: 100 }, ct); ok(ses, 'cashier opens a session');
    assert.match(ses.json.no, /^TSN-\d{5}$/);
    refused(await mk('/till-sessions', { tillId: till.json.id, openingFloat: 0 }), 'second open session on the same till', [409]);
    const sid = ses.json.id;

    // A sale: 2 x 10.00, tax included at 15 percent, 50.00 handed over in cash
    const ref = 'e2e-sale-' + SUF.replace(/[^A-Za-z0-9]/g, '') + '-0001';
    const body = { sessionId: sid, clientRef: ref, lines: [{ productId: cake.json.id, quantity: 2 }], payments: [{ method: 'CASH', amount: 50 }] };
    const s1 = await mk('/sales', body, ct); ok(s1, 'sale');
    assert.match(s1.json.no, /^SAL-\d{5}$/); assert.equal(Number(s1.json.total), 20); assert.equal(Number(s1.json.taxTotal), 2.61); assert.equal(Number(s1.json.subtotal), 17.39); assert.equal(Number(s1.json.changeGiven), 30);
    const again = await mk('/sales', body, ct); ok(again, 'the same sale sent again'); assert.equal(again.json.id, s1.json.id, 'a retry returns the sale already recorded');
    assert.equal((await call('GET', '/sales?sessionId=' + sid, { token: tk })).json.length, 1, 'only one sale exists');
    const stock = (await call('GET', '/inventory/stock?warehouseId=' + shop.json.id, { token: tk })).json;
    assert.equal(Number(stock.find(x => x.product.id === cake.json.id).quantity), 48, 'stock left the shop');
    refused(await mk('/sales', { sessionId: sid, lines: [{ productId: cake.json.id, quantity: 1, discountPercent: 10 }], payments: [{ method: 'CASH', amount: 10 }] }, ct), 'cashier gives a discount', [403]);
    refused(await mk('/sales', { sessionId: sid, lines: [{ productId: cake.json.id, quantity: 1 }], payments: [{ method: 'CASH', amount: 5 }] }, ct), 'short payment', [400]);
    refused(await mk('/sales', { sessionId: sid, lines: [{ productId: mat.json.id, quantity: 1 }], payments: [{ method: 'CASH', amount: 5 }] }, ct), 'selling a raw material', [400]);
    refused(await mk('/sales', { sessionId: sid, lines: [{ productId: cake.json.id, quantity: 1 }], payments: [{ method: 'CARD', amount: 10, reference: '4111 1111 1111 1111' }] }, ct), 'card number in a reference', [400]);
    refused(await mk('/sales', { sessionId: sid, lines: [{ productId: cake.json.id, quantity: 500 }], payments: [{ method: 'CASH', amount: 5000 }] }, ct), 'selling more than is in stock', [400]);
    const s2 = await mk('/sales', { sessionId: sid, lines: [{ productId: cake.json.id, quantity: 1, discountPercent: 50 }], payments: [{ method: 'CARD', amount: 5, reference: 'TERM-1' }] }); ok(s2, 'a manager gives a discount');
    assert.equal(Number(s2.json.total), 5);
    assert.equal((await call('GET', '/sales', { token: ct })).json.length, 1, 'a cashier lists only their own sales');

    // A return by a manager: one cake, written off, refunded in cash
    refused(await mk('/sale-returns', { saleId: s1.json.id, sessionId: sid, reason: 'x', refundMethod: 'CASH', lines: [{ saleLineId: s1.json.lines[0].id, quantity: 1, disposition: 'WASTE' }] }, ct), 'cashier takes a return', [403]);
    const r1 = await mk('/sale-returns', { saleId: s1.json.id, sessionId: sid, reason: 'Wrong flavour', refundMethod: 'CASH', lines: [{ saleLineId: s1.json.lines[0].id, quantity: 1, disposition: 'RESTOCK' }] }); ok(r1, 'return');
    assert.match(r1.json.no, /^RTN-\d{5}$/); assert.equal(Number(r1.json.refundTotal), 10);
    refused(await mk('/sale-returns', { saleId: s1.json.id, sessionId: sid, reason: 'Too many', refundMethod: 'CASH', lines: [{ saleLineId: s1.json.lines[0].id, quantity: 2, disposition: 'WASTE' }] }), 'returning more than was sold', [400]);
    const stock2 = (await call('GET', '/inventory/stock?warehouseId=' + shop.json.id, { token: tk })).json;
    assert.equal(Number(stock2.find(x => x.product.id === cake.json.id).quantity), 48, 'restocked cake is back (47 + 1)');

    // The drawer, then closing: cash = 100 float + 20 sale - 10 refund + 20 paid in = 130; card = 5
    ok(await mk(`/till-sessions/${sid}/cash-movements`, { kind: 'PAID_IN', amount: 20, reason: 'More change' }, ct), 'cash paid in');
    refused(await mk(`/till-sessions/${sid}/cash-movements`, { kind: 'DROP', amount: 1000, reason: 'Too much' }, ct), 'taking out more cash than there is', [400]);
    const live = await call('GET', '/till-sessions/' + sid, { token: ct }); ok(live, 'live session');
    assert.equal(Number(live.json.summary.expected.CASH), 130); assert.equal(Number(live.json.summary.expected.CARD), 5);
    refused(await mk(`/till-sessions/${sid}/close`, { counts: [{ method: 'CASH', counted: 130 }] }, ct), 'closing without counting the card', [400]);
    refused(await mk(`/till-sessions/${sid}/close`, { counts: [{ method: 'CASH', counted: 128 }, { method: 'CARD', counted: 5 }] }, ct), 'a difference without a note', [400]);
    const closed = await mk(`/till-sessions/${sid}/close`, { counts: [{ method: 'CASH', counted: 128 }, { method: 'CARD', counted: 5 }], notes: 'Two lost' }, ct); ok(closed, 'close');
    assert.equal(closed.json.status, 'CLOSED');
    const cash = closed.json.counts.find(c => c.method === 'CASH'); assert.equal(Number(cash.expected), 130); assert.equal(Number(cash.difference), -2);
    refused(await mk('/sales', { sessionId: sid, lines: [{ productId: cake.json.id, quantity: 1 }], payments: [{ method: 'CASH', amount: 10 }] }, ct), 'sale on a closed session', [409]);
    ok(await mk('/till-sessions', { tillId: till.json.id, openingFloat: 50 }, ct), 'the till opens again for the next shift');

    // Isolation
    assert.deepEqual((await call('GET', '/sales', { token: bt })).json, [], 'company B sees no sales');
    assert.deepEqual((await call('GET', '/tills', { token: bt })).json, [], 'company B sees no tills');
    refused(await call('GET', '/sales/' + s1.json.id, { token: bt }), 'B reads A sale', [404]);
    refused(await mk('/sales', { sessionId: sid, lines: [{ productId: cake.json.id, quantity: 1 }], payments: [{ method: 'CASH', amount: 10 }] }, bt), 'B sells on A session', [404]);
  });

  await step('accounting: posting run, standard chart, reports, reversal, closed period, isolation', async () => {
    const tk = a.accessToken, bt = b.accessToken;
    const mk = (path, body, t = tk) => call('POST', path, { token: t, body });
    const get = (path, t = tk) => call('GET', path, { token: t });
    const waiting = await get('/accounting/postings/pending'); ok(waiting, 'pending list');
    assert.ok(waiting.json.some(d => d.type === 'TILL_SESSION'), 'the closed till session is waiting');
    const early = await mk('/accounting/postings/run', { limit: 200 }); ok(early, 'run before the accounts are set up');
    assert.equal(early.json.posted.length, 0, 'nothing is posted without accounts'); assert.ok(early.json.skipped.some(x => /Set an account/.test(x.reason)));
    const seeded = await mk('/accounting/chart/seed', {}); ok(seeded, 'standard chart'); assert.ok(seeded.json.mapped >= 1);
    assert.equal((await mk('/accounting/chart/seed', {})).json.created, 0, 'seeding twice adds nothing');
    assert.deepEqual((await get('/accounting/mappings')).json.missing, [], 'every role has an account');
    const accts = (await get('/accounting/accounts')).json; const rev = accts.find(x => x.code === '4000'), cashAcct = accts.find(x => x.code === '1000');
    refused(await call('PUT', '/accounting/mappings/CASH', { token: tk, body: { accountId: rev.id } }), 'cash pointed at a revenue account', [400]);
    refused(await call('PUT', '/accounting/mappings/NOT_A_ROLE', { token: tk, body: { accountId: rev.id } }), 'unknown role', [400]);

    const run = await mk('/accounting/postings/run', { limit: 200 }); ok(run, 'posting run');
    assert.ok(run.json.posted.some(x => x.type === 'TILL_SESSION'), 'the till session is posted');
    assert.equal((await mk('/accounting/postings/run', { limit: 200 })).json.posted.length, 0, 'a second run posts nothing');
    assert.ok(!(await get('/accounting/postings/pending')).json.some(d => d.type === 'TILL_SESSION' || d.type === 'GOODS_RECEIPT'), 'no session or receipt waits any more');
    const journals = (await get('/accounting/journals')).json;
    const sj = journals.find(j => j.sourceType === 'TILL_SESSION'); assert.ok(sj, 'the session journal exists'); assert.equal(sj.status, 'POSTED');
    assert.match(sj.journalNumber, /^JNL-\d{5}$/);
    const base = sj.lines[0].currencyCode;

    const tb = await get('/accounting/trial-balance'); ok(tb, 'trial balance'); assert.equal(tb.json.balanced, true); assert.equal(tb.json.totalDebit, tb.json.totalCredit);
    const pl = await get('/accounting/profit-and-loss'); ok(pl, 'profit and loss'); assert.ok(Number(pl.json.totalRevenue) > 0, 'sales show as revenue');
    const bs = await get('/accounting/balance-sheet'); ok(bs, 'balance sheet'); assert.equal(bs.json.balanced, true);
    refused(await get('/accounting/profit-and-loss?from=2026-02-01&to=2026-01-01'), 'a report that ends before it starts', [400]);
    refused(await get('/accounting/trial-balance?asOf=31-01-2026'), 'a badly written date', [400]);

    // Reversal
    refused(await mk(`/accounting/journals/${sj.id}/reverse`, { reason: 'x' }), 'a reason that is too short', [400]);
    const rv = await mk(`/accounting/journals/${sj.id}/reverse`, { reason: 'Posted by mistake' }); ok(rv, 'reverse');
    refused(await mk(`/accounting/journals/${sj.id}/reverse`, { reason: 'Posted by mistake' }), 'reversing twice', [409]);
    const after = (await get('/accounting/journals')).json;
    assert.equal(after.find(j => j.id === sj.id).status, 'REVERSED'); assert.equal(after.find(j => j.id === rv.json.id).status, 'POSTED');
    assert.equal((await get('/accounting/trial-balance')).json.balanced, true);
    assert.equal(Number((await get('/accounting/profit-and-loss')).json.totalRevenue), 0, 'the reversal cancels the sales');
    assert.equal((await mk('/accounting/postings/run', { limit: 200 })).json.posted.length, 0, 'a reversed document is not posted again');

    // Closed period: a draft dated inside it cannot be posted
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const jr = await mk('/accounting/journals', { branchId: sj.branchId, transactionDate: yesterday + 'T10:00:00.000Z', description: 'Manual entry', lines: [{ accountId: cashAcct.id, debit: '5', credit: '0', currencyCode: base }, { accountId: rev.id, debit: '0', credit: '5', currencyCode: base }] }); ok(jr, 'manual draft');
    refused(await call('PUT', '/accounting/lock', { token: tk, body: { lockedThrough: '2999-01-01', reason: 'far future' } }), 'closing a period that has not ended', [400]);
    ok(await call('PUT', '/accounting/lock', { token: tk, body: { lockedThrough: yesterday, reason: 'Month end' } }), 'close the books through yesterday');
    assert.equal((await get('/accounting/lock')).json.lockedThrough, yesterday);
    refused(await mk(`/accounting/journals/${jr.json.id}/post`, {}), 'posting into a closed period', [400]);
    refused(await mk(`/accounting/journals/${rv.json.id}/reverse`, { reason: 'Too late to reverse', date: yesterday }), 'reversing into a closed period', [400]);
    ok(await call('PUT', '/accounting/lock', { token: tk, body: { reason: 'Reopen for the rest of the tests' } }), 'the owner opens the books again');
    assert.equal((await get('/accounting/lock')).json.lockedThrough, null);
    ok(await mk(`/accounting/journals/${jr.json.id}/post`, {}), 'posting works once the period is open');

    // Who may see the books, and isolation
    const ck = await call('POST', '/auth/login', { body: { email: `cashier${SUF}@ci.test`, password: 'Cashier-Pass-12345!', tenantSlug: A.slug } });
    if (ck.status === 200) refused(await get('/accounting/trial-balance', ck.json.accessToken), 'a cashier reads the books', [403]);
    assert.deepEqual((await get('/accounting/trial-balance', bt)).json.accounts, [], 'company B sees no balances');
    assert.deepEqual((await get('/accounting/postings/pending', bt)).json, [], 'company B has nothing to post');
    refused(await mk(`/accounting/journals/${sj.id}/reverse`, { reason: 'Not yours to reverse' }, bt), 'B reverses A journal', [404]);
  });

  await step('accounting: supplier bills and payments, write-offs, attention list, isolation', async () => {
    await sleep(61_000); // the steps before this one used the sign-in allowance
    const tk = a.accessToken, bt = b.accessToken;
    const mk = (path, body, t = tk) => call('POST', path, { token: t, body });
    const get = (path, t = tk) => call('GET', path, { token: t });
    const approver = { email: `payer${SUF}@ci.test`, pw: 'Payer-Pass-12345!' };
    ok(await mk('/users', { email: approver.email, firstName: 'Pa', lastName: 'Yer', initialPassword: approver.pw, role: 'ADMIN' }), 'create a second approver');
    const al = await call('POST', '/auth/login', { body: { email: approver.email, password: approver.pw, tenantSlug: A.slug } }); ok(al, 'approver signs in');
    const sup = await mk('/procurement/suppliers', { name: 'Bills Co' }); ok(sup, 'supplier');
    const bill = { supplierId: sup.json.id, invoiceNumber: `INV-${SUF}`, invoiceDate: new Date(Date.now() - 3 * 86_400_000).toISOString(), subtotal: 100, taxAmount: 10 };
    const b1 = await mk('/procurement/supplier-bills', bill); ok(b1, 'enter a bill'); assert.equal(b1.json.status, 'DRAFT'); assert.equal(Number(b1.json.total), 110);
    refused(await mk('/procurement/supplier-bills', bill), 'the same invoice number twice', [409]);
    refused(await mk(`/procurement/supplier-bills/${b1.json.id}/approve`, {}), 'approving a bill you entered', [409]);
    refused(await mk(`/procurement/supplier-bills/${b1.json.id}/payments`, { amount: 10, paymentReference: `PAY-X${SUF}` }, al.json.accessToken), 'paying a bill that is not approved', [409]);
    ok(await mk(`/procurement/supplier-bills/${b1.json.id}/approve`, {}, al.json.accessToken), 'a second person approves');
    refused(await mk(`/procurement/supplier-bills/${b1.json.id}/payments`, { amount: 500, paymentReference: `PAY-O${SUF}` }), 'paying more than is owed', [400]);
    const p1 = await mk(`/procurement/supplier-bills/${b1.json.id}/payments`, { amount: 60, paymentReference: `PAY-1${SUF}` }); ok(p1, 'a part payment'); assert.equal(p1.json.status, 'PARTIALLY_PAID');
    refused(await mk(`/procurement/supplier-bills/${b1.json.id}/payments`, { amount: 10, paymentReference: `PAY-1${SUF}` }), 'the same payment reference twice', [409]);
    const p2 = await mk(`/procurement/supplier-bills/${b1.json.id}/payments`, { amount: 50, paymentReference: `PAY-2${SUF}` }); ok(p2, 'the rest'); assert.equal(p2.json.status, 'PAID');
    refused(await mk(`/procurement/supplier-bills/${b1.json.id}/void`, { reason: 'Entered by mistake' }), 'voiding a paid bill', [409]);
    const b2 = await mk('/procurement/supplier-bills', { ...bill, invoiceNumber: `INV-B-${SUF}` }); ok(b2, 'a second bill');
    ok(await mk(`/procurement/supplier-bills/${b2.json.id}/void`, { reason: 'Entered by mistake' }), 'a draft bill is voided');
    const b3 = await mk('/procurement/supplier-bills', { ...bill, invoiceNumber: `INV-C-${SUF}` }); ok(b3, 'a third bill');
    ok(await mk(`/procurement/supplier-bills/${b3.json.id}/approve`, {}, al.json.accessToken), 'approved');
    assert.equal((await get(`/procurement/supplier-bills/${b1.json.id}`)).json.payments.length, 2);

    // A write-off: stock that leaves with no document behind it
    const whs = (await get('/inventory/warehouses')).json; const wh = whs.find(w => w.type !== 'OUTLET') ?? whs[0];
    const yeast = await mk('/products', { name: `Yeast ${SUF}`, kind: 'MATERIAL', unit: 'kg' }); ok(yeast, 'a material');
    ok(await mk('/inventory/movements', { warehouseId: wh.id, productId: yeast.json.id, movementType: 'RECEIPT', quantity: '10', unitCost: '2' }), 'stock in');
    ok(await mk('/inventory/movements', { warehouseId: wh.id, productId: yeast.json.id, movementType: 'ISSUE', quantity: '3', unitCost: '2', reference: 'SPOILED' }), 'stock written off');

    const run = await mk('/accounting/postings/run', { limit: 200 }); ok(run, 'posting run');
    const kinds = run.json.posted.map(x => x.type);
    for (const t of ['SUPPLIER_INVOICE', 'SUPPLIER_PAYMENT', 'STOCK_MOVEMENT']) assert.ok(kinds.includes(t), `${t} is posted`);
    assert.equal(kinds.filter(t => t === 'SUPPLIER_INVOICE').length, 2, 'the paid bill and the approved bill, not the voided one');
    assert.equal(kinds.filter(t => t === 'SUPPLIER_PAYMENT').length, 2);
    const tb = (await get('/accounting/trial-balance')).json; assert.equal(tb.balanced, true);
    const row = code => tb.accounts.find(x => x.code === code);
    assert.equal(Number(row('1400').debit), 20, 'purchase tax on the two bills');
    assert.equal(Number(row('2000').credit) - Number(row('2000').debit), 110, 'only the approved, unpaid bill is still owed');
    assert.ok(Number(row('1050').credit) >= 110, 'the bank paid out the first bill');
    assert.ok(Number(row('5100').debit) >= 6, 'the write-off is an expense');
    assert.equal((await mk('/accounting/postings/run', { limit: 200 })).json.posted.length, 0, 'nothing is posted twice');

    // A bill voided after it was posted needs a human: the attention list names it
    ok(await mk(`/procurement/supplier-bills/${b3.json.id}/void`, { reason: 'Supplier credited it in full' }), 'void an approved bill');
    const att = await get('/accounting/postings/attention'); ok(att, 'attention list');
    assert.ok(att.json.some(x => x.no === `INV-C-${SUF}`), 'the posted-then-voided bill is flagged');
    const report = await get('/accounting/production-variances'); ok(report, 'production variances'); assert.ok(Array.isArray(report.json.runs));
    refused(await mk('/procurement/supplier-bills', bill, bt), 'B uses A supplier', [404]);
    refused(await get(`/procurement/supplier-bills/${b1.json.id}`, bt), 'B reads A bill', [404]);
    assert.deepEqual((await get('/accounting/postings/attention', bt)).json, [], 'company B has nothing flagged');
  });

  await step('banking: statement import, matching, booking a bank charge, reconciliation, isolation', async () => {
    const tk = a.accessToken, bt = b.accessToken;
    const mk = (path, body, t = tk) => call('POST', path, { token: t, body });
    const get = (path, t = tk) => call('GET', path, { token: t });
    const branchId = (await get('/accounting/journals')).json[0].branchId;
    const today = new Date().toISOString().slice(0, 10);
    const ba = await mk('/banking/accounts', { name: 'Current account', bankName: 'First Bank', accountNumberLast4: '1234', branchId }); ok(ba, 'bank account');
    refused(await mk('/banking/accounts', { name: 'Again', bankName: 'First Bank', branchId }), 'a second bank account on the same ledger account', [409]);
    const file = { lines: [{ date: today, description: 'Supplier payment 1', amount: -60 }, { date: today, description: 'Supplier payment 2', amount: -50 }, { date: today, description: 'Monthly bank charge', amount: -3.5 }] };
    const imp = await mk(`/banking/accounts/${ba.json.id}/statement`, file); ok(imp, 'import a statement'); assert.equal(imp.json.imported, 3);
    assert.equal((await mk(`/banking/accounts/${ba.json.id}/statement`, file)).json.duplicates, 3, 'importing the file again adds nothing');
    refused(await mk(`/banking/accounts/${ba.json.id}/statement`, { lines: [{ date: today, description: 'x', amount: 0 }] }), 'a zero line', [400]);
    const lines = (await get(`/banking/accounts/${ba.json.id}/lines?status=UNMATCHED`)).json; assert.equal(lines.length, 3);
    const l60 = lines.find(l => Number(l.amount) === -60), l50 = lines.find(l => Number(l.amount) === -50), fee = lines.find(l => Number(l.amount) === -3.5);

    const sug = await get(`/banking/lines/${l60.id}/suggestions`); ok(sug, 'suggestions'); assert.equal(sug.json.length, 1, 'one journal moved the bank by 60');
    refused(await mk(`/banking/lines/${l50.id}/match`, { journalEntryId: sug.json[0].id }), 'matching a journal of another amount', [400]);
    ok(await mk(`/banking/lines/${l60.id}/match`, { journalEntryId: sug.json[0].id }), 'match the 60');
    const sug2 = await get(`/banking/lines/${l50.id}/suggestions`); assert.equal(sug2.json.length, 1); ok(await mk(`/banking/lines/${l50.id}/match`, { journalEntryId: sug2.json[0].id }), 'match the 50');
    refused(await mk(`/banking/lines/${fee.id}/match`, { journalEntryId: sug.json[0].id }), 'one journal for two lines', [400, 409]);

    // The bank charge has no document: book it against an expense account
    const charge = (await get('/accounting/accounts')).json.find(x => x.code === '6910');
    const bk = await mk(`/banking/lines/${fee.id}/book`, { accountId: charge.id, description: 'Bank charge' }); ok(bk, 'book the bank charge'); assert.match(bk.json.journalNumber, /^JNL-/);
    refused(await mk(`/banking/lines/${fee.id}/book`, { accountId: charge.id }), 'booking a line twice', [409]);

    // A wrong statement balance does not reconcile
    const bad = await get(`/banking/accounts/${ba.json.id}/reconciliation?statementDate=${today}&statementBalance=-100`); ok(bad, 'preview a wrong balance');
    assert.equal(bad.json.balanced, false); assert.equal(Number(bad.json.difference), 13.5);
    refused(await mk(`/banking/accounts/${ba.json.id}/reconcile`, { statementDate: today, statementBalance: -100 }), 'reconciling a balance that does not agree', [409]);
    const good = await get(`/banking/accounts/${ba.json.id}/reconciliation?statementDate=${today}&statementBalance=-113.5`); ok(good, 'preview the right balance');
    assert.equal(good.json.balanced, true); assert.equal(Number(good.json.bookBalance), -113.5);
    const rec = await mk(`/banking/accounts/${ba.json.id}/reconcile`, { statementDate: today, statementBalance: -113.5 }); ok(rec, 'reconcile'); assert.equal(rec.json.linesReconciled, 3);
    refused(await mk(`/banking/accounts/${ba.json.id}/reconcile`, { statementDate: today, statementBalance: -113.5 }), 'reconciling the same date twice', [400]);
    refused(await mk(`/banking/lines/${l60.id}/unmatch`, {}), 'reopening a reconciled line', [409]);
    assert.equal((await get(`/banking/accounts/${ba.json.id}/reconciliations`)).json.length, 1);
    assert.equal((await get(`/banking/accounts/${ba.json.id}/lines?status=RECONCILED`)).json.length, 3);

    // Another company sees none of it
    assert.deepEqual((await get('/banking/accounts', bt)).json, [], 'company B has no bank accounts');
    refused(await mk(`/banking/lines/${l60.id}/match`, { journalEntryId: sug.json[0].id }, bt), 'B matches A line', [404]);
    refused(await get(`/banking/accounts/${ba.json.id}/lines`, bt), 'B reads A statement', [404]);
  });

  await step('customer credit: limit, sales on account, credit note, payments, void, statement, ageing, posting, isolation', async () => {
    const tk = a.accessToken, bt = b.accessToken;
    const mk = (path, body, t = tk) => call('POST', path, { token: t, body });
    const get = (path, t = tk) => call('GET', path, { token: t });
    const branchId = (await get('/branches')).json[0].id;
    const shop = await mk('/inventory/warehouses', { name: 'Credit shop' + SUF, type: 'OUTLET', branchId }); ok(shop, 'outlet');
    const cake = await mk('/products', { name: 'Credit cake' + SUF, kind: 'PRODUCT', unitPrice: 10, costPrice: 4, salesTaxCode: 'VAT-STD' }); ok(cake, 'item');
    ok(await mk('/inventory/movements', { warehouseId: shop.json.id, productId: cake.json.id, movementType: 'OPENING', quantity: '100' }), 'opening stock');
    const till = await mk('/tills', { code: 'TC' + SUF, name: 'Credit till', warehouseId: shop.json.id }); ok(till, 'till');
    const ses = await mk('/till-sessions', { tillId: till.json.id, openingFloat: 0 }); ok(ses, 'session'); const sid = ses.json.id;
    const cu = await mk('/customers', { name: 'Cafe on account' + SUF }); ok(cu, 'customer'); const cid = cu.json.id;
    const nocredit = await mk('/customers', { name: 'Walk-in regular' + SUF }); ok(nocredit, 'customer without credit');
    const sell = (qty, method, extra = {}) => mk('/sales', { sessionId: sid, lines: [{ productId: cake.json.id, quantity: qty }], payments: [{ method, amount: qty * 10 }], ...extra });

    // No credit until a limit is set
    refused(await sell(6, 'ACCOUNT', { customerId: cid }), 'a sale on account before any limit is set', [400]);
    refused(await mk('/receivables/payments', { customerId: cid, method: 'CASH', amount: 5 }), 'a payment when nothing is owed', [400]);
    refused(await call('PUT', `/receivables/customers/${cid}/credit-limit`, { token: tk, body: { creditLimit: -5 } }), 'a negative limit', [400]);
    const lim = await call('PUT', `/receivables/customers/${cid}/credit-limit`, { token: tk, body: { creditLimit: 100 } }); ok(lim, 'set the limit');
    assert.equal(Number(lim.json.creditLimit), 100); assert.equal(Number(lim.json.available), 100);

    // Sales on account
    refused(await sell(6, 'ACCOUNT'), 'a sale on account without a customer', [400]);
    refused(await sell(6, 'ACCOUNT', { customerId: nocredit.json.id }), 'a customer with no credit account', [400]);
    const s1 = await sell(6, 'ACCOUNT', { customerId: cid }); ok(s1, 'sale on account'); assert.equal(Number(s1.json.total), 60);
    refused(await sell(5, 'ACCOUNT', { customerId: cid }), 'a sale that goes over the limit', [400]);
    const s2 = await sell(4, 'ACCOUNT', { customerId: cid }); ok(s2, 'a sale that uses the last of the credit');
    const cashSale = await sell(1, 'CASH', { customerId: cid }); ok(cashSale, 'a cash sale to the same customer');
    assert.equal(Number((await get(`/receivables/customers/${cid}/balance`)).json.balance), 100);

    // A credit note goes back on the account, only for what was put on it
    const ret = (saleId, line, method) => mk('/sale-returns', { saleId, sessionId: sid, reason: 'Wrong order', refundMethod: method, lines: [{ saleLineId: line, quantity: 1, disposition: 'WASTE' }] });
    refused(await ret(cashSale.json.id, cashSale.json.lines[0].id, 'ACCOUNT'), 'crediting the account for a cash sale', [400]);
    ok(await ret(s1.json.id, s1.json.lines[0].id, 'ACCOUNT'), 'credit note');
    const bal = await get(`/receivables/customers/${cid}/balance`); assert.equal(Number(bal.json.balance), 90); assert.equal(Number(bal.json.available), 10);

    // Payments
    refused(await mk('/receivables/payments', { customerId: cid, method: 'ACCOUNT', amount: 5 }), 'paying with the account', [400]);
    refused(await mk('/receivables/payments', { customerId: cid, method: 'CASH', amount: 90.01 }), 'paying more than is owed', [400]);
    refused(await mk('/receivables/payments', { customerId: cid, method: 'CARD', amount: 5, reference: '4111 1111 1111 1111' }), 'a card number in a reference', [400]);
    const ref = 'e2e-rcp-' + SUF.replace(/[^A-Za-z0-9]/g, '') + '-0001';
    const p1 = await mk('/receivables/payments', { customerId: cid, method: 'TRANSFER', amount: 30, clientRef: ref }); ok(p1, 'payment');
    assert.match(p1.json.no, /^RCP-\d{5}$/);
    assert.equal((await mk('/receivables/payments', { customerId: cid, method: 'TRANSFER', amount: 30, clientRef: ref })).json.id, p1.json.id, 'the same payment sent again is recorded once');
    assert.equal(Number((await get(`/receivables/customers/${cid}/balance`)).json.balance), 60);
    const v = await mk(`/receivables/payments/${p1.json.id}/void`, { reason: 'Entered by mistake' }); ok(v, 'void'); assert.ok(v.json.voidedAt);
    refused(await mk(`/receivables/payments/${p1.json.id}/void`, { reason: 'again' }), 'voiding twice', [409]);
    assert.equal(Number((await get(`/receivables/customers/${cid}/balance`)).json.balance), 90);
    const p2 = await mk('/receivables/payments', { customerId: cid, method: 'TRANSFER', amount: 40 }); ok(p2, 'second payment');
    assert.equal(Number((await get(`/receivables/customers/${cid}/balance`)).json.balance), 50);

    // Statement and ageing
    const st = (await get(`/receivables/customers/${cid}/statement`)).json;
    assert.equal(st.entries.filter(e => e.kind === 'SALE').length, 2); assert.equal(st.entries.filter(e => e.kind === 'PAYMENT_VOIDED').length, 1);
    assert.equal(st.entries.length, 6); assert.equal(Number(st.closing), 50); assert.equal(Number(st.entries[st.entries.length - 1].balance), 50);
    const ag = (await get('/receivables/ageing')).json; const mine = ag.customers.find(x => x.customerId === cid);
    assert.equal(Number(mine.owed), 50); assert.equal(Number(mine.current), 50); assert.equal(Number(mine.over90), 0);
    assert.ok((await get('/receivables/customers')).json.some(x => x.customerId === cid));
    assert.equal((await get(`/receivables/payments?customerId=${cid}`)).json.length, 2);

    // Closing: the debt is not counted, cash is
    refused(await mk(`/till-sessions/${sid}/close`, { counts: [{ method: 'CASH', counted: 10 }, { method: 'ACCOUNT', counted: 0 }] }), 'counting sales on account', [400]);
    const closed = await mk(`/till-sessions/${sid}/close`, { counts: [{ method: 'CASH', counted: 10 }] }); ok(closed, 'close the session');

    // The books: receivables 50 after the posting run
    const run = await mk('/accounting/postings/run', { limit: 200 }); ok(run, 'posting run'); assert.deepEqual(run.json.skipped.filter(x => ['TILL_SESSION', 'CUSTOMER_PAYMENT'].includes(x.type)), [], 'the session and the payment were posted');
    const tb = (await get('/accounting/trial-balance')).json; assert.equal(tb.balanced, true);
    const ar = tb.accounts.find(x => x.code === '1300');
    assert.equal(Number(ar.debit) - Number(ar.credit), 50, 'receivables equal what customers owe');
    assert.deepEqual((await get('/accounting/postings/attention')).json.filter(x => x.type === 'CUSTOMER_PAYMENT'), [], 'a payment voided before posting needs no attention');

    // Another company sees none of it
    assert.deepEqual((await get('/receivables/customers', bt)).json, [], 'company B has no customer accounts');
    refused(await get(`/receivables/customers/${cid}/balance`, bt), 'B reads A balance', [404]);
    refused(await get(`/receivables/customers/${cid}/statement`, bt), 'B reads A statement', [404]);
    refused(await mk('/receivables/payments', { customerId: cid, method: 'CASH', amount: 1 }, bt), 'B records a payment for A customer', [404]);
    refused(await mk(`/receivables/payments/${p2.json.id}/void`, { reason: 'sabotage' }, bt), 'B voids A payment', [404]);
    refused(await call('PUT', `/receivables/customers/${cid}/credit-limit`, { token: bt, body: { creditLimit: 1e9 } }), 'B sets A limit', [404]);
  });

  await step('quality: control points, checks, verification by a second person, cold chain, calibration, specifications, isolation', async () => {
    const tk = a.accessToken, bt = b.accessToken;
    const mk = (path, body, t = tk) => call('POST', path, { token: t, body });
    const get = (path, t = tk) => call('GET', path, { token: t });
    const patch = (path, body, t = tk) => call('PATCH', path, { token: t, body });
    const qm = { email: `quality${SUF}@ci.test`, pw: 'Quality-Pass-12345!' };
    const qc = await mk('/users', { email: qm.email, firstName: 'Quality', lastName: 'Manager', initialPassword: qm.pw, role: 'MANAGER' }); ok(qc, 'create the quality manager');
    let ql; for (let i = 0; i < 4; i++) { ql = await call('POST', '/auth/login', { body: { email: qm.email, password: qm.pw, tenantSlug: A.slug } }); if (ql.status !== 429) break; await sleep(21000); }
    ok(ql, 'quality manager signs in'); const mt = ql.json.accessToken;

    // Control points
    refused(await mk('/quality/ccp-points', { name: 'No limit', limitType: 'TEMPERATURE', frequency: 'PER_BATCH' }), 'a control point without a limit', [400]);
    refused(await mk('/quality/ccp-points', { name: 'Backwards', limitType: 'TEMPERATURE', limitMin: 90, limitMax: 80, frequency: 'PER_BATCH' }), 'limits the wrong way round', [400]);
    const ccp = await mk('/quality/ccp-points', { name: 'Core temperature' + SUF, limitType: 'TEMPERATURE', limitMin: 75, limitUnit: 'C', frequency: 'PER_BATCH', hazard: 'Undercooked product' }); ok(ccp, 'control point');
    const cid = ccp.json.id;
    const pass = await mk(`/quality/ccp-points/${cid}/checks`, { value: 78, batchRef: 'PRN-1' }); ok(pass, 'a passing check'); assert.equal(pass.json.result, 'PASS');
    refused(await mk(`/quality/ccp-points/${cid}/checks`, { value: 70 }), 'a failing reading with no corrective action', [400]);
    const fail = await mk(`/quality/ccp-points/${cid}/checks`, { value: 70, correctiveAction: 'Baked ten more minutes', batchRef: 'PRN-2' }); ok(fail, 'a failing check'); assert.equal(fail.json.result, 'FAIL');
    refused(await mk(`/quality/ccp-points/${cid}/checks`, { value: 80, checkedAt: new Date(Date.now() + 5 * 86400000).toISOString() }), 'a check dated in the future', [400]);
    const st = (await get('/quality/ccp-points')).json.find(x => x.id === cid); assert.equal(st.status.key, 'unverified'); assert.equal(st.status.unverified, 1);
    assert.equal((await get('/quality/attention')).json.unverifiedFailures.length, 1);
    refused(await mk(`/quality/ccp-checks/${fail.json.id}/verify`, { note: 'Seen' }), 'the person who recorded the failure verifies it', [400]);
    refused(await mk(`/quality/ccp-checks/${pass.json.id}/verify`, {}, mt), 'verifying a pass', [400]);
    const ver = await mk(`/quality/ccp-checks/${fail.json.id}/verify`, { note: 'Seen' }, mt); ok(ver, 'a second person verifies'); assert.equal(ver.json.verifiedBy, qc.json.user.id);
    refused(await mk(`/quality/ccp-checks/${fail.json.id}/verify`, {}, mt), 'verifying twice', [409]);
    assert.equal((await get('/quality/attention')).json.unverifiedFailures.length, 0);
    assert.equal((await get(`/quality/ccp-points/${cid}/checks`)).json.length, 2);
    ok(await patch(`/quality/ccp-points/${cid}`, { isActive: false }), 'retire the control point');
    refused(await mk(`/quality/ccp-points/${cid}/checks`, { value: 80 }), 'a check on a retired control point', [400]);

    // Cold chain
    refused(await mk('/quality/cold-units', { name: 'No range', kind: 'CHILLER', frequency: 'DAILY' }), 'a unit without a range', [400]);
    const unit = await mk('/quality/cold-units', { name: 'Chiller 1' + SUF, kind: 'CHILLER', minC: 0, maxC: 5, frequency: 'DAILY' }); ok(unit, 'cold unit'); const uid = unit.json.id;
    assert.equal((await get('/quality/cold-units')).json.find(x => x.id === uid).status.key, 'none');
    assert.equal((await mk(`/quality/cold-units/${uid}/logs`, { tempC: 3.5 })).json.result, 'IN_RANGE');
    refused(await mk(`/quality/cold-units/${uid}/logs`, { tempC: 9 }), 'an excursion without the action taken', [400]);
    const exc = await mk(`/quality/cold-units/${uid}/logs`, { tempC: 9, action: 'Moved the stock to chiller 2' }); ok(exc, 'an excursion'); assert.equal(exc.json.result, 'EXCURSION');
    assert.equal((await get('/quality/cold-units')).json.find(x => x.id === uid).status.key, 'excursion');
    assert.equal((await get('/quality/attention')).json.openExcursions.length, 1);
    ok(await mk(`/quality/temp-logs/${exc.json.id}/resolve`, { resolution: 'Door seal replaced' }, mt), 'resolve the excursion');
    refused(await mk(`/quality/temp-logs/${exc.json.id}/resolve`, { resolution: 'again' }, mt), 'resolving twice', [409]);
    assert.equal((await get('/quality/attention')).json.openExcursions.length, 0);

    // Calibration
    const ins = await mk('/quality/instruments', { name: 'Scale 1' + SUF, kind: 'SCALE', intervalDays: 90 }); ok(ins, 'instrument'); const iid = ins.json.id;
    assert.equal((await get('/quality/instruments')).json.find(x => x.id === iid).state.key, 'never');
    assert.ok((await get('/quality/attention')).json.instrumentsNeedingCalibration.some(x => x.id === iid));
    ok(await mk(`/quality/instruments/${iid}/calibrations`, { result: 'PASS', certificateRef: 'CERT-1' }, mt), 'a passing calibration');
    assert.equal((await get('/quality/instruments')).json.find(x => x.id === iid).state.key, 'ok');
    ok(await mk(`/quality/instruments/${iid}/calibrations`, { result: 'FAIL', notes: 'Drifts' }, mt), 'a failing calibration');
    assert.equal((await get('/quality/instruments')).json.find(x => x.id === iid).state.key, 'out-of-service');
    refused(await mk(`/quality/instruments/${iid}/calibrations`, { result: 'PASS', calibratedAt: new Date(Date.now() + 5 * 86400000).toISOString() }, mt), 'a calibration dated in the future', [400]);
    ok(await patch(`/quality/instruments/${iid}`, { status: 'RETIRED' }), 'retire it');
    refused(await mk(`/quality/instruments/${iid}/calibrations`, { result: 'PASS' }, mt), 'calibrating a retired instrument', [400]);
    refused(await patch(`/quality/instruments/${iid}`, { status: 'ACTIVE' }), 'bringing it back', [400]);

    // Specifications and the weight check
    const prod = await mk('/products', { name: 'Spec loaf' + SUF, kind: 'PRODUCT', unitPrice: 5, costPrice: 2 }); ok(prod, 'item');
    refused(await mk('/quality/specs', { productId: prod.json.id, declaredNetWeight: 500, unit: 'g', toleranceType: 'PCT', toleranceValue: 3, sampleSize: 5, acceptNumber: 9 }), 'accepting more defects than the sample', [400]);
    const sp = await mk('/quality/specs', { productId: prod.json.id, declaredNetWeight: 500, unit: 'g', toleranceType: 'PCT', toleranceValue: 3, sampleSize: 5, acceptNumber: 0 }); ok(sp, 'specification');
    const cur = (await get(`/quality/specs/current?productId=${prod.json.id}`)).json; assert.equal(Number(cur.limits.lower), 485); assert.equal(Number(cur.limits.upper), 515);
    assert.equal((await get(`/quality/specs/check-weights?productId=${prod.json.id}&weights=500,498,503,510,489`)).json.pass, true);
    assert.equal((await get(`/quality/specs/check-weights?productId=${prod.json.id}&weights=500,480,503,510,489`)).json.pass, false);
    refused(await get(`/quality/specs/check-weights?productId=${prod.json.id}&weights=abc`), 'weights that are not numbers', [400]);

    // Another company sees none of it
    assert.deepEqual((await get('/quality/ccp-points', bt)).json, [], 'company B has no control points');
    assert.deepEqual((await get('/quality/cold-units', bt)).json, [], 'company B has no units');
    refused(await mk(`/quality/ccp-points/${cid}/checks`, { value: 80 }, bt), 'B records a check on A control point', [404]);
    refused(await mk(`/quality/ccp-checks/${fail.json.id}/verify`, {}, bt), 'B verifies A check', [404]);
    refused(await mk(`/quality/cold-units/${uid}/logs`, { tempC: 3 }, bt), 'B logs a temperature for A unit', [404]);
    refused(await patch(`/quality/ccp-points/${cid}`, { name: 'hijack' }, bt), 'B changes A control point', [404]);
    assert.equal((await get('/quality/attention', bt)).json.unverifiedFailures.length, 0);
  });

  await step('crm: leads, duplicate check, stages, conversion to a customer, tasks, interaction log, office-only access, isolation', async () => {
    const tk = a.accessToken, bt = b.accessToken;
    const mk = (path, body, t = tk) => call('POST', path, { token: t, body });
    const get = (path, t = tk) => call('GET', path, { token: t });
    const patch = (path, body, t = tk) => call('PATCH', path, { token: t, body });
    const st = { email: `crmstaff${SUF}@ci.test`, pw: 'Crm-Staff-Pass-12345!' };
    ok(await mk('/users', { email: st.email, firstName: 'Floor', lastName: 'Staff', initialPassword: st.pw, role: 'STAFF' }), 'create floor staff');
    let sl; for (let i = 0; i < 4; i++) { sl = await call('POST', '/auth/login', { body: { email: st.email, password: st.pw, tenantSlug: A.slug } }); if (sl.status !== 429) break; await sleep(21000); }
    ok(sl, 'floor staff signs in'); const ft = sl.json.accessToken;
    refused(await get('/crm/leads', ft), 'floor staff reading leads', [403]);
    refused(await mk('/crm/leads', { name: 'Nope' }, ft), 'floor staff adding a lead', [403]);

    // Leads and the duplicate check
    const lead = await mk('/crm/leads', { name: 'Ada Baker' + SUF, company: 'Crumb Cafe', email: `ada${SUF}@crumb.test`, phone: '+1 555 010 4477', segment: 'Corporate', source: 'Referral', value: 1200, priority: 'HIGH' }); ok(lead, 'lead'); const lid = lead.json.id;
    assert.equal(lead.json.stage, 'NEW');
    refused(await mk('/crm/leads', { name: 'Someone else', email: `ADA${SUF}@crumb.test` }), 'a lead with the same email', [409]);
    refused(await mk('/crm/leads', { name: 'Someone else', phone: '555-010-4477' }), 'a lead with the same phone', [409]);
    ok(await mk('/crm/leads', { name: 'Someone else', phone: '555-010-4477', allowDuplicate: true }), 'the same phone, confirmed');
    refused(await mk('/crm/leads', { name: 'Bad segment', segment: 'Galaxy' }), 'an unknown segment', [400]);
    refused(await mk('/crm/leads', { name: 'Bad email', email: 'not-an-email' }), 'an email that is not one', [400]);
    refused(await mk('/crm/leads', { name: 'Bad owner', ownerId: 'nobody' }), 'an owner outside the company', [400]);

    // Stages
    refused(await mk(`/crm/leads/${lid}/stage`, { stage: 'WON' }), 'winning without converting', [400]);
    refused(await mk(`/crm/leads/${lid}/stage`, { stage: 'LOST' }), 'losing without a reason', [422]);
    ok(await mk(`/crm/leads/${lid}/stage`, { stage: 'QUALIFIED' }), 'qualify');
    const lost = await mk(`/crm/leads/${lid}/stage`, { stage: 'LOST', lostReason: 'Went elsewhere' }); ok(lost, 'lose'); assert.equal(lost.json.lostReason, 'Went elsewhere');
    refused(await mk(`/crm/leads/${lid}/convert`, {}), 'converting a lost lead', [422]);
    const back = await mk(`/crm/leads/${lid}/stage`, { stage: 'PROPOSAL' }); ok(back, 'reopen'); assert.equal(back.json.lostReason, null);

    // Tasks
    refused(await mk('/crm/tasks', { title: 'Ghost', entityType: 'LEAD', entityId: 'nothing' }), 'a task for a lead that does not exist', [404]);
    const task = await mk('/crm/tasks', { title: 'Send price list', entityType: 'LEAD', entityId: lid, dueAt: new Date(Date.now() - 86400000).toISOString() }); ok(task, 'task');
    assert.equal((await get('/crm/tasks?status=OPEN')).json.find(x => x.id === task.json.id).overdue, true);
    assert.ok((await get('/crm/watch')).json.overdueTasks.some(x => x.id === task.json.id));
    ok(await patch(`/crm/tasks/${task.json.id}`, { title: 'Send the price list' }), 'edit the task');

    // Interaction log
    refused(await mk('/crm/activities', { entityType: 'LEAD', entityId: lid, kind: 'CALL', note: 'x', at: new Date(Date.now() + 5 * 86400000).toISOString() }), 'an interaction dated in the future', [400]);
    refused(await mk('/crm/activities', { entityType: 'LEAD', entityId: lid, kind: 'STAGE_CHANGE', note: 'forged' }), 'a hand-written stage entry', [400]);
    ok(await mk('/crm/activities', { entityType: 'LEAD', entityId: lid, kind: 'CALL', note: 'Spoke to Ada about the order' }), 'log a call');
    const log = (await get(`/crm/activities?entityType=LEAD&entityId=${lid}`)).json;
    assert.ok(log.some(x => x.isSystem && /Stage/.test(x.note)), 'stage changes are logged'); assert.ok(log.some(x => !x.isSystem && x.kind === 'CALL'));

    // Convert: a customer with the same email blocks it until confirmed or linked
    const dup = await mk('/customers', { name: 'Ada B', email: `ada${SUF}@crumb.test` }); ok(dup, 'a customer with the same email');
    refused(await mk(`/crm/leads/${lid}/convert`, {}), 'converting next to a customer with the same email', [409]);
    const conv = await mk(`/crm/leads/${lid}/convert`, { customerId: dup.json.id }); ok(conv, 'link to the existing customer');
    assert.equal(conv.json.lead.stage, 'WON'); assert.equal(conv.json.customer.id, dup.json.id); assert.equal(conv.json.tasksMoved, 1);
    refused(await mk(`/crm/leads/${lid}/convert`, {}), 'converting twice', [409]);
    refused(await mk(`/crm/leads/${lid}/stage`, { stage: 'NEW' }), 'moving a won lead', [422]);
    refused(await patch(`/crm/leads/${lid}`, { notes: 'late' }), 'editing a won lead', [422]);
    const ov = (await get(`/crm/customers/${dup.json.id}/overview`)).json;
    assert.equal(ov.openTasks.length, 1); assert.ok(ov.recentActivities.length >= 1); assert.equal(ov.salesCount, 0);
    ok(await mk(`/crm/tasks/${task.json.id}/complete`, {}), 'finish the task');
    refused(await mk(`/crm/tasks/${task.json.id}/complete`, {}), 'finishing twice', [409]);
    refused(await patch(`/crm/tasks/${task.json.id}`, { title: 'again' }), 'editing a finished task', [422]);

    // Converting a lead with nothing on file creates the customer
    const fresh = await mk('/crm/leads', { name: 'Fresh Lead' + SUF }); ok(fresh, 'another lead');
    const c2 = await mk(`/crm/leads/${fresh.json.id}/convert`, {}); ok(c2, 'convert to a new customer'); assert.equal(c2.json.linkedExisting, false);
    const pipe = (await get('/crm/pipeline')).json; assert.ok(pipe.stages.find(x => x.stage === 'WON').count >= 2); assert.ok(pipe.winRate !== null);

    // Another company sees none of it
    assert.deepEqual((await get('/crm/leads', bt)).json, [], 'company B has no leads');
    refused(await get(`/crm/leads/${lid}`, bt), 'B reads A lead', [404]);
    refused(await mk(`/crm/leads/${lid}/stage`, { stage: 'NEW' }, bt), 'B moves A lead', [404]);
    refused(await mk('/crm/tasks', { title: 'x', entityType: 'CUSTOMER', entityId: dup.json.id }, bt), 'B adds a task to A customer', [404]);
    refused(await get(`/crm/customers/${dup.json.id}/overview`, bt), 'B reads A customer overview', [404]);
  });

  await step('fleet: vehicles, routes, deliveries with proof of receipt, dispatch rules, fuel approval, costs, roles, isolation', async () => {
    const tk = a.accessToken, bt = b.accessToken;
    const mk = (path, body, t = tk) => call('POST', path, { token: t, body });
    const get = (path, t = tk) => call('GET', path, { token: t });
    const patch = (path, body, t = tk) => call('PATCH', path, { token: t, body });
    const st = { email: `fleetstaff${SUF}@ci.test`, pw: 'Fleet-Staff-Pass-12345!' };
    ok(await mk('/users', { email: st.email, firstName: 'Floor', lastName: 'Driver', initialPassword: st.pw, role: 'STAFF' }), 'create floor staff');
    let sl; for (let i = 0; i < 4; i++) { sl = await call('POST', '/auth/login', { body: { email: st.email, password: st.pw, tenantSlug: A.slug } }); if (sl.status !== 429) break; await sleep(21000); }
    ok(sl, 'floor staff signs in'); const ft = sl.json.accessToken;
    const branches = await call('GET', '/branches', { token: tk }); ok(branches, 'branches'); const branchId = branches.json[0].id;
    const hub = await mk('/inventory/warehouses', { name: 'Fleet hub' + SUF, type: 'WAREHOUSE', branchId }); ok(hub, 'hub');
    const o1 = await mk('/inventory/warehouses', { name: 'Fleet outlet 1' + SUF, type: 'OUTLET', branchId }); ok(o1, 'outlet 1');
    const o2 = await mk('/inventory/warehouses', { name: 'Fleet outlet 2' + SUF, type: 'OUTLET', branchId }); ok(o2, 'outlet 2');
    const emp = await mk('/payroll/employees', { branchId, employeeNumber: 'DRV' + SUF, firstName: 'Dan', lastName: 'Driver', countryCode: 'ZA', jobTitle: 'Driver', hireDate: '2024-01-01', salaryAmount: 100, salaryCurrencyCode: 'ZAR' }); ok(emp, 'a driver on the staff list');
    const emp2 = await mk('/payroll/employees', { branchId, employeeNumber: 'DRW' + SUF, firstName: 'Dee', lastName: 'Driver', countryCode: 'ZA', jobTitle: 'Driver', hireDate: '2024-01-01', salaryAmount: 100, salaryCurrencyCode: 'ZAR' }); ok(emp2, 'a second driver');
    const drivers = (await get('/fleet/drivers', ft)).json; assert.ok(drivers.some(x => x.id === emp.json.id)); assert.ok(!('salaryAmount' in drivers[0]), 'driver list carries no pay');

    // Vehicles
    refused(await mk('/fleet/vehicles', { name: 'Van', plate: 'XX 1' }, ft), 'floor staff adding a vehicle', [403]);
    const iso = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    const van = await mk('/fleet/vehicles', { name: 'Van ' + SUF, plate: 'fl ' + SUF.slice(-4), capacity: 300, licenceExpiresOn: iso(120), insuranceExpiresOn: iso(120) }); ok(van, 'vehicle'); const vid = van.json.id;
    refused(await mk('/fleet/vehicles', { name: 'Copy', plate: 'FL' + SUF.slice(-4) }), 'the same plate again', [409]);
    const old = await mk('/fleet/vehicles', { name: 'Old van ' + SUF, plate: 'OLD' + SUF.slice(-4), licenceExpiresOn: iso(-3) }); ok(old, 'a vehicle with an expired licence');
    const listed = (await get('/fleet/vehicles', ft)).json; assert.equal(listed.find(x => x.id === old.json.id).licence.key, 'overdue');
    assert.ok((await get('/fleet/attention')).json.papers.some(x => x.vehicleId === old.json.id && x.paper === 'licence' && x.state === 'overdue'));

    // Routes
    refused(await mk('/fleet/routes', { name: 'Bad', fromWarehouseId: hub.json.id, stops: [hub.json.id] }), 'a route that stops where it starts', [400]);
    const route = await mk('/fleet/routes', { name: 'City run' + SUF, fromWarehouseId: hub.json.id, stops: [o1.json.id, o2.json.id], vehicleId: vid, driverId: emp.json.id }); ok(route, 'route');
    ok(await patch(`/fleet/routes/${route.json.id}`, { stops: [o2.json.id, o1.json.id] }), 'reorder the stops');

    // Deliveries
    const del = await mk('/fleet/deliveries', { routeId: route.json.id }); ok(del, 'delivery from the route'); const did = del.json.id;
    assert.equal(del.json.stops.length, 2); assert.equal(del.json.status, 'PLANNED'); assert.equal(del.json.vehicleId, vid);
    refused(await mk(`/fleet/deliveries/${did}/stops/${del.json.stops[0].id}/decide`, { outcome: 'DELIVERED', receivedByName: 'Sam' }, ft), 'deciding a stop before it is out', [422]);
    refused(await mk(`/fleet/deliveries/${did}/dispatch`, {}, ft), 'floor staff sending a load out', [403]);
    const rd = await mk(`/fleet/deliveries/${did}/ready`, {}, ft); ok(rd, 'the warehouse marks it ready'); assert.equal(rd.json.status, 'READY');
    ok(await patch(`/fleet/deliveries/${did}`, { vehicleId: old.json.id }), 'assign the vehicle with the expired licence');
    refused(await mk(`/fleet/deliveries/${did}/dispatch`, {}), 'dispatch with an expired licence', [422]);
    ok(await patch(`/fleet/deliveries/${did}`, { vehicleId: vid }), 'assign a vehicle in date');
    const out = await mk(`/fleet/deliveries/${did}/dispatch`, {}); ok(out, 'dispatch'); assert.equal(out.json.status, 'OUT');
    refused(await patch(`/fleet/vehicles/${vid}`, { isActive: false }), 'retiring a vehicle that is out', [422]);
    const second = await mk('/fleet/deliveries', { fromWarehouseId: hub.json.id, stops: [{ warehouseId: o1.json.id }], vehicleId: vid, driverId: emp2.json.id }); ok(second, 'a second delivery on the same vehicle');
    refused(await mk(`/fleet/deliveries/${second.json.id}/dispatch`, {}), 'the same vehicle out twice', [409]);
    refused(await mk(`/fleet/deliveries/${did}/stops/${out.json.stops[0].id}/decide`, { outcome: 'DELIVERED' }, ft), 'a delivered stop with no receiver', [400]);
    refused(await mk(`/fleet/deliveries/${did}/stops/${out.json.stops[0].id}/decide`, { outcome: 'FAILED' }, ft), 'a failed stop with no reason', [400]);
    const half = await mk(`/fleet/deliveries/${did}/stops/${out.json.stops[0].id}/decide`, { outcome: 'DELIVERED', receivedByName: 'Sam' }, ft); ok(half, 'the driver records who received it'); assert.equal(half.json.status, 'OUT');
    refused(await mk(`/fleet/deliveries/${did}/stops/${out.json.stops[0].id}/decide`, { outcome: 'FAILED', failedReason: 'x' }, ft), 'deciding a stop twice', [409]);
    refused(await mk(`/fleet/deliveries/${did}/cancel`, { reason: 'x' }), 'cancelling after a stop was delivered', [422]);
    const fin = await mk(`/fleet/deliveries/${did}/stops/${out.json.stops[1].id}/decide`, { outcome: 'FAILED', failedReason: 'Shop closed' }, ft); ok(fin, 'the last stop fails'); assert.equal(fin.json.status, 'COMPLETED'); assert.equal(fin.json.stopSuccess.rate, 50);
    const can = await mk(`/fleet/deliveries/${second.json.id}/cancel`, { reason: 'Not needed' }); ok(can, 'cancel the second'); assert.equal(can.json.status, 'CANCELLED');

    // Fuel
    refused(await mk('/fleet/fuel-logs', { vehicleId: vid, litres: 0, cost: 10, odometer: 100 }, ft), 'fuel with no litres', [400]);
    const f1 = await mk('/fleet/fuel-logs', { vehicleId: vid, litres: 40, cost: 80, odometer: 10000, loggedOn: iso(-10) }, ft); ok(f1, 'first fill-up');
    const f2 = await mk('/fleet/fuel-logs', { vehicleId: vid, litres: 30, cost: 60, odometer: 10240, loggedOn: iso(-2) }, ft); ok(f2, 'second fill-up');
    refused(await mk('/fleet/fuel-logs', { vehicleId: vid, litres: 20, cost: 40, odometer: 9000, loggedOn: iso(-5) }, ft), 'an odometer that goes backwards', [400]);
    refused(await mk(`/fleet/fuel-logs/${f1.json.id}/approve`, {}, ft), 'floor staff approving fuel', [403]);
    ok(await mk(`/fleet/fuel-logs/${f1.json.id}/approve`, {}), 'approve the first');
    refused(await mk(`/fleet/fuel-logs/${f1.json.id}/approve`, {}), 'approving twice', [409]);
    refused(await mk(`/fleet/fuel-logs/${f2.json.id}/reject`, {}), 'rejecting without a reason', [400]);
    ok(await mk(`/fleet/fuel-logs/${f2.json.id}/approve`, {}), 'approve the second');
    assert.equal((await get('/fleet/attention')).json.fuelAwaitingApproval, 0);
    const costs = (await get(`/fleet/costs?from=${iso(-30)}&to=${iso(0)}`)).json; const row = costs.vehicles.find(x => x.vehicleId === vid);
    assert.equal(row.km, 240); assert.equal(row.kmPerLitre, 8); assert.equal(row.deliveries, 1); assert.equal(costs.fuelCost, 140);

    // Another company sees none of it
    assert.deepEqual((await get('/fleet/vehicles', bt)).json, [], 'company B has no vehicles');
    refused(await get(`/fleet/deliveries/${did}`, bt), 'B reads A delivery', [404]);
    refused(await mk(`/fleet/deliveries/${did}/cancel`, { reason: 'x' }, bt), 'B cancels A delivery', [404]);
    refused(await mk('/fleet/fuel-logs', { vehicleId: vid, litres: 5, cost: 5, odometer: 20000 }, bt), 'B logs fuel for A vehicle', [404]);
    refused(await patch(`/fleet/vehicles/${vid}`, { name: 'hijack' }, bt), 'B edits A vehicle', [404]);
    refused(await mk('/fleet/deliveries', { routeId: route.json.id }, bt), 'B makes a delivery on A route', [404]);
  });

  await step('maintenance: equipment, planned services, breakdowns, job rules, service clock, costs, roles, isolation', async () => {
    const tk = a.accessToken, bt = b.accessToken;
    const mk = (path, body, t = tk) => call('POST', path, { token: t, body });
    const get = (path, t = tk) => call('GET', path, { token: t });
    const patch = (path, body, t = tk) => call('PATCH', path, { token: t, body });
    const iso = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    const st = { email: `maintstaff${SUF}@ci.test`, pw: 'Maint-Staff-Pass-12345!' };
    ok(await mk('/users', { email: st.email, firstName: 'Floor', lastName: 'Baker', initialPassword: st.pw, role: 'STAFF' }), 'create floor staff');
    let sl; for (let i = 0; i < 4; i++) { sl = await call('POST', '/auth/login', { body: { email: st.email, password: st.pw, tenantSlug: A.slug } }); if (sl.status !== 429) break; await sleep(21000); }
    ok(sl, 'floor staff signs in'); const ft = sl.json.accessToken;
    const branches = await call('GET', '/branches', { token: tk }); ok(branches, 'branches'); const branchId = branches.json[0].id;
    const bakery = await mk('/inventory/warehouses', { name: 'Maint bakery' + SUF, type: 'WAREHOUSE', branchId }); ok(bakery, 'location');

    refused(await mk('/maintenance/equipment', { name: 'Oven', type: 'Oven', warehouseId: bakery.json.id, everyDays: 90 }, ft), 'floor staff adding equipment', [403]);
    refused(await mk('/maintenance/equipment', { name: 'Oven', type: 'Oven', warehouseId: 'nope', everyDays: 90 }), 'equipment at an unknown location', [400]);
    refused(await mk('/maintenance/equipment', { name: 'Oven', type: 'Oven', warehouseId: bakery.json.id, everyDays: 90, lastServiceOn: iso(30) }), 'a service date in the future', [400, 422]);
    refused(await mk('/maintenance/equipment', { name: 'Oven', type: 'Oven', warehouseId: bakery.json.id, everyDays: 0 }), 'a service interval of zero', [400]);
    const oven = await mk('/maintenance/equipment', { name: 'Deck oven ' + SUF, type: 'Oven', warehouseId: bakery.json.id, everyDays: 90, lastServiceOn: iso(-100) }); ok(oven, 'oven'); const oid = oven.json.id;
    assert.match(oven.json.code, /^EQP-\d{3,}$/);
    const mixer = await mk('/maintenance/equipment', { name: 'Mixer ' + SUF, type: 'Mixer', warehouseId: bakery.json.id, everyDays: 60, lastServiceOn: iso(-5) }); ok(mixer, 'mixer'); const mid = mixer.json.id;
    const row = (await get('/maintenance/equipment', ft)).json.find(x => x.id === oid); assert.equal(row.status, 'RUNNING'); assert.equal(row.service.key, 'overdue');
    assert.ok((await get('/maintenance/attention', ft)).json.overdue.some(x => x.id === oid));

    // Planned service: one at a time, planner is safe to repeat
    const plan = await mk('/maintenance/plan-due', {}); ok(plan, 'plan due services'); assert.ok(plan.json.jobs.some(j => j.equipmentId === oid)); assert.ok(!plan.json.jobs.some(j => j.equipmentId === mid));
    assert.equal((await mk('/maintenance/plan-due', {})).json.created, 0, 'planning twice makes no second job');
    refused(await mk('/maintenance/work-orders', { equipmentId: oid, kind: 'PLANNED', title: 'Again' }), 'a second planned service', [409, 422]);
    refused(await mk('/maintenance/plan-due', {}, ft), 'floor staff planning services', [403]);
    const planned = (await get(`/maintenance/work-orders?equipmentId=${oid}&kind=PLANNED`)).json[0]; assert.match(planned.no, /^MNT-\d{5,}$/);

    // Breakdown: anyone can report it, the machine goes down
    const bd = await mk('/maintenance/breakdowns', { equipmentId: mid, title: 'Bowl will not turn' }, ft); ok(bd, 'floor staff reports a breakdown'); assert.equal(bd.json.kind, 'BREAKDOWN');
    assert.equal((await get('/maintenance/equipment', ft)).json.find(x => x.id === mid).status, 'DOWN');
    refused(await mk(`/maintenance/work-orders/${bd.json.id}/start`, {}, ft), 'floor staff starting a job', [403]);
    refused(await mk(`/maintenance/work-orders/${bd.json.id}/complete`, { cost: 10 }), 'finishing a job that was not started', [409, 422]);
    ok(await mk(`/maintenance/work-orders/${bd.json.id}/start`, {}), 'start the repair'); assert.equal((await get('/maintenance/equipment')).json.find(x => x.id === mid).status, 'SERVICING');
    refused(await mk(`/maintenance/work-orders/${bd.json.id}/start`, {}), 'starting twice', [409, 422]);
    refused(await mk(`/maintenance/work-orders/${bd.json.id}/complete`, { cost: -5 }), 'a negative cost', [400]);
    const fixed = await mk(`/maintenance/work-orders/${bd.json.id}/complete`, { cost: 40.5, notes: 'New belt' }); ok(fixed, 'finish the repair'); assert.equal(fixed.json.status, 'DONE');
    assert.equal((await get('/maintenance/equipment')).json.find(x => x.id === mid).status, 'RUNNING');
    assert.equal((await get('/maintenance/equipment')).json.find(x => x.id === mid).lastServiceOn.slice(0, 10), iso(-5), 'a repair does not reset the service clock');
    refused(await mk(`/maintenance/work-orders/${bd.json.id}/cancel`, { reason: 'x' }), 'cancelling a finished job', [409, 422]);

    // Finishing the planned service resets the clock
    ok(await mk(`/maintenance/work-orders/${planned.id}/start`, {}), 'start the service');
    ok(await mk(`/maintenance/work-orders/${planned.id}/complete`, { cost: 100 }), 'finish the service');
    const after = (await get('/maintenance/equipment')).json.find(x => x.id === oid); assert.equal(after.service.key, 'ok'); assert.equal(after.lastServiceOn.slice(0, 10), iso(0));
    const c2 = await mk('/maintenance/breakdowns', { equipmentId: oid, title: 'Door seal' }); ok(c2, 'another breakdown');
    ok(await mk(`/maintenance/work-orders/${c2.json.id}/cancel`, { reason: 'Fixed itself' }), 'cancel it');
    refused(await mk(`/maintenance/work-orders/${c2.json.id}/cancel`, { reason: 'again' }), 'cancelling twice', [409, 422]);

    // Costs
    refused(await get('/maintenance/costs', ft), 'floor staff reading costs', [403]);
    const costs = (await get(`/maintenance/costs?from=${iso(-30)}&to=${iso(0)}`)).json;
    assert.equal(costs.jobs, 2); assert.equal(costs.planned, 1); assert.equal(costs.breakdowns, 1); assert.equal(costs.cost, 140.5);

    // Retiring
    const open = await mk('/maintenance/breakdowns', { equipmentId: oid, title: 'Thermostat' }); ok(open, 'open job');
    refused(await patch(`/maintenance/equipment/${oid}`, { isActive: false }), 'retiring equipment with a live job', [409, 422]);
    ok(await mk(`/maintenance/work-orders/${open.json.id}/cancel`, { reason: 'Not needed' }), 'cancel');
    ok(await patch(`/maintenance/equipment/${oid}`, { isActive: false }), 'retire the oven');
    refused(await mk('/maintenance/breakdowns', { equipmentId: oid, title: 'x' }), 'a job on retired equipment', [400]);

    // Another company sees none of it
    assert.deepEqual((await get('/maintenance/equipment', bt)).json, [], 'company B has no equipment');
    refused(await get(`/maintenance/equipment/${mid}`, bt), 'B reads A equipment', [404]);
    refused(await mk('/maintenance/breakdowns', { equipmentId: mid, title: 'x' }, bt), 'B reports A machine', [404]);
    refused(await mk(`/maintenance/work-orders/${planned.id}/cancel`, { reason: 'x' }, bt), 'B cancels A job', [404]);
    refused(await patch(`/maintenance/equipment/${mid}`, { name: 'hijack' }, bt), 'B edits A equipment', [404]);
  });

  await step('shifts: roster, no double booking, attendance, timesheets approved by a second person, locks, roles, isolation', async () => {
    const tk = a.accessToken, bt = b.accessToken;
    const mk = (path, body, t = tk) => call('POST', path, { token: t, body });
    const get = (path, t = tk) => call('GET', path, { token: t });
    const patch = (path, body, t = tk) => call('PATCH', path, { token: t, body });
    const del = (path, t = tk) => call('DELETE', path, { token: t });
    const iso = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    const st = { email: `shiftstaff${SUF}@ci.test`, pw: 'Shift-Staff-Pass-12345!' };
    ok(await mk('/users', { email: st.email, firstName: 'Floor', lastName: 'Baker', initialPassword: st.pw, role: 'STAFF' }), 'create floor staff');
    const mgr = { email: `shiftmgr${SUF}@ci.test`, pw: 'Shift-Mgr-Pass-12345!' };
    ok(await mk('/users', { email: mgr.email, firstName: 'Second', lastName: 'Manager', initialPassword: mgr.pw, role: 'MANAGER' }), 'create a second manager');
    let sl; for (let i = 0; i < 4; i++) { sl = await call('POST', '/auth/login', { body: { email: st.email, password: st.pw, tenantSlug: A.slug } }); if (sl.status !== 429) break; await sleep(21000); }
    ok(sl, 'floor staff signs in'); const ft = sl.json.accessToken;
    let ml; for (let i = 0; i < 4; i++) { ml = await call('POST', '/auth/login', { body: { email: mgr.email, password: mgr.pw, tenantSlug: A.slug } }); if (ml.status !== 429) break; await sleep(21000); }
    ok(ml, 'second manager signs in'); const mt = ml.json.accessToken;
    const branches = await call('GET', '/branches', { token: tk }); ok(branches, 'branches'); const branchId = branches.json[0].id;
    const bakery = await mk('/inventory/warehouses', { name: 'Shift bakery' + SUF, type: 'WAREHOUSE', branchId }); ok(bakery, 'location'); const wid = bakery.json.id;
    const person = async (n, hired = '2024-01-01') => { const r = await mk('/payroll/employees', { branchId, employeeNumber: n + SUF, firstName: n, lastName: 'Baker', countryCode: 'ZA', jobTitle: 'Baker', hireDate: hired, salaryAmount: 100, salaryCurrencyCode: 'ZAR' }); ok(r, 'employee ' + n); return r.json.id; };
    const p1 = await person('SHA'), p2 = await person('SHB'), p3 = await person('SHC', iso(-2));

    refused(await mk('/shifts/roster', { employeeId: p1, warehouseId: wid, shiftDate: iso(-6), startMinute: 360, durationMinutes: 480, label: 'Morning' }, ft), 'floor staff rostering', [403]);
    refused(await get('/shifts/roster', ft), 'floor staff reading the roster', [403]);
    refused(await mk('/shifts/roster', { employeeId: p1, warehouseId: 'nope', shiftDate: iso(-6), startMinute: 360, durationMinutes: 480, label: 'Morning' }), 'a shift at an unknown location', [400]);
    refused(await mk('/shifts/roster', { employeeId: 'nobody', warehouseId: wid, shiftDate: iso(-6), startMinute: 360, durationMinutes: 480, label: 'Morning' }), 'a shift for an unknown person', [404]);
    refused(await mk('/shifts/roster', { employeeId: p3, warehouseId: wid, shiftDate: iso(-6), startMinute: 360, durationMinutes: 480, label: 'Morning' }), 'a shift before the hire date', [422]);
    refused(await mk('/shifts/roster', { employeeId: p1, warehouseId: wid, shiftDate: iso(-6), startMinute: 1500, durationMinutes: 480, label: 'Morning' }), 'a start after the day ends', [400]);
    refused(await mk('/shifts/roster', { employeeId: p1, warehouseId: wid, shiftDate: iso(-6), startMinute: 360, durationMinutes: 10, label: 'Morning' }), 'a ten minute shift', [400]);
    const staff = (await get('/shifts/staff')).json; assert.ok(staff.some(x => x.id === p1)); assert.ok(!('salaryAmount' in staff[0]), 'the staff list carries no pay');

    // Roster, and nobody on two shifts at once
    const s1 = await mk('/shifts/roster', { employeeId: p1, warehouseId: wid, shiftDate: iso(-6), startMinute: 360, durationMinutes: 480, label: ' Morning ' }); ok(s1, 'a shift'); assert.equal(s1.json.label, 'Morning');
    refused(await mk('/shifts/roster', { employeeId: p1, warehouseId: wid, shiftDate: iso(-6), startMinute: 600, durationMinutes: 240, label: 'Clash' }), 'the same person at the same time', [409]);
    const s2 = await mk('/shifts/roster', { employeeId: p1, warehouseId: wid, shiftDate: iso(-6), startMinute: 840, durationMinutes: 120, label: 'Evening' }); ok(s2, 'a shift straight after');
    const night = await mk('/shifts/roster', { employeeId: p2, warehouseId: wid, shiftDate: iso(-6), startMinute: 1320, durationMinutes: 480, label: 'Night' }); ok(night, 'a night shift');
    refused(await mk('/shifts/roster', { employeeId: p2, warehouseId: wid, shiftDate: iso(-5), startMinute: 300, durationMinutes: 120, label: 'Early' }), 'a shift that overlaps the night shift', [409]);
    const bulk = await mk('/shifts/roster/bulk', { employeeIds: [p1, p2, p3], dates: [iso(-5), iso(-4), iso(-5)], warehouseId: wid, startMinute: 480, durationMinutes: 240, label: 'Day' }); ok(bulk, 'bulk roster');
    assert.equal(bulk.json.created, 4, 'p1 and p2 on two days each, p2 after the night shift has ended'); assert.ok(bulk.json.skipped.some(x => x.employeeId === p3), 'the new hire is skipped');
    const week = (await get(`/shifts/roster?from=${iso(-7)}&to=${iso(-3)}`)).json; assert.ok(week.length >= 6); assert.ok(week.every(x => x.employeeName));
    assert.equal((await get(`/shifts/roster?from=${iso(-7)}&to=${iso(-3)}&employeeId=${p2}`)).json.every(x => x.employeeId === p2), true);
    refused(await get(`/shifts/roster?from=${iso(-200)}&to=${iso(0)}`), 'a roster of 200 days', [400]);
    ok(await patch(`/shifts/roster/${s2.json.id}`, { startMinute: 900 }), 'move a shift');
    refused(await patch(`/shifts/roster/${s2.json.id}`, { startMinute: 700, durationMinutes: 300 }), 'move it onto another shift', [409]);
    refused(await patch(`/shifts/roster/${s2.json.id}`, {}), 'a change of nothing', [400]);

    // Attendance
    refused(await mk(`/shifts/roster/${s1.json.id}/attendance`, { status: 'PRESENT' }, ft), 'floor staff marking attendance', [403]);
    refused(await mk(`/shifts/roster/${s1.json.id}/attendance`, { status: 'LATE' }), 'late with no minutes', [400]);
    refused(await mk(`/shifts/roster/${s1.json.id}/attendance`, { status: 'ABSENT', overtimeMinutes: 30 }), 'overtime on an absence', [400]);
    const far = await mk('/shifts/roster', { employeeId: p1, warehouseId: wid, shiftDate: iso(20), startMinute: 360, durationMinutes: 480, label: 'Later' }); ok(far, 'a later shift');
    refused(await mk(`/shifts/roster/${far.json.id}/attendance`, { status: 'PRESENT' }), 'marking a day that has not come', [422]);
    ok(await del(`/shifts/roster/${far.json.id}`), 'remove a scheduled shift');
    refused(await del(`/shifts/roster/${far.json.id}`), 'removing it twice', [404]);
    const att = await mk(`/shifts/roster/${s1.json.id}/attendance`, { status: 'LATE', lateMinutes: 30, overtimeMinutes: 60 }); ok(att, 'mark late'); assert.equal(att.json.attendance, 'LATE');
    ok(await mk(`/shifts/roster/${s2.json.id}/attendance`, { status: 'PRESENT' }), 'mark present');
    refused(await patch(`/shifts/roster/${s1.json.id}`, { startMinute: 300 }), 'moving a shift that is marked', [422]);
    refused(await del(`/shifts/roster/${s1.json.id}`), 'removing a shift that is marked', [422]);
    assert.ok((await get('/shifts/attention')).json.unmarked.some(x => x.employeeId === p2));
    ok(await get('/shifts/attention', mt), 'a manager reads the attention list');

    // Timesheets
    const span = { employeeId: p1, periodStart: iso(-7), periodEnd: iso(-1) };
    refused(await mk('/shifts/timesheets', { ...span, periodEnd: iso(5) }), 'a period that has not ended', [422]);
    refused(await mk('/shifts/timesheets', { ...span, periodStart: iso(-3), periodEnd: iso(-5) }), 'a period that ends before it starts', [400]);
    refused(await mk('/shifts/timesheets', span, ft), 'floor staff submitting', [403]);
    refused(await mk('/shifts/timesheets', span), 'a timesheet with an unmarked shift', [422]);
    for (const x of (await get(`/shifts/roster?from=${iso(-7)}&to=${iso(-1)}&employeeId=${p1}`)).json.filter(x => x.attendance === 'SCHEDULED')) ok(await mk(`/shifts/roster/${x.id}/attendance`, { status: 'PRESENT' }), 'mark the rest');
    const ts = await mk('/shifts/timesheets', span); ok(ts, 'submit the timesheet'); assert.equal(ts.json.status, 'SUBMITTED');
    assert.equal(ts.json.shiftCount, 4); assert.equal(ts.json.lateCount, 1); assert.equal(ts.json.overtimeMinutes, 60); assert.equal(ts.json.workedMinutes, (480 - 30 + 60) + 120 + 240 + 240);
    refused(await mk('/shifts/timesheets', span), 'a second timesheet for the same days', [409]);
    refused(await mk(`/shifts/timesheets/${ts.json.id}/approve`, {}), 'approving your own timesheet', [403]);
    refused(await mk(`/shifts/timesheets/${ts.json.id}/approve`, {}, ft), 'floor staff approving', [403]);
    refused(await mk(`/shifts/roster/${s1.json.id}/attendance`, { status: 'ABSENT' }), 'changing a shift on a submitted timesheet', [422]);
    refused(await mk('/shifts/roster', { employeeId: p1, warehouseId: wid, shiftDate: iso(-3), startMinute: 1000, durationMinutes: 60, label: 'Extra' }), 'adding a shift to a submitted timesheet', [422]);
    refused(await mk(`/shifts/timesheets/${ts.json.id}/reject`, { reason: '' }, mt), 'rejecting with no reason', [400]);
    const rej = await mk(`/shifts/timesheets/${ts.json.id}/reject`, { reason: 'Hours look wrong' }, mt); ok(rej, 'a second manager rejects it'); assert.equal(rej.json.status, 'REJECTED');
    ok(await mk(`/shifts/roster/${s1.json.id}/attendance`, { status: 'PRESENT' }), 'correct the shift after rejection');
    const again = await mk('/shifts/timesheets', span); ok(again, 'submit again'); assert.equal(again.json.lateCount, 0);
    const apr = await mk(`/shifts/timesheets/${again.json.id}/approve`, {}, mt); ok(apr, 'a second manager approves'); assert.equal(apr.json.status, 'APPROVED'); assert.notEqual(apr.json.decidedBy, apr.json.submittedBy);
    refused(await mk(`/shifts/timesheets/${again.json.id}/approve`, {}, mt), 'approving twice', [422]);
    refused(await mk(`/shifts/timesheets/${again.json.id}/reject`, { reason: 'x' }, mt), 'rejecting after approval', [422]);
    refused(await mk(`/shifts/roster/${s1.json.id}/attendance`, { status: 'ABSENT' }), 'changing a shift on an approved timesheet', [422]);
    const one = (await get(`/shifts/timesheets/${again.json.id}`)).json; assert.equal(one.shifts.length, 4); assert.ok(one.employeeName);
    assert.ok((await get(`/shifts/timesheets?status=APPROVED&employeeId=${p1}`)).json.some(x => x.id === again.json.id));

    // Reports
    const rep = (await get(`/shifts/attendance?from=${iso(-7)}&to=${iso(-1)}`)).json; const row = rep.people.find(x => x.employeeId === p1);
    assert.equal(row.shifts, 4); assert.equal(row.daysWorked, 4); assert.equal(row.rate, 100);
    refused(await get('/shifts/attendance', ft), 'floor staff reading attendance', [403]);

    // Another company sees none of it
    assert.deepEqual((await get('/shifts/roster', bt)).json, [], 'company B has no roster');
    refused(await get(`/shifts/timesheets/${again.json.id}`, bt), 'B reads A timesheet', [404]);
    refused(await mk(`/shifts/roster/${s1.json.id}/attendance`, { status: 'ABSENT' }, bt), 'B marks A shift', [404]);
    refused(await del(`/shifts/roster/${s2.json.id}`, bt), 'B removes A shift', [404]);
    refused(await mk('/shifts/roster', { employeeId: p1, warehouseId: wid, shiftDate: iso(-2), startMinute: 360, durationMinutes: 60, label: 'x' }, bt), 'B rosters A person', [400, 404]);
    refused(await mk(`/shifts/timesheets/${again.json.id}/reject`, { reason: 'x' }, bt), 'B rejects A timesheet', [404]);
  });

  await step('legacy import: master data from the old company file goes in through the real API, twice, without duplicates', async () => {
    const { createRequire } = await import('node:module'); const req = createRequire(import.meta.url);
    const { plan } = req('../../scripts/legacy-import/plan.cjs'); const { run } = req('../../scripts/legacy-import/run.cjs');
    const code = (p, n) => (p + SUF + n).slice(0, 20);
    const old = {
      locations: [{ id: 'l1', code: code('IB', 1), name: 'Import bakery' + SUF, type: 'Bakery', active: true }, { id: 'l2', code: code('IW', 2), name: 'Import warehouse' + SUF, type: 'Warehouse', central: false, active: true }, { id: 'l3', code: code('IQ', 3), name: 'Import QC' + SUF, type: 'Quality Control Warehouse', active: false }],
      materials: [{ id: 'm1', code: code('IM', 1), name: 'Import flour' + SUF, unit: 'kg', cost: 6, shelfLifeDays: 180, minLevel: 10, reorderQty: 50 }, { id: 'm2', code: code('IM', 2), name: 'Import salt' + SUF, unit: 'kg', cost: 1, active: false }],
      products: [{ id: 'p1', code: code('IP', 1), name: 'Import cake' + SUF, category: 'Cakes', cost: 10, price: 25, minLevel: 5, variants: [{ label: '8 inch', price: 20, cost: 8 }, { label: '6 inch', price: 15, cost: 6 }] }],
      suppliers: [{ id: 's1', name: 'Import supplier' + SUF, contact: '+27 82 555 0100', terms: 14 }],
      customers: [{ id: 'c1', name: 'Import customer' + SUF, phone: '+27 82 555 0200', email: 'import@example.com', city: 'Cape Town' }],
      recipes: [{ id: 'r1', productId: 'p1', batchQty: 10, other: 2, lines: [{ materialId: 'm1', qty: 3 }] }],
      stock: { 'l1|m|m1|': 25, 'l1|p|p1|8 inch': 4 },
      lots: [{ id: 'lt1', materialId: 'm1', locId: 'l1', qtyLeft: 25, expiryAt: Date.now() + 100 * 86400000, supplierLot: 'IMP-B1' }],
      accounts: [{ code: '1010', name: 'Bank account', type: 'Asset' }, { code: '3000', name: 'Owner’s equity', type: 'Equity' }, { code: '1200', name: 'Inventory, raw materials', type: 'Asset' }, { code: '2000', name: 'Accounts payable', type: 'Liability' }, { code: '1500', name: 'Fixed assets, at cost', type: 'Asset' }],
      journals: [{ id: 'j1', kind: 'opening', memo: 'Opening balances', lines: [{ acct: '1010', dr: 1000, cr: 0 }, { acct: '1500', dr: 500, cr: 0 }, { acct: '1200', dr: 300, cr: 0 }, { acct: '2000', dr: 0, cr: 200 }, { acct: '3000', dr: 0, cr: 1600 }] }],
      bills: [{ id: 'b1', no: 'IMP-BILL-' + SUF, supplierId: 's1', amount: 200, issuedAt: Date.now() - 5 * 86400000, dueAt: Date.now() + 9 * 86400000, status: 'unpaid' }],
      staff: [{ id: 'f1', code: code('IE', 1), name: 'Imported Baker', position: 'Baker', payType: 'monthly', rate: 1000, started: '2024-02-01' }, { id: 'f2', code: code('IE', 2), name: 'Hourly Helper', payType: 'hourly', rate: 10, started: '2024-03-01' }],
    };
    const planned = plan(old, { country: 'ZA', currency: 'ZAR', hourlyHours: 160 });
    assert.equal(planned.skipped.length, 0, JSON.stringify(planned.skipped));
    const first = await run(planned, { api: BASE, token: a.accessToken });
    assert.equal(first.report.failed.length, 0, JSON.stringify(first.report.failed)); assert.equal(first.report.created, 15);
    const again = await run(planned, { api: BASE, token: a.accessToken, state: first.state });
    assert.equal(again.report.created, 0); assert.equal(again.report.alreadyDone, 15);
    const lost = await run(planned, { api: BASE, token: a.accessToken });
    assert.equal(lost.report.failed.length, 0, JSON.stringify(lost.report.failed)); assert.equal(lost.report.created, 0, 'with the state file lost, everything is matched, not created again'); assert.equal(lost.report.matched, 14, 'the journal is found by its reference, not made again'); assert.equal(lost.report.alreadyDone, 1);
    const items = (await call('GET', '/products?includeInactive=true&take=1000', { token: a.accessToken })).json; const list = Array.isArray(items) ? items : items.items;
    const cake = list.find(x => x.sku === code('IP', 1)); assert.ok(cake, 'the product arrived'); assert.equal(Number(cake.unitPrice), 25);
    const flour = list.find(x => x.sku === code('IM', 1)); assert.equal(flour.tracksLots, true); assert.equal(list.find(x => x.sku === code('IM', 2)).isActive, false, 'an inactive item stays inactive');
    const emps = (await call('GET', '/payroll/employees', { token: a.accessToken })).json; assert.equal(Number((Array.isArray(emps) ? emps : emps.items).find(x => x.employeeNumber === code('IE', 2)).salaryAmount), 1600);
    const whs = (await call('GET', '/inventory/warehouses?includeInactive=true', { token: a.accessToken })).json; assert.equal((Array.isArray(whs) ? whs : whs.items).find(x => x.code === code('IQ', 3)).isActive, false);
    const recipes = (await call('GET', '/recipes?includeInactive=true', { token: a.accessToken })).json; const rl = Array.isArray(recipes) ? recipes : recipes.items;
    assert.equal(rl.filter(x => x.productId === cake.id).length, 1, 'one recipe, not two'); assert.equal(Number(rl.find(x => x.productId === cake.id).batchQty), 10);
    const stock = (await call('GET', '/inventory/stock', { token: a.accessToken })).json; const sl = Array.isArray(stock) ? stock : stock.items;
    const flourStock = sl.filter(x => x.product && x.product.sku === code('IM', 1)); assert.equal(flourStock.length, 1); assert.equal(Number(flourStock[0].quantity), 25, 'opening stock was entered once, not three times');
    const cakeStock = sl.filter(x => x.product && x.product.sku === code('IP', 1)); assert.equal(cakeStock.length, 1); assert.equal(cakeStock[0].variant.label, '8 inch'); assert.equal(Number(cakeStock[0].quantity), 4);
    const bills = (await call('GET', '/procurement/supplier-bills', { token: a.accessToken })).json; const bl = (Array.isArray(bills) ? bills : bills.items).filter(x => x.invoiceNumber === 'IMP-BILL-' + SUF);
    assert.equal(bl.length, 1, 'the open bill came in once'); assert.equal(Number(bl[0].subtotal), 200); assert.notEqual(bl[0].status, 'APPROVED', 'a second person still has to approve it');
    const js = (await call('GET', '/accounting/journals', { token: a.accessToken })).json; const opening = (Array.isArray(js) ? js : js.items).filter(x => x.reference === 'Opening balances (legacy import)');
    assert.equal(opening.length, 1, 'one opening journal'); assert.equal(opening[0].status, 'POSTED');
    const dr = opening[0].lines.reduce((t, l) => t + Number(l.debit), 0), cr = opening[0].lines.reduce((t, l) => t + Number(l.credit), 0); assert.ok(Math.abs(dr - cr) < 1e-4, 'the journal balances');
    const stockValue = Object.values(planned.opening.stockValues).reduce((t, v) => t + v, 0); assert.ok(dr >= 1500 + stockValue - 1e-4, 'bank, fixed assets and stock value are in it');
    // the importer needs a manager's rights: a floor-staff token is refused by the API itself, nothing is created
    const nobody = await run(plan({ locations: [{ id: 'z', code: code('IZ', 9), name: 'Refused' + SUF, type: 'Bakery' }] }, {}), { api: BASE, token: b.accessToken.slice(0, -3) + 'xxx' }).catch(e => e);
    assert.ok(nobody instanceof Error || nobody.report.failed.length > 0, 'a bad token imports nothing');
  });

  // Sign-in is limited to 5 a minute per address and the sales step signed a cashier in: let the window reset before the sign-in checks below.
  await sleep(61_000);

  // ----- operator console -----
  let p, idA, idB;
  const pc = (method, path, body) => call(method, '/platform' + path, { token: p, body });
  await step('operator signs in with password and authenticator code', async () => {
    const r = await call('POST', '/platform/auth/login', { body: { email: process.env.PLATFORM_EMAIL, password: process.env.PLATFORM_PASSWORD, totp: totp(process.env.PLATFORM_TOTP_SECRET) } });
    ok(r, 'platform login'); p = r.json.accessToken; assert.ok(p);
    refused(await call('GET', '/platform/tenants', { token: a.accessToken }), 'company token on operator route');
  });
  await step('operator lists companies and people (no password hashes)', async () => {
    const l = await pc('GET', '/tenants'); ok(l, 'list tenants');
    const items = Array.isArray(l.json) ? l.json : l.json.items ?? l.json.data ?? l.json.tenants;
    idA = items.find(t => t.slug === A.slug).id; idB = items.find(t => t.slug === B.slug).id;
    const u = await pc('GET', `/tenants/${idA}/users`); ok(u, 'users');
    assert.equal(u.json[0].email, A.email); assert.doesNotMatch(u.text, /passwordHash|\$2[aby]\$/);
  });
  await step('sign everyone out: access and refresh tokens stop working, signing in again works', async () => {
    ok(await pc('POST', `/tenants/${idA}/sign-out`, { reason: 'ci test' }), 'sign out');
    refused(await call('GET', '/auth/me', { token: a.accessToken }), 'old access token', [401]);
    refused(await call('POST', '/auth/refresh', { body: { refreshToken: a.refreshToken } }), 'old refresh token', [401, 403]);
    await sleep(1500);
    const again = await login(A); ok(again, 'login after sign-out'); a = again.json;
    ok(await call('GET', '/auth/me', { token: a.accessToken }), 'me after sign-in');
  });
  await step('lock a person: blocked at once; unlock: allowed again', async () => {
    const users = (await pc('GET', `/tenants/${idA}/users`)).json; const uid = users[0].userId;
    ok(await pc('POST', `/tenants/${idA}/users/${uid}/lock`, { reason: 'ci test' }), 'lock');
    refused(await call('GET', '/auth/me', { token: a.accessToken }), 'locked person token', [401]);
    refused(await login(A), 'locked person login', [401, 403]);
    ok(await pc('POST', `/tenants/${idA}/users/${uid}/unlock`, { reason: 'ci test' }), 'unlock');
    await sleep(1500);
    const again = await login(A); ok(again, 'login after unlock'); a = again.json;
  });
  // Sign-in is limited to 5 a minute per address; wait so the next sign-in checks are not answered with 429.
  await sleep(61_000);
  await step('delete a company: sign-in stops, it leaves the list; restore brings it back suspended', async () => {
    const bad = await pc('POST', `/tenants/${idB}/delete`, { reason: 'ci test', confirmSlug: 'wrong' }); assert.ok(bad.status >= 400, 'wrong confirmation must fail');
    ok(await pc('POST', `/tenants/${idB}/delete`, { reason: 'ci test', confirmSlug: B.slug }), 'delete');
    refused(await call('GET', '/customers', { token: b.accessToken }), 'deleted company token', [401]);
    refused(await login(B), 'deleted company login', [401, 403]);
    const list = (r) => (Array.isArray(r.json) ? r.json : r.json.items ?? r.json.data ?? r.json.tenants).map(t => t.slug);
    assert.ok(!list(await pc('GET', '/tenants')).includes(B.slug), 'hidden from default list');
    assert.ok(list(await pc('GET', '/tenants?deleted=only')).includes(B.slug), 'shown under Deleted');
    const r = await pc('POST', `/tenants/${idB}/restore`); ok(r, 'restore'); assert.equal(r.json.status, 'SUSPENDED');
    refused(await login(B), 'restored company is still suspended', [401, 403]);
  });
  await step('the audit trail recorded the operator actions', async () => {
    const r = await pc('GET', '/audit'); ok(r, 'audit');
    for (const action of ['TENANT_SESSIONS_REVOKED', 'USER_LOCKED', 'USER_UNLOCKED', 'TENANT_DELETED', 'TENANT_RESTORED']) assert.match(r.text, new RegExp(action), action);
  });
  console.log(`\n${passed} end-to-end checks passed`);
} catch { console.error(`\nstopped after ${passed} passed check(s)`); process.exit(1); }

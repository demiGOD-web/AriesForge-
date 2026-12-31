'use strict';
/*
 * Legacy import, step 1: turns the old web app's JSON company document into a list of backend calls.
 * Pure: no network, no files. The runner (run.cjs) sends the calls. What cannot be brought over is listed, with the reason,
 * never dropped silently. Past history (old sales, journals, stock movements) is not replayed: it stays in the old file as an archive.
 *
 * Stage 3 adds open supplier bills and the opening journal (see the end of plan()).
 * Stage 1 covers master data: locations, materials, products (with sizes), suppliers, customers and staff.
 */
const LOCATION_TYPES = { Bakery: 'BAKERY', Outlet: 'OUTLET', Warehouse: 'WAREHOUSE', 'Quality Control Warehouse': 'QC_WAREHOUSE' };
const today = () => new Date().toISOString().slice(0, 10);
const str = (v) => (v === undefined || v === null ? '' : String(v)).trim();
const num = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : undefined; };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function plan(db, opts = {}) {
  const steps = [], skipped = [], warnings = [];
  const skip = (domain, row, reason) => skipped.push({ domain, legacyId: str(row && row.id), name: str(row && (row.name || row.code)), reason });
  const warn = (domain, row, message) => warnings.push({ domain, legacyId: str(row && row.id), name: str(row && (row.name || row.code)), message });
  const list = (k) => (Array.isArray(db && db[k]) ? db[k] : []);
  const seen = (domain) => { const s = new Set(); return (key) => { const k = key.toLowerCase(); if (s.has(k)) return true; s.add(k); return false; }; };

  // Locations
  const dupLoc = seen(); let central = false; const planned = { locations: new Set(), items: new Map(), suppliers: new Set() };
  for (const l of list('locations')) {
    const code = str(l.code), name = str(l.name);
    if (!name) { skip('locations', l, 'No name'); continue; }
    if (code && dupLoc(code)) { skip('locations', l, 'Another location already uses the code ' + code); continue; }
    const body = { name, type: LOCATION_TYPES[l.type] || 'OTHER' };
    if (code) body.code = code.slice(0, 24);
    if (!LOCATION_TYPES[l.type]) warn('locations', l, `Type "${str(l.type)}" is not a known type; imported as OTHER`);
    if (l.central && body.type === 'WAREHOUSE' && !central) { body.isCentral = true; central = true; }
    planned.locations.add(str(l.id));
    steps.push({ domain: 'locations', legacyId: str(l.id), label: name, create: { path: '/api/inventory/warehouses', body }, match: { field: 'code', value: code || name },
      after: l.active === false ? { method: 'PATCH', path: '/api/inventory/warehouses/:id', body: { isActive: false } } : undefined });
  }

  // Items: materials first (recipes use them), then products
  const dupItem = seen();
  for (const m of list('materials')) {
    const code = str(m.code), name = str(m.name);
    if (!name) { skip('materials', m, 'No name'); continue; }
    if (code && dupItem(code)) { skip('materials', m, 'Another item already uses the code ' + code); continue; }
    const body = { name, kind: 'MATERIAL', unit: str(m.unit) || 'pcs' };
    if (code) body.sku = code;
    const cost = num(m.cost); if (cost !== undefined) body.costPrice = cost;
    if (num(m.minLevel) !== undefined) body.minLevel = num(m.minLevel);
    if (num(m.reorderQty) !== undefined) body.reorderQty = num(m.reorderQty);
    if (Number(m.shelfLifeDays) > 0) { body.shelfLifeDays = Math.min(3650, Math.round(Number(m.shelfLifeDays))); body.tracksLots = true; }
    planned.items.set(str(m.id), { kind: 'MATERIAL', cost: cost, lots: Number(m.shelfLifeDays) > 0, name, inactive: m.active === false });
    steps.push({ domain: 'items', legacyId: str(m.id), label: name, create: { path: '/api/products', body }, match: { field: 'sku', value: code },
      after: m.active === false ? { method: 'PATCH', path: '/api/products/:id', body: { isActive: false } } : undefined });
  }
  for (const p of list('products')) {
    const code = str(p.code), name = str(p.name);
    if (!name) { skip('products', p, 'No name'); continue; }
    if (code && dupItem(code)) { skip('products', p, 'Another item already uses the code ' + code); continue; }
    const body = { name, kind: 'PRODUCT', unit: str(p.unit) || 'pcs' };
    if (code) body.sku = code;
    if (str(p.category)) body.category = str(p.category).slice(0, 60);
    if (num(p.price) !== undefined) body.unitPrice = num(p.price);
    if (num(p.cost) !== undefined) body.costPrice = num(p.cost);
    if (num(p.minLevel) !== undefined) body.minLevel = num(p.minLevel);
    if (Number(p.shelfLifeDays) > 0) body.shelfLifeDays = Math.min(3650, Math.round(Number(p.shelfLifeDays)));
    const labels = new Set(), variants = [];
    (Array.isArray(p.variants) ? p.variants : []).forEach((v, i) => {
      const label = str(v && v.label).slice(0, 40);
      if (!label || labels.has(label.toLowerCase())) { warn('products', p, `A size with no name or a repeated name was left out (${label || 'blank'})`); return; }
      labels.add(label.toLowerCase());
      const one = { label, sortOrder: i }; if (num(v.price) !== undefined) one.price = num(v.price); if (num(v.cost) !== undefined) one.cost = num(v.cost);
      variants.push(one);
    });
    if (variants.length) body.variants = variants;
    planned.items.set(str(p.id), { kind: 'PRODUCT', cost: num(p.cost), lots: false, name, variants: new Set(variants.map((v) => v.label.toLowerCase())), variantCost: new Map(variants.filter((v) => v.cost !== undefined).map((v) => [v.label.toLowerCase(), v.cost])) });
    steps.push({ domain: 'items', legacyId: str(p.id), label: name, create: { path: '/api/products', body }, match: { field: 'sku', value: code },
      after: p.active === false ? { method: 'PATCH', path: '/api/products/:id', body: { isActive: false } } : undefined });
  }

  // Suppliers: the server issues the supplier code, so a supplier is matched by name
  const dupSup = seen();
  for (const s of list('suppliers')) {
    const name = str(s.name);
    if (!name) { skip('suppliers', s, 'No name'); continue; }
    if (dupSup(name)) { skip('suppliers', s, 'Another supplier already has this name'); continue; }
    planned.suppliers.add(str(s.id));
    const body = { name: name.slice(0, 180) };
    if (str(s.contact)) body.phone = str(s.contact);
    if (str(s.email) && EMAIL.test(str(s.email))) body.email = str(s.email);
    if (Number.isFinite(Number(s.terms)) && Number(s.terms) >= 0 && Number(s.terms) <= 365) body.paymentTermsDays = Math.round(Number(s.terms));
    steps.push({ domain: 'suppliers', legacyId: str(s.id), label: name, create: { path: '/api/procurement/suppliers', body }, match: { field: 'name', value: name },
      after: s.active === false ? { method: 'PATCH', path: '/api/procurement/suppliers/:id', body: { isActive: false } } : undefined });
  }

  // Customers
  const dupCus = seen();
  for (const c of list('customers')) {
    const name = str(c.name);
    if (!name) { skip('customers', c, 'No name'); continue; }
    const body = { name: name.slice(0, 180) };
    const phone = str(c.phone); if (phone.length >= 3) body.phone = phone.slice(0, 40);
    if (str(c.email)) { if (EMAIL.test(str(c.email))) body.email = str(c.email); else warn('customers', c, 'The email address is not valid and was left out'); }
    if (str(c.address)) body.address = str(c.address).slice(0, 240);
    if (str(c.city)) body.city = str(c.city).slice(0, 100);
    const tax = str(c.taxNumber || c.tin); if (tax) body.taxNumber = tax.slice(0, 80);
    if (dupCus(name + '|' + (body.phone || ''))) { skip('customers', c, 'Another customer has the same name and phone'); continue; }
    steps.push({ domain: 'customers', legacyId: str(c.id), label: name, create: { path: '/api/customers', body }, match: { field: 'name', value: name, also: { field: 'phone', value: body.phone || '' } } });
  }

  // Staff become employees. Pay is monthly in the backend; an hourly rate is converted only if the owner says how many hours make a month.
  const dupEmp = seen();
  for (const s of list('staff')) {
    const full = str(s.name), code = str(s.code);
    if (!full || !code) { skip('staff', s, 'No name or no staff number'); continue; }
    if (dupEmp(code)) { skip('staff', s, 'Another staff member already has the number ' + code); continue; }
    if (!opts.country || !/^[A-Z]{2}$/.test(opts.country)) { skip('staff', s, 'Needs --country (two letters), for example ZA'); continue; }
    if (!opts.currency || !/^[A-Z]{3}$/.test(opts.currency)) { skip('staff', s, 'Needs --currency (three letters), for example ZAR'); continue; }
    let amount = num(s.rate);
    if (amount === undefined) { skip('staff', s, 'No valid pay rate'); continue; }
    if (s.payType === 'hourly') {
      if (!opts.hourlyHours) { skip('staff', s, 'Paid by the hour; pass --hourly-hours (hours in a month) to convert, or set pay by hand'); continue; }
      amount = Math.round(amount * opts.hourlyHours * 100) / 100;
    }
    const cut = full.lastIndexOf(' ');
    const first = (cut > 0 ? full.slice(0, cut) : full).trim(), last = (cut > 0 ? full.slice(cut + 1) : '-').trim();
    let hire = str(s.started).slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(hire)) { hire = today(); warn('staff', s, 'No valid start date; today was used'); }
    else if (hire > today()) { warn('staff', s, `Start date ${hire} is in the future; today was used`); hire = today(); }
    const body = { branchId: '$defaultBranch', employeeNumber: code.slice(0, 40), firstName: first.slice(0, 100), lastName: last.slice(0, 100), countryCode: opts.country, hireDate: hire, salaryAmount: amount, salaryCurrencyCode: opts.currency };
    if (str(s.position)) body.jobTitle = str(s.position);
    if (str(s.phone)) body.phone = str(s.phone);
    steps.push({ domain: 'staff', legacyId: str(s.id), label: full, create: { path: '/api/payroll/employees', body }, match: { field: 'employeeNumber', value: code } });
  }


  // Recipes: one base recipe per product. A recipe is imported only if its product and every material are, so its cost is never wrong.
  const hasRecipe = new Set();
  for (const r of list('recipes')) {
    const label = (planned.items.get(str(r.productId)) || {}).name || str(r.id);
    const prod = planned.items.get(str(r.productId));
    if (!prod || prod.kind !== 'PRODUCT') { skip('recipes', { id: r.id, name: label }, 'Its product was not imported'); continue; }
    const batch = Number(r.batchQty); if (!(batch > 0)) { skip('recipes', { id: r.id, name: label }, 'No valid batch quantity'); continue; }
    if (hasRecipe.has(str(r.productId))) { skip('recipes', { id: r.id, name: label }, 'This product already has a recipe in this import'); continue; }
    const lines = []; let bad = '';
    for (const l of Array.isArray(r.lines) ? r.lines : []) {
      const mat = planned.items.get(str(l.materialId)); const q = Number(l.qty);
      if (!mat || mat.kind !== 'MATERIAL') { bad = `A material in this recipe was not imported (${str(l.materialId)})`; break; }
      if (mat.inactive) { bad = `A material in this recipe is inactive (${mat.name}); the backend only allows active materials, so reactivate it or change the recipe first`; break; }
      if (!(q > 0)) { warn('recipes', { id: r.id, name: label }, `A line with no quantity was left out (${mat.name})`); continue; }
      lines.push({ materialId: '$ref:items:' + str(l.materialId), qty: Math.round(q * 1e6) / 1e6 });
    }
    if (bad) { skip('recipes', { id: r.id, name: label }, bad); continue; }
    if (!lines.length) { skip('recipes', { id: r.id, name: label }, 'No usable lines'); continue; }
    const body = { kind: 'PRODUCT', productId: '$ref:items:' + str(r.productId), batchQty: Math.round(batch * 1e6) / 1e6, lines };
    if (num(r.other) !== undefined && num(r.other) > 0) body.otherCost = num(r.other);
    hasRecipe.add(str(r.productId));
    steps.push({ domain: 'recipes', legacyId: str(r.id), label: label + ' recipe', create: { path: '/api/recipes', body }, match: { field: 'productId', value: '$ref:items:' + str(r.productId), also: { field: 'variantId', value: '' } } });
  }

  // Opening stock. Quantities come from the old stock table; lot-tracked materials are split over their lots (newest expiry first,
  // because the old app issued earliest-expiry first) so expiry dates carry over. Only entered where the backend has no stock for that item and location yet.
  const openAt = opts.openingDate ? new Date(opts.openingDate + 'T00:00:00Z') : new Date();
  const nowMs = Date.now();
  const lots = list('lots');
  for (const [key, qtyRaw] of Object.entries((db && db.stock && typeof db.stock === 'object' && !Array.isArray(db.stock)) ? db.stock : {})) {
    const [loc, kind, itemId, variant = ''] = key.split('|');
    const row = { id: key, name: key };
    const qty = Number(qtyRaw);
    if (!Number.isFinite(qty)) { skip('stock', row, 'The quantity is not a number'); continue; }
    if (qty === 0) continue;
    if (qty < 0) { skip('stock', row, `Negative stock (${qty}) cannot be an opening balance; count and correct it first`); continue; }
    const item = planned.items.get(itemId);
    if (!planned.locations.has(loc)) { skip('stock', row, 'Its location was not imported'); continue; }
    if (!item || (kind === 'm') !== (item.kind === 'MATERIAL')) { skip('stock', row, 'Its item was not imported'); continue; }
    if (variant && !(item.variants && item.variants.has(variant.toLowerCase()))) { skip('stock', row, `Size "${variant}" is not a size of this item`); continue; }
    const base = { warehouseId: '$ref:locations:' + loc, productId: '$ref:items:' + itemId, movementType: 'OPENING', reference: 'Opening balance (legacy import)', occurredAt: openAt.toISOString() };
    if (variant) base.variantId = '$variant:' + itemId + ':' + variant;
    // the old app values a sized product at the size's own cost, so the opening cost follows it
    const unit = variant && item.variantCost && item.variantCost.has(variant.toLowerCase()) ? item.variantCost.get(variant.toLowerCase()) : item.cost;
    if (unit !== undefined) base.unitCost = String(unit);
    const q6 = (n) => (Math.round(n * 1e6) / 1e6).toString();
    const bodies = []; const label = `${item.name} at ${loc}`;
    if (item.lots) {
      let left = qty;
      const mine = lots.filter((x) => str(x.materialId) === itemId && str(x.locId) === loc && Number(x.qtyLeft) > 0).sort((a, b) => Number(b.expiryAt || 0) - Number(a.expiryAt || 0));
      for (const lot of mine) {
        if (left <= 1e-9) break;
        const take = Math.min(left, Number(lot.qtyLeft)); left -= take;
        const b = { ...base, quantity: q6(take) };
        if (str(lot.supplierLot)) b.supplierLot = str(lot.supplierLot).slice(0, 80);
        const exp = Number(lot.expiryAt);
        if (exp > openAt.getTime()) b.expiryAt = new Date(exp).toISOString();
        else warn('stock', row, `A lot of ${item.name} has an expiry date in the past or none; the shelf life from the opening date was used`);
        bodies.push(b);
      }
      if (left > 1e-9) { bodies.push({ ...base, quantity: q6(left) }); warn('stock', row, `${q6(left)} of ${item.name} at ${loc} has no lot record; the shelf life from the opening date was used for its expiry`); }
    } else bodies.push({ ...base, quantity: q6(qty) });
    steps.push({ domain: 'stock', legacyId: key, label, create: { path: '/api/inventory/movements', bodies }, match: { stock: { warehouse: base.warehouseId, item: base.productId, variant: base.variantId || '' } } });
  }

  // Open supplier bills: only unpaid ones are brought over, as real bills, so ageing and payments work. They are left for a second person to approve.
  const dayOf = (ms) => (Number.isFinite(Number(ms)) && Number(ms) > 0 ? new Date(Number(ms)).toISOString().slice(0, 10) : undefined);
  const dupBill = seen(); const billAmounts = {};
  for (const b of list('bills')) {
    const no = str(b.no) || str(b.id), row = { id: b.id, name: no };
    if (str(b.status) !== 'unpaid') { if (str(b.status) !== 'paid') skip('bills', row, `Status "${str(b.status)}" is not an open bill`); continue; }
    const amount = Number(b.amount);
    if (!(amount > 0) || !Number.isFinite(amount)) { skip('bills', row, 'The amount is not above zero'); continue; }
    if (!planned.suppliers.has(str(b.supplierId))) { skip('bills', row, 'Its supplier was not imported'); continue; }
    if (dupBill(str(b.supplierId) + '|' + no)) { skip('bills', row, 'Another bill from this supplier has the same number'); continue; }
    const body = { supplierId: '$ref:suppliers:' + str(b.supplierId), invoiceNumber: no.slice(0, 80), invoiceDate: dayOf(b.issuedAt) || today(), subtotal: Math.round(amount * 1e6) / 1e6 };
    if (dayOf(b.dueAt)) body.dueDate = dayOf(b.dueAt);
    if (opts.currency) body.currencyCode = String(opts.currency).toUpperCase();
    billAmounts[str(b.id)] = body.subtotal;
    steps.push({ domain: 'bills', legacyId: str(b.id), label: 'Bill ' + no, create: { path: '/api/procurement/supplier-bills', body }, match: { field: 'invoiceNumber', value: body.invoiceNumber, also: { field: 'supplierId', value: body.supplierId } } });
  }

  // Opening journal. The old "Opening balances" entries are netted per account. The accounts the importer replaces are left out, each with a warning:
  // inventory (entered at opening stock value instead), accounts payable and goods received not invoiced (the open bills carry what is owed).
  // The runner then adds inventory at stock value, offsets the goods side of the bills, and balances the difference to owner's equity.
  const REPLACED = { '1200': 'inventory (entered at the opening stock value)', '1210': 'inventory (entered at the opening stock value)', '1220': 'goods delivered, not invoiced', '2000': 'accounts payable (open bills carry what is owed)', '2150': 'goods received not invoiced' };
  const ROLES = { '1000': 'CASH', '1010': 'BANK', '1100': 'ACCOUNTS_RECEIVABLE', '1400': 'PURCHASE_TAX_RECEIVABLE', '2200': 'SALES_TAX_PAYABLE', '3100': 'RETAINED_EARNINGS' };
  const acct = new Map(list('accounts').map((a) => [str(a.code), a]));
  const net = new Map();
  for (const j of list('journals')) {
    if (!(str(j.kind) === 'opening' || /^opening balances/i.test(str(j.memo)))) continue;
    for (const l of (Array.isArray(j.lines) ? j.lines : [])) {
      const code = str(l.acct); const dr = Number(l.dr) || 0, cr = Number(l.cr) || 0;
      if (!code || (dr === 0 && cr === 0)) continue;
      net.set(code, (net.get(code) || 0) + dr - cr);
    }
  }
  const openLines = [];
  for (const [code, v] of net) {
    const a = acct.get(code); const name = str(a && a.name) || ('Legacy account ' + code);
    if (REPLACED[code]) { warn('opening', { id: code, name }, `The old opening balance of ${v} on ${name} is not copied: ${REPLACED[code]}`); continue; }
    if (Math.round(v * 1e6) === 0) continue;
    if (code === '1100') warn('opening', { id: code, name }, 'Accounts receivable is copied as one amount; the old file has no customer balances, so customers are not tied to it');
    const type = { Asset: 'ASSET', Liability: 'LIABILITY', Equity: 'EQUITY', Revenue: 'REVENUE', Expense: 'EXPENSE' }[str(a && a.type)] || (v > 0 ? 'ASSET' : 'LIABILITY');
    openLines.push({ legacyCode: code, name, type, role: ROLES[code], amount: Math.round(v * 1e6) / 1e6 });
  }
  const stockValues = {};
  for (const st of steps.filter((x) => x.domain === 'stock')) {
    let v = 0; for (const b of st.create.bodies) v += (Number(b.quantity) || 0) * (Number(b.unitCost) || 0);
    stockValues[st.legacyId] = v;
  }
  const eq = acct.get('3000');
  const opening = { currency: opts.currency ? String(opts.currency).toUpperCase() : undefined, equity: { legacyCode: '3000', name: str(eq && eq.name) || 'Owner’s equity', type: 'EQUITY' }, reference: 'Opening balances (legacy import)', date: opts.openingDate || today(), lines: openLines, stockValues, billAmounts };

  const counts = {}; for (const s of steps) counts[s.domain] = (counts[s.domain] || 0) + 1;
  return { steps, skipped, warnings, counts, opening };
}

module.exports = { plan };

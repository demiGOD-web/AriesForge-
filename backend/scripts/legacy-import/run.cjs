#!/usr/bin/env node
'use strict';
/*
 * Legacy import, step 2: sends the planned calls to the backend through its normal API, signed in as an owner or admin,
 * so every rule (numbering, audit, row security) applies exactly as for a person using the app.
 *
 *   AF_IMPORT_PASSWORD=... node scripts/legacy-import/run.cjs --db old/db.json --api http://127.0.0.1:3000 \
 *     --email owner@example.com --tenant my-company --country ZA --currency ZAR [--hourly-hours 173] [--state import-state.json] [--dry-run]
 *
 * Safe to run again: what was imported is remembered in the state file, and anything already in the backend is matched by its code
 * (or name) instead of being created twice. A failed row is reported and the run carries on; the exit code is 1 if anything failed.
 * The password is read from the environment only, and nothing secret is printed or stored. No dependencies: Node 18+.
 */
const fs = require('node:fs');
const { plan } = require('./plan.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const listOf = (x) => (Array.isArray(x) ? x : (x && (x.items || x.data || x.rows)) || []);
const LISTS = {
  locations: '/api/inventory/warehouses?includeInactive=true',
  items: '/api/products?includeInactive=true&take=1000',
  suppliers: '/api/procurement/suppliers?includeInactive=true',
  customers: '/api/customers',
  staff: '/api/payroll/employees',
  bills: '/api/procurement/supplier-bills',
  recipes: '/api/recipes?includeInactive=true',
  stock: '/api/inventory/stock',
};
const DOMAIN_ORDER = ['locations', 'items', 'suppliers', 'customers', 'staff', 'bills', 'recipes', 'stock'];

function safeBase(api) {
  const u = new URL(api);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !local) throw new Error('Refusing to send a password over plain http; use https (or localhost for a trial run)');
  return u.origin;
}

function sameKey(a, b) { return String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase(); }
function findExisting(existing, m) {
  if (m && m.stock) { // opening stock: a position already has stock if the backend lists it for this location, item and size
    const r = existing.find((e) => e.warehouse && e.product && e.warehouse.id === m.stock.warehouse && e.product.id === m.stock.item && ((e.variant && e.variant.id) || '') === m.stock.variant);
    return r ? { id: `${m.stock.warehouse}:${m.stock.item}:${m.stock.variant}` } : null;
  }
  if (!m || !String(m.value || '').trim()) return null;
  return existing.find((e) => sameKey(e[m.field], m.value) && (!m.also || sameKey(e[m.also.field], m.also.value))) || null;
}

async function run(planned, o) {
  const log = o.log || (() => {});
  const state = o.state || { version: 1, map: {} };
  const report = { created: 0, matched: 0, alreadyDone: 0, failed: [], skipped: planned.skipped, warnings: planned.warnings, byDomain: {} };
  const bump = (d, k) => { (report.byDomain[d] = report.byDomain[d] || { created: 0, matched: 0, alreadyDone: 0, failed: 0 })[k]++; };
  if (o.dryRun) {
    for (const d of DOMAIN_ORDER) for (const s of planned.steps.filter((x) => x.domain === d)) { log(`would import ${d}: ${s.label}`); bump(d, 'created'); report.created++; }
    if (planned.opening && planned.opening.lines.length) log('would post the opening journal: ' + planned.opening.reference);
    return { report, state };
  }
  const base = safeBase(o.api);
  const call = async (method, path, body, retries = 3) => {
    for (let i = 0; ; i++) {
      let res;
      try { res = await fetch(base + path, { method, headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(o.token ? { Authorization: 'Bearer ' + o.token } : {}) }, body: body ? JSON.stringify(body) : undefined }); }
      catch (e) { if (i < retries) { await sleep(500 * (i + 1)); continue; } return { status: 0, data: { message: 'Could not reach the API' } }; }
      if ((res.status === 429 || res.status >= 500) && i < retries) { await sleep(1000 * (i + 1)); continue; }
      const text = await res.text(); let data = null; try { data = text ? JSON.parse(text) : null; } catch (_) { /* not json */ }
      return { status: res.status, data };
    }
  };
  if (!o.token) { // a token can be passed in by a caller that has already signed in
    const login = await call('POST', '/api/auth/login', { email: o.email, password: o.password, tenantSlug: o.tenant });
    if (login.status !== 200 && login.status !== 201 || !login.data || !login.data.accessToken) throw new Error('Sign-in failed (' + login.status + '): ' + ((login.data && login.data.message) || 'check the email, password and company'));
    o.token = login.data.accessToken;
  }
  const br = await call('GET', '/api/branches');
  const branches = listOf(br.data);
  if (br.status !== 200 || !branches.length) throw new Error('Could not read the company branches');
  const defaultBranch = (branches.find((b) => b.isHeadOffice || b.isDefault) || branches[0]).id;

  const variantCache = new Map();
  const refId = async (kind, ref) => {
    if (kind === 'ref') {
      const [domain, legacy] = [ref.slice(0, ref.indexOf(':')), ref.slice(ref.indexOf(':') + 1)];
      const id = state.map[domain] && state.map[domain][legacy];
      if (!id) throw new Error(`Not entered: its ${domain === 'items' ? 'item' : domain === 'locations' ? 'location' : domain} (${legacy}) was not imported`);
      return id;
    }
    const cut = ref.indexOf(':'), legacy = ref.slice(0, cut), label = ref.slice(cut + 1);
    const pid = state.map.items && state.map.items[legacy];
    if (!pid) throw new Error('Not entered: its item was not imported');
    if (!variantCache.has(pid)) variantCache.set(pid, ((await call('GET', '/api/products/' + pid)).data || {}).variants || []);
    const v = variantCache.get(pid).find((x) => sameKey(x.label, label));
    if (!v) throw new Error(`Not entered: size "${label}" was not found on the item in the backend`);
    return v.id;
  };

  for (const domain of DOMAIN_ORDER) {
    const steps = planned.steps.filter((s) => s.domain === domain);
    if (!steps.length) continue;
    const mapped = (state.map[domain] = state.map[domain] || {});
    const got = await call('GET', LISTS[domain]);
    if (got.status !== 200) { for (const s of steps) { report.failed.push({ domain, legacyId: s.legacyId, name: s.label, reason: 'Could not read what is already there (' + got.status + ')' }); bump(domain, 'failed'); } continue; }
    const existing = listOf(got.data);
    for (const s of steps) {
      if (mapped[s.legacyId]) { report.alreadyDone++; bump(domain, 'alreadyDone'); continue; }
      let match, bodies;
      try {
        const fix = (o) => JSON.parse(JSON.stringify(o).replace(/"\$defaultBranch"/g, JSON.stringify(defaultBranch)));
        const withRefs = async (o) => {
          const text = JSON.stringify(fix(o)); const out = []; let last = 0; const re = /"\$(ref|variant):([^"]*)"/g; let m;
          while ((m = re.exec(text))) { out.push(text.slice(last, m.index), JSON.stringify(await refId(m[1], m[2]))); last = re.lastIndex; }
          return JSON.parse(out.join('') + text.slice(last));
        };
        match = s.match ? await withRefs(s.match) : s.match;
        bodies = await withRefs(s.create.bodies || [s.create.body]);
      } catch (e) { report.failed.push({ domain, legacyId: s.legacyId, name: s.label, reason: e.message }); bump(domain, 'failed'); log(`FAILED ${domain}: ${s.label}`); continue; }
      const found = findExisting(existing, match);
      if (found) { mapped[s.legacyId] = found.id; report.matched++; bump(domain, 'matched'); log(`matched ${domain}: ${s.label}`); continue; }
      let r, done = 0, ids = [];
      for (const body of bodies) {
        r = await call('POST', s.create.path, body, 1);
        if (r.status === 409 && bodies.length === 1) { // someone else created it between the check and now: treat as a match if we can find it
          const again = findExisting(listOf((await call('GET', LISTS[domain])).data), match);
          if (again) { mapped[s.legacyId] = again.id; report.matched++; bump(domain, 'matched'); r = null; break; }
        }
        const id = r.data && (r.data.id || (r.data.movement && r.data.movement.id));
        if (r.status < 200 || r.status >= 300 || !id) break;
        ids.push(id); done++;
      }
      if (r === null) continue;
      if (done < bodies.length) {
        const why = `${r.status}: ${String((r.data && (Array.isArray(r.data.message) ? r.data.message.join('; ') : r.data.message)) || 'refused').slice(0, 240)}`;
        report.failed.push({ domain, legacyId: s.legacyId, name: s.label, reason: bodies.length > 1 ? `${why} (${done} of ${bodies.length} lots were entered; check this position before running again)` : why });
        bump(domain, 'failed'); log(`FAILED ${domain}: ${s.label}`); continue;
      }
      const body = bodies[0]; r = { data: { id: domain === 'stock' ? `${match.stock.warehouse}:${match.stock.item}:${match.stock.variant}` : ids[0] } };
      mapped[s.legacyId] = r.data.id; if (domain === 'stock') existing.push({ warehouse: { id: match.stock.warehouse }, product: { id: match.stock.item }, variant: match.stock.variant ? { id: match.stock.variant } : null }); else existing.push({ ...body, id: r.data.id });
      if (s.after) {
        const a = await call(s.after.method, s.after.path.replace(':id', r.data.id), s.after.body, 1);
        if (a.status < 200 || a.status >= 300) report.warnings.push({ domain, legacyId: s.legacyId, name: s.label, message: 'Imported, but could not mark it inactive (' + a.status + ')' });
      }
      report.created++; bump(domain, 'created'); log(`created ${domain}: ${s.label}`);
      if (o.onProgress) o.onProgress(state);
    }
  }
  // Opening journal: the old opening balances, plus inventory at opening stock value, minus the goods side of the open bills (the bills bring
  // what is owed, and approving them debits goods received not invoiced), balanced to owner's equity. Posted once; found again by its reference.
  const op = planned.opening;
  if (op && (op.lines.length || Object.keys(op.stockValues).length || Object.keys(op.billAmounts).length)) {
    const mapped = (state.map.opening = state.map.opening || {});
    const bumpOp = (k) => bump('opening', k);
    const fail = (reason) => { report.failed.push({ domain: 'opening', legacyId: 'journal', name: op.reference, reason }); bumpOp('failed'); log('FAILED opening journal'); };
    const micro = (x) => Math.round(x * 1e6);
    const text = (m) => (m / 1e6).toFixed(6);
    const incomplete = report.failed.some((f) => f.domain === 'stock' || f.domain === 'bills');
    try {
      const jl = await call('GET', '/api/accounting/journals');
      if (jl.status !== 200) throw new Error('Could not read the journals (' + jl.status + ')');
      const prior = listOf(jl.data).find((j) => j.reference === op.reference);
      if (prior || mapped.journal) {
        const j = prior || { id: mapped.journal, status: 'DRAFT' };
        mapped.journal = j.id;
        if (String(j.status).toUpperCase() === 'DRAFT') {
          const p = await call('POST', `/api/accounting/journals/${j.id}/post`, undefined, 1);
          if (p.status < 200 || p.status >= 300) throw new Error(`The opening journal exists but could not be posted (${p.status}): ${String((p.data && p.data.message) || '').slice(0, 200)}`);
          report.created++; bumpOp('created'); log('posted the opening journal');
        } else { report.alreadyDone++; bumpOp('alreadyDone'); }
      } else if (incomplete) {
        throw new Error('Not posted because some stock or bills failed; fix those and run again so the journal includes them');
      } else {
        let stock = 0, bills = 0;
        for (const [k, v] of Object.entries(op.stockValues)) if (state.map.stock && state.map.stock[k]) stock += micro(v);
        for (const [k, v] of Object.entries(op.billAmounts)) if (state.map.bills && state.map.bills[k]) bills += micro(v);
        const roles = new Set(op.lines.map((l) => l.role).filter(Boolean)); if (stock > 0) roles.add('INVENTORY'); if (bills > 0) roles.add('GOODS_RECEIVED_NOT_INVOICED');
        const readRoles = async () => { const m = await call('GET', '/api/accounting/mappings'); if (m.status !== 200) throw new Error('Could not read the account mappings (' + m.status + ')'); const by = {}; for (const x of ((m.data && m.data.mappings) || [])) if (x.account) by[x.role] = x.account.id; return by; };
        let byRole = await readRoles();
        if ([...roles].some((r) => !byRole[r])) { await call('POST', '/api/accounting/chart/seed', undefined, 1); byRole = await readRoles(); }
        const lack = [...roles].filter((r) => !byRole[r]); if (lack.length) throw new Error('No account is set for ' + lack.join(', ') + '; set them under accounting mappings and run again');
        const al = await call('GET', '/api/accounting/accounts'); if (al.status !== 200) throw new Error('Could not read the accounts (' + al.status + ')');
        const accounts = listOf(al.data);
        const byLegacy = async (l) => {
          const hit = accounts.find((a) => sameKey(a.code, l.legacyCode) && sameKey(a.name, l.name)) || accounts.find((a) => sameKey(a.name, l.name));
          if (hit) return hit.id;
          const r = await call('POST', '/api/accounting/accounts', { code: ('L' + l.legacyCode).slice(0, 24), name: l.name.slice(0, 120), type: l.type }, 1);
          if (r.status < 200 || r.status >= 300 || !r.data || !r.data.id) throw new Error(`Could not add the account "${l.name}" (${r.status}): ${String((r.data && r.data.message) || '').slice(0, 160)}`);
          accounts.push(r.data); return r.data.id;
        };
        const net = new Map(); const add = (id, m) => net.set(id, (net.get(id) || 0) + m);
        for (const l of op.lines) add(l.role ? byRole[l.role] : await byLegacy(l), micro(l.amount));
        if (stock > 0) add(byRole.INVENTORY, stock);
        if (bills > 0) add(byRole.GOODS_RECEIVED_NOT_INVOICED, -bills);
        let diff = 0; for (const v of net.values()) diff += v;
        if (diff !== 0) add(await byLegacy(op.equity), -diff);
        const lines = [...net].filter(([, v]) => v !== 0).map(([accountId, v]) => ({ accountId, debit: v > 0 ? text(v) : '0', credit: v < 0 ? text(-v) : '0', currencyCode: String(o.currency || op.currency || '').toUpperCase() }));
        if (lines.length < 2) { report.warnings.push({ domain: 'opening', legacyId: 'journal', name: op.reference, message: 'There was nothing to open, so no journal was made' }); }
        else {
          if (!o.currency && !op.currency) throw new Error('Pass --currency so the journal lines have a currency');
          const c = await call('POST', '/api/accounting/journals', { branchId: defaultBranch, transactionDate: op.date, description: 'Opening balances', reference: op.reference, lines }, 1);
          if (c.status < 200 || c.status >= 300 || !c.data || !c.data.id) throw new Error(`The opening journal was refused (${c.status}): ${String((c.data && (Array.isArray(c.data.message) ? c.data.message.join('; ') : c.data.message)) || '').slice(0, 240)}`);
          mapped.journal = c.data.id; if (o.onProgress) o.onProgress(state);
          const p = await call('POST', `/api/accounting/journals/${c.data.id}/post`, undefined, 1);
          if (p.status < 200 || p.status >= 300) throw new Error(`The opening journal was made but could not be posted (${p.status}): ${String((p.data && p.data.message) || '').slice(0, 200)}. Run again to post it`);
          report.created++; bumpOp('created'); log('posted the opening journal');
        }
      }
    } catch (e) { fail(e.message); }
    const nb = (report.byDomain.bills && report.byDomain.bills.created) || 0;
    if (nb) report.warnings.push({ domain: 'bills', legacyId: '', name: `${nb} bill(s)`, message: 'Entered but not approved: a second person must approve each one before it counts as owed' });
  }
  return { report, state };
}

function args(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--dry-run') o.dryRun = true;
    else if (a.startsWith('--')) { o[a.slice(2)] = argv[++i]; }
    else o._.push(a);
  }
  return o;
}

async function main(argv, env) {
  const a = args(argv);
  if (!a.db) throw new Error('Pass --db <path to the old company JSON>');
  const raw = JSON.parse(fs.readFileSync(a.db, 'utf8'));
  const db = raw && raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? raw.data : raw;
  const planned = plan(db, { openingDate: a['opening-date'], country: a.country, currency: a.currency, hourlyHours: a['hourly-hours'] ? Number(a['hourly-hours']) : undefined });
  const statePath = a.state;
  let state = { version: 1, map: {} };
  if (statePath && fs.existsSync(statePath)) state = JSON.parse(fs.readFileSync(statePath, 'utf8'));
  const persist = (s) => { if (statePath) fs.writeFileSync(statePath, JSON.stringify(s), { mode: 0o600 }); };
  if (!a['dry-run'] && !a.dryRun) for (const k of ['api', 'email', 'tenant']) if (!a[k]) throw new Error('Pass --' + k);
  const { report } = await run(planned, { api: a.api, email: a.email, tenant: a.tenant, password: env.AF_IMPORT_PASSWORD, currency: a.currency, dryRun: a.dryRun, state, onProgress: persist, log: (m) => console.log(m) });
  persist(state);
  console.log('\n--- Import report ---');
  console.log(JSON.stringify(report.byDomain));
  console.log(`created ${report.created}, matched ${report.matched}, already done ${report.alreadyDone}, failed ${report.failed.length}, skipped ${report.skipped.length}, warnings ${report.warnings.length}`);
  for (const f of report.failed) console.log(`FAILED  ${f.domain} ${f.name}: ${f.reason}`);
  for (const s of report.skipped) console.log(`SKIPPED ${s.domain} ${s.name}: ${s.reason}`);
  for (const w of report.warnings) console.log(`WARNING ${w.domain} ${w.name}: ${w.message}`);
  return report.failed.length ? 1 : 0;
}

if (require.main === module) {
  if (!process.env.AF_IMPORT_PASSWORD && !process.argv.includes('--dry-run')) { console.error('Set AF_IMPORT_PASSWORD in the environment (not on the command line).'); process.exit(2); }
  main(process.argv.slice(2), process.env).then((c) => process.exit(c), (e) => { console.error('Import stopped: ' + e.message); process.exit(2); });
}
module.exports = { run, main, safeBase, findExisting };

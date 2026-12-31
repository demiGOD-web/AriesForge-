// Behavioural tests for Stage 4: runs the REAL proposals + accounting services against an in-memory fake tx.
const test = require('node:test');
const assert = require('node:assert/strict');
const { loadTs, nestCommon } = require('./helpers/load-ts.cjs');

const S = 10n ** 12n;
class Decimal {
  constructor(v = 0) {
    if (v instanceof Decimal) { this.n = v.n; return; }
    const [i, f = ''] = String(v).split('.');
    this.n = BigInt(i) * S + BigInt((f + '000000000000').slice(0, 12)) * (String(v).startsWith('-') ? -1n : 1n);
  }
  static of(n) { const d = new Decimal(0); d.n = n; return d; }
  add(x) { return Decimal.of(this.n + new Decimal(x).n); }
  mul(x) { return Decimal.of((this.n * new Decimal(x).n) / S); }
  isNegative() { return this.n < 0n; } isZero() { return this.n === 0n; }
  gt(x) { return this.n > new Decimal(x).n; } lte(x) { return this.n <= new Decimal(x).n; }
  equals(x) { return this.n === new Decimal(x).n; }
  toJSON() { return this.toString(); }
  toString() { const a = this.n < 0n ? -this.n : this.n; return `${this.n < 0n ? '-' : ''}${a / S}.${(a % S).toString().padStart(12, '0').replace(/0+$/, '') || '0'}`; }
}
const stubs = { '@nestjs/common': nestCommon, '@prisma/client': { Prisma: { Decimal }, UserRole: { OWNER: 'OWNER', ADMIN: 'ADMIN', MANAGER: 'MANAGER', ACCOUNTANT: 'ACCOUNTANT', STAFF: 'STAFF' } } };
const { AssistantProposalsService } = loadTs('src/assistant/proposals.service.ts', stubs);
const { AccountingService } = loadTs('src/accounting/accounting.service.ts', stubs);

function world(members = [{ userId: 'u1', role: 'ACCOUNTANT' }, { userId: 'u2', role: 'ADMIN' }]) {
  const st = { proposals: [], audits: [], journals: [], seq: 0, members };
  const match = (row, where) => Object.entries(where).every(([k, v]) => {
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('not' in v) return row[k] !== v.not; if ('gt' in v) return row[k] > v.gt; if ('lte' in v) return row[k] <= v.lte; if ('in' in v) return v.in.includes(row[k]);
    }
    return row[k] === v;
  });
  const tx = {
    branch: { findMany: async ({ where }) => where.id.in.filter(i => i === 'b1').map(id => ({ id, name: 'Main', code: 'MN' })),
      findFirst: async ({ where }) => (where.id === 'b1' && where.tenantId === 'T1' ? { id: 'b1' } : null) },
    tenant: { findUnique: async () => ({ baseCurrencyCode: 'USD' }) },
    account: { findMany: async ({ where }) => where.id.in.filter(id => ['a1', 'a2'].includes(id)).map(id => ({ id, code: id === 'a1' ? '1000' : '2000', name: id === 'a1' ? 'Cash' : 'Sales' })) },
    tenantMembership: {
      count: async ({ where }) => st.members.filter(m => where.role.in.includes(m.role) && m.userId !== where.userId.not).length,
      findMany: async ({ where }) => where.userId.in.filter(u => u === 'u1').map(userId => ({ userId, user: { firstName: 'Ada', lastName: 'Okoro' } })) },
    exchangeRate: { findFirst: async ({ where }) => (where.fromCurrencyCode === 'EUR' ? { rate: '1.1' } : null) },
    assistantJournalProposal: {
      create: async ({ data }) => { const r = { id: `p${++st.seq}`, status: 'PENDING', ...data }; st.proposals.push(r); return r; },
      findFirst: async ({ where }) => st.proposals.find(r => match(r, where)) || null,
      findMany: async ({ where }) => st.proposals.filter(r => match(r, where)),
      updateMany: async ({ where, data }) => { const rows = st.proposals.filter(r => match(r, where)); rows.forEach(r => Object.assign(r, data)); return { count: rows.length }; },
      update: async ({ where, data }) => Object.assign(st.proposals.find(r => r.id === where.id), data),
    },
    journalEntry: { create: async ({ data }) => { const j = { id: `j${st.journals.length + 1}`, status: 'DRAFT', ...data, lines: [] }; st.journals.push(j); return j; }, findFirstOrThrow: async ({ where }) => st.journals.find(j => j.id === where.id) },
    journalLine: { createMany: async ({ data }) => { const j = st.journals.find(x => x.id === data[0].journalEntryId); j.lines.push(...data); return { count: data.length }; } },
    auditLog: { create: async ({ data }) => { st.audits.push(data); return data; } },
  };
  const db = {
    run: async (t, w) => w(tx),
    runAudited: async (t, a, w, spec) => {
      const snap = JSON.stringify(st); // crude rollback: all-or-nothing like a DB transaction
      try { const r = await w(tx, {}); st.audits.push({ action: typeof spec.action === 'function' ? spec.action(r) : spec.action, actorUserId: a, entityId: spec.entityId(r) }); return r; }
      catch (e) { const o = JSON.parse(snap); st.proposals.splice(0, st.proposals.length, ...o.proposals.map(p => ({ ...p, transactionDate: new Date(p.transactionDate), expiresAt: new Date(p.expiresAt) }))); st.audits.length = o.audits.length; st.journals.length = o.journals.length; throw e; }
    },
  };
  const svc = new AssistantProposalsService(db, new AccountingService(db));
  return { st, svc };
}
const P = (userId, role = 'ACCOUNTANT') => ({ tenantId: 'T1', userId, role });
const good = () => ({ branchId: 'b1', transactionDate: '2026-12-01', description: 'Correct duplicate', lines: [{ accountId: 'a1', debit: '100', credit: '0', currencyCode: 'USD' }, { accountId: 'a2', debit: '0', credit: '100', currencyCode: 'USD' }] });

test('create stores a PENDING proposal with a server-built summary and no journal', async () => {
  const { st, svc } = world();
  const r = await svc.create(P('u1'), good());
  assert.equal(r.status, 'PENDING'); assert.equal(r.summary.baseDebit, '100.0'); assert.equal(st.journals.length, 0);
  assert.ok(r.expiresAt - Date.now() <= 30 * 60 * 1000 && r.expiresAt - Date.now() > 29 * 60 * 1000);
  assert.ok(st.audits.some(a => a.action === 'ASSISTANT_JOURNAL_PROPOSAL_CREATED'));
});

test('create rejects STAFF/MANAGER, unknown keys, unbalanced, bad account, missing FX, both-sided lines', async () => {
  const { svc } = world();
  for (const role of ['STAFF', 'MANAGER']) await assert.rejects(() => svc.create(P('u1', role), good()), /cannot manage/);
  await assert.rejects(() => svc.create(P('u1'), { ...good(), tenantId: 'T2' }), /Invalid proposal input/);
  const unbal = good(); unbal.lines[1].credit = '99';
  await assert.rejects(() => svc.create(P('u1'), unbal), /balance/);
  const badAcc = good(); badAcc.lines[0].accountId = 'zzz';
  await assert.rejects(() => svc.create(P('u1'), badAcc), /accounts are invalid/);
  const noFx = good(); noFx.lines[0].currencyCode = 'GBP'; noFx.lines[1].currencyCode = 'GBP';
  await assert.rejects(() => svc.create(P('u1'), noFx), /No effective exchange rate/);
  const both = good(); both.lines[0].credit = '5';
  await assert.rejects(() => svc.create(P('u1'), both), /either a positive debit or credit/);
  const otherTenantBranch = { ...good(), branchId: 'b9' };
  await assert.rejects(() => svc.create(P('u1'), otherTenantBranch), /Branch not found/);
});

test('approve by a different eligible user creates exactly one DRAFT journal, never posted', async () => {
  const { st, svc } = world();
  const { id } = await svc.create(P('u1'), good());
  const r = await svc.approve(P('u2', 'ADMIN'), id);
  assert.equal(r.status, 'DRAFT'); assert.equal(st.journals.length, 1); assert.equal(st.journals[0].status, 'DRAFT');
  assert.equal(st.proposals[0].status, 'APPROVED'); assert.equal(st.proposals[0].journalEntryId, 'j1');
  assert.ok(st.audits.some(a => a.action === 'JOURNAL_CREATED' && a.metadata && a.metadata.via === 'assistant'));
  await assert.rejects(() => svc.approve(P('u3'), id), /no longer pending/); // single use
  assert.equal(st.journals.length, 1);
});

test('self-approval is refused and leaves the proposal pending', async () => {
  const { st, svc } = world();
  const { id } = await svc.create(P('u1'), good());
  await assert.rejects(() => svc.approve(P('u1'), id), /cannot approve their own/);
  assert.equal(st.proposals[0].status, 'PENDING'); assert.equal(st.journals.length, 0);
});

test('expired proposal cannot be approved, is marked EXPIRED, and writes no journal', async () => {
  const { st, svc } = world();
  const { id } = await svc.create(P('u1'), good());
  st.proposals[0].expiresAt = new Date(Date.now() - 1000);
  await assert.rejects(() => svc.approve(P('u2'), id), /expired/);
  assert.equal(st.proposals[0].status, 'EXPIRED'); assert.equal(st.journals.length, 0);
});

test('failure while creating the journal rolls the claim back (proposal stays PENDING)', async () => {
  const { st, svc } = world();
  const { id } = await svc.create(P('u1'), good());
  st.proposals[0].lines = [{ accountId: 'zzz', debit: '100', credit: '0', currencyCode: 'USD' }, { accountId: 'a2', debit: '0', credit: '100', currencyCode: 'USD' }];
  await assert.rejects(() => svc.approve(P('u2'), id));
  assert.equal(st.proposals[0].status, 'PENDING'); assert.equal(st.journals.length, 0);
});

test('reject works once, blocks later approval, and is audited; other roles are denied', async () => {
  const { st, svc } = world();
  const { id } = await svc.create(P('u1'), good());
  await assert.rejects(() => svc.reject(P('u2', 'STAFF'), id), /cannot manage/);
  await svc.reject(P('u2'), id);
  assert.equal(st.proposals[0].status, 'REJECTED');
  await assert.rejects(() => svc.approve(P('u3'), id), /no longer pending/);
  assert.ok(st.audits.some(a => a.action === 'ASSISTANT_JOURNAL_PROPOSAL_REJECTED'));
});

test('list marks expired items, audits the expiry, and returns only pending ones', async () => {
  const { st, svc } = world();
  await svc.create(P('u1'), good()); await svc.create(P('u1'), good());
  st.proposals[0].expiresAt = new Date(Date.now() - 1000);
  const rows = await svc.list(P('u2'));
  assert.equal(rows.length, 1); assert.equal(st.proposals[0].status, 'EXPIRED');
  assert.ok(st.audits.some(a => a.action === 'ASSISTANT_JOURNAL_PROPOSAL_EXPIRED'));
});

test('proposals are tenant scoped: another tenant cannot read or approve them', async () => {
  const { st, svc } = world();
  const { id } = await svc.create(P('u1'), good());
  const other = { tenantId: 'T2', userId: 'x', role: 'OWNER' };
  assert.equal((await svc.list(other)).length, 0);
  await assert.rejects(() => svc.approve(other, id), /not found/i);
  assert.equal(st.journals.length, 0);
});

test('list shows names and base totals so reviewers do not see raw ids', async () => {
  const { svc } = world();
  const eur = good(); eur.lines[0].currencyCode = 'EUR'; eur.lines[1].currencyCode = 'EUR';
  await svc.create(P('u1'), eur);
  const [row] = await svc.list(P('u2'));
  assert.equal(row.branchName, 'Main (MN)'); assert.equal(row.proposerName, 'Ada Okoro');
  assert.deepEqual(row.lines.map(l => [l.accountCode, l.accountName]), [['1000', 'Cash'], ['2000', 'Sales']]);
  assert.equal(row.baseCurrencyCode, 'USD'); assert.equal(row.baseDebit, '110.0'); assert.equal(row.baseCredit, '110.0');
  assert.ok(!JSON.stringify(row).includes('email'));
});

test('list still works when an account is gone or a rate is now missing (shows unknown/null, never throws)', async () => {
  const { st, svc } = world();
  await svc.create(P('u1'), good());
  st.proposals[0].lines = [{ accountId: 'gone', debit: '5', credit: '0', currencyCode: 'GBP' }, { accountId: 'a2', debit: '0', credit: '5', currencyCode: 'GBP' }];
  const [row] = await svc.list(P('u2'));
  assert.equal(row.lines[0].accountCode, null); assert.equal(row.baseDebit, null);
});

test('#4 a proposal is refused up front when nobody else could approve it (no dead proposals)', async () => {
  const { st, svc } = world([{ userId: 'u1', role: 'OWNER' }, { userId: 'm1', role: 'MANAGER' }, { userId: 's1', role: 'STAFF' }]);
  await assert.rejects(() => svc.create(P('u1', 'OWNER'), good()), /no other active OWNER, ADMIN or ACCOUNTANT/);
  assert.equal(st.proposals.length, 0);
  st.members.push({ userId: 'u2', role: 'ACCOUNTANT' });
  await svc.create(P('u1', 'OWNER'), good());
  assert.equal(st.proposals.length, 1);
});

test('#6 approving an expired proposal is audited as EXPIRED, not APPROVED', async () => {
  const { st, svc } = world();
  const { id } = await svc.create(P('u1'), good());
  st.proposals[0].expiresAt = new Date(Date.now() - 1000);
  await assert.rejects(() => svc.approve(P('u2'), id), /expired/);
  assert.ok(st.audits.some(a => a.action === 'ASSISTANT_JOURNAL_PROPOSAL_EXPIRED' && a.entityId === id));
  assert.ok(!st.audits.some(a => a.action === 'ASSISTANT_JOURNAL_PROPOSAL_APPROVED'));
});

test('#5 proposals and real journals share one validation path (prepareJournal)', () => {
  const fs = require('node:fs'), path = require('node:path');
  const prop = fs.readFileSync(path.join(__dirname, '../src/assistant/proposals.service.ts'), 'utf8');
  const acct = fs.readFileSync(path.join(__dirname, '../src/accounting/accounting.service.ts'), 'utf8');
  assert.match(prop, /accounting\.prepareJournal/); assert.doesNotMatch(prop, /exchangeRate\./);
  assert.equal((acct.match(/async prepareJournal/g) || []).length, 1);
  assert.match(acct, /const \{ branch, lines \} = await this\.prepareJournal/);
});

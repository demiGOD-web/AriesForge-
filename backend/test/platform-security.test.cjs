// Operator actions on sessions, people and deletion, and the owner's data export.
// Executes the real services with NestJS, Prisma and the database stubbed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const GOOD_SECRET = 'q7Zr2mPv9XsT4kLw8NbYc3HdFg6JuAe1RoI5tVxC0zMn';

test('schema and baseline carry the new columns', () => {
  const schema = read('prisma/schema.prisma'), sql = read('prisma/migrations/0000_baseline/migration.sql');
  for (const f of ['sessionsRevokedAt', 'deletedAt', 'deletedReason', 'lockedAt', 'lockedReason']) {
    assert.match(schema, new RegExp(`^\\s*${f}\\s`, 'm'), f);
    assert.match(sql, new RegExp(`"${f}" `), f);
  }
});

function harness() {
  const membership = { isActive: true, lockedAt: null, role: 'STAFF' };
  const tenant = { id: 't1', slug: 'acme', status: 'ACTIVE', deletedAt: null, sessionsRevokedAt: null };
  const audits = []; let revoked = 0; let revokeWhere = null;
  const tx = {
    tenant: { findUnique: async ({ where }) => (where.id === 't1' ? { ...tenant } : null), update: async ({ data }) => { Object.assign(tenant, data); return { ...tenant, edition: 'STANDARD', baseCurrencyCode: 'USD', graceDays: 7 }; } },
    tenantMembership: {
      findUnique: async ({ where }) => (where.tenantId_userId.userId === 'u1' ? { ...membership, userId: 'u1' } : null),
      update: async ({ data }) => { Object.assign(membership, data); return membership; },
      findMany: async () => [{ userId: 'u1', role: 'STAFF', jobRole: null, isActive: membership.isActive, lockedAt: membership.lockedAt, lockedReason: membership.lockedReason ?? null, createdAt: new Date(), user: { email: 'a@x.test', firstName: 'A', lastName: 'B' } }],
    },
    refreshToken: { updateMany: async ({ where }) => { revokeWhere = where; revoked++; return { count: 2 }; } },
  };
  const db = { $transaction: async (fn) => fn(tx), tenant: tx.tenant, tenantMembership: tx.tenantMembership };
  const audit = { record: async (_c, e) => { audits.push(e); } };
  const { PlatformSecurityService } = loadTs('src/platform/platform-security.service.ts', { '@nestjs/common': nestCommon });
  const { PlatformTenantsService } = loadTs('src/platform/platform-tenants.service.ts', { '@nestjs/common': nestCommon });
  return { sec: new PlatformSecurityService(db, audit), ten: new PlatformTenantsService(db, audit), membership, tenant, audits, revoked: () => revoked, revokeWhere: () => revokeWhere };
}

test('sign out a company: sets the cutoff, ends refresh tokens, audits with the reason', async () => {
  const h = harness();
  const r = await h.sec.signOutCompany('a1', 't1', { reason: ' stolen laptop ' });
  assert.ok(h.tenant.sessionsRevokedAt instanceof Date); assert.equal(r.refreshTokensRevoked, 2);
  assert.deepEqual(h.revokeWhere(), { tenantId: 't1', revokedAt: null });
  assert.deepEqual([h.audits[0].action, h.audits[0].metadata.reason], ['TENANT_SESSIONS_REVOKED', 'stolen laptop']);
  await assert.rejects(h.sec.signOutCompany('a1', 'nope', { reason: 'abc' }), { name: 'NotFoundException' });
});

test('lock a person: switched off, sessions ended, cannot lock twice; unlock only undoes a console lock', async () => {
  const h = harness();
  await h.sec.lockUser('a1', 't1', 'u1', { reason: 'password leaked' });
  assert.deepEqual([h.membership.isActive, !!h.membership.lockedAt, !!h.membership.sessionsRevokedAt, h.membership.lockedReason], [false, true, true, 'password leaked']);
  assert.deepEqual(h.revokeWhere(), { tenantId: 't1', userId: 'u1', revokedAt: null });
  assert.equal(h.audits[0].action, 'USER_LOCKED');
  await assert.rejects(h.sec.lockUser('a1', 't1', 'u1', { reason: 'again' }), { name: 'ConflictException' });
  await h.sec.unlockUser('a1', 't1', 'u1', { reason: 'confirmed safe' });
  assert.deepEqual([h.membership.isActive, h.membership.lockedAt], [true, null]);
  assert.equal(h.audits.at(-1).action, 'USER_UNLOCKED');
  // a person the company itself switched off is not unlocked from here, and a lock cannot hit them either
  await assert.rejects(h.sec.unlockUser('a1', 't1', 'u1', { reason: 'x y z' }), { name: 'ConflictException' });
  h.membership.isActive = false;
  await assert.rejects(h.sec.lockUser('a1', 't1', 'u1', { reason: 'x y z' }), { name: 'ConflictException' });
  await assert.rejects(h.sec.lockUser('a1', 't1', 'ghost', { reason: 'x y z' }), { name: 'NotFoundException' });
});

test('sign out one person leaves the others alone', async () => {
  const h = harness();
  await h.sec.signOutUser('a1', 't1', 'u1', { reason: 'lost phone' });
  assert.ok(h.membership.sessionsRevokedAt); assert.equal(h.tenant.sessionsRevokedAt, null);
  assert.deepEqual(h.revokeWhere(), { tenantId: 't1', userId: 'u1', revokedAt: null });
  assert.equal(h.audits[0].action, 'USER_SESSIONS_REVOKED');
});

test('people list never includes a password hash', async () => {
  const h = harness();
  const rows = await h.sec.users('t1');
  assert.deepEqual(Object.keys(rows[0]).sort(), ['active', 'createdAt', 'email', 'jobRole', 'lockedAt', 'lockedReason', 'locked', 'name', 'role', 'userId'].sort());
  assert.doesNotMatch(read('src/platform/platform-security.service.ts'), /passwordHash|totpSecret/);
});

test('delete: needs the exact workspace name, ends sessions, hides the company; restore comes back suspended', async () => {
  const h = harness();
  await assert.rejects(h.ten.softDelete('a1', 't1', { reason: 'cancelled', confirmSlug: 'wrong' }), { name: 'UnprocessableEntityException' });
  assert.equal(h.tenant.deletedAt, null);
  await h.ten.softDelete('a1', 't1', { reason: ' customer left ', confirmSlug: 'acme' });
  assert.deepEqual([h.tenant.status, !!h.tenant.deletedAt, h.tenant.deletedReason, !!h.tenant.sessionsRevokedAt], ['CANCELLED', true, 'customer left', true]);
  assert.equal(h.audits[0].action, 'TENANT_DELETED');
  await assert.rejects(h.ten.softDelete('a1', 't1', { reason: 'again', confirmSlug: 'acme' }), { name: 'ConflictException' });
  // nothing else can change a deleted company
  await assert.rejects(h.ten.suspend('a1', 't1', { reason: 'abc' }), { name: 'ConflictException' });
  await assert.rejects(h.ten.reactivate('a1', 't1', {}), { name: 'ConflictException' });
  await assert.rejects(h.ten.updateLicense('a1', 't1', { edition: 'FULL' }), { name: 'ConflictException' });
  await h.ten.restore('a1', 't1');
  assert.deepEqual([h.tenant.status, h.tenant.deletedAt, h.tenant.deletedReason], ['SUSPENDED', null, null]);
  assert.equal(h.audits.at(-1).action, 'TENANT_RESTORED');
  await assert.rejects(h.ten.restore('a1', 't1'), { name: 'ConflictException' });
});

test('company list hides deleted companies unless asked', async () => {
  let where;
  const { PlatformTenantsService } = loadTs('src/platform/platform-tenants.service.ts', { '@nestjs/common': nestCommon });
  const db = { tenant: { findMany: async (a) => { where = a.where; return []; } } };
  const svc = new PlatformTenantsService(db, {});
  await svc.list({}); assert.equal(where.deletedAt, null);
  await svc.list({ deleted: 'only' }); assert.deepEqual(where.deletedAt, { not: null });
});

// ---------- tenant API enforces the cutoffs ----------
function strategy(membership) {
  const stubs = { '@nestjs/common': nestCommon, '@nestjs/passport': { PassportStrategy: () => class { constructor() {} } }, 'passport-jwt': { ExtractJwt: { fromAuthHeaderAsBearerToken: () => null }, Strategy: class {} } };
  const { JwtStrategy } = loadTs('src/auth/jwt.strategy.ts', stubs);
  return new JwtStrategy({ get: () => GOOD_SECRET }, { tenantMembership: { findUnique: async () => membership } });
}
const base = () => ({ isActive: true, role: 'OWNER', sessionsRevokedAt: null, user: { isActive: true }, tenant: { status: 'ACTIVE', deletedAt: null, sessionsRevokedAt: null, subscriptionEndsAt: null, trialEndsAt: null, graceDays: 7 } });
const nowSec = () => Math.floor(Date.now() / 1000);

test('an access token issued before a sign-out is refused; a fresh one works', async () => {
  const m = base(); m.tenant.sessionsRevokedAt = new Date(Date.now() - 60_000);
  const s = strategy(m);
  const payload = { userId: 'u', tenantId: 't', role: 'OWNER' };
  await assert.rejects(s.validate({ ...payload, iat: nowSec() - 300 }), /session was ended/i);
  await assert.rejects(s.validate({ ...payload, iat: nowSec() - 60 }), /session was ended/i); // same second as the cutoff
  await assert.rejects(s.validate(payload), /session was ended/i); // no iat at all while a cutoff exists
  assert.equal((await s.validate({ ...payload, iat: nowSec() })).tenantId, 't');
  // a per-person cutoff works the same way
  const m2 = base(); m2.sessionsRevokedAt = new Date(Date.now() - 60_000);
  await assert.rejects(strategy(m2).validate({ ...payload, iat: nowSec() - 120 }), /session was ended/i);
});

test('a locked person and a deleted company cannot use an existing token', async () => {
  const payload = { userId: 'u', tenantId: 't', role: 'OWNER', iat: nowSec() };
  const locked = base(); locked.isActive = false;
  await assert.rejects(strategy(locked).validate(payload), { name: 'UnauthorizedException' });
  const del = base(); del.tenant.deletedAt = new Date();
  await assert.rejects(strategy(del).validate(payload), { name: 'UnauthorizedException' });
});

test('sign-in refuses a deleted company', () => {
  assert.match(read('src/auth/auth.service.ts'), /status: \{ in: \['TRIAL', 'ACTIVE'\] \}, deletedAt: null/);
});

// ---------- export ----------
test('export: allow-list, no secrets, batched, audited; owner only and rate limited', async () => {
  const { CompanyExportService, EXPORT_TABLES, clean, line } = loadTs('src/tenant/company-export.service.ts', { '@nestjs/common': nestCommon, stream: require('stream') });
  const names = EXPORT_TABLES.map(t => t.table);
  for (const banned of ['User', 'RefreshToken', 'PasswordResetToken', 'PlatformAdmin', 'PlatformAuditLog', 'Tenant']) assert.ok(!names.includes(banned), banned);
  assert.deepEqual(clean({ id: 1, name: 'x', passwordHash: 'h', totpSecret: 's', resetToken: 't', password: 'p' }), { id: 1, name: 'x' });
  assert.equal(line('Product', { id: 'p', qty: 5n }), '{"table":"Product","row":{"id":"p","qty":"5"}}\n');

  const audits = [], calls = [];
  const tenantDb = {
    runAudited: async (tid, uid, _w, spec) => { audits.push([tid, uid, spec.action]); },
    run: async (tid, work) => work(new Proxy({}, { get: (_t, delegate) => ({ findMany: async (a) => {
      calls.push([tid, delegate, a.where.tenantId]);
      if (delegate === 'tenantMembership') return [{ id: 'm1', role: 'OWNER', user: { email: 'o@x.test', firstName: 'O', lastName: 'W' } }];
      return delegate === 'product' ? [{ id: 'p1', name: 'Bread', passwordHash: 'leak' }] : [];
    } }) })),
  };
  const svc = new CompanyExportService(tenantDb);
  const stream = await svc.start('t1', 'u1');
  let text = ''; for await (const chunk of stream) text += chunk;
  assert.deepEqual(audits, [['t1', 'u1', 'COMPANY_EXPORTED']]);
  assert.ok(calls.every(c => c[0] === 't1' && c[2] === 't1'), 'every query is scoped to the company');
  assert.doesNotMatch(text, /leak|passwordHash/);
  const rows = text.trim().split('\n').map(l => JSON.parse(l));
  assert.equal(rows[0].export, 'AriesForge company data');
  assert.ok(rows.some(r => r.table === 'Product' && r.row.name === 'Bread'));
  assert.ok(rows.some(r => r.table === 'TenantMembership' && r.row.user.email === 'o@x.test'));
  assert.deepEqual(rows.at(-1), { end: true });
  const ctl = read('src/tenant/tenant.controller.ts');
  assert.match(ctl, /@Get\('export'\) @Roles\(UserRole\.OWNER\) @Throttle/);
  assert.match(ctl, /Cache-Control', 'no-store'/);
  // every tenant table is either exported or knowingly left out
  const schema = read('prisma/schema.prisma');
  const tenantModels = [...schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)].filter(m => /^\s*tenantId\s/m.test(m[2])).map(m => m[1]);
  const left = new Set(['TenantMembership', 'RefreshToken', 'AssistantJournalProposal', 'TenantAiUsage']);
  for (const m of tenantModels) assert.ok(names.includes(m) || left.has(m), `${m} is neither exported nor listed as left out`);
});

test('platform routes exist and share the platform guard', () => {
  const c = read('src/platform/platform.controller.ts');
  for (const r of ["tenants/:id/delete'", "tenants/:id/restore'", "tenants/:id/users'", "tenants/:id/sign-out'", "tenants/:id/users/:userId/sign-out'", "tenants/:id/users/:userId/lock'", "tenants/:id/users/:userId/unlock'"]) assert.ok(c.includes(`'${r}`), r);
  const lines = c.split('\n').filter(l => /@(Get|Post|Patch)\('(tenants|legal)/.test(l));
  assert.ok(lines.every(l => /PlatformJwtGuard/.test(l)), 'every operator route needs the platform login');
});

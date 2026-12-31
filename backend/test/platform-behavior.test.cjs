// Platform (SaaS owner) console: licensing rules, 2FA, login hardening, token isolation, tenant actions.
// Like security-behavior.test.cjs this EXECUTES the code with NestJS/Prisma/bcrypt stubbed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const DAY = 86_400_000;
const GOOD_SECRET = 'q7Zr2mPv9XsT4kLw8NbYc3HdFg6JuAe1RoI5tVxC0zMn';
const OTHER_SECRET = 'Hn8Vw3Qx7LbT1pYz5KcR9mGd2JfSe6UoA4iN0tXqWvBy';

// ---------- licence rules ----------
test('licence: trial, active, grace, expired, suspended, cancelled and open-ended', () => {
  const { evaluateLicense, clampGraceDays, isWithinLimit } = loadTs('src/common/license/license.ts');
  const now = new Date('2026-06-01T12:00:00Z');
  const ends = new Date(now.getTime() + 10 * DAY);
  assert.deepEqual(['TRIAL', true], [evaluateLicense({ status: 'TRIAL', trialEndsAt: ends }, now).state, evaluateLicense({ status: 'TRIAL', trialEndsAt: ends }, now).allowed]);
  assert.equal(evaluateLicense({ status: 'ACTIVE', subscriptionEndsAt: ends }, now).state, 'ACTIVE');
  // open-ended grants stay allowed
  assert.equal(evaluateLicense({ status: 'ACTIVE' }, now).allowed, true);
  assert.equal(evaluateLicense({ status: 'TRIAL', trialEndsAt: null }, now).allowed, true);
  // an ACTIVE tenant is judged by subscriptionEndsAt, not by an old trial date
  assert.equal(evaluateLicense({ status: 'ACTIVE', trialEndsAt: new Date(now.getTime() - 99 * DAY), subscriptionEndsAt: ends }, now).allowed, true);
  // ended 3 days ago, default 7-day grace -> still allowed but flagged GRACE
  const past3 = new Date(now.getTime() - 3 * DAY);
  const grace = evaluateLicense({ status: 'ACTIVE', subscriptionEndsAt: past3 }, now);
  assert.equal(grace.state, 'GRACE'); assert.equal(grace.allowed, true);
  // ended 8 days ago -> expired and blocked, with a message the API can return
  const expired = evaluateLicense({ status: 'ACTIVE', subscriptionEndsAt: new Date(now.getTime() - 8 * DAY) }, now);
  assert.equal(expired.state, 'EXPIRED'); assert.equal(expired.allowed, false); assert.match(expired.message, /expired/i);
  assert.match(evaluateLicense({ status: 'TRIAL', trialEndsAt: new Date(now.getTime() - 30 * DAY) }, now).message, /trial/i);
  // zero grace days: blocked the moment it ends
  assert.equal(evaluateLicense({ status: 'ACTIVE', subscriptionEndsAt: new Date(now.getTime() - 1000), graceDays: 0 }, now).allowed, false);
  assert.equal(evaluateLicense({ status: 'SUSPENDED' }, now).allowed, false);
  assert.equal(evaluateLicense({ status: 'CANCELLED', subscriptionEndsAt: ends }, now).allowed, false);
  assert.equal(clampGraceDays(undefined), 7); assert.equal(clampGraceDays(-5), 0); assert.equal(clampGraceDays(999), 60); assert.equal(clampGraceDays(3.9), 3);
  assert.equal(isWithinLimit(4, 5), true); assert.equal(isWithinLimit(5, 5), false); assert.equal(isWithinLimit(10_000, null), true); assert.equal(isWithinLimit(1, undefined), true);
});

// ---------- TOTP ----------
test('TOTP: RFC 6238 SHA-1 test vectors, drift window, single use, bad input', () => {
  const { verifyTotp, hotp, base32Decode, base32Encode, totpStep, generateTotpSecret, otpauthUri } = loadTs('src/common/security/totp.ts');
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(base32Decode(secret), Buffer.from('12345678901234567890'));
  // Appendix B vectors (last 6 of the 8-digit values)
  for (const [t, code] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [2000000000, '279037']]) {
    assert.equal(hotp(base32Decode(secret), Math.floor(t / 30)), code, `t=${t}`);
    assert.equal(verifyTotp(secret, code, t * 1000), Math.floor(t / 30));
  }
  // +/-1 step of clock drift is accepted, 2 steps is not
  const code = hotp(base32Decode(secret), 1000);
  assert.equal(verifyTotp(secret, code, 1001 * 30_000), 1000);
  assert.equal(verifyTotp(secret, code, 999 * 30_000), 1000);
  assert.equal(verifyTotp(secret, code, 1003 * 30_000), null);
  // a used step cannot be reused; a later one still works
  assert.equal(verifyTotp(secret, code, 1000 * 30_000, 1, 1000), null);
  assert.equal(verifyTotp(secret, code, 1000 * 30_000, 1, 999), 1000);
  for (const bad of ['', '12345', '1234567', 'abcdef', '12 456']) assert.equal(verifyTotp(secret, bad, 59_000), null, bad);
  assert.equal(verifyTotp('not base32 !!', '123456', 59_000), null);
  const s = generateTotpSecret(); assert.match(s, /^[A-Z2-7]{32}$/);
  assert.equal(totpStep(59_000), 1);
  assert.match(otpauthUri(s, 'a+b@x.com'), /^otpauth:\/\/totp\/AriesForge%20Platform:a%2Bb%40x\.com\?secret=[A-Z2-7]+&issuer=/);
});

// ---------- network allow-list + secrets ----------
test('IP allow-list and platform secret rules', () => {
  const { parseAllowedIps, ipAllowed } = loadTs('src/common/security/ip-allowlist.ts');
  assert.deepEqual(parseAllowedIps(' 1.2.3.4 , ,5.6.7.8'), ['1.2.3.4', '5.6.7.8']);
  assert.equal(ipAllowed([], '9.9.9.9'), true);
  assert.equal(ipAllowed(['1.2.3.4'], '::ffff:1.2.3.4'), true);
  assert.equal(ipAllowed(['1.2.3.4'], '1.2.3.5'), false);
  assert.equal(ipAllowed(['1.2.3.4'], undefined), false);
  const { assertPlatformJwtSecret } = loadTs('src/platform/platform-secret.ts');
  assert.equal(assertPlatformJwtSecret(OTHER_SECRET, GOOD_SECRET), OTHER_SECRET);
  assert.throws(() => assertPlatformJwtSecret(undefined, GOOD_SECRET), /not set/);
  assert.throws(() => assertPlatformJwtSecret(GOOD_SECRET, GOOD_SECRET), /must differ/);
  assert.throws(() => assertPlatformJwtSecret('short', GOOD_SECRET), /32/);
  assert.throws(() => assertPlatformJwtSecret('CHANGE_ME_generate_with_openssl_rand_base64_48', GOOD_SECRET), /placeholder/);
});

// ---------- platform login ----------
function loadAuth() {
  const bcrypt = { hashSync: () => 'DUMMY', compare: async (pw, hash) => hash === 'hash:' + pw };
  const mod = loadTs('src/platform/platform-auth.service.ts', { '@nestjs/common': nestCommon, bcrypt, './dto/platform-login.dto': {} });
  const totp = loadTs('src/common/security/totp.ts');
  const secret = totp.generateTotpSecret();
  const admin = { id: 'a1', email: 'owner@x.com', passwordHash: 'hash:correct horse', totpSecret: secret, lastTotpStep: null, isActive: true, failedLogins: 0, lockedUntil: null };
  const audits = [];
  const db = {
    platformAdmin: {
      findUnique: async ({ where }) => (where.email === admin.email ? { ...admin } : null),
      update: async ({ data }) => { if (data.failedLogins?.increment) admin.failedLogins += data.failedLogins.increment; else Object.assign(admin, data); return { failedLogins: admin.failedLogins }; },
      updateMany: async ({ where, data }) => {
        const ok = where.id === admin.id && (admin.lastTotpStep === null || admin.lastTotpStep < where.OR[1].lastTotpStep.lt);
        if (ok) Object.assign(admin, data); return { count: ok ? 1 : 0 };
      },
    },
  };
  const jwt = { sign: (payload, opts) => JSON.stringify({ payload, opts }) };
  const config = { get: (k) => ({ PLATFORM_JWT_EXPIRES_IN: '10m' })[k] };
  const auditSvc = { record: async (_c, e) => { audits.push(e); } };
  const svc = new mod.PlatformAuthService(db, jwt, config, auditSvc);
  const code = (offset = 0) => totp.hotp(totp.base32Decode(secret), totp.totpStep(Date.now()) + offset);
  return { svc, admin, audits, code, mod };
}

test('platform login: success issues a platform-typed token and consumes the code', async () => {
  const { svc, admin, audits, code } = loadAuth();
  const r = await svc.login({ email: ' Owner@X.com ', password: 'correct horse', totp: code() });
  const signed = JSON.parse(r.accessToken);
  assert.deepEqual(signed.payload, { typ: 'platform', adminId: 'a1' });
  assert.equal(signed.opts.expiresIn, '10m');
  assert.equal(audits.at(-1).action, 'PLATFORM_LOGIN');
  assert.ok(admin.lastTotpStep > 0);
  // the same code cannot be used again
  await assert.rejects(svc.login({ email: 'owner@x.com', password: 'correct horse', totp: code() }), /Invalid credentials/);
});

test('platform login: wrong password, wrong code, inactive and unknown accounts all look identical', async () => {
  const { svc, admin, audits, code } = loadAuth();
  await assert.rejects(svc.login({ email: 'owner@x.com', password: 'nope', totp: code() }), { message: 'Invalid credentials' });
  await assert.rejects(svc.login({ email: 'owner@x.com', password: 'correct horse', totp: '000000' }), { message: 'Invalid credentials' });
  await assert.rejects(svc.login({ email: 'ghost@x.com', password: 'whatever', totp: code() }), { message: 'Invalid credentials' });
  admin.isActive = false;
  await assert.rejects(svc.login({ email: 'owner@x.com', password: 'correct horse', totp: code() }), { message: 'Invalid credentials' });
  // failures are audited; the attacker-supplied email is never stored
  assert.ok(audits.length >= 4 && audits.every(a => a.action.startsWith('PLATFORM_LOGIN_FAILED')));
  assert.ok(!JSON.stringify(audits).includes('ghost@x.com'));
});

test('platform login: five failures lock the account, even for the right password and code', async () => {
  const { svc, admin, audits, code, mod } = loadAuth();
  for (let i = 0; i < mod.MAX_FAILED_LOGINS; i++) await assert.rejects(svc.login({ email: 'owner@x.com', password: 'bad', totp: '123456' }));
  assert.ok(admin.lockedUntil && admin.lockedUntil > new Date());
  assert.ok(audits.some(a => a.action === 'PLATFORM_ACCOUNT_LOCKED'));
  await assert.rejects(svc.login({ email: 'owner@x.com', password: 'correct horse', totp: code() }), { message: 'Invalid credentials' });
  // once the lock has passed the right credentials work again
  admin.lockedUntil = new Date(Date.now() - 1000);
  await svc.login({ email: 'owner@x.com', password: 'correct horse', totp: code() });
});

// ---------- platform token validation ----------
test('platform strategy: only typ=platform tokens of an active admin are accepted', async () => {
  const stubs = {
    '@nestjs/common': nestCommon,
    '@nestjs/passport': { PassportStrategy: () => class { constructor() {} } },
    'passport-jwt': { ExtractJwt: { fromAuthHeaderAsBearerToken: () => null }, Strategy: class {} },
  };
  const { PlatformJwtStrategy } = loadTs('src/platform/platform-jwt.strategy.ts', stubs);
  let admin = { id: 'a1', email: 'o@x.com', name: 'Owner', isActive: true };
  const db = { platformAdmin: { findUnique: async () => admin } };
  const config = { get: (k) => ({ PLATFORM_JWT_SECRET: OTHER_SECRET, JWT_SECRET: GOOD_SECRET })[k] };
  const s = new PlatformJwtStrategy(config, db);
  assert.deepEqual(await s.validate({ typ: 'platform', adminId: 'a1' }), { adminId: 'a1', email: 'o@x.com', name: 'Owner', typ: 'platform' });
  await assert.rejects(s.validate({ userId: 'u1', tenantId: 't1', role: 'OWNER' }), { name: 'UnauthorizedException' }); // a tenant-style payload
  await assert.rejects(s.validate({ typ: 'tenant', adminId: 'a1' }), { name: 'UnauthorizedException' });
  await assert.rejects(s.validate({ typ: 'platform' }), { name: 'UnauthorizedException' });
  admin = { ...admin, isActive: false };
  await assert.rejects(s.validate({ typ: 'platform', adminId: 'a1' }), /inactive/);
  admin = null;
  await assert.rejects(s.validate({ typ: 'platform', adminId: 'a1' }), { name: 'UnauthorizedException' });
  assert.throws(() => new PlatformJwtStrategy({ get: (k) => ({ PLATFORM_JWT_SECRET: GOOD_SECRET, JWT_SECRET: GOOD_SECRET })[k] }, db), /must differ/);
});

// ---------- tenant API enforces the licence ----------
test('tenant JwtStrategy rejects an expired subscription and still accepts one in grace', async () => {
  const stubs = {
    '@nestjs/common': nestCommon,
    '@nestjs/passport': { PassportStrategy: () => class { constructor() {} } },
    'passport-jwt': { ExtractJwt: { fromAuthHeaderAsBearerToken: () => null }, Strategy: class {} },
  };
  const { JwtStrategy } = loadTs('src/auth/jwt.strategy.ts', stubs);
  let tenant;
  const prisma = { tenantMembership: { findUnique: async () => ({ isActive: true, role: 'OWNER', user: { isActive: true }, tenant }) } };
  const s = new JwtStrategy({ get: () => GOOD_SECRET }, prisma);
  const payload = { userId: 'u', tenantId: 't', role: 'OWNER' };
  tenant = { status: 'ACTIVE', subscriptionEndsAt: new Date(Date.now() + DAY), trialEndsAt: null, graceDays: 7 };
  assert.equal((await s.validate(payload)).tenantId, 't');
  tenant = { status: 'ACTIVE', subscriptionEndsAt: new Date(Date.now() - 2 * DAY), trialEndsAt: null, graceDays: 7 };
  assert.equal((await s.validate(payload)).tenantId, 't');
  tenant = { status: 'ACTIVE', subscriptionEndsAt: new Date(Date.now() - 9 * DAY), trialEndsAt: null, graceDays: 7 };
  await assert.rejects(s.validate(payload), /expired/i);
  tenant = { status: 'TRIAL', subscriptionEndsAt: null, trialEndsAt: new Date(Date.now() - 20 * DAY), graceDays: 7 };
  await assert.rejects(s.validate(payload), /trial/i);
  tenant = { status: 'SUSPENDED', subscriptionEndsAt: null, trialEndsAt: null, graceDays: 7 };
  await assert.rejects(s.validate(payload), { name: 'UnauthorizedException' });
});

test('plan limits: user creation is refused at maxUsers and allowed when unlimited', async () => {
  const stubs = { '@nestjs/common': nestCommon, '@prisma/client': { UserRole: { OWNER: 'OWNER', ADMIN: 'ADMIN', MANAGER: 'MANAGER', ACCOUNTANT: 'ACCOUNTANT', STAFF: 'STAFF' } }, bcrypt: { hash: async () => 'h' } };
  const { UsersService } = loadTs('src/users/users.service.ts', stubs);
  let maxUsers = 2, members = 2, created = 0;
  const tx = {
    tenant: { findUnique: async () => ({ maxUsers }) },
    tenantMembership: { count: async () => members, create: async () => { created++; return { userId: 'n', role: 'STAFF' }; } },
    user: { findUnique: async () => null, create: async () => ({ id: 'n', email: 'n@x.com', firstName: 'N', lastName: 'X', isActive: true }) },
  };
  const svc = new UsersService({ runAudited: (_t, _a, work) => work(tx, { set() {} }) });
  const dto = { email: 'n@x.com', firstName: 'N', lastName: 'X', role: 'STAFF', initialPassword: 'pw' };
  await assert.rejects(svc.create('t', 'actor', 'OWNER', dto), /user limit/);
  assert.equal(created, 0);
  members = 1; await svc.create('t', 'actor', 'OWNER', dto); assert.equal(created, 1);
  maxUsers = null; members = 5000; await svc.create('t', 'actor', 'OWNER', dto); assert.equal(created, 2);
});

// ---------- tenant actions ----------
function loadTenants(initial) {
  const row = { id: 't1', name: 'Acme', slug: 'acme', status: 'ACTIVE', edition: 'STANDARD', baseCurrencyCode: 'NGN', trialEndsAt: null, subscriptionEndsAt: null, graceDays: 7, maxUsers: null, maxBranches: null, suspendedAt: null, suspendedReason: null, createdAt: new Date(), ...initial };
  const audits = []; let revoked = 0;
  const tx = {
    tenant: {
      findUnique: async ({ where }) => (where.id === 't1' ? { ...row } : null),
      update: async ({ data }) => { Object.assign(row, data); return { ...row }; },
    },
    refreshToken: { updateMany: async () => { revoked++; return { count: 3 }; } },
  };
  const db = { $transaction: async (fn) => fn(tx), tenant: tx.tenant };
  const audit = { record: async (_c, e) => { audits.push(e); } };
  const { PlatformTenantsService } = loadTs('src/platform/platform-tenants.service.ts', { '@nestjs/common': nestCommon });
  return { svc: new PlatformTenantsService(db, audit), row, audits, revokedCount: () => revoked };
}

test('suspend: blocks the tenant, revokes sessions, records who/why; repeats are rejected', async () => {
  const { svc, row, audits, revokedCount } = loadTenants();
  const out = await svc.suspend('admin1', 't1', { reason: '  Unpaid invoice  ' });
  assert.equal(row.status, 'SUSPENDED'); assert.equal(row.suspendedReason, 'Unpaid invoice'); assert.ok(row.suspendedAt);
  assert.equal(out.license.allowed, false); assert.equal(revokedCount(), 1);
  assert.deepEqual([audits[0].action, audits[0].adminId, audits[0].targetTenantId, audits[0].metadata.reason], ['TENANT_SUSPENDED', 'admin1', 't1', 'Unpaid invoice']);
  await assert.rejects(svc.suspend('admin1', 't1', { reason: 'again' }), { name: 'ConflictException' });
  await assert.rejects(svc.suspend('admin1', 'missing', { reason: 'abc' }), { name: 'NotFoundException' });
});

test('reactivate: only from SUSPENDED, clears the suspension', async () => {
  const { svc, row, audits } = loadTenants();
  await assert.rejects(svc.reactivate('a', 't1', {}), { name: 'ConflictException' });
  Object.assign(row, { status: 'SUSPENDED', suspendedReason: 'x', suspendedAt: new Date() });
  const out = await svc.reactivate('a', 't1', {});
  assert.deepEqual([row.status, row.suspendedReason, row.suspendedAt, out.license.allowed], ['ACTIVE', null, null, true]);
  assert.equal(audits.at(-1).action, 'TENANT_REACTIVATED');
  Object.assign(row, { status: 'SUSPENDED' });
  await svc.reactivate('a', 't1', { status: 'TRIAL' }); assert.equal(row.status, 'TRIAL');
});

test('licence update: validates, records only real changes, cannot bypass suspension, cancel revokes sessions', async () => {
  const { svc, row, audits, revokedCount } = loadTenants({ maxUsers: 5 });
  await assert.rejects(svc.updateLicense('a', 't1', {}), { name: 'UnprocessableEntityException' });
  await assert.rejects(svc.updateLicense('a', 't1', { note: 'only a note' }), { name: 'UnprocessableEntityException' });
  const end = '2027-01-31T00:00:00.000Z';
  const out = await svc.updateLicense('a', 't1', { edition: 'FULL', subscriptionEndsAt: end, maxUsers: 5, maxBranches: null, note: ' paid 12 months ' });
  assert.equal(row.edition, 'FULL'); assert.equal(row.subscriptionEndsAt.toISOString(), end); assert.equal(out.license.endsAt.toISOString(), end);
  const rec = audits.at(-1);
  assert.equal(rec.action, 'TENANT_LICENSE_UPDATED');
  assert.deepEqual(Object.keys(rec.metadata.changes).sort(), ['edition', 'subscriptionEndsAt']); // maxUsers/maxBranches unchanged -> not logged
  assert.equal(rec.metadata.note, 'paid 12 months');
  await svc.updateLicense('a', 't1', { subscriptionEndsAt: null, maxUsers: null });
  assert.equal(row.subscriptionEndsAt, null); assert.equal(row.maxUsers, null);
  await svc.updateLicense('a', 't1', { status: 'CANCELLED' });
  assert.equal(revokedCount(), 1);
  Object.assign(row, { status: 'SUSPENDED' });
  await assert.rejects(svc.updateLicense('a', 't1', { status: 'ACTIVE' }), /reactivate/);
  await assert.rejects(svc.updateLicense('a', 'missing', { edition: 'LITE' }), { name: 'NotFoundException' });
});

// ---------- structure: isolation between tenant and platform worlds ----------
test('structure: platform routes are guarded, and the two worlds share no credentials or modules', () => {
  const ctl = read('src/platform/platform.controller.ts');
  assert.match(ctl, /@UseGuards\(PlatformNetworkGuard\)\s*\nexport class PlatformController/);
  const routes = [...ctl.matchAll(/@(Get|Post|Patch|Delete|Put)\('([^']+)'\)([^\n]*)/g)];
  assert.ok(routes.length >= 8);
  for (const [, verb, route, rest] of routes) {
    if (route === 'auth/login') { assert.match(rest, /Throttle/); continue; }
    assert.match(rest, /@UseGuards\(PlatformJwtGuard\)/, `${verb} ${route} must require a platform token`);
  }
  assert.doesNotMatch(ctl, /JwtAuthGuard|TenantGuard|TenantPrismaService|@Roles\(/);
  const mod = read('src/platform/platform.module.ts').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(mod, /AuthModule|@Global/);
  assert.match(read('src/app.module.ts'), /PlatformModule/);
  // PlatformPrismaService must not leak into tenant code
  const walk = (d) => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
  for (const f of walk('src').filter(f => f.endsWith('.ts') && !f.startsWith('src/platform/') && f !== 'src/database/platform-prisma.service.ts')) {
    assert.doesNotMatch(read(f), /PlatformPrismaService|platformAdmin|platformAuditLog/, `${f} must not touch platform data`);
  }
  // tenant strategy still demands tenant claims, platform strategy demands typ=platform
  assert.match(read('src/auth/jwt.strategy.ts'), /!payload\.userId \|\| !payload\.tenantId/);
  assert.match(read('src/platform/platform-jwt.strategy.ts'), /payload\.typ !== 'platform'/);
  assert.match(read('src/platform/platform-jwt.strategy.ts'), /'platform-jwt'/);
});

test('schema + migration: licensing columns, platform tables and the append-only audit triggers', () => {
  const schema = read('prisma/schema.prisma');
  for (const f of ['edition', 'trialEndsAt', 'subscriptionEndsAt', 'graceDays', 'maxUsers', 'maxBranches', 'suspendedReason']) assert.match(schema, new RegExp(`^\\s+${f}\\s`, 'm'), f);
  assert.match(schema, /^enum TenantEdition \{\s*LITE\s*STANDARD\s*FULL\s*\}/m);
  assert.match(schema, /^model PlatformAdmin \{/m); assert.match(schema, /^model PlatformAuditLog \{/m);
  assert.match(schema, /totpSecret\s+String/);
  const sql = read('prisma/migrations/0012_platform_audit_guards/migration.sql');
  for (const t of ['BEFORE UPDATE', 'BEFORE DELETE', 'BEFORE TRUNCATE']) assert.match(sql, new RegExp(t));
  assert.doesNotMatch(sql, /^\s*CREATE\s+(TABLE|TYPE)\b/im);
  assert.match(read('.env.example'), /^PLATFORM_DATABASE_URL=/m);
  assert.match(read('.env.example'), /^PLATFORM_JWT_SECRET=/m);
});

test('company detail returns customer-assistant message and token usage for the platform console', async () => {
  const { PlatformTenantsService } = loadTs('src/platform/platform-tenants.service.ts', { '@nestjs/common': nestCommon });
  const tenant = { id: 't1', name: 'Acme', slug: 'acme', status: 'ACTIVE', edition: 'STANDARD', baseCurrencyCode: 'NGN', trialEndsAt: null, subscriptionEndsAt: null, graceDays: 7, maxUsers: null, maxBranches: null, suspendedAt: null, suspendedReason: null, createdAt: new Date(), assistantEnabled: true, assistantOwnerEnabled: false, assistantMonthlyMessages: null };
  const db = {
    tenant: { findUnique: async () => tenant },
    tenantMembership: { count: async () => 3, findFirst: async () => null },
    branch: { count: async () => 2 },
    tenantCountry: { findMany: async () => [] },
    tenantAiUsage: { findFirst: async () => ({ messages: 17, inputTokens: 1200, outputTokens: 340 }) },
  };
  const svc = new PlatformTenantsService(db, {});
  const result = await svc.get('t1');
  assert.deepEqual(result.assistant, { enabled: true, ownerEnabled: false, used: 17, limit: null, inputTokens: 1200, outputTokens: 340 });
});

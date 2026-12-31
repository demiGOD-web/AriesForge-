// Behavioural tests: these EXECUTE the patched code (with NestJS/Prisma/bcrypt stubbed),
// unlike the regex-over-source checks in the other test files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');

// ---------- trust proxy ----------
test('trust proxy: one hop in production, none elsewhere, env override validated', () => {
  const { resolveTrustProxy } = loadTs('src/common/security/trust-proxy.ts');
  assert.equal(resolveTrustProxy({ NODE_ENV: 'production' }), 1);
  assert.equal(resolveTrustProxy({ NODE_ENV: 'development' }), false);
  assert.equal(resolveTrustProxy({}), false);
  assert.equal(resolveTrustProxy({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '0' }), false);
  assert.equal(resolveTrustProxy({ NODE_ENV: 'production', TRUST_PROXY_HOPS: '2' }), 2);
  assert.throws(() => resolveTrustProxy({ TRUST_PROXY_HOPS: 'true' }), /integer/);
  assert.throws(() => resolveTrustProxy({ TRUST_PROXY_HOPS: '-1' }), /integer/);
  assert.throws(() => resolveTrustProxy({ TRUST_PROXY_HOPS: '99' }), /above 5/);
});

test('main.ts applies trust proxy and nginx overwrites X-Forwarded-For', () => {
  const main = fs.readFileSync(path.join(root, 'src/main.ts'), 'utf8');
  assert.match(main, /resolveTrustProxy\(process\.env\)/);
  assert.match(main, /app\.set\('trust proxy', trustProxy\)/);
  const nginx = fs.readFileSync(path.join(root, 'deploy/ariesforge-api.nginx.conf'), 'utf8');
  assert.match(nginx, /proxy_set_header X-Forwarded-For \$remote_addr;/);
  assert.doesNotMatch(nginx, /proxy_add_x_forwarded_for/);
});

// ---------- JWT secret ----------
test('JWT secret: the shipped .env.example placeholder is rejected', () => {
  const { assertStrongJwtSecret } = loadTs('src/common/security/jwt-secret.ts');
  const env = fs.readFileSync(path.join(root, '.env.example'), 'utf8');
  const placeholder = env.match(/^JWT_SECRET="([^"]+)"/m)[1];
  assert.ok(placeholder.length >= 32, 'placeholder passes the old length-only check');
  assert.throws(() => assertStrongJwtSecret(placeholder), /placeholder/);
  assert.throws(() => assertStrongJwtSecret(undefined), /not set/);
  assert.throws(() => assertStrongJwtSecret('short'), /32/);
  assert.throws(() => assertStrongJwtSecret('a'.repeat(48)), /variety/);
  const good = 'q7Zr2mPv9XsT4kLw8NbYc3HdFg6JuAe1RoI5tVxC0zMn';
  assert.equal(assertStrongJwtSecret(good), good);
});

// ---------- readiness script ----------
function runReadiness(jwt) {
  const env = { PATH: process.env.PATH, DATABASE_URL: 'postgresql://a', DIRECT_URL: 'postgresql://b', AUTH_DATABASE_URL: 'postgresql://c', PLATFORM_DATABASE_URL: 'postgresql://d', PLATFORM_JWT_SECRET: 'Hn8Vw3Qx7LbT1pYz5KcR9mGd2JfSe6UoA4iN0tXqWvBy', APP_PUBLIC_URL: 'https://app.test', PASSWORD_RESET_DELIVERY_URL: 'https://mail.test', PASSWORD_RESET_DELIVERY_SECRET: 'x', NODE_ENV: 'production' };
  if (jwt !== undefined) env.JWT_SECRET = jwt;
  return spawnSync('bash', [path.join(root, 'scripts/production-readiness.sh')], { env, encoding: 'utf8' });
}
test('production-readiness.sh: no bad-substitution crash; rejects weak secrets; accepts a good one', () => {
  for (const [label, jwt, expect] of [['unset', undefined, /MISSING: JWT_SECRET/], ['short', 'abc', /at least 32/], ['placeholder', 'REPLACE_WITH_A_LONG_RANDOM_SECRET', /placeholder/], ['low variety', 'ab'.repeat(24), /variety/]]) {
    const r = runReadiness(jwt);
    assert.doesNotMatch(r.stderr, /bad substitution/, label);
    assert.notEqual(r.status, 0, label);
    assert.match(r.stdout, expect, label);
  }
  const ok = runReadiness('q7Zr2mPv9XsT4kLw8NbYc3HdFg6JuAe1RoI5tVxC0zMn');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
});

// ---------- timing helper ----------
test('withMinDuration holds fast and failing work to the floor, never delays slow work', async () => {
  const { withMinDuration } = loadTs('src/common/security/timing.ts');
  let t = Date.now(); await withMinDuration(120, async () => 'x'); assert.ok(Date.now() - t >= 115);
  t = Date.now(); await assert.rejects(withMinDuration(120, async () => { throw new Error('boom'); }), /boom/); assert.ok(Date.now() - t >= 115);
  t = Date.now(); await withMinDuration(20, () => new Promise(r => setTimeout(r, 80))); assert.ok(Date.now() - t < 140);
});

// ---------- AuthService ----------
function loadAuth() {
  const hashCosts = []; const compared = [];
  const bcrypt = { hashSync: (_p, cost) => { hashCosts.push(cost); return `hash-cost-${cost}`; }, hash: async (_p, cost) => { hashCosts.push(cost); return `hash-cost-${cost}`; }, compare: async (_p, h) => { compared.push(h); return false; } };
  const stubs = { '@nestjs/common': nestCommon, '@nestjs/config': {}, '@nestjs/jwt': {}, '@prisma/client': { UserRole: { OWNER: 'OWNER' } }, bcrypt };
  const { AuthService } = loadTs('src/auth/auth.service.ts', stubs);
  return { AuthService, hashCosts, compared };
}
test('login: unknown account is compared against a dummy hash at the SAME cost as real hashes', async () => {
  const { AuthService, hashCosts, compared } = loadAuth();
  const { BCRYPT_COST } = loadTs('src/common/security/password.ts');
  const prisma = { tenantMembership: { findFirst: async () => null } };
  const svc = new AuthService(prisma, {}, { get: () => undefined }, {});
  await assert.rejects(svc.login({ email: 'nobody@x.test', password: 'whatever-long-pw', tenantSlug: 'acme' }), /Invalid email, password or company/);
  assert.deepEqual(hashCosts, [BCRYPT_COST]);
  assert.deepEqual(compared, [`hash-cost-${BCRYPT_COST}`]);
});
test('forgot-password: same body and similar latency for known/unknown email; delivery not awaited', async () => {
  const { AuthService } = loadAuth();
  let sendCalled = 0;
  const user = { id: 'u1', email: 'real@x.test', isActive: true };
  const tx = { passwordResetToken: { updateMany: async () => ({}), create: async () => ({}) } };
  const prisma = { user: { findUnique: async ({ where }) => (where.email === 'real@x.test' ? user : null) }, $transaction: async fn => fn(tx) };
  const delivery = { sendReset: () => { sendCalled++; return new Promise(() => {}); } }; // never settles
  const svc = new AuthService(prisma, {}, { get: () => undefined }, delivery);
  const time = async (email) => { const t = Date.now(); const body = await svc.requestPasswordReset(email); return { ms: Date.now() - t, body }; };
  const known = await time('real@x.test'); const unknown = await time('ghost@x.test');
  assert.deepEqual(known.body, unknown.body);
  assert.equal(sendCalled, 1);
  assert.ok(known.ms >= 390 && unknown.ms >= 390, `floor not applied: ${known.ms}/${unknown.ms}`);
  assert.ok(Math.abs(known.ms - unknown.ms) < 120, `timing differs: ${known.ms}/${unknown.ms}`);
});

// ---------- JwtStrategy ----------
function loadStrategy() {
  const stubs = { '@nestjs/common': nestCommon, '@nestjs/config': {}, '@nestjs/passport': { PassportStrategy: () => class { constructor(o) { this.opts = o; } } }, 'passport-jwt': { ExtractJwt: { fromAuthHeaderAsBearerToken: () => () => null }, Strategy: class {} } };
  return loadTs('src/auth/jwt.strategy.ts', stubs).JwtStrategy;
}
const GOOD_SECRET = 'q7Zr2mPv9XsT4kLw8NbYc3HdFg6JuAe1RoI5tVxC0zMn';
test('JwtStrategy: refuses a placeholder secret at construction', () => {
  const S = loadStrategy();
  assert.throws(() => new S({ get: () => 'REPLACE_WITH_A_LONG_RANDOM_SECRET' }, {}), /placeholder/);
});
test('JwtStrategy: uses the injected bootstrap client, selects no password hash, enforces status and role', async () => {
  const S = loadStrategy(); let seenArgs;
  const row = { isActive: true, role: 'ACCOUNTANT', user: { isActive: true }, tenant: { status: 'ACTIVE' } };
  let current = row;
  const prisma = { tenantMembership: { findUnique: async a => { seenArgs = a; return current; } } };
  const s = new S({ get: () => GOOD_SECRET }, prisma);
  const claims = { userId: 'u', tenantId: 't', role: 'ACCOUNTANT' };
  assert.deepEqual(await s.validate(claims), claims);
  assert.ok(!JSON.stringify(seenArgs).includes('passwordHash'));
  assert.equal(seenArgs.include, undefined, 'must use select, not include of whole user/tenant rows');
  await assert.rejects(s.validate({ ...claims, role: 'OWNER' }), /no longer current/);
  current = { ...row, tenant: { status: 'SUSPENDED' } }; await assert.rejects(s.validate(claims), /inactive/);
  current = { ...row, user: { isActive: false } }; await assert.rejects(s.validate(claims), /inactive/);
  current = null; await assert.rejects(s.validate(claims), /inactive/);
});

// ---------- Payroll ----------
function loadPayroll() {
  class Decimal { constructor(v) { this.v = Number(v); } add(o) { return new Decimal(this.v + Number(o.v ?? o)); } sub(o) { return new Decimal(this.v - Number(o.v ?? o)); } }
  const stubs = { '@nestjs/common': nestCommon, '@prisma/client': { Prisma: { Decimal }, PayrollLineType: {} }, '../database/tenant-prisma.service': { TenantPrismaService: class {} } };
  return loadTs('src/payroll/payroll.service.ts', stubs).PayrollService;
}
function payrollHarness(run, updateCount = 1) {
  const audits = []; const updates = [];
  const tx = { payrollRun: { findFirst: async () => run, updateMany: async a => { updates.push(a); return { count: updateCount }; }, findFirstOrThrow: async () => ({ ...run, status: 'AFTER' }) }, auditLog: { create: async a => { audits.push(a.data); return {}; } } };
  const PayrollService = loadPayroll();
  return { svc: new PayrollService({ run: (_t, fn) => fn(tx) }), audits, updates };
}
test('payroll cancel: DRAFT -> CANCELLED atomically with audit', async () => {
  const { svc, audits, updates } = payrollHarness({ id: 'r1', status: 'DRAFT', runNumber: 'PAY-1', createdBy: 'u1' });
  await svc.cancel('t1', 'u2', 'r1');
  assert.equal(updates[0].where.status, 'DRAFT'); assert.equal(updates[0].data.status, 'CANCELLED');
  assert.equal(audits[0].action, 'PAYROLL_RUN_CANCELLED'); assert.equal(audits[0].actorUserId, 'u2');
});
test('payroll cancel: refuses non-draft, missing, and concurrently-changed runs (no audit written)', async () => {
  for (const status of ['APPROVED', 'PAID', 'CANCELLED']) {
    const { svc, audits } = payrollHarness({ id: 'r1', status, runNumber: 'x', createdBy: 'u1' });
    await assert.rejects(svc.cancel('t1', 'u2', 'r1'), /Only draft/); assert.equal(audits.length, 0);
  }
  await assert.rejects(payrollHarness(null).svc.cancel('t1', 'u2', 'r1'), /not found/);
  const raced = payrollHarness({ id: 'r1', status: 'DRAFT', runNumber: 'x', createdBy: 'u1' }, 0);
  await assert.rejects(raced.svc.cancel('t1', 'u2', 'r1'), /concurrently/); assert.equal(raced.audits.length, 0);
});
test('payroll separation of duties: creator cannot approve; creator/approver cannot pay', async () => {
  await assert.rejects(payrollHarness({ id: 'r', status: 'DRAFT', createdBy: 'u1' }).svc.approve('t', 'u1', 'r'), /creator cannot approve/);
  await assert.rejects(payrollHarness({ id: 'r', status: 'APPROVED', createdBy: 'u1', approvedBy: 'u2' }).svc.markPaid('t', 'u2', 'r'), /cannot pay/);
  await assert.rejects(payrollHarness({ id: 'r', status: 'APPROVED', createdBy: 'u1', approvedBy: 'u2' }).svc.markPaid('t', 'u1', 'r'), /cannot pay/);
  const ok = payrollHarness({ id: 'r', status: 'APPROVED', createdBy: 'u1', approvedBy: 'u2' }); await ok.svc.markPaid('t', 'u3', 'r'); assert.equal(ok.updates[0].data.status, 'PAID');
});
test('payroll routes: run lines (per-employee pay) are not readable or creatable by MANAGER', () => {
  const c = fs.readFileSync(path.join(root, 'src/payroll/payroll.controller.ts'), 'utf8');
  const line = re => c.split('\n').find(l => re.test(l));
  assert.doesNotMatch(line(/@Get\('runs'\)/), /MANAGER/);
  assert.doesNotMatch(line(/@Post\('runs'\)/), /MANAGER/);
  assert.match(line(/runs\/:id\/cancel/), /OWNER, UserRole\.ADMIN, UserRole\.ACCOUNTANT/);
  assert.doesNotMatch(line(/runs\/:id\/cancel/), /MANAGER/);
});

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const migDir = path.join(root, 'prisma/migrations');
const CREATES = /^\s*CREATE\s+(TABLE|TYPE)\b/im;
const dirs = fs.readdirSync(migDir, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name).sort();

test('every executable migration folder contains migration.sql and a lock file exists', () => {
  assert.ok(fs.existsSync(path.join(migDir, 'migration_lock.toml')));
  for (const d of dirs) assert.ok(fs.existsSync(path.join(migDir, d, 'migration.sql')), `${d} has no migration.sql`);
});
test('only 0000_baseline may create tables/enums (anything else collides with the generated baseline)', () => {
  for (const d of dirs.filter(x => x !== '0000_baseline')) {
    assert.doesNotMatch(fs.readFileSync(path.join(migDir, d, 'migration.sql'), 'utf8'), CREATES, `${d} would collide with the baseline`);
  }
});
test('tables from the superseded migrations are all defined in schema.prisma (so the baseline covers them)', () => {
  const schema = fs.readFileSync(path.join(root, 'prisma/schema.prisma'), 'utf8');
  const sup = path.join(root, 'prisma/docs/superseded-by-baseline');
  let found = 0;
  for (const d of fs.readdirSync(sup)) {
    const sql = fs.readFileSync(path.join(sup, d, 'migration.sql'), 'utf8');
    for (const m of sql.matchAll(/CREATE TABLE (?:IF NOT EXISTS )?"([A-Za-z]+)"/g)) { found++; assert.match(schema, new RegExp(`^model ${m[1]} `, 'm'), `${m[1]} missing from schema`); }
  }
  assert.ok(found >= 6);
});
function sandbox(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mig-'));
  fs.mkdirSync(path.join(dir, 'scripts')); fs.mkdirSync(path.join(dir, 'prisma/migrations'), { recursive: true });
  for (const s of ['generate-baseline.sh', 'db-readiness.sh']) fs.copyFileSync(path.join(root, 'scripts', s), path.join(dir, 'scripts', s));
  fs.writeFileSync(path.join(dir, 'prisma/schema.prisma'), 'model X { id String @id }\n');
  for (const [p, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true }); fs.writeFileSync(path.join(dir, p), c); }
  return dir;
}
const run = (dir, script, env = {}) => spawnSync('bash', [path.join(dir, 'scripts', script)], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
test('generate-baseline.sh refuses when another migration creates tables', () => {
  const dir = sandbox({ 'prisma/migrations/0012_x/migration.sql': 'CREATE TABLE "Foo" (id int);' });
  const r = run(dir, 'generate-baseline.sh');
  assert.equal(r.status, 1); assert.match(r.stderr, /collide with the baseline/);
});
test('db-readiness.sh: blocks on missing baseline and on conflicting migrations, passes when clean', () => {
  const env = { DATABASE_URL: 'x', DIRECT_URL: 'y' };
  let r = run(sandbox({ 'prisma/migrations/0010_g/migration.sql': 'CREATE TRIGGER t;' }), 'db-readiness.sh', env);
  assert.equal(r.status, 1); assert.match(r.stdout, /MISSING: generated/);
  r = run(sandbox({ 'prisma/migrations/0000_baseline/migration.sql': 'CREATE TABLE "A" (id int);', 'prisma/migrations/0013_z/migration.sql': 'CREATE TABLE "B" (id int);' }), 'db-readiness.sh', env);
  assert.equal(r.status, 1); assert.match(r.stdout, /CONFLICT: .*0013_z/);
  r = run(sandbox({ 'prisma/migrations/0000_baseline/migration.sql': 'CREATE TABLE "A" (id int);', 'prisma/migrations/0010_g/migration.sql': 'CREATE TRIGGER t;' }), 'db-readiness.sh', env);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

// ---- RLS template must stay in sync with the schema (single source of truth) ----
test('RLS: one template file; it covers every tenantId model except the auth-plane RefreshToken', () => {
  assert.ok(!fs.existsSync(path.join(root, 'prisma/rls')), 'legacy prisma/rls copy must not return');
  const sql = fs.readFileSync(path.join(root, 'prisma/security/rls-template/tenant_policies.sql'), 'utf8');
  const listed = new Set([...sql.match(/ARRAY\[([\s\S]*?)\]\s*LOOP/)[1].matchAll(/'([A-Za-z]+)'/g)].map(m => m[1]));
  const schema = fs.readFileSync(path.join(root, 'prisma/schema.prisma'), 'utf8');
  const expected = [...schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)].filter(m => /^\s*tenantId\s+String/m.test(m[2])).map(m => m[1]).filter(n => n !== 'RefreshToken');
  for (const model of expected) assert.ok(listed.has(model), `${model} has a tenantId but no RLS policy`);
  for (const name of listed) assert.ok(expected.includes(name), `${name} is in the RLS list but is not a tenant table in the schema`);
  assert.ok(!listed.has('RefreshToken'));
  assert.doesNotMatch(sql, /CREATE TRIGGER payroll_(run|line)_immutable/, 'payroll triggers belong to migration 0010 only');
});

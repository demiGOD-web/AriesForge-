const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
test('password reset tokens are stored hashed and claimed once', () => {
  const service = read('src/auth/auth.service.ts');
  assert.match(service, /hashRefreshToken\(raw\)/);
  assert.match(service, /usedAt: null, expiresAt: \{ gt: now \}/);
  assert.match(service, /claimed\.count !== 1/);
});
test('password changes and resets revoke all refresh sessions', () => {
  const service = read('src/auth/auth.service.ts');
  assert.ok((service.match(/refreshToken\.updateMany\(\{ where: \{ userId/g) || []).length >= 2);
});
test('access token claims remain minimal', () => {
  const service = read('src/auth/auth.service.ts');
  assert.match(service, /const payload = \{ userId, tenantId, role \}/);
});
test('tenant context is transaction local and sourced by caller', () => {
  const service = read('src/database/tenant-prisma.service.ts');
  assert.match(service, /set_config\('app\.tenant_id', \$\{tenantId\}, true\)/);
});
test('production bootstrap URL is mandatory and not service role', () => {
  const service = read('src/database/bootstrap-prisma.service.ts');
  assert.match(service, /AUTH_DATABASE_URL/);
  assert.match(service, /required in production/);
  const role = read('prisma/roles/bootstrap-role.template.sql');
  assert.match(role, /NOBYPASSRLS/);
});
test('tenant RLS template covers new AP and bank models', () => {
  const sql = read('prisma/security/rls-template/tenant_policies.sql');
  for (const model of ['SupplierInvoice','SupplierPayment','BankAccount','BankTransaction']) assert.ok(sql.includes(`'${model}'`));
});
test('password reset delivery never logs raw token', () => {
  const delivery = read('src/auth/password-delivery.service.ts');
  assert.doesNotMatch(delivery, /console\.(log|info|debug)/);
});

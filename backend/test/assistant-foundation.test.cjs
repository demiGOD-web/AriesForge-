const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

test('customer assistant is registered separately and protected by tenant JWT guards', () => {
  const app = read('src/app.module.ts');
  assert.match(app, /AssistantModule/);
  const ctl = read('src/assistant/assistant.controller.ts');
  assert.match(ctl, /@UseGuards\(JwtAuthGuard,\s*TenantGuard,\s*RolesGuard\)/);
  assert.match(ctl, /@Get\('status'\)/);
  assert.match(ctl, /@Post\('chat'\)\s*@Throttle/);
  assert.doesNotMatch(ctl, /PlatformJwtGuard|PlatformNetworkGuard/);
});

test('customer assistant uses only verified principal tenant context and never accepts tenantId from model input', () => {
  const svc = read('src/assistant/assistant.service.ts');
  assert.match(svc, /this\.db\.run\(principal\.tenantId/);
  assert.match(svc, /ASSISTANT_SYSTEM_PROMPT\(principal\.role\)/);
  assert.doesNotMatch(svc, /input\.tenantId|o\.tenantId|PlatformPrismaService|PlatformAi/);
});

test('assistant usage is tenant-scoped, unique per month, and included in RLS template', () => {
  const schema = read('prisma/schema.prisma');
  assert.match(schema, /^model TenantAiUsage \{/m);
  assert.match(schema, /@@unique\(\[tenantId, month\]\)/);
  const rls = read('prisma/security/rls-template/tenant_policies.sql');
  assert.match(rls, /'TenantAiUsage'/);
  const baseline = read('prisma/migrations/0000_baseline/migration.sql');
  assert.match(baseline, /CREATE TABLE "TenantAiUsage"/);
});

test('assistant logs only counts and token usage, not conversation text', () => {
  const svc = read('src/assistant/assistant.service.ts');
  assert.match(svc, /action: 'ASSISTANT_CHAT'/);
  assert.match(svc, /inputTokens, outputTokens/);
  assert.doesNotMatch(svc, /metadata:\s*\{[^}]*messages\s*:\s*messages|metadata:\s*\{[^}]*reply/);
});

test('help content is role filtered and contains steps', () => {
  const help = JSON.parse(read('src/assistant/help/help.json'));
  assert.ok(help.length >= 10);
  for (const entry of help) {
    assert.ok(entry.id && entry.title && entry.steps.length);
    assert.ok(entry.roles.every(r => ['OWNER','ADMIN','MANAGER','ACCOUNTANT','STAFF'].includes(r)));
  }
});

test('owner assistant switch is OWNER-only, tenant-principal scoped and audited', () => {
  const controller=read('src/tenant/tenant.controller.ts');
  const service=read('src/tenant/tenant.service.ts');
  assert.match(controller,/@Post\('assistant'\)\s*@Roles\(UserRole\.OWNER\)/);
  assert.match(controller,/setAssistantOwnerEnabled\(p\.tenantId, p\.userId, dto\.enabled\)/);
  assert.match(service,/runAudited\(tenantId, userId/);
  assert.match(service,/assistantOwnerEnabled: enabled/);
  assert.doesNotMatch(controller,/dto\.tenantId|body\.tenantId/);
});

test('platform assistant switch is guarded and its company lookup exposes usage and allowance only', () => {
  const tenants=read('src/platform/platform-tenants.service.ts');
  const ai=read('src/platform/ai/ai.service.ts');
  assert.match(tenants,/async updateAssistant/);
  assert.match(tenants,/action:'TENANT_ASSISTANT_UPDATED'/);
  assert.match(ai,/assistant:\s*\{ enabled: !!t\.assistant\?\.enabled, used: Number\(t\.assistant\?\.used \|\| 0\), limit:/);
  assert.doesNotMatch(ai,/owner\.email|owner\.firstName|owner\.lastName/);
});

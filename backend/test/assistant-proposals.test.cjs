const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

test('Stage 4 proposal schema is tenant scoped, expiring and single-use', () => {
  const schema = read('prisma/schema.prisma');
  assert.match(schema, /enum AssistantJournalProposalStatus[\s\S]*?PENDING[\s\S]*?APPROVED[\s\S]*?REJECTED[\s\S]*?EXPIRED/);
  assert.match(schema, /model AssistantJournalProposal[\s\S]*?@@unique\(\[tenantId, journalEntryId\]\)/);
  assert.match(schema, /expiresAt\s+DateTime/);
});

test('Stage 4 proposal service enforces role, proposer separation, expiry and atomic claim', () => {
  const source = read('src/assistant/proposals.service.ts');
  assert.match(source, /OWNER, UserRole\.ADMIN, UserRole\.ACCOUNTANT/);
  assert.match(source, /proposal\.proposerUserId === p\.userId/);
  assert.match(source, /status: 'PENDING', expiresAt: \{ gt: new Date\(\) \}, proposerUserId: \{ not: p\.userId \}/);
  assert.match(source, /claimed\.count !== 1/);
  assert.match(source, /status: 'EXPIRED'/);
});

test('Stage 4 approval reuses accounting journal creation and never posts', () => {
  const proposals = read('src/assistant/proposals.service.ts');
  const accounting = read('src/accounting/accounting.service.ts');
  assert.match(proposals, /createJournalInTransaction/);
  assert.match(accounting, /status: JournalStatus|status: 'DRAFT'/);
  assert.doesNotMatch(proposals, /postJournal\(/);
  assert.match(proposals, /via: 'assistant', proposalId/);
});

test('Stage 4 routes are tenant guarded and limited to accounting roles', () => {
  const controller = read('src/assistant/assistant.controller.ts');
  assert.match(controller, /@UseGuards\(JwtAuthGuard,TenantGuard,RolesGuard\)/);
  assert.equal((controller.match(/@Roles\(UserRole\.OWNER,UserRole\.ADMIN,UserRole\.ACCOUNTANT\)/g) || []).length, 3);
  assert.match(controller, /journal-proposals\/:id\/approve/);
  assert.match(controller, /journal-proposals\/:id\/reject/);
});

test('Stage 4 proposal RLS is included in template and migration', () => {
  assert.match(read('prisma/security/rls-template/tenant_policies.sql'), /'AssistantJournalProposal'/);
  assert.match(read('prisma/migrations/0000_baseline/migration.sql'), /CREATE TABLE \"AssistantJournalProposal\"/);
  assert.match(read('prisma/security/rls-template/tenant_policies.sql'), /CREATE POLICY tenant_isolation/);
});

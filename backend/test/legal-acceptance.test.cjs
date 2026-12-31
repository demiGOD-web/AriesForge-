// Legal acceptance: Prisma models, migration guards and the real LegalService (NestJS, Prisma and the database are stubbed).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadTs, nestCommon, root } = require('./helpers/load-ts.cjs');

const schema = fs.readFileSync(path.join(root, 'prisma/schema.prisma'), 'utf8');
const model = (n) => (schema.match(new RegExp(`^model ${n} \\{([\\s\\S]*?)^\\}`, 'm')) || [])[1] || '';

test('schema: LegalDocumentVersion and LegalAcceptance exist with the fields that make the evidence useful', () => {
  assert.match(schema, /^enum LegalDocumentType \{\s*TERMS\s+PRIVACY\s+DPA\s*\}/m);
  const v = model('LegalDocumentVersion'), a = model('LegalAcceptance');
  for (const f of ['documentType', 'version', 'contentUrl', 'contentSha256', 'effectiveAt', 'publishedAt', 'isActive']) assert.match(v, new RegExp(`^\\s*${f}\\s`, 'm'), f);
  for (const f of ['userId', 'documentVersionId', 'acceptedName', 'onBehalfOfTenantId', 'ipHash', 'userAgent', 'acceptedAt']) assert.match(a, new RegExp(`^\\s*${f}\\s`, 'm'), f);
  assert.match(v, /@@unique\(\[documentType, version\]\)/);
  assert.match(a, /@@unique\(\[userId, documentVersionId\]\)/, 'no duplicate acceptance of one version');
  assert.match(a, /user\s+User\s+@relation\([^)]*onDelete: Restrict/, 'evidence cannot vanish with the user');
  assert.match(model('User'), /legalAcceptances LegalAcceptance\[\]/);
  assert.match(model('Tenant'), /legalAcceptances LegalAcceptance\[\] @relation\("LegalAcceptanceTenant"\)/);
});

test('schema: acceptance is user-level evidence, so it has no tenantId column (and therefore needs no RLS policy)', () => {
  assert.ok(!/^\s*tenantId\s+String/m.test(model('LegalAcceptance')));
  assert.ok(!/^\s*tenantId\s+String/m.test(model('LegalDocumentVersion')));
});

test('baseline SQL creates both tables, the enum, the unique indexes and restricting foreign keys', () => {
  const sql = fs.readFileSync(path.join(root, 'prisma/migrations/0000_baseline/migration.sql'), 'utf8');
  assert.match(sql, /CREATE TYPE "LegalDocumentType" AS ENUM \('TERMS', 'PRIVACY', 'DPA'\)/);
  assert.match(sql, /CREATE TABLE "LegalDocumentVersion"/);
  assert.match(sql, /CREATE TABLE "LegalAcceptance"/);
  assert.match(sql, /CREATE UNIQUE INDEX "LegalAcceptance_userId_documentVersionId_key"/);
  assert.match(sql, /CREATE UNIQUE INDEX "LegalDocumentVersion_documentType_version_key"/);
  assert.match(sql, /"LegalAcceptance_userId_fkey"[^;]*ON DELETE RESTRICT/);
  assert.ok(sql.indexOf('CREATE TYPE "LegalDocumentType"') < sql.indexOf('CREATE TABLE "LegalDocumentVersion"'), 'enum before the table that uses it');
});

test('migration 0013 holds only guards: append-only acceptances, immutable published versions, no truncate', () => {
  const sql = fs.readFileSync(path.join(root, 'prisma/migrations/0013_legal_acceptance_guards/migration.sql'), 'utf8');
  assert.ok(!/CREATE TABLE|CREATE TYPE/.test(sql));
  assert.match(sql, /BEFORE UPDATE OR DELETE ON "LegalAcceptance"/);
  assert.match(sql, /BEFORE TRUNCATE ON "LegalAcceptance"/);
  assert.match(sql, /BEFORE UPDATE OR DELETE ON "LegalDocumentVersion"/);
  assert.match(sql, /LegalAcceptance is append-only/);
  assert.match(sql, /legal document version is immutable/);
});

// ---------- LegalService behaviour ----------
const { runWithRequestContext } = loadTs('src/common/request-context.ts', {});
const { LegalService, cleanName } = loadTs('src/legal/legal.service.ts', {
  '@nestjs/common': nestCommon, '@nestjs/config': { ConfigService: class {} }, '../database/tenant-prisma.service': { TenantPrismaService: class {} },
  '../common/request-context': loadTs('src/common/request-context.ts', {}),
});

function world({ active, accepted = [] }) {
  const created = []; const audits = [];
  const rows = [...accepted];
  const tx = {
    legalDocumentVersion: { findMany: async () => active.map((a) => ({ ...a })) },
    legalAcceptance: {
      findMany: async ({ where }) => rows.filter((r) => r.userId === where.userId && where.documentVersionId.in.includes(r.documentVersionId)).map((r) => ({ ...r })),
      createMany: async ({ data }) => { for (const d of data) { created.push(d); rows.push({ ...d, acceptedAt: new Date() }); } return { count: data.length }; },
    },
  };
  const db = {
    run: async (tenantId, work) => { assert.ok(tenantId); return work(tx); },
    runAudited: async (tenantId, actor, work, spec) => {
      const ctxData = {}; const r = await work(tx, { set: (x) => Object.assign(ctxData, x) });
      audits.push({ tenantId, actor, action: typeof spec.action === 'function' ? spec.action(r) : spec.action, entityType: spec.entityType, metadata: spec.metadata?.(r), ctxData }); return r;
    },
  };
  const svc = new LegalService(db, { get: (k) => (k === 'JWT_SECRET' ? 'x'.repeat(40) : undefined) });
  return { svc, created, audits };
}
const P = { userId: 'u1', tenantId: 't1', role: 'OWNER' };
const DOCS = [{ id: 'v-terms', documentType: 'TERMS', version: '1.0.0', contentUrl: 'https://x/terms', effectiveAt: new Date(0) }, { id: 'v-priv', documentType: 'PRIVACY', version: '1.0.0', contentUrl: 'https://x/privacy', effectiveAt: new Date(0) }];

test('status: nothing is required until a version is published', async () => {
  const { svc } = world({ active: [] });
  assert.deepEqual(await svc.status(P), { required: false, accepted: true, documents: [] });
});

test('status: lists each active document and whether this user agreed to it', async () => {
  const { svc } = world({ active: DOCS, accepted: [{ userId: 'u1', documentVersionId: 'v-terms', acceptedName: 'Ada', acceptedAt: new Date(5) }, { userId: 'someone-else', documentVersionId: 'v-priv', acceptedName: 'Bob', acceptedAt: new Date(6) }] });
  const s = await svc.status(P);
  assert.equal(s.required, true); assert.equal(s.accepted, false);
  assert.deepEqual(s.documents.map((d) => [d.documentType, d.accepted]), [['TERMS', true], ['PRIVACY', false]]);
});

test('accept: refuses without the tick or with a too-short name, and saves nothing', async () => {
  const { svc, created } = world({ active: DOCS });
  await assert.rejects(svc.accept(P, { agree: false, acceptedName: 'Ada Obi', documentVersionIds: ['v-terms', 'v-priv'] }), /BadRequestException/);
  await assert.rejects(svc.accept(P, { agree: true, acceptedName: ' <> ', documentVersionIds: ['v-terms', 'v-priv'] }), /BadRequestException/);
  assert.equal(created.length, 0);
});

test('accept: the caller must name every pending version, so a stale screen cannot agree to new terms', async () => {
  const { svc, created } = world({ active: DOCS });
  await assert.rejects(svc.accept(P, { agree: true, acceptedName: 'Ada Obi', documentVersionIds: ['v-terms'] }), /ConflictException/);
  await assert.rejects(svc.accept(P, { agree: true, acceptedName: 'Ada Obi', documentVersionIds: ['made-up'] }), /ConflictException/);
  assert.equal(created.length, 0);
});

test('accept: records one row per pending document with the company, a hashed address and the browser; audited; second call is a no-op', async () => {
  const { svc, created, audits } = world({ active: DOCS });
  const r = await runWithRequestContext({ ip: '203.0.113.9', userAgent: 'TestBrowser/1' }, () => svc.accept(P, { agree: true, acceptedName: '  Ada <b>Obi</b> ', documentVersionIds: ['v-terms', 'v-priv', 'extra'] }));
  assert.deepEqual(r.accepted, ['TERMS@1.0.0', 'PRIVACY@1.0.0']);
  assert.equal(created.length, 2);
  for (const c of created) {
    assert.equal(c.userId, 'u1'); assert.equal(c.onBehalfOfTenantId, 't1'); assert.equal(c.acceptedName, 'Ada b Obi /b'); assert.equal(c.userAgent, 'TestBrowser/1');
    assert.match(c.ipHash, /^[0-9a-f]{64}$/); assert.ok(!JSON.stringify(c).includes('203.0.113.9'));
  }
  assert.equal(audits[0].action, 'LEGAL_ACCEPTED'); assert.equal(audits[0].entityType, 'LegalAcceptance'); assert.equal(audits[0].actor, 'u1'); assert.equal(audits[0].metadata.count, 2);
  const again = await svc.accept(P, { agree: true, acceptedName: 'Ada Obi', documentVersionIds: ['v-terms', 'v-priv'] });
  assert.deepEqual(again.accepted, []); assert.equal(created.length, 2, 'no duplicate rows'); assert.equal(audits[1].action, 'LEGAL_ACCEPT_NOOP');
});

test('accept: only a new version asks again; the old agreement stays on record', async () => {
  const { svc, created } = world({ active: [DOCS[0], { ...DOCS[1], id: 'v-priv-2', version: '1.1.0' }], accepted: [{ userId: 'u1', documentVersionId: 'v-terms', acceptedName: 'Ada', acceptedAt: new Date(1) }, { userId: 'u1', documentVersionId: 'v-priv', acceptedName: 'Ada', acceptedAt: new Date(1) }] });
  const r = await svc.accept(P, { agree: true, acceptedName: 'Ada Obi', documentVersionIds: ['v-priv-2'] });
  assert.deepEqual(r.accepted, ['PRIVACY@1.1.0']); assert.equal(created.length, 1);
});

test('cleanName strips markup characters and control characters and caps the length', () => {
  assert.equal(cleanName('  A\u0000da   <i>Obi</i>\n'), 'A da i Obi /i');
  assert.equal(cleanName('x'.repeat(200)).length, 80);
});

// ---------- wiring ----------
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
test('wiring: LegalModule registered; controller guarded and never takes a user id from the request; platform can publish', () => {
  assert.match(read('src/app.module.ts'), /LegalModule/);
  const c = read('src/legal/legal.controller.ts');
  assert.match(c, /@UseGuards\(JwtAuthGuard, TenantGuard\)/);
  assert.ok(!/@Param|@Query/.test(c), 'acting only for the signed-in user');
  assert.match(read('src/legal/dto/accept-legal.dto.ts'), /@IsBoolean\(\) agree/);
  const pc = read('src/platform/platform.controller.ts');
  assert.match(pc, /@Post\('legal\/versions'\) @UseGuards\(PlatformJwtGuard\)/);
  assert.match(read('src/platform/platform.module.ts'), /PlatformLegalService/);
  assert.match(read('src/platform/platform-legal.service.ts'), /LEGAL_VERSION_PUBLISHED/);
  assert.match(read('src/platform/dto/legal-version.dto.ts'), /protocols: \['https'\]/);
});

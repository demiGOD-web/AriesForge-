// Proves on a real PostgreSQL that document numbers are unique and gap-free under parallel load, including rollbacks.
// It runs the ACTUAL statement from src/numbering/document-number.service.ts (ISSUE_NUMBER_SQL), so it cannot drift.
//   DATABASE_URL=postgresql://... node test/e2e/numbering-concurrency.mjs      (or use PGHOST/PGPORT/PGUSER/PGDATABASE)
// Needs the full migration chain applied and `psql` on the PATH. Test rows are removed at the end.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = readFileSync(path.join(here, '..', '..', 'src', 'numbering', 'document-number.service.ts'), 'utf8');
const m = /export const ISSUE_NUMBER_SQL = `([^`]+)`/.exec(src);
if (!m) throw new Error('ISSUE_NUMBER_SQL not found');
const SQL = m[1];
const conn = process.env.DATABASE_URL ? [process.env.DATABASE_URL] : [];
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`;

function psql(script) {
  return new Promise((resolve) => {
    const p = spawn('psql', [...conn, '-X', '-q', '-v', 'ON_ERROR_STOP=1'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let err = ''; p.stderr.on('data', (d) => (err += d));
    p.on('close', (code) => resolve({ code, err }));
    p.stdin.end(script);
  });
}
const sync = (script) => { const r = spawnSync('psql', [...conn, '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1'], { input: script, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); return r.stdout.trim(); };

const issue = (tenant, key) => SQL.replace(/\$1\b/, lit('seq_' + Math.random().toString(36).slice(2))).replace(/\$2\b/, lit(tenant)).replace(/\$3\b/, lit(key)).replace(/\$4\b/, lit('PO-')).replace(/\$5\b/, '5');

const A = 'numtest-A', B = 'numtest-B';
sync(`
CREATE TABLE IF NOT EXISTS numtest_docs (tenant text, n int, PRIMARY KEY (tenant, n));
TRUNCATE numtest_docs;
INSERT INTO "Currency"(code, name) VALUES ('ZZN', 'Numbering test') ON CONFLICT DO NOTHING;
DELETE FROM "DocumentSequence" WHERE "tenantId" IN ('${A}','${B}');
DELETE FROM "Tenant" WHERE id IN ('${A}','${B}');
INSERT INTO "Tenant"(id, name, slug, "baseCurrencyCode", "updatedAt") VALUES ('${A}','A','numtest-a','ZZN',now()),('${B}','B','numtest-b','ZZN',now());
`);

let failures = 0;
const check = (label, ok, detail = '') => { console.log((ok ? 'ok   ' : 'FAIL ') + label + (ok ? '' : ' ' + detail)); if (!ok) failures++; };

try {
  const jobs = [];
  const N = 80;
  for (let i = 0; i < N; i++) {
    const tenant = i % 4 === 3 ? B : A;               // company A gets 3/4 of the load, company B 1/4
    const rollback = i % 5 === 4;                      // every fifth document fails to save
    const script = `BEGIN;\nWITH i AS (${issue(tenant, 'PURCHASE_ORDER')}) INSERT INTO numtest_docs SELECT ${lit(tenant)}, issued FROM i;\nSELECT pg_sleep(0.03);\n${rollback ? 'ROLLBACK' : 'COMMIT'};\n`;
    jobs.push(psql(script).then((r) => ({ tenant, rollback, ...r })));
  }
  const results = await Promise.all(jobs);
  check('every parallel request succeeded', results.every((r) => r.code === 0), results.find((r) => r.code !== 0)?.err);
  for (const t of [A, B]) {
    const expected = results.filter((r) => r.tenant === t && !r.rollback).length;
    const rows = sync(`SELECT n FROM numtest_docs WHERE tenant='${t}' ORDER BY n`).split('\n').filter(Boolean).map(Number);
    const contiguous = rows.every((n, i) => n === i + 1);
    check(`${t}: ${expected} saved documents got exactly 1..${expected} with no gap or repeat (rolled-back ones gave their number back)`, rows.length === expected && contiguous, JSON.stringify(rows.slice(0, 20)));
  }
  const next = sync(`SELECT "tenantId" || '=' || "nextValue" FROM "DocumentSequence" WHERE "tenantId" IN ('${A}','${B}') ORDER BY 1`).split('\n');
  const savedA = results.filter((r) => r.tenant === A && !r.rollback).length, savedB = results.filter((r) => r.tenant === B && !r.rollback).length;
  check('each company has its own counter, left at saved+1', next.join() === `${A}=${savedA + 1},${B}=${savedB + 1}`, next.join());
} finally {
  sync(`DROP TABLE IF EXISTS numtest_docs; DELETE FROM "DocumentSequence" WHERE "tenantId" IN ('${A}','${B}'); DELETE FROM "Tenant" WHERE id IN ('${A}','${B}'); DELETE FROM "Currency" WHERE code='ZZN';`);
}
if (failures) { console.error(failures + ' check(s) failed'); process.exit(1); }
console.log('numbering concurrency: all checks passed');

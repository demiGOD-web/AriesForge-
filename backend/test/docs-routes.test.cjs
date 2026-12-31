const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

test('docs/API.md route index matches the controllers', () => {
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'list-routes.cjs'), '--check'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});

test('every controller route is listed and none is unguarded by accident', () => {
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'list-routes.cjs')], { encoding: 'utf8' });
  const rows = r.stdout.split('\n').filter((l) => l.startsWith('| ') && l.includes('/api/'));
  assert.ok(rows.length > 90, 'expected the full route set, got ' + rows.length);
  const publicRoutes = rows.filter((l) => l.includes('public (no sign-in)')).map((l) => l.split('|')[1].trim() + ' ' + l.split('|')[2].trim());
  const allowed = new Set([
    'POST `/api/auth/register`', 'POST `/api/auth/login`', 'POST `/api/auth/refresh`', 'POST `/api/auth/revoke`',
    'POST `/api/auth/password/forgot`', 'POST `/api/auth/password/reset`',
    'GET `/api/health/live`', 'GET `/api/health/ready`',
  ]);
  for (const p of publicRoutes) assert.ok(allowed.has(p), 'unexpected route without sign-in: ' + p);
});

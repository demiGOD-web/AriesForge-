const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('health endpoints check both database planes without exposing errors', () => {
  const c = read('src/health/health.controller.ts');
  assert.match(c, /@Get\('live'\)/);
  assert.match(c, /@Get\('ready'\)/);
  assert.match(c, /tenantDb\.\$queryRaw/);
  assert.match(c, /bootstrapDb\.\$queryRaw/);
  assert.match(c, /ServiceUnavailableException/);
  assert.doesNotMatch(c, /error\.message|process\.env/);
});

test('production API supports graceful shutdown and safe default bind', () => {
  const main = read('src/main.ts');
  assert.match(main, /enableShutdownHooks/);
  assert.match(main, /NODE_ENV === 'production' \? '127\.0\.0\.1'/);
});

test('container runs as non-root and publishes API on loopback', () => {
  assert.match(read('Dockerfile'), /USER node/);
  assert.match(read('compose.production.yml'), /127\.0\.0\.1:3000:3000/);
});

test('legacy API retirement requires explicit evidence token', () => {
  const gate = read('scripts/release-gate.sh');
  assert.match(gate, /I_HAVE_VERIFIED_PARITY_AND_ROLLBACK/);
  assert.match(gate, /npm run endpoint:parity-audit/);
});

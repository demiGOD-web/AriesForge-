const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..', '..');
const help = require('../src/assistant/help/help.json');
// The legacy app is kept outside this repository. The screen-label check runs only where a copy is present.
const legacy = path.join(root, 'frontend/js/app-main.js');
const app = fs.existsSync(legacy) ? fs.readFileSync(legacy, 'utf8') : null;

test('assistant help catalogue has at least 25 complete, unique, role-valid entries', () => {
  const ids = new Set();
  const roles = new Set(['OWNER', 'ADMIN', 'MANAGER', 'ACCOUNTANT', 'STAFF']);
  assert.ok(help.length >= 25, `expected at least 25 entries, found ${help.length}`);
  for (const entry of help) {
    assert.ok(entry.id && !ids.has(entry.id), `missing or duplicate help id: ${entry.id}`);
    ids.add(entry.id);
    assert.ok(entry.title && entry.title.trim());
    assert.ok(Array.isArray(entry.roles) && entry.roles.length);
    assert.ok(entry.roles.every(role => roles.has(role)), `${entry.id}: invalid role`);
    assert.ok(Array.isArray(entry.keywords) && entry.keywords.length);
    assert.ok(Array.isArray(entry.steps) && entry.steps.length >= 2, `${entry.id}: missing steps`);
    assert.ok(entry.steps.every(step => typeof step === 'string' && step.trim()));
    assert.ok(typeof entry.screen === 'string' && entry.screen.trim());
  }
});

test('every assistant help screen maps to a real app module/menu label', { skip: app === null && 'legacy app not in this repository' }, () => {
  const labels = [...app.matchAll(/\['[^']+','([^']+)','[^']*','[^']+'\]/g)].map(m => m[1]);
  // MOD_HUB_ALL is the canonical list of app modules; require exact label matches.
  const canonical = new Set(labels);
  for (const entry of help) assert.ok(canonical.has(entry.screen), `${entry.id}: unknown screen "${entry.screen}"`);
});

// The other tests stub imports, so a path that points nowhere only shows up in the build. This catches it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const src = path.join(__dirname, '..', 'src');

test('every relative import in src points to a file', () => {
  const missing = [];
  for (const name of fs.readdirSync(src, { recursive: true })) {
    if (!name.endsWith('.ts')) continue;
    const file = path.join(src, name);
    for (const [, from] of fs.readFileSync(file, 'utf8').matchAll(/(?:from|import\()\s*'(\.{1,2}\/[^']+)'/g)) {
      const target = path.resolve(path.dirname(file), from);
      if (!['.ts', '.json', '/index.ts'].some((end) => fs.existsSync(target + end)) && !(from.endsWith('.json') && fs.existsSync(target))) missing.push(`${name}: ${from}`);
    }
  }
  assert.deepEqual(missing, []);
});

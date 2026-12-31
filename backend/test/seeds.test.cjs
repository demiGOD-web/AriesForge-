// The country and currency seed lists must be complete and consistent with each other.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'prisma', 'seeds', f), 'utf8');

test('seed lists: worldwide, unique, every country currency exists', () => {
  const countries = [...read('countries.ts').matchAll(/code: '([A-Z]{2})', name: '((?:[^'\\]|\\.)+)', currency: (?:'([A-Z]{3})'|null)/g)].map((m) => ({ code: m[1], name: m[2], currency: m[3] }));
  const currencies = [...read('currencies.ts').matchAll(/code: '([A-Z]{3})', name: '(?:[^'\\]|\\.)+', symbol: '(?:[^'\\]|\\.)+', decimalPlaces: (\d)/g)].map((m) => ({ code: m[1], dp: Number(m[2]) }));
  assert.ok(countries.length >= 240, 'countries: ' + countries.length);
  assert.ok(currencies.length >= 140, 'currencies: ' + currencies.length);
  assert.equal(new Set(countries.map((c) => c.code)).size, countries.length, 'country codes are unique');
  assert.equal(new Set(currencies.map((c) => c.code)).size, currencies.length, 'currency codes are unique');
  const have = new Set(currencies.map((c) => c.code));
  for (const c of countries) assert.ok(c.currency && have.has(c.currency), `${c.code} needs a seeded currency (${c.currency})`);
  for (const code of ['US', 'GB', 'NG', 'IN', 'BR', 'JP', 'CN', 'DE', 'FR', 'AU', 'CA', 'ZA', 'AE', 'SA']) assert.ok(countries.some((c) => c.code === code), code);
  assert.equal(currencies.find((c) => c.code === 'JPY').dp, 0);
  assert.equal(currencies.find((c) => c.code === 'KWD').dp, 3);
  assert.ok(!/\\\\u00/.test(read('currencies.ts')), 'no doubled unicode escapes');
});

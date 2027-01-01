import test from 'node:test';
import assert from 'node:assert/strict';
import { flatten, costOf } from '../src/recipes/recipe-math.ts';

test('recipe output scales raw materials through nested sub-recipes', () => {
  const graph = new Map([
    ['cake', { id: 'cake', batchQty: 2_000_000n, otherCost: 1_000_000n, lines: [
      { componentId: 'icing', qty: 500_000n },
      { materialId: 'flour', qty: 1_000_000n },
    ] }],
    ['icing', { id: 'icing', batchQty: 1_000_000n, otherCost: 200_000n, lines: [
      { materialId: 'sugar', qty: 300_000n },
    ] }],
  ]);
  const required = flatten(graph, 'cake', 4_000_000n);
  assert.equal(required.get('flour'), 2_000_000n);
  assert.equal(required.get('sugar'), 300_000n);
});

test('recipe costing reports materials without a cost instead of inventing a value', () => {
  const amounts = new Map([['flour', 2_000_000n], ['sugar', 300_000n]]);
  const result = costOf(amounts, new Map([['flour', 2_000_000n], ['sugar', null]]));
  assert.equal(result.total, 4_000_000n);
  assert.deepEqual(result.missing, ['sugar']);
});

test('recipe graph rejects circular sub-recipes', () => {
  const graph = new Map([
    ['a', { id: 'a', batchQty: 1_000_000n, lines: [{ componentId: 'b', qty: 1_000_000n }] }],
    ['b', { id: 'b', batchQty: 1_000_000n, lines: [{ componentId: 'a', qty: 1_000_000n }] }],
  ]);
  assert.throws(() => flatten(graph, 'a', 1_000_000n), /uses itself/);
});

// Spatial grid used for nearby body and structure queries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { SpatialGrid } = require('../dist/tests/bodyParts.cjs');

test('a radius query returns entries near the point and skips far ones', () => {
  const grid = new SpatialGrid(16);
  const items = [
    { id: 'near', x: 3, z: 4 },
    { id: 'edge', x: 20, z: 0 },
    { id: 'far', x: 200, z: -150 },
    { id: 'negative', x: -31, z: -17 },
  ];
  for (const item of items) grid.set(item.id, item.x, item.z, item);

  const aroundZero = grid.query(0, 0, 5).map((item) => item.id).sort();
  assert.deepEqual(aroundZero, ['near'], 'only the entry in range is returned');
  const wider = grid.query(0, 0, 20).map((item) => item.id).sort();
  // A grid query is a superset of the exact circle: a bucket the circle touches
  // is returned whole, and the caller's exact test drops the rest.
  assert.deepEqual(wider, ['edge', 'near', 'negative'], 'the bucket edge still includes an entry at 20 m');
  const negative = grid.query(-30, -16, 3).map((item) => item.id);
  assert.deepEqual(negative, ['negative'], 'negative map cells stay in their own bucket');
});

test('set moves an entry between buckets and delete removes it', () => {
  const grid = new SpatialGrid(8);
  grid.set('a', 1, 1, { id: 'a' });
  assert.deepEqual(grid.query(0, 0, 2).map((item) => item.id), ['a']);

  grid.set('a', 101, 101, { id: 'a-moved' });
  assert.deepEqual(grid.query(0, 0, 2), [], 'old bucket no longer holds the entry');
  assert.deepEqual(grid.query(101, 101, 1).map((item) => item.id), ['a-moved']);
  grid.delete('a');
  assert.deepEqual(grid.query(101, 101, 1), []);
  grid.delete('missing');
});

test('clear empties the index and bad input is refused', () => {
  const grid = new SpatialGrid(4);
  grid.set('a', 0, 0, 1);
  grid.clear();
  assert.deepEqual(grid.query(0, 0, 10), []);
  assert.deepEqual(grid.query(0, 0, -1), []);
  assert.deepEqual(grid.query(0, 0, Infinity), [], 'an infinite radius cannot hang the loop');
  assert.throws(() => new SpatialGrid(0), RangeError);
  assert.throws(() => new SpatialGrid(Number.NaN), RangeError);
});

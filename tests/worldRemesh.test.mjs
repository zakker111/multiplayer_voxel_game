// The frame a crater dirties a dozen chunks must not pay for all of them: the
// world rebuilds dirty chunks under a time budget, one chunk at a time.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { VoxelWorld, REMESH_BUDGET_MS } = require('../dist/tests/world.cjs');

/** A world with every chunk meshed, plus four chunks marked dirty. */
function worldWithDirtyChunks() {
  const world = new VoxelWorld();
  world.update(true);
  const keys = [...world.chunks.keys()].slice(0, 4);
  for (const key of keys) world.chunks.get(key).dirty = true;
  return { world, keys };
}

const dirtyCount = (world) => [...world.chunks.values()].filter((chunk) => chunk.dirty).length;

test('the default budget is a fraction of a frame, not a count of chunks', () => {
  assert.ok(REMESH_BUDGET_MS > 0 && REMESH_BUDGET_MS <= 4,
    `remesh budget ${REMESH_BUDGET_MS} ms should be a small slice of a 16 ms frame`);
});

test('an exhausted budget still advances the queue by exactly one chunk', () => {
  const { world } = worldWithDirtyChunks();
  world.remeshBudgetMs = 0; // every frame is already over budget

  world.update();
  assert.equal(world.lastRebuilt, 1, 'one chunk, so the queue cannot stall');
  assert.equal(dirtyCount(world), 3);
  assert.equal(world.remeshBacklog, 3);

  world.update();
  world.update();
  world.update();
  assert.equal(dirtyCount(world), 0, 'four frames drain four chunks');
  assert.equal(world.remeshBacklog, 0);
});

test('a frame rebuilds more than one chunk while the budget lasts', () => {
  const { world } = worldWithDirtyChunks();
  world.remeshBudgetMs = 1000;

  world.update();
  assert.equal(dirtyCount(world), 0, 'four small chunks fit in a generous budget');
  assert.equal(world.lastRebuilt, 4);
  assert.ok(world.lastRemeshMs < 1000);
});

test('forceAll ignores the budget, for a full rebuild', () => {
  const { world } = worldWithDirtyChunks();
  world.remeshBudgetMs = 0;

  world.update(true);
  assert.equal(dirtyCount(world), 0);
  assert.equal(world.remeshBacklog, 0);
});

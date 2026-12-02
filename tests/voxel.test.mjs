// Voxel placement/mining regression tests (run: node --test tests/)
import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServerWorld } = require('../dist/tests/serverWorld.cjs');
const { VoxelWorld: ClientWorld } = require('../dist/tests/world.cjs');

function freshWorld() { return new ServerWorld(); }

test('can place block on ground surface', () => {
  const w = freshWorld();
  assert.ok(w.canBuild(20, 8, 20));
  w.setVoxel(20, 8, 20, 4, 3);
  assert.ok(w.isSolid(20, 8, 20));
});

test('can stack blocks upward', () => {
  const w = freshWorld();
  w.setVoxel(20, 8, 20, 4, 3);
  assert.ok(w.canBuild(20, 9, 20));
  w.setVoxel(20, 9, 20, 4, 3);
  assert.ok(w.isSolid(20, 9, 20));
});

test('can bridge sideways off an existing block', () => {
  const w = freshWorld();
  w.setVoxel(20, 8, 20, 4, 3);
  assert.ok(w.canBuild(21, 8, 20));
  w.setVoxel(21, 8, 20, 4, 3);
  assert.ok(w.isSolid(21, 8, 20));
});

test('mid-air placement far from support is rejected', () => {
  const w = freshWorld();
  assert.strictEqual(w.canBuild(45, 22, 45), false);
});

test('placement above build height limit is rejected', () => {
  const w = freshWorld();
  assert.strictEqual(w.canBuild(20, 40, 20), false);
});

test('occupied cell cannot be built into', () => {
  const w = freshWorld();
  assert.strictEqual(w.canBuild(20, 7, 20), false); // natural ground
});

test('ground voxel can be mined with tool damage', () => {
  const w = freshWorld();
  let destroyed = false;
  for (let i = 0; i < 10 && !destroyed; i++) destroyed = w.damageVoxel(20, 7, 20, 2);
  assert.ok(destroyed);
  assert.strictEqual(w.isSolid(20, 7, 20), false);
});

test('mining supports tower collapse check runs without error', () => {
  const w = freshWorld();
  w.setVoxel(20, 8, 20, 4, 3);
  let destroyed = false;
  for (let i = 0; i < 10 && !destroyed; i++) destroyed = w.damageVoxel(20, 7, 20, 2);
  assert.ok(destroyed);
  const collapsed = w.collapseDisconnected(20, 7, 20);
  assert.ok(Array.isArray(collapsed));
});

/** A ground column whose surface cell is natural terrain, whose +x neighbour is
 *  solid at the same height, and which has open air on every side one block up
 *  — so a stack built there is held up only by that column and a test can blast
 *  one column without touching the other. */
function groundWithSolidNeighbour(w) {
  const airAround = (x, z, y) =>
    !w.isSolid(x, y, z) && !w.isSolid(x + 1, y, z) && !w.isSolid(x - 1, y, z) &&
    !w.isSolid(x, y, z + 1) && !w.isSolid(x, y, z - 1);
  for (let x = 10; x < 60; x++) {
    for (let z = 10; z < 60; z++) {
      let top = 14;
      while (top > 0 && !w.isSolid(x, top, z)) top--;
      if (top < 7) continue;                   // keep it near the flat surface
      if (!w.isSolid(x + 1, top, z)) continue; // the neighbour is as tall
      if (!airAround(x, z, top + 1)) continue; // nothing natural beside the stack
      return { x, z, top };
    }
  }
  throw new Error('no suitable ground column found');
}

// Ground is what holds a structure up. A built block standing at the surface
// plane over a blasted-out hole is not ground itself, so whatever is stacked on
// it has to come down — this used to leave towers hanging in mid-air.
test('a structure on the ground falls when the terrain under it is destroyed', () => {
  const w = freshWorld();
  const { x, z, top } = groundWithSolidNeighbour(w);
  for (let i = 1; i <= 5; i++) w.setVoxel(x, top + i, z, 4, 3); // 4 = VOXEL_BUILT

  w.setVoxel(x, top, z, 0, 0); // a shell takes the natural block under the base
  const collapsed = w.collapseDisconnected(x, top, z);

  assert.strictEqual(collapsed.length, 5);
  for (let i = 1; i <= 5; i++) assert.strictEqual(w.isSolid(x, top + i, z), false);
});

test('a structure resting on intact ground survives a nearby blast', () => {
  const w = freshWorld();
  const { x, z, top } = groundWithSolidNeighbour(w);
  w.setVoxel(x, top + 1, z, 4, 3);

  w.setVoxel(x + 1, top, z, 0, 0); // neighbour ground cell, not under the build
  w.collapseDisconnected(x + 1, top, z);

  assert.ok(w.isSolid(x, top + 1, z));
});

// The offline dig path calls the two steps the client does: damageVoxel with
// collapse off (the dug cell draws no chip), then collapseDisconnected. Covered
// here on the client's own world so the bot match gets the same gravity the
// server path has.
test('the offline dig sequence drops a tower whose base was mined', () => {
  const w = new ClientWorld();
  const { x, z, top } = groundWithSolidNeighbour(w);
  for (let i = 1; i <= 3; i++) w.setVoxel(x, top + i, z, 4, 3);

  const dug = w.damageVoxel(x, top, z, 3, false);
  assert.strictEqual(dug.destroyed, true, 'the mined support is gone');
  w.collapseDisconnected(x, top, z);

  for (let i = 1; i <= 3; i++) {
    assert.strictEqual(w.isSolid(x, top + i, z), false, `block ${i} above the dig fell`);
  }
});

// The client has to know which removal was a collapse, so it can drop a whole
// block rather than a handful of chips: that is what makes a tower coming down
// read as blocks crashing. The dug cell itself is untouched by the flag.
test('collapsed cells are flagged while they are removed, the dug cell is not', () => {
  const w = new ClientWorld();
  const { x, z, top } = groundWithSolidNeighbour(w);
  for (let i = 1; i <= 3; i++) w.setVoxel(x, top + i, z, 4, 3);

  const seen = [];
  w.onVoxelDestroyed = (vx, vy, vz, type) => seen.push({ y: vy, type, collapsing: w.isCollapsing });

  assert.strictEqual(w.isCollapsing, false, 'the world is not collapsing at rest');
  const dug = w.damageVoxel(x, top, z, 3, false);
  assert.strictEqual(dug.destroyed, true);
  assert.equal(seen.length, 1, 'only the mined cell was removed so far');
  assert.deepEqual(seen.map((entry) => entry.collapsing), [false], 'the dug cell is not a collapse');
  assert.notEqual(seen[0].type, 4, 'and it is the terrain the pickaxe took, not the build');

  w.collapseDisconnected(x, top, z);
  const fell = seen.slice(1);
  assert.strictEqual(fell.length, 3, 'the three blocks above it came down');
  for (const entry of fell) {
    assert.strictEqual(entry.collapsing, true, 'each collapsed cell is flagged');
    assert.strictEqual(entry.type, 4, 'and carries the block type so the fall can be drawn');
  }
  assert.strictEqual(w.isCollapsing, false, 'the flag is cleared when the collapse ends');
});

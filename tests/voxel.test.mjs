// Voxel placement/mining regression tests (run: node --test tests/)
import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServerWorld } = require('../dist/tests/serverWorld.cjs');
const { VoxelWorld: ClientWorld } = require('../dist/tests/world.cjs');
const sharedTypes = require('../dist/tests/sharedTypes.cjs');
const { GROUND_LEVEL, WORLD_FLOOR_Y, MAX_DIG_DOWN } = sharedTypes;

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

test('a host map size rescales the arena layout and stays on the chunk grid', () => {
  const shared = sharedTypes;
  try {
    assert.equal(shared.applyWorldSize(1280), 1280);
    assert.equal(shared.WORLD_HALF, 640);
    assert.deepEqual(shared.BLUE_FLAG_POS, { x: 0, z: -350 });
    assert.deepEqual(shared.RED_FLAG_POS, { x: 0, z: 350 });
    assert.equal(shared.BLUE_SPAWN_Z_MIN, -624);
    assert.equal(shared.RED_SPAWN_Z_MAX, 624);
    assert.equal(shared.SPAWN_X_RANGE, 340);
    assert.deepEqual(shared.WORKSHOP_CENTERS.blue, { x: 112, z: -462 });
    assert.equal(shared.applyWorldSize(650), 640, 'snaps to the 32-block grid');
    assert.equal(shared.applyWorldSize(9999), 1280, 'clamps to the maximum');
    assert.equal(shared.applyWorldSize(1), 320, 'clamps to the minimum');
  } finally {
    shared.applyWorldSize(shared.DEFAULT_WORLD_SIZE);
  }
});

test('the underground gained at least four layers and still ends in bedrock', () => {
  assert.ok(MAX_DIG_DOWN >= 44, 'the dig range must be at least four layers deeper than 40');
  assert.equal(WORLD_FLOOR_Y, GROUND_LEVEL - MAX_DIG_DOWN, 'the floor sits at the bottom of the dig range');
});

test('the bedrock floor survives tools, rounds and blasts', () => {
  const w = freshWorld();
  assert.ok(w.isSolid(20, WORLD_FLOOR_Y, 20), 'the bottom layer is solid');
  assert.equal(w.canDig(20, WORLD_FLOOR_Y, 20), false, 'a tool cannot mine bedrock');
  assert.equal(w.canDig(20, WORLD_FLOOR_Y + 1, 20), true, 'the layer above bedrock is mineable');
  for (let i = 0; i < 20; i++) {
    assert.equal(w.damageVoxel(20, WORLD_FLOOR_Y, 20, 100), false, 'no amount of damage breaks bedrock');
  }
  assert.ok(w.isSolid(20, WORLD_FLOOR_Y, 20), 'bedrock is still there after heavy damage');
});

test('the client refuses to damage its own bedrock layer', () => {
  const w = new ClientWorld();
  w.prepareDeepAt(20, 20, 0);
  assert.ok(w.getVoxel(20, WORLD_FLOOR_Y, 20), 'deep generation fills the floor');
  const result = w.damageVoxel(20, WORLD_FLOOR_Y, 20, 1000);
  assert.equal(result.destroyed, false);
  assert.ok(w.getVoxel(20, WORLD_FLOOR_Y, 20), 'the client keeps its bedrock too');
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

test('writing air above the surface does not lower the ground height', () => {
  const w = freshWorld();
  const before = w.getGroundHeight(20, 20);
  w.setVoxel(20, before + 4, 20, 0);
  assert.strictEqual(w.getGroundHeight(20, 20), before, 'empty air above the column top must not move the surface');
});

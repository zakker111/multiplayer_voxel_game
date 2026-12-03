// Support and collapse: what holds a built block up, and what comes down when
// that support is taken away.
//
// Two rules have to agree between the client's VoxelWorld and the server's
// ServerWorld, because online the server decides while the client draws:
//
//   1. a placement needs a path to natural ground within 12 blocks, or it may
//      never be placed — a block let in "because it is at or below the surface
//      plane" hangs in the air forever, since nothing ever questions an allowed
//      block;
//   2. a collapse takes the unsupported component only, and stops at the first
//      voxel that still reaches the ground. Following every connected solid
//      voxel instead walked out of the collapse through the supporting pillar
//      and then through the terrain under it, leaving a crater where a beam had
//      lost one end.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// VoxelWorld's constructor reads window.innerWidth, so the stub comes first.
globalThis.window = { innerWidth: 1280, innerHeight: 720 };
const { VoxelWorld } = require('../dist/tests/world.cjs');
const { ServerWorld } = require('../dist/tests/serverWorld.cjs');
const { VOXEL_BUILT, VOXEL_AIR, GROUND_LEVEL } = require('../dist/tests/sharedTypes.cjs');

const Y0 = GROUND_LEVEL + 1;

/** Topmost solid cell of a column, or null. */
const columnTop = (world, x, z) => {
  for (let y = GROUND_LEVEL + 4; y >= GROUND_LEVEL - 6; y--) {
    if (world.isSolid(x, y, z)) return y;
  }
  return null;
};

/** A spot where `width` columns along x all have their surface at GROUND_LEVEL,
 *  so every distance in the support walk is the same at each x the tests use. */
function flatRun(width = 16) {
  const world = new VoxelWorld();
  for (let z = -40; z <= 40; z++) {
    for (let x = -50; x + width <= 50; x++) {
      let ok = true;
      for (let i = 0; i < width && ok; i++) ok = columnTop(world, x + i, z) === GROUND_LEVEL;
      if (ok) return { x, z };
    }
  }
  throw new Error('no flat run found');
}

/** A column whose surface is at least two blocks below GROUND_LEVEL. */
function valleyColumn() {
  const world = new VoxelWorld();
  for (let z = -40; z <= 40; z++) {
    for (let x = -40; x <= 40; x++) {
      const top = columnTop(world, x, z);
      if (top !== null && top <= GROUND_LEVEL - 2) return { x, z, top };
    }
  }
  throw new Error('no valley column found');
}

const build = (world, cells) => {
  for (const [x, y, z] of cells) world.setVoxel(x, y, z, VOXEL_BUILT);
};

const leftAfter = (world, cells) =>
  cells
    .filter(([x, y, z]) => {
      const v = world.getVoxel(x, y, z);
      return v !== null && v.type !== VOXEL_AIR;
    })
    .map(([x, y, z]) => `${x},${y},${z}`)
    .sort();

/** Blast one cell and run the collapse the way each world does it. */
function blastAndCollapse(server, world, [x, y, z]) {
  if (server) world.damageVoxel(x, y, z, 9999);
  else world.damageVoxel(x, y, z, 9999, false);
  world.collapseDisconnected(x, y, z);
}

test('a collapse takes the unsupported part and stops at what still stands', () => {
  const { x: x0, z: z0 } = flatRun();
  // Two pillars three high with a beam across the top. A beam of 16 puts its far
  // end more than 12 blocks from any path to the ground once its own pillar goes.
  const cells = [];
  for (let y = Y0; y <= Y0 + 2; y++) { cells.push([x0, y, z0]); cells.push([x0 + 15, y, z0]); }
  for (let i = 0; i <= 15; i++) cells.push([x0 + i, Y0 + 3, z0]);

  const run = (server) => {
    const world = server ? new ServerWorld() : new VoxelWorld();
    build(world, cells);
    blastAndCollapse(server, world, [x0 + 15, Y0, z0]);
    return { world, left: leftAfter(world, cells) };
  };

  const client = run(false);
  const server = run(true);

  assert.deepEqual(server.left, client.left, 'both worlds remove the same cells');
  assert.deepEqual(client.left, [
    // The surviving pillar, and the beam it holds: the beam end nearest it is
    // also the pillar's top cell, so nine beam cells plus three below it.
    ...[0, 1, 2].map((dy) => `${x0},${Y0 + dy},${z0}`),
    ...[0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => `${x0 + i},${Y0 + 3},${z0}`),
  ].sort(), 'the pillar that lost its partner stays, and so does the beam it holds');

  // The ground under the surviving pillar is untouched. The old server walk
  // followed the pillar into the terrain and deleted a crater around it.
  const reference = new VoxelWorld();
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      assert.equal(
        server.world.isSolid(x0 + dx, GROUND_LEVEL, z0 + dz),
        reference.isSolid(x0 + dx, GROUND_LEVEL, z0 + dz),
        `terrain at ${x0 + dx},${GROUND_LEVEL},${z0 + dz} was removed by the collapse`,
      );
    }
  }
  assert.equal(server.world.getVoxel(x0, Y0, z0)?.type, VOXEL_BUILT, 'the supporting pillar survives');
});

test('a tower comes down whole when its base is taken, in both worlds', () => {
  const { x: x0, z: z0 } = flatRun();
  const cells = Array.from({ length: 5 }, (_, i) => [x0, Y0 + i, z0]);

  for (const server of [false, true]) {
    const world = server ? new ServerWorld() : new VoxelWorld();
    build(world, cells);
    blastAndCollapse(server, world, [x0, Y0, z0]);
    assert.deepEqual(leftAfter(world, cells), [], `${server ? 'server' : 'client'} left nothing hanging`);
  }
});

test('a placement needs contact and a path to the ground, on both sides', () => {
  const { x: x0, z: z0 } = flatRun();
  const client = new VoxelWorld();
  const server = new ServerWorld();
  const both = (x, y, z) => [client.canBuild(x, y, z), server.canBuild(x, y, z)];

  assert.deepEqual(both(x0, Y0, z0), [true, true], 'a block on the surface is allowed');
  assert.deepEqual(both(x0 + 30, GROUND_LEVEL + 6, z0), [false, false], 'a block in mid-air is not');

  // A tower climbs to 12 and the 13th block has no path to the ground.
  const tower = (world) => {
    let placed = 0;
    for (let i = 1; i <= 13; i++) {
      if (!world.canBuild(x0 + 30, GROUND_LEVEL + i, z0 + 4)) break;
      world.setVoxel(x0 + 30, GROUND_LEVEL + i, z0 + 4, VOXEL_BUILT);
      placed++;
    }
    return placed;
  };
  assert.equal(tower(client), 12, 'the client stops at 12');
  assert.equal(tower(server), 12, 'the server stops at the same block');
});

test('digging underground does not stop a block going into the hole', () => {
  const { x: x0, z: z0 } = flatRun();
  const client = new VoxelWorld();
  const server = new ServerWorld();

  // A one-cell shaft three deep. The floor cell touches terrain on every side,
  // so the always-on probe has a path to ground one step away — the placement
  // the old "at or below GROUND_LEVEL" shortcut used to wave through untouched.
  for (const world of [client, server]) {
    for (let y = GROUND_LEVEL; y >= GROUND_LEVEL - 2; y--) world.setVoxel(x0, y, z0, VOXEL_AIR);
    assert.equal(world.canBuild(x0, GROUND_LEVEL - 2, z0), true, 'a block on the shaft floor is allowed');
    assert.equal(world.canBuild(x0, GROUND_LEVEL + 1, z0), false, 'air above the open shaft is not');
  }

  // And a block against the shaft wall, one cell up, joins the terrain.
  assert.deepEqual(
    [client.canBuild(x0, GROUND_LEVEL - 1, z0), server.canBuild(x0, GROUND_LEVEL - 1, z0)],
    [true, true],
  );
});

test('a block hanging under a roof in a valley column is refused, not left floating', () => {
  const { x, z, top } = valleyColumn();
  const client = new VoxelWorld();
  const server = new ServerWorld();
  for (const world of [client, server]) {
    // A roof four above the valley floor: the cells under it touch nothing.
    world.setVoxel(x, top + 4, z, VOXEL_BUILT);
    world.setVoxel(x + 1, top + 4, z, VOXEL_BUILT);
    world.setVoxel(x - 1, top + 4, z, VOXEL_BUILT);
  }

  // Two above the floor: air below and beside it, the roof two blocks up. The
  // old rule ("at or below GROUND_LEVEL") allowed this on the client, and the
  // block could never fall because nothing re-checks a placed block.
  assert.deepEqual(
    [client.canBuild(x, top + 2, z), server.canBuild(x, top + 2, z)],
    [false, false],
    'a detached block under the roof is refused on both sides',
  );
  // The same column, one cell up, is attached to the floor and placeable.
  assert.deepEqual(
    [client.canBuild(x, top + 1, z), server.canBuild(x, top + 1, z)],
    [true, true],
  );
});

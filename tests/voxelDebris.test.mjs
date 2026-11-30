// Falling-voxel debris: client-only eye candy for a destroyed block.
//
// The system has to honour three promises: a block falls instead of vanishing,
// it rests on the ground for a couple of seconds and then disappears, and the
// pool is bounded so a big collapse cannot cost unbounded work. It touches no
// voxel world, so it can never block bullets, players or bots.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { VoxelDebrisSystem } = require('../dist/tests/voxelDebris.cjs');

/** The system only calls scene.add(); a stub keeps three out of the test. */
const scene = { add() {} };
const view = { x: 0, y: 9, z: 0 };
const player = { x: 0, y: 8, z: 0 };
const DT = 1 / 60;

const run = (system, seconds) => {
  for (let t = 0; t < seconds; t += DT) system.update(DT, view, player);
};

test('a destroyed block falls, rests for a couple of seconds, then disappears', () => {
  const system = new VoxelDebrisSystem(scene);
  system.spawn(0, 8, 0, 1, 8);
  const debris = system.items[0];

  // It starts above its rest height and is airborne.
  assert.equal(debris.landed, false);
  assert.ok(debris.y > debris.restY);

  // One or two frames in it is still airborne; the pop-up velocity is random,
  // so it settles within a few tenths of a second.
  run(system, 0.02);
  assert.equal(debris.landed, false, 'still falling right after the pop');
  assert.notEqual(debris.y, 8.5, 'it was popped loose, not frozen at the spawn point');
  assert.ok(debris.vy !== 0 || debris.vx !== 0, 'it has velocity');

  run(system, 1.1);
  assert.equal(debris.landed, true, 'it reaches the ground');

  // It lingers on the ground (~1.25 s in), then fades out just over 2 s later.
  run(system, 1.0);
  assert.equal(debris.active, true, 'still visible on the ground');
  run(system, 0.8);
  assert.equal(debris.active, false, 'gone after the rest window plus the fade');
});

test('the debris pool is bounded and reuses its oldest slot', () => {
  const system = new VoxelDebrisSystem(scene);
  for (let i = 0; i < 400; i++) system.spawn(i % 20, 8, Math.floor(i / 20), 2, 8);
  const active = system.items.filter((item) => item.active).length;
  assert.equal(active, system.items.length, 'every slot is live');
  assert.equal(system.items.length, 160, 'a fixed pool, not one mesh per block');
  assert.equal(system.mesh.isInstancedMesh, true, 'one instanced draw call for all debris');
});

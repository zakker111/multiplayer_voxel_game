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
const THREE = require('three');
const { VoxelDebrisSystem } = require('../dist/tests/voxelDebris.cjs');

/** The system only calls scene.add(); a stub keeps three out of the test. */
const scene = { add() {} };
const view = { x: 0, y: 9, z: 0 };
const DT = 1 / 60;

/** The ground the chips land on: flat, one block under the spawn height. */
const groundAt = () => 8;

const runOn = (system, seconds) => {
  for (let t = 0; t < seconds; t += DT) system.update(DT, view, groundAt);
};

test('a destroyed block is thrown, lands, rests a couple of seconds, then disappears', () => {
  const system = new VoxelDebrisSystem(scene);
  system.spawn(0, 8, 0, 1, 8, { x: 0, z: 0 });
  const debris = system.items[0];

  // It starts above its rest height, airborne, moving away from the blast.
  assert.equal(debris.landed, false);
  assert.ok(debris.y > debris.restY);
  assert.ok(debris.vy > 0, 'thrown upwards');

  runOn(system, 0.02);
  assert.equal(debris.landed, false, 'still in the air right after the throw');
  assert.notEqual(debris.y, 8.5, 'it was thrown, not frozen at the spawn point');

  // A throw of up to 10 m/s comes back down and bounces inside ~1.7 s.
  runOn(system, 1.8);
  assert.equal(debris.landed, true, 'it comes down');

  // From the moment it lands it stays visible for the rest window (+ fade).
  const restedFor = debris.restAge;
  let waited = 0;
  while (debris.active && waited < 5) {
    system.update(DT, view, groundAt);
    waited += DT;
  }
  assert.equal(debris.active, false, 'it disappears after resting');
  const restWindow = restedFor + waited;
  assert.ok(restWindow > 2 && restWindow < 2.8, `rested about two seconds (${restWindow.toFixed(2)}s)`);
});

test('a blast is drawn from across the field, not only up close', () => {
  // One instanced mesh at a fixed pool size, so a longer view distance adds
  // instances to an existing draw call. 140 m must be inside it: a shell hit
  // two hundred metres away is not worth drawing, one at 130 m is.
  const matrix = new THREE.Matrix4();
  const spawnMatrix = new THREE.Matrix4();

  const near = new VoxelDebrisSystem(scene);
  near.spawn(0, 8, 0, 1, 8, { x: 0, z: 0 });
  near.mesh.getMatrixAt(0, spawnMatrix);
  near.update(DT, { x: 130, y: 9, z: 0 }, groundAt);
  near.mesh.getMatrixAt(0, matrix);
  assert.ok(!matrix.equals(spawnMatrix), 'a chip 130 m away is still stepped and drawn');

  const far = new VoxelDebrisSystem(scene);
  far.spawn(0, 8, 0, 1, 8, { x: 0, z: 0 });
  far.mesh.getMatrixAt(0, spawnMatrix);
  far.update(DT, { x: 200, y: 9, z: 0 }, groundAt);
  far.mesh.getMatrixAt(0, matrix);
  assert.ok(matrix.equals(spawnMatrix), 'a chip 200 m away keeps its last matrix');
});

test('a full debris pool keeps the chips nearest the camera', () => {
  const system = new VoxelDebrisSystem(scene);
  const camera = { x: 0, y: 9, z: 0 };

  // Fill the pool with chips at the camera, then park one 60 m away.
  for (let i = 0; i < 239; i++) system.spawn(0, 8, 0, 2, 8, { x: 0, z: 0 });
  system.spawn(60, 8, 0, 2, 8, { x: 60, z: 0 });
  system.update(DT, camera, groundAt);
  const farIndex = system.items.findIndex((item) => item.x > 30);
  assert.ok(farIndex >= 0, 'the far chip is in the pool');

  // A blast 120 m away must not take a slot from the chips at the camera.
  const snapshot = () => system.items.map((item) => `${item.x.toFixed(3)},${item.z.toFixed(3)}`).join('|');
  const before = snapshot();
  system.spawn(120, 8, 0, 2, 8, { x: 120, z: 0 });
  assert.equal(snapshot(), before, 'the far blast is dropped, not drawn over a nearer one');
  assert.equal(system.items.filter((item) => item.active).length, 240, 'the pool stays full');

  // A blast at the camera does take the farthest chip's slot.
  system.spawn(0, 8, 0, 2, 8, { x: 0, z: 0 });
  assert.ok(system.items[farIndex].x < 2, 'the new near chip took the farthest slot');
  assert.equal(system.items.some((item) => item.x > 30), false, 'the far chip is gone');
});

test('the debris pool is bounded and reuses free slots', () => {
  const system = new VoxelDebrisSystem(scene);
  for (let i = 0; i < 400; i++) system.spawn(i % 20, 8, Math.floor(i / 20), 2, 8, { x: 0, z: 0 });
  const active = system.items.filter((item) => item.active).length;
  assert.equal(active, system.items.length, 'every slot is live');
  assert.equal(system.items.length, 240, 'a fixed pool, not one mesh per block');
  assert.equal(system.mesh.isInstancedMesh, true, 'one instanced draw call for all debris');

  // A slot a faded chip leaves free is taken again, before the pool spills.
  system.items[0].active = false;
  system.activeCount -= 1;
  system.spawn(0, 8, 0, 2, 8, { x: 0, z: 0 });
  assert.equal(system.items[0].active, true, 'the freed slot is reused');
  assert.equal(system.items.filter((item) => item.active).length, 240, 'and the pool is full again');
});

test('only live debris slots are submitted to the GPU', () => {
  const system = new VoxelDebrisSystem(scene);
  for (let i = 0; i < 24; i++) system.spawn(i % 4, 8, 0, 2, 8, { x: 0, z: 0 });
  assert.equal(system.mesh.count, 24, 'the draw covers the 24 live chips, not the 240-slot pool');
  runOn(system, 7);
  assert.equal(system.mesh.count, 0, 'an expired pool submits no instances');
  assert.equal(system.mesh.visible, false, 'and hides the draw');
  system.spawn(0, 8, 0, 2, 8, { x: 0, z: 0 });
  assert.equal(system.mesh.count, 1, 'a new chip reuses slot 0 and draws one instance');
});

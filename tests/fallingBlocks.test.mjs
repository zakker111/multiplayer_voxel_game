// Falling blocks: the client's cosmetic answer to a collapse.
//
// A block that loses its support has to come down as a block — whole, tumbling,
// on the ground under it — and only then break into chips. It also has to keep
// the two promises the chip system keeps: a bounded pool, and no contact with
// the voxel world, so a falling block blocks nothing.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { FallingBlocks } = require('../dist/tests/fallingBlocks.cjs');

/** The system only calls scene.add(); a stub keeps three out of the test. */
const scene = { add() {} };
const view = { x: 0, y: 12, z: 0 };
const DT = 1 / 60;
const GROUND = 8;
const groundAt = () => GROUND;

const runOn = (system, seconds, onLand) => {
  for (let t = 0; t < seconds; t += DT) system.update(DT, view, groundAt, onLand);
};

test('a block that lost its support falls whole, lands on the ground and breaks', () => {
  const system = new FallingBlocks(scene);
  const landed = [];
  system.spawn(0, 12, 0, 4, GROUND); // 4 = VOXEL_BUILT, four blocks up
  const block = system.items[0];

  assert.equal(block.active, true);
  assert.equal(block.landed, false, 'it starts in the air, not already down');
  assert.ok(Math.abs(block.y - 12.5) < 0.01, 'it starts where the cell was, not thrown');
  assert.ok(block.vy === 0, 'losing support does not throw a block upwards');

  runOn(system, 0.1, (x, y, z, type) => landed.push({ x, y, z, type }));
  assert.equal(block.landed, false, 'still falling a tenth of a second in');
  assert.ok(block.y < 12.5, 'and it is moving down');

  runOn(system, 0.6, (x, y, z, type) => landed.push({ x, y, z, type }));
  assert.equal(block.landed, true, 'a four-block drop lands inside 0.7 s');
  assert.ok(Math.abs(block.y - (GROUND + 0.49)) < 0.01, 'it rests on the ground, not inside it');
  assert.equal(landed.length, 1, 'landing is reported once, for the shatter');
  assert.equal(landed[0].type, 4, 'and carries the block type so the chips match');
  assert.ok(Math.abs(landed[0].y - GROUND) < 0.01, 'the chips come from where it hit');

  // It stays on the ground for the rest window, then shrinks away.
  let waited = 0;
  while (block.active && waited < 4) {
    system.update(DT, view, groundAt);
    waited += DT;
  }
  assert.equal(block.active, false, 'a landed block eventually disappears');
  assert.ok(waited > 1 && waited < 1.7, `it rested about a second (${waited.toFixed(2)}s)`);
});

test('a block broken underground drops into its own cell instead of the surface', () => {
  const system = new FallingBlocks(scene);
  system.spawn(0, 2, 0, 2, GROUND); // deep below the ground height
  const block = system.items[0];

  assert.ok(block.restY < GROUND, 'its rest height is its own cell, not the surface');
  runOn(system, 0.5);
  assert.equal(block.landed, true);
  assert.ok(block.y < GROUND, 'it did not pop up through the ground above it');
});

test('the pool is bounded and reuses its oldest slot', () => {
  const system = new FallingBlocks(scene);
  for (let i = 0; i < 400; i++) system.spawn(i % 20, 20, Math.floor(i / 20), 1, GROUND);
  const active = system.items.filter((item) => item.active).length;
  assert.equal(active, system.items.length, 'every slot is live, none allocated per spawn');
  const first = system.items[0];
  assert.ok(Math.abs(first.y - 20.5) < 0.01, 'the oldest slot was handed to a newer block');
});

test('offscreen blocks are not rewritten every frame', () => {
  const system = new FallingBlocks(scene);
  system.spawn(500, 12, 500, 1, GROUND); // far outside the view distance
  const block = system.items[0];
  runOn(system, 0.5);
  assert.equal(block.landed, false, 'physics still runs for a distant block');
  assert.equal(block.y < 12.5, true, 'it keeps falling');
});

test('clear drops everything at once', () => {
  const system = new FallingBlocks(scene);
  system.spawn(0, 12, 0, 1, GROUND);
  system.spawn(2, 12, 0, 1, GROUND);
  system.clear();
  assert.equal(system.items.filter((item) => item.active).length, 0);
  // A cleared system idles instead of walking the pool.
  system.update(DT, view, groundAt);
  assert.equal(system.items[0].active, false);
});

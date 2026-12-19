import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { measureClientScene } = require('../dist/tests/clientPerf.cjs');

// The client probe is only useful as a gate if its counts are code facts. These
// pin the two that must not drift: a part kind is created and drawn once no
// matter how many bodies and props carry it, and the per-frame bake stays small.
test('client scene draws one call and one material per part kind', () => {
  const scene = measureClientScene({ bots: 13, props: 6, frames: 5 });
  assert.ok(scene.distinctKinds > 20, `expected the bot rig plus props to be many kinds, got ${scene.distinctKinds}`);
  assert.equal(scene.createdMaterials, scene.distinctKinds, 'a material was created per part instead of per kind');
  assert.equal(scene.createdGeometries, scene.distinctKinds, 'a geometry was created per part instead of per kind');
  assert.ok(scene.parts > scene.bots, 'bots did not produce batched parts');
  assert.ok(scene.batchedMeshes > 0, 'part batches are drawn as merged meshes');
});

test('draw calls and materials do not grow with the roster', () => {
  const light = measureClientScene({ bots: 3, props: 14, frames: 2 });
  const heavy = measureClientScene({ bots: 24, props: 14, frames: 2 });
  assert.equal(heavy.drawCalls, light.drawCalls, 'draw calls grew with more bodies and props');
  assert.equal(heavy.materials, light.materials, 'materials grew with more bodies and props');
  assert.ok(heavy.parts > light.parts, 'batched parts did not grow with the scene');
});

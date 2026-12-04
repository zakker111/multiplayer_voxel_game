// Effect instancing: a firefight draws one call per family instead of one per
// particle, and a shared material still fades each particle on its own clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  measureEffectScene, createEffectBatch, EffectWriter, EFFECT_FAMILIES,
} = require('../dist/tests/clientPerf.cjs');
const THREE = require('three');

test('a firefight draws one call per family, not one per particle', () => {
  const effects = measureEffectScene({ frames: 20 });

  assert.ok(effects.instances >= 200, `expected a full firefight, got ${effects.instances} particles`);
  assert.equal(effects.batched.drawCalls, effects.families,
    `batched draw calls ${effects.batched.drawCalls} should equal ${effects.families} families`);
  assert.equal(effects.batched.materials, effects.families, 'one material per family');
  assert.equal(effects.batched.geometries, effects.families, 'one geometry per family');
  assert.equal(effects.legacy.drawCalls, effects.instances, 'the old path drew one mesh per particle');
  assert.ok(effects.legacy.materials >= effects.instances, 'the old path made a material per particle');
  assert.ok(effects.batched.drawCalls < effects.legacy.drawCalls / 10,
    `batched ${effects.batched.drawCalls} vs old ${effects.legacy.drawCalls} is not an order of magnitude`);
  // The per-frame write cost is gated by `measure:client --check`, not here:
  // wall-clock in a parallel suite measures the machine, not the code.
});

test('each instance carries its own colour and alpha on the shared material', () => {
  const scene = new THREE.Scene();
  const { geometry, material } = EFFECT_FAMILIES.tracer();
  const batch = createEffectBatch(scene, geometry, material, 4);
  const writer = new EffectWriter(batch, 'tracer');

  writer.push(new THREE.Vector3(1, 2, 3), undefined, undefined, 0xff0000, 1);
  writer.push(new THREE.Vector3(4, 5, 6), undefined, undefined, 0x00ff00, 0.25);
  writer.finish();

  assert.equal(batch.mesh.count, 2, 'both particles are drawn');
  assert.equal(batch.mesh.visible, true);
  assert.equal(batch.opacity.getX(0), 1);
  assert.equal(batch.opacity.getX(1), 0.25, 'the second particle has its own fade');
  assert.equal(batch.colors.getX(1), 0, 'red channel of the second tint');
  assert.equal(batch.colors.getY(1), 1, 'green channel of the second tint');
  assert.ok(batch.mesh.geometry.getAttribute('instanceOpacity'), 'the shader reads a per-instance alpha attribute');
  assert.equal(typeof material.customProgramCacheKey, 'function');
  assert.equal(material.customProgramCacheKey(), 'voxel-instanced-opacity',
    'every family shares one program');
});

test('a batch with nothing live draws nothing', () => {
  const scene = new THREE.Scene();
  const { geometry, material } = EFFECT_FAMILIES.spark();
  const batch = createEffectBatch(scene, geometry, material, 4);
  const writer = new EffectWriter(batch, 'spark');

  writer.push(new THREE.Vector3(), undefined, undefined, 0xffffff, 1);
  writer.finish();
  assert.equal(batch.mesh.visible, true);

  writer.reset();
  writer.finish();
  assert.equal(batch.mesh.count, 0);
  assert.equal(batch.mesh.visible, false, 'an idle family is skipped by the renderer');
});

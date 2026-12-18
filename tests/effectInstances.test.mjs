// Effect instancing: a firefight draws one call per family instead of one per
// particle, and a shared material still fades each particle on its own clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  measureEffectScene, measureSustainedFire, createEffectBatch, EffectWriter, EFFECT_FAMILIES,
  MAX_LIVE_TRACERS, MAX_LIVE_SPARKS,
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
  const writer = new EffectWriter(batch);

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

// Sustained fire is the case the caps exist for: shots arrive faster than their
// effects expire, so the live lists must stop at their caps rather than grow with
// the shot rate. The harness runs the real push/trim functions the game calls.
test('sustained fire holds the tracer and spark lists at their caps', () => {
  const fire = measureSustainedFire({ frames: 600, shotsPerFrame: 4, sparksPerShot: 6 });

  assert.equal(MAX_LIVE_TRACERS, 96, 'the tracer cap is 96');
  assert.equal(MAX_LIVE_SPARKS, 64, 'the spark cap is 64');
  assert.ok(fire.shots > MAX_LIVE_TRACERS * 10,
    `expected sustained fire, got only ${fire.shots} shots`);
  assert.equal(fire.tracers.peak, MAX_LIVE_TRACERS,
    `the tracer list peaked at ${fire.tracers.peak}, not its ${MAX_LIVE_TRACERS} cap`);
  assert.equal(fire.tracers.final, MAX_LIVE_TRACERS,
    `the tracer list is ${fire.tracers.final} while the fire continues`);
  assert.equal(fire.sparks.peak, MAX_LIVE_SPARKS,
    `the spark list peaked at ${fire.sparks.peak}, not its ${MAX_LIVE_SPARKS} cap`);
  assert.ok(fire.sparks.final <= MAX_LIVE_SPARKS,
    `the spark list ended at ${fire.sparks.final}`);
  // Oldest first: the burst that just fired is drawn whole, the oldest has given
  // up all of its sparks.
  assert.equal(fire.sparks.newestFlash, 6, 'the newest burst keeps its sparks');
  assert.equal(fire.sparks.oldestFlash, 0, 'the oldest burst gives its sparks up first');
});

// A spark takes the fast path: identity rotation and unit scale written straight
// into the instance buffer. It must produce exactly what the composed write did.
test('a flat spark write matches a composed one', () => {
  const make = () => {
    const scene = new THREE.Scene();
    const { geometry, material } = EFFECT_FAMILIES.spark();
    return new EffectWriter(createEffectBatch(scene, geometry, material, 4));
  };
  const composed = make();
  const flat = make();
  const position = new THREE.Vector3(3, -2, 7.5);

  composed.push(position, undefined, undefined, 0xffdd44, 0.95);
  flat.pushFlat(position, 0xffdd44, 0.95);
  composed.finish();
  flat.finish();

  assert.deepEqual(
    Array.from(flat.batch.mesh.instanceMatrix.array.slice(0, 16)),
    Array.from(composed.batch.mesh.instanceMatrix.array.slice(0, 16)),
    'the flat write composes the same transform as push() with no rotation and unit scale',
  );
  assert.deepEqual(
    Array.from(flat.batch.colors.array.slice(0, 3)),
    Array.from(composed.batch.colors.array.slice(0, 3)),
    'the tint matches',
  );
  assert.ok(Math.abs(flat.batch.opacity.getX(0) - 0.95) < 1e-6, 'the alpha matches');
  assert.equal(flat.batch.mesh.count, 1);
});

test('a batch with nothing live draws nothing', () => {
  const scene = new THREE.Scene();
  const { geometry, material } = EFFECT_FAMILIES.spark();
  const batch = createEffectBatch(scene, geometry, material, 4);
  const writer = new EffectWriter(batch);

  writer.push(new THREE.Vector3(), undefined, undefined, 0xffffff, 1);
  writer.finish();
  assert.equal(batch.mesh.visible, true);

  writer.reset();
  writer.finish();
  assert.equal(batch.mesh.count, 0);
  assert.equal(batch.mesh.visible, false, 'an idle family is skipped by the renderer');
});

// RULE: effects are voxel based too. Every effect family, including impacts,
// muzzle flash and brass, must be a box geometry so no sphere, cone, cylinder
// or ring shape comes back.
test('every effect family is built from box geometry only', () => {
  for (const [name, factory] of Object.entries(EFFECT_FAMILIES)) {
    const { geometry } = factory();
    assert.equal(geometry.type, 'BoxGeometry', `${name} must use a box geometry`);
    assert.ok(
      geometry.parameters.width > 0 && geometry.parameters.height > 0 && geometry.parameters.depth > 0,
      `${name} box has a positive size`,
    );
    geometry.dispose();
  }
});

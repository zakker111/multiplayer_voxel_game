// The muzzle flash pool: after a flash is released, the next shot must reuse its
// flash, part and spark objects instead of allocating a new set.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { MuzzleFlashPool } = require('../dist/tests/effectAlloc.cjs');
const THREE = require('three');

test('a pooled muzzle flash reuses its parts and sparks after release', () => {
  const pool = new MuzzleFlashPool(2);
  const position = new THREE.Vector3(1, 2, 3);
  const direction = new THREE.Vector3(0, 0, 1);

  const first = pool.spawn(position, direction, 6, 0.07);
  assert.equal(first.parts.length, 4, 'the flash has its core, flame and two blades');
  assert.equal(first.sparks.length, 6, 'each flash owns six spark slots');
  assert.equal(first.sparkCount, 6);
  const firstPart = first.parts[0];
  const firstSpark = first.sparks[0];
  const firstParts = first.parts;
  const firstSparks = first.sparks;
  const firstTransforms = [
    ...first.parts.flatMap((part) => [part.position, part.quaternion, part.scale]),
    ...first.sparks.flatMap((spark) => [spark.position, spark.velocity]),
  ];

  pool.release(first);
  const second = pool.spawn(position, direction, 6, 0.07);

  assert.equal(second, first, 'the flash object itself came back from the pool');
  assert.equal(second.parts, firstParts, 'the parts array was reused');
  assert.equal(second.sparks, firstSparks, 'the sparks array was reused');
  assert.equal(second.parts[0], firstPart, 'the part object was reused');
  assert.equal(second.sparks[0], firstSpark, 'the spark object was reused');
  assert.equal(second.parts.length, 4);
  assert.equal(second.sparks.length, 6);
  assert.equal(second.sparkCount, 6);

  // Spawn writes into the existing transform objects; it allocates no vectors
  // or quaternions. Identity is stronger than equal values here.
  const secondTransforms = [
    ...second.parts.flatMap((part) => [part.position, part.quaternion, part.scale]),
    ...second.sparks.flatMap((spark) => [spark.position, spark.velocity]),
  ];
  assert.equal(secondTransforms.length, firstTransforms.length);
  secondTransforms.forEach((transform, index) => {
    assert.equal(transform, firstTransforms[index], `transform ${index} was reused, not replaced`);
  });
});

test('the pooled spark cap drops the oldest sparks without resizing arrays', () => {
  const pool = new MuzzleFlashPool(12);
  const position = new THREE.Vector3();
  const direction = new THREE.Vector3(0, 0, 1);
  const flashes = [];
  for (let i = 0; i < 12; i++) flashes.push(pool.spawn(position, direction, 6, 0.07));

  pool.trimSparks(flashes, 64);

  const total = flashes.reduce((sum, flash) => sum + flash.sparkCount, 0);
  assert.equal(total, 64);
  assert.equal(flashes[0].sparkCount, 0, 'the oldest flash gives its sparks up first');
  assert.equal(flashes[1].sparkCount, 4, 'the next oldest loses only what the cap requires');
  assert.equal(flashes[11].sparkCount, 6, 'the newest flash keeps its burst whole');
  assert.equal(flashes[0].sparks.length, 6, 'the backing arrays keep their capacity');
});

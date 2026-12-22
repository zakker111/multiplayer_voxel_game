// Shared ballistics: the mortar's arc is solved from the point the gunner
// aimed at, and the client draws the same path the server simulates.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {
  ballisticVelocity, ballisticRange, shellArc, blastBuildHits, blastDistance, blastFalloff, mortarImpactPoint,
  droppedShotImpact,
  MORTAR_SHELL_SPEED, CANNON_SHELL_SPEED, MORTAR_DISPERSION,
} = require('../dist/tests/ballistics.cjs');
const { CANNON_BLAST_RADIUS, CANNON_BLAST_DAMAGE } = require('../dist/tests/sharedTypes.cjs');

const GRAVITY = 18; // EMPLACEMENT_SHELL_GRAVITY

test('an MG nest round that hits nothing lands on the ground below', () => {
  // A flat shot over open ground: the horizontal ray finds no wall, so the
  // round drops from the end of its range onto the floor under it.
  const origin = { x: 0, y: 10, z: 0 };
  const direction = { x: 1, y: 0, z: 0 };
  const range = 130;
  const raycast = (o, d, max) => {
    if (d.y < -0.5) {
      const distance = o.y - 0.5;
      return distance <= max ? { distance, voxelPos: { x: Math.floor(o.x), y: 0, z: Math.floor(o.z) } } : null;
    }
    return null;
  };
  const drop = droppedShotImpact(origin, direction, range, raycast);
  assert.ok(drop, 'a miss still comes down somewhere');
  assert.equal(drop.point.x, range, 'it falls at the end of the range');
  assert.equal(drop.point.y, 0.5, 'on the ground, not in the air');
  assert.ok(drop.direction.y < 0, 'the tracer is aimed down at the landing');
  assert.equal(drop.voxel.y, 0, 'and names the tile it chips');
  assert.ok(drop.distance > range, 'the flight is the diagonal to the ground');

  // A round that does strike something keeps that hit, not a dropped one.
  const wall = droppedShotImpact(origin, direction, range, (o, d, max) => (
    d.y < -0.5 ? null : (max >= 40 ? { distance: 40, voxelPos: { x: 40, y: 5, z: 0 } } : null)
  ));
  assert.equal(wall.distance, 40);
  assert.deepEqual(wall.voxel, { x: 40, y: 5, z: 0 });
});

test('a mortar solution lands on the point it was aimed at', () => {
  const origin = { x: 0, y: 10, z: 0 };
  for (const range of [30, 60, 90, 120]) {
    const target = { x: range, y: 10, z: 0 };
    const velocity = ballisticVelocity(origin, target, MORTAR_SHELL_SPEED, GRAVITY, 'high');
    assert.ok(velocity, `a ${range}m shot is solvable`);
    const arc = shellArc(origin, velocity, {
      gravity: GRAVITY, step: 0.05, maxTime: 12, groundAt: () => 10,
    });
    const miss = Math.hypot(arc.impact.x - target.x, arc.impact.z - target.z);
    assert.ok(miss < 1.5, `landed ${miss.toFixed(2)}m from a ${range}m target`);
  }
});

test('the mortar can reach its full range band and refuses the impossible', () => {
  assert.ok(ballisticRange(MORTAR_SHELL_SPEED, GRAVITY) >= 140, 'the mortar\'s 140m band is reachable');
  assert.equal(
    ballisticVelocity({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, MORTAR_SHELL_SPEED, GRAVITY),
    null,
    'no horizontal distance has no solution',
  );
  assert.equal(
    ballisticVelocity({ x: 0, y: 0, z: 0 }, { x: 400, y: 0, z: 0 }, MORTAR_SHELL_SPEED, GRAVITY),
    null,
    'a point past the muzzle speed is unreachable',
  );
});

test('a mortar round scatters inside the ring instead of hitting one tile', () => {
  const from = { x: 0, y: 10, z: 0 };
  const aim = { x: 80, z: 0 };
  const spec = { minRange: 25, maxRange: 120 };
  const groundAt = () => 10;
  const impacts = new Set();
  for (let i = 0; i < 60; i++) {
    const impact = mortarImpactPoint(aim, from, spec, groundAt);
    const offset = Math.hypot(impact.x - aim.x, impact.z - aim.z);
    assert.ok(offset <= MORTAR_DISPERSION + 1e-9, `scattered ${offset.toFixed(2)}m from the aim`);
    impacts.add(`${impact.x.toFixed(2)},${impact.z.toFixed(2)}`);
  }
  assert.ok(impacts.size > 50, 'consecutive rounds do not all land on the same tile');
});

test('scatter stays inside the range band and snaps to the ground', () => {
  const from = { x: 0, y: 0, z: 0 };
  const spec = { minRange: 25, maxRange: 120 };
  const groundAt = () => 7;
  // Aim on each edge with a scatter that would leave the band.
  const near = mortarImpactPoint({ x: 25, z: 0 }, from, spec, groundAt, () => 0.5);
  const far = mortarImpactPoint({ x: 120, z: 0 }, from, spec, groundAt, () => 0.5);
  for (const [label, impact] of [['near', near], ['far', far]]) {
    const range = Math.hypot(impact.x - from.x, impact.z - from.z);
    assert.ok(range >= spec.minRange - 1e-9 && range <= spec.maxRange + 1e-9, `${label} round left the band at ${range.toFixed(2)}m`);
    assert.equal(impact.y, 7, `${label} round sits on the ground`);
  }
  const seeded = () => 0.42;
  assert.deepEqual(
    mortarImpactPoint({ x: 60, z: 0 }, from, spec, groundAt, seeded),
    mortarImpactPoint({ x: 60, z: 0 }, from, spec, groundAt, seeded),
    'a supplied random makes the burst reproducible for tests',
  );
});

test('the cannon fires flat where the mortar lobs, so the two read as different guns', () => {
  const origin = { x: 0, y: 0, z: 0 };
  const target = { x: 100, y: 0, z: 0 };
  const cannon = ballisticVelocity(origin, target, CANNON_SHELL_SPEED, GRAVITY, 'low');
  const mortar = ballisticVelocity(origin, target, MORTAR_SHELL_SPEED, GRAVITY, 'high');
  assert.ok(cannon && mortar);
  const cannonPitch = Math.atan2(cannon.y, Math.hypot(cannon.x, cannon.z));
  const mortarPitch = Math.atan2(mortar.y, Math.hypot(mortar.x, mortar.z));
  assert.ok((cannonPitch * 180) / Math.PI < 4, `the cannon barely pitches (${((cannonPitch * 180) / Math.PI).toFixed(1)}°)`);
  assert.ok((mortarPitch * 180) / Math.PI > 30, `the mortar lobs (${((mortarPitch * 180) / Math.PI).toFixed(1)}°)`);

  // The mortar also reaches further than the cannon's band.
  const { emplacementSpec } = require('../dist/tests/sharedTypes.cjs');
  assert.ok(emplacementSpec('mortar').maxRange > emplacementSpec('cannon').maxRange, 'the mortar out-ranges the cannon');
});

test('the high arc clears cover and the low arc stays flat', () => {
  const origin = { x: 0, y: 0, z: 0 };
  const target = { x: 50, y: 0, z: 0 };
  const high = ballisticVelocity(origin, target, MORTAR_SHELL_SPEED, GRAVITY, 'high');
  const low = ballisticVelocity(origin, target, CANNON_SHELL_SPEED, GRAVITY, 'low');
  assert.ok(high.y > 20, 'the mortar launches steeply');
  assert.ok(low.y < 6, 'the cannon round is nearly flat');

  const highPeak = Math.max(...shellArc(origin, high, { gravity: GRAVITY, step: 0.05, maxTime: 12 }).points.map((p) => p.y));
  const lowPeak = Math.max(...shellArc(origin, low, { gravity: GRAVITY, step: 0.05, maxTime: 12 }).points.map((p) => p.y));
  assert.ok(highPeak > lowPeak, 'the mortar arc peaks higher');
});

test('one blast damages a directly hit build exactly once at full power', () => {
  // The build sits at the impact height (its 0.6m body offset included), so the
  // centre of the blast is a direct hit at distance zero.
  const impact = { x: 4, y: 10.6, z: 0 };
  const builds = [
    { id: 'struck', team: 'red', position: { x: 4, y: 10, z: 0 } },
    { id: 'near', team: 'red', position: { x: 7, y: 10, z: 0 } },
    { id: 'friendly', team: 'blue', position: { x: 4, y: 10, z: 0 } },
    { id: 'far', team: 'red', position: { x: 30, y: 10, z: 0 } },
  ];

  const hits = blastBuildHits('blue', impact, CANNON_BLAST_RADIUS, CANNON_BLAST_DAMAGE, builds);
  const struck = hits.filter((hit) => hit.build.id === 'struck');
  assert.equal(struck.length, 1, 'the struck build appears exactly once: no second direct-hit pass');
  assert.equal(struck[0].damage, CANNON_BLAST_DAMAGE, 'it takes one full blast, not double');

  assert.equal(hits.filter((hit) => hit.build.id === 'friendly').length, 0, 'friendly builds are spared');
  assert.equal(hits.filter((hit) => hit.build.id === 'far').length, 0, 'builds outside the radius are spared');
  const near = hits.find((hit) => hit.build.id === 'near');
  assert.ok(near && near.damage > 0 && near.damage < CANNON_BLAST_DAMAGE, 'splash falls off with distance');
  assert.equal(
    near.damage,
    blastFalloff(CANNON_BLAST_DAMAGE, CANNON_BLAST_RADIUS, blastDistance(impact, { x: 7, y: 10.6, z: 0 })),
    'the list uses the shared oval falloff',
  );

  // The burst is an oval: the same gap hurts less straight up than it does
  // along the ground, and less to the side than it does down the round's path.
  const flat = blastDistance({ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 });
  assert.ok(flat < 2, 'a gap along the ground counts as less than its length');
  assert.equal(blastDistance({ x: 0, y: 0, z: 0 }, { x: 0, y: 2, z: 0 }), 2, 'height is measured as-is');
  const ahead = blastDistance({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 2 }, { x: 0, y: 0, z: 1 });
  const aside = blastDistance({ x: 0, y: 0, z: 0 }, { x: 2, y: 0, z: 0 }, { x: 0, y: 0, z: 1 });
  assert.ok(ahead < aside, 'the oval reaches further along the round than across it');

  // One falloff rule for both callers: full at the centre, a 1-point minimum
  // anywhere inside the radius, and nothing outside it.
  assert.equal(blastFalloff(CANNON_BLAST_DAMAGE, CANNON_BLAST_RADIUS, 0), CANNON_BLAST_DAMAGE);
  assert.equal(blastFalloff(CANNON_BLAST_DAMAGE, CANNON_BLAST_RADIUS, CANNON_BLAST_RADIUS), 1);
  assert.equal(blastFalloff(CANNON_BLAST_DAMAGE, CANNON_BLAST_RADIUS, CANNON_BLAST_RADIUS + 0.01), 0);
});

test('a shot lands earlier when the ground is raised', () => {
  const origin = { x: 0, y: 20, z: 0 };
  const target = { x: 40, y: 20, z: 0 };
  const velocity = ballisticVelocity(origin, target, MORTAR_SHELL_SPEED, GRAVITY, 'high');
  const flat = shellArc(origin, velocity, { gravity: GRAVITY, step: 0.05, maxTime: 12, groundAt: () => 0 });
  const hill = shellArc(origin, velocity, { gravity: GRAVITY, step: 0.05, maxTime: 12, groundAt: () => 18 });
  assert.ok(hill.impact.x < flat.impact.x, 'terrain in the way stops the shell sooner');
  assert.ok(hill.points.length < flat.points.length);
});

test('a mortar aimed at its own position still scatters to a finite point', () => {
  const from = { x: 10, y: 9, z: 10 };
  const impact = mortarImpactPoint({ x: 10, z: 10 }, from, { minRange: 8, maxRange: 80 }, () => 9, () => 0);
  assert.ok(Number.isFinite(impact.x) && Number.isFinite(impact.z), 'finite impact');
  assert.ok(Math.abs(impact.x - (from.x + 8)) < 1e-9, 'at least minRange away');
  assert.equal(blastFalloff(CANNON_BLAST_DAMAGE, CANNON_BLAST_RADIUS, NaN), 0, 'NaN distance deals no damage');
});


test('a miss falls to the bedrock floor, not just to y = 0', () => {
  // A deep mine shaft can have its floor below zero. The default floor must be
  // the world floor, or the drop ray stops in mid-air and the tracer vanishes.
  const deep = droppedShotImpact(
    { x: 0, y: 10, z: 0 },
    { x: 1, y: 0, z: 0 },
    130,
    (o, d, max) => {
      if (d.y >= -0.5) return null;
      const distance = o.y - (-35.5);
      return distance <= max ? { distance, voxelPos: { x: 130, y: -36, z: 0 } } : null;
    },
  );
  assert.ok(deep, 'the round still finds the deep floor');
  assert.equal(deep.point.y, -35.5, 'it lands on the shaft floor');
});

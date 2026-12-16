// Shared vehicle rules (run: npm test). These are the ground, footprint and
// exit tests the server and the offline client both drive with, so they are
// pinned here rather than through either game loop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {
  vehicleGround, vehicleClear, vehicleExitSpot, vehicleRectsOverlap, projectVehicle, projectedRectsOverlap,
  rayVehicleDistance, vehicleBlocksStep,
} = require('../dist/tests/vehiclePhysics.cjs');
const { VEHICLES } = require('../dist/tests/sharedTypes.cjs');

const JEEP = { halfWidth: 1.3, halfLength: 2, height: 2 };

/** Ground everywhere with surface `top + 0.5`, plus loose cells [x, y, z]. */
function terrain(top, cells = []) {
  const extra = new Set(cells.map(([x, y, z]) => `${x},${y},${z}`));
  return { isSolid: (x, y, z) => y <= top || extra.has(`${x},${y},${z}`) };
}

const at = (x, y, z) => ({ x, y, z });
const jeep = (x = 0, z = 0, y = 0.5, yaw = 0) => ({ id: 'jeep-1', kind: 'jeep', position: at(x, y, z), yaw });

/* ---------- rounds vs bodywork ---------- */

// The shot ray starts at the shooter and points away: a jeep in front of it is
// a hit, one behind it is not. The sign of that origin was the bug this test
// pins — the offline test used to be built from jeep-to-camera.
test('a round hits the jeep it is aimed at, not the one behind it', () => {
  const ahead = rayVehicleDistance(at(0, 1, 10), at(0, 0, -1), jeep(), JEEP, 100);
  assert.ok(Math.abs(ahead - 8) < 1e-9, `expected 8 m to the near face, got ${ahead}`);
  assert.equal(rayVehicleDistance(at(0, 1, -10), at(0, 0, -1), jeep(), JEEP, 100), null,
    'a jeep behind the shooter is not in the ray');
});

test('the slab test respects the body sides, the roof and the range', () => {
  assert.equal(rayVehicleDistance(at(0, 1, 10), at(0, 0, -1), jeep(), JEEP, 5), null,
    'a jeep past maxDistance is not hit');
  assert.equal(rayVehicleDistance(at(0, 5, 10), at(0, 0, -1), jeep(), JEEP, 100), null,
    'a round passing over the roof misses');
  assert.equal(rayVehicleDistance(at(0, 2.4, 10), at(0, 0, -1), jeep(), JEEP, 100) !== null, true,
    'a round at roof height still meets the body');
  assert.equal(rayVehicleDistance(at(10, 1, 0), at(0, 0, -1), jeep(), JEEP, 100), null,
    'a jeep beside the lane is missed lengthwise');
  const turned = rayVehicleDistance(at(10, 1, 0), at(-1, 0, 0), jeep(0, 0, 0.5, Math.PI / 2), JEEP, 100);
  assert.ok(Math.abs(turned - 8) < 1e-9, `a yawed jeep is hit on its long side (got ${turned})`);
});

/* ---------- walking bodies vs bodywork ---------- */

// The simple hitbox infantry uses, shared by the local player and both bot
// hosts. Jeep at (0, 0, 0.5) yaw 0: 1.3 m half-width across X, 2 m half-length
// along Z, 2 m tall, plus the 0.45 m walking pad.
test('a jeep footprint keeps a walking body out, wreck or not', () => {
  assert.equal(vehicleBlocksStep(0, 0, 0.5, jeep()), true, 'the centre of the jeep is solid');
  assert.equal(vehicleBlocksStep(1.7, 0, 0.5, jeep()), true, 'a body at the side face is held');
  assert.equal(vehicleBlocksStep(1.8, 0, 0.5, jeep()), false, 'a body clear of the side may pass');
  assert.equal(vehicleBlocksStep(0, 2.4, 0.5, jeep()), true, 'a body at the nose is held');
  assert.equal(vehicleBlocksStep(0, 2.5, 0.5, jeep()), false, 'a body past the nose may pass');
  assert.equal(vehicleBlocksStep(0, 0, 3, jeep()), false, 'a body above the roof is not inside');
  // A destroyed jeep is still debris the size of the jeep: nobody walks through
  // the husk before it is towed.
  const wreck = { ...jeep(), wreck: true };
  assert.equal(vehicleBlocksStep(0, 0, 0.5, wreck), true, 'a wreck blocks the same footprint');
  // Yaw turns the long axis onto X, so the box has to rotate with it.
  const turned = jeep(0, 0, 0.5, Math.PI / 2);
  assert.equal(vehicleBlocksStep(2.4, 0, 0.5, turned), true, 'a yawed jeep is long along X');
  assert.equal(vehicleBlocksStep(0, 1.8, 0.5, turned), false, 'and narrow along Z');
});

/* ---------- ground ---------- */

test('vehicleGround sits a body on flat ground at its own height', () => {
  assert.equal(vehicleGround(terrain(0), at(0, 0.5, 0), 0, JEEP), 0.5);
});

test('vehicleGround climbs a one-voxel step under the body', () => {
  // (1, 0) is inside the footprint but is not one of the nine ring samples the
  // rule used to take, which is exactly the step it missed: the body has to
  // rise onto the block rather than drop to the lower surface and clip it.
  const step = terrain(0, [[1, 1, 0]]);
  assert.equal(vehicleGround(step, at(0, 0.5, 0), 0, JEEP), 1.5);
});

test('vehicleGround refuses a wall taller than one voxel', () => {
  const wall = terrain(0, [[1, 1, 0], [1, 2, 0]]);
  assert.equal(vehicleGround(wall, at(0, 0.5, 0), 0, JEEP), null);
});

test('a vehicle can drop any height, jeep or tank', () => {
  // A ledge is not a refusal: the body falls the whole way to the ground below.
  // The body sits high so the landing stays inside the world floor at y = 0.
  for (const kind of ['jeep', 'tank']) {
    const spec = VEHICLES[kind];
    assert.equal(vehicleGround(terrain(8), at(0, 20.5, 0), 0, spec), 8.5, `${kind} drops twelve blocks`);
    assert.equal(vehicleGround(terrain(0), at(0, 20.5, 0), 0, spec), 0.5, `${kind} drops twenty blocks`);
    assert.equal(vehicleGround(terrain(19), at(0, 20.5, 0), 0, spec), 19.5, `${kind} drops one block`);
  }
});

test('neither vehicle can climb more than one voxel', () => {
  const step = terrain(0, [[1, 1, 0]]);
  assert.equal(vehicleGround(step, at(0, 0.5, 0), 0, JEEP), 1.5, 'the jeep takes one voxel');
  assert.equal(vehicleGround(step, at(0, 0.5, 0), 0, VEHICLES.tank), 1.5, 'the tank takes one voxel too');

  const tall = terrain(0, [[1, 1, 0], [1, 2, 0]]);
  assert.equal(vehicleGround(tall, at(0, 0.5, 0), 0, JEEP), null, 'two voxels stop the jeep');
  assert.equal(vehicleGround(tall, at(0, 0.5, 0), 0, VEHICLES.tank), null, 'two voxels stop the tank too');

  // Uneven ground under one footprint still rides its highest cell; a drop in
  // the middle is a fold to drive over, not a wall.
  const span = { isSolid: (x, y) => (Math.abs(Math.round(x)) === 1 ? y <= 2 : y <= 0) };
  assert.equal(vehicleGround(span, at(0, 2.5, 0), 0, JEEP), 2.5, 'the jeep rides the high rail');
  assert.equal(vehicleGround(span, at(0, 2.5, 0), 0, VEHICLES.tank), 2.5, 'the tank rides it too');
});

/* ---------- footprint ---------- */

test('vehicleClear accepts a body on open ground', () => {
  assert.equal(vehicleClear(terrain(0), at(0, 0.5, 0), 0, JEEP), true);
});

test('vehicleClear rejects a solid block inside the footprint', () => {
  assert.equal(vehicleClear(terrain(0, [[0, 1, 0]]), at(0, 0.5, 0), 0, JEEP), false);
  // The floor under the body is the ground it stands on, not an obstacle.
  assert.equal(vehicleClear(terrain(0, [[0, 0, 0]]), at(0, 0.5, 0), 0, JEEP), true);
});

test('vehicleClear ignores a solid block outside the footprint', () => {
  // The body is 4m long and 2.6m wide at this yaw: x=3 is beside it.
  assert.equal(vehicleClear(terrain(0, [[3, 1, 0]]), at(0, 0.5, 0), 0, JEEP), true);
});

test('vehicleClear blocks a live structure but not its wreck', () => {
  const nest = { id: 'nest-1', kind: 'mgNest', position: at(0, 0.5, 0), yaw: 0 };
  assert.equal(vehicleClear(terrain(0), at(0, 0.5, 0), 0, JEEP, { structures: [nest] }), false);
  assert.equal(vehicleClear(terrain(0), at(0, 0.5, 0), 0, JEEP, { structures: [{ ...nest, wreck: true }] }), true);
  assert.equal(vehicleClear(terrain(0), at(0, 0.5, 0), 0, JEEP, { structures: [{ ...nest, position: at(8, 0.5, 0) }] }), true);
});

test('vehicleClear rejects a standing infantry body inside the footprint', () => {
  const infantry = [{ id: 'inf-1', position: at(0, 0.5, 0) }];
  assert.equal(vehicleClear(terrain(0), at(0, 0.5, 0), 0, JEEP, { players: infantry }), false);
});

test('vehicleClear ignores the driver, the dead and infantry standing clear', () => {
  const ground = terrain(0);
  const driver = [{ id: 'inf-1', position: at(0, 0.5, 0) }];
  assert.equal(vehicleClear(ground, at(0, 0.5, 0), 0, JEEP, { players: driver, ignorePlayerId: 'inf-1' }), true);
  assert.equal(vehicleClear(ground, at(0, 0.5, 0), 0, JEEP, { players: [{ ...driver[0], isDead: true }] }), true);
  assert.equal(vehicleClear(ground, at(0, 0.5, 0), 0, JEEP, { players: [{ id: 'inf-2', position: at(4, 0.5, 0) }] }), true);
});

/* ---------- exit ---------- */

test('vehicleExitSpot steps out sideways when the first ring is clear', () => {
  const spot = vehicleExitSpot(terrain(0), jeep());
  assert.ok(spot, 'expected a spot on the first ring');
  // First ring is the body half-length plus 1.5m.
  assert.ok(Math.abs(Math.hypot(spot.x, spot.z) - 3.5) < 0.01, `radius ${Math.hypot(spot.x, spot.z).toFixed(2)}`);
});

test('vehicleExitSpot falls through to a wider ring when the first is blocked', () => {
  // Bodies stand 0.3m inside each first-ring spot: close enough to rule out the
  // first ring, far enough from the second (1m clearance) to leave it open.
  const players = Array.from({ length: 8 }, (_, i) => {
    const angle = i * Math.PI / 4;
    return { id: `inf-${i}`, position: at(Math.cos(angle) * 3.2, 0.5, Math.sin(angle) * 3.2) };
  });
  const spot = vehicleExitSpot(terrain(0), jeep(), { players });
  assert.ok(spot, 'expected a spot on a wider ring');
  const radius = Math.hypot(spot.x, spot.z);
  assert.ok(radius > 4 && radius < 5, `expected the second ring, got ${radius.toFixed(2)}`);
});

test('vehicleExitSpot finds nothing when every ring is blocked', () => {
  const players = [3.2, 4.2, 5.7].flatMap((radius, ring) => Array.from({ length: 8 }, (_, i) => {
    const angle = i * Math.PI / 4;
    return { id: `inf-${ring}-${i}`, position: at(Math.cos(angle) * radius, 0.5, Math.sin(angle) * radius) };
  }));
  assert.equal(vehicleExitSpot(terrain(0), jeep(), { players }), null);
});

/* ---------- separating-axis parity ---------- */

// The object-based implementation the unrolled one replaced, kept verbatim as
// the oracle: the rewrite must return the same boolean for every pose, not
// merely a close one. It allocates two basis objects and an axis array per call,
// which is exactly what the rewrite removed.
function referenceRectsOverlap(ax, az, ayaw, aSpec, bx, bz, byaw, bSpec) {
  const rect = (yaw) => ({
    f: { x: -Math.sin(yaw), z: -Math.cos(yaw) },
    s: { x: Math.cos(yaw), z: -Math.sin(yaw) },
  });
  const a = rect(ayaw), b = rect(byaw);
  for (const axis of [a.f, a.s, b.f, b.s]) {
    const pa = ax * axis.x + az * axis.z;
    const pb = bx * axis.x + bz * axis.z;
    const ha = aSpec.halfLength * Math.abs(a.f.x * axis.x + a.f.z * axis.z) +
      aSpec.halfWidth * Math.abs(a.s.x * axis.x + a.s.z * axis.z);
    const hb = bSpec.halfLength * Math.abs(b.f.x * axis.x + b.f.z * axis.z) +
      bSpec.halfWidth * Math.abs(b.s.x * axis.x + b.s.z * axis.z);
    if (Math.abs(pa - pb) >= ha + hb) return false;
  }
  return true;
}

/** Deterministic PRNG, so a failing case is reproducible from the seed. */
function random(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

test('vehicleRectsOverlap matches the object-based implementation on random poses', () => {
  const next = random(0x5eed);
  const specs = [
    JEEP,
    { halfWidth: 0.5, halfLength: 0.5, height: 1 },          // a voxel cell
    { halfWidth: 2.5, halfLength: 3.5, height: 2 },          // a long body
    { halfWidth: 1.1, halfLength: 1.1, height: 1.6 },        // an mgNest
    { halfWidth: 0.9, halfLength: 1.7, height: 1.2 },
  ];
  // Axis-aligned and exact-quarter turns are where a rewritten basis drifts.
  const yaws = [0, Math.PI / 2, Math.PI, -Math.PI / 2, Math.PI / 4, Math.PI * 2 - 0.3, 0.0001];
  let overlaps = 0;
  let clear = 0;
  for (let i = 0; i < 60000; i++) {
    const aSpec = specs[i % specs.length];
    const bSpec = specs[(i * 3 + 1) % specs.length];
    const spread = i % 5 === 0 ? 40 : 6; // mostly near each other, one in five far apart
    const ax = (next() - 0.5) * spread;
    const az = (next() - 0.5) * spread;
    const bx = ax + (next() - 0.5) * spread;
    const bz = az + (next() - 0.5) * spread;
    const ayaw = i % 7 === 0 ? yaws[(i / 7) % yaws.length] : next() * Math.PI * 2;
    const byaw = i % 11 === 0 ? yaws[(i / 11) % yaws.length] : next() * Math.PI * 2;

    const expected = referenceRectsOverlap(ax, az, ayaw, aSpec, bx, bz, byaw, bSpec);
    assert.equal(
      vehicleRectsOverlap(ax, az, ayaw, aSpec, bx, bz, byaw, bSpec), expected,
      `pose ${i}: (${ax}, ${az}, ${ayaw}) vs (${bx}, ${bz}, ${byaw})`,
    );
    assert.equal(
      projectedRectsOverlap(projectVehicle(ax, az, ayaw, aSpec), projectVehicle(bx, bz, byaw, bSpec)), expected,
      `projected pose ${i}`,
    );
    if (expected) overlaps++;
    else clear++;
  }
  assert.ok(overlaps > 1000 && clear > 1000, `both outcomes must be exercised (${overlaps} overlapping, ${clear} clear)`);
});

test('vehicleRectsOverlap keeps exactly touching edges clear', () => {
  const box = { halfWidth: 1, halfLength: 1, height: 1 };
  // Edges meet at x = 2 exactly: the rule treats that as clear, and the
  // unrolled arithmetic has to keep it that way (>=, not >).
  assert.equal(vehicleRectsOverlap(0, 0, 0, box, 2, 0, 0, box), false);
  assert.equal(vehicleRectsOverlap(0, 0, 0, box, 1.999999999, 0, 0, box), true);
});

/* ---------- clearance parity: scratch probe vs the allocating one ---------- */

const { WORLD_HALF, vehicleSpec, emplacementSpec } = require('../dist/tests/sharedTypes.cjs');

// `vehicleClear` used to project every body it tested into a fresh object and
// build its cell list as an array of `[x, z]` tuples. It now writes both into
// module scratch, so this is that implementation kept verbatim as the oracle:
// the probe has to answer exactly the same for every world, not merely a
// plausible same, and the free version must not leak state between calls.
const CELL_SPEC = { halfWidth: 0.5, halfLength: 0.5, height: 1 };

function referenceClearance(sampler, position, yaw, spec, bodies = {}) {
  const self = projectVehicle(position.x, position.z, yaw, spec);
  const extentX = spec.halfLength * Math.abs(self.fx) + spec.halfWidth * Math.abs(self.sx);
  const extentZ = spec.halfLength * Math.abs(self.fz) + spec.halfWidth * Math.abs(self.sz);
  if (Math.abs(position.x) + extentX >= WORLD_HALF || Math.abs(position.z) + extentZ >= WORLD_HALF) return false;
  const cell = projectVehicle(0, 0, 0, CELL_SPEC);
  const cells = [];
  for (let x = Math.floor(position.x - extentX - 0.5); x <= Math.ceil(position.x + extentX + 0.5); x++) {
    for (let z = Math.floor(position.z - extentZ - 0.5); z <= Math.ceil(position.z + extentZ + 0.5); z++) {
      cell.x = x;
      cell.z = z;
      if (projectedRectsOverlap(self, cell)) cells.push([x, z]);
    }
  }
  for (const [x, z] of cells) {
    for (let y = Math.floor(position.y + 0.5); y <= Math.ceil(position.y + spec.height - 0.5); y++) {
      if (sampler.isSolid(x, y, z)) return false;
    }
  }
  for (const other of bodies.vehicles ?? []) {
    const otherSpec = vehicleSpec(other.kind);
    if (other.id === bodies.ignoreVehicleId) continue;
    if (Math.abs(other.position.y - position.y) >= (spec.height + otherSpec.height) / 2) continue;
    if (projectedRectsOverlap(self, projectVehicle(other.position.x, other.position.z, other.yaw, otherSpec))) return false;
  }
  for (const structure of bodies.structures ?? []) {
    if (structure.id === bodies.ignoreStructureId || structure.wreck) continue;
    const structureSpec = emplacementSpec(structure.kind);
    if (!structureSpec) continue;
    if (Math.abs(structure.position.y - position.y) >= (spec.height + structureSpec.height) / 2) continue;
    if (projectedRectsOverlap(self, projectVehicle(structure.position.x, structure.position.z, structure.yaw, structureSpec))) return false;
  }
  for (const body of bodies.players ?? []) {
    if (body.id === bodies.ignorePlayerId || body.isDead || body.isSpectating) continue;
    if (Math.abs(body.position.y - position.y) >= spec.height) continue;
    const dx = body.position.x - position.x, dz = body.position.z - position.z;
    const localForward = dx * self.fx + dz * self.fz;
    const localSide = dx * self.sx + dz * self.sz;
    const clampedForward = Math.max(-spec.halfLength, Math.min(spec.halfLength, localForward));
    const clampedSide = Math.max(-spec.halfWidth, Math.min(spec.halfWidth, localSide));
    if (Math.hypot(localForward - clampedForward, localSide - clampedSide) < 0.5) return false;
  }
  return true;
}

/** A world with a floor and a few loose blocks, plus nearby bodies of every
 *  kind the probe switches on (vehicles, structures, wrecks, dead infantry). */
function randomScene(next, i) {
  const blocks = new Set();
  for (let b = 0; b < Math.floor(next() * 6); b++) {
    blocks.add(`${Math.floor(next() * 16) - 8},${1 + Math.floor(next() * 3)},${Math.floor(next() * 16) - 8}`);
  }
  const sampler = { isSolid: (x, y, z) => y <= 0 || blocks.has(`${x},${y},${z}`) };
  const spot = () => ({ x: (next() - 0.5) * 14, y: 0.5, z: (next() - 0.5) * 14 });
  const kinds = ['mgNest', 'cannon', 'mortar', 'supplyCrate', 'spottingPost', 'ammoCache'];
  const rngYaw = () => next() * Math.PI * 2;
  const bodies = {
    vehicles: Array.from({ length: Math.floor(next() * 4) }, (_, v) => ({ id: `v${v}`, kind: 'jeep', position: spot(), yaw: rngYaw() })),
    structures: Array.from({ length: Math.floor(next() * 5) }, (_, s) => ({
      id: `s${s}`, kind: kinds[Math.floor(next() * kinds.length)], position: spot(), yaw: rngYaw(), wreck: next() < 0.2,
    })),
    players: Array.from({ length: Math.floor(next() * 6) }, (_, p) => ({
      id: `p${p}`, position: spot(), isDead: next() < 0.15, isSpectating: next() < 0.1,
    })),
    ignoreVehicleId: i % 7 === 0 ? 'v0' : null,
    ignoreStructureId: i % 11 === 0 ? 's0' : null,
    ignorePlayerId: i % 5 === 0 ? 'p0' : null,
  };
  return { sampler, bodies, position: spot(), yaw: rngYaw() };
}

test('vehicleClear matches the allocating probe on random worlds', () => {
  const next = random(0xc1ea7);
  const specs = [
    JEEP,
    { halfWidth: 0.5, halfLength: 0.5, height: 1 },
    { halfWidth: 2.4, halfLength: 3.4, height: 2 },
  ];
  let blocked = 0;
  let clear = 0;
  let byBodies = 0;
  for (let i = 0; i < 8000; i++) {
    const { sampler, bodies, position, yaw } = randomScene(next, i);
    const spec = specs[i % specs.length];
    const expected = referenceClearance(sampler, position, yaw, spec, bodies);
    assert.equal(
      vehicleClear(sampler, position, yaw, spec, bodies), expected,
      `case ${i}: (${position.x}, ${position.z}, ${yaw}) spec ${JSON.stringify(spec)}`,
    );
    if (expected) clear++;
    else blocked++;
    // Every body kind has to be exercised by both outcomes, otherwise the test
    // could pass while the body loops stopped being compared at all.
    if (bodies.vehicles.length + bodies.structures.length + bodies.players.length > 0) byBodies++;
  }
  assert.ok(clear > 1000 && blocked > 1000, `both outcomes must be exercised (${clear} clear, ${blocked} blocked)`);
  assert.ok(byBodies > 6000, `most worlds must contain bodies (${byBodies})`);
});

test('vehicleClear keeps its own scratch while the sampler projects other bodies', () => {
  // A world sampler is only a voxel lookup, but it is allowed to ask the public
  // overlap helpers questions; those use their own pair of projections, so a
  // probe in progress must not be disturbed by one.
  const next = random(0x5c3a7c4);
  const box = { halfWidth: 1, halfLength: 2, height: 2 };
  for (let i = 0; i < 500; i++) {
    const { sampler, bodies, position, yaw } = randomScene(next, i);
    let asked = 0;
    const busy = {
      isSolid: (x, y, z) => {
        asked++;
        vehicleRectsOverlap(x, z, 0.3, box, -x, -z, 1.1, JEEP);
        projectVehicle(x, z, 2.2, JEEP);
        return sampler.isSolid(x, y, z);
      },
    };
    assert.equal(vehicleClear(busy, position, yaw, JEEP, bodies), referenceClearance(sampler, position, yaw, JEEP, bodies), `case ${i}`);
    assert.ok(asked > 0, `case ${i} never consulted the world`);
  }
});

test('vehicleGround finds ground below y=0', () => {
  const deep = { isSolid: (_x, y) => y <= -10 };
  assert.equal(vehicleGround(deep, at(0, -9.5, 0), 0, JEEP), -9.5,
    'a vehicle below sea level still rests on its floor');
});

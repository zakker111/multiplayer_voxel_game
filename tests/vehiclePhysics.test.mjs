// Shared vehicle rules (run: npm test). These are the ground, footprint and
// exit tests the server and the offline client both drive with, so they are
// pinned here rather than through either game loop.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {
  vehicleGround, vehicleClear, vehicleExitSpot, vehicleRectsOverlap, projectVehicle, projectedRectsOverlap,
  VehicleProjectionCache,
} = require('../dist/tests/vehiclePhysics.cjs');

const JEEP = { halfWidth: 1.3, halfLength: 2, height: 2 };

/** Ground everywhere with surface `top + 0.5`, plus loose cells [x, y, z]. */
function terrain(top, cells = []) {
  const extra = new Set(cells.map(([x, y, z]) => `${x},${y},${z}`));
  return { isSolid: (x, y, z) => y <= top || extra.has(`${x},${y},${z}`) };
}

const at = (x, y, z) => ({ x, y, z });
const jeep = (x = 0, z = 0, y = 0.5, yaw = 0) => ({ id: 'jeep-1', kind: 'jeep', position: at(x, y, z), yaw });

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

test('vehicleGround refuses a drop taller than one voxel', () => {
  // Ground two voxels below the body: not a step down, a cliff.
  assert.equal(vehicleGround(terrain(-2), at(0, 0.5, 0), 0, JEEP), null);
});

test('vehicleGround allows a body to sit one voxel above lower ground', () => {
  // Same height difference as the cliff, within the one-voxel tolerance.
  assert.equal(vehicleGround(terrain(-1), at(0, 0.5, 0), 0, JEEP), -0.5);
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

test('vehicleClear gives the same verdict with and without a projection cache', () => {
  const next = random(0xc0ffee);
  const cache = new VehicleProjectionCache();
  const ground = terrain(0);
  const vehicles = [
    { id: 'jeep-a', kind: 'jeep', position: at(1.5, 0.5, 0), yaw: 0.3 },
    { id: 'jeep-b', kind: 'jeep', position: at(-2, 0.5, 1), yaw: 1.2 },
  ];
  const nest = { id: 'nest-1', kind: 'mgNest', position: at(3, 0.5, -1), yaw: 0.4 };
  let blocked = 0;
  for (let i = 0; i < 4000; i++) {
    // Move one body between probes: a cache that reused a stale projection
    // would diverge from the uncached call here.
    const mover = vehicles[i % vehicles.length];
    mover.position.x = (next() - 0.5) * 12;
    mover.position.z = (next() - 0.5) * 12;
    mover.yaw = next() * Math.PI * 2;
    const bodies = { vehicles, structures: [nest] };
    const pos = at((next() - 0.5) * 10, 0.5, (next() - 0.5) * 10);
    const yaw = next() * Math.PI * 2;
    const cached = vehicleClear(ground, pos, yaw, JEEP, bodies, cache);
    const fresh = vehicleClear(ground, pos, yaw, JEEP, bodies);
    assert.equal(cached, fresh, `probe ${i}: (${pos.x}, ${pos.z}, ${yaw})`);
    if (!fresh) blocked++;
  }
  assert.ok(blocked > 50, `expected some blocked probes, got ${blocked}`);
});

test('vehicleClear reuses a cached projection until the body moves', () => {
  const cache = new VehicleProjectionCache();
  // Two 2.6m-wide bodies: centres 2m apart overlap, 30m apart do not.
  const other = { id: 'jeep-b', kind: 'jeep', position: at(2, 0.5, 0), yaw: 0 };
  const ground = terrain(0);
  // Parked beside the probe: blocked. The cache stores jeep-b's projection here.
  assert.equal(vehicleClear(ground, at(0, 0.5, 0), 0, JEEP, { vehicles: [other] }, cache), false);
  // Moving it without touching the pose fields cannot happen; changing the pose
  // must re-project, and the verdict has to follow.
  other.position.x = 30;
  assert.equal(vehicleClear(ground, at(0, 0.5, 0), 0, JEEP, { vehicles: [other] }, cache), true);
  other.position.x = 2;
  assert.equal(vehicleClear(ground, at(0, 0.5, 0), 0, JEEP, { vehicles: [other] }, cache), false);
});

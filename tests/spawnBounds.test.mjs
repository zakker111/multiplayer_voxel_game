// Spawn/void-bound regression test (run: node --test tests/)
//
// Every team spawn must be INSIDE the "fell out of the world" bounds, otherwise
// the client eliminates a player on the very first frame after spawning
// ("player spawns eliminated"). The bound used to be a hardcoded 124 while the
// map is 768 wide and spawns sit at |z| 331..374.
import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const shared = require('../dist/tests/sharedTypes.cjs');
// The layout constants start at the 640 m base layout; apply the default arena
// size so the bounds below are checked against the 768 m default.
shared.applyWorldSize(shared.DEFAULT_WORLD_SIZE);
const {
  WORLD_SIZE,
  WORLD_HALF,
  BLUE_SPAWN_Z_MIN,
  BLUE_SPAWN_Z_MAX,
  RED_SPAWN_Z_MIN,
  RED_SPAWN_Z_MAX,
  SPAWN_X_RANGE,
  BLUE_FLAG_POS,
  RED_FLAG_POS,
  GROUND_LEVEL,
  VOID_KILL_Y,
  WORLD_FLOOR_Y,
  isOutOfWorld,
} = shared;

test('world half extent covers the spawn zones', () => {
  assert.strictEqual(WORLD_HALF, WORLD_SIZE / 2);
  for (const [label, zMin, zMax] of [
    ['blue', BLUE_SPAWN_Z_MIN, BLUE_SPAWN_Z_MAX],
    ['red', RED_SPAWN_Z_MIN, RED_SPAWN_Z_MAX],
  ]) {
    assert.ok(Math.abs(zMin) <= WORLD_HALF, `${label} spawn zMin ${zMin} outside world half ${WORLD_HALF}`);
    assert.ok(Math.abs(zMax) <= WORLD_HALF, `${label} spawn zMax ${zMax} outside world half ${WORLD_HALF}`);
  }
});

test('every possible spawn point is inside the world (not void-killed at spawn)', () => {
  const zRanges = [
    [BLUE_SPAWN_Z_MIN, BLUE_SPAWN_Z_MAX],
    [RED_SPAWN_Z_MIN, RED_SPAWN_Z_MAX],
  ];
  for (const [zMin, zMax] of zRanges) {
    for (const x of [-SPAWN_X_RANGE, -SPAWN_X_RANGE / 2, 0, SPAWN_X_RANGE / 2, SPAWN_X_RANGE]) {
      for (const z of [zMin, (zMin + zMax) / 2, zMax]) {
        const spawn = { x, y: GROUND_LEVEL, z };
        assert.strictEqual(
          isOutOfWorld(spawn),
          false,
          `spawn ${JSON.stringify(spawn)} is out of world and would be instantly eliminated`,
        );
      }
    }
  }
});

test('spawn zones leave a real run back to the flag stand', () => {
  // At 32m a defender respawned onto their own flag; this keeps the run back.
  const MIN_GAP = 60;
  for (const [label, ownFlag, zMin, zMax] of [
    ['blue', BLUE_FLAG_POS, BLUE_SPAWN_Z_MIN, BLUE_SPAWN_Z_MAX],
    ['red', RED_FLAG_POS, RED_SPAWN_Z_MIN, RED_SPAWN_Z_MAX],
  ]) {
    const gap = Math.min(Math.abs(ownFlag.z - zMin), Math.abs(ownFlag.z - zMax));
    assert.ok(gap >= MIN_GAP, `${label} spawns are only ${gap}m from their own flag stand`);
  }
});

test('flag bases are inside the world', () => {
  assert.strictEqual(isOutOfWorld({ x: BLUE_FLAG_POS.x, y: GROUND_LEVEL, z: BLUE_FLAG_POS.z }), false);
  assert.strictEqual(isOutOfWorld({ x: RED_FLAG_POS.x, y: GROUND_LEVEL, z: RED_FLAG_POS.z }), false);
});

test('genuinely out-of-world positions are still detected', () => {
  // The underground is solid down to the floor layer, so shallow negative Y is
  // a legal mine shaft; only below the void line is a fall out of the world.
  assert.strictEqual(isOutOfWorld({ x: 0, y: WORLD_FLOOR_Y, z: 0 }), false, 'the bedrock floor is in the world');
  assert.strictEqual(isOutOfWorld({ x: 0, y: VOID_KILL_Y - 1, z: 0 }), true, 'below void floor');
  assert.strictEqual(isOutOfWorld({ x: WORLD_HALF + 1, y: GROUND_LEVEL, z: 0 }), true, 'past +x edge');
  assert.strictEqual(isOutOfWorld({ x: 0, y: GROUND_LEVEL, z: -WORLD_HALF - 1 }), true, 'past -z edge');
  assert.strictEqual(isOutOfWorld({ x: WORLD_HALF, y: GROUND_LEVEL, z: 0 }), true, '+half is not a generated cell');
  assert.strictEqual(isOutOfWorld({ x: -WORLD_HALF, y: GROUND_LEVEL, z: 0 }), false, '-half is a generated cell');
});

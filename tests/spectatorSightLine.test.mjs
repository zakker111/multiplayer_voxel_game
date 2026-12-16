import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  liftCameraOverSightLine,
  SIGHT_CLEARANCE,
  SIGHT_SAMPLE_SPACING,
} = require('../dist/tests/spectatorCamera.cjs');

/** Flat ground at 8.5 with optional ridges: {from, to, top} spans in z. */
function groundWith(ridges) {
  return (_x, z) => {
    for (const ridge of ridges) if (z >= ridge.from && z <= ridge.to) return ridge.top;
    return 8.5;
  };
}

const TARGET = { x: 0, z: 0, y: 9.7 };
const CAM = { x: 0, z: 24 };
const CAM_HEIGHT = 13;
const SIGHT_Y = TARGET.y + 1.2;
const BASE_CAM_Y = TARGET.y + CAM_HEIGHT;
const LIFT_CAP = TARGET.y + CAM_HEIGHT + 45;

/** The six-sample lift the action cam used, kept here as the regression baseline. */
function liftWithSixSamples(groundAt) {
  let camY = BASE_CAM_Y;
  for (let step = 1; step <= 6; step++) {
    const t = step / 7;
    const clear = groundAt(CAM.x + (TARGET.x - CAM.x) * t, CAM.z + (TARGET.z - CAM.z) * t) + 1.5;
    const needed = (clear - SIGHT_Y * t) / (1 - t);
    if (needed > camY) camY = Math.min(needed, LIFT_CAP);
  }
  return camY;
}

function lift(groundAt) {
  return liftCameraOverSightLine({
    camX: CAM.x,
    camZ: CAM.z,
    targetX: TARGET.x,
    targetZ: TARGET.z,
    sightY: SIGHT_Y,
    baseCamY: BASE_CAM_Y,
    liftCap: LIFT_CAP,
    groundAt,
  });
}

/** Smallest vertical gap between the sight line and the ground, at 5 cm steps. */
function minClearance(camY, groundAt) {
  let worst = Infinity;
  for (let i = 1; i < 500; i++) {
    const t = i / 500;
    const x = CAM.x + (TARGET.x - CAM.x) * t;
    const z = CAM.z + (TARGET.z - CAM.z) * t;
    const y = camY + (SIGHT_Y - camY) * t;
    worst = Math.min(worst, y - groundAt(x, z));
  }
  return worst;
}

const meters = (value) => `${value.toFixed(2)} m`;

test('a thin ridge no longer clips the tracked fight', () => {
  // A one-voxel-deep, tall ridge crosses the sight line between the 6-sample
  // points (z = 24 - 24k/7 lands at 13.71 and 10.29, straddling it).
  const ridge = [{ from: 11, to: 13, top: 18 }];
  const groundAt = groundWith(ridge);

  const before = liftWithSixSamples(groundAt);
  const beforeClearance = minClearance(before, groundAt);
  assert.ok(beforeClearance < 0, `six samples still clipped (${meters(beforeClearance)})`);

  const after = lift(groundAt);
  const afterClearance = minClearance(after, groundAt);
  assert.ok(
    afterClearance > 0,
    `sampled lift must clear the ridge: ${meters(afterClearance)} at camY ${meters(after)}`,
  );
  assert.ok(after > before, 'the camera rises further once the ridge is sampled');
});

test('a one-voxel build wall between samples is caught', () => {
  // 1 m of wall at z = 12.25: with 0.5 m sampling a sample is always inside it.
  const wall = [{ from: 11.75, to: 12.75, top: 19 }];
  const groundAt = groundWith(wall);
  const camY = lift(groundAt);
  assert.ok(
    minClearance(camY, groundAt) > 0,
    `wall clipped the sight line at camY ${meters(camY)}`,
  );
});

test('the lift keeps every metre of the line at the clearance height', () => {
  const groundAt = groundWith([{ from: 4, to: 14, top: 15 }]);
  const camY = lift(groundAt);
  assert.ok(camY < LIFT_CAP, 'this plateau must be within the lift cap');
  const c = minClearance(camY, groundAt);
  assert.ok(c >= SIGHT_CLEARANCE - 0.02, `clearance ${meters(c)} below ${meters(SIGHT_CLEARANCE)}`);
  assert.ok(c <= SIGHT_CLEARANCE + 2, `lift overshot: ${meters(c)}`);
});

test('flat ground needs no lift at all', () => {
  const groundAt = groundWith([]);
  assert.equal(lift(groundAt), BASE_CAM_Y);
});

test('the lift cap still wins over a cliff', () => {
  const groundAt = (_x, z) => (z > 20 ? 400 : 8.5);
  const camY = lift(groundAt);
  assert.ok(camY <= LIFT_CAP, `camY ${meters(camY)} exceeded the cap ${meters(LIFT_CAP)}`);
  assert.ok(camY > BASE_CAM_Y);
});

test('sampling is dense enough to cover a voxel wall at any offset', () => {
  // The spacing must be at most a voxel so no one-metre wall fits between two
  // samples, whatever fraction of a metre the wall sits on.
  assert.ok(SIGHT_SAMPLE_SPACING <= 1, `spacing ${SIGHT_SAMPLE_SPACING} m leaves a gap`);
  for (let offset = 0; offset < 1; offset += 0.125) {
    const groundAt = groundWith([{ from: 11 + offset, to: 12 + offset, top: 19 }]);
    const camY = lift(groundAt);
    assert.ok(camY > BASE_CAM_Y, `a wall at z ${(11 + offset).toFixed(3)} was missed`);
  }
});

test('a lift cap below the base camera never lowers the camera', () => {
  const groundAt = groundWith([{ from: 4, to: 14, top: 15 }]);
  const camY = liftCameraOverSightLine({
    camX: CAM.x,
    camZ: CAM.z,
    targetX: TARGET.x,
    targetZ: TARGET.z,
    sightY: SIGHT_Y,
    baseCamY: BASE_CAM_Y,
    liftCap: BASE_CAM_Y - 5,
    groundAt,
  });
  assert.equal(camY, BASE_CAM_Y, 'the base height is a floor, not a ceiling');
});

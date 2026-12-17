// The jeep and tank are built from VEHICLE_MODELS. These checks pin the built
// parts, positions and colours so a table or repeat edit cannot silently drop
// a wheel, a crew figure or a repeated part such as the tank road shoes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  THREE,
  VEHICLE_MODELS,
  JEEP_WHEEL_RADIUS,
  createVehicleModel,
} = require('../dist/tests/vehicleModels.cjs');

const TEAM_COLORS = {
  blue: { team: 0x335ec4, crewTorso: 0x5b8ae8, crewHelmet: 0x1d3f86 },
  red: { team: 0xb83535, crewTorso: 0xd9635f, crewHelmet: 0x7d2424 },
};
const SHARED_COLORS = {
  glass: 0xaad8ee,
  light: 0xffdf77,
  darkMetal: 0x252930,
  midMetal: 0x8a9099,
  gunMetal: 0x66707d,
  mgBarrel: 0x3d434c,
  crewSkin: 0xe0b48c,
};

const round = (value) => Math.round(value * 1e6) / 1e6;
const compareVec = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

function buildModel(kind, team) {
  const parts = [];
  const partFactory = (partKind, geometry, material, tint) => {
    const mesh = new THREE.Mesh(geometry(), material());
    mesh.userData.partKind = partKind;
    mesh.userData.tint = tint;
    parts.push({ kind: partKind, tint, mesh });
    return mesh;
  };
  const model = createVehicleModel(kind, team, partFactory);
  model.mesh.updateMatrixWorld(true);
  return { ...model, parts };
}

function sameSize(mesh, size) {
  if (mesh.geometry.type !== 'BoxGeometry') return false;
  const { width, height, depth } = mesh.geometry.parameters;
  return Math.abs(width - size[0]) < 1e-9
    && Math.abs(height - size[1]) < 1e-9
    && Math.abs(depth - size[2]) < 1e-9;
}

const bySize = (parts, size) => parts.filter(({ mesh }) => sameSize(mesh, size));

function worldPos(mesh) {
  const p = mesh.getWorldPosition(new THREE.Vector3());
  return [round(p.x), round(p.y), round(p.z)];
}

function assertParts(parts, size, count, positions, tint, label) {
  const found = bySize(parts, size);
  assert.equal(found.length, count, `${label}: built ${found.length} parts, expected ${count}`);
  const actual = found.map(({ mesh }) => worldPos(mesh)).sort(compareVec);
  const expected = positions.map((p) => p.map(round)).sort(compareVec);
  assert.deepEqual(actual, expected, `${label}: part positions`);
  for (const part of found) {
    assert.equal(part.tint, tint, `${label}: colour is 0x${tint.toString(16)}`);
  }
  return found;
}

function assertCrew(model, team, seatPositions) {
  for (const seatName of ['driver', 'passenger']) {
    const seat = model.seats[seatName];
    assert.equal(seat.visible, false, `${team} ${seatName} seat starts hidden`);
    const expected = seatPositions[seatName];
    assert.deepEqual(
      [round(seat.position.x), round(seat.position.y), round(seat.position.z)],
      expected,
      `${team} ${seatName} seat position`,
    );
    assert.equal(seat.children.filter((child) => child.isMesh).length, 3,
      `${team} ${seatName} seat has the three crew parts`);
  }
  const torso = bySize(model.parts, [0.62, 0.8, 0.42]);
  const head = bySize(model.parts, [0.34, 0.34, 0.34]);
  const helmet = bySize(model.parts, [0.4, 0.16, 0.4]);
  assert.equal(torso.length, 2, `${team} crew torsos`);
  assert.equal(head.length, 2, `${team} crew heads`);
  assert.equal(helmet.length, 2, `${team} crew helmets`);
  for (const part of torso) assert.equal(part.tint, TEAM_COLORS[team].crewTorso);
  for (const part of head) assert.equal(part.tint, SHARED_COLORS.crewSkin);
  for (const part of helmet) assert.equal(part.tint, TEAM_COLORS[team].crewHelmet);
}

test('the jeep model builds its hull, wheels and crew with team and shared colours', () => {
  for (const team of ['blue', 'red']) {
    const model = buildModel('jeep', team);
    const { parts, wheels } = model;
    const paint = TEAM_COLORS[team].team;

    assert.equal(parts.length, 20, `${team} jeep builds 6 hull + 8 wheel + 6 crew parts`);
    assert.equal(wheels.length, 4, `${team} jeep has four wheel pivots`);
    assert.equal(model.turret, undefined);
    assert.equal(model.gun, undefined);
    assert.equal(model.mgMount, undefined);

    assertParts(parts, [2, 0.65, 3.4], 1, [[0, 0.9, 0]], paint, `${team} jeep body`);
    assertParts(parts, [1.8, 0.45, 1.15], 1, [[0, 1.42, -1]], paint, `${team} jeep hood`);
    assertParts(parts, [1.8, 0.4, 0.7], 1, [[0, 1.45, 1]], paint, `${team} jeep rear deck`);
    assertParts(parts, [1.65, 0.65, 0.12], 1, [[0, 1.8, -0.35]], SHARED_COLORS.glass,
      `${team} jeep windshield`);
    assertParts(parts, [0.45, 0.25, 0.12], 2, [[-0.65, 1, -1.76], [0.65, 1, -1.76]],
      SHARED_COLORS.light, `${team} jeep headlights`);

    const wheelPositions = [
      [-1.15, 0.5, -1.1],
      [1.15, 0.5, -1.1],
      [-1.15, 0.5, 1.1],
      [1.15, 0.5, 1.1],
    ];
    const tireSize = [0.62, round(JEEP_WHEEL_RADIUS * 2), round(JEEP_WHEEL_RADIUS * 2)];
    const tires = assertParts(parts, tireSize, 4, wheelPositions, SHARED_COLORS.darkMetal,
      `${team} jeep tires`);
    const hubs = assertParts(parts, [0.7, 0.22, 0.5], 4, wheelPositions, SHARED_COLORS.midMetal,
      `${team} jeep hubs`);
    assert.equal(tires[0].mesh.material.roughness, 0.95);
    assert.equal(tires[0].mesh.material.flatShading, true);
    assert.equal(hubs[0].mesh.material.roughness, 0.7);

    assertCrew(model, team, {
      driver: [-0.45, 0, 0.15],
      passenger: [0.45, 0, 0.15],
    });
    assert.equal(VEHICLE_MODELS.jeep.wheels.length, 4);
  }
});

test('the tank model builds repeated road shoes, treads and headlights with its colours', () => {
  for (const team of ['blue', 'red']) {
    const model = buildModel('tank', team);
    const { parts, wheels, turret, gun, mgMount } = model;
    const paint = TEAM_COLORS[team].team;

    assert.equal(parts.length, 27, `${team} tank builds 17 hull + 4 gun/turret/MG + 6 crew parts`);
    assert.equal(wheels.length, 0, `${team} tank has no wheel pivots`);
    assert.ok(turret && gun && mgMount, `${team} tank has turret, gun and MG groups`);

    assert.deepEqual(
      [round(turret.position.x), round(turret.position.y), round(turret.position.z)],
      [0, 2.05, 0.15],
      'turret position',
    );
    assert.deepEqual(
      [round(gun.position.x), round(gun.position.y), round(gun.position.z)],
      [0, 0.9, -0.85],
      'gun position in turret space',
    );
    assert.deepEqual(
      [round(mgMount.position.x), round(mgMount.position.y), round(mgMount.position.z)],
      [0.72, 0.92, 0.15],
      'MG mount position in turret space',
    );

    assertParts(parts, [3.6, 1, 5.4], 1, [[0, 1.1, 0]], paint, `${team} tank hull`);
    assertParts(parts, [3.2, 0.5, 1.6], 1, [[0, 1.78, -1.45]], paint, `${team} tank front deck`);
    assertParts(parts, [3, 0.4, 1.3], 1, [[0, 1.78, 1.5]], paint, `${team} tank rear deck`);
    assertParts(parts, [2.4, 0.75, 2.6], 1, [[0, 2.43, 0.15]], paint, `${team} tank turret`);
    assertParts(parts, [0.38, 0.38, 3.2], 1, [[0, 2.95, -2.1]], SHARED_COLORS.gunMetal,
      `${team} tank cannon`);
    assertParts(parts, [0.22, 0.55, 0.22], 1, [[0.72, 2.97, 0.3]], SHARED_COLORS.darkMetal,
      `${team} tank MG post`);
    assertParts(parts, [0.16, 0.16, 1.25], 1, [[0.72, 3.15, -0.42]], SHARED_COLORS.mgBarrel,
      `${team} tank MG barrel`);

    // Treads: left and right copies, 4.04 m apart.
    assertParts(parts, [0.72, 0.9, 5.2], 2, [[-2.02, 0.72, 0], [2.02, 0.72, 0]],
      SHARED_COLORS.darkMetal, `${team} tank treads`);

    // Road shoes: five per side, 0.95 m apart along the tread.
    const shoePositions = [];
    for (const x of [-2.04, 2.04]) {
      for (let i = 0; i < 5; i++) shoePositions.push([x, 0.38, round(-1.9 + i * 0.95)]);
    }
    assertParts(parts, [0.76, 0.18, 0.34], 10, shoePositions, SHARED_COLORS.midMetal,
      `${team} tank road shoes`);

    // Headlights: left and right copies, 2.2 m apart.
    assertParts(parts, [0.45, 0.22, 0.12], 2, [[-1.1, 1.55, -2.73], [1.1, 1.55, -2.73]],
      SHARED_COLORS.light, `${team} tank headlights`);

    assertCrew(model, team, {
      driver: [-0.55, 0.95, 0.65],
      passenger: [0.72, 0.95, 0.95],
    });
  }
});

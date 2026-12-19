// The jeep and tank are voxel models built from VEHICLE_MODELS. These checks
// pin the voxel build, the overall size, the group positions, the wheel pivots
// and the colours, so a voxel or repeat edit cannot silently drop a wheel, a
// crew figure or a repeated part such as the tank road shoes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  THREE,
  VEHICLE_MODELS,
  JEEP_WHEEL_RADIUS,
  createVehicleModel,
  MAX_PROP_PART_INSTANCES,
  createPartBatch,
  bakePartSources,
  collectPartEntries,
  partVisible,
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

const round = (value) => Math.round(value * 1e4) / 1e4;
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

function boundsOf(root) {
  root.updateWorldMatrix(true, true);
  const bounds = new THREE.Box3();
  const part = new THREE.Box3();
  root.traverse((child) => {
    if (!child.isMesh) return;
    child.geometry.computeBoundingBox();
    part.copy(child.geometry.boundingBox).applyMatrix4(child.matrixWorld);
    bounds.union(part);
  });
  return bounds;
}

function sizeOf(root) {
  const size = boundsOf(root).getSize(new THREE.Vector3());
  return [round(size.x), round(size.y), round(size.z)];
}

function worldPos(object) {
  const p = object.getWorldPosition(new THREE.Vector3());
  return [round(p.x), round(p.y), round(p.z)];
}

function boxParams(mesh) {
  assert.equal(mesh.geometry.type, 'BoxGeometry', 'voxel models use box geometry only');
  return mesh.geometry.parameters;
}

function sameBox(mesh, size) {
  const p = boxParams(mesh);
  return Math.abs(p.width - size[0]) < 1e-6
    && Math.abs(p.height - size[1]) < 1e-6
    && Math.abs(p.depth - size[2]) < 1e-6;
}

function assertVoxelSource(parts, label) {
  for (const part of parts) {
    assert.equal(part.shape, 'box', `${label}: every voxel part is a box`);
    assert.ok(Array.isArray(part.size) && part.size.length === 3, `${label}: voxel has a size`);
    assert.equal(part.repeat, undefined, `${label}: repeat is expanded into voxels`);
  }
}

function assertVoxelBuild(model, maxSide, label) {
  for (const { mesh } of model.parts) {
    const p = boxParams(mesh);
    assert.ok(
      Math.max(p.width, p.height, p.depth) <= maxSide + 1e-6,
      `${label}: voxel side stays small (got ${Math.max(p.width, p.height, p.depth)})`,
    );
  }
}

function countTints(meshes, expected, label) {
  const counts = new Map();
  for (const mesh of meshes) {
    const tint = mesh.userData.tint;
    counts.set(tint, (counts.get(tint) ?? 0) + 1);
  }
  for (const [tint, count] of Object.entries(expected)) {
    assert.equal(counts.get(Number(tint)) ?? 0, count, `${label}: colour 0x${Number(tint).toString(16)}`);
  }
  const total = Object.values(expected).reduce((sum, count) => sum + count, 0);
  assert.equal(meshes.length, total, `${label}: no unexpected colours`);
}

function assertCrew(model, team, seatPositions) {
  for (const seatName of ['driver', 'passenger']) {
    const seat = model.seats[seatName];
    assert.equal(seat.visible, false, `${team} ${seatName} seat starts hidden`);
    const expected = seatPositions[seatName];
    assert.deepEqual(worldPos(seat), expected, `${team} ${seatName} seat position`);
    const crew = seat.children.filter((child) => child.isMesh);
    assert.equal(crew.length, 4, `${team} ${seatName} seat has four crew voxels`);
    assert.deepEqual(sizeOf(seat), [0.62, 1.24, 0.42], `${team} ${seatName} crew keeps its voxel size`);
    countTints(crew, {
      [TEAM_COLORS[team].crewTorso]: 2,
      [SHARED_COLORS.crewSkin]: 1,
      [TEAM_COLORS[team].crewHelmet]: 1,
    }, `${team} ${seatName} crew`);
    for (const mesh of crew) {
      if (sameBox(mesh, [0.62, 0.4, 0.42])) {
        assert.equal(mesh.userData.tint, TEAM_COLORS[team].crewTorso);
      } else if (sameBox(mesh, [0.34, 0.34, 0.34])) {
        assert.equal(mesh.userData.tint, SHARED_COLORS.crewSkin);
      } else {
        assert.ok(sameBox(mesh, [0.4, 0.16, 0.4]), 'crew part is a torso, head or helmet voxel');
        assert.equal(mesh.userData.tint, TEAM_COLORS[team].crewHelmet);
      }
    }
  }
}

test('the jeep is a voxel model with the same size, wheels, crew and colours', () => {
  for (const team of ['blue', 'red']) {
    const model = buildModel('jeep', team);
    const { parts, wheels } = model;
    const paint = TEAM_COLORS[team].team;

    assert.equal(parts.length, 77, `${team} jeep builds 45 hull + 24 wheel + 8 crew voxels`);
    assert.equal(wheels.length, 4, `${team} jeep has four wheel pivots`);
    assert.equal(model.turret, undefined);
    assert.equal(model.gun, undefined);
    assert.equal(model.mgMount, undefined);
    assertVoxelBuild(model, 0.8, `${team} jeep`);
    assertVoxelSource(VEHICLE_MODELS.jeep.hull, 'jeep hull');
    assertVoxelSource(VEHICLE_MODELS.jeep.wheel.tire, 'jeep tire');
    assertVoxelSource(VEHICLE_MODELS.jeep.wheel.hub, 'jeep hub');

    // Direct mesh children are the hull voxels: same outer size as the old model.
    const hull = model.mesh.children.filter((child) => child.isMesh);
    assert.equal(hull.length, 45, `${team} jeep hull is 45 voxels`);
    const hullOnly = new THREE.Group();
    for (const mesh of hull) hullOnly.add(mesh.clone());
    assert.deepEqual(sizeOf(hullOnly), [2, 1.55, 3.52], `${team} jeep hull keeps its overall size`);
    countTints(hull, {
      [paint]: 40,
      [SHARED_COLORS.glass]: 3,
      [SHARED_COLORS.light]: 2,
    }, `${team} jeep hull`);

    const wheelPositions = [
      [-1.15, 0.5, -1.1],
      [1.15, 0.5, -1.1],
      [-1.15, 0.5, 1.1],
      [1.15, 0.5, 1.1],
    ];
    assert.deepEqual(wheels.map(worldPos).sort(compareVec), wheelPositions.sort(compareVec), `${team} jeep wheel pivots`);
    const tireSize = [0.62, round(JEEP_WHEEL_RADIUS), round(JEEP_WHEEL_RADIUS)];
    for (const pivot of wheels) {
      const wheel = pivot.children.filter((child) => child.isMesh);
      assert.equal(wheel.length, 6, `${team} wheel has four tire and two hub voxels`);
      const tires = wheel.filter((mesh) => sameBox(mesh, tireSize));
      const hubs = wheel.filter((mesh) => sameBox(mesh, [0.35, 0.22, 0.5]));
      assert.equal(tires.length, 4, `${team} tire voxels`);
      assert.equal(hubs.length, 2, `${team} hub voxels`);
      for (const mesh of tires) {
        assert.equal(mesh.userData.tint, SHARED_COLORS.darkMetal);
        assert.equal(mesh.material.roughness, 0.95);
        assert.equal(mesh.material.flatShading, true);
      }
      for (const mesh of hubs) {
        assert.equal(mesh.userData.tint, SHARED_COLORS.midMetal);
        assert.equal(mesh.material.roughness, 0.7);
      }
      assert.deepEqual(sizeOf(pivot), [0.7, 0.9, 0.9], `${team} wheel keeps its overall size`);
    }

    assertCrew(model, team, {
      driver: [-0.45, 0, 0.15],
      passenger: [0.45, 0, 0.15],
    });
    assert.equal(VEHICLE_MODELS.jeep.wheels.length, 4);
  }
});

test('the tank is a voxel model with repeated road shoes and the same turret, guns and colours', () => {
  for (const team of ['blue', 'red']) {
    const model = buildModel('tank', team);
    const { parts, wheels, turret, gun, mgMount } = model;
    const paint = TEAM_COLORS[team].team;

    assert.equal(parts.length, 101, `${team} tank builds 77 hull + 16 turret/gun/MG + 8 crew voxels`);
    assert.equal(wheels.length, 0, `${team} tank has no wheel pivots`);
    assert.ok(turret && gun && mgMount, `${team} tank has turret, gun and MG groups`);
    assertVoxelBuild(model, 1.0, `${team} tank`);
    assertVoxelSource(VEHICLE_MODELS.tank.hull, 'tank hull');
    assertVoxelSource(VEHICLE_MODELS.tank.turret.parts, 'tank turret');
    assertVoxelSource(VEHICLE_MODELS.tank.gun.parts, 'tank gun');
    assertVoxelSource(VEHICLE_MODELS.tank.mgMount.parts, 'tank MG');

    assert.deepEqual(worldPos(turret), [0, 2.05, 0.15], 'turret position');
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

    const hull = model.mesh.children.filter((child) => child.isMesh);
    assert.equal(hull.length, 77, `${team} tank hull is 77 voxels with repeats`);
    const hullOnly = new THREE.Group();
    for (const mesh of hull) hullOnly.add(mesh.clone());
    assert.deepEqual(sizeOf(hullOnly), [4.84, 1.76, 5.49], `${team} tank hull keeps its overall size`);
    countTints(hull, {
      [paint]: 51,
      [SHARED_COLORS.darkMetal]: 14,
      [SHARED_COLORS.midMetal]: 10,
      [SHARED_COLORS.light]: 2,
    }, `${team} tank hull`);

    // Treads, road shoes and headlights keep their repeat counts as voxels.
    const treads = hull.filter((mesh) => mesh.userData.tint === SHARED_COLORS.darkMetal);
    const shoes = hull.filter((mesh) => mesh.userData.tint === SHARED_COLORS.midMetal);
    assert.equal(treads.length, 14, `${team} tank treads keep two copies of seven voxels`);
    assert.equal(shoes.length, 10, `${team} tank road shoes keep five copies per side`);
    const shoeXs = [...new Set(shoes.map((mesh) => round(worldPos(mesh)[0])))].sort((a, b) => a - b);
    const shoeZs = [...new Set(shoes.map((mesh) => round(worldPos(mesh)[2])))].sort((a, b) => a - b);
    assert.deepEqual(shoeXs, [-2.04, 2.04], `${team} tank road shoes sit on both sides`);
    assert.deepEqual(shoeZs, [-1.9, -0.95, 0, 0.95, 1.9], `${team} tank road shoes keep their spacing`);

    const turretMeshes = turret.children.filter((child) => child.isMesh);
    assert.equal(turretMeshes.length, 9, `${team} tank turret is nine voxels`);
    const turretOnly = new THREE.Group();
    for (const mesh of turretMeshes) turretOnly.add(mesh.clone());
    assert.deepEqual(sizeOf(turretOnly), [2.4, 0.75, 2.6], `${team} tank turret keeps its size`);
    for (const mesh of turretMeshes) assert.equal(mesh.userData.tint, paint);

    const gunMeshes = gun.children.filter((child) => child.isMesh);
    assert.equal(gunMeshes.length, 4, `${team} tank cannon is four voxels`);
    for (const mesh of gunMeshes) assert.equal(mesh.userData.tint, SHARED_COLORS.gunMetal);
    const gunOnly = new THREE.Group();
    for (const mesh of gunMeshes) gunOnly.add(mesh.clone());
    assert.deepEqual(sizeOf(gunOnly), [0.38, 0.38, 3.2], `${team} tank cannon keeps its size`);

    // The cannon must stick out of the front of the turret, not sit hidden in it.
    const turretBounds = new THREE.Box3();
    for (const mesh of turretMeshes) turretBounds.union(new THREE.Box3().setFromObject(mesh));
    const gunBounds = new THREE.Box3();
    for (const mesh of gunMeshes) gunBounds.union(new THREE.Box3().setFromObject(mesh));
    assert.ok(
      gunBounds.min.z < turretBounds.min.z - 2,
      `${team} tank cannon sticks out in front of the turret (${round(gunBounds.min.z)} vs ${round(turretBounds.min.z)})`,
    );

    const mgMeshes = mgMount.children.filter((child) => child.isMesh);
    assert.equal(mgMeshes.length, 3, `${team} tank MG is three voxels`);
    countTints(mgMeshes, {
      [SHARED_COLORS.darkMetal]: 1,
      [SHARED_COLORS.mgBarrel]: 2,
    }, `${team} tank MG`);

    assertCrew(model, team, {
      driver: [-0.55, 0.95, 0.65],
      passenger: [0.72, 0.95, 0.95],
    });
  }
});


test('a full jeep roster bakes every hull and tire voxel', () => {
  const scene = new THREE.Group();
  const batches = new Map();
  const sources = [];
  const partFactory = (kind, geometry, material) => {
    const batch = createPartBatch(batches, kind, geometry, material, MAX_PROP_PART_INSTANCES);
    const mesh = new THREE.Mesh(batch.mesh.geometry, batch.mesh.material);
    mesh.layers.set(1);
    mesh.userData.botPartKind = kind;
    return mesh;
  };
  // 30 live jeeps is the full roster: 15 per team.
  for (let i = 0; i < 30; i++) {
    const model = createVehicleModel('jeep', i % 2 === 0 ? 'blue' : 'red', partFactory);
    scene.add(model.mesh);
    sources.push({ group: model.mesh, entries: collectPartEntries(model.mesh) });
  }
  const expected = new Map();
  let total = 0;
  let hidden = 0;
  for (const source of sources) {
    for (const { object, kind } of source.entries) {
      if (!partVisible(object)) {
        hidden++;
        continue;
      }
      expected.set(kind, (expected.get(kind) ?? 0) + 1);
      total++;
    }
  }
  assert.ok(hidden > 0, 'unoccupied seat crew starts hidden');
  bakePartSources(sources, batches);
  let baked = 0;
  for (const [kind, count] of expected) {
    const batch = batches.get(kind);
    assert.ok(batch, `${kind} batch exists`);
    assert.equal(batch.mesh.isInstancedMesh, undefined, `${kind} batch is merged geometry`);
    assert.equal(batch.used, count, `${kind} bakes every jeep voxel`);
    assert.equal(batch.mesh.geometry.drawRange.count, count * batch.indexCount, `${kind} draws every jeep voxel`);
    baked += batch.used;
  }
  for (const [kind, batch] of batches) {
    if (!expected.has(kind)) assert.equal(batch.used, 0, `${kind} hidden crew is not drawn`);
  }
  assert.equal(baked, total, 'all visible jeep voxels are baked');
  assert.ok(MAX_PROP_PART_INSTANCES >= 30 * 28, 'prop cap covers 30 jeeps of hull voxels');
});

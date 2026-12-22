// Saved rig overrides, rig export/import and live editor model checks.
//
// Saved rig values live in one generic joints map so the editor and game can
// share them, including a structure muzzle under the reserved `muzzle` key.
// These checks cover the browser store, shared file, import envelope, the small
// migration from old flat fields, and the builders that read saved values.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

// A small localStorage stand-in, filled before the bundle loads so the first
// read sees saved browser rigs as it would after a page reload.
const storageData = new Map();
globalThis.localStorage = {
  getItem: key => (storageData.has(key) ? storageData.get(key) : null),
  setItem: (key, value) => { storageData.set(key, String(value)); },
  removeItem: key => { storageData.delete(key); },
  clear: () => { storageData.clear(); },
};
const STORAGE_KEY = 'voxelModelRigOverridesV1';
const COLD_RIGS = {
  'structure:cannon': {
    joints: { gunPivot: [0.25, 0.1, 0], muzzle: [0.25, 1.6, -2.35] },
  },
  'vehicle:jeep': {
    joints: {
      wheel1: [-1.1, 0.5, -1.05], wheel2: [1.1, 0.5, -1.05],
      wheel3: [-1.1, 0.5, 1.05], wheel4: [1.1, 0.5, 1.05],
    },
  },
};
storageData.set(STORAGE_KEY, JSON.stringify(COLD_RIGS));

const {
  THREE,
  overrides,
  readImportedModel,
  findEditorModel,
  validateEditorModel,
  buildStructureModel,
  structureRig,
  STRUCTURE_MODELS,
  createVehicleModel,
  VEHICLE_MODELS,
  applyStructureAim,
  applyTankAim,
  resolveStructureRig,
  structureMuzzlePosition,
  structurePartPose,
  wrapAngle,
  EMPLACEMENTS,
  VEHICLES,
  STRUCTURE_GUN_JOINT,
  applyJointAim,
  jointAimControls,
  jointAimLabel,
  jointByName,
  jointWorldPivots,
  orderedJoints,
  structureJointTree,
  validateJointTree,
  vehicleJointTree,
} = require('../dist/tests/editorRigs.cjs');

const part = (at, extra = {}) => ({
  shape: 'box', size: [0.1, 0.1, 0.1], at, color: '#ff0000', ...extra,
});

function buildStructure(kind) {
  const material = new THREE.MeshBasicMaterial();
  const group = buildStructureModel(kind, material, material);
  group.updateMatrixWorld(true);
  return group;
}

function buildVehicle(kind) {
  const model = createVehicleModel(kind, 'blue', (partKind, geometry, material) => (
    new THREE.Mesh(geometry(), material())
  ));
  model.mesh.updateMatrixWorld(true);
  return model;
}

function worldPos(object) {
  return object.getWorldPosition(new THREE.Vector3()).toArray();
}

function closeVec(actual, expected, epsilon = 1e-6) {
  assert.equal(actual.length, expected.length);
  for (let i = 0; i < actual.length; i++) {
    assert.ok(Math.abs(actual[i] - expected[i]) <= epsilon,
      `component ${i}: got ${actual[i]}, expected ${expected[i]}`);
  }
}

async function resetOverrides() {
  globalThis.fetch = async () => ({ ok: true, text: async () => '{}' });
  await overrides.loadSharedModelOverrides('empty.json');
  overrides.restoreModelOverrides({});
  overrides.restoreModelRigs({});
  storageData.clear();
}

test('saved browser rigs load at startup and feed structure and jeep builders', async () => {
  assert.equal(overrides.MODEL_RIG_STORAGE_KEY, STORAGE_KEY);
  const fallback = {
    joints: { gunPivot: [0, 0, 0], muzzle: STRUCTURE_MODELS.cannon.muzzle },
  };
  const cannonRig = overrides.getModelRig('structure:cannon', fallback);
  assert.deepStrictEqual(cannonRig, {
    joints: { gunPivot: [0.25, 0.1, 0], muzzle: [0.25, 1.6, -2.35] },
  });
  assert.deepStrictEqual(structureRig('cannon'), {
    pivot: [0.25, 0.1, 0],
    muzzle: [0.25, 1.6, -2.35],
  });

  const cannon = buildStructure('cannon');
  assert.deepStrictEqual(cannon.getObjectByName('gunPivot').position.toArray(), [0.25, 0.1, 0]);
  closeVec(worldPos(cannon.getObjectByName('emplacementMuzzle')), [0.25, 1.6, -2.35]);

  const jeep = buildVehicle('jeep');
  assert.deepStrictEqual(
    jeep.wheels.map(wheel => wheel.position.toArray()),
    Object.values(COLD_RIGS['vehicle:jeep'].joints),
  );
  await resetOverrides();
});

test('rig normalization migrates old flat fields into joints and drops broken ones', () => {
  assert.deepStrictEqual(overrides.normalizeRigEntry({
    pivot: ['1.234567', 2, 3],
    muzzle: [0.1, 1.2, -2.8],
    turretAt: [0, 2, 0],
    gunAt: [0, 1, -1],
    mgMountAt: [1, 1, 0],
    wheels: [[1, 2, 3], [4, 5], 'x', [1, 2, 'NaN']],
    bogus: [1, 2, 3],
  }), {
    joints: {
      gunPivot: [1.2346, 2, 3],
      muzzle: [0.1, 1.2, -2.8],
      turret: [0, 2, 0],
      gun: [0, 1, -1],
      mgMount: [1, 1, 0],
      wheel1: [1, 2, 3],
    },
  });
  assert.equal(overrides.normalizeRigEntry({ bogus: 1, muzzle: [1, 2] }), undefined);
  // Existing generic joints win over old flat fields and broken values drop.
  assert.deepStrictEqual(overrides.normalizeRigEntry({
    joints: { turret: [0, 9, 0], muzzle: [0, 9, -2], bad: [0, 1] },
    turretAt: [0, 2, 0],
    muzzle: [0, 1, -2],
  }), { joints: { turret: [0, 9, 0], muzzle: [0, 9, -2] } });
  const manyWheels = Array.from({ length: 10 }, (_, index) => [index, 0, 0]);
  const migratedWheels = overrides.normalizeRigEntry({ wheels: manyWheels });
  assert.equal(Object.keys(migratedWheels.joints).length, 8);
  assert.deepStrictEqual(migratedWheels.joints.wheel8, [7, 0, 0]);
  assert.deepStrictEqual(overrides.normalizeRigMap(null), {});
  assert.deepStrictEqual(overrides.normalizeRigMap([]), {});
  assert.deepStrictEqual(overrides.normalizeRigMap({
    rigs: { bad: {}, 'vehicle:tank': { joints: { gun: [0, 1, -1] } } },
  }), { 'vehicle:tank': { joints: { gun: [0, 1, -1] } } });
  assert.deepStrictEqual(overrides.normalizeRigMap({
    'fp:rifle': [],
    'structure:mgNest': { joints: { gunPivot: [0, 0.1, 0], muzzle: [0, 0.1, -2] } },
  }), { 'structure:mgNest': { joints: { gunPivot: [0, 0.1, 0], muzzle: [0, 0.1, -2] } } });
});

test('saved structure pivots and muzzles move aim and keep parts in place', async () => {
  await resetOverrides();
  for (const kind of ['mgNest', 'cannon', 'mortar']) {
    const defaults = structureRig(kind);
    const before = buildStructure(kind);
    const beforeBox = new THREE.Box3().setFromObject(before);
    const pivot = [0.3, 0.15, 0.2];
    const round4 = value => Math.round(value * 10000) / 10000;
    const muzzle = [
      round4(defaults.muzzle[0] + pivot[0]),
      round4(defaults.muzzle[1] + pivot[1]),
      round4(defaults.muzzle[2] + pivot[2]),
    ];
    overrides.setModelRig(`structure:${kind}`, { joints: { gunPivot: pivot, muzzle } });
    assert.deepStrictEqual(structureRig(kind), { pivot, muzzle });

    const after = buildStructure(kind);
    const afterBox = new THREE.Box3().setFromObject(after);
    closeVec(afterBox.min.toArray(), beforeBox.min.toArray());
    closeVec(afterBox.max.toArray(), beforeBox.max.toArray(), 1e-5);
    const gunPivot = after.getObjectByName('gunPivot');
    closeVec(gunPivot.position.toArray(), pivot);
    const marker = after.getObjectByName('emplacementMuzzle');
    closeVec(worldPos(marker), muzzle);

    // Turn the gun group through the shared aim helper: the muzzle marker must
    // swing around the saved pivot and match the shared muzzle position.
    applyStructureAim(gunPivot, Math.PI / 2);
    after.updateMatrixWorld(true);
    const relX = muzzle[0] - pivot[0];
    const relZ = muzzle[2] - pivot[2];
    closeVec(worldPos(marker), [pivot[0] + relZ, muzzle[1], pivot[2] - relX]);
    closeVec(worldPos(marker), structureMuzzlePosition(structureRig(kind), Math.PI / 2));
  }

  overrides.setModelRig('structure:mortar', { joints: { gunPivot: [0.1, 0, 0.2] } });
  assert.deepStrictEqual(structureRig('mortar'), {
    pivot: [0.1, 0, 0.2],
    muzzle: STRUCTURE_MODELS.mortar.muzzle,
  });
  overrides.clearModelRig('structure:mortar');
  assert.deepStrictEqual(structureRig('mortar'), {
    pivot: [0, 0, 0],
    muzzle: STRUCTURE_MODELS.mortar.muzzle,
  });
  await resetOverrides();
});

test('saved tank and jeep joints move only their joint groups', async () => {
  await resetOverrides();
  const tankRig = {
    joints: {
      turret: [0, 2.5, 0.5],
      gun: [0, 1, -1],
      mgMount: [1, 1, 0],
    },
  };
  overrides.setModelRig('vehicle:tank', tankRig);
  assert.deepStrictEqual(overrides.getModelRig('vehicle:tank', {}), tankRig);

  const tank = buildVehicle('tank');
  assert.deepStrictEqual(tank.turret.position.toArray(), [0, 2.5, 0.5]);
  assert.deepStrictEqual(tank.gun.position.toArray(), [0, 1, -1]);
  assert.deepStrictEqual(tank.mgMount.position.toArray(), [1, 1, 0]);
  closeVec(worldPos(tank.gun), [0, 3.5, -0.5]);
  closeVec(worldPos(tank.mgMount), [1, 3.5, 0.5]);

  // A rig with one joint changed keeps the source values for the other joints.
  overrides.setModelRig('vehicle:tank', { joints: { turret: [0, 3, 0] } });
  const partial = buildVehicle('tank');
  assert.deepStrictEqual(partial.turret.position.toArray(), [0, 3, 0]);
  assert.deepStrictEqual(partial.gun.position.toArray(), VEHICLE_MODELS.tank.gun.at);
  assert.deepStrictEqual(partial.mgMount.position.toArray(), VEHICLE_MODELS.tank.mgMount.at);

  const jeepWheels = [
    [-1.05, 0.6, -1.0],
    [1.05, 0.6, -1.0],
    [-1.05, 0.6, 1.0],
    [1.05, 0.6, 1.0],
  ];
  overrides.setModelRig('vehicle:jeep', {
    joints: Object.fromEntries(jeepWheels.map((at, index) => [`wheel${index + 1}`, at])),
  });
  const jeep = buildVehicle('jeep');
  assert.deepStrictEqual(jeep.wheels.map(wheel => wheel.position.toArray()), jeepWheels);
  assert.equal(jeep.turret, undefined);
  assert.equal(jeep.gun, undefined);
  assert.equal(jeep.mgMount, undefined);

  overrides.clearModelRig('vehicle:jeep');
  const clearedJeep = buildVehicle('jeep');
  assert.deepStrictEqual(
    clearedJeep.wheels.map(wheel => wheel.position.toArray()),
    VEHICLE_MODELS.jeep.wheels,
  );
  await resetOverrides();
});

test('undo, clear and all-rig snapshots keep local rigs separate', async () => {
  await resetOverrides();
  overrides.setModelRig('structure:mgNest', {
    joints: { gunPivot: [0.2, 0, 0], muzzle: [0.2, 1.23, -2.872] },
  });
  overrides.setModelRig('vehicle:tank', { joints: { turret: [0, 2.2, 0.2] } });
  const snapshot = overrides.getAllModelRigs();
  assert.deepStrictEqual(Object.keys(snapshot).sort(), ['structure:mgNest', 'vehicle:tank']);
  assert.ok(overrides.getModelRigKeys().includes('vehicle:tank'));

  // Snapshots are copies: changing one cannot change the saved rig.
  const original = JSON.parse(JSON.stringify(snapshot));
  snapshot['vehicle:tank'].joints.turret[1] = 99;
  assert.deepStrictEqual(overrides.getModelRig('vehicle:tank', {}).joints.turret, [0, 2.2, 0.2]);

  const stored = JSON.parse(storageData.get(STORAGE_KEY));
  assert.deepStrictEqual(stored['structure:mgNest'], {
    joints: { gunPivot: [0.2, 0, 0], muzzle: [0.2, 1.23, -2.872] },
  });

  overrides.setModelRig('vehicle:tank', { joints: { turret: [0, 4, 0] } });
  overrides.clearModelRig('structure:mgNest');
  assert.deepStrictEqual(overrides.getModelRig('vehicle:tank', {}).joints.turret, [0, 4, 0]);
  assert.deepStrictEqual(structureRig('mgNest'), {
    pivot: [0, 0, 0],
    muzzle: STRUCTURE_MODELS.mgNest.muzzle,
  });

  overrides.restoreModelRigs(original);
  assert.deepStrictEqual(structureRig('mgNest').pivot, [0.2, 0, 0]);
  assert.deepStrictEqual(overrides.getModelRig('vehicle:tank', {}).joints.turret, [0, 2.2, 0.2]);

  overrides.clearAllModelRigs();
  assert.deepStrictEqual(overrides.getAllModelRigs(), {});
  assert.deepStrictEqual(overrides.getModelRigKeys(), []);
  assert.deepStrictEqual(JSON.parse(storageData.get(STORAGE_KEY)), {});
  await resetOverrides();
});

test('shared model-overrides.json loads joint rigs and local edits win', async () => {
  await resetOverrides();
  overrides.setModelRig('vehicle:tank', { joints: { turret: [0, 9, 0] } });
  const sharedFile = {
    format: 'voxel-model-edit-v1',
    overrides: { 'structure:cannon': [part([0, 0, 0])] },
    rigs: {
      'structure:cannon': { joints: { gunPivot: [0.1, 0.2, 0.3], muzzle: [0.1, 1.5, -2.35] } },
      'vehicle:tank': {
        joints: { turret: [0, 2.2, 0.2], gun: [0, 0.9, -0.85], mgMount: [0.72, 0.92, 0.15] },
      },
      'vehicle:jeep': {
        joints: {
          wheel1: [-1.15, 0.5, -1.1], wheel2: [1.15, 0.5, -1.1],
          wheel3: [-1.15, 0.5, 1.1], wheel4: [1.15, 0.5, 1.1],
        },
      },
    },
  };
  globalThis.fetch = async () => ({ ok: true, text: async () => JSON.stringify(sharedFile) });
  const count = await overrides.loadSharedModelOverrides('model-overrides.json');
  assert.equal(count, 4, 'one shared part group plus three shared rigs');

  // Existing local edit wins; other shared rigs load as named joints.
  assert.deepStrictEqual(overrides.getModelRig('vehicle:tank', {}), { joints: { turret: [0, 9, 0] } });
  assert.deepStrictEqual(overrides.getModelRig('vehicle:jeep', {}), {
    joints: {
      wheel1: [-1.15, 0.5, -1.1],
      wheel2: [1.15, 0.5, -1.1],
      wheel3: [-1.15, 0.5, 1.1],
      wheel4: [1.15, 0.5, 1.1],
    },
  });
  assert.deepStrictEqual(structureRig('cannon'), {
    pivot: [0.1, 0.2, 0.3],
    muzzle: [0.1, 1.5, -2.35],
  });

  const cannon = buildStructure('cannon');
  closeVec(cannon.getObjectByName('gunPivot').position.toArray(), [0.1, 0.2, 0.3]);
  closeVec(worldPos(cannon.getObjectByName('emplacementMuzzle')), [0.1, 1.5, -2.35]);

  const jeep = buildVehicle('jeep');
  assert.deepStrictEqual(
    jeep.wheels.map(wheel => wheel.position.toArray()),
    Object.values(sharedFile.rigs['vehicle:jeep'].joints),
  );
  const tank = buildVehicle('tank');
  assert.deepStrictEqual(tank.turret.position.toArray(), [0, 9, 0]);

  // Clearing the local tank edit brings the shared tank rig back.
  overrides.clearModelRig('vehicle:tank');
  assert.deepStrictEqual(overrides.getModelRig('vehicle:tank', {}), {
    joints: {
      turret: [0, 2.2, 0.2],
      gun: [0, 0.9, -0.85],
      mgMount: [0.72, 0.92, 0.15],
    },
  });
  const sharedTank = buildVehicle('tank');
  assert.deepStrictEqual(sharedTank.turret.position.toArray(), [0, 2.2, 0.2]);

  // Clear all local edits: shared rigs stay active.
  overrides.clearAllModelRigs();
  assert.deepStrictEqual(structureRig('cannon').pivot, [0.1, 0.2, 0.3]);
  assert.deepStrictEqual(
    Object.values(overrides.getModelRig('vehicle:jeep', {}).joints),
    Object.values(sharedFile.rigs['vehicle:jeep'].joints),
  );
  await resetOverrides();
});

test('rig export envelope and flat shared files import parts and rigs together', async () => {
  await resetOverrides();
  const envelope = {
    format: 'voxel-model-edit-v1',
    exportedAt: '2026-12-21T00:00:00.000Z',
    model: { id: 'structure-mgNest', category: 'structures', label: 'MG Nest' },
    overrides: { 'structure:mgNest': [part([0, 0, 0])] },
    groups: [
      { key: 'parts', label: 'MG Nest', overrideKey: 'structure:mgNest', parts: [part([0, 0, 0])] },
    ],
    rigs: {
      'structure:mgNest': {
        joints: { gunPivot: [0.2, 0, 0], muzzle: [0.2, 1.23, -2.872] },
      },
      'vehicle:tank': {
        joints: { turret: [0, 2.1, 0.2], gun: [0, 0.9, -0.85], mgMount: [0.72, 0.92, 0.15] },
        extra: 'drop me',
      },
      'vehicle:jeep': {
        joints: {
          wheel1: [-1.1, 0.5, -1.05], wheel2: [1.1, 0.5, -1.05],
          wheel3: [-1.1, 0.5, 1.05], wheel4: [1.1, 0.5, 1.05],
          wheel5: ['bad', 0, 0], bad: [0, 1],
        },
      },
    },
  };
  const imported = readImportedModel(envelope, 'custom:blank');
  assert.equal(imported.modelId, 'structure-mgNest');
  assert.deepStrictEqual([...imported.entries.keys()], ['structure:mgNest']);
  assert.deepStrictEqual(imported.rigs, {
    'structure:mgNest': {
      joints: { gunPivot: [0.2, 0, 0], muzzle: [0.2, 1.23, -2.872] },
    },
    'vehicle:tank': {
      joints: { turret: [0, 2.1, 0.2], gun: [0, 0.9, -0.85], mgMount: [0.72, 0.92, 0.15] },
    },
    'vehicle:jeep': {
      joints: {
        wheel1: [-1.1, 0.5, -1.05],
        wheel2: [1.1, 0.5, -1.05],
        wheel3: [-1.1, 0.5, 1.05],
        wheel4: [1.1, 0.5, 1.05],
      },
    },
  });

  // Apply imported rigs as the editor does, then check the game builders read them.
  for (const [key, value] of Object.entries(imported.rigs)) overrides.setModelRig(key, value);
  assert.deepStrictEqual(structureRig('mgNest'), {
    pivot: [0.2, 0, 0],
    muzzle: [0.2, 1.23, -2.872],
  });
  assert.deepStrictEqual(buildVehicle('tank').turret.position.toArray(), [0, 2.1, 0.2]);
  assert.deepStrictEqual(
    buildVehicle('jeep').wheels.map(wheel => wheel.position.toArray()),
    Object.values(imported.rigs['vehicle:jeep'].joints),
  );

  // A flat shared map keeps part lists and rig objects in their own stores.
  const flat = {
    'structure:cannon': [part([0, 0, 0])],
    'structure:mgNest': { joints: { gunPivot: [0.05, 0, 0] } },
    'vehicle:tank': { joints: { turret: [0, 2.0, 0.1] } },
  };
  const flatImported = readImportedModel(flat, 'custom:blank');
  assert.deepStrictEqual([...flatImported.entries.keys()], ['structure:cannon']);
  assert.deepStrictEqual(flatImported.rigs, {
    'structure:mgNest': { joints: { gunPivot: [0.05, 0, 0] } },
    'vehicle:tank': { joints: { turret: [0, 2.0, 0.1] } },
  });
  const envelopeParts = overrides.normalizeOverrideMap(envelope);
  assert.deepStrictEqual(Object.keys(envelopeParts), ['structure:mgNest']);
  assert.equal(envelopeParts['structure:mgNest'].length, 1);
  assert.deepStrictEqual(overrides.normalizeRigMap(envelope), imported.rigs);

  // Broken rig blocks do not become parts or throw.
  const bad = readImportedModel({
    rigs: {
      'structure:cannon': { joints: { gunPivot: 'nope' } },
      'vehicle:jeep': { joints: { wheel1: 'nope' } },
    },
  }, 'custom:blank');
  assert.deepStrictEqual(bad.rigs, {});
  await resetOverrides();
});

test('default editor models pass every live check', () => {
  for (const kind of ['mgNest', 'cannon', 'mortar']) {
    const model = findEditorModel(`structure-${kind}`);
    assert.equal(model.rigKey, `structure:${kind}`);
    const group = model.groups[0];
    assert.deepStrictEqual(
      validateEditorModel(model, group, group.defaults, model.rigDefaults ?? {}),
      [],
      `structure-${kind} defaults should have no warnings`,
    );
  }
  for (const kind of ['tank', 'jeep']) {
    const model = findEditorModel(`vehicle-${kind}`);
    assert.equal(model.rigKey, `vehicle:${kind}`);
    for (const group of model.groups) {
      assert.deepStrictEqual(
        validateEditorModel(model, group, group.defaults, model.rigDefaults ?? {}),
        [],
        `vehicle-${kind}/${group.key} defaults should have no warnings`,
      );
    }
  }
});

test('structure live checks catch muzzle, ground and fixed-part problems', () => {
  const model = findEditorModel('structure-mgNest');
  const group = model.groups[0];
  const base = model.rigDefaults;
  const withMuzzle = muzzle => ({ joints: { ...base.joints, muzzle } });

  assert.deepStrictEqual(validateEditorModel(model, group, group.defaults, base), []);
  assert.deepStrictEqual(
    validateEditorModel(model, group, group.defaults, withMuzzle([0.3, 1.23, -2.872])),
    ['Muzzle is 0.3 m off the barrel centre line.'],
  );
  assert.deepStrictEqual(
    validateEditorModel(model, group, group.defaults, withMuzzle([0, 1.23, -2.0])),
    ['Muzzle is behind the barrel tip (inside the barrel).'],
  );
  assert.deepStrictEqual(
    validateEditorModel(model, group, group.defaults, withMuzzle([0, 1.23, -3.5])),
    ['Muzzle is 0.62 m past the barrel tip.'],
  );

  const noMuzzleModel = { ...model, rigDefaults: { joints: { gunPivot: [0, 0, 0] } } };
  assert.deepStrictEqual(
    validateEditorModel(noMuzzleModel, group, group.defaults, {}),
    ['Muzzle point is missing. Add muzzle coordinates.'],
  );

  const lowBlock = {
    shape: 'box', size: [0.2, 0.2, 0.2], at: [0, -0.5, 0], role: 'base', name: 'test block',
  };
  assert.deepStrictEqual(
    validateEditorModel(model, group, [...group.defaults, lowBlock], base),
    ['test block is below the ground (y = -0.6).'],
  );

  const blocker = {
    shape: 'box', size: [0.3, 0.3, 0.3], at: [0, 1.3, 0], role: 'base', name: 'blocker',
  };
  assert.deepStrictEqual(
    validateEditorModel(model, group, [...group.defaults, blocker], base),
    ['Fixed part blocker overlaps the gunner at [0, 0, 0].'],
  );

  const wall = {
    shape: 'box', size: [0.6, 0.5, 2], at: [1.3, 1.23, 0], role: 'gun', name: 'test wall',
  };
  const hits = validateEditorModel(model, group, [...group.defaults, wall], base);
  assert.equal(hits.length, 1);
  assert.match(hits[0], /^Moving part .+ hits fixed part test wall at -?\d+(\.\d+)?° turn\.$/);

  const noMoving = group.defaults.map(item => ({ ...item, pivot: false }));
  const noMovingWarnings = validateEditorModel(model, group, noMoving, base);
  assert.ok(noMovingWarnings.some(text => text.startsWith('No part turns with aim.')));
});

test('tank and jeep live checks use saved joint and wheel positions', () => {
  const tank = findEditorModel('vehicle-tank');
  const tankGroup = key => tank.groups.find(group => group.key === key);
  const turret = tankGroup('turret');
  const gun = tankGroup('gun');
  const mgMount = tankGroup('mgMount');
  for (const group of tank.groups) {
    assert.deepStrictEqual(validateEditorModel(tank, group, group.defaults, {}), []);
  }

  const turretLow = validateEditorModel(tank, turret, turret.defaults, {
    joints: { turret: [0, -5, 0.15] },
  });
  assert.equal(turretLow.length, 1);
  assert.match(turretLow[0], /below the ground/);

  const gunLow = validateEditorModel(tank, gun, gun.defaults, {
    joints: { gun: [0, -5, -0.85] },
  });
  assert.equal(gunLow.length, 1);
  assert.match(gunLow[0], /below the ground/);

  const mgLow = validateEditorModel(tank, mgMount, mgMount.defaults, {
    joints: { mgMount: [0, -5, 0.15] },
  });
  assert.equal(mgLow.length, 1);
  assert.match(mgLow[0], /below the ground/);

  // Gun and MG positions are relative to the turret pivot.
  const gunLowTurret = validateEditorModel(tank, gun, gun.defaults, {
    joints: { turret: [0, -5, 0.15] },
  });
  assert.ok(gunLowTurret.some(text => text.includes('below the ground')));
  const mgLowTurret = validateEditorModel(tank, mgMount, mgMount.defaults, {
    joints: { turret: [0, -5, 0.15] },
  });
  assert.ok(mgLowTurret.some(text => text.includes('below the ground')));

  const jeep = findEditorModel('vehicle-jeep');
  const jeepGroup = key => jeep.groups.find(group => group.key === key);
  for (const group of jeep.groups) {
    assert.deepStrictEqual(validateEditorModel(jeep, group, group.defaults, {}), []);
  }
  const tire = jeepGroup('wheelTire');
  const hub = jeepGroup('wheelHub');
  const lowWheels = VEHICLE_MODELS.jeep.wheels.map(wheel => [...wheel]);
  lowWheels[0][1] = -1;
  const lowWheelJoints = Object.fromEntries(lowWheels.map((at, index) => [`wheel${index + 1}`, at]));
  assert.match(
    validateEditorModel(jeep, tire, tire.defaults, { joints: lowWheelJoints })[0],
    /below the ground/,
  );
  assert.match(
    validateEditorModel(jeep, hub, hub.defaults, { joints: lowWheelJoints })[0],
    /below the ground/,
  );
  const highWheels = VEHICLE_MODELS.jeep.wheels.map(wheel => [wheel[0], 1.0, wheel[2]]);
  const highWheelJoints = Object.fromEntries(highWheels.map((at, index) => [`wheel${index + 1}`, at]));
  assert.deepStrictEqual(
    validateEditorModel(jeep, tire, tire.defaults, { joints: highWheelJoints }),
    [],
  );
});

test('saved vehicle joints resolve the same preview and game pivots', async () => {
  await resetOverrides();
  const cases = [
    ['tank', { joints: { turret: [0, 2.5, 0.5], gun: [0, 1, -1], mgMount: [1, 1, 0] } }],
    ['jeep', {
      joints: {
        wheel1: [-1.05, 0.6, -1], wheel2: [1.05, 0.6, -1],
        wheel3: [-1.05, 0.6, 1], wheel4: [1.05, 0.6, 1],
      },
    }],
  ];
  for (const [kind, rigValue] of cases) {
    overrides.setModelRig(`vehicle:${kind}`, rigValue);
    const editor = findEditorModel(`vehicle-${kind}`);
    const tree = editor.jointTreeFor(overrides.getModelRig(`vehicle:${kind}`, {}));
    const world = jointWorldPivots(tree);
    const built = buildVehicle(kind);
    if (kind === 'tank') {
      assert.deepStrictEqual(built.turret.position.toArray(), world.turret);
      closeVec(worldPos(built.gun), world.gun);
      closeVec(worldPos(built.mgMount), world.mgMount);
      assert.deepStrictEqual(jointByName(tree, 'turret').pivot, rigValue.joints.turret);
      assert.deepStrictEqual(jointByName(tree, 'gun').pivot, rigValue.joints.gun);
      assert.deepStrictEqual(jointByName(tree, 'mgMount').pivot, rigValue.joints.mgMount);
    } else {
      const wheels = orderedJoints(tree)
        .filter(joint => /^wheel\d+$/.test(joint.name))
        .map(joint => world[joint.name]);
      assert.deepStrictEqual(
        built.wheels.map(wheel => wheel.position.toArray()),
        wheels,
      );
      assert.deepStrictEqual(Object.values(rigValue.joints), wheels);
    }
  }
  await resetOverrides();
});

test('shared structure aim and muzzle match the built game scene at every turn', async () => {
  await resetOverrides();
  overrides.setModelRig('structure:cannon', { joints: { gunPivot: [0.3, 0.2, 0.1] } });
  const rig = structureRig('cannon');
  assert.deepStrictEqual(
    resolveStructureRig('cannon', STRUCTURE_MODELS.cannon.muzzle, overrides.getModelRig('structure:cannon', {})),
    rig,
    'preview and game resolve the same structure rig',
  );
  const cannon = buildStructure('cannon');
  const gunPivot = cannon.getObjectByName('gunPivot');
  const marker = cannon.getObjectByName('emplacementMuzzle');
  const movingParts = STRUCTURE_MODELS.cannon.parts.filter(part => part.pivot === true);
  const yaw = Math.PI / 5;
  applyStructureAim(gunPivot, yaw);
  cannon.updateMatrixWorld(true);
  const meshes = gunPivot.children.filter(child => child.isMesh);
  assert.equal(meshes.length, movingParts.length, 'every moving cannon part is in the gun pivot group');
  for (let i = 0; i < movingParts.length; i++) {
    const pose = structurePartPose(movingParts[i], rig, yaw);
    closeVec(worldPos(meshes[i]), pose.position, 1e-5);
    const worldQuat = meshes[i].getWorldQuaternion(new THREE.Quaternion());
    assert.ok(Math.abs(worldQuat.dot(pose.quaternion)) > 1 - 1e-6,
      `cannon part ${i} keeps the shared orientation`);
  }
  closeVec(worldPos(marker), structureMuzzlePosition(rig, yaw), 1e-5);
  await resetOverrides();
});

test('shared tank aim keeps turret, cannon and MG world directions correct', () => {
  const turret = new THREE.Group();
  const gun = new THREE.Group();
  const mgMount = new THREE.Group();
  turret.add(gun, mgMount);
  const hullYaw = 0.5;
  const turretYaw = 1.1;
  const mgYaw = -0.4;
  applyTankAim({ turret, gun, mgMount }, {
    turretYaw, turretPitch: 0.3, mgYaw, mgPitch: 0.2,
  }, hullYaw);
  turret.updateMatrixWorld(true);
  assert.ok(Math.abs(wrapAngle(hullYaw + turret.rotation.y - turretYaw)) < 1e-9);
  assert.equal(gun.rotation.x, 0.3);
  assert.equal(mgMount.rotation.x, 0.2);
  assert.ok(
    Math.abs(wrapAngle(hullYaw + turret.rotation.y + mgMount.rotation.y - mgYaw)) < 1e-9,
    'the cupola MG points at its own world aim even when the turret turns',
  );

  // Aim limits come from the same shared joint tree and weapon table the game uses.
  const tankTree = vehicleJointTree('tank', VEHICLE_MODELS.tank);
  const turretJoint = jointByName(tankTree, 'turret');
  const cannonJoint = jointByName(tankTree, 'gun');
  const mgJoint = jointByName(tankTree, 'mgMount');
  const mgPitchJoint = jointByName(tankTree, 'mgPitch');
  assert.ok(Math.abs(turretJoint.limits.max - VEHICLES.tank.cannon.arc / 2) < 1e-9);
  assert.equal(cannonJoint.limits.min, VEHICLES.tank.cannon.minPitch);
  assert.equal(cannonJoint.limits.max, VEHICLES.tank.cannon.maxPitch);
  assert.ok(Math.abs(mgJoint.limits.max - VEHICLES.tank.mg.arc / 2) < 1e-9);
  assert.equal(mgPitchJoint.limits.min, VEHICLES.tank.mg.minPitch);
  assert.equal(mgPitchJoint.limits.max, VEHICLES.tank.mg.maxPitch);
  const mgNestTree = structureJointTree('mgNest');
  assert.ok(Math.abs(jointByName(mgNestTree, STRUCTURE_GUN_JOINT).limits.max - EMPLACEMENTS.mgNest.arc / 2) < 1e-9);
  assert.deepStrictEqual(structureJointTree('supplyCrate').joints, []);
});

test('the shared joint tree gives every tank and gun joint a name, parent, pivot, axis and limits', async () => {
  await resetOverrides();
  const tankTree = vehicleJointTree('tank', VEHICLE_MODELS.tank);
  assert.deepStrictEqual(validateJointTree(tankTree), []);
  assert.deepStrictEqual(
    orderedJoints(tankTree).map(joint => joint.name),
    ['turret', 'gun', 'mgMount', 'mgPitch'],
  );
  const turret = jointByName(tankTree, 'turret');
  assert.equal(turret.parent, undefined);
  assert.equal(turret.axis, 'y');
  closeVec(turret.pivot, VEHICLE_MODELS.tank.turret.at);
  assert.deepStrictEqual(turret.limits, {
    min: -VEHICLES.tank.cannon.arc / 2,
    max: VEHICLES.tank.cannon.arc / 2,
  });
  const gun = jointByName(tankTree, 'gun');
  assert.equal(gun.parent, 'turret');
  assert.equal(gun.axis, 'x');
  closeVec(gun.pivot, VEHICLE_MODELS.tank.gun.at);
  assert.deepStrictEqual(gun.limits, {
    min: VEHICLES.tank.cannon.minPitch,
    max: VEHICLES.tank.cannon.maxPitch,
  });
  const mg = jointByName(tankTree, 'mgMount');
  assert.equal(mg.parent, 'turret');
  assert.equal(mg.axis, 'y');
  assert.deepStrictEqual(mg.limits, {
    min: -VEHICLES.tank.mg.arc / 2,
    max: VEHICLES.tank.mg.arc / 2,
  });
  const mgPitch = jointByName(tankTree, 'mgPitch');
  assert.equal(mgPitch.parent, 'mgMount');
  assert.equal(mgPitch.node, 'mgMount');
  assert.equal(mgPitch.axis, 'x');
  assert.equal(mgPitch.pivotEditable, false);
  assert.deepStrictEqual(mgPitch.limits, {
    min: VEHICLES.tank.mg.minPitch,
    max: VEHICLES.tank.mg.maxPitch,
  });
  assert.deepStrictEqual(
    jointAimControls(tankTree).map(jointAimLabel),
    ['Turret turn', 'Cannon lift', 'MG turn', 'MG lift'],
  );

  assert.deepStrictEqual(
    orderedJoints(vehicleJointTree('tank', VEHICLE_MODELS.tank)).map(joint => joint.name),
    ['turret', 'gun', 'mgMount', 'mgPitch'],
  );
  assert.deepStrictEqual(
    orderedJoints(structureJointTree('cannon')).map(joint => joint.name),
    [STRUCTURE_GUN_JOINT],
  );

  const jeepTree = vehicleJointTree('jeep', VEHICLE_MODELS.jeep);
  assert.deepStrictEqual(validateJointTree(jeepTree), []);
  assert.deepStrictEqual(jointAimControls(jeepTree), []);
  assert.deepStrictEqual(
    orderedJoints(jeepTree).map(joint => joint.name),
    ['wheel1', 'wheel2', 'wheel3', 'wheel4'],
  );
  assert.ok(orderedJoints(jeepTree).every(joint => joint.axis === 'x' && joint.limits === undefined));

  const gunTree = structureJointTree('cannon');
  assert.deepStrictEqual(validateJointTree(gunTree), []);
  const gunJoint = jointByName(gunTree, STRUCTURE_GUN_JOINT);
  assert.equal(gunJoint.axis, 'y');
  assert.deepStrictEqual(gunJoint.limits, {
    min: -EMPLACEMENTS.cannon.arc / 2,
    max: EMPLACEMENTS.cannon.arc / 2,
  });
  assert.deepStrictEqual(jointAimControls(gunTree).map(jointAimLabel), ['Gun turn']);
  assert.deepStrictEqual(structureJointTree('supplyCrate').joints, []);

  assert.ok(validateJointTree({
    joints: [{ name: 'a', parent: 'missing', pivot: [0, 0, 0], axis: 'y' }],
  }).some(text => text.includes('missing parent')));
  assert.ok(validateJointTree({
    joints: [
      { name: 'a', pivot: [0, 0, 0], axis: 'y' },
      { name: 'a', pivot: [0, 0, 0], axis: 'x' },
    ],
  }).some(text => text.includes('named twice')));
  assert.ok(validateJointTree({
    joints: [
      { name: 'a', parent: 'b', pivot: [0, 0, 0], axis: 'y' },
      { name: 'b', parent: 'a', pivot: [0, 0, 0], axis: 'y' },
    ],
  }).some(text => text.includes('cycle')));
  assert.ok(validateJointTree({
    joints: [{ name: 'a', pivot: [0, 0, 0], axis: 'y', limits: { min: 2, max: 1 } }],
  }).some(text => text.includes('turn limits')));
  await resetOverrides();
});

test('named joint overrides move joints without adding model-specific rig fields', async () => {
  await resetOverrides();
  assert.deepStrictEqual(overrides.normalizeRigEntry({
    joints: {
      turret: [0, 3, 0],
      gun: [0, 1.2, -1],
      wheel1: [-1.2, 0.5, -1.1],
      muzzle: [0, 1.2, -2.8],
      bad: [0, 1],
      ['__proto__']: [9, 9, 9],
    },
  }), {
    joints: { turret: [0, 3, 0], gun: [0, 1.2, -1], wheel1: [-1.2, 0.5, -1.1], muzzle: [0, 1.2, -2.8] },
  });

  overrides.setModelRig('vehicle:tank', {
    joints: { turret: [0, 3, 0], gun: [0, 1.2, -1] },
  });
  const tank = buildVehicle('tank');
  assert.deepStrictEqual(tank.turret.position.toArray(), [0, 3, 0]);
  assert.deepStrictEqual(tank.gun.position.toArray(), [0, 1.2, -1]);
  closeVec(worldPos(tank.gun), [0, 4.2, -1]);
  overrides.setModelRig('vehicle:jeep', { joints: { wheel1: [-1.2, 0.5, -1.1] } });
  const jeep = buildVehicle('jeep');
  assert.deepStrictEqual(jeep.wheels[0].position.toArray(), [-1.2, 0.5, -1.1]);
  assert.deepStrictEqual(
    jeep.wheels[1].position.toArray(),
    VEHICLE_MODELS.jeep.wheels[1],
  );
  const tankTree = vehicleJointTree('tank', VEHICLE_MODELS.tank);
  closeVec(jointWorldPivots(tankTree).gun, [0, 4.2, -1]);
  assert.deepStrictEqual(jointByName(tankTree, 'turret').pivot, [0, 3, 0]);
  const editorTank = findEditorModel('vehicle-tank');
  const editorTree = editorTank.jointTreeFor(
    overrides.getModelRig('vehicle:tank', {}),
  );
  closeVec(jointByName(editorTree, 'turret').pivot, [0, 3, 0]);

  overrides.clearModelRig('vehicle:tank');
  overrides.setModelRig('structure:cannon', { joints: { gunPivot: [0.4, 0.2, 0.1] } });
  assert.deepStrictEqual(structureRig('cannon').pivot, [0.4, 0.2, 0.1]);
  assert.deepStrictEqual(
    buildStructure('cannon').getObjectByName('gunPivot').position.toArray(),
    [0.4, 0.2, 0.1],
  );
  assert.deepStrictEqual(
    jointByName(structureJointTree('cannon'), STRUCTURE_GUN_JOINT).pivot,
    [0.4, 0.2, 0.1],
  );

  // A future model can declare its own joints. The shared tree resolves them
  // and the editor reads them with no model-specific fields.
  const customSource = {
    joints: [
      { name: 'sensor', at: [0, 1, 0], axis: 'y', label: 'Sensor' },
      { name: 'sensorLift', parent: 'sensor', at: [0, 0.2, 0], axis: 'x', label: 'Sensor' },
    ],
    wheels: [],
  };
  const customTree = vehicleJointTree('custom', customSource, {
    joints: { sensor: [0, 2, 0] },
  });
  assert.deepStrictEqual(validateJointTree(customTree), []);
  closeVec(jointWorldPivots(customTree).sensorLift, [0, 2.2, 0]);
  assert.equal(jointByName(customTree, 'sensorLift').parent, 'sensor');
  assert.deepStrictEqual(jointAimControls(customTree), []);
  await resetOverrides();
});

test('shared joint aim matches applyTankAim and structure aim on the canonical trees', async () => {
  await resetOverrides();
  const tree = vehicleJointTree('tank', VEHICLE_MODELS.tank);
  const build = () => {
    const turret = new THREE.Group();
    const gun = new THREE.Group();
    const mgMount = new THREE.Group();
    turret.add(gun, mgMount);
    return { turret, gun, mgMount };
  };
  const hullYaw = 0.7;
  const turretYaw = 1.2;
  const pitch = 0.4;
  const mgYaw = -0.5;
  const mgPitch = 0.25;
  const a = build();
  applyTankAim(a, { turretYaw, turretPitch: pitch, mgYaw, mgPitch }, hullYaw);
  const b = build();
  applyJointAim(tree, { turret: b.turret, gun: b.gun, mgMount: b.mgMount }, {
    turret: turretYaw, gun: pitch, mgMount: mgYaw, mgPitch,
  }, hullYaw);
  assert.equal(a.turret.rotation.y, b.turret.rotation.y);
  assert.equal(a.gun.rotation.x, b.gun.rotation.x);
  assert.equal(a.mgMount.rotation.y, b.mgMount.rotation.y);
  assert.equal(a.mgMount.rotation.x, b.mgMount.rotation.x);
  assert.ok(Math.abs(wrapAngle(hullYaw + b.turret.rotation.y - turretYaw)) < 1e-9);
  assert.ok(Math.abs(wrapAngle(hullYaw + b.turret.rotation.y + b.mgMount.rotation.y - mgYaw)) < 1e-9);

  const gunA = new THREE.Group();
  applyStructureAim(gunA, 0.6);
  const gunB = new THREE.Group();
  applyJointAim(structureJointTree('cannon'), { gunPivot: gunB }, { gunPivot: 0.6 });
  assert.equal(gunA.rotation.y, gunB.rotation.y);
  await resetOverrides();
});

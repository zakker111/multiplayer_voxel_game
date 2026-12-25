// RULE: every visual model is voxel based. Every part of every game model and
// every editor model must be a box voxel with a valid size and position.
// Add new models through the voxel helper in src/game/models/voxel.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  BODY_MODEL,
  FIRST_PERSON_MODELS,
  BOT_GUN_MODELS,
  BOT_TOOL_MODELS,
  STRUCTURE_MODELS,
  WORKSHOP_MODEL,
  VEHICLE_MODELS,
  CREW_MODEL,
  EDITOR_MODELS,
  FLAG_POLE_MODEL,
  FLAG_CLOTH_MODEL,
  FLAG_BEACON_MODEL,
  FLAG_PEDESTAL_MODEL,
  FLAG_BACKPACK_MODEL,
  buildFlagVoxels,
  normalizeVoxelParts,
  setModelParts,
  getModelParts,
  getEditableParts,
  getModelOverrideKeys,
  clearAllModelParts,
} = require('../dist/tests/bodyParts.cjs');

function assertVoxelPart(part, label) {
  assert.ok(part && typeof part === 'object', `${label}: part exists`);
  assert.equal(part.shape, 'box', `${label}: shape is a box voxel`);
  assert.ok(
    Array.isArray(part.size) && part.size.length === 3
      && part.size.every((n) => typeof n === 'number' && Number.isFinite(n) && n > 0),
    `${label}: voxel has a positive 3D size`,
  );
  assert.ok(
    Array.isArray(part.at) && part.at.length === 3
      && part.at.every((n) => typeof n === 'number' && Number.isFinite(n)),
    `${label}: voxel has a 3D position`,
  );
  for (const key of ['radius', 'height', 'tube', 'repeat']) {
    assert.equal(part[key], undefined, `${label}: voxel has no ${key} field`);
  }
}

function assertVoxelParts(parts, label) {
  assert.ok(Array.isArray(parts) && parts.length > 0, `${label}: has voxels`);
  parts.forEach((part, index) => assertVoxelPart(part, `${label}[${index}]`));
}

function boundsOf(parts) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const part of parts) {
    for (let axis = 0; axis < 3; axis++) {
      const half = part.size[axis] / 2;
      min[axis] = Math.min(min[axis], part.at[axis] - half);
      max[axis] = Math.max(max[axis], part.at[axis] + half);
    }
  }
  const round = (values) => values.map((n) => Math.round(n * 1e6) / 1e6);
  return { min: round(min), max: round(max) };
}

test('every game model is voxel based', () => {
  assertVoxelParts(BODY_MODEL, 'BODY_MODEL');
  for (const [type, model] of Object.entries(FIRST_PERSON_MODELS)) {
    assertVoxelParts(model.parts, `FIRST_PERSON_MODELS.${type}`);
  }
  for (const [type, model] of Object.entries(BOT_GUN_MODELS)) {
    assertVoxelParts(model.parts, `BOT_GUN_MODELS.${type}`);
  }
  for (const [type, parts] of Object.entries(BOT_TOOL_MODELS)) {
    assertVoxelParts(parts, `BOT_TOOL_MODELS.${type}`);
  }
  for (const [kind, model] of Object.entries(STRUCTURE_MODELS)) {
    assertVoxelParts(model.parts, `STRUCTURE_MODELS.${kind}`);
  }
  assertVoxelParts(WORKSHOP_MODEL, 'WORKSHOP_MODEL');
  for (const [kind, model] of Object.entries(VEHICLE_MODELS)) {
    assertVoxelParts(model.hull, `VEHICLE_MODELS.${kind}.hull`);
    if (model.turret) assertVoxelParts(model.turret.parts, `VEHICLE_MODELS.${kind}.turret`);
    if (model.gun) assertVoxelParts(model.gun.parts, `VEHICLE_MODELS.${kind}.gun`);
    if (model.mgMount) assertVoxelParts(model.mgMount.parts, `VEHICLE_MODELS.${kind}.mgMount`);
    if (model.wheel) {
      assertVoxelParts(model.wheel.tire, `VEHICLE_MODELS.${kind}.wheel.tire`);
      assertVoxelParts(model.wheel.hub, `VEHICLE_MODELS.${kind}.wheel.hub`);
    }
  }
  assertVoxelParts(CREW_MODEL, 'CREW_MODEL');
  assertVoxelParts(FLAG_POLE_MODEL, 'FLAG_POLE_MODEL');
  assertVoxelParts(FLAG_CLOTH_MODEL, 'FLAG_CLOTH_MODEL');
  assertVoxelParts(FLAG_BEACON_MODEL, 'FLAG_BEACON_MODEL');
  assertVoxelParts(FLAG_PEDESTAL_MODEL, 'FLAG_PEDESTAL_MODEL');
  assertVoxelParts(FLAG_BACKPACK_MODEL, 'FLAG_BACKPACK_MODEL');
});

test('flag voxels build as shared box batches', () => {
  const models = [FLAG_PEDESTAL_MODEL, FLAG_POLE_MODEL, FLAG_CLOTH_MODEL, FLAG_BEACON_MODEL, FLAG_BACKPACK_MODEL];
  for (const parts of models) {
    const group = buildFlagVoxels(parts, () => 0x336699, ['beacon']);
    let instances = 0;
    for (const child of group.children) {
      assert.ok(child.isInstancedMesh, 'flag voxels are instanced boxes');
      const geometry = child.geometry;
      assert.equal(geometry.parameters.width, 1, 'flag batch shares the unit box');
      assert.equal(geometry.parameters.height, 1, 'flag batch shares the unit box');
      assert.equal(geometry.parameters.depth, 1, 'flag batch shares the unit box');
      instances += child.count;
    }
    assert.equal(instances, parts.length, 'every flag voxel is drawn once');
  }
});

test('editor occupancy marks only manned guns and vehicle seats', () => {
  const byId = new Map(EDITOR_MODELS.map((model) => [model.id, model]));
  for (const kind of ['mgNest', 'cannon', 'mortar']) {
    const occupants = byId.get(`structure-${kind}`)?.occupants;
    assert.equal(occupants?.length, 1, `${kind} has one gunner`);
    assert.equal(occupants[0].label, 'Gunner');
    assert.equal(occupants[0].pose, 'stand');
    assert.deepEqual(occupants[0].at, [0, 0, 0], `${kind} gunner stands on the build origin`);
  }
  for (const kind of ['supplyCrate', 'ammoCache', 'spottingPost']) {
    assert.equal(byId.get(`structure-${kind}`)?.occupants, undefined, `${kind} has no occupant`);
  }
  for (const kind of ['jeep', 'tank']) {
    const occupants = byId.get(`vehicle-${kind}`)?.occupants;
    assert.equal(occupants?.length, 2, `${kind} has driver and passenger`);
    assert.deepEqual(occupants.map((o) => o.label), ['Driver', 'Passenger']);
    assert.deepEqual(occupants.map((o) => o.pose), ['seat', 'seat']);
    assert.deepEqual(occupants[0].at, VEHICLE_MODELS[kind].seats.driver, `${kind} driver seat comes from the model`);
    assert.deepEqual(occupants[1].at, VEHICLE_MODELS[kind].seats.passenger, `${kind} passenger seat comes from the model`);
  }
  const withOccupants = EDITOR_MODELS.filter((model) => model.occupants);
  assert.deepEqual(
    withOccupants.map((model) => model.id).sort(),
    ['structure-cannon', 'structure-mgNest', 'structure-mortar', 'vehicle-jeep', 'vehicle-tank'],
    'only guns, mortars and vehicles show occupancy',
  );
  for (const model of withOccupants) {
    for (const occupant of model.occupants) {
      assert.equal(occupant.at.length, 3, `${model.id} occupancy is a 3D point`);
      assert.ok(occupant.at.every((n) => typeof n === 'number' && Number.isFinite(n)), `${model.id} occupancy point is finite`);
    }
  }
});

test('every editor model is voxel based and lists every model family', () => {
  const categories = new Set(EDITOR_MODELS.map((model) => model.category));
  for (const category of ['custom', 'structures', 'guns', 'vehicles', 'characters']) {
    assert.ok(categories.has(category), `editor has the ${category} category`);
  }
  for (const model of EDITOR_MODELS) {
    for (const group of model.groups) {
      if (model.id === 'blank') {
        assert.equal(group.defaults.length, 0, 'the blank starter has no default voxels');
      } else {
        assertVoxelParts(group.defaults, `editor ${model.label} / ${group.label}`);
      }
      assertVoxelPart(group.makePart(), `editor ${model.label} / ${group.label} add voxel`);
    }
  }
});

test('the editor opens on a blank model that saves under its own key', () => {
  const first = EDITOR_MODELS[0];
  assert.equal(first.id, 'blank', 'the blank model is first, so the editor opens empty');
  assert.equal(first.category, 'custom', 'the blank model sits in the Custom & Blank category');
  assert.equal(first.groups.length, 1, 'the blank model has one group');
  const group = first.groups[0];
  assert.equal(group.overrideKey, 'custom:blank', 'the blank model has its own override key');
  assert.equal(group.sourceFile, undefined, 'the blank model is not in the game source');
  const part = group.makePart();
  assertVoxelPart(part, 'blank model add voxel');
  assert.equal(part.tint, 0x9aa3ad, 'the blank model voxel has the starter tint');

  clearAllModelParts();
  setModelParts(group.overrideKey, [part]);
  const saved = getModelParts(group.overrideKey, group.defaults);
  assert.equal(saved.length, 1, 'a blank model voxel saves under custom:blank');
  assert.deepEqual(saved[0].at, part.at, 'the saved blank voxel keeps its position');
  assert.deepEqual(saved[0].size, part.size, 'the saved blank voxel keeps its size');
  assert.equal(saved[0].tint, part.tint, 'the saved blank voxel keeps its tint');
  clearAllModelParts();
  assert.deepEqual(getModelParts(group.overrideKey, group.defaults), [], 'a cleared blank model is empty');
});

test('held guns and tools do not snap to the ground plane', () => {
  const held = new Set(['fp-rifle', 'fp-smg', 'fp-spade', 'fp-pickaxe', 'bot-tool-spade', 'bot-tool-buildBlock']);
  const byId = new Map(EDITOR_MODELS.map((model) => [model.id, model]));
  for (const id of held) {
    const model = byId.get(id);
    assert.ok(model, `${id} exists`);
    for (const group of model.groups) {
      assert.equal(group.groundSnap, false, `${id} / ${group.label} opts out of ground snap`);
    }
  }
  for (const model of EDITOR_MODELS) {
    if (held.has(model.id)) continue;
    for (const group of model.groups) {
      assert.notEqual(group.groundSnap, false, `${model.id} / ${group.label} keeps ground snap`);
    }
  }
});

test('legacy non-box and repeated parts become box voxels', () => {
  const normalized = normalizeVoxelParts([
    { shape: 'cylinder', radius: 0.1, height: 0.4, at: [0, 0, 0] },
    { shape: 'torus', radius: 0.2, tube: 0.05, at: [0, 1, 0] },
    { shape: 'box', size: [0.2, 0.2, 0.2], at: [0, 2, 0], repeat: { count: 2, step: [0.5, 0, 0] } },
  ]);
  normalized.forEach((part, index) => assertVoxelPart(part, `normalized[${index}]`));
  const cylinder = normalized.filter((part) => part.at[1] < 0.5);
  const torus = normalized.filter((part) => part.at[1] > 0.5 && part.at[1] < 1.5);
  const copies = normalized.filter((part) => part.at[1] > 1.5);
  assert.ok(cylinder.length > 1, 'cylinder is a cluster of voxels, not one box');
  assert.deepEqual(boundsOf(cylinder), { min: [-0.1, -0.2, -0.1], max: [0.1, 0.2, 0.1] },
    'cylinder keeps its outer size');
  assert.ok(torus.length > 1, 'torus is a cluster of voxels, not one box');
  assert.deepEqual(boundsOf(torus), { min: [-0.25, 0.75, -0.05], max: [0.25, 1.25, 0.05] },
    'torus keeps its outer size');
  assert.equal(copies.length, 2, 'repeat copies are expanded');
  assert.deepEqual(copies[0].at, [0, 2, 0], 'first repeat copy stays in place');
  assert.deepEqual(copies[1].at, [0.5, 2, 0], 'second repeat copy is shifted');

  clearAllModelParts();
  assert.deepEqual(getModelOverrideKeys(), [], 'no override keys after a clear');
  setModelParts('test:legacy', [{ shape: 'cylinder', radius: 0.1, height: 0.4, at: [0, 0, 0] }]);
  assert.deepEqual(getModelOverrideKeys(), ['test:legacy'], 'saved override key is listed');
  const saved = getModelParts('test:legacy', []);
  assert.ok(saved.length > 1, 'saved override becomes a cluster of voxels');
  saved.forEach((part, index) => assertVoxelPart(part, `saved legacy override ${index}`));
  assert.deepEqual(boundsOf(saved), { min: [-0.1, -0.2, -0.1], max: [0.1, 0.2, 0.1] },
    'saved override keeps the cylinder outer size');
  clearAllModelParts();
});

test('a saved sphere, cylinder or torus keeps its shape for the editor fields', () => {
  clearAllModelParts();
  setModelParts('test:shapes', [
    { shape: 'sphere', radius: 0.3, at: [0, 0, 0] },
    { shape: 'cylinder', radius: 0.1, height: 0.4, at: [0, 1, 0] },
    { shape: 'torus', radius: 0.2, tube: 0.05, at: [0, 2, 0] },
  ]);
  const editable = getEditableParts('test:shapes', []);
  assert.equal(editable.length, 3, 'all design parts are saved');
  assert.equal(editable[0].shape, 'sphere', 'the sphere keeps its shape, so Radius shows');
  assert.equal(editable[0].radius, 0.3, 'the sphere keeps its radius');
  assert.equal(editable[1].shape, 'cylinder', 'the cylinder keeps its shape, so Radius and Height show');
  assert.equal(editable[1].radius, 0.1, 'the cylinder keeps its radius');
  assert.equal(editable[1].height, 0.4, 'the cylinder keeps its height');
  assert.equal(editable[2].shape, 'torus', 'the torus keeps its shape, so Radius and Tube show');
  assert.equal(editable[2].tube, 0.05, 'the torus keeps its tube');
  const game = getModelParts('test:shapes', []);
  game.forEach((part, index) => assertVoxelPart(part, `game part ${index}`));
  const sphere = game.filter((part) => part.at[1] < 0.5);
  const cylinder = game.filter((part) => part.at[1] > 0.5 && part.at[1] < 1.5);
  const torus = game.filter((part) => part.at[1] > 1.5);
  assert.ok(sphere.length > 8, 'saved sphere becomes a cluster of voxels');
  assert.ok(cylinder.length > 1 && torus.length > 1, 'saved cylinder and torus become voxel clusters');
  assert.deepEqual(boundsOf(sphere), { min: [-0.3, -0.3, -0.3], max: [0.3, 0.3, 0.3] },
    'saved sphere keeps its outer size');
  assert.ok(
    sphere.every((part) => !part.at.every((n) => Math.abs(Math.abs(n) - 0.25) < 1e-6)),
    'the sphere corners are cut off, so the sphere is round',
  );
  clearAllModelParts();
});

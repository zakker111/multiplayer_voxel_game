// A body missing from the merged batches looks like nothing at all: no error,
// no exception, just one draw call per box for however many bodies were skipped.
// The scene check that would catch it is a screenshot somebody has to remember to
// take, so these tests count the real rig against the real bake instead:
//
//   - a living body is 93 entries (37 body voxels + 46 player rifle voxels with
//     sights + 9 spade voxels + 1 build block); 10 tool entries start hidden,
//     so 30 bodies (a dev-mode match) bake 30 * 83 = 2490 merged parts,
//   - the death path (hide the body, hand its parts to a corpse clone) moves
//     those 83 visible parts to the corpse instead of losing them,
//   - a body that leaves the scene is pruned, and
//   - the batch cap still covers a full match plus every corpse the pool allows,
//     so a "silently skipped" body fails here rather than in a screenshot.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  THREE,
  FIRST_PERSON_MODELS,
  BOT_GUN_MODELS,
  GUN_MATERIALS,
  ironSightParts,
  gunDefaultParts,
  gunModelParts,
  getBotGunParts,
  buildFirstPersonWeapon,
  BODY_MODEL,
  EDITOR_MODELS,
  BODY_COLORS,
  BODY_FALLBACK_COLOR,
  bodyColor,
  VEHICLE_COLORS,
  VEHICLE_MATERIALS,
  vehicleColor,
  vehicleMaterial,
  setModelParts,
  getModelParts,
  clearAllModelParts,
  createBotRig,
  TEAM_COLORS,
  bakePartSources,
  collectPartEntries,
  MAX_BOT_PART_INSTANCES,
  createPartBatch,
  attachInstanceEmissive,
  INSTANCE_COLOR_KEY,
  INSTANCE_EMISSIVE_KEY,
  markFullRange,
} = require('../dist/tests/bodyParts.cjs');

/** Parts in one rifle body (createBotRig): 37 body voxels (13 torso, 8 head,
 *  2 eyes, 4 helmet, 2 brim, 4 arm, 4 leg), 46 player rifle voxels (40 gun
 *  voxels + 6 iron-sight voxels), 9 voxel spade parts and 1 build block. */
const PARTS_PER_BODY = 93;
/** Spade (9 voxels) and build block (1 voxel) start hidden; merged geometry
 *  skips hidden parts instead of writing a zero-scale instance. */
const HIDDEN_TOOL_PARTS = 10;
const VISIBLE_PARTS_PER_BODY = PARTS_PER_BODY - HIDDEN_TOOL_PARTS;
const TORSO_VOXELS = 13;
const HEAD_VOXELS = 8;
const ARM_VOXELS = 4;
/** `MAX_RAGDOLLS` in src/game/ragdoll.ts is 14. */
const MAX_CORPSES = 14;

/** The smallest stand-in for a Game: a scene parent (the bake prunes sources
 *  whose group has none), the batches, and the bake itself. */
function harness() {
  const scene = new THREE.Group();
  const batches = new Map();
  const sources = [];

  // One geometry/material factory per kind, captured from the rig so the real
  // merged batch is built from the same part shapes the game uses.
  const factories = new Map();
  const part = (kind, geometry, material) => {
    if (!factories.has(kind)) factories.set(kind, { geometry, material });
    const mesh = new THREE.Mesh(geometry(), material());
    // botPart's contract: the batch draws the part, the camera does not.
    mesh.layers.set(1);
    mesh.userData.botPartKind = kind;
    return mesh;
  };

  const addBody = (team, weapon = 'rifle') => {
    const rig = createBotRig(part, team, weapon);
    scene.add(rig.group);
    const entries = collectPartEntries(rig.group);
    sources.push({ group: rig.group, entries });
    for (const { kind } of entries) {
      if (batches.has(kind)) continue;
      const factory = factories.get(kind);
      const batch = createPartBatch(
        batches, kind, factory.geometry, factory.material, MAX_BOT_PART_INSTANCES,
      );
      scene.add(batch.mesh);
    }
    return rig;
  };

  const bake = () => bakePartSources(sources, batches);
  const baked = () => [...batches.values()].reduce((total, batch) => total + batch.used, 0);
  const kindCount = (kind) => batches.get(kind).used;

  return { scene, batches, sources, addBody, bake, baked, kindCount };
}

function localBounds(holder) {
  holder.updateWorldMatrix(true, true);
  const inverse = holder.matrixWorld.clone().invert();
  const bounds = new THREE.Box3();
  const box = new THREE.Box3();
  holder.traverse((child) => {
    if (!child.isMesh) return;
    child.geometry.computeBoundingBox();
    box.copy(child.geometry.boundingBox).applyMatrix4(child.matrixWorld).applyMatrix4(inverse);
    bounds.union(box);
  });
  return bounds;
}

function closeTo(actual, expected, label) {
  assert.ok(
    actual.every((value, index) => Math.abs(value - expected[index]) < 1e-4),
    `${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`,
  );
}

// Three's buffer upload merges updateRanges with a loop that assumes every
// entry is a real range object. Setting the array length to 1 on an empty list
// leaves an empty slot, and the next render throws inside updateBuffer on the
// undefined entry (that bug made the whole 3D view run at ~2 fps in 2.12.0).
test('a full-range buffer mark leaves one dense range and reuses its object', () => {
  const attr = new THREE.BoxGeometry(1, 1, 1).attributes.position;
  attr.clearUpdateRanges();
  markFullRange(attr, 12);
  assert.equal(attr.updateRanges.length, 1);
  assert.deepEqual({ ...attr.updateRanges[0] }, { start: 0, count: 12 });
  assert.ok(attr.updateRanges.every(Boolean), 'no sparse slot for three to trip on');
  const first = attr.updateRanges[0];

  // Three clears the list after each upload; the next mark must be dense again.
  attr.clearUpdateRanges();
  markFullRange(attr, 6);
  assert.equal(attr.updateRanges.length, 1);
  assert.deepEqual({ ...attr.updateRanges[0] }, { start: 0, count: 6 });
  assert.equal(attr.updateRanges[0], first, 'the range object is reused, not reallocated');

  // Stale extras from anywhere else are trimmed to the single full range.
  attr.addUpdateRange(4, 2);
  markFullRange(attr, 9);
  assert.equal(attr.updateRanges.length, 1);
  assert.deepEqual({ ...attr.updateRanges[0] }, { start: 0, count: 9 });
});

test('body voxels keep the original body size and animation joints', () => {
  const part = (kind, geometry, material) => {
    const mesh = new THREE.Mesh(geometry(), material());
    mesh.layers.set(1);
    mesh.userData.botPartKind = kind;
    return mesh;
  };
  const rig = createBotRig(part, 'blue', 'rifle');
  rig.group.updateMatrixWorld(true);

  // Original body pivots: torso, head, helmet, arms and legs.
  const pivots = {
    body: [0, 1.1, 0],
    head: [0, 1.8, 0],
    helmet: [0, 2.05, 0],
    leftArm: [-0.4, 1.1, 0],
    rightArm: [0.4, 1.1, 0],
    leftLeg: [-0.15, 0.3, 0],
    rightLeg: [0.15, 0.3, 0],
  };
  const localSizes = {
    // The exported top torso voxel reaches 1.6333 m, so local y reaches 0.5333 m.
    body: [[-0.3, -0.4, -0.2], [0.3, 0.533334, 0.2]],
    head: [[-0.2, -0.2, -0.22], [0.2, 0.2, 0.2]],
    helmet: [[-0.23, -0.1, -0.31], [0.23, 0.1, 0.23]],
    leftArm: [[-0.09, -0.3, -0.1], [0.09, 0.3, 0.1]],
    rightArm: [[-0.09, -0.3, -0.1], [0.09, 0.3, 0.1]],
    // The exported upper leg voxels are taller: y = 0.45 +/- 0.23 around the 0.3 pivot.
    leftLeg: [[-0.1, -0.3, -0.125], [0.1, 0.38, 0.125]],
    rightLeg: [[-0.1, -0.3, -0.125], [0.1, 0.38, 0.125]],
  };
  const whole = new THREE.Box3();
  for (const [name, pivot] of Object.entries(pivots)) {
    const holder = rig.group.getObjectByName(name);
    assert.ok(holder, `${name} holder exists`);
    closeTo(holder.position.toArray(), pivot, `${name} pivot`);
    assert.deepEqual(rig.parts[name] ?? holder, holder, `${name} is the animated part`);
    const box = localBounds(holder);
    closeTo(box.min.toArray(), localSizes[name][0], `${name} min bounds`);
    closeTo(box.max.toArray(), localSizes[name][1], `${name} max bounds`);
    const worldBox = box.clone();
    worldBox.min.add(holder.position);
    worldBox.max.add(holder.position);
    whole.union(worldBox);
  }
  closeTo(whole.min.toArray(), [-0.49, 0, -0.31], 'full body min bounds');
  closeTo(whole.max.toArray(), [0.49, 2.15, 0.23], 'full body max bounds');

  // The eyes and brim are voxels under the head and helmet holders, so they
  // turn around the same joints as the original parts.
  const eye = rig.parts.head.children.find((child) => child.userData.botPartKind === 'eye');
  const brim = rig.parts.helmet.children.find((child) => child.userData.botPartKind === 'brim-blue');
  assert.ok(eye, 'eyes are under the head holder');
  assert.ok(brim, 'brim is under the helmet holder');
  closeTo(eye.position.toArray(), [-0.09, 0.03, -0.205], 'eye local position');
  closeTo(brim.position.toArray(), [-0.115, -0.07, -0.26], 'brim local position');

  rig.parts.head.rotation.x = 0.5;
  rig.parts.helmet.rotation.x = 0.5;
  rig.parts.leftArm.rotation.x = -0.5;
  rig.group.updateMatrixWorld(true);
  const turnedEye = new THREE.Vector3();
  eye.getWorldPosition(turnedEye);
  assert.ok(Math.abs(turnedEye.z + 0.166) < 0.002, 'eye turns with the head');
  assert.ok(Math.abs(turnedEye.y - 1.925) < 0.002, 'eye keeps the head pivot');
});

test('different body box sizes under one kind get their own batch', () => {
  const part = (kind, geometry, material) => {
    const mesh = new THREE.Mesh(geometry(), material());
    mesh.layers.set(1);
    mesh.userData.botPartKind = kind;
    return mesh;
  };
  const rig = createBotRig(part, 'blue', 'rifle');
  const entries = collectPartEntries(rig.group);
  const lower = entries.filter(entry => entry.kind === 'leg-blue');
  const legHex = TEAM_COLORS.blue.legs.toString(16).padStart(6, '0');
  const upper = entries.filter(entry => entry.kind === `leg-blue-0.16x0.46x0.25-${legHex}`);
  assert.equal(lower.length, 2, 'both lower leg boxes keep the shared leg kind');
  assert.equal(upper.length, 2, 'the taller upper leg boxes get a separate kind');
  closeTo(upper[0].object.position.toArray(), [0, 0.15, 0], 'upper leg keeps its exported offset');
  const bodyHolder = rig.group.getObjectByName('body');
  assert.ok(bodyHolder, 'body holder exists');
  const box = localBounds(bodyHolder);
  assert.ok(Math.abs(box.max.y - 0.533333) < 0.001, 'the exported top torso voxel reaches 1.6333 m');
});

test('a missing or unknown body colour draws a visible box', () => {
  assert.equal(bodyColor('blue', 'no-such-slot'), BODY_FALLBACK_COLOR, 'unknown slot falls back to skin');
  assert.equal(bodyColor('blue', undefined), BODY_FALLBACK_COLOR, 'missing slot falls back to skin');
  const saved = getModelParts('body', BODY_MODEL);
  const copy = saved.map(part => ({ ...part }));
  copy[0] = { ...copy[0], color: 'no-such-slot' };
  setModelParts('body', copy);
  try {
    const materials = new Map();
    const part = (kind, geometry, material) => {
      materials.set(kind, material());
      const mesh = new THREE.Mesh(geometry(), materials.get(kind));
      mesh.layers.set(1);
      mesh.userData.botPartKind = kind;
      return mesh;
    };
    const rig = createBotRig(part, 'blue', 'rifle');
    assert.equal(collectPartEntries(rig.group).length, PARTS_PER_BODY, 'every body box still builds');
    const color = materials.get('body-blue').color.getHex();
    assert.equal(color, BODY_FALLBACK_COLOR, 'the bad colour box uses the visible fallback');
  } finally {
    clearAllModelParts();
  }
});

test('a missing or unknown gun material draws a visible part', () => {
  setModelParts('fp:spade', [
    { shape: 'box', size: [0.1, 0.1, 0.1], at: [0, 0, 0], mat: 'noSuchMaterial' },
    { shape: 'box', size: [0.1, 0.1, 0.1], at: [0, 0.2, 0] },
  ]);
  try {
    const group = buildFirstPersonWeapon('spade');
    const meshes = group.children.filter(child => child.isMesh);
    assert.equal(meshes.length, 2, 'both tool boxes build');
    for (const mesh of meshes) {
      assert.equal(mesh.material.color.getHex(), GUN_MATERIALS.gunMetal.color, 'unknown material uses visible gun metal');
      assert.ok(mesh.material.visible !== false, 'material is visible');
    }
  } finally {
    clearAllModelParts();
  }
});

test('prototype-named materials and invalid vehicle slots use visible fallbacks', () => {
  assert.equal(bodyColor('blue', 'toString'), BODY_FALLBACK_COLOR, 'prototype body slot falls back to skin');
  assert.equal(vehicleColor('blue', 'toString'), VEHICLE_COLORS.midMetal, 'prototype vehicle slot falls back to metal');
  assert.equal(vehicleColor('green', 'team'), VEHICLE_COLORS.midMetal, 'unknown team falls back to metal');
  assert.equal(vehicleMaterial('toString'), VEHICLE_MATERIALS.paint, 'prototype material falls back to paint');
  setModelParts('fp:spade', [{ shape: 'box', size: [0.1, 0.1, 0.1], at: [0, 0, 0], mat: 'toString' }]);
  setModelParts('fp:rifle', [{ shape: 'box', size: [0.1, 0.1, 0.1], at: [0, 0, 0], mat: 'constructor' }]);
  try {
    const mesh = buildFirstPersonWeapon('spade').children.find(child => child.isMesh);
    assert.equal(mesh.material.color.getHex(), GUN_MATERIALS.gunMetal.color, 'prototype gun material uses gun metal');
    const botPart = getBotGunParts('rifle')[0];
    assert.equal(botPart.color, GUN_MATERIALS.gunMetal.color, 'prototype bot material uses gun metal');
  } finally {
    clearAllModelParts();
  }
});

test('every visible part of every living body is in a merged batch', () => {
  const h = harness();
  const rigs = [];
  for (let i = 0; i < 30; i++) rigs.push(h.addBody(i % 2 ? 'red' : 'blue'));
  h.bake();

  for (const [index, rig] of rigs.entries()) {
    assert.equal(collectPartEntries(rig.group).length, PARTS_PER_BODY, `body ${index} parts`);
  }
  assert.equal(h.baked(), 30 * VISIBLE_PARTS_PER_BODY, '30 bodies bake 2490 visible parts');
  assert.equal(h.kindCount('head'), 30 * HEAD_VOXELS, 'eight head voxels per body');
  assert.equal(h.kindCount('body-blue') + h.kindCount('body-red'), 30 * TORSO_VOXELS, 'twelve torso voxels per body');
  for (const [kind, batch] of h.batches) {
    assert.ok(!batch.mesh.isInstancedMesh, `${kind} batch must be merged geometry, not an InstancedMesh`);
    assert.equal(batch.mesh.visible, batch.used > 0, `${kind} mesh visibility follows its used range`);
    assert.equal(
      batch.mesh.geometry.drawRange.count,
      batch.used * batch.indexCount,
      `${kind} draws exactly its used index range`,
    );
    assert.equal(batch.mesh.geometry.getAttribute('position').count, batch.capacity * batch.vertexCount);
    assert.equal(batch.mesh.geometry.getAttribute('color').count, batch.capacity * batch.vertexCount);
    assert.ok(!batch.mesh.geometry.getAttribute('instanceEmissive').isInstancedBufferAttribute);
  }
  // The hidden spade and build-block kinds start with no slots at all.
  const hidden = [...h.batches.entries()].filter(([, batch]) => batch.used === 0);
  assert.ok(hidden.length > 0, 'hidden tool parts take no batch slots');
  for (const [kind, batch] of hidden) {
    assert.equal(batch.mesh.visible, false, `${kind} hidden batch is not drawn`);
  }

  // Showing the tools bakes their ten parts into the same merged batches.
  rigs[0].parts.spadeGroup.visible = true;
  rigs[0].parts.blockGroup.visible = true;
  h.bake();
  assert.equal(h.baked(), 30 * VISIBLE_PARTS_PER_BODY + HIDDEN_TOOL_PARTS, 'shown tools add their parts');
  rigs[0].parts.spadeGroup.visible = false;
  rigs[0].parts.blockGroup.visible = false;
  h.bake();
  assert.equal(h.baked(), 30 * VISIBLE_PARTS_PER_BODY, 'hidden tools leave the merged range again');
});

test('bots and remote players use the player rifle and SMG models with their sights', () => {
  for (const type of ['rifle', 'smg']) {
    const playerParts = FIRST_PERSON_MODELS[type].parts;
    const sights = ironSightParts(type);
    const expected = [...playerParts, ...sights];
    const botParts = BOT_GUN_MODELS[type].parts;
    assert.equal(botParts.length, expected.length, `${type}: bot model has the player parts and sights`);
    expected.forEach((part, index) => {
      assert.equal(botParts[index].shape, 'box', `${type}[${index}]: bot part is a box voxel`);
      assert.deepEqual(botParts[index].size, part.size, `${type}[${index}]: same voxel size`);
      assert.deepEqual(botParts[index].at, part.at, `${type}[${index}]: same voxel position`);
    });
    assert.deepEqual(BOT_GUN_MODELS[type].sockets, FIRST_PERSON_MODELS[type].sockets, `${type}: same muzzle sockets`);
    assert.deepEqual(
      getBotGunParts(type).map(part => [part.at, part.size]),
      botParts.map(part => [part.at, part.size]),
      `${type}: bot rig uses the player gun model`,
    );

    // A saved edit to the player gun changes the bot gun too.
    setModelParts(`fp:${type}`, [
      ...playerParts,
      { shape: 'box', size: [0.05, 0.05, 0.05], at: [0, 0.25, -0.1], mat: 'brass' },
    ]);
    assert.equal(getBotGunParts(type).length, expected.length + 1, `${type}: saved player edit reaches the bot gun`);
    clearAllModelParts();

    // A saved edit to the iron sights changes the bot gun too.
    setModelParts(`fp:${type}:sights`, [
      { shape: 'box', size: [0.05, 0.05, 0.05], at: [0, 0.2, -0.2], mat: 'brass' },
    ]);
    assert.equal(getBotGunParts(type).length, playerParts.length + 1, `${type}: saved sight edit reaches the bot gun`);
    clearAllModelParts();
  }
});

test('each gun has one editable list that includes its iron sights', () => {
  for (const type of ['rifle', 'smg']) {
    const model = EDITOR_MODELS.find(item => item.id === `fp-${type}`);
    assert.ok(model, `${type}: editor model exists`);
    assert.equal(model.groups.length, 1, `${type}: gun body and sights are one editable group`);
    const group = model.groups[0];
    assert.equal(group.overrideKey, `fp:${type}`, `${type}: one override key holds every gun box`);
    const allDefaults = gunDefaultParts(type);
    const closeAts = (actual, expected, label) => {
      assert.equal(actual.length, expected.length, `${label}: same box count`);
      actual.forEach((part, index) => {
        assert.equal(part.shape, 'box', `${label}[${index}]: box`);
        part.at.forEach((v, axis) => {
          assert.ok(Math.abs(v - expected[index].at[axis]) < 1e-4,
            `${label}[${index}] axis ${axis}: ${v} vs ${expected[index].at[axis]}`);
        });
      });
    };
    closeAts(gunModelParts(type).map(part => ({ ...part, at: part.at.map(Number) })), allDefaults,
      `${type}: default list has body then sights`);
    assert.equal(allDefaults.length, FIRST_PERSON_MODELS[type].parts.length + ironSightParts(type).length);
    closeAts(group.loadParts().map(part => ({ ...part, at: part.at.map(Number) })), allDefaults,
      `${type}: editor shows every gun box, including the sight rectangles`);

    // One saved edit moves a sight box and adds a body box. The game builds
    // every box once, and the named sight is still found for aiming.
    const moved = allDefaults.map(part => ({ ...part }));
    const postName = `${type}FrontPost`;
    const postIndex = moved.findIndex(part => part.name === postName);
    assert.ok(postIndex >= 0, `${type}: front sight post is in the combined list`);
    moved[postIndex] = { ...moved[postIndex], at: [0, moved[postIndex].at[1], moved[postIndex].at[2] - 0.02] };
    const edited = [...moved, { shape: 'box', size: [0.05, 0.05, 0.05], at: [0, 0.3, -0.1], mat: 'brass' }];
    setModelParts(`fp:${type}`, edited);
    try {
      closeAts(gunModelParts(type).map(part => ({ ...part, at: part.at.map(Number) })), edited,
        `${type}: saved edit keeps every box once`);
      assert.equal(getBotGunParts(type).length, edited.length, `${type}: bot gun has each box once`);
      const weapon = buildFirstPersonWeapon(type);
      let meshes = 0;
      weapon.traverse(object => { if (object.isMesh) meshes++; });
      assert.equal(meshes, edited.length, `${type}: player gun has each box once`);
      const post = weapon.getObjectByName(postName);
      assert.ok(post, `${type}: moved sight post keeps its name`);
      const postZ = (post.isMesh ? post : post.children[0]).position.z;
      assert.ok(Math.abs(postZ - moved[postIndex].at[2]) < 1e-6, `${type}: moved sight box uses its saved position`);
    } finally {
      clearAllModelParts();
    }
  }
});

test('the death path moves a body to its corpse instead of losing it', () => {
  const h = harness();
  const rigs = [];
  for (let i = 0; i < 30; i++) rigs.push(h.addBody(i % 2 ? 'red' : 'blue'));
  h.bake();
  assert.equal(h.baked(), 30 * VISIBLE_PARTS_PER_BODY);

  // What Game does when a bot dies: clone the body for the ragdoll, hand the
  // clone to the bake, hide the living mesh.
  const corpse = rigs[0].group.clone(true);
  h.scene.add(corpse);
  h.sources.push({ group: corpse, entries: collectPartEntries(corpse) });
  rigs[0].group.visible = false;
  h.bake();

  assert.equal(h.baked(), 30 * VISIBLE_PARTS_PER_BODY, '29 living bodies + 1 corpse');
  assert.equal(h.kindCount('head'), 30 * HEAD_VOXELS, 'the corpse head took the dead head\'s slot');
  assert.equal(h.kindCount('body-blue') + h.kindCount('body-red'), 30 * TORSO_VOXELS);

  // Without its corpse the dead body leaves the batches entirely.
  h.scene.remove(corpse);
  h.bake();
  assert.equal(h.baked(), 29 * VISIBLE_PARTS_PER_BODY, 'a dead body is not baked');
  assert.equal(h.kindCount('head'), 29 * HEAD_VOXELS);
});

test('a body that leaves the scene is pruned from the bake', () => {
  const h = harness();
  const rigs = [h.addBody('blue'), h.addBody('red')];
  h.bake();
  assert.equal(h.sources.length, 2);

  h.scene.remove(rigs[1].group);
  h.bake();
  assert.equal(h.sources.length, 1, 'the departed body is dropped from the bake');
  assert.equal(h.baked(), VISIBLE_PARTS_PER_BODY);
});

// An interest cull hides a body without removing it. The bake must keep that
// body's slot: pruning it would lose the parts, and the body would stay
// invisible after the server streamed it back.
test('a hidden body keeps its bake slot and comes back when shown', () => {
  const h = harness();
  const rigs = [h.addBody('blue'), h.addBody('red')];
  h.bake();
  assert.equal(h.baked(), 2 * VISIBLE_PARTS_PER_BODY);

  rigs[1].group.visible = false;
  h.bake();
  assert.equal(h.sources.length, 2, 'a hidden body is not pruned');
  assert.equal(h.baked(), VISIBLE_PARTS_PER_BODY, 'and draws nothing');

  rigs[1].group.visible = true;
  h.bake();
  assert.equal(h.baked(), 2 * VISIBLE_PARTS_PER_BODY, 'the body comes back');
});

test('the batch cap covers the largest server match plus every corpse allowed', () => {
  const h = harness();
  const rigs = [];
  // 20 bots a side is the biggest roster the server settings allow, and it is
  // what playtest_1 runs: 40 living bodies, each arms-and-legs kind taking two
  // parts per body.
  for (let i = 0; i < 40; i++) rigs.push(h.addBody(i % 2 ? 'red' : 'blue'));
  h.bake();

  // The worst case at once: a full match alive plus every corpse the pool can
  // hold, since a corpse lingers after its owner has already respawned. If this
  // overflowed the cap, parts would disappear with no error at all.
  const corpses = rigs.slice(0, MAX_CORPSES).map((rig) => {
    const group = rig.group.clone(true);
    h.scene.add(group);
    h.sources.push({ group, entries: collectPartEntries(group) });
    return group;
  });
  h.bake();

  const bodies = 40 + corpses.length;
  assert.equal(h.baked(), bodies * VISIBLE_PARTS_PER_BODY, `${bodies} bodies all baked`);
  assert.equal(h.kindCount('head'), bodies * HEAD_VOXELS);
  assert.equal(h.kindCount('eye'), bodies * 2);
  assert.equal(h.kindCount('arm-blue') + h.kindCount('arm-red'), bodies * ARM_VOXELS);
  assert.equal(h.kindCount('body-blue') + h.kindCount('body-red'), bodies * TORSO_VOXELS);
  for (const [kind, batch] of h.batches) {
    assert.ok(batch.used < MAX_BOT_PART_INSTANCES, `${kind} still under the cap`);
  }
  // The torso kind has twelve voxels per body and is the largest kind: keep the
  // cap above what the biggest match plus the whole corpse pool needs.
  assert.ok(
    MAX_BOT_PART_INSTANCES > (40 + MAX_CORPSES) * TORSO_VOXELS,
    `the cap must clear ${(40 + MAX_CORPSES) * TORSO_VOXELS} torso voxels`,
  );
});

// Prop batches have their own capacity above the body cap. The bake used to
// clamp every batch to the body default, so a scene past the body cap of one
// prop kind silently lost the rest; the batch's own allocation is the only limit.
test('a prop batch bakes past the body cap', () => {
  const scene = new THREE.Group();
  const batches = new Map();
  const batch = createPartBatch(
    batches, 'jeep-tire',
    () => new THREE.BoxGeometry(1, 1, 1),
    () => new THREE.MeshLambertMaterial(),
    MAX_BOT_PART_INSTANCES + 64,
  );
  scene.add(batch.mesh);

  const group = new THREE.Group();
  for (let i = 0; i < MAX_BOT_PART_INSTANCES + 24; i++) {
    const part = new THREE.Mesh(batch.mesh.geometry, batch.mesh.material);
    part.layers.set(1);
    part.userData.botPartKind = 'jeep-tire';
    group.add(part);
  }
  scene.add(group);

  bakePartSources([{ group, entries: collectPartEntries(group) }], batches);
  assert.ok(!batch.mesh.isInstancedMesh, 'prop batch is merged geometry');
  assert.equal(batch.used, MAX_BOT_PART_INSTANCES + 24, 'props were clamped to the body cap');
  assert.equal(
    batch.mesh.geometry.drawRange.count,
    (MAX_BOT_PART_INSTANCES + 24) * batch.indexCount,
    'the draw range covers every baked prop part',
  );
  assert.equal(batch.mesh.visible, true);
  assert.equal(batch.mesh.geometry.getAttribute('position').count, (MAX_BOT_PART_INSTANCES + 64) * batch.vertexCount);
});

// A hit would flash a prop's paint instead of lighting it if the batch had no
// per-instance emissive, so the light and the paint are checked separately here:
// the paint must not move when the flash fires.
test('a hit flash lights one instance without repainting it', () => {
  const scene = new THREE.Group();
  const batches = new Map();
  const sources = [];
  const material = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const batch = createPartBatch(
    batches, 'bunker-wall',
    () => new THREE.BoxGeometry(1, 1, 0.2),
    () => material,
    8,
  );
  scene.add(batch.mesh);

  const group = new THREE.Group();
  const part = new THREE.Mesh(batch.mesh.geometry, batch.mesh.material);
  part.layers.set(1);
  part.userData.botPartKind = 'bunker-wall';
  part.userData[INSTANCE_COLOR_KEY] = 0x4a6fa8;
  group.add(part);
  scene.add(group);
  sources.push({ group, entries: [{ object: part, kind: 'bunker-wall' }] });

  bakePartSources(sources, batches);
  const emissive = batch.mesh.geometry.getAttribute('instanceEmissive');
  assert.ok(emissive && !emissive.isInstancedBufferAttribute, 'the merged geometry carries a per-vertex emissive');
  assert.equal(emissive.count, 8 * batch.vertexCount);
  assert.deepEqual([emissive.getX(0), emissive.getY(0), emissive.getZ(0)], [0, 0, 0], 'no glow without a flash');
  assert.equal(batch.used, 1, 'one part baked');
  assert.equal(batch.mesh.geometry.drawRange.count, batch.indexCount, 'one part is drawn');

  part.userData[INSTANCE_EMISSIVE_KEY] = 0xffffff;
  bakePartSources(sources, batches);
  assert.deepEqual([emissive.getX(0), emissive.getY(0), emissive.getZ(0)], [1, 1, 1], 'the flash lights the part');
  assert.deepEqual([emissive.getX(batch.vertexCount - 1), emissive.getY(batch.vertexCount - 1), emissive.getZ(batch.vertexCount - 1)], [1, 1, 1], 'every vertex of the part glows');

  const paint = new THREE.Color(0x4a6fa8);
  const color = batch.mesh.geometry.getAttribute('color');
  assert.ok(Math.abs(color.getX(0) - paint.r) < 1e-6, 'the paint is untouched by the flash');
  assert.ok(Math.abs(color.getZ(0) - paint.b) < 1e-6, 'the paint is untouched by the flash');
});

test('the emissive injection reaches the shader and skips materials without one', () => {
  const lit = new THREE.MeshLambertMaterial();
  attachInstanceEmissive(lit);
  const shader = {
    vertexShader: '#include <common>\nvoid main() {\n#include <begin_vertex>\n}',
    fragmentShader: '#include <common>\nvec3 totalEmissiveRadiance = emissive;\n',
  };
  lit.onBeforeCompile(shader, null);
  assert.match(shader.vertexShader, /attribute vec3 instanceEmissive;/);
  assert.match(shader.vertexShader, /vInstanceEmissive = instanceEmissive;/);
  assert.match(shader.fragmentShader, /varying vec3 vInstanceEmissive;/);
  assert.match(shader.fragmentShader, /totalEmissiveRadiance = emissive \+ vInstanceEmissive;/);

  // The team-zone markers are MeshBasicMaterial: no emissive term to add to.
  const flat = new THREE.MeshBasicMaterial();
  attachInstanceEmissive(flat);
  const basic = { vertexShader: '#include <common>', fragmentShader: '#include <common>' };
  flat.onBeforeCompile(basic, null);
  assert.equal(basic.vertexShader, '#include <common>');
  assert.equal(basic.fragmentShader, '#include <common>');
});

// The shared batches take two shader patches: the moving cloud shadow (applied
// in createPartBatch before this one) and the per-instance emissive. Either
// patch used to assign onBeforeCompile and the cache key outright, so the second
// replaced the first. This checks both survive on the real lambert source and
// that every part kind still shares one program key.
test('a part batch keeps both the cloud shadow and the emissive patches', () => {
  const batches = new Map();
  const make = (kind) => createPartBatch(
    batches, kind,
    () => new THREE.BoxGeometry(1, 1, 1),
    () => new THREE.MeshLambertMaterial(),
    8,
  );
  const first = make('patched-a');
  const second = make('patched-b');
  const shader = {
    uniforms: {},
    vertexShader: THREE.ShaderLib.lambert.vertexShader,
    fragmentShader: THREE.ShaderLib.lambert.fragmentShader,
  };
  first.mesh.material.onBeforeCompile(shader, null);
  assert.match(shader.vertexShader, /vCloudShadowXZ = cloudGround\.xz;/,
    'the cloud-shadow world position must reach the fragment stage');
  assert.match(shader.fragmentShader, /uniform sampler2D uCloudShadowMap;/,
    'body and prop materials must sample the cloud shadow map');
  assert.match(shader.fragmentShader, /totalEmissiveRadiance = emissive \+ vInstanceEmissive;/,
    'the hit-flash emissive patch must survive the cloud-shadow patch');
  assert.equal(
    first.mesh.material.customProgramCacheKey(),
    second.mesh.material.customProgramCacheKey(),
    'every patched part kind must share one program cache key',
  );
  assert.match(first.mesh.material.customProgramCacheKey(), /cloud-shadow/);
  assert.match(first.mesh.material.customProgramCacheKey(), /instanced-emissive/);
});

// onBeforeCompile patches shaders by string, so a three upgrade that renames a
// chunk would silently stop the glow instead of failing a build. This runs the
// injection against the real lambert source three ships, so the anchors are
// checked whenever three moves.
test('the emissive injection still finds its anchors in three\'s own lambert shader', () => {
  const lit = new THREE.MeshLambertMaterial();
  attachInstanceEmissive(lit);
  const shader = {
    vertexShader: THREE.ShaderLib.lambert.vertexShader,
    fragmentShader: THREE.ShaderLib.lambert.fragmentShader,
  };
  lit.onBeforeCompile(shader, null);
  assert.match(shader.vertexShader, /attribute vec3 instanceEmissive;/);
  assert.match(shader.vertexShader, /vInstanceEmissive = instanceEmissive;/);
  assert.match(shader.fragmentShader, /varying vec3 vInstanceEmissive;/);
  assert.match(shader.fragmentShader, /totalEmissiveRadiance = emissive \+ vInstanceEmissive;/);
});

// The bake skips a part's normal pass when its world rotation is unchanged
// (translation-only frames), so the normals must stay in the buffer and only an
// actual rotation may mark them for upload.
test('the part bake keeps normals on translation-only frames and refreshes them on rotation', () => {
  const batches = new Map();
  const batch = createPartBatch(
    batches, 'norm-kind',
    () => new THREE.BoxGeometry(2, 2, 2),
    () => new THREE.MeshLambertMaterial(),
    4,
  );
  const scene = new THREE.Group();
  const group = new THREE.Group();
  scene.add(group);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshLambertMaterial());
  mesh.userData.botPartKind = 'norm-kind';
  group.add(mesh);
  const sources = [{ group, entries: collectPartEntries(group) }];
  bakePartSources(sources, batches);
  const normals = batch.normalAttribute.array;
  const baseNormals = batch.baseNormals;
  let plusX = -1;
  for (let i = 0; i < baseNormals.length; i += 3) {
    if (Math.abs(baseNormals[i] - 1) < 1e-6 && Math.abs(baseNormals[i + 1]) < 1e-6
      && Math.abs(baseNormals[i + 2]) < 1e-6) { plusX = i; break; }
  }
  assert.ok(plusX >= 0, 'the box geometry needs a +X face normal');
  closeTo([normals[plusX], normals[plusX + 1], normals[plusX + 2]], [1, 0, 0], 'first bake normal');

  // Uploads clear updateRanges; a translation must not mark the normal buffer again.
  batch.normalAttribute.updateRanges.length = 0;
  group.position.x = 5;
  bakePartSources(sources, batches);
  assert.equal(batch.normalsDirty, false, 'translation-only frame rewrote normals');
  assert.equal(batch.normalAttribute.updateRanges.length, 0,
    'translation-only frame marked normals for upload');
  closeTo([normals[plusX], normals[plusX + 1], normals[plusX + 2]], [1, 0, 0], 'normal after translation');

  group.rotation.z = Math.PI / 2;
  bakePartSources(sources, batches);
  assert.equal(batch.normalsDirty, true, 'rotated frame did not refresh normals');
  assert.equal(batch.normalAttribute.updateRanges.length, 1,
    'rotated frame did not mark normals for upload');
  closeTo([normals[plusX], normals[plusX + 1], normals[plusX + 2]], [0, 1, 0], 'normal after 90 deg Z rotation');

  // A rotated part that only translates keeps the same non-trivial rotation.
  batch.normalAttribute.updateRanges.length = 0;
  group.position.z = 5;
  bakePartSources(sources, batches);
  assert.equal(batch.normalsDirty, false, 'translation after a rotation rewrote normals');
  assert.equal(batch.normalAttribute.updateRanges.length, 0,
    'translation after a rotation marked normals for upload');
});


// A corpse fades by shrinking its root group. The bake's fast path shifts child
// worlds by the root's translation delta, which is only valid when the root
// linear basis (rotation and scale) did not change. A scale change must rebuild
// the parts, or the body keeps its full size and pops at expiry.
test('the part bake follows a root scale change during corpse fade', () => {
  const batches = new Map();
  const batch = createPartBatch(
    batches, 'fade-kind',
    () => new THREE.BoxGeometry(2, 2, 2),
    () => new THREE.MeshLambertMaterial(),
    4,
  );
  const scene = new THREE.Group();
  const group = new THREE.Group();
  scene.add(group);
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), new THREE.MeshLambertMaterial());
  mesh.userData.botPartKind = 'fade-kind';
  group.add(mesh);
  const sources = [{ group, entries: collectPartEntries(group) }];
  const maxX = () => {
    let max = -Infinity;
    for (let i = 0; i < batch.vertexCount * 3; i += 3) max = Math.max(max, batch.positions[i]);
    return max;
  };

  bakePartSources(sources, batches);
  assert.ok(Math.abs(maxX() - 1) < 1e-6, `rest body spans to x=1 (got ${maxX()})`);
  group.position.x = 5;
  bakePartSources(sources, batches);
  assert.ok(Math.abs(maxX() - 6) < 1e-6, `translated body spans to x=6 (got ${maxX()})`);
  group.scale.setScalar(0.5);
  bakePartSources(sources, batches);
  assert.ok(Math.abs(maxX() - 5.5) < 1e-6, `faded body spans to x=5.5 (got ${maxX()})`);
  group.scale.setScalar(0.25);
  bakePartSources(sources, batches);
  assert.ok(Math.abs(maxX() - 5.25) < 1e-6, `smaller faded body spans to x=5.25 (got ${maxX()})`);
});

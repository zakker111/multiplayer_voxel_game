// Visual hit voxels: what chips off a body, vehicle or structure when a round
// lands. These checks pin the rules that make the effect read right without
// touching damage or hitboxes:
//   - a rifle hit on a player/bot picks up to 8 voxels along the bullet line
//     (a straight hole), while every other kind picks a small burst (5 or 6),
//   - vehicles and structures use a sphere burst, not the rifle line pick, so
//     a target far down the shot line never chips,
//   - only visible voxels shed chips (hidden tools, empty seats stay whole),
//   - each kind keeps its own radius and chunk size, and
//   - chips take their colour from the instance tint or the voxel material.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  THREE,
  INSTANCE_COLOR_KEY,
  createBotRig,
  collectPartEntries,
  partVisible,
  pickHitVoxels,
  hitVoxelColor,
  hitVoxelSize,
} = require('../dist/tests/bodyParts.cjs');

const part = (kind, geometry, material) => {
  const mesh = new THREE.Mesh(geometry(), material());
  mesh.layers.set(1);
  mesh.userData.botPartKind = kind;
  return mesh;
};

/** A plain non-bot root with the contract partVisible expects. */
function voxelRoot(points) {
  const root = new THREE.Group();
  root.userData.botMeshRoot = true;
  const meshes = [];
  for (const point of points) {
    const material = new THREE.MeshBasicMaterial({ color: point.color ?? 0x336699 });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.2, 0.2), material);
    mesh.position.set(...point.at);
    mesh.userData.botPartKind = 'test';
    if (point.tint !== undefined) mesh.userData[INSTANCE_COLOR_KEY] = point.tint;
    if (point.hidden) mesh.visible = false;
    const parent = point.parentHidden ? new THREE.Group() : null;
    if (parent) {
      parent.visible = false;
      parent.add(mesh);
      root.add(parent);
    } else {
      root.add(mesh);
    }
    meshes.push(mesh);
  }
  root.updateMatrixWorld(true);
  return { root, meshes };
}

const DIR = { x: 0, y: 0, z: -1 };
const EPS = 1e-4;

test('rifle body hit drills a straight hole along the bullet line', () => {
  const rig = createBotRig(part, 'blue', 'rifle');
  rig.group.position.set(12, 0, -5);
  rig.group.updateMatrixWorld(true);
  const hitPoint = { x: 12, y: 1.15, z: -4.7 };
  const picks = pickHitVoxels(rig.group, hitPoint, DIR, 'rifleBody');

  assert.ok(picks.length > 0, 'a rifle hit chips voxels from the body');
  assert.ok(picks.length <= 8, `rifle hole is capped at 8 voxels, got ${picks.length}`);
  const seen = new Set();
  let previous = -1;
  for (const pick of picks) {
    assert.ok(partVisible(pick.object), 'every picked voxel is visible');
    assert.ok(!seen.has(pick.object), 'a voxel is never picked twice');
    seen.add(pick.object);
    const rx = pick.x - hitPoint.x;
    const ry = pick.y - hitPoint.y;
    const rz = pick.z - hitPoint.z;
    const along = rx * DIR.x + ry * DIR.y + rz * DIR.z;
    assert.ok(Math.abs(along) <= 0.9 + EPS, `picked voxel sits inside the hole depth, along=${along}`);
    const perp2 = rx * rx + ry * ry + rz * rz - along * along;
    assert.ok(perp2 <= 0.85 * 0.85 + EPS, `picked voxel is close to the bullet line, perp2=${perp2}`);
    assert.ok(perp2 >= previous - EPS, 'picks are ordered nearest to the bullet line first');
    previous = perp2;
    assert.equal(typeof pick.color, 'number', 'pick carries a chip colour');
    assert.ok(Number.isFinite(pick.color), 'chip colour is a number');
  }
});

test('only visible body voxels chip off (hidden tools are skipped)', () => {
  const rig = createBotRig(part, 'blue', 'rifle');
  rig.group.updateMatrixWorld(true);
  const entries = collectPartEntries(rig.group);
  const hiddenEntries = entries.filter(({ object }) => !partVisible(object));
  assert.ok(hiddenEntries.length > 0, 'a rifle rig carries hidden tools');
  const picks = pickHitVoxels(
    rig.group,
    { x: 0, y: 1.15, z: 0.1 },
    DIR,
    'body',
  );
  assert.ok(picks.length > 0, 'a body burst chips visible voxels');
  assert.ok(picks.length <= 5, 'a body burst is capped at 5 voxels');
  for (const pick of picks) {
    assert.ok(partVisible(pick.object), 'a hidden tool voxel is never picked');
    const dx = pick.x;
    const dy = pick.y - 1.15;
    const dz = pick.z - 0.1;
    assert.ok(dx * dx + dy * dy + dz * dz <= 1.0 * 1.0 + EPS, 'body burst stays inside its 1.0 m radius');
  }
});

test('burst kinds pick nearest visible voxels up to their cap', () => {
  const points = Array.from({ length: 12 }, (_, i) => ({
    at: [0.05 * i - 0.3, 0.02 * (i % 3), 0],
  }));
  const { root } = voxelRoot(points);
  const hitPoint = { x: 0, y: 0, z: 0.05 };
  const caps = { body: 5, vehicle: 6, structure: 5 };
  for (const [kind, cap] of Object.entries(caps)) {
    const picks = pickHitVoxels(root, hitPoint, DIR, kind);
    assert.equal(picks.length, cap, `${kind} picks exactly its cap from a dense cluster`);
    for (let i = 1; i < picks.length; i++) {
      const a = picks[i - 1];
      const b = picks[i];
      const da = (a.x - hitPoint.x) ** 2 + (a.y - hitPoint.y) ** 2 + (a.z - hitPoint.z) ** 2;
      const db = (b.x - hitPoint.x) ** 2 + (b.y - hitPoint.y) ** 2 + (b.z - hitPoint.z) ** 2;
      assert.ok(da <= db + EPS, `${kind} picks are ordered nearest first`);
    }
  }
});

test('each kind keeps its own pick radius and the rifle hole has a depth limit', () => {
  const cases = {
    rifleBody: { inside: 0.8, outside: 0.9 },
    body: { inside: 0.95, outside: 1.05 },
    vehicle: { inside: 1.1, outside: 1.2 },
    structure: { inside: 1.0, outside: 1.1 },
  };
  for (const [kind, { inside, outside }] of Object.entries(cases)) {
    // With one voxel inside the radius and one just outside, only the inside
    // one is taken: the radius is a real cut-off, not a nearest-N search.
    const { root } = voxelRoot([{ at: [inside, 0, 0] }, { at: [outside, 0, 0] }]);
    const hit = pickHitVoxels(root, { x: 0, y: 0, z: 0.05 }, DIR, kind);
    assert.equal(hit.length, 1, `${kind} picks only the voxel inside its ${inside} m radius`);
    assert.ok(Math.abs(hit[0].x - inside) < 1e-6, `${kind} picked the inside voxel`);
  }
  // A target far down the shot line is not chipped by any kind.
  const farRoot = voxelRoot([{ at: [0, 0, -6] }]);
  for (const kind of ['body', 'vehicle', 'structure', 'rifleBody']) {
    const picks = pickHitVoxels(farRoot.root, { x: 0, y: 0, z: 0 }, DIR, kind);
    assert.equal(picks.length, 0, `${kind} never chips a voxel 6 m down the shot line`);
  }
  // The rifle line pick reaches 0.6 m behind the impact point (hole depth) but
  // stops at 2.5 m; a 2.5 m voxel is also outside every burst fallback radius.
  const behindRoot = voxelRoot([{ at: [0, 0, -0.6] }]);
  assert.equal(pickHitVoxels(behindRoot.root, { x: 0, y: 0, z: 0 }, DIR, 'rifleBody').length, 1);
  const deepRoot = voxelRoot([{ at: [0, 0, -2.5] }]);
  for (const kind of ['body', 'vehicle', 'structure', 'rifleBody']) {
    assert.equal(pickHitVoxels(deepRoot.root, { x: 0, y: 0, z: 0 }, DIR, kind).length, 0, `${kind} ignores a voxel 2.5 m behind the impact`);
  }
});

test('a burst still chips nearest voxels when the hit box sticks out past the model', () => {
  // Emplacement and vehicle hit boxes can be larger than their painted voxels
  // (the empty rear of an MG nest). A round on the box must still throw chips.
  const farVoxel = voxelRoot([{ at: [1.4, 0, 0] }]);
  const structurePick = pickHitVoxels(farVoxel.root, { x: 0, y: 0, z: 0.05 }, DIR, 'structure');
  assert.equal(structurePick.length, 1, 'structure hit on the box falls back to the nearest voxel');
  assert.equal(structurePick[0].x, 1.4);
  const vehiclePick = pickHitVoxels(farVoxel.root, { x: 0, y: 0, z: 0.05 }, DIR, 'vehicle');
  assert.equal(vehiclePick.length, 1, 'vehicle hit on the box falls back to the nearest voxel');
  const bodyPick = pickHitVoxels(farVoxel.root, { x: 0, y: 0, z: 0.05 }, DIR, 'body');
  assert.equal(bodyPick.length, 1, 'body burst falls back too');
  // The fallback is bounded (twice the normal radius) and never applies to
  // the rifle line pick.
  const tooFar = voxelRoot([{ at: [3.0, 0, 0] }]);
  assert.equal(pickHitVoxels(tooFar.root, { x: 0, y: 0, z: 0.05 }, DIR, 'structure').length, 0, 'fallback has a limit');
  assert.equal(pickHitVoxels(farVoxel.root, { x: 0, y: 0, z: 0.05 }, DIR, 'rifleBody').length, 0, 'rifle hole never falls back');
});

test('hidden voxels, by own flag or by a hidden parent, never shed chips', () => {
  const { root } = voxelRoot([
    { at: [0, 0, 0] },
    { at: [0.1, 0, 0], hidden: true },
    { at: [-0.1, 0, 0], parentHidden: true },
  ]);
  const picks = pickHitVoxels(root, { x: 0, y: 0, z: 0.1 }, DIR, 'body');
  assert.equal(picks.length, 1, 'only the one visible voxel is picked');
  assert.equal(picks[0].x, 0);
});

test('chip colour comes from the instance tint or the voxel material', () => {
  const { root, meshes } = voxelRoot([
    { at: [0, 0, 0], color: 0x224466 },
    { at: [0.2, 0, 0], tint: 0xff123456 },
  ]);
  assert.equal(hitVoxelColor(meshes[0]), 0x224466, 'material colour is used without a tint');
  assert.equal(hitVoxelColor(meshes[1]), 0x123456, 'instance tint wins and is masked to 24 bits');
  const picks = pickHitVoxels(root, { x: 0, y: 0, z: 0.1 }, DIR, 'structure');
  const byX = new Map(picks.map((pick) => [pick.x, pick.color]));
  assert.equal(byX.get(0), 0x224466);
  assert.ok(Math.abs((byX.get(0.2) ?? 0) - 0x123456) < 1, 'tinted voxel chips keep their tint');
});

test('chip size stays inside the small range of its kind', () => {
  const ranges = {
    rifleBody: [0.16, 0.27],
    body: [0.15, 0.25],
    vehicle: [0.2, 0.34],
    structure: [0.16, 0.28],
  };
  for (const [kind, [min, max]] of Object.entries(ranges)) {
    for (let i = 0; i < 40; i++) {
      const size = hitVoxelSize(kind);
      assert.ok(size >= min - 1e-9 && size <= max + 1e-9, `${kind} size ${size} is in [${min}, ${max}]`);
    }
  }
});

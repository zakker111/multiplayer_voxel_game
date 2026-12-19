import * as THREE from 'three';
import { markFullRange } from './updateRange';
import { applyCloudShadow } from './sky';

/**
 * The instanced body batches: one `InstancedMesh` per part kind, and the bake
 * that writes every living (or freshly dead) body's boxes into them.
 *
 * This lives outside `Game` so the regression test (`tests/botParts.test.mjs`)
 * can build the real rig headlessly, count it, and walk the death path without a
 * canvas or a renderer — the failure this guards against is a body silently
 * missing from the batches, which otherwise only shows up when someone looks at
 * the scene.
 */

/** Slots for one part kind of the shared body batches. A voxel body spends 12
 *  instances on `body-<team>`, 8 on `head` and 4 on `arm-<team>`/`leg-<team>`;
 *  the voxel spade has five handle voxels per body. 768 covers 54 bodies (40
 *  living plus the whole corpse pool) even when all are on one team. */
export const MAX_BOT_PART_INSTANCES = 768;

/** Props (jeeps, emplacements, zone markers) share the same batches but are
 *  spawned far more often per kind: 30 jeeps (15 per team) put 28 hull voxels
 *  each in one batch (840), plus wrecks. 2048 covers 73 jeeps. */
export const MAX_PROP_PART_INSTANCES = 2048;

/** A batch cannot skip one instance, so a hidden part is written with this
 *  zero-scale matrix instead. */
export const HIDDEN_INSTANCE_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);

export interface PartSource {
  group: THREE.Group;
  entries: Array<{ object: THREE.Object3D; kind: string; fine?: boolean }>;
  /** Skip this whole source when its group is farther than this many metres
   *  from the view position. Bots use it so a 40-bot field does not bake 3,700
   *  tiny far boxes into the batches every frame. */
  maxDistance?: number;
}

export interface PartBatch {
  mesh: THREE.InstancedMesh;
  used: number;
  /** Per-instance tint, written from `userData.instanceColor`. Prop batches
   *  carry one so a destroyed jeep or a flashing bunker can still change its
   *  own paint while every part of its kind shares one material. */
  colors?: THREE.InstancedBufferAttribute;
  /** Per-instance emissive, written from `userData.instanceEmissive`. A hit
   *  flash has to glow, and a shared material has no per-instance emissive of
   *  its own, so the batch carries the light each instance emits. */
  emissive?: THREE.InstancedBufferAttribute;
}

/** A part that draws through a batch carries its paint here, not on the shared
 *  material (which every instance of the kind would inherit). */
export const INSTANCE_COLOR_KEY = 'instanceColor';

/** Light a single instance emits, as a hex colour, on top of the shared
 *  material's own emissive. Unset means none. */
export const INSTANCE_EMISSIVE_KEY = 'instanceEmissive';

/**
 * Add `instanceEmissive` to a material's shaders, so a batch can light one
 * instance without giving it a material: the geometry attribute is read in the
 * vertex shader and added to `totalEmissiveRadiance`, the same term the flash
 * used to set on a per-part `MeshStandardMaterial`. Costs one vec3 attribute and
 * a varying; no extra draw call, material or program per flashing prop.
 *
 * Only emissive-capable materials are patched: the team-zone markers are
 * `MeshBasicMaterial`, which has no emissive term and never flashes.
 */
export function attachInstanceEmissive(material: THREE.Material): void {
  const emissiveCapable = material instanceof THREE.MeshLambertMaterial
    || material instanceof THREE.MeshStandardMaterial
    || material instanceof THREE.MeshPhongMaterial;
  if (!emissiveCapable) return;
  // Chain onto whatever already patched the material (the shared cloud shadow),
  // so both shader edits and both cache keys survive.
  const baseCompile = material.onBeforeCompile;
  const baseKey = material.customProgramCacheKey;
  material.onBeforeCompile = (shader, renderer) => {
    baseCompile.call(material, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 instanceEmissive;\nvarying vec3 vInstanceEmissive;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vInstanceEmissive = instanceEmissive;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vInstanceEmissive;')
      .replace('vec3 totalEmissiveRadiance = emissive;', 'vec3 totalEmissiveRadiance = emissive + vInstanceEmissive;');
  };
  // The injection is identical for every patched material, so they can share a
  // program instead of compiling one per part kind.
  material.customProgramCacheKey = () => `${baseKey.call(material)}|voxel-instanced-emissive`;
}

/**
 * One instanced mesh per part kind, created on first use and shared by every
 * body and prop of that kind afterwards. The geometry and material factories run
 * once per kind, which is the whole point: a jeep's twenty boxes cost two
 * creators and one draw call for all jeeps in view, not forty of each.
 *
 * The game's `propPart` and the client render probe both build through this, so
 * a regression that gives a part its own material shows up in both places.
 */
export function createPartBatch(
  batches: Map<string, PartBatch>, kind: string,
  geometry: () => THREE.BufferGeometry, material: () => THREE.Material,
  capacity = MAX_PROP_PART_INSTANCES,
): PartBatch {
  const existing = batches.get(kind);
  if (existing) return existing;
  const materialInstance = material();
  // Bodies and props sit in the world too, so they take the same moving cloud
  // shadow as the terrain. The two patches compose, so one program still covers
  // every part of a kind.
  applyCloudShadow(materialInstance);
  attachInstanceEmissive(materialInstance);
  const geometryInstance = geometry();
  const emissive = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
  emissive.setUsage(THREE.DynamicDrawUsage);
  geometryInstance.setAttribute('instanceEmissive', emissive);
  const mesh = new THREE.InstancedMesh(geometryInstance, materialInstance, capacity);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.count = 0;
  const colors = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
  colors.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceColor = colors;
  const batch: PartBatch = { mesh, used: 0, colors, emissive };
  batches.set(kind, batch);
  return batch;
}

const COLOR_SCRATCH = new THREE.Color();
const COLOR_CACHE = new Map<number, [number, number, number]>();

/** Linear RGB for a hex tint, cached so the bake does not convert every frame. */
function colorComponents(hex: number): [number, number, number] {
  let cached = COLOR_CACHE.get(hex);
  if (!cached) {
    COLOR_SCRATCH.setHex(hex);
    cached = [COLOR_SCRATCH.r, COLOR_SCRATCH.g, COLOR_SCRATCH.b];
    if (COLOR_CACHE.size < 4096) COLOR_CACHE.set(hex, cached);
  }
  return cached;
}

/** Every part placeholder under `group`, in rig order. */
export function collectPartEntries(group: THREE.Group): Array<{ object: THREE.Object3D; kind: string; fine?: boolean }> {
  const entries: Array<{ object: THREE.Object3D; kind: string; fine?: boolean }> = [];
  group.traverse((object) => {
    const kind = object.userData.botPartKind;
    if (typeof kind === 'string') {
      entries.push({ object, kind, fine: object.userData.botPartFine === true });
    }
  });
  return entries;
}

/** Visible through its own parents, up to the body root it belongs to. */
export function partVisible(object: THREE.Object3D): boolean {
  if (!object.visible) return false;
  let node: THREE.Object3D | null = object.parent;
  while (node && !node.userData.botMeshRoot) {
    if (!node.visible) return false;
    node = node.parent;
  }
  return node !== null;
}

/**
 * Bake every body's parts into the shared instanced batches.
 *
 * Measured in game.ts at 30 bots (dev mode, 1680 body/weapon parts plus props):
 * the bake updates the same transforms the per-bot path runs inside the renderer
 * and writes each part's instance matrix, tint and glow. The tint/glow cache
 * keeps the per-frame colour conversion out of the hot loop.
 *
 * A body that is hidden (dead, before its corpse clone is built) contributes
 * nothing. A body that has left the scene loses its parent, which is checked
 * here rather than remembered at every removal site.
 */
export function bakePartSources(
  sources: PartSource[],
  batches: Map<string, PartBatch>,
  view?: { x: number; z: number; maxDistance?: number; detailDistance?: number },
): void {
  for (const batch of batches.values()) {
    batch.used = 0;
    // Drop any range left from a previous frame; markFullRange sets the one
    // range this batch needs at the end of the bake.
    batch.mesh.instanceMatrix.clearUpdateRanges();
  }
  for (let i = sources.length - 1; i >= 0; i--) {
    const source = sources[i];
    if (!source.group.parent) {
      sources.splice(i, 1);
      continue;
    }
    if (!source.group.visible) continue;
    // Distance culling: a source beyond the view cap (or its own cap) leaves
    // the bake whole; inside the detail radius, tiny weapon/tool voxels stay.
    let hideFine = false;
    if (view) {
      const p = source.group.position;
      const dx = p.x - view.x;
      const dz = p.z - view.z;
      const d2 = dx * dx + dz * dz;
      const cap = source.maxDistance !== undefined && view.maxDistance !== undefined
        ? Math.min(source.maxDistance, view.maxDistance)
        : source.maxDistance ?? view.maxDistance;
      if (cap !== undefined && d2 > cap * cap) continue;
      hideFine = view.detailDistance !== undefined && d2 > view.detailDistance * view.detailDistance;
    }
    source.group.updateMatrixWorld(true);
    for (const { object, kind, fine } of source.entries) {
      if (hideFine && fine) continue;
      const batch = batches.get(kind);
      // The mesh's own capacity is the limit. It used to be a parameter as well,
      // and the game passed the body default (96) while prop batches were built
      // for 256, so props were silently clamped well below their allocation.
      if (!batch || batch.used >= batch.mesh.instanceMatrix.count) continue;
      batch.mesh.setMatrixAt(batch.used, partVisible(object) ? object.matrixWorld : HIDDEN_INSTANCE_MATRIX);
      if (batch.colors) {
        const tint = object.userData[INSTANCE_COLOR_KEY];
        if (typeof tint === 'number') {
          const c = colorComponents(tint);
          batch.colors.setXYZ(batch.used, c[0], c[1], c[2]);
        } else {
          batch.colors.setXYZ(batch.used, 1, 1, 1);
        }
      }
      if (batch.emissive) {
        const glow = object.userData[INSTANCE_EMISSIVE_KEY];
        if (typeof glow === 'number') {
          const c = colorComponents(glow);
          batch.emissive.setXYZ(batch.used, c[0], c[1], c[2]);
        } else {
          batch.emissive.setXYZ(batch.used, 0, 0, 0);
        }
      }
      batch.used++;
    }
  }
  for (const batch of batches.values()) {
    batch.mesh.count = batch.used;
    if (batch.used === 0) continue;
    // Upload only the slots this frame wrote; the tail holds stale matrices.
    markFullRange(batch.mesh.instanceMatrix, batch.used * 16);
    if (batch.colors) markFullRange(batch.colors, batch.used * 3);
    if (batch.emissive) markFullRange(batch.emissive, batch.used * 3);
  }
}

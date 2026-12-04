import * as THREE from 'three';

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

export const MAX_BOT_PART_INSTANCES = 96;

/** Props (jeeps, emplacements, zone markers) share the same batches but are
 *  spawned far more often per kind: seven jeeps put 28 wheels in one batch. */
export const MAX_PROP_PART_INSTANCES = 256;

/** A batch cannot skip one instance, so a hidden part is written with this
 *  zero-scale matrix instead. */
export const HIDDEN_INSTANCE_MATRIX = new THREE.Matrix4().makeScale(0, 0, 0);

export interface PartSource {
  group: THREE.Group;
  entries: Array<{ object: THREE.Object3D; kind: string }>;
}

export interface PartBatch {
  mesh: THREE.InstancedMesh;
  used: number;
  /** Per-instance tint, written from `userData.instanceColor`. Prop batches
   *  carry one so a destroyed jeep or a flashing bunker can still change its
   *  own paint while every part of its kind shares one material. */
  colors?: THREE.InstancedBufferAttribute;
}

/** A part that draws through a batch carries its paint here, not on the shared
 *  material (which every instance of the kind would inherit). */
export const INSTANCE_COLOR_KEY = 'instanceColor';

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
  const mesh = new THREE.InstancedMesh(geometry(), material(), capacity);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  mesh.count = 0;
  const colors = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
  colors.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceColor = colors;
  const batch: PartBatch = { mesh, used: 0, colors };
  batches.set(kind, batch);
  return batch;
}

const COLOR_SCRATCH = new THREE.Color();

/** Every part placeholder under `group`, in rig order. */
export function collectPartEntries(group: THREE.Group): Array<{ object: THREE.Object3D; kind: string }> {
  const entries: Array<{ object: THREE.Object3D; kind: string }> = [];
  group.traverse((object) => {
    const kind = object.userData.botPartKind;
    if (typeof kind === 'string') entries.push({ object, kind });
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
 * Measured in game.ts at 30 bots (dev mode, 527 parts): this bake costs 0.755 ms
 * a frame, of which 0.675 ms is `updateMatrixWorld` — the same transform pass the
 * per-bot path runs inside the renderer — and 0.08 ms the instance writes.
 * Against it, instancing draws that scene in 99 calls / 3.28 ms instead of 323
 * calls / 7.17 ms, so the bake does not eat the gain.
 *
 * A body that is hidden (dead, before its corpse clone is built) contributes
 * nothing. A body that has left the scene loses its parent, which is checked
 * here rather than remembered at every removal site.
 */
export function bakePartSources(
  sources: PartSource[],
  batches: Map<string, PartBatch>,
  capacity = MAX_BOT_PART_INSTANCES,
): void {
  for (const batch of batches.values()) {
    batch.used = 0;
    batch.mesh.instanceMatrix.clearUpdateRanges();
  }
  for (let i = sources.length - 1; i >= 0; i--) {
    const source = sources[i];
    if (!source.group.parent) {
      sources.splice(i, 1);
      continue;
    }
    if (!source.group.visible) continue;
    source.group.updateMatrixWorld(true);
    for (const { object, kind } of source.entries) {
      const batch = batches.get(kind);
      // The mesh's own capacity is the hard limit: a batch created for bodies
      // must never be written past the instances it allocated.
      if (!batch || batch.used >= Math.min(capacity, batch.mesh.instanceMatrix.count)) continue;
      batch.mesh.setMatrixAt(batch.used, partVisible(object) ? object.matrixWorld : HIDDEN_INSTANCE_MATRIX);
      if (batch.colors) {
        const tint = object.userData[INSTANCE_COLOR_KEY];
        COLOR_SCRATCH.setHex(typeof tint === 'number' ? tint : 0xffffff);
        batch.colors.setXYZ(batch.used, COLOR_SCRATCH.r, COLOR_SCRATCH.g, COLOR_SCRATCH.b);
      }
      batch.used++;
    }
  }
  for (const batch of batches.values()) {
    batch.mesh.count = batch.used;
    // Upload only the slots this frame wrote; the tail holds stale matrices.
    batch.mesh.instanceMatrix.addUpdateRange(0, batch.used * 16);
    batch.mesh.instanceMatrix.needsUpdate = true;
    if (batch.colors) {
      batch.colors.addUpdateRange(0, batch.used * 3);
      batch.colors.needsUpdate = true;
    }
  }
}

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
}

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
      if (!batch || batch.used >= capacity) continue;
      batch.mesh.setMatrixAt(batch.used++, partVisible(object) ? object.matrixWorld : HIDDEN_INSTANCE_MATRIX);
    }
  }
  for (const batch of batches.values()) {
    batch.mesh.count = batch.used;
    // Upload only the slots this frame wrote; the tail holds stale matrices.
    batch.mesh.instanceMatrix.addUpdateRange(0, batch.used * 16);
    batch.mesh.instanceMatrix.needsUpdate = true;
  }
}

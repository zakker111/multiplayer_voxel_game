import * as THREE from 'three';
import { markFullRange } from './updateRange';
import { applyCloudShadow } from './sky';

/**
 * The merged body batches: one `Mesh` with pre-sized vertex buffers per part
 * kind, and the bake that writes every living (or freshly dead) body's parts
 * into them.
 *
 * On weak integrated GPUs instanced draws cost several times an ordinary draw
 * with the same triangles (an instanced terrain quad measured 5-6x slower than
 * a merged quad). The batches were `InstancedMesh`es; now each kind owns one
 * ordinary merged `Mesh`: positions and normals are transformed per part into
 * world space by the CPU bake, the shared colour and emissive buffers are only
 * rewritten when a part's tint or flash changes, and the indexed geometry
 * draws just the used part range.
 *
 * This lives outside `Game` so the regression test (`tests/botParts.test.mjs`)
 * can build the real rig headlessly, count it, and walk the death path without a
 * canvas or a renderer — the failure this guards against is a body silently
 * missing from the batches, which otherwise only shows up when someone looks at
 * the scene.
 */

/** Parts for one part kind of the shared body batches. A voxel body spends 12
 *  parts on `body-<team>`, 8 on `head` and 4 on `arm-<team>`/`leg-<team>`; the
 *  voxel spade has nine handle voxels per body. 768 covers 54 bodies (40 living
 *  plus the whole corpse pool) even when all are on one team. */
export const MAX_BOT_PART_INSTANCES = 768;

/** Props (jeeps, emplacements, zone markers) share the same batches but are
 *  spawned far more often per kind: 30 jeeps (15 per team) put 28 hull voxels
 *  each in one batch (840), plus wrecks. 2048 covers 73 jeeps. */
export const MAX_PROP_PART_INSTANCES = 2048;

export interface PartSource {
  group: THREE.Group;
  entries: Array<{ object: THREE.Object3D; kind: string; fine?: boolean }>;
  /** Skip this whole source when its group is farther than this many metres
   *  from the view position. Bots use it so a 40-bot field does not bake 3,700
   *  tiny far boxes into the batches every frame. */
  maxDistance?: number;
}

export interface PartBatch {
  mesh: THREE.Mesh;
  /** Parts written by the last bake; the drawn index range covers exactly these. */
  used: number;
  /** Maximum parts this batch's buffers can hold. */
  capacity: number;
  /** Vertices and indices in one part's template geometry. */
  vertexCount: number;
  indexCount: number;
  /** Dynamic merged vertex arrays, sized `capacity * vertexCount` vertices. */
  positions: Float32Array;
  normals: Float32Array;
  colors: Float32Array;
  emissive: Float32Array;
  /** Scratch copies of one part's template geometry. */
  basePositions: Float32Array;
  baseNormals: Float32Array;
  /** Last tint/emissive written to each part slot, so unchanged buffers skip uploads. */
  slotColors: Float32Array;
  slotEmissive: Float32Array;
  /** Last world rotation (upper 3x3) written to each part slot, so a part that
   *  only translates (or keeps its pose) skips the normal pass and its upload. */
  slotRot: Float64Array;
  /** Object that wrote each slot last bake and the translation it wrote, so a
   *  part that only moves shifts its stored vertices by the delta instead of
   *  running the full matrix over every vertex again. */
  slotObject: Int32Array;
  slotTrans: Float64Array;
  colorDirty: boolean;
  emissiveDirty: boolean;
  normalsDirty: boolean;
  positionAttribute: THREE.BufferAttribute;
  normalAttribute: THREE.BufferAttribute;
  colorAttribute: THREE.BufferAttribute;
  emissiveAttribute: THREE.BufferAttribute;
}

/** A part that draws through a batch carries its paint here, not on the shared
 *  material (which every part of the kind would inherit). */
export const INSTANCE_COLOR_KEY = 'instanceColor';

/** Light a single part emits, as a hex colour, on top of the shared material's
 *  own emissive. Unset means none. */
export const INSTANCE_EMISSIVE_KEY = 'instanceEmissive';

/**
 * Add per-part emissive to a material's shaders, so a batch can light one part
 * without giving it a material: the geometry attribute is read in the vertex
 * shader and added to `totalEmissiveRadiance`, the same term the flash used to
 * set on a per-part `MeshStandardMaterial`. The attribute is now an ordinary
 * per-vertex buffer (one value per vertex of the part), not an instanced one;
 * the shader attribute name stays `instanceEmissive` so the patch and its
 * program cache key stay compatible.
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
 * One merged mesh per part kind, created on first use and shared by every body
 * and prop of that kind afterwards. The geometry and material factories run
 * once per kind; the single index buffer repeats the template indices for every
 * slot up front, so the bake only moves vertices and the draw range picks the
 * used prefix.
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
  // Per-part paint arrives as a merged vertex colour; the material's own colour
  // still multiplies it, exactly as the old instance colour did.
  (materialInstance as THREE.Material & { vertexColors: boolean }).vertexColors = true;
  const source = geometry();
  const sourcePositions = source.getAttribute('position');
  if (!sourcePositions) throw new Error(`part batch "${kind}" needs a position attribute`);
  if (!source.getAttribute('normal')) source.computeVertexNormals();
  const sourceNormals = source.getAttribute('normal');
  const vertexCount = sourcePositions.count;
  const basePositions = new Float32Array(vertexCount * 3);
  const baseNormals = new Float32Array(vertexCount * 3);
  for (let i = 0; i < vertexCount; i++) {
    basePositions[i * 3] = sourcePositions.getX(i);
    basePositions[i * 3 + 1] = sourcePositions.getY(i);
    basePositions[i * 3 + 2] = sourcePositions.getZ(i);
    baseNormals[i * 3] = sourceNormals.getX(i);
    baseNormals[i * 3 + 1] = sourceNormals.getY(i);
    baseNormals[i * 3 + 2] = sourceNormals.getZ(i);
  }
  const sourceIndex = source.getIndex();
  const indexCount = sourceIndex ? sourceIndex.count : vertexCount;
  const totalVertices = capacity * vertexCount;
  const positions = new Float32Array(totalVertices * 3);
  const normals = new Float32Array(totalVertices * 3);
  const colors = new Float32Array(totalVertices * 3);
  colors.fill(1);
  const emissive = new Float32Array(totalVertices * 3);
  const indices = new Uint32Array(capacity * indexCount);
  for (let part = 0; part < capacity; part++) {
    const vertexOffset = part * vertexCount;
    const indexOffset = part * indexCount;
    for (let i = 0; i < indexCount; i++) {
      indices[indexOffset + i] = vertexOffset + (sourceIndex ? sourceIndex.getX(i) : i);
    }
  }
  source.dispose();
  const merged = new THREE.BufferGeometry();
  const positionAttribute = new THREE.BufferAttribute(positions, 3);
  positionAttribute.setUsage(THREE.DynamicDrawUsage);
  const normalAttribute = new THREE.BufferAttribute(normals, 3);
  normalAttribute.setUsage(THREE.DynamicDrawUsage);
  const colorAttribute = new THREE.BufferAttribute(colors, 3);
  colorAttribute.setUsage(THREE.DynamicDrawUsage);
  const emissiveAttribute = new THREE.BufferAttribute(emissive, 3);
  emissiveAttribute.setUsage(THREE.DynamicDrawUsage);
  merged.setAttribute('position', positionAttribute);
  merged.setAttribute('normal', normalAttribute);
  merged.setAttribute('color', colorAttribute);
  merged.setAttribute('instanceEmissive', emissiveAttribute);
  merged.setIndex(new THREE.BufferAttribute(indices, 1));
  merged.setDrawRange(0, 0);
  const mesh = new THREE.Mesh(merged, materialInstance);
  mesh.frustumCulled = false;
  mesh.visible = false;
  const slotColors = new Float32Array(capacity * 3);
  slotColors.fill(1);
  const slotEmissive = new Float32Array(capacity * 3);
  const slotRot = new Float64Array(capacity * 9);
  const slotObject = new Int32Array(capacity);
  slotObject.fill(-1);
  const slotTrans = new Float64Array(capacity * 3);
  const batch: PartBatch = {
    mesh, used: 0, capacity, vertexCount, indexCount,
    positions, normals, colors, emissive,
    basePositions, baseNormals, slotColors, slotEmissive, slotRot, slotObject, slotTrans,
    colorDirty: false, emissiveDirty: false, normalsDirty: false,
    positionAttribute, normalAttribute, colorAttribute, emissiveAttribute,
  };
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

/** Visible through its own parents, up to the body root it belongs to. Props
 *  without a `botMeshRoot` marker are visible when their own ancestor chain is. */
export function partVisible(object: THREE.Object3D): boolean {
  if (!object.visible) return false;
  let node: THREE.Object3D | null = object.parent;
  while (node) {
    if (!node.visible) return false;
    if (node.userData.botMeshRoot) return true;
    node = node.parent;
  }
  return true;
}

const WHITE: [number, number, number] = [1, 1, 1];
const NO_GLOW: [number, number, number] = [0, 0, 0];

/** Transform one visible part into its batch slot: world-space vertices and
 *  normals, plus its paint and glow only when they changed since last bake. */
function writeBatchPart(
  batch: PartBatch,
  slot: number,
  world: THREE.Matrix4,
  userData: Record<string, unknown>,
  objectId: number,
): void {
  const { positions, normals, basePositions, baseNormals, vertexCount, slotRot, slotObject, slotTrans } = batch;
  const out = slot * vertexCount * 3;
  const e = world.elements;
  const e0 = e[0], e1 = e[1], e2 = e[2];
  const e4 = e[4], e5 = e[5], e6 = e[6];
  const e8 = e[8], e9 = e[9], e10 = e[10];
  const tx = e[12], ty = e[13], tz = e[14];
  const rot = slot * 9;
  const sameRot = slotRot[rot] === e0 && slotRot[rot + 1] === e1 && slotRot[rot + 2] === e2
    && slotRot[rot + 3] === e4 && slotRot[rot + 4] === e5 && slotRot[rot + 5] === e6
    && slotRot[rot + 6] === e8 && slotRot[rot + 7] === e9 && slotRot[rot + 8] === e10;
  const trans = slot * 3;
  const sameSlot = sameRot && slotObject[slot] === objectId;
  if (sameSlot) {
    // Same part and rotation: only the translation can differ, so shift the
    // vertices already in the slot by the delta instead of rotating them again.
    const dx = tx - slotTrans[trans];
    const dy = ty - slotTrans[trans + 1];
    const dz = tz - slotTrans[trans + 2];
    if (dx !== 0 || dy !== 0 || dz !== 0) {
      for (let i = 0, o = out; i < vertexCount * 3; i += 3, o += 3) {
        positions[o] += dx;
        positions[o + 1] += dy;
        positions[o + 2] += dz;
      }
    }
  } else {
    if (!sameRot) {
      slotRot[rot] = e0; slotRot[rot + 1] = e1; slotRot[rot + 2] = e2;
      slotRot[rot + 3] = e4; slotRot[rot + 4] = e5; slotRot[rot + 5] = e6;
      slotRot[rot + 6] = e8; slotRot[rot + 7] = e9; slotRot[rot + 8] = e10;
      batch.normalsDirty = true;
      for (let i = 0, o = out; i < vertexCount * 3; i += 3, o += 3) {
        const nx = baseNormals[i], ny = baseNormals[i + 1], nz = baseNormals[i + 2];
        const wx = e0 * nx + e4 * ny + e8 * nz;
        const wy = e1 * nx + e5 * ny + e9 * nz;
        const wz = e2 * nx + e6 * ny + e10 * nz;
        const len = Math.sqrt(wx * wx + wy * wy + wz * wz);
        const inv = len > 0 ? 1 / len : 0;
        normals[o] = wx * inv;
        normals[o + 1] = wy * inv;
        normals[o + 2] = wz * inv;
      }
    }
    for (let i = 0, o = out; i < vertexCount * 3; i += 3, o += 3) {
      const x = basePositions[i], y = basePositions[i + 1], z = basePositions[i + 2];
      positions[o] = e0 * x + e4 * y + e8 * z + tx;
      positions[o + 1] = e1 * x + e5 * y + e9 * z + ty;
      positions[o + 2] = e2 * x + e6 * y + e10 * z + tz;
    }
  }
  slotObject[slot] = objectId;
  slotTrans[trans] = tx;
  slotTrans[trans + 1] = ty;
  slotTrans[trans + 2] = tz;

  const slotOffset = slot * 3;
  const tint = userData[INSTANCE_COLOR_KEY];
  const color = typeof tint === 'number' ? colorComponents(tint) : WHITE;
  if (batch.slotColors[slotOffset] !== color[0]
    || batch.slotColors[slotOffset + 1] !== color[1]
    || batch.slotColors[slotOffset + 2] !== color[2]) {
    batch.slotColors[slotOffset] = color[0];
    batch.slotColors[slotOffset + 1] = color[1];
    batch.slotColors[slotOffset + 2] = color[2];
    const colors = batch.colors;
    const [r, g, b] = color;
    for (let i = 0, o = out; i < vertexCount; i++, o += 3) {
      colors[o] = r;
      colors[o + 1] = g;
      colors[o + 2] = b;
    }
    batch.colorDirty = true;
  }

  const glow = userData[INSTANCE_EMISSIVE_KEY];
  const emissive = typeof glow === 'number' ? colorComponents(glow) : NO_GLOW;
  if (batch.slotEmissive[slotOffset] !== emissive[0]
    || batch.slotEmissive[slotOffset + 1] !== emissive[1]
    || batch.slotEmissive[slotOffset + 2] !== emissive[2]) {
    batch.slotEmissive[slotOffset] = emissive[0];
    batch.slotEmissive[slotOffset + 1] = emissive[1];
    batch.slotEmissive[slotOffset + 2] = emissive[2];
    const glowArray = batch.emissive;
    const [r, g, b] = emissive;
    for (let i = 0, o = out; i < vertexCount; i++, o += 3) {
      glowArray[o] = r;
      glowArray[o + 1] = g;
      glowArray[o + 2] = b;
    }
    batch.emissiveDirty = true;
  }
}

/**
 * Bake every body's parts into the shared merged batches.
 *
 * Measured in game.ts at 30 bots (dev mode, 1680 body/weapon parts plus props):
 * the bake updates the same transforms the per-bot path runs inside the renderer
 * and writes each visible part's vertices straight into its batch buffers.
 * Hidden parts are skipped entirely (no vertices, no slot). The tint/glow cache
 * keeps the per-frame colour conversion out of the hot loop, and unchanged
 * colour/emissive buffers are not rewritten.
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
    batch.colorDirty = false;
    batch.emissiveDirty = false;
    batch.normalsDirty = false;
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
      // The batch's own capacity is the limit.
      if (!batch || batch.used >= batch.capacity) continue;
      // Merged geometry can skip a hidden part outright, unlike an instanced
      // batch that had to keep a zero-scale slot for it.
      if (!partVisible(object)) continue;
      writeBatchPart(batch, batch.used++, object.matrixWorld, object.userData, object.id);
    }
  }
  for (const batch of batches.values()) {
    const used = batch.used;
    batch.mesh.geometry.setDrawRange(0, used * batch.indexCount);
    batch.mesh.visible = used > 0;
    if (used === 0) continue;
    const range = used * batch.vertexCount * 3;
    markFullRange(batch.positionAttribute, range);
    if (batch.normalsDirty) markFullRange(batch.normalAttribute, range);
    if (batch.colorDirty) markFullRange(batch.colorAttribute, range);
    if (batch.emissiveDirty) markFullRange(batch.emissiveAttribute, range);
  }
}

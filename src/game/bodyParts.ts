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

export interface PartEntry {
  object: THREE.Object3D;
  kind: string;
  fine?: boolean;
}

export interface PartSource {
  group: THREE.Group;
  entries: PartEntry[];
  /** Skip this whole source when its group is farther than this many metres
   *  from the view position. Bots use it so a 40-bot field does not bake 3,700
   *  tiny far boxes into the batches every frame. */
  maxDistance?: number;
  /** Transform cache, built on the source's first bake. */
  cache?: PartSourceCache;
}

/** One node of a body's transform tree: a leaf part or a joint holder above
 *  one. The nodes of a source sit in parent-before-child order, so one pass
 *  updates the tree without three's traverse and without a call per node. */
export interface PartSourceNode {
  object: THREE.Object3D;
  /** Index of the parent node, or -1 for the source group (node 0). */
  parent: number;
  /** The part this node draws, or null for a joint holder. */
  entry: PartEntry | null;
  /** Resolved batch, so the bake never hashes a kind string per part. */
  batch?: PartBatch;
  /** Hidden by its own flag or by an ancestor, as of the last bake. */
  visible: boolean;
  /** The stored world is the last bake's world plus this frame's root shift
   *  only, so its children shift by the same amount instead of multiplying. */
  fast: boolean;
  /** Not baked for at least one frame, so its stored world is out of date. */
  stale: boolean;
  /** The rig says this node's local transform never changes after the build
   *  (`userData.botPartStatic`), so the bake skips the per-frame compare. Only
   *  the animated joints are left out. */
  still: boolean;
  /** No node hangs under this one, so a fine part can leave the bake alone. */
  leaf: boolean;
}

/** Transform numbers per node, stored flat so a body needs one array and not
 *  one allocation per node: local matrix, last position, quaternion and scale
 *  (the change test), then the world matrix the last visible bake wrote. */
export const NODE_STRIDE = 42;
const LOCAL = 0;
const LAST_P = 16;
const LAST_Q = 19;
const LAST_S = 23;
const WORLD = 26;

/** A source's flat transform tree and the radius its parts occupy. */
export interface PartSourceCache {
  nodes: PartSourceNode[];
  /** `NODE_STRIDE` numbers per node; see `LOCAL` and `WORLD`. */
  data: Float64Array;
  /** Node indices of the parts, in the source's entry order. */
  parts: number[];
  /** Radius around the group origin that holds every part. */
  radius: number;
  /** The stored worlds are current, so a body root that only moved lets its
   *  parts shift by the same delta instead of multiplying matrices. Cleared
   *  whenever a bake skips the body. */
  fast: boolean;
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
  /** Tint and glow hex each slot last converted, so a part whose paint did not
   *  change skips the colour lookup (and the vertex pass) every frame. */
  slotTint: Float64Array;
  slotGlow: Float64Array;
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
  const slotTint = new Float64Array(capacity);
  slotTint.fill(Number.NaN);
  const slotGlow = new Float64Array(capacity);
  slotGlow.fill(Number.NaN);
  const slotRot = new Float64Array(capacity * 9);
  const slotObject = new Int32Array(capacity);
  slotObject.fill(-1);
  const slotTrans = new Float64Array(capacity * 3);
  const batch: PartBatch = {
    mesh, used: 0, capacity, vertexCount, indexCount,
    positions, normals, colors, emissive,
    basePositions, baseNormals, slotColors, slotEmissive, slotTint, slotGlow,
    slotRot, slotObject, slotTrans,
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
export function collectPartEntries(group: THREE.Group): PartEntry[] {
  const entries: PartEntry[] = [];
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
  world: ArrayLike<number>,
  worldBase: number,
  userData: Record<string, unknown>,
  objectId: number,
): void {
  const { positions, normals, basePositions, baseNormals, vertexCount, slotRot, slotObject, slotTrans } = batch;
  const out = slot * vertexCount * 3;
  const e0 = world[worldBase], e1 = world[worldBase + 1], e2 = world[worldBase + 2];
  const e4 = world[worldBase + 4], e5 = world[worldBase + 5], e6 = world[worldBase + 6];
  const e8 = world[worldBase + 8], e9 = world[worldBase + 9], e10 = world[worldBase + 10];
  const tx = world[worldBase + 12], ty = world[worldBase + 13], tz = world[worldBase + 14];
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
  const tintValue = typeof tint === 'number' ? tint : -1;
  if (batch.slotTint[slot] !== tintValue) {
    batch.slotTint[slot] = tintValue;
    const color = tintValue >= 0 ? colorComponents(tintValue) : WHITE;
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
  const glowValue = typeof glow === 'number' ? glow : -1;
  if (batch.slotGlow[slot] !== glowValue) {
    batch.slotGlow[slot] = glowValue;
    const emissive = glowValue >= 0 ? colorComponents(glowValue) : NO_GLOW;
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
 * The bake used to call `group.updateMatrixWorld(true)` for every body, which
 * recomposes every node of the rig (93 parts plus their joint holders) even when
 * nothing moved. Now each source keeps a flat transform cache: a node's local
 * matrix is rebuilt only when its position, quaternion or scale changed, its
 * world matrix is one parent multiply, and a hidden joint skips its whole
 * subtree (the spade and build block cost nothing while they are stowed).
 *
 * A body that is hidden (dead, before its corpse clone is built) contributes
 * nothing. A body that has left the scene loses its parent, which is checked
 * here rather than remembered at every removal site. A part moved to another
 * body changes its parent, and the affected cache is then rebuilt.
 *
 * With `view.frustum` set, a body whose part sphere is wholly outside the camera
 * volume is skipped before any of that work. Those parts would be clipped on the
 * GPU anyway, so the frame looks the same.
 */
export function bakePartSources(
  sources: PartSource[],
  batches: Map<string, PartBatch>,
  view?: {
    x: number;
    z: number;
    maxDistance?: number;
    detailDistance?: number;
    /** Whole bodies outside this volume cost nothing to bake. */
    frustum?: THREE.Frustum;
  },
): void {
  for (const batch of batches.values()) {
    batch.used = 0;
    batch.colorDirty = false;
    batch.emissiveDirty = false;
    batch.normalsDirty = false;
  }
  const frustum = view?.frustum;
  for (let i = sources.length - 1; i >= 0; i--) {
    const source = sources[i];
    if (!source.group.parent) {
      sources.splice(i, 1);
      continue;
    }
    if (!source.group.visible) {
      if (source.cache) source.cache.fast = false;
      continue;
    }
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
      if (cap !== undefined && d2 > cap * cap) {
        if (source.cache) source.cache.fast = false;
        continue;
      }
      hideFine = view.detailDistance !== undefined && d2 > view.detailDistance * view.detailDistance;
    }
    if (frustum) {
      // The sphere is built around the group origin and covers every part, so a
      // body that fails this test has no vertex inside the view volume.
      const p = source.group.position;
      SPHERE_SCRATCH.center.set(p.x, p.y, p.z);
      SPHERE_SCRATCH.radius = (source.cache ?? (source.cache = buildPartSourceCache(source))).radius;
      if (!frustum.intersectsSphere(SPHERE_SCRATCH)) {
        source.cache.fast = false;
        continue;
      }
    }
    let cache = source.cache;
    if (!cache) cache = source.cache = buildPartSourceCache(source);
    else if (!cacheCurrent(cache)) cache = source.cache = buildPartSourceCache(source);
    bakeSource(cache, source.group, hideFine, batches);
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

const IDENTITY_WORLD = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
/** World matrix of the source group's parent, copied out once per bake. */
const PARENT_WORLD = new Float64Array(16);
const SPHERE_SCRATCH = new THREE.Sphere();

/** Compose one node's local matrix and remember the transform it came from. */
function writeLocal(data: Float64Array, slot: number, object: THREE.Object3D): void {
  const base = slot * NODE_STRIDE;
  const p = object.position;
  const q = object.quaternion;
  const s = object.scale;
  const x = q.x, y = q.y, z = q.z, w = q.w;
  const x2 = x + x, y2 = y + y, z2 = z + z;
  const xx = x * x2, xy = x * y2, xz = x * z2;
  const yy = y * y2, yz = y * z2, zz = z * z2;
  const wx = w * x2, wy = w * y2, wz = w * z2;
  const sx = s.x, sy = s.y, sz = s.z;
  data[base + LOCAL] = (1 - (yy + zz)) * sx;
  data[base + LOCAL + 1] = (xy + wz) * sx;
  data[base + LOCAL + 2] = (xz - wy) * sx;
  data[base + LOCAL + 4] = (xy - wz) * sy;
  data[base + LOCAL + 5] = (1 - (xx + zz)) * sy;
  data[base + LOCAL + 6] = (yz + wx) * sy;
  data[base + LOCAL + 8] = (xz + wy) * sz;
  data[base + LOCAL + 9] = (yz - wx) * sz;
  data[base + LOCAL + 10] = (1 - (xx + yy)) * sz;
  data[base + LOCAL + 12] = p.x;
  data[base + LOCAL + 13] = p.y;
  data[base + LOCAL + 14] = p.z;
  data[base + LAST_P] = p.x;
  data[base + LAST_P + 1] = p.y;
  data[base + LAST_P + 2] = p.z;
  data[base + LAST_Q] = x;
  data[base + LAST_Q + 1] = y;
  data[base + LAST_Q + 2] = z;
  data[base + LAST_Q + 3] = w;
  data[base + LAST_S] = sx;
  data[base + LAST_S + 1] = sy;
  data[base + LAST_S + 2] = sz;
}

/** True while the node's position, quaternion and scale match its cached matrix. */
function localUnchanged(data: Float64Array, slot: number, object: THREE.Object3D): boolean {
  const base = slot * NODE_STRIDE;
  const p = object.position;
  if (p.x !== data[base + LAST_P] || p.y !== data[base + LAST_P + 1] || p.z !== data[base + LAST_P + 2]) return false;
  const q = object.quaternion;
  if (q.x !== data[base + LAST_Q] || q.y !== data[base + LAST_Q + 1]
    || q.z !== data[base + LAST_Q + 2] || q.w !== data[base + LAST_Q + 3]) return false;
  const s = object.scale;
  return s.x === data[base + LAST_S] && s.y === data[base + LAST_S + 1] && s.z === data[base + LAST_S + 2];
}

/** out = a * b for two affine matrices stored in a flat world array. */
function multiplyMatrices(
  out: Float64Array, outBase: number,
  a: Float64Array, aBase: number,
  b: Float64Array, bBase: number,
): void {
  const a0 = a[aBase], a1 = a[aBase + 1], a2 = a[aBase + 2];
  const a4 = a[aBase + 4], a5 = a[aBase + 5], a6 = a[aBase + 6];
  const a8 = a[aBase + 8], a9 = a[aBase + 9], a10 = a[aBase + 10];
  const a12 = a[aBase + 12], a13 = a[aBase + 13], a14 = a[aBase + 14];
  const b0 = b[bBase], b1 = b[bBase + 1], b2 = b[bBase + 2];
  const b4 = b[bBase + 4], b5 = b[bBase + 5], b6 = b[bBase + 6];
  const b8 = b[bBase + 8], b9 = b[bBase + 9], b10 = b[bBase + 10];
  const b12 = b[bBase + 12], b13 = b[bBase + 13], b14 = b[bBase + 14];
  out[outBase] = a0 * b0 + a4 * b1 + a8 * b2;
  out[outBase + 1] = a1 * b0 + a5 * b1 + a9 * b2;
  out[outBase + 2] = a2 * b0 + a6 * b1 + a10 * b2;
  out[outBase + 4] = a0 * b4 + a4 * b5 + a8 * b6;
  out[outBase + 5] = a1 * b4 + a5 * b5 + a9 * b6;
  out[outBase + 6] = a2 * b4 + a6 * b5 + a10 * b6;
  out[outBase + 8] = a0 * b8 + a4 * b9 + a8 * b10;
  out[outBase + 9] = a1 * b8 + a5 * b9 + a9 * b10;
  out[outBase + 10] = a2 * b8 + a6 * b9 + a10 * b10;
  out[outBase + 12] = a0 * b12 + a4 * b13 + a8 * b14 + a12;
  out[outBase + 13] = a1 * b12 + a5 * b13 + a9 * b14 + a13;
  out[outBase + 14] = a2 * b12 + a6 * b13 + a10 * b14 + a14;
}

/** True while every cached node still hangs under the node it was built from. */
function cacheCurrent(cache: PartSourceCache): boolean {
  const nodes = cache.nodes;
  for (let slot = 1; slot < nodes.length; slot++) {
    const node = nodes[slot];
    if (node.object.parent !== nodes[node.parent].object) return false;
  }
  return true;
}

/**
 * Flatten a source's rig into parent-before-child nodes, one array of transform
 * numbers and the radius of the parts around the group origin. Built once per
 * body (and again only if a part is moved to another parent).
 */
export function buildPartSourceCache(source: PartSource): PartSourceCache {
  const group = source.group;
  const wanted = new Set<THREE.Object3D>();
  const entryOf = new Map<THREE.Object3D, PartEntry>();
  for (const entry of source.entries) {
    entryOf.set(entry.object, entry);
    let node: THREE.Object3D | null = entry.object;
    while (node && node !== group) {
      wanted.add(node);
      node = node.parent;
    }
  }
  const nodes: PartSourceNode[] = [{
    object: group, parent: -1, entry: null, visible: true, fast: false, stale: true,
    still: false, leaf: false,
  }];
  const index = new Map<THREE.Object3D, number>([[group, 0]]);
  // Breadth-first over the needed children keeps every parent before its child.
  for (let cursor = 0; cursor < nodes.length; cursor++) {
    const parentIndex = cursor;
    for (const child of nodes[cursor].object.children) {
      if (!wanted.has(child) || index.has(child)) continue;
      index.set(child, nodes.length);
      nodes[parentIndex].leaf = false;
      nodes.push({
        object: child, parent: parentIndex, entry: entryOf.get(child) ?? null,
        visible: true, fast: false, stale: true, leaf: true,
        still: child.userData.botPartStatic === true,
      });
    }
  }
  const data = new Float64Array(nodes.length * NODE_STRIDE);
  for (let slot = 0; slot < nodes.length; slot++) {
    const node = nodes[slot];
    writeLocal(data, slot, node.object);
    data[slot * NODE_STRIDE + LOCAL + 15] = 1;
    data[slot * NODE_STRIDE + WORLD + 15] = 1;
    data[slot * NODE_STRIDE + WORLD] = 1;
    data[slot * NODE_STRIDE + WORLD + 5] = 1;
    data[slot * NODE_STRIDE + WORLD + 10] = 1;
  }
  const parts: number[] = [];
  for (const entry of source.entries) {
    const slot = index.get(entry.object);
    if (slot !== undefined) parts.push(slot);
  }
  // Radius of every part around the group origin, from the parts' own local
  // chain, so the frustum test in the bake can skip a whole invisible body.
  const worlds = new Float64Array(nodes.length * 16);
  let radius = 0;
  for (let slot = 0; slot < nodes.length; slot++) {
    const node = nodes[slot];
    const outBase = slot * 16;
    if (node.parent < 0) {
      worlds.set(IDENTITY_WORLD, outBase);
    } else {
      const parentBase = node.parent * 16;
      const a = worlds, b = data;
      multiplyMatrices(a, outBase, a, parentBase, b, slot * NODE_STRIDE + LOCAL);
    }
    if (!node.entry) continue;
    const mesh = node.object as THREE.Mesh;
    let partRadius = 0;
    const geometry = mesh.geometry;
    if (geometry) {
      if (!geometry.boundingSphere) geometry.computeBoundingSphere();
      const scale = Math.max(
        Math.abs(node.object.scale.x), Math.abs(node.object.scale.y), Math.abs(node.object.scale.z),
      );
      partRadius = (geometry.boundingSphere?.radius ?? 0) * scale;
    }
    const distance = Math.hypot(worlds[outBase + 12], worlds[outBase + 13], worlds[outBase + 14]);
    radius = Math.max(radius, distance + partRadius);
  }
  return { nodes, data, parts, radius: radius + 1, fast: false };
}

/** Stored world of the source group, rebuilt every bake. */
const ROOT_WORLD = new Float64Array(16);

/** True while the stored world linear basis (rotation and scale) matches `ROOT_WORLD`. */
function sameRootBasis(data: Float64Array, worldBase: number): boolean {
  return data[worldBase] === ROOT_WORLD[0] && data[worldBase + 1] === ROOT_WORLD[1]
    && data[worldBase + 2] === ROOT_WORLD[2] && data[worldBase + 4] === ROOT_WORLD[4]
    && data[worldBase + 5] === ROOT_WORLD[5] && data[worldBase + 6] === ROOT_WORLD[6]
    && data[worldBase + 8] === ROOT_WORLD[8] && data[worldBase + 9] === ROOT_WORLD[9]
    && data[worldBase + 10] === ROOT_WORLD[10];
}

/**
 * Update one body's cached tree and write its visible parts to the batches.
 *
 * The body root is rebuilt every frame (one multiply), the cheaper part of the
 * work. A body that only moved, with no joint or part moved and no turn, then
 * shifts every stored world by the same delta instead of multiplying each node
 * by its parent; a swinging arm, a turned body or a part that was hidden
 * rebuilds just its own subtree, and every other node is still a shift.
 */
function bakeSource(
  cache: PartSourceCache,
  group: THREE.Group,
  hideFine: boolean,
  batches: Map<string, PartBatch>,
): void {
  const nodes = cache.nodes;
  const data = cache.data;
  const parent = group.parent;
  if (parent) {
    const elements = parent.matrixWorld.elements;
    for (let i = 0; i < 16; i++) PARENT_WORLD[i] = elements[i];
  } else {
    PARENT_WORLD.set(IDENTITY_WORLD);
  }
  if (!localUnchanged(data, 0, group)) writeLocal(data, 0, group);
  multiplyMatrices(ROOT_WORLD, 0, PARENT_WORLD, 0, data, LOCAL);
  const changedBasis = !sameRootBasis(data, WORLD);
  const dx = ROOT_WORLD[12] - data[WORLD + 12];
  const dy = ROOT_WORLD[13] - data[WORLD + 13];
  const dz = ROOT_WORLD[14] - data[WORLD + 14];
  data.set(ROOT_WORLD, WORLD);
  const root = nodes[0];
  root.visible = true;
  root.stale = false;
  root.fast = cache.fast && !changedBasis;

  for (let slot = 1; slot < nodes.length; slot++) {
    const node = nodes[slot];
    const parentSlot = node.parent;
    const changed = !node.still && !localUnchanged(data, slot, node.object);
    if (changed) writeLocal(data, slot, node.object);
    if (!nodes[parentSlot].visible) {
      node.visible = false;
      node.stale = true;
      node.fast = false;
      continue;
    }
    if (!node.object.visible || (hideFine && node.leaf && node.entry !== null && node.entry.fine)) {
      node.visible = false;
      node.stale = true;
      node.fast = false;
      continue;
    }
    node.visible = true;
    const worldBase = slot * NODE_STRIDE + WORLD;
    if (changed || node.stale || !nodes[parentSlot].fast) {
      multiplyMatrices(data, worldBase, data, parentSlot * NODE_STRIDE + WORLD, data, slot * NODE_STRIDE + LOCAL);
      node.stale = false;
      node.fast = false;
    } else {
      data[worldBase + 12] += dx;
      data[worldBase + 13] += dy;
      data[worldBase + 14] += dz;
      node.fast = true;
    }
  }
  for (const slot of cache.parts) {
    const node = nodes[slot];
    const entry = node.entry;
    if (!entry || !node.visible || (hideFine && entry.fine)) continue;
    let batch = node.batch;
    if (!batch) {
      batch = batches.get(entry.kind);
      if (!batch) continue;
      node.batch = batch;
    }
    if (batch.used >= batch.capacity) continue;
    writeBatchPart(
      batch, batch.used++, data, slot * NODE_STRIDE + WORLD,
      entry.object.userData as Record<string, unknown>, entry.object.id,
    );
  }
  cache.fast = true;
}

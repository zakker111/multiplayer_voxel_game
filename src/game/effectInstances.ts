import * as THREE from 'three';

/**
 * Instanced effect batches: one geometry and one material per effect family.
 *
 * Every effect used to be its own `Mesh` with its own geometry and material, so
 * a firefight's draw calls were its particle count: 20 tracers, 8 muzzle flashes
 * (nine parts each) and 12 impacts (seven parts each) added 136 draw calls, and
 * every new material compiled a program on the frame it first drew.
 *
 * A family is now one `InstancedMesh` at a fixed capacity whose `count` is the
 * number of live instances written this frame. Every family is built from
 * boxes only: a tracer is a thin bar, a spark is a small cube, the muzzle flame
 * and blast fireball are block clusters, and an impact mark is a ring of cubes.
 * The renderer sees one call for all instances of a family.
 *
 * Two things a shared material cannot do by itself are carried per instance:
 *
 *   - `instanceColor`, so the dust puff, the hot flash and the ring can be
 *     different colours on one family;
 *   - `instanceOpacity`, a float attribute that multiplies the fragment's alpha,
 *     so each spark can fade on its own clock. Without it every instance of a
 *     family would share one `material.opacity` and a burst could only fade as a
 *     whole.
 *
 * This lives outside `Game` so `measure:client` builds the same batches in Node
 * and counts what the renderer would be asked for.
 */

/** One slot limit per family. A burst cap keeps the live list bounded anyway. */
export const MAX_EFFECT_INSTANCES = 512;

/**
 * Live-particle caps for the two families that grow fastest in a firefight.
 *
 * A burst spawns effects faster than they expire, so the tracer list and the
 * sparks held inside each muzzle flash would otherwise grow with the shot rate:
 * 163 spark bits were alive in one measured snapshot. Past the cap the oldest
 * part of the effect is dropped instead of the frame budget, which nothing at
 * normal range can see.
 *
 * The policy lives here rather than in `game.ts` so `measure:client` can run the
 * real functions headlessly (`measureSustainedFire`) and a regression in the cap
 * fails a test instead of quietly costing frames.
 */
export const MAX_LIVE_TRACERS = 96;
export const MAX_LIVE_SPARKS = 64;

/** Append `item`, retiring the oldest entry first when the list is at `cap`. */
export function pushRetiringOldest<T>(list: T[], item: T, cap: number): void {
  while (list.length >= cap) list.shift();
  list.push(item);
}

/**
 * Hold the sparks carried by `flashes` at `cap` in total. Sparks live inside
 * their flash, so the oldest flashes give ups theirs first and the burst that
 * just fired is drawn whole.
 *
 * The drop uses `copyWithin` rather than `splice`, because a splice allocates
 * the array it returns on every shot once the list is at its cap.
 */
export function trimSparksToCap(
  flashes: ReadonlyArray<{ sparks: unknown[] }>,
  cap: number = MAX_LIVE_SPARKS,
): void {
  let total = 0;
  for (const flash of flashes) total += flash.sparks.length;
  for (const flash of flashes) {
    if (total <= cap) break;
    const drop = Math.min(flash.sparks.length, total - cap);
    if (drop <= 0) continue;
    flash.sparks.copyWithin(0, drop);
    flash.sparks.length -= drop;
    total -= drop;
  }
}

/** Plain +Z: the axis `lookAt` aims, and the long axis of a tracer. */
export const EFFECT_FORWARD = new THREE.Vector3(0, 0, 1);
export const EFFECT_ONE = new THREE.Vector3(1, 1, 1);
export const EFFECT_NO_ROTATION = new THREE.Quaternion();

/** The families the game draws, and the single geometry and material each one
 *  owns. A factory runs once, when the family's first effect appears. Unlit
 *  effect colours are display-ready: a tracer, flash or spark keeps its exact
 *  colour instead of being rolled off by the renderer's tone curve; the lit
 *  brass shell below is the one family that stays tone mapped. */
export const EFFECT_FAMILIES = {
  /** Rifle/cannon round in flight: a 1.4 m bar aimed down the shot. */
  tracer: () => ({
    geometry: new THREE.BoxGeometry(0.04, 0.04, 1.4),
    material: new THREE.MeshBasicMaterial({ toneMapped: false, color: 0xffffff, transparent: true, depthWrite: false }),
  }),
  /** Muzzle flash core: the hot white cube at the barrel. */
  flashCore: () => ({
    geometry: new THREE.BoxGeometry(0.07, 0.07, 0.07),
    material: new THREE.MeshBasicMaterial({ toneMapped: false, color: 0xffffff }),
  }),
  /** Muzzle flash flame: a small block pushing out of the barrel. */
  flashFlame: () => ({
    geometry: new THREE.BoxGeometry(0.16, 0.16, 0.32),
    material: new THREE.MeshBasicMaterial({ toneMapped: false, color: 0xffffff, transparent: true, depthWrite: false }),
  }),
  /** The four star-burst blades: one unit box, scaled per blade. */
  flashBar: () => ({
    geometry: new THREE.BoxGeometry(1, 1, 1),
    material: new THREE.MeshBasicMaterial({ toneMapped: false, color: 0xffffff, transparent: true, depthWrite: false }),
  }),
  /** Incandescent bits spraying from the barrel. */
  spark: () => ({
    geometry: new THREE.BoxGeometry(0.02, 0.02, 0.02),
    material: new THREE.MeshBasicMaterial({ toneMapped: false, color: 0xffffff, transparent: true, depthWrite: false }),
  }),
  /** Impact flash and its dust puff: the same cube at two colours and scales. */
  impactFlash: () => ({
    geometry: new THREE.BoxGeometry(0.38, 0.38, 0.38),
    material: new THREE.MeshBasicMaterial({ toneMapped: false, color: 0xffffff, transparent: true, depthWrite: false }),
  }),
  /** One cube of the expanding impact mark; the game writes eight in a ring. */
  impactRing: () => ({
    geometry: new THREE.BoxGeometry(1, 1, 1),
    material: new THREE.MeshBasicMaterial({ toneMapped: false, color: 0xffffff, transparent: true, depthWrite: false }),
  }),
  /** Debris chips thrown by an impact. */
  impactChip: () => ({
    geometry: new THREE.BoxGeometry(0.18, 0.18, 0.18),
    material: new THREE.MeshBasicMaterial({ toneMapped: false, color: 0xffffff, transparent: true }),
  }),
  /** Ejected brass box, tumbling and bouncing. */
  shell: () => ({
    geometry: new THREE.BoxGeometry(0.024, 0.042, 0.024),
    material: new THREE.MeshStandardMaterial({ color: 0xdfa020, metalness: 0.85, roughness: 0.18, transparent: true }),
  }),
  /** Capture fireworks: one box, tinted per instance. */
  firework: () => ({
    geometry: new THREE.BoxGeometry(0.18, 0.18, 0.18),
    material: new THREE.MeshBasicMaterial({ toneMapped: false, color: 0xffffff, transparent: true }),
  }),
} as const;

export type EffectFamily = keyof typeof EFFECT_FAMILIES;

/** A family's shared geometry and material, created once. */
export interface EffectBatch {
  mesh: THREE.InstancedMesh;
  colors: THREE.InstancedBufferAttribute;
  opacity: THREE.InstancedBufferAttribute;
  capacity: number;
}

/**
 * Per-instance alpha on a shared material: one float attribute, one varying, and
 * one multiply on `diffuseColor.a`. The alpha test and the rest of the program
 * are untouched, so this compiles to the same shader as an unpatched material.
 */
export function attachInstanceOpacity(material: THREE.Material): void {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float instanceOpacity;\nvarying float vInstanceOpacity;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\n  vInstanceOpacity = instanceOpacity;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vInstanceOpacity;')
      .replace('#include <alphamap_fragment>', '#include <alphamap_fragment>\n  diffuseColor.a *= vInstanceOpacity;');
  };
  // Every family shares this injection, so a new family does not compile a new
  // program: the cache key ignores the material's own settings on purpose.
  material.customProgramCacheKey = () => 'voxel-instanced-opacity';
}

/** Build one family's batch and attach it to `parent`. */
export function createEffectBatch(
  parent: THREE.Object3D,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  capacity = MAX_EFFECT_INSTANCES,
): EffectBatch {
  attachInstanceOpacity(material);
  const colors = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3);
  colors.setUsage(THREE.DynamicDrawUsage);
  const opacity = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
  opacity.setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('instanceOpacity', opacity);
  const mesh = new THREE.InstancedMesh(geometry, material, capacity);
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.instanceColor = colors;
  mesh.frustumCulled = false;
  mesh.visible = false;
  mesh.count = 0;
  parent.add(mesh);
  return { mesh, colors, opacity, capacity };
}

const COLOR_SCRATCH = new THREE.Color();
const OBJECT_SCRATCH = new THREE.Object3D();
/** X axis for an impact chip's tumble, which is a rotation about X only. */
export const EFFECT_X_AXIS = new THREE.Vector3(1, 0, 0);

/**
 * One frame of writes into one family. `reset` drops the previous frame's
 * count, each `push` writes a full transform with its colour and alpha, and
 * `finish` uploads exactly the slots used: nothing is allocated per effect.
 */
export class EffectWriter {
  private used = 0;

  constructor(readonly batch: EffectBatch) {}

  reset(): void {
    this.used = 0;
  }

  push(
    position: THREE.Vector3,
    quaternion: THREE.Quaternion = EFFECT_NO_ROTATION,
    scale: THREE.Vector3 = EFFECT_ONE,
    color = 0xffffff,
    opacity = 1,
  ): void {
    if (this.used >= this.batch.capacity) return;
    OBJECT_SCRATCH.position.copy(position);
    OBJECT_SCRATCH.quaternion.copy(quaternion);
    OBJECT_SCRATCH.scale.copy(scale);
    OBJECT_SCRATCH.updateMatrix();
    this.batch.mesh.setMatrixAt(this.used, OBJECT_SCRATCH.matrix);
    COLOR_SCRATCH.setHex(color);
    this.batch.colors.setXYZ(this.used, COLOR_SCRATCH.r, COLOR_SCRATCH.g, COLOR_SCRATCH.b);
    this.batch.opacity.setX(this.used, opacity);
    this.used++;
  }

  /**
   * Push an instance with no rotation and unit scale: a spark, not a tracer.
   *
   *  Most of the effect cost in a firefight is composing a 4x4 matrix per
   *  particle through `Object3D.updateMatrix`. A spark never rotates, so its
   *  matrix is the identity plus a translation; writing those 16 floats straight
   *  into the instance buffer skips the compose, the quaternion copy and the
   *  scale copy. Colours and alpha are per instance exactly as in `push`.
   */
  pushFlat(position: THREE.Vector3, color = 0xffffff, opacity = 1): void {
    if (this.used >= this.batch.capacity) return;
    const matrix = this.batch.mesh.instanceMatrix.array as Float32Array;
    const o = this.used * 16;
    // Column-major identity, then the translation in the last column.
    matrix[o] = 1; matrix[o + 1] = 0; matrix[o + 2] = 0; matrix[o + 3] = 0;
    matrix[o + 4] = 0; matrix[o + 5] = 1; matrix[o + 6] = 0; matrix[o + 7] = 0;
    matrix[o + 8] = 0; matrix[o + 9] = 0; matrix[o + 10] = 1; matrix[o + 11] = 0;
    matrix[o + 12] = position.x; matrix[o + 13] = position.y; matrix[o + 14] = position.z; matrix[o + 15] = 1;
    COLOR_SCRATCH.setHex(color);
    this.batch.colors.setXYZ(this.used, COLOR_SCRATCH.r, COLOR_SCRATCH.g, COLOR_SCRATCH.b);
    this.batch.opacity.setX(this.used, opacity);
    this.used++;
  }

  finish(): void {
    const { mesh, colors, opacity } = this.batch;
    mesh.count = this.used;
    mesh.visible = this.used > 0;
    if (this.used === 0) return;
    // Upload only the slots this frame wrote; the tail holds stale transforms.
    mesh.instanceMatrix.addUpdateRange(0, this.used * 16);
    mesh.instanceMatrix.needsUpdate = true;
    colors.addUpdateRange(0, this.used * 3);
    colors.needsUpdate = true;
    opacity.addUpdateRange(0, this.used);
    opacity.needsUpdate = true;
  }

  get count(): number {
    return this.used;
  }
}

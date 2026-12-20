import * as THREE from 'three';
import { VOXEL_BUILT, VOXEL_DIRT, VOXEL_GRASS, VOXEL_STONE } from '../shared/types';

/**
 * Visual-only debris thrown out of a blast.
 *
 * The server's removal is the truth: this system never writes to the voxel
 * world, so debris block nothing — not bullets, not players, not bots — and
 * nothing can stand on it. A destroyed block is thrown up and away from the
 * explosion with a lot of energy, tumbles with simple gravity, bounces off the
 * ground a few times, rests there for a couple of seconds and then shrinks
 * away. Chips come in different sizes, so a blast throws big chunks among the
 * gravel instead of a tidy cloud of identical cubes.
 *
 * Cost control: one InstancedMesh with a fixed pool (no per-block mesh, no
 * geometry per spawn, no raycasts), and an idle frame costs a single counter
 * check. Debris farther than VIEW_DISTANCE keeps its last matrix and costs one
 * distance check per frame.
 */

const COLORS: Record<number, number> = {
  [VOXEL_DIRT]: 0x8b6914,
  [VOXEL_STONE]: 0x808080,
  [VOXEL_GRASS]: 0x4a8c3f,
  [VOXEL_BUILT]: 0xc4a35a,
};

const MAX_DEBRIS = 240;
const GRAVITY = -22;
const REST_SECONDS = 2;
const FADE_SECONDS = 0.45;
/** Debris is one instanced draw call at a fixed pool size, so showing a blast
 *  from across the field costs instances, not calls. Fog starts at 120 m. */
const VIEW_DISTANCE = 140;
/** Three bounces before a chip settles, so the throw reads as energy. */
const BOUNCES = 3;
const BOUNCE_RESTITUTION = 0.5;
const BOUNCE_DRAG = 0.7;
/** Tumble slows in the air instead of spinning at full speed to the ground. */
const SPIN_DRAG = 0.7;
/** Half the chip's edge at scale 1, for resting on the ground. */
const HALF_EDGE = 0.41;

interface Debris {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  pitch: number;
  yaw: number;
  roll: number;
  spinX: number;
  spinY: number;
  spinZ: number;
  /** Visual scale: a blast throws a few big chunks among the small ones. */
  size: number;
  restY: number;
  landed: boolean;
  restAge: number;
  bounces: number;
}

export class VoxelDebrisSystem {
  readonly mesh: THREE.InstancedMesh;
  private readonly items: Debris[] = [];
  private activeCount = 0;
  /** One past the highest live slot. `mesh.count` stops there, so a blast of
   *  15 chips draws 15 instances instead of the whole 240-slot pool. Free
   *  slots are filled from index 0 up, which keeps live slots packed low. */
  private maxActive = 0;
  /** Camera position from the last update. A full pool keeps the chips
   *  nearest the viewer, so a far blast cannot recycle a closer one. */
  private viewX = 0;
  private viewZ = 0;
  private dirty = false;
  private readonly hidden = new THREE.Matrix4().makeScale(0, 0, 0);
  private readonly matrix = new THREE.Matrix4();
  private readonly quat = new THREE.Quaternion();
  private readonly euler = new THREE.Euler();
  private readonly pos = new THREE.Vector3();
  private readonly scale = new THREE.Vector3();
  private readonly color = new THREE.Color();

  constructor(scene: THREE.Scene) {
    const geometry = new THREE.BoxGeometry(0.82, 0.82, 0.82);
    const material = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.mesh = new THREE.InstancedMesh(geometry, material, MAX_DEBRIS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    // Empty pool draws nothing until a block is thrown.
    this.mesh.visible = false;
    this.mesh.count = 0;
    this.color.setHex(0xffffff);
    for (let i = 0; i < MAX_DEBRIS; i++) {
      this.mesh.setMatrixAt(i, this.hidden);
      this.mesh.setColorAt(i, this.color);
      this.items.push({
        active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
        pitch: 0, yaw: 0, roll: 0, spinX: 0, spinY: 0, spinZ: 0, size: 1,
        restY: 0, landed: false, restAge: 0, bounces: 0,
      });
    }
    scene.add(this.mesh);
  }

  /** Throw one block loose at its cell. `groundTop` is the world's ground at
   *  that column, so a block high in the air falls all the way down; a block
   *  broken underground only drops into its own cell. `from` is the blast
   *  origin (a shell's crater, or the camera for anything else): the chip is
   *  thrown up and out from it, so it leaves the hole instead of sliding down
   *  the wall. `blast` marks a shell crater: a blast hurls its blocks metres
   *  away with a hard spin, while a block cut out with a pickaxe only hops. */
  spawn(
    x: number, y: number, z: number, type: number, groundTop: number,
    from: { x: number; z: number }, blast = false,
  ): void {
    const item = this.prepareSlot(x + 0.5, z + 0.5);
    if (!item) return;
    const index = item.index;
    const d = item.item;
    d.x = x + 0.5;
    d.y = y + 0.5;
    d.z = z + 0.5;
    d.size = blast ? 0.55 + Math.random() * 0.65 : 0.45 + Math.random() * 0.5;

    const bx = d.x - from.x;
    const bz = d.z - from.z;
    const spread = Math.hypot(bx, bz) || 1;
    // A shell crater throws its blocks out and up hard, with enough scatter that
    // the wall of chips is ragged rather than a neat ring; a dug block just
    // hops out of its own cell.
    const away = blast ? 5.5 + Math.random() * 6.5 : 2.6 + Math.random() * 2.6;
    const scatter = blast ? 2.4 : 1.1;
    d.vx = (bx / spread) * away + (Math.random() - 0.5) * scatter;
    d.vz = (bz / spread) * away + (Math.random() - 0.5) * scatter;
    d.vy = blast ? 5.5 + Math.random() * 4.5 : 3 + Math.random() * 2.2;

    d.pitch = Math.random() * Math.PI;
    d.yaw = Math.random() * Math.PI;
    d.roll = Math.random() * Math.PI;
    const spin = blast ? 26 : 14;
    d.spinX = (Math.random() - 0.5) * spin;
    d.spinY = (Math.random() - 0.5) * spin;
    d.spinZ = (Math.random() - 0.5) * spin;
    // Blocks above the ground fall to it; a block broken underground rests in
    // its own cell instead of popping up through the ceiling above it.
    const half = HALF_EDGE * d.size;
    d.restY = Math.min(y + half, groundTop + half);
    d.landed = false;
    d.restAge = 0;
    d.bounces = 0;

    this.color.setHex(COLORS[type] ?? 0xffffff);
    this.mesh.setColorAt(index, this.color);
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.writeMatrix(index, d);
  }

  /** Tiny visual chunk (hit gore / structure chip). Uses the same fall physics
   *  as normal debris, but with an explicit world position, color and velocity.
   *  Purely cosmetic. */
  spawnChunk(
    x: number, y: number, z: number,
    colorHex: number, size: number,
    vx: number, vy: number, vz: number,
    groundTop: number,
  ): void {
    const slot = this.prepareSlot(x, z);
    if (!slot) return;
    const { index, item: d } = slot;
    d.x = x;
    d.y = y;
    d.z = z;
    d.size = size;
    d.vx = vx;
    d.vy = vy;
    d.vz = vz;
    d.pitch = Math.random() * Math.PI;
    d.yaw = Math.random() * Math.PI;
    d.roll = Math.random() * Math.PI;
    const spin = 10 + Math.random() * 10;
    d.spinX = (Math.random() - 0.5) * spin;
    d.spinY = (Math.random() - 0.5) * spin;
    d.spinZ = (Math.random() - 0.5) * spin;
    const half = HALF_EDGE * d.size;
    // Same rule as spawn(): a chip above the ground falls to it, a chip that
    // starts underground (a low hull hit) rests in its own cell.
    d.restY = Math.min(y + half, groundTop + half);
    d.landed = false;
    d.restAge = 0;
    d.bounces = 0;
    this.color.setHex(colorHex);
    this.mesh.setColorAt(index, this.color);
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.writeMatrix(index, d);
  }

  /** Reserve a slot for a world-space spawn. Returns null when the pool is
   *  full and the new chip is farther than every kept chip. */
  private prepareSlot(worldX: number, worldZ: number): { index: number; item: Debris } | null {
    const index = this.takeSlot(worldX, worldZ);
    if (index < 0) return null;
    const item = this.items[index];
    if (!item.active) this.activeCount++;
    item.active = true;
    if (index + 1 > this.maxActive) this.maxActive = index + 1;
    this.mesh.count = this.maxActive;
    this.mesh.visible = true;
    return { index, item };
  }

  /** Find a free slot, or the farthest live one when the pool is full.
   *  Returns -1 when the new chip is farther than every chip in the pool.
   *  Distance is horizontal, like the view check, because chips rest on the
   *  ground and the camera height barely changes what is worth keeping. */
  private takeSlot(x: number, z: number): number {
    const count = this.items.length;
    // Lowest free slot first: live chips stay packed near index 0, so the
    // instanced draw count tracks the real chip count, not the peak.
    for (let index = 0; index < count; index++) {
      if (!this.items[index].active) return index;
    }
    const newDist2 = (x - this.viewX) ** 2 + (z - this.viewZ) ** 2;
    let farIndex = 0;
    let farDist2 = this.distance2(0);
    for (let i = 1; i < count; i++) {
      const dist2 = this.distance2(i);
      if (dist2 > farDist2) {
        farDist2 = dist2;
        farIndex = i;
      }
    }
    if (newDist2 >= farDist2) return -1;
    return farIndex;
  }

  /** Horizontal distance from the camera to one stored chip. */
  private distance2(index: number): number {
    const item = this.items[index];
    return (item.x - this.viewX) ** 2 + (item.z - this.viewZ) ** 2;
  }

  /** Drop every chip at once: the terrain it was broken out of no longer exists
   *  (a round ended and the map was regenerated). */
  clear(): void {
    for (let i = 0; i < this.items.length; i++) {
      if (!this.items[i].active) continue;
      this.items[i].active = false;
      this.mesh.setMatrixAt(i, this.hidden);
    }
    this.activeCount = 0;
    this.maxActive = 0;
    this.mesh.count = 0;
    this.mesh.visible = false;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** Step the debris. Purely cosmetic: nothing here feeds back into gameplay.
   *  Idle (the common case) costs one compare per frame. */
  update(dt: number, view: THREE.Vector3, groundAt: (x: number, z: number) => number): void {
    this.viewX = view.x;
    this.viewZ = view.z;
    if (this.activeCount === 0) return;
    const step = Math.min(dt, 0.05);
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      if (!item.active) continue;

      if (!item.landed) {
        // Chips fly metres sideways, so they land on the ground under wherever
        // they are now, not on their spawn column. Only while above it: a chip
        // still inside a wall keeps its own cell.
        const ground = groundAt(item.x, item.z);
        if (item.y > ground) item.restY = ground + HALF_EDGE * item.size;

        item.vy += GRAVITY * step;
        item.x += item.vx * step;
        item.y += item.vy * step;
        item.z += item.vz * step;
        const spinDrag = Math.max(0, 1 - SPIN_DRAG * step);
        item.spinX *= spinDrag;
        item.spinY *= spinDrag;
        item.spinZ *= spinDrag;
        item.pitch += item.spinX * step;
        item.yaw += item.spinY * step;
        item.roll += item.spinZ * step;

        if (item.y <= item.restY) {
          item.y = item.restY;
          if (item.bounces < BOUNCES && item.vy < -3) {
            item.bounces++;
            item.vy = -item.vy * BOUNCE_RESTITUTION;
            item.vx *= BOUNCE_DRAG;
            item.vz *= BOUNCE_DRAG;
          } else {
            item.landed = true;
            item.vy = 0;
            item.vx = 0;
            item.vz = 0;
            item.pitch = Math.round(item.pitch / (Math.PI / 2)) * (Math.PI / 2);
            item.roll = 0;
          }
        }
      } else {
        item.restAge += step;
        if (item.restAge >= REST_SECONDS + FADE_SECONDS) {
          item.active = false;
          this.activeCount--;
          this.mesh.setMatrixAt(i, this.hidden);
          this.dirty = true;
          if (i + 1 === this.maxActive) {
            let highest = i;
            while (highest > 0 && !this.items[highest - 1].active) highest--;
            this.maxActive = highest;
          }
          continue;
        }
      }

      const dx = item.x - view.x;
      const dz = item.z - view.z;
      if (dx * dx + dz * dz > VIEW_DISTANCE * VIEW_DISTANCE) continue;
      this.writeMatrix(i, item);
    }

    if (this.activeCount === 0) {
      this.mesh.visible = false;
      this.maxActive = 0;
      this.mesh.count = 0;
    } else {
      this.mesh.count = this.maxActive;
      this.mesh.visible = true;
    }
    if (this.dirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.dirty = false;
    }
  }

  private writeMatrix(index: number, item: Debris): void {
    let shrink = 1;
    if (item.landed && item.restAge > REST_SECONDS) {
      shrink = Math.max(0.001, 1 - (item.restAge - REST_SECONDS) / FADE_SECONDS);
    }
    this.euler.set(item.pitch, item.yaw, item.roll);
    this.quat.setFromEuler(this.euler);
    // Sink into the ground as it fades out.
    this.pos.set(item.x, item.y - (1 - shrink) * 0.25, item.z);
    this.scale.setScalar(item.size * shrink);
    this.matrix.compose(this.pos, this.quat, this.scale);
    this.mesh.setMatrixAt(index, this.matrix);
    this.dirty = true;
  }
}

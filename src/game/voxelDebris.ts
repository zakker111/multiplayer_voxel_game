import * as THREE from 'three';
import { VOXEL_BUILT, VOXEL_DIRT, VOXEL_GRASS, VOXEL_STONE } from '../shared/types';

/**
 * Visual-only debris thrown out of a blast.
 *
 * The server's removal is the truth: this system never writes to the voxel
 * world, so debris block nothing — not bullets, not players, not bots — and
 * nothing can stand on it. A destroyed block is thrown up and away from the
 * explosion, tumbles with simple gravity, bounces twice, rests on the ground
 * for a couple of seconds and then shrinks away.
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

const MAX_DEBRIS = 160;
const GRAVITY = -22;
const REST_SECONDS = 2;
const FADE_SECONDS = 0.45;
const VIEW_DISTANCE = 90;
/** Two bounces before a chip settles, so the throw reads as energy. */
const BOUNCES = 2;
const BOUNCE_RESTITUTION = 0.42;
const BOUNCE_DRAG = 0.65;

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
  restY: number;
  landed: boolean;
  restAge: number;
  bounces: number;
}

export class VoxelDebrisSystem {
  readonly mesh: THREE.InstancedMesh;
  private readonly items: Debris[] = [];
  private next = 0;
  private activeCount = 0;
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
    this.color.setHex(0xffffff);
    for (let i = 0; i < MAX_DEBRIS; i++) {
      this.mesh.setMatrixAt(i, this.hidden);
      this.mesh.setColorAt(i, this.color);
      this.items.push({
        active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
        pitch: 0, yaw: 0, roll: 0, spinX: 0, spinY: 0, spinZ: 0,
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
   *  the wall. */
  spawn(
    x: number, y: number, z: number, type: number, groundTop: number,
    from: { x: number; z: number },
  ): void {
    const index = this.next;
    const item = this.items[index];
    this.next = (this.next + 1) % this.items.length;
    if (!item.active) this.activeCount++;
    item.active = true;
    item.x = x + 0.5;
    item.y = y + 0.5;
    item.z = z + 0.5;

    const bx = item.x - from.x;
    const bz = item.z - from.z;
    const spread = Math.hypot(bx, bz) || 1;
    const away = 4.5 + Math.random() * 5;
    item.vx = (bx / spread) * away + (Math.random() - 0.5) * 1.6;
    item.vz = (bz / spread) * away + (Math.random() - 0.5) * 1.6;
    item.vy = 4.5 + Math.random() * 4.5;

    item.pitch = Math.random() * Math.PI;
    item.yaw = Math.random() * Math.PI;
    item.roll = Math.random() * Math.PI;
    item.spinX = (Math.random() - 0.5) * 18;
    item.spinY = (Math.random() - 0.5) * 18;
    item.spinZ = (Math.random() - 0.5) * 18;
    // Blocks above the ground fall to it; a block broken underground rests in
    // its own cell instead of popping up through the ceiling above it.
    item.restY = Math.min(y + 0.42, groundTop + 0.42);
    item.landed = false;
    item.restAge = 0;
    item.bounces = 0;

    this.color.setHex(COLORS[type] ?? 0xffffff);
    this.mesh.setColorAt(index, this.color);
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.writeMatrix(index, item);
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
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** Step the debris. Purely cosmetic: nothing here feeds back into gameplay.
   *  Idle (the common case) costs one compare per frame. */
  update(dt: number, view: THREE.Vector3, groundAt: (x: number, z: number) => number): void {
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
        if (item.y > ground) item.restY = ground + 0.42;

        item.vy += GRAVITY * step;
        item.x += item.vx * step;
        item.y += item.vy * step;
        item.z += item.vz * step;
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
          continue;
        }
      }

      const dx = item.x - view.x;
      const dz = item.z - view.z;
      if (dx * dx + dz * dz > VIEW_DISTANCE * VIEW_DISTANCE) continue;
      this.writeMatrix(i, item);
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
    this.scale.setScalar(shrink);
    this.matrix.compose(this.pos, this.quat, this.scale);
    this.mesh.setMatrixAt(index, this.matrix);
    this.dirty = true;
  }
}

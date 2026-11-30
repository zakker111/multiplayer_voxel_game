import * as THREE from 'three';
import { VOXEL_BUILT, VOXEL_DIRT, VOXEL_GRASS, VOXEL_STONE } from '../shared/types';

/**
 * Visual-only falling blocks.
 *
 * The server's removal is the truth: this system never writes to the voxel
 * world, so debris block nothing — not bullets, not players, not bots — and
 * nothing can stand on it. A destroyed block pops up, tumbles with simple
 * gravity, bounces once, rests on the ground for a couple of seconds and then
 * shrinks away.
 *
 * Cost control: one InstancedMesh with a fixed pool (no per-block mesh, no
 * geometry per spawn, no raycasts). Debris farther than VIEW_DISTANCE keeps
 * its last matrix and costs one distance check per frame.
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
/** Suction: a mined chip flies straight into the miner and shrinks as it goes.
 *  The speed scales with the distance left, so any chip closes the gap in about
 *  SUCK_TRAVEL_SECONDS: it never drops or drifts, it is pulled in. */
const SUCK_TRAVEL_SECONDS = 0.3;
const SUCK_MIN_SPEED = 4;
const SUCK_MAX_SPEED = 14;
/** A chip is gone this close to the miner and shrinks to nothing over this
 *  distance from them, aiming at the chest rather than the feet. */
const SUCK_CAPTURE_RADIUS = 0.5;
const SUCK_FADE_DISTANCE = 1.1;
const SUCK_TARGET_HEIGHT = 0.95;
/** Stop chasing after this long, however far the miner has run. */
const SUCK_MAX_SECONDS = 1.8;

export type DebrisMode = 'fall' | 'suck' | 'blast';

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
  /** Drawn flying into the miner instead of falling to the ground. */
  homing: boolean;
  homingShrink: number;
  age: number;
  /** Thrown by a blast: bounces harder and lands on the ground under it. */
  blast: boolean;
}

export class VoxelDebrisSystem {
  readonly mesh: THREE.InstancedMesh;
  private readonly items: Debris[] = [];
  private next = 0;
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
        homing: false, homingShrink: 1, age: 0, blast: false,
      });
    }
    scene.add(this.mesh);
  }

  /** Pop one block loose at its cell. `groundTop` is the world's ground at that
   *  column, so a block high in the air falls all the way down; a block mined
   *  underground only drops into its own cell. `mode` picks the look: 'fall'
   *  drops it, 'suck' pulls it into the miner, 'blast' throws it out of the
   *  wall up and away from `from`, like an explosion. */
  spawn(
    x: number, y: number, z: number, type: number, groundTop: number,
    mode: DebrisMode = 'fall', from?: THREE.Vector3,
  ): void {
    const index = this.next;
    const item = this.items[index];
    this.next = (this.next + 1) % this.items.length;
    item.active = true;
    item.x = x + 0.5;
    item.y = y + 0.5;
    item.z = z + 0.5;
    if (mode === 'blast' && from) {
      // Thrown by the blast: up first, then out along the line it came in on,
      // so the chunk leaves the hole instead of sliding down the wall.
      const bx = item.x - from.x;
      const bz = item.z - from.z;
      const spread = Math.hypot(bx, bz) || 1;
      const away = 4.5 + Math.random() * 5;
      item.vx = (bx / spread) * away + (Math.random() - 0.5) * 1.6;
      item.vz = (bz / spread) * away + (Math.random() - 0.5) * 1.6;
      item.vy = 4.5 + Math.random() * 4.5;
    } else {
      item.vx = (Math.random() - 0.5) * 2.6;
      item.vy = mode === 'suck' ? 0.8 + Math.random() * 1.0 : 1.0 + Math.random() * 1.8;
      item.vz = (Math.random() - 0.5) * 2.6;
    }
    item.pitch = Math.random() * Math.PI;
    item.yaw = Math.random() * Math.PI;
    item.roll = Math.random() * Math.PI;
    const spin = mode === 'blast' ? 18 : mode === 'suck' ? 14 : 8;
    item.spinX = (Math.random() - 0.5) * spin;
    item.spinY = (Math.random() - 0.5) * spin;
    item.spinZ = (Math.random() - 0.5) * spin;
    // Blocks above the ground fall to it; a block mined underground rests in
    // its own cell instead of popping up through the ceiling above it.
    item.restY = Math.min(y + 0.42, groundTop + 0.42);
    item.landed = false;
    item.restAge = 0;
    item.bounces = 0;
    item.homing = mode === 'suck';
    item.homingShrink = 1;
    item.age = 0;
    item.blast = mode === 'blast';
    this.color.setHex(COLORS[type] ?? 0xffffff);
    this.mesh.setColorAt(index, this.color);
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.writeMatrix(index, item);
  }

  /** Step the debris. Purely cosmetic: nothing here feeds back into gameplay.
   *  `home` is the miner's body position: chips flagged homing are pulled into
   *  it, everything else falls and rests on the ground. */
  update(
    dt: number, view: THREE.Vector3, home: THREE.Vector3,
    groundAt?: (x: number, z: number) => number,
  ): void {
    const step = Math.min(dt, 0.05);
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      if (!item.active) continue;

      if (item.homing) {
        item.age += step;
        const tx = home.x - item.x;
        const ty = home.y + SUCK_TARGET_HEIGHT - item.y;
        const tz = home.z - item.z;
        const dist = Math.sqrt(tx * tx + ty * ty + tz * tz);
        if (dist <= SUCK_CAPTURE_RADIUS || item.age > SUCK_MAX_SECONDS) {
          item.active = false;
          this.mesh.setMatrixAt(i, this.hidden);
          this.dirty = true;
          continue;
        }
        // Aimed squarely at the miner, with no outward pop and no gravity: the
        // block leaves its cell already on its way into the body.
        const speed = Math.min(SUCK_MAX_SPEED, Math.max(SUCK_MIN_SPEED, dist / SUCK_TRAVEL_SECONDS));
        item.vx = (tx / dist) * speed;
        item.vy = (ty / dist) * speed;
        item.vz = (tz / dist) * speed;
        this.stepItem(item, step);
        item.homingShrink = Math.max(0.08, Math.min(1, dist / SUCK_FADE_DISTANCE));
        this.writeMatrix(i, item);
        continue;
      }

      if (!item.landed) {
        // Blast chunks fly metres sideways, so they must land on the ground
        // under wherever they are now, not on their spawn column. Only while
        // they are above it: a chunk still inside a wall keeps its own cell.
        if (item.blast && groundAt) {
          const ground = groundAt(item.x, item.z);
          if (item.y > ground) item.restY = ground + 0.42;
        }
        item.vy += GRAVITY * step;
        this.stepItem(item, step);
        if (item.y <= item.restY) {
          item.y = item.restY;
          // A falling block bounces once; a blasted one skips twice before it
          // settles, so the throw reads as energy rather than a dropped prop.
          if (item.bounces < (item.blast ? 2 : 1) && item.vy < (item.blast ? -3 : -4)) {
            item.bounces++;
            item.vy = -item.vy * (item.blast ? 0.42 : 0.28);
            item.vx *= item.blast ? 0.65 : 0.5;
            item.vz *= item.blast ? 0.65 : 0.5;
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

  /** Move one chip along its velocity and spin it. Sucked and falling chips
   *  share this; a chip resting on the ground does not move. */
  private stepItem(item: Debris, step: number): void {
    item.x += item.vx * step;
    item.y += item.vy * step;
    item.z += item.vz * step;
    item.pitch += item.spinX * step;
    item.yaw += item.spinY * step;
    item.roll += item.spinZ * step;
  }

  private writeMatrix(index: number, item: Debris): void {
    let shrink = 1;
    if (item.homing) shrink = item.homingShrink;
    else if (item.landed && item.restAge > REST_SECONDS) {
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

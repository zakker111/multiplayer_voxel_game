import * as THREE from 'three';
import { VOXEL_BUILT, VOXEL_DIRT, VOXEL_GRASS, VOXEL_STONE } from '../shared/types';

/**
 * Visual-only falling blocks.
 *
 * `voxelDebris` throws small chips out of a blast; that reads wrong for a
 * collapse, where whole blocks should come down with the structure they were
 * holding up. This system takes the cells a collapse removed, starts each one
 * exactly where it stood and lets it fall under gravity — a tower that loses its
 * base now reads as blocks crashing down instead of a puff of gravel.
 *
 * It is cosmetic in the same way the chips are: nothing here writes to the voxel
 * world, so a falling block stops nothing. A block lands on the ground under
 * wherever it drifted, shatters into chips (through `onLand`) and then rests
 * briefly before shrinking away.
 *
 * Cost control: one InstancedMesh with a fixed pool, one dynamic draw call, and
 * an idle frame costs a single counter check.
 */

const COLORS: Record<number, number> = {
  [VOXEL_DIRT]: 0x8b6914,
  [VOXEL_STONE]: 0x808080,
  [VOXEL_GRASS]: 0x4a8c3f,
  [VOXEL_BUILT]: 0xc4a35a,
};

export const MAX_FALLING_BLOCKS = 96;
const GRAVITY = -26;
/** Seconds a landed block stays whole before it shrinks out. */
const REST_SECONDS = 1.2;
const FADE_SECONDS = 0.35;
/** One instanced draw call at a fixed pool size: a distant collapse is more
 *  instances in the same call, not another call. Fog starts at 120 m. */
const VIEW_DISTANCE = 140;
/** Half a voxel edge, for resting on the ground. */
const HALF_EDGE = 0.49;
/** Tumble slows in the air instead of spinning at full speed all the way down. */
const SPIN_DRAG = 1.1;

export interface FallingBlock {
  active: boolean;
  type: number;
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
}

export class FallingBlocks {
  readonly mesh: THREE.InstancedMesh;
  /** Exposed for tests, as `VoxelDebrisSystem.items` is. */
  readonly items: FallingBlock[] = [];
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
    const geometry = new THREE.BoxGeometry(0.98, 0.98, 0.98);
    const material = new THREE.MeshLambertMaterial({ color: 0xffffff });
    this.mesh = new THREE.InstancedMesh(geometry, material, MAX_FALLING_BLOCKS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.mesh.visible = false;
    this.color.setHex(0xffffff);
    for (let i = 0; i < MAX_FALLING_BLOCKS; i++) {
      this.mesh.setMatrixAt(i, this.hidden);
      this.mesh.setColorAt(i, this.color);
      this.items.push({
        active: false, type: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
        pitch: 0, yaw: 0, roll: 0, spinX: 0, spinY: 0, spinZ: 0,
        restY: 0, landed: false, restAge: 0,
      });
    }
    scene.add(this.mesh);
  }

  /** Start one whole block falling from the cell it was removed from.
   *  `groundTop` is the world's ground height at that column, so a block high in
   *  a wall falls the whole way; a block broken underground only drops into its
   *  own cell instead of popping through the ceiling above it. */
  spawn(x: number, y: number, z: number, type: number, groundTop: number): void {
    const index = this.next;
    const item = this.items[index];
    this.next = (this.next + 1) % this.items.length;
    if (!item.active) this.activeCount++;
    item.active = true;
    this.mesh.visible = true;
    item.type = type;
    item.x = x + 0.5;
    item.y = y + 0.5;
    item.z = z + 0.5;
    // Losing support does not throw a block: it starts at rest and drops, with
    // just enough sideways drift that a stack does not land in one heap.
    item.vx = (Math.random() - 0.5) * 0.9;
    item.vz = (Math.random() - 0.5) * 0.9;
    item.vy = 0;
    item.pitch = Math.random() * Math.PI * 2;
    item.yaw = Math.random() * Math.PI * 2;
    item.roll = Math.random() * Math.PI * 2;
    item.spinX = (Math.random() - 0.5) * 3;
    item.spinY = (Math.random() - 0.5) * 3;
    item.spinZ = (Math.random() - 0.5) * 3;
    item.restY = Math.min(y + HALF_EDGE, Math.max(groundTop, y - 0.5) + HALF_EDGE);
    item.landed = false;
    item.restAge = 0;

    this.color.setHex(COLORS[type] ?? 0xffffff);
    this.mesh.setColorAt(index, this.color);
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.writeMatrix(index, item);
  }

  /** Drop every falling block at once (the map was regenerated). */
  clear(): void {
    for (let i = 0; i < this.items.length; i++) {
      if (!this.items[i].active) continue;
      this.items[i].active = false;
      this.mesh.setMatrixAt(i, this.hidden);
    }
    this.activeCount = 0;
    this.mesh.visible = false;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** Step the fall. `onLand` is called once per block as it hits the ground, so
   *  the caller can throw chips from the impact. Purely cosmetic. */
  update(
    dt: number,
    view: THREE.Vector3,
    groundAt: (x: number, z: number) => number,
    onLand?: (x: number, y: number, z: number, type: number) => void,
  ): void {
    if (this.activeCount === 0) return;
    const step = Math.min(dt, 0.05);
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      if (!item.active) continue;

      if (!item.landed) {
        const ground = groundAt(item.x, item.z);
        if (item.y > ground + HALF_EDGE) item.restY = ground + HALF_EDGE;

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
          item.landed = true;
          item.vx = 0;
          item.vy = 0;
          item.vz = 0;
          // Square it off on the ground the way a tumbling crate settles.
          item.pitch = Math.round(item.pitch / (Math.PI / 2)) * (Math.PI / 2);
          item.yaw = Math.round(item.yaw / (Math.PI / 2)) * (Math.PI / 2);
          item.roll = 0;
          onLand?.(item.x, item.y - HALF_EDGE, item.z, item.type);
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

    if (this.activeCount === 0) this.mesh.visible = false;
    if (this.dirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.dirty = false;
    }
  }

  private writeMatrix(index: number, item: FallingBlock): void {
    let shrink = 1;
    if (item.landed && item.restAge > REST_SECONDS) {
      shrink = Math.max(0.001, 1 - (item.restAge - REST_SECONDS) / FADE_SECONDS);
    }
    this.euler.set(item.pitch, item.yaw, item.roll);
    this.quat.setFromEuler(this.euler);
    this.pos.set(item.x, item.y, item.z);
    this.scale.setScalar(shrink);
    this.matrix.compose(this.pos, this.quat, this.scale);
    this.mesh.setMatrixAt(index, this.matrix);
    this.dirty = true;
  }
}

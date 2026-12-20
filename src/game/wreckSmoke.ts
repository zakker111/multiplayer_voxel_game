import * as THREE from 'three';
import type { Position } from '../shared/types';

/** Staggered puffs read as one continuous plume; too few read as stray cubes. */
const PUFFS = 16;
const PUFF_LIFE = 3.4;
const PUFF_LIFE_SPREAD = 2.6;
/** Most wreck columns alive at once; older columns yield a slot past this. */
const MAX_WRECKS = 32;

/** One shared unit box and smoke material for every wreck column. */
const PUFF_GEOMETRY = new THREE.BoxGeometry(1, 1, 1);
const PUFF_MATERIAL = new THREE.MeshBasicMaterial({
  color: 0x3a3a3a,
  transparent: true,
  opacity: 0.5,
  depthWrite: false,
  // Unlit smoke keeps its authored grey outside the filmic tone curve.
  toneMapped: false,
});

/** One puff's own motion: it drifts sideways while it rises, then respawns. */
interface Puff {
  age: number;
  life: number;
  offsetX: number;
  offsetZ: number;
  driftX: number;
  driftZ: number;
  rise: number;
  size: number;
  spin: number;
}

interface SmokeColumn {
  key: string;
  x: number;
  y: number;
  z: number;
  /** Which 16-instance block of the shared mesh this column owns. */
  slot: number;
  puffs: Puff[];
}

/**
 * Every wreck's smoke column in one InstancedMesh: one shared material and one
 * draw call for the whole field instead of one call per burning hull. Seven
 * burning wrecks used to cost seven instanced draws (~2.9 ms on an integrated
 * GPU); now they cost one. Columns swap into the freed slot on removal, so the
 * draw count is always live columns × 16 puffs.
 */
export class WreckSmokeSystem {
  readonly mesh: THREE.InstancedMesh;
  private readonly scene: THREE.Scene;
  private readonly columns: SmokeColumn[] = [];
  private readonly byKey = new Map<string, SmokeColumn>();
  private readonly matrix = new THREE.Matrix4();
  private readonly position = new THREE.Vector3();
  private readonly quaternion = new THREE.Quaternion();
  private readonly euler = new THREE.Euler();
  private readonly scale = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.mesh = new THREE.InstancedMesh(PUFF_GEOMETRY, PUFF_MATERIAL, MAX_WRECKS * PUFFS);
    this.mesh.name = 'wreckSmoke';
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Positions change every frame, so three's cached bounds would cull the plume.
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    this.mesh.count = 0;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  /** Number of live smoke columns (used by the dev test hook). */
  get size(): number {
    return this.columns.length;
  }

  /** Start (or keep) the looping column over a wreck at `position`. */
  add(key: string, position: Position): void {
    if (this.byKey.has(key)) return;
    if (this.columns.length >= MAX_WRECKS) this.remove(this.columns[0].key);
    const column: SmokeColumn = {
      key,
      x: position.x,
      // Above the roof of every build and vehicle, so the plume never emerges
      // from inside the wreck's own geometry.
      y: position.y + 1.7,
      z: position.z,
      slot: this.columns.length,
      puffs: [],
    };
    for (let i = 0; i < PUFFS; i++) {
      const puff: Puff = {
        age: 0, life: 1, offsetX: 0, offsetZ: 0, driftX: 0, driftZ: 0, rise: 1, size: 1, spin: 0,
      };
      column.puffs.push(puff);
      // Stagger the column at birth instead of growing it from one puff.
      this.respawn(puff, true);
    }
    this.columns.push(column);
    this.byKey.set(key, column);
    this.writeColumn(column);
    this.syncMesh();
  }

  /** Stop the column over one wreck (its husk vanished). */
  remove(key: string): void {
    const column = this.byKey.get(key);
    if (!column) return;
    this.byKey.delete(key);
    const last = this.columns.pop()!;
    if (last !== column) {
      const slot = column.slot;
      this.columns[slot] = last;
      last.slot = slot;
      this.writeColumn(last);
    }
    this.syncMesh();
  }

  private syncMesh(): void {
    this.mesh.count = this.columns.length * PUFFS;
    this.mesh.visible = this.columns.length > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  private respawn(puff: Puff, staggered: boolean): void {
    puff.life = PUFF_LIFE + Math.random() * PUFF_LIFE_SPREAD;
    puff.age = staggered ? Math.random() * puff.life : 0;
    puff.offsetX = (Math.random() - 0.5) * 1.1;
    puff.offsetZ = (Math.random() - 0.5) * 1.1;
    puff.driftX = (Math.random() - 0.5) * 0.6;
    puff.driftZ = (Math.random() - 0.5) * 0.6;
    puff.rise = 0.5 + Math.random() * 0.5;
    puff.size = 0.55 + Math.random() * 0.55;
    puff.spin = Math.random() * Math.PI * 2;
  }

  private writeColumn(column: SmokeColumn): void {
    const base = column.slot * PUFFS;
    for (let i = 0; i < PUFFS; i++) {
      const puff = column.puffs[i];
      const t = puff.age / puff.life;
      // Grow quickly, then shrink away at the end of life so the plume reads
      // as fading smoke without a per-instance alpha attribute.
      const grow = 0.55 + Math.min(1, t * 1.7) * 0.75;
      const fade = t > 0.72 ? Math.max(0.001, (1 - t) / 0.28) : 1;
      const size = puff.size * grow * fade;
      this.position.set(
        column.x + puff.offsetX + puff.driftX * puff.age,
        column.y + puff.age * puff.rise,
        column.z + puff.offsetZ + puff.driftZ * puff.age,
      );
      this.euler.set(puff.spin + puff.age * 0.32, puff.spin * 1.6 + puff.age * 0.45, puff.spin * 0.5);
      this.quaternion.setFromEuler(this.euler);
      this.scale.setScalar(size);
      this.matrix.compose(this.position, this.quaternion, this.scale);
      this.mesh.setMatrixAt(base + i, this.matrix);
    }
  }

  update(dt: number): void {
    if (this.columns.length === 0) return;
    for (const column of this.columns) {
      for (const puff of column.puffs) {
        puff.age += dt;
        if (puff.age >= puff.life) this.respawn(puff, false);
      }
      this.writeColumn(column);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    // Geometry and material are shared by every system; only this mesh's
    // instance buffer belongs to it.
    this.mesh.dispose();
    this.columns.length = 0;
    this.byKey.clear();
  }
}

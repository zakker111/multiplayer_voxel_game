import * as THREE from 'three';
import type { Position } from '../shared/types';

/** Staggered puffs read as one continuous plume; too few read as stray cubes. */
const PUFFS = 16;
const PUFF_LIFE = 3.4;
const PUFF_LIFE_SPREAD = 2.6;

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

/** A looping column of dark voxel puffs over one destroyed vehicle or build. A
 *  wreck never moves again, so the column is placed once and only its puffs
 *  animate. All puffs are boxes in one InstancedMesh: one draw call per wreck. */
export class WreckSmoke {
  readonly mesh: THREE.InstancedMesh;
  private readonly scene: THREE.Scene;
  private readonly puffs: Puff[] = [];
  private readonly matrix = new THREE.Matrix4();
  private readonly position = new THREE.Vector3();
  private readonly quaternion = new THREE.Quaternion();
  private readonly euler = new THREE.Euler();
  private readonly scale = new THREE.Vector3();
  private readonly x: number;
  private readonly y: number;
  private readonly z: number;

  constructor(scene: THREE.Scene, position: Position) {
    this.scene = scene;
    this.x = position.x;
    // Above the roof of every build and vehicle, so the plume never emerges
    // from inside the wreck's own geometry.
    this.y = position.y + 1.7;
    this.z = position.z;
    for (let i = 0; i < PUFFS; i++) {
      const puff: Puff = {
        age: 0, life: 1, offsetX: 0, offsetZ: 0, driftX: 0, driftZ: 0, rise: 1, size: 1, spin: 0,
      };
      this.puffs.push(puff);
      // Stagger the column at birth instead of growing it from one puff.
      this.respawn(puff, true);
    }
    this.mesh = new THREE.InstancedMesh(PUFF_GEOMETRY, PUFF_MATERIAL, PUFFS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // Positions change every frame, so three's cached bounds would cull the plume.
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
    scene.add(this.mesh);
    this.write();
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

  private write(): void {
    for (let i = 0; i < this.puffs.length; i++) {
      const puff = this.puffs[i];
      const t = puff.age / puff.life;
      // Grow quickly, then shrink away at the end of life so the plume reads
      // as fading smoke without a per-instance alpha attribute.
      const grow = 0.55 + Math.min(1, t * 1.7) * 0.75;
      const fade = t > 0.72 ? Math.max(0.001, (1 - t) / 0.28) : 1;
      const size = puff.size * grow * fade;
      this.position.set(
        this.x + puff.offsetX + puff.driftX * puff.age,
        this.y + puff.age * puff.rise,
        this.z + puff.offsetZ + puff.driftZ * puff.age,
      );
      this.euler.set(puff.spin + puff.age * 0.32, puff.spin * 1.6 + puff.age * 0.45, puff.spin * 0.5);
      this.quaternion.setFromEuler(this.euler);
      this.scale.setScalar(size);
      this.matrix.compose(this.position, this.quaternion, this.scale);
      this.mesh.setMatrixAt(i, this.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  update(dt: number): void {
    for (const puff of this.puffs) {
      puff.age += dt;
      if (puff.age >= puff.life) this.respawn(puff, false);
    }
    this.write();
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    // Geometry and material are shared by every wreck; only this column's
    // instance buffer belongs to the mesh.
    this.mesh.dispose();
  }
}

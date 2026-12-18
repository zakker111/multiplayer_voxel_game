import * as THREE from 'three';
import type { Vec3 } from './kit';
import { voxelizeParts } from './voxel';

/**
 * FLAG MODELS
 * ===========
 * The base flag pedestal, flagpole, banner cloth, beacon and the backpack flag
 * carried by a flag runner. Every visible part is a box voxel (the same rule as
 * the other model tables); each design below is voxelized before export.
 *
 * Coordinates: metres, +Y up. The base flag parts are relative to the flag's
 * ground position. The backpack flag is relative to the carrier's back mount.
 */

export type FlagColorSlot =
  | 'pole'
  | 'cloth'
  | 'beacon'
  | 'pedestal'
  | 'backpackPole'
  | 'backpackCloth';

export interface FlagPart {
  shape: 'box';
  size: Vec3;
  at: Vec3;
  color: FlagColorSlot;
}

/** 4.2 m flagpole, 0.25 m voxels (one column of 17 boxes). */
export const FLAG_POLE_MODEL: FlagPart[] = voxelizeParts(
  [{ shape: 'cylinder', radius: 0.07, height: 4.2, at: [0, 2.1, 0], color: 'pole' }],
  0.25,
) as unknown as FlagPart[];

/** 1.6 m x 0.9 m banner, 0.3 m voxels. The group origin is the banner centre. */
export const FLAG_CLOTH_MODEL: FlagPart[] = voxelizeParts(
  [{ shape: 'box', size: [1.6, 0.9, 0.06], at: [0, 0, 0], color: 'cloth' }],
  0.3,
) as unknown as FlagPart[];

/** Glowing beacon cube on top of the pole, 0.18 m voxels. */
export const FLAG_BEACON_MODEL: FlagPart[] = voxelizeParts(
  [{ shape: 'box', size: [0.36, 0.36, 0.36], at: [0, 0, 0], color: 'beacon' }],
  0.18,
) as unknown as FlagPart[];

/** Round (voxel) base pedestal, 0.3 m voxels. Centre sits on the ground plane. */
export const FLAG_PEDESTAL_MODEL: FlagPart[] = voxelizeParts(
  [{ shape: 'cylinder', radius: 0.9, height: 0.3, at: [0, 0, 0], color: 'pedestal' }],
  0.3,
) as unknown as FlagPart[];

/** Pack flag: thin pole (0.25 m voxels) and a small cloth (0.15 m voxels). */
export const FLAG_BACKPACK_MODEL: FlagPart[] = [
  ...(voxelizeParts(
    [{ shape: 'cylinder', radius: 0.02, height: 1.0, at: [0, 0.5, 0], color: 'backpackPole' }],
    0.25,
  ) as unknown as FlagPart[]),
  ...(voxelizeParts(
    [{ shape: 'box', size: [0.02, 0.35, 0.45], at: [0, 0.75, 0.23], color: 'backpackCloth' }],
    0.15,
  ) as unknown as FlagPart[]),
];

/** One unit cube shared by every flag voxel; the instance matrix carries size. */
const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);
const MATERIAL_CACHE = new Map<string, THREE.Material>();

function flagMaterial(color: number, unlit: boolean): THREE.Material {
  const key = `${color}:${unlit ? 'basic' : 'lambert'}`;
  let material = MATERIAL_CACHE.get(key);
  if (!material) {
    // Unlit flag parts (the beacon glow) are display-ready colour art, so they
    // skip the filmic tone curve; the lit cloth and pole are shaded normally.
    material = unlit
      ? new THREE.MeshBasicMaterial({ color, toneMapped: false })
      : new THREE.MeshLambertMaterial({ color });
    MATERIAL_CACHE.set(key, material);
  }
  return material;
}

/**
 * Build one flag voxel group: one InstancedMesh per colour slot, so a whole
 * voxel flag is a couple of draw calls instead of one per box. Geometry and
 * materials are shared, so do not dispose them when the group is removed.
 */
export function buildFlagVoxels(
  parts: FlagPart[],
  colorOf: (slot: FlagColorSlot) => number,
  unlitSlots: FlagColorSlot[] = [],
): THREE.Group {
  const group = new THREE.Group();
  const bySlot = new Map<FlagColorSlot, FlagPart[]>();
  for (const part of parts) {
    if (!part || part.shape !== 'box') continue;
    let list = bySlot.get(part.color);
    if (!list) {
      list = [];
      bySlot.set(part.color, list);
    }
    list.push(part);
  }
  const position = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const quaternion = new THREE.Quaternion();
  const matrix = new THREE.Matrix4();
  for (const [slot, list] of bySlot) {
    const mesh = new THREE.InstancedMesh(
      UNIT_BOX,
      flagMaterial(colorOf(slot), unlitSlots.includes(slot)),
      list.length,
    );
    for (let i = 0; i < list.length; i++) {
      const part = list[i];
      position.set(part.at[0], part.at[1], part.at[2]);
      scale.set(part.size[0], part.size[1], part.size[2]);
      matrix.compose(position, quaternion, scale);
      mesh.setMatrixAt(i, matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.frustumCulled = false;
    group.add(mesh);
  }
  return group;
}

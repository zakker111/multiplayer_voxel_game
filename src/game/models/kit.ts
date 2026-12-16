import * as THREE from 'three';

/** A point or size in metres, [x, y, z], in the parent part's local space. */
export type Vec3 = [number, number, number];

/**
 * The primitives a model part can be made from. Every builder in this folder
 * reads the same three shapes, so moving a part or changing its size is always
 * the same small edit.
 */
export type GeometrySpec =
  | { shape: 'box'; size: Vec3 }
  | { shape: 'cylinder'; radius: number; height: number; segments?: number }
  | { shape: 'torus'; radius: number; tube: number; radialSegments?: number; tubularSegments?: number };

/** Where a part sits in its parent. `at` is always the part's centre. */
export interface Placement {
  at: Vec3;
  /** Euler rotation in radians, [x, y, z]. Omit for no rotation. */
  rot?: Vec3;
}

export function geometryOf(spec: GeometrySpec): THREE.BufferGeometry {
  switch (spec.shape) {
    case 'box':
      return new THREE.BoxGeometry(spec.size[0], spec.size[1], spec.size[2]);
    case 'cylinder':
      return new THREE.CylinderGeometry(spec.radius, spec.radius, spec.height, spec.segments ?? 10);
    case 'torus':
      return new THREE.TorusGeometry(spec.radius, spec.tube, spec.radialSegments ?? 8, spec.tubularSegments ?? 24);
  }
}

/** Short stable suffix used in batch keys, so equal parts share one draw call. */
export function geometryKey(spec: GeometrySpec): string {
  switch (spec.shape) {
    case 'box':
      return `${spec.size[0]}x${spec.size[1]}x${spec.size[2]}`;
    case 'cylinder':
      return `cyl-${spec.radius}x${spec.height}-${spec.segments ?? 10}`;
    case 'torus':
      return `torus-${spec.radius}x${spec.tube}-${spec.radialSegments ?? 8}x${spec.tubularSegments ?? 24}`;
  }
}

export function place(object: THREE.Object3D, spec: Placement): void {
  object.position.set(spec.at[0], spec.at[1], spec.at[2]);
  if (spec.rot) object.rotation.set(spec.rot[0], spec.rot[1], spec.rot[2]);
}

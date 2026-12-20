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

/** A missing, zero or broken extent still draws a small visible box. */
function extent(value: unknown, fallback = 0.25): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function boxSize(spec: unknown): [number, number, number] {
  const raw = (spec as { size?: unknown } | null | undefined)?.size;
  const list = Array.isArray(raw) ? raw : [];
  return [extent(list[0]), extent(list[1]), extent(list[2])];
}

export function geometryOf(spec: GeometrySpec): THREE.BufferGeometry {
  const raw = spec as unknown as { shape?: string; size?: unknown; radius?: unknown; height?: unknown; tube?: unknown; segments?: unknown; radialSegments?: unknown; tubularSegments?: unknown };
  switch (raw?.shape) {
    case 'box': {
      const [w, h, d] = boxSize(spec);
      return new THREE.BoxGeometry(w, h, d);
    }
    case 'cylinder':
      return new THREE.CylinderGeometry(
        extent(raw.radius, 0.2), extent(raw.radius, 0.2), extent(raw.height, 0.5),
        Math.max(3, Math.round(Number(raw.segments) || 10)),
      );
    case 'torus':
      return new THREE.TorusGeometry(
        extent(raw.radius, 0.25), extent(raw.tube, 0.07),
        Math.max(3, Math.round(Number(raw.radialSegments) || 8)),
        Math.max(3, Math.round(Number(raw.tubularSegments) || 24)),
      );
    default: {
      // A broken or unknown shape gets a visible 0.25 m box instead of a
      // missing mesh (geometryOf used to return undefined and abort the build).
      const [w, h, d] = boxSize(spec);
      return new THREE.BoxGeometry(w, h, d);
    }
  }
}

/** Short stable suffix used in batch keys, so equal parts share one draw call. */
export function geometryKey(spec: GeometrySpec): string {
  const raw = spec as unknown as { shape?: string; size?: unknown; radius?: unknown; height?: unknown; tube?: unknown; segments?: unknown; radialSegments?: unknown; tubularSegments?: unknown };
  switch (raw?.shape) {
    case 'box': {
      const [w, h, d] = boxSize(spec);
      return `${w}x${h}x${d}`;
    }
    case 'cylinder':
      return `cyl-${extent(raw.radius, 0.2)}x${extent(raw.height, 0.5)}-${Math.max(3, Math.round(Number(raw.segments) || 10))}`;
    case 'torus':
      return `torus-${extent(raw.radius, 0.25)}x${extent(raw.tube, 0.07)}-${Math.max(3, Math.round(Number(raw.radialSegments) || 8))}x${Math.max(3, Math.round(Number(raw.tubularSegments) || 24))}`;
    default: {
      const [w, h, d] = boxSize(spec);
      return `fallback-${w}x${h}x${d}`;
    }
  }
}

export function place(object: THREE.Object3D, spec: Placement): void {
  const at = Array.isArray(spec?.at) ? spec.at : [0, 0, 0];
  object.position.set(Number(at[0]) || 0, Number(at[1]) || 0, Number(at[2]) || 0);
  if (Array.isArray(spec?.rot)) object.rotation.set(Number(spec.rot[0]) || 0, Number(spec.rot[1]) || 0, Number(spec.rot[2]) || 0);
}

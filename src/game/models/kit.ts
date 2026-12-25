import * as THREE from 'three';

/** A point or size in metres, [x, y, z], in the parent part's local space. */
export type Vec3 = [number, number, number];

/**
 * The primitives a model part can be made from. Every builder in this folder
 * reads the same four shapes, so moving a part or changing its size is always
 * the same small edit.
 */
export type GeometrySpec =
  | { shape: 'box'; size: Vec3 }
  | { shape: 'sphere'; radius: number; segments?: number }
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

/** Return an own property from a lookup table, never a prototype member. */
export function ownValue<T>(table: object | undefined, key: unknown): T | undefined {
  if (!table || typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(table, key)) return undefined;
  return (table as Record<string, T>)[key];
}

/** Keep a hex colour finite and inside 24 bits; otherwise return undefined. */
export function finiteColor(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value & 0xffffff : undefined;
}

function boxSize(spec: unknown): [number, number, number] {
  const raw = (spec as { size?: unknown } | null | undefined)?.size;
  const list = Array.isArray(raw) ? raw : [];
  return [extent(list[0]), extent(list[1]), extent(list[2])];
}

type NormalizedGeometry =
  | { shape: 'box'; w: number; h: number; d: number }
  | { shape: 'sphere'; radius: number; segments: number }
  | { shape: 'cylinder'; radius: number; height: number; segments: number }
  | { shape: 'torus'; radius: number; tube: number; radialSegments: number; tubularSegments: number };

function normalizeGeometry(spec: unknown): NormalizedGeometry {
  const raw = (spec ?? {}) as { shape?: unknown; radius?: unknown; height?: unknown; tube?: unknown; segments?: unknown; radialSegments?: unknown; tubularSegments?: unknown };
  if (raw.shape === 'cylinder') {
    return {
      shape: 'cylinder',
      radius: extent(raw.radius, 0.2),
      height: extent(raw.height, 0.5),
      segments: Math.max(3, Math.round(Number(raw.segments) || 10)),
    };
  }
  if (raw.shape === 'sphere') {
    return {
      shape: 'sphere',
      radius: extent(raw.radius, 0.3),
      segments: Math.max(6, Math.round(Number(raw.segments) || 16)),
    };
  }
  if (raw.shape === 'torus') {
    return {
      shape: 'torus',
      radius: extent(raw.radius, 0.25),
      tube: extent(raw.tube, 0.07),
      radialSegments: Math.max(3, Math.round(Number(raw.radialSegments) || 8)),
      tubularSegments: Math.max(3, Math.round(Number(raw.tubularSegments) || 24)),
    };
  }
  // A broken or unknown shape gets a visible 0.25 m box instead of a missing mesh.
  const [w, h, d] = boxSize(spec);
  return { shape: 'box', w, h, d };
}

export function geometryOf(spec: GeometrySpec): THREE.BufferGeometry {
  const g = normalizeGeometry(spec);
  if (g.shape === 'cylinder') return new THREE.CylinderGeometry(g.radius, g.radius, g.height, g.segments);
  if (g.shape === 'sphere') return new THREE.SphereGeometry(g.radius, g.segments, Math.max(4, Math.round(g.segments / 2)));
  if (g.shape === 'torus') return new THREE.TorusGeometry(g.radius, g.tube, g.radialSegments, g.tubularSegments);
  return new THREE.BoxGeometry(g.w, g.h, g.d);
}

/** Short stable suffix used in batch keys, so equal parts share one draw call. */
export function geometryKey(spec: GeometrySpec): string {
  const g = normalizeGeometry(spec);
  if (g.shape === 'cylinder') return `cyl-${g.radius}x${g.height}-${g.segments}`;
  if (g.shape === 'sphere') return `sphere-${g.radius}-${g.segments}`;
  if (g.shape === 'torus') return `torus-${g.radius}x${g.tube}-${g.radialSegments}x${g.tubularSegments}`;
  return `${g.w}x${g.h}x${g.d}`;
}

export function place(object: THREE.Object3D, spec: Placement): void {
  const at = Array.isArray(spec?.at) ? spec.at : [0, 0, 0];
  object.position.set(Number(at[0]) || 0, Number(at[1]) || 0, Number(at[2]) || 0);
  if (Array.isArray(spec?.rot)) object.rotation.set(Number(spec.rot[0]) || 0, Number(spec.rot[1]) || 0, Number(spec.rot[2]) || 0);
}

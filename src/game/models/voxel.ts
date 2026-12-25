import type { Vec3 } from './kit';

/**
 * Voxel conversion for model parts.
 *
 * Every model table in this folder is drawn from small box voxels. A voxel
 * grid keeps the exact outer size of the source part: each axis gets
 * `round(extent / voxel)` cells, and the cell size is the extent divided by
 * that count. The outer bounds of the model stay the same, while the inside is
 * split into many small cubes that the editor can edit one by one.
 */

type VoxelPart<T> = T & { shape: 'box'; size: Vec3; at: Vec3 };

function round6(value: number): number {
  return Math.round(value * 1000000) / 1000000;
}

function finite(value: unknown, fallback: number): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function axisCount(extent: number, voxel: number): number {
  return Math.max(1, Math.round(Math.abs(extent) / voxel));
}

/** Expand a design part's `repeat` into separate parts with no repeat field. */
function expandRepeat<T extends Record<string, any>>(part: T): T[] {
  const repeat = part.repeat;
  if (!repeat || typeof repeat !== 'object') return [part];
  const count = Math.max(0, Math.min(64, Math.round(finite(repeat.count, 1))));
  if (count === 0) return [];
  const base: Record<string, any> = { ...part };
  delete base.repeat;
  if (count === 1) return [base as T];
  const at = Array.isArray(part.at) ? part.at : [0, 0, 0];
  const step = Array.isArray(repeat.step) ? repeat.step : [0, 0, 0];
  const out: T[] = [];
  for (let i = 0; i < count; i++) {
    out.push({
      ...base,
      at: [
        round6(finite(at[0], 0) + finite(step[0], 0) * i),
        round6(finite(at[1], 0) + finite(step[1], 0) * i),
        round6(finite(at[2], 0) + finite(step[2], 0) * i),
      ],
    } as unknown as T);
  }
  return out;
}

function boxSizeOf(part: Record<string, any>): Vec3 {
  if (part.shape === 'sphere') {
    const radius = Math.max(0.0005, Math.abs(finite(part.radius, 0.3)));
    return [round6(radius * 2), round6(radius * 2), round6(radius * 2)];
  }
  if (part.shape === 'cylinder') {
    const radius = Math.max(0.0005, Math.abs(finite(part.radius, 0.2)));
    const height = Math.max(0.0005, Math.abs(finite(part.height, 0.5)));
    return [round6(radius * 2), round6(height), round6(radius * 2)];
  }
  if (part.shape === 'torus') {
    const radius = Math.max(0.0005, Math.abs(finite(part.radius, 0.25)));
    const tube = Math.max(0.0005, Math.abs(finite(part.tube, 0.07)));
    const outer = radius + tube;
    return [round6(outer * 2), round6(outer * 2), round6(tube * 2)];
  }
  const raw = Array.isArray(part.size) ? part.size : [0.4, 0.4, 0.4];
  return [
    round6(Math.max(0.0005, Math.abs(finite(raw[0], 0.4)))),
    round6(Math.max(0.0005, Math.abs(finite(raw[1], 0.4)))),
    round6(Math.max(0.0005, Math.abs(finite(raw[2], 0.4)))),
  ];
}

/** Saved round parts become box voxels. A 0.1 m cell keeps small parts
 *  light; a part more than 12 cells across its longest side gets a larger
 *  cell, so the voxel count stays small. */
const ROUND_CELL = 0.1;
const ROUND_MAX_CELLS = 12;

/**
 * Make saved/legacy parts safe for the voxel rule: expand repeat copies, split
 * every saved sphere, cylinder and torus into small box voxels that keep the
 * round shape, and turn plain boxes into box voxels with the same outer bounds.
 */
export function normalizeVoxelParts<T extends Record<string, any>>(parts: T[]): VoxelPart<T>[] {
  const out: VoxelPart<T>[] = [];
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    for (const copy of expandRepeat(part)) {
      if (!copy || typeof copy !== 'object') continue;
      if (copy.shape === 'sphere' || copy.shape === 'cylinder' || copy.shape === 'torus') {
        const longest = Math.max(...boxSizeOf(copy));
        out.push(...voxelizePart(copy, Math.max(ROUND_CELL, longest / ROUND_MAX_CELLS)));
        continue;
      }
      const next: Record<string, any> = { ...copy, shape: 'box', size: boxSizeOf(copy) };
      const at = Array.isArray(copy.at) ? copy.at : [0, 0, 0];
      next.at = [round6(finite(at[0], 0)), round6(finite(at[1], 0)), round6(finite(at[2], 0))];
      delete next.radius;
      delete next.height;
      delete next.tube;
      delete next.segments;
      delete next.radialSegments;
      delete next.tubularSegments;
      delete next.repeat;
      out.push(next as VoxelPart<T>);
    }
  }
  return out;
}

/** Rotate a local offset with the same XYZ Euler order that Three.js uses. */
function rotateOffset(offset: Vec3, rot?: Vec3): Vec3 {
  if (!Array.isArray(rot)) return offset;
  const x = finite(rot[0], 0), y = finite(rot[1], 0), z = finite(rot[2], 0);
  if (x === 0 && y === 0 && z === 0) return offset;
  const c1 = Math.cos(x), s1 = Math.sin(x);
  const c2 = Math.cos(y), s2 = Math.sin(y);
  const c3 = Math.cos(z), s3 = Math.sin(z);
  const [px, py, pz] = offset;
  return [
    c2 * c3 * px - c2 * s3 * py + s2 * pz,
    (c1 * s3 + s1 * s2 * c3) * px + (c1 * c3 - s1 * s2 * s3) * py - s1 * c2 * pz,
    (s1 * s3 - c1 * s2 * c3) * px + (s1 * c3 + c1 * s2 * s3) * py + c1 * c2 * pz,
  ];
}

function voxelCopy<T extends Record<string, any>>(
  part: T,
  size: Vec3,
  localOffset: Vec3,
  keepName: boolean,
): VoxelPart<T> {
  const at = Array.isArray(part.at) ? part.at : [0, 0, 0];
  const rotated = rotateOffset(localOffset, part.rot);
  const out: Record<string, any> = {
    ...part,
    shape: 'box',
    size: [round6(size[0]), round6(size[1]), round6(size[2])],
    at: [
      round6(finite(at[0], 0) + rotated[0]),
      round6(finite(at[1], 0) + rotated[1]),
      round6(finite(at[2], 0) + rotated[2]),
    ],
  };
  delete out.radius;
  delete out.height;
  delete out.tube;
  delete out.segments;
  delete out.radialSegments;
  delete out.tubularSegments;
  if (!keepName) delete out.name;
  return out as VoxelPart<T>;
}

/** Convert one source part (box, sphere, cylinder or torus) into box voxels. */
export function voxelizePart<T extends Record<string, any>>(part: T, voxel: number): VoxelPart<T>[] {
  if (!part || typeof part !== 'object') return [];
  const copies = expandRepeat(part);
  if (copies.length === 0) return [];
  if (copies.length > 1 || copies[0] !== part) {
    const out: VoxelPart<T>[] = [];
    for (const copy of copies) out.push(...voxelizePart(copy, voxel));
    return out;
  }
  const cell = Math.max(0.0001, Math.abs(finite(voxel, 0.1)) || 0.1);
  const out: VoxelPart<T>[] = [];

  if (part.shape === 'sphere') {
    const radius = Math.max(0.0005, Math.abs(finite(part.radius, 0.3)));
    const diameter = radius * 2;
    const n = axisCount(diameter, cell);
    const size: Vec3 = [diameter / n, diameter / n, diameter / n];
    let first = true;
    for (let i = 0; i < n; i++) {
      const px = ((i + 0.5) / n - 0.5) * diameter;
      for (let j = 0; j < n; j++) {
        const py = ((j + 0.5) / n - 0.5) * diameter;
        for (let k = 0; k < n; k++) {
          const pz = ((k + 0.5) / n - 0.5) * diameter;
          if (px * px + py * py + pz * pz > radius * radius + 1e-9) continue;
          out.push(voxelCopy(part, size, [px, py, pz], first));
          first = false;
        }
      }
    }
    return out;
  }

  if (part.shape === 'cylinder') {
    const radius = Math.max(0.0005, Math.abs(finite(part.radius, 0.2)));
    const height = Math.max(0.0005, Math.abs(finite(part.height, 0.5)));
    const diameter = radius * 2;
    const nx = axisCount(diameter, cell);
    const ny = axisCount(height, cell);
    const nz = axisCount(diameter, cell);
    const size: Vec3 = [diameter / nx, height / ny, diameter / nz];
    let first = true;
    for (let i = 0; i < nx; i++) {
      const px = ((i + 0.5) / nx - 0.5) * diameter;
      for (let k = 0; k < nz; k++) {
        const pz = ((k + 0.5) / nz - 0.5) * diameter;
        if (px * px + pz * pz > radius * radius + 1e-9) continue;
        for (let j = 0; j < ny; j++) {
          const py = ((j + 0.5) / ny - 0.5) * height;
          out.push(voxelCopy(part, size, [px, py, pz], first));
          first = false;
        }
      }
    }
    return out;
  }

  if (part.shape === 'torus') {
    const radius = Math.max(0.0005, Math.abs(finite(part.radius, 0.25)));
    const tube = Math.max(0.0005, Math.abs(finite(part.tube, 0.07)));
    const outer = radius + tube;
    const span = outer * 2;
    const thickness = tube * 2;
    const nx = axisCount(span, cell);
    const ny = axisCount(span, cell);
    const nz = axisCount(thickness, cell);
    const size: Vec3 = [span / nx, span / ny, thickness / nz];
    let first = true;
    for (let i = 0; i < nx; i++) {
      const px = ((i + 0.5) / nx - 0.5) * span;
      for (let j = 0; j < ny; j++) {
        const py = ((j + 0.5) / ny - 0.5) * span;
        const ring = Math.hypot(px, py) - radius;
        for (let k = 0; k < nz; k++) {
          const pz = ((k + 0.5) / nz - 0.5) * thickness;
          if (ring * ring + pz * pz > tube * tube + 1e-9) continue;
          out.push(voxelCopy(part, size, [px, py, pz], first));
          first = false;
        }
      }
    }
    return out;
  }

  // Box (and fallback for a plain shape): split the exact size into cells.
  const rawSize = Array.isArray(part.size) ? part.size : [cell, cell, cell];
  const sx = Math.max(0.0005, Math.abs(finite(rawSize[0], cell)));
  const sy = Math.max(0.0005, Math.abs(finite(rawSize[1], cell)));
  const sz = Math.max(0.0005, Math.abs(finite(rawSize[2], cell)));
  const nx = axisCount(sx, cell);
  const ny = axisCount(sy, cell);
  const nz = axisCount(sz, cell);
  const size: Vec3 = [sx / nx, sy / ny, sz / nz];
  let first = true;
  for (let i = 0; i < nx; i++) {
    const px = ((i + 0.5) / nx - 0.5) * sx;
    for (let j = 0; j < ny; j++) {
      const py = ((j + 0.5) / ny - 0.5) * sy;
      for (let k = 0; k < nz; k++) {
        const pz = ((k + 0.5) / nz - 0.5) * sz;
        out.push(voxelCopy(part, size, [px, py, pz], first));
        first = false;
      }
    }
  }
  return out;
}

/** Convert a list of source parts into a flat list of box voxels. */
export function voxelizeParts<T extends Record<string, any>>(parts: T[], voxel: number): VoxelPart<T>[] {
  const out: VoxelPart<T>[] = [];
  for (const part of parts) out.push(...voxelizePart(part, voxel));
  return out;
}

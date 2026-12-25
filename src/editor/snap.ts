export type Vec3 = [number, number, number];

export interface PartBounds {
  min: Vec3;
  max: Vec3;
}

export function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

function finite(value: unknown, fallback: number): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function atOf(part: Record<string, any> | undefined): Vec3 {
  const at = Array.isArray(part?.at) ? part!.at : [0, 0, 0];
  return [finite(at[0], 0), finite(at[1], 0), finite(at[2], 0)];
}

export function halfExtents(part: Record<string, any> | undefined): Vec3 {
  if (!part) return [0.2, 0.2, 0.2];
  if (part.shape === 'sphere') {
    const radius = Math.max(0.005, Math.abs(finite(part.radius, 0.3)));
    return [radius, radius, radius];
  }
  if (part.shape === 'cylinder') {
    const radius = Math.max(0.005, Math.abs(finite(part.radius, 0.2)));
    return [radius, Math.max(0.005, Math.abs(finite(part.height, 0.5)) / 2), radius];
  }
  if (part.shape === 'torus') {
    const radius = Math.max(0.005, Math.abs(finite(part.radius, 0.25)));
    const tube = Math.max(0.005, Math.abs(finite(part.tube, 0.07)));
    return [radius + tube, radius + tube, tube];
  }
  const size = Array.isArray(part.size) ? part.size : [0.4, 0.4, 0.4];
  return [
    Math.max(0.005, Math.abs(finite(size[0], 0.4))) / 2,
    Math.max(0.005, Math.abs(finite(size[1], 0.4))) / 2,
    Math.max(0.005, Math.abs(finite(size[2], 0.4))) / 2,
  ];
}

/** Local offset from the model root to this part's own `at` position, following attach names. */
export function attachOffset(parts: Record<string, any>[], index: number): Vec3 {
  const offset: Vec3 = [0, 0, 0];
  let part = parts[index];
  let guard = 0;
  while (part && typeof part.attach === 'string' && guard++ < 32) {
    const parentIndex = parts.findIndex(item => item && item.name === part.attach);
    if (parentIndex < 0) break;
    const parent = parts[parentIndex];
    const parentAt = atOf(parent);
    offset[0] += parentAt[0];
    offset[1] += parentAt[1];
    offset[2] += parentAt[2];
    part = parent;
  }
  return offset.map(round4) as Vec3;
}

export function effectiveCenter(parts: Record<string, any>[], index: number): Vec3 {
  const at = atOf(parts[index]);
  const offset = attachOffset(parts, index);
  return [round4(at[0] + offset[0]), round4(at[1] + offset[1]), round4(at[2] + offset[2])];
}

export function boundsAt(part: Record<string, any> | undefined, center: Vec3): PartBounds {
  const half = halfExtents(part);
  return {
    min: [center[0] - half[0], center[1] - half[1], center[2] - half[2]],
    max: [center[0] + half[0], center[1] + half[1], center[2] + half[2]],
  };
}

function intervalGap(aMin: number, aMax: number, bMin: number, bMax: number): number {
  return Math.max(0, Math.max(bMin - aMax, aMin - bMax));
}

/**
 * Snap a root-space position to the grid and to flush faces or centers of nearby voxels.
 * The voxel moves to the nearest snap within the snap distance on each axis.
 */
export function snapRootPosition(
  parts: Record<string, any>[],
  index: number,
  targetRoot: Vec3,
  step: number,
  threshold?: number,
  options: { ground?: boolean } = {},
): Vec3 {
  const grid = Math.max(0.001, step || 0.05);
  const snapped: Vec3 = [
    round4(Math.round(targetRoot[0] / grid) * grid),
    round4(Math.round(targetRoot[1] / grid) * grid),
    round4(Math.round(targetRoot[2] / grid) * grid),
  ];
  const part = parts[index];
  if (!part) return snapped;

  const myHalf = halfExtents(part);
  const myBounds = boundsAt(part, snapped);
  const limit = Math.max(0.01, threshold ?? Math.max(0.12, grid * 1.25));
  const proximity = Math.max(0.25, grid * 1.5);
  const candidates: [number[], number[], number[]] = [[], [], []];
  // Rest on the ground plane (y = 0). Held models such as guns and tools have
  // no ground under them, so they opt out: a sight would fall to the gun floor.
  if (options.ground !== false) candidates[1].push(myHalf[1]);

  for (let otherIndex = 0; otherIndex < parts.length; otherIndex++) {
    if (otherIndex === index) continue;
    const other = parts[otherIndex];
    if (!other || typeof other !== 'object' || typeof other.shape !== 'string') continue;
    const otherCenter = effectiveCenter(parts, otherIndex);
    const otherBounds = boundsAt(other, otherCenter);
    for (let axis = 0; axis < 3; axis++) {
      let near = true;
      for (let check = 0; check < 3; check++) {
        if (check === axis) continue;
        const gap = intervalGap(
          myBounds.min[check], myBounds.max[check],
          otherBounds.min[check], otherBounds.max[check],
        );
        if (gap > proximity) { near = false; break; }
      }
      if (!near) continue;
      // Place my max against other's min, my min against other's max, or line up centers.
      candidates[axis].push(
        otherBounds.min[axis] - myHalf[axis],
        otherBounds.max[axis] + myHalf[axis],
        (otherBounds.min[axis] + otherBounds.max[axis]) / 2,
      );
    }
  }

  const result: Vec3 = [...snapped];
  for (let axis = 0; axis < 3; axis++) {
    let best = snapped[axis];
    let bestDistance = limit + 0.0001;
    for (const candidate of candidates[axis]) {
      const distance = Math.abs(candidate - snapped[axis]);
      if (distance < bestDistance) {
        bestDistance = distance;
        best = candidate;
      }
    }
    result[axis] = round4(best);
  }
  return result;
}

/** Root-space position for a new voxel: on top of the selected voxel, or on the ground. */
export function placeNewVoxel(
  parts: Record<string, any>[],
  selectedIndex: number | null,
  newPart: Record<string, any>,
): Vec3 {
  const half = halfExtents(newPart);
  if (selectedIndex !== null && parts[selectedIndex]) {
    const selected = parts[selectedIndex];
    const center = effectiveCenter(parts, selectedIndex);
    const selectedHalf = halfExtents(selected);
    return [
      round4(center[0]),
      round4(center[1] + selectedHalf[1] + half[1]),
      round4(center[2]),
    ];
  }
  return [0, round4(half[1]), 0];
}

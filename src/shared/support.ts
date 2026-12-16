import { GROUND_LEVEL, VOXEL_AIR, VOXEL_BUILT } from './types';

/** How far a voxel may sit from natural ground and still count as standing.
 *  The same reach answers both questions — may this cell be filled, and does it
 *  hold when its neighbour goes — so a block the player is allowed to place is
 *  never one the next blast would immediately drop. A structure taller or longer
 *  than the reach falls as one piece. */
export const SUPPORT_REACH = 12;

/** Cell type at a coordinate, `VOXEL_AIR` for air and for out of the world. */
export type CellTypeAt = (x: number, y: number, z: number) => number;

/** Visited/collapse keys. Both worlds and the network changes use this format,
 *  and `collapseDisconnected` reads cells back out of it. */
export const cellKeyString = (x: number, y: number, z: number): string => `${x},${y},${z}`;

/** Numeric key for the internal walks. Coordinates sit in a small bounded
 *  world, so one integer avoids allocating a string per visited cell. */
const cellKeyNumber = (x: number, y: number, z: number): number =>
  ((x + 512) * 4096 + (y + 512)) * 4096 + (z + 512);

const NEIGHBOURS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
];

/** Is there a path of solid cells from (x,y,z) to natural ground within
 *  `SUPPORT_REACH` steps?
 *
 *  Only terrain at or below GROUND_LEVEL is ground: a built block standing at
 *  the surface plane over a hole is not holding itself up, so whatever is
 *  stacked on it has to come down. This is the support and collapse rule both
 *  worlds run; the client mirrors it so its build preview never offers a cell
 *  the server refuses. */
export function hasSupport(
  x: number, y: number, z: number, typeAt: CellTypeAt,
  memo?: Map<number, boolean>,
): boolean {
  const startKey = cellKeyNumber(x, y, z);
  const cached = memo?.get(startKey);
  if (cached !== undefined) return cached;
  const visited = new Set<number>([startKey]);
  // Flat x, y, z, distance quadruples with a moving head: no per-cell object,
  // and no array shift (which made a long walk quadratic).
  const queue: number[] = [x, y, z, 0];

  for (let head = 0; head < queue.length; head += 4) {
    const cx = queue[head];
    const cy = queue[head + 1];
    const cz = queue[head + 2];
    const dist = queue[head + 3];

    if (cy <= GROUND_LEVEL) {
      const type = typeAt(cx, cy, cz);
      if (type !== VOXEL_AIR && type !== VOXEL_BUILT) {
        memo?.set(startKey, true);
        return true;
      }
    }

    if (dist >= SUPPORT_REACH) continue;

    for (const [dx, dy, dz] of NEIGHBOURS) {
      const nx = cx + dx;
      const ny = cy + dy;
      const nz = cz + dz;
      const key = cellKeyNumber(nx, ny, nz);
      if (visited.has(key)) continue;
      if (typeAt(nx, ny, nz) === VOXEL_AIR) continue;

      visited.add(key);
      queue.push(nx, ny, nz, dist + 1);
    }
  }

  memo?.set(startKey, false);
  return false;
}

/** Collect the unsupported component reachable from (x,y,z), as cell keys, into
 *  `out`; `checked` is shared with the caller so one collapse never walks a
 *  cell twice.
 *
 *  The walk stops at the first neighbour that still reaches the ground: a beam
 *  that lost one pillar must not carry the collapse through the pillar that is
 *  still standing, and from there into the terrain under it.
 *
 *  `isProtected` marks cells a collapse may not take (the server's workshop
 *  pads); it does not affect what counts as support. */
export function collectUnsupported(
  x: number,
  y: number,
  z: number,
  typeAt: CellTypeAt,
  isProtected: ((x: number, z: number) => boolean) | undefined,
  out: string[],
  checked: Set<string>,
  supportMemo?: Map<number, boolean>,
): void {
  const queue: number[] = [x, y, z];
  checked.add(cellKeyString(x, y, z));

  for (let head = 0; head < queue.length; head += 3) {
    const cx = queue[head];
    const cy = queue[head + 1];
    const cz = queue[head + 2];
    out.push(cellKeyString(cx, cy, cz));

    for (const [dx, dy, dz] of NEIGHBOURS) {
      const nx = cx + dx;
      const ny = cy + dy;
      const nz = cz + dz;
      const key = cellKeyString(nx, ny, nz);
      if (checked.has(key)) continue;
      if (typeAt(nx, ny, nz) === VOXEL_AIR) continue;
      if (isProtected && isProtected(nx, nz)) continue;

      checked.add(key);
      if (!hasSupport(nx, ny, nz, typeAt, supportMemo)) queue.push(nx, ny, nz);
    }
  }
}

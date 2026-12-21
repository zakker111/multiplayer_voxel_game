import { GROUND_LEVEL, VOXEL_AIR, VOXEL_BUILT } from './types';

/** How far a voxel may sit from natural ground and still count as standing.
 *  The same reach answers both questions — may this cell be filled, and does it
 *  hold when its neighbour goes — so a block the player is allowed to place is
 *  never one the next blast would immediately drop. A structure taller or longer
 *  than the reach falls as one piece. */
export const SUPPORT_REACH = 12;

/** Cell type at a coordinate, `VOXEL_AIR` for air and for out of the world. */
export type CellTypeAt = (x: number, y: number, z: number) => number;

/** Numeric key for the internal walks and edit sets. Coordinates sit in a
 *  bounded world (up to 1280 wide, a small y range), so one integer avoids
 *  allocating a string per visited cell. The 1024 offsets and base 2048 keep
 *  every map coordinate in range, including negative ones. */
export const cellKeyNumber = (x: number, y: number, z: number): number =>
  ((x + 1024) * 2048 + (y + 1024)) * 2048 + (z + 1024);

/** Decode a key made by `cellKeyNumber` back into its cell coordinates. */
export function unkeyCell(key: number): { x: number; y: number; z: number } {
  const z = (key % 2048) - 1024;
  const rest = Math.floor(key / 2048);
  const y = (rest % 2048) - 1024;
  const x = Math.floor(rest / 2048) - 1024;
  return { x, y, z };
}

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

/** Collect the unsupported component reachable from (x,y,z) into `out` as flat
 *  x, y, z triples; `checked` is shared with the caller so one collapse never
 *  walks a cell twice. Numeric keys keep the hot walk allocation-free.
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
  out: number[],
  checked: Set<number>,
  supportMemo?: Map<number, boolean>,
): void {
  const queue: number[] = [x, y, z];
  checked.add(cellKeyNumber(x, y, z));

  for (let head = 0; head < queue.length; head += 3) {
    const cx = queue[head];
    const cy = queue[head + 1];
    const cz = queue[head + 2];
    out.push(cx, cy, cz);

    for (const [dx, dy, dz] of NEIGHBOURS) {
      const nx = cx + dx;
      const ny = cy + dy;
      const nz = cz + dz;
      const key = cellKeyNumber(nx, ny, nz);
      if (checked.has(key)) continue;
      if (typeAt(nx, ny, nz) === VOXEL_AIR) continue;
      if (isProtected && isProtected(nx, nz)) continue;

      checked.add(key);
      if (!hasSupport(nx, ny, nz, typeAt, supportMemo)) queue.push(nx, ny, nz);
    }
  }
}

/** Add every unsupported component that touches one removed cell, checking its
 *  six neighbours. Both worlds call this for each broken cell of a dig or a
 *  blast; the shared `checked` set and support memo keep a batch to one walk. */
export function collectUnsupportedAround(
  x: number,
  y: number,
  z: number,
  typeAt: CellTypeAt,
  isProtected: ((x: number, z: number) => boolean) | undefined,
  out: number[],
  checked: Set<number>,
  supportMemo?: Map<number, boolean>,
): void {
  for (const [dx, dy, dz] of NEIGHBOURS) {
    const nx = x + dx;
    const ny = y + dy;
    const nz = z + dz;
    if (typeAt(nx, ny, nz) === VOXEL_AIR) continue;
    if (isProtected && isProtected(nx, nz)) continue;
    const key = cellKeyNumber(nx, ny, nz);
    if (checked.has(key)) continue;
    // A neighbour that still reaches the ground stays, and stops the walk
    // there: the unsupported part comes down, not the pillar holding it up.
    if (!hasSupport(nx, ny, nz, typeAt, supportMemo)) {
      collectUnsupported(nx, ny, nz, typeAt, isProtected, out, checked, supportMemo);
    }
  }
}

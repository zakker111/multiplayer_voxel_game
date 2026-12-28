import {
  WORLD_SIZE,
  WORLD_HALF,
  GROUND_LEVEL,
  WORLD_FLOOR_Y,
  MAX_BUILD_UP,
  MAX_DIG_DOWN,
  VOXEL_AIR,
  VOXEL_DIRT,
  VOXEL_STONE,
  VOXEL_GRASS,
  VOXEL_BUILT,
  VOXEL_MAX_DURABILITY,
  VOXEL_DURABILITY_EPSILON,
  Position,
  VoxelChange,
  isWorkshopProtectedCell,
  WORKSHOP_CENTERS,
} from '../shared/types';
import { collectUnsupportedAround, hasSupport, type CellTypeAt } from '../shared/support';

interface VoxelData {
  type: number;
  durability: number;
}

/** Vertical window the server stores. Terrain spans 0..GROUND_LEVEL, building is
 *  capped at GROUND_LEVEL + MAX_BUILD_UP and digging at GROUND_LEVEL -
 *  MAX_DIG_DOWN, so this window covers every legal cell with margin to spare
 *  while the array stays one byte per cell. */
const WORLD_MIN_Y = GROUND_LEVEL - MAX_DIG_DOWN - 8;
const WORLD_MAX_Y = GROUND_LEVEL + MAX_BUILD_UP + 8;
const WORLD_LAYERS = WORLD_MAX_Y - WORLD_MIN_Y + 1;

export class ServerWorld {
  /** Block type per cell, 0 = air. One flat array instead of a Map entry per
   *  solid voxel: the old chunk maps cost ~115 bytes per voxel (2.2M of them,
   *  ~244 MB of heap), this is one byte per cell (~15 MB) and faster to read. */
  private readonly types = new Uint8Array(WORLD_SIZE * WORLD_SIZE * WORLD_LAYERS);
  /** Live voxel records for cells that have been written (built, mined or
   *  damaged), keyed by cell index. Untouched terrain lives in `types` alone at
   *  VOXEL_MAX_DURABILITY, so this holds thousands of entries, not 2.2M — and
   *  because these are the same objects `getVoxel` hands out, a caller holding
   *  a block still sees later chip damage on it. */
  private readonly voxelObjects = new Map<number, VoxelData>();
  /** Shared read-only records for untouched terrain, one per type, so a
   *  getVoxel read on plain ground allocates nothing. Writes always replace or
   *  update a voxelObjects entry, never these. */
  private readonly pristineVoxels = new Map<number, VoxelData>();
  /** Highest solid y per map column, or below WORLD_MIN_Y when the column is
   *  empty. Terrain is a filled column plus a few edits, so this answers the
   *  ground and vehicle queries without a vertical scan. Kept current by
   *  generateTerrain and setVoxel (the only writers of `types` that persist). */
  private readonly columnTop = new Int16Array(WORLD_SIZE * WORLD_SIZE);
  private readonly modifiedVoxels = new Map<number, VoxelChange>();
  private isGeneratingTerrain: boolean = false;
  public serverTime: number = 0;

  constructor() {
    this.buildTerrain();
    console.log('Server world initialized');
  }

  /** The pristine map: procedural terrain plus the levelled workshop pads.
   *  Boot and the between-rounds reset both go through here. */
  private buildTerrain(): void {
    this.isGeneratingTerrain = true;
    this.generateTerrain();
    this.levelWorkshopSites();
    this.isGeneratingTerrain = false;
  }

  updateTime(dt: number): void {
    this.serverTime += dt;
  }

  /** Rebuild the map from the pristine procedural pass. Called when a round
   *  ends: every account's builds, every crater and every chipped block lives in
   *  `types`/`voxelObjects`, so clearing both and re-running generation gives
   *  the next round the same map the server booted with — while the process,
   *  its sockets and every connected session stay up. */
  resetTerrain(): void {
    this.types.fill(VOXEL_AIR);
    this.voxelObjects.clear();
    this.modifiedVoxels.clear();
    this.buildTerrain();
  }

  /** Flat index into `types`, or -1 for a cell outside the stored window. */
  private indexOf(x: number, y: number, z: number): number {
    if (!Number.isInteger(x) || !Number.isInteger(y) || !Number.isInteger(z)) return -1;
    if (y < WORLD_MIN_Y || y > WORLD_MAX_Y) return -1;
    const ix = x + WORLD_HALF;
    const iz = z + WORLD_HALF;
    if (ix < 0 || ix >= WORLD_SIZE || iz < 0 || iz >= WORLD_SIZE) return -1;
    return ((y - WORLD_MIN_Y) * WORLD_SIZE + iz) * WORLD_SIZE + ix;
  }

  private generateTerrain(): void {
    const half = WORLD_SIZE / 2;
    // The map is 640x640 with a solid underground down to WORLD_FLOOR_Y (~17M
    // cells), so a setVoxel() call per cell made construction slow. Untouched
    // terrain has no live record anyway: write the column straight into the
    // packed array, one stride hop per layer.
    const stride = WORLD_SIZE * WORLD_SIZE;

    for (let x = -half; x < half; x++) {
      for (let z = -half; z < half; z++) {
        const height = GROUND_LEVEL + Math.floor(Math.sin(x * 0.1) * Math.cos(z * 0.1) * 2);
        const base = this.indexOf(x, WORLD_FLOOR_Y, z);
        if (base < 0) continue;
        this.columnTop[(z + half) * WORLD_SIZE + (x + half)] = height;

        for (let y = WORLD_FLOOR_Y; y <= height; y++) {
          const type = y === height ? VOXEL_GRASS : y >= height - 2 ? VOXEL_DIRT : VOXEL_STONE;
          this.types[base + (y - WORLD_FLOOR_Y) * stride] = type;
        }
      }
    }

    console.log('Terrain generated');
  }

  /** A flat, immutable floor for the workshop and its future vehicle pad.
   *  Record changes so clients with the original procedural terrain receive it. */
  private levelWorkshopSites(): void {
    for (const center of Object.values(WORKSHOP_CENTERS)) {
      for (let x = center.x - 5; x <= center.x + 17; x++) {
        for (let z = center.z - 7; z <= center.z + 7; z++) {
          for (let y = GROUND_LEVEL - 1; y <= GROUND_LEVEL + 2; y++) {
            const desired = y < GROUND_LEVEL ? VOXEL_DIRT : y === GROUND_LEVEL ? VOXEL_GRASS : VOXEL_AIR;
            const existing = this.getVoxel(x, y, z);
            if ((existing?.type ?? VOXEL_AIR) === desired) continue;
            const durability = desired === VOXEL_AIR ? 0 : VOXEL_MAX_DURABILITY;
            this.setVoxel(x, y, z, desired, durability);
            const index = this.indexOf(x, y, z);
            if (index >= 0) this.modifiedVoxels.set(index, { x, y, z, type: desired, durability });
          }
        }
      }
    }
  }

  getVoxel(x: number, y: number, z: number): VoxelData | null {
    const index = this.indexOf(x, y, z);
    if (index < 0) return null;
    const type = this.types[index];
    if (type === VOXEL_AIR) return null;
    // A written cell returns its live record; untouched terrain is a shared
    // full-durability snapshot (nothing can chip it without first creating a
    // record). Callers only read the record; writes go through setVoxel or
    // damageVoxel.
    const live = this.voxelObjects.get(index);
    if (live) return live;
    let pristine = this.pristineVoxels.get(type);
    if (!pristine) {
      pristine = Object.freeze({ type, durability: VOXEL_MAX_DURABILITY });
      this.pristineVoxels.set(type, pristine);
    }
    return pristine;
  }

  /** Block type at a cell, or VOXEL_AIR when empty or out of bounds. The
   *  allocation-free read for callers that only need the type. */
  getType(x: number, y: number, z: number): number {
    const index = this.indexOf(x, y, z);
    return index < 0 ? VOXEL_AIR : this.types[index];
  }

  setVoxel(x: number, y: number, z: number, type: number, durability: number = VOXEL_MAX_DURABILITY): void {
    if (!this.isGeneratingTerrain && isWorkshopProtectedCell(x, z)) return;
    const index = this.indexOf(x, y, z);
    if (index < 0) return;

    this.types[index] = type;
    const col = (z + WORLD_HALF) * WORLD_SIZE + (x + WORLD_HALF);
    if (type !== VOXEL_AIR) {
      if (y > this.columnTop[col]) this.columnTop[col] = y;
    } else if (y === this.columnTop[col]) {
      // Only the top solid cell can lower the column top: writing air into an
      // empty cell above it must leave the real surface height alone.
      const stride = WORLD_SIZE * WORLD_SIZE;
      let top = y - 1;
      while (top >= WORLD_MIN_Y && this.types[(top - WORLD_MIN_Y) * stride + col] === VOXEL_AIR) top--;
      this.columnTop[col] = top;
    }
    // Terrain and workshop leveling run before anyone can hold a voxel handle,
    // so they only fill the type array; allocating a record per terrain cell
    // would put the 2.2M objects straight back.
    if (type === VOXEL_AIR || this.isGeneratingTerrain) this.voxelObjects.delete(index);
    else this.voxelObjects.set(index, { type, durability });

    // Track persistent voxel modifications for late-joining players.
    if (!this.isGeneratingTerrain) {
      this.modifiedVoxels.set(index, { x, y, z, type, durability });
    }
  }

  getModifiedVoxels(): VoxelChange[] {
    return Array.from(this.modifiedVoxels.values());
  }

  isSolid(x: number, y: number, z: number): boolean {
    // Read the type array directly: this is the hottest query in the game
    // (ground snapshots, raycasts, bot line-of-sight) and must not allocate.
    const index = this.indexOf(x, y, z);
    return index >= 0 && this.types[index] !== VOXEL_AIR;
  }

  /** True when any cell in the column holds a player-built block. Allocation-
   *  free and bounded by the column height, unlike scanning modifiedVoxels. */
  hasBuiltInColumn(x: number, z: number): boolean {
    if ((x | 0) !== x || (z | 0) !== z) return false;
    const cx = x + WORLD_HALF, cz = z + WORLD_HALF;
    if (cx < 0 || cx >= WORLD_SIZE || cz < 0 || cz >= WORLD_SIZE) return false;
    const col = cz * WORLD_SIZE + cx;
    const top = this.columnTop[col];
    if (top < WORLD_MIN_Y) return false;
    const stride = WORLD_SIZE * WORLD_SIZE;
    for (let y = Math.min(top, WORLD_MAX_Y); y >= WORLD_MIN_Y; y--) {
      if (this.types[(y - WORLD_MIN_Y) * stride + col] === VOXEL_BUILT) return true;
    }
    return false;
  }

  getGroundHeight(x: number, z: number): number {
    const ix = Math.round(x);
    const iz = Math.round(z);
    const cx = ix + WORLD_HALF, cz = iz + WORLD_HALF;
    if (cx >= 0 && cx < WORLD_SIZE && cz >= 0 && cz < WORLD_SIZE) {
      const top = this.columnTop[cz * WORLD_SIZE + cx];
      if (top >= WORLD_FLOOR_Y) return top + 1; // position ON TOP of the solid block
    }
    // Fallback to base ground level if nothing found
    return GROUND_LEVEL;
  }

  /** Highest solid integer y in [minY, maxY] at (x, z), for the shared vehicle
   *  probe. Matches scanning `isSolid` down from maxY without the vertical walk. */
  solidTop(x: number, z: number, maxY: number, minY: number): number | null {
    if ((x | 0) !== x || (z | 0) !== z) return null;
    const cx = x + WORLD_HALF, cz = z + WORLD_HALF;
    if (cx < 0 || cx >= WORLD_SIZE || cz < 0 || cz >= WORLD_SIZE) return null;
    const top = this.columnTop[cz * WORLD_SIZE + cx];
    const low = Math.max(minY, WORLD_FLOOR_Y);
    let y = Math.min(top, maxY, WORLD_MAX_Y);
    if (y < low) return null;
    if (y === top) return top;
    const stride = WORLD_SIZE * WORLD_SIZE;
    const row = cz * WORLD_SIZE + cx;
    while (y >= low) {
      if (this.types[(y - WORLD_MIN_Y) * stride + row] !== VOXEL_AIR) return y;
      y--;
    }
    return null;
  }

  /** True when any solid voxel sits at (x, z) in [minY, maxY]. */
  solidInRange(x: number, z: number, minY: number, maxY: number): boolean {
    if ((x | 0) !== x || (z | 0) !== z) return false;
    const cx = x + WORLD_HALF, cz = z + WORLD_HALF;
    if (cx < 0 || cx >= WORLD_SIZE || cz < 0 || cz >= WORLD_SIZE) return false;
    const top = this.columnTop[cz * WORLD_SIZE + cx];
    const low = Math.max(minY, WORLD_FLOOR_Y);
    let y = Math.min(top, maxY, WORLD_MAX_Y);
    if (y < low) return false;
    if (y === top) return true;
    const stride = WORLD_SIZE * WORLD_SIZE;
    const row = cz * WORLD_SIZE + cx;
    while (y >= low) {
      if (this.types[(y - WORLD_MIN_Y) * stride + row] !== VOXEL_AIR) return true;
      y--;
    }
    return false;
  }

  // Returns ground level at or directly beneath currentY, preventing entities from snapping to overhead structures
  getGroundHeightBelow(x: number, currentY: number, z: number): number {
    const ix = Math.round(x);
    const iz = Math.round(z);
    const cx = ix + WORLD_HALF, cz = iz + WORLD_HALF;
    if (cx < 0 || cx >= WORLD_SIZE || cz < 0 || cz >= WORLD_SIZE) return GROUND_LEVEL;
    const top = this.columnTop[cz * WORLD_SIZE + cx];
    if (top < WORLD_FLOOR_Y) return GROUND_LEVEL;
    const startY = Math.min(GROUND_LEVEL + MAX_BUILD_UP + 10, Math.max(WORLD_FLOOR_Y, Math.floor(currentY + 1.25)));
    if (top <= startY) return top + 1;
    const stride = WORLD_SIZE * WORLD_SIZE;
    const row = cz * WORLD_SIZE + cx;
    for (let y = Math.min(startY, WORLD_MAX_Y); y >= WORLD_FLOOR_Y; y--) {
      if (this.types[(y - WORLD_MIN_Y) * stride + row] !== VOXEL_AIR) return y + 1;
    }
    return GROUND_LEVEL;
  }

  canDig(_x: number, y: number, _z: number): boolean {
    // The floor layer is bedrock: mining can reach it but never remove it.
    return y >= GROUND_LEVEL - MAX_DIG_DOWN && y > WORLD_FLOOR_Y;
  }

  /** Cell type for the shared support walk, read straight from the type array
   *  (`getVoxel` would build a record per cell in the walk). */
  private readonly typeAt: CellTypeAt = (x, y, z) => {
    const index = this.indexOf(x, y, z);
    return index < 0 ? VOXEL_AIR : this.types[index];
  };

  canBuild(x: number, y: number, z: number): boolean {
    if (isWorkshopProtectedCell(x, z)) return false;
    // Height limit
    if (y > GROUND_LEVEL + MAX_BUILD_UP) return false;

    // Position must be empty
    if (this.isSolid(x, y, z)) return false;

    // The shared support walk (src/shared/support.ts, the same call the client's
    // VoxelWorld.canBuild makes) starts from the *filled* cell, so mark
    // it solid for the probe and put the byte back after. Written straight into
    // the type array: a voxel record here would leave a phantom add+delete pair
    // for late joiners. It is the contact check too — with nothing solid beside
    // it there is no path, so mid-air placement is refused rather than left
    // floating forever.
    const index = this.indexOf(x, y, z);
    if (index < 0) return false;
    const previous = this.types[index];
    this.types[index] = VOXEL_BUILT;
    const supported = hasSupport(x, y, z, this.typeAt);
    this.types[index] = previous;
    return supported;
  }

  damageVoxel(x: number, y: number, z: number, damage: number): boolean {
    if (isWorkshopProtectedCell(x, z)) return false;
    // Bedrock: the bottom layer is immune to tools, rounds and blasts, so no
    // shaft can ever open the world underneath it.
    if (y <= WORLD_FLOOR_Y) return false;
    const index = this.indexOf(x, y, z);
    if (index < 0 || this.types[index] === VOXEL_AIR) return false;

    let voxel = this.voxelObjects.get(index);
    if (!voxel) {
      voxel = { type: this.types[index], durability: VOXEL_MAX_DURABILITY };
      this.voxelObjects.set(index, voxel);
    }
    voxel.durability -= damage;

    if (voxel.durability <= VOXEL_DURABILITY_EPSILON) {
      this.setVoxel(x, y, z, VOXEL_AIR, 0);
      return true;
    }
    // Late joiners receive modifiedVoxels, not the live voxelObjects map.
    // Without this entry a chipped surface block arrived at full durability.
    if (!this.isGeneratingTerrain) {
      this.modifiedVoxels.set(index, { x, y, z, type: voxel.type, durability: voxel.durability });
    }

    return false;
  }

  /** Coords of the first solid cell found by the last `traceRay` call. */
  private rayHitX = 0;
  private rayHitY = 0;
  private rayHitZ = 0;

  /**
   * The DDA walk shared by `raycast` and `raycastDistanceXYZ`. Returns the hit
   * distance, or -1 when the ray reaches `maxDist` without a solid cell. The
   * solid test is inlined and the common clear-ray test (`hasLineOfSight`)
   * allocates no direction or hit object.
   */
  private traceRay(
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    maxDist: number,
  ): number {
    const EPSILON = 1e-8;
    dx = Math.abs(dx) < EPSILON ? (dx >= 0 ? EPSILON : -EPSILON) : dx;
    dy = Math.abs(dy) < EPSILON ? (dy >= 0 ? EPSILON : -EPSILON) : dy;
    dz = Math.abs(dz) < EPSILON ? (dz >= 0 ? EPSILON : -EPSILON) : dz;

    // Shift origin by +0.5 to align centered voxels [-0.5, +0.5] with integer grid boundaries [0, 1]
    const sx = ox + 0.5;
    const sy = oy + 0.5;
    const sz = oz + 0.5;
    let voxelX = Math.floor(sx);
    let voxelY = Math.floor(sy);
    let voxelZ = Math.floor(sz);

    const types = this.types;
    const layerStride = WORLD_SIZE * WORLD_SIZE;
    if (voxelY >= WORLD_MIN_Y && voxelY <= WORLD_MAX_Y) {
      const ix = voxelX + WORLD_HALF, iz = voxelZ + WORLD_HALF;
      if (ix >= 0 && ix < WORLD_SIZE && iz >= 0 && iz < WORLD_SIZE
        && types[(voxelY - WORLD_MIN_Y) * layerStride + iz * WORLD_SIZE + ix] !== VOXEL_AIR) {
        this.rayHitX = voxelX; this.rayHitY = voxelY; this.rayHitZ = voxelZ;
        return 0;
      }
    }

    const stepX = dx > 0 ? 1 : -1;
    const stepY = dy > 0 ? 1 : -1;
    const stepZ = dz > 0 ? 1 : -1;
    const tDeltaX = Math.abs(1 / dx);
    const tDeltaY = Math.abs(1 / dy);
    const tDeltaZ = Math.abs(1 / dz);
    let tMaxX = dx > 0 ? (voxelX + 1 - sx) * tDeltaX : (sx - voxelX) * tDeltaX;
    let tMaxY = dy > 0 ? (voxelY + 1 - sy) * tDeltaY : (sy - voxelY) * tDeltaY;
    let tMaxZ = dz > 0 ? (voxelZ + 1 - sz) * tDeltaZ : (sz - voxelZ) * tDeltaZ;

    let distance = 0;
    const steps = maxDist * 3;
    for (let i = 0; i < steps; i++) {
      if (tMaxX < tMaxY) {
        if (tMaxX < tMaxZ) {
          voxelX += stepX;
          distance = tMaxX;
          tMaxX += tDeltaX;
        } else {
          voxelZ += stepZ;
          distance = tMaxZ;
          tMaxZ += tDeltaZ;
        }
      } else {
        if (tMaxY < tMaxZ) {
          voxelY += stepY;
          distance = tMaxY;
          tMaxY += tDeltaY;
        } else {
          voxelZ += stepZ;
          distance = tMaxZ;
          tMaxZ += tDeltaZ;
        }
      }

      if (distance > maxDist) break;

      if (voxelY >= WORLD_MIN_Y && voxelY <= WORLD_MAX_Y) {
        const ix = voxelX + WORLD_HALF, iz = voxelZ + WORLD_HALF;
        if (ix >= 0 && ix < WORLD_SIZE && iz >= 0 && iz < WORLD_SIZE
          && types[(voxelY - WORLD_MIN_Y) * layerStride + iz * WORLD_SIZE + ix] !== VOXEL_AIR) {
          this.rayHitX = voxelX; this.rayHitY = voxelY; this.rayHitZ = voxelZ;
          return distance;
        }
      }
    }
    return -1;
  }

  raycast(origin: Position, direction: Position, maxDist: number): { voxelPos: Position; distance: number } | null {
    const distance = this.traceRay(
      origin.x, origin.y, origin.z, direction.x, direction.y, direction.z, maxDist,
    );
    if (distance < 0) return null;
    return {
      voxelPos: { x: this.rayHitX, y: this.rayHitY, z: this.rayHitZ },
      distance,
    };
  }

  /** Distance to the first solid cell, or Infinity when the ray is clear.
   *  The allocation-free form for line-of-sight checks. */
  raycastDistanceXYZ(
    ox: number, oy: number, oz: number,
    dx: number, dy: number, dz: number,
    maxDist: number,
  ): number {
    const distance = this.traceRay(ox, oy, oz, dx, dy, dz, maxDist);
    return distance < 0 ? Infinity : distance;
  }

  collapseDisconnected(destroyedX?: number, destroyedY?: number, destroyedZ?: number): VoxelChange[] {
    if (destroyedX === undefined || destroyedY === undefined || destroyedZ === undefined) {
      return [];
    }
    return this.collapseManyDisconnected([{ x: destroyedX, y: destroyedY, z: destroyedZ }]);
  }

  /** Collapse everything that lost support when a batch of cells was removed
   *  (one blast breaks several blocks). One `checked` set and one support memo
   *  are shared across the whole batch, so the same flood fill never runs once
   *  per broken cell. */
  collapseManyDisconnected(destroyed: ReadonlyArray<{ x: number; y: number; z: number }>): VoxelChange[] {
    if (destroyed.length === 0) return [];

    const toCollapse: number[] = [];
    const checked = new Set<number>();
    // One exact-support memo per batch: the same neighbour is tested on entry
    // and again while collecting its component, and a supported boundary cell
    // can touch many unsupported cells.
    const supportMemo = new Map<number, boolean>();

    for (const { x, y, z } of destroyed) {
      collectUnsupportedAround(
        x, y, z, this.typeAt, isWorkshopProtectedCell, toCollapse, checked, supportMemo,
      );
    }

    const changes: VoxelChange[] = [];
    for (let i = 0; i < toCollapse.length; i += 3) {
      const x = toCollapse[i];
      const y = toCollapse[i + 1];
      const z = toCollapse[i + 2];

      if (isWorkshopProtectedCell(x, z)) continue;
      this.setVoxel(x, y, z, VOXEL_AIR, 0);
      changes.push({ x, y, z, type: VOXEL_AIR, durability: 0 });
    }

    return changes;
  }
}

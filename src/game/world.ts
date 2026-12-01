import * as THREE from 'three';
import {
  WORLD_SIZE,
  WORLD_HALF,
  GROUND_LEVEL,
  WORLD_FLOOR_Y,
  MAX_BUILD_UP,
  MAX_DIG_DOWN,
  CHUNK_SIZE,
  VOXEL_AIR,
  VOXEL_DIRT,
  VOXEL_STONE,
  VOXEL_GRASS,
  VOXEL_BUILT,
  VOXEL_MAX_DURABILITY,
  VOXEL_DURABILITY_EPSILON,
} from '../shared/types';

export { WORLD_SIZE, WORLD_HALF, GROUND_LEVEL, WORLD_FLOOR_Y, MAX_BUILD_UP, MAX_DIG_DOWN, CHUNK_SIZE, VOXEL_AIR, VOXEL_DIRT, VOXEL_STONE, VOXEL_GRASS, VOXEL_BUILT };

export const VOXEL_SIZE = 1;

export interface VoxelData {
  type: number;
  durability: number;
  /** Cell coordinates, stored with the voxel so a chunk rebuild never has to
   *  re-parse the map key (that was thousands of string splits per edit). */
  x: number;
  y: number;
  z: number;
}

interface Chunk {
  voxels: Map<string, VoxelData>; // Local voxel storage for this chunk
  mesh: THREE.InstancedMesh | null;
  dirty: boolean;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** Occupancy for one rebuild, kept per chunk so a remesh refills the same
   *  hash table instead of allocating another 10k-entry Set. */
  packed?: Set<number>;
  /** Voxel key -> its face instances, packed as `first * 8 + (count - 1)`. A
   *  voxel's faces are emitted back to back, so one number is enough: the old
   *  `number[]` per voxel allocated ~950k little arrays on a full remesh (most
   *  of its ~600 MB of garbage), and nothing but a damage recolour reads it. */
  voxelIndices: Map<string, number>;
  /** Instance slots allocated on the mesh, so an edit can rewrite it in place. */
  capacity?: number;
}

export class VoxelWorld {
  mesh: THREE.Group;
  chunks: Map<string, Chunk> = new Map();
  /** Fired when a solid cell becomes air (mined, collapsed or removed by the
   *  server). The game uses it for cosmetic debris; nothing in the world
   *  simulation depends on it. */
  onVoxelDestroyed: ((x: number, y: number, z: number, type: number) => void) | null = null;
  
  private static sharedGeometry: THREE.BufferGeometry | null = null;
  private static sharedMaterial: THREE.MeshLambertMaterial | null = null;
  /** One rotation per face, mapping the plane's +Z normal to +X, -X, +Y, -Y,
   *  +Z, -Z (in that order, matching FACE_OFFSETS). */
  private static faceQuats: THREE.Quaternion[] | null = null;


  constructor() {
    this.mesh = new THREE.Group();
    
    if (!VoxelWorld.sharedGeometry) {
      // A single face, not a cube: chunk meshing instances one quad per exposed
      // side, so a block buried on five sides costs 2 triangles instead of 12.
      VoxelWorld.sharedGeometry = new THREE.PlaneGeometry(VOXEL_SIZE, VOXEL_SIZE);
    }
    if (!VoxelWorld.faceQuats) {
      const axisAngle = (axis: THREE.Vector3, angle: number) =>
        new THREE.Quaternion().setFromAxisAngle(axis, angle);
      const ax = new THREE.Vector3(1, 0, 0);
      const ay = new THREE.Vector3(0, 1, 0);
      VoxelWorld.faceQuats = [
        axisAngle(ay, Math.PI / 2), // +X
        axisAngle(ay, -Math.PI / 2), // -X
        axisAngle(ax, -Math.PI / 2), // +Y
        axisAngle(ax, Math.PI / 2), // -Y
        new THREE.Quaternion(), // +Z
        axisAngle(ay, Math.PI), // -Z
      ];
    }
    if (!VoxelWorld.sharedMaterial) {
      // Use white material color so instance colors show through correctly
      VoxelWorld.sharedMaterial = new THREE.MeshLambertMaterial({ color: 0xffffff });
    }
    
    this.initializeChunks();
    this.generateTerrain();
    this.rebuildAllChunks();
  }

  private key(x: number, y: number, z: number): string {
    return `${x},${y},${z}`;
  }

  private getChunkKey(x: number, z: number): string {
    const chunkX = Math.floor(x / CHUNK_SIZE);
    const chunkZ = Math.floor(z / CHUNK_SIZE);
    return `${chunkX},${chunkZ}`;
  }

  private getOrCreateChunk(x: number, z: number): Chunk {
    const key = this.getChunkKey(x, z);
    let chunk = this.chunks.get(key);
    if (!chunk) {
      const chunkX = Math.floor(x / CHUNK_SIZE);
      const chunkZ = Math.floor(z / CHUNK_SIZE);
      chunk = {
        voxels: new Map(),
        mesh: null,
        dirty: true,
        minX: chunkX * CHUNK_SIZE,
        maxX: (chunkX + 1) * CHUNK_SIZE - 1,
        minZ: chunkZ * CHUNK_SIZE,
        maxZ: (chunkZ + 1) * CHUNK_SIZE - 1,
        voxelIndices: new Map(),
      };
      this.chunks.set(key, chunk);
    }
    return chunk;
  }

  private initializeChunks(): void {
    const half = WORLD_SIZE / 2;
    const minChunkX = Math.floor(-half / CHUNK_SIZE);
    const maxChunkX = Math.floor(half / CHUNK_SIZE);
    const minChunkZ = Math.floor(-half / CHUNK_SIZE);
    const maxChunkZ = Math.floor(half / CHUNK_SIZE);

    for (let cx = minChunkX; cx <= maxChunkX; cx++) {
      for (let cz = minChunkZ; cz <= maxChunkZ; cz++) {
        const key = `${cx},${cz}`;
        this.chunks.set(key, {
          voxels: new Map(),
          mesh: null,
          dirty: true,
          minX: cx * CHUNK_SIZE,
          maxX: (cx + 1) * CHUNK_SIZE - 1,
          minZ: cz * CHUNK_SIZE,
          maxZ: (cz + 1) * CHUNK_SIZE - 1,
          voxelIndices: new Map(),
        });
      }
    }
  }

  /** Columns whose full depth has been generated on demand. */
  private readonly fullColumns = new Set<string>();
  /** Cells the game already wrote (mined, built or sent by the server), so
   *  lazy generation never puts a block back into a hole somebody opened. */
  private readonly editedCells = new Set<string>();
  private generatingColumn = false;
  /** True while a round reset rewrites cells: restoring terrain must not spawn
   *  debris for the blocks it puts back or takes away. */
  private resetting = false;

  /** Fill one column down to the bedrock floor. The client only needs the
   *  blocks somebody can actually reach, so load-time generation stops three
   *  layers under the grass and this fills the rest around the player. The
   *  result matches the server's terrain exactly. */
  private ensureColumn(x: number, z: number): void {
    if (x < -WORLD_HALF || x >= WORLD_HALF || z < -WORLD_HALF || z >= WORLD_HALF) return;
    const column = `${x},${z}`;
    if (this.fullColumns.has(column)) return;
    this.fullColumns.add(column);
    const height = GROUND_LEVEL + Math.floor(Math.sin(x * 0.1) * Math.cos(z * 0.1) * 2);
    this.generatingColumn = true;
    for (let y = WORLD_FLOOR_Y; y <= height - 3; y++) {
      if (this.editedCells.has(this.key(x, y, z)) || this.getVoxel(x, y, z)) continue;
      this.setVoxel(x, y, z, VOXEL_STONE, VOXEL_MAX_DURABILITY);
    }
    this.generatingColumn = false;
  }

  /** Generate the deep stone around a point. Called from the game loop for the
   *  player (and local bots), so digging always has real blocks under it while
   *  the rest of the underground stays ungenerated and free. Never triggered
   *  from getVoxel(): face culling at the surface reads cells below y=0 and
   *  would otherwise pull in the whole map. */
  prepareDeepAt(x: number, z: number, radius: number = 2): void {
    const cx = Math.round(x);
    const cz = Math.round(z);
    for (let dx = -radius; dx <= radius; dx++) {
      for (let dz = -radius; dz <= radius; dz++) {
        this.ensureColumn(cx + dx, cz + dz);
      }
    }
  }

  /** Put the map back the way generation made it when a round ends.
   *
   *  The server resets its own terrain and sends `worldReset`; both sides run the
   *  same procedural pass, so nothing has to be shipped. Regenerating the whole
   *  640x640 map here cost ~2.4 s of main thread — a freeze at every round change
   *  — while the untouched terrain is by definition still correct. Only the cells
   *  somebody wrote (`editedCells`: digs, builds, chip damage, server echoes) are
   *  restored, which is O(edits) and typically a few thousand cells. Dirty chunks
   *  then rebuild through the normal per-frame budget instead of all at once. */
  resetTerrain(): void {
    if (this.editedCells.size === 0) return;
    this.resetting = true;
    for (const key of this.editedCells) {
      const parts = key.split(',');
      const x = +parts[0];
      const y = +parts[1];
      const z = +parts[2];
      const height = GROUND_LEVEL + Math.floor(Math.sin(x * 0.1) * Math.cos(z * 0.1) * 2);
      const type = y > height
        ? VOXEL_AIR
        : y === height
          ? VOXEL_GRASS
          : y >= height - 2
            ? VOXEL_DIRT
            : VOXEL_STONE;
      const existing = this.getVoxel(x, y, z);
      if ((existing?.type ?? VOXEL_AIR) === type) continue;
      this.setVoxel(x, y, z, type, VOXEL_MAX_DURABILITY);
    }
    this.resetting = false;
    this.editedCells.clear();
    // Columns that were only ever partly generated may be refilled now that
    // their cells are pristine again.
    this.fullColumns.clear();
  }

  getVoxel(x: number, y: number, z: number): VoxelData | null {
    const chunk = this.chunks.get(this.getChunkKey(x, z));
    if (!chunk) return null;
    return chunk.voxels.get(this.key(x, y, z)) || null;
  }

  setVoxel(x: number, y: number, z: number, type: number, durability: number = VOXEL_MAX_DURABILITY): void {
    const chunk = this.getOrCreateChunk(x, z);
    const key = this.key(x, y, z);
    if (!this.generatingColumn) this.editedCells.add(key);
    
    if (type === VOXEL_AIR) {
      const previous = chunk.voxels.get(key);
      chunk.voxels.delete(key);
      if (previous && previous.type !== VOXEL_AIR && !this.generatingColumn && !this.resetting) {
        this.onVoxelDestroyed?.(x, y, z, previous.type);
      }
    } else {
      chunk.voxels.set(key, { type, durability, x, y, z });
    }
    
    chunk.dirty = true;

    // Mining anywhere must not open a window onto the sky. Only the top three
    // layers are generated up front (the rest is filled on demand around the
    // player), so a hole dug or blown outside those columns would have nothing
    // under it and nothing in its side walls: the face culling then draws no
    // floor and no walls, and the pit reads as sky. Filling the 3x3 columns
    // around a removal before the chunk rebuild reads them keeps every hole
    // solid, and matches the server's terrain. Cached in `fullColumns`, so a
    // dig inside already-prepared ground costs a Set lookup per column.
    if (type === VOXEL_AIR && !this.generatingColumn && !this.resetting) {
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) this.ensureColumn(x + dx, z + dz);
      }
    }
    
    // Mark neighboring chunks dirty if on edge
    const localX = x - chunk.minX;
    const localZ = z - chunk.minZ;
    
    if (localX === 0) this.markNeighborChunkDirty(x - 1, z);
    if (localX === CHUNK_SIZE - 1) this.markNeighborChunkDirty(x + 1, z);
    if (localZ === 0) this.markNeighborChunkDirty(x, z - 1);
    if (localZ === CHUNK_SIZE - 1) this.markNeighborChunkDirty(x, z + 1);
  }

  private markNeighborChunkDirty(x: number, z: number): void {
    const chunk = this.chunks.get(this.getChunkKey(x, z));
    if (chunk) {
      chunk.dirty = true;
    }
  }

  isSolid(x: number, y: number, z: number): boolean {
    const v = this.getVoxel(x, y, z);
    return v !== null && v.type !== VOXEL_AIR;
  }

  private generateTerrain(): void {
    const half = WORLD_SIZE / 2;
    this.generatingColumn = true;
    for (let x = -half; x < half; x++) {
      for (let z = -half; z < half; z++) {
        const height = GROUND_LEVEL + Math.floor(Math.sin(x * 0.1) * Math.cos(z * 0.1) * 2);
        // Only the top three layers at load. Everything under them is filled by
        // prepareDeepAt() around the player, which keeps a 640-wide, 40-deep
        // world cheaper to load than the old shallow map.
        for (let y = Math.max(0, height - 2); y <= height; y++) {
          const type = y === height ? VOXEL_GRASS : VOXEL_DIRT;
          this.setVoxel(x, y, z, type, VOXEL_MAX_DURABILITY);
        }
      }
    }
    this.generatingColumn = false;
  }

  getGroundHeight(x: number, z: number): number {
    const ix = Math.round(x);
    const iz = Math.round(z);
    for (let y = GROUND_LEVEL + MAX_BUILD_UP + 5; y >= WORLD_FLOOR_Y; y--) {
      if (this.isSolid(ix, y, iz)) {
        return y + 0.5;
      }
    }
    return 0;
  }

  // Returns solid ground level directly at or below currentY, preventing entities from snapping to overhead structures or ceilings
  getGroundHeightBelow(x: number, currentY: number, z: number): number {
    const ix = Math.round(x);
    const iz = Math.round(z);
    const startY = Math.min(GROUND_LEVEL + MAX_BUILD_UP + 5, Math.max(WORLD_FLOOR_Y, Math.floor(currentY + 1.25)));
    for (let y = startY; y >= WORLD_FLOOR_Y; y--) {
      if (this.isSolid(ix, y, iz)) {
        return y + 0.5;
      }
    }
    return 0;
  }

  getOriginalGroundLevel(): number {
    return GROUND_LEVEL + 0.5;
  }

  canDig(_x: number, y: number, _z: number): boolean {
    // The floor layer is bedrock: mining can reach it but never remove it.
    return y >= GROUND_LEVEL - MAX_DIG_DOWN && y > WORLD_FLOOR_Y;
  }

  canBuild(x: number, y: number, z: number): boolean {
    // Check if within build height limit
    if (y > GROUND_LEVEL + MAX_BUILD_UP) {
      return false;
    }

    // Check if position is already occupied
    if (this.isSolid(x, y, z)) {
      return false;
    }

    // A block must attach to something: either adjacent to an existing solid
    // voxel, or resting at/below ground level. Without this check, placement
    // into mid-air fails the support flood-fill (it starts from an empty cell),
    // which was the bug preventing voxels from being placed.
    const hasAdjacentSolid =
      this.isSolid(x + 1, y, z) ||
      this.isSolid(x - 1, y, z) ||
      this.isSolid(x, y + 1, z) ||
      this.isSolid(x, y - 1, z) ||
      this.isSolid(x, y, z + 1) ||
      this.isSolid(x, y, z - 1);

    if (!hasAdjacentSolid && y > GROUND_LEVEL) {
      return false;
    }

    // Built voxels need structural support within 12 blocks (connectivity to ground).
    // The flood-fill must start from the *filled* cell, so temporarily mark it solid.
    if (y > GROUND_LEVEL) {
      const chunk = this.getOrCreateChunk(x, z);
      const key = this.key(x, y, z);
      chunk.voxels.set(key, { type: VOXEL_BUILT, durability: VOXEL_MAX_DURABILITY, x, y, z });
      const supported = this.hasSupport(x, y, z, 12);
      chunk.voxels.delete(key);
      if (!supported) {
        return false;
      }
    }

    return true;
  }

  /** Damage a cell, removing it once the damage finishes it. `collapse` decides
   *  whether unsupported neighbours come down with it: gunfire and shells leave
   *  it on, while a tool passes false so a dig removes only the cell it struck
   *  and nothing above or beside it falls. */
  damageVoxel(
    x: number, y: number, z: number, damage: number, collapse = true,
  ): { destroyed: boolean; collapsed: number; collapsedVoxels: Array<{ x: number; y: number; z: number; type: number }> } {
    const v = this.getVoxel(x, y, z);
    if (!v) return { destroyed: false, collapsed: 0, collapsedVoxels: [] };
    
    v.durability -= damage;
    
    if (v.durability <= VOXEL_DURABILITY_EPSILON) {
      this.setVoxel(x, y, z, VOXEL_AIR);
      if (!collapse) return { destroyed: true, collapsed: 0, collapsedVoxels: [] };
      // Pass coordinates for localized collapse detection
      const collapseResult = this.collapseDisconnected(x, y, z);
      return { destroyed: true, collapsed: collapseResult.count, collapsedVoxels: collapseResult.voxels };
    }
    
    // Fast color update without rebuild
    this.updateVoxelColor(x, y, z, v.type, v.durability);
    return { destroyed: false, collapsed: 0, collapsedVoxels: [] };
  }

  // Localized collapse check - only checks neighbors of destroyed voxel
  collapseDisconnected(destroyedX?: number, destroyedY?: number, destroyedZ?: number): { count: number; voxels: Array<{ x: number; y: number; z: number; type: number }> } {
    if (destroyedX === undefined || destroyedY === undefined || destroyedZ === undefined) {
      return { count: 0, voxels: [] };
    }

    const toCollapse: string[] = [];
    const checked = new Set<string>();
    
    // Check all 6 neighbors of the destroyed voxel
    const neighbors = [
      [destroyedX + 1, destroyedY, destroyedZ],
      [destroyedX - 1, destroyedY, destroyedZ],
      [destroyedX, destroyedY + 1, destroyedZ],
      [destroyedX, destroyedY - 1, destroyedZ],
      [destroyedX, destroyedY, destroyedZ + 1],
      [destroyedX, destroyedY, destroyedZ - 1],
    ];

    for (const [nx, ny, nz] of neighbors) {
      const voxel = this.getVoxel(nx, ny, nz);
      if (!voxel || voxel.type === VOXEL_AIR) continue;
      
      const key = this.key(nx, ny, nz);
      if (checked.has(key)) continue;
      
      // Check if this voxel has support (path to ground within 12 blocks)
      if (!this.hasSupport(nx, ny, nz, 12)) {
        // This voxel and all connected voxels without support should collapse
        this.findUnsupportedChain(nx, ny, nz, toCollapse, checked);
      }
    }

    // Collect voxel data before removing them
    const collapsedVoxels: Array<{ x: number; y: number; z: number; type: number }> = [];
    
    // Remove all unsupported voxels
    for (const key of toCollapse) {
      const parts = key.split(',');
      const x = parseInt(parts[0]);
      const y = parseInt(parts[1]);
      const z = parseInt(parts[2]);
      
      // Get voxel type before removing
      const voxel = this.getVoxel(x, y, z);
      if (voxel) {
        collapsedVoxels.push({ x, y, z, type: voxel.type });
      }
      
      this.setVoxel(x, y, z, VOXEL_AIR);
    }

    return { count: toCollapse.length, voxels: collapsedVoxels };
  }

  // Check if a voxel has support (path to ground within maxDistance blocks)
  private hasSupport(x: number, y: number, z: number, maxDistance: number): boolean {
    const visited = new Set<string>();
    const queue: Array<{x: number, y: number, z: number, dist: number}> = [];
    
    queue.push({x, y, z, dist: 0});
    visited.add(this.key(x, y, z));

    while (queue.length > 0) {
      const current = queue.shift()!;
      
      // Terrain at or below the surface plane is ground; a player-built block
      // is not (see the server's copy of this rule — a built block standing at
      // GROUND_LEVEL over a hole must not hold up what is stacked on it).
      if (current.y <= GROUND_LEVEL) {
        const here = this.getVoxel(current.x, current.y, current.z);
        if (here && here.type !== VOXEL_BUILT) return true;
      }
      
      // If we exceeded max distance, no support
      if (current.dist >= maxDistance) {
        continue;
      }

      // Check all 6 neighbors
      const neighbors = [
        [current.x + 1, current.y, current.z],
        [current.x - 1, current.y, current.z],
        [current.x, current.y + 1, current.z],
        [current.x, current.y - 1, current.z],
        [current.x, current.y, current.z + 1],
        [current.x, current.y, current.z - 1],
      ];

      for (const [nx, ny, nz] of neighbors) {
        const nkey = this.key(nx, ny, nz);
        if (visited.has(nkey)) continue;
        
        const voxel = this.getVoxel(nx, ny, nz);
        if (!voxel || voxel.type === VOXEL_AIR) continue;
        
        visited.add(nkey);
        queue.push({x: nx, y: ny, z: nz, dist: current.dist + 1});
      }
    }

    return false;
  }

  // Find all connected voxels that don't have support
  private findUnsupportedChain(x: number, y: number, z: number, toCollapse: string[], checked: Set<string>): void {
    const queue: Array<{x: number, y: number, z: number}> = [];
    queue.push({x, y, z});
    checked.add(this.key(x, y, z));

    while (queue.length > 0) {
      const current = queue.shift()!;
      const key = this.key(current.x, current.y, current.z);
      
      // Add to collapse list
      toCollapse.push(key);

      // Check all 6 neighbors
      const neighbors = [
        [current.x + 1, current.y, current.z],
        [current.x - 1, current.y, current.z],
        [current.x, current.y + 1, current.z],
        [current.x, current.y - 1, current.z],
        [current.x, current.y, current.z + 1],
        [current.x, current.y, current.z - 1],
      ];

      for (const [nx, ny, nz] of neighbors) {
        const nkey = this.key(nx, ny, nz);
        if (checked.has(nkey)) continue;
        
        const voxel = this.getVoxel(nx, ny, nz);
        if (!voxel || voxel.type === VOXEL_AIR) continue;
        
        checked.add(nkey);
        
        // Only continue if this neighbor also doesn't have support
        if (!this.hasSupport(nx, ny, nz, 12)) {
          queue.push({x: nx, y: ny, z: nz});
        }
      }
    }
  }

  private getBaseColor(type: number): number {
    const colors: Record<number, number> = {
      [VOXEL_DIRT]: 0x8B6914,
      [VOXEL_STONE]: 0x808080,
      [VOXEL_GRASS]: 0x4a8c3f,
      [VOXEL_BUILT]: 0xc4a35a,
    };
    return colors[type] || 0xffffff;
  }

  private getColorWithDurability(type: number, durability: number): THREE.Color {
    const baseColor = this.getBaseColor(type);
    const factor = durability / VOXEL_MAX_DURABILITY;
    const r = ((baseColor >> 16) & 0xFF) / 255 * factor;
    const g = ((baseColor >> 8) & 0xFF) / 255 * factor;
    const b = (baseColor & 0xFF) / 255 * factor;
    return new THREE.Color(r, g, b);
  }

  // Fast color update using instance colors
  updateVoxelColor(x: number, y: number, z: number, type: number, durability: number): void {
    const chunk = this.chunks.get(this.getChunkKey(x, z));
    if (!chunk || !chunk.mesh) return;

    const key = this.key(x, y, z);
    const packed = chunk.voxelIndices.get(key);
    if (packed === undefined) return;

    const color = this.getColorWithDurability(type, durability);
    const first = Math.floor(packed / 8);
    const count = (packed % 8) + 1;
    for (let i = 0; i < count; i++) chunk.mesh.setColorAt(first + i, color);
    if (chunk.mesh.instanceColor) {
      chunk.mesh.instanceColor.needsUpdate = true;
    }
  }

  private rebuildChunk(key: string): void {
    const chunk = this.chunks.get(key);
    if (!chunk) return;

    chunk.voxelIndices.clear();

    // Only faces that touch air are drawn. A surface block used to submit all
    // six sides of a cube even with five of them buried in the ground, and that
    // is where the frame's triangles went: on an integrated GPU, halving the
    // distant terrain cost was the difference between ~45 and 60 fps. Each
    // exposed side is one instanced quad.
    //
    // The exposure test is why a rebuild used to cost ~11 ms: every voxel and
    // each of its neighbours built an `"x,y,z"` string for the world map. Pack
    // the chunk's own cells into integer keys once, so an interior voxel is six
    // Set lookups; only cells on the chunk border fall back to the world.
    const width = chunk.maxX - chunk.minX + 1;
    const depth = chunk.maxZ - chunk.minZ + 1;
    const packed = chunk.packed ?? (chunk.packed = new Set<number>());
    packed.clear();
    for (const v of chunk.voxels.values()) {
      packed.add(((v.x - chunk.minX) * depth + (v.z - chunk.minZ)) * 512 + (v.y + 128));
    }
    const solidAt = (x: number, y: number, z: number): boolean => {
      const lx = x - chunk.minX;
      const lz = z - chunk.minZ;
      const ly = y + 128;
      if (lx >= 0 && lx < width && lz >= 0 && lz < depth && ly >= 0 && ly < 512) {
        return packed.has((lx * depth + lz) * 512 + ly);
      }
      return this.isSolid(x, y, z);
    };

    const faces: Array<{ x: number; y: number; z: number; face: number; type: number; durability: number; key: string }> = [];

    for (const [voxelKey, v] of chunk.voxels) {
      const x = v.x, y = v.y, z = v.z;

      // Six lookups, reused for both the buried test and which faces to emit.
      const solidPX = solidAt(x + 1, y, z);
      const solidNX = solidAt(x - 1, y, z);
      const solidPY = solidAt(x, y + 1, z);
      const solidNY = solidAt(x, y - 1, z);
      const solidPZ = solidAt(x, y, z + 1);
      const solidNZ = solidAt(x, y, z - 1);
      if (solidPX && solidNX && solidPY && solidNY && solidPZ && solidNZ) continue;

      const type = v.type;
      const durability = v.durability;
      const first = faces.length;
      if (!solidPX) faces.push({ x, y, z, face: 0, type, durability, key: voxelKey });
      if (!solidNX) faces.push({ x, y, z, face: 1, type, durability, key: voxelKey });
      if (!solidPY) faces.push({ x, y, z, face: 2, type, durability, key: voxelKey });
      if (!solidNY) faces.push({ x, y, z, face: 3, type, durability, key: voxelKey });
      if (!solidPZ) faces.push({ x, y, z, face: 4, type, durability, key: voxelKey });
      if (!solidNZ) faces.push({ x, y, z, face: 5, type, durability, key: voxelKey });
      // One number per voxel instead of an array: the faces it just pushed are
      // contiguous, so the recolour path needs only a start and a count.
      if (faces.length > first) {
        chunk.voxelIndices.set(voxelKey, first * 8 + (faces.length - first - 1));
      }
    }

    if (faces.length === 0) {
      if (chunk.mesh) {
        this.mesh.remove(chunk.mesh);
        chunk.mesh.dispose();
        chunk.mesh = null;
        chunk.capacity = 0;
      }
      return;
    }

    // Reuse this chunk's instance buffers across edits. Re-creating an
    // InstancedMesh for every broken block allocated and uploaded fresh
    // buffers, which read as a hitch on each dig; the mesh is only replaced
    // when it has to grow, and even then with some slack.
    let mesh = chunk.mesh;
    if (mesh && (chunk.capacity ?? 0) < faces.length) {
      this.mesh.remove(mesh);
      mesh.dispose();
      mesh = null;
      chunk.mesh = null;
    }
    if (!mesh) {
      const capacity = faces.length + 64;
      mesh = new THREE.InstancedMesh(
        VoxelWorld.sharedGeometry!,
        VoxelWorld.sharedMaterial!,
        capacity,
      );
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      // A chunk never moves: skip the per-frame world-matrix rebuild for it.
      mesh.matrixAutoUpdate = false;
      chunk.capacity = capacity;
      chunk.mesh = mesh;
      this.mesh.add(mesh);
    }
    mesh.count = faces.length;

    const quats = VoxelWorld.faceQuats!;
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const unit = new THREE.Vector3(1, 1, 1);
    const color = new THREE.Color();

    for (let i = 0; i < faces.length; i++) {
      const f = faces[i];
      // Half a block out along the face normal: the quad sits in the gap
      // between this cell and the air cell beside it.
      position.set(
        f.x + (f.face === 0 ? 0.5 : f.face === 1 ? -0.5 : 0),
        f.y + (f.face === 2 ? 0.5 : f.face === 3 ? -0.5 : 0),
        f.z + (f.face === 4 ? 0.5 : f.face === 5 ? -0.5 : 0),
      );
      matrix.compose(position, quats[f.face], unit);
      mesh.setMatrixAt(i, matrix);

      // Durability darkens the block; computed inline to keep a rebuild free of
      // one Color allocation per voxel.
      const base = this.getBaseColor(f.type);
      const factor = f.durability / VOXEL_MAX_DURABILITY;
      color.setRGB(
        ((base >> 16) & 0xFF) / 255 * factor,
        ((base >> 8) & 0xFF) / 255 * factor,
        (base & 0xFF) / 255 * factor,
      );
      mesh.setColorAt(i, color);
    }

    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    // Frustum culling uses the instance extents, so they must follow the edit.
    mesh.computeBoundingSphere();
  }

  private rebuildAllChunks(): void {
    for (const [key, chunk] of this.chunks) {
      this.rebuildChunk(key);
      chunk.dirty = false;
    }
  }

  /** Draw only the chunks inside the fog: past its far plane a chunk is drawn
   *  entirely in fog colour, so the draw is pure waste. Hundreds of chunk meshes
   *  and millions of triangles used to be submitted every frame from one end of
   *  the map to the other. One distance test per chunk, centre to camera. */
  cull(x: number, z: number, radius: number): void {
    const r2 = radius * radius;
    for (const chunk of this.chunks.values()) {
      const mesh = chunk.mesh;
      if (!mesh) continue;
      const dx = (chunk.minX + chunk.maxX) / 2 - x;
      const dz = (chunk.minZ + chunk.maxZ) / 2 - z;
      mesh.visible = dx * dx + dz * dz <= r2;
    }
  }

  // Call once per frame to handle deferred rebuilds
  update(forceAll: boolean = false): void {
    // Rebuild dirty chunks (up to 4 per frame, or all if forceAll is true).
    // Each rebuild re-meshes a whole chunk, so a bigger burst is a visible
    // hitch on the frame that runs it; four keeps the spike short and still
    // catches up within a couple of frames after a big crater.
    let rebuilt = 0;
    const maxRebuild = forceAll ? 9999 : 4;
    for (const [key, chunk] of this.chunks) {
      if (chunk.dirty && (forceAll || rebuilt < maxRebuild)) {
        this.rebuildChunk(key);
        chunk.dirty = false;
        rebuilt++;
      }
    }
  }

  raycast(origin: THREE.Vector3, direction: THREE.Vector3, maxDist: number): {
    hit: boolean;
    position: THREE.Vector3;
    normal: THREE.Vector3;
    voxelPos: { x: number; y: number; z: number };
    distance: number;
  } | null {
    const EPSILON = 1e-8;
    const dx = Math.abs(direction.x) < EPSILON ? (direction.x >= 0 ? EPSILON : -EPSILON) : direction.x;
    const dy = Math.abs(direction.y) < EPSILON ? (direction.y >= 0 ? EPSILON : -EPSILON) : direction.y;
    const dz = Math.abs(direction.z) < EPSILON ? (direction.z >= 0 ? EPSILON : -EPSILON) : direction.z;

    // Voxels are centered at integer coordinates [x - 0.5, x + 0.5], [y - 0.5, y + 0.5], [z - 0.5, z + 0.5]
    // Shifting origin by +0.5 aligns voxel boundaries to standard integer grid [x, x + 1]
    const sx = origin.x + 0.5;
    const sy = origin.y + 0.5;
    const sz = origin.z + 0.5;

    let voxelX = Math.floor(sx);
    let voxelY = Math.floor(sy);
    let voxelZ = Math.floor(sz);

    // If starting point is already inside a solid block
    if (this.isSolid(voxelX, voxelY, voxelZ)) {
      return {
        hit: true,
        position: origin.clone(),
        normal: new THREE.Vector3(-Math.sign(dx), -Math.sign(dy), 0).normalize(),
        voxelPos: { x: voxelX, y: voxelY, z: voxelZ },
        distance: 0,
      };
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

    let normal = new THREE.Vector3();
    let dist = 0;

    for (let i = 0; i < maxDist * 3; i++) {
      if (tMaxX < tMaxY) {
        if (tMaxX < tMaxZ) {
          voxelX += stepX;
          dist = tMaxX;
          tMaxX += tDeltaX;
          normal.set(-stepX, 0, 0);
        } else {
          voxelZ += stepZ;
          dist = tMaxZ;
          tMaxZ += tDeltaZ;
          normal.set(0, 0, -stepZ);
        }
      } else {
        if (tMaxY < tMaxZ) {
          voxelY += stepY;
          dist = tMaxY;
          tMaxY += tDeltaY;
          normal.set(0, -stepY, 0);
        } else {
          voxelZ += stepZ;
          dist = tMaxZ;
          tMaxZ += tDeltaZ;
          normal.set(0, 0, -stepZ);
        }
      }

      if (dist > maxDist) break;

      if (this.isSolid(voxelX, voxelY, voxelZ)) {
        const hitPos = origin.clone().add(direction.clone().multiplyScalar(dist));
        return {
          hit: true,
          position: hitPos,
          normal: normal.clone(),
          voxelPos: { x: voxelX, y: voxelY, z: voxelZ },
          distance: dist,
        };
      }
    }

    return null;
  }
}

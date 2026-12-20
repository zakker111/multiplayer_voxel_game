import * as THREE from 'three';
import {
  WORLD_SIZE,
  WORLD_HALF,
  DEFAULT_WORLD_SIZE,
  MIN_WORLD_SIZE,
  MAX_WORLD_SIZE,
  applyWorldSize,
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
import { cellKeyString, collectUnsupported, hasSupport, type CellTypeAt } from '../shared/support';
import { applyCloudShadow } from './sky';

export { WORLD_SIZE, WORLD_HALF, DEFAULT_WORLD_SIZE, MIN_WORLD_SIZE, MAX_WORLD_SIZE, applyWorldSize, GROUND_LEVEL, WORLD_FLOOR_Y, MAX_BUILD_UP, MAX_DIG_DOWN, CHUNK_SIZE, VOXEL_AIR, VOXEL_DIRT, VOXEL_STONE, VOXEL_GRASS, VOXEL_BUILT };

/** Milliseconds one frame may spend rebuilding dirty chunks (see `update`).
 *  Four rebuilds in one frame were measured at up to 15 ms; two milliseconds is
 *  about a fifth of a 60 Hz frame, so the queue drains over a few frames
 *  instead of landing as a hitch. */
export const REMESH_BUDGET_MS = 2;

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

/** One region of the map drawn by a single merged Mesh: 8x8 chunks (128 m).
 *  Every quad is written as four vertices in one shared static-style buffer
 *  instead of an instance matrix: on integrated GPUs instanced draws cost
 *  several times more per quad, while one indexed mesh per region keeps the
 *  draw count in the dozens and lets the frustum drop regions behind you. */
interface RegionBatch {
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
  positions: THREE.BufferAttribute;
  normals: THREE.BufferAttribute;
  colors: THREE.BufferAttribute;
  indices: THREE.BufferAttribute;
  /** Capacity in quads, not instances: each quad is 4 vertices and 6 indices. */
  capacity: number;
  /** First slot never handed out here: everything below is live or freed. */
  end: number;
  /** Ranges a chunk gave up when it needed more slots, reused first fit. */
  freeSlots: Array<{ first: number; capacity: number }>;
  /** Region centre and the static sphere the frustum test uses. */
  center: THREE.Vector3;
  radius: number;
}

/** This chunk's own range of quads in its region batch. */
interface ChunkSlot {
  first: number;
  capacity: number;
  /** Quads this chunk actually writes; spare slots are zero-indexed. */
  quads: number;
  batch: RegionBatch;
}

/** Face axes for quad writing, in the same face order as the mesher:
 *  +X, -X, +Y, -Y, +Z, -Z. `dx`/`dy` are the local plane axes and `n` is the
 *  outward normal (dx x dy). */
const FACE_AXES: ReadonlyArray<{
  dx: readonly [number, number, number];
  dy: readonly [number, number, number];
  n: readonly [number, number, number];
}> = [
  { dx: [0, 0, -1], dy: [0, 1, 0], n: [1, 0, 0] },
  { dx: [0, 0, 1], dy: [0, 1, 0], n: [-1, 0, 0] },
  { dx: [1, 0, 0], dy: [0, 0, -1], n: [0, 1, 0] },
  { dx: [1, 0, 0], dy: [0, 0, 1], n: [0, -1, 0] },
  { dx: [1, 0, 0], dy: [0, 1, 0], n: [0, 0, 1] },
  { dx: [-1, 0, 0], dy: [0, 1, 0], n: [0, 0, -1] },
];

/** Local corner u/v signs in PlaneGeometry order: top-left, top-right,
 *  bottom-left, bottom-right, which keeps the original triangle winding. */
const CORNER_U = [-1, 1, -1, 1] as const;
const CORNER_V = [1, 1, -1, -1] as const;

/** One exposed face waiting to be merged, in the local axes of its plane: for
 *  a +Y face u is x and v is z, for a +X face u is y and v is z, and for a +Z
 *  face u is x and v is y. */
interface FaceCell {
  u: number;
  v: number;
  type: number;
  durability: number;
  key: number;
}

/** A run of coplanar, same-type, same-durability faces drawn as one quad. */
interface FaceQuad {
  face: number;
  plane: number;
  u: number;
  v: number;
  w: number;
  h: number;
  type: number;
  durability: number;
  key: number;
  area: number;
}

interface Chunk {
  /** Chunk-local cell key (see `cellKey`) -> the cell. An integer key instead
   *  of an `"x,y,z"` string: collision, raycasts and the remesh do 150k+ of
   *  these a second, and building two strings per lookup was the single
   *  largest piece of the client's per-frame JavaScript. */
  voxels: Map<number, VoxelData>;
  dirty: boolean;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  /** Cell -> the batch instances that draw its faces, for the damage recolour.
   *  Only cells whose faces are drawn one quad each are listed: a face merged
   *  into a larger quad is shared with its neighbours and cannot be recoloured
   *  on its own (see `mergedCells`). */
  voxelIndices: Map<number, number[]>;
  /** Cells with at least one face inside a merged quad. Damaging one changes
   *  the quad's shape, so its chunk is remeshed rather than recoloured. */
  mergedCells: Set<number>;
  /** Where this chunk's faces live in the world batch, so an edit rewrites only
   *  its own slots instead of the whole terrain. */
  slot?: ChunkSlot;
  /** Which regional batch this chunk belongs to (fixed by its coordinates). */
  batch: number;
}

/** Side length of the pixel detail map: one texel is one pixel of a block
 *  face, so a 16×16 tile reads as crisp block art at any distance. */
const TERRAIN_DETAIL_SIZE = 16;

/** Deterministic 2D hash in [0, 1) for the baked detail pattern. */
function detailHash(x: number, y: number, seed: number): number {
  let h = Math.imul(x + seed * 31, 374761393) ^ Math.imul(y + seed * 17, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Tileable 16×16 pixel pattern shared by every terrain face. Red is the top
 *  face pattern (grass/soil speckle) and green is the side pattern (strata and
 *  cracks). Values encode brightness × 0.5: the shader multiplies by 2, so
 *  128/255 is neutral. A dark one-texel rim draws a crisp block seam and the
 *  inner highlight gives each block a small bevel. One texture fetch per
 *  terrain pixel replaces flat, vertex-coloured faces. */
function createTerrainDetailTexture(): THREE.DataTexture {
  const size = TERRAIN_DETAIL_SIZE;
  const data = new Uint8Array(size * size * 4);
  const encode = (m: number): number => Math.max(0, Math.min(255, Math.round((m * 0.5) * 255)));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const border = x === 0 || y === 0 || x === size - 1 || y === size - 1;
      let top = 1.0;
      let side = 1.0;
      if (border) {
        top -= 0.15;
        side -= 0.14;
      } else {
        // Top: grass tufts / soil grains in 2×2 pixel clusters.
        const cluster = detailHash(x >> 1, y >> 1, 7);
        top += (detailHash(x, y, 1) - 0.5) * 0.10;
        if (cluster < 0.13) top -= 0.085;
        else if (cluster > 0.90) top += 0.065;
        if (x === 1 || y === 1) top += 0.045;
        if (x === size - 2 || y === size - 2) top -= 0.03;

        // Side: horizontal strata with a few vertical cracks and a lit top lip.
        const strata = y % 4 === 0 ? -0.03 : y % 4 === 1 ? 0.022 : y % 4 === 2 ? 0.0 : 0.012;
        side += strata + (detailHash(x, y, 3) - 0.5) * 0.09;
        if (detailHash(x, y >> 1, 5) < 0.075) side -= 0.10;
        if (y === size - 2) side += 0.05;
        if (y === 1) side -= 0.035;
        if (x === 1) side += 0.025;
        if (x === size - 2) side -= 0.02;
      }
      const i = (y * size + x) * 4;
      data[i] = encode(top);
      data[i + 1] = encode(side);
      data[i + 2] = 255;
      data[i + 3] = 255;
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.name = 'terrainDetail';
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.NearestFilter;
  texture.minFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

const terrainDetailMap = { value: createTerrainDetailTexture() };
/** Linear-space base colours used to swap the lower part of a grass side to
 *  dirt, so grass blocks get a green cap over brown soil without another
 *  geometry pass or a second material. */
const terrainGrassColor = { value: new THREE.Color(0x4a8c3f) };
const terrainDirtColor = { value: new THREE.Color(0x8b6914) };

/**
 * Give the shared terrain material its pixel detail and grass-block cap.
 * The merged terrain geometry stays unchanged: face coordinates come from the
 * interpolated world position and the axis-aligned normal, so a merged quad
 * spanning many blocks still gets one crisp tile per block. The fragment work
 * is one texture fetch and a couple of blends; draw calls stay the same.
 */
function applyTerrainDetail(material: THREE.MeshLambertMaterial): void {
  const baseCompile = material.onBeforeCompile;
  const baseKey = material.customProgramCacheKey;
  material.onBeforeCompile = (shader, renderer) => {
    baseCompile.call(material, shader, renderer);
    shader.uniforms.uTerrainDetail = terrainDetailMap;
    shader.uniforms.uGrassColor = terrainGrassColor;
    shader.uniforms.uDirtColor = terrainDirtColor;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vTerrainPos;
        varying vec3 vTerrainNormal;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vTerrainPos = position;
        vTerrainNormal = normal;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vTerrainPos;
        varying vec3 vTerrainNormal;
        uniform sampler2D uTerrainDetail;
        uniform vec3 uGrassColor;
        uniform vec3 uDirtColor;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec3 terrainAbsN = abs(vTerrainNormal);
          vec2 terrainFaceUv = terrainAbsN.y > 0.5
            ? vTerrainPos.xz
            : (terrainAbsN.x > 0.5 ? vTerrainPos.zy : vTerrainPos.xy);
          vec2 terrainUv = fract(terrainFaceUv + 0.5);
          vec4 terrainSample = texture2D(uTerrainDetail, terrainUv);
          float terrainTop = step(0.5, vTerrainNormal.y);
          float terrainBottom = step(0.5, -vTerrainNormal.y);
          // Grass tint has green far above red; dirt, stone and built wood do not.
          float terrainGrass = step(diffuseColor.r * 1.6, diffuseColor.g);
          float terrainLower = max(terrainBottom, step(terrainUv.y, 0.78));
          float grassToDirt = terrainGrass * (1.0 - terrainTop) * terrainLower;
          vec3 dirtTint = uDirtColor * (diffuseColor.g / max(uGrassColor.g, 0.0001));
          diffuseColor.rgb = mix(diffuseColor.rgb, dirtTint, grassToDirt);
          float terrainDetail = mix(terrainSample.g, terrainSample.r, terrainTop);
          diffuseColor.rgb *= terrainDetail * 2.0;
        }`,
      );
  };
  material.customProgramCacheKey = () => `${baseKey.call(material)}|voxel-terrain-detail`;
}

export class VoxelWorld {
  mesh: THREE.Group;
  chunks: Map<number, Chunk> = new Map();
  /** Fired when a solid cell becomes air (mined, collapsed or removed by the
   *  server). The game uses it for cosmetic debris; nothing in the world
   *  simulation depends on it. */
  onVoxelDestroyed: ((x: number, y: number, z: number, type: number) => void) | null = null;

  /** One frame's remesh budget in milliseconds; `forceAll` ignores it. A test
   *  lowers it to 0 to prove the queue drains one chunk per frame. */
  remeshBudgetMs = REMESH_BUDGET_MS;
  /** What the last `update` measured: milliseconds spent remeshing, chunks
   *  rebuilt, and dirty chunks left for the frames that follow. */
  lastRemeshMs = 0;
  lastRebuilt = 0;
  remeshBacklog = 0;

  /** Set while `collapseDisconnected` is removing cells. The destruction hook
   *  reads it to tell a block that lost its support (which falls as a block)
   *  from one a blast threw out (which becomes chips). */
  private collapseDepth = 0;

  /** True while a collapse is removing cells (see `collapseDisconnected`). */
  get isCollapsing(): boolean { return this.collapseDepth > 0; }

  /** Static hex colours by voxel type, looked up without building an object. */
  private static baseColor(type: number): number {
    switch (type) {
      case VOXEL_DIRT: return 0x8B6914;
      case VOXEL_STONE: return 0x808080;
      case VOXEL_GRASS: return 0x4a8c3f;
      case VOXEL_BUILT: return 0xc4a35a;
      default: return 0xffffff;
    }
  }

  /** Cheap integer hash in [0, 1) for terrain shade variation. */
  private static hash3(a: number, b: number, c: number): number {
    let h = Math.imul(a, 374761393) + Math.imul(b, 668265263) + Math.imul(c, 1440662683);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }

  /** Small deterministic brightness shift per block plus wider patches, so
   *  grass and dirt do not read as one flat sheet. Only runs while a chunk is
   *  rebuilt or a block is chipped, never per frame. */
  private static colorShade(type: number, x: number, y: number, z: number): number {
    if (type !== VOXEL_DIRT && type !== VOXEL_STONE && type !== VOXEL_GRASS && type !== VOXEL_BUILT) return 1;
    const patch = VoxelWorld.hash3(Math.floor(x / 9), Math.floor(z / 9), type * 17 + 5) - 0.5;
    const fine = VoxelWorld.hash3(x, y, z + type * 31) - 0.5;
    return 1 + patch * 0.14 + fine * 0.09;
  }

  /** Reused by updateVoxelColor so a chipped block does not allocate. */
  private readonly colorScratch = new THREE.Color();
  /** Chunks waiting for a remesh; lets an idle frame skip the whole chunk map. */
  private dirtyChunks = 0;

  private static sharedMaterial: THREE.MeshLambertMaterial | null = null;
  /** The terrain is batched per region instead of per chunk: 1600 chunk meshes
   *  were ~60 ms/frame of draw-call overhead on this GPU, and one mesh over the
   *  whole map submitted ~1M quads every frame even with the far half behind the
   *  camera. Regions keep the draw count in the dozens and give the frustum
   *  something to cull again. */
  private readonly batches: Array<RegionBatch | undefined> = [];
  /** 4 chunks = 64 m: small enough for the frustum and the fog radius to drop
   *  regions behind the camera and beyond the haze, still one draw per region. */
  private static readonly CHUNKS_PER_BATCH = 4;
  /** The largest allowed arena is 80 chunks a side, so 20 four-chunk regions
   *  per edge cover it. Only the regions the actual map uses allocate buffers. */
  private static readonly BATCHES_PER_EDGE = 20;
  /** Spare quads a chunk keeps, so a rebuild can grow a little in place. */
  private static readonly SLOT_SLACK = 16;
  /** First size of a region's quad buffer; growth starts from here. */
  private static readonly INITIAL_CAPACITY = 512;

  constructor() {
    this.mesh = new THREE.Group();

    if (!VoxelWorld.sharedMaterial) {
      // Vertex colours carry the block tint, so the material itself stays
      // white. One shared material keeps every region in the same program.
      VoxelWorld.sharedMaterial = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
      // Crisp pixel blocks, grass caps and bevel seams: one shared 16x16
      // detail fetch, then the drifting cloud shadows share the same shader.
      applyTerrainDetail(VoxelWorld.sharedMaterial);
      // Drifting cloud shadows: one baked texture fetch per terrain pixel.
      applyCloudShadow(VoxelWorld.sharedMaterial);
    }

    this.initializeChunks();
    this.generateTerrain();
    this.rebuildAllChunks();
  }

  /** A cell's position inside its chunk as one integer: x and z are 0-15 and y
   *  is offset by 128, which covers the whole column (-32 floor to builds at
   *  33) with room for anything built above the rim. */
  private static cellKey(lx: number, lz: number, ly: number): number {
    return (lx * CHUNK_SIZE + lz) * 512 + ly;
  }

  private getChunkKey(x: number, z: number): number {
    const chunkX = Math.floor(x / CHUNK_SIZE);
    const chunkZ = Math.floor(z / CHUNK_SIZE);
    return (chunkX + 1024) * 8192 + (chunkZ + 1024);
  }

  private getOrCreateChunk(x: number, z: number): Chunk {
    const key = this.getChunkKey(x, z);
    let chunk = this.chunks.get(key);
    if (!chunk) {
      const chunkX = Math.floor(x / CHUNK_SIZE);
      const chunkZ = Math.floor(z / CHUNK_SIZE);
      chunk = {
        voxels: new Map(),
        dirty: false,
        minX: chunkX * CHUNK_SIZE,
        maxX: (chunkX + 1) * CHUNK_SIZE - 1,
        minZ: chunkZ * CHUNK_SIZE,
        maxZ: (chunkZ + 1) * CHUNK_SIZE - 1,
        voxelIndices: new Map(),
        mergedCells: new Set(),
        batch: VoxelWorld.batchIndex(chunkX, chunkZ),
      };
      // `dirty` is the single source of truth: its setter keeps the pending
      // count in step, so a write from anywhere (not only setVoxel) is seen.
      let dirty = false;
      Object.defineProperty(chunk, 'dirty', {
        enumerable: true,
        configurable: true,
        get: () => dirty,
        set: (value: boolean) => {
          const next = !!value;
          if (next === dirty) return;
          dirty = next;
          this.dirtyChunks += next ? 1 : -1;
        },
      });
      this.chunks.set(key, chunk);
    }
    return chunk;
  }

  /** Which region square a chunk coordinate belongs to. */
  private static batchIndex(chunkX: number, chunkZ: number): number {
    const edge = VoxelWorld.BATCHES_PER_EDGE;
    const per = VoxelWorld.CHUNKS_PER_BATCH;
    const half = WORLD_SIZE / 2 / CHUNK_SIZE;
    const bx = Math.min(edge - 1, Math.max(0, Math.floor((chunkX + half) / per)));
    const bz = Math.min(edge - 1, Math.max(0, Math.floor((chunkZ + half) / per)));
    return bz * edge + bx;
  }

  private initializeChunks(): void {
    // Chunk coordinates run -20..20 (WORLD_SIZE/2/CHUNK_SIZE): the rim chunk at
    // +320 stays empty until something builds past the edge.
    const edge = Math.floor(WORLD_SIZE / 2 / CHUNK_SIZE);
    for (let cx = -edge; cx <= edge; cx++) {
      for (let cz = -edge; cz <= edge; cz++) {
        this.getOrCreateChunk(cx * CHUNK_SIZE, cz * CHUNK_SIZE);
      }
    }
  }

  /** Columns whose full depth has been generated on demand. */
  private readonly fullColumns = new Set<number>();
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
    const column = (x + 1024) * 4096 + (z + 1024);
    if (this.fullColumns.has(column)) return;
    this.fullColumns.add(column);
    const height = GROUND_LEVEL + Math.floor(Math.sin(x * 0.1) * Math.cos(z * 0.1) * 2);
    this.generatingColumn = true;
    for (let y = WORLD_FLOOR_Y; y <= height - 3; y++) {
      if (this.editedCells.has(cellKeyString(x, y, z)) || this.getVoxel(x, y, z)) continue;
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
    // The chunk and cell arithmetic is written out rather than calling
    // getChunkKey/cellKey: this is the hottest function in the client (3,000
    // calls a frame: collision, raycasts, the remesh) and the call itself cost
    // as much as the lookup.
    const chunk = this.chunks.get(
      (Math.floor(x / CHUNK_SIZE) + 1024) * 8192 + Math.floor(z / CHUNK_SIZE) + 1024,
    );
    if (!chunk) return null;
    const ly = y + 128;
    if (ly < 0 || ly >= 512) return null;
    return chunk.voxels.get((x - chunk.minX) * CHUNK_SIZE * 512 + (z - chunk.minZ) * 512 + ly) || null;
  }

  setVoxel(x: number, y: number, z: number, type: number, durability: number = VOXEL_MAX_DURABILITY): void {
    const chunk = this.getOrCreateChunk(x, z);
    const key = VoxelWorld.cellKey(x - chunk.minX, z - chunk.minZ, y + 128);
    if (!this.generatingColumn) this.editedCells.add(cellKeyString(x, y, z));
    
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
    if (chunk) chunk.dirty = true;
  }

  isSolid(x: number, y: number, z: number): boolean {
    // Same lookup as getVoxel, without the call, and without building the whole
    // VoxelData when only its presence matters.
    const chunk = this.chunks.get(
      (Math.floor(x / CHUNK_SIZE) + 1024) * 8192 + Math.floor(z / CHUNK_SIZE) + 1024,
    );
    if (!chunk) return false;
    const ly = y + 128;
    if (ly < 0 || ly >= 512) return false;
    const v = chunk.voxels.get((x - chunk.minX) * CHUNK_SIZE * 512 + (z - chunk.minZ) * 512 + ly);
    return v !== undefined && v.type !== VOXEL_AIR;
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

  /** Cell type for the shared support walk (air for anything out of range). */
  private readonly typeAt: CellTypeAt = (x, y, z) => this.getVoxel(x, y, z)?.type ?? VOXEL_AIR;

  canBuild(x: number, y: number, z: number): boolean {
    // Check if within build height limit
    if (y > GROUND_LEVEL + MAX_BUILD_UP) {
      return false;
    }

    // Check if position is already occupied
    if (this.isSolid(x, y, z)) {
      return false;
    }

    // The support walk (src/shared/support.ts, the rule the server runs too)
    // starts from the *filled* cell, so mark it solid for the probe and take it
    // back out afterwards. It is the contact check as well: a cell with nothing
    // solid beside it has no path to natural ground, so a block can never be
    // planted in mid-air to hang there forever.
    const chunk = this.getOrCreateChunk(x, z);
    const key = VoxelWorld.cellKey(x - chunk.minX, z - chunk.minZ, y + 128);
    chunk.voxels.set(key, { type: VOXEL_BUILT, durability: VOXEL_MAX_DURABILITY, x, y, z });
    const supported = hasSupport(x, y, z, this.typeAt);
    chunk.voxels.delete(key);
    return supported;
  }

  /** Damage a cell, removing it once the damage finishes it. `collapse` decides
   *  whether unsupported neighbours come down with it: gunfire and shells leave
   *  it on, while a tool passes false so a dig removes only the cell it struck
   *  and nothing above or beside it falls. */
  damageVoxel(
    x: number, y: number, z: number, damage: number, collapse = true,
  ): { destroyed: boolean; collapsed: number; collapsedVoxels: Array<{ x: number; y: number; z: number; type: number }> } {
    // The bottom layer is bedrock: gunfire and shells can carve everything above
    // it, but never the floor the whole column stands on.
    if (y <= WORLD_FLOOR_Y) return { destroyed: false, collapsed: 0, collapsedVoxels: [] };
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
      
      const key = cellKeyString(nx, ny, nz);
      if (checked.has(key)) continue;
      
      // A neighbour that still reaches the ground stays, and stops the walk
      // there: the unsupported part comes down, not the pillar holding it up.
      if (!hasSupport(nx, ny, nz, this.typeAt)) {
        collectUnsupported(nx, ny, nz, this.typeAt, undefined, toCollapse, checked);
      }
    }

    // Collect voxel data before removing them
    const collapsedVoxels: Array<{ x: number; y: number; z: number; type: number }> = [];
    
    // Remove all unsupported voxels. The flag has to cover the removals only:
    // the support walk above still runs outside it.
    this.collapseDepth++;
    try {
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
    } finally {
      this.collapseDepth--;
    }

    return { count: toCollapse.length, voxels: collapsedVoxels };
  }

  private getColorWithDurability(type: number, durability: number, x: number, y: number, z: number): THREE.Color {
    const factor = durability / VOXEL_MAX_DURABILITY;
    // setHex converts sRGB to the renderer's linear working space, like every
    // other colour in the scene; multiplyScalar darkens in that same space.
    const shade = VoxelWorld.colorShade(type, x, y, z);
    return this.colorScratch.setHex(VoxelWorld.baseColor(type)).multiplyScalar(factor * shade);
  }

  // Fast colour update using the terrain vertex colours
  updateVoxelColor(x: number, y: number, z: number, type: number, durability: number): void {
    const chunk = this.chunks.get(this.getChunkKey(x, z));
    const slot = chunk?.slot;
    if (!chunk || !slot) return;

    const key = VoxelWorld.cellKey(x - chunk.minX, z - chunk.minZ, y + 128);
    // A face merged into a bigger quad shares its vertices with its neighbours,
    // so darkening just this block means cutting the quad: remesh the chunk
    // (the update loop runs a few per frame) instead of patching a colour.
    if (chunk.mergedCells.has(key)) {
      chunk.dirty = true;
      return;
    }
    const quads = chunk.voxelIndices.get(key);
    if (!quads) return;

    const color = this.getColorWithDurability(type, durability, x, y, z);
    const colors = slot.batch.colors.array as Float32Array;
    let first = Infinity;
    let last = -Infinity;
    for (const quad of quads) {
      const o = quad * 12;
      for (let c = 0; c < 4; c++) {
        const v = o + c * 3;
        colors[v] = color.r;
        colors[v + 1] = color.g;
        colors[v + 2] = color.b;
      }
      if (quad < first) first = quad;
      if (quad > last) last = quad;
    }
    const attr = slot.batch.colors;
    if (last >= first) {
      // Only the chipped block's faces are re-sent, not the whole buffer.
      attr.addUpdateRange(first * 12, (last - first + 1) * 12);
      attr.needsUpdate = true;
    }
  }

  /** Merge every queued direction into rectangles. */
  private mergeChunkFaces(buckets: Array<Map<number, FaceCell[]>>, merged: Set<number>): FaceQuad[] {
    const quads: FaceQuad[] = [];
    for (let face = 0; face < 6; face++) {
      for (const [plane, cells] of buckets[face]) this.mergePlane(face, plane, cells, quads, merged);
    }
    return quads;
  }

  /** Greedy rectangle merge of one plane's faces: take the longest run along u
   *  from the current cell, then grow it along v while every cell of the row
   *  matches. A chunk plane is at most 16 x 16 blocks of ground or ~16 x 90 of
   *  cliff face, so the scan is a few hundred integer tests. */
  private mergePlane(face: number, plane: number, cells: FaceCell[], out: FaceQuad[], merged: Set<number>): void {
    let umin = Infinity, umax = -Infinity, vmin = Infinity, vmax = -Infinity;
    for (const c of cells) {
      if (c.u < umin) umin = c.u;
      if (c.u > umax) umax = c.u;
      if (c.v < vmin) vmin = c.v;
      if (c.v > vmax) vmax = c.v;
    }
    const width = umax - umin + 1;
    const height = vmax - vmin + 1;
    const grid = new Int32Array(width * height).fill(-1);
    for (let i = 0; i < cells.length; i++) grid[cells[i].u - umin + (cells[i].v - vmin) * width] = i;
    const used = new Uint8Array(cells.length);

    for (let v = 0; v < height; v++) {
      for (let u = 0; u < width; u++) {
        const at = grid[u + v * width];
        if (at < 0 || used[at]) continue;
        const first = cells[at];
        let w = 1;
        while (u + w < width) {
          const next = grid[u + w + v * width];
          if (next < 0 || used[next] || cells[next].type !== first.type || cells[next].durability !== first.durability) break;
          w++;
        }
        let h = 1;
        grow: while (v + h < height) {
          for (let k = 0; k < w; k++) {
            const next = grid[u + k + (v + h) * width];
            if (next < 0 || used[next] || cells[next].type !== first.type || cells[next].durability !== first.durability) break grow;
          }
          h++;
        }
        for (let dv = 0; dv < h; dv++) {
          for (let du = 0; du < w; du++) {
            const cell = cells[grid[u + du + (v + dv) * width]];
            used[grid[u + du + (v + dv) * width]] = 1;
            // Every cell of a merged run shares one instance, so none of them
            // can be recoloured without re-cutting the quad.
            if (w > 1 || h > 1) merged.add(cell.key);
          }
        }
        out.push({ face, plane, u: first.u, v: first.v, w, h, type: first.type, durability: first.durability, key: first.key, area: w * h });
      }
    }
  }

  private rebuildChunk(key: number): void {
    const chunk = this.chunks.get(key);
    if (!chunk) return;

    // Only faces that touch air are drawn. A surface block used to submit all
    // six sides of a cube even with five of them buried in the ground, and that
    // is where the frame's triangles went: on an integrated GPU, halving the
    // distant terrain cost was the difference between ~45 and 60 fps. Each
    // exposed side is one instanced quad.
    //
    // The exposure test used to cost ~11 ms a rebuild: every voxel and each of
    // its neighbours built an `"x,y,z"` string for the world map. The chunk's
    // own cells are already keyed by their packed position, so an interior
    // voxel is six map lookups and only the chunk border falls back to the
    // world.
    const width = chunk.maxX - chunk.minX + 1;
    const depth = chunk.maxZ - chunk.minZ + 1;
    const solidAt = (x: number, y: number, z: number): boolean => {
      const lx = x - chunk.minX;
      const lz = z - chunk.minZ;
      const ly = y + 128;
      if (lx >= 0 && lx < width && lz >= 0 && lz < depth && ly >= 0 && ly < 512) {
        return chunk.voxels.has((lx * CHUNK_SIZE + lz) * 512 + ly);
      }
      return this.isSolid(x, y, z);
    };

    chunk.voxelIndices.clear();
    chunk.mergedCells.clear();

    // Faces are queued per direction and per plane of that direction, then
    // merged into rectangles before anything is written: the ground alone is
    // 409,600 single-block quads of identical grass at one height, and a run of
    // them is one instance. Cells merge only when their type and durability
    // match, because the instance colour carries both.
    const buckets: Array<Map<number, FaceCell[]>> = [];
    for (let face = 0; face < 6; face++) buckets.push(new Map());
    const queue = (face: number, plane: number, u: number, v: number, type: number, durability: number, key: number): void => {
      const planeCells = buckets[face].get(plane);
      if (planeCells) planeCells.push({ u, v, type, durability, key });
      else buckets[face].set(plane, [{ u, v, type, durability, key }]);
    };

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
      if (!solidPX) queue(0, x, y, z, type, durability, voxelKey);
      if (!solidNX) queue(1, x, y, z, type, durability, voxelKey);
      if (!solidPY) queue(2, y, x, z, type, durability, voxelKey);
      if (!solidPZ) queue(4, z, x, y, type, durability, voxelKey);
      if (!solidNZ) queue(5, z, x, y, type, durability, voxelKey);
      // The load-time map is a shallow shell — three layers of grass and dirt —
      // and the stone underneath is generated only around a player who digs
      // (ensureColumn). Until that happens the shell's lowest cell has a
      // downward face with air under it, and no camera above the ground can
      // ever see it: those were 409,600 of the map's 947,938 faces. A column
      // that *has* been deepened keeps its downward faces, because those are
      // the ceilings of a tunnel somebody dug.
      if (!solidNY && this.fullColumns.has((x + 1024) * 4096 + (z + 1024))) queue(3, y, x, z, type, durability, voxelKey);
    }

    const quads = this.mergeChunkFaces(buckets, chunk.mergedCells);

    if (quads.length === 0) {
      this.releaseSlots(chunk);
      return;
    }

    // The chunk keeps its own range of the world batch across edits: a rebuild
    // that still fits is written in place and uploaded as one ranged
    // bufferSubData, so a dig never re-sends the whole region buffer.
    const slot = this.reserveSlots(chunk, quads.length);
    const batch = slot.batch;
    const offset = slot.first;
    const positions = batch.positions.array as Float32Array;
    const normals = batch.normals.array as Int8Array;
    const colors = batch.colors.array as Float32Array;
    const indices = batch.indices.array as Uint32Array;

    for (let i = 0; i < quads.length; i++) {
      const q = quads[i];
      // Half a block out along the face normal: the quad sits in the gap
      // between this cell and the air cell beside it. The rectangle's centre is
      // the base cell's centre plus half its span, and the plane's local axes
      // are scaled by that span, so one quad covers w x h blocks.
      const midU = (q.w - 1) / 2;
      const midV = (q.h - 1) / 2;
      let px: number, py: number, pz: number;
      let sx: number, sy: number;
      if (q.face === 0 || q.face === 1) {
        // Plane is x, u is y, v is z; the plane's local x runs along z.
        px = q.plane + (q.face === 0 ? 0.5 : -0.5);
        py = q.u + midU;
        pz = q.v + midV;
        sx = q.h;
        sy = q.w;
      } else if (q.face === 2 || q.face === 3) {
        // Plane is y, u is x, v is z.
        px = q.u + midU;
        py = q.plane + (q.face === 2 ? 0.5 : -0.5);
        pz = q.v + midV;
        sx = q.w;
        sy = q.h;
      } else {
        // Plane is z, u is x, v is y.
        px = q.u + midU;
        py = q.v + midV;
        pz = q.plane + (q.face === 4 ? 0.5 : -0.5);
        sx = q.w;
        sy = q.h;
      }

      const axes = FACE_AXES[q.face];
      const hx = sx / 2;
      const hy = sy / 2;
      const slotIndex = offset + i;
      const vBase = slotIndex * 12;
      for (let c = 0; c < 4; c++) {
        const a = CORNER_U[c] * hx;
        const b = CORNER_V[c] * hy;
        const o = vBase + c * 3;
        positions[o] = px + axes.dx[0] * a + axes.dy[0] * b;
        positions[o + 1] = py + axes.dx[1] * a + axes.dy[1] * b;
        positions[o + 2] = pz + axes.dx[2] * a + axes.dy[2] * b;
      }
      // Same winding as PlaneGeometry: (0,2,1) and (2,3,1).
      const b0 = slotIndex * 4;
      const io = slotIndex * 6;
      indices[io] = b0;
      indices[io + 1] = b0 + 2;
      indices[io + 2] = b0 + 1;
      indices[io + 3] = b0 + 2;
      indices[io + 4] = b0 + 3;
      indices[io + 5] = b0 + 1;

      // Cell coordinates of the quad's anchor: this matches the cell that
      // updateVoxelColor passes, so a chipped block keeps its shade.
      let cx: number, cy: number, cz: number;
      if (q.face === 0 || q.face === 1) {
        cx = q.plane; cy = q.u; cz = q.v;
      } else if (q.face === 2 || q.face === 3) {
        cx = q.u; cy = q.plane; cz = q.v;
      } else {
        cx = q.u; cy = q.v; cz = q.plane;
      }
      const color = this.getColorWithDurability(q.type, q.durability, cx, cy, cz);
      for (let c = 0; c < 4; c++) {
        const o = vBase + c * 3;
        normals[o] = axes.n[0] * 127;
        normals[o + 1] = axes.n[1] * 127;
        normals[o + 2] = axes.n[2] * 127;
        colors[o] = color.r;
        colors[o + 1] = color.g;
        colors[o + 2] = color.b;
      }

      // A one-block quad is the only kind a damage recolour can patch in place.
      if (q.area === 1) {
        const list = chunk.voxelIndices.get(q.key);
        if (list) list.push(slotIndex);
        else chunk.voxelIndices.set(q.key, [slotIndex]);
      }
    }

    // A rebuild often has fewer quads than the last one. Zero the spare slots'
    // indices so the old shape's triangles collapse to nothing; their vertices
    // are never referenced. (Unused vertex data costs nothing because the index
    // buffer skips it.)
    for (let i = quads.length; i < slot.capacity; i++) {
      const io = (offset + i) * 6;
      indices[io] = 0;
      indices[io + 1] = 0;
      indices[io + 2] = 0;
      indices[io + 3] = 0;
      indices[io + 4] = 0;
      indices[io + 5] = 0;
    }

    slot.quads = quads.length;
    this.uploadSlot(slot);
  }

  /** Give a chunk the quad range its faces need, in its region batch. A
   *  chunk that still fits keeps its range and is rewritten in place, which is
   *  what keeps a dig cheap: one ranged upload for its vertices instead of a
   *  new mesh and a full re-upload. */
  private reserveSlots(chunk: Chunk, needed: number): ChunkSlot {
    const batch = this.getBatch(chunk.batch);
    let slot = chunk.slot;
    if (slot && slot.capacity >= needed) return slot;
    if (slot) {
      this.hideSlots(slot);
      batch.freeSlots.push({ first: slot.first, capacity: slot.capacity });
      chunk.slot = undefined;
      slot = undefined;
    }
    const reusable = batch.freeSlots.findIndex((free) => free.capacity >= needed);
    let first: number;
    let capacity: number;
    if (reusable >= 0) {
      const free = batch.freeSlots.splice(reusable, 1)[0];
      first = free.first;
      capacity = free.capacity;
    } else {
      first = batch.end;
      capacity = needed + VoxelWorld.SLOT_SLACK;
      batch.end += capacity;
      // The new range has to exist in the buffer before it can be written. 1.5x
      // steps: doubling a multi-megabyte region buffer to make room for a few
      // hundred quads would double the region's memory for nothing. Compaction
      // can leave a region smaller than INITIAL_CAPACITY, so growth starts there.
      if (batch.capacity < batch.end) {
        let grown = Math.max(batch.capacity, VoxelWorld.INITIAL_CAPACITY);
        while (grown < batch.end) grown = Math.ceil(grown * 1.5);
        this.resizeBatch(batch, grown);
      }
      this.syncDrawRange(batch);
    }
    slot = { first, capacity, quads: 0, batch };
    chunk.slot = slot;
    return slot;
  }

  /** Drop a chunk's range back into its region's pool once it has no faces. */
  private releaseSlots(chunk: Chunk): void {
    const slot = chunk.slot;
    if (!slot) return;
    this.hideSlots(slot);
    slot.batch.freeSlots.push({ first: slot.first, capacity: slot.capacity });
    chunk.slot = undefined;
  }

  /** Collapse a range's quads to nothing and upload just its indices. */
  private hideSlots(slot: ChunkSlot): void {
    const batch = slot.batch;
    const indices = batch.indices.array as Uint32Array;
    const start = slot.first * 6;
    const end = (slot.first + slot.capacity) * 6;
    indices.fill(0, start, end);
    batch.indices.addUpdateRange(start, end - start);
    batch.indices.needsUpdate = true;
    slot.quads = 0;
    this.syncDrawRange(batch);
  }

  /** The draw range covers every slot ever handed out; freed or spare slots
   *  have zero indices, so their triangles collapse without uploading vertices. */
  private syncDrawRange(batch: RegionBatch): void {
    batch.geometry.setDrawRange(0, batch.end * 6);
  }

  /** Upload one chunk's vertices and indices. Ranged updates keep a dig from
   *  re-sending a whole region's buffer. */
  private uploadSlot(slot: ChunkSlot): void {
    const { batch } = slot;
    const vStart = slot.first * 12;
    const vCount = slot.capacity * 12;
    batch.positions.addUpdateRange(vStart, vCount);
    batch.positions.needsUpdate = true;
    batch.normals.addUpdateRange(vStart, vCount);
    batch.normals.needsUpdate = true;
    batch.colors.addUpdateRange(vStart, vCount);
    batch.colors.needsUpdate = true;
    const iStart = slot.first * 6;
    batch.indices.addUpdateRange(iStart, slot.capacity * 6);
    batch.indices.needsUpdate = true;
    this.syncDrawRange(batch);
  }

  /** The region batch for a chunk square, created on first use. */
  private getBatch(id: number): RegionBatch {
    const existing = this.batches[id];
    if (existing) return existing;
    const edge = VoxelWorld.BATCHES_PER_EDGE;
    const per = VoxelWorld.CHUNKS_PER_BATCH;
    const halfChunks = WORLD_SIZE / 2 / CHUNK_SIZE;
    // Centre of the square in world metres. The radius covers a chunk's
    // half-voxel face offset and the full dig/build height, so the frustum can
    // test a region with one static sphere instead of recomputing a sphere after
    // every edit (which is what made the single-map batch switch culling off).
    const center = new THREE.Vector3(
      (id % edge) * per * CHUNK_SIZE - halfChunks * CHUNK_SIZE + (per / 2) * CHUNK_SIZE,
      0,
      Math.floor(id / edge) * per * CHUNK_SIZE - halfChunks * CHUNK_SIZE + (per / 2) * CHUNK_SIZE,
    );
    const radius = Math.hypot((per * CHUNK_SIZE) / 2, (per * CHUNK_SIZE) / 2, 40) + 1;
    // 512 quads: most 64 m regions fit outright, larger ones grow once, and a
    // square nobody ever meshes never allocates anything.
    const batch = this.createRegion(VoxelWorld.INITIAL_CAPACITY, center, radius);
    this.mesh.add(batch.mesh);
    this.batches[id] = batch;
    return batch;
  }

  /** A region's merged mesh and its four vertex/index buffers. */
  private createRegion(capacity: number, center: THREE.Vector3, radius: number): RegionBatch {
    const geometry = new THREE.BufferGeometry();
    const positions = new THREE.BufferAttribute(new Float32Array(capacity * 12), 3);
    positions.setUsage(THREE.DynamicDrawUsage);
    const normals = new THREE.BufferAttribute(new Int8Array(capacity * 12), 3, true);
    normals.setUsage(THREE.DynamicDrawUsage);
    const colors = new THREE.BufferAttribute(new Float32Array(capacity * 12), 3);
    colors.setUsage(THREE.DynamicDrawUsage);
    const indices = new THREE.BufferAttribute(new Uint32Array(capacity * 6), 1);
    indices.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('position', positions);
    geometry.setAttribute('normal', normals);
    geometry.setAttribute('color', colors);
    geometry.setIndex(indices);
    geometry.setDrawRange(0, 0);
    // Constant per region: the frustum test costs one sphere, not a scan of
    // every quad in the batch.
    geometry.boundingSphere = new THREE.Sphere(center, radius);
    const mesh = new THREE.Mesh(geometry, VoxelWorld.sharedMaterial!);
    // No shadow map pass (renderer.shadowMap is off in game.ts): cloud shadows
    // come from the baked coverage map sampled in the material shader.
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.matrixAutoUpdate = false;
    mesh.frustumCulled = true;
    return {
      mesh, geometry, positions, normals, colors, indices,
      capacity, end: 0, freeSlots: [], center, radius,
    };
  }

  /** Rebuild one region at `capacity`, keeping every slot number intact. */
  private resizeBatch(batch: RegionBatch, capacity: number): void {
    const next = this.createRegion(capacity, batch.center, batch.radius);
    const used = Math.min(batch.end, batch.capacity);
    (next.positions.array as Float32Array).set(
      (batch.positions.array as Float32Array).subarray(0, used * 12),
    );
    (next.normals.array as Int8Array).set(
      (batch.normals.array as Int8Array).subarray(0, used * 12),
    );
    (next.colors.array as Float32Array).set(
      (batch.colors.array as Float32Array).subarray(0, used * 12),
    );
    (next.indices.array as Uint32Array).set(
      (batch.indices.array as Uint32Array).subarray(0, used * 6),
    );
    next.positions.needsUpdate = true;
    next.normals.needsUpdate = true;
    next.colors.needsUpdate = true;
    next.indices.needsUpdate = true;
    next.end = batch.end;
    next.freeSlots = batch.freeSlots;
    next.geometry.setDrawRange(0, next.end * 6);
    next.mesh.visible = batch.mesh.visible;
    this.mesh.remove(batch.mesh);
    batch.geometry.dispose();
    batch.mesh = next.mesh;
    batch.geometry = next.geometry;
    batch.positions = next.positions;
    batch.normals = next.normals;
    batch.colors = next.colors;
    batch.indices = next.indices;
    batch.capacity = capacity;
    this.mesh.add(next.mesh);
  }

  /** The region mesh holding a world position's faces (inspection and tests). */
  batchMeshFor(x: number, z: number): THREE.Mesh | null {
    const id = VoxelWorld.batchIndex(Math.floor(x / CHUNK_SIZE), Math.floor(z / CHUNK_SIZE));
    return this.batches[id]?.mesh ?? null;
  }

  private rebuildAllChunks(): void {
    for (const [key, chunk] of this.chunks) {
      this.rebuildChunk(key);
      chunk.dirty = false;
    }
    // The growth steps leave up to a third of the buffer unused; a full remesh
    // is the one moment copying the used range pays for itself.
    for (const batch of this.batches) {
      if (batch && batch.capacity > batch.end) this.resizeBatch(batch, Math.max(batch.end, 1));
    }
  }

  /** Hide a region that lies wholly past the fog. The frustum already drops
   *  what is off screen; this drops the far side of the map even when it is in
   *  view, because at 400 m it is drawn in fog colour anyway. */
  cull(x: number, z: number, radius: number): void {
    for (const batch of this.batches) {
      if (!batch) continue;
      batch.mesh.visible =
        batch.end > 0 &&
        Math.hypot(batch.center.x - x, batch.center.z - z) <= radius + batch.radius;
    }
  }

  // Call once per frame to handle deferred rebuilds
  update(forceAll: boolean = false): void {
    // A rebuild re-meshes a whole chunk, and a crater dirties a dozen at once.
    // Rebuilding a fixed four of them put 15 ms into one frame; the frame gets a
    // time budget instead. It always rebuilds at least one chunk, so the queue
    // cannot stall on a frame that is already over budget, then stops as soon as
    // the budget is spent and leaves the rest for the frames that follow.
    if (!forceAll && this.dirtyChunks === 0) {
      this.lastRemeshMs = 0;
      this.lastRebuilt = 0;
      this.remeshBacklog = 0;
      return;
    }
    const budget = forceAll ? Infinity : this.remeshBudgetMs;
    const started = performance.now();
    let rebuilt = 0;
    for (const [key, chunk] of this.chunks) {
      if (!chunk.dirty) continue;
      if (!forceAll && rebuilt > 0 && performance.now() - started >= budget) break;
      this.rebuildChunk(key);
      chunk.dirty = false;
      rebuilt++;
    }
    this.lastRemeshMs = performance.now() - started;
    this.lastRebuilt = rebuilt;
    this.remeshBacklog = this.dirtyChunks;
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

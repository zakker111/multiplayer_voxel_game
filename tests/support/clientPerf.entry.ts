/**
 * The scene `npm run measure:client` measures. The client renders in a browser,
 * so a repeatable probe cannot open one: instead this builds the same scene the
 * game builds, out of the same modules, with no DOM and no GL context, and
 * counts what the renderer would be asked to draw.
 *
 * What is real here: `VoxelWorld` (terrain region batches), `createBotRig` (the
 * bot bodies) and `createPartBatch` / `bakePartSources` (the instancing path the
 * game's `propPart` uses). What is representative rather than real: the prop set,
 * whose part kinds and shapes are copied from the jeep and emplacement builders
 * in `game.ts` so their material and draw-call weight is exercised without
 * pulling the whole Game (camera rig, audio, sockets, DOM) into Node.
 *
 * The numbers the probe reports are the ones a regression moves:
 *   - draw calls: meshes the camera would actually draw, one per instanced mesh
 *     regardless of how many instances it holds;
 *   - materials and geometries *created*: one per part kind, never per prop;
 *   - bake cost: `bakePartSources`, which is `syncBotPartBatches` in the game.
 */
import * as THREE from 'three';
import { VoxelWorld } from '../../src/game/world';
import {
  INSTANCE_COLOR_KEY, MAX_PROP_PART_INSTANCES, bakePartSources, collectPartEntries, createPartBatch,
  type PartBatch, type PartSource,
} from '../../src/game/bodyParts';
import { createBotRig } from '../../src/game/botRig';

export interface ClientPerfOptions {
  /** Bodies with the full rig, one per player in a full match. */
  bots?: number;
  /** Jeeps and emplacements, each a group of parts that share kind batches. */
  props?: number;
  /** Frames of `bakePartSources` to time. */
  frames?: number;
}

export interface ClientPerfReport {
  bots: number;
  props: number;
  frames: number;
  drawCalls: number;
  materials: number;
  textures: number;
  meshes: number;
  instancedMeshes: number;
  instances: number;
  /** Factory calls: one per distinct part kind, never one per part. */
  createdMaterials: number;
  createdGeometries: number;
  distinctKinds: number;
  bakeMs: { mean: number; p50: number; p95: number; p99: number; max: number };
}

/** Part kinds the jeep builder in `game.ts` draws, as [kind, size]. */
const JEEP_PARTS: Array<[string, [number, number, number]]> = [
  ['jeep-2x0.65x3.4', [2, 0.65, 3.4]],
  ['jeep-1.8x0.45x1.15', [1.8, 0.45, 1.15]],
  ['jeep-1.8x0.4x0.7', [1.8, 0.4, 0.7]],
  ['jeep-1.65x0.65x0.12', [1.65, 0.65, 0.12]],
  ['jeep-0.45x0.25x0.12', [0.45, 0.25, 0.12]],
  ['jeep-tire', [0.62, 0.9, 0.9]],
  ['jeep-hub', [0.7, 0.22, 0.5]],
  ['jeep-crew-torso', [0.62, 0.8, 0.42]],
  ['jeep-crew-head', [0.34, 0.34, 0.34]],
  ['jeep-crew-helmet', [0.4, 0.16, 0.4]],
];

/** Part kinds the emplacement builders draw, as [kind, size]. */
const EMPLACEMENT_PARTS: Array<[string, [number, number, number]]> = [
  ['emp-base', [2.2, 0.3, 2.2]],
  ['emp-wall-a', [0.34, 0.75, 1.95]],
  ['emp-wall-b', [0.34, 0.75, 1.95]],
  ['emp-post', [0.2, 1.2, 0.2]],
  ['emp-gun-mount', [0.5, 0.4, 0.5]],
  ['emp-barrel', [0.18, 0.18, 1.4]],
  ['emp-shield', [0.9, 0.6, 0.12]],
  ['emp-crate', [0.8, 0.6, 0.8]],
  ['emp-marking', [1.4, 0.02, 0.3]],
];

const median = (sorted: number[], p: number): number =>
  sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];

export function measureClientScene(options: ClientPerfOptions = {}): ClientPerfReport {
  const bots = options.bots ?? 13;
  const props = options.props ?? 6;
  const frames = options.frames ?? 120;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(70, 16 / 9, 0.1, 400);
  camera.position.set(10, 12, 28);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld(true);
  scene.add(camera);

  // Real terrain: region batches, so the draw count includes what the world costs.
  const world = new VoxelWorld();
  scene.add(world.mesh);
  world.update(true);

  const batches = new Map<string, PartBatch>();
  const sources: PartSource[] = [];
  let createdMaterials = 0;
  let createdGeometries = 0;

  const part = (kind: string, size: [number, number, number], tint: number): THREE.Mesh => {
    const batch = createPartBatch(batches, kind, () => {
      createdGeometries++;
      return new THREE.BoxGeometry(size[0], size[1], size[2]);
    }, () => {
      createdMaterials++;
      return new THREE.MeshLambertMaterial({ color: 0xffffff });
    }, MAX_PROP_PART_INSTANCES);
    if (!batch.mesh.parent) scene.add(batch.mesh);
    const mesh = new THREE.Mesh(batch.mesh.geometry, batch.mesh.material);
    mesh.layers.set(1);
    mesh.userData.botPartKind = kind;
    mesh.userData[INSTANCE_COLOR_KEY] = tint;
    return mesh;
  };

  for (let i = 0; i < bots; i++) {
    const { group } = createBotRig(
      (kind, geometry, material) => {
        const batch = createPartBatch(batches, kind, () => {
          createdGeometries++;
          return geometry();
        }, () => {
          createdMaterials++;
          return material();
        }, MAX_PROP_PART_INSTANCES);
        if (!batch.mesh.parent) scene.add(batch.mesh);
        const mesh = new THREE.Mesh(batch.mesh.geometry, batch.mesh.material);
        mesh.layers.set(1);
        mesh.userData.botPartKind = kind;
        mesh.userData[INSTANCE_COLOR_KEY] = 0xffffff;
        return mesh;
      },
      i % 2 === 0 ? 'blue' : 'red',
      i % 3 === 0 ? 'smg' : 'rifle',
    );
    group.position.set((i % 7) * 2 - 6, 0.5, Math.floor(i / 7) * 2.5);
    scene.add(group);
    sources.push({ group, entries: collectPartEntries(group) });
  }

  for (let i = 0; i < props; i++) {
    const group = new THREE.Group();
    group.position.set((i % 4) * 5 - 7, 0.5, Math.floor(i / 4) * 5);
    const jeep = i % 2 === 0;
    const tint = jeep ? 0x6b7a55 : (i % 4 === 1 ? 0x4a6fa8 : 0xa8544a);
    const parts = jeep ? JEEP_PARTS : EMPLACEMENT_PARTS;
    for (const [kind, size] of parts) {
      const mesh = part(kind, size, tint);
      mesh.position.set((i % 3) - 1, 0.6, (Math.floor(i / 3) % 3) - 1);
      group.add(mesh);
    }
    scene.add(group);
    sources.push({ group, entries: collectPartEntries(group) });
  }

  // Time the per-frame bake the game runs as syncBotPartBatches.
  const times: number[] = [];
  for (let f = 0; f < frames; f++) {
    for (const source of sources) source.group.position.x += 0.002;
    const start = performance.now();
    bakePartSources(sources, batches, MAX_PROP_PART_INSTANCES);
    times.push(performance.now() - start);
  }
  const sorted = [...times].sort((a, b) => a - b);
  const mean = times.reduce((sum, ms) => sum + ms, 0) / times.length;

  // Count what the renderer would be asked for: the same checks it makes.
  scene.updateMatrixWorld(true);
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
  );
  const materials = new Set<string>();
  const textures = new Set<string>();
  let drawCalls = 0;
  let meshes = 0;
  let instancedMeshes = 0;
  let instances = 0;
  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || !mesh.visible || !mesh.layers.test(camera.layers)) return;
    if (mesh.isInstancedMesh && mesh.count === 0) return;
    if (mesh.frustumCulled && !frustum.intersectsObject(mesh)) return;
    drawCalls++;
    meshes++;
    if (mesh.isInstancedMesh) {
      instancedMeshes++;
      instances += mesh.count;
    }
    const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of list) {
      if (!material) continue;
      materials.add(material.uuid);
      const map = (material as THREE.MeshLambertMaterial).map;
      if (map) textures.add(map.uuid);
    }
  });

  return {
    bots,
    props,
    frames,
    drawCalls,
    materials: materials.size,
    textures: textures.size,
    meshes,
    instancedMeshes,
    instances,
    createdMaterials,
    createdGeometries,
    distinctKinds: batches.size,
    bakeMs: {
      mean: Number(mean.toFixed(3)),
      p50: Number(median(sorted, 0.5).toFixed(3)),
      p95: Number(median(sorted, 0.95).toFixed(3)),
      p99: Number(median(sorted, 0.99).toFixed(3)),
      max: Number(sorted[sorted.length - 1].toFixed(3)),
    },
  };
}

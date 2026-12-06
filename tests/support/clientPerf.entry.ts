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
import {
  EFFECT_FAMILIES, EFFECT_NO_ROTATION, EFFECT_ONE, EffectWriter, MAX_LIVE_SPARKS, MAX_LIVE_TRACERS,
  createEffectBatch, pushRetiringOldest, trimSparksToCap,
  type EffectFamily,
} from '../../src/game/effectInstances';

export interface ClientPerfOptions {
  /** Bodies with the full rig, one per player in a full match. */
  bots?: number;
  /** Jeeps and emplacements, each a group of parts that share kind batches. */
  props?: number;
  /** Frames of `bakePartSources` to time. */
  frames?: number;
}

export interface EffectPerfOptions {
  /** Frames of the instance write pass to time. */
  frames?: number;
}

export interface EffectPerfReport {
  /** Particles the load draws. */
  instances: number;
  /** Distinct families: one geometry and one material each. */
  families: number;
  /** The old shape: a mesh, and for most families a geometry and material, per
   *  effect part. Modelled from the builders in `game.ts`. */
  legacy: { drawCalls: number; materials: number; geometries: number };
  /** The instanced shape: one draw call per family, whatever the count. */
  batched: { drawCalls: number; materials: number; geometries: number };
  writeMs: { mean: number; p50: number; p95: number; p99: number; max: number };
}

export interface ClientPerfReport {
  bots: number;
  props: number;
  frames: number;
  drawCalls: number;
  materials: number;
  textures: number;
  instancedMeshes: number;
  instances: number;
  /** Factory calls: one per distinct part kind, never one per part. */
  createdMaterials: number;
  createdGeometries: number;
  distinctKinds: number;
  bakeMs: { mean: number; p50: number; p95: number; p99: number; max: number };
  /** Effects, the other half of a firefight's draw calls. */
  effects: EffectPerfReport;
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

  /** A part placeholder: it names the batch (and carries the instance tint),
   *  and sits on a layer the camera does not see, because the batch draws it. */
  const batchedPart = (
    kind: string, geometry: () => THREE.BufferGeometry, material: () => THREE.Material, tint: number,
  ): THREE.Mesh => {
    const batch = createPartBatch(batches, kind, () => {
      createdGeometries++;
      return geometry();
    }, () => {
      createdMaterials++;
      return material();
    }, MAX_PROP_PART_INSTANCES);
    if (!batch.mesh.parent) scene.add(batch.mesh);
    const part = new THREE.Mesh(batch.mesh.geometry, batch.mesh.material);
    part.layers.set(1);
    part.userData.botPartKind = kind;
    part.userData[INSTANCE_COLOR_KEY] = tint;
    return part;
  };

  for (let i = 0; i < bots; i++) {
    const { group } = createBotRig(
      (kind, geometry, material) => batchedPart(kind, geometry, material, 0xffffff),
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
      const mesh = batchedPart(
        kind,
        () => new THREE.BoxGeometry(size[0], size[1], size[2]),
        () => new THREE.MeshLambertMaterial({ color: 0xffffff }),
        tint,
      );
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
    bakePartSources(sources, batches);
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
  let instancedMeshes = 0;
  let instances = 0;
  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || !mesh.visible || !mesh.layers.test(camera.layers)) return;
    if (mesh.isInstancedMesh && mesh.count === 0) return;
    if (mesh.frustumCulled && !frustum.intersectsObject(mesh)) return;
    drawCalls++;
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

  const effects = measureEffectScene({ frames });

  return {
    bots,
    props,
    frames,
    effects,
    drawCalls,
    materials: materials.size,
    textures: textures.size,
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

/** One particle of the effect load: a family, a pose and its tint. */
interface EffectInstance {
  family: EffectFamily;
  color: number;
  opacity: number;
  scale: THREE.Vector3;
  position: THREE.Vector3;
}

/**
 * One firefight's worth of effects, drawn the old way (a mesh per part, a
 * geometry and material per effect for most families) and the instanced way, so
 * the draw-call difference is counted, not asserted.
 *
 * The load is the one the live probe spawns for its own measurement: 20 tracers,
 * 8 muzzle flashes (core, flame, two blades, five sparks each), 12 impacts
 * (flash, dust, ring, four chips each), 20 brass casings and one capture's 32
 * fireworks.
 */
const EFFECT_LOAD = { tracers: 20, flashes: 8, impacts: 12, shells: 20, fireworks: 32 };

export function measureEffectScene(options: EffectPerfOptions = {}): EffectPerfReport {
  const frames = options.frames ?? 120;
  const { tracers, flashes, impacts, shells, fireworks } = EFFECT_LOAD;

  const load: EffectInstance[] = [];
  let index = 0;
  const add = (family: EffectFamily, color: number, scale = 1, opacity = 1): void => {
    load.push({
      family,
      color,
      opacity,
      scale: new THREE.Vector3(scale, scale, scale),
      position: new THREE.Vector3((index % 9) - 4, (Math.floor(index / 9) % 5), -((index % 11) + 3)),
    });
    index++;
  };

  for (let n = 0; n < tracers; n++) add('tracer', 0xffea00, 1, 0.95);
  for (let n = 0; n < flashes; n++) {
    add('flashCore', 0xffffff);
    add('flashFlame', 0xffaa00, 1, 0.85);
    add('flashBar', 0xffea00, 1, 0.9);
    add('flashBar', 0xffea00, 1, 0.9);
    for (let s = 0; s < 5; s++) add('spark', 0xffdd44, 1, 0.95);
  }
  for (let n = 0; n < impacts; n++) {
    add('impactFlash', 0xfff1a8, 1, 0.95);
    add('impactFlash', 0xd8cdb4, 1.4, 0.5);
    add('impactRing', 0xffc44d, 1, 0.75);
    for (let c = 0; c < 4; c++) add('impactChip', 0xffdd77, 1, 0.95);
  }
  for (let n = 0; n < shells; n++) add('shell', 0xffffff);
  for (let n = 0; n < fireworks; n++) add('firework', 0x4488ff);

  // The old shape. Impact parts shared one geometry per part kind (the game held
  // one impactFlashGeometry/impactRingGeometry/impactChipGeometry); every other
  // family created its geometry and material per effect.
  const sharedGeometry = new Map<EffectFamily, THREE.BufferGeometry>();
  let legacyMaterials = 0;
  let legacyGeometries = 0;
  const legacyMeshes: THREE.Mesh[] = [];
  const sharesGeometry = (family: EffectFamily): boolean =>
    family === 'impactFlash' || family === 'impactRing' || family === 'impactChip';
  for (const effect of load) {
    const factory = EFFECT_FAMILIES[effect.family]();
    let geometry = factory.geometry;
    if (sharesGeometry(effect.family)) {
      const existing = sharedGeometry.get(effect.family);
      if (existing) {
        geometry.dispose();
        geometry = existing;
      } else {
        sharedGeometry.set(effect.family, geometry);
        legacyGeometries++;
      }
    } else {
      legacyGeometries++;
    }
    legacyMaterials++;
    const mesh = new THREE.Mesh(geometry, factory.material);
    mesh.position.copy(effect.position);
    mesh.scale.copy(effect.scale);
    legacyMeshes.push(mesh);
  }

  // The instanced shape: one batch and one writer per family.
  const scene = new THREE.Scene();
  const writers = new Map<EffectFamily, EffectWriter>();
  for (const effect of load) {
    if (writers.has(effect.family)) continue;
    const { geometry, material } = EFFECT_FAMILIES[effect.family]();
    writers.set(effect.family, new EffectWriter(createEffectBatch(scene, geometry, material)));
  }
  const writeFrame = (): void => {
    for (const writer of writers.values()) writer.reset();
    for (const effect of load) {
      const writer = writers.get(effect.family)!;
      // Mirrors the game: sparks never rotate, so they take the flat write.
      if (effect.family === 'spark') writer.pushFlat(effect.position, effect.color, effect.opacity);
      else writer.push(effect.position, EFFECT_NO_ROTATION, effect.scale, effect.color, effect.opacity);
    }
    for (const writer of writers.values()) writer.finish();
  };
  writeFrame();

  // Count what the meshes reference, so "one material and geometry per family"
  // is read off the objects rather than assumed from the mesh count.
  let batchedDrawCalls = 0;
  const batchedMaterials = new Set<string>();
  const batchedGeometries = new Set<string>();
  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || !mesh.visible) return;
    if ((mesh as THREE.InstancedMesh).isInstancedMesh && (mesh as THREE.InstancedMesh).count === 0) return;
    batchedDrawCalls++;
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      if (material) batchedMaterials.add(material.uuid);
    }
    batchedGeometries.add(mesh.geometry.uuid);
  });

  const times: number[] = [];
  for (let f = 0; f < frames; f++) {
    const start = performance.now();
    writeFrame();
    times.push(performance.now() - start);
  }
  const sortedTimes = [...times].sort((a, b) => a - b);
  const meanTime = times.reduce((sum, ms) => sum + ms, 0) / times.length;

  return {
    instances: load.length,
    families: writers.size,
    legacy: { drawCalls: legacyMeshes.length, materials: legacyMaterials, geometries: legacyGeometries },
    batched: {
      drawCalls: batchedDrawCalls,
      materials: batchedMaterials.size,
      geometries: batchedGeometries.size,
    },
    writeMs: {
      mean: Number(meanTime.toFixed(3)),
      p50: Number(median(sortedTimes, 0.5).toFixed(3)),
      p95: Number(median(sortedTimes, 0.95).toFixed(3)),
      p99: Number(median(sortedTimes, 0.99).toFixed(3)),
      max: Number(sortedTimes[sortedTimes.length - 1].toFixed(3)),
    },
  };
}

/**
 * Sustained fire through the real live-effect budget: shots arrive faster than
 * their effects expire, so the tracer list and the sparks held inside flashes
 * must stay at their caps instead of growing with the shot rate.
 *
 * Nothing here is re-implemented: it calls the same `pushRetiringOldest` the
 * tracer uses and applies the spark cap (`MuzzleFlashPool.trimSparks` enforces
 * the same cap in the game), with the lives the game gives them (a muzzle flash
 * lives 70 ms, a tracer covers its 350 m at 280 m/s). The peaks are what a
 * regression moves: they should sit on the caps no matter how long the fire
 * lasts.
 */
export function measureSustainedFire(options: {
  frames?: number;
  shotsPerFrame?: number;
  sparksPerShot?: number;
  flashFrames?: number;
  tracerFrames?: number;
} = {}): {
  shots: number;
  frames: number;
  tracers: { cap: number; peak: number; final: number };
  sparks: { cap: number; peak: number; final: number; oldestFlash: number; newestFlash: number };
} {
  const frames = options.frames ?? 600;
  const shotsPerFrame = options.shotsPerFrame ?? 4;
  const sparksPerShot = options.sparksPerShot ?? 6;
  // 70 ms at 60 Hz, as in `game.ts` (MUZZLE_FLASH_SECONDS).
  const flashFrames = options.flashFrames ?? Math.round(0.07 * 60);
  // 350 m at 280 m/s, the tracer's default range and speed.
  const tracerFrames = options.tracerFrames ?? Math.round((350 / 280) * 60);

  type Tracer = { fired: number; bornFrame: number };
  type Flash = { bornFrame: number; sparks: Array<{ fired: number }> };

  const tracers: Tracer[] = [];
  const flashes: Flash[] = [];
  let fired = 0;
  let tracerPeak = 0;
  let sparkPeak = 0;
  const liveSparks = (): number => flashes.reduce((total, flash) => total + flash.sparks.length, 0);

  for (let frame = 0; frame < frames; frame++) {
    // What the game's step loop retires: a flash when its 70 ms are up, a
    // tracer when it has reached its target.
    while (flashes.length > 0 && frame - flashes[0].bornFrame >= flashFrames) flashes.shift();
    while (tracers.length > 0 && frame - tracers[0].bornFrame >= tracerFrames) tracers.shift();

    for (let shot = 0; shot < shotsPerFrame; shot++) {
      fired++;
      pushRetiringOldest(tracers, { fired, bornFrame: frame }, MAX_LIVE_TRACERS);
      flashes.push({ bornFrame: frame, sparks: Array.from({ length: sparksPerShot }, () => ({ fired })) });
      trimSparksToCap(flashes);
    }

    tracerPeak = Math.max(tracerPeak, tracers.length);
    sparkPeak = Math.max(sparkPeak, liveSparks());
  }

  return {
    shots: fired,
    frames,
    tracers: { cap: MAX_LIVE_TRACERS, peak: tracerPeak, final: tracers.length },
    sparks: {
      cap: MAX_LIVE_SPARKS,
      peak: sparkPeak,
      final: liveSparks(),
      oldestFlash: flashes[0]?.sparks.length ?? 0,
      newestFlash: flashes[flashes.length - 1]?.sparks.length ?? 0,
    },
  };
}

// The batch primitives, so tests can pin the per-instance alpha, the
// one-material-per-family rule and the live-effect caps directly instead of only
// through the counts.
export { EFFECT_FAMILIES, MAX_LIVE_SPARKS, MAX_LIVE_TRACERS, EffectWriter, createEffectBatch } from '../../src/game/effectInstances';

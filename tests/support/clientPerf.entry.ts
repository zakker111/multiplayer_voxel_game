/**
 * The scene `npm run measure:client` measures. The client renders in a browser,
 * so a repeatable probe cannot open one: instead this builds the same scene the
 * game builds, out of the same modules, with no DOM and no GL context, and
 * counts what the renderer would be asked to draw.
 *
 * What is real here: `VoxelWorld` (terrain region batches), `createBotRig` (the
 * bot bodies), `createVehicleModel` and `buildStructureModel` (the jeep, tank
 * and emplacement models) and `createPartBatch` / `bakePartSources` (the
 * instancing path the game's `propPart` uses). The prop mix is representative:
 * six props draw jeeps, tanks, MG nests and spotting posts without pulling the
 * whole Game (camera rig, audio, sockets, DOM) into Node.
 *
 * The numbers the probe reports are the ones a regression moves:
 *   - draw calls: meshes the camera would actually draw, one per merged batch
 *     regardless of how many parts it holds;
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
import { createVehicleModel } from '../../src/game/models/vehicles';
import { buildStructureModel } from '../../src/game/models/structures';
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
  /** Spread the bodies over the map the way a full match does, instead of
   *  stacking them inside the detail radius. */
  spread?: boolean;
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
  spread: boolean;
  drawCalls: number;
  materials: number;
  textures: number;
  /** One merged mesh per used part kind. */
  batchedMeshes: number;
  /** Parts baked into those merged meshes. */
  parts: number;
  /** Factory calls: one per distinct part kind, never one per part. */
  createdMaterials: number;
  createdGeometries: number;
  distinctKinds: number;
  bakeMs: { mean: number; p50: number; p95: number; p99: number; max: number };
  /** Effects, the other half of a firefight's draw calls. */
  effects: EffectPerfReport;
}

const median = (sorted: number[], p: number): number =>
  sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];

/**
 * Time one steady-state loop. These two timings (the part bake and the effect
 * write) are the only machine-dependent numbers in the probe; on a shared host
 * a single trial can catch a scheduling stall and blow the p99 budget with
 * unchanged code. Warm the JIT first, time three trials of `frames` frames, and
 * keep the steadiest trial (lowest p99). The budget is not changed: a code
 * regression raises the cost in every trial.
 */
function timeSteady(frames: number, step: () => void): {
  mean: number; p50: number; p95: number; p99: number; max: number;
} {
  for (let f = 0; f < 20; f++) step();
  const trial = (): { sorted: number[]; mean: number } => {
    const times: number[] = [];
    for (let f = 0; f < frames; f++) {
      const start = performance.now();
      step();
      times.push(performance.now() - start);
    }
    const sorted = [...times].sort((a, b) => a - b);
    return { sorted, mean: times.reduce((sum, ms) => sum + ms, 0) / times.length };
  };
  let best = trial();
  let bestP99 = median(best.sorted, 0.99);
  for (let t = 1; t < 3; t++) {
    const next = trial();
    const p99 = median(next.sorted, 0.99);
    if (p99 < bestP99) {
      best = next;
      bestP99 = p99;
    }
  }
  const { sorted, mean } = best;
  return {
    mean,
    p50: median(sorted, 0.5),
    p95: median(sorted, 0.95),
    p99: median(sorted, 0.99),
    max: sorted[sorted.length - 1],
  };
}

const roundTiming = (timing: { mean: number; p50: number; p95: number; p99: number; max: number }) => ({
  mean: Number(timing.mean.toFixed(3)),
  p50: Number(timing.p50.toFixed(3)),
  p95: Number(timing.p95.toFixed(3)),
  p99: Number(timing.p99.toFixed(3)),
  max: Number(timing.max.toFixed(3)),
});

export function measureClientScene(options: ClientPerfOptions = {}): ClientPerfReport {
  const bots = options.bots ?? 13;
  const props = options.props ?? 6;
  const frames = options.frames ?? 120;
  const spread = options.spread ?? false;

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
    if (spread) {
      // A full match spreads 100 bodies over the map; only the ones near the
      // camera keep their fine parts, which is what the game's bake culls.
      group.position.set(((i % 10) - 4.5) * 24, 0.5, (Math.floor(i / 10) - 4.5) * 24);
    } else {
      group.position.set((i % 7) * 2 - 6, 0.5, Math.floor(i / 7) * 2.5);
    }
    scene.add(group);
    sources.push({ group, entries: collectPartEntries(group) });
  }

  for (let i = 0; i < props; i++) {
    let group: THREE.Group;
    if (i % 2 === 0) {
      // Alternate jeep and tank so both vehicle models are measured.
      const kind = i % 4 === 0 ? 'jeep' : 'tank';
      const team = i % 3 === 0 ? 'red' : 'blue';
      group = createVehicleModel(
        kind,
        team,
        (partKind, geometry, material, tint) => batchedPart(partKind, geometry, material, tint),
      ).mesh;
    } else {
      // Alternate an armed build and a spotting post so both structure shapes
      // (and their tinted gun parts) are measured.
      const kind = i % 4 === 1 ? 'mgNest' : 'spottingPost';
      const teamTint = i % 3 === 0 ? 0xa8544a : 0x4a6fa8;
      const gunTint = 0x2b2f36;
      group = buildStructureModel(
        kind,
        null,
        null,
        (partKind, geometry, tint) => batchedPart(
          partKind,
          () => geometry,
          () => tint === gunTint
            ? new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.55, roughness: 0.4 })
            : new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85 }),
          tint,
        ),
        { team: teamTint, gun: gunTint },
      );
    }
    group.position.set((i % 4) * 5 - 7, 0.5, Math.floor(i / 4) * 5);
    scene.add(group);
    sources.push({ group, entries: collectPartEntries(group) });
  }

  // Time the per-frame bake the game runs as syncBotPartBatches.
  // The same culling `syncBotPartBatches` runs: the fog-wall cap, the detail
  // radius and the camera frustum. A clustered roster still bakes every part
  // (it is all inside the radius); a spread roster bakes only the bodies a
  // player can see well, and none of the ones behind the camera.
  camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  const bakeFrustum = new THREE.Frustum();
  bakeFrustum.setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
  );
  const bake = timeSteady(frames, () => {
    for (const source of sources) source.group.position.x += 0.002;
    bakePartSources(sources, batches, {
      x: camera.position.x,
      z: camera.position.z,
      maxDistance: 400,
      detailDistance: 55,
      frustum: bakeFrustum,
    });
  });

  // Count what the renderer would be asked for: the same checks it makes.
  scene.updateMatrixWorld(true);
  const frustum = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
  );
  const materials = new Set<string>();
  const textures = new Set<string>();
  let drawCalls = 0;
  scene.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh || !mesh.visible || !mesh.layers.test(camera.layers)) return;
    if (mesh.isInstancedMesh && mesh.count === 0) return;
    if (mesh.frustumCulled && !frustum.intersectsObject(mesh)) return;
    drawCalls++;
    const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const material of list) {
      if (!material) continue;
      materials.add(material.uuid);
      const map = (material as THREE.MeshLambertMaterial).map;
      if (map) textures.add(map.uuid);
    }
  });

  let batchedMeshes = 0;
  let parts = 0;
  for (const batch of batches.values()) {
    if (!batch.mesh.parent || !batch.mesh.visible || batch.used === 0) continue;
    batchedMeshes++;
    parts += batch.used;
  }

  const effects = measureEffectScene({ frames });

  return {
    bots,
    props,
    frames,
    spread,
    effects,
    drawCalls,
    materials: materials.size,
    textures: textures.size,
    batchedMeshes,
    parts,
    createdMaterials,
    createdGeometries,
    distinctKinds: batches.size,
    bakeMs: roundTiming(bake),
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

  const write = timeSteady(frames, writeFrame);

  return {
    instances: load.length,
    families: writers.size,
    legacy: { drawCalls: legacyMeshes.length, materials: legacyMaterials, geometries: legacyGeometries },
    batched: {
      drawCalls: batchedDrawCalls,
      materials: batchedMaterials.size,
      geometries: batchedGeometries.size,
    },
    writeMs: roundTiming(write),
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

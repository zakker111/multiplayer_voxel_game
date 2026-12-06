/**
 * Headless allocation probe for a muzzle flash.
 *
 * A shot used to allocate four part objects, their positions/rotations/scales,
 * the sparks array and 4–6 spark objects with cloned vectors. This file keeps a
 * copy of that old spawn path so `measure:alloc` can put the pooled path beside
 * it and report measured heap growth per shot instead of an estimate. The copy
 * is benchmark only; it is not imported by the game.
 *
 * The measured shots are retained in a pre-sized array and the pooled objects
 * are all created before the reading. Retaining them keeps a garbage collection
 * from freeing the very allocations being measured; this is a spawn-only probe,
 * deliberately separate from the live 32-flash cap (which `measureSustainedFire`
 * and the effect tests cover).
 */
import * as THREE from 'three';
import {
  EFFECT_FORWARD, type EffectFamily,
} from '../../src/game/effectInstances';
import {
  MuzzleFlashPool, type MuzzleFlash, type MuzzleFlashPart, type MuzzleFlashSpark,
} from '../../src/game/muzzleFlashPool';

const FLASH_SECONDS = 0.07;

/** The former flash shape, before `sparkCount` existed. */
interface LegacyFlash {
  parts: MuzzleFlashPart[];
  sparks: MuzzleFlashSpark[];
  life: number;
  maxLife: number;
}

function legacySpawn(
  position: THREE.Vector3,
  direction: THREE.Vector3,
  sparkCount: number,
): LegacyFlash {
  const quaternion = new THREE.Quaternion().setFromUnitVectors(EFFECT_FORWARD, direction.clone().normalize());
  const blade = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
  const part = (
    family: EffectFamily, offset: THREE.Vector3, local: THREE.Quaternion, scale: THREE.Vector3,
    color: number, opacity: number,
  ) => ({
    family,
    position: position.clone().add(offset.clone().applyQuaternion(quaternion)),
    quaternion: quaternion.clone().multiply(local),
    scale,
    color,
    opacity,
  });
  const parts = [
    part('flashCore', new THREE.Vector3(0, 0, 0.04), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1), 0xffffff, 1),
    part('flashFlame', new THREE.Vector3(0, 0, 0.12), blade, new THREE.Vector3(1, 1, 1), 0xffaa00, 0.85),
    part('flashBar', new THREE.Vector3(0, 0, 0.06), new THREE.Quaternion(), new THREE.Vector3(0.24, 0.015, 0.015), 0xffea00, 0.9),
    part('flashBar', new THREE.Vector3(0, 0, 0.06), new THREE.Quaternion(), new THREE.Vector3(0.015, 0.24, 0.015), 0xffea00, 0.9),
  ];

  const sparks: Array<{ position: THREE.Vector3; velocity: THREE.Vector3 }> = [];
  for (let s = 0; s < sparkCount; s++) {
    sparks.push({
      position: position.clone(),
      velocity: direction.clone().multiplyScalar(9 + Math.random() * 9).add(new THREE.Vector3(
        (Math.random() - 0.5) * 6,
        (Math.random() - 0.5) * 6,
        (Math.random() - 0.5) * 6,
      )),
    });
  }

  return { parts, sparks, life: 0, maxLife: FLASH_SECONDS };
}

export interface MuzzleFlashAllocationReport {
  shots: number;
  warmupShots: number;
  /** Steady-state spawn: every pool slot was spawned once before the reading. */
  pooled: { bytes: number; bytesPerShot: number };
  legacy: { bytes: number; bytesPerShot: number };
  /**
   * The former reading, which first-touched each of the `shots` pool slots
   * during the measured loop. It is one-time cost per slot, not per reuse.
   */
  cold: { bytes: number; bytesPerShot: number };
  /** The same retain/GC loop with no spawn: the measurement's noise floor. */
  control: { bytes: number; bytesPerShot: number };
  /** Pooled spawn cost after subtracting that floor. */
  pooledOverControlBytesPerShot: number;
  savedBytesPerShot: number;
  reductionPercent: number;
}

const heapUsed = (): number => process.memoryUsage().heapUsed;

function forceGc(): void {
  const gc = (globalThis as { gc?: () => void }).gc;
  if (!gc) throw new Error('measureMuzzleFlashAllocation needs node --expose-gc');
  gc();
}

function measureRun<T>(
  shots: number,
  warmup: number,
  spawn: () => T,
  release?: (value: T) => void,
): { bytes: number; bytesPerShot: number } {
  const warm = new Array<T>(warmup);
  for (let i = 0; i < warmup; i++) warm[i] = spawn();
  // Return pooled warm-up objects, then drop the results before the forced GC
  // so the reading starts clean.
  if (release) for (let i = 0; i < warmup; i++) release(warm[i]);
  warm.length = 0;
  forceGc();

  const out = new Array<T>(shots);
  const before = heapUsed();
  for (let i = 0; i < shots; i++) out[i] = spawn();
  // Pin the results: a local array never read after the loop can be treated as
  // dead, which would let the GC free the flashes this probe is measuring. Keep
  // earlier readings alive too, so a second in-process measurement does not
  // collect the first one and report a negative delta.
  const sinks = globalThis as { __muzzleFlashAllocationSinks?: unknown[][] };
  (sinks.__muzzleFlashAllocationSinks ??= []).push(out);
  // Every shot is retained in `out`, so the post-loop GC promotes exactly the
  // objects the spawn path allocated and frees transient heap noise.
  forceGc();
  const bytes = heapUsed() - before;
  return { bytes, bytesPerShot: bytes / shots };
}

function optionsWithDefaults(options: { shots?: number; warmupShots?: number }): {
  shots: number;
  warmupShots: number;
  position: THREE.Vector3;
  direction: THREE.Vector3;
} {
  return {
    shots: options.shots ?? 10_000,
    warmupShots: options.warmupShots ?? 2_000,
    position: new THREE.Vector3(1, 2, 3),
    direction: new THREE.Vector3(0, 0, 1),
  };
}

/** Measure the old per-shot spawn path. Run this alone in its own process. */
export function measureLegacyAllocation(options: { shots?: number; warmupShots?: number } = {}): {
  shots: number;
  warmupShots: number;
  bytes: number;
  bytesPerShot: number;
} {
  const { shots, warmupShots, position, direction } = optionsWithDefaults(options);
  return {
    shots,
    warmupShots,
    ...measureRun(shots, warmupShots, () => legacySpawn(position, direction, 6)),
  };
}

/**
 * Measure steady-state pooled spawn. Run this alone in its own process.
 *
 * The pool is constructed before the reading, so allocation of the flash,
 * vector and quaternion objects is excluded. Each slot is also spawned and
 * *retained* once, GCed, released and GCed before the reading. That retained
 * pass is what makes the first real values on each slot old-space values; it
 * is one-time per pool slot, like the game's 32 slots warming up, and must not
 * be charged to every later spawn.
 */
export function measurePooledAllocation(options: { shots?: number; warmupShots?: number } = {}): {
  shots: number;
  warmupShots: number;
  bytes: number;
  bytesPerShot: number;
} {
  const { shots, warmupShots, position, direction } = optionsWithDefaults(options);
  const pool = new MuzzleFlashPool(shots);
  // Keep the warm flashes live across the GC so their first real values are
  // promoted. Then return every slot before the measured loop.
  const warm = new Array<MuzzleFlash>(shots);
  for (let i = 0; i < shots; i++) warm[i] = pool.spawn(position, direction, 6, FLASH_SECONDS);
  forceGc();
  for (let i = 0; i < shots; i++) pool.release(warm[i]);
  warm.length = 0;
  forceGc();
  return {
    shots,
    warmupShots,
    ...measureRun(
      shots,
      warmupShots,
      () => pool.spawn(position, direction, 6, FLASH_SECONDS),
      (flash) => pool.release(flash),
    ),
  };
}

/**
 * Measure the former pooled reading: every pool slot's first retained spawn
 * happens inside the measured loop. Kept as the control that explains the
 * 0.06 KiB/shot residual as one-time cost per slot, not per spawn.
 * Run this alone in its own process.
 */
export function measureColdAllocation(options: { shots?: number; warmupShots?: number } = {}): {
  shots: number;
  warmupShots: number;
  bytes: number;
  bytesPerShot: number;
} {
  const { shots, warmupShots, position, direction } = optionsWithDefaults(options);
  const pool = new MuzzleFlashPool(shots);
  return {
    shots,
    warmupShots,
    ...measureRun(
      shots,
      warmupShots,
      () => pool.spawn(position, direction, 6, FLASH_SECONDS),
      (flash) => pool.release(flash),
    ),
  };
}

/**
 * Measure the probe's own cost: the same warm-up, pre-sized retention array,
 * heap delta and forced GC, but no spawn call at all. Whatever this reports is
 * the noise floor of `measureRun`, not an allocation made by the effect path.
 * Run this alone in its own process.
 */
export function measureControlAllocation(options: { shots?: number; warmupShots?: number } = {}): {
  shots: number;
  warmupShots: number;
  bytes: number;
  bytesPerShot: number;
} {
  const { shots, warmupShots } = optionsWithDefaults(options);
  const retained = {};
  return {
    shots,
    warmupShots,
    ...measureRun(shots, warmupShots, () => retained),
  };
}

/** Combine three isolated readings (the script measures each in a child process). */
export function combineAllocationReports(
  legacy: { shots: number; warmupShots: number; bytes: number; bytesPerShot: number },
  pooled: { shots: number; warmupShots: number; bytes: number; bytesPerShot: number },
  cold: { shots: number; warmupShots: number; bytes: number; bytesPerShot: number },
  control: { shots: number; warmupShots: number; bytes: number; bytesPerShot: number },
): MuzzleFlashAllocationReport {
  const savedBytesPerShot = legacy.bytesPerShot - pooled.bytesPerShot;
  return {
    shots: legacy.shots,
    warmupShots: legacy.warmupShots,
    pooled: { bytes: pooled.bytes, bytesPerShot: pooled.bytesPerShot },
    legacy: { bytes: legacy.bytes, bytesPerShot: legacy.bytesPerShot },
    cold: { bytes: cold.bytes, bytesPerShot: cold.bytesPerShot },
    control: { bytes: control.bytes, bytesPerShot: control.bytesPerShot },
    pooledOverControlBytesPerShot: pooled.bytesPerShot - control.bytesPerShot,
    savedBytesPerShot,
    reductionPercent: legacy.bytesPerShot === 0 ? 0 : (savedBytesPerShot / legacy.bytesPerShot) * 100,
  };
}

export { MuzzleFlashPool, MUZZLE_FLASH_PART_SPECS } from '../../src/game/muzzleFlashPool';

import * as THREE from 'three';
import { EFFECT_FORWARD, MAX_LIVE_SPARKS, type EffectFamily } from './effectInstances';

/** One fixed part of a flash: core, flame or one star-burst blade. */
export interface MuzzleFlashPart {
  family: EffectFamily;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  scale: THREE.Vector3;
  color: number;
  opacity: number;
}

/** One incandescent bit thrown from the barrel. */
export interface MuzzleFlashSpark {
  position: THREE.Vector3;
  velocity: THREE.Vector3;
}

/** A shot's flash, holding its own pre-sized parts and sparks. */
export interface MuzzleFlash {
  /** Always the four fixed parts; overwritten in place on every shot. */
  parts: MuzzleFlashPart[];
  /** Six pre-sized spark objects; only the first `sparkCount` are live. */
  sparks: MuzzleFlashSpark[];
  sparkCount: number;
  life: number;
  maxLife: number;
}

/** The flash never has more than four fixed parts. */
export const MUZZLE_FLASH_PART_COUNT = 4;
/** `createMuzzleFlash` throws 4–6 sparks; every flash owns six slots. */
export const MUZZLE_FLASH_SPARKS_PER_SHOT = 6;

/** A part's transform in the flash's local space. */
export interface MuzzleFlashPartSpec {
  family: EffectFamily;
  offset: THREE.Vector3;
  rotation: THREE.Quaternion;
  scale: THREE.Vector3;
  color: number;
  opacity: number;
}

const BLADE = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));

/**
 * The four parts of a flash, in local space. These used to be re-created as
 * offsets, quaternions and scales on every shot; they are constants now and the
 * spawn path only copies world transforms into the flash's own part objects.
 */
export const MUZZLE_FLASH_PART_SPECS: ReadonlyArray<MuzzleFlashPartSpec> = [
  // Hot bright white-yellow inner core spark
  {
    family: 'flashCore',
    offset: new THREE.Vector3(0, 0, 0.04),
    rotation: new THREE.Quaternion(),
    scale: new THREE.Vector3(1, 1, 1),
    color: 0xffffff,
    opacity: 1,
  },
  // Forward flame burst cone projecting from the barrel
  {
    family: 'flashFlame',
    offset: new THREE.Vector3(0, 0, 0.12),
    rotation: BLADE,
    scale: new THREE.Vector3(1, 1, 1),
    color: 0xffaa00,
    opacity: 0.85,
  },
  // Star-burst spark blades: one unit box, scaled along the axis it spans
  {
    family: 'flashBar',
    offset: new THREE.Vector3(0, 0, 0.06),
    rotation: new THREE.Quaternion(),
    scale: new THREE.Vector3(0.24, 0.015, 0.015),
    color: 0xffea00,
    opacity: 0.9,
  },
  {
    family: 'flashBar',
    offset: new THREE.Vector3(0, 0, 0.06),
    rotation: new THREE.Quaternion(),
    scale: new THREE.Vector3(0.015, 0.24, 0.015),
    color: 0xffea00,
    opacity: 0.9,
  },
];

const FLASH_ROTATION = new THREE.Quaternion();
const DIRECTION_SCRATCH = new THREE.Vector3();
const OFFSET_SCRATCH = new THREE.Vector3();
const SPARK_SCATTER = new THREE.Vector3();

function createPart(): MuzzleFlashPart {
  return {
    family: 'flashCore',
    position: new THREE.Vector3(),
    quaternion: new THREE.Quaternion(),
    scale: new THREE.Vector3(1, 1, 1),
    color: 0xffffff,
    opacity: 1,
  };
}

function createSpark(): MuzzleFlashSpark {
  return { position: new THREE.Vector3(), velocity: new THREE.Vector3() };
}

/**
 * A free list of complete flash objects.
 *
 * Every muzzle flash used to build a fresh parts array, four part objects with
 * cloned vectors and quaternions, a sparks array and 4–6 spark objects with
 * cloned positions and velocities. At sustained fire that is thousands of
 * vectors a second, all garbage by the time the 70 ms flash expires.
 *
 * Each pooled flash owns its four parts and six spark slots, so a shot overwrites
 * objects that already exist. The arrays never change length while firing and
 * `sparkCount` chooses the live sparks, which also keeps the live-spark cap from
 * shifting array storage. `release` returns the whole flash to the free list.
 */
export class MuzzleFlashPool {
  private readonly flashPool: MuzzleFlash[] = [];

  constructor(capacity: number) {
    for (let i = 0; i < capacity; i++) {
      const parts = new Array<MuzzleFlashPart>(MUZZLE_FLASH_PART_COUNT);
      for (let p = 0; p < MUZZLE_FLASH_PART_COUNT; p++) parts[p] = createPart();
      const sparks = new Array<MuzzleFlashSpark>(MUZZLE_FLASH_SPARKS_PER_SHOT);
      for (let s = 0; s < MUZZLE_FLASH_SPARKS_PER_SHOT; s++) sparks[s] = createSpark();
      this.flashPool.push({ parts, sparks, sparkCount: 0, life: 0, maxLife: 0 });
    }
  }

  /** Build one flash from its existing parts and sparks. No vector is allocated. */
  spawn(
    position: THREE.Vector3,
    direction: THREE.Vector3,
    sparkCount: number,
    maxLife: number,
  ): MuzzleFlash {
    const flash = this.flashPool.pop();
    if (!flash) throw new Error('muzzle flash pool exhausted');
    flash.life = 0;
    flash.maxLife = maxLife;

    FLASH_ROTATION.setFromUnitVectors(
      EFFECT_FORWARD,
      DIRECTION_SCRATCH.copy(direction).normalize(),
    );

    const specCount = Math.min(MUZZLE_FLASH_PART_SPECS.length, MUZZLE_FLASH_PART_COUNT);
    for (let i = 0; i < specCount; i++) {
      const spec = MUZZLE_FLASH_PART_SPECS[i];
      const part = flash.parts[i];
      part.family = spec.family;
      OFFSET_SCRATCH.copy(spec.offset).applyQuaternion(FLASH_ROTATION);
      part.position.copy(position).add(OFFSET_SCRATCH);
      part.quaternion.copy(FLASH_ROTATION).multiply(spec.rotation);
      part.scale.copy(spec.scale);
      part.color = spec.color;
      part.opacity = spec.opacity;
    }

    flash.sparkCount = Math.min(sparkCount, MUZZLE_FLASH_SPARKS_PER_SHOT);
    for (let s = 0; s < flash.sparkCount; s++) {
      const spark = flash.sparks[s];
      spark.position.copy(position);
      spark.velocity.copy(direction).multiplyScalar(9 + Math.random() * 9);
      SPARK_SCATTER.set(
        (Math.random() - 0.5) * 6,
        (Math.random() - 0.5) * 6,
        (Math.random() - 0.5) * 6,
      );
      spark.velocity.add(SPARK_SCATTER);
    }

    return flash;
  }

  /** Return an expired or retired flash to the free list. */
  release(flash: MuzzleFlash): void {
    flash.sparkCount = 0;
    flash.life = 0;
    this.flashPool.push(flash);
  }

  /**
   * Hold the lives in `flashes` at `cap` in total. The oldest flashes lose
   * sparks first; within a flash the newest sparks stay in the first slots.
   * This moves references inside the pre-sized arrays, so it allocates nothing.
   */
  trimSparks(flashes: ReadonlyArray<MuzzleFlash>, cap: number = MAX_LIVE_SPARKS): void {
    let total = 0;
    for (const flash of flashes) total += flash.sparkCount;
    for (const flash of flashes) {
      if (total <= cap) break;
      const drop = Math.min(flash.sparkCount, total - cap);
      if (drop <= 0) continue;
      flash.sparks.copyWithin(0, drop, flash.sparkCount);
      flash.sparkCount -= drop;
      total -= drop;
    }
  }
}

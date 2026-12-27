/**
 * SHOT ACCURACY RULES
 * ===================
 * One stance rule for every shooter: the local player, the offline bots and
 * the server bots. Crouching steadies a shot, walking spoils it, sprinting
 * spoils it more, and aiming down sights always beats hip fire at the same
 * stance. The player's cone comes from WEAPONS; a server bot's rolled hit
 * chance uses `stanceAccuracyFactor` so both hosts value the same posture the
 * same way.
 *
 * These are gameplay numbers, not physics: tune them here and every shooter
 * changes together.
 */
import type { WeaponStats } from './types';
import { BOT_ACCURACY } from './tuning';

/** What the shooter's body is doing at the moment of the shot. */
export interface ShotStance {
  /** Aiming down sights. Uses the weapon's tighter `aimedSpread`. */
  aimed: boolean;
  crouched: boolean;
  /** Ground speed in metres per second. */
  speed: number;
  /** Sprinting adds one more penalty on top of the walk. */
  sprinting?: boolean;
}

export const SHOT_STANCE = {
  /** Cone scale while crouched: lower is steadier. */
  crouchStability: 0.72,
  /** At or below this speed the body counts as still. */
  stillSpeed: 0.6,
  /** Speed where the walking penalty reaches its full value (a player walk). */
  walkSpeed: 5,
  /** Full walking penalty on the cone. */
  walkInstability: 1.55,
  /** Extra penalty on top of the walk while sprinting. */
  sprintInstability: 1.3,
} as const;

/** How much this stance widens the cone (1 = the weapon's base cone). */
export function stanceSpreadMultiplier(stance: ShotStance): number {
  let multiplier = stance.crouched ? SHOT_STANCE.crouchStability : 1;
  const speed = Math.max(0, stance.speed);
  if (speed > SHOT_STANCE.stillSpeed) {
    // Ramp in with speed, so a careful half-step is not as bad as a sprint.
    const walk = Math.min(1, speed / SHOT_STANCE.walkSpeed);
    multiplier *= 1 + (SHOT_STANCE.walkInstability - 1) * walk;
    if (stance.sprinting) multiplier *= SHOT_STANCE.sprintInstability;
  }
  return multiplier;
}

/** Radians of cone for one shot. Aiming uses the weapon's tighter cone. */
export function shotSpread(weapon: WeaponStats, stance: ShotStance): number {
  const base = stance.aimed ? weapon.aimedSpread : weapon.spread;
  return base * stanceSpreadMultiplier(stance);
}

/** A bot's rolled hit chance scales by the same stance rule. */
export function stanceAccuracyFactor(stance: ShotStance): number {
  return 1 / stanceSpreadMultiplier(stance);
}

/**
 * How much a stance may change a shot at this range: nothing at a doorway,
 * everything past `stanceFullRange`. A wobble that misses by a hand's width
 * still hits a body two steps away; it misses by a metre at 40 m.
 */
export function stanceDistanceWeight(distance: number): number {
  const span = Math.max(1, BOT_ACCURACY.stanceFullRange - BOT_ACCURACY.stanceStartRange);
  return Math.min(1, Math.max(0, (distance - BOT_ACCURACY.stanceStartRange) / span));
}

/**
 * A bot's chance to land a shot: the weapon's base, scaled by stance, cut down
 * by range. `1 - (range / falloffRange)^power` keeps almost all of the base
 * inside 30 m and reaches zero at the weapon's falloff range, so a close fight
 * is deadly, a mid-range duel is a coin flip and long-range spraying rarely
 * lands.
 */
export function botHitChance(base: number, distance: number, falloffRange: number, stanceFactor = 1): number {
  const range = Math.max(0, distance);
  const reach = Math.min(1, range / Math.max(1, falloffRange));
  const chance = base * stanceFactor * (1 - Math.pow(reach, BOT_ACCURACY.falloffPower));
  return Math.max(BOT_ACCURACY.minHitChance, Math.min(BOT_ACCURACY.maxHitChance, chance));
}

/** True when the body is still enough for a steady aimed shot. */
export function isSteady(speed: number): boolean {
  return speed <= SHOT_STANCE.stillSpeed;
}

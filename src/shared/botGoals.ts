/**
 * The flag goals both bot hosts share: which errand the flag puts in front of
 * a body, in one fixed priority order, and the lane a runner aims down.
 *
 * The server bot (`src/server/serverBot.ts`) and the offline Dev Mode bot
 * (`src/game/game.ts`) each had their own copy of this order, and the copies
 * drifted: the server grew a dropped-flag pickup and a carrier escort at
 * different ranges, and the offline bot rescued its own dropped flag before
 * the server did. The rules stay here as data; the hosts supply the ranges
 * their match uses and act on the answer.
 */

/** What the flag wants a bot to do now. Null means no flag errand. */
export type FlagGoal =
  /** Carry the enemy flag home. */
  | 'RETURN'
  /** Walk the last metres onto the enemy stand and take the flag. */
  | 'GRAB_STAND'
  /** The enemy flag lies on the ground nearby: pick it up. */
  | 'GRAB_DROP'
  /** The enemy carries our flag: cut the carrier off. */
  | 'INTERCEPT'
  /** Our flag lies on the ground: walk over it to send it home. */
  | 'RESCUE_OWN'
  /** A teammate carries the enemy flag: screen it home. */
  | 'ESCORT'
  /** The enemy flag is respawning: wait at its stand. */
  | 'WAIT_STAND';

/** Distances (metres) and role rules one host uses for the same goals. */
export interface FlagGoalRules {
  /** Radius at the enemy stand where the pickup owns the body. */
  grabRange: number;
  /** Enemy dropped flag within this radius: go and get it. */
  dropRescueRange: number;
  /** Our dropped flag within this radius: go and return it. */
  ownDropRange: number;
  /** Our stolen flag: chase the carrier inside this radius. */
  carrierChaseRange: number;
  /** A teammate's flag carrier within this radius: escort it. */
  escortRange: number;
  /** The whole home side (defenders and support) always chases a stolen
   *  flag, whatever the distance. */
  homeRolesAlwaysChase?: boolean;
  /** A home defender always rescues its own dropped flag, whatever the
   *  distance. */
  homeDefendersAlwaysRescue?: boolean;
  /** Runners only escort (the offline bot's rule). */
  escortForRunnersOnly?: boolean;
  /** A runner goes for a dropped enemy flag at any distance. */
  dropForRunnersAlways?: boolean;
  /** A runner waits at the stand while the enemy flag respawns. */
  waitAtRespawningStand?: boolean;
}

/** What the field looks like to one bot right now. */
export interface FlagGoalSituation {
  /** This bot carries the enemy flag. */
  carryingFlag: boolean;
  /** The enemy flag stands on its base and can be taken. */
  enemyFlagOnStand: boolean;
  /** Distance to the enemy stand. */
  enemyStandDistance: number;
  /** Distance to the enemy flag, dropped, or Infinity when it is not dropped. */
  enemyDropDistance: number;
  /** Distance to our own dropped flag, or Infinity. */
  ownDropDistance: number;
  /** Distance to the enemy carrier that holds our flag, or Infinity. */
  enemyCarrierDistance: number;
  /** A teammate carries the enemy flag. */
  mateCarriesEnemyFlag: boolean;
  /** Distance to our teammate's carrier, or Infinity. */
  mateCarrierDistance: number;
  /** The enemy flag is in its respawn cooldown. */
  enemyFlagRespawning: boolean;
  /** This bot holds a home role (defender or support) rather than running. */
  homeRole: boolean;
  /** This bot is a home defender (a narrower set than homeRole). */
  defender: boolean;
  /** This bot runs the flag (attacker, flanker, grab squad). */
  runner: boolean;
}

/**
 * The flag goal for one bot, in priority order:
 *
 *   1. carry the flag home
 *   2. take the flag from the stand underfoot
 *   3. chase the carrier of our flag
 *   4. pick up the enemy flag that dropped nearby
 *   5. return our own dropped flag
 *   6. escort a teammate's carrier
 *   7. wait at a respawning enemy stand
 *
 * A bot that carries the flag never takes another errand: the run home is the
 * whole point of the pickup.
 */
export function chooseFlagGoal(
  s: FlagGoalSituation,
  rules: FlagGoalRules,
): FlagGoal | null {
  if (s.carryingFlag) return 'RETURN';
  if (s.enemyFlagOnStand && s.enemyStandDistance <= rules.grabRange) return 'GRAB_STAND';
  if (
    s.enemyCarrierDistance <= rules.carrierChaseRange
    || (rules.homeRolesAlwaysChase && s.homeRole && s.enemyCarrierDistance < Infinity)
  ) return 'INTERCEPT';
  if (
    s.enemyDropDistance <= rules.dropRescueRange
    || (rules.dropForRunnersAlways && s.runner && s.enemyDropDistance < Infinity)
  ) return 'GRAB_DROP';
  if (
    s.ownDropDistance <= rules.ownDropRange
    || (rules.homeDefendersAlwaysRescue && s.defender && s.ownDropDistance < Infinity)
  ) return 'RESCUE_OWN';
  if (
    s.mateCarriesEnemyFlag
    && s.mateCarrierDistance <= rules.escortRange
    && (!rules.escortForRunnersOnly || s.runner)
  ) return 'ESCORT';
  if (rules.waitAtRespawningStand && s.enemyFlagRespawning && s.runner) return 'WAIT_STAND';
  return null;
}

/**
 * How far out a runner still holds its full lane, as a 0..1 factor. Both
 * hosts close the lane on the stand; a full lane at `fullDist` metres and
 * none at `zeroDist` keeps the approach point from turning with the body.
 */
export function laneClosingFactor(distance: number, fullDist: number, zeroDist: number): number {
  if (fullDist <= zeroDist) return distance > fullDist ? 1 : 0;
  return Math.min(1, Math.max(0, (distance - zeroDist) / (fullDist - zeroDist)));
}

/**
 * The lateral offset a runner adds to the stand's position. Positive side is
 * one wing, negative the other; the lane closes as the runner nears.
 */
export function flagLaneOffsetMetres(
  distance: number,
  side: number,
  laneMetres: number,
  fullDist: number,
  zeroDist: number,
): number {
  if (side === 0) return 0;
  return Math.sign(side) * laneMetres * laneClosingFactor(distance, fullDist, zeroDist);
}

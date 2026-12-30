/**
 * The bot brain the two hosts share.
 *
 * There are two bot drivers in this project — the authoritative FSM in
 * `src/server/serverBot.ts` and the offline tactical loop inside
 * `src/game/game.ts` — and they necessarily differ in how they move, aim and
 * drive the world. What they must not differ in is the rules of the fight:
 * how far a bot can see, what it shoots at from where, when the gun it manned
 * stops being worth holding. Those used to be copy-pasted into both files, and
 * they drifted exactly as copies do: the offline nest was recruited from 10 m
 * while the server used 16, held for 20 s against the server's 12, and had no
 * low-HP exit at all, so a Dev Mode gunner died in a seat the dev server
 * empties at 35% HP.
 *
 * This module is the one home for those rules. Both drivers import from here;
 * neither keeps a private copy. It is deliberately free of THREE, the DOM, the
 * server and the Game class, so it is testable on its own (the localCombat.ts
 * precedent) and neither host can pull the other's world in through it.
 *
 * What is NOT here, and why: the decision *model* stays per host. The server
 * runs an 11-state FSM with personality weights; the offline match runs
 * attacker/defender/flanker roles with tactical states. Porting one onto the
 * other changes how an offline match plays, which needs play-testing, so it is
 * a separate change — see AGENTS.md for the current split.
 *
 * Body sight range is also still per host on purpose: the server acquires a
 * body at 75 m (`VISIBLE_RANGE` in serverBot.ts), the offline loop at 140 m.
 * Picking one of those changes how an offline match plays, so it belongs with
 * the play-testing above, not with a constants move.
 */
import { EMPLACEMENTS } from './types';

/** Eye height a bot perceives and shoots from, in metres. */
export const BOT_EYE_HEIGHT = 1.6;

/** Seconds a bot may go without moving, shooting or working a plan before the
 *  idle watchdog drops what holds it and gives it an errand that walks. Both
 *  hosts run the same rule: a body that stands still does nothing for its team. */
export const BOT_IDLE_WATCHDOG_SECONDS = 10;

/**
 * How far a terrain hit may fall short of the target before the bot counts the
 * line as blocked. Voxel faces sit on integer planes and a body's centre is a
 * half-metre off them, so an exact comparison would hide bots standing against
 * a wall they are not actually behind.
 */
export const BOT_LOS_TOLERANCE = 0.1;

/**
 * A bot's max HP on every host. A server can still tune its own with
 * `SERVER_BOT_HP`; Custom Match can override it for offline bots.
 */
export const BOT_DEFAULT_MAX_HP = 130;

/**
 * How far a bot engages an enemy build. Well past the range it duels a body at:
 * a long-range gun must be sighted from outside its kill zone, so the bot can
 * back out before entering it. The farthest build is the MG nest (200 m); the
 * extra 12 m is the standoff ring the bot holds around a manned gun.
 */
export const BOT_BUILD_SIGHT_RANGE = Math.max(
  ...Object.values(EMPLACEMENTS).map((spec) => spec.maxRange),
) + 12;

/**
 * How far a defender walks to a free gun nest before calling it out of reach.
 * The server pins this on the seat search; the offline host uses it as the
 * mount radius, so both grab a nest from the same distance.
 */
export const GUN_RECRUIT_RANGE = 16;

/** Seconds a gunner may stare at an empty approach before leaving the seat. */
export const GUN_IDLE_SECONDS = 12;

/** Leave a manned gun at this fraction of max HP instead of dying in it. */
export const GUN_LEAVE_HP = 0.35;

/**
 * Seconds a bot takes to place one block. Both hosts pace construction by
 * this beat, so a wall rises at a human speed instead of appearing in a
 * couple of frames.
 */
export const BOT_BUILD_BLOCK_SECONDS = 0.55;

/** Squadmates inside this radius share a build plan, one taking every other
 *  cell so the position goes up from both ends at the same time. */
export const SQUAD_BUILD_SHARE_RADIUS = 24;

/** A squad follower closes back onto its leader when it falls this far behind
 *  (and only while the leader is still within the same fight). */
export const SQUAD_FOLLOW_GAP = 10;
export const SQUAD_FOLLOW_RADIUS = 70;

/**
 * A bot perceives a candidate only through a terrain ray from its eyes, with
 * the tolerance above. `raycast` returns the distance of the first voxel hit
 * (or null for a clear line), which is all either world needs to answer.
 */
export function botCanSee<P extends { x: number; y: number; z: number }>(
  from: P,
  to: P,
  raycast: (from: P, to: P) => number | null,
): boolean {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const distance = Math.hypot(dx, dy, dz);
  if (distance < 0.5) return true;
  const hit = raycast(from, to);
  return hit === null || hit >= distance - BOT_LOS_TOLERANCE;
}

/**
 * A gun stops being worth holding when the belt is dry or the gunner is about
 * to die in it. Ammo first: a dry gun is useless whoever mans it.
 */
export function botShouldLeaveGun(gun: { ammo: number; hp: number; maxHp: number }): boolean {
  return gun.ammo <= 0 || gun.hp <= GUN_LEAVE_HP * gun.maxHp;
}

/** A gun that has had nothing it can shoot for long enough is abandoned. */
export function botShouldAbandonIdleGun(secondsSinceTarget: number): boolean {
  return secondsSinceTarget > GUN_IDLE_SECONDS;
}

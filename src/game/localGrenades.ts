// Offline (Dev Mode) frag grenades: flight, bounce, fuse and blast resolution.
//
// This is deliberately free of THREE, the DOM and the Game class so the exact
// code the client runs can be tested headlessly, like localShells.ts. One round
// resolves every victim exactly once, and the grenade's own team is never hurt:
// a blue lob cannot kill the blue squad that threw it.
//
// The fuse is a landing clock: the first ground contact arms a short cook-off,
// so a frag bursts where it comes down. A release-timed fuse made every throw
// a race against physics — a full-speed lob is airborne ~4 s, so it airbursted
// above its target, and a flat throw bounced on for 16 m after the timer.
import {
  GRENADE_BLAST_DAMAGE, GRENADE_BLAST_RADIUS, GRENADE_BOUNCE_FRICTION,
  GRENADE_BOUNCE_RESTITUTION, GRENADE_BOT_MIN_THROW_CLEARANCE,
  GRENADE_FUSE_BACKSTOP_SECONDS, GRENADE_GRAVITY, GRENADE_LANDING_FUSE_SECONDS,
  GRENADE_THROW_SPEED, vehicleSpec, type Position, type VehicleKind,
} from '../shared/types';
import {
  ballisticVelocity, blastBuildHits, blastDistance, blastFalloff, lobVelocity,
  shellArc, shellStopsAt, type ShellObstacle, type ShellVelocity,
} from '../shared/ballistics';

/** Fixed integration step, fine enough that a 20 m/s lob cannot skip a voxel. */
export const GRENADE_STEP = 0.01;

/** A contact slower than this is a roll, not a landing worth a sound: the
 *  threshold lives here so the client never clicks once per frame. */
export const GRENADE_BOUNCE_SOUND_MIN_SPEED = 1.5;

export interface OfflineGrenade {
  id: string;
  team: 'red' | 'blue';
  /** `'you'` for the human, otherwise the thrower bot's name, for kill credit. */
  owner: string;
  position: { x: number; y: number; z: number };
  velocity: { x: number; y: number; z: number };
  /** Local match time at release; the airborne backstop compares this. */
  thrownAt: number;
  /** Local match time of the first ground contact, or null while it is still
   *  in the air. The landing cook-off is measured from here. */
  landedAt: number | null;
}

export interface OfflineGrenadeWorld {
  getGroundHeight(x: number, z: number): number;
  /** Height-aware lookup used when a grenade is under a roof or bridge. */
  getGroundHeightBelow?(x: number, currentY: number, z: number): number;
}

export interface OfflineGrenadeBotTarget {
  team: 'red' | 'blue';
  position: Position;
  isDead: boolean;
}

export interface OfflineGrenadeJeepTarget {
  team: 'red' | 'blue';
  kind: VehicleKind;
  position: Position;
  hp: number;
  wreck: boolean;
}

export interface OfflineGrenadeBuildTarget {
  id: string;
  team: 'red' | 'blue';
  kind: string;
  position: Position;
}

export interface OfflineGrenadePlayerTarget {
  position: Position;
  isDead: boolean;
}

export interface OfflineGrenadeTargets<B, J, E, P> {
  bots: Iterable<B>;
  jeeps: Iterable<J>;
  builds: Iterable<E>;
  /** The local human, or null outside a local match. */
  player: P | null;
  /** The human's side: a grenade from that side never hurts this body. */
  playerTeam: 'red' | 'blue';
}

export interface OfflineGrenadeHandlers<T, B, J, E, P> {
  damageBot(grenade: T, bot: B, damage: number): void;
  damageJeep(grenade: T, jeep: J, damage: number): void;
  damageBuild(grenade: T, build: E, damage: number): void;
  damagePlayer(grenade: T, player: P, damage: number): void;
  /** A hard landing or wall hit, with the speed it struck at. Optional: a
   *  caller that only cares about damage can leave it out. */
  onBounce?(grenade: T, impact: Position, speed: number): void;
  /** Blast visuals and mesh removal; damage has already been resolved. */
  onExplode(grenade: T, impact: Position, radius: number): void;
}

/** Integrate every offline grenade for one frame, in fixed sub-steps. */
export function stepOfflineGrenades<
  T extends OfflineGrenade,
  B extends OfflineGrenadeBotTarget,
  J extends OfflineGrenadeJeepTarget,
  E extends OfflineGrenadeBuildTarget,
  P extends OfflineGrenadePlayerTarget,
>(
  grenades: T[],
  dt: number,
  world: OfflineGrenadeWorld,
  obstacles: readonly ShellObstacle[],
  time: number,
  targets: OfflineGrenadeTargets<B, J, E, P>,
  handlers: OfflineGrenadeHandlers<T, B, J, E, P>,
): void {
  if (dt <= 0 || grenades.length === 0) return;
  const steps = Math.max(1, Math.ceil(dt / GRENADE_STEP));
  for (let step = 0; step < steps; step++) {
    stepOnce(grenades, dt / steps, world, obstacles, time, targets, handlers);
  }
}

function stepOnce<
  T extends OfflineGrenade,
  B extends OfflineGrenadeBotTarget,
  J extends OfflineGrenadeJeepTarget,
  E extends OfflineGrenadeBuildTarget,
  P extends OfflineGrenadePlayerTarget,
>(
  grenades: T[],
  dt: number,
  world: OfflineGrenadeWorld,
  obstacles: readonly ShellObstacle[],
  time: number,
  targets: OfflineGrenadeTargets<B, J, E, P>,
  handlers: OfflineGrenadeHandlers<T, B, J, E, P>,
): void {
  for (let i = grenades.length - 1; i >= 0; i--) {
    const grenade = grenades[i];
    const from = { x: grenade.position.x, y: grenade.position.y, z: grenade.position.z };
    grenade.velocity.y -= GRENADE_GRAVITY * dt;
    grenade.position.x += grenade.velocity.x * dt;
    grenade.position.y += grenade.velocity.y * dt;
    grenade.position.z += grenade.velocity.z * dt;

    // A grenade lands and rolls instead of bursting on contact: clamp it to the
    // ground and bounce, shedding speed each time so it settles.
    const ground = world.getGroundHeightBelow
      ? world.getGroundHeightBelow(grenade.position.x, from.y, grenade.position.z)
      : world.getGroundHeight(grenade.position.x, grenade.position.z);
    if (grenade.position.y <= ground) {
      grenade.position.y = ground;
      // The first ground contact arms the landing fuse; later bounces and the
      // roll only keep it on the ground.
      if (grenade.landedAt === null) grenade.landedAt = time;
      if (grenade.velocity.y < 0) {
        const impactSpeed = -grenade.velocity.y;
        grenade.velocity.y = -grenade.velocity.y * GRENADE_BOUNCE_RESTITUTION;
        grenade.velocity.x *= GRENADE_BOUNCE_FRICTION;
        grenade.velocity.z *= GRENADE_BOUNCE_FRICTION;
        if (grenade.velocity.y < 0.6) grenade.velocity.y = 0;
        if (impactSpeed >= GRENADE_BOUNCE_SOUND_MIN_SPEED) {
          handlers.onBounce?.(
            grenade,
            { x: grenade.position.x, y: ground, z: grenade.position.z },
            impactSpeed,
          );
        }
      }
    } else if (shellStopsAt(grenade.position, grenade.team, obstacles)) {
      // Walls, builds and enemy vehicles are not ground: step back to the last
      // clear point and reverse the horizontal throw so it drops outside.
      const impactSpeed = Math.hypot(grenade.velocity.x, grenade.velocity.z);
      grenade.position.x = from.x;
      grenade.position.y = from.y;
      grenade.position.z = from.z;
      grenade.velocity.x = -grenade.velocity.x * GRENADE_BOUNCE_FRICTION;
      grenade.velocity.z = -grenade.velocity.z * GRENADE_BOUNCE_FRICTION;
      grenade.velocity.y *= 0.5;
      if (impactSpeed >= GRENADE_BOUNCE_SOUND_MIN_SPEED) {
        handlers.onBounce?.(
          grenade,
          { x: grenade.position.x, y: grenade.position.y, z: grenade.position.z },
          impactSpeed,
        );
      }
    }

    // A landed grenade cooks off shortly after it comes down. Only a grenade
    // that never finds the ground falls back to the airborne backstop.
    const fuseAt = grenade.landedAt === null
      ? grenade.thrownAt + GRENADE_FUSE_BACKSTOP_SECONDS
      : grenade.landedAt + GRENADE_LANDING_FUSE_SECONDS;
    if (time < fuseAt) continue;

    const radius = applyGrenadeBlast(grenade, grenade.position, targets, handlers);
    const impact = { x: grenade.position.x, y: grenade.position.y, z: grenade.position.z };
    grenades.splice(i, 1);
    handlers.onExplode(grenade, impact, radius);
  }
}

/**
 * Resolve one grenade blast, returning its radius. The grenade's team is
 * immune (including the thrower); the player is a body target only when the
 * grenade came from the other side.
 */
function applyGrenadeBlast<
  T extends OfflineGrenade,
  B extends OfflineGrenadeBotTarget,
  J extends OfflineGrenadeJeepTarget,
  E extends OfflineGrenadeBuildTarget,
  P extends OfflineGrenadePlayerTarget,
>(
  grenade: T,
  impact: Position,
  targets: OfflineGrenadeTargets<B, J, E, P>,
  handlers: Pick<OfflineGrenadeHandlers<T, B, J, E, P>, 'damageBot' | 'damageJeep' | 'damageBuild' | 'damagePlayer'>,
): number {
  const radius = GRENADE_BLAST_RADIUS;
  const splash = (distance: number) => blastFalloff(GRENADE_BLAST_DAMAGE, radius, distance);

  for (const bot of targets.bots) {
    if (bot.isDead || bot.team === grenade.team) continue;
    const distance = blastDistance(impact, { x: bot.position.x, y: bot.position.y + 1, z: bot.position.z }, grenade.velocity);
    if (distance > radius) continue;
    handlers.damageBot(grenade, bot, splash(distance));
  }

  for (const jeep of targets.jeeps) {
    if (jeep.wreck || jeep.team === grenade.team) continue;
    const distance = blastDistance(impact, { x: jeep.position.x, y: jeep.position.y + 1, z: jeep.position.z }, grenade.velocity);
    if (distance > radius) continue;
    handlers.damageJeep(grenade, jeep, splash(distance));
  }

  for (const { build, damage } of blastBuildHits(
    grenade.team, impact, radius, GRENADE_BLAST_DAMAGE, targets.builds, grenade.velocity,
  )) {
    if (build.kind) handlers.damageBuild(grenade, build, damage);
  }

  if (targets.player && !targets.player.isDead && targets.playerTeam !== grenade.team) {
    const distance = blastDistance(
      impact,
      { x: targets.player.position.x, y: targets.player.position.y + 1, z: targets.player.position.z },
      grenade.velocity,
    );
    if (distance <= radius) handlers.damagePlayer(grenade, targets.player, splash(distance));
  }

  return radius;
}

/** Whether a bot may lob this frame: Dev Mode only, a frag in the pouch, the
 *  cooldown ready, and no job that owns both hands. */
export function botMayThrowGrenade(
  bot: {
    grenades: number; grenadeCooldown: number; isDead: boolean;
    isBuilding: boolean; isDigging: boolean; carryingFlag: boolean;
  },
  devMode: boolean,
): boolean {
  return devMode && !bot.isDead && bot.grenades > 0 && bot.grenadeCooldown <= 0
    && !bot.isBuilding && !bot.isDigging && !bot.carryingFlag;
}

/**
 * The arc a bot throws its frag on: flat and at full speed wherever the low
 * solution reaches the point. The high arc is a mortar's, not a hand throw's —
 * at 24 m/s it leaves the hand at 75° across this band, which hangs in the air
 * and reads as a shell rather than a frag thrown in the target's direction.
 *
 * Close in the low solution has no downward branch (a 7 m target sits below the
 * hand, so it would have to be thrown down), and it returns null; there a flat
 * toss on a slightly slower, range-scaled flight time takes over, still under
 * 5° of launch angle.
 */
export function botGrenadeThrow(
  origin: Position,
  target: Position,
): ShellVelocity | null {
  const low = ballisticVelocity(origin, target, GRENADE_THROW_SPEED, GRENADE_GRAVITY, 'low');
  if (low) return low;
  const flat = Math.hypot(target.x - origin.x, target.z - origin.z);
  // A quarter slower than full speed keeps the toss under the hand's limit and
  // inside the 5° the close band is worth, without the 0.7 s floor that made a
  // 7 m throw climb to 14°.
  return lobVelocity(origin, target, GRENADE_THROW_SPEED, GRENADE_GRAVITY,
    Math.max(0.3, (flat / GRENADE_THROW_SPEED) * 1.25));
}

/**
 * Whether a solved throw clears the thrower's own feet. The throw is traced with
 * the same ground and obstacle tests the stepper uses, but only until it is
 * `clearance` metres out: a lob that comes down before then has hit the cover
 * in front of the thrower, which is a frag dropped on the thrower, not a throw.
 * Horizontal speed is constant (gravity only bends the vertical), so the trace
 * can stop as soon as the throw has covered the clearance instead of flying the
 * whole arc.
 */
export function grenadeThrowClears(
  origin: Position,
  velocity: ShellVelocity,
  team: 'red' | 'blue',
  world: OfflineGrenadeWorld,
  obstacles: readonly ShellObstacle[],
  clearance: number = GRENADE_BOT_MIN_THROW_CLEARANCE,
): boolean {
  const flatSpeed = Math.hypot(velocity.x, velocity.z);
  if (!(flatSpeed > 1e-6) || !(clearance > 0)) return false;
  const { impact } = shellArc(origin, velocity, {
    gravity: GRENADE_GRAVITY,
    step: GRENADE_STEP,
    maxTime: clearance / flatSpeed + 0.1,
    groundAt: (x, z) => world.getGroundHeight(x, z),
    stopAt: (point) => shellStopsAt(point, team, obstacles),
  });
  return Math.hypot(impact.x - origin.x, impact.z - origin.z) >= clearance;
}

/** A jeep's solid footprint, exposed for tests that check a burst beside it. */
export function grenadeVehicleObstacle(jeep: OfflineGrenadeJeepTarget): ShellObstacle {
  return {
    kind: 'footprint',
    team: jeep.team,
    position: jeep.position,
    footprint: vehicleSpec(jeep.kind),
  };
}

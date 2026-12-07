// Reading incoming ordnance. A bot can see a mortar round in the air and a
// frag bouncing toward it, but the AI had no idea either was about to land on
// it: bodies walked into the ring and kept shooting. This module answers the
// two questions a body needs — where will the blast be, and which way is out —
// with plain closed-form predictions, so both hosts can ask it every tick
// without tracing a shell arc.
//
// It is intentionally free of THREE, the DOM and the Game class.
import type { Position } from './types';

/** How long the sideways break lasts. Long enough to clear a ring at a run. */
export const INBOUND_DODGE_SECONDS = 0.55;
/** How long the aim stays spoiled after a near miss. The body is diving, not
 *  tracking: shots are held for this long even after it is back on its feet. */
export const INBOUND_SUPPRESS_SECONDS = 1.4;
/** The ring is the blast radius plus the body's own width: a hit at the rim
 *  still hurts, and a round landing just behind you throws you into the crater. */
export const INBOUND_SHELL_MARGIN = 2.5;
/** A frag rolls after it lands; the ring is the blast plus that roll-out. */
export const INBOUND_FRAG_MARGIN = 1.5;
/** A round that flies longer than this is not being watched: it is over. */
const INBOUND_MAX_FLIGHT_SECONDS = 8;

/** A blast ring on the ground, and how long until it goes off. */
export interface IncomingThreat {
  x: number;
  z: number;
  radius: number;
  /** Seconds until the blast, for anything that wants to look at the clock. */
  seconds: number;
}

export interface IncomingThreatSource extends IncomingThreat {
  /** Side that fired it: a blast never hurts its own team. */
  team: 'red' | 'blue';
}

/**
 * Where a falling round will hit, ignoring bounce and assuming the ground
 * under it is flat. The client and the server both integrate shells step by
 * step for damage; this is only a warning, so the cheap solution is used and
 * the real terrain under the predicted point refines the time once.
 */
export function predictedImpact(
  position: Position,
  velocity: { x: number; y: number; z: number },
  gravity: number,
  ground: (x: number, z: number) => number,
): { x: number; y: number; z: number; seconds: number } {
  const timeToGround = (drop: number): number => {
    const disc = velocity.y * velocity.y + 2 * gravity * Math.max(0, drop);
    return (velocity.y + Math.sqrt(Math.max(0, disc))) / gravity;
  };
  const first = timeToGround(position.y - ground(position.x, position.z));
  const guessX = position.x + velocity.x * first;
  const guessZ = position.z + velocity.z * first;
  // One refinement on the ground under the predicted point: over a crest the
  // round stops sooner, in a crater later.
  const seconds = Math.min(
    INBOUND_MAX_FLIGHT_SECONDS,
    timeToGround(position.y - ground(guessX, guessZ)),
  );
  const x = position.x + velocity.x * seconds;
  const z = position.z + velocity.z * seconds;
  return { x, y: ground(x, z), z, seconds };
}

/** The ring a shell in the air is about to make, or null when it is not on its way down. */
export function shellThreat(
  position: Position,
  velocity: { x: number; y: number; z: number },
  gravity: number,
  ground: (x: number, z: number) => number,
  blastRadius: number,
  margin = INBOUND_SHELL_MARGIN,
): IncomingThreat | null {
  if (!Number.isFinite(position.y) || !Number.isFinite(velocity.y)) return null;
  const impact = predictedImpact(position, velocity, gravity, ground);
  if (!Number.isFinite(impact.seconds) || impact.seconds >= INBOUND_MAX_FLIGHT_SECONDS) return null;
  return { x: impact.x, z: impact.z, radius: blastRadius + margin, seconds: impact.seconds };
}

/**
 * The danger disc of a frag. In the air that is the ring where it comes down;
 * once it has landed the landing fuse is burning, and the disc has to cover
 * where its remaining roll can still carry it before the blast.
 */
export function fragThreat(
  position: Position,
  velocity: { x: number; y: number; z: number },
  landedAt: number | null,
  now: number,
  fuseSeconds: number,
  ground: (x: number, z: number) => number,
  blastRadius: number,
  gravity: number,
  margin = INBOUND_FRAG_MARGIN,
): IncomingThreat | null {
  if (landedAt === null) {
    const impact = predictedImpact(position, velocity, gravity, ground);
    if (!Number.isFinite(impact.seconds) || impact.seconds >= INBOUND_MAX_FLIGHT_SECONDS) return null;
    const roll = Math.hypot(velocity.x, velocity.z) * 0.25;
    return { x: impact.x, z: impact.z, radius: blastRadius + margin + roll, seconds: impact.seconds };
  }
  const remaining = Math.max(0, fuseSeconds - (now - landedAt));
  const roll = Math.hypot(velocity.x, velocity.z) * remaining * 0.6;
  return { x: position.x, z: position.z, radius: blastRadius + margin + roll, seconds: remaining };
}

/** True when the body stands inside the ring. */
export function insideThreat(body: { x: number; z: number }, threat: IncomingThreat): boolean {
  return Math.hypot(body.x - threat.x, body.z - threat.z) <= threat.radius;
}

/**
 * The way out of a ring: straight away from its centre, normalised. A body
 * dead centre has no "away", so it picks a fixed side rather than jittering
 * on a zero-length vector.
 */
export function incomingDodge(
  body: { x: number; z: number },
  threat: IncomingThreat,
): { x: number; z: number } {
  const dx = body.x - threat.x;
  const dz = body.z - threat.z;
  const length = Math.hypot(dx, dz);
  if (length < 0.001) return { x: 1, z: 0 };
  return { x: dx / length, z: dz / length };
}

/**
 * The nearest ring a body is standing in, from a list already filtered to the
 * enemy side (a team's own shells cannot hurt it, and dodging them would read
 * as panic at its own guns).
 */
export function nearestThreat<T extends IncomingThreat>(
  body: { x: number; z: number },
  threats: readonly T[],
): T | null {
  let nearest: T | null = null;
  let nearestDistance = Infinity;
  for (const threat of threats) {
    const distance = Math.hypot(body.x - threat.x, body.z - threat.z);
    if (distance > threat.radius) continue;
    if (distance < nearestDistance) {
      nearest = threat;
      nearestDistance = distance;
    }
  }
  return nearest;
}

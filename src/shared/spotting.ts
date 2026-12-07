import { relativeBearingDegrees, type Position } from './types';

/** Where this team's spotting post is, relative to the local player. */
export interface SpotPostCoverage {
  /** Ground distance from the player, in metres. */
  distance: number;
  /** Bearing relative to the view: 0 ahead, +90 right, +/-180 behind. */
  bearing: number;
}

/** One spotted enemy's ground range, for a crewed gun's HUD. */
export interface SpotRange {
  id: string;
  team: 'red' | 'blue';
  /** Ground distance from the gunner, rounded to whole metres. */
  distance: number;
}

/** The parts of a placed emplacement the HUD coverage picker needs. */
interface SpotPostLike {
  kind: string;
  team: 'red' | 'blue';
  position: Position;
  /** Destroyed posts smoke but no longer spot. */
  wreck?: boolean;
}

/**
 * Pick this team's spotting post and express where it is for the HUD.
 * A team fields at most one post; if the list carries more, the first own post
 * wins. Enemy posts and other builds are ignored.
 */
export function spotPostCoverage(
  posts: Iterable<SpotPostLike>,
  team: 'red' | 'blue',
  player: Position,
  forward: { x: number; z: number },
): SpotPostCoverage | null {
  for (const post of posts) {
    if (post.wreck || post.kind !== 'spottingPost' || post.team !== team) continue;
    return {
      distance: Math.round(Math.hypot(post.position.x - player.x, post.position.z - player.z)),
      bearing: Math.round(relativeBearingDegrees(player, forward, post.position)),
    };
  }
  return null;
}

/**
 * Every enemy a friendly post is marking, nearest first, as ranges rather than
 * screen markers. The markers are culled to the view, so a gunner aimed at the
 * ground (a mortar's landing ring) or looking away from a contact would lose
 * the metres that the post exists to give them.
 */
export function spotContactRanges(
  contacts: Iterable<{ id: string; team: 'red' | 'blue'; position: Position }>,
  from: Position,
): SpotRange[] {
  const ranges: SpotRange[] = [];
  for (const contact of contacts) {
    ranges.push({
      id: contact.id,
      team: contact.team,
      distance: Math.round(Math.hypot(contact.position.x - from.x, contact.position.z - from.z)),
    });
  }
  return ranges.sort((a, b) => a.distance - b.distance);
}

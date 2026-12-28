/**
 * The offline bots' shared tactical geometry: getting out of a hole, running a
 * flank instead of the centre lane, laying a parapet worth shooting from, and
 * choosing a heading round an obstacle.
 *
 * Everything here is pure — it reads a height probe and answers a cell or a
 * direction — so the same rules can be tested without a match, and the caller
 * does all the voxel damage, placement and animation.
 */
import { BOT_STEP_UP } from './tunnel';

export interface TacticalPoint {
  x: number;
  y: number;
  z: number;
}

/** How high the ground is above the voxel floor, as `world.getGroundHeight`. */
export type GroundProbe = (x: number, z: number) => number;

/** The four cardinal sides a body can step toward, in a fixed order (a tie
 *  always picks the same side, so two runs of the same match dig the same
 *  wall). Kept for callers that only need the axis neighbours. */
export const PIT_SIDES: ReadonlyArray<{ x: number; z: number }> = [
  { x: 1, z: 0 },
  { x: -1, z: 0 },
  { x: 0, z: 1 },
  { x: 0, z: -1 },
];

/** Every heading the escape probe reads: the four cardinals first, then the
 *  four diagonals. A crater rim is rarely square to the grid, and reading only
 *  the cardinals made a body walk past the low corner of a diagonal rim and
 *  dig at the taller wall beside it. This is the one deliberate "cheat": the
 *  probe reads the heightmap around the body in all eight directions, beyond
 *  what the body can see, to pick the cheapest way out. */
export const PIT_ESCAPE_SIDES: ReadonlyArray<{ x: number; z: number }> = [
  ...PIT_SIDES,
  { x: 1, z: 1 },
  { x: -1, z: 1 },
  { x: 1, z: -1 },
  { x: -1, z: -1 },
];

/** How far out a side is searched for its first wall, in cells. The walk has to
 *  clear the widest hole the game makes: a cannon shell leaves a crater about
 *  eleven metres across, so twelve cells finds the rim from anywhere on that
 *  floor, while an open field scans out and finds level ground all the way. */
export const PIT_WALL_REACH = 12;

export interface PitEscape {
  /** Unit direction toward the lowest rim. */
  dirX: number;
  dirZ: number;
  /** How far that rim stands above the body, and how many cells away it is. */
  rise: number;
  distance: number;
  /** The column to cut when the step ahead is already a wall; null means the
   *  body has floor to walk over first and the same call finds the wall next
   *  time, one cell closer. */
  wall: TacticalPoint | null;
}

/**
 * Whether a body has fallen into a hole: every heading within the ring is a
 * wall taller than the walker can step, so pressing on in any direction only
 * grinds against the side. Returns the lowest rim with the column to cut, or
 * null when at least one way out is a step it can take on its own.
 *
 * The lowest rim is the cheapest way out: a block cut from its top lowers it
 * by exactly one step, and the body walks out as soon as the rim is within
 * `BOT_STEP_UP`. Cutting the *nearest* column keeps the spade inside its
 * reach; when the pit is wide the rim is further off, so the body walks the
 * pit floor to it first and the next call cuts from there.
 */
export function pitEscape(
  from: TacticalPoint,
  groundAt: GroundProbe,
  reach = PIT_WALL_REACH,
  committed?: { x: number; z: number },
): PitEscape | null {
  // The side the body already picked is kept whenever it still has a rim, even
  // when another one is lower: re-picking the cheapest rim every frame made a
  // body on a one-block ledge pace back and forth between two of them instead
  // of reaching one and cutting it. Only an opened side sends it looking again.
  if (committed) {
    const step = { x: Math.sign(committed.x), z: Math.sign(committed.z) };
    if (step.x === 0 && step.z === 0) return null;
    const kept = scanSide(from, groundAt, reach, step);
    return kept.kind === 'wall' ? rimEscape(from, groundAt, kept.wall) : null;
  }
  // A body is only in a hole while *no* heading is a walk out. Each side is
  // walked cell by cell and a face is a step the walker cannot take (ground
  // rising more than `BOT_STEP_UP` between two cells), not merely ground that
  // ends up higher than the body: the old test compared every cell to the
  // body's own feet, so a hillside — one block of rise at a time — read as a
  // wall on all four sides and the bot spent the match digging at a slope.
  // An open side (air, or a drop the walker takes) still means "not a hole".
  const walls: SideWall[] = [];
  for (const side of PIT_ESCAPE_SIDES) {
    const scan = scanSide(from, groundAt, reach, side);
    if (scan.kind !== 'wall') return null;
    walls.push(scan.wall);
  }
  // The lowest rim is the cheapest way out; on a tie the nearest rim wins, and
  // the cardinal-first order breaks an exact tie the same way every run.
  let best = walls[0];
  for (const wall of walls) {
    if (wall.rise < best.rise - 1e-6
      || (Math.abs(wall.rise - best.rise) <= 1e-6 && wall.distance < best.distance)) best = wall;
  }
  return rimEscape(from, groundAt, best);
}

/** How one heading reads: a face the walker cannot step up (a rim), open air or
 *  a drop it walks out on, or ground its feet can follow all the way out. */
type SideScan =
  | { kind: 'wall'; wall: SideWall }
  | { kind: 'open' }
  | { kind: 'walk' };

/** Walk one side cell by cell: the first step the body cannot take is the rim,
 *  air (or a drop) means the side is a way out on foot, and reaching the probe's
 *  edge without either means the ground is walkable the whole way out. */
function scanSide(
  from: TacticalPoint,
  groundAt: GroundProbe,
  reach: number,
  side: { x: number; z: number },
): SideScan {
  let previous = from.y;
  for (let d = 1; d <= reach; d++) {
    const x = Math.round(from.x + side.x * d);
    const z = Math.round(from.z + side.z * d);
    const ground = groundAt(x, z);
    // Air is not a wall: an open side is a fall the walker takes, and the void
    // check already kills a body that goes off the map. Only true air is the
    // sentinel — a floor dug below sea level is solid ground, and reading every
    // negative height as air made a crate floor look like open sky.
    if (ground === 0) return { kind: 'open' };
    // A drop is walked out; it never walls the body in.
    if (ground - previous > BOT_STEP_UP) {
      return {
        kind: 'wall',
        wall: {
          dirX: side.x, dirZ: side.z, stepX: side.x, stepZ: side.z,
          x, z, rise: ground - from.y, distance: d,
        },
      };
    }
    previous = ground;
  }
  return { kind: 'walk' };
}

/** A walled side as an escape: the rim is the wall, and the column to cut is the
 *  one step ahead when the floor does not come first. */
function rimEscape(from: TacticalPoint, groundAt: GroundProbe, side: SideWall): PitEscape {
  const nearX = Math.round(from.x + side.stepX);
  const nearZ = Math.round(from.z + side.stepZ);
  const nearGround = groundAt(nearX, nearZ);
  const length = Math.hypot(side.dirX, side.dirZ) || 1;
  return {
    dirX: side.dirX / length,
    dirZ: side.dirZ / length,
    rise: side.rise,
    distance: side.distance,
    wall: nearGround - from.y > BOT_STEP_UP
      ? { x: nearX, y: Math.floor(nearGround), z: nearZ }
      : null,
  };
}

/** One side of a hole that a body cannot step up: the first wall along it. */
interface SideWall {
  dirX: number;
  dirZ: number;
  stepX: number;
  stepZ: number;
  x: number;
  z: number;
  rise: number;
  distance: number;
}

/**
 * Where a body in a pit puts the block it climbs instead of walking out: on a
 * level cell beside it, one step up from the pit floor. The step goes to the
 * side because the cell toward the rim is the rim itself — the body is already
 * standing on the last floor cell before it — and each block raises the column
 * the body climbs onto, so a few of them turn the pit wall into a staircase.
 * Null when no cell beside the body is level ground: a one-cell-wide shaft has
 * no room to build in and the spade is the only way out.
 */
export function pitRampCell(
  from: TacticalPoint,
  escape: PitEscape,
  groundAt: GroundProbe,
): TacticalPoint | null {
  const sideX = -escape.dirZ;
  const sideZ = escape.dirX;
  const candidates = [
    { x: Math.round(from.x + sideX), z: Math.round(from.z + sideZ) },
    { x: Math.round(from.x - sideX), z: Math.round(from.z - sideZ) },
    { x: Math.round(from.x - escape.dirX), z: Math.round(from.z - escape.dirZ) },
  ];
  for (const cell of candidates) {
    const ground = groundAt(cell.x, cell.z);
    // Only a cell at the body's own level takes a block on the floor it is
    // already standing on; one that is higher is another wall.
    if (ground !== 0 && Math.abs(ground - from.y) <= 0.5) {
      return { x: cell.x, y: Math.floor(from.y) + 1, z: cell.z };
    }
  }
  return null;
}

/** A point in the flank run: far out the body holds a wide line beside the
 *  defended route, and it turns in as the stand gets close, so the approach
 *  curves onto the flag from the side instead of walking the centre lane the
 *  defence is already watching. */
export function flankWaypoint(
  from: { x: number; z: number },
  flag: { x: number; z: number },
  side: number,
  lateralMax = 34,
  forwardMax = 45,
): { x: number; z: number } {
  const dx = from.x - flag.x;
  const dz = from.z - flag.z;
  const distance = Math.hypot(dx, dz);
  if (distance < 1) return { x: flag.x, z: flag.z };
  // The axis points back up the field from the flag toward this body; the
  // flank sits off it, so both sides of the map get one runner.
  const ax = dx / distance;
  const az = dz / distance;
  // The wing widens with range and closes in near the stand, so the runner
  // arrives at the flag instead of orbiting it.
  const lateral = Math.sign(side || 1) * Math.min(lateralMax, 12 + distance * 0.22)
    * Math.min(1, distance / 25);
  const forward = Math.min(forwardMax, distance * 0.72);
  return {
    x: flag.x + ax * forward - az * lateral,
    z: flag.z + az * forward + ax * lateral,
  };
}

/** How close a runner has to get to its flank point before the next leg is cut. */
const FLANK_LEG_REACH = 2;

/**
 * The point the current flank leg runs at: cut once from where the body stands,
 * then held until it is reached. Solving the wing from the live body every frame
 * turned the target as the runner moved and curved the approach into an orbit;
 * a held leg closes on the stand, one leg at a time.
 */
export function nextFlankLeg(
  leg: { x: number; z: number } | null,
  from: { x: number; z: number },
  flag: { x: number; z: number },
  side: number,
): { x: number; z: number } {
  if (leg && Math.hypot(leg.x - from.x, leg.z - from.z) >= FLANK_LEG_REACH) return leg;
  return flankWaypoint(from, flag, side);
}

/**
 * The cells of a firing parapet: a base course across `width` cells with the
 * cover cells built one higher, leaving the `notchOffsets` cells low as firing
 * slits. One block a cell, and every cell sits on its own ground, so a
 * parapet on a slope still stands.
 */
export function parapetCells(
  from: { x: number; z: number },
  toward: { x: number; z: number },
  groundAt: GroundProbe,
  width = 3,
  distance = 1.8,
  notchOffsets: readonly number[] = [0],
): TacticalPoint[] {
  const length = Math.hypot(toward.x, toward.z) || 1;
  const fx = toward.x / length;
  const fz = toward.z / length;
  // Right-hand side of the firing line.
  const rx = -fz;
  const rz = fx;
  const half = Math.floor(width / 2);
  const cells: TacticalPoint[] = [];
  for (let i = -half; i <= half; i++) {
    const x = Math.round(from.x + fx * distance + rx * i);
    const z = Math.round(from.z + fz * distance + rz * i);
    const base = Math.floor(groundAt(x, z)) + 1;
    cells.push({ x, y: base, z });
    // The shoulders take the second course; the notch cells stay low so the
    // notch is a firing slit rather than a wall the shooter cannot see over.
    if (width > 1 && !notchOffsets.includes(i)) cells.push({ x, y: base + 1, z });
  }
  return cells;
}

/** How long a body at the bottom of a hole may fight before the spade takes
 *  over. Long enough to answer an enemy that is on top of it, short enough that
 *  a contested crater cannot hold it: without the bound, any enemy within the
 *  caller's fight range paused the escape on every frame, and a body could sit
 *  in a crater for minutes while the front stayed near it (measured: 600
 *  consecutive frames with no escape, and a 322 s episode in a live match). */
export const PIT_FIGHT_GRACE_SECONDS = 1.2;

/** Whether the escape owns the frame: always, except in the opening moments of
 *  a nearby fight, when the normal AI answers first. */
export function pitEscapeReady(pitSeconds: number, pressed: boolean): boolean {
  return !pressed || pitSeconds >= PIT_FIGHT_GRACE_SECONDS;
}

/** The cell a body bridges a deep drop with: level with its own feet, one
 *  cell along the heading, so the step across stays flat instead of falling
 *  into the trench the diggers cut. */
export function bridgeCell(
  from: { x: number; y: number; z: number },
  dirX: number,
  dirZ: number,
): TacticalPoint {
  const length = Math.hypot(dirX, dirZ) || 1;
  return {
    x: Math.round(from.x + (dirX / length) * 1.1),
    y: Math.floor(from.y),
    z: Math.round(from.z + (dirZ / length) * 1.1),
  };
}

/** How far ahead the heading planner probes for a wall, in metres. */
export const BOT_STEER_LOOKAHEAD = 1.6;

/**
 * The column that stops a body walking along `dir` over rough ground, even
 * when it is not in a hole: the first cell within `reach` whose ground stands
 * more than `BOT_STEP_UP` above the cell before it. A body crossing the edge
 * hills can be refused a diagonal by one raised cell while every other side
 * stays technically open, so `pitEscape` calls it no hole and nothing takes
 * the step; naming that column lets the spade lower it the way a crater rim
 * comes down. Null when the line ahead is a step the walker can take.
 */
export function stepWallCell(
  from: TacticalPoint,
  dirX: number,
  dirZ: number,
  groundAt: GroundProbe,
  reach = 2,
): TacticalPoint | null {
  const length = Math.hypot(dirX, dirZ) || 1;
  const fx = dirX / length;
  const fz = dirZ / length;
  let previous = from.y;
  for (let d = 1; d <= reach; d++) {
    const x = Math.round(from.x + fx * d);
    const z = Math.round(from.z + fz * d);
    const ground = groundAt(x, z);
    // Air is a fall, not a wall, and a drop is walked out.
    if (ground === 0) return null;
    if (ground - previous > BOT_STEP_UP) return { x, y: Math.floor(ground), z };
    previous = ground;
  }
  return null;
}

export interface BotHeading {
  /** Unit heading on the xz plane. */
  x: number;
  z: number;
  /** Ground rise the chosen step has to cover; above BOT_STEP_UP it is a wall
   *  and the caller may have to cut or go round it. */
  rise: number;
  /** Whether a body-sized cell at the probe was occupied. */
  blocked: boolean;
}

/**
 * Pick a heading: the flattest, most direct way on within 90° of the goal, in
 * 15° steps. The old steering tried the goal and one 45° pair, so a wall that
 * needed a wider detour (a crater lip, a built parapet, the end of a sap
 * trench) left the body pressed into it; this scores every heading on how much
 * ground it makes toward the goal minus the step it costs.
 *
 * A cell needed for headroom is checked through `blocked` because a step of
 * one voxel can still be a doorway too low to walk through.
 */
export function chooseHeading(
  from: { x: number; y: number; z: number },
  goal: { x: number; z: number },
  groundAt: GroundProbe,
  blocked?: (x: number, y: number, z: number) => boolean,
  lookahead = BOT_STEER_LOOKAHEAD,
): BotHeading | null {
  const gx = goal.x - from.x;
  const gz = goal.z - from.z;
  const glide = Math.hypot(gx, gz) || 1;
  const gdx = gx / glide;
  const gdz = gz / glide;
  const base = Math.atan2(gdx, gdz);
  let best: BotHeading | null = null;
  // A perpendicular heading scores zero: round a wall is better than into it,
  // so it has to be allowed to win when the straight line is the wall.
  let bestScore = -0.5;
  for (let deg = 0; deg <= 90; deg += 15) {
    // Zero is the straight line, then each pair of wings — so a tie goes to
    // the shorter way round.
    const offsets = deg === 0 ? [0] : [deg, -deg];
    for (const offset of offsets) {
      const angle = base + (offset * Math.PI) / 180;
      const dx = Math.sin(angle);
      const dz = Math.cos(angle);
      const px = from.x + dx * lookahead;
      const pz = from.z + dz * lookahead;
      const ground = groundAt(px, pz);
      const rise = ground - from.y;
      const wall = rise > BOT_STEP_UP;
      const cellX = Math.round(px);
      const cellZ = Math.round(pz);
      const cellY = Math.floor(Math.max(from.y, ground)) + 1;
      const occupied = blocked ? blocked(cellX, cellY, cellZ) : false;
      let score = (dx * gdx + dz * gdz) * 2;
      if (wall) score -= 1.6 + (rise - BOT_STEP_UP) * 1.2;
      if (occupied) score -= 3;
      // A long drop is a fall into a pit or a trench: worth walking round.
      if (rise < -2.5) score -= 1.4;
      if (score > bestScore) {
        bestScore = score;
        best = { x: dx, z: dz, rise, blocked: occupied };
      }
    }
  }
  return best;
}

/** The wing a squad takes on the flag approach. Squads alternate sides, so a
 *  team comes at the stand from two flanks instead of one long centre line. */
export function squadFlankSide(squadId: number): number {
  const squad = squadId >= 0 ? squadId : 0;
  return squad % 2 === 0 ? 1 : -1;
}

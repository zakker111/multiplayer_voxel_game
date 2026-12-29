/**
 * Field works both bot hosts share: the cells of a firing trench, an L-trench,
 * a bunker and its firing-port variant, the foxhole dug behind the parapet,
 * and the repair plan for a team's home line.
 *
 * The server FSM and the offline Custom Match loop both call these functions.
 * Before this module the offline bots built only two-block cover or a random
 * one-block wall, and the two hosts could drift apart on bay shapes and fire
 * steps. Everything here is pure: it reads a height probe and a voxel probe,
 * and the caller owns all placement, digging and animation.
 */
import { BOT_TRENCH } from './tuning';
import { GROUND_LEVEL } from './types';
import {
  isFiringBayOffset, isHomeLineBay, naturalGroundHeight, type Team,
} from './homeLineBays';

export type StructureKind = 'trench' | 'l-trench' | 'bunker' | 'bunker-ports';

export interface WorkCell {
  x: number;
  y: number;
  z: number;
  /** Roof course of a bunker: supported by the wall built before it. */
  roof?: boolean;
  /** Raised fire step on the trench row behind a firing bay. */
  step?: boolean;
}

/** What a planner may ask about the terrain. Heights use the first air cell
 *  above the surface, the same value `ServerWorld.getGroundHeight` returns. */
export interface WorkWorld {
  groundAt(x: number, z: number): number;
  isSolid(x: number, y: number, z: number): boolean;
  isBuilt(x: number, y: number, z: number): boolean;
  canBuild(x: number, y: number, z: number): boolean;
  /** First air cell below `y` in the column, when the world can answer. */
  groundBelowAt?(x: number, y: number, z: number): number | undefined;
}

/** Vertical band scanned on a home-line row for built wall blocks. Ground
 *  undulates around GROUND_LEVEL and parapets add a few cells above it. */
export const HOME_LINE_BAND_MIN = GROUND_LEVEL - 4;
export const HOME_LINE_BAND_MAX = GROUND_LEVEL + 8;
/** Most holes one home-line repair look digs (one lane's width). */
export const HOME_LINE_DIG_PLAN_LIMIT = 9;
/** Half-width of one full home-line lane: lanes 9 m apart touch at half 4. */
export const HOME_LINE_HALF = 4;

/** Half-width of a straight trench wall the block budget can pay for. */
export function trenchHalfWidth(budget: number): number {
  return budget >= 24 ? 4 : budget >= 16 ? 3 : budget >= 10 ? 2 : 1;
}

export interface TrenchOptions {
  team: Team;
  center: { x: number; z: number };
  towardEnemy: number;
  budget: number;
  underFire?: boolean;
  /** Override the budget-derived half-width (the home line uses 4). */
  half?: number;
}

/**
 * Straight fighting wall: adaptive width, a base course across the lane, a
 * second course on the cover columns, end shoulders when the budget allows,
 * and a roof strip when dug under fire. Firing bay columns keep only the
 * base course and get a raised fire step behind it, so a defender can stand
 * in the trench and shoot over the notch. Cells rest at the ground height
 * (the first air cell), which is what `canBuild()` accepts as supported.
 */
export function planFireTrench(world: WorkWorld, opts: TrenchOptions): WorkCell[] {
  const { team, center, towardEnemy, budget } = opts;
  const underFire = opts.underFire ?? false;
  const cells: WorkCell[] = [];
  const half = opts.half ?? trenchHalfWidth(budget);
  // The wall goes BETWEEN the bot and the enemy; the bot crouches behind it.
  const wallZ = center.z + towardEnemy * 2;
  for (let dx = -half; dx <= half; dx++) {
    const x = center.x + dx;
    const groundY = world.groundAt(x, wallZ);
    const bay = isFiringBayOffset(team, dx, half);
    cells.push({ x, y: groundY, z: wallZ });
    if (bay) {
      // Fire step in the trench: one block on the natural floor, level with
      // the gap row behind the wall. It lifts the defender's eye over the
      // low base course that forms the firing notch.
      const stepY = world.groundAt(x, center.z);
      if (!world.isSolid(x, stepY, center.z)) {
        cells.push({ x, y: stepY, z: center.z, step: true });
      }
    } else {
      cells.push({ x, y: groundY + 1, z: wallZ });
      if (Math.abs(dx) === half && budget >= 16) {
        cells.push({ x, y: groundY + 2, z: wallZ });
      }
    }
  }
  if (underFire && budget >= 20) {
    const roofY = world.groundAt(center.x, center.z) + 3;
    for (let dx = -1; dx <= 1; dx++) {
      if (isFiringBayOffset(team, dx, half)) continue;
      cells.push({ x: center.x + dx, y: roofY, z: wallZ, roof: true });
    }
  }
  return cells;
}

/** L-shaped trench: a short front wall plus a perpendicular return arm. */
export function planLTrench(
  world: WorkWorld,
  opts: { team: Team; center: { x: number; z: number }; towardEnemy: number; side: number },
): WorkCell[] {
  const { team, center, towardEnemy } = opts;
  const cells: WorkCell[] = [];
  const half = 2;
  const wallZ = center.z + towardEnemy * 2;
  // Return arm on the bot's preferred side, running back toward friendly ground.
  const side = opts.side >= 0 ? 1 : -1;
  const armX = center.x + side * half;
  for (let dx = -half; dx <= half; dx++) {
    const x = center.x + dx;
    const groundY = world.groundAt(x, wallZ);
    const bay = isFiringBayOffset(team, dx, half) && x !== armX;
    cells.push({ x, y: groundY, z: wallZ });
    if (bay) {
      const stepY = world.groundAt(x, center.z);
      if (!world.isSolid(x, stepY, center.z)) {
        cells.push({ x, y: stepY, z: center.z, step: true });
      }
    } else {
      cells.push({ x, y: groundY + 1, z: wallZ });
    }
  }
  for (let i = 1; i <= 3; i++) {
    const z = wallZ - towardEnemy * i;
    const groundY = world.groundAt(armX, z);
    for (let h = 0; h < 2; h++) {
      cells.push({ x: armX, y: groundY + h, z });
    }
  }
  return cells;
}

/**
 * Small bunker: front wall, two short side walls, and a roofed front row.
 * The `ports` variant is one block taller and leaves two head-height firing
 * slits in the front wall. The back stays open so the bot can walk in.
 */
export function planBunker(
  world: WorkWorld,
  opts: {
    center: { x: number; z: number };
    towardEnemy: number;
    ports: boolean;
    join?: { innerSide: 1 | -1; roofY?: number };
  },
): WorkCell[] {
  const { center, towardEnemy, ports, join } = opts;
  const cells: WorkCell[] = [];
  // Basic bunker is 3 wide / 2 high; the firing-port variant is 5 wide /
  // 3 high with two head-height slits (at dx -1 and +1). A flush firing-port
  // annex is a 3-wide wing with one slit: it shares the main wall height and
  // roof line and fits one engineer's block budget.
  const wing = ports && join !== undefined;
  const offsets = ports ? (wing ? [-1, 0, 1] : [-2, -1, 0, 1, 2]) : [-1, 0, 1];
  const height = ports ? 3 : 2;
  const wallZ = center.z + towardEnemy * 2;
  const sideZ = center.z + towardEnemy;
  const roofY = join?.roofY ?? world.groundAt(center.x, center.z) + height;
  const columnTop = (groundY: number): number =>
    join?.roofY !== undefined ? Math.max(groundY + height - 1, roofY - 1) : groundY + height - 1;
  for (const dx of offsets) {
    const x = center.x + dx;
    const groundY = world.groundAt(x, wallZ);
    const topY = columnTop(groundY);
    for (let y = groundY; y <= topY; y++) {
      const h = y - groundY;
      const isFiringPort = ports && h === 1 && (wing ? dx === 0 : dx === -1 || dx === 1);
      if (isFiringPort) continue;
      cells.push({ x, y, z: wallZ });
    }
  }
  // Side walls run back one cell from the front row. A flush annex leaves
  // the shared seam open: the main position's side wall is already there.
  const innerEdge = join && join.innerSide > 0 ? offsets[0] : offsets[offsets.length - 1];
  for (const edge of [offsets[0], offsets[offsets.length - 1]]) {
    if (join && edge === innerEdge) continue;
    const x = center.x + edge;
    const groundY = world.groundAt(x, sideZ);
    for (let h = 0; h < 2; h++) {
      cells.push({ x, y: groundY + h, z: sideZ });
    }
  }
  // Roof only over the front row: those cells sit on the finished wall, which
  // is what the support check requires. Built last, so it arrives supported.
  for (const dx of offsets) {
    const x = center.x + dx;
    const groundY = world.groundAt(x, wallZ);
    const topY = columnTop(groundY);
    cells.push({ x, y: Math.max(roofY, topY + 1), z: wallZ, roof: true });
  }
  return cells;
}

/** How many surface courses a field trench digs out. Two courses leave the
 *  body below the surface with the parapet at chest height, the way a Great
 *  War fire trench worked. One course only scraped the turf. */
export const TRENCH_DEPTH = 2;

/** Courses cut beside a firing bay. The bay column keeps its natural floor as
 *  the step up to the parapet, and this column is the stair onto it. Without
 *  the stair a two-course trench is a pit: the step is two blocks up and the
 *  step limit is one. */
export const TRENCH_STAIR_DEPTH = 1;

/** The natural surface line the trench is cut from, re-exported so callers and
 *  tests can check a dug floor against the same ground the planner used. */
export { naturalGroundHeight } from './homeLineBays';

/**
 * The trench behind the parapet: the surface courses out of each wall column
 * on the bot's row, so the position is a dug trench with a wall in front
 * rather than a wall alone. A return arm (L-trench) keeps its own columns, and
 * low ground or an existing hole is skipped. The natural surface is the
 * target, so a second look never digs deeper.
 */
export function planFoxhole(
  world: WorkWorld,
  opts: { team: Team; center: { x: number; z: number }; towardEnemy: number; cells: WorkCell[] },
): WorkCell[] {
  const { team, center, towardEnemy, cells } = opts;
  const wallZ = center.z + towardEnemy * 2;
  const wallXs = [...new Set(
    cells.filter((c) => !c.roof && c.z === wallZ).map((c) => c.x),
  )].sort((a, b) => Math.abs(a - center.x) - Math.abs(b - center.x) || a - b);
  const reserved = new Set(cells.filter((c) => c.z === center.z).map((c) => c.x));
  const bayXs = new Set(wallXs.filter((x) => isFiringBayOffset(team, x - center.x)));
  /** Courses to cut: none on a bay (its floor is the fire step), one either
   *  side of a bay (the stair up to it), full depth elsewhere. */
  const depthFor = (x: number): number => {
    if (bayXs.has(x)) return 0;
    if (bayXs.has(x - 1) || bayXs.has(x + 1)) return TRENCH_STAIR_DEPTH;
    return TRENCH_DEPTH;
  };
  const dig: WorkCell[] = [];
  for (const x of wallXs) {
    if (reserved.has(x)) continue;
    const depth = depthFor(x);
    if (depth <= 0) continue;
    const z = center.z;
    const targetGround = naturalGroundHeight(x, z) - depth;
    const ground = world.groundAt(x, z);
    if (ground <= targetGround) continue; // already a hole or a cliff
    // Cut down to the trench floor, stopping at the first cell that is air
    // (a hole below) or a built block (never cut a wall out from under itself).
    for (let y = ground - 1; y >= targetGround; y--) {
      if (!world.isSolid(x, y, z)) break;
      if (world.isBuilt(x, y, z)) break;
      dig.push({ x, y, z });
    }
  }
  return dig;
}

/** Plan one structure kind at a centre. */
export function planWorkStructure(
  world: WorkWorld,
  kind: StructureKind,
  opts: {
    team: Team;
    center: { x: number; z: number };
    towardEnemy: number;
    budget: number;
    side?: number;
    underFire?: boolean;
    half?: number;
    join?: { innerSide: 1 | -1; roofY?: number };
  },
): WorkCell[] {
  switch (kind) {
    case 'l-trench':
      return planLTrench(world, { ...opts, side: opts.side ?? 1 });
    case 'bunker':
      return planBunker(world, { ...opts, ports: false });
    case 'bunker-ports':
      return planBunker(world, { ...opts, ports: true });
    case 'trench':
    default:
      return planFireTrench(world, opts);
  }
}

/**
 * Viability: enough of the wall cells must be placeable on this ground, and
 * bunkers need a roughly flat footprint (roof cells are skipped — they only
 * become buildable once their wall exists).
 */
export function workIsViable(world: WorkWorld, kind: StructureKind, cells: WorkCell[]): boolean {
  const walls = cells.filter((c) => !c.roof);
  if (walls.length === 0) return false;
  // Cells are built bottom-up, so an upper wall cell is viable when the
  // planned cell under it is. Checking the whole plan against the empty
  // world made the 3-high firing-port bunker fail on flat ground (1/3
  // "placeable", under the 0.5 limit) even though its base row supports it.
  let placeable = 0;
  const planned = new Set<string>();
  for (const c of walls) {
    const key = `${c.x},${c.y},${c.z}`;
    const below = `${c.x},${c.y - 1},${c.z}`;
    if (world.canBuild(c.x, c.y, c.z) || planned.has(below)) {
      placeable++;
      planned.add(key);
    }
  }
  const ratio = placeable / walls.length;
  if (kind === 'bunker' || kind === 'bunker-ports') {
    if (ratio < 0.5) return false;
    const grounds = walls.map((c) => world.groundAt(c.x, c.z));
    return Math.max(...grounds) - Math.min(...grounds) <= 2;
  }
  return ratio >= 0.4;
}

/** Lane centres of a team's home line, left to right across the field. */
export function homeLineLaneCentres(homeX: number): number[] {
  const lanes: number[] = [];
  const span = Math.floor(BOT_TRENCH.laneSpreadMetres / BOT_TRENCH.lineSpacingMetres);
  for (let k = -span; k <= span; k++) lanes.push(homeX + k * BOT_TRENCH.lineSpacingMetres);
  return lanes;
}

/** Row of a home-line trench centre and its parapet wall, from the stand. */
export function homeLineRows(team: Team, homeZ: number): { lineZ: number; wallZ: number; towardEnemy: 1 | -1 } {
  const towardEnemy: 1 | -1 = team === 'blue' ? 1 : -1;
  const lineZ = homeZ + towardEnemy * BOT_TRENCH.homeLineMetres;
  return { lineZ, wallZ: lineZ + towardEnemy * 2, towardEnemy };
}

/** True when a fire step stands near the trench floor in this bay column.
 *  A high stray block in the same column does not count as the step. */
export function hasFireStepAt(world: WorkWorld, x: number, lineZ: number): boolean {
  for (let y = HOME_LINE_BAND_MIN; y <= naturalGroundHeight(x, lineZ); y++) {
    if (world.isBuilt(x, y, lineZ)) return true;
  }
  return false;
}

/** Built wall-cell heights per column on one home-line wall row. */
function scanLineRow(
  world: WorkWorld,
  homeX: number,
  wallZ: number,
): { builtAt: Map<number, number[]>; baseYAt: (x: number) => number } {
  const lineHalf = Math.round(BOT_TRENCH.laneSpreadMetres);
  const builtAt = new Map<number, number[]>();
  for (let x = homeX - lineHalf; x <= homeX + lineHalf; x++) {
    const ys: number[] = [];
    for (let y = HOME_LINE_BAND_MIN; y <= HOME_LINE_BAND_MAX; y++) {
      if (world.isBuilt(x, y, wallZ)) ys.push(y);
    }
    if (ys.length > 0) builtAt.set(x, ys);
  }
  // Base height of the wall course at x. A high leftover block (a parapet or
  // roof stub) must not become the new base: stacking on it raised a thin
  // spire above the line.
  const baseYAt = (x: number): number => {
    const ys = builtAt.get(x);
    if (!ys || ys.length === 0) return world.groundAt(x, wallZ);
    const low = Math.min(...ys);
    return world.groundBelowAt?.(x, low - 2, wallZ) ?? low;
  };
  return { builtAt, baseYAt };
}

/**
 * Whether one full home-line lane stands: every column holds its ground-level
 * wall base and either its two-course cover top or, for a firing bay, its fire
 * step (or the old two-course cover). High leftover blocks do not count.
 */
export function homeLineLaneComplete(
  world: WorkWorld,
  team: Team,
  homeX: number,
  lineZ: number,
  laneX: number,
): boolean {
  const towardEnemy = team === 'blue' ? 1 : -1;
  const wallZ = lineZ + towardEnemy * 2;
  const { builtAt, baseYAt } = scanLineRow(world, homeX, wallZ);
  for (let x = laneX - HOME_LINE_HALF; x <= laneX + HOME_LINE_HALF; x++) {
    const ys = builtAt.get(x);
    if (!ys || ys.length === 0) return false;
    const baseY = baseYAt(x);
    if (!ys.includes(baseY)) return false;
    if (isHomeLineBay(team, x, homeX)) {
      if (!ys.includes(baseY + 1) && !hasFireStepAt(world, x, lineZ)) return false;
    } else if (!ys.includes(baseY + 1)) {
      return false;
    }
  }
  return true;
}

/**
 * Finish a home-line wall by filling its missing wall columns (2 courses
 * each). Once any lane is complete, defenders can close holes anywhere on
 * the line, including a fully empty lane. Returns null when nothing is left
 * to build or dig. `laneX` is the lane this bot works from: its own lane is
 * built first; once one full lane stands, holes anywhere on the line are
 * closed nearest-first.
 */
export function planHomeLineRepair(
  world: WorkWorld,
  opts: {
    team: Team;
    homeX: number;
    lineZ: number;
    laneX: number;
    budget: number;
    digLimit?: number;
  },
): { build: WorkCell[]; dig: WorkCell[] } | null {
  const { team, homeX, lineZ, laneX, budget } = opts;
  const digLimit = opts.digLimit ?? HOME_LINE_DIG_PLAN_LIMIT;
  const half = HOME_LINE_HALF;
  const towardEnemy = team === 'blue' ? 1 : -1;
  const wallZ = lineZ + towardEnemy * 2;
  const center = { x: laneX, z: lineZ };
  const { builtAt, baseYAt } = scanLineRow(world, homeX, wallZ);
  const isBay = (x: number): boolean => isHomeLineBay(team, x, homeX);
  let ownLaneStarted = false;
  for (let x = center.x - half; x <= center.x + half; x++) {
    if (builtAt.has(x)) {
      ownLaneStarted = true;
      break;
    }
  }
  const laneComplete = (lx: number): boolean => {
    for (let x = lx - half; x <= lx + half; x++) {
      const ys = builtAt.get(x);
      if (!ys || ys.length === 0) return false;
      const baseY = baseYAt(x);
      if (!ys.includes(baseY)) return false;
      if (isBay(x)) {
        if (!ys.includes(baseY + 1) && !hasFireStepAt(world, x, lineZ)) return false;
      } else if (!ys.includes(baseY + 1)) {
        return false;
      }
    }
    return true;
  };
  let lineEstablished = false;
  for (const lx of homeLineLaneCentres(homeX)) {
    if (laneComplete(lx)) {
      lineEstablished = true;
      break;
    }
  }
  if (!lineEstablished && !ownLaneStarted) return null;
  const columns: number[] = [];
  if (lineEstablished) {
    // Close gaps anywhere on the line, including a fully empty lane (a shell
    // flattening, or a lane whose defender left before digging). Once one
    // full lane stands the whole line is the objective: nearest first, so a
    // limited budget fixes the closest gaps.
    const lineHalf = Math.round(BOT_TRENCH.laneSpreadMetres);
    for (let x = homeX - lineHalf; x <= homeX + lineHalf; x++) columns.push(x);
    columns.sort((a, b) => Math.abs(a - center.x) - Math.abs(b - center.x));
  } else {
    for (let dx = -half; dx <= half; dx++) columns.push(center.x + dx);
  }
  const build: WorkCell[] = [];
  const planned = new Set<string>();
  for (const x of columns) {
    if (build.length >= budget) break;
    const builtYs = builtAt.get(x) ?? [];
    const baseY = baseYAt(x);
    const bay = isBay(x);
    const stepThere = bay && hasFireStepAt(world, x, lineZ);
    // A cover column needs both wall courses; a firing bay needs the base
    // course and its fire step (or the old two-course cover). A high
    // leftover block does not count as a finished column.
    if (builtYs.includes(baseY) && builtYs.includes(baseY + 1)) continue;
    if (bay && builtYs.includes(baseY) && stepThere) continue;
    const wallCourses = bay && !builtYs.includes(baseY + 1) ? 1 : 2;
    for (let h = 0; h < wallCourses; h++) {
      if (build.length >= budget) break;
      const y = baseY + h;
      if (builtYs.includes(y)) continue;
      const key = `${x},${y},${wallZ}`;
      const below = `${x},${y - 1},${wallZ}`;
      const placeable = world.canBuild(x, y, wallZ)
        || builtYs.includes(y - 1) || planned.has(below);
      if (!placeable) continue;
      build.push({ x, y, z: wallZ });
      planned.add(key);
    }
    if (bay && !builtYs.includes(baseY + 1) && !stepThere
      && build.length < budget) {
      // A stray block above the floor raises getGroundHeight; keep the step
      // at the natural trench floor (or lower on a crater floor).
      const stepY = Math.min(world.groundAt(x, lineZ), naturalGroundHeight(x, lineZ));
      if (!world.isBuilt(x, stepY, lineZ) && world.canBuild(x, stepY, lineZ)) {
        build.push({ x, y: stepY, z: lineZ, step: true });
      }
    }
  }
  // The wall stands on these columns: dig the trench floor behind it where
  // the ground is still at natural height. Keep the wall task first so a
  // hole is closed before any digging starts.
  const dig: WorkCell[] = [];
  if (build.length === 0) {
    for (const x of columns) {
      if (dig.length >= digLimit) break;
      if (isBay(x)) continue;
      const builtYs = builtAt.get(x);
      if (!builtYs || builtYs.length < 2) continue;
      const baseY = baseYAt(x);
      if (!builtYs.includes(baseY) || !builtYs.includes(baseY + 1)) continue;
      const targetGround = naturalGroundHeight(x, lineZ) - 1;
      const ground = world.groundAt(x, lineZ);
      if (ground <= targetGround) continue;
      const y = ground - 1;
      if (!world.isSolid(x, y, lineZ)) continue;
      if (world.isBuilt(x, y, lineZ)) continue;
      dig.push({ x, y, z: lineZ });
    }
    if (dig.length === 0) return null;
  }
  return { build, dig };
}

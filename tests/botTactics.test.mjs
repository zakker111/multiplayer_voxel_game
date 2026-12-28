// The shared tactical geometry the offline bots steer with: getting out of a
// crater, running a flank, laying a parapet and choosing a heading. The
// escape loop is driven through the real Game method, in the style of
// localBotTunnel.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
const require = createRequire(import.meta.url);
const { Game } = require('../dist/tests/gameRound.cjs');
const {
  BOT_STEER_LOOKAHEAD, PIT_FIGHT_GRACE_SECONDS, bridgeCell, chooseHeading, flankWaypoint, nextFlankLeg,
  parapetCells, pitEscape, pitEscapeReady, pitRampCell, stepWallCell,
} = require('../dist/tests/botTactics.cjs');
const { VOXEL_BUILT } = require('../dist/tests/sharedTypes.cjs');

const at = (x, y, z) => ({ x, y, z });
const SOURCE = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
const FLAT = 8.5;
const RIM = 11.5;

/** A height map from a predicate, defaulting to the rim height. */
function heights(inside, outside = RIM) {
  return (x, z) => (inside(Math.round(x), Math.round(z)) ? FLAT : outside);
}

test('flat ground and a one-sided drop are not a hole', () => {
  assert.equal(pitEscape(at(0, FLAT, 0), () => FLAT), null, 'level field: nothing to escape');
  // A trench one cell deep with a low side is stepped out of on the way past.
  assert.equal(pitEscape(at(0, FLAT, 0), heights((x) => x < 0, FLAT)), null, 'an open side is a way out');
  assert.equal(pitEscape(at(0, FLAT, 0), () => 0), null, 'air is a fall, not a wall');
});

test('a crater is a hole, and the cheapest rim is the way out', () => {
  // A three-wide crater three blocks deep, with one rim a block lower.
  const ground = (x, z) => {
    if (Math.abs(x) <= 1 && Math.abs(z) <= 1) return FLAT;
    if (x === 2 && z === 0) return RIM - 1;
    return RIM;
  };
  const escape = pitEscape(at(0, FLAT, 0), ground);
  assert.ok(escape, 'every rim stands higher than the walker can step');
  assert.deepEqual([escape.dirX, escape.dirZ], [1, 0], 'the one-block-lower rim is the chosen side');
  assert.equal(escape.rise, RIM - 1 - FLAT, 'the rim it has to reach, in metres');
  assert.equal(escape.wall, null, 'the pit floor comes first: this frame walks toward it');

  // Standing beside the rim, the same probe names the column to cut.
  const beside = pitEscape(at(1, FLAT, 0), ground);
  assert.ok(beside);
  assert.deepEqual(beside.wall, { x: 2, y: 10, z: 0 }, 'the top cell of the rim column, one swing down');
});

test('the lowest diagonal rim is found by the 8-way probe', () => {
  // Same three-wide crater, but only the diagonal corner is a low step up.
  // The four cardinals alone used to miss it and dig at a taller wall.
  const ground = (x, z) => {
    if (Math.abs(x) <= 1 && Math.abs(z) <= 1) return FLAT;
    if (x === 2 && z === 2) return RIM - 1;
    return RIM;
  };
  const escape = pitEscape(at(0, FLAT, 0), ground);
  assert.ok(escape, 'the crater is still a hole');
  assert.ok(Math.abs(escape.dirX) > 0.7 && Math.abs(escape.dirZ) > 0.7,
    `the diagonal rim is chosen (${escape.dirX.toFixed(2)}, ${escape.dirZ.toFixed(2)})`);
  assert.equal(escape.rise, RIM - 1 - FLAT, 'the rise is the diagonal rim, not a cardinal one');
  // At the corner of the floor the probe names the top solid cell to cut.
  const corner = pitEscape(at(1, FLAT, 1), ground);
  assert.ok(corner);
  assert.deepEqual(corner.wall, { x: 2, y: 10, z: 2 }, 'the diagonal rim column, one swing down');
});

test('a wide shell crater is a hole even from its middle', () => {
  // Cannon shells leave a floor about eleven metres across. From the middle
  // every heading is open floor for several cells before the rim, which the
  // old three-cell probe read as "not a hole" — the body then paced along the
  // bottom until something else moved it.
  const ground = heights((x, z) => Math.abs(x) <= 4 && Math.abs(z) <= 4);
  const escape = pitEscape(at(0, FLAT, 0), ground);
  assert.ok(escape, 'a five-cell floor is still a crater, not open ground');
  assert.equal(escape.wall, null, 'the floor comes first, so this frame walks');
  assert.ok(escape.distance >= 5, `the rim is found past the old reach (${escape.distance} cells)`);
  assert.equal(Math.abs(escape.dirX) + Math.abs(escape.dirZ), 1, 'the walk is a single heading');

  // Anywhere on that floor, including part-way toward one rim: the escape must
  // stay engaged for the whole walk. A reach-based "open side" flipped back to
  // open as soon as the body stepped closer to the opposite rim, which reset
  // the episode and left it pacing.
  for (let x = -4; x <= 4; x++) {
    for (let z = -4; z <= 4; z++) {
      assert.ok(pitEscape(at(x, FLAT, z), ground), `still a hole at (${x}, ${z})`);
    }
  }

  // Once committed, the escape keeps the side it picked, even when another rim
  // is lower: re-picking every frame is what made a body on a ledge pace.
  const lopsided = (x, z) => (Math.abs(x) <= 3 && Math.abs(z) <= 3 ? FLAT : (z === 4 ? RIM - 1 : RIM));
  const first = pitEscape(at(0, FLAT, 0), lopsided);
  assert.deepEqual([first.dirX, first.dirZ], [0, 1], 'the low rim is the first pick');
  const forced = pitEscape(at(0, FLAT, 0), lopsided, undefined, { x: -1, z: 0 });
  assert.deepEqual([forced.dirX, forced.dirZ], [-1, 0], 'the committed side is kept');
  assert.ok(forced.rise > first.rise, 'even though it is the dearer rim');

  // Flat ground with a hill in one direction is not a crater: the other three
  // headings stay open, so there is nothing to escape.
  const hill = (x, z) => (x >= 3 ? RIM : FLAT);
  assert.equal(pitEscape(at(0, FLAT, 0), hill), null, 'one hill does not make a pit');
});

test('a hillside bowl is walked up, not dug through', () => {
  // One block of rise per cell on every heading: a shallow valley. The probe
  // used to compare each cell against the body's own feet, so all four sides
  // read as walls and a bot at the foot of a hill spent the match digging at a
  // slope instead of walking up it.
  const bowl = (x, z) => FLAT + Math.min(4, Math.max(Math.abs(Math.round(x)), Math.abs(Math.round(z))));
  assert.equal(pitEscape(at(0, FLAT, 0), bowl), null, 'a walkable rise is not a hole');

  // The same bowl behind a two-block face is a hole on every heading again.
  const cliffs = (x, z) => (Math.abs(Math.round(x)) >= 1 || Math.abs(Math.round(z)) >= 1 ? RIM : FLAT);
  assert.ok(pitEscape(at(0, FLAT, 0), cliffs), 'a face on every heading is still a hole');
});

test('a crater dug below sea level is still a hole', () => {
  // Mining reaches under zero and the height probe answers 0 only for air.
  // Reading every negative height as sky told a body at the bottom of a deep
  // dug-out that the walls were open ground, so it never picked the spade up.
  const FLOOR = -8.5;
  const ground = (x, z) => (Math.abs(Math.round(x)) <= 1 && Math.abs(Math.round(z)) <= 1 ? FLOOR : RIM);
  const escape = pitEscape(at(0, FLOOR, 0), ground);
  assert.ok(escape, 'the dug floor is ground, not open sky');
  assert.equal(escape.rise, RIM - FLOOR, 'and the rim above it is what has to come down');
  assert.equal(pitEscape(at(0, FLOOR, 0), () => 0), null, 'true air is still a fall, not a wall');
});

test('a one-cell shaft has no room to build: only the spade fits', () => {
  const ground = heights((x, z) => x === 0 && z === 0);
  const escape = pitEscape(at(0, FLAT, 0), ground);
  assert.ok(escape);
  assert.deepEqual(escape.wall, { x: 1, y: 11, z: 0 }, 'the wall itself is in reach');
  const shaftGround = heights((x, z) => x === 0 && z === 0);
  assert.equal(pitRampCell(at(0, FLAT, 0), escape, shaftGround), null, 'the shaft has no level cell to build on');

  const wideGround = heights((x, z) => Math.abs(x) <= 1 && Math.abs(z) <= 1);
  const wide = pitEscape(at(0, FLAT, 0), wideGround);
  assert.equal(wide.wall, null);
  const ramp = pitRampCell(at(0, FLAT, 0), wide, wideGround);
  assert.deepEqual(ramp, { x: 0, y: 9, z: 1 }, 'one block on the level floor beside the body, one step up');
});

test('the flank holds a wing at range and turns onto the stand up close', () => {
  const flag = { x: 0, z: 175 };
  const far = flankWaypoint({ x: 0, z: -100 }, flag, 1);
  assert.ok(Math.abs(far.x) >= 20, `wide at range (x ${far.x.toFixed(1)})`);
  assert.ok(far.z > 100, 'still ahead of the runner: the flank is an approach, not a detour home');
  assert.ok(Math.hypot(far.x - flag.x, far.z - flag.z) < 275, 'closer to the stand than the runner started');
  const mirror = flankWaypoint({ x: 0, z: -100 }, flag, -1);
  assert.equal(mirror.z, far.z, 'both wings are the same distance up the field');
  assert.equal(Math.sign(mirror.x), -Math.sign(far.x), 'the two sides are opposite');

  const near = flankWaypoint({ x: 0.4, z: 166 }, flag, 1);
  assert.ok(Math.hypot(near.x - flag.x, near.z - flag.z) < 10,
    'within a few metres of the stand the wing closes in, so the flag is still touched');
  assert.deepEqual(flankWaypoint({ x: 0, z: 175 }, flag, 1), flag, 'on the stand: go straight at it');
});

test('a flank leg is anchored, and the run closes on the stand', () => {
  const flag = { x: 0, z: 175 };
  let body = { x: 0, z: -100 };
  let leg = null;
  let held = 0;
  let gap = Math.hypot(body.x - flag.x, body.z - flag.z);

  for (let i = 0; i < 500 && gap > 2; i++) {
    const next = nextFlankLeg(leg, body, flag, 1);
    if (next === leg) held++;
    else leg = next;
    const dx = leg.x - body.x;
    const dz = leg.z - body.z;
    const span = Math.hypot(dx, dz);
    if (span < 1e-6) break;
    const stride = Math.min(2, span);
    body = { x: body.x + (dx / span) * stride, z: body.z + (dz / span) * stride };
    gap = Math.hypot(body.x - flag.x, body.z - flag.z);
  }

  assert.ok(held > 20, `the leg is held while the body runs it (${held} strides)`);
  assert.ok(gap <= 2.5, `the run ends on the stand (${gap.toFixed(1)} m short)`);
});

test('a flank leg ends with the approach: carrying the flag drops it', () => {
  const { Game } = require('../dist/tests/gameRound.cjs');
  const game = Object.create(Game.prototype);
  const flag = { x: 0, z: 175 };
  const bot = {
    name: 'f1', isDead: false, flankSide: 1, carryingFlag: false, laneOffset: 0,
    tacticalState: 'capturing', tacticalStateTimer: 8,
    position: new THREE.Vector3(-20, 0, -120),
    flankPoint: null,
  };

  const first = game.botRunTarget(bot, flag, 1);
  assert.deepEqual(first, bot.flankPoint, 'the first leg is cut from the body');
  bot.position.x += 6;
  assert.deepEqual(game.botRunTarget(bot, flag, 1), first, 'and held while the body runs it');

  bot.carryingFlag = true;
  assert.deepEqual(game.botRunTarget(bot, flag, 1), { x: flag.x, z: flag.z }, 'a carrier runs its lane');
  assert.equal(bot.flankPoint, null, 'and the approach leg is dropped, not resumed after the carry');

  bot.carryingFlag = false;
  bot.position.x += 8;
  const next = game.botRunTarget(bot, flag, 1);
  assert.notDeepEqual(next, first, 'the next approach is cut from the new position');
  assert.deepEqual(next, bot.flankPoint);
});

test('a body refused the step out cuts the column in front of it', () => {
  const { Game } = require('../dist/tests/gameRound.cjs');
  const { VoxelWorld } = require('../dist/tests/world.cjs');
  const world = new VoxelWorld();
  const game = Object.create(Game.prototype);
  Object.assign(game, { world });

  const y = world.getGroundHeight(0, 0);
  const bot = { position: new THREE.Vector3(0, y, 0) };
  // Two blocks piled right in front of the body: too tall to step onto.
  const wallY = Math.floor(world.getGroundHeight(1, 0));
  world.setVoxel(1, wallY + 1, 0, 4, 3);
  world.setVoxel(1, wallY + 2, 0, 4, 3);

  const cell = game.blockingStepCell(bot, { dirX: 1, dirZ: 0 });
  assert.equal(cell.x, 1, 'the column one step ahead');
  assert.equal(cell.z, 0);
  assert.equal(cell.y, Math.floor(world.getGroundHeight(1, 0)), 'its top block, which the spade takes');

  // Level ground ahead: nothing to cut, so the walk owns the frame.
  assert.equal(game.blockingStepCell(bot, { dirX: -1, dirZ: 0 }), null);
});

test('a base parapet queues its shoulders, so the notch is really built', () => {
  const { Game } = require('../dist/tests/gameRound.cjs');
  const { VoxelWorld } = require('../dist/tests/world.cjs');
  const world = new VoxelWorld();
  const game = Object.create(Game.prototype);
  Object.assign(game, { world });
  game.doesVoxelIntersectAnyEntity = () => false;

  const feet = world.getGroundHeight(0, 0);
  const bot = { name: 'b1', isDead: false, position: new THREE.Vector3(0, feet, 0) };
  const plan = parapetCells(bot.position, { x: 1, z: 0 }, (x, z) => world.getGroundHeight(x, z), 3, 2.4);
  assert.equal(plan.length, 5, 'three base cells and two shoulder cells');

  // The shoulders have nothing solid under them yet: this is the check that used
  // to drop them and leave a flat three-block wall with no notch.
  const shoulder = plan.find((cell) => cell.y > plan[0].y);
  assert.ok(shoulder, 'the plan has a shoulder course');
  assert.equal(game.canPlaceBlock(shoulder.x, shoulder.y, shoulder.z, bot), false,
    'on its own a shoulder has no support to stand on');

  const queued = game.queueBotBuildPlan(bot, plan);
  assert.equal(queued.length, 5, 'the whole parapet is queued, shoulders included');
  const columns = new Map();
  for (const cell of queued) {
    const key = `${cell.x},${cell.z}`;
    if (!columns.has(key)) columns.set(key, []);
    columns.get(key).push(cell.y);
  }
  const heights = [...columns.values()].map((ys) => ys.length).sort();
  assert.deepEqual(heights, [1, 2, 2], 'two shoulders and a low centre: the firing notch');
});

test('the parapet is a base course with a firing notch between the shoulders', () => {
  const cells = parapetCells(at(0, 0), { x: 0, z: 1 }, () => FLAT);
  assert.equal(cells.length, 5, 'three base cells and two shoulder cells');
  const top = cells.filter((cell) => cell.y === Math.floor(FLAT) + 2);
  assert.deepEqual(top.map((cell) => cell.x).sort((a, b) => a - b), [-1, 1],
    'the centre stays one course low: that gap is the firing slit');
  assert.ok(cells.every((cell) => cell.y >= Math.floor(FLAT) + 1), 'nothing is placed at the body\'s feet');
  const wide = parapetCells(at(0, 0), { x: 0, z: 1 }, () => FLAT, 5);
  assert.equal(wide.length, 9, 'a five-wide line is nine blocks');
});

test('local bots give each team its own parapet firing style', () => {
  const { TEAM_PARAPET, isHomeLineBay } = require('../dist/tests/homeLineBays.cjs');
  const notchXs = (team) => {
    const style = TEAM_PARAPET[team];
    const cells = parapetCells(at(0, 0), { x: 0, z: 1 }, () => FLAT,
      style.width, 1.8, style.notchOffsets);
    const top = new Set(cells.filter((cell) => cell.y === Math.floor(FLAT) + 2).map((cell) => cell.x));
    const low = [];
    for (let x = -Math.floor(style.width / 2); x <= Math.floor(style.width / 2); x++) {
      if (!top.has(x)) low.push(x);
    }
    return low;
  };
  assert.deepEqual(notchXs('blue'), [0], 'blue cuts one centre slit');
  assert.deepEqual(notchXs('red'), [-2, 0, 2], 'red cuts three slits');
  assert.equal(isHomeLineBay('blue', 9, 0), true, 'blue lane centre is a bay');
  assert.equal(isHomeLineBay('blue', 2, 0), false, 'blue cover is not a bay');
  assert.equal(isHomeLineBay('red', 7, 0), true, 'red bay repeats at lane offset -2');
});

test('the heading planner takes the way round a wall instead of into it', () => {
  const goal = { x: 0, z: -30 };
  const walled = (x, z) => (z <= -1 && z >= -4 && Math.abs(x) <= 1 ? RIM : FLAT);
  const heading = chooseHeading(at(0, FLAT, 0), goal, walled);
  assert.ok(heading, 'a route exists');
  assert.ok(Math.abs(heading.x) > 0.6, `turns out of the wall (x ${heading.x.toFixed(2)})`);
  assert.ok(heading.rise <= 1.2, 'and the chosen step is one the walker can take');

  const open = chooseHeading(at(0, FLAT, 0), goal, () => FLAT);
  assert.ok(open);
  assert.ok(Math.abs(open.x) < 0.05 && open.z < -0.99, 'open ground: straight at the goal');

  const boxed = chooseHeading(at(0, FLAT, 0), goal, () => RIM);
  assert.equal(boxed, null, 'walled in on every heading: the caller keeps its own fallback');
  assert.ok(BOT_STEER_LOOKAHEAD >= 1, 'the probe reaches past the body');
});

test('rough ground names the column the walker cannot step, without a hole', () => {
  // A two-block shelf toward +x with open ground everywhere else: the body is
  // not enclosed, so the pit probe calls it open ground and nothing takes the
  // step. The rough-ground probe has to name the shelf column instead.
  const shelf = (x) => (Math.round(x) >= 1 ? FLAT + 2 : FLAT);
  assert.deepEqual(stepWallCell(at(0, FLAT, 0), 1, 0, shelf), { x: 1, y: Math.floor(FLAT + 2), z: 0 },
    'the top cell of the shelf, one swing down');
  assert.equal(pitEscape(at(0, FLAT, 0), shelf), null, 'the open sides still mean it is not a pit');
  assert.equal(stepWallCell(at(0, FLAT, 0), -1, 0, shelf), null, 'the open side is a walk');

  // One block of rise per cell is a step the walker takes on its own.
  const slope = (x) => FLAT + Math.min(2, Math.max(0, Math.round(x)));
  assert.equal(stepWallCell(at(0, FLAT, 0), 1, 0, slope), null, 'a hillside is walked up, not cut');
  assert.equal(stepWallCell(at(0, FLAT, 0), 1, 0, () => 0), null, 'air is a fall, not a wall');
});

test('the bridge cell is level with the feet, one step along', () => {
  assert.deepEqual(bridgeCell(at(0, FLAT, 0), 0, -1), { x: 0, y: 8, z: -1 },
    'a block whose top is exactly the floor the body already stands on');
});

/**
 * A blue body at the bottom of a three-wide, three-deep crater whose rim is
 * real terrain: a swing lowers the column it strikes.
 */
function harness({ type = 1, rim = RIM, floorRadius = 1 } = {}) {
  const swings = [];
  const placed = [];
  const columns = new Map();
  const key = (x, z) => `${x},${z}`;
  const ground = (x, z) => columns.get(key(Math.round(x), Math.round(z)))
    ?? (Math.abs(Math.round(x)) <= floorRadius && Math.abs(Math.round(z)) <= floorRadius ? FLAT : rim);
  const game = Object.create(Game.prototype);
  const bot = {
    name: 'bot7', team: 'blue', isDead: false, grounded: true, nestId: null, isBuilding: false,
    isDigging: false, digTarget: null, pitTimer: 0, escapeSwingAt: 0, pitProbeAt: 0, inventoryBlocks: 12,
    flankSide: 0, carryingFlag: false, laneOffset: 0,
    position: new THREE.Vector3(0, FLAT, 0),
    mesh: { position: new THREE.Vector3(0, FLAT, 0), rotation: { y: 0 } },
  };
  const world = {
    getGroundHeight: ground,
    getVoxel: () => ({ type }),
    setVoxel: (x, y, z) => placed.push({ x, y, z }),
    damageVoxel: (x, y, z) => {
      swings.push({ x, y, z });
      columns.set(key(x, z), ground(x, z) - 1);
      return { destroyed: true, collapsed: 0, collapsedVoxels: [] };
    },
    collapseDisconnected: () => ({ count: 0, voxels: [] }),
  };
  Object.assign(game, {
    devMode: true,
    localTime: 10,
    bots: [bot],
    world,
    updateBotNameTag: () => {},
    canPlaceBlock: () => true,
    sounds: { buildPlace: () => {} },
  });
  return { game, bot, swings, placed, ground };
}

test('a hole is still read while the body is in the air', () => {
  // A body that hopped at the wall was airborne on most frames, and the escape
  // probe was skipped entirely unless it was on the floor — so it never probed,
  // never picked the spade up, and bounced for the rest of the match.
  const { game, bot } = harness();
  bot.grounded = false;
  game.updateBotEscape(bot, 0.2);
  assert.ok(bot.pitTimer > 0, 'the probe marks the hole from mid-air');
  assert.equal(bot.velocity, undefined, 'and nothing launches the body out of it');
  bot.grounded = true;
  let ticks = 0;
  while (!bot.isDigging && ticks < 20) {
    game.localTime += 0.2;
    game.updateBotEscape(bot, 0.2);
    ticks++;
  }
  assert.equal(bot.isDigging, true, 'on the floor the spade takes over');
});

test('the escape cuts the rim down until the body can walk out', () => {
  const { game, bot, swings, ground } = harness();
  assert.equal(game.updateBotEscape(bot, 0.2), false, 'the walker gets first refusal');
  let ticks = 0;
  while (swings.length === 0 && ticks < 12) {
    game.localTime += 0.2;
    game.updateBotEscape(bot, 0.2);
    ticks++;
  }
  assert.ok(swings.length >= 1, 'the spade comes out once the pit floor is crossed');
  assert.equal(bot.isDigging, true, 'and the body knows it is digging');

  for (let tick = 0; tick < 40; tick++) {
    game.localTime += 0.2;
    game.updateBotEscape(bot, 0.2);
  }
  const rimNow = Math.min(ground(2, 0), ground(-2, 0), ground(0, 2), ground(0, -2));
  assert.ok(rimNow - FLAT <= 1.2, `a rim is a step now (${(rimNow - FLAT).toFixed(1)} m)`);
  assert.equal(game.updateBotEscape(bot, 0.2), false, 'and the body is handed back to the squad AI');
  assert.equal(bot.isDigging, false, 'with the spade put away');
});

test('a body forced into a wide crater is out in a few seconds, never forty', () => {
  // A cannon crater's floor is about eleven metres across. Driven for a full
  // minute of match time, the escape has to finish in seconds: a cut that keeps
  // resetting the timer, a walk that never closes, or a probe that reads clear
  // through the wall all show up here as an episode that outlasts the ceiling.
  const { game, bot } = harness({ floorRadius: 5 });
  const step = 0.05;
  let engagedAt = 0;
  let clearedAt = 0;
  let worstEpisode = 0;
  let episode = 0;
  for (let tick = 0; tick < Math.round(60 / step); tick++) {
    game.localTime += step;
    game.updateBotEscape(bot, step);
    if (bot.pitTimer > 0) {
      episode = bot.pitTimer;
      if (!engagedAt) engagedAt = game.localTime;
    } else if (episode) {
      worstEpisode = Math.max(worstEpisode, episode);
      if (!clearedAt) clearedAt = game.localTime;
      episode = 0;
    }
  }
  if (episode) worstEpisode = Math.max(worstEpisode, episode);
  assert.ok(engagedAt, 'the probe reads the wide floor as a hole');
  const secondsOut = clearedAt ? clearedAt - engagedAt : Infinity;
  assert.ok(secondsOut <= 8, `the body is out in a few seconds (${secondsOut.toFixed(1)} s)`);
  assert.ok(worstEpisode < 40, `no episode runs away (worst ${worstEpisode.toFixed(1)} s)`);
});

test('a rim a spade may not take is climbed with a block instead', () => {
  const { game, bot, placed } = harness({ type: VOXEL_BUILT, rim: RIM });
  let ticks = 0;
  while (placed.length === 0 && ticks < 12) {
    game.localTime += 0.2;
    game.updateBotEscape(bot, 0.2);
    ticks++;
  }
  assert.equal(placed.length, 1, 'one block goes down');
  assert.equal(placed[0].y, Math.floor(FLAT) + 1, 'on the pit floor, one step up');
  assert.equal(bot.inventoryBlocks, 11, 'and it comes out of the body\'s stack');
});

test('an enemy in reach is the fight, not the wall', () => {
  const { game, bot, swings } = harness();
  game.bots.push({ name: 'enemy', team: 'red', isDead: false, position: new THREE.Vector3(6, FLAT, 0) });
  // The opening beat belongs to the fight, but only the opening beat: a body
  // held at the bottom of a crater by a nearby enemy used to never leave it.
  for (let tick = 0; tick < 5; tick++) {
    game.localTime += 0.2;
    assert.equal(game.updateBotEscape(bot, 0.2), false, 'the normal AI answers first');
  }
  assert.equal(swings.length, 0);

  for (let tick = 0; tick < 30; tick++) {
    game.localTime += 0.2;
    game.updateBotEscape(bot, 0.2);
  }
  assert.ok(swings.length >= 1,
    `the spade takes over while the enemy is still there (${bot.pitTimer.toFixed(1)}s in the pit)`);
  assert.ok(PIT_FIGHT_GRACE_SECONDS < 2, 'the grace is a beat, not a stand-off');
  assert.equal(pitEscapeReady(0, true), false, 'the first frame still belongs to the fight');
  assert.equal(pitEscapeReady(PIT_FIGHT_GRACE_SECONDS, true), true, 'the grace expires');
  assert.equal(pitEscapeReady(0, false), true, 'nobody near: escape at once');
});

test('the offline AI wires the tactics in: escape, flank, parapet, heading plan', () => {
  assert.match(SOURCE, /pitEscape, pitEscapeReady, pitRampCell/, 'the shared geometry is imported');
  assert.match(SOURCE, /if \(this\.updateBotEscape\(bot, dt\)\) continue;/, 'a trapped body gets the frame before the squad AI');
  assert.match(SOURCE, /flankSide: role === 'attacker' \|\| role === 'flanker' \? squadFlankSide\(Math\.floor\(i \/ 3\)\)/, 'every attacker takes its squad wing');
  assert.match(SOURCE, /planHomeLineRepair\(world, \{/, 'the home line is repaired by the shared field-works plan');
  assert.match(SOURCE, /const heading = chooseHeading\(/, 'a blocked step is steered by the heading planner');
  assert.match(SOURCE, /bridgeCell\(bot\.position, moveDir\.x, moveDir\.z\)/, 'a deep drop is bridged, not fallen into');
  assert.match(SOURCE, /bot\.slowStuck = pace < 1/, 'a body crawling with somewhere to be is sampled');
  assert.match(SOURCE, /if \(stepHeight > 1\.25 \|\| bot\.slowStuck\)/, 'and the heading planner steers it, not only a tall wall');
  assert.match(SOURCE, /stepWallCell\(bot\.position/, 'the spade is given the rough-ground column when no heading is walkable');
});

test('a body crawling over rough ground is freed by the spade', () => {
  // Open ground on three sides and a two-block rise toward the goal: not a
  // hole, so only the slow-progress flag can put the spade on the shelf. This
  // is the edge-hills case where the old escape cleared the body and did
  // nothing, leaving it inching along the ridge for the whole round.
  const { game, bot, swings } = harness();
  game.world.getGroundHeight = (x) => (Math.round(x) >= 1 ? FLAT + 2 : FLAT);
  bot.slowStuck = true;
  bot.targetPos = new THREE.Vector3(10, FLAT, 0);
  let ticks = 0;
  while (swings.length === 0 && ticks < 15) {
    game.localTime += 0.2;
    game.updateBotEscape(bot, 0.2);
    ticks++;
  }
  assert.ok(swings.length >= 1, 'the spade takes the column the walker cannot step');
  assert.equal(swings[0].x, 1, 'on the goal line, one cell ahead');
  assert.equal(bot.isDigging, true, 'and the body knows it is digging');
});

test('a pit ramp works on negative ground and refuses a lower cell', () => {
  const ground = (x, z) => (Math.abs(x) <= 1 && Math.abs(z) <= 1 ? -8.5 : -5.5);
  const escape = pitEscape(at(0, -8.5, 0), ground);
  assert.ok(escape, 'the negative crater is a hole');
  assert.deepEqual(
    pitRampCell(at(0, -8.5, 0), escape, ground),
    { x: 0, y: -8, z: 1 },
    'one block on the level floor beside the body',
  );

  const lower = (x, z) => (x === 0 && z === 0 ? 8.5 : 0.5);
  assert.equal(
    pitRampCell(at(0, 8.5, 0), { dirX: 1, dirZ: 0, rise: 3, distance: 1, wall: null }, lower),
    null,
    'a lower cell is a drop, not a place to build a ramp',
  );
});

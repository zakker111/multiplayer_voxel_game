// Offline (Custom Match / Dev Mode) bot field works.
//
// Custom Match runs the client's own bot AI (src/game/game.ts), not the server
// bot. These checks pin that the offline defenders and assault engineers use
// the shared field-works planners (home line, bunker, foxhole), that work owns
// the body until the plan ends, and that a defender returns to its post instead
// of switching to a flag rush.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as THREE from 'three';
const require = createRequire(import.meta.url);

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

/** The body of one private method, up to the next method at the same indent. */
function methodBody(source, signature) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `${signature} must exist`);
  const rest = source.slice(start + signature.length);
  const next = rest.search(/\n  (?:private|public|protected) /);
  return next < 0 ? rest : rest.slice(0, next);
}
const works = require('../dist/tests/botWorks.cjs');
const { VOXEL_BUILT, BLUE_FLAG_POS } = require('../dist/tests/sharedTypes.cjs');
const { Game } = require('../dist/tests/gameRound.cjs');
const { VoxelWorld } = require('../dist/tests/world.cjs');

const key = (x, y, z) => `${x},${y},${z}`;

/** Flat test terrain: top solid block on y = 8, first air cell on y = 9
 *  (the planners' convention, same as ServerWorld.getGroundHeight). */
function flatWorld() {
  const built = new Set();
  const dug = new Set();
  const solid = (x, y, z) => {
    if (built.has(key(x, y, z))) return true;
    return y <= 8 && !dug.has(key(x, y, z));
  };
  return {
    built,
    dug,
    groundAt: () => 9,
    isSolid: solid,
    isBuilt: (x, y, z) => built.has(key(x, y, z)),
    canBuild: (x, y, z) => !solid(x, y, z) && solid(x, y - 1, z),
    groundBelowAt: () => 9,
    place(x, y, z) { built.add(key(x, y, z)); },
  };
}

test('the offline Custom Match AI runs field works before the combat cycle', () => {
  const src = read('src/game/game.ts');
  assert.match(src, /if \(bot\.work && !runOwnsBody && this\.updateBotWork\(bot, enemyTarget, distToEnemy, dt\)\) \{/,
    'an active work plan owns the bot decision, except on the flag run inside the stand range');
  assert.match(src, /const BOT_FLAG_RUN_OWNS_BODY_METRES = 120;/,
    'a runner inside 120 m of the stand keeps the flag run');
  assert.match(src, /if \(bot\.work \|\| bot\.isBuilding \|\| bot\.isDigging \|\| bot\.carryingFlag\) return false;\n    if \(this\.botFlagRunOwnsBody\(bot\)\) return false;/,
    'a runner inside the stand range does not start field work');
  assert.match(src, /bot\.role === 'defender' \? Math\.min\(maxEngageDist, 32\) : maxEngageDist/,
    'a home defender only breaks off to fight at the wire');
  assert.match(src, /const foxholeQuiet = bot\.role === 'attacker' && bot\.job === 'foxhole'[\s\S]{0,160}distToEnemy >= BOT_WORK_PAUSE_RANGE;/,
    'an assault engineer digs its firebase while the enemy is out of spade range');
  assert.match(src, /if \(needsCover && bot\.role !== 'defender'/, 'defenders never drop panic cover');
  assert.match(src, /if \(bot\.role === 'defender' \|\| bot\.work \|\| bot\.job === 'foxhole'\) continue;/,
    'defenders and working bots keep their job instead of running shell packs');
  assert.doesNotMatch(src, /COUNTER-ATTACK/, 'defenders have no counter-attack roll');
  assert.match(src, /if \(bot\.work\) speed = 2\.8;/, 'a working builder walks at work pace');
  assert.match(src, /planHomeLineRepair\(world, \{/, 'the home line is repaired by the shared planner');
  assert.match(src, /planFireTrench\(world, \{[\s\S]{0,160}half: HOME_LINE_HALF,/, 'a fresh home-line lane is a full 9-wide trench');
  assert.match(src, /planWorkStructure\(world, kind, \{/, 'the base bunker uses the shared structure planner');
  assert.match(src, /const kinds: StructureKind\[\] = \['bunker-ports', 'bunker'\];/, 'a firing-port bunker, or the smaller bunker when blocks are short');
});

test('a fresh blue home-line lane is a 9-wide trench with one centre firing bay', () => {
  const world = flatWorld();
  const homeX = 0;
  const homeZ = -210;
  const { lineZ, wallZ, towardEnemy } = works.homeLineRows('blue', homeZ);
  assert.equal(lineZ, -184);
  assert.equal(wallZ, -182);
  assert.equal(towardEnemy, 1);
  assert.deepEqual(works.homeLineLaneCentres(homeX), [-18, -9, 0, 9, 18]);

  // Nothing is built yet: there is no repair plan on empty ground.
  assert.equal(works.planHomeLineRepair(world, { team: 'blue', homeX, lineZ, laneX: 0, budget: 100 }), null);

  const cells = works.planFireTrench(world, {
    team: 'blue', center: { x: 0, z: lineZ }, towardEnemy, budget: 100, half: works.HOME_LINE_HALF,
  });
  assert.equal(cells.length, 20, 'nine base blocks, eight cover tops, two shoulders and one fire step');
  const steps = cells.filter((c) => c.step);
  assert.deepEqual(steps, [{ x: 0, y: 9, z: lineZ, step: true }], 'blue keeps its single centre slit and fire step');
  assert.ok(cells.every((c) => c.z === wallZ || c.z === lineZ), 'wall row and trench row only');

  const dig = works.planFoxhole(world, { team: 'blue', center: { x: 0, z: lineZ }, towardEnemy, cells });
  // Eight trench columns, each cut down to a common floor two courses under
  // the natural surface. The bay column keeps its floor as the fire step.
  const perColumn = new Map();
  for (const c of dig) {
    assert.equal(c.z, lineZ, 'the trench runs on the bot row');
    perColumn.set(c.x, [...(perColumn.get(c.x) ?? []), c.y]);
  }
  assert.equal(perColumn.size, 8, 'eight trench columns behind the cover');
  assert.ok(!perColumn.has(0), 'the bay column keeps its floor for the step');
  for (const [x, ys] of perColumn) {
    // The two columns beside the bay are the stair up to the fire step; every
    // other column is cut to the full trench depth. The floor is measured from
    // the natural surface, which moves with x.
    const depth = Math.abs(x) === 1 ? works.TRENCH_STAIR_DEPTH : works.TRENCH_DEPTH;
    assert.equal(Math.min(...ys), works.naturalGroundHeight(x, lineZ) - depth,
      `column x=${x} is cut ${depth} course(s) down`);
  }
});

test('a fresh red home-line lane has three firing bays', () => {
  const world = flatWorld();
  const { lineZ, towardEnemy } = works.homeLineRows('red', 210);
  assert.equal(lineZ, 184);
  const cells = works.planFireTrench(world, {
    team: 'red', center: { x: 0, z: lineZ }, towardEnemy, budget: 100, half: works.HOME_LINE_HALF,
  });
  const steps = cells.filter((c) => c.step).map((c) => c.x).sort((a, b) => a - b);
  assert.deepEqual(steps, [-2, 0, 2], 'red cuts three slits per lane');
  const dig = works.planFoxhole(world, { team: 'red', center: { x: 0, z: lineZ }, towardEnemy, cells });
  // Six wall columns get cut, and each reaches the trench floor two courses
  // down; the three bay columns keep their floor as fire steps.
  const deepest = new Map();
  for (const c of dig) deepest.set(c.x, Math.min(deepest.get(c.x) ?? Infinity, c.y));
  assert.equal(deepest.size, 6, 'six trench columns behind the cover');
  // Red has three bays, so most of its six columns are the stairs beside them.
  const stairs = [...deepest.keys()].filter((x) => [-3, -1, 1, 3].includes(x));
  assert.ok(stairs.length >= 2, 'each bay has a stair onto its fire step');
  for (const x of stairs) {
    assert.equal(deepest.get(x), works.naturalGroundHeight(x, lineZ) - works.TRENCH_STAIR_DEPTH,
      `stair at x=${x} is one course down`);
  }
  assert.ok(![-2, 0, 2].some((bx) => deepest.has(bx)), 'the three bay columns keep their floor');
});

test('after a lane stands the shared planner repairs a missing block', () => {
  const world = flatWorld();
  const { lineZ, wallZ, towardEnemy } = works.homeLineRows('blue', -210);
  const cells = works.planFireTrench(world, {
    team: 'blue', center: { x: 0, z: lineZ }, towardEnemy, budget: 100, half: works.HOME_LINE_HALF,
  });
  const dig = works.planFoxhole(world, { team: 'blue', center: { x: 0, z: lineZ }, towardEnemy, cells });
  for (const c of cells) world.place(c.x, c.y, c.z);
  for (const c of dig) world.dug.add(key(c.x, c.y, c.z));

  // One cover block is knocked out.
  world.built.delete(key(3, 10, wallZ));
  const repair = works.planHomeLineRepair(world, { team: 'blue', homeX: 0, lineZ, laneX: 0, budget: 100 });
  assert.ok(repair, 'a lane with a hole gets a repair plan');
  assert.deepEqual(repair.build, [{ x: 3, y: 10, z: wallZ }], 'the exact missing block comes back');

  world.place(3, 10, wallZ);
  const next = works.planHomeLineRepair(world, { team: 'blue', homeX: 0, lineZ, laneX: 0, budget: 100 });
  assert.ok(next && next.build.length > 0, 'once one lane stands the planner extends the line');
  assert.ok(next.build.every((c) => Math.abs(c.x) > 4), 'and leaves the complete lane alone');
});

test('the base firing-port bunker has walls, two firing slits and a roof', () => {
  const world = flatWorld();
  const center = { x: 7, z: -198 };
  const towardEnemy = 1;
  const cells = works.planWorkStructure(world, 'bunker-ports', {
    team: 'blue', center, towardEnemy, budget: 100,
  });
  const wallZ = center.z + 2;
  const slits = (x) => cells.some((c) => c.x === x && c.y === 10 && c.z === wallZ);
  assert.equal(slits(center.x - 1), false, 'left firing slit is open at head height');
  assert.equal(slits(center.x + 1), false, 'right firing slit is open at head height');
  assert.equal(slits(center.x), true, 'the centre column is solid');
  const roof = cells.filter((c) => c.roof);
  assert.equal(roof.length, 5, 'a roof strip over the front wall');
  assert.ok(roof.every((c) => c.y === 12 && c.z === wallZ), 'roof sits on the wall top');
  assert.ok(cells.every((c) => !(c.x === center.x && c.z === center.z)), 'the interior stays open for the garrison');
  assert.equal(works.workIsViable(world, 'bunker-ports', cells), true, 'flat ground takes the bunker');
  const small = works.planWorkStructure(world, 'bunker', { team: 'blue', center, towardEnemy, budget: 100 });
  assert.ok(small.length < cells.length && small.some((c) => c.roof), 'the fallback bunker is smaller and roofed');
});

test('a working defender paces one block per beat and ends at its post', () => {
  const world = new VoxelWorld();
  const game = Object.create(Game.prototype);
  const counters = { places: 0, digs: 0, tags: 0 };
  Object.assign(game, {
    world,
    localTime: 0,
    debrisMode: 'auto',
    player: { isDead: true, position: new THREE.Vector3(0, 100, 0), currentHeight: 1.8 },
    bots: [],
    sounds: { spadeHit() { counters.digs++; }, buildPlace() { counters.places++; } },
    resolveBotVoxelPenetration() {},
    updateBotNameTag() { counters.tags++; },
  });
  const cell = { x: 0, y: Math.floor(world.getGroundHeight(0, -5)) + 1, z: -5 };
  const feet = world.getGroundHeight(0, -8);
  const bot = {
    name: 'tester', team: 'blue', role: 'defender', job: 'line', lineLane: 0,
    position: new THREE.Vector3(0, feet, cell.z - 3.2),
    targetPos: new THREE.Vector3(),
    inventoryBlocks: 10, tacticalState: 'building', workSearchAt: 0,
    fortifyStage: 0, postHoldUntil: 0, carryingFlag: false,
    isCrouching: false, crouchTimer: 0, bodyParts: null,
    work: { kind: 'trench', build: [{ ...cell }], dig: [], pace: 0, center: { x: 0, z: -5 }, onLine: true, failures: 0 },
  };

  for (let i = 0; i < 5; i++) {
    game.localTime += 0.1;
    assert.equal(game.updateBotWork(bot, null, Infinity, 0.1), true);
  }
  assert.equal(world.getVoxel(cell.x, cell.y, cell.z), null, 'no block before the build beat');
  game.localTime += 0.1;
  game.updateBotWork(bot, null, Infinity, 0.1);
  assert.equal(world.getVoxel(cell.x, cell.y, cell.z)?.type, VOXEL_BUILT, 'one block on the beat from the rear bank');
  assert.equal(bot.inventoryBlocks, 9, 'the block comes out of the stack');
  assert.equal(counters.places, 1);

  game.updateBotWork(bot, null, Infinity, 0.1);
  assert.equal(bot.work, null, 'the finished plan releases the body');
  assert.notEqual(bot.tacticalState, 'capturing', 'a defender does not switch to a flag rush');
  assert.equal(bot.tacticalState, 'defending');
  assert.equal(bot.targetPos.z, works.homeLineRows('blue', BLUE_FLAG_POS.z).lineZ,
    'and takes the home-line post');
});

test('a builder never places a block inside its own body', () => {
  const world = new VoxelWorld();
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    world, localTime: 0, debrisMode: 'auto',
    player: { isDead: true, position: new THREE.Vector3(0, 100, 0), currentHeight: 1.8 },
    bots: [],
    sounds: { spadeHit() {}, buildPlace() {} },
    resolveBotVoxelPenetration() {},
    updateBotNameTag() {},
  });
  const z = -2;
  const firstAir = Math.floor(world.getGroundHeight(0, z)) + 1;
  const feet = world.getGroundHeight(0, z);
  const bot = {
    name: 'tester', team: 'blue', role: 'defender', job: 'line', lineLane: 0,
    position: new THREE.Vector3(0, feet, z),
    targetPos: new THREE.Vector3(),
    inventoryBlocks: 10, tacticalState: 'building', workSearchAt: 0,
    fortifyStage: 0, postHoldUntil: 0, carryingFlag: false,
    isCrouching: false, crouchTimer: 0, bodyParts: null,
    work: { kind: 'trench', build: [{ x: 0, y: firstAir, z }], dig: [], pace: 0, center: { x: 0, z }, onLine: true, failures: 0 },
  };
  for (let i = 0; i < 12; i++) {
    game.localTime += 0.1;
    game.updateBotWork(bot, null, Infinity, 0.1);
  }
  assert.equal(world.getVoxel(0, firstAir, z), null, 'the cell in the body column stays empty');
  assert.equal(bot.work.build.length, 1, 'and the cell stays queued');
  assert.equal(bot.inventoryBlocks, 10);
});

test('both hosts run the same idle watchdog rule', () => {
  const game = read('src/game/game.ts');
  const server = read('src/server/serverBot.ts');
  const brain = read('src/shared/botBrain.ts');
  assert.match(brain, /export const BOT_IDLE_WATCHDOG_SECONDS = 10;/);
  assert.match(server, /this\.wakeIdleBot\(t\);/, 'the server loop runs the idle watchdog');
  assert.match(game, /this\.wakeIdleBot\(bot\);/, 'the offline loop runs the idle watchdog');
  // Neither host keeps a private copy of the window.
  assert.doesNotMatch(game, /const BOT_IDLE_WATCHDOG_SECONDS/, 'the offline host imports the shared window');
  assert.doesNotMatch(server, /const BOT_IDLE_WATCHDOG_SECONDS/, 'the server imports the shared window');
  assert.match(game, /^\s*BOT_IDLE_WATCHDOG_SECONDS,$/m, 'the offline host imports the shared window');
  assert.match(server, /^\s*BOT_IDLE_WATCHDOG_SECONDS,$/m, 'the server imports the shared window');
});

test('an idle offline bot drops a stale build errand and walks again', () => {
  const game = Object.create(Game.prototype);
  let tags = 0;
  Object.assign(game, {
    localTime: 0,
    redFlag: { currentPos: new THREE.Vector3(0, 9, 200) },
    blueFlag: { currentPos: new THREE.Vector3(0, 9, -200) },
    updateBotNameTag() { tags++; },
    botRunTarget(_bot, pos) { return { x: pos.x + 4, z: pos.z }; },
    localBotDefendPost() { return { x: 3, z: -184 }; },
  });
  const makeBot = (over = {}) => ({
    team: 'blue', role: 'attacker', job: 'none', laneOffset: 0,
    targetPos: new THREE.Vector3(0, 0, 0),
    tacticalState: 'building', tacticalStateTimer: 0, behaviorState: 'rushFlag',
    carryingFlag: false, nestId: null,
    work: null, isBuilding: true, buildTimer: 0.4, tacticalBlocksQueued: [{ x: 0, y: 9, z: 0 }],
    isDigging: false, digTarget: null, postHoldUntil: 0,
    lastUsefulAt: 0, bodyParts: null,
    ...over,
  });

  // A live cover build is work: the watchdog leaves it alone past the window.
  const building = makeBot();
  game.localTime = 30;
  game.wakeIdleBot(building);
  assert.equal(building.isBuilding, true, 'a live build is not idle');
  assert.equal(building.lastUsefulAt, 30, 'and it refreshes the clock');

  // A finished build with no plan is idle after the window: tools away, walk.
  const stale = makeBot({ isBuilding: false, tacticalBlocksQueued: [] });
  game.localTime = 30;
  game.wakeIdleBot(stale);
  assert.ok(stale.tacticalState === 'capturing' || stale.tacticalState === 'flanking', 'a runner goes back at the enemy stand');
  assert.deepEqual([stale.targetPos.x, stale.targetPos.z], [4, 200], 'with a fresh walking target');
  assert.equal(stale.lastUsefulAt, 30, 'the errand restarts the clock');
  assert.ok(tags > 0, 'and the label says so');

  // Inside the window nothing changes.
  const early = makeBot({ lastUsefulAt: 25 });
  game.localTime = 30;
  game.wakeIdleBot(early);
  assert.equal(early.tacticalState, 'building');

  // A defender holding its post is not idle.
  const holding = makeBot({ role: 'defender', tacticalState: 'defending', isBuilding: false });
  game.localTime = 50;
  holding.lastUsefulAt = 0;
  game.wakeIdleBot(holding);
  assert.equal(holding.tacticalState, 'defending');

  // A stale defender outside its post state pushes to the flag.
  const lost = makeBot({ role: 'defender', tacticalState: 'shooting', isBuilding: false });
  game.localTime = 50;
  lost.lastUsefulAt = 0;
  game.wakeIdleBot(lost);
  assert.ok(lost.tacticalState === 'capturing' || lost.tacticalState === 'flanking');
  assert.deepEqual([lost.targetPos.x, lost.targetPos.z], [4, 200]);
});

test('offline bots draw spare workshop blocks into their building stack', () => {
  const game = Object.create(Game.prototype);
  game.workshops = {
    blue: { stock: 200, capacity: 200 },
    red: { stock: 110, capacity: 200 },
  };
  game.logisticsWatermark = () => 110;
  const bot = { team: 'blue', inventoryBlocks: 4, blockBudget: 20 };
  game.botDrawsWorkshopBlocks(bot);
  assert.equal(bot.inventoryBlocks, 20, 'the low stack is refilled to its budget');
  assert.equal(game.workshops.blue.stock, 184, 'the workshop paid for the draw');

  bot.inventoryBlocks = 4;
  bot.team = 'red';
  game.botDrawsWorkshopBlocks(bot);
  assert.equal(bot.inventoryBlocks, 4, 'stock at the watermark stays for shop purchases');
  assert.equal(game.workshops.red.stock, 110);

  bot.team = 'blue';
  bot.inventoryBlocks = 15;
  game.botDrawsWorkshopBlocks(bot);
  assert.equal(bot.inventoryBlocks, 15, 'a stack above half its budget does not draw');
  assert.equal(game.workshops.blue.stock, 184);
});

test('offline bots may arm base and home-line posts, not only the enemy half', () => {
  const game = read('src/game/game.ts');
  const nest = methodBody(game, 'private updateBotNest(');
  assert.match(nest, /if \(this\.localInSpawnBuildZone\(bot\.team, bot\.position\.z\)\) return false;/,
    'only the rear spawn area is excluded');
  assert.doesNotMatch(nest, /enemy side of the midpoint/,
    'a defender with workshop stock can build at its own post');
  assert.match(game, /this\.botDrawsWorkshopBlocks\(bot\);\n\n\s*\/\/ A bot on a jeep errand/,
    'the draw runs before the per-bot jobs');
});

// Defensive structure pool + stuck-recovery tests
// (run: node --test tests/*.test.mjs)
//
// Bots used to build exactly one blueprint (a straight wall) and had no way to
// notice they were grinding against an obstruction. These tests pin the pool
// shapes, budget filtering, random selection and the bounded recovery actions.
import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { ServerBot } = require('../dist/tests/serverBot.cjs');
const types = require('../dist/tests/sharedTypes.cjs');
const SOURCE = readFileSync(new URL('../src/server/serverBot.ts', import.meta.url), 'utf8');

const GROUND = 8; // flat mock terrain

/** Context with a mocked, perfectly flat and empty world. */
function mockCtx({ world = {}, ...overrides } = {}) {
  return {
    world: {
      canBuild: () => true,
      getGroundHeight: () => GROUND,
      getGroundHeightBelow: () => GROUND,
      isSolid: () => false,
      ...world,
    },
    serverTime: 0,
    targets: [],
    friendlyDroppedFlagPos: null,
    canSee: () => false,
    fireWeapon: () => {},
    buildBlock: () => {},
    ...overrides,
  };
}

function botAt(x = 0, z = 0) {
  return new ServerBot('structure-test', { x, y: GROUND, z }, 'blue', 'Builder');
}

test('the pool offers exactly the four documented structures', () => {
  const bot = botAt();
  const ctx = mockCtx();
  const kinds = ['trench', 'l-trench', 'bunker', 'bunker-ports'];
  for (const kind of kinds) {
    const cells = bot.planStructure(ctx, kind, { x: 0, z: 0 }, 1);
    assert.ok(cells.length >= 10, `${kind} should be a real structure, got ${cells.length} cells`);
  }
});

test('straight trench is a wall with firing bays between bot and enemy', () => {
  const bot = botAt();
  const ctx = mockCtx();
  const cells = bot.planStructure(ctx, 'trench', { x: 0, z: 0 }, 1);

  const wall = cells.filter((c) => !c.roof && c.z === 2);
  const zs = new Set(wall.map((c) => c.z));
  assert.strictEqual(zs.size, 1, 'wall occupies one Z row');
  assert.strictEqual([...zs][0], 2, 'wall sits toward the enemy (+Z for blue)');
  // Base course across the lane, 2-high cover elsewhere, end shoulders.
  assert.ok(wall.every((c) => c.y >= GROUND && c.y <= GROUND + 2), 'wall stays within 2-3 courses');
  assert.ok(wall.some((c) => c.y === GROUND + 1), 'cover columns are at least 2 high');
  assert.ok(wall.length >= 9, 'adaptive width builds a usable firing line');
  // Blue keeps one centre firing bay: base course low, fire step behind it.
  assert.ok(!wall.some((c) => c.x === 0 && c.y === GROUND + 1), 'centre bay stays one course low');
  const steps = cells.filter((c) => c.step);
  assert.strictEqual(steps.length, 1, 'one fire step per blue lane');
  assert.strictEqual(steps[0].x, 0, 'the step sits behind the centre bay');
  assert.strictEqual(steps[0].z, 0, 'the step sits on the trench row');
  assert.strictEqual(steps[0].y, GROUND, 'the step sits on the ground cell at the trench floor');
});

test('firing bays give each team a different trench style', () => {
  const ctx = mockCtx();
  const blue = new ServerBot('bay-blue', { x: 0, y: GROUND, z: 0 }, 'blue', 'Blue');
  const red = new ServerBot('bay-red', { x: 0, y: GROUND, z: 0 }, 'red', 'Red');
  const notch = (bot) => {
    const cells = bot.planStructure(ctx, 'trench', { x: 0, z: 0 }, 1);
    const wall = cells.filter((c) => !c.roof && c.z === 2);
    const low = [];
    for (let x = -4; x <= 4; x++) {
      if (!wall.some((c) => c.x === x && c.y === GROUND + 1)) low.push(x);
    }
    return { low, steps: cells.filter((c) => c.step).map((c) => c.x).sort((a, b) => a - b) };
  };
  const b = notch(blue);
  const r = notch(red);
  assert.deepStrictEqual(b.low, [0], 'blue cuts one centre firing slit per lane');
  assert.deepStrictEqual(b.steps, [0], 'blue places one fire step');
  assert.deepStrictEqual(r.low, [-2, 0, 2], 'red cuts a three-slit firing bay');
  assert.deepStrictEqual(r.steps, [-2, 0, 2], 'red places a step behind each slit');
  assert.notDeepStrictEqual(b.low, r.low, 'the two teams do not build the same parapet');
});

test('L-trench adds a perpendicular return arm', () => {
  const bot = botAt();
  const ctx = mockCtx();
  const cells = bot.planStructure(ctx, 'l-trench', { x: 0, z: 0 }, 1);
  const zs = new Set(cells.map((c) => c.z));
  assert.ok(zs.has(2), 'front wall toward the enemy');
  assert.ok(zs.has(1) || zs.has(0) || zs.has(-1), 'arm returns toward friendly ground');
  assert.ok(zs.size >= 3, 'L shape spans several Z rows');
});

test('basic bunker has walls and a roofed front row', () => {
  const bot = botAt();
  const ctx = mockCtx();
  const cells = bot.planStructure(ctx, 'bunker', { x: 0, z: 0 }, 1);
  const roof = cells.filter((c) => c.roof);
  assert.ok(roof.length >= 3, 'front row is roofed');
  assert.ok(cells.some((c) => c.y === GROUND + 1), 'walls are 2 high');
  assert.ok(roof.every((c) => c.y === GROUND + 2), 'roof sits on top of the 2-high wall');
});

test('firing-port bunker is taller and leaves two head-height slits', () => {
  const bot = botAt();
  const ctx = mockCtx();
  const cells = bot.planStructure(ctx, 'bunker-ports', { x: 0, z: 0 }, 1);
  const front = cells.filter((c) => c.z === 2 && !c.roof);

  assert.ok(front.some((c) => c.y === GROUND + 2), 'front wall is 3 high');
  // Slits at dx -1 and +1 on the middle course: those cells must be absent.
  const portCells = front.filter((c) => c.y === GROUND + 1);
  const xs = portCells.map((c) => c.x).sort((a, b) => a - b);
  assert.ok(!xs.includes(-1) && !xs.includes(1), 'both firing ports stay open');
  assert.ok(xs.length >= 3, 'the rest of the middle course is solid');
});

test('the pool respects the remaining block budget', () => {
  const bot = botAt();
  const ctx = mockCtx();
  bot.botBlocks = 2; // less than the cheapest structure
  const pick = bot.chooseStructure(ctx, { x: 0, z: 0 }, 1);
  assert.strictEqual(pick, null, 'nothing may be started without enough blocks');
});

test('selection is random across the valid pool', () => {
  const bot = botAt();
  const ctx = mockCtx();
  const seen = new Set();
  for (let i = 0; i < 40; i++) {
    const pick = bot.chooseStructure(ctx, { x: 0, z: 0 }, 1);
    if (pick) seen.add(pick.kind);
  }
  assert.ok(seen.size >= 3, `expected several structure kinds, saw ${[...seen].join(', ')}`);
});

test('a stuck bot clears the block directly ahead', () => {
  const bot = botAt(0, 0);
  let dug = null;
  const ctx = mockCtx({
    world: { canBuild: () => true, getGroundHeight: () => GROUND, isSolid: () => true },
    digBlock: (_bot, pos) => { dug = pos; },
  });
  bot.forwardDir = () => ({ x: 0, y: 0, z: -1 });
  bot.recoverFromStuck(ctx, 100);
  assert.ok(dug, 'recovery should mine the obstruction');
  assert.strictEqual(dug.z, -1, 'the block ahead is the target');
});

test('stuck recovery mines the block above the head (two-deep trench)', () => {
  const bot = botAt(0, 0);
  let dug = null;
  const headroom = GROUND + 2;
  const ctx = mockCtx({
    // Only the cell above the bot's head is solid: the bottom of the wall was
    // already cleared in an earlier attempt, but the top course still blocks
    // the two-cell movement clearance in every direction.
    world: { canBuild: () => true, getGroundHeight: () => GROUND, isSolid: (_x, y) => y === headroom },
    digBlock: (_bot, pos) => { dug = pos; },
  });
  bot.forwardDir = () => ({ x: 0, y: 0, z: -1 });
  bot.recoverFromStuck(ctx, 100);
  assert.ok(dug, 'recovery should mine the headroom block instead of re-routing forever');
  assert.strictEqual(dug.y, headroom, 'the block above the head is the target');
  assert.strictEqual(dug.z, -1, 'and it is the one directly ahead');
});

test('an enclosed bot recovers even while holding a stationary state', () => {
  const bot = botAt(5, 5);
  const ctx = mockCtx({
    // A roof directly above the head blocks every movement probe.
    world: { canBuild: () => true, getGroundHeight: () => GROUND, isSolid: (_x, y) => y === GROUND + 2 },
  });
  bot.botState = 'CAMP';
  ctx.serverTime = 1;
  bot.checkProgress(ctx);
  ctx.serverTime = 2;
  bot.checkProgress(ctx);
  ctx.serverTime = 3;
  bot.checkProgress(ctx);
  assert.strictEqual(bot.recoveryAttempts, 1, 'an enclosed CAMP bot must still try to get out');
});

test('a normal firing post is not mistaken for an enclosure', () => {
  // Stand one cell behind its own 3-high front wall: the most walled-in a
  // normal post gets. The rear stays open, so this is cover, not a cage.
  const bot = botAt(0, 1);
  const walls = new Set(
    bot.planStructure(mockCtx(), 'bunker-ports', { x: 0, z: 0 }, 1)
      .map((c) => `${c.x},${c.y},${c.z}`),
  );
  const ctx = mockCtx({
    world: { isSolid: (x, y, z) => walls.has(`${x},${y},${z}`) },
  });
  bot.botState = 'CAMP';
  ctx.serverTime = 1;
  bot.checkProgress(ctx);
  ctx.serverTime = 2;
  bot.checkProgress(ctx);
  ctx.serverTime = 3;
  bot.checkProgress(ctx);
  assert.strictEqual(bot.recoveryAttempts, 0, 'a bot behind its own wall is allowed to hold still');
});

test('recovery is bounded and re-plans after repeated failures', () => {
  const bot = botAt(0, 0);
  const ctx = mockCtx(); // no digging available, nothing solid
  bot.trenchPlan = [{ x: 0, y: GROUND, z: 2 }];
  bot.buildPlan = [{ x: 0, y: GROUND, z: 2 }];
  bot.defendPost = { x: 0, y: GROUND, z: 0 };
  bot.forwardDir = () => ({ x: 0, y: 0, z: -1 });

  let t = 100;
  for (let i = 1; i <= 4; i++) {
    bot.recoverFromStuck(ctx, t);
    t += 3; // respect the rate limit
  }

  assert.strictEqual(bot.recoveryAttempts, 0, 'attempts reset once the cap is hit');
  assert.strictEqual(bot.trenchPlan, null, 'stale dig plans are cleared');
  assert.strictEqual(bot.buildPlan, null, 'stale build plans are cleared');
  assert.strictEqual(bot.defendPost, null, 'a stale defend post is dropped');
  assert.strictEqual(bot.stateName, 'ADVANCE', 'bot re-plans instead of retrying forever');
});

test('standing still for two samples triggers recovery', () => {
  const bot = botAt(10, 10);
  const ctx = mockCtx();
  bot.botState = 'ADVANCE';
  bot.position = { x: 10, y: GROUND, z: 10 };
  ctx.serverTime = 1;
  bot.checkProgress(ctx); // baseline sample (moved into position)
  ctx.serverTime = 2;
  bot.checkProgress(ctx); // strike 1
  ctx.serverTime = 3;
  bot.checkProgress(ctx); // strike 2 -> recover

  assert.strictEqual(bot.recoveryAttempts, 1, 'two dead samples should recover once');
  assert.ok(bot.waypoint, 'recovery sets a fresh waypoint');
});

test('a bot crawling over rough ground turns onto the flattest heading', () => {
  // A two-block shelf toward the goal with open ground on the other headings:
  // not a hole, so only the slow-progress sample can catch it. Sliding along
  // the shelf still counted as progress (>0.6 m) and woke nothing, which is
  // how a body could crawl along the edge hills for the whole round.
  const bot = botAt(0, 0);
  bot.botState = 'ADVANCE';
  const ground = (x) => (Math.round(x) >= 1 ? GROUND + 2 : GROUND);
  const ctx = mockCtx({
    world: {
      getGroundHeight: ground,
      getGroundHeightBelow: ground,
      isSolid: (x, y) => Math.round(x) >= 1 && y >= GROUND && y <= GROUND + 1,
    },
  });
  bot.waypoint = { x: 10, y: GROUND, z: 0 };
  bot.velocity = { x: 6, y: 0, z: 0 }; // walking at full stride, covering nothing
  ctx.serverTime = 1;
  bot.checkProgress(ctx);
  ctx.serverTime = 2;
  bot.checkProgress(ctx);

  assert.ok(bot.recoveryAttempts >= 1, 'the crawl woke the recovery');
  assert.ok(bot.waypoint, 'a fresh leg is cut');
  assert.ok(Math.abs(bot.waypoint.z) > Math.abs(bot.waypoint.x),
    'the planner turned off the shelf onto the open heading');
});

test('the server crawl path is wired to the shared planner and spade', () => {
  assert.match(SOURCE, /const crawling = this\.botState !== 'ENGAGE' && wanted > 1 && moved < CRAWL_STEP_METRES;/, 'slow ground is a crawl, not progress; a strafing duelist is not');
  assert.match(
    SOURCE,
    /if \(!rough && this\.planRoughGround\(ctx, t\)\)/,
    'a body that stopped dead also asks the planner, after the dig probes',
  );
  assert.match(
    SOURCE,
    /const BASE_SUPPLY_PATIENCE_SECONDS = 20;/,
    'a base engineer stops waiting for a supply trip that never comes',
  );
  assert.match(
    SOURCE,
    /private enemyFlagAway\(ctx: BotContext\): boolean \{[\s\S]*?cand\.team === this\.team && cand\.carryingFlag/,
    'the away flag is the enemy flag our team carries, not our own flag in enemy hands',
  );
  assert.match(
    SOURCE,
    /this\.siteHoldSince = 0;\s*\n\s*this\.siteHoldStamp = '';/,
    'leaving the site resets the hold stamp so the clock restarts on return',
  );
  assert.match(SOURCE, /stepWallCell\(from, goal\.x - this\.position\.x/, 'and hands the spade the column that stops it');
});

test('digging and holding states are not treated as stuck', () => {
  const bot = botAt(5, 5);
  const ctx = mockCtx();
  bot.position = { x: 5, y: GROUND, z: 5 };
  bot.botState = 'TRENCH';
  ctx.serverTime = 1;
  bot.checkProgress(ctx);
  ctx.serverTime = 2;
  bot.checkProgress(ctx);
  ctx.serverTime = 3;
  bot.checkProgress(ctx);
  assert.strictEqual(bot.recoveryAttempts, 0, 'a digging bot is allowed to stand still');
});

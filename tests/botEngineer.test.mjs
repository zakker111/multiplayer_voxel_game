// Engineer / firebase regression tests.
//
// The bot roster now guarantees two dedicated engineers per team. They build
// the team's firebase (support gets a main structure plus an annex, assault
// gets a forward one) while the rest of the squad fights. These tests pin the
// assignment, both construction paths, rally staging, and the telemetry that
// the headless measurement script reads.
import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { ServerWorld } = require('../dist/tests/serverWorld.cjs');
const { ServerBot } = require('../dist/tests/serverBot.cjs');
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const types = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
types.applyWorldSize(types.DEFAULT_WORLD_SIZE);

const GROUND = types.GROUND_LEVEL;

function totalStarts(bot) {
  return Object.values(bot.structuresStarted).reduce((sum, count) => sum + count, 0);
}

/** Minimal flat-world context for the plan/telemetry paths. */
function mockCtx() {
  return {
    world: {
      canBuild: () => true,
      getGroundHeight: () => GROUND,
      getGroundHeightBelow: () => GROUND,
      isSolid: () => false,
    },
    serverTime: 0,
    targets: [],
    friendlyDroppedFlagPos: null,
    canSee: () => false,
    fireWeapon: () => {},
    buildBlock: () => {},
  };
}

/** Real-world context for construction and movement tests. */
function ctxFor(world) {
  return {
    world,
    serverTime: 0,
    targets: [],
    friendlyDroppedFlagPos: null,
    canSee: () => false,
    fireWeapon: () => {},
    buildBlock: (bot, pos) => {
      if (world.canBuild(pos.x, pos.y, pos.z)) {
        world.setVoxel(pos.x, pos.y, pos.z, 4, 3);
      }
    },
  };
}

function botAt(x, z, engineer = false) {
  return new ServerBot('engineer-test', { x, y: GROUND, z }, 'blue', 'Builder', engineer);
}

test('the server assigns exactly two engineers to each team', () => {
  const game = new ServerGame();

  for (const team of ['blue', 'red']) {
    const bots = [...game.players.values()].filter(
      (p) => p.isBotFlag && p.team === team,
    );
    assert.ok(bots.length >= 2, `${team} should have a bot roster`);
    assert.strictEqual(
      bots.filter((p) => p.isEngineer).length,
      2,
      `${team} should have exactly two engineers`,
    );
    assert.deepStrictEqual(
      bots.slice(0, 2).map((p) => p.isEngineer),
      [true, true],
      `${team}'s first two bots should be the engineers`,
    );
    assert.ok(
      bots.slice(2).every((p) => !p.isEngineer),
      `${team}'s later bots should not be engineers`,
    );
  }
});

test('an assault engineer starts a forward firebase; a non-engineer keeps running', () => {
  const engineer = botAt(types.RED_FLAG_POS.x, types.RED_FLAG_POS.z - 60, true);
  engineer.job = 'patrol';
  engineer.buildBias = 10; // make the build roll deterministic
  engineer.fortifyStage = 0;
  engineer.lastTrenchAt = -100;
  const ctx = mockCtx();

  engineer.chooseObjective(ctx, 100, types.RED_FLAG_POS, types.BLUE_FLAG_POS);

  assert.strictEqual(engineer.botState, 'TRENCH', 'engineer should begin construction');
  assert.strictEqual(totalStarts(engineer), 1, 'the forward plan should be counted');
  assert.ok(engineer.lastStructureKind, 'the chosen structure should be recorded');

  const runner = botAt(types.RED_FLAG_POS.x, types.RED_FLAG_POS.z - 60, false);
  runner.job = 'patrol';
  runner.buildBias = 10;
  runner.fortifyStage = 0;
  runner.lastTrenchAt = -100;

  runner.chooseObjective(mockCtx(), 100, types.RED_FLAG_POS, types.BLUE_FLAG_POS);

  assert.strictEqual(runner.botState, 'GRABFLAG', 'non-engineers should keep attacking');
  assert.strictEqual(totalStarts(runner), 0, 'non-engineers should not start firebases');
});

test('engineers and runners advance first inside the spawn area', () => {
  const sides = [
    { team: 'blue', enemy: types.RED_FLAG_POS, z: (types.BLUE_SPAWN_Z_MIN + types.BLUE_SPAWN_Z_MAX) / 2 },
    { team: 'red', enemy: types.BLUE_FLAG_POS, z: (types.RED_SPAWN_Z_MIN + types.RED_SPAWN_Z_MAX) / 2 },
  ];
  for (const side of sides) {
    const engineer = new ServerBot(`spawn-eng-${side.team}`, { x: 0, y: GROUND, z: side.z },
      side.team, 'Spawn Engineer', true);
    engineer.job = 'patrol';
    engineer.buildBias = 10;
    engineer.fortifyStage = 0;
    engineer.lastTrenchAt = -100;
    engineer.chooseObjective(mockCtx(), 100, side.enemy);
    assert.strictEqual(engineer.botState, 'GRABFLAG', `${side.team} engineer advances before digging`);
    assert.strictEqual(totalStarts(engineer), 0, `${side.team} engineer starts no spawn structure`);
    assert.strictEqual(engineer.trenchPlan, null);

    const runner = new ServerBot(`spawn-runner-${side.team}`, { x: 0, y: GROUND, z: side.z },
      side.team, 'Spawn Runner', false);
    runner.job = 'rusher';
    runner.buildBias = 10;
    runner.fortifyStage = 0;
    runner.lastTrenchAt = -100;
    runner.pinnedDownUntil = 1e6;
    runner.botBlockBudget = 36;
    runner.botBlocks = 36;
    runner.chooseObjective(mockCtx(), 100, side.enemy);
    assert.strictEqual(runner.botState, 'GRABFLAG', `${side.team} pinned runner advances instead of digging`);
    assert.strictEqual(totalStarts(runner), 0, `${side.team} runner starts no spawn structure`);
  }
});

test('direct structure starts and panic cover stay out of the spawn area', () => {
  const z = (types.BLUE_SPAWN_Z_MIN + types.BLUE_SPAWN_Z_MAX) / 2;
  const world = new ServerWorld();
  const ctx = ctxFor(world);
  const bot = new ServerBot('spawn-direct', { x: 0, y: GROUND, z }, 'blue', 'Spawn Builder', true);
  bot.job = 'builder';
  bot.lastTrenchAt = -100;
  bot.botBlockBudget = 60;
  bot.botBlocks = 60;
  bot.startStructure(ctx, 'bunker');
  assert.strictEqual(bot.trenchPlan, null, 'no structure plan starts in the spawn area');
  assert.strictEqual(bot.stateName, 'ADVANCE', 'the builder leaves the spawn area');
  assert.strictEqual(totalStarts(bot), 0);

  let columns = 0;
  bot.tryBuildColumnAt = () => { columns++; };
  bot.buildPanicCover({ x: 0, y: GROUND, z: z + 10 }, ctx, 100, 0, 1);
  assert.strictEqual(columns, 0, 'panic cover is not dropped in the spawn area');
});

test('an assault engineer digs only 40-95 m short of the enemy flag', () => {
  const sides = [
    { team: 'blue', enemy: types.RED_FLAG_POS, dir: -1 },
    { team: 'red', enemy: types.BLUE_FLAG_POS, dir: 1 },
  ];
  for (const side of sides) {
    for (const dist of [40, 60, 95]) {
      const bot = new ServerBot(`band-ok-${side.team}-${dist}`, {
        x: side.enemy.x, y: GROUND, z: side.enemy.z + side.dir * dist,
      }, side.team, 'Band Engineer', true);
      bot.job = 'patrol';
      bot.buildBias = 10;
      bot.fortifyStage = 0;
      bot.lastTrenchAt = -100;
      bot.chooseObjective(mockCtx(), 100, side.enemy);
      assert.strictEqual(bot.botState, 'TRENCH',
        `${side.team} engineer digs at ${dist} m from the enemy flag`);
      assert.strictEqual(totalStarts(bot), 1,
        `${side.team} engineer starts one forward firebase at ${dist} m`);
    }
    for (const dist of [39, 96, 180]) {
      const bot = new ServerBot(`band-no-${side.team}-${dist}`, {
        x: side.enemy.x, y: GROUND, z: side.enemy.z + side.dir * dist,
      }, side.team, 'Band Engineer', true);
      bot.job = 'patrol';
      bot.buildBias = 10;
      bot.fortifyStage = 0;
      bot.lastTrenchAt = -100;
      bot.chooseObjective(mockCtx(), 100, side.enemy);
      assert.strictEqual(bot.botState, 'GRABFLAG',
        `${side.team} engineer keeps running at ${dist} m from the enemy flag`);
      assert.strictEqual(totalStarts(bot), 0,
        `${side.team} engineer starts no forward firebase at ${dist} m`);
      assert.strictEqual(bot.trenchPlan, null,
        `${side.team} engineer leaves no structure plan at ${dist} m`);
    }
  }
});

test('the base annex sits flush against the firing-port bunker', () => {
  const { ctx, bot } = baseGunEngineer();
  bot.laneSeed = 1; // annex on the right side of the main position
  ctx.placeEmplacement = () => false;

  let t = 0;
  for (let i = 0; i < 8000 && !(bot.trenchPlan && totalStarts(bot) >= 2); i++) {
    t += 1 / 20;
    ctx.serverTime = t;
    bot.botUpdate(1 / 20, ctx);
  }
  assert.ok(bot.trenchPlan && totalStarts(bot) >= 2, 'the main position and annex both start');
  const mainX = Math.round(bot.basePost.x);
  const mainZ = Math.round(bot.basePost.z);
  const wallZ = mainZ + 2;
  const built = new Set();
  for (const v of ctx.world.getModifiedVoxels()) {
    if (v.type === types.VOXEL_BUILT && v.z === wallZ) built.add(v.x);
  }
  const mainCols = [];
  for (let x = mainX - 4; x <= mainX + 4; x++) {
    if (built.has(x)) mainCols.push(x);
  }
  assert.ok(mainCols.length >= 5, 'the firing-port bunker front stands');
  const annexXs = bot.trenchPlan.filter((c) => c.z === wallZ).map((c) => c.x);
  assert.ok(annexXs.length > 0, 'the annex has a front row on the same wall line');
  assert.strictEqual(Math.min(...annexXs), Math.max(...mainCols) + 1,
    'the annex front starts one column past the main wall, with no grass gap');
});

test('a support engineer builds a main structure and then an annex', () => {
  const world = new ServerWorld();
  const ctx = ctxFor(world);
  const post = { x: 8, y: GROUND, z: types.BLUE_FLAG_POS.z + 26 };
  const bot = new ServerBot('annex-test', post, 'blue', 'Support', true);
  bot.job = 'holder';
  bot.lastTrenchAt = -100;
  bot.startStructure(ctx, 'trench');

  let t = 0;
  for (let i = 0; i < 3000 && totalStarts(bot) < 2; i++) {
    t += 1 / 20;
    ctx.serverTime = t;
    bot.botUpdate(1 / 20, ctx);
  }

  assert.strictEqual(totalStarts(bot), 2, 'main structure plus annex should both start');
  assert.strictEqual(bot.structuresCompleted.trench, 1, 'the main trench should complete');
  assert.strictEqual(bot.fortifyStage, 1, 'the annex should be the second fortify stage');
  assert.strictEqual(bot.botState, 'TRENCH', 'the annex should enter the construction state');
});

test('a support engineer finishes its annex before it extends the trench line', () => {
  const world = new ServerWorld();
  const ctx = ctxFor(world);
  const post = { x: 8, y: GROUND, z: types.BLUE_FLAG_POS.z + 26 };
  const bot = new ServerBot('annex-order', post, 'blue', 'Support', true);
  bot.job = 'holder';
  bot.lastTrenchAt = -100;
  bot.laneSeed = 1;
  // Three structures need more than one spawn's blocks.
  bot.botBlockBudget = 60;
  bot.botBlocks = 60;

  // Record what each started structure asked for: the annex passes no kind,
  // the line extension forces a straight trench.
  const starts = [];
  const startStructure = bot.startStructure.bind(bot);
  bot.startStructure = (c, forced, center, preferred) => {
    const before = totalStarts(bot);
    startStructure(c, forced, center, preferred);
    if (totalStarts(bot) > before) starts.push({ forced, center: bot.trenchCenter });
  };

  bot.startStructure(ctx, 'trench');

  let t = 0;
  for (let i = 0; i < 12000 && totalStarts(bot) < 3; i++) {
    t += 1 / 20;
    ctx.serverTime = t;
    bot.botUpdate(1 / 20, ctx);
  }

  assert.strictEqual(totalStarts(bot), 3, 'main, annex and line extension should all start');
  assert.strictEqual(starts[1].forced, undefined, 'the second structure is the annex');
  assert.strictEqual(starts[2].forced, 'trench', 'the third structure is the line extension');
  assert.strictEqual(
    starts[2].center.z,
    starts[1].center.z,
    'the extension stays on the annex row',
  );
  assert.strictEqual(bot.fortifyStage, 2, 'the line extension is spent for this life');
});

test('a bot that respawns mid-rally stages again instead of skipping the wait', () => {
  const world = new ServerWorld();
  const ctx = ctxFor(world);
  const bot = new ServerBot(
    'rally-test',
    { x: types.RED_FLAG_POS.x, y: GROUND, z: types.RED_FLAG_POS.z - 150 },
    'blue',
    'Rally',
  );
  bot.job = 'patrol';

  bot.doGrabFlag(ctx, types.RED_FLAG_POS, null, 999, 100);
  assert.strictEqual(bot.stagingSince, 100, 'a lone runner should start the rally pause');
  assert.strictEqual(bot.velocity.x, 0, 'rallying should stop lateral movement');
  assert.strictEqual(bot.velocity.z, 0, 'rallying should stop forward movement');

  // Death/respawn calls refillBlocks(); a stale rally timer must not carry over.
  bot.refillBlocks();
  assert.strictEqual(bot.stagingSince, null, 'respawn should clear the rally timer');

  bot.doGrabFlag(ctx, types.RED_FLAG_POS, null, 999, 103);
  assert.strictEqual(bot.stagingSince, 103, 'the new life should start a fresh rally pause');
  assert.strictEqual(bot.velocity.x, 0, 'the fresh rally should still hold position');
});

test('structuresStarted counts plans from startStructure and doBuild', () => {
  const bot = botAt(0, 0, true);
  const ctx = mockCtx();

  bot.startStructure(ctx, 'trench');
  assert.strictEqual(totalStarts(bot), 1, 'startStructure should count its plan');

  // The legacy BUILD path creates its plan directly rather than through
  // startStructure. Keep the plan shape fixed so this test only checks the
  // counter, not random structure selection.
  bot.refillBlocks();
  bot.position = { x: 0, y: GROUND, z: 2.5 };
  bot.chooseStructure = () => ({
    kind: 'trench',
    cells: [{ x: 0, y: GROUND, z: 2, roof: false }],
  });

  bot.doBuild(ctx, types.RED_FLAG_POS, 100);

  assert.strictEqual(totalStarts(bot), 2, 'doBuild should count its plan too');
  assert.strictEqual(bot.structuresStarted.trench, 2, 'both paths should count the trench');
  assert.strictEqual(bot.lastStructureKind, 'trench');
});

// ---------------- Base engineer ----------------
// One of each team's two engineers likes engineering for its own base: it
// fortifies the home approach with real cover and a gun before it moves out,
// and it mines stock for the bench when the gun is unaffordable.

test('one of each team\'s engineers pins the base job', () => {
  const game = new ServerGame();
  for (const team of ['blue', 'red']) {
    const engineers = [...game.players.values()].filter(
      (p) => p.isBotFlag && p.team === team && p.isEngineer,
    );
    assert.strictEqual(engineers.length, 2, `${team} keeps two engineers`);
    assert.strictEqual(
      engineers.filter((p) => p.isBaseEngineer).length,
      1,
      `${team} should pin exactly one base engineer`,
    );
    assert.strictEqual(engineers[0].isBaseEngineer, true, 'the first engineer digs the home position');
    assert.strictEqual(engineers[1].isBaseEngineer, false, 'the second keeps the forward job');
  }
});

test('a base engineer builds cover on the home approach before it attacks', () => {
  const home = types.BLUE_FLAG_POS;
  const bot = new ServerBot(
    'base-work-test', { x: home.x, y: GROUND, z: home.z + 10 },
    'blue', 'Garrison', true, false, false, true,
  );
  bot.lastTrenchAt = -100;
  const ctx = mockCtx();
  let t = 0;
  for (let i = 0; i < 600 && totalStarts(bot) === 0; i++) {
    t += 1 / 20;
    ctx.serverTime = t;
    bot.botUpdate(1 / 20, ctx);
  }

  assert.strictEqual(totalStarts(bot), 1, 'the base job starts a structure');
  assert.strictEqual(bot.botState, 'TRENCH', 'and stands in it while it goes up');
  assert.ok(bot.lastStructure, 'a structure kind is recorded');
  assert.ok(
    ['bunker-ports', 'bunker', 'l-trench', 'trench'].includes(bot.lastStructure),
    `defensive cover, not a shed (${bot.lastStructure})`,
  );
  assert.ok(bot.basePost, 'the base post is remembered for the gun');
  assert.ok(bot.basePost.z > home.z, 'the position faces the enemy side of the stand');
  assert.ok(
    Math.hypot(bot.basePost.x - home.x, bot.basePost.z - home.z) >= 9,
    'far enough out that the flag itself stays reachable',
  );
});

test('base work prefers the strongest cover the ground supports', () => {
  const bot = botAt(0, 0, true);
  const ctx = mockCtx();
  bot.startStructure(ctx, undefined, { x: 0, z: 0 }, ['bunker-ports', 'bunker', 'l-trench', 'trench']);
  assert.strictEqual(bot.lastStructureKind, 'bunker-ports', 'flat ground takes the firing-port bunker');
});

test('an unpayable gun sends the base engineer for bench stock', () => {
  const game = new ServerGame();
  const bot = [...game.players.values()].find((p) => p.team === 'blue' && p.isBaseEngineer);
  assert.ok(bot, 'a base engineer is on the roster');

  const ctx = {
    world: game.world,
    serverTime: 100,
    targets: [],
    friendlyDroppedFlagPos: null,
    canSee: () => true,
    fireWeapon: () => {},
    buildBlock: () => {},
    placeEmplacement: () => false,
    availableEmplacements: () => [],
    teamStock: () => 10,
  };
  assert.strictEqual(bot.tryGunBuild(ctx, { x: 0, z: 0 }, 100, 'base'), false, 'no gun is placed');
  assert.strictEqual(bot.wantsBenchSupply, true, 'the position asks for a supply trip');

  // A stocked bench is not a reason to walk off and mine.
  ctx.teamStock = () => 200;
  bot.noteBenchSupplyDelivered();
  assert.strictEqual(bot.tryGunBuild(ctx, { x: 0, z: 0 }, 200, 'base'), false);
  assert.strictEqual(bot.wantsBenchSupply, false, 'a stocked bench clears the request');
});

test('the supply trip hands the base engineer to the workshop task', () => {
  const game = new ServerGame();
  game.workshopIncomeRate = 0;
  for (const id of [...game.players.keys()]) game.removeBot(id);
  const engineerId = game.addBot('blue', 'Garrison');
  const engineer = game.players.get(engineerId);
  assert.ok(engineer.isEngineer && engineer.isBaseEngineer, 'the first bot is the base engineer');

  game.workshopStock.blue = 0;
  engineer.benchSupplyDue = true;
  const workshop = types.WORKSHOP_CENTERS.blue;
  engineer.position = {
    x: workshop.x,
    y: game.world.getGroundHeight(workshop.x, workshop.z),
    z: workshop.z + 9,
  };
  game.update(0.05);
  assert.ok(game.botLogisticsTasks.has(engineerId), 'the engineer is given the mining task');

  for (let i = 0; i < 2400 && game.botLogisticsTasks.has(engineerId); i++) game.update(0.05);
  assert.ok(game.workshopStock.blue > 0, 'mined blocks are deposited at the workshop');
  assert.strictEqual(game.botLogisticsTasks.has(engineerId), false, 'the trip finishes');
  assert.strictEqual(engineer.benchSupplyDue, false, 'and the request is cleared');
  assert.strictEqual(engineer.benchSupplies, 1, 'the trip is counted for the match report');
});

test('a supply trip that never reaches the bench is not counted', () => {
  const game = new ServerGame();
  game.workshopIncomeRate = 0;
  for (const id of [...game.players.keys()]) game.removeBot(id);
  const engineerId = game.addBot('blue', 'Garrison');
  const engineer = game.players.get(engineerId);
  game.workshopStock.blue = 0;
  engineer.benchSupplyDue = true;
  const workshop = types.WORKSHOP_CENTERS.blue;
  engineer.position = {
    x: workshop.x,
    y: game.world.getGroundHeight(workshop.x, workshop.z),
    z: workshop.z + 9,
  };
  game.update(0.05);
  assert.ok(game.botLogisticsTasks.has(engineerId), 'the engineer takes a supply task');

  // The stock recovers before the trip delivers: the task is retired, but it
  // was not a delivery and must not be reported as one.
  game.workshopStock.blue = 200;
  game.update(0.05);
  assert.strictEqual(game.botLogisticsTasks.has(engineerId), false, 'the task ends');
  assert.strictEqual(engineer.benchSupplies, 0, 'a cancelled trip is not a delivery');
  assert.strictEqual(game.workshopStock.blue, 200, 'and nothing was deposited');
});

/** A base engineer on the home approach, with a bench that can pay for its
 *  nest and a ctx that records every gun attempt it makes. */
function baseGunEngineer() {
  const world = new ServerWorld();
  const ctx = ctxFor(world);
  const home = types.BLUE_FLAG_POS;
  const bot = new ServerBot(
    'base-gun', { x: home.x, y: GROUND, z: home.z + 16 },
    'blue', 'Sapper', true, false, false, true,
  );
  bot.job = 'patrol';
  bot.lastTrenchAt = -100;
  ctx.availableEmplacements = () => [{ kind: 'mgNest', standing: 0 }];
  ctx.teamStock = () => 500;
  ctx.emplacementSlotFree = () => true;
  const attempts = [];
  const original = bot.tryGunBuild.bind(bot);
  bot.tryGunBuild = (c, center, t, purpose = 'front') => {
    attempts.push({ ...center, t, purpose });
    return original(c, center, t, purpose);
  };
  return { ctx, bot, attempts };
}

/** Run the base job to its end (or the tick budget), returning the sim clock. */
function runBaseJob(bot, ctx, ticks) {
  for (let i = 0; i < ticks && bot.baseStage < 3; i++) {
    ctx.serverTime += 1 / 20;
    bot.botUpdate(1 / 20, ctx);
  }
  return ctx.serverTime;
}

test('the base stage arms the position before the generic dig hook', () => {
  const { ctx, bot, attempts } = baseGunEngineer();
  const guns = [];
  ctx.placeEmplacement = (b, kind, pos) => { guns.push({ kind, pos: { ...pos } }); return true; };

  runBaseJob(bot, ctx, 8000);

  assert.strictEqual(bot.baseStage, 3, 'the base job finishes');
  assert.deepStrictEqual(
    attempts.filter((a) => a.purpose !== 'base'), [],
    'only the base stage asks for a gun while its position goes up',
  );
  assert.deepStrictEqual(guns.map((g) => g.kind), ['mgNest'], 'the position is armed with the nest');
  const dist = Math.hypot(guns[0].pos.x - bot.basePost.x, guns[0].pos.z - bot.basePost.z);
  assert.ok(dist <= 8, `the nest sits at the base position (${dist.toFixed(1)} m)`);
});

test('a refused base nest retries at an alternate spot', () => {
  const { ctx, bot, attempts } = baseGunEngineer();
  const placed = [];
  // The plan spot refuses a gun (rock under it); ground further out is fine,
  // as it would be beside a ledge.
  ctx.placeEmplacement = (b, kind, pos) => {
    if (Math.hypot(pos.x - bot.basePost.x, pos.z - bot.basePost.z) < 9) return false;
    placed.push({ kind, pos: { ...pos } });
    return true;
  };

  runBaseJob(bot, ctx, 8000);

  assert.strictEqual(bot.baseStage, 3, 'the base job still finishes');
  assert.strictEqual(attempts.length, 2, 'the refused spot is retried once');
  assert.strictEqual(placed.length, 1, 'exactly one nest is placed');
  assert.strictEqual(placed[0].kind, 'mgNest', 'and it is the garrison nest');
  const dist = Math.hypot(placed[0].pos.x - bot.basePost.x, placed[0].pos.z - bot.basePost.z);
  assert.ok(dist >= 9, `it lands where the post scan found nothing (${dist.toFixed(1)} m)`);
});

test('base gun retries are bounded when no spot will take one', () => {
  const { ctx, bot, attempts } = baseGunEngineer();
  ctx.placeEmplacement = () => false;

  const t = runBaseJob(bot, ctx, 12000);

  assert.strictEqual(bot.baseStage, 3, 'the job ends rather than holding the bot all match');
  assert.strictEqual(attempts.length, 4, 'one attempt plus three bounded retries');
  assert.strictEqual(bot.gunsBuilt, 0, 'the position is only left unarmed after the bound');
  const gaps = attempts.slice(1).map((a, i) => a.t - attempts[i].t);
  assert.ok(
    gaps.every((gap, i) => gap >= 10 && (i === 0 || gap > gaps[i - 1])),
    `the retries wait out the gun cooldown and grow (${gaps.map((g) => g.toFixed(1)).join(', ')})`,
  );
  assert.ok(t < 150, `the bound is reached well inside a match (${t.toFixed(1)}s)`);
});

test('a gun blocked only by its team limit does not send the engineer mining', () => {
  const bot = new ServerBot(
    'limit-test', { x: 0, y: GROUND, z: 0 }, 'blue', 'Sapper', true, false, false, true,
  );
  const ctx = {
    ...mockCtx(),
    placeEmplacement: () => false,
    availableEmplacements: () => [],
    teamStock: () => 10,
    emplacementSlotFree: () => false,
  };
  assert.strictEqual(bot.tryGunBuild(ctx, { x: 0, z: 0 }, 100, 'base'), false, 'no gun is placed');
  assert.strictEqual(bot.wantsBenchSupply, false, 'mining cannot free a slot, so no trip is asked for');

  // The same poor stock with a nest slot free is a real supply job.
  ctx.emplacementSlotFree = () => true;
  bot.tryGunBuild(ctx, { x: 0, z: 0 }, 200, 'base');
  assert.strictEqual(bot.wantsBenchSupply, true, 'a stock-limited nest still asks for the trip');
});

test('an idle base engineer in TRENCH still takes the supply trip', () => {
  const bot = new ServerBot(
    'trench-supply', { x: 0, y: GROUND, z: types.BLUE_FLAG_POS.z + 12 },
    'blue', 'Sapper', true, false, false, true,
  );
  bot.benchSupplyDue = true;
  bot.botState = 'TRENCH';
  assert.strictEqual(bot.wantsBenchSupply, true, 'the dig is finished, so the trip may start');
  bot.trenchPlan = [{ x: 0, y: GROUND, z: 0, type: 4 }];
  assert.strictEqual(bot.wantsBenchSupply, false, 'mid-dig it finishes the wall first');
});

test('the server hands the trip to a base engineer standing in TRENCH', () => {
  const game = new ServerGame();
  game.workshopIncomeRate = 0;
  for (const id of [...game.players.keys()]) game.removeBot(id);
  const engineerId = game.addBot('blue', 'Garrison');
  const engineer = game.players.get(engineerId);
  game.workshopStock.blue = 0;
  engineer.benchSupplyDue = true;
  engineer.botState = 'TRENCH';
  const workshop = types.WORKSHOP_CENTERS.blue;
  engineer.position = {
    x: workshop.x,
    y: game.world.getGroundHeight(workshop.x, workshop.z),
    z: workshop.z + 9,
  };
  game.update(0.05);
  assert.ok(game.botLogisticsTasks.has(engineerId), 'the idle digger is given the supply task');
});

test('the base engineer is not pinned to the garrison role', () => {
  const game = new ServerGame();
  for (const id of [...game.players.keys()]) game.removeBot(id);
  const roles = [];
  for (let i = 0; i < 20; i++) {
    const id = game.addBot('blue', `Sapper ${i}`);
    const bot = game.players.get(id);
    assert.ok(bot.isBaseEngineer, 'the first engineer of a team is the base engineer');
    roles.push(bot.roleName);
    game.removeBot(id);
  }
  assert.ok(roles.includes('assault'), 'a base engineer can roll assault and join the wave');
});

test('an assault base engineer moves out once its position is built', () => {
  const world = new ServerWorld();
  const ctx = ctxFor(world);
  const home = types.BLUE_FLAG_POS;
  const bot = new ServerBot(
    'base-wave-test', { x: home.x, y: GROUND, z: home.z + 12 },
    'blue', 'Sapper', true, false, false, true,
  );
  bot.baseStage = 3;
  bot.basePost = { x: home.x, y: GROUND, z: home.z + 14 };
  bot.botUpdate(0.05, ctx);
  assert.strictEqual(bot.botState, 'GRABFLAG', 'the built position hands it back to its role');

  const startZ = bot.position.z;
  for (let i = 0; i < 240; i++) {
    ctx.serverTime += 0.05;
    bot.botUpdate(0.05, ctx);
  }
  assert.ok(
    bot.position.z > startZ + 3,
    `and it closes on the enemy stand instead of holding home (z ${bot.position.z.toFixed(1)})`,
  );
});

test("a dedicated miner's delivery is not counted as the engineer's trip", () => {
  const game = new ServerGame();
  game.workshopIncomeRate = 0;
  for (const id of [...game.players.keys()]) game.removeBot(id);
  game.addBot('blue', 'Garrison');
  game.addBot('blue', 'Garrison two');
  const minerId = game.addBot('blue', 'Logistics');
  const miner = game.players.get(minerId);
  assert.ok(miner.isLogistics && !miner.isEngineer, 'the third bot is a dedicated miner');

  game.workshopStock.blue = 0;
  const workshop = types.WORKSHOP_CENTERS.blue;
  miner.position = {
    x: workshop.x,
    y: game.world.getGroundHeight(workshop.x, workshop.z),
    z: workshop.z + 9,
  };
  for (let i = 0; i < 2400 && game.workshopStock.blue === 0; i++) game.update(0.05);
  assert.ok(game.workshopStock.blue > 0, 'the miner delivers its blocks');
  assert.strictEqual(miner.benchSupplies, 0, 'the miner run is not a bench trip');
});

test('a base engineer walks home instead of pushing the enemy flag', () => {
  const world = new ServerWorld();
  const ctx = ctxFor(world);
  const home = types.BLUE_FLAG_POS;
  // Start on the enemy side of our own stand: walking home means decreasing z,
  // while the generic advance would keep pushing toward the enemy flag.
  const bot = new ServerBot(
    'walk-home-test', { x: home.x, y: GROUND, z: home.z + 120 },
    'blue', 'Garrison', true, false, false, true,
  );
  bot.chooseObjective(ctx, 5, types.RED_FLAG_POS);
  assert.strictEqual(bot.stateName, 'ADVANCE', 'it heads for the site');
  const startZ = bot.position.z;
  for (let t = 5.05; t < 9; t += 0.05) {
    ctx.serverTime = t;
    bot.botUpdate(0.05, ctx);
  }
  assert.ok(bot.position.z < startZ - 2, `it closes on its own stand (z ${startZ.toFixed(1)} -> ${bot.position.z.toFixed(1)})`);
});

test('the base position arms itself with a nest, not a random heavy gun', () => {
  const game = new ServerGame();
  const bot = [...game.players.values()].find((p) => p.team === 'blue' && p.isBaseEngineer);
  const options = [
    { kind: 'mortar', standing: 0 },
    { kind: 'cannon', standing: 0 },
    { kind: 'mgNest', standing: 1 },
  ];
  const ctx = { availableEmplacements: () => options, teamStock: () => 200 };
  for (let i = 0; i < 20; i++) {
    assert.strictEqual(bot.chooseEmplacementKind(ctx, 'base'), 'mgNest', 'the garrison takes the belt-fed nest');
  }
});

test('a poor bench buys no crate at the base position', () => {
  const game = new ServerGame();
  const bot = [...game.players.values()].find((p) => p.team === 'blue' && p.isBaseEngineer);
  const ctx = {
    availableEmplacements: () => [{ kind: 'supplyCrate', standing: 0 }],
    teamStock: () => 20,
  };
  assert.strictEqual(bot.chooseEmplacementKind(ctx, 'base'), null, 'hold the stock for the nest');
  ctx.teamStock = () => 200;
  assert.strictEqual(
    bot.chooseEmplacementKind(ctx, 'base'), 'supplyCrate',
    'a nest already at its limit still allows a support gun',
  );
});

test('the base annex is a firing-port wing joined to the main bunker', () => {
  const { ctx, bot } = baseGunEngineer();
  bot.laneSeed = 1; // wing on the right side of the main position
  ctx.placeEmplacement = () => false;
  const plans = [];
  const original = bot.startStructure.bind(bot);
  bot.startStructure = (...args) => {
    const before = totalStarts(bot);
    original(...args);
    if (totalStarts(bot) > before) {
      plans.push({
        kind: bot.lastStructureKind,
        center: bot.trenchCenter ? { ...bot.trenchCenter } : null,
        cells: (bot.trenchPlan ?? []).map((c) => ({ ...c })),
      });
    }
  };

  let t = 0;
  for (let i = 0; i < 16000 && !(totalStarts(bot) >= 2 && bot.baseStage >= 2 && !bot.trenchPlan); i++) {
    t += 1 / 20;
    ctx.serverTime = t;
    bot.botUpdate(1 / 20, ctx);
  }

  assert.ok(totalStarts(bot) >= 2, 'the main bunker and its wing both start');
  assert.strictEqual(plans[0].kind, 'bunker-ports', 'the main is a firing-port bunker');
  assert.strictEqual(plans[1].kind, 'bunker-ports', 'the annex is a firing-port wing');
  const mainX = Math.round(bot.basePost.x);
  const wallZ = Math.round(bot.basePost.z) + 2;
  const frontX = (plan) => [...new Set(plan.cells.filter((c) => c.z === wallZ && !c.roof).map((c) => c.x))]
    .sort((a, b) => a - b);
  assert.deepStrictEqual(frontX(plans[0]), [mainX - 2, mainX - 1, mainX, mainX + 1, mainX + 2],
    'the main front is five columns wide');
  assert.deepStrictEqual(frontX(plans[1]), [mainX + 3, mainX + 4, mainX + 5],
    'the wing front is three columns wide and starts one column past the main wall');
  const roofYs = (plan) => [...new Set(plan.cells
    .filter((c) => c.z === wallZ && c.roof).map((c) => c.y))];
  assert.strictEqual(roofYs(plans[1]).length, 1, 'the wing roof is one flat strip');
  assert.deepStrictEqual(roofYs(plans[1]), roofYs(plans[0]),
    'the wing shares the main bunker roof line');
  for (const x of frontX(plans[1])) {
    const ys = plans[1].cells.filter((c) => c.z === wallZ && !c.roof && c.x === x).map((c) => c.y);
    assert.ok(Math.max(...ys) - Math.min(...ys) >= 2,
      `wing column ${x} is three courses high like the main front`);
  }

  const built = new Map();
  for (const v of ctx.world.getModifiedVoxels()) {
    if (v.type !== types.VOXEL_BUILT || v.z !== wallZ) continue;
    if (!built.has(v.x)) built.set(v.x, []);
    built.get(v.x).push(v.y);
  }
  const mainRoofY = Math.max(...built.get(mainX));
  for (let x = mainX - 2; x <= mainX + 5; x++) {
    assert.ok(built.has(x), `compound front column ${x} stands with no gap`);
    assert.strictEqual(Math.max(...built.get(x)), mainRoofY,
      `compound front column ${x} reaches the shared roof line`);
  }
});

test('bots draw workshop surplus into their building stack above the shop reserve', () => {
  const game = new ServerGame();
  const bot = game.players.get(game.addBot('blue', 'Sapper'));
  bot.botBlockBudget = 36;
  bot.botBlocks = 5;
  game.workshopStock.blue = 200;

  game.topUpBotBlocks(bot);
  assert.equal(bot.botBlocks, 36, 'the low building stack is refilled to its budget');
  assert.equal(game.workshopStock.blue, 200 - 31, 'the workshop paid for the draw');

  bot.botBlocks = 5;
  game.workshopStock.blue = 110;
  game.topUpBotBlocks(bot);
  assert.equal(bot.botBlocks, 5, 'stock at the logistics watermark stays for guns and ammo');
  assert.equal(game.workshopStock.blue, 110);

  bot.botBlocks = 30;
  game.workshopStock.blue = 200;
  game.topUpBotBlocks(bot);
  assert.equal(bot.botBlocks, 30, 'a stack above half its budget does not draw');
  assert.equal(game.workshopStock.blue, 200);
});

test('a server bot with blocks left starts the smallest position that fits', () => {
  const src = readFileSync(new URL('../src/server/serverBot.ts', import.meta.url), 'utf8');
  assert.match(src, /ready && this\.fortifyStage === 0 && this\.remainingBlocks >= 10/,
    'the structure gate waits only for the 10 blocks a smallest plan needs');
});

// Bot state-exit regression tests (run: node --test tests/*.test.mjs)
//
// Bots used to freeze in place a couple of minutes into a round:
//  - an engineer that finished its trench could not leave TRENCH, because the
//    "don't interrupt a half-built wall" guard also swallowed its own exit;
//  - a low-HP bot fell back to the rear and never returned, because the
//    withdraw decision re-fired every tick, pushing the retreat deadline
//    forward forever, and bots never regenerate HP to clear the old hp gate.
// Both left the whole bot population standing still while still taking damage.
import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');

/** A game with one bot we can poke at (fields are private in TS, live in JS). */
function gameWithBot(team = 'blue') {
  const game = new ServerGame();
  const id = game.addBot(team, 'Tester');
  return { game, id, bot: game.players.get(id) };
}

test('a half-built trench still cannot be cancelled by a re-decision', () => {
  const { bot } = gameWithBot();
  bot.botState = 'TRENCH';
  bot.trenchPlan = [{ x: 0, y: 8, z: -2 }];

  bot.transition('CAMP', 100, 6);

  assert.strictEqual(bot.botState, 'TRENCH', 'mid-dig re-decisions must not cancel the work');
});

test('a finished engineer can leave TRENCH (used to freeze forever)', () => {
  const { bot } = gameWithBot();
  bot.botState = 'TRENCH';
  bot.trenchPlan = [{ x: 0, y: 8, z: -2 }];

  // finishTrench() clears the plan and then asks to leave.
  bot.trenchPlan = null;
  bot.transition('CAMP', 100, 6);

  assert.notStrictEqual(bot.botState, 'TRENCH', 'bot must not stay stuck in TRENCH with no plan');
});

test('a finished blueprint lets the bot leave BUILD', () => {
  const { bot } = gameWithBot();
  bot.botState = 'BUILD';
  bot.buildPlan = [{ x: 0, y: 8, z: -2 }];

  bot.buildPlan = null;
  bot.transition('GRABFLAG', 100, 10);

  assert.notStrictEqual(bot.botState, 'BUILD', 'bot must not stay stuck in BUILD with no plan');
});

test('low-HP bot rejoins the fight when its retreat window expires', () => {
  const { game, bot } = gameWithBot();
  // Bots never regenerate HP, so this state used to be permanent.
  bot.hp = 5;
  bot.botState = 'RETREAT';
  bot.stateUntil = 0;
  bot.retreatCooldownUntil = 0;

  for (let i = 0; i < 10; i++) game.update(1 / 20);

  assert.notStrictEqual(bot.botState, 'RETREAT', 'withdrawal must be time-boxed, not permanent');
  assert.ok(bot.retreatCooldownUntil > game.world.serverTime, 'must not immediately withdraw again');
});

test('the retreat deadline is set once, not pushed forward every tick', () => {
  const { game, bot } = gameWithBot();
  bot.hp = 5;

  game.update(1 / 20);
  assert.strictEqual(bot.botState, 'RETREAT', 'low HP should trigger a withdrawal');
  const deadline = bot.stateUntil;
  assert.ok(deadline > game.world.serverTime, 'retreat must have a deadline');

  for (let i = 0; i < 20; i++) game.update(1 / 20);

  assert.strictEqual(bot.stateUntil, deadline, 'the deadline must not be refreshed while retreating');
});

test('a server bot climbs out of a deep hole with the spade', () => {
  // ServerWorld reports ground as top solid + 1 while the shared geometry is
  // written for the client's top + 0.5. The old call named the empty cell
  // above the rim, so the bot ground against the crater wall forever.
  const previous = process.env.SERVER_BOT_COUNT;
  process.env.SERVER_BOT_COUNT = '0';
  let game;
  try {
    game = new ServerGame();
  } finally {
    if (previous === undefined) delete process.env.SERVER_BOT_COUNT;
    else process.env.SERVER_BOT_COUNT = previous;
  }
  game.workshopIncomeRate = 0;
  let spot = null;
  for (let z = -20; z <= 20 && !spot; z += 2) {
    for (let x = -40; x <= 40 && !spot; x += 2) {
      const top = game.world.solidTop(x, z, 30, -20);
      if (top === null) continue;
      let flat = true;
      for (let dz = -2; dz <= 2 && flat; dz++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (game.world.solidTop(x + dx, z + dz, 30, -20) !== top) { flat = false; break; }
        }
      }
      if (flat) spot = { x, z, top };
    }
  }
  assert.ok(spot, 'found flat ground for the crater');
  const bot = game.players.get(game.addBot('blue', 'Digger'));
  bot.baseEngineer = false;
  bot.engineer = false;
  bot.logistics = false;
  bot.role = 'assault';

  const { x, z, top } = spot;
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) {
      for (let dy = 0; dy < 4; dy++) game.world.setVoxel(x + dx, top - dy, z + dz, 0);
    }
  }
  bot.position = { x, y: top - 3, z };
  bot.velocity = { x: 0, y: 0, z: 0 };
  const changesBefore = game.world.getModifiedVoxels().size ?? game.world.getModifiedVoxels().length;

  let outAt = null;
  for (let tick = 1; tick <= 20 * 20; tick++) {
    game.update(1 / 20);
    if (bot.position.y >= top + 0.5 && outAt === null) outAt = tick / 20;
  }
  const changesAfter = game.world.getModifiedVoxels().size ?? game.world.getModifiedVoxels().length;

  assert.ok(outAt !== null, `the bot left the crater (y=${bot.position.y}, rim at ${top + 1})`);
  assert.ok(changesAfter > changesBefore, 'the spade cut at least one rim block');
});

test('a base engineer waiting for the next base task walks its site, not frozen', () => {
  // A refused gun spot waits out the bench cooldown (up to 30s) on the site.
  // The hold used to set both velocity parts to zero, so the body stood still,
  // could not dodge and looked stuck to every player at the base.
  const previous = process.env.SERVER_BOT_COUNT;
  process.env.SERVER_BOT_COUNT = '0';
  let game;
  try {
    game = new ServerGame();
  } finally {
    if (previous === undefined) delete process.env.SERVER_BOT_COUNT;
    else process.env.SERVER_BOT_COUNT = previous;
  }
  game.workshopIncomeRate = 0;
  const bot = game.players.get(game.addBot('blue', 'Sapper'));
  bot.baseEngineer = true;
  bot.baseStage = 2;
  bot.botState = 'ADVANCE';
  bot.basePost = { x: bot.position.x, y: bot.position.y, z: bot.position.z };
  bot.stateUntil = game.world.serverTime + 30;
  bot.baseGunRetryAt = game.world.serverTime + 30;
  bot.siteHoldSince = game.world.serverTime;
  bot.siteHoldStamp = '2:1:false:0';

  let travelled = 0;
  let furthest = 0;
  let last = { ...bot.position };
  for (let tick = 0; tick < 20 * 8; tick++) {
    game.update(1 / 20);
    travelled += Math.hypot(bot.position.x - last.x, bot.position.z - last.z);
    last = { ...bot.position };
    furthest = Math.max(furthest, Math.hypot(bot.position.x - bot.basePost.x, bot.position.z - bot.basePost.z));
    if (bot.hasPendingWork) break;
  }

  assert.ok(travelled > 2, `the waiting engineer must walk, not freeze (moved ${travelled.toFixed(1)} m)`);
  assert.ok(furthest <= 6, `it must stay on its site while it waits (${furthest.toFixed(1)} m away)`);
});

test('a hurt base engineer walks on instead of holding the site', () => {
  // chooseObjective skips the base job below half HP. doAdvance used to hold
  // the site anyway, so a hurt engineer sent on a sortie stood frozen for up
  // to the 55s hold.
  const previous = process.env.SERVER_BOT_COUNT;
  process.env.SERVER_BOT_COUNT = '0';
  let game;
  try {
    game = new ServerGame();
  } finally {
    if (previous === undefined) delete process.env.SERVER_BOT_COUNT;
    else process.env.SERVER_BOT_COUNT = previous;
  }
  game.workshopIncomeRate = 0;
  const bot = game.players.get(game.addBot('blue', 'Sapper'));
  bot.baseEngineer = true;
  bot.baseStage = 2;
  bot.hp = Math.floor(bot.maxHp * 0.3);
  bot.botState = 'ADVANCE';
  bot.basePost = { x: bot.position.x, y: bot.position.y, z: bot.position.z };
  bot.stateUntil = game.world.serverTime + 8;
  bot.baseGunRetryAt = game.world.serverTime + 30;
  bot.siteHoldSince = game.world.serverTime;

  const start = { ...bot.position };
  let furthest = 0;
  for (let tick = 0; tick < 20 * 6; tick++) {
    game.update(1 / 20);
    furthest = Math.max(furthest, Math.hypot(bot.position.x - start.x, bot.position.z - start.z));
  }

  assert.ok(furthest > 2, `the hurt engineer must move away from the site (${furthest.toFixed(1)} m)`);
});

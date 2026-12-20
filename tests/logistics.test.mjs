import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const sharedLayout = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
sharedLayout.applyWorldSize(sharedLayout.DEFAULT_WORLD_SIZE);
const { WORKSHOP_START_STOCK, WORKSHOP_CENTERS, GROUND_LEVEL } = sharedLayout;

process.env.SERVER_BOT_COUNT = '0';

test('separate logistics bot gathers natural blocks and deposits them at its workshop', () => {
  const game = new ServerGame();
  // Exact stock arithmetic below: no HQ trickle while the clock is advanced.
  game.workshopIncomeRate = 0;
  for (const id of [...game.players.keys()]) game.removeBot(id);
  const first = game.addBot('blue', 'Engineer one');
  const second = game.addBot('blue', 'Engineer two');
  const logisticsId = game.addBot('blue', 'Logistics');
  const firstBot = game.players.get(first);
  const secondBot = game.players.get(second);
  const logistics = game.players.get(logisticsId);
  assert.ok(firstBot.isBotFlag && firstBot.isEngineer);
  assert.ok(secondBot.isBotFlag && secondBot.isEngineer);
  assert.ok(logistics.isBotFlag && logistics.isLogistics);
  assert.equal(logistics.isEngineer, false);
  // A full team keeps two miners on top of the two firebase engineers: one
  // could not supply twelve shooters (measured: the workshop ran dry). Small
  // rosters keep one, so a four-bot team still has a line bot.
  for (let i = 0; i < 4; i++) game.addBot('blue', `Line ${i}`);
  const miners = [...game.players.values()].filter((p) => p.team === 'blue' && p.isLogistics);
  assert.equal(miners.length, 2, 'a full team runs two workshop miners');
  assert.ok(
    [...game.players.values()].some((p) => p.team === 'blue' && !p.isEngineer && !p.isLogistics),
    'and still has line bots to fight with',
  );

  game.workshopStock.blue = 0;
  const workshop = WORKSHOP_CENTERS.blue;
  logistics.position = { x: workshop.x, y: game.world.getGroundHeight(workshop.x, workshop.z), z: workshop.z + 9 };
  game.update(0.05);
  assert.ok(game.botLogisticsTasks.has(logisticsId), 'low stock assigns a separate logistics task');

  for (let i = 0; i < 1800 && game.workshopStock.blue === 0; i++) game.update(0.05);
  assert.ok(game.workshopStock.blue > 0, 'harvested blocks are returned to the workshop');
  assert.equal(game.workshopStock.red, WORKSHOP_START_STOCK);
  assert.ok((game.depositableBlocks.get(logisticsId) ?? 0) >= 0);
});

// Miners used to re-pick the same column every trip: the top came off, the new
// top became the next target, and a 1x1 shaft grew until a bot fell in and
// stayed. A column is skimmed once per round, so the dig stays a surface layer.
test('a miner skims the top layer and never re-opens a column into a shaft', () => {
  const game = new ServerGame();
  game.workshopIncomeRate = 0;
  for (const id of [...game.players.keys()]) game.removeBot(id);
  game.addBot('blue', 'Engineer one');
  game.addBot('blue', 'Engineer two');
  const id = game.addBot('blue', 'Logistics');
  const bot = game.players.get(id);
  assert.ok(bot.isLogistics, 'precondition: this bot is a workshop miner');

  game.workshopStock.blue = 0;
  const x = 30, z = 30;
  const surface = Math.round(game.world.getGroundHeight(x, z)) - 1;
  assert.ok(game.world.isSolid(x, surface, z), 'precondition: a surface block');
  bot.position = { x, y: Math.round(game.world.getGroundHeight(x, z)), z: z + 1.2 };
  game.botLogisticsTasks.set(id, {
    target: { x, y: surface, z }, phase: 'gather', nextMineAt: 0,
    still: 0, anchorX: bot.position.x, anchorZ: bot.position.z,
  });

  for (let i = 0; i < 40 && game.world.isSolid(x, surface, z); i++) game.update(0.05);
  assert.strictEqual(game.world.isSolid(x, surface, z), false, 'the top block is taken');
  assert.ok(game.botSkimmedColumns.has(`${x},${z}`), 'the column is marked skimmed');

  // The next trip over the same ground must take another column: this one is
  // closed for the round, so it cannot be dug a layer deeper. The bot is close
  // enough to reach its new pick in the same tick, so the proof is the growing
  // skimmed set (a closed column cannot be added twice).
  const skimmedBefore = game.botSkimmedColumns.size;
  game.botLogisticsTasks.delete(id);
  bot.position = { x, y: Math.round(game.world.getGroundHeight(x, z)), z: z + 1.2 };
  game.botLogisticsTasks.set(id, {
    target: null, phase: 'gather', nextMineAt: 0,
    still: 0, anchorX: bot.position.x, anchorZ: bot.position.z,
  });
  game.update(0.05);
  assert.ok(game.botSkimmedColumns.size > skimmedBefore,
    'the next trip skims a fresh column instead of the closed one');
  assert.ok(Math.round(game.world.getGroundHeight(x, z)) >= surface, 'the skimmed column is not dug deeper');
});

// A miner's pickaxe is the same gravity as a player's: if the block it takes
// was holding something up, that block comes down too. This used to call
// damageVoxel and stop, so a bot could mine the ground out from under a
// structure and leave it hanging.
test('a miner that takes the block under a tower drops the tower', () => {
  const game = new ServerGame();
  game.workshopIncomeRate = 0;
  for (const id of [...game.players.keys()]) game.removeBot(id);

  game.addBot('blue', 'Engineer one');
  game.addBot('blue', 'Engineer two');
  const id = game.addBot('blue', 'Logistics');
  const bot = game.players.get(id);
  assert.ok(bot.isLogistics, 'precondition: this bot is a workshop miner');

  const broadcast = game.broadcast.bind(game);
  const sent = [];
  game.broadcast = (message) => { sent.push(message); broadcast(message); };

  // A column near the miner with two built blocks standing on the surface cell.
  const x = 30, z = 30;
  const surface = Math.round(game.world.getGroundHeight(x, z)) - 1;
  game.world.setVoxel(x, surface + 1, z, 4, 3); // 4 = VOXEL_BUILT
  game.world.setVoxel(x, surface + 2, z, 4, 3);
  assert.ok(game.world.isSolid(x, surface, z) && game.world.isSolid(x, surface + 2, z),
    'precondition: a tower stands on the surface block');

  game.workshopStock.blue = 0; // low stock keeps the supply trip running
  bot.position = { x, y: Math.round(game.world.getGroundHeight(x, z)), z: z + 1.2 };
  game.botLogisticsTasks.set(id, {
    target: { x, y: surface, z }, phase: 'gather', nextMineAt: 0,
    still: 0, anchorX: bot.position.x, anchorZ: bot.position.z,
  });

  for (let i = 0; i < 40 && game.world.isSolid(x, surface, z); i++) game.update(0.05);

  assert.strictEqual(game.world.isSolid(x, surface, z), false, 'the miner takes the surface block');
  assert.strictEqual(game.world.isSolid(x, surface + 1, z), false, 'the block it was holding up falls');
  assert.strictEqual(game.world.isSolid(x, surface + 2, z), false, 'and the one above that');

  const dug = sent.find((m) => m.type === 'voxelChanged' && m.change && m.change.x === x && m.change.y === surface && m.change.z === z);
  assert.ok(dug, 'the mined cell is broadcast');
  assert.strictEqual(dug.change.by, id, 'the mined cell is silent for the miner');
  const fell = sent.find((m) => m.type === 'voxelChanged' && m.change && m.change.x === x && m.change.y === surface + 2 && m.change.z === z);
  assert.ok(fell, 'the fall is broadcast so every client draws it');
  assert.strictEqual(fell.change.by, undefined, 'a collapsing block is not a silent dig');
});

// A supply task owns the bot body (updateBots skips botUpdate while the task
// runs). A miner that fell into a crater or pressed against a wall used to
// stand there for the rest of the match because the stuck recovery never ran.
test('a blocked logistics bot hands the body back to the bot AI and cools down', () => {
  const game = new ServerGame();
  game.workshopIncomeRate = 0;
  for (const id of [...game.players.keys()]) game.removeBot(id);
  game.addBot('blue', 'Engineer one');
  game.addBot('blue', 'Engineer two');
  const id = game.addBot('blue', 'Logistics');
  const bot = game.players.get(id);
  assert.ok(bot.isLogistics, 'precondition: this bot is a workshop miner');
  game.roundPhase = 'live';
  game.workshopStock.blue = 0;
  const workshop = WORKSHOP_CENTERS.blue;
  bot.position = { x: workshop.x, y: game.world.getGroundHeight(workshop.x, workshop.z), z: workshop.z + 9 };
  game.botLogisticsTasks.set(id, {
    target: { x: workshop.x + 20, y: GROUND_LEVEL, z: workshop.z + 20 },
    phase: 'gather', nextMineAt: 0, still: 0, anchorX: bot.position.x, anchorZ: bot.position.z,
  });
  // Simulate a bot pinned on the way: the walk probe cannot move it.
  bot.approachJeep = () => {};
  for (let i = 0; i < 100 && game.botLogisticsTasks.has(id); i++) game.update(0.05);

  assert.strictEqual(game.botLogisticsTasks.has(id), false, 'the pinned miner drops the supply task');
  assert.ok((game.botLogisticsCooldown.get(id) ?? 0) > game.world.serverTime,
    'and stays off supply duty for a recovery window');
  for (let i = 0; i < 20; i++) game.update(0.05);
  assert.strictEqual(game.botLogisticsTasks.has(id), false, 'the cooldown keeps the task from snapping back');
});

test('a miner that fills its load walks to the workshop, not the old dig spot', () => {
  const game = new ServerGame();
  game.workshopIncomeRate = 0;
  for (const id of [...game.players.keys()]) game.removeBot(id);
  game.addBot('blue', 'Engineer one');
  game.addBot('blue', 'Engineer two');
  const id = game.addBot('blue', 'Logistics');
  const bot = game.players.get(id);
  assert.ok(bot.isLogistics, 'precondition: this bot is a workshop miner');
  game.roundPhase = 'live';
  const workshop = WORKSHOP_CENTERS.blue;
  game.workshopStock.blue = 110; // the stock watermark: the trip turns for home
  game.depositableBlocks.set(id, 12); // a full load
  bot.position = { x: workshop.x + 12, y: GROUND_LEVEL, z: workshop.z + 12 };
  game.botLogisticsTasks.set(id, {
    target: { x: workshop.x + 14, y: GROUND_LEVEL, z: workshop.z + 14 },
    phase: 'gather', nextMineAt: 0, still: 0, anchorX: bot.position.x, anchorZ: bot.position.z,
  });
  bot.approachJeep = () => {};
  game.update(0.05);

  const task = game.botLogisticsTasks.get(id);
  assert.ok(task, 'the task is still active on the way home');
  assert.strictEqual(task.phase, 'return');
  assert.strictEqual(task.target.x, workshop.x, 'the return target is the workshop x');
  assert.strictEqual(task.target.z, workshop.z, 'the return target is the workshop z');
});

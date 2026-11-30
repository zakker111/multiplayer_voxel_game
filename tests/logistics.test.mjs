import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const { WORKSHOP_START_STOCK, WORKSHOP_CENTERS, GROUND_LEVEL } = require('../dist/tests/sharedTypes.cjs');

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

// Workshop income that needs no miner. Bots never mine, so a bot-heavy team used
// to stall at its opening stock and the bench, jeeps and nests all stopped
// mattering. The HQ trickle pays a little every second of a live round, and a
// capture pays the scoring team blocks on top of the point.
//
// These drive the real ServerGame clock and message path.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
process.env.SERVER_BOT_COUNT = '0';
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const {
  WORKSHOP_CAPACITY, WORKSHOP_TRICKLE_PER_SECOND, CAPTURE_BLOCK_REWARD,
  emplacementSpec, benchPosition, BLUE_FLAG_POS,
} = require('../dist/tests/sharedTypes.cjs');

/** A live round with one player standing at their bench and the given stock. */
function setup(stock = 0, team = 'blue') {
  const frames = [];
  const game = new ServerGame();
  game.roundPhase = 'live';
  const id = game.addPlayer({ send: (data) => frames.push(JSON.parse(data)), isOpen: () => true, close: () => {} }, '127.0.0.1');
  game.handleMessage(id, { type: 'join', team });
  const player = game.players.get(id);
  player.position = { ...benchPosition(game.getWorkshops()[team].position) };
  game.workshopStock[team] = stock;
  return { game, id, player, frames };
}

const advance = (game, seconds, step = 0.5) => {
  for (let t = 0; t < seconds; t += step) game.update(step);
};

test('a workshop earns a trickle with nobody mining', () => {
  const { game } = setup(0);
  advance(game, 10, 1); // whole-second steps keep the fractions exact

  assert.equal(game.workshopStock.blue, 4, `0.4 blocks/s for 10s is 4 blocks (rate ${WORKSHOP_TRICKLE_PER_SECOND})`);
});

test('the trickle stops at the workshop capacity', () => {
  const { game } = setup(WORKSHOP_CAPACITY - 1);
  advance(game, 30);

  assert.equal(game.workshopStock.blue, WORKSHOP_CAPACITY, 'income fills the workshop and no further');
  advance(game, 10);
  assert.equal(game.workshopStock.blue, WORKSHOP_CAPACITY, 'and it cannot overflow');
});

test('no trickle during the intermission', () => {
  const { game } = setup(10);
  game.roundPhase = 'intermission';
  game.intermissionTimeLeft = 500; // keep the next round from starting mid-test
  advance(game, 20);

  assert.equal(game.workshopStock.blue, 10, 'income only runs while a round is live');
});

test('a capture pays the scoring team blocks', () => {
  const { game, id, player, frames } = setup(0);
  player.carryingFlag = true;
  game.redFlagCarrier = id;
  game.redFlagAtBase = false;
  player.position = { x: 0, y: 0, z: BLUE_FLAG_POS.z }; // the home stand

  game.handleMessage(id, { type: 'captureFlag', team: 'blue' });

  assert.equal(game.captures.blue, 1, 'the capture still scores');
  assert.equal(game.workshopStock.blue, CAPTURE_BLOCK_REWARD, 'and it pays the team stock');
  assert.ok(
    frames.some((f) => f.type === 'emplacementMessage' && /\+40 workshop blocks/.test(f.message)),
    `expected the block reward message, got: ${frames.filter((f) => f.type === 'emplacementMessage').map((f) => f.message).join(', ')}`,
  );
});

test('a team with no miner can still craft its next MG nest', () => {
  // Three minutes of nothing but the HQ trickle: no deposits, no bots mining.
  // That has to be enough for the build the bench exists for (70 blocks).
  const { game, id } = setup(0);
  const nest = emplacementSpec('mgNest');
  advance(game, 180);

  assert.ok(game.workshopStock.blue >= nest.cost,
    `expected at least ${nest.cost} blocks from the trickle, got ${game.workshopStock.blue}`);

  game.handleMessage(id, { type: 'craftBlueprint', kind: 'mgNest', slot: 0 });
  assert.deepEqual(game.craftedBlueprints.get(id), ['mgNest', null, null],
    'the bench sells the nest on trickle income alone');
});

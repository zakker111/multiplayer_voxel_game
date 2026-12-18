// Round telemetry: every flag pickup becomes a carry record with its start and
// end on the round clock, the deepest point the carrier reached (0 = enemy flag,
// 1 = home) and what ended it. A round that scores nothing has to leave evidence
// of why, so these drive the real pickup, capture, death and round-end paths.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
process.env.SERVER_BOT_COUNT = '0';
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const types = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
types.applyWorldSize(types.DEFAULT_WORLD_SIZE);

/** A live round with one blue player, no bots. */
function setup() {
  const game = new ServerGame();
  game.roundPhase = 'live';
  const frames = [];
  const id = game.addPlayer({ send: (data) => frames.push(JSON.parse(data)), isOpen: () => true, close: () => {} }, '127.0.0.1');
  game.handleMessage(id, { type: 'join', team: 'blue' });
  const player = game.players.get(id);
  player.isDead = false;
  return { game, id, player, frames };
}

/** Stand on the red flag stand and take it. */
function takeFlag(game, id, player) {
  player.position = { x: types.RED_FLAG_POS.x, y: 10, z: types.RED_FLAG_POS.z };
  game.handleMessage(id, { type: 'pickupFlag' });
}

test('a capture records the carry, its clock and its progress', () => {
  const { game, id, player } = setup();
  takeFlag(game, id, player);

  const open = game.getRoundTelemetry();
  assert.equal(open.carries.length, 1, 'the pickup opens a carry');
  assert.equal(open.carries[0].outcome, 'carried');
  assert.ok(open.carries[0].startProgress < 0.05, 'the carry starts at the enemy flag');

  // Carry it home over a few seconds of round clock, then score.
  player.position = { x: 0, y: 10, z: (types.RED_FLAG_POS.z + types.BLUE_FLAG_POS.z) / 2 };
  game.update(0.2);
  player.position = { x: types.BLUE_FLAG_POS.x, y: 10, z: types.BLUE_FLAG_POS.z };
  game.update(0.2);

  const telemetry = game.getRoundTelemetry();
  const carry = telemetry.carries[0];
  assert.equal(telemetry.captures.blue, 1, 'the capture still scores');
  assert.equal(carry.outcome, 'captured');
  assert.ok(carry.carrySeconds > 0, 'the time to capture is recorded');
  assert.ok(carry.bestProgress > 0.5, `best progress ${carry.bestProgress}`);
  assert.ok(Math.abs(carry.endProgress - 1) < 0.001, 'it ends at home');
  assert.deepEqual(telemetry.touches, { red: 0, blue: 1 });
});

test('a carrier killed mid-route records where it died', () => {
  const { game, id, player } = setup();
  takeFlag(game, id, player);

  // Halfway home, then killed.
  player.position = { x: 0, y: 10, z: 0 };
  game.update(0.2);
  game.handlePlayerDeath(id);

  const telemetry = game.getRoundTelemetry();
  const carry = telemetry.carries[0];
  assert.equal(carry.outcome, 'died');
  assert.ok(carry.bestProgress > 0.35 && carry.bestProgress < 0.65,
    `died around halfway, got ${carry.bestProgress}`);
  assert.deepEqual(carry.endPosition, { x: 0, z: 0 }, 'the death spot is recorded');
  assert.ok(carry.carrySeconds >= 0, 'and how long the run lasted');
  assert.equal(player.carryingFlag, false, 'the flag still drops as before');
});

test('a carry still open when the clock runs out is closed as roundEnded', () => {
  const { game, id, player } = setup();
  takeFlag(game, id, player);
  player.position = { x: 0, y: 10, z: 20 };
  game.update(0.2);

  game.endRound();

  const telemetry = game.roundTelemetryHistory.at(-1);
  assert.ok(telemetry, 'the round is kept for the balance probes');
  assert.equal(telemetry.carries.length, 1);
  assert.equal(telemetry.carries[0].outcome, 'roundEnded');
  assert.equal(telemetry.round, 1);

  // The kept round survives the reset; the next round starts with a clean slate.
  game.startNextRound();
  assert.equal(game.roundTelemetryHistory.at(-1)?.round, 1, 'history still holds the finished round');
  assert.equal(game.getRoundTelemetry().carries.length, 0, 'the new round starts empty');
});

test('touches without a carry are still counted', () => {
  const { game, id, player } = setup();
  // A red player grabbing the blue flag: the other side of the same tally.
  const redId = game.addPlayer({ send: () => {}, isOpen: () => true }, '127.0.0.2');
  game.handleMessage(redId, { type: 'join', team: 'red' });
  const red = game.players.get(redId);
  red.isDead = false;
  red.position = { x: types.BLUE_FLAG_POS.x, y: 10, z: types.BLUE_FLAG_POS.z };
  game.handleMessage(redId, { type: 'pickupFlag' });

  assert.deepEqual(game.getRoundTelemetry().touches, { red: 1, blue: 0 });
  assert.equal(game.getRoundTelemetry().carries[0].team, 'red');
  assert.equal(player.carryingFlag, false);
});

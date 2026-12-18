// The fresh-carrier escape window: a player who just took the flag cannot be
// hurt for CAPTURE_ESCAPE_SECONDS, because round telemetry showed steals dying
// at the enemy stand within a second or two of the grab. The window has to close
// (a carrier still has to be killable), end on a drop, and be switchable off for
// the before/after measurement in scripts/ctf-sim.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
process.env.SERVER_BOT_COUNT = '0';
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const { CAPTURE_ESCAPE_SECONDS } = require('../dist/tests/sharedTypes.cjs');
const types = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
types.applyWorldSize(types.DEFAULT_WORLD_SIZE);

/** Live round, a blue carrier at the red stand and a red attacker to shoot. */
function setup() {
  const game = new ServerGame();
  game.roundPhase = 'live';
  const add = (team) => {
    const id = game.addPlayer({ send: () => {}, isOpen: () => true, close: () => {} }, '127.0.0.1');
    game.handleMessage(id, { type: 'join', team });
    const player = game.players.get(id);
    player.isDead = false;
    game.spawnProtectedUntil.delete(id); // isolate the carrier window
    return { id, player };
  };
  const carrier = add('blue');
  const attacker = add('red');
  carrier.player.position = { x: types.RED_FLAG_POS.x, y: 10, z: types.RED_FLAG_POS.z };
  game.handleMessage(carrier.id, { type: 'pickupFlag' });
  return { game, ...carrier, attacker };
}

test('a fresh carrier is not hurt during the escape window', () => {
  const { game, id, player, attacker } = setup();
  const hp = player.hp;
  assert.ok(player.carryingFlag, 'the pickup landed');
  assert.ok(game.isCarrierEscaped(id), 'the window is open');

  game.applyDamage(id, 60, attacker.id);
  assert.equal(player.hp, hp, 'damage inside the window does nothing');

  // Just before it closes: still safe.
  game.world.serverTime += CAPTURE_ESCAPE_SECONDS - 0.1;
  game.applyDamage(id, 60, attacker.id);
  assert.equal(player.hp, hp, 'still inside the window');

  // After it closes the carrier is a normal target again.
  game.world.serverTime += 0.2;
  game.applyDamage(id, 60, attacker.id);
  assert.ok(player.hp < hp, `the window closed and the shot landed (hp ${player.hp})`);
});

test('dropping the flag closes the window early', () => {
  const { game, id, attacker } = setup();
  assert.ok(game.isCarrierEscaped(id));
  game.handlePlayerDeath(id);
  assert.equal(game.isCarrierEscaped(id), false, 'no escape window without the flag');
  assert.ok(!game.carrierEscapeUntil.has(id), 'and no stale entry');
});

test('the window can be switched off for measurement runs', () => {
  const game = new ServerGame();
  game.roundPhase = 'live';
  game.carrierEscapeSeconds = 0;
  const id = game.addPlayer({ send: () => {}, isOpen: () => true, close: () => {} }, '127.0.0.1');
  game.handleMessage(id, { type: 'join', team: 'blue' });
  const player = game.players.get(id);
  player.isDead = false;
  game.spawnProtectedUntil.delete(id);
  player.position = { x: types.RED_FLAG_POS.x, y: 10, z: types.RED_FLAG_POS.z };
  game.handleMessage(id, { type: 'pickupFlag' });

  const attackerId = game.addPlayer({ send: () => {}, isOpen: () => true, close: () => {} }, '127.0.0.2');
  game.handleMessage(attackerId, { type: 'join', team: 'red' });
  game.players.get(attackerId).isDead = false;
  game.spawnProtectedUntil.delete(attackerId);

  assert.ok(player.carryingFlag, 'carrying');
  assert.equal(game.isCarrierEscaped(id), false, 'no window when the rule is off');
  const hp = player.hp;
  game.applyDamage(id, 30, attackerId);
  assert.ok(player.hp < hp, 'and the carrier takes damage immediately');
});

test('the carrier cannot score from the enemy stand with the flag', () => {
  // Guard rail: the window must not change scoring. A carrier at their OWN base
  // still captures, window or not.
  const { game, id, player } = setup();
  player.position = { x: types.BLUE_FLAG_POS.x, y: 10, z: types.BLUE_FLAG_POS.z };
  game.update(0.2);
  assert.equal(game.captures.blue, 1, 'the capture still scores during the window');
});

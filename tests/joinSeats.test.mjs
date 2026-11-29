// Human seat cap: `maxPlayers` counts players, never bots.
process.env.SERVER_BOT_COUNT = '2';
process.env.MAX_PLAYERS = '1';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');

const conn = (frames) => ({
  send: (data) => frames.push(typeof data === 'string' ? JSON.parse(data) : data),
  isOpen: () => true,
  close: () => {},
});

test('a join past maxPlayers is refused with a readable reason', () => {
  const game = new ServerGame();
  const first = [];
  const second = [];
  const a = game.addPlayer(conn(first), '10.0.0.1');
  game.handleMessage(a, { type: 'join', team: 'blue', name: 'First' });
  assert.ok(first.some((frame) => frame.type === 'joined'), 'the first human is seated');

  const b = game.addPlayer(conn(second), '10.0.0.2');
  game.handleMessage(b, { type: 'join', team: 'red', name: 'Second' });

  const kick = second.find((frame) => frame.type === 'kicked');
  assert.ok(kick, 'the second human is disconnected');
  assert.match(kick.reason, /Server full \(1\/1\)/);
  assert.equal(game.getRosterCounts().humans, 1);
});

test('bots fill the roster without taking a human seat', () => {
  const game = new ServerGame();
  assert.equal(game.getRosterCounts().bots, 4, '2 per team from SERVER_BOT_COUNT');
  const frames = [];
  const id = game.addPlayer(conn(frames), '10.0.0.3');
  game.handleMessage(id, { type: 'join', team: 'blue', name: 'Only' });
  assert.ok(frames.some((frame) => frame.type === 'joined'));
  assert.equal(game.getRosterCounts().humans, 1);
});

test('leaving frees the seat for the next player', () => {
  const game = new ServerGame();
  const a = game.addPlayer(conn([]), '10.0.0.4');
  game.handleMessage(a, { type: 'join', team: 'blue', name: 'Leaver' });
  game.removePlayer(a);

  const frames = [];
  const b = game.addPlayer(conn(frames), '10.0.0.5');
  game.handleMessage(b, { type: 'join', team: 'blue', name: 'Next' });
  assert.ok(frames.some((frame) => frame.type === 'joined'));
  assert.equal(game.getRosterCounts().humans, 1);
});

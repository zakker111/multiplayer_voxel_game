// Private server: the join carries a password, and a wrong one is refused with
// a reason the lobby client can show.
process.env.SERVER_BOT_COUNT = '0';
process.env.SERVER_PRIVATE = '1';
process.env.SERVER_PASSWORD = 'swordfish';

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

const attempt = (joinPayload) => {
  const game = new ServerGame();
  const frames = [];
  const id = game.addPlayer(conn(frames), '10.0.1.1');
  game.handleMessage(id, { type: 'join', team: 'blue', name: 'Tester', ...joinPayload });
  return { game, frames };
};

test('a wrong password is refused as private', () => {
  const { game, frames } = attempt({ password: 'wrong' });
  const kick = frames.find((frame) => frame.type === 'kicked');
  assert.ok(kick);
  assert.match(kick.reason, /private/);
  assert.equal(game.getRosterCounts().humans, 0, 'a refused client takes no seat');
  assert.ok(!frames.some((frame) => frame.type === 'joined'));
});

test('a missing password is refused too', () => {
  const { frames } = attempt({});
  const kick = frames.find((frame) => frame.type === 'kicked');
  assert.ok(kick);
  assert.match(kick.reason, /private/);
});

test('a non-string password is treated as wrong, not as a crash', () => {
  const { frames } = attempt({ password: { evil: true } });
  assert.ok(frames.some((frame) => frame.type === 'kicked'));
});

test('the right password joins', () => {
  const { game, frames } = attempt({ password: 'swordfish' });
  assert.ok(frames.some((frame) => frame.type === 'joined'));
  assert.ok(!frames.some((frame) => frame.type === 'kicked'));
  assert.equal(game.getRosterCounts().humans, 1);
});

test('a prefix of the password is not the password', () => {
  const { frames } = attempt({ password: 'sword' });
  assert.ok(frames.some((frame) => frame.type === 'kicked'));
});

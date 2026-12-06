// The arena is generated from the host's map size, not a hardcoded 640.
// Separate test file so the environment is set before the server bundle loads.
import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

process.env.SERVER_MAP_SIZE = '960';
process.env.SERVER_BOT_COUNT = '0';
const { ServerGame } = require('../dist/tests/serverGame.cjs');

const conn = (frames) => ({
  send: (data) => frames.push(typeof data === 'string' ? JSON.parse(data) : data),
  isOpen: () => true,
  close: () => {},
});

const join = (payload) => {
  const game = new ServerGame();
  const frames = [];
  const id = game.addPlayer(conn(frames), '10.0.2.1');
  game.handleMessage(id, { type: 'join', team: 'blue', name: 'Tester', ...payload });
  return { game, frames };
};

test('the server generates the arena size from SERVER_MAP_SIZE', () => {
  const game = new ServerGame();
  // x=400 is outside the default ±320 map but ordinary terrain on a 960 map.
  assert.equal(game.world.isSolid(400, 8, 0), true);
  // ±480 is the edge of a 960 map.
  assert.equal(game.world.isSolid(500, 8, 0), false);
  // The workshop layout scales with the arena (560 * 1.5, 231 * 1.5).
  assert.equal(game.getWorkshops().blue.position.x, 84);
  assert.equal(game.getWorkshops().blue.position.z, -346);
});

test('a client that built a different arena is refused with both sizes and takes no seat', () => {
  const { game, frames } = join({ mapSize: 640 });
  const kick = frames.find((frame) => frame.type === 'kicked');
  assert.ok(kick, 'the join is stopped');
  assert.match(kick.reason, /Arena size mismatch/);
  assert.match(kick.reason, /960/);
  assert.match(kick.reason, /640/);
  assert.ok(!frames.some((frame) => frame.type === 'joined'));
  assert.equal(game.getRosterCounts().humans, 0, 'a mismatched client never takes a seat');
});

test('an old client that reports no size is refused on a resized host', () => {
  const { frames } = join({});
  const kick = frames.find((frame) => frame.type === 'kicked');
  assert.ok(kick, 'the missing size is not assumed to match');
  assert.match(kick.reason, /old client/);
  assert.match(kick.reason, /960/);
});

test('a client that built the matching arena joins', () => {
  const { game, frames } = join({ mapSize: 960 });
  assert.ok(frames.some((frame) => frame.type === 'joined'));
  assert.ok(!frames.some((frame) => frame.type === 'kicked'));
  assert.equal(game.getRosterCounts().humans, 1);
});

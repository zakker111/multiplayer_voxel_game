// A connection that has not joined is a session, not a body: it must not be
// listed for ops, shipped in another client's init roster, or streamed as a
// playerUpdated, and the HUD's "Live: N Players" must not see it either.
process.env.SERVER_BOT_COUNT = '2';
delete process.env.MAX_PLAYERS;

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const sharedLayout = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
sharedLayout.applyWorldSize(sharedLayout.DEFAULT_WORLD_SIZE);
const { BLUE_SPAWN_Z_MIN, BLUE_SPAWN_Z_MAX } = sharedLayout;

const conn = (frames) => ({
  send: (data) => frames.push(typeof data === 'string' ? JSON.parse(data) : data),
  isOpen: () => true,
  close: () => {},
});

test('an unjoined connection is invisible until it takes a seat', () => {
  const game = new ServerGame();
  const seatedFrames = [];
  const seated = game.addPlayer(conn(seatedFrames), '10.1.0.2');
  game.handleMessage(seated, { type: 'join', team: 'blue', name: 'Seated' });
  // Park the seated body mid-band so this test measures the roster rule, not
  // the distance between two random spawns.
  const seatedBody = game.players.get(seated).position;
  seatedBody.x = 0;
  seatedBody.z = (BLUE_SPAWN_Z_MIN + BLUE_SPAWN_Z_MAX) / 2;
  assert.equal(game.listPlayers().length, 1, 'only the seated human is listed');
  seatedFrames.length = 0; // everything below is about what the idle tab causes

  // A browser tab that connects but never sends join.
  const idleFrames = [];
  const idle = game.addPlayer(conn(idleFrames), '10.1.0.1');
  const idleInit = idleFrames.find((frame) => frame.type === 'init');
  assert.ok(idleInit, 'the idle tab still gets its init');
  assert.ok(
    idleInit.players.some((p) => p.id === seated),
    'the idle tab sees the bodies that are actually in the match',
  );
  assert.equal(idleInit.playerHidden, true,
    'init advertises that distance culling uses playerHidden, not playerLeft');

  // Ops must not see an 'unnamed' body, and the roster (which already counted
  // seated humans only) must stay unchanged.
  assert.deepEqual(game.listPlayers().map((p) => p.id), [seated], '/api/admin/players lists no ghost');
  assert.equal(game.getRosterCounts().humans, 1);
  assert.equal(game.getRosterCounts().total, game.getRosterCounts().bots + 1, 'roster count is the seated body');
});

test('the per-tick state stream never carries an unjoined body', () => {
  const game = new ServerGame();
  const seatedFrames = [];
  const seated = game.addPlayer(conn(seatedFrames), '10.2.0.2');
  game.handleMessage(seated, { type: 'join', team: 'blue', name: 'Seated' });
  seatedFrames.length = 0;

  const idleFrames = [];
  const idle = game.addPlayer(conn(idleFrames), '10.2.0.1');
  game.broadcastState();
  assert.equal(
    seatedFrames.filter((f) => f.type === 'playerUpdated' && f.playerId === idle).length,
    0,
    'a client already in the match is never told about the idle body',
  );

  // Positive control: a join is a roster event and reaches every client, even
  // one across the map, so it can attribute that body. Only the per-tick stream
  // is limited by interest radius (tests/serverInterest.test.mjs).
  game.handleMessage(idle, { type: 'join', team: 'red', name: 'Late' });
  assert.equal(
    seatedFrames.filter((f) => f.type === 'playerJoined' && f.playerId === idle).length,
    1,
    'the join is announced wherever the body stands',
  );
  assert.equal(
    seatedFrames.filter((f) => f.type === 'playerUpdated' && f.playerId === idle).length,
    0,
    'but a far body is not streamed',
  );

  // Walk it into range: now it streams, which is how a client learns of it.
  const lateBody = game.players.get(idle).position;
  const seatedBody = game.players.get(seated).position;
  lateBody.x = seatedBody.x + 5;
  lateBody.z = seatedBody.z;
  seatedFrames.length = 0;
  game.broadcastState();
  assert.ok(
    seatedFrames.some((f) => f.type === 'playerUpdated' && f.playerId === idle),
    'once seated the body streams like any other',
  );
  assert.deepEqual(game.listPlayers().map((p) => p.name).sort(), ['Late', 'Seated']);
});

test('a later joiner is not handed an idle body from the init snapshot', () => {
  const game = new ServerGame();
  const idleFrames = [];
  const idle = game.addPlayer(conn(idleFrames), '10.3.0.1');

  const lateFrames = [];
  game.addPlayer(conn(lateFrames), '10.3.0.2');
  const lateInit = lateFrames.find((frame) => frame.type === 'init');
  assert.ok(lateInit, 'the late connection gets its init');
  assert.ok(
    !lateInit.players.some((p) => p.id === idle),
    'an unjoined connection is not in another client\'s init roster',
  );

  // The idle tab is still connected, so it keeps receiving the world; it just
  // is not part of anyone's roster.
  assert.equal(game.listPlayers().length, 0);
});

test('an unjoined lobby body is not a target, obstacle or damage victim', () => {
  const game = new ServerGame();
  const idle = game.addPlayer(conn([]), '10.4.0.1');
  const idlePlayer = game.players.get(idle);
  idlePlayer.position = { x: 100, y: 20, z: 100 };

  const ctx = game.getBotContext();
  assert.equal(ctx.targets.some((t) => t.id === idle), false, 'not a bot target');
  assert.equal(
    game.shellObstacles().some((o) => o.kind === 'body' && o.position.x === 100 && o.position.z === 100),
    false,
    'not a shell obstacle',
  );
  const hp = idlePlayer.hp;
  game.applyDamage(idle, 50, 'nobody');
  assert.equal(idlePlayer.hp, hp, 'unjoined body cannot be damaged');
});

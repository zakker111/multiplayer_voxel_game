// What a client is actually sent each tick: bodies inside its interest radius,
// deltas once it has a full state, a playerHidden when a body drops out of range,
// and a full state on every keyframe. These are the rules the bandwidth numbers
// rest on, so they are pinned against the real ServerGame rather than a model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

process.env.SERVER_BOT_COUNT = process.env.SERVER_BOT_COUNT || '4';
const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const sharedLayout = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
sharedLayout.applyWorldSize(sharedLayout.DEFAULT_WORLD_SIZE);
const { INTEREST_RADIUS } = sharedLayout;

const STEP = 1 / 20;

/** A fresh match with a warm roster, plus the roster ids in spawn order. */
function match() {
  const game = new ServerGame();
  for (let i = 0; i < 20; i++) game.update(STEP);
  const roster = [...game.players.entries()].filter(([, player]) => typeof player.getState === 'function');
  assert.ok(roster.length >= 4, `expected a roster, got ${roster.length}`);
  return { game, ids: roster.map(([id]) => id) };
}

/** Park the roster in a tight grid, so a test is about the wire rule and not
 *  about how far apart two random spawns happened to be. */
function park(game, ids) {
  ids.forEach((id, index) => {
    const body = game.players.get(id).position;
    body.x = (index % 3) * 4;
    body.z = Math.floor(index / 3) * 4;
  });
}

const parse = (messages) => messages.map((message) => JSON.parse(message));
const updates = (messages, playerId) => parse(messages).filter((m) => m.type === 'playerUpdated' && m.playerId === playerId);

test('the first tick sends full states and an unchanged tick sends nothing', () => {
  const { game, ids } = match();
  park(game, ids);
  const [viewer, other] = ids;

  const first = updates(game.tickMessagesFor(viewer), other);
  assert.equal(first.length, 1, 'the body is sent once');
  assert.ok(first[0].state.position, 'a first send carries the whole state');
  assert.equal(typeof first[0].state.hp, 'number');

  assert.equal(game.tickMessagesFor(viewer).length, 0, 'nothing changed, so nothing is sent');
});

test('a body that only moved sends only its position', () => {
  const { game, ids } = match();
  park(game, ids);
  const [viewer, other] = ids;
  game.tickMessagesFor(viewer); // establish the baseline full state

  game.players.get(other).position.x += 1;
  const sent = updates(game.tickMessagesFor(viewer), other);
  assert.equal(sent.length, 1);
  assert.deepEqual(Object.keys(sent[0].state), ['position'], `sent ${JSON.stringify(sent[0].state)}`);
  assert.equal(sent[0].state.position.x, game.players.get(other).position.x);
});

test('a body outside the interest radius is dropped once and announced', () => {
  const { game, ids } = match();
  const [viewer, other] = ids;
  const viewerPlayer = game.players.get(viewer);
  const otherPlayer = game.players.get(other);

  otherPlayer.position.x = viewerPlayer.position.x + 10;
  otherPlayer.position.z = viewerPlayer.position.z;
  assert.equal(updates(game.tickMessagesFor(viewer), other).length, 1, 'in range to start with');

  const rosterBefore = game.getRosterCounts().total;
  otherPlayer.position.x = viewerPlayer.position.x + INTEREST_RADIUS + 20;
  const leaving = parse(game.tickMessagesFor(viewer));
  assert.equal(game.getRosterCounts().total, rosterBefore,
    'a hidden body is still in the match, so the scoreboard roster does not lose it');
  const hidden = leaving.filter((m) => m.type === 'playerHidden' && m.playerId === other);
  assert.equal(hidden.length, 1, 'the client is told the ghost is off screen');
  assert.equal(leaving.filter((m) => m.type === 'playerLeft').length, 0,
    'going out of range is not leaving the match: the scoreboard keeps the row');
  assert.equal(leaving.filter((m) => m.type === 'playerUpdated' && m.playerId === other).length, 0);
  assert.equal(
    parse(game.tickMessagesFor(viewer)).filter((m) => m.type === 'playerHidden' && m.playerId === other).length,
    0,
    'the hide is sent once, not every tick',
  );

  otherPlayer.position.x = viewerPlayer.position.x + 5;
  const returning = updates(game.tickMessagesFor(viewer), other);
  assert.equal(returning.length, 1);
  assert.ok(returning[0].state.position, 'coming back in range is a full state, not a delta');
});

test('a keyframe carries full states again', () => {
  const { game, ids } = match();
  park(game, ids);
  const [viewer, other] = ids;
  game.tickMessagesFor(viewer);
  game.players.get(other).position.x += 0.5;

  const keyframe = updates(game.tickMessagesFor(viewer, true), other);
  assert.equal(keyframe.length, 1);
  assert.equal(typeof keyframe[0].state.hp, 'number', 'a keyframe restates every field');
  assert.ok(keyframe[0].state.team);
});

test('interest filtering keeps a client from receiving the whole roster', () => {
  const { game, ids } = match();
  // Two groups past opposite edges of one interest radius: nobody sees the
  // other group. (Offset from the radius, not a fixed 300 m, which now fits.)
  ids.forEach((id, index) => {
    const body = game.players.get(id).position;
    body.x = index % 2 === 0 ? 0 : INTEREST_RADIUS + 60;
    body.z = 0;
  });
  const perClient = ids.map((id) => game.tickMessagesFor(id).map((m) => JSON.parse(m)));
  // Only the group a client stands in streams. The far group is not silent,
  // though: each far body gets one `playerHidden`, because `init` told the
  // client that body exists and a client must not draw it frozen at its spawn.
  const streamed = perClient.map((list) => list.filter((m) => m.type === 'playerUpdated').length);
  assert.ok(streamed.every((count) => count < ids.length - 1), `a client streamed every body: ${streamed}`);
  const hidden = perClient.map((list) => list.filter((m) => m.type === 'playerHidden').length);
  assert.ok(hidden.every((count) => count === ids.length / 2), `every far body is hidden once: ${hidden}`);
});

test('a body that never streamed is hidden on the first tick', () => {
  // `init` and `playerJoined` tell a client about every roster body, however
  // far away, so a body outside the radius has a mesh on that client before
  // any state arrives. Without a `playerHidden` it stood frozen at its spawn
  // for the whole match (the invisible-bot report); the hide must come once,
  // not on every tick.
  const { game, ids } = match();
  const [viewer, far] = ids;
  const viewerBody = game.players.get(viewer).position;
  viewerBody.x = 0;
  viewerBody.z = 0;
  const farBody = game.players.get(far).position;
  farBody.x = INTEREST_RADIUS + 120;
  farBody.z = 0;

  const first = parse(game.tickMessagesFor(viewer));
  assert.equal(first.filter((m) => m.type === 'playerUpdated' && m.playerId === far).length, 0,
    'no state is streamed for a body out of range');
  assert.equal(first.filter((m) => m.type === 'playerHidden' && m.playerId === far).length, 1,
    'the far body is hidden once, so it cannot stand frozen');

  const second = parse(game.tickMessagesFor(viewer));
  assert.equal(second.filter((m) => m.type === 'playerHidden' && m.playerId === far).length, 0,
    'the hide is not repeated every tick');

  // Back inside the radius: a full state returns, and the hide comes again
  // only after it leaves.
  farBody.x = 10;
  const back = parse(game.tickMessagesFor(viewer));
  assert.equal(back.filter((m) => m.type === 'playerUpdated' && m.playerId === far).length, 1,
    'a returning body streams a full state');
  farBody.x = INTEREST_RADIUS + 120;
  const left = parse(game.tickMessagesFor(viewer));
  assert.equal(left.filter((m) => m.type === 'playerHidden' && m.playerId === far).length, 1,
    'and is hidden again when it goes back out');
});

// A tick update is the picture, not the simulation: the server keeps the exact
// position and the client only needs a millimetre. Rounding there and dropping
// velocity roughly halved the bytes one client receives at 100 bots, which is
// what took it back under the 320 KiB/s budget.
test('a tick update is rounded to 1 mm and carries no velocity', () => {
  const { game, ids } = match();
  park(game, ids);
  const [viewer, other] = ids;
  game.tickMessagesFor(viewer);

  const body = game.players.get(other).position;
  body.x += 1.2345678;
  const sent = updates(game.tickMessagesFor(viewer), other);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].state.position.x, Math.round(body.x * 1000) / 1000,
    'the wire copy is rounded to the millimetre');
  assert.equal(sent[0].state.velocity, undefined, 'velocity is not on the tick wire');
  assert.ok(JSON.stringify(sent[0]).length < 160,
    `one moving body's update stayed small: ${JSON.stringify(sent[0])}`);

  // A move below the wire precision is not news the client can use.
  body.y += 0.0004;
  assert.equal(updates(game.tickMessagesFor(viewer), other).length, 0,
    'a sub-millimetre move sends nothing');
});

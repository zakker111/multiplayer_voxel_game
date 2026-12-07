// Spotting-post HUD coverage: ground distance, view-relative bearing, and
// picking this team's single post out of the emplacement list.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { spotPostCoverage, spotContactRanges } = require('../dist/tests/spotting.cjs');
const { Game } = require('../dist/tests/gameRound.cjs');

const at = (x, y, z) => ({ x, y, z });
const post = (team, x, z, kind = 'spottingPost', y = 8.5) => ({ kind, team, position: at(x, y, z) });
/** Looking toward -z; +x is then the player's right. */
const FORWARD = { x: 0, z: -1 };

test('coverage uses ground distance and view-relative bearing', () => {
  const coverage = spotPostCoverage(
    [post('blue', 13, -24, 'spottingPost', 999)],
    'blue',
    at(10, 6.5, -20),
    FORWARD,
  );
  assert.ok(coverage);
  assert.equal(coverage.distance, 5, 'height is ignored (3-4-5 ground triangle)');
  assert.equal(coverage.bearing, 37, 'post is ahead and to the right');
});

test('bearing is 0 ahead, +90 right, -90 left and 180 behind', () => {
  const bearingTo = (x, z) => spotPostCoverage(
    [post('blue', x, z)],
    'blue',
    at(0, 6.5, 0),
    FORWARD,
  ).bearing;
  assert.equal(bearingTo(0, -10), 0);
  assert.equal(bearingTo(10, 0), 90);
  assert.equal(bearingTo(-10, 0), -90);
  assert.equal(bearingTo(0, 10), 180);
});

test('only the first own spotting post is used; enemies and other builds are ignored', () => {
  const posts = [
    post('red', 0, -5),
    post('blue', 0, -5, 'mgNest'),
    post('blue', 30, 0),
    post('blue', 60, 0),
  ];
  const coverage = spotPostCoverage(posts, 'blue', at(0, 6.5, 0), FORWARD);
  assert.deepEqual(coverage, { distance: 30, bearing: 90 });

  assert.equal(
    spotPostCoverage([post('red', 0, -5), post('blue', 10, 0, 'mgNest')], 'blue', at(0, 6.5, 0), FORWARD),
    null,
    'no own spotting post means no HUD coverage',
  );
});

test('spotted contacts read out as ground ranges, nearest first', () => {
  const contacts = [
    { id: 'far', team: 'red', position: at(0, 0, -30) },
    { id: 'near', team: 'blue', position: at(3, 40, 4) },
    { id: 'mid', team: 'red', position: at(-10, 0, 0) },
  ];
  assert.deepEqual(spotContactRanges(contacts, at(0, 6.5, 0)), [
    { id: 'near', team: 'blue', distance: 5 },
    { id: 'mid', team: 'red', distance: 10 },
    { id: 'far', team: 'red', distance: 30 },
  ], 'height is ignored and the list is sorted for the gunner');
  assert.deepEqual(spotContactRanges([], at(0, 6.5, 0)), [], 'no contacts, no ranges');
});

/** A live blue post at the origin with one enemy of each distance around it. */
function offlinePost(wreck = false) {
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    playerTeam: 'blue',
    player: { position: at(0, 6.5, 0) },
    localEmplacements: [{ kind: 'spottingPost', team: 'blue', hp: 200, wreck, position: at(0, 0, 0) }],
    bots: [
      { name: 'close', team: 'red', isDead: false, position: at(4, 0, 3) },
      { name: 'far', team: 'red', isDead: false, position: at(0, 0, -30) },
      { name: 'outside', team: 'red', isDead: false, position: at(60, 0, 0) },
      { name: 'mate', team: 'blue', isDead: false, position: at(1, 0, 0) },
      { name: 'corpse', team: 'red', isDead: true, position: at(2, 0, 2) },
    ],
    remotePlayers: new Map(),
  });
  return game;
}

test('Bot Match reads the post’s contacts out to a crewed gun as metres', () => {
  const game = offlinePost();
  const ranges = spotContactRanges(game.localSpotContacts(), game.player.position);
  assert.deepEqual(
    ranges,
    [{ id: 'close', team: 'red', distance: 5 }, { id: 'far', team: 'red', distance: 30 }],
    'enemies inside the post radius only, nearest first, ground distance',
  );
  assert.deepEqual(
    spotContactRanges(offlinePost(true).localSpotContacts(), game.player.position),
    [],
    'a wrecked post spots nothing, so the gunner HUD has no metres to print',
  );
});

test('a wrecked spotting post no longer gives HUD coverage', () => {
  const wrecked = { ...post('blue', 30, 0), wreck: true };
  assert.equal(
    spotPostCoverage([wrecked], 'blue', at(0, 6.5, 0), FORWARD),
    null,
    'a smoking post spots nothing',
  );
  assert.deepEqual(
    spotPostCoverage([wrecked, post('blue', 10, 0)], 'blue', at(0, 6.5, 0), FORWARD),
    { distance: 10, bearing: 90 },
    'a live replacement still provides coverage',
  );
});

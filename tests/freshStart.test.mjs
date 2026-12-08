// A finished round, and a client that reconnects after the server restarted,
// both have to start fresh: nothing from the game just gone should survive into
// the new one. The server half is driven through the real ServerGame. The client
// half is asserted against the init and worldReset handlers, which own the
// session's world, builds and projectiles.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const CLIENT = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');

test('a new round starts with no shell in flight, even with no emplacements', () => {
  const game = new ServerGame();
  assert.equal(game.emplacements.size, 0, 'no emplacement owns this shell');
  game.shells.set('stray', {
    id: 'stray',
    kind: 'cannon',
    team: 'blue',
    ownerId: 'tank_gunner',
    position: { x: 0, y: 10, z: 0 },
    velocity: { x: 0, y: 1, z: 0 },
    firedAt: game.world.serverTime,
  });

  game.startNextRound();

  assert.equal(game.roundNumber, 2);
  assert.equal(
    game.shells.size,
    0,
    'a round fired at the whistle must not land in the fresh map',
  );
});

test('one helper puts the client world back to a fresh state', () => {
  const worldAt = CLIENT.indexOf('private resetWorldState()');
  const sessionAt = CLIENT.indexOf('private resetSessionState()');
  const shellsAt = CLIENT.indexOf('private clearServerShells()');
  assert.ok(worldAt >= 0 && sessionAt > worldAt && shellsAt > sessionAt, 'the helpers sit together');

  const worldBlock = CLIENT.slice(worldAt, sessionAt);
  assert.match(worldBlock, /this\.world\.resetTerrain\(\);/, 'the terrain goes back to the pristine map');
  assert.match(worldBlock, /this\.voxelDebris\.clear\(\);/, 'loose debris goes');
  assert.match(worldBlock, /this\.fallingBlocks\.clear\(\);/, 'falling blocks go');
  assert.match(worldBlock, /this\.clearLocalGrenades\(\);/, 'old grenades are dropped');
  assert.match(worldBlock, /this\.clearServerShells\(\);/, 'old shells are dropped');
  assert.match(worldBlock, /if \(!this\.world\) return;/, 'a harness without a world skips the reset');

  // A new session is that same reset plus the previous session's bodies; it
  // does not repeat the world work or keep its own copies of the guards.
  const sessionBlock = CLIENT.slice(sessionAt, shellsAt);
  assert.match(sessionBlock, /this\.resetWorldState\(\);/, 'the session reset reuses the world reset');
  assert.match(
    sessionBlock,
    /for \(const remote of this\.remotePlayers\.values\(\)\) \{[\s\S]*this\.scene\.remove\(remote\.mesh\);[\s\S]*this\.nameTags\.remove\(remote\.nameTag\);\s*\}/,
    'bodies from the previous server session are removed with their labels',
  );
  assert.match(sessionBlock, /this\.remotePlayers\.clear\(\);/, 'and forgotten');
  assert.doesNotMatch(sessionBlock, /resetTerrain|clearLocalGrenades|clearServerShells/,
    'the world work lives in one place');
});

test('init rebuilds a pristine session before it adopts the new one', () => {
  const initAt = CLIENT.indexOf("onMessage('init'");
  assert.ok(initAt >= 0, 'the init handler exists');
  const resetAt = CLIENT.indexOf('this.resetSessionState();', initAt);
  const adoptAt = CLIENT.indexOf('this.localPlayerId = msg.playerId;', initAt);
  assert.ok(resetAt > initAt, 'init resets the session');
  assert.ok(adoptAt > resetAt, 'the reset happens before the session is adopted');

  // Vehicles and builds are listed by the init snapshot: old ones must go even
  // when the new list is empty, or a restart leaves last session's wrecks and
  // nests standing.
  assert.match(
    CLIENT,
    /this\.applyJeeps\(Array\.isArray\(msg\.jeeps\) \? msg\.jeeps : \[\]\);[\s\S]{0,400}?this\.applyEmplacements\(Array\.isArray\(msg\.emplacements\) \? msg\.emplacements : \[\]\);/,
    'init clears vehicles and builds that the new session does not list',
  );
});

test('a round reset drops the client’s live grenades and shells', () => {
  const resetAt = CLIENT.indexOf("onMessage('worldReset'");
  assert.ok(resetAt >= 0, 'the worldReset handler exists');
  const block = CLIENT.slice(resetAt, CLIENT.indexOf('});', resetAt));
  assert.match(block, /this\.resetWorldState\(\);/, 'the round reuses the same world reset');
  assert.match(CLIENT, /private clearServerShells\(\): void \{/, 'shells are disposed, not orphaned');
});

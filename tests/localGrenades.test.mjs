// Dev Mode's frag grenade: the flight, fuse and blast code the client runs,
// driven headlessly with a flat world and recording damage handlers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { stepOfflineGrenades, botMayThrowGrenade } = require('../dist/tests/localGrenades.cjs');
const {
  GRENADE_BLAST_DAMAGE, GRENADE_BLAST_RADIUS, GRENADE_CRATER_POWER,
  GRENADE_PER_LIFE, CANNON_BLAST_DAMAGE, grenadesForMode,
} = require('../dist/tests/sharedTypes.cjs');

const flatWorld = { getGroundHeight: () => 0 };
const noObstacles = [];

const grenade = (overrides = {}) => ({
  id: 'g',
  team: 'blue',
  owner: 'you',
  position: { x: 0, y: 0.5, z: 0 },
  velocity: { x: 0, y: 0, z: 0 },
  thrownAt: 0,
  ...overrides,
});

function recorder() {
  const hits = { bots: [], jeeps: [], builds: [], players: [], explosions: [] };
  const handlers = {
    damageBot: (_grenade, bot, damage) => hits.bots.push({ bot, damage }),
    damageJeep: (_grenade, jeep, damage) => hits.jeeps.push({ jeep, damage }),
    damageBuild: (_grenade, build, damage) => hits.builds.push({ build, damage }),
    damagePlayer: (_grenade, player, damage) => hits.players.push({ player, damage }),
    onExplode: (_grenade, impact, radius) => hits.explosions.push({ impact, radius }),
  };
  return { hits, handlers };
}

test('a thrown grenade follows gravity and bounces off the ground', () => {
  const flying = grenade({ position: { x: 0, y: 2, z: 0 }, velocity: { x: 5, y: 0, z: 0 } });
  stepOfflineGrenades([flying], 0.2, flatWorld, noObstacles, 0.2, {
    bots: [], jeeps: [], builds: [], player: null, playerTeam: 'blue',
  }, recorder().handlers);
  assert.ok(flying.position.x > 0.5, 'the throw travels forward');
  assert.ok(flying.position.y < 2, 'gravity pulls it down');
  assert.equal(flying.velocity.y < 0, true);

  const bouncing = grenade({ position: { x: 0, y: 0.5, z: 0 }, velocity: { x: 0, y: -5, z: 0 } });
  stepOfflineGrenades([bouncing], 0.1, flatWorld, noObstacles, 0.1, {
    bots: [], jeeps: [], builds: [], player: null, playerTeam: 'blue',
  }, recorder().handlers);
  assert.equal(bouncing.position.y >= 0, true, 'it never sinks through the ground');
  assert.ok(bouncing.velocity.y > 0, 'the ground bounce sends it back up');
});

test('the fuse bursts the grenade exactly once, even mid-air', () => {
  const live = grenade({ position: { x: 0, y: 5, z: 0 } });
  const targets = { bots: [], jeeps: [], builds: [], player: null, playerTeam: 'blue' };
  const { hits, handlers } = recorder();

  stepOfflineGrenades([live], 2.0, flatWorld, noObstacles, 2.0, targets, handlers);
  assert.equal(hits.explosions.length, 0, 'still fused after 2 s');
  assert.equal(live.position.y < 5, true, 'it is still flying');

  stepOfflineGrenades([live], 0.5, flatWorld, noObstacles, 2.5, targets, handlers);
  assert.equal(hits.explosions.length, 0, 'not yet at 2.5 s');

  stepOfflineGrenades([live], 0.2, flatWorld, noObstacles, 2.7, targets, handlers);
  assert.equal(hits.explosions.length, 1, 'one burst at the fuse');
  assert.equal(hits.explosions[0].radius, GRENADE_BLAST_RADIUS);
});

test('the blast hurts enemies at falloff, spares the thrower side, and hits each body once', () => {
  const targets = {
    bots: [
      { team: 'red', position: { x: 2, y: 0, z: 0 }, isDead: false },
      { team: 'red', position: { x: 20, y: 0, z: 0 }, isDead: false },
      { team: 'blue', position: { x: 1, y: 0, z: 0 }, isDead: false },
    ],
    jeeps: [{ team: 'red', kind: 'jeep', position: { x: 3, y: 0, z: 0 }, hp: 250, wreck: false }],
    builds: [
      { id: 'red-cannon', team: 'red', kind: 'cannon', position: { x: 0, y: 0, z: 0 } },
      { id: 'blue-crate', team: 'blue', kind: 'supplyCrate', position: { x: 0, y: 0, z: 0 } },
    ],
    player: { position: { x: 1, y: 0, z: 0 }, isDead: false },
    playerTeam: 'blue',
  };
  const { hits, handlers } = recorder();
  stepOfflineGrenades(
    [grenade({ thrownAt: -10 })], 0.01, flatWorld, noObstacles, 0, targets, handlers,
  );

  const close = hits.bots.find((hit) => hit.bot.team === 'red' && hit.bot.position.x === 2);
  assert.ok(close, 'an enemy in the radius is hit');
  assert.ok(close.damage > 0 && close.damage < GRENADE_BLAST_DAMAGE, 'and takes falloff');
  assert.equal(hits.bots.some((hit) => hit.bot.team === 'blue'), false, 'friendly bots are spared');
  assert.equal(hits.bots.some((hit) => hit.bot.position.x === 20), false, 'outside the radius is untouched');
  assert.equal(hits.bots.filter((hit) => hit.bot.position.x === 2).length, 1, 'one victim, one hit');

  assert.equal(hits.jeeps.length, 1, 'an enemy jeep in the blast takes it');
  assert.equal(hits.players.length, 0, 'a grenade from the player\'s own side cannot hurt the player');

  assert.equal(hits.builds.length, 1, 'the enemy build is hit once');
  assert.equal(hits.builds[0].build.id, 'red-cannon');
  assert.equal(hits.builds[0].damage, GRENADE_BLAST_DAMAGE, 'a direct build hit is full power');
  assert.equal(hits.builds.some((hit) => hit.build.team === 'blue'), false, 'friendly builds are spared');
});

test('an enemy grenade hits the local player once', () => {
  const targets = {
    bots: [], jeeps: [], builds: [], playerTeam: 'blue',
    player: { position: { x: 1, y: 0, z: 0 }, isDead: false },
  };
  const { hits, handlers } = recorder();
  stepOfflineGrenades(
    [grenade({ team: 'red', owner: 'bot3', thrownAt: -10 })],
    0.01, flatWorld, noObstacles, 0, targets, handlers,
  );
  assert.equal(hits.players.length, 1, 'the human is a body target for an enemy grenade');
  assert.ok(hits.players[0].damage > 0 && hits.players[0].damage <= GRENADE_BLAST_DAMAGE);
});

test('the grenade crater is lighter than a cannon and only Dev Mode stages frags', () => {
  assert.ok(GRENADE_CRATER_POWER > 0);
  assert.ok(GRENADE_CRATER_POWER < CANNON_BLAST_DAMAGE, 'a frag chips; a cannon digs');
  assert.equal(grenadesForMode(true), GRENADE_PER_LIFE);
  assert.equal(grenadesForMode(false), 0);
  assert.equal(GRENADE_PER_LIFE, 3);
});

test('bots lob only in Dev Mode, with a frag, a ready cooldown and free hands', () => {
  const ready = { grenades: 3, grenadeCooldown: 0, isDead: false, isBuilding: false, isDigging: false, carryingFlag: false };
  assert.equal(botMayThrowGrenade(ready, true), true);
  assert.equal(botMayThrowGrenade({ ...ready, isDead: true }, true), false, 'a dead bot never lobs');
  assert.equal(botMayThrowGrenade(ready, false), false, 'other modes never lob');
  assert.equal(botMayThrowGrenade({ ...ready, grenades: 0 }, true), false);
  assert.equal(botMayThrowGrenade({ ...ready, grenadeCooldown: 1 }, true), false);
  assert.equal(botMayThrowGrenade({ ...ready, isBuilding: true }, true), false);
  assert.equal(botMayThrowGrenade({ ...ready, isDigging: true }, true), false);
  assert.equal(botMayThrowGrenade({ ...ready, carryingFlag: true }, true), false);
});

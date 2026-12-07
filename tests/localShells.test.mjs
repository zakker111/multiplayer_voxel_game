// Offline (Beta) artillery: the flight and blast code the client runs, driven
// headlessly with a flat world and recording damage handlers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { stepOfflineShells } = require('../dist/tests/localShells.cjs');
const { CANNON_BLAST_DAMAGE, CANNON_BLAST_RADIUS } = require('../dist/tests/sharedTypes.cjs');

/** A flat world at y=0: shells burst only on bodies, vehicles or builds. */
const flatWorld = { getGroundHeight: () => 0 };

/** A cannon round flying level at x=0, y=8.5; after ~0.4s it is at x=8, y=7. */
const flyingShell = (overrides = {}) => ({
  kind: 'cannon',
  team: 'blue',
  owner: 'you',
  position: { x: 0, y: 8.5, z: 0 },
  velocity: { x: 20, y: 0, z: 0 },
  firedAt: 0,
  ...overrides,
});

const build = (id, team, x, kind = 'cannon', y = 7) => ({
  id,
  team,
  kind,
  position: { x, y, z: 0 },
});

const footprintObstacle = (target) => ({
  kind: 'footprint',
  team: target.team,
  position: target.position,
  footprint: { halfWidth: 1.2, halfLength: 1.6, height: 1.5 },
});

test('an offline round damages a directly hit build exactly once, at full power', () => {
  const struck = build('struck', 'red', 10);
  // A second enemy build just outside the first's footprint, still in the
  // blast, and a friendly one sitting on the same spot as the struck build.
  const nearby = build('nearby', 'red', 13);
  const friendly = build('friendly', 'blue', 10);
  const shells = [flyingShell()];
  const bot = { team: 'red', position: { x: 8, y: 7, z: 0 }, isDead: false };
  // Clear of the struck build's footprint: this jeep is in the splash, not a
  // direct hit, so it must take falloff rather than the whole health pool.
  const jeep = { team: 'red', kind: 'jeep', position: { x: 8, y: 7, z: 3 }, hp: 250, wreck: false };

  const buildDamage = [];
  const botDamage = [];
  const jeepDamage = [];
  const explosions = [];

  stepOfflineShells(
    shells,
    1,
    flatWorld,
    [footprintObstacle(struck)],
    0,
    {
      bots: [bot],
      jeeps: [jeep],
      builds: [struck, nearby, friendly],
    },
    {
      damageBot: (_shell, target, damage) => botDamage.push({ id: 'bot', target, damage }),
      damageJeep: (_shell, target, damage) => jeepDamage.push({ id: 'jeep', target, damage }),
      damageBuild: (_shell, target, damage) => buildDamage.push({ id: target.id, damage }),
      onExplode: (_shell, impact, radius) => explosions.push({ impact, radius }),
    },
  );

  assert.equal(shells.length, 0, 'the round is spent');

  const struckHits = buildDamage.filter((hit) => hit.id === 'struck');
  assert.equal(struckHits.length, 1, 'one round makes exactly one damage call for the struck build');
  assert.equal(struckHits[0].damage, CANNON_BLAST_DAMAGE, 'a direct hit takes one full blast, not double');

  assert.equal(buildDamage.filter((hit) => hit.id === 'friendly').length, 0, 'friendly builds are spared');
  const nearbyHit = buildDamage.filter((hit) => hit.id === 'nearby');
  assert.equal(nearbyHit.length, 1, 'a nearby enemy build is caught once');
  assert.ok(nearbyHit[0].damage > 0 && nearbyHit[0].damage < CANNON_BLAST_DAMAGE, 'and takes falloff');

  assert.equal(botDamage.length, 1, 'a bot in the blast is damaged once');
  assert.ok(botDamage[0].damage > 0 && botDamage[0].damage <= CANNON_BLAST_DAMAGE);
  assert.equal(jeepDamage.length, 1, 'a jeep in the blast is damaged once');
  assert.ok(jeepDamage[0].damage > 0 && jeepDamage[0].damage <= CANNON_BLAST_DAMAGE);

  assert.equal(explosions.length, 1, 'the blast visual is spawned once');
  assert.equal(explosions[0].radius, CANNON_BLAST_RADIUS);
  assert.ok(Math.hypot(explosions[0].impact.x - struck.position.x, explosions[0].impact.z - struck.position.z)
    < Math.hypot(1.2, 1.6), 'it bursts on the struck build');
});

test('a direct cannon or mortar hit wrecks a jeep in one round, while splash only damages it', () => {
  for (const kind of ['cannon', 'mortar']) {
    const direct = { team: 'red', kind: 'jeep', position: { x: 10, y: 7, z: 0 }, wreck: false, hp: 250 };
    const splash = { team: 'red', kind: 'jeep', position: { x: 14, y: 7, z: 0 }, wreck: false, hp: 250 };
    const shells = [flyingShell({ kind })];
    const jeepDamage = [];

    stepOfflineShells(
      shells,
      1,
      flatWorld,
      [footprintObstacle(direct)],
      0,
      { bots: [], jeeps: [direct, splash], builds: [] },
      {
        damageBot: () => {},
        damageJeep: (_shell, target, damage) => jeepDamage.push({ target, damage }),
        damageBuild: () => {},
        onExplode: () => {},
      },
    );

    const directHit = jeepDamage.find((hit) => hit.target === direct);
    const splashHit = jeepDamage.find((hit) => hit.target === splash);
    assert.equal(directHit?.damage, direct.hp, `${kind} direct hit takes the whole jeep health pool`);
    assert.ok(splashHit && splashHit.damage > 0 && splashHit.damage < splash.hp,
      `${kind} splash damages a nearby jeep without one-shotting it`);
  }
});

test('a round that hits the ground near a build damages it once with falloff', () => {
  const target = build('bystander', 'red', 12, 'cannon', 0);
  const shells = [flyingShell({ position: { x: 0, y: 1.2, z: 0 } })];

  const buildDamage = [];
  stepOfflineShells(
    shells,
    1,
    flatWorld,
    [],
    0,
    { bots: [], jeeps: [], builds: [target] },
    {
      damageBot: () => {},
      damageJeep: () => {},
      damageBuild: (_shell, hit, damage) => buildDamage.push({ id: hit.id, damage }),
      onExplode: () => {},
    },
  );

  assert.equal(buildDamage.length, 1, 'the build is caught by splash exactly once');
  assert.equal(buildDamage[0].id, 'bystander');
  assert.ok(buildDamage[0].damage < CANNON_BLAST_DAMAGE, 'splash is not a direct hit');
  assert.ok(buildDamage[0].damage > 0);
});

// Offline artillery used to credit every shell kill to the human, whichever gun
// fired it. The round now carries its gunner.
test('a shell carries the gunner that fired it, so a bot\u2019s round is the bot\u2019s kill', () => {
  const victim = { team: 'blue', position: { x: 8, y: 7, z: 0 }, isDead: false };
  // A build stops the round in the victim's lap, so the blast is on the body.
  const blocker = {
    kind: 'footprint', team: 'blue', position: { x: 10, y: 7, z: 0 },
    footprint: { halfWidth: 1.2, halfLength: 1.6, height: 1.5 },
  };
  const seen = [];
  stepOfflineShells(
    [flyingShell({ team: 'red', owner: 'bot7' })],
    1,
    flatWorld,
    [blocker],
    0,
    { bots: [victim], jeeps: [], builds: [] },
    {
      damageBot: (shell, bot, damage) => seen.push({ owner: shell.owner, team: shell.team, bot, damage }),
      damageJeep: () => {},
      damageBuild: () => {},
      onExplode: () => {},
    },
  );
  assert.equal(seen.length, 1, 'the enemy body in the blast is hit');
  assert.equal(seen[0].owner, 'bot7', 'the gunner travels with the round');
  assert.equal(seen[0].team, 'red', 'and the round’s side decides who is spared');
});

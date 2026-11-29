// Offline (Beta) combat resolution: the build ray shared by the player's shot,
// a manned nest and a bot, plus a bot round's damage and recipient. Driven
// headlessly here so parity changes do not need a browser playtest.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {
  rayCastBuilds, botRoundRecipient, shooterDamage, buildBlocksStep,
  mannedNestEngageTarget, MANNED_NEST_ENGAGE_RANGE, BOT_BUILD_STEP_PAD,
  nearestBuildTarget,
} = require('../dist/tests/localCombat.cjs');
const {
  WEAPONS, EMPLACEMENT_ROUND_DAMAGE, weaponDamage, emplacementSpec,
} = require('../dist/tests/sharedTypes.cjs');
const CLIENT_SRC = new URL('../src/game/game.ts', import.meta.url);

const build = (overrides = {}) => ({
  id: 'build',
  kind: 'mgNest',
  team: 'red',
  position: { x: 10, y: 0, z: 0 },
  yaw: 0,
  hp: 300,
  ...overrides,
});

const alongX = { x: 1, y: 0, z: 0 };
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

test('the build ray picks the nearest hostile standing build', () => {
  const hit = rayCastBuilds(
    { x: 0, y: 0.8, z: 0 }, alongX, 100, 'blue',
    [
      build({ id: 'far', position: { x: 20, y: 0, z: 0 } }),
      build({ id: 'near', position: { x: 12, y: 0, z: 0 } }),
      build({ id: 'friendly', team: 'blue', position: { x: 11, y: 0, z: 0 } }),
      build({ id: 'wreck', wreck: true, position: { x: 10, y: 0, z: 0 } }),
    ],
  );
  assert.equal(hit.build.id, 'near', 'friendly and wrecked builds never take the round');
  near(hit.distance, 10.9);
});

test('the build ray uses the build footprint, not a body cylinder', () => {
  const inside = rayCastBuilds({ x: 0, y: 0.8, z: 1.0 }, alongX, 100, 'blue', [build()]);
  assert.equal(inside.build.id, 'build', 'a round 1m off the centre still hits an mgNest');

  const outside = rayCastBuilds({ x: 0, y: 0.8, z: 2.0 }, alongX, 100, 'blue', [build()]);
  assert.equal(outside, null, 'a round 2m off the centre misses');

  const high = rayCastBuilds({ x: 0, y: 2.5, z: 0 }, alongX, 100, 'blue', [build()]);
  assert.equal(high, null, 'a round above the build misses');

  const low = rayCastBuilds({ x: 0, y: 1.5, z: 0 }, alongX, 100, 'blue', [build()]);
  assert.equal(low.build.id, 'build', 'a round near the top still hits');
});

test('the build ray respects max distance and unknown kinds', () => {
  const short = rayCastBuilds({ x: 0, y: 0.8, z: 0 }, alongX, 5, 'blue', [build()]);
  assert.equal(short, null, 'terrain closer than the build stops the round');

  const unknown = rayCastBuilds(
    { x: 0, y: 0.8, z: 0 }, alongX, 100, 'blue', [build({ kind: 'notAThing' })],
  );
  assert.equal(unknown, null, 'a kind with no blueprint cannot be hit');
});

test('a bot round deals exactly the shared weapon damage', () => {
  const rifle = WEAPONS.rifle;
  near(shooterDamage('botRound', rifle, 20), 65);
  near(shooterDamage('botRound', rifle, 20, true), 100);
  near(shooterDamage('botRound', rifle, 120), 65);
  near(shooterDamage('botRound', rifle, 260), 52);
  const smg = WEAPONS.smg;
  near(shooterDamage('botRound', smg, 10), 20);
  near(shooterDamage('botRound', smg, 65), 7);
  assert.ok(shooterDamage('botRound', smg, 1000) >= 1, 'a hit at the edge of falloff still counts');
});

test('a build footprint keeps a walking bot out, as the server\'s blockedBy does', () => {
  const cannon = build({ kind: 'cannon' });
  const spec = emplacementSpec('cannon');
  const reachX = spec.halfWidth + BOT_BUILD_STEP_PAD;
  const reachZ = spec.halfLength + BOT_BUILD_STEP_PAD;

  assert.equal(buildBlocksStep(10, 0, cannon), true, 'the pad under the gun is not steppable');
  assert.equal(BOT_BUILD_STEP_PAD, 0.5, 'the server pads every footprint by half a metre');
  assert.equal(buildBlocksStep(10 + reachX - 0.01, 0, cannon), true, 'the padded side blocks');
  assert.equal(buildBlocksStep(10 + reachX + 0.01, 0, cannon), false, 'a bot walking past clears it');
  assert.equal(buildBlocksStep(10, reachZ - 0.01, cannon), true, 'the padded end blocks');
  assert.equal(buildBlocksStep(10, reachZ + 0.01, cannon), false);

  const turned = build({ kind: 'cannon', yaw: Math.PI / 2 });
  assert.equal(buildBlocksStep(10, 1.9, cannon), true, 'the cannon is longer than it is wide');
  assert.equal(buildBlocksStep(10, 1.9, turned), false, 'the footprint turns with the build');

  assert.equal(buildBlocksStep(10, 0, build({ kind: 'notAThing' })), false, 'an unknown kind has no footprint');
  assert.equal(buildBlocksStep(10, 0, build({ kind: 'cannon', wreck: true })), true,
    'a wreck blocks until it is cleared away, as on the server');
});

test('an enemy build is a target on line of sight alone, as on the server', () => {
  // serverBot's candidate loop tests range and canSee only: no facing or
  // hearing gate, so its bots answer a gun aimed somewhere else. This scan is
  // the same, which is why a build behind a bot is still a target.
  const origin = { x: 0, y: 0, z: 0 };
  const see = () => true;
  const gun = build({ position: { x: 30, y: 0, z: 0 }, gunnerId: null });

  assert.equal(nearestBuildTarget(origin, 'blue', [gun], 130, see)?.id, 'build',
    'an unmanned build 30m behind the bot is still a candidate');
  assert.equal(nearestBuildTarget(origin, 'blue', [gun], 20, see), null, 'sight range still gates it');
  assert.equal(nearestBuildTarget(origin, 'blue', [gun], 130, () => false), null, 'line of sight still gates it');
  assert.equal(nearestBuildTarget(origin, 'red', [gun], 130, see), null, 'own builds are never targets');
  assert.equal(nearestBuildTarget(origin, 'blue', [build({ wreck: true })], 130, see), null, 'wrecks are not targets');
  assert.equal(nearestBuildTarget(origin, 'blue', [build({ kind: 'notAThing' })], 130, see), null,
    'a build the client cannot hit is not a target');

  const nearer = build({ id: 'nearer', position: { x: 12, y: 0, z: 0 } });
  assert.equal(nearestBuildTarget(origin, 'blue', [gun, nearer], 130, see)?.id, 'nearer',
    'the nearest build wins, so a build competes with the bodies already found');
});

test('a manned enemy nest inside 40m pulls a bot that sees no body', () => {
  const see = () => true;
  const gun = (overrides) => build({ gunnerId: 'gunner', ...overrides });
  const origin = { x: 0, y: 0, z: 0 };

  const contact = mannedNestEngageTarget(origin, 'blue', [gun({ id: 'live', position: { x: 30, y: 0, z: 0 } })], see);
  assert.equal(contact.id, 'live', 'a live gun at 30m is worth leaving a wander for');
  assert.equal(MANNED_NEST_ENGAGE_RANGE, 40, 'the range is the server\'s 40m');

  const edge = mannedNestEngageTarget(origin, 'blue', [gun({ id: 'edge', position: { x: 40, y: 0, z: 0 } })], see);
  assert.equal(edge, null, 'the server engages inside 40m, not at it');

  assert.equal(
    mannedNestEngageTarget(origin, 'blue', [build({ id: 'free', position: { x: 10, y: 0, z: 0 } })], see), null,
    'an unmanned enemy build is not a live gun',
  );
  assert.equal(
    mannedNestEngageTarget(origin, 'blue', [gun({ id: 'ours', team: 'blue', position: { x: 10, y: 0, z: 0 } })], see), null,
    'a friendly gun is never a target',
  );
  assert.equal(
    mannedNestEngageTarget(origin, 'blue', [gun({ id: 'wreck', wreck: true, position: { x: 10, y: 0, z: 0 } })], see), null,
    'a wrecked gun is no threat',
  );
  assert.equal(
    mannedNestEngageTarget(origin, 'blue', [gun({ id: 'hidden', position: { x: 20, y: 0, z: 0 } })], () => false), null,
    'terrain still hides the gun, as the server\'s canSee gate does',
  );

  const nearest = mannedNestEngageTarget(origin, 'blue', [
    gun({ id: 'far', position: { x: 35, y: 0, z: 0 } }),
    gun({ id: 'close', position: { x: 12, y: 0, z: 0 } }),
  ], see);
  assert.equal(nearest.id, 'close', 'the nearer gun is the one to fight');
});

test('a bot round at a seated player belongs to the jeep', () => {
  assert.equal(botRoundRecipient('player', true), 'jeep');
  assert.equal(botRoundRecipient('player', false), 'player');
  assert.equal(botRoundRecipient('build', true), 'build', 'a build has no seat to redirect to');
  assert.equal(botRoundRecipient('bot', true), 'bot', 'a bot in a seat keeps absorbJeepDamage');
});

test('the shooter parity table matches the server formula for every path', () => {
  // serverGame's player shot and botShoot both use weaponDamage(weapon, false, dist)
  // on a build and on a jeep; a nest round uses EMPLACEMENT_ROUND_DAMAGE.
  for (const [id, distances] of [['rifle', [20, 120, 260]], ['smg', [5, 65, 200]]]) {
    for (const distance of distances) {
      for (const headshot of [false, true]) {
        const expected = weaponDamage(WEAPONS[id], headshot, distance);
        for (const path of ['playerBullet', 'botRound']) {
          near(shooterDamage(path, WEAPONS[id], distance, headshot), expected);
        }
      }
    }
  }
  for (const distance of [1, 30, 200]) {
    assert.equal(shooterDamage('nestRound', null, distance), EMPLACEMENT_ROUND_DAMAGE);
    assert.equal(shooterDamage('nestRound', null, distance, true), EMPLACEMENT_ROUND_DAMAGE * 1.5);
  }
  assert.throws(() => shooterDamage('playerBullet', null, 10), /needs weapon stats/,
    'a gun path cannot silently fall back to a fixed round');
});

test('game.ts routes every offline shooter through the combat module', () => {
  const src = readFileSync(CLIENT_SRC, 'utf8');
  for (const path of ['playerBullet', 'nestRound', 'botRound']) {
    assert.ok(src.includes(`shooterDamage('${path}'`), `the ${path} round must take its damage from the table`);
  }
  assert.ok(src.includes('mannedNestEngageTarget('), 'the 40m manned-nest engage bias must come from the module');
  assert.ok(src.includes('buildBlocksStep('), 'bot movement must treat builds as obstacles through the module');
  assert.ok(src.includes('nearestBuildTarget('), 'bot targeting must acquire builds through the module');
  assert.doesNotMatch(src, /MANNED_NEST_ENGAGE_RANGE\s*=/, 'game.ts must use the module range, not re-declare it');
  assert.ok(src.includes('engagingGun'), 'the FSM must drop an objective run for a live gun in range');
  // Every round damage number lives in the table now, so the client must not
  // still be holding the nest round constant it used for body damage.
  assert.equal(src.includes('EMPLACEMENT_ROUND_DAMAGE'), false,
    'nest round damage must come from the table, not a local constant');
});

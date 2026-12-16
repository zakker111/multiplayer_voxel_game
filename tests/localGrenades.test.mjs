// Dev Mode's frag grenade: the flight, fuse and blast code the client runs,
// driven headlessly with a flat world and recording damage handlers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {
  stepOfflineGrenades, botMayThrowGrenade, botGrenadeThrow, grenadeThrowClears,
  GRENADE_BOUNCE_SOUND_MIN_SPEED,
} = require('../dist/tests/localGrenades.cjs');
const {
  GRENADE_BLAST_DAMAGE, GRENADE_BLAST_RADIUS, GRENADE_CRATER_POWER,
  GRENADE_LANDING_FUSE_SECONDS, GRENADE_FUSE_BACKSTOP_SECONDS,
  GRENADE_PER_LIFE, CANNON_BLAST_DAMAGE, grenadesForMode,
  GRENADE_BOT_MIN_RANGE, GRENADE_BOT_MAX_RANGE,
  GRENADE_THROW_SPEED, GRENADE_GRAVITY, GRENADE_BOT_MIN_THROW_CLEARANCE,
} = require('../dist/tests/sharedTypes.cjs');
const {
  ballisticVelocity, lobVelocity, grenadeThrowFlightSeconds,
} = require('../dist/tests/ballistics.cjs');

const flatWorld = { getGroundHeight: () => 0 };
const noObstacles = [];

const grenade = (overrides = {}) => ({
  id: 'g',
  team: 'blue',
  owner: 'you',
  position: { x: 0, y: 0.5, z: 0 },
  velocity: { x: 0, y: 0, z: 0 },
  thrownAt: 0,
  landedAt: null,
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

/** Fly one grenade with the real stepper until it bursts, recording its first
 *  landing, the burst and any body damage. */
function fly(velocity, { from = { x: 0, y: 1.5, z: 0 }, team = 'blue', owner = 'you', bots = [], limit = 6 } = {}) {
  const live = [grenade({ team, owner, position: { ...from }, velocity: { ...velocity } })];
  const explosions = [];
  const hits = [];
  let landed = null;
  let time = 0;
  while (live.length && time < limit) {
    time += 1 / 60;
    stepOfflineGrenades(live, 1 / 60, flatWorld, noObstacles, time, {
      bots, jeeps: [], builds: [], player: null, playerTeam: 'blue',
    }, {
      damageBot: (_grenade, bot, damage) => hits.push({ bot, damage }),
      damageJeep: () => {}, damageBuild: () => {}, damagePlayer: () => {},
      onBounce: () => { landed ??= time; },
      onExplode: (_grenade, impact) => explosions.push(impact),
    });
  }
  return { landed, time, explosions, hits };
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

test('a grenade that never lands bursts on the airborne backstop', () => {
  // A deep world, so nothing can catch the grenade on the way down.
  const deepWorld = { getGroundHeight: () => -1000 };
  const live = grenade({ position: { x: 0, y: 200, z: 0 } });
  const targets = { bots: [], jeeps: [], builds: [], player: null, playerTeam: 'blue' };
  const { hits, handlers } = recorder();

  const fuse = GRENADE_FUSE_BACKSTOP_SECONDS;
  stepOfflineGrenades([live], fuse - 0.2, deepWorld, noObstacles, fuse - 0.2, targets, handlers);
  assert.equal(hits.explosions.length, 0, 'still fused just before the backstop');
  assert.equal(live.landedAt, null, 'it never found the ground');

  stepOfflineGrenades([live], 0.1, deepWorld, noObstacles, fuse - 0.01, targets, handlers);
  assert.equal(hits.explosions.length, 0, 'not yet at the backstop');

  stepOfflineGrenades([live], 0.2, deepWorld, noObstacles, fuse + 0.1, targets, handlers);
  assert.equal(hits.explosions.length, 1, 'one burst on the backstop');
  assert.equal(hits.explosions[0].radius, GRENADE_BLAST_RADIUS);
});

test('a landed grenade cooks for a short fuse and bursts where it lands', () => {
  const { landed, time, explosions } = fly({ x: 0, y: 0, z: 0 }, {
    from: { x: 0, y: 4, z: 0 }, limit: 3,
  });

  assert.ok(landed !== null && landed < 1.2, `it touches down quickly (${landed}s)`);
  assert.equal(explosions.length, 1, 'one burst');
  assert.ok(Math.abs(time - (landed + GRENADE_LANDING_FUSE_SECONDS)) <= 2 / 60,
    `it bursts ${GRENADE_LANDING_FUSE_SECONDS}s after landing, not on a release timer`);
  assert.ok(time < 2, 'which is long before the old 3.4 s release fuse');
  assert.equal(explosions[0].x, 0, 'the burst is where it came down');
  assert.ok(explosions[0].y < 0.5, 'on the ground it landed on, not in the air');
});

test('a solved player throw lands on the crosshair and bursts there', () => {
  for (const [range, tolerance] of [[7, 3], [14, 2.5], [21, 3], [30, 3]]) {
    const origin = { x: 0, y: 1.5, z: 0 };
    const flightSeconds = grenadeThrowFlightSeconds(range);
    const velocity = lobVelocity(origin, { x: range, y: 0, z: 0 },
      GRENADE_THROW_SPEED, GRENADE_GRAVITY, flightSeconds);
    assert.ok(velocity, `the ${range} m throw fits the 24 m/s release`);
    assert.ok(Math.hypot(velocity.x, velocity.y, velocity.z) <= GRENADE_THROW_SPEED + 1e-6,
      'the solve never asks for more speed than the throw has');

    const { landed, time, explosions } = fly(velocity, { limit: 4 });
    assert.equal(explosions.length, 1, 'one burst');
    const burst = explosions[0];
    const miss = Math.hypot(burst.x - range, burst.z);
    assert.ok(Math.abs(landed - flightSeconds) < 0.1,
      `the ${range} m throw touches down when it was solved to (${landed}s vs ${flightSeconds.toFixed(2)}s)`);
    assert.ok(miss <= tolerance, `the ${range} m throw bursts ${miss.toFixed(1)} m from its aim`);
    assert.ok(time <= landed + GRENADE_LANDING_FUSE_SECONDS + 2 / 60,
      'its fuse starts on that landing');
  }
});

test('a hard landing reports a bounce with its impact speed; a roll stays silent', () => {
  const targets = { bots: [], jeeps: [], builds: [], player: null, playerTeam: 'blue' };
  const drops = [];
  const falling = grenade({ position: { x: 0, y: 4, z: 0 } });
  stepOfflineGrenades([falling], 1.0, flatWorld, noObstacles, 1.0, targets, {
    ...recorder().handlers,
    onBounce: (_grenade, impact, speed) => drops.push({ impact, speed }),
  });
  assert.ok(drops.length >= 1, 'the landing clanks');
  assert.ok(drops[0].speed >= GRENADE_BOUNCE_SOUND_MIN_SPEED, 'with the speed it struck at');
  assert.equal(drops[0].impact.y, 0, 'the report sits on the ground it hit');

  const rolling = grenade({ position: { x: 0, y: 0, z: 0 }, velocity: { x: 2, y: 0, z: 0 } });
  const quiet = [];
  stepOfflineGrenades([rolling], 0.5, flatWorld, noObstacles, 0.5, targets, {
    ...recorder().handlers,
    onBounce: () => quiet.push(1),
  });
  assert.equal(quiet.length, 0, 'a roll along the ground makes no sound');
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

// A frag is thrown, not lobbed like a mortar bomb. The old bot solve was the
// high arc: at 24 m/s it leaves the hand at ~75° across the throw band and
// hangs in the air for four seconds, which reads as a shell rather than a frag
// thrown in the target's direction. The bot throw is now flat and full speed,
// and the fuse still arms on the landing so the burst lands on the body.
test('a bot throw is flat, and its burst cooks off where it lands', () => {
  const origin = { x: 0, y: 1.5, z: 0 };
  for (const range of [7, 14, 21, 30]) {
    const velocity = botGrenadeThrow(origin, { x: range, y: 0.35, z: 0 });
    assert.ok(velocity, `the ${range} m throw solves`);
    assert.ok(Math.hypot(velocity.x, velocity.y, velocity.z) <= GRENADE_THROW_SPEED + 1e-6,
      'the throw never asks for more speed than the hand has');
    const angle = (Math.atan2(velocity.y, Math.hypot(velocity.x, velocity.z)) * 180) / Math.PI;
    assert.ok(angle <= 25, `the ${range} m throw leaves the hand flat (${angle.toFixed(0)}°)`);

    const body = { team: 'blue', position: { x: range, y: 0, z: 0 }, isDead: false };
    const { landed, time, explosions, hits } = fly(velocity, { team: 'red', owner: 'bot', bots: [body] });

    assert.ok(landed !== null && landed < 2,
      `it comes down in the band quickly, not a four-second lob (${landed?.toFixed(2)}s)`);
    assert.equal(explosions.length, 1, 'one burst');
    assert.ok(Math.abs(time - (landed + GRENADE_LANDING_FUSE_SECONDS)) <= 2 / 60,
      'its fuse starts on that landing, not on the release');
    const burst = explosions[0];
    assert.ok(burst.y < 3, `the burst is on the ground, not an airburst (y ${burst.y.toFixed(1)} m)`);
    const miss = Math.hypot(burst.x - range, burst.z);
    assert.ok(miss <= GRENADE_BLAST_RADIUS,
      `the ${range} m burst lands ${miss.toFixed(1)} m from the body, inside the ${GRENADE_BLAST_RADIUS} m radius`);
    assert.equal(hits.length, 1, 'the body in the blast takes the hit');
    assert.ok(hits[0].damage > 0, 'with real damage');
  }

  // Up close the target sits below the hand, where the low solution has no
  // downward branch; the flat fallback still throws it, and still not steeply.
  const near = { x: 7, y: 0.35, z: 0 };
  assert.equal(ballisticVelocity(origin, near, GRENADE_THROW_SPEED, GRENADE_GRAVITY, 'low'), null,
    'the low solve has no answer for a 7 m target below the hand');
  const closeThrow = botGrenadeThrow(origin, near);
  assert.ok(closeThrow, 'the throw still goes out');
  const closeAngle = (Math.atan2(closeThrow.y, Math.hypot(closeThrow.x, closeThrow.z)) * 180) / Math.PI;
  assert.ok(Math.abs(closeAngle) < 5, `and it is flat too (${closeAngle.toFixed(1)}°)`);
});

// A bot throw was sometimes dropped at the thrower's own feet: the frag started
// against a cliff face and its first step was already inside the rock, and only
// the team-immunity rule kept the burst harmless. The throw is traced before it
// leaves the hand, with the ground test the stepper itself uses.
test('a throw that comes down on cover beside the thrower is refused, and the trace agrees with its burst', () => {
  const origin = { x: 0, y: 1.5, z: 0 };
  const cliff = { getGroundHeight: (x) => (x > 0.2 ? 4.5 : 0) };
  const buried = { getGroundHeight: (x, z) => (Math.hypot(x, z) < 1.2 ? 2 : 0) };
  const open = { getGroundHeight: () => 0 };
  const step = { getGroundHeight: (x) => (x > 0.2 ? 1 : 0) };
  const throwAt = (world, range) => botGrenadeThrow(
    origin, { x: range, y: world.getGroundHeight(range, 0) + 0.35, z: 0 },
  );

  const blocked = throwAt(cliff, 12);
  assert.ok(blocked, 'the cliff throw still solves');
  assert.equal(grenadeThrowClears(origin, blocked, 'red', cliff, noObstacles), false,
    'a lob whose first step is inside the cliff face is not a throw');

  // The trace is not a guess: the stepper's first contact with that exact throw
  // is inside the clearance, which is the frag-on-its-own-feet case refused. (A
  // flat throw hits the cliff face and skips along its top before the fuse
  // fires, so the contact, not the burst, is the distance the clearance names.)
  const live = [grenade({ team: 'red', owner: 'bot', position: { ...origin }, velocity: { ...blocked } })];
  const { hits, handlers } = recorder();
  let time = 0;
  let contact = null;
  while (live.length && time < 3) {
    time += 1 / 60;
    stepOfflineGrenades(live, 1 / 60, cliff, noObstacles, time,
      { bots: [], jeeps: [], builds: [], player: null, playerTeam: 'red' }, handlers);
    if (live[0] && contact === null && live[0].landedAt !== null) contact = { ...live[0].position };
  }
  assert.equal(hits.explosions.length, 1, 'the refused throw would have burst');
  assert.ok(contact, 'it does come down');
  const feet = Math.hypot(contact.x - origin.x, contact.z - origin.z);
  assert.ok(feet < GRENADE_BOT_MIN_THROW_CLEARANCE,
    `it first touches down ${feet.toFixed(1)} m from the thrower, inside the ${GRENADE_BOT_MIN_THROW_CLEARANCE} m clearance`);

  assert.equal(grenadeThrowClears(origin, throwAt(buried, 12), 'red', buried, noObstacles), false,
    'a throw from a column taller than the bot\u2019s feet starts in the ground');
  assert.equal(grenadeThrowClears(origin, throwAt(open, 12), 'red', open, noObstacles), true,
    'flat ground clears');
  assert.equal(grenadeThrowClears(origin, throwAt(open, GRENADE_BOT_MAX_RANGE), 'red', open, noObstacles), true,
    'and so does the far end of the band');
  assert.equal(grenadeThrowClears(origin, throwAt(step, 12), 'red', step, noObstacles), true,
    'a one-block step is not cover: the throw rides over it');
});

test('the bot grenade band is what its throw can place', () => {
  assert.equal(GRENADE_BOT_MIN_RANGE, 7, 'a frag is still a throw, not a melee');
  assert.equal(GRENADE_BOT_MAX_RANGE, 30, 'the band stays inside the throw\u2019s ballistic range');
  const origin = { x: 0, y: 1.5, z: 0 };
  const solve = (x) => botGrenadeThrow(origin, { x, y: 0.35, z: 0 });
  assert.ok(solve(GRENADE_BOT_MIN_RANGE) && solve(GRENADE_BOT_MAX_RANGE), 'both ends of the band solve');
  assert.equal(solve(60), null, 'a 60 m throw is past the 48 m ballistic range, so it is refused');
});

// A throw over the parapet in front of the bot comes down close to the
// thrower: the old 7 m clearance refused every one of those, which is what a
// frag is for. The line now sits well inside a blast radius, and this pins it
// to the constant rather than to whatever it used to be.
test('a throw clears at 3 m, with the refusal line on the constant', () => {
  assert.ok(GRENADE_BOT_MIN_THROW_CLEARANCE > 0, 'a burst at the feet is always refused');
  assert.ok(GRENADE_BOT_MIN_THROW_CLEARANCE < GRENADE_BLAST_RADIUS,
    `the clearance stays inside the blast radius (${GRENADE_BOT_MIN_THROW_CLEARANCE} < ${GRENADE_BLAST_RADIUS})`);

  const origin = { x: 0, y: 1.5, z: 0 };
  const drop = Math.sqrt((2 * origin.y) / GRENADE_GRAVITY);
  const landsAt = (distance) => grenadeThrowClears(
    origin, { x: distance / drop, y: 0, z: 0 }, 'blue', flatWorld, noObstacles);

  assert.equal(landsAt(GRENADE_BOT_MIN_THROW_CLEARANCE + 0.4), true, 'just clear of the line is thrown');
  assert.equal(landsAt(GRENADE_BOT_MIN_THROW_CLEARANCE - 0.4), false, 'just inside it is refused');

  let low = 0.5;
  let high = 10;
  for (let i = 0; i < 24; i++) {
    const mid = (low + high) / 2;
    if (landsAt(mid)) high = mid; else low = mid;
  }
  assert.ok(Math.abs(high - GRENADE_BOT_MIN_THROW_CLEARANCE) < 0.15,
    `the threshold is ${high.toFixed(2)} m, the constant is ${GRENADE_BOT_MIN_THROW_CLEARANCE}`);
});

test('a grenade under a roof lands on the floor below it, not the roof', () => {
  const world = {
    getGroundHeight: () => 12,
    getGroundHeightBelow: (_x, y) => (y < 12 ? 0 : 12),
  };
  const live = grenade({ position: { x: 0, y: 2, z: 0 }, velocity: { x: 0, y: 0, z: 0 } });
  stepOfflineGrenades([live], 0.8, world, noObstacles, 0.8, {
    bots: [], jeeps: [], builds: [], player: null, playerTeam: 'blue',
  }, recorder().handlers);
  assert.ok(live.position.y < 1, `landed at ${live.position.y}, not on the roof`);
  assert.ok(live.landedAt !== null, 'landing armed the fuse');
});

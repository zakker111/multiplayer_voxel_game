// Bot role / kiting regression tests (run: node --test tests/*.test.mjs)
//
// The objective behaviour is the fragile part of the bot AI: every one of these
// cases was a measured failure before the roles landed (0 pickups and 0 captures
// in a 10-minute 10v10 bot-only match).
import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServerWorld } = require('../dist/tests/serverWorld.cjs');
const { ServerBot } = require('../dist/tests/serverBot.cjs');
const types = require('../dist/tests/sharedTypes.cjs');

const GROUND_Y = types.GROUND_LEVEL;

function ctxFor(world, targets = [], built = []) {
  return {
    world,
    serverTime: 0,
    targets,
    friendlyDroppedFlagPos: null,
    canSee: () => true,
    fireWeapon: () => {},
    buildBlock: (bot, pos) => {
      if (world.canBuild(pos.x, pos.y, pos.z)) {
        world.setVoxel(pos.x, pos.y, pos.z, 4, 3);
        built.push({ ...pos });
      }
    },
  };
}

function run(bot, ctx, ticks) {
  for (let i = 0; i < ticks; i++) {
    ctx.serverTime += 1 / 20;
    bot.botUpdate(1 / 20, ctx);
  }
}

test('an assault runner flanks a contact on its lane instead of duelling', () => {
  const world = new ServerWorld();
  const bot = new ServerBot('assault-test', { x: 0, y: GROUND_Y, z: -40 }, 'blue', 'Runner');
  bot.job = 'patrol';
  const enemy = { id: 'e1', position: { x: 0, y: GROUND_Y, z: -5 }, team: 'red', isDead: false, carryingFlag: false };
  const ctx = ctxFor(world, [enemy]);

  const states = [];
  for (let i = 0; i < 400; i++) { // 20s at the server step
    bot.botUpdate(0.05, ctx);
    ctx.serverTime += 0.05;
    states.push(bot.stateName);
  }

  assert.ok(states.includes('FLANK'), 'a contact on the lane is swung around, not walked past');
  assert.ok(states.includes('GRABFLAG'), 'the flank is a detour: the flag run resumes');
  assert.ok(bot.position.z > -30, `the runner keeps closing on the stand (z ${bot.position.z.toFixed(1)})`);
});

test('a flank run holds its wing point instead of turning with the body', () => {
  const world = new ServerWorld();
  const bot = new ServerBot('anchor-test', { x: 0, y: GROUND_Y, z: -60 }, 'blue', 'Flanker');
  bot.transition('FLANK', 0, 30);
  const enemy = { id: 'e1', position: { x: 0, y: GROUND_Y, z: 40 }, team: 'red', isDead: false, carryingFlag: false };
  const ctx = ctxFor(world, [enemy]);
  const gap = () => Math.hypot(bot.position.x - enemy.position.x, bot.position.z - enemy.position.z);
  const start = gap();

  ctx.serverTime = 0.05;
  bot.doFlank(enemy, gap(), ctx, ctx.serverTime);
  const wing = { ...bot.flankPoint };
  assert.ok(Math.abs(wing.x) > 20, `the run cut a wing off the lane (x ${wing.x.toFixed(1)})`);

  // A few strides down the leg: the point is held, so the target cannot rotate
  // with the runner and curve the approach into an orbit.
  for (let i = 0; i < 6; i++) {
    ctx.serverTime += 0.05;
    bot.doFlank(enemy, gap(), ctx, ctx.serverTime);
  }
  assert.deepEqual(bot.flankPoint, wing, 'the wing point is held while the body runs the leg');
  assert.ok(gap() < start - 1, `and the runner closes on the stand (${start.toFixed(1)} -> ${gap().toFixed(1)})`);

  // Reaching the wing cuts the next leg, closer in to the stand.
  bot.position.x = wing.x;
  bot.position.z = wing.z;
  ctx.serverTime += 0.05;
  bot.doFlank(enemy, gap(), ctx, ctx.serverTime);
  const next = bot.flankPoint;
  assert.notDeepEqual(next, wing, 'reaching a leg cuts the next one');
  assert.ok(Math.hypot(next.x - enemy.position.x, next.z - enemy.position.z)
    < Math.hypot(wing.x - enemy.position.x, wing.z - enemy.position.z),
    'and the next leg is closer to the stand');
});

test('a runner waiting at the rally point is not mistaken for a stuck bot', () => {
  // 180m out, alone: doGrabFlag deliberately stands still for 2.5s so a wave
  // can form up. The stuck detector fired 2.1s into that pause and dropped the
  // run for a 4s ADVANCE (measured: 86% of all recoveries on blue flag runs).
  const world = new ServerWorld();
  const bot = new ServerBot('staging-test', { x: 0, y: GROUND_Y, z: -40 }, 'blue', 'Waiter');
  bot.job = 'patrol';
  const ctx = ctxFor(world);
  ctx.blockedBy = () => false;
  const tick = (t) => {
    ctx.serverTime = t;
    bot.botUpdate(1 / 20, ctx);
  };

  tick(0.05);
  tick(0.1);
  tick(1.2); // the startup sample always reads as movement, whatever the spawn
  tick(2.2); // one dead sample inside the pause
  bot.stagingSince = 2.2; // a pause that begins mid-match, as most of them do
  tick(3.2); // a second dead sample: that is the stuck trigger
  assert.strictEqual(bot.stateName, 'GRABFLAG', 'the deliberate pause must not read as being stuck');
});

test('a bot at the stand walks onto the flag instead of duelling beside it', () => {
  // The flag run kept its lane and its anti-defender swing down to the stand: a
  // runner with a defender nearby curved 14-34m off the flag and never touched
  // it. Inside grab range the pickup owns the bot, defender or not.
  const world = new ServerWorld();
  const stand = types.RED_FLAG_POS;
  const bot = new ServerBot('grab-test', { x: stand.x + 13, y: GROUND_Y, z: stand.z + 3 }, 'blue', 'Taker');
  const enemy = {
    id: 'e1', position: { x: stand.x + 4, y: GROUND_Y, z: stand.z - 8 },
    team: 'red', isDead: false, carryingFlag: false,
  };
  const ctx = ctxFor(world, [enemy]);
  const gap = () => Math.hypot(bot.position.x - stand.x, bot.position.z - stand.z);
  const start = gap();
  assert.ok(start <= 14 && start > 7, `starts inside grab range, outside pickup (${start.toFixed(1)}m)`);

  run(bot, ctx, 60); // 3s at the server step
  assert.strictEqual(bot.stateName, 'GRABFLAG', 'the stand is the objective');
  assert.ok(gap() < 4, `and the body ends on the flag (${start.toFixed(1)} -> ${gap().toFixed(1)}m)`);
});

test('support bots hold a defensive post in front of their own flag', () => {
  const world = new ServerWorld();
  const bot = new ServerBot('support-test', { x: 0, y: GROUND_Y, z: -120 }, 'blue', 'Holder');
  bot.job = 'holder';
  const ctx = ctxFor(world);

  run(bot, ctx, 3);

  assert.strictEqual(bot.stateName, 'DEFEND', 'support bots defend, they do not join the attack');
  assert.ok(bot.defendPost, 'a defend post must be chosen');
  assert.ok(bot.defendPost.z > types.BLUE_FLAG_POS.z, 'the post sits in front of the home flag');
});

test('a carrier drops cover between itself and a chaser', () => {
  const world = new ServerWorld();
  const built = [];
  const bot = new ServerBot('carrier-test', { x: 0, y: GROUND_Y, z: 100 }, 'blue', 'Runner');
  bot.carryingFlag = true;
  const chaser = { id: 'e2', position: { x: 0, y: GROUND_Y, z: 110 }, team: 'red', isDead: false, carryingFlag: false };
  // Panic cover only widens existing cover: stand a wall one row behind the
  // target column so the carrier's screen has a real face to join.
  for (let x = -6; x <= 6; x++) {
    const y = world.getGroundHeight(x, 103);
    world.setVoxel(x, y, 103, types.VOXEL_BUILT, 3);
    world.setVoxel(x, y + 1, 103, types.VOXEL_BUILT, 3);
  }
  const ctx = ctxFor(world, [chaser], built);

  run(bot, ctx, 12);

  assert.strictEqual(bot.stateName, 'RETURN');
  assert.ok(built.length >= 2, `carrier should build cover, placed ${built.length}`);
  // The chaser is north of the carrier, so cover must be north of it too.
  assert.ok(built.every((c) => c.z > 100), 'cover belongs between carrier and chaser');
});

test('a carrier shoots a chaser behind it without breaking stride', () => {
  const world = new ServerWorld();
  const bot = new ServerBot('carrier-shoulder', { x: 0, y: GROUND_Y, z: 60 }, 'blue', 'Runner');
  bot.carryingFlag = true;
  // Behind the carrier, on the enemy side: exactly where a pursuer sits when
  // the body is pointed home.
  const chaser = { id: 'e8', position: { x: 0, y: GROUND_Y, z: 78 }, team: 'red', isDead: false, carryingFlag: false };
  const ctx = ctxFor(world, [chaser]);
  const shots = [];
  ctx.fireWeapon = (shooter, target) => shots.push(target.id);

  const start = { x: bot.position.x, z: bot.position.z };
  run(bot, ctx, 30);

  assert.strictEqual(bot.stateName, 'RETURN');
  assert.ok(shots.length >= 1, `the carrier must return fire, fired ${shots.length}`);
  assert.ok(shots.every((id) => id === 'e8'), 'the shot goes at the chaser');
  const travelled = Math.hypot(bot.position.x - start.x, bot.position.z - start.z);
  assert.ok(travelled > 4, `the carrier keeps running while shooting, moved ${travelled.toFixed(1)}m`);
  // Facing the chaser, not the waypoint: the chaser is north, so the body's
  // forward vector must point north while the feet still travel south.
  const fz = -Math.cos(bot.rotation.yaw);
  assert.ok(fz > 0.8, `the body turns onto the chaser behind it (forward z ${fz.toFixed(2)})`);
});

test('an empty magazine reloads instead of triggering a retreat', () => {
  const world = new ServerWorld();
  const bot = new ServerBot('reload-test', { x: 0, y: GROUND_Y, z: 0 }, 'blue', 'Shooter');
  bot.job = 'patrol';
  bot.currentAmmo = 0;
  bot.isReloading = false;
  const enemy = { id: 'e3', position: { x: 0, y: GROUND_Y, z: 30 }, team: 'red', isDead: false, carryingFlag: false };
  const ctx = ctxFor(world, [enemy]);

  run(bot, ctx, 1);

  assert.strictEqual(bot.isReloading, true, 'dry magazine must start a reload');
  assert.notStrictEqual(bot.stateName, 'RETREAT', 'no ammo is not a reason to abandon the objective');
});

test('a teammate carrying our flag pulls nearby bots into ESCORT', () => {
  const world = new ServerWorld();
  const bot = new ServerBot('escort-test', { x: 0, y: GROUND_Y, z: 100 }, 'blue', 'Escort');
  bot.job = 'holder';
  const carrier = { id: 'mate', position: { x: 4, y: GROUND_Y, z: 96 }, team: 'blue', isDead: false, carryingFlag: true };
  const ctx = ctxFor(world, [carrier]);

  run(bot, ctx, 2);

  assert.strictEqual(bot.stateName, 'ESCORT', 'support bots screen their carrier');
});

test('a duellist changing strafe side is not treated as stuck', () => {
  const world = new ServerWorld();
  const bot = new ServerBot('strafe-stuck', { x: 0, y: GROUND_Y, z: 0 }, 'blue', 'Duellist');
  const ctx = ctxFor(world, []);
  bot.botState = 'ENGAGE';
  bot.progressPos = { x: 0, y: GROUND_Y, z: 0 };
  bot.lastProgressCheckAt = 0;
  bot.velocity = { x: 4.5, y: 0, z: 0 };
  bot.position.x = 1.0; // one metre of net travel at full strafe speed
  ctx.serverTime = 1;
  bot.checkProgress(ctx);
  assert.strictEqual(bot.stuckStrikes, 0, 'a strafing duelist is not crawling');

  bot.botState = 'ADVANCE';
  bot.lastProgressCheckAt = 0;
  bot.progressPos = { x: bot.position.x - 1.0, y: GROUND_Y, z: bot.position.z };
  ctx.serverTime = 2;
  bot.checkProgress(ctx);
  assert.ok(bot.stuckStrikes >= 1, 'a walker covering 1 m of an 8 m sprint is stuck');
});

test('a rough-ground recovery keeps a retreat heading home, not to the enemy flag', () => {
  const flat = { getGroundHeight: () => GROUND_Y, getGroundHeightBelow: () => GROUND_Y, isSolid: () => false };
  const bot = new ServerBot('retreat-recover', { x: 0, y: GROUND_Y, z: 0 }, 'blue', 'Wounded');
  bot.job = 'patrol';
  bot.botState = 'RETREAT';
  bot.stateUntil = 100;
  bot.hp = 30;
  const ctx = {
    world: flat,
    serverTime: 10,
    targets: [],
    friendlyDroppedFlagPos: null,
    canSee: () => true,
    fireWeapon: () => {},
    buildBlock: () => {},
  };

  const planned = bot.planRoughGround(ctx, 10);

  assert.strictEqual(planned, true, 'the flat field has a heading toward home');
  assert.strictEqual(bot.stateName, 'RETREAT', 'a recovery does not cancel the withdrawal');
  assert.ok(bot.waypoint, 'the recovery sets a fresh leg');
  assert.ok(bot.waypoint.z < 0, `the leg heads toward home, not the enemy stand (z ${bot.waypoint.z.toFixed(1)})`);
});

test('a bot near an enemy carrying our flag turns to chase the carrier', () => {
  const world = new ServerWorld();
  const bot = new ServerBot('carrier-hunt', { x: 0, y: GROUND_Y, z: 0 }, 'blue', 'Hunter');
  bot.job = 'patrol';
  bot.stateUntil = 999;
  // 80 m away: past sight range (75 m), inside the 85 m flag-taken call.
  const carrier = { id: 'e-carrier', position: { x: 0, y: GROUND_Y, z: 80 }, team: 'red', isDead: false, carryingFlag: true };
  const ctx = ctxFor(world, [carrier]);

  run(bot, ctx, 20);

  assert.strictEqual(bot.stateName, 'ENGAGE', 'the stolen flag pulls the bot into a chase');
  assert.ok(bot.lastSeenEnemy && Math.abs(bot.lastSeenEnemy.z - carrier.position.z) < 1, 'the chase heads for the carrier');
  assert.ok(bot.position.z > 3, `the body moves toward the carrier (z ${bot.position.z.toFixed(1)})`);
});

test('a carrier across the map does not pull a defender off its post', () => {
  const world = new ServerWorld();
  const bot = new ServerBot('post-holder', { x: 0, y: GROUND_Y, z: 0 }, 'blue', 'Watcher');
  bot.job = 'holder';
  bot.botState = 'DEFEND';
  bot.stateUntil = 999;
  bot.defendPost = { x: 0, y: GROUND_Y, z: 0 };
  const farCarrier = { id: 'e-far', position: { x: 0, y: GROUND_Y, z: 300 }, team: 'red', isDead: false, carryingFlag: true };
  const ctx = ctxFor(world, [farCarrier]);

  run(bot, ctx, 10);

  assert.strictEqual(bot.stateName, 'DEFEND');
  assert.ok(Math.hypot(bot.position.x, bot.position.z) < 1.5, 'the guard stays on its post');
});

test('a defender walks to its cut-off post even when another enemy is closer', () => {
  const world = new ServerWorld();
  const bot = new ServerBot('cutoff-test', { x: 0, y: GROUND_Y, z: 0 }, 'blue', 'Guard');
  bot.job = 'holder';
  bot.botState = 'DEFEND';
  bot.stateUntil = 999;
  const home = { x: 0, z: types.BLUE_FLAG_POS.z };
  const rifleman = { id: 'e-rifle', position: { x: 0, y: GROUND_Y, z: 30 }, team: 'red', isDead: false, carryingFlag: false };
  const carrier = { id: 'e-carrier', position: { x: 60, y: GROUND_Y, z: 10 }, team: 'red', isDead: false, carryingFlag: true };
  const ctx = ctxFor(world, [rifleman, carrier]);
  const postDist = () => Math.hypot(bot.defendPost.x - bot.position.x, bot.defendPost.z - bot.position.z);
  // One tick picks the post; the rest walk to it.
  bot.doDefend(ctx, home, rifleman, 30, ctx.serverTime);
  const first = postDist();

  for (let i = 0; i < 40; i++) {
    ctx.serverTime += 0.05;
    bot.doDefend(ctx, home, rifleman, 30, ctx.serverTime);
  }

  assert.ok(bot.defendPost, 'the threat moves the post');
  // The post is a standing line on the carrier's path: between the carrier and
  // our stand, so the carrier must pass it on the way home.
  const homeToCarrier = Math.hypot(carrier.position.x - home.x, carrier.position.z - home.z);
  const postFromHome = Math.hypot(bot.defendPost.x - home.x, bot.defendPost.z - home.z);
  const postFromCarrier = Math.hypot(bot.defendPost.x - carrier.position.x, bot.defendPost.z - carrier.position.z);
  assert.ok(postFromHome < homeToCarrier && postFromCarrier < homeToCarrier,
    'the cut-off post sits between the carrier and our stand');
  assert.ok(postDist() < first, `the guard walks to the post (${first.toFixed(1)} -> ${postDist().toFixed(1)})`);
});

test('a pinned support builder does not push or leave its post for a cut-off', () => {
  // pin-builder-50 hashes to the builder job with a spare-spade roll below the
  // push share. A support pin (base engineer / gun crew) must still keep it on
  // the defensive side.
  const pinned = new ServerBot(
    'pin-builder-50', { x: 0, y: GROUND_Y, z: types.BLUE_FLAG_POS.z + 26 },
    'blue', 'Gun Crew', false, false, true, false, 2,
  );
  assert.strictEqual(pinned.job, 'builder');
  assert.strictEqual(pinned.role, 'support');
  assert.strictEqual(pinned.spareBuilder, false, 'pinned support never becomes a spare builder');

  const plain = new ServerBot(
    'pin-builder-50', { x: 0, y: GROUND_Y, z: types.BLUE_FLAG_POS.z + 26 },
    'blue', 'Builder',
  );
  assert.strictEqual(plain.job, 'builder');
  assert.strictEqual(plain.spareBuilder, true, 'the unpinned job keeps its push duty');

  const world = new ServerWorld();
  const home = { x: 0, z: types.BLUE_FLAG_POS.z };
  const post = { x: 0, y: GROUND_Y, z: home.z + 26 };
  pinned.engineer = false;
  pinned.fortifyStage = 2;
  pinned.botState = 'DEFEND';
  pinned.stateUntil = 999;
  pinned.defendPost = { ...post };
  const carrier = {
    id: 'e-pin-carry', position: { x: 40, y: GROUND_Y, z: home.z + 60 },
    team: 'red', isDead: false, carryingFlag: true,
  };
  const ctx = ctxFor(world, [carrier]);
  ctx.serverTime = 1;
  for (let i = 0; i < 20; i++) {
    ctx.serverTime += 0.05;
    pinned.doDefend(ctx, home, carrier, 50, ctx.serverTime);
  }
  assert.notStrictEqual(pinned.adaptMode, 'intercept', 'pinned support does not cut off a carrier');
  assert.ok(Math.hypot(pinned.position.x - post.x, pinned.position.z - post.z) < 2.5,
    'pinned support stays on its own post');
});

test('a duellist that truly stops still recovers', () => {
  const world = new ServerWorld();
  const bot = new ServerBot('strafe-stop', { x: 0, y: GROUND_Y, z: 0 }, 'blue', 'Duellist');
  const ctx = ctxFor(world, []);
  bot.botState = 'ENGAGE';
  bot.stateUntil = 999;
  bot.progressPos = { x: 0, y: GROUND_Y, z: 0 };
  bot.velocity = { x: 4.5, y: 0, z: 0 };
  ctx.serverTime = 1;
  bot.checkProgress(ctx);
  bot.lastProgressCheckAt = 0;
  ctx.serverTime = 2;
  bot.checkProgress(ctx);
  assert.ok(bot.recoveryAttempts >= 1, 'a duelist covering no ground is recovered');
  assert.strictEqual(bot.stateName, 'ENGAGE', 'the recovery does not break off the duel');
});

test('a retreat walks home after it reaches a recovery leg', () => {
  const world = new ServerWorld();
  const bot = new ServerBot('retreat-leg', { x: 0, y: GROUND_Y, z: 0 }, 'blue', 'Wounded');
  bot.botState = 'RETREAT';
  bot.stateUntil = 100;
  bot.waypoint = { x: 0.5, y: GROUND_Y, z: 0.5 }; // the fresh leg is already underfoot
  bot.wanderUntil = 100;
  bot.hp = 30;
  const ctx = ctxFor(world, []);
  ctx.serverTime = 1;
  for (let i = 0; i < 10; i++) {
    bot.doRetreat(ctx, { x: 0, z: types.BLUE_FLAG_POS.z }, ctx.serverTime);
    ctx.serverTime += 1 / 20;
  }
  assert.ok(bot.position.z < -0.5, `the body walks home instead of standing on the leg (z ${bot.position.z.toFixed(2)})`);
});

test('a carrier or a falling-back bot does not turn to chase the enemy carrier', () => {
  const world = new ServerWorld();
  const carrier = { id: 'e-carrier', position: { x: 0, y: GROUND_Y, z: 20 }, team: 'red', isDead: false, carryingFlag: true };

  const runner = new ServerBot('flag-runner', { x: 0, y: GROUND_Y, z: 0 }, 'blue', 'Runner');
  runner.job = 'patrol';
  runner.carryingFlag = true;
  runner.stateUntil = 999;
  run(runner, ctxFor(world, [carrier]), 4);
  assert.strictEqual(runner.stateName, 'RETURN', 'a carrier with our flag runs home');

  const hurt = new ServerBot('falling-back', { x: 0, y: GROUND_Y, z: 0 }, 'blue', 'Wounded');
  hurt.job = 'patrol';
  hurt.botState = 'RETREAT';
  hurt.stateUntil = 999;
  hurt.hp = 30;
  run(hurt, ctxFor(world, [carrier]), 4);
  assert.strictEqual(hurt.stateName, 'RETREAT', 'a bot falling back does not turn on the carrier');
});

test('a retreating bot in a hole keeps its withdrawal', () => {
  const bowl = (x, z) => (Math.abs(x) <= 3 && Math.abs(z) <= 3 ? 4 : 9);
  const world = { getGroundHeight: bowl, getGroundHeightBelow: bowl, isSolid: () => false };
  const bot = new ServerBot('retreat-pit', { x: 0, y: 4.5, z: 0 }, 'blue', 'Wounded');
  bot.botState = 'RETREAT';
  bot.stateUntil = 100;
  bot.hp = 30;
  bot.progressPos = { x: 0, y: 4.5, z: 0 };
  const ctx = {
    world,
    serverTime: 1,
    targets: [],
    friendlyDroppedFlagPos: null,
    canSee: () => true,
    fireWeapon: () => {},
    buildBlock: () => {},
  };
  bot.checkProgress(ctx);
  bot.lastProgressCheckAt = 0;
  ctx.serverTime = 2;
  bot.checkProgress(ctx);

  assert.strictEqual(bot.recoveryAttempts, 1, 'the hole woke the recovery');
  assert.strictEqual(bot.stateName, 'RETREAT', 'the spade gets the bot out without cancelling the withdrawal');
  assert.ok(bot.waypoint, 'the escape leg is set');
});

test('repeated recovery failures do not cancel a retreat or a duel', () => {
  const retreat = new ServerBot('stalled-retreat', { x: 0, y: GROUND_Y, z: 0 }, 'blue', 'Wounded');
  retreat.botState = 'RETREAT';
  retreat.waypoint = { x: 10, y: GROUND_Y, z: 0 };
  retreat.abandonStalledTask(20);
  assert.strictEqual(retreat.stateName, 'RETREAT', 'a stalled retreat still walks home');
  assert.strictEqual(retreat.waypoint, null, 'the stalled leg is dropped so home is the goal again');

  const duel = new ServerBot('stalled-duel', { x: 0, y: GROUND_Y, z: 0 }, 'blue', 'Fighter');
  duel.botState = 'ENGAGE';
  duel.waypoint = { x: 10, y: GROUND_Y, z: 0 };
  duel.abandonStalledTask(20);
  assert.strictEqual(duel.stateName, 'ENGAGE', 'a stalled duel is not turned into a flag run');
  assert.strictEqual(duel.waypoint, null);
});

test('a bot answering a dropped friendly flag keeps the drop leg after the state change', () => {
  const world = new ServerWorld();
  const bot = new ServerBot('drop-return', { x: 0, y: GROUND_Y, z: 0 }, 'blue', 'Guard');
  bot.job = 'holder';
  bot.botState = 'DEFEND';
  bot.stateUntil = 0;
  bot.wanderUntil = 1; // stale leg clock from an older run
  const drop = { x: 25, y: GROUND_Y, z: -40 };
  const ctx = ctxFor(world, []);
  ctx.friendlyDroppedFlagPos = drop;
  ctx.serverTime = 10;
  const random = Math.random;
  Math.random = () => 0.1; // under the 0.8 return chance
  try {
    bot.chooseObjective(ctx, ctx.serverTime, { x: 0, z: -100 });
  } finally {
    Math.random = random;
  }
  assert.strictEqual(bot.stateName, 'ADVANCE');
  assert.deepStrictEqual(bot.waypoint, drop, 'the waypoint is the dropped flag, not a random wander leg');
  assert.ok(bot.wanderUntil >= ctx.serverTime + 8, 'the leg clock belongs to the new drop leg');
});

test('a bot that dies mid-build starts the next life with a clean state', () => {
  const bot = new ServerBot('respawn-clean', { x: 0, y: GROUND_Y, z: 0 }, 'blue', 'Engineer');
  bot.job = 'holder';
  bot.engineer = true;
  bot.botState = 'TRENCH';
  bot.stateUntil = 500;
  bot.assistingBuild = true;
  bot.trenchPlan = [{ x: 1, y: GROUND_Y, z: 1 }];
  bot.digPlan = [{ x: 1, y: GROUND_Y - 1, z: 1 }];
  bot.trenchCenter = { x: 1, y: GROUND_Y, z: 1 };
  bot.trenchDoneAt = 10;
  bot.trenchPaceTick = 1.2;
  bot.lastTrenchCell = 4;
  bot.fortifyStage = 1;
  bot.lastStructureKind = 'trench';
  bot.waypoint = { x: 10, y: GROUND_Y, z: 10 };
  bot.suppressTargetId = 'gun-1';
  bot.suppressSince = 42;

  bot.refillBlocks();

  assert.strictEqual(bot.botState, 'ADVANCE', 'the work state does not survive death');
  assert.strictEqual(bot.stateUntil, 0);
  assert.strictEqual(bot.assistingBuild, false, 'a squad helper flag does not carry into the next life');
  assert.strictEqual(bot.trenchPlan, null);
  assert.strictEqual(bot.buildPlan, null);
  assert.strictEqual(bot.digPlan, null);
  assert.strictEqual(bot.trenchCenter, null);
  assert.strictEqual(bot.trenchDoneAt, null);
  assert.strictEqual(bot.fortifyStage, 0);
  assert.strictEqual(bot.lastStructureKind, null);
  assert.strictEqual(bot.waypoint, null);
  assert.strictEqual(bot.suppressTargetId, null);
  assert.strictEqual(bot.suppressSince, 0);
});

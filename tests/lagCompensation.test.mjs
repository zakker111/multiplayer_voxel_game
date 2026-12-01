// Lag compensation: the server hit-tests a shot against where the shooter's
// screen had the target when they fired, not against the live body. These drive
// the real ServerGame shot pipeline (the fallback ray and the client's claim).
//
// The target strafes across the aim line, which is how the error shows up in
// play: aiming at the body you were shown while the server's copy has already
// stepped aside by a body width.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');

/** A (blue) at z=10 firing north, B (red) at z=16. */
function arena() {
  const game = new ServerGame();
  const inbox = [];
  const aId = game.addPlayer({ send: (d) => inbox.push(JSON.parse(d)), readyState: 1 }, '127.0.0.1');
  const bId = game.addPlayer({ send: () => {}, readyState: 1 }, '127.0.0.1');
  game.handleMessage(aId, { type: 'join', team: 'blue', name: 'A' });
  game.handleMessage(bId, { type: 'join', team: 'red', name: 'B' });
  const a = game.players.get(aId);
  const b = game.players.get(bId);
  const y = game.world.getGroundHeight(10, 10);
  a.position = { x: 10, y, z: 10 };
  b.position = { x: 10, y, z: 16 };
  game.spawnProtectedUntil.delete(aId);
  game.spawnProtectedUntil.delete(bId);
  return { game, aId, bId, a, b, inbox, y };
}

/** B strafes 10 m/s across the lane; the server records a snapshot each tick. */
function strafe(env, ticks) {
  for (let i = 1; i <= ticks; i++) {
    env.b.position = { x: 10 + i * 0.5, y: env.y, z: 16 };
    env.game.update(0.05);
  }
}

/** Fire at x=aimX on B's lane, carrying the shooter's measured round trip. */
function shootAt(env, aimX, latencyMs, targetId) {
  const dx = aimX - 10;
  const dz = 16 - 10;
  const len = Math.hypot(dx, dz);
  env.game.lastShootTime.set(env.aId, 0);
  env.inbox.length = 0;
  env.game.handleShoot(
    env.aId,
    { x: 10, y: env.y + 1.6, z: 10 },
    { x: dx / len, y: 0, z: dz / len },
    targetId,
    false,
    latencyMs,
  );
}

test('a shot at the body the shooter saw hits at 200 ms, and misses without the rewind', () => {
  const env = arena();
  strafe(env, 4); // 0.2 s: B is two metres off the aim line
  const startHp = env.b.hp;

  // No round trip reported: only the client's smoothing lag is rewound, which
  // leaves the target further off the line than a body width.
  shootAt(env, 10, 0);
  assert.equal(env.b.hp, startHp, 'without lag compensation the round lands a body width behind');

  // 200 ms round trip: the target is rewound to where the shooter saw it.
  shootAt(env, 10, 200);
  assert.ok(env.b.hp < startHp, 'with lag compensation the shot hits where the shooter aimed');
  assert.ok(env.inbox.some((m) => m.type === 'hitConfirmed'), 'the shooter is told the hit landed');
});

test('a body with no recorded history is tested where it is now', () => {
  const env = arena();
  // No tick has run, so the rewind map is empty: the shot must fall back to the
  // live position instead of inventing a past one.
  env.b.position = { x: 12, y: env.y, z: 16 };
  const startHp = env.b.hp;

  shootAt(env, 10, 200);
  assert.equal(env.b.hp, startHp, 'no history means no rewind, and no accidental hit');
});

test('the rewind is capped, so a huge reported latency cannot reach across the map', () => {
  const env = arena();
  strafe(env, 18); // 0.9 s: B is nine metres off the line, far outside the window
  const startHp = env.b.hp;

  shootAt(env, 10, 5000);
  assert.equal(env.b.hp, startHp, 'the cap keeps the rewind under a quarter second');

  // The same shot at the live body still lands: only the rewind is capped.
  shootAt(env, env.b.position.x, 0);
  assert.ok(env.b.hp < startHp, 'a shot at the body where it is now still hits');
});

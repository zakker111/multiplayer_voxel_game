// Shared bot rules (run: node --test tests/*.test.mjs)
//
// The server FSM and the offline tactical loop both fight with these numbers and
// predicates. They used to keep private copies, and the copies drifted (the
// offline nest was recruited from 10m, held 20s with no target, and had no
// low-HP exit). These tests pin the shared values so a change made for one host
// is a change both hosts get, and pin the boundary cases the two comment blocks
// describe.
import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {
  BOT_BUILD_SIGHT_RANGE, BOT_EYE_HEIGHT, BOT_IDLE_WATCHDOG_SECONDS, BOT_LOS_TOLERANCE,
  GUN_IDLE_SECONDS, GUN_LEAVE_HP, GUN_RECRUIT_RANGE,
  botCanSee, botShouldAbandonIdleGun, botShouldLeaveGun,
} = require('../dist/tests/botBrain.cjs');

test('the shared numbers are the ones both hosts used to copy', () => {
  assert.strictEqual(BOT_EYE_HEIGHT, 1.6);
  assert.strictEqual(BOT_IDLE_WATCHDOG_SECONDS, 10);
  assert.strictEqual(BOT_LOS_TOLERANCE, 0.1);
  assert.strictEqual(BOT_BUILD_SIGHT_RANGE, 212, 'past the nest 200 m reach plus the 12 m standoff');
  assert.strictEqual(GUN_RECRUIT_RANGE, 16);
  assert.strictEqual(GUN_IDLE_SECONDS, 12);
  assert.strictEqual(GUN_LEAVE_HP, 0.35);
});

test('a clear line of sight is seen, and a hill in the way is not', () => {
  const eye = { x: 0, y: 1.6, z: 0 };
  const target = { x: 40, y: 1.6, z: 0 };
  assert.strictEqual(botCanSee(eye, target, () => null), true, 'no terrain hit');
  assert.strictEqual(botCanSee(eye, target, () => 20), false, 'a hit halfway blocks the view');
  // A hit that lands within the tolerance of the target is the target's own
  // voxel face, not cover.
  assert.strictEqual(botCanSee(eye, target, () => 40 - 0.05), true);
  assert.strictEqual(botCanSee(eye, target, () => 40 - 0.2), false);
});

test('a bot is not blinded by its own face', () => {
  const eye = { x: 0, y: 1.6, z: 0 };
  assert.strictEqual(botCanSee(eye, { x: 0.1, y: 1.6, z: 0 }, () => 0), true,
    'shorter than the 0.5m minimum is treated as visible without a ray');
});

test('a gun is left when the belt is dry or the gunner is nearly dead', () => {
  assert.strictEqual(botShouldLeaveGun({ ammo: 0, hp: 130, maxHp: 130 }), true, 'dry belt');
  assert.strictEqual(botShouldLeaveGun({ ammo: 20, hp: 130, maxHp: 130 }), false);
  assert.strictEqual(botShouldLeaveGun({ ammo: 20, hp: 46, maxHp: 130 }), false, 'just above the floor');
  assert.strictEqual(botShouldLeaveGun({ ammo: 20, hp: 45.5, maxHp: 130 }), true, '35% of 130 is 45.5');
  assert.strictEqual(botShouldLeaveGun({ ammo: 20, hp: 45, maxHp: 130 }), true);
  assert.strictEqual(botShouldLeaveGun({ ammo: 1, hp: 10, maxHp: 130 }), true);
});

test('an idle gun is abandoned at the shared limit, not later', () => {
  assert.strictEqual(botShouldAbandonIdleGun(0), false);
  assert.strictEqual(botShouldAbandonIdleGun(GUN_IDLE_SECONDS), false);
  assert.strictEqual(botShouldAbandonIdleGun(GUN_IDLE_SECONDS + 0.01), true);
});

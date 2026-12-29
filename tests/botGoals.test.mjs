// The shared flag-goal order: both bot hosts read one priority list and one
// lane-closing rule from src/shared/botGoals.ts, so the copies cannot drift.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chooseFlagGoal, flagLaneOffsetMetres, laneClosingFactor } = require('../dist/tests/botGoals.cjs');

const base = {
  carryingFlag: false,
  enemyFlagOnStand: true,
  enemyStandDistance: 200,
  enemyDropDistance: Infinity,
  ownDropDistance: Infinity,
  enemyCarrierDistance: Infinity,
  mateCarriesEnemyFlag: false,
  mateCarrierDistance: Infinity,
  enemyFlagRespawning: false,
  homeRole: false,
  defender: false,
  runner: true,
};
const serverRules = {
  grabRange: 14, dropRescueRange: 45, ownDropRange: -1, carrierChaseRange: -1, escortRange: 120,
};
const offlineRules = {
  grabRange: 14, dropRescueRange: 60, ownDropRange: 95, carrierChaseRange: 85, escortRange: Infinity,
  homeRolesAlwaysChase: true, homeDefendersAlwaysRescue: true,
  escortForRunnersOnly: true, dropForRunnersAlways: true, waitAtRespawningStand: true,
};

test('carrying the flag always wins', () => {
  const goal = chooseFlagGoal({ ...base, carryingFlag: true, enemyStandDistance: 5, enemyDropDistance: 2 }, serverRules);
  assert.equal(goal, 'RETURN');
});

test('the stand underfoot wins over a distant drop', () => {
  assert.equal(chooseFlagGoal({ ...base, enemyStandDistance: 12, enemyDropDistance: 40 }, serverRules), 'GRAB_STAND');
  assert.equal(chooseFlagGoal({ ...base, enemyStandDistance: 60, enemyDropDistance: 40 }, serverRules), 'GRAB_DROP');
});

test('the server rules leave the stolen-flag chase and own-drop rescue off', () => {
  assert.equal(chooseFlagGoal({ ...base, enemyStandDistance: 200, ownDropDistance: 5 }, serverRules), null);
  assert.equal(chooseFlagGoal({ ...base, enemyStandDistance: 200, enemyCarrierDistance: 30 }, serverRules), null);
});

test('the offline rules chase and rescue from a home post at any range', () => {
  assert.equal(chooseFlagGoal(
    { ...base, enemyStandDistance: 300, enemyCarrierDistance: 400, homeRole: true }, offlineRules), 'INTERCEPT');
  assert.equal(chooseFlagGoal(
    { ...base, enemyStandDistance: 300, ownDropDistance: 400, defender: true }, offlineRules), 'RESCUE_OWN');
  assert.equal(chooseFlagGoal(
    { ...base, enemyStandDistance: 300, ownDropDistance: 400, defender: false }, offlineRules), null);
});

test('offline runners always secure a dropped enemy flag and escort', () => {
  assert.equal(chooseFlagGoal({ ...base, enemyStandDistance: 300, enemyDropDistance: 280 }, offlineRules), 'GRAB_DROP');
  assert.equal(chooseFlagGoal(
    { ...base, enemyStandDistance: 300, mateCarriesEnemyFlag: true }, offlineRules), 'ESCORT');
  assert.equal(chooseFlagGoal(
    { ...base, enemyStandDistance: 300, mateCarriesEnemyFlag: true, runner: false, homeRole: true }, offlineRules), null);
});

test('the offline rules wait at a respawning stand', () => {
  assert.equal(chooseFlagGoal({ ...base, enemyStandDistance: 300, enemyFlagRespawning: true, runner: true }, offlineRules), 'WAIT_STAND');
  assert.equal(chooseFlagGoal({ ...base, enemyStandDistance: 300, enemyFlagRespawning: true, runner: false }, offlineRules), null);
});

test('the lane closes on the stand and keeps its side', () => {
  assert.equal(flagLaneOffsetMetres(200, 1, 36, 46, 16), 36);
  assert.equal(flagLaneOffsetMetres(16, 1, 36, 46, 16), 0);
  assert.equal(flagLaneOffsetMetres(31, 1, 36, 46, 16), 18);
  assert.equal(flagLaneOffsetMetres(200, -1, 36, 46, 16), -36);
  assert.equal(flagLaneOffsetMetres(200, 0, 36, 46, 16), 0);
  assert.equal(laneClosingFactor(5, 30, 5), 0);
  assert.equal(laneClosingFactor(30, 30, 5), 1);
  assert.equal(laneClosingFactor(10, 30, 5), 0.2);
});

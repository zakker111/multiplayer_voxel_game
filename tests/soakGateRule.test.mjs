// The soak gate's pickup rule, proven on a made-up report.
//
// The gate lives in scripts/lib/soakGate.mjs and scripts/measure-bots.mjs asks
// it for the verdict. This test feeds it a report where the bots fought and
// died but never touched a flag, and requires the gate to fail with the pickup
// rule named — so the rule cannot quietly stop working.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const {
  evaluateSoakGate, pickupMinimum, PICKUPS_PER_BOT_MINUTE,
  isPickupOnlyFailure, retryClearsPickupMinimum,
} = createRequire(import.meta.url)(path.join(root, 'scripts/lib/soakGate.mjs'));

/** A soak report that passes every rule, before the caller changes one field. */
const cleanReport = (overrides = {}) => ({
  freezes: 0,
  recoveries: 20,
  playerCount: 20,
  minutes: 10,
  pickups: 12,
  worstPathMetres: 0,
  worstPath: '',
  homeTrenchLines: {
    blue: { columnsBuilt: 45, columnsTotal: 45, finishedAtSeconds: 48 },
    red: { columnsBuilt: 45, columnsTotal: 45, finishedAtSeconds: 51 },
  },
  ...overrides,
});

test('a soak with no flag pickup fails the gate', () => {
  const verdict = evaluateSoakGate(cleanReport({ pickups: 0 }));
  assert.equal(verdict.ok, false, 'the gate must fail a match that never reached a flag');
  assert.ok(
    verdict.problems.some((p) => p.includes('0 flag pickup(s)') && p.includes('never reached a flag')),
    `the failure must name the pickup rule, got: ${verdict.problems.join('; ')}`,
  );
  // The other rules pass in this report, so the pickup rule alone decides it.
  assert.equal(verdict.problems.length, 1);
});

test('the pickup minimum is one per 100 bot-minutes, never below one', () => {
  assert.equal(pickupMinimum(20, 10), 2);
  assert.equal(pickupMinimum(40, 10), 4);
  assert.equal(pickupMinimum(16, 5), 1);
  assert.equal(pickupMinimum(2, 1), 1, 'a tiny roster still needs one touch');
  assert.ok(Math.abs(PICKUPS_PER_BOT_MINUTE - 1 / 100) < 1e-12);
});

test('a soak exactly at the minimum passes, one under fails', () => {
  const minimum = pickupMinimum(20, 10);
  assert.equal(evaluateSoakGate(cleanReport({ pickups: minimum })).ok, true,
    'the minimum is a floor, not a strict excess');
  const under = evaluateSoakGate(cleanReport({ pickups: minimum - 1 }));
  assert.equal(under.ok, false);
  assert.ok(under.problems.some((p) => p.includes(`minimum of ${minimum}`)));
});

test('the real soak script asks this module for its verdict', () => {
  const script = fs.readFileSync(path.join(root, 'scripts/measure-bots.mjs'), 'utf8');
  assert.match(script, /from '\.\/lib\/soakGate\.mjs'/, 'the script must import the gate rules');
  assert.match(script, /evaluateSoakGate\(\{/, 'the script must ask the gate for the verdict');
  assert.match(script, /\[bot soak gate\] FAIL: \$\{verdict\.problems\.join/,
    'the script must print the gate problems');
});

test('only a pickup-only failure earns a retry', () => {
  const pickup = evaluateSoakGate(cleanReport({ pickups: 0 }));
  assert.equal(isPickupOnlyFailure(pickup.problems), true, 'a lone pickup miss is worth one more run');
  const mixed = evaluateSoakGate(cleanReport({ pickups: 0, freezes: 1 }));
  assert.equal(isPickupOnlyFailure(mixed.problems), false, 'a freeze stops the soak at once');
  const frozen = evaluateSoakGate(cleanReport({ freezes: 1 }));
  assert.equal(isPickupOnlyFailure(frozen.problems), false);
  assert.equal(isPickupOnlyFailure([]), false);
});

test('either run clearing the minimum passes the retry', () => {
  assert.deepEqual(retryClearsPickupMinimum(1, 1, 16, 5), { minimum: 1, firstPickups: 1, secondPickups: 1, passed: true });
  // 20 bots for 10 minutes needs 2: a lone 1 is unlucky, 3 clears it.
  assert.equal(retryClearsPickupMinimum(1, 3, 20, 10).passed, true);
  assert.equal(retryClearsPickupMinimum(0, 0, 20, 10).passed, false, 'two empty runs are a real defect');
  assert.equal(retryClearsPickupMinimum(1, 1, 20, 10).passed, false, 'two short runs are a real defect');
});

test('the soak script retries a pickup-only failure once', () => {
  const script = fs.readFileSync(path.join(root, 'scripts/measure-bots.mjs'), 'utf8');
  assert.match(script, /isPickupOnlyFailure\(verdict\.problems\)/, 'the retry must be limited to the pickup rule');
  assert.match(script, /retryClearsPickupMinimum\(/, 'the retry must use the either-run rule');
  assert.match(script, /spawnSync\(process\.execPath, \[fileURLToPath\(import\.meta\.url\)/, 'the retry must run the soak again');
});

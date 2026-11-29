// Game-loop liveness (run: node --test tests/*.test.mjs)
//
// /api/health used to answer "ok" from Express alone, so a tick loop that threw
// on every frame (caught and logged, the round still "running") or stopped
// advancing looked healthy to Docker and Render. These cases pin the window the
// endpoint judges it by.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { LoopHealth, LOOP_STALE_MS } = require('../dist/tests/loopHealth.cjs');

test('a fresh loop is healthy and reports its age', () => {
  const health = new LoopHealth(5000, 1000);
  assert.deepEqual(health.check(1000), { ok: true, lastOkAgoMs: 0, staleMs: 5000 });
});

test('a loop that has not finished a frame inside the budget is unhealthy', () => {
  const health = new LoopHealth(5000, 1000);
  assert.equal(health.check(1000 + 4999).ok, true, 'still inside the budget');
  assert.equal(health.check(1000 + 5000).ok, true, 'the boundary itself is healthy');
  const stale = health.check(1000 + 5001);
  assert.equal(stale.ok, false);
  assert.equal(stale.lastOkAgoMs, 5001, 'the age says how long the loop has been stuck');
});

test('a completed frame makes a stale loop healthy again', () => {
  const health = new LoopHealth(5000, 1000);
  assert.equal(health.check(20000).ok, false);
  health.beat(20001);
  assert.deepEqual(health.check(20040), { ok: true, lastOkAgoMs: 39, staleMs: 5000 });
});

test('the default budget covers a slow tick and not a dead loop', () => {
  assert.equal(LOOP_STALE_MS, 5000, '100 missed frames at 20Hz');
  const health = new LoopHealth(LOOP_STALE_MS, 0);
  assert.equal(health.check(LOOP_STALE_MS).ok, true);
  assert.equal(health.check(LOOP_STALE_MS + 1).ok, false);
});

test('a clock that steps backwards never reports a negative age', () => {
  const health = new LoopHealth(5000, 5000);
  assert.deepEqual(health.check(4000), { ok: true, lastOkAgoMs: 0, staleMs: 5000 });
});

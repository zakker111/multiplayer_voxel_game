// The HUD latency readout.
//
// A Pages session once showed `23591ms` for a whole match while the tunnel's
// real round trip was 23–107ms: the probe counted down in simulated frame time,
// so a paused render loop stopped asking, and the answer to the last ping came
// back 23s late. These cases pin the two rules that keep a number like that off
// the HUD — a backlog sample is dropped, and a readout with nothing fresh is 0
// (which the HUD renders as no badge at all).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  LatencyTracker, LATENCY_SAMPLE_MAX_MS, LATENCY_READOUT_MAX_AGE_MS,
} = require('../dist/tests/latency.cjs');

test('a prompt pong reads back as the round trip', () => {
  const tracker = new LatencyTracker();
  assert.equal(tracker.sample(10_000, 10_042), true);
  assert.equal(tracker.read(10_042), 42);
  assert.equal(tracker.read(10_042 + LATENCY_READOUT_MAX_AGE_MS), 42, 'a sample at the age limit still shows');
});

test('a same-machine round trip still shows a badge', () => {
  const tracker = new LatencyTracker();
  assert.equal(tracker.sample(10_000, 10_000), true, 'a 0 ms round trip is a real sample');
  assert.equal(tracker.read(10_000), 1, 'and reads 1 ms, because 0 means no fresh sample');
  const subMillisecond = new LatencyTracker();
  subMillisecond.sample(10_000, 10_000.4);
  assert.equal(subMillisecond.read(10_000.4), 1, 'a sub-millisecond trip rounds up, not down to the empty value');
});

test('the pong that queued behind a paused loop is not a latency reading', () => {
  const tracker = new LatencyTracker();
  tracker.sample(10_000, 10_030);
  assert.equal(tracker.read(10_040), 30, 'the good sample shows while it is fresh');
  assert.equal(tracker.sample(10_000, 33_591), false,
    'a 23.6s-old ping answered now is queue time, not the tunnel');
  assert.equal(tracker.read(33_591), 0,
    'by then the last good sample has aged out, so the HUD shows no number rather than the stale one');
  assert.equal(LATENCY_SAMPLE_MAX_MS, 2000);

  // With no plausible sample yet, the readout is empty rather than huge.
  const fresh = new LatencyTracker();
  fresh.sample(0, 23_591);
  assert.equal(fresh.read(23_591), 0);
});

test('a late answer from an older probe cannot replace a newer reading', () => {
  const tracker = new LatencyTracker();
  tracker.sample(10_000, 10_040);
  assert.equal(tracker.sample(9_900, 10_050), false, 'the probe was sent before the one already read');
  assert.equal(tracker.read(10_050), 40, 'the newer reading stays');

  tracker.sample(10_100, 10_150);
  assert.equal(tracker.read(10_150), 50);
});

test('a clock rollback does not keep the last reading alive', () => {
  const tracker = new LatencyTracker();
  tracker.sample(10_000, 10_030);
  assert.equal(tracker.read(9_000), 0, 'a time before the sample cannot make it fresh');
  assert.equal(tracker.read(Number.NaN), 0);
});

test('nothing fresh for too long shows no number at all', () => {
  const tracker = new LatencyTracker();
  tracker.sample(10_000, 10_030);
  assert.equal(tracker.read(10_030 + LATENCY_READOUT_MAX_AGE_MS), 30);
  assert.equal(tracker.read(10_030 + LATENCY_READOUT_MAX_AGE_MS + 1), 0,
    'a readout older than the limit is a stale number, so the HUD shows none');
});

test('impossible samples are ignored and reset clears the readout', () => {
  const tracker = new LatencyTracker();
  tracker.sample(10_000, 10_025);
  assert.equal(tracker.sample(10_500, 10_400), false, 'a pong from the future is not a round trip');
  assert.equal(tracker.sample(Number.NaN, 10_400), false);
  assert.equal(tracker.read(10_025), 25, 'ignored samples changed nothing');

  tracker.reset();
  assert.equal(tracker.read(10_025), 0);
});

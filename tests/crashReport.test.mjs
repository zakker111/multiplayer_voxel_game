// Out-of-band error/crash reporting (run: node --test tests/*.test.mjs)
//
// The host log is the full record, but nobody watches a log file on a dead
// box. These cases pin the parts that decide whether the report is usable: one
// post per incident with the service/environment/release fields, identical
// storms folded (and their count carried), a global budget, a sink that is down
// never throwing into the caller or leaking the webhook URL, an uncaught
// exception reported before exit, a rejection reported without one, and the
// loop watchdog alerting once per dead episode plus its recovery.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {
  createCrashReporter, describeThrown, installProcessErrorHandlers, startLoopWatchdog,
} = require('../dist/tests/crashReport.cjs');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A reporter on a fake clock with a recording sink. */
function harness(overrides = {}) {
  const sent = [];
  const logs = [];
  let clock = 1_000_000;
  const reporter = createCrashReporter({
    url: 'https://alerts.example/hook/secret-token',
    environment: 'test',
    service: 'voxel-fps-test',
    release: '9.9.9',
    now: () => clock,
    send: async (_url, body) => {
      sent.push(JSON.parse(body));
      return { ok: true, status: 200 };
    },
    log: (level, message) => logs.push(`${level}:${message}`),
    ...overrides,
  });
  return { reporter, sent, logs, advance: (ms) => { clock += ms; } };
}

test('reporting is off, and sends nothing, without a webhook URL', async () => {
  const reporter = createCrashReporter({ url: '', send: () => { throw new Error('must not send'); } });
  assert.equal(reporter.enabled, false);
  assert.equal(await reporter.report({ kind: 'boot-failure', message: 'no sink' }), false);
});

test('the service name defaults to the public or dev identity', () => {
  assert.equal(createCrashReporter({ environment: 'production' }).service, 'voxel-fps-public');
  assert.equal(createCrashReporter({ environment: 'development' }).service, 'voxel-fps-dev');
  assert.equal(createCrashReporter({ environment: 'staging', service: 'my-unit' }).service, 'my-unit');
});

test('one incident posts the service, environment, release and throwable', async () => {
  const h = harness();
  const error = new Error('tick exploded');
  const ok = await h.reporter.report({
    kind: 'tick-failure',
    ...describeThrown(error),
    context: { sockets: 3, phase: 'live' },
  });

  assert.equal(ok, true);
  assert.equal(h.sent.length, 1);
  const [body] = h.sent;
  assert.equal(body.event, 'tick-failure');
  assert.equal(body.service, 'voxel-fps-test');
  assert.equal(body.environment, 'test');
  assert.equal(body.release, '9.9.9');
  assert.equal(body.message, 'tick exploded');
  assert.match(body.stack, /tick exploded/);
  assert.equal(body.context.sockets, 3);
  assert.equal(body.context.phase, 'live');
  assert.equal(typeof body.pid, 'number');
  assert.equal(typeof body.uptimeSec, 'number');
  assert.match(body.at, /^\d{4}-\d\d-\d\dT/);
  // One body works for a chat channel or a collector, whichever the URL is.
  assert.equal(body.text, '[voxel-fps-test] tick-failure: tick exploded');
  assert.equal(body.content, body.text);
});

test('an identical incident is folded, and its count rides the next report', async () => {
  const h = harness();
  const incident = { kind: 'tick-failure', message: 'same frame error' };

  await h.reporter.report(incident);
  assert.equal(await h.reporter.report(incident), false, 'the repeat inside the window is folded');
  assert.equal(h.sent.length, 1);

  h.advance(61_000);
  await h.reporter.report(incident);
  assert.equal(h.sent.length, 2);
  assert.equal(h.sent[1].suppressed, 1, 'the folded report is counted, not lost');

  // A different incident is not folded against it.
  await h.reporter.report({ kind: 'boot-failure', message: 'another failure' });
  assert.equal(h.sent.length, 3);
  assert.equal(h.sent[2].suppressed, undefined);
});

test('a distinct-incident storm is capped and the remainder counted', async () => {
  const h = harness({ maxPerWindow: 5, windowMs: 60_000 });
  for (let i = 0; i < 6; i++) await h.reporter.report({ kind: 'tick-failure', message: `frame ${i}` });

  assert.equal(h.sent.length, 5, 'five posts in the window');
  assert.equal(h.sent[4].message, 'frame 4');

  h.advance(61_000);
  await h.reporter.report({ kind: 'tick-failure', message: 'frame 6' });
  assert.equal(h.sent.length, 6);
  assert.equal(h.sent[5].suppressed, 1);
});

test('a dead or refusing sink never throws, and never logs the webhook URL', async () => {
  const h = harness({
    send: async () => {
      throw new Error('connect ECONNREFUSED');
    },
  });
  assert.equal(await h.reporter.report({ kind: 'boot-failure', message: 'network down' }), false);
  assert.equal(h.logs.length, 1);
  assert.match(h.logs[0], /error reporting unavailable: connect ECONNREFUSED/);
  assert.doesNotMatch(h.logs[0], /alerts\.example|secret-token/);

  const refusing = harness({ send: async () => ({ ok: false, status: 500 }) });
  assert.equal(await refusing.reporter.report({ kind: 'boot-failure', message: 'one' }), false);
  assert.equal(await refusing.reporter.report({ kind: 'boot-failure', message: 'two' }), false);
  assert.equal(refusing.logs.length, 1, 'the sink being down is logged once a minute, not per incident');
  assert.match(refusing.logs[0], /HTTP 500/);
  assert.doesNotMatch(refusing.logs[0], /alerts\.example|secret-token/);
});

test('flush waits for an in-flight report, bounded by its timeout', async () => {
  let release;
  let calls = 0;
  const gate = new Promise((resolve) => { release = resolve; });
  const h = harness({ send: async () => { calls++; await gate; return { ok: true, status: 200 }; } });

  void h.reporter.report({ kind: 'boot-failure', message: 'slow hook' });
  await h.reporter.flush(5);
  assert.equal(calls, 1, 'the send started and flush gave up at its own deadline');

  release();
  await h.reporter.flush(1000);
  assert.equal(calls, 1, 'and waited for the send that was still going');
});

test('describeThrown survives non-Error throws', () => {
  assert.equal(describeThrown(new Error('boom')).message, 'boom');
  assert.equal(describeThrown('just a string').message, 'just a string');
  assert.equal(describeThrown({ code: 42 }).message, '{"code":42}');
  assert.equal(describeThrown(undefined).message, 'undefined');
});

test('an uncaught exception is reported, then the process exits 1', async () => {
  const reported = [];
  const reporter = {
    enabled: true,
    service: 'test',
    report: async (incident) => { reported.push(incident); return true; },
    flush: async () => {},
  };
  let exitCode = null;
  const handlers = installProcessErrorHandlers({
    reporter,
    log: () => {},
    exit: (code) => { exitCode = code; },
    flushMs: 50,
  });
  try {
    handlers.uncaught(new Error('uncaught boom'));
    await sleep(30);
    assert.equal(reported.length, 1);
    assert.equal(reported[0].kind, 'uncaught-exception');
    assert.equal(reported[0].message, 'uncaught boom');
    assert.equal(exitCode, 1, 'a fatal throw still ends the process');
  } finally {
    handlers.detach();
  }
});

test('an unhandled rejection is reported but does not end the match', async () => {
  const reported = [];
  const reporter = {
    enabled: true,
    service: 'test',
    report: async (incident) => { reported.push(incident); return true; },
    flush: async () => {},
  };
  let exited = false;
  const handlers = installProcessErrorHandlers({
    reporter,
    log: () => {},
    exit: () => { exited = true; },
  });
  try {
    handlers.rejection(new Error('rejected later'));
    await sleep(30);
    assert.equal(reported.length, 1);
    assert.equal(reported[0].kind, 'unhandled-rejection');
    assert.equal(exited, false);
  } finally {
    handlers.detach();
  }
});

test('the loop watchdog alerts once per dead episode and reports the recovery', () => {
  const reported = [];
  let nowMs = 5_000;
  let state = { ok: true, lastOkAgoMs: 0, staleMs: 5000 };
  let beat = null;
  const stop = startLoopWatchdog({
    reporter: {
      enabled: true,
      service: 'test',
      report: async (incident) => { reported.push(incident); return true; },
      flush: async () => {},
    },
    health: { check: () => state },
    log: () => {},
    now: () => nowMs,
    setInterval: (run) => { beat = run; return 0; },
    clearInterval: () => { beat = null; },
  });

  beat();
  assert.equal(reported.length, 0, 'a healthy loop says nothing');

  state = { ok: false, lastOkAgoMs: 6000, staleMs: 5000 };
  nowMs += 1000;
  beat();
  beat();
  assert.equal(reported.length, 1, 'a dead loop is one alert, not one per second');
  assert.equal(reported[0].kind, 'loop-dead');
  assert.match(reported[0].message, /stopped finishing frames/);
  assert.deepEqual(reported[0].context, { lastOkAgoMs: 6000, staleMs: 5000 });

  state = { ok: true, lastOkAgoMs: 0, staleMs: 5000 };
  nowMs += 2000;
  beat();
  assert.equal(reported.length, 2);
  assert.equal(reported[1].kind, 'loop-recovered');
  // The alert is raised on the first stale check (nowMs 6000), not at the last
  // healthy beat, so recovery at 8000 reports 2000 ms of observed death.
  assert.equal(reported[1].context.deadForMs, 2000);

  stop();
  assert.equal(beat, null, 'the watchdog interval is cleared');
  assert.equal(reported.length, 2);
});

test('a circular context is reported as unserializable instead of throwing', async () => {
  const h = harness();
  const context = { phase: 'live' };
  context.self = context;
  assert.equal(await h.reporter.report({ kind: 'tick-failure', message: 'circular', context }), true);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].context, '[unserializable context]');
});

// Ordered shutdown (run: node --test tests/*.test.mjs)
//
// docker stop, a Render redeploy and systemd all send SIGTERM, and without a
// handler the process died mid-tick with live sockets. These cases pin what the
// handler relies on: the steps run in order and the exit waits for the listener,
// a second stop repeats nothing, the grace timer is only a fallback, and one
// broken step cannot strand the rest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createShutdown, createGracefulStop } = require('../dist/tests/shutdown.cjs');

test('a graceful stop warns players, waits, then runs the ordered exit', () => {
  const announced = [];
  const calls = [];
  let pending = null;
  const stop = createGracefulStop({
    announce: (message) => {
      announced.push(message);
      return 4;
    },
    shutdown: () => calls.push('shutdown'),
    seconds: 60,
    onAnnounced: (players, seconds) => calls.push(`announced:${players}:${seconds}`),
    schedule: (run, ms) => {
      pending = { run, ms };
    },
  });

  stop();
  assert.deepEqual(announced, ['Server shutting down in 60 seconds']);
  assert.deepEqual(calls, ['announced:4:60'], 'players are warned before anything closes');
  assert.equal(pending.ms, 60_000, 'the exit waits out the whole notice');
  stop(5);
  assert.equal(pending.ms, 60_000, 'a second command cannot stack another notice');

  pending.run();
  assert.deepEqual(announced, ['Server shutting down in 60 seconds', 'Server shutting down now']);
  assert.deepEqual(calls, ['announced:4:60', 'shutdown']);
});

test('an explicit notice length overrides the configured one', () => {
  let delay = null;
  const stop = createGracefulStop({
    announce: () => 1,
    shutdown: () => {},
    seconds: 60,
    schedule: (_run, ms) => {
      delay = ms;
    },
  });
  stop(15);
  assert.equal(delay, 15_000);
});

test('a zero notice closes at once without waking anyone', () => {
  const announced = [];
  const calls = [];
  let scheduled = 0;
  const stop = createGracefulStop({
    announce: (message) => announced.push(message),
    shutdown: () => calls.push('shutdown'),
    seconds: 0,
    schedule: () => scheduled++,
  });

  stop();
  assert.deepEqual(calls, ['shutdown']);
  assert.deepEqual(announced, []);
  assert.equal(scheduled, 0);
});

test('the stop order is intake, clients, listener, then exit', () => {
  const calls = [];
  let listenerClosed;
  const shutdown = createShutdown({
    stopIntake: () => calls.push('stopIntake'),
    closeClients: () => calls.push('closeClients'),
    closeListener: (done) => {
      calls.push('closeListener');
      listenerClosed = done;
    },
    exit: () => calls.push('exit'),
  });

  shutdown();
  assert.deepEqual(calls, ['stopIntake', 'closeClients', 'closeListener'], 'nothing exits while connections drain');
  listenerClosed();
  assert.deepEqual(calls, ['stopIntake', 'closeClients', 'closeListener', 'exit']);
});

test('a second stop repeats no step and cannot exit twice', () => {
  let steps = 0;
  let exits = 0;
  let listenerClosed;
  const shutdown = createShutdown({
    stopIntake: () => steps++,
    closeClients: () => {},
    closeListener: (done) => {
      listenerClosed = done;
    },
    exit: () => exits++,
  });

  shutdown();
  shutdown();
  listenerClosed();
  listenerClosed(); // the close callback can report more than once
  assert.equal(steps, 1);
  assert.equal(exits, 1);
});

test('the grace timer exits when the listener never closes', async () => {
  let exits = 0;
  const shutdown = createShutdown({
    stopIntake: () => {},
    closeClients: () => {},
    closeListener: () => {
      /* a half-open socket never lets server.close() call back */
    },
    exit: () => exits++,
    graceMs: 10,
  });

  shutdown();
  assert.equal(exits, 0, 'the grace is not the first resort');
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(exits, 1);
});

test('a step that throws is reported and the remaining steps still run', () => {
  const calls = [];
  const errors = [];
  const shutdown = createShutdown({
    stopIntake: () => {
      throw new Error('tick loop already gone');
    },
    closeClients: () => calls.push('closeClients'),
    closeListener: (done) => {
      calls.push('closeListener');
      done();
    },
    exit: () => calls.push('exit'),
    onError: (step, error) => errors.push(`${step}:${error.message}`),
  });

  shutdown();
  assert.deepEqual(errors, ['stopIntake:tick loop already gone']);
  assert.deepEqual(calls, ['closeClients', 'closeListener', 'exit']);
});

// Ordered shutdown (run: node --test tests/*.test.mjs)
//
// docker stop, a Render redeploy and systemd all send SIGTERM, and without a
// handler the process died mid-tick with live sockets. These cases pin what the
// handler relies on: the steps run in order, the exit waits for the listener,
// a second signal repeats nothing, and one broken step cannot strand the rest.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createShutdown } = require('../dist/tests/shutdown.cjs');

test('the stop order is intake, clients, listener, then exit', () => {
  const calls = [];
  const shutdown = createShutdown({
    stopIntake: () => calls.push('stopIntake'),
    closeClients: () => calls.push('closeClients'),
    closeListener: (done) => {
      calls.push('closeListener');
      done();
      calls.push('listener-closed');
    },
    exit: (code) => calls.push(`exit:${code}`),
  });

  assert.equal(shutdown(0), true);
  assert.deepEqual(calls, ['stopIntake', 'closeClients', 'closeListener', 'exit:0', 'listener-closed']);
});

test('exit waits for the listener and carries the requested code', () => {
  const calls = [];
  let listenerClosed;
  const shutdown = createShutdown({
    stopIntake: () => {},
    closeClients: () => {},
    closeListener: (done) => {
      listenerClosed = done;
    },
    exit: (code) => calls.push(code),
    graceMs: 5000,
  });

  shutdown(3);
  assert.deepEqual(calls, [], 'nothing exits while connections are still draining');
  listenerClosed();
  assert.deepEqual(calls, [3]);
});

test('a second signal repeats no step and cannot exit twice', () => {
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
    graceMs: 5000,
  });

  assert.equal(shutdown(), true);
  assert.equal(shutdown(), false, 'the caller is told a shutdown is already running');
  listenerClosed();
  listenerClosed(); // close and error can both report the same listener
  assert.equal(steps, 1);
  assert.equal(exits, 1);
});

test('the grace timer exits when the listener never closes', async () => {
  const exits = [];
  const shutdown = createShutdown({
    stopIntake: () => {},
    closeClients: () => {},
    closeListener: () => {
      /* a half-open socket never lets server.close() call back */
    },
    exit: (code) => exits.push(code),
    graceMs: 10,
  });

  shutdown(0);
  assert.deepEqual(exits, [], 'the grace is not the first resort');
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.deepEqual(exits, [0]);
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
    exit: (code) => calls.push(`exit:${code}`),
    onError: (step, error) => errors.push(`${step}:${error.message}`),
  });

  shutdown();
  assert.deepEqual(errors, ['stopIntake:tick loop already gone']);
  assert.deepEqual(calls, ['closeClients', 'closeListener', 'exit:0']);
});

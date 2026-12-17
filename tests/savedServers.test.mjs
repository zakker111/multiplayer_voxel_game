import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {
  MAX_SAVED_SERVERS,
  SAVED_SERVER_HIDE_AFTER,
  addSavedServer,
  isSavedServerHidden,
  normalizeSavedServerList,
  parseSavedServerFailures,
  pruneSavedServerFailures,
  recordSavedServerProbe,
  removeSavedServers,
} = require('../dist/tests/savedServers.cjs');

const normalize = (value) => value.trim().replace(/\/+$/, '').replace(/^ws(s?):\/\//i, 'http$1://');

test('saved servers normalise, dedupe, stay newest-first and stay capped', () => {
  const list = normalizeSavedServerList(
    ['wss://old.example', 'https://old.example/', '  ', 42, 'https://new.example'],
    normalize,
  );
  assert.deepEqual(list, ['https://old.example', 'https://new.example']);

  let saved = [];
  for (let i = 0; i < MAX_SAVED_SERVERS + 2; i++) saved = addSavedServer(saved, `https://s${i}.example`);
  assert.equal(saved.length, MAX_SAVED_SERVERS);
  assert.equal(saved[0], `https://s${MAX_SAVED_SERVERS + 1}.example`, 'the newest server is first');
  assert.equal(saved.at(-1), 'https://s2.example', 'the oldest entries fall off the cap');

  saved = addSavedServer(saved, 'https://s3.example');
  assert.equal(saved[0], 'https://s3.example');
  assert.equal(saved.filter((entry) => entry === 'https://s3.example').length, 1, 're-adding moves, never duplicates');
});

test('saved servers can be removed one at a time or in a batch', () => {
  const saved = ['https://a.example', 'https://b.example', 'https://c.example'];
  assert.deepEqual(removeSavedServers(saved, ['https://b.example']), ['https://a.example', 'https://c.example']);
  assert.deepEqual(removeSavedServers(saved, ['https://a.example', 'https://c.example']), ['https://b.example']);
  assert.deepEqual(removeSavedServers(saved, []), saved);
});

test('three consecutive offline probes hide a saved server and an online probe clears it', () => {
  let failures = {};
  for (let i = 0; i < SAVED_SERVER_HIDE_AFTER - 1; i++) {
    failures = recordSavedServerProbe(failures, 'https://dead.example', 'offline');
    assert.equal(isSavedServerHidden(failures, 'https://dead.example'), false, `still visible after ${i + 1} failures`);
  }
  failures = recordSavedServerProbe(failures, 'https://dead.example', 'offline');
  assert.equal(isSavedServerHidden(failures, 'https://dead.example'), true, 'hidden after the third failure');

  failures = recordSavedServerProbe(failures, 'https://dead.example', 'online');
  assert.equal(isSavedServerHidden(failures, 'https://dead.example'), false, 'coming back online clears the streak');
});

test('blocked and checking probes do not count as dead', () => {
  let failures = {};
  for (let i = 0; i < SAVED_SERVER_HIDE_AFTER + 2; i++) {
    failures = recordSavedServerProbe(failures, 'http://lan.example', 'blocked');
    failures = recordSavedServerProbe(failures, 'http://lan.example', 'checking');
  }
  assert.equal(isSavedServerHidden(failures, 'http://lan.example'), false);
});

test('failure counts ignore malformed storage and prune removed servers', () => {
  assert.deepEqual(parseSavedServerFailures(null), {});
  assert.deepEqual(parseSavedServerFailures([]), {});
  assert.deepEqual(parseSavedServerFailures({ a: 2, b: -1, c: 'x', d: 1.9 }), { a: 2, d: 1 });
  assert.deepEqual(
    pruneSavedServerFailures({ 'https://a.example': 3, 'https://gone.example': 2 }, ['https://a.example']),
    { 'https://a.example': 3 },
  );
});

test('the lobby wires saved-server removal and dead-row hiding', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /forgetSavedServers\(/);
  assert.match(app, /Remove saved server/);
  assert.match(app, /Forget offline/);
  assert.match(app, /isSavedServerHidden\(/);
  assert.match(app, /SAVED_SERVER_HIDE_AFTER/);
  assert.match(app, /saved: true/);
});

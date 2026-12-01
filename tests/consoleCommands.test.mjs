// Host console commands. The dispatcher is pure, so every command is checked
// against a fake game without a terminal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { runConsoleCommand, isIpLiteral } = require('../dist/tests/consoleCommands.cjs');

const ROSTER = [
  { id: 'player_a', name: 'Rex', team: 'blue', ip: '10.0.0.5', hp: 100, isDead: false, isSpectating: false },
  { id: 'player_b', name: 'Rex', team: 'red', ip: '10.0.0.6', hp: 40, isDead: true, isSpectating: false },
  { id: 'player_c', name: 'Milo', team: 'blue', ip: '10.0.0.7', hp: 100, isDead: false, isSpectating: true },
];

function fakeGame(players = ROSTER) {
  const calls = { kicked: [], banned: [], unbanned: [], stopped: null, announced: [] };
  const bans = [];
  const ctx = {
    players: () => players,
    kick: (id, reason) => {
      calls.kicked.push({ id, reason });
      return true;
    },
    ban: (kind, value, reason) => {
      calls.banned.push({ kind, value, reason });
      bans.push({ kind, value, reason, expiresAt: null });
      return bans.length;
    },
    unban: (kind, value) => {
      calls.unbanned.push({ kind, value });
      return kind === 'ip' && value === '10.0.0.5';
    },
    bans: () => bans,
    status: () => ({ port: 3000, humans: players.length, bots: 0 }),
    announce: (message) => {
      calls.announced.push(message);
      return players.length;
    },
    stop: (seconds) => {
      calls.stopped = seconds ?? 'default';
    },
  };
  return { ctx, calls, bans };
}

test('help lists every command', () => {
  const { ctx } = fakeGame();
  const result = runConsoleCommand('help', ctx);
  assert.equal(result.ok, true);
  for (const command of ['players', 'status', 'announce', 'kick', 'ban', 'unban', 'bans', 'stop']) {
    assert.match(result.message, new RegExp(`${command} `));
  }
});

test('players shows name, team, address and state', () => {
  const { ctx } = fakeGame();
  const result = runConsoleCommand('players', ctx);
  assert.equal(result.ok, true);
  assert.match(result.message, /Rex\s+blue\s+10\.0\.0\.5\s+100hp alive/);
  assert.match(result.message, /Milo.*spectating/);
  assert.match(result.message, /40hp dead/);
});

test('players says so when the server is empty', () => {
  const { ctx } = fakeGame([]);
  assert.match(runConsoleCommand('players', ctx).message, /no human players/);
});

test('status prints the snapshot as JSON', () => {
  const { ctx } = fakeGame();
  const result = runConsoleCommand('status', ctx);
  assert.equal(result.ok, true);
  assert.equal(JSON.parse(result.message).humans, 3);
});

test('kick takes an id or a unique name', () => {
  const { ctx, calls } = fakeGame([ROSTER[0]]);
  const result = runConsoleCommand('kick Rex because', ctx);
  assert.equal(result.ok, true);
  assert.deepEqual(calls.kicked, [{ id: 'player_a', reason: 'because' }]);
  assert.match(result.message, /Rex \(10\.0\.0\.5\) kicked: because/);
});

test('kick refuses an ambiguous name and names the ids', () => {
  const { ctx, calls } = fakeGame();
  const result = runConsoleCommand('kick Rex', ctx);
  assert.equal(result.ok, false);
  assert.match(result.message, /2 players match/);
  assert.match(result.message, /player_a/);
  assert.equal(calls.kicked.length, 0, 'nothing is kicked when the target is unclear');
});

test('kick needs a target and a live match', () => {
  const { ctx } = fakeGame();
  assert.match(runConsoleCommand('kick', ctx).message, /usage: kick/);
  assert.match(runConsoleCommand('kick Nobody', ctx).message, /no connected player/);
});

test('ban detects an address, not a name', () => {
  const { ctx, calls } = fakeGame();
  const ip = runConsoleCommand('ban 10.0.0.9 cheating', ctx);
  assert.equal(ip.ok, true);
  assert.deepEqual(calls.banned[0], { kind: 'ip', value: '10.0.0.9', reason: 'cheating' });
  const name = runConsoleCommand('ban Rex', ctx);
  assert.equal(name.ok, true);
  assert.equal(calls.banned[1].kind, 'name');
  assert.equal(calls.banned[1].value, 'Rex');
  assert.match(name.message, /dropped live session of 10\.0\.0\.5/);
});

test('ban needs a target', () => {
  const { ctx } = fakeGame();
  assert.match(runConsoleCommand('ban', ctx).message, /usage: ban/);
});

test('unban reports whether anything was removed', () => {
  const { ctx, calls } = fakeGame();
  assert.equal(runConsoleCommand('unban 10.0.0.5', ctx).ok, true);
  assert.deepEqual(calls.unbanned[0], { kind: 'ip', value: '10.0.0.5' });
  const missing = runConsoleCommand('unban 10.9.9.9', ctx);
  assert.equal(missing.ok, false);
  assert.match(missing.message, /no ban found/);
  assert.match(runConsoleCommand('unban', ctx).message, /usage: unban/);
});

test('bans lists entries, or says there are none', () => {
  const { ctx } = fakeGame();
  assert.equal(runConsoleCommand('bans', ctx).message, 'no active bans');
  runConsoleCommand('ban 10.0.0.9 spam', ctx);
  assert.match(runConsoleCommand('bans', ctx).message, /ip\s+10\.0\.0\.9\s+spam/);
});

test('announce reaches every player and reports the count', () => {
  const { ctx, calls } = fakeGame();
  const result = runConsoleCommand('announce server restart in 2 minutes', ctx);
  assert.equal(result.ok, true);
  assert.deepEqual(calls.announced, ['server restart in 2 minutes']);
  assert.match(result.message, /announced to 3 player/);
  assert.match(result.message, /server restart in 2 minutes/);
});

test('announce accepts the /announcement spelling', () => {
  const { ctx, calls } = fakeGame();
  assert.equal(runConsoleCommand('/announcement hi there', ctx).ok, true);
  assert.deepEqual(calls.announced, ['hi there']);
});

test('announce needs text', () => {
  const { ctx, calls } = fakeGame();
  const result = runConsoleCommand('announce', ctx);
  assert.equal(result.ok, false);
  assert.match(result.message, /usage: announce/);
  assert.equal(calls.announced.length, 0, 'an empty announcement is not broadcast');
});

test('stop warns players a minute ahead unless told otherwise', () => {
  const { ctx, calls } = fakeGame();
  assert.equal(runConsoleCommand('stop', ctx).ok, true);
  assert.equal(calls.stopped, 60, 'the default notice is a minute');
  runConsoleCommand('stop 15', ctx);
  assert.equal(calls.stopped, 15, 'an explicit notice is used as given');
  runConsoleCommand('stop 0', ctx);
  assert.equal(calls.stopped, 0, 'zero closes at once');
  assert.match(runConsoleCommand('stop soon', ctx).message, /usage: stop/);
  assert.equal(calls.stopped, 0, 'a bad length never changes the shutdown');
});

test('unknown and empty input never guess', () => {
  const { ctx } = fakeGame();
  assert.equal(runConsoleCommand('nuke', ctx).ok, false);
  assert.match(runConsoleCommand('nuke', ctx).message, /unknown command/);
  assert.equal(runConsoleCommand('   ', ctx).ok, false);
});

test('isIpLiteral separates addresses from names', () => {
  assert.equal(isIpLiteral('192.168.1.24'), true);
  assert.equal(isIpLiteral('::1'), true);
  assert.equal(isIpLiteral('Rex'), false);
  assert.equal(isIpLiteral('999.1.1.1'), true, 'shape only: the ban store owns validation');
});

// The Tab scoreboard's ping column has three parts that used to be untested:
// the host-side probe/reply round trip, the broadcast of the measured table,
// and the client row that turns a bot into "BOT" instead of a number. These
// drive the real ServerGame and the real Game.buildScoreboard.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const { Game } = require('../dist/tests/gameRound.cjs');

process.env.SERVER_BOT_COUNT = '0';
process.env.SERVER_DEV_MODE = '';

/** A server with one joined human whose frames we can read, plus one bot. */
function serverWithHumanAndBot() {
  const game = new ServerGame();
  const frames = [];
  const conn = { send: (data) => frames.push(JSON.parse(data)), readyState: 1 };
  const humanId = game.addPlayer(conn, '127.0.0.1');
  game.handleMessage(humanId, { type: 'join', team: 'blue', name: 'Measured' });
  const botId = game.addBot('blue', 'Bot Ash');
  return { game, frames, humanId, botId, pings: () => frames.filter((f) => f.type === 'pings').at(-1)?.pings };
}

test('the host probes each joined human and stamps with its own clock', () => {
  const { game, frames } = serverWithHumanAndBot();
  const before = Date.now();
  game.latencyProbeAt = 0; // due now, instead of waiting for the two-second beat
  game.update(0.05);

  const probes = frames.filter((f) => f.type === 'latencyProbe');
  assert.equal(probes.length, 1, 'the joined human is probed once');
  const sentAt = probes[0].t;
  assert.equal(typeof sentAt, 'number');
  assert.ok(sentAt >= before - 1000 && sentAt <= Date.now(), 'the stamp is the host clock');
  assert.ok(game.latencyProbeAt > Date.now(), 'the next probe waits for the beat');

  // A second tick inside the beat sends nothing more.
  const count = frames.filter((f) => f.type === 'latencyProbe').length;
  game.update(0.05);
  assert.equal(frames.filter((f) => f.type === 'latencyProbe').length, count);
});

test('the measured round trip is broadcast per human, and bots are left out', () => {
  const { game, humanId, botId, pings } = serverWithHumanAndBot();
  game.latencyProbeAt = 0;
  game.update(0.05);

  // An answer that took ~137 ms by the host's clock. The client only echoes a
  // stamp; the elapsed time is measured server-side.
  game.handleMessage(humanId, { type: 'latencyProbeReply', t: Date.now() - 137 });

  const table = pings();
  assert.ok(table, 'a pings frame was broadcast');
  assert.ok(table[humanId] >= 130 && table[humanId] <= 160,
    `measured rtt is the host's ~137 ms, got ${table[humanId]}`);
  assert.equal(table[botId], undefined, 'a bot has no network leg and no ping row');
  assert.deepEqual(Object.keys(table), [humanId], 'only joined humans are measured');

  // A stale/implausible stamp does not overwrite the last good reading.
  game.handleMessage(humanId, { type: 'latencyProbeReply', t: 1 });
  assert.equal(pings()[humanId], table[humanId], 'an implausible reply is ignored');
});

test('a ping reading that stops refreshing leaves the scoreboard table', () => {
  const { game, humanId, pings } = serverWithHumanAndBot();
  game.latencyProbeAt = 0;
  game.update(0.05);
  game.handleMessage(humanId, { type: 'latencyProbeReply', t: Date.now() - 40 });
  assert.ok(pings()[humanId] > 0, 'a fresh reading is shown');

  // Four missed probes worth of silence: the row must not keep a dead number.
  game.latencySeenAt.set(humanId, Date.now() - 11_000);
  game.broadcastPings();
  assert.equal(pings()[humanId], undefined, 'an expired reading is dropped');
});

test('a scoreboard row carries the measured ping and marks bots as BOT', () => {
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    gameMode: 'online',
    localPlayerId: 'me',
    playerName: 'Me',
    playerTeam: 'blue',
    onlineRoster: new Map([
      ['human', { name: 'Measured', isBot: false, team: 'blue' }],
      ['bot', { name: 'Bot Ash', isBot: true, team: 'blue' }],
    ]),
    statsById: new Map(),
    playerPings: new Map([['human', 87]]),
    latency: { read: () => 42 },
    blueCaptures: 0, redCaptures: 0, blueKills: 0, redKills: 0,
  });

  const board = game.buildScoreboard();
  const rows = board.teams[0].rows;
  const human = rows.find((row) => row.id === 'human');
  const bot = rows.find((row) => row.id === 'bot');
  const me = rows.find((row) => row.id === 'me');
  assert.equal(human.pingMs, 87, 'a teammate shows the host-measured ping');
  assert.equal(bot.isBot, true);
  assert.equal(bot.pingMs, undefined, 'a bot has no ping number');
  assert.equal(me.pingMs, 42, 'the local row uses its own latency tracker');

  // The HUD is what actually prints BOT; pin that contract next to the rows.
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /row\.isBot \? 'BOT' : row\.pingMs \? `\$\{row\.pingMs\} ms`/,
    'the ping cell prints BOT for a bot and the number for a measured row');
});

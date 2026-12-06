// The Tab board's scope line says ROWS: THIS SESSION online because the rows are
// the server's session tallies, which its round change does not reset. This file
// pins that online half behaviourally through the real Game: the local clock
// cannot end an online round, and the server's next-round live snapshot resets
// the clock, captures and banner while the rows and team kills keep counting.
// The offline half — rows keep the finished round through the intermission and
// reset at live — is driven in tests/roundTransition.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Game } = require('../dist/tests/gameRound.cjs');

/** An online session mid-intermission with per-player session tallies. Class
 *  field initializers do not run on Object.create, so the fields these paths
 *  read are set here. */
function onlineMatch() {
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    gameMode: 'online',
    roundsEnabled: true,
    roundPhase: 'intermission',
    roundNumber: 1,
    roundTimeLeft: 0,
    roundIntermission: 12,
    roundDuration: 1800,
    roundWins: { red: 0, blue: 1 },
    roundWinner: 'blue',
    roundWinnerNote: 'led on captures 2–0',
    blueCaptures: 2,
    redCaptures: 0,
    blueKills: 14,
    redKills: 9,
    onlineRoster: new Map([
      ['alpha', { name: 'Alpha', team: 'blue', isBot: false }],
      ['bravo', { name: 'Bravo', team: 'red', isBot: true }],
    ]),
    statsById: new Map([
      ['alpha', { kills: 7, deaths: 2, captures: 1 }],
      ['bravo', { kills: 5, deaths: 4, captures: 0 }],
    ]),
    remotePlayers: new Map(),
    playerTeam: 'blue',
    playerName: 'You',
    localPlayerId: 'me',
    bots: [],
    jeeps: new Map(),
    showMessage() {},
  });
  return game;
}

function boardRow(game, name) {
  return game.buildScoreboard().teams.flatMap((team) => team.rows).find((row) => row.name === name);
}

test('an online round boundary keeps the session rows the HUD calls the session’s', () => {
  const game = onlineMatch();

  // The client's own clock runs beside the server's 1 Hz snapshots; running it
  // past zero must not end the round or touch a row, because the server owns
  // when a round is over.
  game.roundPhase = 'live';
  game.roundTimeLeft = 0.5;
  game.tickRoundClock(5);
  assert.equal(game.roundPhase, 'live', 'the client clock never ends an online round');
  assert.equal(game.roundNumber, 1, 'the round number is the server’s');
  assert.equal(boardRow(game, 'Alpha').kills, 7, 'the session row is untouched');

  // The server's next round goes live: applyRoundSnapshot is the handler its
  // `roundUpdate` message runs.
  game.applyRoundSnapshot({
    round: 2,
    phase: 'live',
    timeLeft: 1800,
    duration: 1800,
    captures: { red: 0, blue: 0 },
    wins: { red: 0, blue: 1 },
  });

  assert.equal(game.roundNumber, 2, 'the server advanced the round');
  assert.equal(game.roundPhase, 'live');
  assert.equal(game.roundTimeLeft, 1800, 'the new round clock came from the server');
  assert.equal(game.blueCaptures, 0, 'round captures are the new round’s');
  assert.equal(game.roundWinner, null, 'the live snapshot clears the result banner');
  assert.equal(game.roundWinnerNote, null);

  assert.equal(boardRow(game, 'Alpha').kills, 7, 'the row keeps the session kill tally');
  assert.equal(boardRow(game, 'Alpha').deaths, 2, 'and its deaths');
  assert.equal(boardRow(game, 'Bravo').kills, 5, 'every row keeps its session tally');
  assert.equal(game.blueKills, 14, 'team kills are the match total and do not reset');
  assert.equal(game.redKills, 9);
});

// The offline round transition, driven through the real Game methods: the Tab
// board is built by buildScoreboard, the clock by tickRoundClock, and the end
// and start are the same endLocalRound/startNextLocalRound the client runs.
// No source text is inspected here; the rows are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Game } = require('../dist/tests/gameRound.cjs');
const { INTERMISSION_SECONDS } = require('../dist/tests/sharedTypes.cjs');

/** A local match's round state without a renderer: only the fields the clock,
 *  the transition and the scoreboard touch. Class field initializers do not run
 *  on Object.create, so every one of them is set here. */
function localMatch() {
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    gameMode: 'multiplayer',
    roundsEnabled: true,
    roundPhase: 'live',
    roundTimeLeft: 0.5,
    roundIntermission: 0,
    roundDuration: 60,
    roundNumber: 1,
    roundWinner: null,
    roundWinnerNote: null,
    roundWins: { red: 0, blue: 0 },
    blueCaptures: 1,
    redCaptures: 0,
    blueKills: 3,
    redKills: 1,
    roundKillBase: { red: 0, blue: 0 },
    localFlagTouches: { red: 1, blue: 0 },
    localFlagReturns: { red: 1, blue: 0 },
    blueFlag: null,
    redFlag: null,
    bots: [{ name: 'bot1', team: 'blue' }, { name: 'bot2', team: 'red' }],
    statsById: new Map([['bot1', { kills: 2, deaths: 1, captures: 1 }]]),
    playerTeam: 'blue',
    playerName: 'You',
    localPlayerId: 'you',
    onlineRoster: new Map(),
    remotePlayers: new Map(),
    showMessage() {},
  });
  return game;
}

function row(board, name) {
  return board.teams.flatMap((team) => team.rows).find((entry) => entry.name === name);
}

test('offline rows keep the finished round through the intermission and reset at live', () => {
  const game = localMatch();
  assert.equal(row(game.buildScoreboard(), 'bot1').kills, 2, 'the live round shows its tally');

  game.tickRoundClock(0.6);
  assert.equal(game.roundPhase, 'intermission');
  assert.equal(game.roundIntermission, INTERMISSION_SECONDS);

  const finished = game.buildScoreboard();
  assert.equal(row(finished, 'bot1').kills, 2, 'the whistle keeps the round row');
  assert.equal(row(finished, 'bot1').deaths, 1);
  assert.equal(row(finished, 'bot1').captures, 1);
  assert.equal(row(finished, 'You').kills, 0);
  assert.equal(game.roundWins.blue, 1, 'the captured round was scored');

  // The last half second of the intermission is still the finished round.
  game.tickRoundClock(INTERMISSION_SECONDS - 0.5);
  assert.equal(game.roundPhase, 'intermission');
  assert.equal(game.roundIntermission, 0.5);
  assert.equal(row(game.buildScoreboard(), 'bot1').kills, 2, 'still the finished round before live');

  game.tickRoundClock(0.6);
  assert.equal(game.roundPhase, 'live');
  assert.equal(game.roundNumber, 2);

  const next = game.buildScoreboard();
  assert.equal(row(next, 'bot1').kills, 0, 'the row resets when the next round goes live');
  assert.equal(row(next, 'bot1').deaths, 0);
  assert.equal(row(next, 'bot1').captures, 0);
  assert.equal(row(next, 'You').kills, 0);
  assert.equal(next.teams.find((team) => team.team === 'blue').killPoints, 3,
    'team kills stay the match total while the rows restart');
  assert.equal(game.blueCaptures, 0, 'round captures restart with the round');
});

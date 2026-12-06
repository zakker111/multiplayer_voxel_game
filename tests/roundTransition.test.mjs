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

/** A local match's round state without a renderer. Class field initializers do
 *  not run on Object.create, so the fields these paths read are set here. */
function localMatch() {
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    gameMode: 'multiplayer',
    roundsEnabled: true,
    roundPhase: 'live',
    roundTimeLeft: 0.5,
    roundDuration: 60,
    roundNumber: 1,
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
  assert.equal(next.teams.find((team) => team.team === 'blue').killPoints, 3,
    'team kills stay the match total while the rows restart');
  assert.equal(game.blueCaptures, 0, 'round captures restart with the round');
});

// Dev Mode's hand-off is the same end/start pair on demand, so the banner and
// the scoreboard reset can be checked without waiting out the 30-minute clock.
test('Dev Mode hands the round over on demand, and only Dev Mode', () => {
  const game = localMatch();
  game.gameMode = 'dev';
  game.devMode = true;
  assert.equal(row(game.buildScoreboard(), 'bot1').kills, 2);

  game.forceRoundHandoff();
  assert.equal(game.roundPhase, 'intermission');
  assert.equal(game.roundIntermission, INTERMISSION_SECONDS, 'the pause starts where the clock would put it');
  assert.equal(game.roundWinner, 'blue', 'the same winner chain decides the forced result');
  assert.equal(row(game.buildScoreboard(), 'bot1').kills, 2, 'the finished round stays on the board');

  game.forceRoundHandoff();
  assert.equal(game.roundPhase, 'live');
  assert.equal(game.roundNumber, 2);
  assert.equal(game.roundTimeLeft, game.roundDuration, 'the next round opens on a full clock');
  assert.equal(row(game.buildScoreboard(), 'bot1').kills, 0, 'and its rows start over');

  // Online rounds are the server's: the call is refused there, and for a Bot
  // Match, so only Dev Mode can shorten a round.
  for (const mode of ['online', 'multiplayer']) {
    const other = localMatch();
    other.gameMode = mode;
    other.devMode = mode === 'online';
    other.forceRoundHandoff();
    assert.equal(other.roundPhase, 'live', `${mode} keeps its round`);
    assert.equal(other.roundTimeLeft, 0.5, `${mode} keeps its clock`);
    assert.equal(other.roundNumber, 1, `${mode} does not advance the round`);
  }
});

// Dev Mode's other clock lever: the live round at 60×, with the intermission
// left at real time so its banner can be read.
test('Dev Mode runs the live clock at 60x and leaves the intermission alone', () => {
  const game = localMatch();
  game.gameMode = 'dev';
  game.devMode = true;
  game.devClockSpeed = 1;
  game.roundTimeLeft = 10;

  game.toggleDevClockSpeed();
  assert.equal(game.devClockSpeed, 60, 'the key switches to the fast clock');
  game.tickRoundClock(0.5);
  assert.equal(game.roundPhase, 'intermission', '30 s of clock pass in half a real second');
  assert.equal(game.roundIntermission, INTERMISSION_SECONDS, 'the pause starts as usual');

  game.tickRoundClock(1);
  assert.equal(game.roundIntermission, INTERMISSION_SECONDS - 1, 'the intermission is not scaled');
  game.toggleDevClockSpeed();
  assert.equal(game.devClockSpeed, 1, 'the key switches back to real time');

  const online = localMatch();
  online.gameMode = 'online';
  online.devMode = true;
  online.devClockSpeed = 1;
  online.toggleDevClockSpeed();
  assert.equal(online.devClockSpeed, 1, 'an online round keeps the server clock');

  const botMatch = localMatch();
  botMatch.devMode = false;
  botMatch.devClockSpeed = 1;
  botMatch.toggleDevClockSpeed();
  assert.equal(botMatch.devClockSpeed, 1, 'a Bot Match keeps its clock');
});

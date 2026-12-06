import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const {
  roundOutcome,
  explainRound,
  roundResultNote,
} = require('../dist/tests/roundResult.cjs');

const tallies = (captures = [0, 0], touches = [0, 0], returns = [0, 0], kills = [0, 0]) => ({
  captures: { red: captures[0], blue: captures[1] },
  touches: { red: touches[0], blue: touches[1] },
  returns: { red: returns[0], blue: returns[1] },
  kills: { red: kills[0], blue: kills[1] },
});

test('the offline result walks the server chain, not just captures', () => {
  const captures = roundOutcome(tallies([2, 1], [9, 0], [9, 0], [1, 40]));
  assert.equal(captures.winner, 'red');
  assert.equal(captures.rung, 'captures');
  assert.equal(roundResultNote(captures), 'led on captures 2–1');

  const touches = roundOutcome(tallies([0, 0], [1, 3], [0, 0], [9, 0]));
  assert.equal(touches.winner, 'blue');
  assert.equal(touches.rung, 'touches');
  assert.equal(roundResultNote(touches), 'led on flag touches 3–1');

  const returns = roundOutcome(tallies([1, 1], [2, 2], [2, 0], [0, 9]));
  assert.equal(returns.winner, 'red');
  assert.equal(returns.rung, 'returns');
  assert.equal(roundResultNote(returns), 'led on own-flag returns 2–0');

  const kills = roundOutcome(tallies([1, 1], [2, 2], [0, 0], [4, 7]));
  assert.equal(kills.winner, 'blue');
  assert.equal(kills.rung, 'kills');
  assert.equal(roundResultNote(kills), 'led on round kills 7–4');
});

test('a round level on every rung is a draw with nothing separating the teams', () => {
  const draw = roundOutcome(tallies([2, 2], [1, 1], [0, 0], [5, 5]));
  assert.equal(draw.winner, 'draw');
  assert.equal(draw.rung, null);
  assert.equal(roundResultNote(draw), 'all four tiebreaks level');
});

test('online explains only the rungs the server sent, and never invents a margin', () => {
  const captures = explainRound({
    winner: 'blue', captures: { red: 0, blue: 1 },
    touches: { red: 4, blue: 0 }, returns: { red: 0, blue: 0 },
  });
  assert.equal(roundResultNote(captures), 'led on captures 1–0');

  const touches = explainRound({
    winner: 'red', captures: { red: 0, blue: 0 },
    touches: { red: 3, blue: 1 }, returns: { red: 0, blue: 0 },
  });
  assert.equal(roundResultNote(touches), 'led on flag touches 3–1');

  const returns = explainRound({
    winner: 'red', captures: { red: 1, blue: 1 },
    touches: { red: 2, blue: 2 }, returns: { red: 1, blue: 0 },
  });
  assert.equal(roundResultNote(returns), 'led on own-flag returns 1–0');

  // Everything the server sent is level: the kills decided it, but roundEnded
  // carries no kill margin, so the banner says so without numbers.
  const kills = explainRound({
    winner: 'blue', captures: { red: 1, blue: 1 },
    touches: { red: 2, blue: 2 }, returns: { red: 0, blue: 0 },
  });
  assert.equal(kills.rung, 'kills');
  assert.equal(kills.margin, null);
  assert.equal(roundResultNote(kills), 'decided on round kills');

  // A draw is a draw whatever the payload carries: the server only calls one
  // when every rung is level.
  assert.equal(roundResultNote(explainRound({ winner: 'draw', captures: { red: 0, blue: 0 } })),
    'all four tiebreaks level');

  // An older payload without touches/returns leaves the reason unknown: a
  // named winner with level captures could have won on any later rung, so the
  // banner stays silent rather than naming the wrong one.
  assert.equal(explainRound({ winner: 'red', captures: { red: 1, blue: 1 } }), null);
  assert.equal(roundResultNote(null), null);
});

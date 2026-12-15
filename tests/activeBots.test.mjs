// `activeBots` is the readiness signal for a fresh server. A freshly spawned
// bot is alive immediately, so the count must wait until the game loop has
// actually run the bot's AI; and the restart wait must block on that count.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { waitForActiveBots } from '../scripts/wait-for-active-bots.mjs';

const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');

test('activeBots counts bots only after the game loop runs them, and the restart wait blocks until then', async () => {
  const previous = process.env.SERVER_BOT_COUNT;
  process.env.SERVER_BOT_COUNT = '2';
  try {
    const game = new ServerGame();
    const roster = game.getRosterCounts();
    assert.equal(roster.bots, 4, 'two bots per team are spawned');
    assert.equal(game.getActiveBotCount(), 0, 'spawned bots are alive but have not run yet');

    const seen = [];
    const ready = await waitForActiveBots({
      getStatus: async () => {
        const status = { roster: game.getRosterCounts(), activeBots: game.getActiveBotCount() };
        seen.push(status.activeBots);
        return status;
      },
      attempts: 5,
      pollMs: 1,
      sleep: async () => {
        game.update(1 / 20);
      },
    });

    assert.ok(ready, 'the wait resolves once the bots are running');
    assert.deepEqual(seen, [0, 4], 'the first status blocks; the next sees active bots');
    assert.equal(ready.activeBots, ready.roster.bots, 'activeBots matches the bot roster after one update');
  } finally {
    if (previous === undefined) delete process.env.SERVER_BOT_COUNT;
    else process.env.SERVER_BOT_COUNT = previous;
  }
});

test('the restart wait returns null when the bots never start running', async () => {
  let calls = 0;
  const ready = await waitForActiveBots({
    getStatus: async () => {
      calls += 1;
      return { roster: { bots: 30 }, activeBots: 0 };
    },
    attempts: 3,
    pollMs: 0,
    sleep: async () => {},
  });

  assert.equal(ready, null, 'an unready server is not accepted');
  assert.equal(calls, 3, 'it polls the full retry budget before giving up');
});

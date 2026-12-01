// Beta/online bot coverage (run: node --test tests/*.test.mjs)
//
// Beta and online play are server-authoritative: the client renders whatever
// the server tells it about. Nothing proved that a joining client is actually
// handed the bot roster or the ongoing bot positions, so "there are no bots"
// was untested. These tests drive the same code path the WebSocket and SSE
// routes use (addPlayer -> join) and assert the client is sent the bots.
import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');

const isBot = (entry) => entry.id.startsWith('bot_');

/** Connect and join exactly as the WS/SSE routes do, capturing what is sent. */
function joinMatch(team = 'blue') {
  const sent = [];
  const conn = { send: (d) => sent.push(JSON.parse(d)), isOpen: () => true, close: () => {} };
  const game = new ServerGame();
  const id = game.addPlayer(conn, '127.0.0.1');
  game.handleMessage(id, { type: 'join', team, name: 'Probe' });
  return { game, id, conn, sent };
}

test('a joining client is handed every bot in the match', () => {
  const { sent } = joinMatch();
  const init = sent.find((m) => m.type === 'init');

  assert.ok(init, 'the client must receive init');
  assert.ok(Array.isArray(init.players), 'init must carry the roster');

  const bots = init.players.filter(isBot);
  assert.strictEqual(bots.length, 24, 'a full 12v12 bot match must be in the roster');

  const teams = [...new Set(bots.map((b) => b.state.team))].sort();
  assert.deepStrictEqual(teams, ['blue', 'red'], 'both teams must be represented');

  for (const bot of bots) {
    assert.ok(bot.state.position, `${bot.id} must carry a position to render at`);
    assert.strictEqual(typeof bot.state.position.x, 'number');
  }
});

test('a human takes a bot slot, so their team stays full of bots', () => {
  const { game } = joinMatch('blue');
  const blue = [...game.players.values()].filter((p) => p.team === 'blue');

  assert.strictEqual(blue.length, 12, 'the human must not make blue 13 strong');
  assert.strictEqual(blue.filter((p) => p.id.startsWith('bot_')).length, 11,
    'one bot retires for the human, eleven keep playing');
});

// Spectating is a dev tool, not an immortal slot: the body dies where it stands
// and a bot takes the freed seat, so the teams keep the same fighting strength
// while somebody is only watching.
const blueBots = (game) => [...game.players.values()].filter((p) => p.team === 'blue' && isBot(p)).length;

test('spectating kills the body and a bot takes the freed slot', () => {
  const { game, id } = joinMatch('blue');
  const player = game.players.get(id);
  const before = blueBots(game);

  game.handleMessage(id, { type: 'toggleSpectator' });

  assert.strictEqual(player.isSpectating, true, 'the player is spectating');
  assert.strictEqual(player.isDead, true, 'a spectator is out of the round, not immortal');
  assert.strictEqual(player.isAlive(), false, 'the body cannot be fought or targeted');
  assert.strictEqual(blueBots(game), before + 1, 'a bot fills the seat the body vacated');
});

test('leaving spectator mode retires the stand-in bot and respawns the human', () => {
  const { game, id } = joinMatch('blue');
  const player = game.players.get(id);
  const before = blueBots(game);

  game.handleMessage(id, { type: 'toggleSpectator' });
  assert.strictEqual(blueBots(game), before + 1, 'the seat is filled while the player watches');

  game.handleMessage(id, { type: 'toggleSpectator' });

  assert.strictEqual(player.isSpectating, false, 'the player is back in play');
  assert.strictEqual(player.isDead, false, 'the body returns to the field');
  assert.strictEqual(player.hp, player.maxHp, 'and comes back at full health');
  assert.strictEqual(blueBots(game), before, 'the stand-in retires so the roster does not grow');
});

test('entering spectator mode does not count a death', () => {
  const { game, id } = joinMatch('blue');
  assert.strictEqual(game.getStats(id).deaths, 0, 'a fresh player has no deaths');

  game.handleMessage(id, { type: 'toggleSpectator' });

  assert.strictEqual(game.players.get(id).isDead, true, 'the body leaves the round');
  assert.strictEqual(game.getStats(id).deaths, 0, 'watching the match is not a death');
});

test('a rejoin while spectating never revives the body', () => {
  const { game, id } = joinMatch('blue');
  const player = game.players.get(id);
  const before = blueBots(game);

  game.handleMessage(id, { type: 'toggleSpectator' });
  assert.strictEqual(player.isDead, true, 'the spectating body is out of the round');
  assert.strictEqual(blueBots(game), before + 1, 'a stand-in bot holds the slot');

  // Reconnect shape: the session comes back and the server replays join for the
  // same player while the spectate flag is still set (the flag it used to clear
  // by reviving the body at full health).
  game.joinedPlayers.delete(id);
  game.handleMessage(id, { type: 'join', team: 'blue', name: 'Probe' });

  assert.strictEqual(player.isSpectating, true, 'the player is still spectating');
  assert.strictEqual(player.isDead, true, 'a rejoin must not revive a spectating body');
  assert.strictEqual(player.isAlive(), false, 'and it cannot be fought either');
  assert.strictEqual(blueBots(game), before + 1, 'no second stand-in is spawned');

  // The revive primitive itself refuses, and the loop cannot restore the body.
  player.respawn({ x: 0, y: 8, z: 0 });
  assert.strictEqual(player.isDead, true, 'respawn() refuses while spectating');
  for (let i = 0; i < 12; i++) game.update(0.5);
  assert.strictEqual(player.isDead, true, 'no respawn timer puts the body back');
  assert.strictEqual(game.getStats(id).deaths, 0, 'and the rejoin is not a death either');
});

test('bot positions keep streaming, which is what keeps them on screen', () => {
  const { game, sent } = joinMatch();
  sent.length = 0; // drop join/init chatter

  game.update(0.05);
  game.broadcastState();

  const updates = sent.filter((m) => m.type === 'playerUpdated');
  const botUpdates = updates.filter((m) => m.playerId.startsWith('bot_'));

  assert.ok(botUpdates.length >= 10,
    `expected ongoing bot updates, received ${botUpdates.length}`);
  for (const update of botUpdates) {
    assert.ok(update.state?.position, 'every update carries a position');
  }
});

test('bots reach both teams even when the human joins red', () => {
  const { game, sent } = joinMatch('red');
  const init = sent.find((m) => m.type === 'init');
  const redBots = init.players.filter((p) => isBot(p) && p.state.team === 'red');
  const blueBots = init.players.filter((p) => isBot(p) && p.state.team === 'blue');

  assert.ok(redBots.length >= 11 && blueBots.length === 12, 'each team keeps a bot presence');
  assert.strictEqual([...game.players.values()].filter((p) => p.team === 'red').length, 12);
});

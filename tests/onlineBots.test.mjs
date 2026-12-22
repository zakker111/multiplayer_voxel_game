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
const sharedLayout = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
sharedLayout.applyWorldSize(sharedLayout.DEFAULT_WORLD_SIZE);
const { INTEREST_RADIUS } = sharedLayout;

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

test('a joining client is handed the whole bot roster', () => {
  const { sent } = joinMatch();
  const init = sent.find((m) => m.type === 'init');

  assert.ok(init, 'the client must receive init');
  assert.ok(Array.isArray(init.players), 'init must carry the roster');

  // Roster knowledge is global (a client attributes scoreboard entries and
  // bot-driven builds from it); only the per-tick positions are filtered by
  // interest radius (see the streaming test below).
  const bots = init.players.filter(isBot);
  assert.ok(bots.length >= 39,
    `init must carry the 20v20 roster minus the human's seat, got ${bots.length}`);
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

  assert.strictEqual(blue.length, 20, 'the human must not make blue 16 strong');
  assert.strictEqual(blue.filter((p) => p.id.startsWith('bot_')).length, 19,
    'one bot retires for the human, nineteen keep playing');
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

test('leaving spectator mode early does not skip the death timer', () => {
  const { game, id, sent } = joinMatch('blue');
  const player = game.players.get(id);
  const before = blueBots(game);

  game.handleMessage(id, { type: 'toggleSpectator' });
  assert.strictEqual(blueBots(game), before + 1, 'the seat is filled while the player watches');

  // Enter and leave at once: the body died on entering, so it must wait out
  // the normal death clock instead of returning at full health.
  game.handleMessage(id, { type: 'toggleSpectator' });

  assert.strictEqual(player.isSpectating, false, 'the player is back in play');
  assert.strictEqual(player.isDead, true, 'the body must wait out the death clock');
  assert.strictEqual(player.hp, 0, 'and does not come back at full health');
  assert.strictEqual(blueBots(game), before, 'the stand-in retires so the roster does not grow');

  const toggled = sent.filter((m) => m.type === 'spectatorToggled').at(-1);
  assert.ok(toggled.respawnSecondsRemaining > 0, 'the client hears the wait that is left');

  for (let i = 0; i < 6; i++) game.update(0.5);
  assert.strictEqual(player.isDead, true, 'three seconds is less than the four-second wait');

  for (let i = 0; i < 10; i++) game.update(0.5);
  assert.strictEqual(player.isDead, false, 'the scheduled respawn returns the body');
  assert.strictEqual(player.hp, player.maxHp, 'at full health');
});

test('waiting in spectator for the death clock then returning respawns the body', () => {
  const { game, id } = joinMatch('blue');
  const player = game.players.get(id);
  const before = blueBots(game);

  game.handleMessage(id, { type: 'toggleSpectator' });
  for (let i = 0; i < 12; i++) game.update(0.5);
  assert.strictEqual(player.isDead, true, 'the loop never drops a spectator back into play');
  assert.strictEqual(blueBots(game), before + 1, 'the stand-in keeps the seat');

  game.handleMessage(id, { type: 'toggleSpectator' });
  assert.strictEqual(player.isSpectating, false, 'the player is back in play');
  assert.strictEqual(player.isDead, false, 'the wait was already served');
  assert.strictEqual(player.hp, player.maxHp, 'and the body returns at full health');
  assert.strictEqual(blueBots(game), before, 'the stand-in retires');
});

test('a rejoin while spectating keeps the death clock, so leaving early is still a wait', () => {
  const { game, id } = joinMatch('blue');
  const player = game.players.get(id);

  game.handleMessage(id, { type: 'toggleSpectator' });
  // Reconnect shape: the server replays join for the same player.
  game.joinedPlayers.delete(id);
  game.handleMessage(id, { type: 'join', team: 'blue', name: 'Probe' });

  game.handleMessage(id, { type: 'toggleSpectator' });
  assert.strictEqual(player.isSpectating, false, 'the player is back in play');
  assert.strictEqual(player.isDead, true, 'the rejoin did not clear the death clock');

  for (let i = 0; i < 12; i++) game.update(0.5);
  assert.strictEqual(player.isDead, false, 'the scheduled respawn still returns the body');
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

test('bot positions keep streaming for the bodies in range, and only those', () => {
  const { game, sent, id } = joinMatch();
  sent.length = 0; // drop join/init chatter

  game.update(0.05);
  game.broadcastState();

  const updates = sent.filter((m) => m.type === 'playerUpdated');
  const botUpdates = updates.filter((m) => m.playerId.startsWith('bot_'));

  assert.ok(botUpdates.length >= 3,
    `expected ongoing bot updates, received ${botUpdates.length}`);
  const me = game.players.get(id).position;
  for (const update of updates) {
    const body = game.players.get(update.playerId).position;
    const distance = Math.hypot(body.x - me.x, body.z - me.z);
    assert.ok(distance <= INTEREST_RADIUS + 0.001,
      `${update.playerId} streamed from ${Math.round(distance)} m away`);
  }
  for (const update of botUpdates) {
    assert.ok(update.state?.position, 'a first update carries a position to render at');
  }
});

test('bots reach both teams even when the human joins red', () => {
  const { game, sent } = joinMatch('red');
  const players = [...game.players.values()];
  const redBots = players.filter((p) => p.team === 'red' && isBot(p));
  const blueBots = players.filter((p) => p.team === 'blue' && isBot(p));

  assert.ok(redBots.length >= 19 && blueBots.length === 20, 'each team keeps a bot presence');
  assert.strictEqual(players.filter((p) => p.team === 'red').length, 20);

  // The join ships the whole roster, not just the team standing nearby.
  const init = sent.find((m) => m.type === 'init');
  const initBots = init.players.filter(isBot);
  assert.ok(initBots.length >= 39, `init shipped ${initBots.length} of the roster`);
  assert.ok(initBots.some((b) => b.state.team === 'red') && initBots.some((b) => b.state.team === 'blue'),
    'both teams are in the roster a joining red player is handed');
});

// A match must not go short-sided: the seat a human gives up goes back to a
// bot the moment that human leaves, on the same team.
test('a bot joins back when a player leaves, so the roster stays 20v20', () => {
  const game = new ServerGame();
  const add = (team, ip) => {
    const conn = { send: () => {}, isOpen: () => true, close: () => {} };
    const id = game.addPlayer(conn, ip);
    game.handleMessage(id, { type: 'join', team, name: 'Probe' });
    return id;
  };
  const size = (team) => [...game.players.values()].filter((p) => p.team === team).length;

  const blueA = add('blue', '127.0.0.2');
  const blueB = add('blue', '127.0.0.3');
  const redA = add('red', '127.0.0.4');
  assert.equal(size('blue'), 20, 'two humans must not make blue 22 strong');
  assert.equal(size('red'), 20);

  game.removePlayer(blueA);
  assert.equal(size('blue'), 20, 'blue refills the seat the human left');

  game.removePlayer(blueB);
  game.removePlayer(redA);
  assert.equal(size('blue'), 20);
  assert.equal(size('red'), 20);

  const bots = [...game.players.values()].filter(isBot);
  assert.equal(bots.length, 40, 'every seat is a bot again');
  assert.ok(bots.every((bot) => !bot.isDead), 'a backfilled bot starts alive');
});

// The roster a host sees must stay 20v20 whatever a human does with their seat.
test('spectating does not inflate the team it left', () => {
  const { game, id } = joinMatch('red');
  assert.deepEqual(
    (({ red, blue, total }) => ({ red, blue, total }))(game.getRosterCounts()),
    { red: 20, blue: 20, total: 40 },
    'a joined human takes a bot seat, it does not add a body',
  );

  game.handleMessage(id, { type: 'toggleSpectator' });
  const counts = game.getRosterCounts();
  const body = `roster was ${JSON.stringify(counts)}`;
  assert.equal(counts.total, 40, body);
  assert.equal(counts.red, 20, body);
  assert.equal(counts.blue, 20, body);
  assert.equal(counts.bots, 40, 'the stand-in bot holds the spare seat');
});

test('an idle lobby connection does not stop the backfill', () => {
  const game = new ServerGame();
  const conn = () => ({ send: () => {}, isOpen: () => true, close: () => {} });
  // A tab that opened a stream but never pressed Deploy sits on blue.
  game.addPlayer(conn(), '127.0.0.2');
  const id = game.addPlayer(conn(), '127.0.0.1');
  game.handleMessage(id, { type: 'join', team: 'blue', name: 'Probe' });
  game.removePlayer(id);

  const counts = game.getRosterCounts();
  const body = `roster was ${JSON.stringify(counts)}`;
  assert.equal(counts.total, 40, body);
  assert.equal(counts.blue, 20, body);
  assert.equal(counts.red, 20, body);
});

test('spectating beside a dead teammate does not add a sixteenth body', () => {
  const { game, id } = joinMatch('blue');
  // Kill one blue bot as a match death does: it is dead but still on the roster
  // until its respawn timer fires.
  const teammate = [...game.players.values()].find(
    (p) => p.team === 'blue' && p.id.startsWith('bot_') && p.id !== id,
  );
  teammate.hp = 0;
  teammate.isDead = true;

  game.handleMessage(id, { type: 'toggleSpectator' });

  const counts = game.getRosterCounts();
  const body = `roster was ${JSON.stringify(counts)}`;
  assert.equal(counts.total, 40, body);
  assert.equal(counts.blue, 20, body);
  assert.equal(counts.red, 20, body);
});

test('a spectator that leaves the game does not leave the team one body over', () => {
  const game = new ServerGame();
  const conn = () => ({ send: () => {}, isOpen: () => true, close: () => {} });
  const id = game.addPlayer(conn(), '127.0.0.1');
  game.handleMessage(id, { type: 'join', team: 'blue', name: 'Probe' });
  game.handleMessage(id, { type: 'toggleSpectator' });

  // The tab closes while the stand-in bot holds the slot.
  game.removePlayer(id);

  const counts = game.getRosterCounts();
  const body = `roster was ${JSON.stringify(counts)}`;
  assert.equal(counts.total, 40, body);
  assert.equal(counts.red, 20, body);
  assert.equal(counts.blue, 20, body);
});

test('a leave that arrives twice is announced once', () => {
  const sent = [];
  const watcher = { send: (d) => sent.push(JSON.parse(d)), isOpen: () => true, close: () => {} };
  const game = new ServerGame();
  const other = game.addPlayer(watcher, '127.0.0.2');
  game.handleMessage(other, { type: 'join', team: 'red', name: 'Other' });
  const id = game.addPlayer(
    { send: () => {}, isOpen: () => true, close: () => {} }, '127.0.0.1',
  );
  game.handleMessage(id, { type: 'join', team: 'blue', name: 'Probe' });
  sent.length = 0;

  game.removePlayer(id);
  game.removePlayer(id); // the socket close that follows the message

  const lefts = sent.filter((m) => m.type === 'playerLeft' && m.playerId === id);
  assert.equal(lefts.length, 1, 'one body must not be reported leaving twice');
  assert.equal(game.getRosterCounts().total, 40, 'and the roster stays full');
});

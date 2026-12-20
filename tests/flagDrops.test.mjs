// Flag carrier lifecycle regression tests (run: node --test tests/*.test.mjs)
//
// Every way a carrier leaves play must DROP the flag: death, disconnect,
// entering spectator and teleport-respawn. Missing any one of these strands the
// flag on a ghost/frozen carrier, after which it can never be picked up,
// returned or captured again and the CTF round deadlocks.
import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const { VOXEL_BUILT, VOXEL_MAX_DURABILITY, WORLD_FLOOR_Y } = require('../dist/tests/sharedTypes.cjs');
const types = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
types.applyWorldSize(types.DEFAULT_WORLD_SIZE);

const conn = () => ({ send: () => {}, isOpen: () => true, close: () => {} });

/** Fresh game with one live blue human holding the RED flag. */
function carrierHoldingEnemyFlag() {
  const game = new ServerGame();
  const id = game.addPlayer(conn(), '127.0.0.1');
  game.handleMessage(id, { type: 'join', team: 'blue', name: 'Carrier' });
  game.spawnProtectedUntil.delete(id);
  const player = game.players.get(id);
  player.spawnProtected = false;
  player.team = 'blue';
  player.carryingFlag = true;
  game.redFlagCarrier = id;
  return { game, id, player };
}

test('disconnecting while carrying drops the flag (no ghost carrier deadlock)', () => {
  const { game, id } = carrierHoldingEnemyFlag();
  game.removePlayer(id);

  assert.strictEqual(game.redFlagCarrier, null, 'carrier id must be cleared');
  assert.strictEqual(game.redFlagCarrier === id, false, 'carrier must not point at the removed player');
  const dropped = game.droppedFlags.filter((f) => f.team === 'red');
  assert.strictEqual(dropped.length, 1, 'exactly one dropped red flag must exist');
  assert.ok(dropped[0].respawnTimer > 0, 'dropped flag must have a return timer');
});

test('entering spectator while carrying drops the flag', () => {
  const { game, id, player } = carrierHoldingEnemyFlag();
  game.handleMessage(id, { type: 'toggleSpectator' });

  assert.strictEqual(player.isSpectating, true);
  assert.strictEqual(player.carryingFlag, false, 'spectator must not keep carrying');
  assert.strictEqual(game.redFlagCarrier, null);
  assert.strictEqual(game.droppedFlags.filter((f) => f.team === 'red').length, 1);
});

test('dying while carrying drops the flag at ground level', () => {
  const { game, id, player } = carrierHoldingEnemyFlag();
  const killerId = game.addBot('red', 'Killer');
  player.position = { x: player.position.x, y: player.position.y + 6, z: player.position.z };
  const groundY = game.world.getGroundHeight(player.position.x, player.position.z);

  game.applyDamage(id, 1000, killerId);

  assert.strictEqual(player.isDead, true);
  assert.strictEqual(game.redFlagCarrier, null);
  const dropped = game.droppedFlags.filter((f) => f.team === 'red');
  assert.strictEqual(dropped.length, 1);
  assert.ok(Math.abs(dropped[0].position.y - (groundY + 0.5)) < 0.01, 'drop must snap to ground');
});

test('requestRespawn while alive neither teleports nor heals a flag carrier', () => {
  const { game, id, player } = carrierHoldingEnemyFlag();
  player.hp = 15;
  player.position = { x: 0, y: 8, z: 60 };
  const before = { ...player.position };

  game.handleMessage(id, { type: 'requestRespawn' });

  assert.deepStrictEqual({ ...player.position }, before, 'live player must not be teleported to spawn');
  assert.strictEqual(player.hp, 15, 'live player must not be healed by requesting a respawn');
  assert.strictEqual(player.carryingFlag, true, 'legitimate carrier keeps the flag');
  assert.strictEqual(game.redFlagCarrier, id);
});

test('requestRespawn while dead spawns alive at full HP', () => {
  const game = new ServerGame();
  const id = game.addPlayer(conn(), '127.0.0.1');
  game.handleMessage(id, { type: 'join', team: 'blue', name: 'Dead' });
  const player = game.players.get(id);
  player.team = 'blue';
  player.isDead = true;
  player.hp = 0;

  game.handleMessage(id, { type: 'requestRespawn' });

  assert.strictEqual(player.isDead, false);
  assert.strictEqual(player.hp, player.maxHp);
  assert.strictEqual(game.inventories.get(id), 20);
});

// The client asks for a respawn on its first dead frame as a liveness net. That
// request used to be honoured while the 4 s death timer was still pending, so
// every death respawned instantly on every server; only an expired (or absent)
// timer may be shortcut.
test('a requestRespawn cannot shortcut the 4s death timer', () => {
  const game = new ServerGame();
  const id = game.addPlayer(conn(), '127.0.0.1');
  game.handleMessage(id, { type: 'join', team: 'blue', name: 'Dead' });
  const player = game.players.get(id);
  game.spawnProtectedUntil.delete(id);
  player.spawnProtected = false;
  const killerId = game.addBot('red', 'Killer');

  game.applyDamage(id, 1000, killerId);
  assert.equal(player.isDead, true, 'the shot killed the player');
  const timer = game.respawnTimers.get(id) ?? 0;
  assert.ok(timer > 3.9, `the death scheduled a ~4s respawn, got ${timer}`);

  // The client's immediate request: the body must stay dead and the clock keep
  // running, not be replaced by an instant spawn.
  game.handleMessage(id, { type: 'requestRespawn', position: { ...player.position } });
  assert.equal(player.isDead, true, 'the request must not respawn before the timer');
  assert.ok((game.respawnTimers.get(id) ?? 0) > 3.9, 'the death timer is untouched');

  // 3.9 s of ticks: still dead. One more tenth: respawned at base, full HP.
  for (let i = 0; i < 78; i++) game.update(0.05);
  assert.equal(player.isDead, true, 'still dead just before the timer expires');
  for (let i = 0; i < 4; i++) game.update(0.05);
  assert.equal(player.isDead, false, 'respawned when the death timer ran out');
  assert.equal(player.hp, player.maxHp);
  assert.equal(game.inventories.get(id), 20, 'respawn restores the starting blocks');
});

// Hosts tune the death clock with RESPAWN_SECONDS; the server reads it once at
// construction and schedules every death with that value.
test('RESPAWN_SECONDS sets the respawn timer the server schedules', () => {
  const previous = process.env.RESPAWN_SECONDS;
  process.env.RESPAWN_SECONDS = '9';
  try {
    const game = new ServerGame();
    const id = game.addPlayer(conn(), '127.0.0.1');
    game.handleMessage(id, { type: 'join', team: 'blue', name: 'Dead' });
    const player = game.players.get(id);
    game.spawnProtectedUntil.delete(id);
    player.spawnProtected = false;
    const killerId = game.addBot('red', 'Killer');

    game.applyDamage(id, 1000, killerId);
    const timer = game.respawnTimers.get(id) ?? 0;
    assert.ok(timer > 8.9 && timer <= 9, `expected the configured 9 s timer, got ${timer}`);

    // The configured delay is still a floor: an immediate request cannot skip it.
    game.handleMessage(id, { type: 'requestRespawn', position: { ...player.position } });
    assert.equal(player.isDead, true);
  } finally {
    if (previous === undefined) delete process.env.RESPAWN_SECONDS;
    else process.env.RESPAWN_SECONDS = previous;
  }
});

test('RESPAWN_SECONDS=0 respawns on the next server tick', () => {
  const previous = process.env.RESPAWN_SECONDS;
  process.env.RESPAWN_SECONDS = '0';
  try {
    const game = new ServerGame();
    const id = game.addPlayer(conn(), '127.0.0.1');
    game.handleMessage(id, { type: 'join', team: 'blue', name: 'Dead' });
    const player = game.players.get(id);
    game.spawnProtectedUntil.delete(id);
    player.spawnProtected = false;
    const killerId = game.addBot('red', 'Killer');

    game.applyDamage(id, 1000, killerId);
    assert.equal(player.isDead, true, 'the shot killed the player');
    game.update(0.05);
    assert.equal(player.isDead, false, 'a zero delay respawns on the next tick');
  } finally {
    if (previous === undefined) delete process.env.RESPAWN_SECONDS;
    else process.env.RESPAWN_SECONDS = previous;
  }
});

test('retiring a bot while it carries drops the flag', () => {
  const game = new ServerGame();
  const botId = game.addBot('red', 'Carrier');
  const bot = game.players.get(botId);
  bot.carryingFlag = true;
  game.blueFlagCarrier = botId;

  game.removeBot(botId);

  assert.strictEqual(game.blueFlagCarrier, null);
  assert.strictEqual(game.droppedFlags.filter((f) => f.team === 'blue').length, 1);
});

test('a dropped flag snaps to the ground below the carrier, not a roof above', () => {
  const { game, id, player } = carrierHoldingEnemyFlag();
  const x = 0, z = 60;
  const groundY = game.world.getGroundHeight(x, z);
  player.position = { x, y: groundY, z };
  // A roof three blocks above the carrier: topmost ground is the roof, but the
  // flag must fall to the floor the carrier was standing on.
  game.world.setVoxel(x, Math.floor(groundY) + 3, z, VOXEL_BUILT, VOXEL_MAX_DURABILITY);
  const killerId = game.addBot('red', 'Killer');
  game.applyDamage(id, 1000, killerId);
  const dropped = game.droppedFlags.find((f) => f.team === 'red');
  assert.ok(dropped, 'the flag dropped');
  assert.ok(Math.abs(dropped.position.y - (groundY + 0.5)) < 0.01,
    `dropped at y=${dropped.position.y}, expected ground ${groundY + 0.5}`);
});

test('a body underground cannot pick up the flag', () => {
  const game = new ServerGame();
  const id = game.addPlayer(conn(), '127.0.0.1');
  game.handleMessage(id, { type: 'join', team: 'blue', name: 'Digger' });
  const player = game.players.get(id);
  player.position = { x: types.RED_FLAG_POS.x, y: WORLD_FLOOR_Y, z: types.RED_FLAG_POS.z };
  game.handleFlagPickup(id);
  assert.equal(player.carryingFlag, false, 'the flag was not taken');
  assert.equal(game.redFlagAtBase, true, 'the flag stays at its stand');
});

test('a body underground cannot score a capture', () => {
  const { game, id, player } = carrierHoldingEnemyFlag();
  player.position = { x: types.BLUE_FLAG_POS.x, y: WORLD_FLOOR_Y, z: types.BLUE_FLAG_POS.z };
  const before = { ...game.captures };
  game.checkFlagCaptures();
  assert.deepEqual(game.captures, before, 'no score from underground');
  assert.equal(player.carryingFlag, true, 'still carrying');
});

test('an unjoined lobby body cannot return a dropped flag', () => {
  const game = new ServerGame();
  const idle = game.addPlayer(conn(), '127.0.0.1');
  const body = game.players.get(idle);
  const groundY = game.world.getGroundHeight(0, 0);
  body.position = { x: 0, y: groundY, z: 0 };
  game.blueFlagAtBase = false;
  game.droppedFlags.push({ team: 'blue', position: { x: 0, y: groundY + 0.5, z: 0 }, respawnTimer: 60 });
  game.checkFlagCaptures();
  assert.equal(game.droppedFlags.length, 1, 'the flag is still dropped');
  assert.equal(game.blueFlagAtBase, false, 'an unjoined body does not return it');
});

test('a client captureFlag message from underground is rejected', () => {
  const { game, id, player } = carrierHoldingEnemyFlag();
  player.position = { x: types.BLUE_FLAG_POS.x, y: WORLD_FLOOR_Y, z: types.BLUE_FLAG_POS.z };
  const before = { ...game.captures };

  game.handleFlagCapture(id);

  assert.deepEqual(game.captures, before, 'no score from an underground captureFlag message');
  assert.equal(player.carryingFlag, true, 'the carrier keeps the flag');
  assert.equal(game.redFlagCarrier, id, 'the server still tracks the carrier');
});

test('a body underground cannot pick up a dropped flag', () => {
  const game = new ServerGame();
  const id = game.addPlayer(conn(), '127.0.0.1');
  game.handleMessage(id, { type: 'join', team: 'blue', name: 'Digger' });
  const player = game.players.get(id);
  const groundY = game.world.getGroundHeight(10, 10);
  const dropped = { team: 'red', position: { x: 10, y: groundY + 0.5, z: 10 }, respawnTimer: 60 };
  game.droppedFlags.push(dropped);
  game.redFlagAtBase = false;

  player.position = { x: 10, y: WORLD_FLOOR_Y, z: 10 };
  game.handleFlagPickup(id);
  assert.equal(game.droppedFlags.length, 1, 'the dropped flag stays on the ground');
  assert.equal(player.carryingFlag, false, 'no pickup from underground');

  player.position = { x: 10, y: groundY, z: 10 };
  game.handleFlagPickup(id);
  assert.equal(game.droppedFlags.length, 0, 'the same reach check allows a ground pickup');
  assert.equal(player.carryingFlag, true, 'the flag is picked up on the ground');
  assert.equal(game.redFlagCarrier, id);
});

test('a body on ground higher than the base flag can pick up a dropped flag', () => {
  const game = new ServerGame();
  const id = game.addPlayer(conn(), '127.0.0.1');
  game.handleMessage(id, { type: 'join', team: 'blue', name: 'Climber' });
  const player = game.players.get(id);
  const baseGroundY = game.world.getGroundHeight(types.RED_FLAG_POS.x, types.RED_FLAG_POS.z);
  const x = 10;
  const z = 10;
  for (let y = game.world.getGroundHeight(x, z); y < baseGroundY + 3; y++) {
    game.world.setVoxel(x, y, z, VOXEL_BUILT, VOXEL_MAX_DURABILITY);
  }
  const groundY = game.world.getGroundHeight(x, z);
  assert.ok(groundY > baseGroundY + 2, `the test needs ground above the base flag ground, got ${groundY} vs ${baseGroundY}`);
  game.droppedFlags.push({ team: 'red', position: { x, y: groundY + 0.5, z }, respawnTimer: 60 });
  game.redFlagAtBase = false;

  player.position = { x, y: groundY, z };
  game.handleFlagPickup(id);

  assert.equal(game.droppedFlags.length, 0, 'the dropped flag is picked up on the higher ground');
  assert.equal(player.carryingFlag, true, 'the flag is carried');
  assert.equal(game.redFlagCarrier, id, 'the server tracks the new carrier');
});

test('a carrier who walks over their own dropped flag is credited with the return', () => {
  const { game, id, player } = carrierHoldingEnemyFlag();
  player.position = { x: 30, y: types.GROUND_LEVEL, z: 30 };
  const dropPos = { x: 30.5, y: types.GROUND_LEVEL, z: 30 };
  game.blueFlagAtBase = false;
  game.droppedFlags.push({ position: dropPos, team: 'blue', respawnTimer: 30 });
  const before = game.flagReturns.blue;
  game.roundPhase = 'live';

  game.checkFlagCaptures();

  assert.strictEqual(game.droppedFlags.filter((flag) => flag.team === 'blue').length, 0,
    'the friendly dropped flag goes back to base');
  assert.strictEqual(game.blueFlagAtBase, true);
  assert.strictEqual(game.redFlagCarrier, id, 'the carrier keeps the enemy flag');
  assert.strictEqual(game.flagReturns.blue, before + 1, 'the return counts toward the round tiebreak');
});

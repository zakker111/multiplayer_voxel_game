// Falling out of the world: a respawn loop regression test.
//
// A client that steps off the map edge dies locally and stops reporting. The
// server used to reject the out-of-world position as a teleport, keep the last
// legal one stored — the lip the player fell from — and answer the client's
// requestRespawn with "re-asserted position": the player reappeared on the edge,
// walked off, and fell again, every six seconds. `applyInput` still refuses
// out-of-world positions (a client must never teleport), but reporting one is now
// a death, and the respawn is at base.
//
// Half of the test is the client half: the fatal position has to be kept, or the
// report says nothing and the server has nothing to act on.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// The Player constructor reads window.innerWidth; the bundle is required after
// this line, so the stub has to exist first.
globalThis.window = { innerWidth: 1280, innerHeight: 720 };
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const { Player, VoxelWorld, isOutOfWorld, WORLD_HALF, WORLD_FLOOR_Y } = require('../dist/tests/player.cjs');

const input = (game, id, position) => game.handleMessage(id, {
  type: 'playerInput',
  input: {
    moveX: 0, moveZ: 0, jump: false, crouch: false, sprint: false,
    yaw: 0, pitch: 0, position, equipment: 'rifle',
  },
});

function joined(team = 'blue') {
  const game = new ServerGame();
  const conn = { send: () => {}, isOpen: () => true, close: () => {} };
  const id = game.addPlayer(conn, '127.0.0.1');
  game.handleMessage(id, { type: 'join', team, name: 'Edge' });
  return { game, id, player: game.players.get(id) };
}

test('walking off the edge kills, and the respawn is at base, not on the lip', () => {
  const { game, id, player } = joined('blue');
  player.position.x = 319.9;
  player.position.z = 0;
  player.position.y = 10;

  // The fatal report: outside the map, still standing on the old surface.
  input(game, id, { x: WORLD_HALF + 0.6, y: 9.9, z: 0 });

  assert.equal(player.isDead, true, 'a reported fall is a death');
  assert.ok((game.respawnTimers.get(id) ?? 0) > 0, 'the respawn must be scheduled');

  // Run the 4s respawn timer out.
  for (let i = 0; i < 100; i++) game.update(0.05);

  const respawned = game.players.get(id);
  assert.equal(respawned.isDead, false, 'the player is alive again');
  assert.ok(Math.abs(respawned.position.x) <= WORLD_HALF, 'inside the map');
  assert.ok(Math.abs(respawned.position.z) <= WORLD_HALF, 'inside the map');
  assert.ok(respawned.position.z < -250, `respawned at the blue base, not the edge (z=${respawned.position.z.toFixed(1)})`);
});

test('a report from below the world floor is a fall too', () => {
  const { game, id, player } = joined('red');
  input(game, id, { x: 0, y: WORLD_FLOOR_Y - 1, z: 0 });
  assert.equal(player.isDead, true, 'below the bedrock is out of the world');
  assert.ok((game.respawnTimers.get(id) ?? 0) > 0);
});

test('a miner in a deep shaft is not a fall', () => {
  const { game, id, player } = joined('blue');
  // The underground is solid down to WORLD_FLOOR_Y, so this is a legal spot.
  input(game, id, { x: 0, y: WORLD_FLOOR_Y, z: 0 });
  assert.equal(player.isDead, false, 'the bedrock layer is still in the world');
  assert.equal(game.respawnTimers.has(id), false, 'no respawn was scheduled');
});

test('an in-world requestRespawn still re-asserts instead of teleporting home', () => {
  const { game, id, player } = joined('blue');
  const before = { ...player.position };
  game.handleMessage(id, { type: 'requestRespawn' });
  assert.equal(player.isDead, false);
  assert.equal(player.position.x, before.x, 'a living player on real ground is not moved');
  assert.equal(player.position.z, before.z);
});

test('the client keeps the fatal position, so the fall can be reported', () => {
  const world = new VoxelWorld();
  const player = new Player(world);
  player.position.set(WORLD_HALF - 0.6, world.getGroundHeight(WORLD_HALF - 0.6, 0), 0);
  player.velocity.set(0, 0, 0);
  player.yaw = -Math.PI / 2; // getForward() is (-sin yaw, 0, -cos yaw): +x
  player.handleKeyDown('KeyW');

  for (let frame = 0; frame < 600 && !player.isDead; frame++) player.update(1 / 60);

  assert.equal(player.isDead, true, 'walking off the edge kills the player');
  assert.ok(
    isOutOfWorld(player.position),
    `the death position must be the fatal one the server can act on, got (${player.position.x.toFixed(1)}, ${player.position.y.toFixed(1)}, ${player.position.z.toFixed(1)})`,
  );
});

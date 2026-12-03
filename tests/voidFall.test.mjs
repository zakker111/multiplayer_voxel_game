// Falling out of the world: a respawn loop regression test.
//
// A client that steps off the map edge dies locally. The server refuses the
// out-of-world position as movement, so its copy of the player stays on the last
// legal spot — the lip they fell from — and the client's requestRespawn used to
// get "re-asserted position" back: revived on the edge, they walked off, and fell
// again every six seconds. The request now carries where the client is: an
// out-of-world spot is a death there, a legal one is the old liveness net.
//
// Both halves are covered: the server has to act on the reported spot, and the
// client has to keep it (`Player.update` used to return before moving to the
// fatal spot, leaving the request with nothing to say).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// The Player constructor reads window.innerWidth; the bundle is required after
// this line, so the stub has to exist first.
globalThis.window = { innerWidth: 1280, innerHeight: 720 };
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const { Player, VoxelWorld, isOutOfWorld, WORLD_HALF, WORLD_FLOOR_Y } = require('../dist/tests/player.cjs');

const requestRespawn = (game, id, position) => game.handleMessage(id, { type: 'requestRespawn', position });

function joined(team = 'blue') {
  const game = new ServerGame();
  const conn = { send: () => {}, isOpen: () => true, close: () => {} };
  const id = game.addPlayer(conn, '127.0.0.1');
  game.handleMessage(id, { type: 'join', team, name: 'Edge' });
  return { game, id, player: game.players.get(id) };
}

test('a reported fall kills, and the respawn is at base, not on the lip', () => {
  const { game, id, player } = joined('blue');
  player.position.x = 319.9;
  player.position.z = 0;
  player.position.y = 10;

  // The fatal spot: outside the map, still standing on the old surface.
  requestRespawn(game, id, { x: WORLD_HALF + 0.6, y: 9.9, z: 0 });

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

test('a lost first report is retried with the same spot, so the loop still ends', () => {
  const { game, id, player } = joined('blue');
  // The client fell but the first message never arrived: the server is none the
  // wiser, and its stored position is still the lip.
  assert.equal(player.isDead, false);
  // The client's next request (6s later) carries the same fatal spot.
  requestRespawn(game, id, { x: 0, y: WORLD_FLOOR_Y - 1, z: 0 });
  assert.equal(player.isDead, true, 'the retry is read the same way as the first');
  assert.ok((game.respawnTimers.get(id) ?? 0) > 0);
});

test('a request without a position keeps the old behaviour', () => {
  const { game, id, player } = joined('blue');
  const before = { ...player.position };
  requestRespawn(game, id, undefined);
  assert.equal(player.isDead, false, 'nothing to read, so no death');
  assert.equal(player.position.x, before.x, 'a living player on real ground is not moved');
  assert.equal(player.position.z, before.z);
  assert.equal(game.respawnTimers.has(id), false);
});

test('a jeep driver is never killed by a stale seat report', () => {
  const { game, id, player } = joined('blue');
  player.position = { ...game.getWorkshops().blue.position };
  game.handleMessage(id, { type: 'buildJeep' });
  const jeep = [...game.jeeps.values()][0];
  assert.ok(jeep, 'the jeep was built at the workshop');
  player.position = { x: jeep.position.x - 3, y: jeep.position.y, z: jeep.position.z };
  game.handleMessage(id, { type: 'enterJeep', vehicleId: jeep.id });
  assert.equal(jeep.driverId, id, 'the player is driving');

  // A driver's own position is the jeep's, and the client keeps no physics of
  // its own while seated: an out-of-world report here must not kill them.
  requestRespawn(game, id, { x: WORLD_HALF + 5, y: 9, z: 0 });

  assert.equal(player.isDead, false);
  assert.equal(game.respawnTimers.has(id), false);
  assert.equal(jeep.driverId, id, 'still driving');
});

test('a miner at the bedrock is not a fall', () => {
  const { game, id, player } = joined('blue');
  requestRespawn(game, id, { x: 0, y: WORLD_FLOOR_Y, z: 0 });
  assert.equal(player.isDead, false, 'the bedrock layer is still in the world');
  assert.equal(game.respawnTimers.has(id), false);
});

test('the client keeps the fatal position, so the request can report it', () => {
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
    `the death position must be the fatal one the request reports, got (${player.position.x.toFixed(1)}, ${player.position.y.toFixed(1)}, ${player.position.z.toFixed(1)})`,
  );
});

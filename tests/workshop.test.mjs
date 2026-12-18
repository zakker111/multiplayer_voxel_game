import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const { WORKSHOP_START_STOCK, WORKSHOP_CAPACITY, GROUND_LEVEL, VOXEL_BUILT } = require('../dist/tests/sharedTypes.cjs');
const types = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
types.applyWorldSize(types.DEFAULT_WORLD_SIZE);

process.env.SERVER_BOT_COUNT = '0';
const connection = frames => ({ send: data => frames.push(JSON.parse(data)), isOpen: () => true });

function mine(game, id, x, type) {
  const player = game.players.get(id);
  player.position = { x, y: 17, z: 3 };
  player.changeEquipment('pickaxe');
  game.world.setVoxel(x, 18, 0, type, 3);
  game.lastToolTime.delete(id);
  game.handleMessage(id, { type: 'useTool', tool: 'pickaxe', target: { x, y: 18, z: 0 } });
}

// The dev server on :3355 mirrors the offline Dev Mode match, where the spawn
// stack is bankable. Without the flag the public rule (mined blocks only)
// stands, including the shop's 200-block cap.
test('SERVER_DEV_MODE banks the spawn stack at the workshop, capped at capacity', () => {
  process.env.SERVER_DEV_MODE = '1';
  const game = new ServerGame();
  delete process.env.SERVER_DEV_MODE;
  const frames = [];
  const id = game.addPlayer(connection(frames));
  game.handleMessage(id, { type: 'join', team: 'blue' });
  const p = game.players.get(id);
  p.position = { ...game.getWorkshops().blue.position };
  game.inventories.set(id, 200);
  game.depositableBlocks.set(id, 3);
  game.workshopStock.blue = 80;

  game.handleMessage(id, { type: 'depositWorkshop', team: 'blue' });
  assert.equal(game.workshopStock.blue, WORKSHOP_CAPACITY, 'the spawn stack fills the shop');
  assert.equal(game.depositableBlocks.get(id), 0, 'mined blocks are banked first');
  assert.equal(game.inventories.get(id), 83, 'only the rest of the stack left the player');
  assert.ok(frames.some(frame => frame.type === 'inventoryUpdated' && frame.inventory === 83),
    'the player is told the new stack');

  // A full shop takes nothing, and the stack stays with the player.
  game.inventories.set(id, 200);
  game.handleMessage(id, { type: 'depositWorkshop', team: 'blue' });
  assert.equal(game.workshopStock.blue, WORKSHOP_CAPACITY);
  assert.equal(game.inventories.get(id), 200);

  // Only the room left under the cap is filled.
  game.workshopStock.blue = WORKSHOP_CAPACITY - 10;
  game.handleMessage(id, { type: 'depositWorkshop', team: 'blue' });
  assert.equal(game.workshopStock.blue, WORKSHOP_CAPACITY);
  assert.equal(game.inventories.get(id), 190, 'the cap leaves the rest with the player');

  // The public server keeps the mined-only rule.
  const normal = new ServerGame();
  const normalFrames = [];
  const normalId = normal.addPlayer(connection(normalFrames));
  normal.handleMessage(normalId, { type: 'join', team: 'blue' });
  const normalPlayer = normal.players.get(normalId);
  normalPlayer.position = { ...normal.getWorkshops().blue.position };
  normal.inventories.set(normalId, 200);
  normal.depositableBlocks.set(normalId, 0);
  normal.workshopStock.blue = 80;
  normal.handleMessage(normalId, { type: 'depositWorkshop', team: 'blue' });
  assert.equal(normal.workshopStock.blue, 80, 'no flag, no spawn-stack banking');
  assert.equal(normal.inventories.get(normalId), 200);
});

test('team workshops enforce proximity, protection, capacity and lifecycle', () => {
  const game = new ServerGame();
  const blueFrames = [], redFrames = [];
  const blue = game.addPlayer(connection(blueFrames));
  const red = game.addPlayer(connection(redFrames));
  game.handleMessage(blue, { type: 'join', team: 'blue' });
  game.handleMessage(red, { type: 'join', team: 'red' });
  const b = game.players.get(blue), r = game.players.get(red);
  const initial = blueFrames.find(frame => frame.type === 'init');
  assert.equal(initial.depositable, 0);
  assert.equal(initial.workshops.blue.stock, WORKSHOP_START_STOCK);
  assert.equal(initial.workshops.red.stock, WORKSHOP_START_STOCK);
  assert.equal(initial.workshops.blue.capacity, WORKSHOP_CAPACITY);
  assert.equal(initial.workshops.blue.position.y, GROUND_LEVEL + 0.5);
  assert.equal(blueFrames.find(frame => frame.type === 'joined').state.team, 'blue');
  const redJoined = redFrames.find(frame => frame.type === 'joined');
  assert.equal(redJoined.state.team, 'red');
  assert.ok(
    redJoined.state.position.z >= types.RED_SPAWN_Z_MIN,
    `red joins at its own spawn, z was ${redJoined.state.position.z}`,
  );
  game.handleMessage(red, { type: 'join', team: 'blue', position: initial.workshops.blue.position });
  assert.equal(r.team, 'red', 'repeated joins cannot switch teams');
  const site = initial.workshops.blue.position;
  assert.ok(initial.voxelChanges.length > 0, 'terrain leveling is sent to late joiners');
  const old = game.world.getVoxel(site.x, GROUND_LEVEL, site.z);
  game.world.setVoxel(site.x, GROUND_LEVEL, site.z, 0);
  assert.equal(game.world.damageVoxel(site.x, GROUND_LEVEL, site.z, 20), false);
  // A protected cell is left untouched: same block type and durability.
  assert.deepEqual(game.world.getVoxel(site.x, GROUND_LEVEL, site.z), old);
  assert.equal(game.world.canBuild(site.x, GROUND_LEVEL + 1, site.z), false);

  // A placed block yields ordinary building stock, not depositable resources.
  mine(game, blue, 0, VOXEL_BUILT);
  assert.equal(game.depositableBlocks.get(blue), 0);
  assert.equal(game.inventories.get(blue), 21);
  mine(game, blue, 2, 1);
  assert.equal(game.depositableBlocks.get(blue), 1);
  assert.equal(game.inventories.get(blue), 21);

  // Malformed tools, spoofed tools, remote and fractional targets cannot mine.
  game.world.setVoxel(4, 18, 0, 1, 3);
  game.lastToolTime.delete(blue);
  game.handleMessage(blue, { type: 'useTool', tool: 'banana', target: { x: 4, y: 18, z: 0 } });
  game.handleMessage(blue, { type: 'useTool', tool: 'spade', target: { x: 4, y: 18, z: 0 } });
  game.handleMessage(blue, { type: 'useTool', tool: 'pickaxe', target: { x: 4.5, y: 18, z: 0 } });
  game.handleMessage(blue, { type: 'useTool', tool: 'pickaxe', target: { x: 100, y: 18, z: 0 } });
  assert.equal(game.world.getVoxel(4, 18, 0).durability, 3);
  assert.equal(game.depositableBlocks.get(blue), 1);
  b.position = { x: 4, y: 17, z: 3 };
  game.world.setVoxel(4, 18, 1, 1, 3);
  game.handleMessage(blue, { type: 'useTool', tool: 'pickaxe', target: { x: 4, y: 18, z: 0 } });
  assert.equal(game.world.getVoxel(4, 18, 0).durability, 3, 'cannot mine through a blocking voxel');
  mine(game, red, -2, 1);
  assert.equal(game.depositableBlocks.get(red), 1, 'red team also mines resources');

  // A remote, enemy, malformed, dead, or spectating depositor cannot transfer.
  game.handleMessage(blue, { type: 'depositWorkshop', team: 'blue' });
  b.position = { ...site };
  game.handleMessage(blue, { type: 'depositWorkshop', team: 'red' });
  game.handleMessage(blue, { type: 'depositWorkshop', team: 'purple' });
  b.isDead = true;
  game.handleMessage(blue, { type: 'depositWorkshop', team: 'blue' });
  b.isDead = false; b.isSpectating = true;
  game.handleMessage(blue, { type: 'depositWorkshop', team: 'blue' });
  b.isSpectating = false;
  assert.equal(game.workshopStock.blue, WORKSHOP_START_STOCK);
  assert.equal(game.depositableBlocks.get(blue), 1);

  // Only freshly mined natural blocks are bankable. The 21-block free
  // spawn/respawn stack (including the recovered build) stays behind, so a
  // respawn cannot refill team stock without mining.
  game.handleMessage(blue, { type: 'depositWorkshop', team: 'blue' });
  assert.equal(game.workshopStock.blue, WORKSHOP_START_STOCK + 1);
  assert.equal(game.workshopStock.red, WORKSHOP_START_STOCK);
  assert.equal(game.depositableBlocks.get(blue), 0);
  assert.equal(game.inventories.get(blue), 21, 'the free stack is not deposited');
  assert.equal(redFrames.filter(frame => frame.type === 'workshopsUpdated').at(-1).workshops.blue.stock, WORKSHOP_START_STOCK + 1);
  const late = [];
  game.addPlayer(connection(late));
  assert.equal(late[0].workshops.blue.stock, WORKSHOP_START_STOCK + 1);

  // Depositing again with a full free stack and no mined stock is a no-op:
  // die, respawn, deposit cannot fill the workshop without mining.
  game.handleMessage(blue, { type: 'depositWorkshop', team: 'blue' });
  assert.equal(game.workshopStock.blue, WORKSHOP_START_STOCK + 1);
  assert.equal(game.inventories.get(blue), 21);

  game.depositableBlocks.set(red, 4);
  r.position = { ...game.getWorkshops().red.position };
  game.workshopStock.red = WORKSHOP_CAPACITY - 1;
  game.handleMessage(red, { type: 'depositWorkshop', team: 'red' });
  assert.equal(game.workshopStock.red, WORKSHOP_CAPACITY);
  assert.equal(game.depositableBlocks.get(red), 3, 'only one mined block fitted');
  assert.equal(game.inventories.get(red), 20, 'the free stack is never deposited');

  // Building spends free blocks first; only then does it consume mined stock.
  game.inventories.set(blue, 0);
  game.depositableBlocks.set(blue, 1);
  b.position = { x: 10, y: 9, z: 10 };
  const build = { x: 10, y: game.world.getGroundHeight(10, 12), z: 12 };
  game.handleMessage(blue, { type: 'build', position: build });
  assert.equal(game.depositableBlocks.get(blue), 0);
  assert.equal(game.world.getVoxel(build.x, build.y, build.z).type, VOXEL_BUILT);

  game.depositableBlocks.set(blue, 7);
  b.isDead = true;
  game.handleMessage(blue, { type: 'requestRespawn' });
  assert.equal(game.depositableBlocks.get(blue), 0);
  assert.equal(game.inventories.get(blue), 20);
  b.position = { ...site };
  game.handleMessage(blue, { type: 'depositWorkshop', team: 'blue' });
  assert.equal(game.workshopStock.blue, WORKSHOP_START_STOCK + 1, 'a respawned free stack cannot be deposited');
  assert.equal(game.inventories.get(blue), 20);
  game.depositableBlocks.set(blue, 3);
  b.isDead = true;
  game.respawnTimers.set(blue, 0.01);
  game.update(0.05);
  assert.equal(game.depositableBlocks.get(blue), 0);
  game.depositableBlocks.set(blue, 2);
  game.startNextRound();
  assert.deepEqual(game.workshopStock, { red: WORKSHOP_START_STOCK, blue: WORKSHOP_START_STOCK });
  assert.equal(game.depositableBlocks.get(blue), 0);
  game.removePlayer(blue);
  assert.equal(game.depositableBlocks.has(blue), false);
});

test('respawn blocks are a server setting, defaulting to the spawn budget', () => {
  const saved = {
    START: process.env.SERVER_STARTING_BLOCKS,
    RESPAWN: process.env.SERVER_RESPAWN_BLOCKS,
    BOTS: process.env.SERVER_BOT_COUNT,
  };
  try {
    process.env.SERVER_STARTING_BLOCKS = '30';
    delete process.env.SERVER_RESPAWN_BLOCKS;
    process.env.SERVER_BOT_COUNT = '0';
    const game = new ServerGame();
    const frames = [];
    const id = game.addPlayer(connection(frames));
    game.handleMessage(id, { type: 'join', team: 'blue' });
    assert.equal(game.inventories.get(id), 30, 'joining uses SERVER_STARTING_BLOCKS');
    const player = game.players.get(id);

    player.isDead = true;
    game.handleMessage(id, { type: 'requestRespawn' });
    assert.equal(game.inventories.get(id), 30, 'an unset override respawns with the spawn budget');

    process.env.SERVER_RESPAWN_BLOCKS = '0';
    player.isDead = true;
    game.handleMessage(id, { type: 'requestRespawn' });
    assert.equal(game.inventories.get(id), 0, '0 respawns empty-handed');

    process.env.SERVER_RESPAWN_BLOCKS = '5';
    player.isDead = true;
    game.handleMessage(id, { type: 'requestRespawn' });
    assert.equal(game.inventories.get(id), 5, 'the host\'s respawn stack is what comes back');
  } finally {
    for (const [key, value] of [
      ['SERVER_STARTING_BLOCKS', saved.START],
      ['SERVER_RESPAWN_BLOCKS', saved.RESPAWN],
      ['SERVER_BOT_COUNT', saved.BOTS],
    ]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

// Server audit regression tests: protocol gating, hit validation, per-player
// cleanup and late-join voxel state. These drive ServerGame directly.
process.env.SERVER_BOT_COUNT = '0';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const sharedLayout = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
sharedLayout.applyWorldSize(sharedLayout.DEFAULT_WORLD_SIZE);
const {
  VOXEL_BUILT, VOXEL_MAX_DURABILITY, isWorkshopProtectedCell,
} = sharedLayout;

const conn = (frames = []) => ({
  send: (data) => frames.push(typeof data === 'string' ? JSON.parse(data) : data),
  isOpen: () => true,
  close: () => {},
});

function joined(team, name, frames) {
  const game = new ServerGame();
  const id = game.addPlayer(conn(frames), '127.0.0.1');
  game.handleMessage(id, { type: 'join', team, name });
  return { game, id, player: game.players.get(id) };
}

/** Two joined humans on flat ground: blue at z=10, red at z=16. */
function arena() {
  const game = new ServerGame();
  const blueFrames = [];
  const redFrames = [];
  const aId = game.addPlayer(conn(blueFrames), '127.0.0.1');
  const bId = game.addPlayer(conn(redFrames), '127.0.0.2');
  game.handleMessage(aId, { type: 'join', team: 'blue', name: 'A' });
  game.handleMessage(bId, { type: 'join', team: 'red', name: 'B' });
  const a = game.players.get(aId);
  const b = game.players.get(bId);
  const x = 100;
  let z = 10;
  while (isWorkshopProtectedCell(x, z) || isWorkshopProtectedCell(x, z + 6)) z += 10;
  const y = game.world.getGroundHeight(x, z);
  a.position = { x, y, z };
  b.position = { x, y, z: z + 6 };
  game.spawnProtectedUntil.delete(aId);
  game.spawnProtectedUntil.delete(bId);
  game.lastShootTime.set(aId, 0);
  blueFrames.length = 0;
  redFrames.length = 0;
  return { game, aId, bId, a, b, blueFrames, redFrames, x, y, z };
}

function aimFromTo(from, to) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dz = to.z - from.z;
  const len = Math.hypot(dx, dy, dz);
  return { x: dx / len, y: dy / len, z: dz / len };
}

test('an unjoined human cannot act before join, while a bot still can', () => {
  const game = new ServerGame();
  const frames = [];
  const id = game.addPlayer(conn(frames), '127.0.0.1');
  const player = game.players.get(id);
  const ammoBefore = player.currentAmmo;

  game.handleMessage(id, { type: 'playerInput', input: { moveX: 1, moveZ: 1, equipment: 'smg' } });
  game.handleMessage(id, {
    type: 'shoot',
    origin: { x: player.position.x, y: player.position.y + 1.45, z: player.position.z },
    direction: { x: 0, y: 0, z: -1 },
  });
  game.handleMessage(id, { type: 'toggleSpectator' });

  assert.equal(game.joinedPlayers.has(id), false, 'still unjoined');
  assert.equal(player.equipment, 'rifle', 'unjoined input must not switch equipment');
  assert.equal(player.currentAmmo, ammoBefore, 'unjoined shot must not spend ammo');
  assert.equal(player.isSpectating, false, 'unjoined spectator toggle must be ignored');

  const botId = game.addBot('blue', 'Bot Actor');
  const bot = game.players.get(botId);
  game.handleMessage(botId, { type: 'playerInput', input: { moveX: 0, moveZ: 0, equipment: 'smg' } });
  assert.ok(botId.startsWith('bot_'), 'the actor is a server bot');
  assert.equal(bot.equipment, 'smg', 'bots bypass the human join gate');
});

test('a dead non-spectator cannot toggle spectator to skip the respawn timer', () => {
  const { game, id, player } = joined('blue', 'Dead');
  player.isDead = true;
  player.isSpectating = false;

  game.handleMessage(id, { type: 'toggleSpectator' });

  assert.equal(player.isSpectating, false, 'dead body stays out of spectator mode');
  assert.equal(game.joinedPlayers.has(id), true, 'player is still seated');
});

test('ping ignores non-numeric payloads and echoes finite numbers', () => {
  const frames = [];
  const { game, id } = joined('blue', 'Pinger', frames);
  frames.length = 0;

  for (const t of ['123', {}, null, true, 1.5e999]) {
    game.handleMessage(id, { type: 'ping', t });
  }
  assert.equal(frames.some((f) => f.type === 'pong'), false, 'invalid ping payloads get no pong');

  game.handleMessage(id, { type: 'ping', t: 42.5 });
  const pong = frames.find((f) => f.type === 'pong');
  assert.ok(pong, 'finite ping gets a pong');
  assert.equal(pong.t, 42.5);
});

test('removePlayer and removeBot clear per-player side maps', () => {
  const game = new ServerGame();
  const id = game.addPlayer(conn(), '127.0.0.1');
  game.handleMessage(id, { type: 'join', team: 'blue', name: 'Leaver' });
  const maps = [
    'playerStats', 'positionHistory', 'reportedLatency', 'latencyByPlayer',
    'lastShootTime', 'lastToolTime', 'spawnProtectedUntil', 'carrierEscapeUntil',
    'lastDamagedAt', 'lastHpBroadcast', 'respawnTimers', 'joinedAt',
    'depositableBlocks', 'craftedBlueprints', 'inventories',
    'botJeepTasks', 'botJeepCooldown', 'botLogisticsTasks', 'botRideTasks',
    'botTankTasks', 'botTankGunners', 'botTankCooldown', 'dismantles',
    'emplacementPreviewAt', 'buildRefusalAt',
  ];
  for (const name of maps) {
    const map = game[name];
    map.set(id, name === 'joinedAt' ? Date.now() : name === 'playerStats' ? { kills: 0, deaths: 0, captures: 0 } : {});
  }
  game.removePlayer(id);
  for (const name of maps) {
    assert.equal(game[name].has(id), false, `removePlayer must clear ${name}`);
  }

  const botId = game.addBot('blue', 'Retired');
  for (const name of maps) {
    const map = game[name];
    map.set(botId, name === 'joinedAt' ? Date.now() : name === 'playerStats' ? { kills: 0, deaths: 0, captures: 0 } : {});
  }
  game.removeBot(botId);
  for (const name of maps) {
    assert.equal(game[name].has(botId), false, `removeBot must clear ${name}`);
  }
});

test('a client target claim off the aim ray misses and does not hurt the target', () => {
  const { game, aId, bId, b, blueFrames, x, y, z } = arena();
  const hpBefore = b.hp;
  const eye = { x, y: y + 1.6, z };
  // Aim 45 degrees to the side while naming B as the target.
  game.handleShoot(aId, eye, { x: Math.SQRT1_2, y: 0, z: Math.SQRT1_2 }, bId, false, 0);

  assert.equal(b.hp, hpBefore, 'off-axis target claim must not deal damage');
  assert.equal(blueFrames.some((f) => f.type === 'hitConfirmed'), false, 'no hit confirmation');
  assert.equal(game.players.get(aId).currentAmmo < 30, true, 'the shot itself was still valid ammo use');
});

test('a valid torso hit works and the client headshot flag is ignored', () => {
  const { game, aId, bId, b, blueFrames, x, y, z } = arena();
  const hpBefore = b.hp;
  const eye = { x, y: y + 1.6, z };
  const torso = { x, y: y + 1.0, z: z + 6 };
  const aim = aimFromTo(eye, torso);
  game.handleShoot(aId, eye, aim, bId, true, 0);

  assert.ok(b.hp < hpBefore, 'valid torso hit lands');
  const hit = blueFrames.find((f) => f.type === 'hitConfirmed');
  assert.ok(hit, 'shooter is told the hit landed');
  assert.equal(hit.isHeadshot, false, 'torso hit is never a headshot just because the client said so');
});

test('a spoofed origin cannot shoot through a wall ahead of the server eye', () => {
  const { game, aId, bId, b, blueFrames, x, y, z } = arena();
  const wallZ = z + 3;
  const wallY = Math.round(y + 1.6);
  assert.equal(isWorkshopProtectedCell(x, wallZ), false, 'test wall is outside protected pads');
  for (let dy = -1; dy <= 1; dy++) {
    game.world.setVoxel(x, wallY + dy, wallZ, VOXEL_BUILT, 1);
  }
  assert.equal(game.world.isSolid(x, wallY, wallZ), true, 'test wall exists');

  const hpBefore = b.hp;
  // Client origin 3 m ahead of the body (inside the sanity radius), on the far
  // side of the wall would have bypassed cover before the server used its eye.
  game.handleShoot(
    aId,
    { x, y: y + 1.6, z: wallZ + 0.5 },
    { x: 0, y: 0, z: 1 },
    bId,
    false,
    0,
  );

  assert.equal(b.hp, hpBefore, 'wall blocks the shot even with a spoofed origin');
  assert.equal(blueFrames.some((f) => f.type === 'hitConfirmed'), false, 'no hit through the wall');
});

test('partial voxel damage is recorded for late joiners', () => {
  const game = new ServerGame();
  const world = game.world;
  let cell = null;
  for (let x = 20; x < 120 && !cell; x += 7) {
    for (let z = 20; z < 120 && !cell; z += 7) {
      if (isWorkshopProtectedCell(x, z)) continue;
      const top = world.getGroundHeight(x, z) - 1;
      if (top > -35 && world.isSolid(x, top, z)) cell = { x, y: top, z };
    }
  }
  assert.ok(cell, 'found an unprotected surface voxel');
  const before = world.getVoxel(cell.x, cell.y, cell.z);
  const damage = VOXEL_MAX_DURABILITY * 0.25;
  const destroyed = world.damageVoxel(cell.x, cell.y, cell.z, damage);

  assert.equal(destroyed, false, 'quarter damage leaves the block standing');
  const modified = world.getModifiedVoxels().find(
    (v) => v.x === cell.x && v.y === cell.y && v.z === cell.z,
  );
  assert.ok(modified, 'chipped block is present in modified voxels');
  assert.ok(modified.durability < VOXEL_MAX_DURABILITY, 'chipped block keeps reduced durability');
  assert.equal(modified.type, before.type);
});

test('right-click context menu does not place a second block', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.ok(!app.includes('handleBuildClick()'), 'the contextmenu handler must not call the build path');
});

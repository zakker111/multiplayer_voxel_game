// Online frag grenades: the server owns the stack, cooldown, flight, blast and
// voxel crater; clients draw the events and follow `grenadeState` for the HUD.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
const require = createRequire(import.meta.url);
process.env.SERVER_BOT_COUNT = '0';
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const sharedLayout = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
sharedLayout.applyWorldSize(sharedLayout.DEFAULT_WORLD_SIZE);
const {
  GRENADE_PER_LIFE, GRENADE_THROW_COOLDOWN_SECONDS, GRENADE_BOT_COOLDOWN_SECONDS,
  GRENADE_BLAST_RADIUS, MAX_LIVE_GRENADES, VOXEL_DIRT, VOXEL_MAX_DURABILITY, WORLD_SIZE,
} = sharedLayout;
const { Game } = require('../dist/tests/gameRound.cjs');

const join = (game, team) => {
  const frames = [];
  const conn = { isOpen: () => true, send: (data) => frames.push(JSON.parse(data)) };
  const id = game.addPlayer(conn);
  game.handleMessage(id, { type: 'join', team, name: `Probe_${team}_${Math.random().toString(36).slice(2, 7)}`, mapSize: WORLD_SIZE });
  frames.length = 0;
  return { id, player: game.players.get(id), frames };
};

const stepGrenades = (game, seconds, step = 0.05) => {
  for (let t = 0; t < seconds; t += step) {
    game.world.serverTime += step;
    game.updateGrenades(step);
  }
};

const buildPlatform = (game, x0, x1, z0, z1, y = 27) => {
  for (let x = x0; x <= x1; x++) {
    for (let z = z0; z <= z1; z++) {
      game.world.setVoxel(x, y, z, VOXEL_DIRT, VOXEL_MAX_DURABILITY);
    }
  }
  return y + 1;
};

test('online frags are server-owned: three per life, cooldown, HUD state', () => {
  const game = new ServerGame();
  const { id, player, frames } = join(game, 'blue');
  player.position = { x: 0, y: game.world.getGroundHeight(0, 0), z: 0 };
  player.rotation.yaw = 0;
  player.rotation.pitch = 0;
  assert.equal(player.grenades, GRENADE_PER_LIFE);
  assert.equal(player.getState().grenades, GRENADE_PER_LIFE);

  game.handleMessage(id, { type: 'throwGrenade' });
  assert.equal(player.grenades, GRENADE_PER_LIFE - 1);
  assert.equal(player.grenadeCooldown, GRENADE_THROW_COOLDOWN_SECONDS);
  const fired = frames.filter((f) => f.type === 'grenadeFired');
  assert.equal(fired.length, 1);
  assert.equal(fired[0].ownerId, id);
  assert.equal(fired[0].team, 'blue');
  const state = frames.find((f) => f.type === 'grenadeState');
  assert.equal(state.grenades, GRENADE_PER_LIFE - 1);
  assert.equal(state.cooldown, GRENADE_THROW_COOLDOWN_SECONDS);

  // Cooldown refuses a second throw until the server clock catches up.
  game.handleMessage(id, { type: 'throwGrenade' });
  assert.equal(player.grenades, GRENADE_PER_LIFE - 1);
  assert.equal(frames.filter((f) => f.type === 'grenadeFired').length, 1);
  stepGrenades(game, GRENADE_THROW_COOLDOWN_SECONDS + 0.05);
  assert.equal(player.grenadeCooldown, 0);

  game.handleMessage(id, { type: 'throwGrenade' });
  assert.equal(player.grenades, GRENADE_PER_LIFE - 2);
  player.grenadeCooldown = 0;
  game.handleMessage(id, { type: 'throwGrenade' });
  assert.equal(player.grenades, 0);
  player.grenadeCooldown = 0;
  const before = frames.filter((f) => f.type === 'grenadeFired').length;
  game.handleMessage(id, { type: 'throwGrenade' });
  assert.equal(player.grenades, 0);
  assert.equal(frames.filter((f) => f.type === 'grenadeFired').length, before);

  // A full sky refuses the throw but still refreshes the HUD state.
  game.grenades.length = MAX_LIVE_GRENADES;
  player.grenades = 2;
  player.grenadeCooldown = 0;
  frames.length = 0;
  game.handleMessage(id, { type: 'throwGrenade' });
  assert.equal(player.grenades, 2);
  assert.equal(frames.filter((f) => f.type === 'grenadeFired').length, 0);
  assert.equal(frames.find((f) => f.type === 'grenadeState')?.grenades, 2);
  game.grenades.length = 0;

  // A respawn restocks the pouch and tells the HUD.
  game.debugForceDeath(id);
  game.update(5);
  assert.equal(player.grenades, GRENADE_PER_LIFE);
  assert.equal(player.grenadeCooldown, 0);
  const states = frames.filter((f) => f.type === 'grenadeState');
  assert.equal(states[states.length - 1].grenades, GRENADE_PER_LIFE);
});

test('a server frag hurts enemies, spares teammates, chips voxels and credits grenade kills', () => {
  const game = new ServerGame();
  const attacker = join(game, 'blue');
  const mate = join(game, 'blue');
  const near = join(game, 'red');
  const far = join(game, 'red');
  const top = buildPlatform(game, 8, 16, 8, 12);
  attacker.player.position = { x: 9, y: top, z: 10 };
  mate.player.position = { x: 10, y: top, z: 10 };
  near.player.position = { x: 10.5, y: top, z: 10 };
  near.player.hp = 50; // a ground burst leaves a full-health body at a sliver
  far.player.position = { x: 14.5, y: top, z: 10 };
  // Let spawn protection lapse so the blast lands on live bodies.
  game.world.serverTime += 10;
  attacker.frames.length = 0;

  game.spawnServerGrenade('blue', attacker.id, { x: 10, y: top + 0.2, z: 10 }, { x: 0, y: 0, z: 0 });
  assert.equal(game.grenades.length, 1);
  stepGrenades(game, 1.2);

  assert.equal(game.grenades.length, 0);
  assert.equal(near.player.isDead, true);
  assert.equal(near.player.hp, 0);
  assert.ok(far.player.hp > 0 && far.player.hp < 100, `far hp ${far.player.hp}`);
  assert.equal(mate.player.hp, 100);
  assert.equal(attacker.player.hp, 100);

  const exploded = attacker.frames.find((f) => f.type === 'grenadeExploded');
  assert.ok(exploded);
  assert.equal(exploded.radius, GRENADE_BLAST_RADIUS);
  const died = attacker.frames.find((f) => f.type === 'playerDied' && f.playerId === near.id);
  assert.ok(died);
  assert.equal(died.killerId, attacker.id);
  assert.equal(died.weapon, 'grenade');
  const chip = attacker.frames.find((f) => f.type === 'voxelChanged');
  assert.ok(chip, 'blast must chip or break terrain');
  assert.ok(chip.change.durability < VOXEL_MAX_DURABILITY);
  assert.ok(attacker.frames.some((f) => f.type === 'hitConfirmed'));
});

test('online bots throw frags at clustered enemies under the same rules', () => {
  const game = new ServerGame();
  const observer = join(game, 'blue');
  const botId = game.addBot('blue', 'Bot Grenadier');
  const bot = game.players.get(botId);
  assert.equal(bot.isBotFlag, true);
  bot.skill = 1;
  const enemyA = join(game, 'red');
  const enemyB = join(game, 'red');
  const top = buildPlatform(game, 8, 36, 8, 12);
  bot.position = { x: 10, y: top, z: 10 };
  enemyA.player.position = { x: 20, y: top, z: 10 };
  enemyB.player.position = { x: 21, y: top, z: 10 };
  observer.frames.length = 0;

  const ctx = game.getBotContext();
  game.maybeBotThrowGrenade(bot, ctx);
  assert.equal(bot.grenades, GRENADE_PER_LIFE - 1);
  assert.equal(bot.grenadeCooldown, GRENADE_BOT_COOLDOWN_SECONDS);
  assert.equal(game.grenades.length, 1);
  assert.equal(game.grenades[0].ownerId, botId);
  assert.ok(observer.frames.some((f) => f.type === 'grenadeFired' && f.ownerId === botId));

  // Cooldown blocks an immediate second throw.
  game.maybeBotThrowGrenade(bot, ctx);
  assert.equal(game.grenades.length, 1);
});

test('online G asks the server and the client draws server frags without running the fuse', () => {
  const game = Object.create(Game.prototype);
  game.gameMode = 'online';
  game.devMode = false;
  game.player = { isDead: false, position: { x: 0, y: 0, z: 0 }, rotation: { yaw: 0, pitch: 0 } };
  game.playerGrenades = 3;
  game.grenadeCooldown = 0;
  game.onlineGrenades = [];
  game.isSpectating = false;
  game.mountedEmplacementId = null;
  game.drivingJeepId = null;
  game.ridingJeepId = null;
  game.benchMenuOpen = false;
  game.messages = [];
  game.showMessage = (text) => game.messages.push(text);
  let sent = 0;
  game.networkClient = { sendThrowGrenade: () => { sent++; } };

  game.throwOnlineGrenade();
  assert.equal(sent, 1);
  game.playerGrenades = 0;
  game.throwOnlineGrenade();
  assert.equal(sent, 1);
  assert.match(game.messages[game.messages.length - 1], /No grenades/);
  game.playerGrenades = 2;
  game.grenadeCooldown = 1;
  game.throwOnlineGrenade();
  assert.equal(sent, 1);

  // Client-side visual: spawn, step, and clear without a local explosion.
  game.scene = { add() {}, remove() {} };
  game.soundsAt = () => ({ distance: 0, pan: 0 });
  game.sounds = { grenadeThrow() {}, grenadeBounce() {}, grenadeBlast() {} };
  game.shellObstacles = () => [];
  game.world = { getGroundHeight: () => 0 };
  game.localPlayerId = 'p1';
  game.messages.length = 0;
  game.spawnOnlineGrenade({
    id: 'g1', team: 'blue', ownerId: 'p1',
    position: { x: 0, y: 5, z: 0 }, velocity: { x: 1, y: 0, z: 0 },
  });
  assert.equal(game.onlineGrenades.length, 1);
  assert.equal(game.onlineGrenades[0].mesh.isMesh, true);
  assert.match(game.messages[game.messages.length - 1], /Grenade out · 2 left/);
  const startX = game.onlineGrenades[0].position.x;
  game.updateOnlineGrenades(0.1);
  assert.ok(game.onlineGrenades[0].position.x > startX);
  assert.ok(game.onlineGrenades[0].position.y < 5);
  game.clearOnlineGrenades();
  assert.equal(game.onlineGrenades.length, 0);
});

test('online G key and network handlers drive the client HUD and visuals', () => {
  const game = Object.create(Game.prototype);
  game.gameMode = 'online';
  game.devMode = false;
  game.betaDev = false;
  game.helpOpen = false;
  game.benchMenuOpen = false;
  game.isSpectating = false;
  game.player = { isDead: false, position: new THREE.Vector3(100, 0, 100) };
  game.playerTeam = 'blue';
  game.workshops = { blue: { position: { x: 0, y: 0, z: 0 } } };
  game.nearbySupplyCrate = () => null;
  let thrown = 0;
  game.throwOnlineGrenade = () => { thrown++; };
  const sent = [];
  game.networkClient = { send: (msg) => sent.push(msg) };

  game.onKeyDown({ code: 'KeyG', repeat: false, preventDefault() {} });
  assert.equal(thrown, 1, 'G in the field asks for a server frag');
  // At the workshop G keeps its build action.
  game.player.position = new THREE.Vector3(0, 0, 0);
  game.onKeyDown({ code: 'KeyG', repeat: false, preventDefault() {} });
  assert.equal(thrown, 1);
  assert.deepEqual(sent, [{ type: 'buildJeep' }]);

  // Network handlers: register through the real wiring method.
  const handlers = {};
  game.networkClient = { onMessage: (name, cb) => { handlers[name] = cb; } };
  game.registerGrenadeHandlers();
  assert.deepEqual(Object.keys(handlers).sort(), [
    'grenadeBounced', 'grenadeExploded', 'grenadeFired', 'grenadeState',
  ]);
  game.playerGrenades = 3;
  game.grenadeCooldown = 0;
  game.onlineGrenades = [];
  game.scene = { add() {}, remove() {} };
  game.soundsAt = () => ({ distance: 0, pan: 0 });
  const sounds = { throw: 0, bounce: 0, blast: 0 };
  game.sounds = {
    grenadeThrow: () => sounds.throw++,
    grenadeBounce: () => sounds.bounce++,
    grenadeBlast: () => sounds.blast++,
  };
  game.shellObstacles = () => [];
  game.world = { getGroundHeight: () => 0 };
  game.localPlayerId = 'p1';
  game.messages = [];
  game.showMessage = (text) => game.messages.push(text);
  let blast = null;
  game.spawnBlast = (position, radius) => { blast = { position, radius }; };

  handlers.grenadeState({ grenades: 2, cooldown: 0.7 });
  assert.equal(game.playerGrenades, 2);
  assert.equal(game.grenadeCooldown, 0.7);
  handlers.grenadeFired({
    id: 'g1', team: 'blue', ownerId: 'p1',
    position: { x: 0, y: 5, z: 0 }, velocity: { x: 1, y: 0, z: 0 },
  });
  assert.equal(game.onlineGrenades.length, 1);
  assert.equal(sounds.throw, 1);
  assert.match(game.messages[game.messages.length - 1], /Grenade out · 2 left/);
  handlers.grenadeBounced({ id: 'g1', position: { x: 0, y: 0, z: 0 }, speed: 3 });
  assert.equal(sounds.bounce, 1);
  handlers.grenadeExploded({ id: 'g1', position: { x: 0, y: 0, z: 0 }, radius: GRENADE_BLAST_RADIUS });
  assert.equal(game.onlineGrenades.length, 0);
  assert.equal(sounds.blast, 1);
  assert.equal(blast.radius, GRENADE_BLAST_RADIUS);
});

test('intermission refuses damage and clears in-flight ordnance', () => {
  const game = new ServerGame();
  const blue = join(game, 'blue');
  const red = join(game, 'red');
  blue.player.position = { x: 0, y: game.world.getGroundHeight(0, 0), z: 0 };
  red.player.position = { x: 0, y: blue.player.position.y, z: 6 };
  game.grenades.push({ id: 'g1' });
  game.shells.set('s1', { id: 's1' });

  game.endRound();
  assert.equal(game.roundPhase, 'intermission');
  assert.equal(game.grenades.length, 0, 'frags are cleared at the whistle');
  assert.equal(game.shells.size, 0, 'shells are cleared at the whistle');

  const hp = red.player.hp;
  game.applyDamage(red.id, 50, blue.id);
  assert.equal(red.player.hp, hp, 'no damage during intermission');
  const ammo = blue.player.currentAmmo;
  game.handleShoot(blue.id, { x: 0, y: blue.player.position.y + 1.6, z: 0 }, { x: 0, y: 0, z: 1 }, red.id, false, 0);
  assert.equal(blue.player.currentAmmo, ammo, 'no shot during intermission');
});

test('roundEnded clears in-flight client ordnance visuals', () => {
  const src = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
  const start = src.indexOf("onMessage('roundEnded'");
  assert.ok(start > -1, 'roundEnded handler exists');
  const body = src.slice(start, start + 900);
  assert.match(body, /clearOnlineGrenades\(\)/, 'frag visuals are removed');
  assert.match(body, /clearServerShells\(\)/, 'shell visuals are removed');
});

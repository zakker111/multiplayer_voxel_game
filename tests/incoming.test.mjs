// Incoming ordnance: a bot that can see a round coming should not keep walking
// into the ring. The prediction, the sideways break and the spoiled aim are
// checked here, on both hosts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
const require = createRequire(import.meta.url);
process.env.SERVER_BOT_COUNT = '0';
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const { Game } = require('../dist/tests/gameRound.cjs');
const {
  INBOUND_DODGE_SECONDS, INBOUND_FRAG_MARGIN, INBOUND_SHELL_MARGIN, INBOUND_SUPPRESS_SECONDS,
  fragThreat, incomingDodge, predictedImpact, shellThreat,
} = require('../dist/tests/incoming.cjs');
const sharedLayout = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
sharedLayout.applyWorldSize(sharedLayout.DEFAULT_WORLD_SIZE);
const {
  GRENADE_BLAST_RADIUS, GRENADE_GRAVITY, GRENADE_LANDING_FUSE_SECONDS,
  CANNON_BLAST_RADIUS, EMPLACEMENT_SHELL_GRAVITY,
} = sharedLayout;

const SOURCE = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
const SERVER_BOT = readFileSync(new URL('../src/server/serverBot.ts', import.meta.url), 'utf8');
const SERVER_GAME = readFileSync(new URL('../src/server/serverGame.ts', import.meta.url), 'utf8');

const flat = (x, z) => Math.max(0, Math.round(x / 7) * 0 + 8.5);

test('a falling round is placed where it will hit, not where it is', () => {
  const impact = predictedImpact({ x: 0, y: 28.5, z: 0 }, { x: 4, y: 0, z: -2 }, 25, flat);
  const expectedSeconds = Math.sqrt((2 * 20) / 25);
  assert.ok(Math.abs(impact.seconds - expectedSeconds) < 0.05, `fell for ${impact.seconds}s`);
  assert.equal(impact.y, 8.5, 'it lands on the ground, not in the air');
  assert.ok(Math.abs(impact.x - 4 * impact.seconds) < 0.2, 'it carries its sideways speed');
  assert.ok(impact.z < 0, 'and keeps its heading');
});

test('a shell rings the ground it will hit, with a body-width margin', () => {
  const threat = shellThreat({ x: 10, y: 30, z: -10 }, { x: 0, y: 0, z: 0 },
    EMPLACEMENT_SHELL_GRAVITY, flat, CANNON_BLAST_RADIUS);
  assert.equal(threat.radius, CANNON_BLAST_RADIUS + INBOUND_SHELL_MARGIN);
  assert.ok(Math.abs(threat.x - 10) < 0.001 && Math.abs(threat.z + 10) < 0.001, 'straight down stays put');
  // A round still climbing out of the tube is not "about to land".
  assert.equal(shellThreat({ x: 0, y: 10, z: 0 }, { x: 0, y: 300, z: 0 },
    EMPLACEMENT_SHELL_GRAVITY, flat, CANNON_BLAST_RADIUS), null);
});

test('a frag on the ground covers its roll-out, and one in the air its landing', () => {
  const rolling = fragThreat({ x: 2, y: 8.5, z: 2 }, { x: 8, y: 0, z: 0 }, 10, 10.1,
    GRENADE_LANDING_FUSE_SECONDS, flat, GRENADE_BLAST_RADIUS, GRENADE_GRAVITY);
  const roll = 8 * (GRENADE_LANDING_FUSE_SECONDS - 0.1) * 0.6;
  assert.ok(Math.abs(rolling.radius - (GRENADE_BLAST_RADIUS + INBOUND_FRAG_MARGIN + roll)) < 0.001,
    'the disc reaches where the bounce can still carry it');
  const later = fragThreat({ x: 2, y: 8.5, z: 2 }, { x: 8, y: 0, z: 0 }, 10, 10.25,
    GRENADE_LANDING_FUSE_SECONDS, flat, GRENADE_BLAST_RADIUS, GRENADE_GRAVITY);
  assert.ok(later.radius < rolling.radius, 'a fuse further burnt leaves less roll-out to clear');

  const airborne = fragThreat({ x: 0, y: 20, z: 0 }, { x: 6, y: 0, z: 0 }, null, 10,
    GRENADE_LANDING_FUSE_SECONDS, flat, GRENADE_BLAST_RADIUS, GRENADE_GRAVITY);
  assert.ok(airborne.x > 0, 'an airborne frag is read at its landing point');
  assert.ok(airborne.radius >= GRENADE_BLAST_RADIUS + INBOUND_FRAG_MARGIN);
});

test('the way out is away from the ring, and a body dead centre picks a side', () => {
  const ring = { x: 0, z: 0, radius: 9 };
  assert.deepEqual(incomingDodge({ x: 3, z: 0 }, ring), { x: 1, z: 0 });
  assert.deepEqual(incomingDodge({ x: 0, z: -2 }, ring), { x: 0, z: -1 });
  assert.deepEqual(incomingDodge({ x: 0, z: 0 }, ring), { x: 1, z: 0 }, 'no zero-length heading');
});

function offlineGame(threats) {
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    localTime: 40,
    incomingThreats: threats,
    checkBotVoxelCollision: () => false,
    updateBotNameTag: () => {},
  });
  return game;
}

function offlineBot(x = 0, z = 0) {
  return {
    name: 'bot7', team: 'blue', isDead: false, nestId: null,
    position: new THREE.Vector3(x, 8.5, z),
    suppressionTimer: 0, dodgeUntil: 0, dodgeX: 0, dodgeZ: 0,
  };
}

test('an offline bot inside a landing ring breaks sideways and loses its aim', () => {
  const ring = { x: 0, z: 0, radius: 9, team: 'red' };
  const game = offlineGame([ring]);
  const bot = offlineBot(4, 0);

  game.updateBotIncoming(bot, 0.05);

  assert.equal(bot.suppressionTimer, INBOUND_SUPPRESS_SECONDS, 'the near miss spoils the aim');
  assert.equal(bot.dodgeUntil, 40 + INBOUND_DODGE_SECONDS, 'the break lasts a moment');
  assert.deepEqual([bot.dodgeX, bot.dodgeZ], [1, 0], 'it heads away from the ring');
});

test('a slow round does not re-arm the offline break every frame', () => {
  const game = offlineGame([{ x: 0, z: 0, radius: 9, team: 'red' }]);
  const bot = offlineBot(4, 0);
  game.updateBotIncoming(bot, 0.05);
  const deadline = bot.dodgeUntil;

  game.localTime = 40.3;
  game.updateBotIncoming(bot, 0.05);
  assert.equal(bot.dodgeUntil, deadline, 'the break is not extended mid-break');
  assert.deepEqual([bot.dodgeX, bot.dodgeZ], [1, 0], 'nor re-aimed');
  assert.ok(bot.suppressionTimer > 0, 'the aim is still spoiled');

  game.localTime = deadline + 0.01;
  game.updateBotIncoming(bot, 0.05);
  assert.ok(bot.dodgeUntil > deadline, 'a fresh break starts once the last one ends');
});

test('a friendly shell is ignored, and a wall makes the break go sideways', () => {
  const friendly = offlineGame([{ x: 0, z: 0, radius: 9, team: 'blue' }]);
  const bot = offlineBot(4, 0);
  friendly.updateBotIncoming(bot, 0.05);
  assert.equal(bot.suppressionTimer, 0, 'its own guns are not a threat');
  assert.equal(bot.dodgeUntil, 0);

  // Every way away from the ring is a wall: the bot still keeps its head down.
  const walled = offlineGame([{ x: 0, z: 0, radius: 9, team: 'red' }]);
  walled.checkBotVoxelCollision = () => true;
  const pinned = offlineBot(4, 0);
  walled.updateBotIncoming(pinned, 0.05);
  assert.equal(pinned.suppressionTimer, INBOUND_SUPPRESS_SECONDS);
  assert.equal(pinned.dodgeUntil, 0, 'no free side to break toward');
});

test('a gunner cannot leave the seat but still loses the aim', () => {
  const game = offlineGame([{ x: 0, z: 0, radius: 9, team: 'red' }]);
  const gunner = offlineBot(2, 0);
  gunner.nestId = 'gun1';
  game.updateBotIncoming(gunner, 0.05);
  assert.equal(gunner.suppressionTimer, INBOUND_SUPPRESS_SECONDS);
  assert.equal(gunner.dodgeUntil, 0, 'the seat pins the body');
});

test('the suppression counts down, and the offline AI reads it', () => {
  const game = offlineGame([]);
  const bot = offlineBot();
  bot.suppressionTimer = INBOUND_SUPPRESS_SECONDS;
  game.updateBotIncoming(bot, 0.5);
  assert.ok(Math.abs(bot.suppressionTimer - (INBOUND_SUPPRESS_SECONDS - 0.5)) < 1e-6);

  assert.match(SOURCE, /if \(!bot\.isDead\) this\.updateBotIncoming\(bot, dt\);/, 'read before any job owns the frame');
  assert.match(SOURCE, /private refreshIncomingThreats\(\): void \{[\s\S]*?shellThreat\([\s\S]*?fragThreat\(/,
    'one prediction pass per frame for shells and frags');
  assert.match(SOURCE, /if \(this\.localTime < bot\.dodgeUntil\) \{\n\s*moveDir\.set\(bot\.dodgeX, 0, bot\.dodgeZ\);/,
    'the break overrides the planned heading');
  assert.match(SOURCE, /!bot\.isDigging && !bot\.isBuilding\n\s*&& bot\.suppressionTimer <= 0\) \{/,
    'a suppressed bot holds its fire');
  assert.match(SOURCE, /&& bot\.suppressionTimer <= 0\) \{/, 'and a gunner waits out the near miss');
});

function serverGame() {
  const game = new ServerGame();
  game.roundPhase = 'live';
  game.workshopIncomeRate = 0;
  const bot = game.players.get(game.addBot('blue', 'Runner'));
  bot.transition('ADVANCE', game.world.serverTime, 30);
  return { game, bot };
}

test('a server bot under a shell breaks sideways and holds its fire', () => {
  const { game, bot } = serverGame();
  const startX = bot.position.x;
  const startZ = bot.position.z;
  // A red round straight overhead: it lands on the bot in about a second.
  game.shells.set('probe', {
    id: 'probe', kind: 'cannon', team: 'red', ownerId: 'bot_red',
    position: { x: startX, y: bot.position.y + 16, z: startZ },
    velocity: { x: 0, y: 0, z: 0 },
    firedAt: game.world.serverTime,
  });

  game.update(0.05);

  assert.ok(bot.suppressedUntil > game.world.serverTime, 'the near miss is on the clock');
  assert.ok(bot.dodgeUntil > game.world.serverTime, 'and the body is breaking out');
  assert.ok(Math.abs(bot.position.x - startX) + Math.abs(bot.position.z - startZ) > 0.01,
    'it moved sideways instead of standing in the ring');
  assert.match(SERVER_BOT, /if \(this\.holdsFire\(t\)\) return;/, 'a suppressed server bot does not shoot');
  assert.match(SERVER_GAME, /player instanceof ServerBot && player\.holdsFire\(now\)/, 'and the seat itself refuses the round');
  assert.match(SERVER_BOT, /if \(this\.breakOutOfRing\(dtOf\(ctx\), ctx\)\) \{/,
    'and the break runs ahead of every movement state, not only travel');
  assert.match(SERVER_BOT, /private breakOutOfRing\(dt: number, ctx: BotContext\): boolean \{[\s\S]*?this\.stepBlocked\(ctx, \[dx, dz\], 1\.4\)/,
    'the break probes its step instead of pushing through walls');
  assert.match(SERVER_GAME, /this\.warnBotsIncoming\(shell\);/);
  assert.match(SERVER_GAME, /player\.noteIncomingShell\(threat\.x, threat\.z, this\.world\.serverTime\)/);
});

test('a server bot duelling in ENGAGE still breaks out of the ring', () => {
  const { game, bot } = serverGame();
  bot.transition('ENGAGE', game.world.serverTime, 30);
  const startX = bot.position.x;
  const startZ = bot.position.z;
  game.shells.set('engage-probe', {
    id: 'engage-probe', kind: 'cannon', team: 'red', ownerId: 'bot_red',
    position: { x: startX, y: bot.position.y + 16, z: startZ },
    velocity: { x: 0, y: 0, z: 0 },
    firedAt: game.world.serverTime,
  });

  for (let i = 0; i < 10; i++) game.update(0.05);

  assert.equal(bot.botState, 'ENGAGE', 'the body is in a duel, not travelling');
  assert.ok(bot.dodgeUntil > game.world.serverTime, 'the break is armed');
  assert.ok(Math.hypot(bot.position.x - startX, bot.position.z - startZ) > 0.5,
    'and a duelling body still steps out of the landing ring');
});

test('the break is probed: a wall stops it instead of the body passing through', () => {
  const { game, bot } = serverGame();
  bot.dodgeX = 1;
  bot.dodgeZ = 0;
  bot.dodgeUntil = game.world.serverTime + 5;
  const ctx = {
    world: game.world,
    serverTime: game.world.serverTime,
    targets: [],
    friendlyDroppedFlagPos: null,
    canSee: () => true,
    fireWeapon: () => {},
    buildBlock: () => {},
  };

  const wallX = Math.round(bot.position.x) + 2;
  const wallZ = Math.round(bot.position.z);
  const floor = game.world.getGroundHeightBelow(wallX, bot.position.y, wallZ);
  for (let dz = -6; dz <= 6; dz++) {
    for (let dy = 1; dy <= 3; dy++) game.world.setVoxel(wallX, Math.round(floor) + dy, wallZ + dz, 4, 3);
  }

  for (let i = 0; i < 10; i++) bot.breakOutOfRing(1 / 20, ctx);

  assert.ok(bot.position.x < wallX - 0.5,
    `the body stays on its side of the wall (x=${bot.position.x.toFixed(2)}, wall ${wallX})`);
});

test('a slow shell does not re-arm the server break every tick', () => {
  const { bot } = serverGame();
  bot.noteIncomingShell(0, 0, 10);
  const deadline = bot.dodgeUntil;
  const heading = [bot.dodgeX, bot.dodgeZ];

  // The ring centre walks toward the body, as a drifting slow round's would.
  bot.noteIncomingShell(-0.5, 0, 10.2);
  assert.equal(bot.dodgeUntil, deadline, 'the break is not extended mid-break');
  assert.deepEqual([bot.dodgeX, bot.dodgeZ], heading, 'nor re-aimed every tick');
  assert.ok(Math.abs(bot.suppressedUntil - (10.2 + INBOUND_SUPPRESS_SECONDS)) < 1e-6,
    'the aim is still spoiled for the whole flight');

  bot.noteIncomingShell(-0.5, 0, deadline + 0.01);
  assert.ok(bot.dodgeUntil > deadline, 'and a fresh break starts once the last one ends');
});

test('a team-mate shell and a round that is not landing are both ignored', () => {
  const friendly = serverGame();
  friendly.game.shells.set('own', {
    id: 'own', kind: 'cannon', team: 'blue', ownerId: 'bot_blue',
    position: { x: friendly.bot.position.x, y: friendly.bot.position.y + 16, z: friendly.bot.position.z },
    velocity: { x: 0, y: 0, z: 0 },
    firedAt: friendly.game.world.serverTime,
  });
  friendly.game.update(0.05);
  assert.ok(friendly.bot.suppressedUntil <= friendly.game.world.serverTime, 'own guns are not a threat');

  const climbing = serverGame();
  climbing.game.shells.set('up', {
    id: 'up', kind: 'mortar', team: 'red', ownerId: 'bot_red',
    position: { x: climbing.bot.position.x, y: climbing.bot.position.y + 2, z: climbing.bot.position.z },
    velocity: { x: 0, y: 300, z: 0 },
    firedAt: climbing.game.world.serverTime,
  });
  climbing.game.update(0.05);
  assert.ok(climbing.bot.suppressedUntil <= climbing.game.world.serverTime,
    'a round still climbing is not about to land');
});


test('an expired frag no longer reports a danger ring', () => {
  const expired = fragThreat(
    { x: 2, y: 8.5, z: 2 }, { x: 0, y: 0, z: 0 }, 10, 100,
    GRENADE_LANDING_FUSE_SECONDS, flat, GRENADE_BLAST_RADIUS, GRENADE_GRAVITY,
  );
  assert.equal(expired, null, 'nothing to dodge after the blast');
});

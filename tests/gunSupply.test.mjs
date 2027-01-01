// Shell-gun resupply. A cannon holds ten rounds and a mortar six, so a belt
// that runs out is dead hardware until somebody loads a pack. Two things are
// checked here: the player's R key works without a network client (Dev Mode's
// offline match has none), and bots on both hosts walk a pack out to a dry
// friendly gun instead of leaving it empty.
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
  GUN_SUPPLY_RADIUS, autoShellPack, gunNeedsAmmoCache, gunWantsShellPack,
} = require('../dist/tests/gunSupply.cjs');
const sharedLayout = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
sharedLayout.applyWorldSize(sharedLayout.DEFAULT_WORLD_SIZE);
const {
  SHELL_PACK_COST, SHELL_PACK_ROUNDS, emplacementAmmoCap, emplacementSpec, EMPLACEMENT_USE_REACH,
} = sharedLayout;

const SOURCE = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
const SERVER_BOT = readFileSync(new URL('../src/server/serverBot.ts', import.meta.url), 'utf8');
const SERVER_GAME = readFileSync(new URL('../src/server/serverGame.ts', import.meta.url), 'utf8');

test('a gun is a resupply target only when a whole pack fits and the belt is low', () => {
  assert.equal(emplacementAmmoCap('cannon'), 30, 'three cannon belts');
  assert.equal(emplacementAmmoCap('mortar'), 18, 'three mortar belts');

  assert.equal(gunWantsShellPack('cannon', 0), true, 'a dry cannon wants a pack');
  assert.equal(gunWantsShellPack('cannon', SHELL_PACK_ROUNDS.cannon), true, 'a pack left is still low');
  assert.equal(gunWantsShellPack('cannon', SHELL_PACK_ROUNDS.cannon + 1), false, 'above a pack it is not worth the trip');
  assert.equal(gunWantsShellPack('cannon', 26), false, 'no room for a whole pack');
  assert.equal(gunWantsShellPack('mortar', 3), true);
  assert.equal(gunWantsShellPack('mortar', 16), false, 'two rounds of room is not a pack');
  assert.equal(gunWantsShellPack('mgNest', 0), false, 'a nest takes belts, not packs');
  assert.equal(gunWantsShellPack('supplyCrate', 0), false);
  assert.ok(GUN_SUPPLY_RADIUS > EMPLACEMENT_USE_REACH, 'the errand starts further out than loading reach');
});

test('an ammo cache is worth placing only when a gun is low', () => {
  assert.equal(gunNeedsAmmoCache('cannon', 0), true, 'a dry cannon needs the cache');
  assert.equal(gunNeedsAmmoCache('cannon', emplacementAmmoCap('cannon') - 15), true, 'three packs short pays for 100 blocks');
  assert.equal(gunNeedsAmmoCache('cannon', emplacementAmmoCap('cannon') - 14), false, 'less than three packs is not worth it');
  assert.equal(gunNeedsAmmoCache('mortar', 9), true, 'nine rounds missing is three mortar packs');
  assert.equal(gunNeedsAmmoCache('mortar', 10), false, 'eight missing is too little');
  assert.equal(gunNeedsAmmoCache('mgNest', 100), true, 'half a dry nest belt pays for the cache');
  assert.equal(gunNeedsAmmoCache('mgNest', 101), false, 'a nearly full nest belt is left alone');
  assert.equal(gunNeedsAmmoCache('supplyCrate', 0), false, 'a crate does not take rounds');
});

test('a dry gun takes one whole pack, and only a whole one', () => {
  const cannon = autoShellPack('cannon', 0, emplacementAmmoCap('cannon'), 2);
  assert.deepEqual({ ammo: cannon.ammo, packs: cannon.packs }, { ammo: 5, packs: 1 }, 'an empty cannon takes a whole pack');
  assert.equal(cannon.message, '\ud83d\udc1a Pack auto-loaded \u00b7 5/30 rounds \u00b7 1 left', 'one shared line for both hosts');

  assert.equal(autoShellPack('cannon', 1, 30, 2), null, 'a gun with a round left keeps the pack');
  assert.equal(autoShellPack('cannon', 0, 30, 0), null, 'an empty pouch loads nothing');
  assert.equal(autoShellPack('mgNest', 0, 200, 2), null, 'a nest takes belts, not packs');
  assert.equal(autoShellPack('cannon', 0, 3, 2), null, 'a cap below a pack would spill, so nothing loads');

  const tank = autoShellPack('cannon', 0, 10, 1);
  assert.deepEqual({ ammo: tank.ammo, packs: tank.packs }, { ammo: 5, packs: 0 }, 'a dry tank cannon takes five rounds from the pack');
});

// The reported bug: Dev Mode has no network client, and R was gated on one, so
// the key fell through to the rifle reload and a gun beside the player never
// loaded.
test('R loads the gun beside the player in Dev Mode, where there is no socket', () => {
  assert.doesNotMatch(SOURCE, /this\.networkClient && this\.shellPackCandidate\(\)/,
    'the reload key must not require a network client');
  assert.match(SOURCE, /if \(!e\.repeat && this\.shellPackCandidate\(\)\n\s*&& \(this\.gameMode === 'online' \|\| this\.devMode\)\) \{ this\.loadShellPack\(\); return; \}/,
    'the gun in reach takes the R press; Bot Match, which owns no packs, keeps the rifle reload');
  assert.match(SOURCE, /private loadLocalShellPack\(gun: EmplacementSnapshot\): void \{[\s\S]*?target\.ammo \+= rounds;/,
    'the offline path really loads the rounds');
});

test('offline bots run a pack out to a dry gun and pay the bench price', () => {
  const gun = {
    id: 'gun1', kind: 'cannon', team: 'blue', wreck: false, ammo: 3,
    position: { x: 0, y: 8.5, z: 0 },
  };
  const stock = { blue: { stock: 200, capacity: 200 }, red: { stock: 0, capacity: 200 } };
  const game = Object.create(Game.prototype);
  const bot = {
    name: 'bot9', team: 'blue', isDead: false, carryingFlag: false,
    position: new THREE.Vector3(0, 8.5, 12),
    mesh: { position: new THREE.Vector3(0, 8.5, 12), rotation: { y: 0 } },
    laneOffset: 0, supplyCooldown: 0,
  };
  Object.assign(game, {
    localTime: 20,
    localEmplacements: [gun],
    workshops: stock,
    bots: [bot],
    world: { getGroundHeight: () => 8.5 },
    updateBotNameTag: () => {},
    applyEmplacements: () => {},
    botGunSupply: new Map([['bot9', { gunId: 'gun1', startedAt: 20 }]]),
  });

  assert.equal(game.updateBotGunSupply(bot, 0.2), true, 'the errand owns the frame');
  assert.ok(bot.position.z < 12, 'the runner walks toward the gun');
  assert.equal(gun.ammo, 3, 'and nothing is loaded from across the map');

  bot.position.set(0, 8.5, 1.5);
  assert.equal(game.updateBotGunSupply(bot, 0.2), true);
  assert.equal(gun.ammo, 3 + SHELL_PACK_ROUNDS.cannon, 'the pack lands in the belt');
  assert.equal(stock.blue.stock, 200 - SHELL_PACK_COST, 'team stock pays for it');
  assert.equal(game.botGunSupply.has('bot9'), false, 'the errand is done');
  assert.ok(bot.supplyCooldown > 0, 'and the runner waits before the next one');
});

test('the offline errand is wired into the squad loop', () => {
  assert.match(SOURCE, /private assignBotGunSupply\(\): void \{/, 'an attacker is sent to a dry gun');
  assert.match(SOURCE, /private updateBotGunSupply\(bot: Bot, dt: number\): boolean \{/, 'and walks the pack out');
  assert.match(SOURCE, /if \(this\.updateBotGunSupply\(bot, dt\)\) continue;/, 'the errand owns the frame like the jeep and logistics jobs');
  assert.match(SOURCE, /gunWantsShellPack\(entry\.kind, entry\.ammo\)/, 'the shared rule picks the guns');
  assert.match(SOURCE, /const loaded = this\.botLoadsShellPack\(gun\);/, 'and the load is the same pack path a gunner gets');
});

function serverGame(stock = 35) {
  const game = new ServerGame();
  game.roundPhase = 'live';
  game.workshopIncomeRate = 0;
  game.workshopStock.blue = stock;
  const bot = game.players.get(game.addBot('blue', 'Runner'));
  bot.transition('ADVANCE', game.world.serverTime, 30);
  return { game, bot };
}

function cannonAt(game, bot, kind = 'cannon') {
  const gun = game.createEmplacement('blue', emplacementSpec(kind), { ...bot.position }, 0);
  return gun;
}

test('a server bot loads a pack into the dry gun beside it', () => {
  const { game, bot } = serverGame(35);
  const gun = cannonAt(game, bot);
  gun.ammo = 3;

  game.update(0.05);

  assert.equal(gun.ammo, 3 + SHELL_PACK_ROUNDS.cannon, 'five shells go into the belt');
  assert.equal(game.workshopStock.blue, 35 - SHELL_PACK_COST, 'team stock pays the bench price');
});

test('a nearly full gun is not worth the trip, and an empty shop loads nothing', () => {
  const rich = serverGame(35);
  const full = cannonAt(rich.game, rich.bot);
  full.ammo = 8;
  rich.game.update(0.05);
  assert.equal(full.ammo, 8, 'above a pack the gun is left alone');
  assert.equal(rich.game.workshopStock.blue, 35, 'and nothing is charged');

  const broke = serverGame(0);
  const dry = cannonAt(broke.game, broke.bot);
  dry.ammo = 0;
  broke.game.update(0.05);
  assert.equal(dry.ammo, 0, 'a team that cannot pay does not get shells');
});

test('the server AI walks to a dry gun it is not standing at', () => {
  const { game, bot } = serverGame(35);
  const gun = cannonAt(game, bot);
  gun.ammo = 2;
  gun.position = { x: bot.position.x, y: bot.position.y, z: bot.position.z + 10 };

  const start = bot.position.z;
  for (let i = 0; i < 4; i++) game.update(0.05);

  assert.ok(Math.abs(bot.position.z - start) > 0.05, 'the bot sets off toward the gun');
  assert.equal(gun.ammo, 2, 'it does not load from ten metres away');

  bot.position = { x: gun.position.x, y: gun.position.y, z: gun.position.z + 1 };
  game.update(0.05);
  assert.equal(gun.ammo, 2 + SHELL_PACK_ROUNDS.cannon, 'and loads once it reaches the gun');
});

test('both hosts share the rule and the server keeps the final say', () => {
  assert.match(SERVER_BOT, /this\.supplyGun\(ctx, t, nearest, nearestDist\)/, 'a server bot checks the errand every tick');
  assert.match(SERVER_BOT, /guns\.load\(this, gun\.id\)/, 'the load goes through the seat context');
  assert.match(SERVER_BOT, /GUN_SUPPLY_STATES\.has\(this\.botState\)/, 'only a bot on its way to the fight takes the detour');
  assert.match(SERVER_GAME, /supplyNear: \(bot, radius\) =>/, 'the server offers only dry friendly shell guns');
  assert.match(SERVER_GAME, /private botShellPack\(bot: ServerBot, emplacementId: string\): boolean \{[\s\S]*?if \(distance > EMPLACEMENT_USE_REACH\) return false;[\s\S]*?this\.workshopStock\[bot\.team\] -= SHELL_PACK_COST;/,
    'and re-checks reach and price before charging');
});

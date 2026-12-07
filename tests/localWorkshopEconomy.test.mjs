// The offline workshop follows the server's rule with one Dev Mode exception:
// only mined natural blocks are bankable, except that Dev Mode's sandbox lets
// the spawn stack fill the shop (and its bots bank theirs) so the workshop can
// be funded without a mining trip.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Game } = require('../dist/tests/gameRound.cjs');
const { SUPPLY_CRATE_CAPACITY, VOXEL_BUILT } = require('../dist/tests/sharedTypes.cjs');

function localMatch(overrides = {}) {
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    playerTeam: 'blue',
    player: { isDead: false, position: { distanceTo: () => 0 } },
    workshops: {
      blue: { stock: 80, capacity: 200, position: { x: 0, y: 0, z: 0 } },
      red: { stock: 80, capacity: 200, position: { x: 0, y: 0, z: 0 } },
    },
    inventory: 200,
    depositable: 3,
    lastActionTime: 0,
    debrisMode: 'fill',
    sounds: { pickaxeHit() {} },
    localEmplacements: [],
    message: '',
    showMessage(message) { this.message = message; },
    applyEmplacements(list) { this.localEmplacements = list; },
    ...overrides,
  });
  return game;
}

test('offline workshop deposits mined blocks, never the free stack', () => {
  const game = localMatch();
  game.depositToLocalWorkshop();
  assert.equal(game.workshops.blue.stock, 83, 'the three bankable blocks reach team stock');
  assert.equal(game.depositable, 0, 'and leave the bankable tally');
  assert.equal(game.inventory, 200, 'the free spawn/respawn stack stays with the player');

  game.depositToLocalWorkshop();
  assert.equal(game.workshops.blue.stock, 83, 'a second deposit cannot bank the free stack');
  assert.equal(game.inventory, 200);
  assert.match(game.message, /No mined blocks/);
});

test('Dev Mode banks its spawn stack at the workshop; other modes keep it build-only', () => {
  const dev = localMatch({ devMode: true, inventory: 200, depositable: 3 });
  dev.depositToLocalWorkshop();
  assert.equal(dev.workshops.blue.stock, 200, 'the spawn stack fills the shop to capacity');
  assert.equal(dev.depositable, 0, 'mined blocks are banked first');
  assert.equal(dev.inventory, 83, 'only the rest of the stack left the player');

  dev.depositToLocalWorkshop();
  assert.match(dev.message, /Workshop is full/);

  const botMatch = localMatch({ devMode: false, inventory: 200, depositable: 3 });
  botMatch.depositToLocalWorkshop();
  assert.equal(botMatch.workshops.blue.stock, 83, 'a bot match still banks mined blocks only');
  assert.equal(botMatch.inventory, 200, 'and keeps the free stack for building');
});

test('a Dev Mode miner banks its spawn stack before digging, and mines only when the shop is short', () => {
  const bot = {
    name: 'miner', team: 'blue', isDead: false, carryingFlag: false, logistics: true,
    position: { x: 0, y: 0, z: 0 }, inventoryBlocks: 100,
  };
  const game = localMatch({
    devMode: true,
    roundPhase: 'live',
    bots: [bot],
    botLogistics: new Map([['miner', {
      phase: 'bank', target: null, nextMineAt: 0, carried: 0, mined: new Set(),
    }]]),
    walkBotToward() { throw new Error('the miner starts at the workshop'); },
  });

  assert.equal(game.updateBotLogistics(bot, 0.05), true, 'the trip continues after banking');
  assert.equal(game.workshops.blue.stock, 110, 'the shop stops at its watermark, no further');
  assert.equal(bot.inventoryBlocks, 70, 'the rest of the stack stays for the bot\u2019s own positions');
  assert.equal(game.botLogistics.get('miner').phase, 'gather');

  // A watermarked shop needs nothing: the trip ends instead of mining.
  assert.equal(game.updateBotLogistics(bot, 0.05), false);
  assert.equal(game.botLogistics.has('miner'), false, 'no trip, so no blocks are dug');
});

test('offline workshop deposits only what fits and keeps the rest bankable', () => {
  const game = localMatch({ depositable: 5 });
  game.workshops.blue.stock = 198;
  game.depositToLocalWorkshop();
  assert.equal(game.workshops.blue.stock, 200);
  assert.equal(game.depositable, 3, 'the overflow stays bankable');
  assert.equal(game.inventory, 200, 'the free stack is untouched');

  game.depositToLocalWorkshop();
  assert.match(game.message, /Workshop is full/);
  assert.equal(game.depositable, 3);
});

test('offline supply crates accept mined blocks, not the free stack', () => {
  const game = localMatch({ depositable: 4 });
  const crate = {
    id: 'crate1',
    kind: 'supplyCrate',
    team: 'blue',
    stock: SUPPLY_CRATE_CAPACITY - 2,
    position: { x: 0, y: 0, z: 0 },
  };
  game.localEmplacements = [crate];

  game.useLocalSupplyCrate(crate, 'deposit');
  assert.equal(crate.stock, SUPPLY_CRATE_CAPACITY, 'only the bankable blocks fit');
  assert.equal(game.depositable, 2, 'the overflow stays bankable');
  assert.equal(game.inventory, 200, 'the free stack is never crate stock');

  game.useLocalSupplyCrate(crate, 'deposit');
  assert.match(game.message, /crate is full/i);
  assert.equal(game.depositable, 2);
});

test('offline mining banks natural terrain but a recovered build returns to the free stack', () => {
  const game = localMatch({ inventory: 20, depositable: 0 });
  game.player.getAimDirection = () => ({ x: 0, y: 0, z: -1 });
  game.player.camera = { position: { clone: () => ({ x: 0, y: 0, z: 0 }) } };
  const world = (type) => ({
    raycast: () => ({ voxelPos: { x: 0, y: 1, z: 0 } }),
    getVoxel: () => ({ type }),
    damageVoxel: () => ({ destroyed: true }),
    collapseDisconnected() {},
  });

  game.world = world(1);
  game.usePickaxe(10);
  assert.equal(game.depositable, 1, 'natural terrain is bankable');
  assert.equal(game.inventory, 20);

  game.world = world(VOXEL_BUILT);
  game.usePickaxe(20);
  assert.equal(game.depositable, 1, 'a recovered build does not become bankable');
  assert.equal(game.inventory, 21, 'it returns to the free build stack');
});

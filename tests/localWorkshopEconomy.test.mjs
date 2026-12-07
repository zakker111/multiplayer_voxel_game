// The offline workshop must follow the server's rule: only mined natural blocks
// are bankable. The free spawn/respawn stack is a build grant, so a respawn
// cannot refill team stock without mining.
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

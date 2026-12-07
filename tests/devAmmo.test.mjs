// Dev Mode runs the server's bench ammo economy offline: a fresh pouch of the
// equipped gun's reserve magazines, a magazine bought for the shared price and
// cap, and shell packs bought or loaded beside a friendly cannon under the
// whole-pack rule. A Bot Match keeps the old unlimited practice ammo, so these
// paths must refuse there. Driven through the real Game methods.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Game } = require('../dist/tests/gameRound.cjs');
const { SHELL_PACK_COST, SHELL_PACK_LIMIT } = require('../dist/tests/sharedTypes.cjs');

/** A local match's bench state without a renderer. Class field initializers do
 *  not run on Object.create, so the fields these paths read are set here. */
function localMatch(overrides = {}) {
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    gameMode: 'dev',
    devMode: true,
    roundPhase: 'live',
    isSpectating: false,
    equipment: 'rifle',
    benchOpen: true,
    benchMenuOpen: false,
    ammoReserve: 0,
    localPouches: { rifle: 0, smg: 0 },
    shellPacks: 0,
    playerTeam: 'blue',
    player: { position: { x: 0, y: 8.5, z: 0, distanceTo: () => 0 }, isDead: false, isAiming: false },
    isAiming: false,
    switchWeaponModel() {},
    weapons: {
      rifle: { magazineSize: 10, currentAmmo: 4, isReloading: false, reloadTime: 2 },
      smg: { magazineSize: 30, currentAmmo: 30, isReloading: false, reloadTime: 1.5 },
      spade: { magazineSize: 0, currentAmmo: 0, isReloading: false },
      pickaxe: { magazineSize: 0, currentAmmo: 0, isReloading: false },
    },
    workshops: {
      blue: { stock: 100, capacity: 200, position: { x: 0, y: 0, z: 0 } },
      red: { stock: 100, capacity: 200, position: { x: 0, y: 0, z: 0 } },
    },
    localEmplacements: [],
    emplacedSnapshots: new Map(),
    mountedEmplacementId: null,
    message: '',
    benchFeedback: '',
    showMessage(message) { this.message = message; },
    applyEmplacements(list) {
      this.emplacedSnapshots = new Map(list.map((entry) => [entry.id, entry]));
    },
    ...overrides,
  });
  return game;
}

test('Dev Mode buys magazines at the bench and reloads from the pouch', () => {
  const game = localMatch();
  game.refillLocalPouch();
  assert.equal(game.ammoReserve, 30, 'a fresh rifle pouch is its three reserve magazines');

  game.ammoReserve = 0;
  game.buyAmmo();
  assert.equal(game.ammoReserve, 10, 'one magazine lands in the pouch');
  assert.equal(game.workshops.blue.stock, 97, 'a rifle magazine costs its shared 3 blocks');

  game.ammoReserve = 55;
  game.buyAmmo();
  assert.equal(game.ammoReserve, 55, 'the pouch stops at six rifle magazines');
  assert.equal(game.workshops.blue.stock, 97, 'a refused purchase charges nothing');
  assert.match(game.message, /Pouch is full/);

  // The reload takes only what the pouch can pay for.
  game.weapons.rifle.currentAmmo = 4;
  game.ammoReserve = 4;
  game.finishReload(game.weapons.rifle);
  assert.equal(game.weapons.rifle.currentAmmo, 8, 'the short pouch leaves the magazine short');
  assert.equal(game.ammoReserve, 0);

  // With nothing in the pouch the reload is refused and names the bench.
  game.startReload();
  assert.equal(game.weapons.rifle.isReloading, false, 'no pouch, no reload');
  assert.match(game.message, /Out of ammo/);

  // A tool is not a gun and its bench row is not a magazine.
  game.equipment = 'spade';
  game.buyAmmo();
  assert.equal(game.workshops.blue.stock, 97, 'a tool cannot buy a magazine');
});

test('Dev Mode sells shell packs and loads them beside a cannon', () => {
  const game = localMatch();
  game.buyShellPack();
  assert.equal(game.shellPacks, 1);
  assert.equal(game.workshops.blue.stock, 100 - SHELL_PACK_COST);

  for (let i = 1; i < SHELL_PACK_LIMIT; i++) game.buyShellPack();
  assert.equal(game.shellPacks, SHELL_PACK_LIMIT);
  const carriedStock = game.workshops.blue.stock;
  game.buyShellPack();
  assert.equal(game.shellPacks, SHELL_PACK_LIMIT, 'the carry limit holds');
  assert.equal(game.workshops.blue.stock, carriedStock, 'the refused pack charges nothing');
  assert.match(game.message, /Already carrying/);

  const cannon = {
    id: 'gun1', kind: 'cannon', team: 'blue', wreck: false,
    position: { x: 2, y: 8.5, z: 0 }, ammo: 20,
  };
  game.localEmplacements.push(cannon);
  game.emplacedSnapshots.set('gun1', cannon);

  game.loadShellPack();
  assert.equal(cannon.ammo, 25, 'a carried pack loads five cannon shells');
  assert.equal(game.shellPacks, SHELL_PACK_LIMIT - 1, 'and is spent');

  cannon.ammo = 28;
  game.loadShellPack();
  assert.equal(cannon.ammo, 28, 'a pack is only loaded when it fits whole');
  assert.match(game.message, /No room for a full pack/);

  // No pack in hand: the same press buys one beside the gun.
  game.shellPacks = 0;
  cannon.ammo = 0;
  game.workshops.blue.stock = 100;
  const stock = game.workshops.blue.stock;
  game.loadShellPack();
  assert.equal(cannon.ammo, 5, 'the bought pack loads at the gun');
  assert.equal(game.workshops.blue.stock, stock - SHELL_PACK_COST);
});

test('Dev Mode loads a mortar pack whole, up to its 18-bomb belt', () => {
  const game = localMatch();
  const mortar = {
    id: 'mortar1', kind: 'mortar', team: 'blue', wreck: false,
    position: { x: 2, y: 8.5, z: 0 }, ammo: 6,
  };
  game.localEmplacements.push(mortar);
  game.emplacedSnapshots.set('mortar1', mortar);

  game.shellPacks = 1;
  game.loadShellPack();
  assert.equal(mortar.ammo, 9, 'a carried pack loads three mortar bombs');
  assert.equal(game.shellPacks, 0, 'and is spent');

  mortar.ammo = 15;
  game.shellPacks = 1;
  game.loadShellPack();
  assert.equal(mortar.ammo, 18, 'the whole pack fits exactly at the 18-bomb cap');
  assert.equal(game.shellPacks, 0);

  mortar.ammo = 16;
  const stock = game.workshops.blue.stock;
  game.shellPacks = 1;
  game.loadShellPack();
  assert.equal(mortar.ammo, 16, 'a pack that would overflow the belt is refused');
  assert.equal(game.shellPacks, 1, 'the carried pack is kept');
  assert.equal(game.workshops.blue.stock, stock, 'nothing is charged');
  assert.match(game.message, /No room for a full pack — 16\/18 rounds/);

  mortar.ammo = 18;
  game.loadShellPack();
  assert.equal(mortar.ammo, 18, 'a full belt takes no more bombs');
  assert.equal(game.shellPacks, 1, 'no pack is spent on a full gun');
  assert.match(game.message, /already full/);
});

test('Dev Mode refuses an enemy or wrecked shell gun', () => {
  const game = localMatch();
  const enemy = {
    id: 'enemy-gun', kind: 'mortar', team: 'red', wreck: false,
    position: { x: 2, y: 8.5, z: 0 }, ammo: 0,
  };
  const wrecked = {
    id: 'wrecked-gun', kind: 'cannon', team: 'blue', wreck: true,
    position: { x: 3, y: 8.5, z: 0 }, ammo: 0,
  };
  game.localEmplacements.push(enemy, wrecked);
  game.emplacedSnapshots.set(enemy.id, enemy);
  game.emplacedSnapshots.set(wrecked.id, wrecked);
  game.shellPacks = 2;
  const stock = game.workshops.blue.stock;

  game.loadShellPack();
  assert.equal(enemy.ammo, 0, 'an enemy gun is not loaded');
  assert.equal(wrecked.ammo, 0, 'a wrecked gun is not loaded');
  assert.equal(game.shellPacks, 2, 'no carried pack is spent');
  assert.equal(game.workshops.blue.stock, stock, 'nothing is charged');
});

test('Dev Mode keeps a pouch per gun, like the server carried ammo', () => {
  const game = localMatch();
  game.refillLocalPouch();
  assert.equal(game.ammoReserve, 30, 'a rifle starts with its three reserve magazines');

  game.changeEquipment('smg');
  assert.equal(game.ammoReserve, 60, 'the SMG brings its own two magazines');
  for (let i = 0; i < 4; i++) game.buyAmmo();
  assert.equal(game.ammoReserve, 180, 'SMG magazines fill the SMG pouch');
  game.buyAmmo();
  assert.match(game.message, /Pouch is full/, 'the SMG pouch stops at its six magazines');

  // The bug this guards: buying for the SMG must not raise the rifle's pouch.
  game.changeEquipment('rifle');
  assert.equal(game.ammoReserve, 30, 'SMG rounds never top up the rifle pouch');
  game.buyAmmo();
  assert.equal(game.ammoReserve, 40, 'the rifle buys into its own pouch');
  assert.equal(game.workshops.blue.stock, 100 - 4 * 2 - 3, 'each magazine pays its own gun\u2019s price');

  // A tool has no pouch; the guns keep theirs while it is in hand.
  game.changeEquipment('spade');
  assert.equal(game.ammoReserve, 0, 'a tool has no pouch');
  game.changeEquipment('smg');
  assert.equal(game.ammoReserve, 180, 'the SMG pouch waited with its gun');

  // A reload spends only the equipped gun's pouch.
  game.weapons.smg.currentAmmo = 10;
  game.finishReload(game.weapons.smg);
  assert.equal(game.ammoReserve, 160, 'the SMG reload spends the SMG pouch');
  game.changeEquipment('rifle');
  assert.equal(game.ammoReserve, 40, 'and leaves the rifle pouch as it was');
});

test('Dev Mode refuses ammo buys and shell loads while dead or between rounds', () => {
  const states = [
    { roundPhase: 'intermission', isDead: false, isSpectating: false, message: /Cannot buy ammo right now/ },
    { roundPhase: 'live', isDead: true, isSpectating: false, message: /Cannot buy ammo right now/ },
    { roundPhase: 'live', isDead: false, isSpectating: true, message: /Cannot buy ammo right now/ },
  ];
  for (const state of states) {
    const game = localMatch({
      roundPhase: state.roundPhase,
      player: { position: { x: 0, y: 8.5, z: 0, distanceTo: () => 0 }, isDead: state.isDead },
      isSpectating: state.isSpectating,
    });
    const cannon = {
      id: 'gun1', kind: 'cannon', team: 'blue', wreck: false,
      position: { x: 2, y: 8.5, z: 0 }, ammo: 0,
    };
    game.localEmplacements.push(cannon);
    game.emplacedSnapshots.set('gun1', cannon);
    game.shellPacks = 1;
    const stock = game.workshops.blue.stock;

    game.buyAmmo();
    assert.match(game.message, state.message);
    assert.equal(game.ammoReserve, 0, 'no magazine reaches the pouch');
    assert.equal(game.workshops.blue.stock, stock, 'a refused magazine charges nothing');

    game.buyShellPack();
    assert.match(game.message, /Cannot buy a shell pack right now/);
    assert.equal(game.shellPacks, 1, 'no shell pack is stockpiled');
    assert.equal(game.workshops.blue.stock, stock, 'a refused shell pack charges nothing');

    game.loadShellPack();
    assert.match(game.message, /Cannot load shells right now/);
    assert.equal(cannon.ammo, 0, 'a carried pack is not loaded between lives');
    assert.equal(game.shellPacks, 1, 'the carried pack is kept for the next life');
  }
});

test('a Bot Match keeps unlimited practice ammo and no bench ammo rows', () => {
  const game = localMatch({ gameMode: 'multiplayer', devMode: false });
  game.weapons.rifle.currentAmmo = 4;
  game.finishReload(game.weapons.rifle);
  assert.equal(game.weapons.rifle.currentAmmo, 10, 'no pouch is needed offline outside Dev Mode');
  assert.equal(game.ammoReserve, 0);

  const stock = game.workshops.blue.stock;
  game.buyAmmo();
  game.buyShellPack();
  assert.equal(game.workshops.blue.stock, stock, 'the Dev Mode buys do nothing here');
  assert.equal(game.ammoReserve, 0);
  assert.equal(game.shellPacks, 0);
});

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
const {
  WEAPONS, MAX_RESERVE_MAGAZINES, SHELL_PACK_COST, SHELL_PACK_LIMIT,
} = require('../dist/tests/sharedTypes.cjs');

const rifle = WEAPONS.rifle;
const smg = WEAPONS.smg;
const RIFLE_POUCH = rifle.magazineSize * rifle.reserveMagazines;
const SMG_POUCH = smg.magazineSize * smg.reserveMagazines;
const RIFLE_CAP = rifle.magazineSize * MAX_RESERVE_MAGAZINES;
const SMG_CAP = smg.magazineSize * MAX_RESERVE_MAGAZINES;

/** A local match's bench state without a renderer. Class field initializers do
 *  not run on Object.create, so the fields these paths read are set here. The
 *  options name the states the refusals key off: the mode (a Bot Match has
 *  `devMode` off), the round phase, the player's life and the bench reach. */
function localMatch({ mode = 'dev', phase = 'live', dead = false, spectating = false, bench = true } = {}) {
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    gameMode: mode,
    devMode: mode === 'dev',
    roundPhase: phase,
    isSpectating: spectating,
    equipment: 'rifle',
    benchOpen: bench,
    benchMenuOpen: false,
    ammoReserve: 0,
    localPouches: { rifle: 0, smg: 0 },
    shellPacks: 0,
    playerTeam: 'blue',
    player: { position: { x: 0, y: 8.5, z: 0, distanceTo: () => 0 }, isDead: dead, isAiming: false },
    isAiming: false,
    switchWeaponModel() {},
    weapons: {
      rifle: { magazineSize: rifle.magazineSize, currentAmmo: 4, isReloading: false, reloadTime: rifle.reloadTime },
      smg: { magazineSize: smg.magazineSize, currentAmmo: smg.magazineSize, isReloading: false, reloadTime: smg.reloadTime },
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
  });
  return game;
}

/** A shell gun two metres from the player, blue and intact unless told else. */
const shellGun = (id, kind, overrides = {}) => ({
  id, kind, team: 'blue', wreck: false,
  position: { x: 2, y: 8.5, z: 0 }, ammo: 0,
  ...overrides,
});

/** Put guns on the field in both the list the load writes and the snapshot map
 *  the reach check reads, the way applyEmplacements keeps them in step. */
function place(game, ...guns) {
  game.localEmplacements.push(...guns);
  for (const gun of guns) game.emplacedSnapshots.set(gun.id, gun);
  return guns;
}

test('Dev Mode buys magazines at the bench and reloads from the pouch', () => {
  const game = localMatch();
  game.refillLocalPouch();
  assert.equal(game.ammoReserve, RIFLE_POUCH, 'a fresh rifle pouch is its three reserve magazines');

  game.ammoReserve = 0;
  game.buyAmmo();
  assert.equal(game.ammoReserve, rifle.magazineSize, 'one magazine lands in the pouch');
  assert.equal(game.workshops.blue.stock, 100 - rifle.ammoCost, 'the magazine pays its shared cost');

  // One magazine short of the cap the purchase lands exactly on it; the next
  // is the one the cap refuses.
  game.ammoReserve = RIFLE_CAP - rifle.magazineSize;
  game.buyAmmo();
  assert.equal(game.ammoReserve, RIFLE_CAP, 'the last magazine fills the pouch exactly');
  const fullStock = game.workshops.blue.stock;
  assert.equal(fullStock, 100 - 2 * rifle.ammoCost, 'and is paid for');
  game.buyAmmo();
  assert.equal(game.ammoReserve, RIFLE_CAP, 'the pouch stops at six rifle magazines');
  assert.equal(game.workshops.blue.stock, fullStock, 'a refused purchase charges nothing');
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
  assert.equal(game.ammoReserve, 0, 'a tool is not given rounds');
  assert.equal(game.workshops.blue.stock, fullStock, 'a tool cannot buy a magazine');
  assert.match(game.message, /Equip a rifle or SMG/);

  // An unaffordable magazine is refused before the stock is touched.
  game.equipment = 'rifle';
  game.workshops.blue.stock = rifle.ammoCost - 1;
  game.buyAmmo();
  assert.equal(game.ammoReserve, 0, 'no magazine for a stock that cannot pay');
  assert.equal(game.workshops.blue.stock, rifle.ammoCost - 1, 'an unaffordable magazine charges nothing');
  assert.match(game.message, /Not enough workshop blocks for a magazine/);
});

test('Dev Mode sells shell packs and loads them beside a cannon', () => {
  const game = localMatch();
  game.buyShellPack();
  assert.equal(game.shellPacks, 1);
  assert.equal(game.workshops.blue.stock, 100 - SHELL_PACK_COST);

  for (let i = 1; i < SHELL_PACK_LIMIT; i++) game.buyShellPack();
  const carriedStock = 100 - SHELL_PACK_LIMIT * SHELL_PACK_COST;
  assert.equal(game.shellPacks, SHELL_PACK_LIMIT);
  assert.equal(game.workshops.blue.stock, carriedStock, 'each pack pays the shared cost');
  game.buyShellPack();
  assert.equal(game.shellPacks, SHELL_PACK_LIMIT, 'the carry limit holds');
  assert.equal(game.workshops.blue.stock, carriedStock, 'the refused pack charges nothing');
  assert.match(game.message, /Already carrying/);

  const [cannon] = place(game, shellGun('gun1', 'cannon', { ammo: 20 }));
  game.loadShellPack();
  assert.equal(cannon.ammo, 25, 'a carried pack loads five cannon shells');
  assert.equal(game.shellPacks, SHELL_PACK_LIMIT - 1, 'and is spent');

  cannon.ammo = 28;
  game.loadShellPack();
  assert.equal(cannon.ammo, 28, 'a pack is only loaded when it fits whole');
  assert.equal(game.shellPacks, SHELL_PACK_LIMIT - 1, 'the carried pack is kept');
  assert.match(game.message, /No room for a full pack — 28\/30 rounds/);

  // No pack in hand: the same press buys one beside the gun.
  game.shellPacks = 0;
  cannon.ammo = 0;
  game.workshops.blue.stock = 100;
  game.loadShellPack();
  assert.equal(cannon.ammo, 5, 'the bought pack loads at the gun');
  assert.equal(game.shellPacks, 0, 'the field purchase is not also carried');
  assert.equal(game.workshops.blue.stock, 100 - SHELL_PACK_COST);
});

test('Dev Mode loads a mortar pack whole, up to its 18-bomb belt', () => {
  const game = localMatch();
  const [mortar] = place(game, shellGun('mortar1', 'mortar', { ammo: 6 }));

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
  const [enemy, wrecked] = place(
    game,
    shellGun('enemy-gun', 'mortar', { team: 'red' }),
    shellGun('wrecked-gun', 'cannon', { wreck: true, position: { x: 3, y: 8.5, z: 0 } }),
  );
  game.shellPacks = 2;

  game.loadShellPack();
  assert.equal(enemy.ammo, 0, 'an enemy gun is not loaded');
  assert.equal(wrecked.ammo, 0, 'a wrecked gun is not loaded');
  assert.equal(game.shellPacks, 2, 'no carried pack is spent');
  assert.equal(game.workshops.blue.stock, 100, 'nothing is charged');
  assert.equal(game.message, '', 'a gun that is not yours to load is not a target at all');
});

test('Dev Mode keeps a pouch per gun, like the server carried ammo', () => {
  const game = localMatch();
  game.refillLocalPouch();
  assert.equal(game.ammoReserve, RIFLE_POUCH, 'a rifle starts with its three reserve magazines');

  game.changeEquipment('smg');
  assert.equal(game.ammoReserve, SMG_POUCH, 'the SMG brings its own two magazines');
  for (let i = smg.reserveMagazines; i < MAX_RESERVE_MAGAZINES; i++) game.buyAmmo();
  assert.equal(game.ammoReserve, SMG_CAP, 'SMG magazines fill the SMG pouch');
  assert.equal(game.workshops.blue.stock, 100 - 4 * smg.ammoCost, 'both magazines paid the SMG price');
  game.buyAmmo();
  assert.match(game.message, /Pouch is full/, 'the SMG pouch stops at its six magazines');
  assert.equal(game.workshops.blue.stock, 100 - 4 * smg.ammoCost, 'the refused magazine charges nothing');

  // The bug this guards: buying for the SMG must not raise the rifle's pouch.
  game.changeEquipment('rifle');
  assert.equal(game.ammoReserve, RIFLE_POUCH, 'SMG rounds never top up the rifle pouch');
  game.buyAmmo();
  assert.equal(game.ammoReserve, RIFLE_POUCH + rifle.magazineSize, 'the rifle buys into its own pouch');
  assert.equal(game.workshops.blue.stock, 100 - 4 * smg.ammoCost - rifle.ammoCost, 'each magazine pays its own gun\u2019s price');

  // A tool has no pouch; the guns keep theirs while it is in hand.
  game.changeEquipment('spade');
  assert.equal(game.ammoReserve, 0, 'a tool has no pouch');
  game.changeEquipment('smg');
  assert.equal(game.ammoReserve, SMG_CAP, 'the SMG pouch waited with its gun');

  // A reload spends only the equipped gun's pouch.
  game.weapons.smg.currentAmmo = 10;
  game.finishReload(game.weapons.smg);
  assert.equal(game.ammoReserve, SMG_CAP - (smg.magazineSize - 10), 'the SMG reload spends the SMG pouch');
  game.changeEquipment('rifle');
  assert.equal(game.ammoReserve, RIFLE_POUCH + rifle.magazineSize, 'and leaves the rifle pouch as it was');
});

test('Dev Mode refuses ammo buys and shell loads while dead or between rounds', () => {
  for (const state of [
    { phase: 'intermission' },
    { dead: true },
    { spectating: true },
  ]) {
    const game = localMatch(state);
    const [cannon] = place(game, shellGun('gun1', 'cannon'));
    game.shellPacks = 1;
    const stock = game.workshops.blue.stock;

    game.buyAmmo();
    assert.match(game.message, /Cannot buy ammo right now/, JSON.stringify(state));
    assert.equal(game.ammoReserve, 0, 'no magazine reaches the pouch');
    assert.equal(game.workshops.blue.stock, stock, 'a refused magazine charges nothing');

    game.buyShellPack();
    assert.match(game.message, /Cannot buy a shell pack right now/, JSON.stringify(state));
    assert.equal(game.shellPacks, 1, 'no shell pack is stockpiled');
    assert.equal(game.workshops.blue.stock, stock, 'a refused shell pack charges nothing');

    game.loadShellPack();
    assert.match(game.message, /Cannot load shells right now/, JSON.stringify(state));
    assert.equal(cannon.ammo, 0, 'a carried pack is not loaded between lives');
    assert.equal(game.shellPacks, 1, 'the carried pack is kept for the next life');
  }
});

test('Dev Mode buys only at the bench, but loads a carried pack in the field', () => {
  const game = localMatch({ bench: false });
  const stock = game.workshops.blue.stock;

  game.buyAmmo();
  assert.match(game.message, /Stand at your blueprint bench to buy ammo/);
  game.buyShellPack();
  assert.match(game.message, /Stand at your blueprint bench to buy a shell pack/);
  assert.equal(game.ammoReserve, 0);
  assert.equal(game.shellPacks, 0);
  assert.equal(game.workshops.blue.stock, stock, 'nothing is charged away from the bench');

  // R is the field resupply: a carried pack goes into a gun in reach anywhere.
  const [cannon] = place(game, shellGun('gun1', 'cannon', { ammo: 10 }));
  game.shellPacks = 1;
  game.loadShellPack();
  assert.equal(cannon.ammo, 15, 'the field load needs reach, not the bench');
  assert.equal(game.shellPacks, 0);
});

test('a Bot Match keeps unlimited practice ammo and no bench ammo rows', () => {
  const game = localMatch({ mode: 'multiplayer' });
  // Practice ammo is free: a fresh magazine costs the pouch nothing.
  game.ammoReserve = 5;
  game.weapons.rifle.currentAmmo = 4;
  game.finishReload(game.weapons.rifle);
  assert.equal(game.weapons.rifle.currentAmmo, rifle.magazineSize, 'no pouch is needed offline outside Dev Mode');
  assert.equal(game.ammoReserve, 5, 'and the reload spends none of it');

  const stock = game.workshops.blue.stock;
  game.buyAmmo();
  game.buyShellPack();
  assert.equal(game.workshops.blue.stock, stock, 'the Dev Mode buys do nothing here');
  assert.equal(game.ammoReserve, 5, 'no magazine is credited to the reserve');
  assert.equal(game.shellPacks, 0);
});

test('Dev Mode loads a dry gun from the pouch without the load key', () => {
  const game = localMatch();
  const [cannon] = place(game, shellGun('gun1', 'cannon', { ammo: 0 }));
  game.shellPacks = 2;

  game.autoLoadLocalDryGun(cannon);
  assert.equal(cannon.ammo, 5, 'an empty belt takes a whole pack');
  assert.equal(game.shellPacks, 1, 'and the pack is spent');
  assert.match(game.message, /Pack auto-loaded/);

  game.autoLoadLocalDryGun(cannon);
  assert.equal(cannon.ammo, 5, 'a gun with rounds in it is left alone');
  assert.equal(game.shellPacks, 1, 'so no second pack is spent');

  cannon.ammo = 0;
  game.shellPacks = 0;
  game.autoLoadLocalDryGun(cannon);
  assert.equal(cannon.ammo, 0, 'no pack in the pouch, no reload');

  const [mortar, nest] = place(
    game,
    shellGun('mortar1', 'mortar', { ammo: 0 }),
    shellGun('nest1', 'mgNest', { ammo: 0 }),
  );
  game.shellPacks = 1;
  game.autoLoadLocalDryGun(mortar);
  assert.equal(mortar.ammo, 3, 'a mortar takes three bombs');
  assert.equal(game.shellPacks, 0);

  const stock = game.shellPacks;
  game.autoLoadLocalDryGun(nest);
  assert.equal(nest.ammo, 0, 'an MG nest takes belts, not packs');
  assert.equal(game.shellPacks, stock, 'and nothing is spent');
});

test('Dev Mode loads a dry tank cannon from the crew pouch', () => {
  const game = localMatch();
  const tank = { id: 'tank1', kind: 'tank', cannonRounds: 0 };
  game.shellPacks = 1;

  game.autoLoadLocalDryTank(tank);
  assert.equal(tank.cannonRounds, 5, 'five cannon rounds come out of one pack');
  assert.equal(game.shellPacks, 0, 'the pack is spent');

  tank.cannonRounds = 4;
  game.shellPacks = 1;
  game.autoLoadLocalDryTank(tank);
  assert.equal(tank.cannonRounds, 4, 'a cannon with rounds left is not topped up');
  assert.equal(game.shellPacks, 1, 'so the pack stays in the pouch');
});

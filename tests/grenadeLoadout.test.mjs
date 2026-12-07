// Dev Mode's frag grenades are a loadout, a key and a bot decision. These
// drive the real Game methods with only the fields those paths read, in the
// style of devAmmo.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as THREE from 'three';
const require = createRequire(import.meta.url);
const { Game } = require('../dist/tests/gameRound.cjs');
const {
  GRENADE_PER_LIFE, GRENADE_THROW_COOLDOWN_SECONDS, GRENADE_THROW_SPEED,
} = require('../dist/tests/sharedTypes.cjs');

function harness(overrides = {}) {
  const game = Object.create(Game.prototype);
  const removed = [];
  Object.assign(game, {
    devMode: true,
    gameMode: 'dev',
    playerTeam: 'blue',
    player: {
      isDead: false,
      position: new THREE.Vector3(0, 8, 0),
      camera: { position: new THREE.Vector3(0, 9.5, 0) },
      getForward: () => new THREE.Vector3(0, 0, -1),
      getAimDirection: () => new THREE.Vector3(0, 0, -1),
    },
    world: { raycast: () => null, getGroundHeight: () => 8 },
    isSpectating: false,
    mountedEmplacementId: null,
    drivingJeepId: null,
    ridingJeepId: null,
    benchMenuOpen: false,
    playerGrenades: GRENADE_PER_LIFE,
    grenadeCooldown: 0,
    localGrenades: [],
    localGrenadeSeq: 0,
    // The obstacle list a throw is traced against: an empty battlefield.
    bots: [],
    jeeps: new Map(),
    localJeeps: [],
    remotePlayers: new Map(),
    emplacedSnapshots: new Map(),
    grenadeGeometry: null,
    grenadeMaterial: null,
    scene: { add() {}, remove: (mesh) => removed.push(mesh) },
    message: '',
    showMessage(message) { this.message = message; },
    sounds: { grenadeThrow() {} },
    ...overrides,
  });
  game.removedMeshes = removed;
  return game;
}

test('Dev Mode throws a frag, spends it, and blocks the next until the cooldown', () => {
  const game = harness();
  game.throwPlayerGrenade();
  assert.equal(game.playerGrenades, GRENADE_PER_LIFE - 1, 'one frag leaves the pouch');
  assert.equal(game.localGrenades.length, 1, 'a live round exists');
  assert.equal(game.grenadeCooldown, GRENADE_THROW_COOLDOWN_SECONDS);
  assert.match(game.message, /Grenade out/);

  const thrown = game.localGrenades[0];
  assert.equal(thrown.team, 'blue');
  assert.equal(thrown.owner, 'you');
  assert.ok(thrown.velocity.z < 0, 'it leaves along the camera forward');
  assert.ok(thrown.velocity.y > 0, 'and gets an upward arc');
  assert.ok(Math.abs(Math.hypot(thrown.velocity.x, thrown.velocity.y, thrown.velocity.z) - GRENADE_THROW_SPEED) < 1.5);

  game.localGrenades.length = 0;
  game.throwPlayerGrenade();
  assert.equal(game.playerGrenades, GRENADE_PER_LIFE - 1, 'the cooldown refuses a second throw');
  assert.equal(game.localGrenades.length, 0);

  game.grenadeCooldown = 0;
  game.playerGrenades = 0;
  game.throwPlayerGrenade();
  assert.match(game.message, /No grenades left/);
  assert.equal(game.localGrenades.length, 0);
});

test('throwing is refused outside Dev Mode and while a seat or menu owns the hands', () => {
  for (const overrides of [
    { devMode: false, gameMode: 'multiplayer' },
    { isSpectating: true },
    { mountedEmplacementId: 'nest1' },
    { drivingJeepId: 'jeep1' },
    { ridingJeepId: 'jeep1' },
    { benchMenuOpen: true },
    {
      player: {
        isDead: true,
        position: new THREE.Vector3(),
        camera: { position: new THREE.Vector3() },
        getForward: () => new THREE.Vector3(0, 0, -1),
        getAimDirection: () => new THREE.Vector3(0, 0, -1),
      },
    },
  ]) {
    const game = harness(overrides);
    game.throwPlayerGrenade();
    assert.equal(game.playerGrenades, GRENADE_PER_LIFE, `refused for ${JSON.stringify(overrides)}`);
    assert.equal(game.localGrenades.length, 0);
  }
});

test('G throws in the field, but keeps the workshop and crate actions', () => {
  const playerAt = (x) => ({
    isDead: false,
    position: new THREE.Vector3(x, 0, 0),
    getForward: () => new THREE.Vector3(0, 0, -1),
  });
  const workshop = { position: { x: 0, y: 0, z: 0 } };
  const base = {
    workshops: { blue: workshop, red: workshop },
    emplacedSnapshots: new Map(),
  };

  const field = harness({ ...base, player: playerAt(30) });
  let fieldThrows = 0;
  field.throwPlayerGrenade = () => { fieldThrows += 1; };
  field.buildLocalJeep = () => { throw new Error('the field G must not build a jeep'); };
  field.onKeyDown({ code: 'KeyG', repeat: false });
  assert.equal(fieldThrows, 1, 'away from the workshop G throws');

  const shop = harness({ ...base, player: playerAt(0) });
  let shopBuilds = 0;
  shop.throwPlayerGrenade = () => { throw new Error('the workshop G must not throw'); };
  shop.buildLocalJeep = () => { shopBuilds += 1; };
  shop.onKeyDown({ code: 'KeyG', repeat: false });
  assert.equal(shopBuilds, 1, 'at the workshop G still builds the jeep');

  const crates = new Map([['crate', {
    id: 'crate', team: 'blue', kind: 'supplyCrate', wreck: false,
    position: { x: 0, y: 0, z: 0 },
  }]]);
  const crate = harness({
    ...base,
    workshops: { blue: { position: { x: 100, y: 0, z: 0 } }, red: workshop },
    emplacedSnapshots: crates,
    player: playerAt(0),
  });
  let crateDraws = 0;
  crate.throwPlayerGrenade = () => { throw new Error('the crate G must not throw'); };
  crate.useLocalSupplyCrate = () => { crateDraws += 1; };
  crate.onKeyDown({ code: 'KeyG', repeat: false });
  assert.equal(crateDraws, 1, 'beside a supply crate G still draws from it');

  const botMatch = harness({ ...base, devMode: false, gameMode: 'multiplayer', player: playerAt(30) });
  let botMatchThrows = 0;
  botMatch.throwPlayerGrenade = () => { botMatchThrows += 1; };
  botMatch.onKeyDown({ code: 'KeyG', repeat: false });
  assert.equal(botMatchThrows, 0, 'a Bot Match never throws a frag');
});

test('a life and a round refill the player and bot stacks; other modes own none', () => {
  const game = harness();
  game.playerGrenades = 0;
  game.grenadeCooldown = 4;
  game.grantPlayerGrenades();
  assert.equal(game.playerGrenades, GRENADE_PER_LIFE);
  assert.equal(game.grenadeCooldown, 0);

  const bot = { grenades: 0, grenadeCooldown: 9 };
  game.grantBotGrenades(bot);
  assert.equal(bot.grenades, GRENADE_PER_LIFE);
  assert.equal(bot.grenadeCooldown, 0);

  game.devMode = false;
  game.grantPlayerGrenades();
  game.grantBotGrenades(bot);
  assert.equal(game.playerGrenades, 0, 'Bot Match and Online get no frags');
  assert.equal(bot.grenades, 0);
});

test('clearing grenades removes every mesh', () => {
  const game = harness();
  game.throwPlayerGrenade();
  game.grenadeCooldown = 0;
  game.throwPlayerGrenade();
  assert.equal(game.localGrenades.length, 2);
  game.clearLocalGrenades();
  assert.equal(game.localGrenades.length, 0);
  assert.equal(game.removedMeshes.length, 2);
});

test('the cooldown ticks down in the frame update', () => {
  const game = harness();
  game.grenadeCooldown = 0.9;
  game.updateLocalGrenades(0.5);
  assert.equal(game.grenadeCooldown, 0.4);
  game.updateLocalGrenades(0.5);
  assert.equal(game.grenadeCooldown, 0);
});

test('bots lob at a covered enemy or a cluster, never at one exposed body', () => {
  const enemy = (x, z) => ({
    team: 'red', isDead: false, position: new THREE.Vector3(x, 0, z),
  });
  const thrower = {
    name: 'bot2', team: 'blue', isDead: false,
    position: new THREE.Vector3(0, 0, 0),
  };

  const visible = harness({
    bots: [thrower, enemy(0, -15)],
    world: { raycast: () => null },
  });
  assert.deepEqual(visible.findBotGrenadeAims(thrower), [], 'one exposed body is rifle work');

  const covered = harness({
    bots: [thrower, enemy(0, -15)],
    world: { raycast: () => ({ distance: 1 }) },
  });
  const [coveredAim] = covered.findBotGrenadeAims(thrower);
  assert.ok(coveredAim, 'a body behind cover gets a lob');
  assert.ok(coveredAim.z < 0);

  const clustered = harness({
    bots: [thrower, enemy(0, -12), enemy(1, -12)],
    world: { raycast: () => null },
  });
  assert.ok(clustered.findBotGrenadeAims(thrower).length > 0, 'two bodies within a blast get a lob');

  const far = harness({
    bots: [thrower, enemy(0, -60)],
    world: { raycast: () => ({ distance: 1 }) },
  });
  assert.deepEqual(far.findBotGrenadeAims(thrower), [], 'out of throw range is not a target');
});

test('a bot refuses a lob it would drop on the cover in front of it', () => {
  // A tall cliff face at the bot's shoulder: the high arc starts climbing from
  // the hand and its first step is already inside the rock, so the frag would
  // burst at the thrower's feet.
  const cliff = harness({
    world: { getGroundHeight: (x) => (x > 0.2 ? 4.5 : 0), raycast: () => null },
  });
  const bot = { name: 'bot7', team: 'red', skill: 1, position: new THREE.Vector3(0, 0, 0), isDead: false };
  assert.equal(cliff.throwBotGrenade(bot, new THREE.Vector3(12, 0, 0)), false, 'the cliff swallows the throw');
  assert.equal(cliff.localGrenades.length, 0, 'no round leaves the hand');

  // The same case from under the hand: a bot whose feet sit below the column it
  // stands in spawns the frag in the ground.
  const buried = harness({
    world: { getGroundHeight: (x, z) => (Math.hypot(x, z) < 1.2 ? 2 : 0), raycast: () => null },
  });
  assert.equal(buried.throwBotGrenade(bot, new THREE.Vector3(12, 0, 0)), false, 'a buried throw is refused');
  assert.equal(buried.localGrenades.length, 0);

  // Flat ground and a low step are not cover: the arc rides over both.
  for (const world of [
    { getGroundHeight: () => 0, raycast: () => null },
    { getGroundHeight: (x) => (x > 0.2 ? 1 : 0), raycast: () => null },
  ]) {
    const clear = harness({ world });
    assert.equal(clear.throwBotGrenade(bot, new THREE.Vector3(12, 0, 0)), true, 'an open throw still goes');
    assert.equal(clear.localGrenades.length, 1);
  }
});

test('a bot repositions a blocked lob onto the next body it can reach', () => {
  // The cliff only blocks the +x side: the nearest covered body is behind it, a
  // second body to the west is not.
  const game = harness({
    world: { getGroundHeight: (x) => (x > 0.2 ? 4.5 : 0), raycast: () => ({ distance: 1 }) },
  });
  const bot = { name: 'bot7', team: 'red', skill: 1, position: new THREE.Vector3(0, 0, 0), isDead: false };
  const east = { name: 'e', team: 'blue', isDead: false, position: new THREE.Vector3(12, 4.5, 0) };
  const west = { name: 'w', team: 'blue', isDead: false, position: new THREE.Vector3(-12, 0, 0) };
  game.bots = [bot, east, west];

  const aims = game.findBotGrenadeAims(bot);
  assert.equal(aims.length, 2, 'both covered bodies are candidates');
  assert.ok(Math.abs(aims[0].x - 12) < 1e-6, 'the nearest body is tried first');

  assert.equal(game.throwBotGrenade(bot, aims[0]), false, 'the blocked lob is refused');
  assert.equal(game.throwBotGrenade(bot, aims[1]), true, 'the repositioned throw goes');
  assert.equal(game.localGrenades.length, 1, 'one frag leaves the hand');
  assert.ok(game.localGrenades[0].velocity.x < 0, 'and it flies at the body the bot can actually reach');
});

test('a bot throw spawns its own round with an arc', () => {
  const game = harness({
    world: { getGroundHeight: () => 0, raycast: () => null },
  });
  const bot = {
    name: 'bot7', team: 'red', skill: 1,
    position: new THREE.Vector3(0, 0, 0), isDead: false,
  };
  assert.equal(game.throwBotGrenade(bot, new THREE.Vector3(0, 0, -12)), true);
  assert.equal(game.localGrenades.length, 1);
  assert.equal(game.localGrenades[0].owner, 'bot7');
  assert.equal(game.localGrenades[0].team, 'red');
  assert.ok(game.localGrenades[0].velocity.y > 0);
  assert.ok(Math.abs(game.localGrenades[0].velocity.z) > 0);
});

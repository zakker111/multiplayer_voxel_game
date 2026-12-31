// Gameplay feel regressions: frame-rate independent camera decay, buffered and
// forgiving jumps, same-slot weapon reselects, own / remote reload timing,
// footstep grounding on hilly terrain, bot footsteps, real centred iron sights
// and the HUD having no red reticle or enemy target box.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
// Player reads window.innerWidth in its constructor; the bundles load after this.
globalThis.window = { innerWidth: 1280, innerHeight: 720 };
const { Game, IRON_SIGHTS, ironSightAdsPosition } = require('../dist/tests/gameRound.cjs');
const THREE = require('three');
const { Player, VoxelWorld } = require('../dist/tests/player.cjs');
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const { ServerBot } = require('../dist/tests/serverBot.cjs');
const sharedLayout = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
sharedLayout.applyWorldSize(sharedLayout.DEFAULT_WORLD_SIZE);
const { WEAPONS, GROUND_LEVEL } = sharedLayout;

function serverWithPlayers() {
  const game = new ServerGame();
  const inboxA = [];
  const inboxB = [];
  const aId = game.addPlayer({ send: (d) => inboxA.push(JSON.parse(d)), readyState: 1 }, '127.0.0.1');
  const bId = game.addPlayer({ send: (d) => inboxB.push(JSON.parse(d)), readyState: 1 }, '127.0.0.1');
  game.handleMessage(aId, { type: 'join', team: 'blue', name: 'A' });
  game.handleMessage(bId, { type: 'join', team: 'red', name: 'B' });
  return { game, aId, bId, a: game.players.get(aId), b: game.players.get(bId), inboxA, inboxB };
}

test('camera decay has the same timing at 30 fps and 60 fps', () => {
  const world = new VoxelWorld();
  const slow = new Player(world);
  const fast = new Player(world);
  for (const player of [slow, fast]) {
    player.isGrounded = false;
    player.velocity.set(0, 0, 0);
    player.cameraShake = 0.6;
    player.landingImpact = 0.12;
    player.headBobIntensity = 0.05;
    player.weaponSwayX = 0.04;
    player.weaponSwayY = -0.03;
  }
  for (let i = 0; i < 60; i++) fast.updateCamera(1 / 60);
  for (let i = 0; i < 30; i++) slow.updateCamera(1 / 30);

  for (const field of ['cameraShake', 'landingImpact', 'headBobIntensity', 'weaponSwayX', 'weaponSwayY']) {
    assert.ok(
      Math.abs(fast[field] - slow[field]) < 1e-9,
      `${field} must decay by wall time, got ${fast[field]} at 60 fps and ${slow[field]} at 30 fps`,
    );
  }
  assert.ok(fast.cameraShake < 0.6, 'the decay is actually applied');
});

test('jump ignores key repeat, buffers an early press, and keeps a coyote window', () => {
  const world = new VoxelWorld();
  const player = new Player(world);
  const groundY = world.getGroundHeight(0, 0);
  player.position.set(0, groundY, 0);
  let jumps = 0;
  player.onJump = () => { jumps++; };
  player.update(1 / 60);
  assert.equal(player.isGrounded, true);

  // A held Space key sends repeats; none may jump or queue a jump.
  player.handleKeyDown('Space', true);
  assert.equal(jumps, 0, 'key repeat must not jump');
  assert.equal(player.velocity.y, 0);

  player.handleKeyDown('Space', false);
  player.handleKeyUp('Space');
  assert.equal(jumps, 1, 'a fresh press jumps');
  assert.ok(player.velocity.y > 0);
  for (let i = 0; i < 120 && !player.isGrounded; i++) player.update(1 / 60);
  assert.equal(player.isGrounded, true, 'the player lands again');

  // Second jump: press just before touchdown and check it fires on landing.
  player.handleKeyDown('Space', false);
  player.handleKeyUp('Space');
  assert.equal(jumps, 2);
  let armed = false;
  for (let i = 0; i < 120; i++) {
    player.update(1 / 60);
    if (player.velocity.y < -1 && player.position.y < groundY + 0.35) { armed = true; break; }
  }
  assert.ok(armed, 'the falling player got close to the ground');
  assert.equal(player.isGrounded, false, 'the early press happens in the air');
  player.handleKeyDown('Space', false);
  player.handleKeyUp('Space');
  assert.equal(jumps, 2, 'an air press waits for the landing instead of double jumping');
  let bufferedJumped = false;
  for (let i = 0; i < 20; i++) {
    player.update(1 / 60);
    if (jumps === 3 && player.velocity.y > 0) { bufferedJumped = true; break; }
  }
  assert.equal(bufferedJumped, true, 'the buffered press jumps as soon as the feet touch');
  for (let i = 0; i < 120 && !player.isGrounded; i++) player.update(1 / 60);

  // Coyote time: leave the ground without jumping, then press Space.
  player.position.y += 2;
  player.velocity.set(0, 0, 0);
  player.update(1 / 60);
  assert.equal(player.isGrounded, false, 'the body is in the air after the ledge');
  player.handleKeyDown('Space', false);
  player.handleKeyUp('Space');
  assert.equal(jumps, 4, 'a press inside the coyote window still launches');
  assert.ok(player.velocity.y > 0);
});

test('pressing the equipped slot does not cancel a reload, ADS, or the sound cue', () => {
  const game = Object.create(Game.prototype);
  let switches = 0;
  let switchSounds = 0;
  Object.assign(game, {
    devMode: false,
    equipment: 'rifle',
    ammoReserve: 0,
    isAiming: true,
    player: { isDead: false, isAiming: true },
    weapons: { rifle: { isReloading: true }, smg: { isReloading: false } },
    switchWeaponModel() { switches++; },
    sounds: { weaponSwitch() { switchSounds++; } },
  });

  assert.equal(game.selectEquipmentBySlot('Digit1'), true);
  game.changeEquipment('rifle');
  assert.equal(switches, 0, 'the same slot must not rebuild the weapon model');
  assert.equal(switchSounds, 0, 'the same slot must not play a switch sound');
  assert.equal(game.weapons.rifle.isReloading, true, 'reload keeps running');
  assert.equal(game.isAiming, true, 'ADS stays up');
  assert.equal(game.player.isAiming, true);

  assert.equal(game.selectEquipmentBySlot('Digit2'), true);
  assert.equal(game.equipment, 'smg');
  assert.equal(switches, 1, 'a real switch swaps the model once');
  assert.equal(switchSounds, 1, 'a real switch plays the cue');
  assert.equal(game.isAiming, false, 'a real switch lowers ADS');
  assert.equal(game.player.isAiming, false);
  assert.equal(game.selectEquipmentBySlot('Digit9'), false);
});

function reloadGame({ dead = false, pingMs = 0 } = {}) {
  const game = Object.create(Game.prototype);
  const sent = { reloads: 0, sounds: 0 };
  Object.assign(game, {
    gameMode: 'online',
    devMode: false,
    isSpectating: false,
    equipment: 'rifle',
    ammoReserve: 30,
    isReloadAnimating: false,
    reloadAnimationTime: 0,
    reloadAnimationDuration: 0,
    player: { isDead: dead, isAiming: false },
    weapons: {
      rifle: {
        magazineSize: WEAPONS.rifle.magazineSize,
        currentAmmo: 4,
        isReloading: false,
        reloadTime: WEAPONS.rifle.reloadTime,
      },
    },
    latency: { read: () => pingMs },
    networkClient: { isConnected: () => true, sendReload() { sent.reloads++; } },
    sounds: { reload() { sent.sounds++; } },
    benchMeters: () => null,
    showMessage() {},
  });
  return { game, sent };
}

test('online reload HUD waits for the server half round trip, and the dead cannot reload', () => {
  const { game, sent } = reloadGame({ pingMs: 200 });
  game.isAiming = true;
  game.player.isAiming = true;
  game.startReload();
  assert.equal(game.weapons.rifle.isReloading, true);
  assert.equal(game.isAiming, false, 'a reload lowers the iron sights');
  assert.equal(game.player.isAiming, false, 'player look sensitivity leaves ADS with the reload');
  assert.equal(game.isReloadAnimating, true);
  assert.ok(
    Math.abs(game.reloadAnimationDuration - (WEAPONS.rifle.reloadTime + 0.1)) < 1e-9,
    `half of a 200 ms ping stretches the ${WEAPONS.rifle.reloadTime}s reload; got ${game.reloadAnimationDuration}`,
  );
  assert.equal(sent.reloads, 1);
  assert.equal(sent.sounds, 1);

  const slow = reloadGame({ pingMs: 5000 });
  slow.game.startReload();
  assert.ok(
    Math.abs(slow.game.reloadAnimationDuration - (WEAPONS.rifle.reloadTime + 0.25)) < 1e-9,
    'a huge ping only stretches the HUD by the 0.25 s cap',
  );

  const dead = reloadGame({ dead: true });
  dead.game.startReload();
  assert.equal(dead.game.weapons.rifle.isReloading, false, 'a dead player cannot start a reload');
  assert.equal(dead.game.isReloadAnimating, false);
  assert.equal(dead.sent.reloads, 0);
  assert.equal(dead.sent.sounds, 0);
});

test('a walking player is heard on raised terrain, not only near the base height', () => {
  const { game, aId, a, inboxB } = serverWithPlayers();
  // (6, 0) is a hill: the client's feet report 9.5 (top block + 0.5), 1.5 m
  // above GROUND_LEVEL. The old fixed-height check called this airborne.
  const y = game.world.getGroundHeight(6, 0) - 0.5;
  assert.ok(Math.abs(y - GROUND_LEVEL) > 1, `test spot must be raised, got y=${y}`);
  a.position = { x: 6, y, z: 0 };
  game.handleMessage(aId, {
    type: 'playerInput',
    input: { moveX: 1, moveZ: 0, jump: false, crouch: false, sprint: false, yaw: 0, pitch: 0 },
  });
  for (let elapsed = 0; elapsed < 0.6; elapsed += 0.05) game.update(0.05);
  const step = inboxB.find((m) => m.type === 'footstep' && m.playerId === aId);
  assert.ok(step, 'a player walking on a hill must emit footsteps for other clients');
  assert.ok(
    step.position && Math.abs(step.position.x - a.position.x) < 0.001 && Math.abs(step.position.z - a.position.z) < 0.001,
    'the step carries the walker position so listeners can pan and fade it',
  );
});

test('dead, spectating and manning players make no server footsteps', () => {
  const { game, aId, inboxB } = serverWithPlayers();
  const a = game.players.get(aId);
  const y = game.world.getGroundHeight(0, 0) - 0.5;
  a.position = { x: 0.2, y, z: 0.2 };
  const walkInput = {
    moveX: 1, moveZ: 0, jump: false, crouch: false, sprint: false, yaw: 0, pitch: 0,
    position: { x: 0.2, y, z: 0.2 },
  };
  game.handleMessage(aId, { type: 'playerInput', input: walkInput });
  for (let i = 0; i < 24; i++) game.update(0.05);
  assert.ok(inboxB.some((m) => m.type === 'footstep' && m.playerId === aId), 'the walking player is audible first');

  inboxB.length = 0;
  a.isDead = true;
  a.hp = 0;
  for (let i = 0; i < 40; i++) game.update(0.05);
  assert.equal(
    inboxB.some((m) => m.type === 'footstep' && m.playerId === aId),
    false,
    'a dead body with stale move input makes no footsteps',
  );

  inboxB.length = 0;
  a.isDead = false;
  a.isSpectating = true;
  for (let i = 0; i < 40; i++) game.update(0.05);
  assert.equal(
    inboxB.some((m) => m.type === 'footstep' && m.playerId === aId),
    false,
    'a spectator makes no footsteps',
  );

  inboxB.length = 0;
  a.isSpectating = false;
  game.emplacements.set('nest-1', {
    id: 'nest-1', kind: 'mgNest', team: 'blue', gunnerId: aId, wreck: false,
    position: { x: 0, y: 0, z: 0 }, yaw: 0, baseYaw: 0,
  });
  for (let i = 0; i < 40; i++) game.update(0.05);
  assert.equal(
    inboxB.some((m) => m.type === 'footstep' && m.playerId === aId),
    false,
    'a gunner whose body is owned by a nest makes no footsteps',
  );
});

test('a shot at the end of a reload lands before the next server tick', () => {
  const { game, aId, a: player } = serverWithPlayers();
  player.currentAmmo = 0;
  player.reserveAmmo = 10;
  player.isReloading = true;
  player.reloadStartTime = Date.now() / 1000; // reload has only just begun
  game.lastShootTime.set(aId, 0);
  const origin = { x: player.position.x, y: player.position.y + 1.6, z: player.position.z };
  const direction = { x: 0, y: 0, z: 1 };

  game.handleShoot(aId, origin, direction);
  assert.equal(player.isReloading, true, 'a mid-reload shot is still refused');
  assert.equal(player.currentAmmo, 0, 'and costs nothing');

  // The reload timer has now elapsed, but no 20 Hz tick ran updateReload yet.
  player.reloadStartTime = Date.now() / 1000 - player.reloadTime - 0.01;
  game.lastShootTime.set(aId, 0);
  game.handleShoot(aId, origin, direction);
  assert.equal(player.isReloading, false, 'the elapsed reload completes when the shot is handled');
  assert.equal(player.currentAmmo, WEAPONS.rifle.magazineSize - 1, 'the shot uses a round from the fresh magazine');
  assert.equal(player.reserveAmmo, 0, 'the pouch paid for the reload');
});

test('walking acceleration reaches the same speed at 30 fps and 60 fps', () => {
  const world = new VoxelWorld();
  const slow = new Player(world);
  const fast = new Player(world);
  for (const player of [slow, fast]) {
    player.position.set(0, world.getGroundHeight(0, 0), 0);
    player.yaw = 0; // forward is -Z, flat along x = 0
    player.update(1 / 60);
    player.velocity.set(0, 0, 0);
    player.handleKeyDown('KeyW');
  }
  for (let i = 0; i < 15; i++) slow.update(1 / 30);
  for (let i = 0; i < 30; i++) fast.update(1 / 60);
  assert.ok(fast.velocity.z < -3, 'the player built up real walking speed');
  assert.ok(
    Math.abs(slow.velocity.z - fast.velocity.z) < 1e-6,
    `acceleration must not depend on frame rate: 30 fps ${slow.velocity.z} vs 60 fps ${fast.velocity.z}`,
  );
});

test('a newly added remote body starts facing its server yaw without spinning', () => {
  const game = Object.create(Game.prototype);
  const mesh = { position: { set() {} }, rotation: { x: 0, y: 0, z: 0 }, add() {} };
  Object.assign(game, {
    scene: { add() {} },
    remotePlayers: new Map(),
    createBotMesh: () => ({ group: mesh }),
    createNameTag: () => ({ anchor: { position: {} } }),
    remoteBodyOutOfRange: () => false,
    showMessage() {},
  });
  game.addRemotePlayer('p1', {
    team: 'red',
    name: 'Scout',
    position: { x: 1, y: 9, z: 2 },
    rotation: { yaw: Math.PI },
    isDead: false,
  });
  const remote = game.remotePlayers.get('p1');
  assert.ok(remote, 'the remote body was added');
  assert.equal(remote.mesh.rotation.y, Math.PI, 'the fresh mesh starts at the server yaw, not 0');
  assert.equal(remote.targetRotation.y, Math.PI);
});

test('local footsteps play on cadence and stay silent while dead or airborne', () => {
  const game = Object.create(Game.prototype);
  const calls = [];
  Object.assign(game, {
    localFootstepTimer: 0,
    isSpectating: false,
    drivingJeepId: null,
    ridingJeepId: null,
    mountedEmplacementId: null,
    player: {
      isDead: false,
      isGrounded: true,
      isSprinting: false,
      isCrouching: false,
      velocity: { x: 4, y: 0, z: 0 },
    },
    sounds: {
      playFootstepRemote(volume, pitch, pan) {
        calls.push({ volume, pitch, pan });
      },
    },
  });

  game.updateLocalFootsteps(1 / 60);
  assert.equal(calls.length, 1, 'a walking grounded player takes a step');
  assert.equal(calls[0].pan, 0, 'own footsteps are centred');
  assert.ok(calls[0].volume > 0 && calls[0].volume <= 1);

  game.updateLocalFootsteps(0.49);
  assert.equal(calls.length, 1, 'the next step waits for the 0.5 s interval');
  game.updateLocalFootsteps(0.02);
  assert.equal(calls.length, 2, 'the next step fires after the interval');

  game.player.isDead = true;
  game.localFootstepTimer = 0;
  game.updateLocalFootsteps(1 / 60);
  assert.equal(calls.length, 2, 'no footsteps while dead');

  game.player.isDead = false;
  game.player.isGrounded = false;
  game.localFootstepTimer = 0;
  game.updateLocalFootsteps(1 / 60);
  assert.equal(calls.length, 2, 'no footsteps in the air');
});

test('crouching eases the camera height instead of snapping', () => {
  const world = new VoxelWorld();
  const player = new Player(world);
  player.position.set(0, world.getGroundHeight(0, 0), 0);
  player.update(1 / 60);
  const standing = player.camera.position.y - player.position.y;

  player.handleKeyDown('KeyC');
  player.handleKeyUp('KeyC');
  player.update(1 / 60);
  const firstFrame = player.camera.position.y - player.position.y;
  assert.ok(firstFrame < standing - 0.01, 'the camera starts moving down on the first frame');
  assert.ok(firstFrame > standing - 0.425 + 0.1, 'the camera must not snap down in one frame');
  assert.ok(
    Math.abs(player.getEyePosition().y - (player.position.y + firstFrame)) < 1e-9,
    'the aim-ray eye follows the eased camera height, not the instant target',
  );

  for (let i = 0; i < 30; i++) player.update(1 / 60);
  const crouched = player.camera.position.y - player.position.y;
  assert.ok(Math.abs(crouched - 1.2 * 0.85) < 0.02, `the camera settles at crouch height, got ${crouched}`);

  player.handleKeyDown('KeyC');
  player.handleKeyUp('KeyC');
  for (let i = 0; i < 30; i++) player.update(1 / 60);
  assert.ok(
    Math.abs(player.camera.position.y - player.position.y - standing) < 0.02,
    'standing back up returns to the full eye height',
  );

  player.respawn('blue');
  player.updateCamera(1 / 60);
  assert.ok(
    Math.abs(player.camera.position.y - player.position.y - player.height * 0.85) < 1e-6,
    'a respawn starts at full standing height, never mid-ease',
  );
});

test('the jump arc is crisp and still clears a one-block step', () => {
  const world = new VoxelWorld();
  const player = new Player(world);
  const groundY = world.getGroundHeight(0, 0);
  player.position.set(0, groundY, 0);
  player.update(1 / 60);
  player.handleKeyDown('Space');
  player.handleKeyUp('Space');
  let peak = player.position.y;
  let airFrames = 0;
  for (let i = 0; i < 120; i++) {
    player.update(1 / 60);
    peak = Math.max(peak, player.position.y);
    if (!player.isGrounded) airFrames++;
    else if (airFrames > 0) break;
  }
  const airSeconds = airFrames / 60;
  const height = peak - groundY;
  assert.ok(airSeconds > 0.55 && airSeconds < 0.75, `jump airtime should be crisp, got ${airSeconds.toFixed(2)} s`);
  assert.ok(height > 1.05 && height < 1.4, `jump should clear one block without floating, got ${height.toFixed(2)} m`);
});

test('remote footsteps pan by direction and fade with distance', () => {
  const game = Object.create(Game.prototype);
  const calls = [];
  Object.assign(game, {
    player: { position: { x: 0, y: 9, z: 0 }, yaw: 0 },
    sounds: {
      playFootstepRemote(volume, pitch, pan) {
        calls.push({ volume, pitch, pan });
      },
    },
  });
  game.playRemoteFootstep({ volume: 0.8, pitch: 1, position: { x: 5, y: 9, z: 0 } });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].pan > 0.99, `a step to the right pans right, got ${calls[0].pan}`);
  assert.ok(Math.abs(calls[0].volume - 0.8 * (1 - 5 / 40) ** 2) < 1e-9, 'volume fades with distance');

  game.playRemoteFootstep({ volume: 0.8, pitch: 1, position: { x: -5, y: 9, z: 0 } });
  assert.ok(calls[1].pan < -0.99, `a step to the left pans left, got ${calls[1].pan}`);

  game.playRemoteFootstep({ volume: 0.8, pitch: 1, position: { x: 0, y: 9, z: -5 } });
  assert.ok(Math.abs(calls[2].pan) < 1e-9, 'a step straight ahead is centred');

  game.playRemoteFootstep({ volume: 0.8, pitch: 1, position: { x: 0, y: 9, z: -80 } });
  assert.equal(calls.length, 3, 'steps past the audible range are silent');

  game.playRemoteFootstep({ volume: 0.4, pitch: 1 });
  assert.equal(calls.length, 4, 'a frame without a position still plays centred');
  assert.equal(calls[3].pan, 0);
  assert.equal(calls[3].volume, 0.4);
});

test('a client-sent footstep is relayed with the walker position and clamped values', () => {
  const { game, aId, a, inboxB } = serverWithPlayers();
  a.position = { x: 3, y: GROUND_LEVEL, z: -4 };
  game.handleMessage(aId, { type: 'footstep', volume: 5, pitch: 0.1 });
  const step = inboxB.find((m) => m.type === 'footstep' && m.playerId === aId);
  assert.ok(step, 'the other team hears the step');
  assert.deepEqual(step.position, { x: 3, y: GROUND_LEVEL, z: -4 });
  assert.equal(step.volume, 1, 'a crafted loud step is clamped');
  assert.equal(step.pitch, 0.5, 'a crafted low pitch is clamped');

  const before = inboxB.filter((m) => m.type === 'footstep' && m.playerId === aId).length;
  a.isDead = true;
  game.handleMessage(aId, { type: 'footstep', volume: 0.3, pitch: 1 });
  a.isDead = false;
  a.isSpectating = true;
  game.handleMessage(aId, { type: 'footstep', volume: 0.3, pitch: 1 });
  a.isSpectating = false;
  assert.equal(
    inboxB.filter((m) => m.type === 'footstep' && m.playerId === aId).length,
    before,
    'legacy footstep frames from a dead body or spectator are dropped',
  );
});

test('crouch plus sprint is a quiet crouch-walk on the server, not a loud sprint', () => {
  const { game, aId, inboxB } = serverWithPlayers();
  const a = game.players.get(aId);
  const y = game.world.getGroundHeight(0, 0) - 0.5;
  const pos = { x: 0.2, y, z: 0.2 };
  a.position = { ...pos };
  game.handleMessage(aId, {
    type: 'playerInput',
    input: {
      moveX: 1, moveZ: 0, jump: false, crouch: true, sprint: true, yaw: 0, pitch: 0, position: pos,
    },
  });
  assert.equal(a.isCrouching, true);
  assert.equal(a.isSprinting, false, 'crouch wins over the sprint key');
  // 2.0 s of crouch-walking at 20 Hz: 0.75 s cadence gives 2 steps, not 6.
  for (let i = 0; i < 40; i++) game.update(0.05);
  const steps = inboxB.filter((m) => m.type === 'footstep' && m.playerId === aId);
  assert.equal(steps.length, 2, `crouch-walk cadence should give 2 steps in 2 s, got ${steps.length}`);
  for (const step of steps) assert.equal(step.volume, 0.15, 'a crouch-walking player is quiet');
});

test('right-click cannot raise the sights again while the gun is reloading', () => {
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    helpOpen: false,
    tankSeatState: () => null,
    drivingJeepId: null,
    mountedEmplacementId: null,
    blueprintIndex: null,
    isSpectating: false,
    equipment: 'rifle',
    weapons: { rifle: { isReloading: true } },
    isReloadAnimating: true,
    isAiming: false,
    isRightDown: false,
    isMouseDown: false,
    player: { isAiming: false },
  });
  const rightClick = { button: 2 };
  Game.prototype.onMouseDown.call(game, rightClick);
  assert.equal(game.isAiming, false, 'a reload keeps the sights down');
  assert.equal(game.player.isAiming, false);

  game.weapons.rifle.isReloading = false;
  game.isReloadAnimating = false;
  Game.prototype.onMouseDown.call(game, rightClick);
  assert.equal(game.isAiming, true, 'after the reload the sights toggle again');
  assert.equal(game.player.isAiming, true);
});

test('offline bots make panned, fading footsteps near the player and stay silent far away', () => {
  const game = Object.create(Game.prototype);
  const calls = [];
  Object.assign(game, {
    player: { position: { x: 0, z: 0 }, yaw: 0 },
    sounds: {
      playFootstepRemote(volume, pitch, pan) {
        calls.push({ volume, pitch, pan });
      },
    },
    bots: [
      { name: 'near', position: { x: 4, y: 9, z: 0 }, velocity: { x: 3, z: 0 }, grounded: true, isDead: false, isCrouching: false, footstepTimer: 0, mesh: { visible: true } },
      { name: 'crouched', position: { x: -4, y: 9, z: 0 }, velocity: { x: -2, z: 0 }, grounded: true, isDead: false, isCrouching: true, footstepTimer: 0, mesh: { visible: true } },
      { name: 'far', position: { x: 100, y: 9, z: 0 }, velocity: { x: 3, z: 0 }, grounded: true, isDead: false, isCrouching: false, footstepTimer: 0, mesh: { visible: true } },
      { name: 'dead', position: { x: 2, y: 9, z: 0 }, velocity: { x: 3, z: 0 }, grounded: true, isDead: true, isCrouching: false, footstepTimer: 0, mesh: { visible: true } },
      { name: 'still', position: { x: 2, y: 9, z: 2 }, velocity: { x: 0, z: 0 }, grounded: true, isDead: false, isCrouching: false, footstepTimer: 0, mesh: { visible: true } },
      { name: 'riding', position: { x: 2, y: 9, z: -2 }, velocity: { x: 8, z: 0 }, grounded: true, isDead: false, isCrouching: false, footstepTimer: 0, mesh: { visible: false } },
    ],
  });
  game.updateLocalBotFootsteps(1 / 60);
  assert.equal(calls.length, 2, 'only moving, visible, near walkers step');
  const near = calls.find((c) => c.pan > 0);
  const crouched = calls.find((c) => c.pan < 0);
  assert.ok(near && Math.abs(near.pan - 1) < 1e-9, 'a bot to the right pans right');
  assert.ok(Math.abs(near.volume - 0.3 * (1 - 4 / 40) ** 2) < 1e-9, 'a bot step fades with distance');
  assert.ok(crouched && Math.abs(crouched.volume - 0.15 * (1 - 4 / 40) ** 2) < 1e-9, 'a crouched bot steps quieter');
  assert.equal(game.bots[0].footstepTimer, 0.5);
  assert.equal(game.bots[1].footstepTimer, 0.75);

  game.updateLocalBotFootsteps(0.1);
  assert.equal(calls.length, 2, 'the step cadence throttles the next step');
  game.updateLocalBotFootsteps(0.45);
  assert.equal(calls.length, 3, 'the walking bot steps again after 0.5 s');
  game.updateLocalBotFootsteps(0.25);
  assert.equal(calls.length, 4, 'the slow crouched cadence steps at 0.75 s');
});

test('server bot footsteps come from real movement, not stale velocity', () => {
  const bot = new ServerBot('bot-walker', { x: 2, y: GROUND_LEVEL, z: 3 }, 'red', 'Walker');
  bot.isGrounded = true;
  bot.isCrouching = false;
  const messages = [];
  const stub = Object.create(ServerGame.prototype);
  let t = 0;
  Object.assign(stub, {
    world: { serverTime: 0 },
    players: new Map([[bot.id, bot]]),
    jeepOf: () => null,
    broadcastExcept: (exceptId, msg) => messages.push({ exceptId, msg }),
  });
  const ctx = { guns: { manned: () => null } };
  const tick = () => {
    t = Math.round((t + 0.05) * 1000) / 1000;
    stub.world.serverTime = t;
    stub.broadcastBotFootsteps(ctx);
  };
  const move = (dx, dz) => {
    bot.position = { ...bot.position, x: bot.position.x + dx, z: bot.position.z + dz };
    tick();
  };

  // Establish the position baseline: one tick of movement is not a step yet.
  stub.broadcastBotFootsteps(ctx);
  assert.equal(messages.length, 0, 'the first sample only establishes the baseline');

  // Walking at 3 m/s (0.15 m per 0.05 s tick): one step after 0.5 s.
  for (let i = 0; i < 12; i++) move(0.15, 0);
  assert.equal(messages.length, 1, 'a walking bot steps at the 0.5 s cadence');
  assert.equal(messages[0].exceptId, bot.id);
  assert.equal(messages[0].msg.type, 'footstep');
  assert.equal(messages[0].msg.playerId, bot.id);
  assert.equal(messages[0].msg.position.y, GROUND_LEVEL);
  assert.equal(messages[0].msg.position.z, 3);
  assert.ok(
    Math.abs(messages[0].msg.position.x - 3.5) < 1e-9,
    'the step carries where the bot stood when it stepped (3.5 m after 10 ticks)',
  );
  assert.equal(messages[0].msg.volume, 0.3);
  assert.ok(messages[0].msg.pitch >= 0.9 && messages[0].msg.pitch <= 1.1);

  // A logistics miner or builder keeps a stale command velocity while parked
  // at its voxel: no displacement must mean no footsteps.
  bot.velocity = { x: 4, y: 0, z: 0 };
  for (let i = 0; i < 30; i++) tick();
  assert.equal(messages.length, 1, 'a stationary bot with stale velocity stays silent');

  // Walk again: the throttle expired during the silence, so one moving tick steps.
  move(0, 0.15);
  assert.equal(messages.length, 2, 'walking resumes after the silence');

  // Crouched walking: 0.75 s cadence and 0.15 volume.
  bot.isCrouching = true;
  for (let i = 0; i < 14; i++) move(0.15, 0);
  assert.equal(messages.length, 2, 'the crouched 0.75 s cadence holds for 0.7 s');
  move(0.15, 0);
  assert.equal(messages.length, 3, 'the crouched step lands at 0.75 s');
  assert.equal(messages[2].msg.volume, 0.15, 'a crouched bot steps quieter');

  // Dead bots stay silent even while their position changes.
  bot.isCrouching = false;
  bot.isDead = true;
  for (let i = 0; i < 20; i++) move(0.15, 0);
  assert.equal(messages.length, 3, 'a dead bot is silent');
  bot.isDead = false;
  for (let i = 0; i < 20; i++) move(0.15, 0);
  assert.ok(messages.length > 3, 'a live walking bot is heard again');

  // A bot manning a gun stays silent even while the sample moves.
  const beforeGun = messages.length;
  for (let i = 0; i < 20; i++) {
    bot.position = { ...bot.position, x: bot.position.x + 0.15 };
    t = Math.round((t + 0.05) * 1000) / 1000;
    stub.world.serverTime = t;
    stub.broadcastBotFootsteps({ guns: { manned: () => ({}) } });
  }
  assert.equal(messages.length, beforeGun, 'a bot manning a gun is silent');
});

function meshBounds(object) {
  object.updateWorldMatrix(true, true);
  const bounds = new THREE.Box3();
  const part = new THREE.Box3();
  object.traverse((child) => {
    if (!child.isMesh) return;
    child.geometry.computeBoundingBox();
    part.copy(child.geometry.boundingBox).applyMatrix4(child.matrixWorld);
    bounds.union(part);
  });
  return bounds;
}

test('both first-person guns have real iron sights centred on the aim ray', () => {
  const game = Object.create(Game.prototype);
  game.weaponModels = new Map();
  game.hipPosition = new THREE.Vector3(0.28, -0.28, -0.55);
  Game.prototype.createWeaponModels.call(game);

  for (const gun of ['rifle', 'smg']) {
    const model = game.weaponModels.get(gun);
    assert.ok(model, `${gun} has a first-person model`);
    const ads = ironSightAdsPosition(gun);
    const spec = IRON_SIGHTS[gun];
    assert.equal(ads.x, 0, 'ADS keeps the gun centred left-right');
    assert.ok(Math.abs(ads.y + spec.sightY) < 1e-9, `${gun} ADS puts its sight line on the camera axis`);
    assert.ok(Math.abs(ads.z + spec.adsDistance) < 1e-9, 'ADS sits the gun in front of the eye at the sight distance');
    model.position.set(ads.x, ads.y, ads.z);

    const post = model.getObjectByName(`${gun}FrontPost`);
    assert.ok(post, `${gun} has a front sight post`);
    const postBox = meshBounds(post);
    assert.ok(Math.abs(postBox.max.y) < 1e-6, `${gun} front post tip sits on the aim line (got ${postBox.max.y})`);
    assert.ok(Math.abs((postBox.min.x + postBox.max.x) / 2) < 1e-6, `${gun} front post is centred`);

    if (gun === 'rifle') {
      const left = model.getObjectByName('rifleRearSightLeft');
      const right = model.getObjectByName('rifleRearSightRight');
      assert.ok(left && right, 'the rifle has a two-ear rear notch');
      const leftBox = meshBounds(left);
      const rightBox = meshBounds(right);
      assert.ok(
        Math.abs(leftBox.max.y) < 1e-6 && Math.abs(rightBox.max.y) < 1e-6,
        'rear notch ear tops line up with the front post tip',
      );
      assert.ok(leftBox.max.x < -0.005 && rightBox.min.x > 0.005, 'the rear notch stays open around the front post');
      assert.ok(Math.abs(leftBox.max.x + rightBox.min.x) < 1e-6, 'the rear notch is centred');
      assert.ok(
        rightBox.max.x - leftBox.min.x > postBox.max.x - postBox.min.x,
        'the rear notch is wider than the post',
      );
    } else {
      const ring = model.getObjectByName('smgRearSightRing');
      assert.ok(ring, 'the SMG has a rear peep ring');
      const ringBox = meshBounds(ring);
      assert.ok(Math.abs((ringBox.min.y + ringBox.max.y) / 2) < 1e-6, 'the SMG peep ring is centred on the aim line');
      assert.ok(Math.abs((ringBox.min.x + ringBox.max.x) / 2) < 1e-6, 'the SMG peep ring is centred left-right');
      assert.ok(ringBox.max.x - ringBox.min.x > 0.04, 'the SMG rear sight is an open ring, not a dot');
    }

    const whole = meshBounds(model);
    assert.ok(whole.max.z < -0.1, `${gun} aimed model stays in front of the camera near plane (got ${whole.max.z})`);
  }
});

test('the aiming view uses the iron sights, with no red reticle or enemy target box', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const gameSource = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
  assert.ok(!/High-precision ADS reticle/.test(app), 'the old HUD ADS reticle is gone');
  assert.ok(!/targetInfo/.test(app), 'no enemy target box or red reticle tint is rendered');
  assert.ok(!/targetInfo/.test(gameSource), 'the target-under-crosshair scan is gone');
  assert.ok(/Hipfire crosshair only/.test(app), 'the hipfire crosshair stays');
  assert.ok(/Right-click: iron sights/.test(app), 'the HUD tells the player how to raise the iron sights');
});

test('each gun blends toward its own iron sights', () => {
  const pose = Object.create(Game.prototype);
  pose.hipPosition = new THREE.Vector3(0.28, -0.28, -0.55);
  pose.adsPositions = { rifle: ironSightAdsPosition('rifle'), smg: ironSightAdsPosition('smg') };
  pose.player = { isAiming: false };
  pose.equipment = 'rifle';
  pose.isAiming = false;
  assert.equal(Game.prototype.weaponTargetPosition.call(pose), pose.hipPosition, 'hip pose while not aiming');

  Game.prototype.setAiming.call(pose, true);
  assert.equal(pose.isAiming, true);
  assert.equal(pose.player.isAiming, true, 'the player aim flag follows the game aim flag');
  assert.equal(Game.prototype.weaponTargetPosition.call(pose), pose.adsPositions.rifle, 'rifle aims through its own sights');

  pose.equipment = 'smg';
  assert.equal(Game.prototype.weaponTargetPosition.call(pose), pose.adsPositions.smg, 'SMG aims through its own sights');
  assert.notDeepEqual(pose.adsPositions.rifle.toArray(), pose.adsPositions.smg.toArray(), 'the two guns use separate ADS poses');
});

test('manning a nest or boarding a jeep lowers the iron sights', () => {
  const nestGame = Object.create(Game.prototype);
  nestGame.player = {
    position: new THREE.Vector3(0, 0, 0),
    velocity: new THREE.Vector3(),
    carryingFlag: false,
    yaw: 0.4,
    pitch: 0.1,
    updateCamera() {},
  };
  nestGame.playerTeam = 'blue';
  nestGame.localPlayerId = 'p1';
  nestGame.drivingJeepId = null;
  nestGame.localEmplacements = [];
  nestGame.mountedEmplacementId = null;
  nestGame.weaponContainer = { visible: true };
  nestGame.isAiming = true;
  nestGame.player.isAiming = true;
  nestGame.cancelBlueprint = () => {};
  nestGame.applyEmplacements = () => {};
  nestGame.showMessage = () => {};
  const nest = {
    id: 'nest-1', kind: 'mgNest', team: 'blue', wreck: false, gunnerId: null,
    position: { x: 0, y: 0, z: 0 }, yaw: 0, baseYaw: 0,
  };
  Game.prototype.mountLocalEmplacement.call(nestGame, nest);
  assert.equal(nestGame.mountedEmplacementId, 'nest-1', 'the nest seat is taken');
  assert.equal(nestGame.isAiming, false, 'manning a nest lowers the sights');
  assert.equal(nestGame.player.isAiming, false, 'manning a nest clears the player aim flag too');

  const jeepGame = Object.create(Game.prototype);
  jeepGame.player = {
    position: new THREE.Vector3(0, 0, 0),
    velocity: new THREE.Vector3(),
    carryingFlag: false,
  };
  jeepGame.playerTeam = 'blue';
  jeepGame.localPlayerId = 'p1';
  jeepGame.localSeat = () => null;
  jeepGame.applyJeeps = () => {};
  jeepGame.showMessage = () => {};
  jeepGame.isAiming = true;
  jeepGame.player.isAiming = true;
  const jeep = {
    id: 'jeep-1', kind: 'jeep', team: 'blue', wreck: false,
    driverId: null, passengerId: null, speed: 0, position: { x: 1, y: 0, z: 1 },
  };
  Game.prototype.enterLocalJeep.call(jeepGame, jeep);
  assert.equal(jeep.driverId, 'p1', 'the player takes the driver seat');
  assert.equal(jeepGame.isAiming, false, 'boarding a jeep lowers the sights');
  assert.equal(jeepGame.player.isAiming, false, 'boarding a jeep clears the player aim flag too');
});

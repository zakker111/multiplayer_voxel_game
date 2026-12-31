import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const sharedLayout = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
sharedLayout.applyWorldSize(sharedLayout.DEFAULT_WORLD_SIZE);
const {
  VEHICLES, WEAPONS, jeepRoundDamage, vehicleDamageTaken,
  TANK_COST, TANK_MAX_HP, TANK_ENTER_REACH, TANK_CANNON_ROUNDS,
  TANK_MG_CLIPS, TANK_MG_CLIP_SIZE, TANK_DIRECT_CANNON_DAMAGE, TANK_DIRECT_MORTAR_DAMAGE,
  GRENADE_BLAST_DAMAGE,
  JEEP_MAX_HP, JEEP_COST, WRECK_LIFETIME_SECONDS, WORKSHOP_CAPACITY,
} = sharedLayout;
const { stepOfflineShells } = require('../dist/tests/localShells.cjs');
const { Game } = require('../dist/tests/gameRound.cjs');
process.env.SERVER_BOT_COUNT = '0';
// The server fixtures mostly run as the dev bot battle (`SERVER_DEV_MODE=1`) so
// the bot-side dev features stay on. The non-dev test unsets it to prove a
// normal match builds and boards the tank too.
process.env.SERVER_DEV_MODE = '1';

const conn = frames => ({ send: data => frames.push(JSON.parse(data)), isOpen: () => true });
const workshop = game => game.getWorkshops().blue.position;

function tankFixture() {
  const game = new ServerGame();
  const frames = [];
  const id = game.addPlayer(conn(frames));
  game.handleMessage(id, { type: 'join', team: 'blue' });
  const player = game.players.get(id);
  game.workshopIncomeRate = 0;
  game.workshopStock.blue = TANK_COST * 2;
  player.position = { ...workshop(game) };
  game.handleMessage(id, { type: 'buildVehicle', kind: 'tank' });
  const tank = [...game.jeeps.values()].find((vehicle) => vehicle.kind === 'tank');
  assert.ok(tank, 'tank built on the workshop pad');
  return { game, id, player, tank, frames };
}

test('the tank spec has one fixed cannon load and three MG clips', () => {
  assert.equal(VEHICLES.tank.kind, 'tank');
  assert.equal(VEHICLES.tank.cost, 120, 'the tank costs 120 blocks');
  assert.equal(VEHICLES.tank.maxHp, 900);
  assert.equal(VEHICLES.tank.teamLimit, 1);
  assert.equal(VEHICLES.tank.armor, 'armored');
  assert.equal(VEHICLES.tank.cannon.rounds, 10);
  assert.equal(VEHICLES.tank.cannon.arc, Math.PI / 2,
    'the cannon is limited to a quarter turn in total, 45 degrees each side');
  assert.equal(VEHICLES.tank.cannon.minPitch, -0.15, 'the barrel cannot dig into the ground');
  assert.equal(VEHICLES.tank.cannon.maxPitch, 0.85, 'and stops below the vertical');
  assert.ok(VEHICLES.tank.mg.arc > VEHICLES.tank.cannon.arc,
    'the cupola MG keeps the wider arc');
  assert.equal(VEHICLES.tank.mg.clips, 3);
  assert.equal(VEHICLES.tank.mg.clipSize, 30);
  assert.equal(TANK_COST, VEHICLES.tank.cost);
  assert.equal(TANK_MAX_HP, VEHICLES.tank.maxHp);
  assert.equal(TANK_ENTER_REACH, VEHICLES.tank.enterReach);
  assert.equal(TANK_CANNON_ROUNDS, 10);
  assert.equal(TANK_MG_CLIPS, 3);
  assert.equal(TANK_MG_CLIP_SIZE, 30);
  assert.equal(vehicleDamageTaken('tank', 'smallArms', 999), 0);
  assert.equal(vehicleDamageTaken('tank', 'grenade', 999), 0,
    'a frag is anti-personnel and stops at the armour');
  assert.equal(vehicleDamageTaken('tank', 'mortar', 90), 90);
  assert.equal(vehicleDamageTaken('tank', 'cannon', 300), 300);
  assert.equal(vehicleDamageTaken('jeep', 'smallArms', 62.5), 62.5,
    'the existing jeep stays vulnerable to rifle fire');
});

test('tank construction charges the pad, enforces one per team and persists ammo', () => {
  const { game, id, player, tank, frames } = tankFixture();
  assert.equal(tank.hp, TANK_MAX_HP);
  assert.equal(tank.cannonRounds, 10);
  assert.equal(tank.mgRounds, 90);
  assert.equal(tank.mgClips, 3);
  assert.equal(tank.turretYaw, tank.yaw);
  assert.equal(game.workshopStock.blue, TANK_COST * 2 - TANK_COST);

  player.position = { ...workshop(game) };
  game.workshopStock.blue = TANK_COST * 2; // enough for a second tank, so the limit is the refusal
  game.handleMessage(id, { type: 'buildVehicle', kind: 'tank' });
  assert.equal([...game.jeeps.values()].filter((vehicle) => vehicle.kind === 'tank').length, 1,
    'a team fields at most one live tank');
  assert.equal(game.workshopStock.blue, TANK_COST * 2, 'a refused tank costs nothing');
  assert.ok(frames.some((frame) => frame.type === 'jeepMessage' && /tank limit/i.test(frame.message)));

  const snap = game.jeepSnapshots().find((vehicle) => vehicle.id === tank.id);
  assert.equal(snap.cannonRounds, 10);
  assert.equal(snap.mgRounds, 90);
  assert.equal(snap.mgClips, 3);
  assert.ok(Number.isFinite(snap.turretYaw));
});

test('the first boarder drives and fires the cannon, the second mans the MG, a third is refused', () => {
  const { game, id, player, tank, frames } = tankFixture();
  const passengerFrames = [], thirdFrames = [];
  const passengerId = game.addPlayer(conn(passengerFrames));
  const thirdId = game.addPlayer(conn(thirdFrames));
  game.handleMessage(passengerId, { type: 'join', team: 'blue' });
  game.handleMessage(thirdId, { type: 'join', team: 'blue' });
  const passenger = game.players.get(passengerId), third = game.players.get(thirdId);

  player.position = { ...tank.position, x: tank.position.x - 4 };
  game.handleMessage(id, { type: 'enterJeep', vehicleId: tank.id });
  assert.equal(tank.driverId, id, 'the first boarder takes the cannon seat');
  passenger.position = { ...tank.position, x: tank.position.x + 4 };
  game.handleMessage(passengerId, { type: 'enterJeep', vehicleId: tank.id });
  assert.equal(tank.passengerId, passengerId, 'the second boarder takes the MG seat');
  third.position = { ...tank.position, z: tank.position.z + 4 };
  game.handleMessage(thirdId, { type: 'enterJeep', vehicleId: tank.id });
  assert.equal(tank.driverId, id);
  assert.equal(tank.passengerId, passengerId, 'a third boarder is turned away');

  // Aim while seated updates the vehicle, not a walking body.
  game.handleMessage(id, { type: 'playerInput', input: { moveX: 1, moveZ: 1, jump: false, crouch: false, sprint: false, yaw: tank.yaw, pitch: 0.1 } });
  assert.equal(tank.turretPitch, 0.1);
  const before = { ...player.position };
  game.update(0.05);
  assert.deepEqual(player.position, before, 'tank crew is pinned to the hull');

  tank.lastCannonAt = -Infinity;
  tank.lastMgAt = -Infinity;
  game.handleMessage(id, { type: 'fireVehicle', weapon: 'cannon' });
  assert.equal(tank.cannonRounds, 9, 'the driver fires the cannon');
  game.handleMessage(passengerId, { type: 'fireVehicle', weapon: 'cannon' });
  assert.equal(tank.cannonRounds, 9, 'the MG seat cannot fire the cannon');
  game.handleMessage(passengerId, { type: 'fireVehicle', weapon: 'mg' });
  assert.equal(tank.mgRounds, 89, 'the second seat fires the MG');
  game.handleMessage(id, { type: 'fireVehicle', weapon: 'mg' });
  assert.equal(tank.mgRounds, 89, 'the cannon seat cannot fire the MG');

  // A personal rifle never fires from either tank seat.
  passenger.changeEquipment('rifle');
  const enemyId = game.addPlayer(conn([]));
  game.handleMessage(enemyId, { type: 'join', team: 'red' });
  const enemy = game.players.get(enemyId);
  enemy.position = { x: tank.position.x, y: tank.position.y, z: tank.position.z + 10 };
  const hp = enemy.hp;
  game.handleShoot(passengerId, { x: tank.position.x, y: tank.position.y + 1.6, z: tank.position.z }, { x: 0, y: 0, z: 1 });
  assert.equal(enemy.hp, hp, 'tank crew cannot use the infantry rifle from the seat');
});

test('a dry tank cannon loads the driver\u2019s carried pack by itself', () => {
  const { game, id, player, tank, frames } = tankFixture();
  player.position = { ...tank.position, x: tank.position.x - 4 };
  game.handleMessage(id, { type: 'enterJeep', vehicleId: tank.id });
  game.handleMessage(id, { type: 'playerInput', input: { moveX: 0, moveZ: 0, yaw: tank.yaw, pitch: 0 } });
  player.shellPacks = 1;
  tank.cannonRounds = 1;

  tank.lastCannonAt = -Infinity;
  game.handleMessage(id, { type: 'fireVehicle', weapon: 'cannon' });

  assert.equal(tank.cannonRounds, 5, 'the last shot takes five rounds out of the pack');
  assert.equal(player.shellPacks, 0, 'the carried pack is spent');
  assert.equal(player.getState().shellPacks, 0, 'the HUD count follows the spent pack');
  assert.ok(
    frames.some((frame) => frame.type === 'jeepMessage' && /Pack auto-loaded/.test(frame.message)),
    'the crew is told the pack loaded',
  );

  tank.lastCannonAt = -Infinity;
  game.handleMessage(id, { type: 'fireVehicle', weapon: 'cannon' });
  assert.equal(tank.cannonRounds, 4, 'the rounds from the pack fire normally');

  // No pack left: the cannon empties and stays dry, like the fixed load.
  for (let i = 0; i < 6; i++) {
    tank.lastCannonAt = -Infinity;
    game.handleMessage(id, { type: 'fireVehicle', weapon: 'cannon' });
  }
  assert.equal(tank.cannonRounds, 0, 'four rounds fired, then the empty cannon refuses');
});

test('the cannon and MG deplete exactly and refuse dry fire', () => {
  const { game, id, player, tank } = tankFixture();
  player.position = { ...tank.position, x: tank.position.x - 4 };
  game.handleMessage(id, { type: 'enterJeep', vehicleId: tank.id });
  game.handleMessage(id, { type: 'playerInput', input: { moveX: 0, moveZ: 0, yaw: tank.yaw, pitch: 0 } });

  for (let i = 0; i < 10; i++) {
    tank.lastCannonAt = -Infinity;
    game.handleMessage(id, { type: 'fireVehicle', weapon: 'cannon' });
  }
  assert.equal(tank.cannonRounds, 0);
  tank.lastCannonAt = -Infinity;
  game.handleMessage(id, { type: 'fireVehicle', weapon: 'cannon' });
  assert.equal(tank.cannonRounds, 0, 'an empty cannon cannot fire');

  // The MG is the passenger's weapon.
  const passengerId = game.addPlayer(conn([]));
  game.handleMessage(passengerId, { type: 'join', team: 'blue' });
  const passenger = game.players.get(passengerId);
  passenger.position = { ...tank.position, x: tank.position.x + 4 };
  game.handleMessage(passengerId, { type: 'enterJeep', vehicleId: tank.id });
  game.handleMessage(passengerId, { type: 'playerInput', input: { moveX: 0, moveZ: 0, yaw: tank.yaw, pitch: 0 } });
  for (let i = 0; i < 90; i++) {
    tank.lastMgAt = -Infinity;
    game.handleMessage(passengerId, { type: 'fireVehicle', weapon: 'mg' });
  }
  assert.equal(tank.mgRounds, 0);
  assert.equal(tank.mgClips, 0);
  tank.lastMgAt = -Infinity;
  game.handleMessage(passengerId, { type: 'fireVehicle', weapon: 'mg' });
  assert.equal(tank.mgRounds, 0, 'an empty MG cannot fire');
});

test('small arms and frags bounce off the armour; mortar and cannon hurt it', () => {
  const { game, tank } = tankFixture();
  const hp = tank.hp;
  game.damageJeep(tank, jeepRoundDamage(WEAPONS.rifle), undefined, 'smallArms');
  assert.equal(tank.hp, hp, 'a rifle round does nothing');
  game.damageJeep(tank, GRENADE_BLAST_DAMAGE, undefined, 'grenade');
  assert.equal(tank.hp, hp, 'a frag does nothing to the hull');
  game.damageJeep(tank, TANK_DIRECT_MORTAR_DAMAGE, undefined, 'mortar');
  assert.equal(tank.hp, hp - TANK_DIRECT_MORTAR_DAMAGE, 'a mortar round hurts');
  game.damageJeep(tank, TANK_DIRECT_CANNON_DAMAGE, undefined, 'cannon');
  assert.equal(tank.hp, hp - TANK_DIRECT_MORTAR_DAMAGE - TANK_DIRECT_CANNON_DAMAGE,
    'a cannon round hurts');

  // Three direct cannon rounds wreck it; the jeep one-shot rule is unchanged.
  const { game: second, tank: fresh } = tankFixture();
  for (let i = 0; i < 3; i++) second.damageJeep(fresh, 900, undefined, 'cannon');
  assert.equal(fresh.hp, 0);
  assert.equal(fresh.wreck, true);
  assert.equal(fresh.driverId, null);
  assert.equal(JEEP_MAX_HP, 250, 'the light jeep keeps its old hull value');
  assert.equal(vehicleDamageTaken('jeep', 'cannon', JEEP_MAX_HP), JEEP_MAX_HP);
});

test('a burst beside the hull splashes the tank less the further it lands', () => {
  const { game, tank } = tankFixture();
  const enemyId = game.addPlayer(conn([]));
  game.handleMessage(enemyId, { type: 'join', team: 'red' });
  const burstAt = (id, offset) => {
    const position = { x: tank.position.x + offset, y: tank.position.y + 1, z: tank.position.z };
    game.explodeShell(
      { id, kind: 'cannon', team: 'red', ownerId: enemyId, position: { ...position }, velocity: { x: 0, y: 0, z: -1 }, firedAt: 0 },
      position,
    );
  };

  // Outside the 4x6 m footprint, inside the 5.5 m blast: splash, not a direct hit.
  const start = tank.hp;
  burstAt('near', 4.6);
  const near = start - tank.hp;
  tank.hp = start;
  burstAt('far', 5.3);
  const far = start - tank.hp;

  assert.ok(near > 0 && far > 0, 'both bursts hurt the nearby hull');
  assert.ok(near > far, 'the closer burst hurts more');
  assert.ok(near < TANK_DIRECT_CANNON_DAMAGE, 'a splash is weaker than a direct hit');
  assert.ok(far >= 1, 'the far burst still registers');
});

test('one cannon shell still wrecks a jeep in a single direct hit', () => {
  const { game } = tankFixture();
  const redId = game.addPlayer(conn([]));
  game.handleMessage(redId, { type: 'join', team: 'red' });
  const red = game.players.get(redId);
  game.workshopStock.red = JEEP_COST;
  red.position = { ...game.getWorkshops().red.position };
  game.handleMessage(redId, { type: 'buildVehicle', kind: 'jeep' });
  const jeep = [...game.jeeps.values()].find((vehicle) => vehicle.kind === 'jeep');
  assert.ok(jeep, 'the red jeep is built');
  assert.equal(jeep.hp, JEEP_MAX_HP);

  game.explodeShell(
    { id: 'jeep-hit', kind: 'cannon', team: 'blue', ownerId: null, position: { ...jeep.position }, velocity: { x: 0, y: 0, z: -1 }, firedAt: 0 },
    { ...jeep.position },
  );
  assert.equal(jeep.wreck, true, 'a direct cannon round still wrecks a jeep in one hit');
});

test('tank ammo belongs to the hull and survives a crew change', () => {
  const { game, id, player, tank } = tankFixture();
  player.position = { ...tank.position, x: tank.position.x - 4 };
  game.handleMessage(id, { type: 'enterJeep', vehicleId: tank.id });
  for (let i = 0; i < 4; i++) {
    tank.lastCannonAt = -Infinity;
    game.handleMessage(id, { type: 'fireVehicle', weapon: 'cannon' });
  }
  assert.equal(tank.cannonRounds, 6);
  game.handleMessage(id, { type: 'exitJeep' });
  assert.equal(tank.cannonRounds, 6, 'the rounds stay with the tank, not the crew');

  const nextId = game.addPlayer(conn([]));
  game.handleMessage(nextId, { type: 'join', team: 'blue' });
  const next = game.players.get(nextId);
  next.position = { ...tank.position, x: tank.position.x - 4 };
  game.handleMessage(nextId, { type: 'enterJeep', vehicleId: tank.id });
  assert.equal(tank.driverId, nextId, 'the next boarder takes the cannon seat');
  assert.equal(tank.cannonRounds, 6, 'and finds the same load');
  assert.equal(tank.mgRounds, 90, 'the MG load is untouched');
  const snap = game.jeepSnapshots().find((vehicle) => vehicle.id === tank.id);
  assert.equal(snap.cannonRounds, 6, 'the HUD reads the hull load');
});

test('a shell on the hull never damages the crew through the armour', () => {
  const { game, id, player, tank } = tankFixture();
  const passengerId = game.addPlayer(conn([]));
  game.handleMessage(passengerId, { type: 'join', team: 'blue' });
  const passenger = game.players.get(passengerId);
  player.position = { ...tank.position, x: tank.position.x - 4 };
  game.handleMessage(id, { type: 'enterJeep', vehicleId: tank.id });
  passenger.position = { ...tank.position, x: tank.position.x + 4 };
  game.handleMessage(passengerId, { type: 'enterJeep', vehicleId: tank.id });
  player.hp = 100; passenger.hp = 100;
  const enemyId = game.addPlayer(conn([]));
  game.handleMessage(enemyId, { type: 'join', team: 'red' });
  const hp = tank.hp;
  game.explodeShell(
    { id: 'test-shell', kind: 'cannon', team: 'red', ownerId: enemyId, position: { ...tank.position }, velocity: { x: 0, y: 0, z: -1 }, firedAt: 0 },
    { ...tank.position },
  );
  assert.equal(tank.hp, hp - TANK_DIRECT_CANNON_DAMAGE, 'the hull takes the cannon round');
  assert.equal(player.hp, 100, 'the driver does not take the blast through the hull');
  assert.equal(passenger.hp, 100, 'the MG gunner does not take the blast through the hull');

  // Even a headshot routed straight at a seated body stops at the armour.
  game.clearSpawnProtection(id);
  game.applyDamage(id, 65, enemyId, true);
  assert.equal(player.hp, 100, 'body damage cannot reach a tank crew member');

  game.damageJeep(tank, TANK_MAX_HP, undefined, 'cannon');
  assert.equal(tank.wreck, true);
  assert.equal(tank.driverId, null);
  assert.equal(tank.passengerId, null, 'wrecking the tank puts both crew out');
});

test('offline shell resolution applies the same armoured direct hit', () => {
  const tank = { id: 'tank', team: 'blue', kind: 'tank', position: { x: 0, y: 0, z: 0 }, hp: 900, wreck: false };
  const jeep = { id: 'jeep', team: 'blue', kind: 'jeep', position: { x: 30, y: 0, z: 0 }, hp: 250, wreck: false };
  const hits = [];
  const shell = { kind: 'cannon', team: 'red', owner: 'enemy', position: { x: 0, y: 0, z: 0 }, velocity: { x: 0, y: 0, z: -1 }, firedAt: 0 };
  stepOfflineShells(
    [shell], 0.025,
    { getGroundHeight: () => 0 },
    [], 0,
    { bots: [], jeeps: [tank, jeep], builds: [] },
    {
      damageBot: () => {}, damageBuild: () => {},
      damageJeep: (_shell, target, damage) => hits.push({ id: target.id, kind: target.kind, damage }),
      onExplode: () => {},
    },
  );
  const tankHit = hits.find((hit) => hit.id === 'tank');
  assert.ok(tankHit, 'the tank is hit');
  assert.equal(tankHit.damage, TANK_DIRECT_CANNON_DAMAGE, 'direct cannon damage is fixed, not the whole hull');
  assert.ok(!hits.some((hit) => hit.id === 'jeep'), 'a nearby jeep is outside the blast');
});

test('the offline client uses the shared armour rule and builds/fires tanks', () => {
  const src = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
  assert.match(src, /vehicleDamageTaken\(/, 'offline damage goes through the shared armour rule');
  assert.match(src, /buildLocalTank\(/, 'H builds a local tank');
  assert.match(src, /fireVehicle/, 'the client sends the mounted fire message');
  assert.match(src, /fireLocalTank\(/, 'offline tank weapons have a local path');
  assert.match(src, /kind === 'tank'/, 'tank meshes and seats are kind-aware');
});

test('offline tank aim clamps each seat to its own traverse arc', () => {
  const game = Object.create(Game.prototype);
  game.player = { yaw: Math.PI, pitch: 1 };
  const state = { id: 'local_tank_1', kind: 'tank', team: 'blue', position: { x: 0, y: 0, z: 0 }, yaw: 0 };

  const driver = game.localTankAim(state, 'driver');
  assert.ok(driver, 'the driver has a cannon aim');
  assert.ok(Math.abs(driver.yaw - VEHICLES.tank.cannon.arc / 2) < 1e-9, 'the cannon stops at its forward arc');
  assert.equal(driver.pitch, VEHICLES.tank.cannon.maxPitch, 'the cannon pitch is clamped');
  assert.equal(state.turretYaw, driver.yaw);

  const gunner = game.localTankAim(state, 'passenger');
  assert.ok(gunner, 'the passenger has an MG aim');
  assert.ok(Math.abs(gunner.yaw) > Math.abs(driver.yaw), 'the MG traverses wider than the cannon');
  assert.equal(gunner.pitch, VEHICLES.tank.mg.maxPitch, 'the MG pitch is clamped');
  assert.equal(state.mgYaw, gunner.yaw);
});

test('the tank gunner looks where the seat aims: the crosshair is the barrel', () => {
  // The driver used to get the jeep's chase camera, which ignores mouse look
  // entirely, so the view never followed the turret and the cannon could not be
  // pointed at what the player was looking at. The camera must share the same
  // clamp the round is fired with, for both seats.
  const game = Object.create(Game.prototype);
  const tank = { id: 't', kind: 'tank', team: 'blue', position: { x: 0, y: 0, z: 0 }, yaw: 0 };

  const cannon = game.tankSeatAim(tank, 'driver', Math.PI, 1);
  assert.ok(Math.abs(cannon.yaw - VEHICLES.tank.cannon.arc / 2) < 1e-9,
    'the driver view stops at the cannon traverse');
  assert.equal(cannon.pitch, VEHICLES.tank.cannon.maxPitch, 'and at the cannon elevation');

  const mg = game.tankSeatAim(tank, 'passenger', -Math.PI, -1);
  assert.ok(Math.abs(mg.yaw + VEHICLES.tank.mg.arc / 2) < 1e-9,
    'the MG view stops at its own wider traverse');
  assert.equal(mg.pitch, VEHICLES.tank.mg.minPitch, 'and at the MG depression');

  const src = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
  assert.match(src, /seatedJeep\.state\.kind === 'tank'/, 'the tank driver gets a gunner camera');
  assert.match(src, /seatedPassenger\.state\.kind === 'tank'/, 'the MG seat gets a cupola camera');
  assert.match(src, /camera\.rotation\.set\(aim\.pitch, aim\.yaw/, 'the view uses the clamped seat aim');
});

test('the tank price is 120 blocks: 119 is refused, 120 buys it', () => {
  assert.equal(TANK_COST, 120, 'the price is 120 blocks');
  assert.ok(TANK_COST < WORKSHOP_CAPACITY, 'and it still leaves room in the workshop cap');

  const game = new ServerGame();
  const frames = [];
  const id = game.addPlayer(conn(frames));
  game.handleMessage(id, { type: 'join', team: 'blue' });
  const player = game.players.get(id);
  game.workshopIncomeRate = 0;
  player.position = { ...workshop(game) };
  const tanks = () => [...game.jeeps.values()].filter((vehicle) => vehicle.kind === 'tank');

  game.workshopStock.blue = TANK_COST - 1;
  game.handleMessage(id, { type: 'buildVehicle', kind: 'tank' });
  assert.equal(tanks().length, 0, '119 blocks cannot buy the tank');
  assert.equal(game.workshopStock.blue, TANK_COST - 1, 'a shop one block short is charged nothing');
  assert.ok(frames.some((frame) => frame.type === 'jeepMessage' && /Not enough workshop blocks/.test(frame.message)),
    'the refusal names the price');

  game.workshopStock.blue = TANK_COST;
  game.handleMessage(id, { type: 'buildVehicle', kind: 'tank' });
  assert.equal(tanks().length, 1, '120 blocks buys it');
  assert.equal(game.workshopStock.blue, 0, 'and charges the full price');
});

test('a normal server builds and boards the tank at the workshop', () => {
  // No dev-bot mode here: this is an ordinary match, and H must still work.
  delete process.env.SERVER_DEV_MODE;
  try {
    const game = new ServerGame();
    const frames = [];
    const id = game.addPlayer(conn(frames));
    game.handleMessage(id, { type: 'join', team: 'blue' });
    const player = game.players.get(id);
    game.workshopIncomeRate = 0;
    game.workshopStock.blue = TANK_COST;
    player.position = { ...workshop(game) };
    game.handleMessage(id, { type: 'buildVehicle', kind: 'tank' });
    const tank = [...game.jeeps.values()].find((vehicle) => vehicle.kind === 'tank');
    assert.ok(tank, 'a normal server issues the tank');
    assert.equal(game.workshopStock.blue, 0, 'and charges the full 120 blocks');
    assert.equal(tank.hp, TANK_MAX_HP);
    assert.equal(tank.cannonRounds, 10);

    // The one-per-team limit still applies in a normal match.
    game.workshopStock.blue = TANK_COST;
    player.position = { ...workshop(game) };
    game.handleMessage(id, { type: 'buildVehicle', kind: 'tank' });
    assert.equal([...game.jeeps.values()].filter((vehicle) => vehicle.kind === 'tank').length, 1);
    assert.equal(game.workshopStock.blue, TANK_COST, 'a refused tank costs nothing');

    // And a normal player can take the driver's seat.
    player.position = { ...tank.position, x: tank.position.x - 4 };
    game.handleMessage(id, { type: 'enterJeep', vehicleId: tank.id });
    assert.equal(tank.driverId, id, 'a normal match boards the tank');

    // The jeep path is untouched. Move the tank off the pad so it does not
    // block the jeep's spawn, as the clearance rule intends.
    game.handleMessage(id, { type: 'exitJeep' });
    tank.position = { x: workshop(game).x - 20, y: workshop(game).y, z: workshop(game).z };
    game.workshopStock.blue = 200;
    player.position = { ...workshop(game) };
    game.handleMessage(id, { type: 'buildVehicle', kind: 'jeep' });
    assert.equal([...game.jeeps.values()].filter((vehicle) => vehicle.kind === 'jeep').length, 1,
      'the jeep still builds normally');
  } finally {
    process.env.SERVER_DEV_MODE = '1';
  }
});

/** An offline Game stub with only the fields the Dev Mode tank errand reads. */
function localTankHarness({ devMode = true, stock = TANK_COST } = {}) {
  const game = Object.create(Game.prototype);
  const spot = (x, y, z) => {
    const point = { x, y, z };
    point.set = (nx, ny, nz) => { point.x = nx; point.y = ny; point.z = nz; };
    point.copy = (other) => { point.x = other.x; point.y = other.y; point.z = other.z; };
    return point;
  };
  const bot = (name, x, z) => ({
    name, team: 'blue', role: 'attacker', isDead: false, carryingFlag: false, tunnelRat: false, nestId: null,
    position: spot(x, 0, z), mesh: { position: { copy() {} }, visible: true },
  });
  const tank = {
    id: 'local_tank_1', kind: 'tank', team: 'blue', position: { x: 1, y: 0, z: 1 }, yaw: 0, speed: 0,
    hp: TANK_MAX_HP, driverId: null, passengerId: null, wreck: false,
    cannonRounds: 10, mgRounds: 90, mgClips: 3,
    turretYaw: 0, turretPitch: 0, mgYaw: 0, mgPitch: 0,
  };
  Object.assign(game, {
    devMode, gameMode: devMode ? 'dev' : 'bot', roundPhase: 'live', playerTeam: 'blue',
    bots: [bot('bot2', 1, 1), bot('bot3', 3, 1)],
    localJeeps: [], localEmplacements: [], localShells: [], localShellSeq: 0,
    workshops: {
      blue: { position: { x: 0, y: 0, z: 0 }, stock, capacity: WORKSHOP_CAPACITY },
      red: { position: { x: 0, y: 0, z: 100 }, stock: 0, capacity: WORKSHOP_CAPACITY },
    },
    // Past the opening window, and late enough that a first cannon round is
    // off cooldown.
    localTime: 200,
    localSpendTurn: { blue: 'tank', red: 'tank' }, localSpendTurnAt: { blue: 0, red: 0 },
    botJeepMissions: new Map(), botTankGunners: new Map(), botJeepTeamReadyAt: new Map(),
    botLogistics: new Map(), botGunSupply: new Map(),
    localTankCannonAt: new Map(), localTankMgAt: new Map(),
    localPlayerId: 'you', player: { position: spot(999, 0, 999), isDead: false },
    messages: [], nestShots: [], spawned: [], tracers: [],
    seedTank: tank,
    showMessage(message) { this.messages.push(message); },
    updateBotNameTag() {},
    applyJeeps() {},
    walkBotToward() {},
    stepLocalJeep() {},
    createMuzzleFlash() {},
    markLocalJeepWreck() {},
    releaseLocalJeepCrew() {},
    sounds: { collapse() {}, collapseAt() {} },
    scene: { add() {} },
    fireNestRound(snapshot, pitch, options) { this.nestShots.push({ snapshot, pitch, options }); },
    spawnLocalVehicle(team, kind) {
      const spec = VEHICLES[kind];
      this.workshops[team].stock -= spec.cost;
      const tank = { ...this.seedTank, kind };
      this.localJeeps.push(tank);
      this.spawned.push(tank);
      // Keep the fixture handle on the live object the mission holds.
      this.tank = tank;
      return tank;
    },
  });
  // `betaRules` is a getter on the real class; a stub only needs it to read false.
  Object.defineProperty(game, 'betaRules', { value: false, configurable: true });
  game.tank = tank;
  return game;
}


test('a Dev Mode squad sends a driver and an MG gunner for its one tank', () => {
  const game = localTankHarness();
  game.assignBotTankMissions();
  const drivers = [...game.botJeepMissions.entries()].filter(([, mission]) => mission.kind === 'tank');
  assert.equal(drivers.length, 1, 'one tank detail is assigned');
  assert.equal(drivers[0][1].phase, 'workshop');
  assert.deepEqual([...game.botTankGunners.keys()], ['bot3'], 'a second bot is assigned the MG');

  // The driver builds it at the pad, then boards; the mission goes on to drive.
  const driverBot = game.bots.find((bot) => bot.name === drivers[0][0]);
  const mission = drivers[0][1];
  game.updateBotJeepMission(driverBot, mission, 0.05);
  assert.equal(game.workshops.blue.stock, 0, 'the tank is charged to the team stock');
  assert.equal(game.spawned.length, 1, 'a tank was built');
  assert.equal(game.tank.driverId, driverBot.name, 'the first bot boards and drives');
  assert.equal(mission.phase, 'drive');

  // The gunner walks over and takes the cupola.
  const gunner = game.bots.find((bot) => bot.name === 'bot3');
  assert.equal(game.updateBotTankGunner(gunner, 0.05), true);
  assert.equal(game.tank.passengerId, 'bot3', 'the second bot mans the MG');
  assert.equal(gunner.mesh.visible, false, 'a seated gunner is drawn by the tank, not the field');
});

test('a gunner whose tank was towed crews the replacement', () => {
  // The errand keeps the id of the hull it joined. When that hull was wrecked
  // and towed away the lookup kept missing, so the bot waited by the pad for a
  // tank that no longer existed while the squad's new one sat uncrewed.
  const game = localTankHarness();
  game.assignBotTankMissions();
  const [driverName, driverMission] = [...game.botJeepMissions.entries()].find(([, m]) => m.kind === 'tank');
  game.updateBotJeepMission(game.bots.find((bot) => bot.name === driverName), driverMission, 0.05);
  game.botTankGunners.set('bot3', { tankId: 'local_tank_9', startedAt: game.localTime });

  const gunner = game.bots.find((bot) => bot.name === 'bot3');
  assert.equal(game.updateBotTankGunner(gunner, 0.05), true, 'the gunner keeps working the errand');
  assert.equal(game.tank.passengerId, 'bot3', 'and takes the cupola of the tank that exists');
});

test('a tank errand walking to the pad keeps the shop from spending its price', () => {
  // The save's turn read as unusable once the errand existed (tankWanted is
  // false while one is on its way), so the rotation resumed and bought a cannon
  // and a mortar out of the reserve before the driver reached the pad.
  const game = localTankHarness();
  game.localTime = 320;
  game.assignBotTankMissions();
  const mission = [...game.botJeepMissions.values()][0];
  assert.equal(mission?.kind, 'tank');
  assert.equal(mission.phase, 'workshop', 'the driver is still walking');

  game.skipUnusableLocalSpendTurns('blue');
  assert.equal(game.localSpendTurn.blue, 'tank', 'the price is still reserved while the errand walks');
  assert.equal(game.workshops.blue.stock, TANK_COST, 'and nothing has spent it');
});

test('an offline tank gunner gets its body back when the errand ends', () => {
  // Deleting the gunner errand alone left the bot hidden: the cupola seat was
  // the only thing suppressing its body, so a finished, wrecked or towed tank
  // dropped an invisible bot on the field.
  const game = localTankHarness();
  game.assignBotTankMissions();
  const [driverName, driverMission] = [...game.botJeepMissions.entries()].find(([, m]) => m.kind === 'tank');
  game.updateBotJeepMission(game.bots.find((bot) => bot.name === driverName), driverMission, 0.05);
  const gunner = game.bots.find((bot) => bot.name === 'bot3');
  assert.equal(game.updateBotTankGunner(gunner, 0.05), true, 'the gunner walks to the cupola');
  assert.equal(game.tank.passengerId, 'bot3');
  assert.equal(gunner.mesh.visible, false, 'a seated gunner is drawn by the hull');

  game.releaseBotTankGunner(game.tank.id);
  assert.equal(game.tank.passengerId, null, 'the seat is free again');
  assert.equal(gunner.mesh.visible, true, 'and the body is back on the field');
  assert.equal(game.botTankGunners.has('bot3'), false, 'the errand is over');
});

test('a wrecked tank puts its crew out: no invisible bodies in the hull', () => {
  // The client hides a body held by a vehicle seat, and draws no crew figure on
  // a wreck. A crew left seated in a destroyed tank is therefore an invisible
  // bot, so the wreck clears both seats.
  const { game, id, player, tank } = tankFixture();
  const riderFrames = [];
  const riderId = game.addPlayer(conn(riderFrames));
  game.handleMessage(riderId, { type: 'join', team: 'blue' });
  const rider = game.players.get(riderId);
  player.position = { ...tank.position, x: tank.position.x - 4 };
  game.handleMessage(id, { type: 'enterJeep', vehicleId: tank.id });
  rider.position = { ...tank.position, x: tank.position.x + 4 };
  game.handleMessage(riderId, { type: 'enterJeep', vehicleId: tank.id });
  assert.equal(tank.passengerId, riderId, 'the MG seat is taken');

  tank.hp = 1;
  game.damageJeep(tank, 900, undefined, 'cannon');
  assert.equal(tank.wreck, true, 'the hull is destroyed');
  assert.equal(tank.driverId, null, 'the driver is out of the wreck');
  assert.equal(tank.passengerId, null, 'and so is the gunner');
  const snap = game.jeepSnapshots().find((vehicle) => vehicle.id === tank.id);
  assert.equal(snap.driverId, null);
  assert.equal(snap.passengerId, null, 'the client sees an empty wreck, not a hidden body');
});

test('a squad saving for its tank still gets its first jeep', () => {
  // The reserve holds the shop's turn from 1:40 until 120 blocks, which used to
  // starve the whole rotation: the jeep turn never came again, so a match could
  // run with no jeeps at all. A team with no jeep gets that turn through.
  const game = localTankHarness({ stock: 45 });
  game.assignBotTankMissions();
  assert.equal(game.localSpendTurn.blue, 'jeep', 'the jeep turn comes through the save');
  assert.equal([...game.botJeepMissions.values()].filter(m => m.kind === 'tank').length, 0,
    'the tank waits for the rest of its price');

  game.assignBotJeepMissions();
  const [name, mission] = [...game.botJeepMissions.entries()][0] ?? [];
  assert.ok(name, 'a jeep detail is assigned on the handed-over turn');
  assert.equal(mission.kind, 'jeep');
  const driver = game.bots.find(bot => bot.name === name);
  game.updateBotJeepMission(driver, mission, 0.05);
  assert.equal(game.workshops.blue.stock, 5, 'the jeep costs its own 40 blocks');
  assert.equal(game.spawned.length, 1, 'and is built on the pad');

  game.assignBotTankMissions();
  assert.equal(game.localSpendTurn.blue, 'tank', 'the reserve takes the shop back');
});

test('the tank errand waits for the opening minutes and the shop saving the price', () => {
  // Well-stocked, but too early: no errand, and the shop is not held back.
  const early = localTankHarness();
  early.localTime = 30;
  early.localSpendTurn.blue = 'mgNest';
  early.assignBotTankMissions();
  assert.equal(early.botJeepMissions.size, 0, 'no tank at the whistle');
  assert.equal(early.localSpendTurn.blue, 'mgNest', 'the nest turn is untouched');

  // In the window but short of 120: the shop's turn is held on the tank so the
  // miners' blocks are not spent out from under it.
  // Below the jeep's own 40, so there is nothing to hand the jeep turn over for.
  const saving = localTankHarness({ stock: 30 });
  saving.localSpendTurn.blue = 'mgNest';
  saving.assignBotTankMissions();
  assert.equal(saving.localSpendTurn.blue, 'tank', 'the save takes the turn');
  assert.equal(saving.botJeepMissions.size, 0, 'and no bot walks off with a half-funded plan');
  assert.equal(saving.localSpendTurnIs('blue', 'mgNest'), false,
    'other purchases wait while the tank is being saved for');
  assert.equal(saving.logisticsWatermark('blue'), TANK_COST,
    'miners fill the shop to the tank price, not the usual 110');

  // Funded: the errand starts, and the nest turn can resume once it is built.
  saving.workshops.blue.stock = TANK_COST;
  saving.assignBotTankMissions();
  const mission = [...saving.botJeepMissions.values()][0];
  assert.equal(mission?.kind, 'tank');
  const driver = saving.bots.find((bot) => bot.name === 'bot2');
  saving.updateBotJeepMission(driver, mission, 0.05);
  assert.equal(saving.tank.driverId, 'bot2');
  assert.notEqual(saving.localSpendTurn.blue, 'tank', 'the finished save hands the turn on');
  assert.equal(saving.logisticsWatermark('blue'), 110, 'and mining returns to 110');
});

test('a jeep errand cannot spend the tank reserve', () => {
  const game = localTankHarness({ stock: 60 });
  game.localSpendTurn.blue = 'tank';
  const jeepMission = {
    kind: 'jeep', phase: 'workshop', jeepId: null, boardWaitAt: 0,
    startedAt: game.localTime, lastProgressAt: game.localTime,
    lastPos: { x: 1, z: 1 }, recoveries: 0, reverseUntil: 0,
    route: [], nextRouteAt: 0, walls: new Set(),
    plannedSteering: 0, plannedThrottle: 1, nextPlanAt: 0,
  };
  const bot = game.bots[0];
  game.botJeepMissions.set(bot.name, jeepMission);
  game.updateBotJeepMission(bot, jeepMission, 0.05);
  assert.equal(game.spawned.length, 0, 'the jeep is not bought on the tank turn');
  assert.equal(game.workshops.blue.stock, 60, 'the reserve is untouched');
  assert.equal(game.botJeepMissions.has(bot.name), false, 'the stale errand stands down');
});

test('a bot squad fields a tank in both offline modes', () => {
  const game = localTankHarness({ devMode: false });
  assert.equal(game.logisticsWatermark('blue'), TANK_COST, 'the miners fill to the tank price');
  game.assignBotTankMissions();
  assert.equal(game.botJeepMissions.size, 1, 'the offline Bot Match sends its tank errand');
  assert.equal([...game.botJeepMissions.values()][0].kind, 'tank');
  assert.equal(game.botTankGunners.size, 1, 'and a gunner for the cupola');

  // The same squad in Dev Mode is unchanged: still one errand, still crewed.
  const dev = localTankHarness();
  dev.assignBotTankMissions();
  assert.equal(dev.botJeepMissions.size, 1);
  assert.equal(dev.botTankGunners.size, 1);

  // Before the opening window ends, neither mode sends one.
  const early = localTankHarness({ devMode: false });
  early.localTime = 30;
  early.assignBotTankMissions();
  assert.equal(early.botJeepMissions.size, 0, 'no tank at the whistle');
});

test('a normal offline match builds a tank with H', () => {
  const game = localTankHarness({ devMode: false });
  game.workshops.blue.stock = TANK_COST;
  game.buildLocalVehicle('tank');
  assert.equal(game.localJeeps.length, 1, 'the H key builds a tank in a normal match');
  assert.equal(game.workshops.blue.stock, 0, 'and charges 120 blocks');

  game.workshops.blue.stock = TANK_COST;
  game.buildLocalVehicle('tank');
  assert.equal(game.localJeeps.length, 1, 'one live tank per team');
  assert.match(game.messages.at(-1), /tank limit/i);
});

test('the tank driver fires the cannon and the gunner fires the MG at an enemy ahead', () => {
  const game = localTankHarness();
  const enemy = { name: 'enemy', team: 'red', isDead: false, position: { x: 21, y: 0, z: -30 } };
  game.bots.push(enemy);
  const tank = game.tank;
  game.updateBotTankWeapon(tank, game.bots[0], 'driver');
  assert.equal(tank.cannonRounds, 9, 'the driver spends a cannon round');
  assert.equal(game.localShells.length, 1, 'a cannon shell is in the air');
  assert.equal(game.localShells[0].owner, 'bot2', 'the round belongs to the bot that fired it');
  assert.ok(tank.turretYaw !== 0, 'the turret turned onto the enemy');

  game.updateBotTankWeapon(tank, game.bots[1], 'passenger');
  assert.equal(tank.mgRounds, 89, 'the gunner spends an MG round');
  assert.equal(game.nestShots.length, 1);
  assert.equal(game.nestShots[0].snapshot.gunnerId, 'bot3');

  // Behind the hull is outside the cannon arc: no round, no wasted ammo.
  game.localTime = 20;
  tank.cannonRounds = 10;
  const behind = { name: 'behind', team: 'red', isDead: false, position: { x: 1, y: 0, z: 40 } };
  game.bots.length = 0;
  game.bots.push(behind);
  game.updateBotTankWeapon(tank, { name: 'driver', team: 'blue', isDead: false }, 'driver');
  assert.equal(tank.cannonRounds, 10, 'the turret does not fire through the hull');
});

test('the jeep passenger shortcut never swallows a seated tank gunner', () => {
  // The "riding shotgun" branch pins a bot and skips the rest of the AI. It
  // caught tank passengers too, so the cupola bot was pinned in the seat but
  // never ran its gunner errand and never fired the MG.
  const src = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
  const ride = src.slice(src.indexOf('Riding shotgun'), src.indexOf('Riding shotgun') + 700);
  assert.match(ride, /vehicle\.kind !== 'tank' && vehicle\.passengerId === bot\.name/,
    'the jeep passenger shortcut skips a tank seat');
  assert.doesNotMatch(ride, /find\(vehicle => !vehicle\.wreck && vehicle\.passengerId === bot\.name\)/,
    'a tank gunner reaches its cupola errand branch');
});

test('rifle fire stops at the tank hull and never reaches its bot crew', () => {
  const game = localTankHarness();
  game.localJeeps.push(game.tank);
  game.tank.driverId = 'bot2';
  game.tank.passengerId = 'bot3';
  const hp = game.tank.hp;
  assert.equal(game.absorbJeepDamage(game.bots[0], 60), 0, 'a rifle round is absorbed whole');
  assert.equal(game.tank.hp, hp, 'and does not chip the armour');
  assert.equal(game.absorbJeepDamage({ name: 'walking' }, 60), 60, 'a body on foot still takes it');
});

test('the tank driver aims with the mouse even though the seat also drives', () => {
  // The driver holds `drivingJeepId`, and the walking path returns early for a
  // driver. Reading the tank seat after that return killed mouse aim entirely;
  // the seat is now handled first. This pins that order through the real
  // onMouseMove, with pointer lock unavailable (drag-look) as well.
  const game = Object.create(Game.prototype);
  const tank = {
    id: 'tank_1', kind: 'tank', team: 'blue', position: { x: 0, y: 0, z: 0 },
    yaw: 0, wreck: false, driverId: 'me', passengerId: null,
  };
  const moves = [];
  const player = {
    yaw: 0,
    pitch: 0,
    handleMouseMove(dx, dy) { this.yaw -= dx * 0.002; this.pitch -= dy * 0.002; moves.push([dx, dy]); },
  };
  Object.assign(game, {
    helpOpen: false,
    isSpectating: false,
    isMouseDown: false,
    gameMode: 'online',
    drivingJeepId: 'tank_1',
    ridingJeepId: null,
    jeeps: new Map([['tank_1', { state: tank }]]),
    player,
  });

  const previousDocument = globalThis.document;
  try {
    // Pointer lock held: the mouse turns the look, which the seat camera reads.
    globalThis.document = { pointerLockElement: {} };
    game.onMouseMove({ movementX: 10, movementY: -6 });
    assert.deepEqual(moves.at(-1), [10, -6], 'a locked tank driver gets mouse look');
    assert.ok(player.yaw < 0 && player.pitch > 0, 'and the look actually turned');

    // No pointer lock: a held-button drag still aims (the iframe/preview path).
    globalThis.document = { pointerLockElement: null };
    game.isMouseDown = true;
    game.onMouseMove({ movementX: 4, movementY: 3 });
    assert.deepEqual(moves.at(-1), [6, 4.5], 'a drag is scaled, as it is on foot');

    // No lock and no held button: the mouse must not aim (e.g. a menu click).
    const before = moves.length;
    game.isMouseDown = false;
    game.onMouseMove({ movementX: 20, movementY: 20 });
    assert.equal(moves.length, before, 'an unheld pointer does not aim');
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

/** A full-HP tank snapshot with the local player in its driver's seat. */
function crewedTankSnapshot(overrides = {}) {
  return {
    id: 'tank_1', kind: 'tank', team: 'blue',
    position: { x: 4, y: 8.5, z: -6 }, yaw: 0, speed: 0, hp: TANK_MAX_HP,
    driverId: 'me', passengerId: null, wreck: false, idleSince: null,
    ...overrides,
  };
}

/** The client object `applyJeeps` needs, with the hull burst captured instead of
 *  drawn. The seated tank is already in the jeep map, so no mesh is built. */
function crewedTankGame() {
  const game = Object.create(Game.prototype);
  const state = crewedTankSnapshot();
  const sparks = [];
  Object.assign(game, {
    gameMode: 'online',
    localPlayerId: 'me',
    drivingJeepId: 'tank_1',
    ridingJeepId: null,
    jeeps: new Map([['tank_1', {
      state,
      mesh: { position: { copy() {}, set() {} }, rotation: {}, visible: true, traverse() {} },
      seats: { driver: { visible: true }, passenger: { visible: true } },
      wheels: [], turret: undefined, mgMount: undefined, charred: false,
    }]]),
    scene: { add() {}, remove() {} },
    player: { clearKeys() {} },
    weaponContainer: { visible: true },
    isLeftDown: false, isRightDown: false,
    hullBurstGuards: new Map(),
  });
  game.createImpactSparks = (position) => sparks.push(position);
  return { game, sparks };
}

test('a crewed tank reads unattributed hull damage from the vehicle snapshot', () => {
  const { game, sparks } = crewedTankGame();
  const hurt = TANK_MAX_HP - TANK_DIRECT_CANNON_DAMAGE;

  game.applyJeeps([crewedTankSnapshot({ hp: hurt })]);
  assert.equal(sparks.length, 1, 'the HP drop in the snapshot bursts at the hull');
  const burst = sparks[0];
  assert.equal(burst.x, 4, 'the burst sits at the tank');
  assert.equal(burst.z, -6);
  assert.ok(Math.abs(burst.y - 9.7) < 1e-6, 'and at hull height, not at the tracks');
  assert.equal(game.jeeps.get('tank_1').state.hp, hurt, 'the bar reads the lowered HP');

  // The same snapshot again is not new damage.
  game.applyJeeps([crewedTankSnapshot({ hp: hurt })]);
  assert.equal(sparks.length, 1, 'an unchanged snapshot does not burst again');

  // A later splash hit (past the duplicate guard) reads as a second hit.
  game.hullBurstGuards.clear();
  game.applyJeeps([crewedTankSnapshot({ hp: hurt - TANK_DIRECT_MORTAR_DAMAGE })]);
  assert.equal(sparks.length, 2, 'mortar splash after a cannon hit bursts again');
});

test('the gunner also reads hull damage from the vehicle snapshot', () => {
  const { game, sparks } = crewedTankGame();
  game.drivingJeepId = null;
  game.ridingJeepId = 'tank_1';
  game.jeeps.get('tank_1').state = crewedTankSnapshot({ driverId: 'bot', passengerId: 'me' });
  game.applyJeeps([crewedTankSnapshot({ driverId: 'bot', passengerId: 'me', hp: TANK_MAX_HP - 300 })]);
  assert.equal(sparks.length, 1, 'the passenger seat gets the same hull read');
});

test('an attributed hull hit and the snapshot drop burst exactly once', () => {
  const { game, sparks } = crewedTankGame();
  // What the jeepDamaged handler does for an attributed round.
  game.burstHullSparks('tank_1', crewedTankSnapshot().position);
  // The snapshot for the same hit arrives right behind it.
  game.applyJeeps([crewedTankSnapshot({ hp: TANK_MAX_HP - TANK_DIRECT_CANNON_DAMAGE })]);
  assert.equal(sparks.length, 1, 'the same hit does not burst twice');

  const gameSrc = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
  const hitHandler = gameSrc.slice(gameSrc.indexOf("onMessage('jeepDamaged'"), gameSrc.indexOf("onMessage('vehicleShot'"));
  assert.match(hitHandler, /burstHullSparks\(msg\.jeepId/, 'the hit event uses the guarded burst');
  assert.match(gameSrc, /noteCrewHullDrop\(state\.id, priorHp, state\)/,
    'the snapshot path checks the crew HP drop');
});

test('a hull hit past the armour shows sparks and a hull health bar', () => {
  // Damage that gets through has to read on screen: the attributed hit event
  // bursts at the armour, an offline shell/frag does the same, and the crew's
  // HUD carries a bar next to the HP number so a 300-damage shell is obvious.
  const game = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
  const hitHandler = game.slice(game.indexOf("onMessage('jeepDamaged'"), game.indexOf("onMessage('vehicleShot'"));
  assert.match(hitHandler, /burstHullSparks\(/, 'an attributed hull hit bursts sparks');
  const localDamage = game.slice(game.indexOf('private damageLocalJeep('), game.indexOf('private damageLocalJeep(') + 1200);
  assert.match(localDamage, /burstHullSparks\(/, 'every source that beats the armour marks the hull');
  assert.doesNotMatch(localDamage, /if \(source === 'smallArms'\) \{[\s\S]{0,80}burstHullSparks/,
    'a shell or frag is not limited to the small-arms feedback path');

  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  assert.match(app, /aria-label="Vehicle hull"/, 'the crew HUD has a hull bar');
  assert.match(app, /function VehicleHullBar\(\{ hp, maxHp \}[\s\S]{0,200}hp \/ maxHp/, 'filled from the vehicle HP');
  assert.match(app, /hp=\{gameState\.jeepHp\}/, 'the bar reads the vehicle snapshot');
  assert.match(app, /TANK_MAX_HP : JEEP_MAX_HP/, 'with the right maximum for the vehicle');

  // Narrow screens hide the centre prompt column, so the tank bar has to ride
  // the bottom-left stack that is always on screen. It used to float at
  // bottom-24, where the workshop panel covered it.
  const narrow = app.indexOf('w-64 max-w-[calc(100vw-4rem)]');
  const leftStack = app.indexOf('absolute bottom-8 left-8 z-10 flex flex-col items-start gap-2');
  const centreColumn = app.indexOf('pointer-events-none absolute bottom-24 left-1/2 z-20 flex');
  assert.ok(narrow > leftStack && narrow < centreColumn, 'the narrow tank card rides the always-on bottom-left stack');
  assert.match(app.slice(narrow - 500, narrow + 900), /\[@media\(min-width:640px\)\]:hidden/,
    'and steps aside for the wide card at 640 px');
});

test('a tank crew keeps the tank and its guns in view', () => {
  // Both tank seats look over the turret, so neither hides the hull it rides in;
  // only a jeep passenger hides the tub it sits inside.
  const src = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
  assert.match(src, /const rideHull = seatedPassenger && seatedPassenger\.state\.kind !== 'tank' \? seatedPassenger\.mesh : null;/,
    'only a jeep passenger hides the hull it sits inside');
  assert.doesNotMatch(src, /seatedJeep\.state\.kind === 'tank' \? seatedJeep\.mesh/,
    'the tank driver keeps the vehicle in view');
  // Both eyes ride the turret and keep the tank's parts below the sight.
  assert.match(src, /tankSeatEye\(mesh, aim\.yaw, 0, 2\.2, 0\)/, 'the cannon sight sits high over the turret pivot');
  assert.match(src, /tankSeatEye\(mesh, aim\.yaw, 0\.3, 2\.0, 0\.3\)/, 'the MG sight sits over the cupola, near the pivot');
  assert.match(src, /gun\.visible = state\.passengerId !== this\.localPlayerKey/,
    'the cannon barrel is hidden from the cupola gunner');
});

test('tank crew stand in their hatches instead of inside the vehicle', () => {
  const src = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
  const vehicleSrc = readFileSync(new URL('../src/game/models/vehicles.ts', import.meta.url), 'utf8');
  const tankSeats = vehicleSrc.slice(vehicleSrc.indexOf('  tank: {'));
  assert.match(tankSeats, /seats:\s*\{\s*driver:\s*\[-0\.55,\s*0\.95,\s*0\.65\],\s*passenger:\s*\[0\.72,\s*0\.95,\s*0\.95\]\s*\}/,
    'both crew figures stand above the turret roof');
  assert.doesNotMatch(vehicleSrc, /size:\s*\[0\.36,\s*0\.2,\s*0\.3\]/, 'no ammo can sits in either sight line');
  assert.doesNotMatch(vehicleSrc, /size:\s*\[0\.55,\s*0\.4,\s*0\.5\]/, 'no mantlet box blocks the cannon sight');
  assert.match(src, /const seatedHere = state\.driverId === localId \|\| state\.passengerId === localId;/,
    'a tank seat hides both crew figures from the camera');
  assert.doesNotMatch(vehicleSrc, /\[0\.72, -0\.15, 0\.95\]/, 'the gunner figure is not buried in the hull');
});

test('a positive cannon pitch lifts the barrel instead of dipping it', () => {
  // The barrel points down local -Z, so its X rotation must be the pitch
  // itself. The shared joint aim helper applies X turns directly and the tank
  // tree keeps the turret level while the gun elevates.
  const src = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
  const rigSrc = readFileSync(new URL('../src/game/models/rig.ts', import.meta.url), 'utf8');
  const jointSrc = readFileSync(new URL('../src/game/models/joints.ts', import.meta.url), 'utf8');
  assert.match(src, /applyTankAim\(/, 'the tank mesh aims through the shared rig helper');
  assert.match(rigSrc, /function applyTankAim[\s\S]{0,900}applyJointAim\(/, 'tank aim walks the named joint tree');
  assert.match(rigSrc, /name: 'turret',[^}]*axis: 'y'/, 'the turret is a Y joint');
  assert.match(rigSrc, /name: 'gun', parent: 'turret',[^}]*axis: 'x'/, 'the gun is an X child of the turret');
  assert.match(rigSrc, /name: 'mgPitch', parent: 'mgMount',[^}]*axis: 'x'/, 'the MG lift is an X child of the MG mount');
  assert.match(jointSrc, /joint\.axis === 'x'\) node\.rotation\.x = target;/, 'the gun applies pitch directly');
  assert.doesNotMatch(jointSrc, /node\.rotation\.x = -target/, 'the barrel is not inverted');
  assert.doesNotMatch(rigSrc, /gun\.rotation\.x = -/, 'the barrel is not inverted');
});

test('wrecked tanks keep the normal smoking-wreck lifetime', () => {
  const { game, tank } = tankFixture();
  game.damageJeep(tank, TANK_MAX_HP, undefined, 'cannon');
  assert.equal(tank.wreck, true);
  assert.ok(tank.wreckUntil >= game.world.serverTime + WRECK_LIFETIME_SECONDS - 1);
  game.update(WRECK_LIFETIME_SECONDS + 1);
  assert.equal(game.jeeps.has(tank.id), false, 'the wreck is towed once its time is up');
});

/** An offline Game stub with only what the wreck messages touch. */
function localWreckHarness(vehicles) {
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    localJeeps: vehicles,
    localWreckExpiry: new Map(),
    drivingJeepId: null,
    ridingJeepId: null,
    isSpectating: false,
    player: { clearKeys() {} },
    weaponContainer: { visible: true },
    messages: [],
    sounds: { collapse() {}, collapseAt() {}, jeepHullHit() {} },
    showMessage(message) { this.messages.push(message); },
    applyJeeps() {},
    burstHullSparks() {},
    soundsAt() { return { distance: 0, pan: 0 }; },
    markLocalJeepWreck() {},
    releaseLocalJeepCrew() {},
  });
  return game;
}

const wreckVehicle = (id, kind, team, hp) => ({
  id, kind, team, position: { x: 0, y: 0, z: 0 }, yaw: 0, speed: 0,
  hp, driverId: null, passengerId: null, wreck: false,
});

test('every wreck message names the team and the kind, on both damage paths', () => {
  const jeep = wreckVehicle('wreck_jeep', 'jeep', 'blue', JEEP_MAX_HP);
  const tank = wreckVehicle('wreck_tank', 'tank', 'red', TANK_MAX_HP);
  const crewJeep = wreckVehicle('crew_jeep', 'jeep', 'blue', 2);
  crewJeep.driverId = 'bot2';
  const game = localWreckHarness([jeep, tank, crewJeep]);

  game.damageLocalJeep(jeep, JEEP_MAX_HP, 'cannon');
  game.damageLocalJeep(tank, TANK_MAX_HP, 'cannon');
  assert.equal(game.absorbJeepDamage({ name: 'bot2', team: 'blue' }, 20), 0, 'the hull soaks the round');
  assert.equal(crewJeep.wreck, true);

  // One helper names both, so a tank can never report itself as a jeep.
  assert.deepEqual(game.messages, [
    '💥 Blue jeep destroyed!',
    '💥 Red tank destroyed!',
    '💥 Blue jeep destroyed by enemy fire!',
  ]);
});

// The dev server and the offline Dev Mode battle are documented as one battle.
// The tank detail was the last difference: only the offline bots fielded and
// crewed one, so a fix checked in Dev Mode could not be trusted on the server.
test('the server sends a bot tank detail with the same numbers as Dev Mode', () => {
  const source = readFileSync(new URL('../src/server/serverGame.ts', import.meta.url), 'utf8');
  const offline = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');

  // One set of numbers, read by both hosts.
  for (const name of [
    'BOT_TANK_EARLIEST_SECONDS', 'BOT_TANK_DRIVE_SECONDS', 'BOT_TANK_ARRIVE_RADIUS',
    'BOT_TANK_WAIT_FOR_GUNNER_SECONDS', 'BOT_TANK_GUNNER_APPROACH_SECONDS', 'BOT_TANK_CANNON_RANGE',
  ]) {
    const value = (text) => text.match(new RegExp(`const ${name} = ([0-9.]+);`))?.[1];
    assert.equal(value(source), value(offline), `${name} is the same number on both hosts`);
    assert.ok(value(source), `${name} exists`);
  }

  // The errand lives in the server's bot tick, next to the jeep and logistics jobs.
  assert.match(source, /this\.assignBotTankTasks\(\);/);
  assert.match(source, /if \(this\.updateBotTankGunner\(player, ctx\)\) continue;/);
  assert.match(source, /if \(this\.updateBotTankTask\(player, ctx\)\) continue;/);
  // It builds through the same purchase path a human uses, and fires each seat
  // through the same aim and trigger path.
  assert.match(source, /this\.buildVehicle\(bot\.id, 'tank'\);/);
  assert.match(source, /this\.aimTank\(bot\.id, yaw, pitch\);/);
  assert.match(source, /this\.fireVehicle\(bot\.id, role === 'driver' \? 'cannon' : 'mg'\);/);
  // The saving squad stocks to the tank price and holds it from other builds.
  assert.match(source, /return this\.botTankWanted\(team\) \? Math\.max\(BOT_LOGISTICS_MIN_STOCK, vehicleSpec\('tank'\)\.cost\)/);
  // The reserve holds for every build except the team's first cannon and mortar.
  assert.match(source, /if \(!firstOfKind && this\.botTankWanted\(bot\.team\)/);
  assert.match(source, /this\.workshopStock\[bot\.team\] - spec\.cost < vehicleSpec\('tank'\)\.cost\) return false;/);
});

test('a server bot crew builds, boards and drives the tank', () => {
  const game = new ServerGame();
  game.workshopIncomeRate = 0;
  const pad = game.getWorkshops().blue.position;
  const bots = ['Tank driver', 'Tank gunner', 'Spare bot'].map((name) => {
    const id = game.addBot('blue', name);
    const bot = game.players.get(id);
    bot.job = 'patrol'; bot.engineer = false;
    bot.position = { ...pad };
    return bot;
  });
  const run = (seconds) => { for (let i = 0; i < seconds * 20; i++) game.update(0.05); };

  game.workshopStock.blue = 0;
  run(101); // past the opening window, with nothing to spend
  for (const bot of bots) if (!bot.isDead) bot.position = { ...pad };
  // Enough for the tank and the one jeep a saving squad may still field.
  game.workshopStock.blue = TANK_COST + JEEP_COST + 40;
  run(10);

  const tank = [...game.jeeps.values()].find((vehicle) => vehicle.kind === 'tank');
  assert.ok(tank, 'a bot builds the team tank at the pad');
  assert.equal(game.botTankStats.built, 1);
  assert.ok(game.workshopStock.blue < TANK_COST, 'and charges the tank price');
  assert.ok(tank.driverId, 'one bot takes the wheel');
  assert.ok(tank.passengerId, 'a second bot takes the cupola');
  assert.equal(game.botTankStats.crewed, 1);
  const start = { ...tank.position };
  run(3);
  assert.ok(Math.hypot(tank.position.x - start.x, tank.position.z - start.z) > 1, 'the crew drives the real hull');

  // Both seats fire on an enemy inside their arcs.
  const enemyId = game.addBot('red', 'Tank target');
  const enemy = game.players.get(enemyId);
  enemy.position = { x: tank.position.x, y: tank.position.y, z: tank.position.z - 40 };
  tank.yaw = 0; tank.turretYaw = 0; tank.mgYaw = 0;
  tank.lastCannonAt = -Infinity; tank.lastMgAt = -Infinity;
  game.update(0.05);
  assert.ok(game.botTankStats.cannonShots >= 1, 'the driver fires the cannon');
  assert.ok(game.botTankStats.mgShots >= 1, 'the gunner fires the MG');
  assert.ok(tank.cannonRounds < TANK_CANNON_ROUNDS);
  assert.ok(tank.mgRounds < TANK_MG_CLIPS * TANK_MG_CLIP_SIZE);
});

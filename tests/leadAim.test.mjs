// Leading a running target: a frag, a sighted shell or an area-fire mortar round
// solved at the body's current position lands where it used to be. These check
// that the aim is moved by the flight time the shot will actually spend in the
// air, and that the speed it is moved by is measured from the body's own walk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
const require = createRequire(import.meta.url);
process.env.SERVER_BOT_COUNT = '0';
const { Game } = require('../dist/tests/gameRound.cjs');
const { arcFlightSeconds, leadPoint, measuredVelocity } = require('../dist/tests/ballistics.cjs');

const SOURCE = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
const BALLISTICS = readFileSync(new URL('../src/shared/ballistics.ts', import.meta.url), 'utf8');

test('the arc time follows the solved vertical speed', () => {
  assert.ok(Math.abs(arcFlightSeconds(8, { y: 10 }, 8, 10) - 2) < 1e-9, '10 m/s up under 10 m/s² is 2 s of air');
  assert.ok(arcFlightSeconds(20, { y: 10 }, 8, 10) > 2, 'a higher launch stays up longer');
  assert.equal(arcFlightSeconds(8, { y: 1 }, 8, 10), 0.2);
});

test('a body\u2019s ground speed is measured, not stored', () => {
  const sprint = measuredVelocity({ x: 0, z: 0 }, { x: 0.3, z: -0.6 }, 0.1);
  assert.ok(Math.abs(sprint.x - 3) < 1e-9 && Math.abs(sprint.z + 6) < 1e-9,
    '0.3 m across a tenth of a second is 3 m/s');
  assert.deepEqual(measuredVelocity({ x: 4, z: 4 }, { x: 4, z: 4 }, 0.05), { x: 0, z: 0 },
    'a standing body has no lead');
  assert.deepEqual(measuredVelocity({ x: 0, z: 0 }, { x: 400, z: 0 }, 0.05), { x: 0, z: 0 },
    'a respawn or a seat stepping the body across the map is not a run');
  assert.deepEqual(measuredVelocity({ x: 0, z: 0 }, { x: 1, z: 0 }, 0), { x: 0, z: 0 },
    'no frame time, no speed');
});

test('a point target is led by the flight time, a standing one is not', () => {
  const ground = (x, z) => 8 + Math.round(x / 100) * 0;
  const aim = { x: 0, y: 8, z: 0 };
  const led = leadPoint(aim, { x: 6, z: 0 }, 8, () => ({ x: 0, y: 10, z: 0 }), 10, ground);
  assert.ok(Math.abs(led.x - 12) < 1e-6, `led ${led.x} m down a 2 s flight at 6 m/s`);
  assert.equal(led.y, 8, 'the lead stays on the ground it lands on');

  const across = leadPoint(aim, { x: 0, z: -3 }, 8, () => ({ x: 0, y: 10, z: 0 }), 10, ground);
  assert.ok(Math.abs(across.z + 6) < 1e-6, 'a strafing target is led along its own line');

  const standing = leadPoint(aim, { x: 0, z: 0 }, 8, () => ({ x: 0, y: 10, z: 0 }), 10, ground);
  assert.deepEqual(standing, aim, 'nothing moves for a body that is not going anywhere');

  const unsolvable = leadPoint(aim, { x: 6, z: 0 }, 8, () => null, 10, ground);
  assert.deepEqual(unsolvable, aim, 'an aim the arc cannot reach is left alone');

  // A mortar's long shot is four seconds in the air (51 m/s up at 18 m/s²).
  const high = leadPoint(aim, { x: 1, z: 0 }, 8, () => ({ y: 51 * Math.SQRT1_2 }), 18, ground);
  assert.ok(Math.abs(high.x - 4) < 0.02, `a four-second flight leads four seconds of walk (${high.x.toFixed(2)} m)`);
});

function offlineGame(overrides) {
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    devMode: true,
    localTime: 50,
    playerTeam: 'blue',
    isSpectating: false,
    player: { isDead: true, position: { x: 400, y: 8.5, z: 400 }, velocity: { x: 0, y: 0, z: 0 } },
    redFlag: null,
    blueFlag: null,
    world: { getGroundHeight: () => 8.5 },
  }, overrides);
  return game;
}

function runner(team, x, z, vx, vz) {
  return {
    isDead: false, team,
    position: new THREE.Vector3(x, 8.5, z),
    velocity: new THREE.Vector3(vx, 0, vz),
  };
}

test('a bot frag is thrown where the runner will be, not where it was', () => {
  const target = runner('red', 0, 20, 6, 0);
  const game = offlineGame({
    bots: [runner('blue', 0, 0, 0, 0), target],
    botCanSee: () => false,
  });
  const thrower = game.bots[0];

  const [aim] = game.findBotGrenadeAims(thrower);

  assert.ok(aim.x > 4, `the lob is led ${aim.x.toFixed(1)} m down the runner's line`);
  assert.ok(Math.abs(aim.z - 20) < 1, 'and not pushed off the lane the runner is on');

  const standing = offlineGame({
    bots: [runner('blue', 0, 0, 0, 0), runner('red', 0, 20, 0, 0)],
    botCanSee: () => false,
  });
  const [held] = standing.findBotGrenadeAims(standing.bots[0]);
  assert.ok(Math.abs(held.x) < 0.001, 'a body behind cover that is not moving is not led');
});

test('mortar area fire leads the knot it is firing at', () => {
  const nest = { id: 'gun1', kind: 'mortar', team: 'blue', wreck: false, ammo: 6, position: { x: 0, y: 8.5, z: 0 } };
  const moving = offlineGame({ bots: [runner('red', 0, 40, 6, 0)] });

  const lead = moving.findNestAreaTarget(nest, 'blue');

  assert.ok(lead && lead.x > 4, `the round is aimed ${lead && lead.x.toFixed(1)} m ahead of the knot`);
  assert.ok(Math.abs(lead.z - 40) < 0.001, 'the lane is kept');

  const still = offlineGame({ bots: [runner('red', 0, 40, 0, 0)] });
  const held = still.findNestAreaTarget(nest, 'blue');
  assert.ok(Math.abs(held.x) < 0.001, 'a standing knot is fired at where it stands');

  const cannon = { ...nest, kind: 'cannon' };
  const flat = offlineGame({ bots: [runner('red', 0, 40, 6, 0)] });
  flat.nestLineClear = () => true;
  const cannonLead = flat.findNestAreaTarget(cannon, 'blue');
  assert.ok(cannonLead.x > 0, 'a flat cannon round is led by its shorter flight');
});

const MORTAR = () => ({
  id: 'gun2', kind: 'mortar', team: 'blue', wreck: false, ammo: 12,
  yaw: Math.PI, baseYaw: Math.PI, position: { x: 0, y: 8.5, z: 0 },
});
const CLEAR = () => ({ getGroundHeight: () => 8.5, raycast: () => null });

test('a sighted mortar round leads the body it can see', () => {
  const game = offlineGame({ bots: [runner('red', 0, 40, 6, 0)], world: CLEAR() });
  const nest = MORTAR();

  const sighted = game.findNestTarget(nest, 'blue');
  assert.ok(sighted, 'the runner is in the arc with a clean line');
  assert.equal(sighted.vx, 6, 'the sighting carries the body\u2019s speed');

  const led = game.leadShellAim(nest, sighted);
  assert.ok(led.x - sighted.x > 4,
    `the round is aimed ${(led.x - sighted.x).toFixed(1)} m down the runner's line`);
  assert.ok(Math.abs(led.z - 40) < 0.001, 'and not pushed off the lane');

  const still = offlineGame({ bots: [runner('red', 0, 40, 0, 0)], world: CLEAR() });
  const held = still.findNestTarget(nest, 'blue');
  const flat = still.leadShellAim(nest, held);
  assert.deepEqual([flat.x, flat.z], [held.x, held.z], 'a standing body is fired at where it stands');
});

test('a sighted cannon round is led by its shorter flight too', () => {
  const game = offlineGame({ bots: [runner('red', 0, 60, 6, 0)], world: CLEAR() });
  const cannon = { ...MORTAR(), kind: 'cannon' };

  const sighted = game.findNestTarget(cannon, 'blue');
  assert.ok(sighted, '60 m is inside the cannon band');
  const led = game.leadShellAim(cannon, sighted);
  assert.ok(led.x > sighted.x, 'a flat round is still aimed ahead of the runner');
  assert.ok(led.x - sighted.x < 4, 'and only by its few tenths of a second in the air');
});

test('both area-fire and sighted and frag aiming go through the lead helper', () => {
  assert.match(SOURCE, /return this\.leadShellAim\(nest, point\);/, 'area fire leads the knot');
  assert.match(BALLISTICS, /export function ledShellPoint\([\s\S]*?leadPoint\(/, 'with the arc the gun will fire');
  assert.match(SOURCE, /const led = ledShellPoint\(nest\.kind, origin, target, \{ x: target\.vx, z: target\.vz \}, groundAt\);/,
    'offline aiming is the shared rule');
  assert.match(SOURCE,
    /const enemy = sighted\n\s*\? this\.leadShellAim\(nest, sighted\)/,
    'a body in the sights is led the same way');
  assert.match(SOURCE, /const aimPoint = leadPoint\(\n\s*chest, candidate\.velocity, hand\.y,/, 'frags lead the body');
  assert.match(SOURCE,
    /measuredVelocity\(\{ x: bot\.trackX, z: bot\.trackZ \}, bot\.position, dt\)/,
    'and the speed comes from the body\u2019s own walk');
});

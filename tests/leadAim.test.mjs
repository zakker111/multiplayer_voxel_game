// Leading a running target: a frag or an area-fire mortar round solved at the
// body's current position lands where it used to be. These check that the aim
// is moved by the flight time the shot will actually spend in the air.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
const require = createRequire(import.meta.url);
process.env.SERVER_BOT_COUNT = '0';
const { Game } = require('../dist/tests/gameRound.cjs');
const { arcFlightSeconds, leadPoint } = require('../dist/tests/ballistics.cjs');

const SOURCE = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');

test('the arc time follows the solved vertical speed', () => {
  assert.ok(Math.abs(arcFlightSeconds(8, { y: 10 }, 8, 10) - 2) < 1e-9, '10 m/s up under 10 m/s² is 2 s of air');
  assert.ok(arcFlightSeconds(20, { y: 10 }, 8, 10) > 2, 'a higher launch stays up longer');
  assert.equal(arcFlightSeconds(8, { y: 1 }, 8, 10), 0.2);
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

test('both area-fire and frag aiming go through the lead helper', () => {
  assert.match(SOURCE, /return this\.leadShellAim\(nest, point, enemy\);/, 'area fire leads the knot');
  assert.match(SOURCE, /private leadShellAim\([\s\S]*?leadPoint\(/, 'with the arc the gun will fire');
  assert.match(SOURCE, /const aimPoint = leadPoint\(\n\s*chest, candidate\.velocity, hand\.y,/, 'frags lead the body');
});

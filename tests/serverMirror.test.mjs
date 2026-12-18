// The Dev Mode crew's behaviour, mirrored onto the server's bots: shell guns
// read the field when nothing is visible and lead what they shoot, a gunner
// holds fire under an inbound round, a flank uses the shared wing curve, and a
// body in a pit takes the lowest rim instead of grinding at its face.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
process.env.SERVER_BOT_COUNT = '0';
const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const { emplacementSpec } = require('../dist/tests/sharedTypes.cjs');
const types = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
types.applyWorldSize(types.DEFAULT_WORLD_SIZE);

const SOURCE = readFileSync(new URL('../src/server/serverBot.ts', import.meta.url), 'utf8');
const GAME = readFileSync(new URL('../src/server/serverGame.ts', import.meta.url), 'utf8');

function serverGame() {
  const game = new ServerGame();
  game.roundPhase = 'live';
  game.workshopIncomeRate = 0;
  game.workshopStock.blue = 500;
  game.workshopStock.red = 500;
  return game;
}

test('a server shell gun reads the knot it cannot see, and leads it', () => {
  const game = serverGame();
  const blue = game.players.get(game.addBot('blue', 'Gunner'));
  const red = game.players.get(game.addBot('red', 'Runner'));
  blue.position = { x: 0, y: 8.5, z: 0 };
  red.position = { x: 0, y: 8.5, z: 40 };
  red.velocity = { x: 6, y: 0, z: 0 };
  game.createEmplacement('blue', emplacementSpec('mortar'), { ...blue.position }, 0);
  const gun = [...game.emplacements.values()][0];
  const seat = game.botGunSeat(gun);
  assert.ok(seat, 'the seat snapshot is built');

  const ctx = game.getBotContext();
  assert.deepEqual(
    ctx.targets.find((target) => target.id === red.id)?.velocity,
    { x: 6, y: 0, z: 0 },
    'the target list carries the speed the lead needs',
  );

  const area = blue.findGunAreaTarget(seat, ctx, types.RED_FLAG_POS);
  assert.ok(area, 'area fire has a point with nothing in sight');
  assert.ok(Math.hypot(area.x - red.position.x, area.z - red.position.z) < 6,
    'the round is aimed at the body, not somewhere else');

  const target = ctx.targets.find((entry) => entry.id === red.id);
  const led = blue.leadGunAim(seat, area, target, ctx);
  assert.ok(led.x - area.x > 5, `the runner is led ${(led.x - area.x).toFixed(1)} m down its line`);
  assert.equal(led.z, area.z, 'and not pushed off the lane');

  const still = blue.leadGunAim(seat, area, { ...target, velocity: { x: 0, y: 0, z: 0 } }, ctx);
  assert.deepEqual([still.x, still.z], [area.x, area.z], 'a standing body is fired at where it stands');
});

test('a seated server gunner holds fire while a round is inbound', () => {
  const game = serverGame();
  const blue = game.players.get(game.addBot('blue', 'Gunner'));
  blue.position = { x: 0, y: 8.5, z: 0 };
  const gun = game.createEmplacement('blue', emplacementSpec('mortar'), { ...blue.position }, 0);
  gun.ammo = 20;
  const seat = game.botGunSeat(gun);
  assert.ok(seat, 'the gun is placeable');

  const target = {
    id: 'enemy', position: { x: 0, y: 8.5, z: 40 }, team: 'red',
    isDead: false, carryingFlag: false, velocity: { x: 0, y: 0, z: 0 },
  };
  // The seat hooks are the server's, stubbed to record the shot the AI asks for.
  const fired = [];
  const guns = {
    manned: () => seat, freeNear: () => null, mount: () => true, leave: () => {},
    aim: () => {}, fire: (_bot, point) => fired.push(point),
  };
  const ctx = {
    world: game.world, serverTime: 100, targets: [target], canSee: () => true,
    fireWeapon: () => {}, buildBlock: () => {}, guns,
  };
  blue.aimTargetId = target.id; // already acquired: no reaction beat to wait out

  blue.suppressedUntil = 200;
  blue.doManGun(seat, target, ctx, 100, types.RED_FLAG_POS);
  assert.equal(fired.length, 0, 'no round leaves while the sight picture is gone');

  blue.suppressedUntil = -1;
  blue.doManGun(seat, target, ctx, 100, types.RED_FLAG_POS);
  assert.equal(fired.length, 1, 'and the round goes once the near miss has settled');
});

test('the seat itself refuses a bot\u2019s round while the near miss is on', () => {
  const game = serverGame();
  const bot = game.players.get(game.addBot('blue', 'Gunner'));
  bot.position = { x: 0, y: 8.5, z: 0 };
  const gun = game.createEmplacement('blue', emplacementSpec('cannon'), { ...bot.position }, Math.PI);
  gun.ammo = 10;
  gun.gunnerId = bot.id;
  bot.suppressedUntil = game.world.serverTime + 2;

  // The trigger the seat fires with, not the AI's own courtesy check.
  game.fireEmplacement(bot.id);
  assert.equal(gun.ammo, 10, 'no round leaves the seat under a near miss');

  bot.suppressedUntil = -1;
  game.fireEmplacement(bot.id);
  assert.equal(gun.ammo, 9, 'and the round goes once the sight picture is back');

  assert.match(GAME, /player instanceof ServerBot && player\.holdsFire\(now\)/,
    'the rule is enforced where the round is issued');
});

test('a stuck server bot takes the lowest rim out of a pit', () => {
  const game = serverGame();
  const bot = game.players.get(game.addBot('blue', 'Digger'));
  // A one-cell shaft: the rim is the very next cell, so the rim has to be cut.
  const bowl = (x, z) => (Math.hypot(x, z) < 1 ? 5.5 : 8.5);
  bot.position = { x: 0, y: 5.5, z: 0 };
  bot.lastRecoveryAt = -100;
  bot.recoveryAttempts = 0;
  const dug = [];
  const ctx = {
    world: {
      isSolid: (x, y, z) => y < bowl(x, z),
      getGroundHeight: bowl,
      getGroundHeightBelow: (x, _y, z) => bowl(x, z),
    },
    serverTime: 100,
    targets: [],
    canSee: () => true,
    fireWeapon: () => {},
    buildBlock: () => {},
    digBlock: (_bot, pos) => dug.push(pos),
    blockedBy: () => false,
  };

  bot.recoverFromStuck(ctx, 100);

  assert.ok(bot.waypoint, 'the bot is given a way out');
  assert.ok(Math.hypot(bot.waypoint.x, bot.waypoint.z) > 2.5, 'the waypoint is outside the pit floor');
  assert.equal(dug.length, 1, 'the lowest rim is cut once, not every side in turn');
  assert.equal(bot.botState, 'ADVANCE', 'and the frame belongs to getting out');
});

test('the server mirror is wired, not just present', () => {
  assert.match(SOURCE, /const area = !bears && shellGun \? this\.findGunAreaTarget\(seat, ctx, flag\) : null;/,
    'a shell gun with nothing in sight reads the field');
  assert.match(SOURCE, /const aim = this\.leadGunAim\(seat, raw, bears \? enemy : null, ctx\);/,
    'and leads what it shoots');
  assert.match(SOURCE, /if \(this\.holdsFire\(t\)\) return;\n\s*guns\.fire\(this, aim\);/,
    'an inbound round holds the trigger without giving up the seat');
  assert.match(SOURCE, /this\.flankPoint = nextFlankLeg\(this\.flankPoint, this\.position, anchor, this\.flankSide\);/,
    'the wing is cut once per leg, not re-solved from the live body every tick');
  assert.match(SOURCE, /if \(state !== 'FLANK'\) this\.flankPoint = null;/,
    'and a leg belongs to one run');
  assert.match(SOURCE, /const pit = pitEscape\(\s*\{ x: this\.position\.x, y: this\.position\.y - 0\.5, z: this\.position\.z \},/,
    'a trapped body takes the lowest rim');

  assert.match(GAME, /velocity: \{ \.\.\.p\.velocity \}/, 'the target list hands the lead a speed');
});

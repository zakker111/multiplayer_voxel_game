// Dev Mode's digger: one bot a side cuts the straight line to the enemy flag
// instead of walking the squad's lanes. These drive the real Game method with
// only the fields that path reads, in the style of grenadeLoadout.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
const require = createRequire(import.meta.url);
const { Game } = require('../dist/tests/gameRound.cjs');
const { tunnelCutCell, BOT_STEP_UP } = require('../dist/tests/tunnel.cjs');
const { VOXEL_BUILT } = require('../dist/tests/sharedTypes.cjs');

const at = (x, y, z) => ({ x, y, z });
const SOURCE = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');

test('the cut is the top cell of a rise the walker cannot step up', () => {
  assert.deepEqual(
    tunnelCutCell(at(0, 8.5, 0), { x: 0, z: -1 }, () => 10.5),
    { x: 0, y: 10, z: -2 },
    'a two-block rise: its top cell comes off so the walker never snaps onto the hill',
  );
  assert.equal(tunnelCutCell(at(0, 8.5, 0), { x: 0, z: -1 }, () => 8.5), null, 'level ground is walked, not dug');
  assert.equal(tunnelCutCell(at(0, 8.5, 0), { x: 0, z: -1 }, () => 9.5), null, 'a one-block rise is a step up');
  assert.equal(tunnelCutCell(at(0, 8.5, 0), { x: 0, z: -1 }, () => 7.5), null, 'a drop is walked, not dug');
  assert.equal(tunnelCutCell(at(0, 8.5, 0), { x: 0, z: -1 }, () => 0), null, 'a void column has nothing to cut');
  assert.equal(BOT_STEP_UP, 1.2, 'the walker step a cut has to leave the bot able to climb');
});

/**
 * A blue digger at the origin on flat ground, a red flag 20 m down -z, and a
 * height map that really loses a cell when `damageVoxel` destroys one, so the
 * sapping loop sees the trench it dug.
 */
function harness({ devMode = true, height = 8.5, type = 1, columns = {} } = {}) {
  const dug = [];
  const heights = new Map(Object.entries(columns));
  const key = (x, z) => `${x},${z}`;
  const game = Object.create(Game.prototype);
  const bot = {
    name: 'bot4', team: 'blue', tunnelRat: true, carryingFlag: false, isDead: false,
    position: new THREE.Vector3(0, height, 0),
    mesh: { position: new THREE.Vector3(0, height, 0), rotation: { y: 0 } },
    laneOffset: 0, digTarget: null, isDigging: false, tunnelNextSwingAt: 0,
  };
  const world = {
    getGroundHeight: (x, z) => heights.get(key(Math.round(x), Math.round(z))) ?? height,
    getVoxel: () => ({ type }),
    damageVoxel: (x, y, z, damage, collapse) => {
      dug.push({ x, y, z, damage, collapse });
      heights.set(key(x, z), world.getGroundHeight(x, z) - 1);
      return { destroyed: true, collapsed: 0, collapsedVoxels: [] };
    },
    collapseDisconnected: () => ({ count: 0, voxels: [] }),
  };
  Object.assign(game, {
    devMode,
    localTime: 10,
    bots: [bot],
    redFlag: { currentPos: new THREE.Vector3(0, height, -20) },
    blueFlag: { currentPos: new THREE.Vector3(0, height, 20) },
    world,
  });
  return { game, bot, dug, heights };
}

test('the digger cuts the rise on its line to the flag, one swing per cooldown', () => {
  // A three-block rise in the column one step ahead, so a second cut is left to make.
  const { game, bot, dug } = harness({ columns: { '0,-2': 11.5 } });
  assert.equal(game.updateBotTunnel(bot, 1 / 60), true, 'the dig owns the frame');
  assert.equal(bot.isDigging, true, 'the spade is out');
  assert.deepEqual(dug.map((swing) => [swing.x, swing.y, swing.z]), [[0, 11, -2]], 'the top cell of the column ahead');
  assert.equal(dug[0].collapse, false, 'a tool swing removes only the cell it struck');
  assert.deepEqual(bot.digTarget, { x: 0, y: 11, z: -2 }, 'the face is remembered between swings');

  game.localTime += 0.25;
  game.updateBotTunnel(bot, 1 / 60);
  assert.equal(dug.length, 1, 'no second swing inside the pickaxe cooldown');
  game.localTime += 0.3;
  game.updateBotTunnel(bot, 1 / 60);
  assert.deepEqual(dug.map((swing) => swing.y), [11, 10], 'the next swing takes the next cell down');
  game.localTime += 0.3;
  game.updateBotTunnel(bot, 1 / 60);
  assert.deepEqual(dug.map((swing) => swing.y), [11, 10], 'the shortened rise is a step up, so the cuts stop');
});

test('a digger on level ground walks the line and never digs a shaft under itself', () => {
  // The old rule cut any column not below the bot's feet. The walker snaps the
  // bot down into every column it cuts, so the next column came off one cell
  // deeper every time: both Dev Mode diggers reached the world floor beside
  // their spawn and spent the round there. Level ground must not be cut at all.
  const { game, bot, dug } = harness();
  game.redFlag.currentPos.set(0, 8.5, -500);
  for (let tick = 0; tick < 120; tick++) {
    game.localTime += 0.2;
    game.updateBotTunnel(bot, 0.2);
  }
  assert.equal(dug.length, 0, 'nothing to cut on level ground');
  assert.ok(bot.position.z < -30, `the digger walked the line (z ${bot.position.z.toFixed(2)})`);
  assert.equal(bot.position.y, 8.5, 'the body stays on the surface');
});

test('a long cut over a ridge never leaves the digger below its own starting ground', () => {
  // A ridge line 3 m tall across the route: the digger shaves each column to a
  // step it can climb, and every cut stays above its starting ground.
  const columns = {};
  for (let z = -2; z >= -14; z--) columns[`0,${z}`] = 11.5;
  const { game, bot, dug } = harness({ columns });
  game.redFlag.currentPos.set(0, 8.5, -500);
  for (let tick = 0; tick < 80; tick++) {
    game.localTime += 0.2;
    game.updateBotTunnel(bot, 0.2);
  }
  assert.ok(dug.length > 0, 'the ridge was cut');
  assert.ok(dug.every((swing) => swing.y >= 8), 'no cut went below the starting ground');
  assert.ok(bot.position.y >= 8.5 - 1e-6, `the body stayed on climbable ground (y ${bot.position.y.toFixed(2)})`);
  assert.ok(bot.position.z < -12, `the digger crossed the ridge (z ${bot.position.z.toFixed(2)})`);
});

test('a placed block in the way is left to the walker, not chewed', () => {
  // A built column on a rise: the digger steps aside and gives the frame back.
  const { game, bot, dug } = harness({ type: VOXEL_BUILT, columns: { '0,-2': 10.5 } });
  assert.equal(game.updateBotTunnel(bot, 0.2), false, 'the frame goes back to the squad AI');
  assert.equal(dug.length, 0, 'no friendly (or enemy) build is dismantled by a spade');
});

test('only Dev Mode runs a digger, and only the one assigned body', () => {
  const off = harness({ devMode: false });
  assert.equal(off.game.updateBotTunnel(off.bot, 0.2), false, 'Bot Match and Beta keep to the lanes');
  assert.equal(off.dug.length, 0);
  const plain = harness();
  plain.bot.tunnelRat = false;
  assert.equal(plain.game.updateBotTunnel(plain.bot, 0.2), false, 'the rest of the squad is untouched');
});

test('an enemy in reach puts the spade away and gives the frame back', () => {
  const { game, bot, dug } = harness();
  game.bots.push({ name: 'enemy', team: 'red', isDead: false, position: new THREE.Vector3(6, 8.5, 0) });
  assert.equal(game.updateBotTunnel(bot, 0.2), false, 'the normal AI fights this one out');
  assert.equal(dug.length, 0);
});

test('Dev Mode fields exactly one digger a side, and it owns the frame', () => {
  assert.match(SOURCE, /tunnelRat: this\.devMode && i === 3,/,
    'the spawn pass gives one bot a side the tunnel, in Dev Mode only');
  assert.match(SOURCE, /if \(this\.updateBotTunnel\(bot, dt\)\) continue;/,
    'the digger runs before the nest, logistics and infantry AI');
  assert.match(SOURCE, /if \(ground - bot\.position\.y > BOT_STEP_UP\) \{/,
    'the walker and the cut share one step height, so a cut never leaves a wall the bot cannot climb');
});

test('the digger cuts a rise below y=0', () => {
  assert.deepEqual(
    tunnelCutCell(at(0, -8.5, 0), { x: 0, z: -1 }, () => -6.5),
    { x: 0, y: -7, z: -2 },
    'negative ground is a real column, not a void',
  );
  assert.equal(
    tunnelCutCell(at(0, -8.5, 0), { x: 0, z: -1 }, () => -8.5),
    null,
    'level negative ground is walked, not cut toward the world floor',
  );
});

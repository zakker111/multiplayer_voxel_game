// Teamwork pass: slower construction, squad co-building and cohesion, breaking
// away from incoming small-arms fire, and shell guns answering enemy guns and
// structures (counter-battery).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';

process.env.SERVER_BOT_COUNT = '0';
const require = createRequire(import.meta.url);
const { ServerWorld } = require('../dist/tests/serverWorld.cjs');
const { ServerBot } = require('../dist/tests/serverBot.cjs');
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const { Game } = require('../dist/tests/gameRound.cjs');
const types = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
types.applyWorldSize(types.DEFAULT_WORLD_SIZE);
const { BOT_BUILD_BLOCK_SECONDS } = require('../dist/tests/botBrain.cjs');

const GROUND_Y = types.GROUND_LEVEL;
const LOCAL_SOURCE = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');

function serverGame() {
  const game = new ServerGame();
  game.roundPhase = 'live';
  game.workshopIncomeRate = 0;
  game.workshopStock.blue = 500;
  game.workshopStock.red = 500;
  return game;
}

function trenchCtx(world, built, tRef) {
  return {
    world,
    serverTime: 0,
    targets: [],
    friendlyDroppedFlagPos: null,
    canSee: () => false,
    fireWeapon: () => {},
    buildBlock: (bot, pos) => {
      if (world.canBuild(pos.x, pos.y, pos.z)) {
        world.setVoxel(pos.x, pos.y, pos.z, 4, 3);
        built.push({ ...pos, at: tRef.t });
      }
    },
  };
}

test('server bots place trench blocks at the shared human build beat', () => {
  const world = new ServerWorld();
  const built = [];
  const tRef = { t: 0 };
  const ctx = trenchCtx(world, built, tRef);
  const post = { x: 8, y: GROUND_Y, z: types.BLUE_FLAG_POS.z + 26 };
  const bot = new ServerBot('bot-pace', post, 'blue', 'Pace');
  bot.role = 'support';
  bot.pinnedDownUntil = 1e6;
  bot.lastTrenchAt = -100;
  bot.startStructure(ctx, 'trench');
  for (let i = 0; i < 1600 && built.length < 10; i++) {
    tRef.t += 0.05;
    ctx.serverTime = tRef.t;
    bot.botUpdate(0.05, ctx);
  }
  assert.ok(built.length >= 8, `trench should still finish, got ${built.length} blocks`);
  assert.ok(built[0].at >= BOT_BUILD_BLOCK_SECONDS - 0.06,
    `first block waits for the build beat, got ${built[0].at.toFixed(2)}s`);
  for (let i = 1; i < built.length; i++) {
    const gap = built[i].at - built[i - 1].at;
    assert.ok(gap >= BOT_BUILD_BLOCK_SECONDS - 0.06,
      `blocks ${i - 1}->${i} came ${gap.toFixed(2)}s apart, expected >= ${BOT_BUILD_BLOCK_SECONDS}s`);
  }
  assert.match(LOCAL_SOURCE, /bot\.buildTimer = BOT_BUILD_BLOCK_SECONDS/,
    'offline bots use the same shared build beat');
});

test('server squads share a structure and put two builders on it', () => {
  const game = serverGame();
  const ids = [game.addBot('blue', 'Lead'), game.addBot('blue', 'Wing'), game.addBot('blue', 'Rear')];
  const [lead, wing, rear] = ids.map((id) => game.players.get(id));
  assert.equal(lead.squadId, 0);
  assert.equal(wing.squadId, lead.squadId);
  assert.equal(rear.squadId, lead.squadId);
  assert.equal(lead.squadLeaderId, null, 'the first of a squad leads');
  assert.equal(wing.squadLeaderId, lead.id, 'the other two follow it');
  assert.equal(rear.squadLeaderId, lead.id);

  const post = { x: 8, y: GROUND_Y, z: types.BLUE_FLAG_POS.z + 26 };
  for (const bot of [lead, wing, rear]) bot.position = { ...post };
  game.world.serverTime = 0;
  const ctx = game.getBotContext();
  lead.startStructure(ctx, 'trench');
  assert.equal(wing.stateName, 'TRENCH', 'a nearby follower joins the leader in TRENCH');
  assert.ok(lead.trenchPlan?.length > 0, 'leader keeps its half of the plan');
  assert.ok(wing.trenchPlan?.length > 0, 'follower takes the other half');
  const leadCells = new Set(lead.trenchPlan.map((c) => `${c.x},${c.y},${c.z}`));
  for (const cell of wing.trenchPlan) {
    assert.ok(!leadCells.has(`${cell.x},${cell.y},${cell.z}`),
      'the two builders never race for the same cell');
  }

  let t = 0;
  for (let i = 0; i < 300 && (lead.blocksPlaced < 3 || wing.blocksPlaced < 3); i++) {
    t += 0.05;
    game.world.serverTime = t;
    ctx.serverTime = t;
    for (const bot of [lead, wing]) bot.botUpdate(0.05, ctx);
  }
  assert.ok(lead.blocksPlaced >= 3 && wing.blocksPlaced >= 3,
    `both builders place blocks (lead ${lead.blocksPlaced}, wing ${wing.blocksPlaced})`);
});

test('a squad helper keeps its own blueprint and does not own the shared plan', () => {
  const game = serverGame();
  const ids = [game.addBot('blue', 'Lead'), game.addBot('blue', 'Wing')];
  const [lead, wing] = ids.map((id) => game.players.get(id));
  const post = { x: 8, y: GROUND_Y, z: types.BLUE_FLAG_POS.z + 26 };
  for (const bot of [lead, wing]) bot.position = { ...post };
  game.world.serverTime = 0;
  const ctx = game.getBotContext();

  // A follower with a pending blueprint cannot be switched out of BUILD.
  wing.botState = 'BUILD';
  wing.buildPlan = [{ x: post.x + 12, y: GROUND_Y + 2, z: post.z }];
  lead.startStructure(ctx, 'trench');
  assert.strictEqual(wing.stateName, 'BUILD', 'a follower mid-blueprint is not free to help');
  assert.strictEqual(wing.buildPlan.length, 1, 'its own blueprint is untouched');
  assert.ok(!wing.trenchPlan || wing.trenchPlan.length === 0, 'it is not handed trench cells');

  // A free follower that helps finishes the shared half: no credit, no annex.
  wing.botState = 'ADVANCE';
  wing.buildPlan = null;
  wing.baseEngineer = false;
  wing.engineer = true;
  wing.role = 'support';
  wing.fortifyStage = 0;
  wing.botBlocks = 40;
  wing.structuresCompleted.bunker = 0;
  wing.structuresCompleted.trench = 0;
  wing.lastStructureKind = 'bunker';
  wing.assistSquadBuild([{ x: post.x, y: GROUND_Y + 1, z: post.z }], post, 0);
  assert.strictEqual(wing.stateName, 'TRENCH');
  wing.lastTrenchCell = wing.trenchPlan.length;
  wing.structureBlocksPlaced = 1;
  wing.doTrench(ctx, 5);
  assert.strictEqual(wing.trenchDoneAt, 5, 'the shared half is done');
  assert.strictEqual(wing.structuresCompleted.bunker, 0, 'the helper does not credit its old kind');
  assert.strictEqual(wing.structuresCompleted.trench, 0, 'the helper does not credit the shared structure');
  wing.finishTrench(ctx, 8);
  assert.notStrictEqual(wing.stateName, 'TRENCH', 'the helper does not start an annex of its own');
  assert.ok(!wing.trenchPlan || wing.trenchPlan.length === 0, 'no new plan is started');
});

test('server squad follower far from the site is not pulled into the build', () => {
  const game = serverGame();
  const ids = [game.addBot('blue', 'Lead'), game.addBot('blue', 'Near'), game.addBot('blue', 'Far')];
  const [lead, near, far] = ids.map((id) => game.players.get(id));
  const post = { x: 8, y: GROUND_Y, z: types.BLUE_FLAG_POS.z + 26 };
  lead.position = { ...post };
  near.position = { ...post };
  far.position = { x: post.x, y: post.y, z: post.z + 200 };
  game.world.serverTime = 0;
  const ctx = game.getBotContext();
  lead.startStructure(ctx, 'trench');
  assert.equal(near.stateName, 'TRENCH', 'a nearby follower still joins the build');
  assert.equal(far.stateName === 'TRENCH', false, 'a distant follower does not join the build');
  assert.ok(!far.trenchPlan || far.trenchPlan.length === 0, 'the distant follower gets no cells');
});

test('server squad follower far from the leader is not pulled into a remote build', () => {
  const game = serverGame();
  const ids = [game.addBot('blue', 'Lead'), game.addBot('blue', 'Far'), game.addBot('blue', 'Near')];
  const [lead, far, near] = ids.map((id) => game.players.get(id));
  const site = { x: 8, y: GROUND_Y, z: types.BLUE_FLAG_POS.z + 26 };
  // The leader works 20m from the plan center; Far is 20m on the other side
  // (inside the site radius but 40m from the leader), Near stays with the lead.
  lead.position = { x: site.x + 20, y: site.y, z: site.z };
  near.position = { ...lead.position };
  far.position = { x: site.x - 20, y: site.y, z: site.z };
  game.world.serverTime = 0;
  const ctx = game.getBotContext();
  lead.startStructure(ctx, 'trench', { x: site.x, z: site.z });
  assert.equal(far.stateName === 'TRENCH', false, 'a follower far from the leader does not join');
  assert.ok(!far.trenchPlan || far.trenchPlan.length === 0, 'the distant follower gets no cells');
  assert.equal(near.stateName, 'TRENCH', 'the follower beside the leader still joins');
});

test('server shell guns answer enemy guns and structures (counter-battery)', () => {
  const game = serverGame();
  const blue = game.players.get(game.addBot('blue', 'Gunner'));
  blue.position = { x: 0, y: 8.5, z: 0 };
  const gun = game.createEmplacement('blue', types.emplacementSpec('mortar'), { ...blue.position }, 0);
  const redGun = game.createEmplacement('red', types.emplacementSpec('cannon'), { x: 0, y: 8.5, z: 42 }, Math.PI);
  assert.ok(redGun, 'enemy gun exists');
  const seat = game.botGunSeat(gun);
  const ctx = game.getBotContext();
  const area = blue.findGunAreaTarget(seat, ctx, null);
  assert.ok(area, 'area fire finds a target with no enemy body nearby');
  assert.ok(Math.hypot(area.x - 0, area.z - 42) < 4,
    `the round is aimed at the enemy gun, got (${area.x.toFixed(1)}, ${area.z.toFixed(1)})`);
});

function offlineGame(overrides) {
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    devMode: true,
    localTime: 100,
    playerTeam: 'blue',
    isSpectating: false,
    player: { isDead: true, position: { x: 400, y: 8.5, z: 400 }, velocity: { x: 0, y: 0, z: 0 } },
    redFlag: null,
    blueFlag: null,
    world: { getGroundHeight: () => 8.5 },
    localEmplacements: [],
  }, overrides);
  return game;
}

function localBot(overrides = {}) {
  return {
    name: 'Blue1', team: 'blue', isDead: false, hp: 60, maxHp: 130,
    position: new THREE.Vector3(0, 8.5, 0),
    velocity: new THREE.Vector3(),
    mesh: { rotation: { y: 0 } },
    squadId: 0, isLeading: false,
    isBuilding: false, isDigging: false, carryingFlag: false, nestId: null,
    buildCooldown: 0, buildTimer: 0, inventoryBlocks: 20,
    tacticalState: 'defending', tacticalStateTimer: 0,
    tacticalBlocksQueued: [],
    lastDamageTime: 0, lastAttackerName: null, lastAttackedAt: 0,
    coverTimer: 0, fleeUntil: 0, fleeX: 0, fleeZ: 0,
    isCrouching: false, crouchTimer: 0,
    ...overrides,
  };
}

test('offline shell guns target enemy emplacements too', () => {
  const build = { id: 'e1', kind: 'cannon', team: 'red', wreck: false,
    gunnerId: null, position: { x: 0, y: 8.5, z: 40 } };
  const game = offlineGame({
    bots: [],
    localEmplacements: [build],
    nestLineClear: () => true,
  });
  const nest = { id: 'n1', kind: 'mortar', team: 'blue', wreck: false,
    ammo: 8, position: { x: 0, y: 8.5, z: 0 } };
  const area = game.findNestAreaTarget(nest, 'blue');
  assert.ok(area, 'mortar area fire finds the enemy structure');
  assert.ok(Math.abs(area.x) < 3 && Math.abs(area.z - 40) < 3,
    `round lands on the enemy emplacement, got (${area.x.toFixed(1)}, ${area.z.toFixed(1)})`);

  const sightedGame = offlineGame({
    bots: [],
    localEmplacements: [build],
    world: { getGroundHeight: () => 8.5, raycast: () => null },
  });
  const sighted = sightedGame.findNestTarget(nest, 'blue');
  assert.ok(sighted, 'a visible enemy build is a direct target');
  assert.ok(Math.abs(sighted.z - 40) < 3, 'sighted target is the emplacement');
});

test('offline bots break away from incoming small-arms fire and duck into cover', () => {
  const bot = localBot();
  const attacker = { name: 'Red1', team: 'red', isDead: false,
    position: new THREE.Vector3(0, 8.5, 20) };
  const game = offlineGame({
    bots: [bot, attacker],
    player: { isDead: false, position: { x: 400, y: 8.5, z: 400 }, velocity: { x: 0, z: 0 } },
    playerTeam: 'blue',
    checkBotVoxelCollision: () => false,
    updateBotNameTag: () => {},
  });
  bot.lastDamageTime = Date.now();
  bot.lastAttackerName = 'Red1';
  bot.lastAttackedAt = Date.now();
  game.updateBotUnderFire(bot, 0.05, null);
  assert.ok(bot.fleeUntil > game.localTime, 'the hit starts a flee window');
  assert.ok(bot.fleeZ < -0.5, `flee direction runs away from the shooter, got z=${bot.fleeZ}`);
  assert.ok(bot.coverTimer > 0, 'cover cooldown is set so it does not twitch every frame');
  assert.equal(bot.isCrouching, true, 'it ducks while breaking contact');
});

test('offline squad mates split a build plan and build it together', () => {
  const leader = localBot({ name: 'Blue1', isLeading: true, tacticalState: 'defending' });
  const mate = localBot({ name: 'Blue2', position: new THREE.Vector3(4, 8.5, 1), tacticalState: 'defending' });
  const game = offlineGame({
    bots: [leader, mate],
    updateBotNameTag: () => {},
    bodyParts: undefined,
  });
  const cells = [
    { x: 0, y: 9, z: 2 }, { x: 1, y: 9, z: 2 }, { x: 2, y: 9, z: 2 }, { x: 3, y: 9, z: 2 },
  ];
  game.shareBotBuildPlan(leader, cells);
  assert.equal(mate.isBuilding, true, 'the squad mate takes a share of the build');
  assert.ok(mate.tacticalBlocksQueued.length > 0, 'the mate has cells to place');
  assert.ok(cells.length > 0, 'the leader keeps at least its first cell');
  assert.equal(cells[0].x, 0, 'leader keeps the front of the plan');
  const all = [...cells, ...mate.tacticalBlocksQueued].map((c) => `${c.x},${c.y},${c.z}`);
  assert.equal(new Set(all).size, 4, 'every cell is assigned exactly once');
  assert.match(LOCAL_SOURCE, /this\.shareBotBuildPlan\(bot, queued\)/, 'the build paths share plans');
});

test('offline squad followers close back onto their leader', () => {
  const leader = localBot({ name: 'Blue1', isLeading: true, position: new THREE.Vector3(0, 8.5, 40), squadId: 2 });
  const follower = localBot({ name: 'Blue2', position: new THREE.Vector3(0, 8.5, 0), squadId: 2 });
  const game = offlineGame({ bots: [leader, follower] });
  const found = game.botSquadLeader(follower);
  assert.equal(found, leader, 'the follower finds its squad leader');
  assert.equal(game.botSquadLeader(leader), null, 'the leader does not follow itself');
  assert.match(LOCAL_SOURCE, /SQUAD_FOLLOW_GAP/, 'advancing followers use the shared follow gap');
});

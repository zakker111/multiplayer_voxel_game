// Beta development rules (`SERVER_BETA=1`): every structure caps at four per
// team (the cannon at its own three), an ammo-cache blueprint refills the team's
// guns when placed, and the cache does not exist outside beta. The client mirrors the same table through
// emplacementTeamLimit(), so these assertions pin the shared numbers too.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const { ServerBot } = require('../dist/tests/serverBot.cjs');
const sharedLayout = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
sharedLayout.applyWorldSize(sharedLayout.DEFAULT_WORLD_SIZE);
const {
  EMPLACEMENTS, emplacementSpec, emplacementTeamLimit, customEmplacementLimit,
  DEFAULT_CUSTOM_MATCH_SETTINGS, emplacementAmmoCap, normalizeCustomMatchSettings,
  AMMO_CACHE_RADIUS, BETA_STRUCTURE_LIMIT, GROUND_LEVEL,
} = sharedLayout;
process.env.SERVER_BOT_COUNT = '0';

const KINDS = Object.keys(EMPLACEMENTS);

const setup = (team = 'blue') => {
  const game = new ServerGame();
  const frames = [];
  const id = game.addPlayer({ send: (data) => frames.push(JSON.parse(data)), isOpen: () => true });
  game.handleMessage(id, { type: 'join', team });
  const player = game.players.get(id);
  const workshop = game.getWorkshops()[team].position;
  player.position = { x: workshop.x - 3, y: workshop.y, z: workshop.z + 5 };
  return { game, id, frames, player };
};

test('beta bots spawn with fifty blocks and a refill restores that budget', () => {
  // Bots read their budget at spawn (and on every death refill), so both paths
  // have to use the beta number, not the standard constant.
  const botWith = (beta) => {
    process.env.SERVER_BETA = beta ? '1' : '';
    try {
      return new ServerBot('test_bot', { x: 0, y: GROUND_LEVEL, z: 0 }, 'blue', 'TestBot');
    } finally {
      process.env.SERVER_BETA = '';
    }
  };

  assert.equal(botWith(false).remainingBlocks, 36, 'a standard bot keeps the 36-block budget');
  assert.equal(botWith(true).remainingBlocks, 50, 'a beta bot spawns with fifty blocks');

  const refilled = botWith(true);
  refilled.botBlocks = 3;
  // The refill re-reads the setting at call time, so beta has to be on here too.
  process.env.SERVER_BETA = '1';
  try {
    refilled.refillBlocks();
  } finally {
    process.env.SERVER_BETA = '';
  }
  assert.equal(refilled.remainingBlocks, 50, 'the refill restores the beta budget');
});

test('beta caps every structure at four per team but the cannon at three', () => {
  for (const kind of KINDS) {
    const cap = kind === 'cannon' ? EMPLACEMENTS.cannon.teamLimit : BETA_STRUCTURE_LIMIT;
    assert.equal(emplacementTeamLimit(kind, true), cap, `${kind} caps at ${cap} in beta`);
    assert.equal(emplacementTeamLimit(kind, false), EMPLACEMENTS[kind].teamLimit, `${kind} keeps its own limit outside beta`);
  }
  assert.equal(BETA_STRUCTURE_LIMIT, 4);
  assert.equal(emplacementTeamLimit('cannon', true), 3, 'the beta rule does not lift the cannon past three');
});

test('the Custom Match beta checkbox applies the beta caps over custom limits', () => {
  const beta = {
    ...DEFAULT_CUSTOM_MATCH_SETTINGS,
    betaRules: true,
    mgNestTeamLimit: 9,
    cannonTeamLimit: 9,
  };
  assert.equal(customEmplacementLimit(beta, 'mgNest', false), 4, 'beta caps the nest at 4');
  assert.equal(customEmplacementLimit(beta, 'cannon', false), 3, 'beta keeps the cannon at 3');
  const custom = { ...beta, betaRules: false };
  assert.equal(customEmplacementLimit(custom, 'mgNest', false), 9, 'without beta the custom limit wins');
  assert.equal(customEmplacementLimit(custom, 'cannon', false), 9, 'including the cannon limit');
});

test('the ammo cache is beta-only at the bench', () => {
  const { game, id, frames } = setup();
  game.workshopStock.blue = 500;

  process.env.SERVER_BETA = '';
  game.handleMessage(id, { type: 'craftBlueprint', kind: 'ammoCache', slot: 0 });
  assert.equal(game.craftedBlueprints.get(id)?.[0] ?? null, null, 'standard bench refuses the cache');
  assert.equal(
    frames.filter((f) => f.type === 'emplacementMessage' && f.message === 'That is not a real blueprint').length,
    1,
  );

  process.env.SERVER_BETA = '1';
  game.handleMessage(id, { type: 'craftBlueprint', kind: 'ammoCache', slot: 0 });
  assert.deepEqual(game.craftedBlueprints.get(id), ['ammoCache', null, null], 'a beta bench crafts it');
});

test('placing an ammo cache refills friendly guns in range up to their cap', () => {
  process.env.SERVER_BETA = '1';
  const { game } = setup();
  const cannonSpec = emplacementSpec('cannon');
  const nestSpec = emplacementSpec('mgNest');

  const inRange = game.createEmplacement('blue', cannonSpec, { x: 0, y: 10, z: 0 }, 0);
  const nearEdge = game.createEmplacement('blue', nestSpec, { x: AMMO_CACHE_RADIUS - 1, y: 10, z: 0 }, 0);
  const farAway = game.createEmplacement('blue', cannonSpec, { x: AMMO_CACHE_RADIUS + 5, y: 10, z: 0 }, 0);
  const enemy = game.createEmplacement('red', cannonSpec, { x: 1, y: 10, z: 1 }, 0);
  for (const gun of [inRange, nearEdge, farAway, enemy]) gun.ammo = 0;

  const rearmed = game.rearmTeamGuns('blue', { x: 0, y: 10, z: 0 });

  assert.equal(rearmed, 2, 'both friendly guns in range took rounds');
  assert.equal(inRange.ammo, emplacementAmmoCap(cannonSpec.kind));
  assert.equal(nearEdge.ammo, emplacementAmmoCap(nestSpec.kind));
  assert.equal(farAway.ammo, 0, 'a gun outside the radius stays dry');
  assert.equal(enemy.ammo, 0, 'the cache never feeds the other team');
});

test('beta lets a team field more than the standard limit of a structure', () => {
  process.env.SERVER_BETA = '1';
  const { game } = setup();
  game.workshopStock.blue = 2000;
  const nestSpec = emplacementSpec('mgNest');

  // Standard play allows two nests per team; beta allows four.
  for (let i = 0; i < 3; i++) {
    game.createEmplacement('blue', nestSpec, { x: i * 6, y: 10, z: 20 }, 0);
  }

  const options = game.botEmplacementOptions('blue');
  assert.ok(options.some((option) => option.kind === 'mgNest'), 'bots may still build a nest under the beta cap');
  assert.ok(!options.some((option) => option.kind === 'ammoCache'), 'bots leave the support cache to humans');
});


test('a partial Custom Match object defaults a missing respawnBlocks to null', () => {
  const partial = { ...DEFAULT_CUSTOM_MATCH_SETTINGS };
  delete partial.respawnBlocks;
  const normalized = normalizeCustomMatchSettings(partial);
  assert.equal(normalized.respawnBlocks, null, 'missing means "same stack as spawn"');
  assert.equal(normalized.playerStartingBlocks, DEFAULT_CUSTOM_MATCH_SETTINGS.playerStartingBlocks,
    'the other values survive');
});

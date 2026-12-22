// Emplacement foundation (Phase 4): the kind table, the bench craft step and
// server-side placement validation. No client UI yet — these drive the server
// directly through the same protocol messages a client will send.
//
// Cost model: the bench charges the full spec cost when a blueprint is crafted
// into one of three slots; placing that blueprint is free and consumes the slot.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const { EMPLACEMENTS, emplacementSpec, WRECK_LIFETIME_SECONDS, JEEP_IDLE_LIFETIME_SECONDS } = require('../dist/tests/sharedTypes.cjs');
const types = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
types.applyWorldSize(types.DEFAULT_WORLD_SIZE);
process.env.SERVER_BOT_COUNT = '0';

/** Footprint samples the server's ground check uses. */
const SAMPLES = [[0, 0], [-1, -1], [-1, 1], [1, -1], [1, 1], [-2, 0], [2, 0], [0, -2], [0, 2]];

const groundTop = (game, x, z) => {
  for (let y = 40; y > -20; y--) if (game.world.isSolid(Math.round(x), y, Math.round(z))) return y + 0.5;
  return null;
};

const isFlat = (game, x, z) => {
  const tops = SAMPLES.map(([ox, oz]) => groundTop(game, x + ox, z + oz));
  if (tops.some((top) => top === null)) return false;
  const high = Math.max(...tops), low = Math.min(...tops);
  return high - low <= 0 && high > 0;
};

/** Flat, non-overlapping spots in the mid-map band so they clear both bases,
 *  the workshops and the bench (where the player stands to craft). */
const findSpots = (game, count) => {
  const spots = [];
  for (let z = -30; z <= 30; z += 3) {
    for (let x = -60; x <= 60; x += 3) {
      if (Math.abs(x) < 15) continue;           // clear of the workshop band
      if (Math.abs(z) > 50) continue;           // clear of the flag stands
      if (!isFlat(game, x, z)) continue;
      if (spots.some((s) => Math.hypot(s.x - x, s.z - z) < 5)) continue;
      spots.push({ x, y: groundTop(game, x, z), z });
      if (spots.length >= count) return spots;
    }
  }
  return spots;
};

/** A joined player standing at their team's bench, plus the frames the server
 *  sent them. Bots are off, so the first human id is the one we control. */
const setup = (team = 'blue') => {
  const game = new ServerGame();
  // Exact stock arithmetic below: no HQ trickle while the clock is advanced.
  game.workshopIncomeRate = 0;
  const frames = [];
  const id = game.addPlayer({ send: (data) => frames.push(JSON.parse(data)), isOpen: () => true });
  game.handleMessage(id, { type: 'join', team });
  const player = game.players.get(id);

  // The bench sits at the workshop centre + BENCH_OFFSET, inside the protected
  // workshop cells. The player must stand there to craft.
  const workshop = game.getWorkshops()[team].position;
  const bench = { x: workshop.x - 3, y: workshop.y, z: workshop.z + 5 };
  player.position = { ...bench };

  return { game, id, player, frames, workshop, bench };
};

const craft = (game, id, kind, slot) =>
  game.handleMessage(id, { type: 'craftBlueprint', kind, slot });

const place = (game, id, kind, spot, yaw = 0, slot = 0) => {
  // The server refuses remote placement; step the owner onto the spot while
  // placing, then restore them to wherever the test had them.
  const player = game.players.get(id);
  const saved = player ? { ...player.position } : null;
  if (player) player.position = { x: spot.x - 3.5, y: spot.y, z: spot.z };
  game.handleMessage(id, { type: 'placeEmplacement', kind, position: spot, yaw, slot });
  if (player && saved) player.position = saved;
};

/** X is five seconds of hands-on work with the key held: refresh every hold,
 *  then run the server clock. Releasing X longer than the grace drops the work. */
const finishDismantle = (game) => {
  for (let i = 0; i < 60; i++) {
    for (const [playerId, pending] of [...game.dismantles]) {
      game.handleMessage(playerId, { type: 'dismantleEmplacement', emplacementId: pending.emplacementId });
    }
    game.update(0.1);
  }
};

const message = (frames, text) =>
  frames.filter((f) => f.type === 'emplacementMessage' && f.message === text);

test('the opening stockpile pays for an MG nest at the bench', () => {
  // The nest is the build the bench exists for. With a start stockpile under
  // its 70 blocks the craft is refused on the first click of a round, which
  // reads as a broken bench (and bots, which never mine, could never field one
  // at all until teammates deposited).
  const { game, id, frames } = setup('blue');
  craft(game, id, 'mgNest', 0);
  assert.deepEqual(
    frames.filter((f) => f.type === 'blueprintsUpdated').at(-1)?.blueprints,
    ['mgNest', null, null],
    `refused with: ${frames.filter((f) => f.type === 'emplacementMessage').map((f) => f.message).join(', ')}`,
  );
});

test('every emplacement kind is a complete spec', () => {
  const kinds = ['mgNest', 'cannon', 'mortar', 'supplyCrate', 'spottingPost', 'ammoCache'];
  assert.deepEqual(Object.keys(EMPLACEMENTS).sort(), [...kinds].sort());

  for (const kind of kinds) {
    const spec = emplacementSpec(kind);
    assert.ok(spec, `${kind} exists`);
    assert.ok(spec.cost > 0, `${kind} costs blocks`);
    assert.ok(spec.maxHp > 0, `${kind} has health`);
    assert.ok(spec.teamLimit >= 1, `${kind} has a team limit`);
    assert.ok(spec.halfWidth > 0 && spec.halfLength > 0 && spec.height > 0, `${kind} has a footprint`);
  }

  for (const gun of ['mgNest', 'cannon', 'mortar']) {
    const spec = emplacementSpec(gun);
    assert.ok(spec.ammo > 0, `${gun} carries ammo`);
    assert.ok(spec.arc > 0, `${gun} has a firing arc`);
    assert.ok(spec.maxRange > 0, `${gun} has a range`);
  }
  assert.ok(emplacementSpec('mortar').minRange > 0, 'indirect fire needs a minimum range');

  for (const support of ['supplyCrate', 'spottingPost', 'ammoCache']) {
    assert.equal(emplacementSpec(support).ammo, 0, `${support} is unarmed`);
    assert.equal(emplacementSpec(support).arc, 0, `${support} is unarmed`);
  }
  assert.equal(emplacementSpec('tank'), undefined, 'unknown kinds have no spec');
  assert.equal(emplacementSpec('toString'), undefined, 'prototype keys are not specs');
});

test('crafting at the bench charges the cost and fills the slot', () => {
  const { game, id, frames } = setup();
  const spec = emplacementSpec('mgNest');
  game.workshopStock.blue = 200;

  craft(game, id, 'mgNest', 0);

  assert.deepEqual(game.craftedBlueprints.get(id), ['mgNest', null, null], 'slot 1 holds the blueprint');
  assert.equal(game.workshopStock.blue, 200 - spec.cost, 'the bench charged the spec cost');
  const update = frames.filter((f) => f.type === 'blueprintsUpdated').pop();
  assert.deepEqual(update?.blueprints, ['mgNest', null, null], 'the crafter is told about the slot');
});

test('crafting is refused away from the bench, with junk input, and into a full slot', () => {
  const { game, id, frames } = setup();
  game.workshopStock.blue = 200;

  craft(game, id, 'mgNest', 0);
  assert.equal(game.craftedBlueprints.get(id)?.[0], 'mgNest');

  craft(game, id, 'mgNest', 0);
  assert.equal(message(frames, 'That slot already has a blueprint in it').length, 1, 'an occupied slot refuses');

  craft(game, id, 'tank', 1);
  assert.equal(message(frames, 'That is not a real blueprint').length, 1, 'unknown kinds refuse');

  craft(game, id, 'mgNest', 9);
  assert.equal(message(frames, 'Choose slot 1, 2 or 3').length, 1, 'out-of-range slots refuse');

  game.players.get(id).position = { x: 0, y: 40, z: 0 };
  craft(game, id, 'cannon', 1);
  assert.equal(message(frames, 'Stand at your blueprint bench to craft').length, 1, 'distance refuses');

  assert.deepEqual(game.craftedBlueprints.get(id), ['mgNest', null, null], 'only the first craft landed');
  assert.equal(game.workshopStock.blue, 200 - emplacementSpec('mgNest').cost, 'refusals cost nothing');
});

test('an unaffordable craft is refused and costs nothing', () => {
  const { game, id, frames } = setup();
  const spec = emplacementSpec('cannon');
  game.workshopStock.blue = spec.cost - 1;
  // Joining already sends the (empty) slot state, so only frames after this
  // count as the craft's own updates.
  const sent = () => frames.filter((f) => f.type === 'blueprintsUpdated').length;
  const before = sent();

  craft(game, id, 'cannon', 0);

  assert.equal(message(frames, 'Not enough workshop blocks for that build').length, 1);
  assert.equal(game.workshopStock.blue, spec.cost - 1, 'no charge for a refusal');
  assert.equal(game.craftedBlueprints.get(id), undefined, 'no slot was created');
  assert.equal(sent(), before, 'and no slot update');
});

test('the bench refuses a build the team is already at its limit for', () => {
  // The limit used to bite only at placement, so the bench happily charged for
  // a build the team could never put down. Refuse before the charge instead.
  const { game, id, frames } = setup();
  const [spot] = findSpots(game, 1);
  assert.ok(spot, 'the generated terrain has a flat spot to build on');
  game.workshopStock.blue = 400;

  craft(game, id, 'spottingPost', 0);
  place(game, id, 'spottingPost', spot, 0, 0);
  assert.equal(
    [...game.emplacements.values()].filter((e) => e.kind === 'spottingPost' && e.team === 'blue' && !e.wreck).length,
    1,
    'one spotting post stands, which is the whole team limit',
  );
  const stock = game.workshopStock.blue;

  craft(game, id, 'spottingPost', 1);
  assert.ok(
    frames.some((f) => f.type === 'emplacementMessage' && /Team already has 1\/1/.test(f.message)),
    `refused with: ${frames.filter((f) => f.type === 'emplacementMessage').map((f) => f.message).join(', ')}`,
  );
  assert.equal(game.workshopStock.blue, stock, 'a refused craft costs the team nothing');
  assert.deepEqual(game.craftedBlueprints.get(id), [null, null, null], 'and fills no slot');

  // The guard is per build, not a latch on the bench: other builds still craft.
  craft(game, id, 'mgNest', 1);
  assert.equal(game.craftedBlueprints.get(id)?.[1], 'mgNest', 'another build is still craftable');
});

test('the offline bench refuses a craft at the team limit before charging', () => {
  // The client Game needs a canvas, so this one is a source check: the order of
  // the two statements is the guarantee that no stock is spent.
  const src = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
  const craft = src.slice(src.indexOf('private craftLocalBlueprint'));
  const guard = craft.indexOf('customEmplacementLimit(spec.kind)');
  const charge = craft.indexOf('workshop.stock -= spec.cost');
  assert.ok(guard !== -1, 'the offline craft reads the same team limit as the server');
  assert.ok(charge !== -1, 'the offline craft still charges the bench');
  assert.ok(guard < charge, 'the limit is refused before the charge');
  assert.match(
    craft.slice(0, charge),
    /craftedSlots\.filter\(entry => entry === kind\)/,
    'blueprints already in a slot count toward the limit too',
  );
});

test('a valid placement consumes the crafted blueprint and stores its spec stats', () => {
  const { game, id } = setup();
  const [spot] = findSpots(game, 1);
  assert.ok(spot, 'the generated terrain has a flat spot to build on');
  game.workshopStock.blue = 200;

  const craftCost = emplacementSpec('mgNest').cost;
  craft(game, id, 'mgNest', 0);
  assert.equal(game.craftedBlueprints.get(id)?.[0], 'mgNest', 'the slot now holds the blueprint');

  place(game, id, 'mgNest', spot, 0, 0);

  assert.equal(game.emplacements.size, 1);
  const built = [...game.emplacements.values()][0];
  const spec = emplacementSpec('mgNest');
  assert.equal(built.kind, 'mgNest');
  assert.equal(built.team, 'blue');
  assert.equal(built.hp, spec.maxHp);
  assert.equal(built.ammo, spec.ammo);
  assert.equal(built.position.y, spot.y, 'snapped to the server ground');
  assert.equal(game.workshopStock.blue, 200 - craftCost, 'stock only moved at the bench, not at placement');
  assert.equal(game.craftedBlueprints.get(id)?.[0], null, 'the slot is empty after placement');
});

test('placing an empty or mismatched slot is refused', () => {
  const { game, id } = setup();
  const [spot] = findSpots(game, 1);
  game.workshopStock.blue = 200;

  place(game, id, 'mgNest', spot, 0, 0);
  assert.equal(game.emplacements.size, 0, 'no blueprint, no build');
  assert.equal(game.workshopStock.blue, 200, 'and nothing was charged');

  craft(game, id, 'mgNest', 0);
  place(game, id, 'cannon', spot, 0, 0);
  assert.equal(game.emplacements.size, 0, 'the slot holds a different kind');
  assert.equal(game.craftedBlueprints.get(id)?.[0], 'mgNest', 'the mismatched attempt spent nothing');
});

test('nothing can be placed near the enemy base', () => {
  const { game, id } = setup('blue');
  game.workshopStock.blue = 200;

  craft(game, id, 'mortar', 0);
  place(game, id, 'mortar', { x: types.RED_FLAG_POS.x, y: 10, z: types.RED_FLAG_POS.z }, 0, 0);

  assert.equal(game.emplacements.size, 0);
  assert.equal(game.craftedBlueprints.get(id)?.[0], 'mortar', 'the refused build keeps its blueprint');
});

test('a spot claimed twice is refused the second time', () => {
  const { game, id } = setup();
  const [spot] = findSpots(game, 1);
  game.workshopStock.blue = 200;

  craft(game, id, 'mgNest', 0);
  place(game, id, 'mgNest', spot, 0, 0);
  craft(game, id, 'mgNest', 0);
  place(game, id, 'mgNest', spot, 0, 0);

  assert.equal(game.emplacements.size, 1);
  assert.equal(game.workshopStock.blue, 200 - emplacementSpec('mgNest').cost * 2, 'both crafts were paid for');
  assert.equal(game.craftedBlueprints.get(id)?.[0], 'mgNest', 'the blocked spot kept its blueprint');
});

test('blueprints in your slots count toward the per-team limit', () => {
  // One per team: the first blueprint fills the allowance on its own, so a
  // second one would sit in a slot forever. The bench must not sell it.
  const { game, id, frames } = setup();
  const spec = emplacementSpec('spottingPost');
  game.workshopStock.blue = 500;

  craft(game, id, 'spottingPost', 0);
  assert.deepEqual(game.craftedBlueprints.get(id), ['spottingPost', null, null], 'the first blueprint is bought');
  const stock = game.workshopStock.blue;

  craft(game, id, 'spottingPost', 1);
  assert.ok(
    frames.some((f) => f.type === 'emplacementMessage' && /already in slot 5/.test(f.message)),
    `expected a spare refusal, got: ${frames.filter((f) => f.type === 'emplacementMessage').map((f) => f.message).join(', ')}`,
  );
  assert.equal(game.workshopStock.blue, stock, 'the refused spare costs nothing');
  assert.deepEqual(game.craftedBlueprints.get(id), ['spottingPost', null, null], 'and fills no slot');
  assert.equal(spec.teamLimit, 1, 'this test relies on the post being one per team');
});

test('the per-team limit stops the build after its allowance', () => {
  const { game, id, frames } = setup();
  const spec = emplacementSpec('mgNest');
  const spots = findSpots(game, spec.teamLimit + 1);
  assert.ok(spots.length > spec.teamLimit, 'needs one more flat spot than the limit');
  game.workshopStock.blue = 300;

  // Both blueprints are bought while nothing stands: together they commit the
  // whole allowance, and both of them can still be placed.
  for (let slot = 0; slot < spec.teamLimit; slot++) craft(game, id, 'mgNest', slot);
  assert.deepEqual(game.craftedBlueprints.get(id), ['mgNest', 'mgNest', null], 'both slots were paid for');

  // A third would be a spare that could never be placed.
  craft(game, id, 'mgNest', 2);
  assert.ok(
    frames.some((f) => f.type === 'emplacementMessage' && /already in slot 5/.test(f.message)),
    `expected a spare refusal, got: ${frames.filter((f) => f.type === 'emplacementMessage').map((f) => f.message).join(', ')}`,
  );
  assert.equal(game.workshopStock.blue, 300 - spec.cost * spec.teamLimit, 'the refused spare cost nothing');

  for (let i = 0; i < spec.teamLimit; i++) place(game, id, 'mgNest', spots[i], 0, i);
  assert.equal(game.emplacements.size, spec.teamLimit, 'only the allowed number stands');
  assert.deepEqual(game.craftedBlueprints.get(id), [null, null, null], 'both slots were consumed');

  // With the builds on the ground the message names the team limit instead.
  craft(game, id, 'mgNest', 0);
  assert.ok(
    frames.some((f) => f.type === 'emplacementMessage' && /Team already has 2\/2/.test(f.message)),
    `expected a limit refusal, got: ${frames.filter((f) => f.type === 'emplacementMessage').map((f) => f.message).join(', ')}`,
  );
  assert.equal(game.workshopStock.blue, 300 - spec.cost * spec.teamLimit, 'a refused craft costs the team nothing');
  assert.equal(game.craftedBlueprints.get(id)?.[2], null, 'and fills no slot');
});

test('a blueprint in a craft slot counts alongside the placed builds', () => {
  // The exact hole this guards: only one nest stands, so a count of placed
  // builds alone still has room — but a second blueprint is already paid for in
  // a slot and will take that room, so the bench must not sell a third.
  const { game, id, frames } = setup();
  const nest = emplacementSpec('mgNest');          // two per team
  assert.equal(nest.teamLimit, 2, 'this test relies on a two-per-team build');
  const spots = findSpots(game, 2);
  game.workshopStock.blue = 190;

  craft(game, id, 'mgNest', 0);
  game.createEmplacement('blue', nest, spots[0], 0);
  const stock = game.workshopStock.blue;

  craft(game, id, 'mgNest', 1);
  assert.ok(
    frames.some((f) => f.type === 'emplacementMessage' && /already in slot 5/.test(f.message)),
    `refused with: ${frames.filter((f) => f.type === 'emplacementMessage').map((f) => f.message).join(', ')}`,
  );
  assert.equal(game.workshopStock.blue, stock, 'the refused spare costs the team nothing');
  assert.deepEqual(game.craftedBlueprints.get(id), ['mgNest', null, null], 'and fills no slot');

  // A second build outside the bench fills the allowance. The spare is still
  // the buyer's: it stays in the slot until it is placed (a build comes down)
  // or handed back at the bench — it is never taken out of the inventory.
  game.createEmplacement('blue', nest, spots[1], 0);
  assert.deepEqual(game.craftedBlueprints.get(id), ['mgNest', null, null], 'the spare stays, not stranded and not vanished');
  assert.equal(game.workshopStock.blue, stock, 'and no refund moves blocks behind the buyer');

  // With the placed count at the limit, the refusal names the builds.
  craft(game, id, 'mgNest', 1);
  assert.ok(
    frames.some((f) => f.type === 'emplacementMessage' && /Team already has 2\/2/.test(f.message)),
    'the placed builds are named once they alone fill the allowance',
  );
  assert.equal(game.workshopStock.blue, stock, 'still nothing spent');
  assert.equal(game.craftedBlueprints.get(id)?.[1], null, 'and still no slot filled');
});

test('a teammate holding a blueprint fills the team limit for everyone', () => {
  // The limit is per team, so a spare in a teammate's slot is just as much a
  // future team slot as one in your own. Buying another would be dead stock.
  const { game, id, workshop } = setup();
  const mateFrames = [];
  const mateId = game.addPlayer({ send: (data) => mateFrames.push(JSON.parse(data)), isOpen: () => true });
  game.handleMessage(mateId, { type: 'join', team: 'blue' });
  game.players.get(mateId).position = { x: workshop.x - 3, y: workshop.y, z: workshop.z + 5 };
  game.workshopStock.blue = 600;

  craft(game, id, 'spottingPost', 0);   // the post is one per team
  const stock = game.workshopStock.blue;
  craft(game, mateId, 'spottingPost', 0);

  assert.ok(
    mateFrames.some((f) => f.type === 'emplacementMessage' && /teammate is holding 1 Spotting post/.test(f.message)),
    `expected a teammate refusal, got: ${mateFrames.filter((f) => f.type === 'emplacementMessage').map((f) => f.message).join(', ')}`,
  );
  assert.equal(game.workshopStock.blue, stock, 'the refusal costs the team nothing');
  const update = mateFrames.filter((f) => f.type === 'blueprintsUpdated').at(-1);
  assert.equal(update?.teamBlueprints?.spottingPost, 1, 'the tally reaches teammates, who need it for their bench');

  // Once the spare goes down the refusal names the placed build instead.
  place(game, id, 'spottingPost', findSpots(game, 1)[0], 0, 0);
  craft(game, mateId, 'spottingPost', 0);
  assert.ok(
    mateFrames.some((f) => f.type === 'emplacementMessage' && /Team already has 1\/1/.test(f.message)),
    'the placed build is named once nothing is in a slot',
  );
});

test('a spare the team limit outgrows stays in the holder\'s slot', () => {
  // Bot construction never came through a slot, so it can fill the allowance
  // after a spare was paid for. The spare is still the player's purchase: it
  // stays in the slot (the HUD keeps showing it), the limit refuses the
  // placement until a build is gone, and the bench's return is how the holder
  // gets the blocks back. It used to be yanked out of the inventory with the
  // refund dropped into team stock, which read as "my blueprint just vanished".
  const { game, id, frames } = setup();
  const spec = emplacementSpec('mgNest');
  const spots = findSpots(game, 3);
  assert.ok(spots.length >= 3, 'needs three flat spots');
  game.workshopStock.blue = 190;
  assert.equal(spec.teamLimit, 2, 'this test relies on a two-per-team build');

  craft(game, id, 'mgNest', 0);
  const spent = game.workshopStock.blue;
  game.createEmplacement('blue', spec, spots[0], 0);
  assert.deepEqual(game.craftedBlueprints.get(id), ['mgNest', null, null], 'one build still leaves the spare a place');

  game.createEmplacement('blue', spec, spots[1], 0);
  assert.deepEqual(game.craftedBlueprints.get(id), ['mgNest', null, null], 'the spare survives the team limit filling up');
  assert.equal(game.workshopStock.blue, spent, 'and no silent refund moves blocks around');
  assert.equal(frames.filter((f) => f.type === 'blueprintsUpdated').at(-1)?.teamBlueprints?.mgNest, 1,
    'the team tally still counts the held spare');

  // The limit refuses the placement, with the count in the reason.
  place(game, id, 'mgNest', spots[2], 0, 0);
  assert.deepEqual(game.craftedBlueprints.get(id), ['mgNest', null, null], 'a refused placement spends nothing');
  assert.ok(
    frames.some((f) => f.type === 'emplacementMessage' && /Team already has 2\/2/.test(f.message)),
    `expected a limit refusal, got: ${frames.filter((f) => f.type === 'emplacementMessage').map((f) => f.message).join(', ')}`,
  );

  const standing = () => [...game.emplacements.values()].filter((e) => !e.wreck && e.kind === 'mgNest').length;
  assert.equal(standing(), 2, 'the allowance stays full');

  // Once a build is gone the held spare can go down, so nothing is dead stock.
  const wrecked = [...game.emplacements.values()].find((e) => e.kind === 'mgNest');
  wrecked.wreck = true;
  place(game, id, 'mgNest', spots[2], 0, 0);
  assert.deepEqual(game.craftedBlueprints.get(id), [null, null, null], 'the held spare is placed after all');
  assert.equal(standing(), 2, 'and the line is back to its allowance');
});

test('a crafted blueprint can be returned at the bench for its cost', () => {
  const { game, id, frames } = setup();
  const spec = emplacementSpec('cannon');
  game.workshopStock.blue = 150;

  craft(game, id, 'cannon', 0);
  const spent = game.workshopStock.blue;
  game.handleMessage(id, { type: 'returnBlueprint', slot: 0 });

  assert.deepEqual(game.craftedBlueprints.get(id), [null, null, null], 'the slot is free again');
  assert.equal(game.workshopStock.blue, spent + spec.cost, 'the full bench cost comes back');
  const update = frames.filter((f) => f.type === 'blueprintsUpdated').at(-1);
  assert.deepEqual(update?.blueprints, [null, null, null], 'the client is told the slot is empty');
  assert.equal(update?.teamBlueprints?.cannon, undefined, 'and the team tally drops it');
  assert.ok(frames.some((f) => f.type === 'emplacementMessage' && /Returned Cannon to team stock/.test(f.message)),
    'the player is told what happened');

  // The freed cost can then buy the build again, so a return is not a write-off.
  craft(game, id, 'cannon', 2);
  assert.equal(game.craftedBlueprints.get(id)?.[2], 'cannon', 'the returned stock crafts again');
});

test('returning is refused away from the bench and out of an empty slot', () => {
  const { game, id, frames, workshop } = setup();
  const spec = emplacementSpec('cannon');
  game.workshopStock.blue = 150;

  craft(game, id, 'cannon', 0);
  const spent = game.workshopStock.blue;

  game.players.get(id).position = { x: workshop.x + 40, y: workshop.y, z: workshop.z };
  game.handleMessage(id, { type: 'returnBlueprint', slot: 0 });
  assert.equal(game.craftedBlueprints.get(id)?.[0], 'cannon', 'the blueprint stays far from the bench');
  assert.equal(game.workshopStock.blue, spent, 'and nothing is refunded');
  assert.ok(frames.some((f) => f.type === 'emplacementMessage' && /Stand at your blueprint bench/.test(f.message)));

  game.players.get(id).position = { x: workshop.x - 3, y: workshop.y, z: workshop.z + 5 };
  game.handleMessage(id, { type: 'returnBlueprint', slot: 1 });
  assert.equal(game.workshopStock.blue, spent, 'an empty slot refunds nothing');
  assert.ok(frames.some((f) => f.type === 'emplacementMessage' && /slot is empty/.test(f.message)));
  assert.equal(game.craftedBlueprints.get(id)?.[0], 'cannon', 'and the real blueprint is untouched');
  assert.equal(spec.cost > 0, true);
});

test('junk kinds and off-ground positions are ignored', () => {
  const { game, id } = setup();
  const [spot] = findSpots(game, 1);
  game.workshopStock.blue = 200;
  craft(game, id, 'mgNest', 0);

  place(game, id, 'tank', spot, 0, 0);
  place(game, id, 'mgNest', { x: Number.NaN, y: 0, z: 0 }, 0, 0);
  place(game, id, 'mgNest', { x: spot.x, y: spot.y + 20, z: spot.z }, 0, 0);

  assert.equal(game.emplacements.size, 0, 'nothing was built');
  assert.equal(game.workshopStock.blue, 200 - emplacementSpec('mgNest').cost, 'only the craft was charged');
  assert.equal(game.craftedBlueprints.get(id)?.[0], 'mgNest', 'the blueprint was not consumed');
});

test('each team pays from its own stockpile', () => {
  const { game, id: blueId } = setup('blue');
  const redId = game.addPlayer({ send: () => {}, isOpen: () => true });
  game.handleMessage(redId, { type: 'join', team: 'red' });
  const redPlayer = game.players.get(redId);
  const redWorkshop = game.getWorkshops().red.position;
  redPlayer.position = { x: redWorkshop.x - 3, y: redWorkshop.y, z: redWorkshop.z + 5 };

  const spots = findSpots(game, 2);
  assert.ok(spots.length >= 2, 'needs two flat spots');
  game.workshopStock.blue = 200;
  game.workshopStock.red = 200;
  const crateCost = emplacementSpec('supplyCrate').cost;

  craft(game, blueId, 'supplyCrate', 0);
  craft(game, redId, 'supplyCrate', 1);
  place(game, blueId, 'supplyCrate', spots[0], 0, 0);
  place(game, redId, 'supplyCrate', spots[1], 0, 1);

  assert.equal(game.emplacements.size, 2);
  assert.equal(game.workshopStock.blue, 200 - crateCost);
  assert.equal(game.workshopStock.red, 200 - crateCost);
  assert.equal(game.craftedBlueprints.get(blueId)?.[0], null, 'blue blueprint consumed');
  assert.equal(game.craftedBlueprints.get(redId)?.[1], null, 'red blueprint consumed');
});

test('the ghost preview agrees with placement and charges nothing', () => {
  const { game, id, frames } = setup();
  const [spot] = findSpots(game, 1);
  game.workshopStock.blue = 200;
  const nestCost = emplacementSpec('mgNest').cost;
  craft(game, id, 'mgNest', 0);

  game.handleMessage(id, { type: 'previewEmplacement', kind: 'mgNest', position: spot, yaw: Math.PI / 2, slot: 0 });
  const preview = frames.filter((f) => f.type === 'emplacementPreview').pop();
  assert.ok(preview, 'the server answered the preview');
  assert.equal(preview.ok, true);
  assert.equal(preview.yaw, Math.PI / 2, 'rotation is echoed back');
  assert.deepEqual(preview.position, spot, 'the snapped spot comes back to the ghost');
  assert.equal(game.emplacements.size, 0, 'a preview builds nothing');
  assert.equal(game.workshopStock.blue, 200 - nestCost, 'only the craft cost moved');

  place(game, id, 'mgNest', spot, Math.PI / 2, 0);
  assert.equal(game.emplacements.size, 1, 'the same spot then places for real');
});

test('the ghost preview explains a refusal', () => {
  const { game, id, frames } = setup('blue');
  game.workshopStock.blue = 200;

  game.handleMessage(id, { type: 'previewEmplacement', kind: 'mortar', position: { x: types.RED_FLAG_POS.x, y: 10, z: types.RED_FLAG_POS.z }, yaw: 0, slot: 0 });
  const preview = frames.filter((f) => f.type === 'emplacementPreview').pop();

  assert.equal(preview.ok, false);
  assert.match(String(preview.reason), /enemy base/i);
  assert.equal(game.workshopStock.blue, 200);
});

test('preview replies are throttled so a hovering ghost cannot spam', () => {
  const { game, id, frames } = setup();
  const [spot] = findSpots(game, 1);
  game.workshopStock.blue = 200;

  for (let i = 0; i < 10; i++) {
    game.handleMessage(id, { type: 'previewEmplacement', kind: 'mgNest', position: spot, yaw: 0, slot: 0 });
  }

  assert.equal(frames.filter((f) => f.type === 'emplacementPreview').length, 1, 'a burst gets one reply');
});

test('a new round clears the map and the carried blueprints', () => {
  const { game, id } = setup();
  const [spot] = findSpots(game, 1);
  game.workshopStock.blue = 200;

  craft(game, id, 'mgNest', 0);
  place(game, id, 'mgNest', spot, 0, 0);
  assert.equal(game.emplacements.size, 1);
  assert.equal(game.craftedBlueprints.get(id)?.[0], null, 'the placed blueprint is already consumed');
  assert.equal(game.workshopStock.blue, 200 - emplacementSpec('mgNest').cost, 'only the craft cost moved');

  // Craft a second one and hold it without placing, so the round reset has
  // something to clear.
  craft(game, id, 'cannon', 1);
  assert.equal(game.craftedBlueprints.get(id)?.[1], 'cannon', 'a held blueprint exists');

  game.startNextRound();

  assert.equal(game.emplacements.size, 0, 'emplacements clear on round reset');
  assert.equal(game.craftedBlueprints.get(id), undefined, 'carried blueprints are dropped with no refund');
});

test('dismantling a friendly build clears it and returns its cost to the stock', () => {
  const { game, id, frames } = setup();
  const [nestSpot, crateSpot] = findSpots(game, 2);
  game.workshopStock.blue = 200;

  craft(game, id, 'mgNest', 0);
  place(game, id, 'mgNest', nestSpot, 0, 0);
  const nest = [...game.emplacements.values()][0];
  assert.ok(nest, 'the nest is up');

  game.players.get(id).position = { ...nest.position };
  game.handleMessage(id, { type: 'dismantleEmplacement', emplacementId: nest.id });
  finishDismantle(game);

  assert.equal(game.emplacements.size, 0, 'the build is gone');
  assert.equal(game.workshopStock.blue, 200, 'the full craft cost came back');
  assert.equal(message(frames, 'Dismantled MG nest (+70 blocks)').length, 1, 'the player is told what came back');

  // A crate hands back its contents too: they are the team's mined blocks.
  // Leave the stock room to take them (a full workshop refunds nothing).
  game.workshopStock.blue = 150;
  const crate = game.createEmplacement('blue', emplacementSpec('supplyCrate'), crateSpot, 0);
  crate.stock = 7;
  game.players.get(id).position = { ...crate.position };
  game.handleMessage(id, { type: 'dismantleEmplacement', emplacementId: crate.id });
  finishDismantle(game);

  assert.equal(game.workshopStock.blue, 150 + emplacementSpec('supplyCrate').cost + 7, 'cost plus contents');
  assert.equal(game.emplacements.size, 0, 'the crate is gone too');
});

test('a dismantle takes five seconds at the build, and walking off abandons it', () => {
  const { game, id, frames } = setup();
  const [spot] = findSpots(game, 1);
  game.workshopStock.blue = 200;
  craft(game, id, 'mgNest', 0);
  place(game, id, 'mgNest', spot, 0, 0);
  const nest = [...game.emplacements.values()][0];
  game.players.get(id).position = { ...nest.position };

  game.handleMessage(id, { type: 'dismantleEmplacement', emplacementId: nest.id });
  assert.ok(game.emplacements.has(nest.id), 'pressing X does not remove the build');

  // Walking out of reach drops the work: the build stays and nothing is paid.
  game.players.get(id).position = { x: nest.position.x + 30, y: nest.position.y, z: nest.position.z };
  for (let i = 0; i < 80; i++) game.update(0.1);
  assert.ok(game.emplacements.has(nest.id), 'an abandoned dismantle leaves the build up');
  assert.equal(game.workshopStock.blue, 200 - emplacementSpec('mgNest').cost, 'nothing was refunded');
  assert.equal(message(frames, 'Step back to the build to dismantle it').length, 1, 'the player is told why');

  // Back at the build, holding X for five full seconds finishes it.
  game.players.get(id).position = { ...nest.position };
  const hold = () => game.handleMessage(id, { type: 'dismantleEmplacement', emplacementId: nest.id });
  hold();
  for (let i = 0; i < 45; i++) { hold(); game.update(0.1); }
  assert.ok(game.emplacements.has(nest.id), 'still standing at four and a half seconds');
  for (let i = 0; i < 10; i++) { hold(); game.update(0.1); }
  assert.equal(game.emplacements.has(nest.id), false, 'five seconds finishes the job');
  assert.equal(game.workshopStock.blue, 200, 'the full craft cost came back');
  assert.equal(message(frames, 'Dismantled MG nest (+70 blocks)').length, 1, 'the payout is announced once');
});

test('a dismantle refuses enemy and out-of-reach builds', () => {
  const { game, id, frames } = setup();
  const [enemySpot, ownSpot] = findSpots(game, 2);
  game.workshopStock.blue = 200;

  const enemy = game.createEmplacement('red', emplacementSpec('mgNest'), enemySpot, 0);
  game.players.get(id).position = { ...enemy.position };
  game.handleMessage(id, { type: 'dismantleEmplacement', emplacementId: enemy.id });
  assert.equal(message(frames, 'Only your own team builds can be dismantled').length, 1, 'an enemy build refuses');

  const own = game.createEmplacement('blue', emplacementSpec('mortar'), ownSpot, 0);
  game.players.get(id).position = { x: own.position.x + 30, y: own.position.y, z: own.position.z };
  game.handleMessage(id, { type: 'dismantleEmplacement', emplacementId: own.id });
  assert.equal(message(frames, 'Walk up to the build to dismantle it').length, 1, 'reach refuses');

  assert.equal(game.emplacements.size, 2, 'nothing was removed');
  assert.equal(game.workshopStock.blue, 200, 'a refusal refunds nothing');
});

test('letting go of X restarts the dismantle instead of resuming it', () => {
  const { game, id, frames } = setup();
  const [spot] = findSpots(game, 1);
  game.workshopStock.blue = 100;
  const nest = game.createEmplacement('blue', emplacementSpec('mgNest'), spot, 0);
  game.players.get(id).position = { ...nest.position };
  const hold = () => game.handleMessage(id, { type: 'dismantleEmplacement', emplacementId: nest.id });

  hold();
  for (let i = 0; i < 30; i++) { hold(); game.update(0.1); } // three seconds held
  assert.equal(game.dismantles.has(id), true, 'the work is under way');

  // The client's keyup sends an explicit cancel, which drops the work at once.
  hold();
  game.handleMessage(id, { type: 'cancelDismantle' });
  assert.equal(game.dismantles.has(id), false, 'a released key cancels immediately');

  // A dropped client (no cancel message) is caught by the hold grace instead.
  hold();
  for (let i = 0; i < 6; i++) game.update(0.1);
  assert.equal(game.dismantles.has(id), false, 'the timer is dropped when X is let go');
  assert.ok(game.emplacements.has(nest.id), 'nothing was torn down');
  assert.equal(message(frames, 'Hold X to keep dismantling').length, 1);

  // Pressing X again starts from zero: three more seconds must not finish it.
  hold();
  for (let i = 0; i < 35; i++) { hold(); game.update(0.1); }
  assert.ok(game.emplacements.has(nest.id), 'the restarted timer has not reached five seconds yet');

  // Held through the full five seconds it completes as before.
  for (let i = 0; i < 20; i++) { hold(); game.update(0.1); }
  assert.equal(game.emplacements.has(nest.id), false, 'a full hold finishes the teardown');
});

test('a wrecked structure is cleared off the map once its smoke burns out', () => {
  const { game, frames } = setup();
  const [spot] = findSpots(game, 1);
  const crate = game.createEmplacement('blue', emplacementSpec('supplyCrate'), spot, 0);

  game.damageEmplacement(crate.id, 99999);
  assert.equal(game.emplacements.get(crate.id)?.wreck, true, 'the build first becomes a wreck');
  assert.equal(game.emplacements.size, 1, 'the husk stays on the map for a while');

  // One second before the clock runs out the wreck is still smoking.
  game.world.serverTime = WRECK_LIFETIME_SECONDS - 1;
  game.updateEmplacements();
  assert.ok(game.emplacements.has(crate.id), 'still there one second before the timer');

  game.world.serverTime = WRECK_LIFETIME_SECONDS + 1;
  game.updateEmplacements();
  assert.equal(game.emplacements.has(crate.id), false, 'the husk is removed');
  const last = frames.filter((f) => f.type === 'emplacementsUpdated').at(-1);
  assert.ok(
    last && !last.emplacements.some((e) => e.id === crate.id),
    'the removal is broadcast so the client drops the mesh',
  );
});

test('dismantling a nest a friendly bot mans evicts the bot instead of refusing', () => {
  const { game, id, frames } = setup();
  const [spot] = findSpots(game, 1);
  game.workshopStock.blue = 100;
  const nest = game.createEmplacement('blue', emplacementSpec('mgNest'), spot, 0);
  const bot = game.players.get(game.addBot('blue', 'Crewman'));
  bot.position = { ...nest.position };
  assert.equal(game.getBotContext().guns.mount(bot, nest.id), true, 'the bot takes the seat');
  assert.equal(nest.gunnerId, bot.id);

  game.players.get(id).position = { ...nest.position };
  game.handleMessage(id, { type: 'dismantleEmplacement', emplacementId: nest.id });
  finishDismantle(game);

  assert.equal(game.emplacements.size, 0, 'a crewed build still comes down');
  assert.equal(nest.gunnerId, null, 'the seat is released');
  assert.ok(
    Math.hypot(bot.position.x - nest.position.x, bot.position.z - nest.position.z) > 1,
    'the bot is put on clear ground instead of left inside the sandbags',
  );
  assert.equal(message(frames, 'Dismantled MG nest (+70 blocks)').length, 1, 'the cost still comes back');
  assert.equal(game.workshopStock.blue, 170);
});

test('a refused block placement names the rule that stopped it', () => {
  const { game, id, player, frames, workshop } = setup('blue');
  const build = (position) => game.handleMessage(id, { type: 'build', position });
  // The refusal line is throttled to one a second, so each case waits it out.
  const nextTick = () => game.update(1.1);
  const said = (text) => message(frames, text).length;
  game.inventories.set(id, 0);
  game.depositableBlocks.set(id, 0);

  // Standing on open ground, clear of the workshop pad.
  const groundY = groundTop(game, 0, 40);
  const topY = Math.round(groundY - 0.5); // the topmost solid cell
  player.position = { x: 0, y: groundY, z: 40 };

  build({ x: 1, y: Math.round(groundY), z: 40 });
  assert.equal(said('You have no blocks — mine some first'), 1, 'empty hands say so');

  nextTick();
  game.inventories.set(id, 20);
  build({ x: 20, y: Math.round(groundY), z: 40 });
  assert.equal(said('Too far away — walk closer'), 1, 'out of reach says so');

  nextTick();
  build({ x: 0, y: topY + 5, z: 40 });
  assert.equal(said('It must touch a block or the ground'), 1, 'floating blocks say so');

  nextTick();
  build({ x: 0, y: topY, z: 40 });
  assert.equal(said('That spot is already filled'), 1, 'a filled cell says so');

  nextTick();
  const padY = groundTop(game, workshop.x, workshop.z);
  // Just outside the pad footprint (x-5), close enough that reach is not the rule.
  player.position = { x: workshop.x - 5.5, y: padY, z: workshop.z };
  build({ x: Math.round(workshop.x), y: Math.round(padY - 0.5), z: Math.round(workshop.z) });
  assert.equal(said('That is the workshop pad'), 1, 'the pad says so');

  // A legal cell still places in silence: the hints must not fire on success.
  nextTick();
  frames.length = 0;
  // Ground top differs per column, so the support block is placed on its own column
  // and the legal target is the cell directly above it.
  const columnTop = Math.round(groundTop(game, 1, 40) - 0.5);
  const supportY = columnTop + 1;
  const legal = { x: 1, y: supportY + 1, z: 40 };
  player.position = { x: 0, y: groundY, z: 40 };
  game.world.setVoxel(1, supportY, 40, 4, 3); // a block on the ground to stack onto
  build(legal);
  assert.equal(frames.filter((f) => f.type === 'emplacementMessage').length, 0, 'no refusal on a legal build');
});

// The idle rule is for abandoned vehicles only. An unmanned nest is a defensive
// build, so it keeps standing however long nobody mans it.
test('an unmanned structure does not idle out', () => {
  const { game, id } = setup();
  const [spot] = findSpots(game, 1);
  assert.ok(spot, 'the generated terrain has a flat spot to build on');
  game.workshopStock.blue = 400;
  craft(game, id, 'mgNest', 0);
  place(game, id, 'mgNest', spot, 0, 0);
  const nest = [...game.emplacements.values()][0];
  assert.ok(nest, 'the nest was placed');
  assert.equal(nest.gunnerId, null, 'nobody is manning it');

  game.update(JEEP_IDLE_LIFETIME_SECONDS * 3);
  assert.equal(game.emplacements.has(nest.id), true, 'a defensive build never idles away');
});

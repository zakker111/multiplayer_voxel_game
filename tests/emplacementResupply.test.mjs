// Shell resupply: cannon and mortar belts are small (10 and 6 rounds), so a
// 30-minute match needs a way to buy more. Packs are crafted at the bench or
// bought beside the gun, and a dismantle refunds the rounds a gun still has
// rather than its full cost, so tearing down and rebuilding is not a free
// reload. These drive the real ServerGame message path.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
process.env.SERVER_BOT_COUNT = '0';
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const sharedLayout = require('../dist/tests/sharedTypes.cjs');
// Match the layout ServerGame applies for the default arena.
sharedLayout.applyWorldSize(sharedLayout.DEFAULT_WORLD_SIZE);
const {
  SHELL_PACK_COST, SHELL_PACK_LIMIT, SHELL_PACK_ROUNDS, EMPLACEMENT_USE_REACH,
  emplacementAmmoCap, emplacementDismantleRefund, emplacementSpec,
  benchPosition, BENCH_REACH, WORKSHOP_CAPACITY,
} = sharedLayout;

/** The workshop pad is 8x8, so its corners sit 5.7 m from the pad centre and the
 *  bench point is 5.8 m off that centre: this is the whole usable floor. */
const PAD_CORNERS = [[4, 4], [4, -4], [-4, 4], [-4, -4]];

/** Join at the bench with a full team stock and every message recorded. */
function benchSetup(stock = 200) {
  const frames = [];
  const game = new ServerGame();
  // Exact stock arithmetic below: no HQ trickle while the clock is advanced.
  game.workshopIncomeRate = 0;
  game.roundPhase = 'live';
  const id = game.addPlayer({
    send: (d) => frames.push(JSON.parse(d)), isOpen: () => true, close: () => {},
  }, '127.0.0.1');
  game.handleMessage(id, { type: 'join', team: 'blue', name: 'Gunner' });
  const player = game.players.get(id);
  game.spawnProtectedUntil.delete(id);
  player.position = { ...benchPosition(game.getWorkshops().blue.position) };
  game.workshopStock.blue = stock;
  return { game, id, player, frames };
}

const message = (frames, pattern) =>
  frames.some((m) => m.type === 'emplacementMessage' && pattern.test(m.message));

/** X is five seconds of hands-on work, and the hold has to stay alive: refresh
 *  it every tick or the server resets the timer. */
function holdDismantle(game, id, emplacementId) {
  game.handleMessage(id, { type: 'dismantleEmplacement', emplacementId });
  for (let i = 0; i < 60; i++) {
    game.handleMessage(id, { type: 'dismantleEmplacement', emplacementId });
    game.update(0.1);
  }
}

function gunAt(game, kind, x = 10, z = 10) {
  return game.createEmplacement('blue', emplacementSpec(kind), { x, y: 20, z }, 0);
}

test('a shell pack is bought at the bench and capped per player', () => {
  const { game, id, player, frames } = benchSetup(200);

  for (let i = 0; i < SHELL_PACK_LIMIT; i++) game.handleMessage(id, { type: 'craftShellPack' });

  assert.equal(player.shellPacks, SHELL_PACK_LIMIT, 'the player carries the packs');
  assert.equal(game.workshopStock.blue, 200 - SHELL_PACK_COST * SHELL_PACK_LIMIT, 'each pack is paid for');
  assert.equal(player.getState().shellPacks, SHELL_PACK_LIMIT, 'the HUD is told about the packs');

  game.handleMessage(id, { type: 'craftShellPack' });
  assert.equal(player.shellPacks, SHELL_PACK_LIMIT, 'the limit holds');
  assert.equal(game.workshopStock.blue, 200 - SHELL_PACK_COST * SHELL_PACK_LIMIT, 'a refused pack costs nothing');
  assert.ok(message(frames, /already carry/), 'the refusal explains the limit');
});

test('a pack cannot be bought away from the bench or without blocks', () => {
  const { game, id, player, frames } = benchSetup(200);
  player.position = { x: 90, y: 9, z: 90 };

  game.handleMessage(id, { type: 'craftShellPack' });
  assert.equal(player.shellPacks, 0);
  assert.equal(game.workshopStock.blue, 200, 'no stock is charged');
  assert.ok(message(frames, /Stand at your blueprint bench/), 'reach is enforced');

  player.position = { ...benchPosition(game.getWorkshops().blue.position) };
  game.workshopStock.blue = SHELL_PACK_COST - 1;
  game.handleMessage(id, { type: 'craftShellPack' });
  assert.equal(player.shellPacks, 0);
  assert.equal(game.workshopStock.blue, SHELL_PACK_COST - 1, 'an unaffordable pack costs nothing');
  assert.ok(message(frames, /Not enough workshop blocks/), 'the cost is explained');
});

test('beside a cannon, blocks buy a pack and load it in one action', () => {
  const { game, id, player } = benchSetup(200);
  const gun = gunAt(game, 'cannon');
  player.position = { ...gun.position };
  const start = gun.ammo;

  game.handleMessage(id, { type: 'loadShellPack', emplacementId: gun.id });

  assert.equal(gun.ammo, start + SHELL_PACK_ROUNDS.cannon, 'five shells go into the belt');
  assert.equal(game.workshopStock.blue, 200 - SHELL_PACK_COST, 'the gun purchase is paid for');
  assert.equal(player.shellPacks, 0, 'no carried pack was involved');
});

test('a carried pack loads beside the gun without a second charge', () => {
  const { game, id, player } = benchSetup(200);
  game.handleMessage(id, { type: 'craftShellPack' });
  assert.equal(game.workshopStock.blue, 200 - SHELL_PACK_COST);

  const gun = gunAt(game, 'cannon');
  player.position = { ...gun.position };
  game.handleMessage(id, { type: 'loadShellPack', emplacementId: gun.id });

  assert.equal(gun.ammo, 15);
  assert.equal(game.workshopStock.blue, 200 - SHELL_PACK_COST, 'carrying the pack was the only charge');
  assert.equal(player.shellPacks, 0, 'the pack is spent');
});

test('a mortar loads three bombs, caps at three belts, and refuses a full gun', () => {
  const { game, id, player, frames } = benchSetup(200);
  const gun = gunAt(game, 'mortar', 20, 20);
  player.position = { ...gun.position };
  const cap = emplacementAmmoCap('mortar');

  for (let i = 0; i < 4; i++) game.handleMessage(id, { type: 'loadShellPack', emplacementId: gun.id });

  assert.equal(gun.ammo, cap, 'the belt stops at its cap');
  assert.equal(
    game.workshopStock.blue,
    200 - SHELL_PACK_COST * 4,
    'each pack is paid for',
  );

  game.handleMessage(id, { type: 'loadShellPack', emplacementId: gun.id });
  assert.equal(gun.ammo, cap);
  assert.equal(game.workshopStock.blue, 200 - SHELL_PACK_COST * 4, 'a full gun costs nothing');
  assert.ok(message(frames, /already full/), 'the full gun says so');
});

test('a resupplied cannon can fire every round it bought', () => {
  const { game, id, player } = benchSetup(200);
  const gun = gunAt(game, 'cannon');
  player.position = { ...gun.position };
  gun.gunnerId = id;
  player.rotation.pitch = 0;

  for (let i = 0; i < 4; i++) game.handleMessage(id, { type: 'loadShellPack', emplacementId: gun.id });
  assert.equal(gun.ammo, emplacementAmmoCap('cannon'));

  let fired = 0;
  while (gun.ammo > 0 && fired < 60) {
    const before = gun.ammo;
    game.handleMessage(id, { type: 'fireEmplacement' });
    if (gun.ammo < before) fired++;
    game.world.serverTime += 2.5; // outlast the cannon's reload
  }

  assert.equal(fired, emplacementAmmoCap('cannon'), 'the bought shells are real rounds');
  assert.equal(gun.ammo, 0, 'the belt drains to empty');
});

test('the gunner can load while manning, but not from across the map', () => {
  const { game, id, player, frames } = benchSetup(200);
  const cannon = gunAt(game, 'cannon', 10, 10);
  player.position = { x: 90, y: 9, z: 90 };

  game.handleMessage(id, { type: 'loadShellPack', emplacementId: cannon.id });
  assert.equal(cannon.ammo, 10, 'distance refuses a stranger');
  assert.ok(message(frames, /Walk up to the gun/));

  cannon.gunnerId = id;
  game.handleMessage(id, { type: 'loadShellPack', emplacementId: cannon.id });
  assert.equal(cannon.ammo, 15, 'the manning gunner is already at the seat');
});

test('shell packs are for cannons and mortars only, and friendlies only', () => {
  const { game, id, player, frames } = benchSetup(200);
  const nest = gunAt(game, 'mgNest', 30, 30);
  const crate = gunAt(game, 'supplyCrate', 40, 40);
  const enemyCannon = game.createEmplacement('red', emplacementSpec('cannon'), { x: 50, y: 20, z: 50 }, 0);
  player.position = { x: 30, y: 20, z: 30 };

  game.handleMessage(id, { type: 'loadShellPack', emplacementId: nest.id });
  game.handleMessage(id, { type: 'loadShellPack', emplacementId: crate.id });
  game.handleMessage(id, { type: 'loadShellPack', emplacementId: enemyCannon.id });

  assert.equal(nest.ammo, 200, 'the nest belt is untouched');
  assert.equal(crate.ammo, 0);
  assert.equal(enemyCannon.ammo, 10);
  assert.equal(game.workshopStock.blue, 200, 'no refused load is charged');
  assert.ok(message(frames, /Only cannons and mortars/), 'the kind is explained');
  assert.ok(message(frames, /other team/), 'ownership is explained');
});

test('a pack that does not fit whole is refused and kept', () => {
  const { game, id, player, frames } = benchSetup(200);
  game.handleMessage(id, { type: 'craftShellPack' });
  const gun = gunAt(game, 'cannon');
  player.position = { ...gun.position };
  gun.ammo = 27; // room for only three of the five shells

  game.handleMessage(id, { type: 'loadShellPack', emplacementId: gun.id });

  assert.equal(gun.ammo, 27, 'the belt is untouched');
  assert.equal(player.shellPacks, 1, 'the carried pack is not spent');
  assert.equal(game.workshopStock.blue, 200 - SHELL_PACK_COST, 'nothing is charged again');
  assert.ok(message(frames, /No room for a full pack/), 'the reason is shown');

  gun.ammo = 25; // exactly one pack of room
  game.handleMessage(id, { type: 'loadShellPack', emplacementId: gun.id });
  assert.equal(gun.ammo, 30);
  assert.equal(player.shellPacks, 0);
});

test('a damaged gun refunds less, so rebuilding is not a free repair', () => {
  const { game, id, player } = benchSetup(0);
  const spec = emplacementSpec('cannon');
  const gun = gunAt(game, 'cannon');
  player.position = { ...gun.position };
  gun.hp = spec.maxHp / 2;

  holdDismantle(game, id, gun.id);

  // Half the 30-block hardware value plus the full 60-block belt.
  assert.equal(game.workshopStock.blue, 75, 'damage is not refunded');
  assert.equal(emplacementDismantleRefund(spec, spec.ammo, 0, spec.maxHp / 2), 75);
  assert.ok(
    emplacementDismantleRefund(spec, spec.ammo, 0, spec.maxHp / 2)
      < emplacementDismantleRefund(spec, spec.ammo),
    'a damaged refund is worth less than a pristine one',
  );
});

test('dismantling refunds the rounds still in the belt, not the whole build', () => {
  const { game, id, player } = benchSetup(0);
  const spec = emplacementSpec('cannon');
  const gun = gunAt(game, 'cannon');
  player.position = { ...gun.position };
  gun.ammo = 6; // four of the ten starting shells fired
  const expected = spec.cost - 4 * (SHELL_PACK_COST / 5);

  holdDismantle(game, id, gun.id);

  assert.equal(game.emplacements.size, 0, 'the gun is gone');
  assert.equal(game.workshopStock.blue, expected, 'fired shells are not refunded');
  assert.equal(emplacementDismantleRefund(spec, 6), expected, 'the helper agrees');

  // An empty belt returns only the hardware's share.
  const empty = gunAt(game, 'cannon', 12, 12);
  empty.ammo = 0;
  player.position = { ...empty.position };
  holdDismantle(game, id, empty.id);
  assert.equal(game.workshopStock.blue, expected + spec.cost - spec.ammo * (SHELL_PACK_COST / 5));
});

test('firing a gun dry and rebuilding it costs the belt instead of reloading free', () => {
  // Stock stays under the capacity so the refunds below are not clipped.
  const start = 120;
  const { game, id, player } = benchSetup(start);
  const spec = emplacementSpec('cannon');

  // The build price is paid when the blueprint is crafted, not on placement.
  game.handleMessage(id, { type: 'craftBlueprint', kind: 'cannon', slot: 0 });
  assert.equal(game.workshopStock.blue, start - spec.cost, 'the first cannon is paid for');

  // gunAt spawns the stand-in directly, standing in for a build that used the
  // cannon's one team place. The spare stays in the buyer's slot — a build
  // landing never empties an inventory — so the bench's return is how its cost
  // comes back.
  const gun = gunAt(game, 'cannon');
  assert.deepEqual(game.craftedBlueprints.get(id), ['cannon', null, null], 'the spare stays in the slot');
  player.position = { ...benchPosition(game.getWorkshops().blue.position) };
  game.handleMessage(id, { type: 'returnBlueprint', slot: 0 });
  assert.deepEqual(game.craftedBlueprints.get(id), [null, null, null], 'returning at the bench frees the slot');
  assert.equal(game.workshopStock.blue, start, 'and its cost is back');
  player.position = { ...gun.position };
  gun.gunnerId = id;
  player.rotation.pitch = 0;
  for (let i = 0; i < spec.ammo; i++) {
    game.handleMessage(id, { type: 'fireEmplacement' });
    game.world.serverTime += 2.5;
  }
  assert.equal(gun.ammo, 0, 'the belt is empty');

  // A gunner cannot tear down the gun they are sitting in: step out first.
  game.dismountEmplacement(id, true);
  assert.equal(gun.gunnerId, null, 'the gunner is out of the seat');
  player.position = { ...gun.position };
  holdDismantle(game, id, gun.id);
  const afterDismantle = start + 30;
  assert.equal(game.workshopStock.blue, afterDismantle, 'an empty gun refunds only its hardware');

  // Rebuilding means paying the build price again. The old full refund left
  // the stock exactly where it started, which is the free reload.
  player.position = { ...benchPosition(game.getWorkshops().blue.position) };
  game.handleMessage(id, { type: 'craftBlueprint', kind: 'cannon', slot: 1 });
  assert.equal(game.workshopStock.blue, afterDismantle - spec.cost, 'the rebuild is paid for');
  assert.equal(game.workshopStock.blue, start - 60, 'the fired belt cost 60 blocks');
  assert.ok(game.workshopStock.blue < start, 'the loop is not free');
});

test('an empty gun costs more to rebuild than its refund, closing the free reload', () => {
  const cannon = emplacementSpec('cannon');
  const mortar = emplacementSpec('mortar');
  const nest = emplacementSpec('mgNest');

  assert.equal(cannon.cost - emplacementDismantleRefund(cannon, 0), 60, 'a cannon refill costs 60 blocks');
  assert.equal(mortar.cost - emplacementDismantleRefund(mortar, 0), 60, 'a mortar refill costs 60 blocks');
  assert.equal(nest.cost - emplacementDismantleRefund(nest, 0), 40, 'an empty MG nest also loses its belt value');

  // A full build still refunds its whole cost.
  assert.equal(emplacementDismantleRefund(cannon, cannon.ammo, 0), cannon.cost);
  assert.equal(emplacementDismantleRefund(mortar, mortar.ammo, 0), mortar.cost);
  // Crate stock rides along with the refund.
  assert.equal(emplacementDismantleRefund(cannon, cannon.ammo, 12), cannon.cost + 12);
  // Purchased rounds above the starting belt are not refunded for profit.
  assert.equal(emplacementDismantleRefund(cannon, cannon.ammo + 5, 0), cannon.cost);
  assert.ok(WORKSHOP_CAPACITY > cannon.cost, 'the workshop can hold a full refund');
});

test('the bench can be used from anywhere on the workshop pad', () => {
  const { game, id, player, frames } = benchSetup(200);
  const shop = game.getWorkshops().blue.position;
  const bench = benchPosition(shop);

  // The pad is 8x8 and the bench point sits 5.8 m off its centre, so the corners
  // are the far end of "standing at the bench". A 6 m reach missed them, which
  // is why pressing B on the pad answered "stand at your blueprint bench".
  for (const [dx, dz] of PAD_CORNERS) {
    const corner = { x: shop.x + dx, y: shop.y, z: shop.z + dz };
    assert.ok(
      Math.hypot(corner.x - bench.x, corner.y - bench.y, corner.z - bench.z) <= BENCH_REACH,
      `pad corner ${dx},${dz} is out of bench reach`,
    );
  }

  // Craft from each corner in turn: a refusal leaves the slot empty and the
  // stock untouched, so both are checked. supplyCrate's limit is three, so the
  // fourth corner may be refused for the limit — never for reach.
  for (const [slot, [dx, dz]] of PAD_CORNERS.entries()) {
    player.position = { x: shop.x + dx, y: shop.y, z: shop.z + dz };
    frames.length = 0;
    game.handleMessage(id, { type: 'craftBlueprint', kind: 'supplyCrate', slot });
    assert.ok(
      !message(frames, /Stand at your blueprint bench/),
      `crafting from pad corner ${dx},${dz} was refused for reach`,
    );
  }
  assert.equal(game.workshopStock.blue, 200 - 20 * 3, 'three corners crafted, the fourth hit the team limit');
});

test('the last round of a cannon loads a carried pack by itself', () => {
  const { game, id, player, frames } = benchSetup(200);
  for (let i = 0; i < SHELL_PACK_LIMIT; i++) game.handleMessage(id, { type: 'craftShellPack' });
  assert.equal(player.shellPacks, SHELL_PACK_LIMIT, 'the pouch holds its two packs');
  const gun = gunAt(game, 'cannon');
  player.position = { ...gun.position };
  gun.gunnerId = id;
  gun.ammo = 1;

  game.handleMessage(id, { type: 'fireEmplacement' });

  assert.equal(gun.ammo, SHELL_PACK_ROUNDS.cannon, 'the pack goes in with the last shot');
  assert.equal(player.shellPacks, 1, 'the carried pack is spent');
  assert.equal(game.workshopStock.blue, 200 - SHELL_PACK_COST * 2, 'only the bench packs were paid for');
  assert.equal(player.getState().shellPacks, 1, 'the HUD count follows the spent pack');
  assert.ok(message(frames, /Pack auto-loaded/), 'the gunner is told the pack loaded');

  // Two packs, two refills, then the gun stays dry: the pouch is the whole
  // reserve, so a crew that carries two packs never stops at an empty belt.
  gun.ammo = 1;
  game.world.serverTime += 5; // outlast the cannon's reload
  game.handleMessage(id, { type: 'fireEmplacement' });
  assert.equal(gun.ammo, SHELL_PACK_ROUNDS.cannon, 'the second pack loads itself too');
  assert.equal(player.shellPacks, 0);

  gun.ammo = 1;
  game.world.serverTime += 5;
  game.handleMessage(id, { type: 'fireEmplacement' });
  assert.equal(gun.ammo, 0, 'with no pack left the belt stays dry');
});

test('a gun with rounds or a full belt takes no pack of its own', () => {
  const { game, id, player } = benchSetup(200);
  const gun = gunAt(game, 'cannon', 20, 20);
  player.position = { ...gun.position };
  gun.gunnerId = id;
  player.shellPacks = 2;

  gun.ammo = 4; // low, but not dry
  game.handleMessage(id, { type: 'fireEmplacement' });
  assert.equal(gun.ammo, 3, 'only the shot is spent');
  assert.equal(player.shellPacks, 2, 'a gun with rounds still in it loads nothing');
});

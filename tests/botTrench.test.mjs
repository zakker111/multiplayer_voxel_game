// End-to-end bot TRENCH-building regression test.
// Bundles the real ServerBot + ServerWorld and runs a headless bot through its
// FSM, asserting that it actually places trench wall voxels in the world.
//
// The trigger moved when bot roles landed: defenders now dig in on their post
// in front of their own flag (midfield digging is no longer part of the support
// role), and attackers dig a forward firebase short of the enemy stand. This
// test drives the defender path, which is the one that must always work.
import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { ServerWorld } = require('../dist/tests/serverWorld.cjs');
const { ServerBot } = require('../dist/tests/serverBot.cjs');
const types = require('../dist/tests/sharedTypes.cjs');

const GROUND_Y = types.GROUND_LEVEL; // ground surface height used by server world

function makeCtx(world, builtCells) {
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
        builtCells.push({ ...pos });
      }
    },
  };
}

test('a pinned defender enters TRENCH and builds wall voxels end-to-end', () => {
  const world = new ServerWorld();
  const built = [];
  const ctx = makeCtx(world, built);

  // Blue defender standing on its post (26m in front of the home stand).
  const post = { x: 8, y: GROUND_Y, z: types.BLUE_FLAG_POS.z + 26 };
  const bot = new ServerBot('bot-test', post, 'blue', 'TestBot');
  bot.job = 'holder'; // runtime field; support holds and digs
  bot.pinnedDownUntil = 1e6; // "someone is shooting at us" -> dig in
  bot.lastTrenchAt = -100;
  // The builder now picks from a structure pool; pin the straight trench here so
  // the shape assertions below stay meaningful.
  bot.startStructure(ctx, 'trench');

  let sawTrench = false;
  let t = 0;
  const dt = 1 / 20;
  for (let i = 0; i < 1200; i++) {
    t += dt;
    ctx.serverTime = t;
    bot.botUpdate(dt, ctx);
    if (bot.stateName === 'TRENCH') sawTrench = true;
    if (sawTrench && built.length >= 10) break;
  }

  assert.ok(sawTrench, 'pinned defender should transition into TRENCH on its post');
  assert.ok(built.length >= 8, `trench should place multiple wall voxels, got ${built.length}`);

  // All placed cells must be solid in the world now
  for (const c of built) {
    assert.ok(world.isSolid(c.x, c.y, c.z), `placed cell ${JSON.stringify(c)} should be solid`);
  }

  // Trench shape sanity: cells form a wall line along X at roughly constant Z,
  // with heights on/just above the terrain surface (groundY .. groundY+3).
  const zs = new Set(built.map((c) => c.z));
  assert.equal(zs.size, 1, 'trench wall should lie on a single Z row');
  const xs = built.map((c) => c.x);
  assert.ok(Math.max(...xs) - Math.min(...xs) >= 4, 'wall should span several blocks along X');
  // Terrain undulates (~7-10), so compare each column against its own base
  // cell instead of a single arena constant.
  const baseYByX = new Map();
  for (const c of built) baseYByX.set(c.x, Math.min(baseYByX.get(c.x) ?? Infinity, c.y));
  for (const c of built) {
    const baseY = baseYByX.get(c.x);
    assert.ok(c.y >= baseY, `trench cell ${JSON.stringify(c)} at or above its column base`);
    assert.ok(c.y <= baseY + 3, `trench cell ${JSON.stringify(c)} stays within wall height`);
  }
});

test('the trench wall is built between the defender and the enemy', () => {
  const world = new ServerWorld();
  const built = [];
  const ctx = makeCtx(world, built);

  const postZ = types.BLUE_FLAG_POS.z + 26;
  const bot = new ServerBot('bot-facing', { x: 0, y: GROUND_Y, z: postZ }, 'blue', 'Facing');
  bot.job = 'holder';
  bot.pinnedDownUntil = 1e6;
  bot.lastTrenchAt = -100;
  bot.startStructure(ctx, 'trench');

  let t = 0;
  for (let i = 0; i < 600; i++) {
    t += 1 / 20;
    ctx.serverTime = t;
    bot.botUpdate(1 / 20, ctx);
    if (built.length >= 4) break;
  }

  assert.ok(built.length > 0, 'defender should place blocks');
  // Blue defends toward +Z (the red side), so the wall belongs north of the post.
  for (const c of built) {
    assert.ok(c.z > postZ - 1, `wall cell ${JSON.stringify(c)} should sit toward the enemy (+Z)`);
  }
});

test('a new trench joins the nearest wall on its front row', () => {
  const world = new ServerWorld();
  const built = [];
  const ctx = makeCtx(world, built);
  const postZ = types.BLUE_FLAG_POS.z + 26;
  const wallZ = postZ + 2; // blue digs toward +Z

  // An existing five-column, two-high wall ends at x = 4.
  for (let x = 0; x <= 4; x++) {
    const y = world.getGroundHeight(x, wallZ);
    world.setVoxel(x, y, wallZ, types.VOXEL_BUILT, 3);
    world.setVoxel(x, y + 1, wallZ, types.VOXEL_BUILT, 3);
  }

  const bot = new ServerBot('join-test', { x: 12, y: GROUND_Y, z: postZ }, 'blue', 'Joiner');
  bot.job = 'holder';
  bot.lastTrenchAt = -100;
  bot.startStructure(ctx, 'trench');

  assert.ok(bot.trenchPlan, 'a join should still produce a plan');
  assert.ok(bot.trenchPlan.every((c) => c.z === wallZ), 'the new wall stays on the same row');
  const xs = bot.trenchPlan.map((c) => c.x);
  assert.ok(Math.min(...xs) <= 5, 'the new wall starts at or next to the old end');
  assert.ok(Math.max(...xs) > 5, 'the new wall continues the line');
});

test('a new structure or panic column does not stack on an existing wall', () => {
  const world = new ServerWorld();
  const built = [];
  const ctx = makeCtx(world, built);
  const postZ = types.BLUE_FLAG_POS.z + 26;
  const wallZ = postZ + 2;
  const groundY = world.getGroundHeight(8, wallZ);
  for (let h = 0; h < 2; h++) {
    world.setVoxel(8, groundY + h, wallZ, types.VOXEL_BUILT, 3);
  }

  // Every structure kind would overlap the standing column on its front row.
  for (const kind of ['trench', 'l-trench', 'bunker', 'bunker-ports']) {
    const bot = new ServerBot(`stack-${kind}`, { x: 8, y: GROUND_Y, z: postZ }, 'blue', 'Stacker');
    bot.job = 'patrol';
    bot.lastTrenchAt = -100;
    bot.startStructure(ctx, kind, { x: 8, z: postZ });
    assert.strictEqual(bot.trenchPlan, null, `${kind} must not build on the existing wall`);
  }

  // Panic cover aimed at the same column must stay off the existing wall too.
  const coverBot = new ServerBot('stack-cover', { x: 8, y: GROUND_Y, z: postZ }, 'blue', 'Cover');
  coverBot.botBlocks = 30;
  coverBot.buildPanicCover({ x: 8, y: GROUND_Y, z: wallZ + 10 }, ctx, 100, 0, 1);
  assert.strictEqual(built.length, 0, 'panic cover must not stack on the existing wall');
  assert.strictEqual(world.getGroundHeight(8, wallZ), groundY + 2, 'the wall keeps its two blocks');
});

test('home-line lanes snap to the grid and build one touching full-width trench', () => {
  const world = new ServerWorld();
  const built = [];
  const ctx = makeCtx(world, built);
  const home = types.BLUE_FLAG_POS;
  const postZ = home.z + 26;
  const wallZ = postZ + 2;

  const laneBot = (supportLane, offsetX, offsetZ) => {
    // supportLane 2 is the centre lane (offset 0); 3 is the lane 9 m right.
    const bot = new ServerBot(`lane-${supportLane}`, {
      x: home.x + (supportLane - 2) * 9 + offsetX, y: GROUND_Y, z: postZ + offsetZ,
    }, 'blue', 'Lane', false, false, false, false, -1, null, supportLane);
    bot.job = 'holder';
    bot.engineer = false;
    bot.lastTrenchAt = -100;
    return bot;
  };

  // Bodies 2 m off the post must still plan on the lane grid, not on their own
  // rounded spot (the old drift shifted the wall row and opened gaps).
  const centre = laneBot(2, 1.4, 1.8);
  centre.doDefend(ctx, home, null, 999, 0);
  assert.ok(centre.trenchPlan, 'the centre lane starts its trench');
  assert.strictEqual(centre.trenchCenter.x, home.x, 'the plan centre keeps the lane X');
  assert.strictEqual(centre.trenchCenter.z, postZ, 'the plan centre keeps the line Z');
  const centreXs = centre.trenchPlan.filter((c) => c.z === wallZ).map((c) => c.x);
  assert.strictEqual(Math.min(...centreXs), home.x - 4, 'full 9-column lane starts 4 left');
  assert.strictEqual(Math.max(...centreXs), home.x + 4, 'full 9-column lane ends 4 right');

  const right = laneBot(3, -1.3, -1.6);
  right.doDefend(ctx, home, null, 999, 0);
  assert.ok(right.trenchPlan, 'the right lane starts its trench');
  const rightXs = right.trenchPlan.filter((c) => c.z === wallZ).map((c) => c.x);
  assert.strictEqual(Math.min(...rightXs), Math.max(...centreXs) + 1,
    'neighbouring lane walls touch with no gap column');
  assert.strictEqual(right.trenchPlan.filter((c) => c.z !== wallZ && c.z !== postZ).length, 0,
    'no wall cell slips onto another row');
});

test('a partly built home-line lane is patched instead of leaving a gap', () => {
  const world = new ServerWorld();
  const built = [];
  const ctx = makeCtx(world, built);
  const home = types.BLUE_FLAG_POS;
  const postZ = home.z + 26;
  const wallZ = postZ + 2;
  const laneX = home.x - 9;
  const baseY = new Map();
  // A lane wall with a two-column hole in the middle (x=-11,-10).
  for (let x = laneX - 4; x <= laneX + 4; x++) {
    const y = world.getGroundHeight(x, wallZ);
    baseY.set(x, y);
    if (x === -11 || x === -10) continue;
    world.setVoxel(x, y, wallZ, types.VOXEL_BUILT, 3);
    world.setVoxel(x, y + 1, wallZ, types.VOXEL_BUILT, 3);
  }
  const bot = new ServerBot('lane-patch', { x: laneX, y: GROUND_Y, z: postZ },
    'blue', 'Patcher', false, false, false, false, -1, null, 1);
  bot.job = 'holder';
  bot.engineer = false;
  bot.lastTrenchAt = -100;
  bot.doDefend(ctx, home, null, 999, 0);
  assert.ok(bot.trenchPlan, 'the partial lane still gets a repair plan');
  assert.deepStrictEqual([...new Set(bot.trenchPlan.map((c) => c.x))].sort((a, b) => a - b), [-11, -10],
    'only the missing columns are planned, never the standing ones');

  let t = 0;
  for (let i = 0; i < 600 && bot.trenchPlan; i++) {
    t += 1 / 20;
    ctx.serverTime = t;
    bot.botUpdate(1 / 20, ctx);
  }
  assert.strictEqual(bot.trenchPlan, null, 'the patch finishes');
  for (let x = laneX - 4; x <= laneX + 4; x++) {
    const y = baseY.get(x);
    assert.ok(world.isSolid(x, y, wallZ) && world.isSolid(x, y + 1, wallZ),
      `lane column ${x} is two blocks high again`);
    assert.ok(!world.isSolid(x, y + 2, wallZ), `lane column ${x} has no stacked block on top`);
  }
});

test('a complete home-line lane patches a battle hole in a neighbour lane', () => {
  const world = new ServerWorld();
  const built = [];
  const ctx = makeCtx(world, built);
  const home = types.BLUE_FLAG_POS;
  const postZ = home.z + 26;
  const wallZ = postZ + 2;
  const missingX = home.x + 14; // left edge of the right lane
  const holeGround = world.getGroundHeight(missingX, wallZ);
  for (let x = home.x - 22; x <= home.x + 22; x++) {
    if (x === missingX) continue;
    const y = world.getGroundHeight(x, wallZ);
    world.setVoxel(x, y, wallZ, types.VOXEL_BUILT, 3);
    world.setVoxel(x, y + 1, wallZ, types.VOXEL_BUILT, 3);
  }
  const bot = new ServerBot('line-wide-patch', { x: home.x, y: GROUND_Y, z: postZ },
    'blue', 'Patcher', false, false, false, false, -1, null, 2);
  bot.job = 'holder';
  bot.engineer = false;
  bot.lastTrenchAt = -100;
  bot.doDefend(ctx, home, null, 999, 0);
  assert.ok(bot.trenchPlan, 'the centre-lane builder patches a hole in a neighbour lane');
  assert.deepStrictEqual([...new Set(bot.trenchPlan.map((c) => c.x))], [missingX],
    'only the missing column is planned');

  let t = 0;
  for (let i = 0; i < 600 && bot.trenchPlan; i++) {
    t += 1 / 20;
    ctx.serverTime = t;
    bot.botUpdate(1 / 20, ctx);
  }
  assert.strictEqual(bot.trenchPlan, null, 'the neighbour-lane patch finishes');
  assert.ok(world.isSolid(missingX, holeGround, wallZ)
    && world.isSolid(missingX, holeGround + 1, wallZ),
  'the hole is filled with two wall courses');
  assert.ok(!world.isSolid(missingX, holeGround + 2, wallZ),
    'the repaired column is not stacked taller');
});

test('line repair fills a column at its base and never stacks on a high leftover block', () => {
  const world = new ServerWorld();
  const built = [];
  const ctx = makeCtx(world, built);
  const home = types.BLUE_FLAG_POS;
  const postZ = home.z + 26;
  const wallZ = postZ + 2;
  const laneX = home.x;
  const targetX = laneX + 1;
  const baseY = world.getGroundHeight(targetX, wallZ);
  for (let x = laneX - 4; x <= laneX + 4; x++) {
    if (x === targetX) continue;
    const y = world.getGroundHeight(x, wallZ);
    world.setVoxel(x, y, wallZ, types.VOXEL_BUILT, 3);
    world.setVoxel(x, y + 1, wallZ, types.VOXEL_BUILT, 3);
  }
  // A lone high block left from a damaged parapet: it must not become the
  // base of a new stack.
  world.setVoxel(targetX, baseY + 3, wallZ, types.VOXEL_BUILT, 3);
  const bot = new ServerBot('line-spire-patch', { x: laneX, y: GROUND_Y, z: postZ },
    'blue', 'Patcher', false, false, false, false, -1, null, 2);
  bot.job = 'holder';
  bot.engineer = false;
  bot.lastTrenchAt = -100;
  bot.doDefend(ctx, home, null, 999, 0);
  assert.ok(bot.trenchPlan, 'the partial lane still gets a repair plan');
  assert.deepStrictEqual([...new Set(bot.trenchPlan.map((c) => c.x))], [targetX],
    'only the incomplete column is planned');
  assert.deepStrictEqual([...new Set(bot.trenchPlan.map((c) => c.y))].sort((a, b) => a - b),
    [baseY, baseY + 1], 'the plan fills the two ground courses, not blocks above the leftover');

  let t = 0;
  for (let i = 0; i < 600 && bot.trenchPlan; i++) {
    t += 1 / 20;
    ctx.serverTime = t;
    bot.botUpdate(1 / 20, ctx);
  }
  assert.strictEqual(bot.trenchPlan, null, 'the column repair finishes');
  assert.ok(world.isSolid(targetX, baseY, wallZ) && world.isSolid(targetX, baseY + 1, wallZ),
    'the wall courses are restored at ground level');
  assert.ok(world.isSolid(targetX, baseY + 3, wallZ), 'the old high block stays in place');
  assert.ok(!world.isSolid(targetX, baseY + 4, wallZ),
    'no new block is stacked above the leftover block');
});

test('an assault engineer builds its own firebase instead of joining a line', () => {
  const world = new ServerWorld();
  const built = [];
  const ctx = makeCtx(world, built);
  const postZ = types.BLUE_FLAG_POS.z + 26;
  const wallZ = postZ + 2;

  // A friendly line already ends at x = 4 on this row.
  for (let x = 0; x <= 4; x++) {
    const y = world.getGroundHeight(x, wallZ);
    world.setVoxel(x, y, wallZ, types.VOXEL_BUILT, 3);
    world.setVoxel(x, y + 1, wallZ, types.VOXEL_BUILT, 3);
  }

  const bot = new ServerBot('assault-build', { x: 12, y: GROUND_Y, z: postZ }, 'blue', 'Runner', true);
  bot.job = 'patrol';
  bot.lastTrenchAt = -100;
  bot.startStructure(ctx, 'bunker');

  assert.ok(bot.trenchPlan, 'the assault engineer should still get a plan');
  assert.strictEqual(bot.lastStructureKind, 'bunker', 'the bunker must stay a bunker');
  const xs = bot.trenchPlan.map((c) => c.x);
  assert.ok(Math.min(...xs) > 5, 'the bunker must not stretch onto the old line');
});

test('a holder does not join a wall on the enemy half', () => {
  const world = new ServerWorld();
  const built = [];
  const ctx = makeCtx(world, built);
  const myZ = 100; // blue's enemy half
  const wallZ = myZ + 2;

  for (let x = 0; x <= 4; x++) {
    const y = world.getGroundHeight(x, wallZ);
    world.setVoxel(x, y, wallZ, types.VOXEL_BUILT, 3);
    world.setVoxel(x, y + 1, wallZ, types.VOXEL_BUILT, 3);
  }

  const bot = new ServerBot('enemy-wall', { x: 12, y: GROUND_Y, z: myZ }, 'blue', 'Holder');
  bot.job = 'holder';
  bot.lastTrenchAt = -100;
  bot.startStructure(ctx, 'trench');

  assert.ok(bot.trenchPlan, 'the holder should still get a plan');
  const xs = bot.trenchPlan.map((c) => c.x);
  assert.ok(Math.min(...xs) > 5, 'the plan must not touch the enemy wall');
});


test('a line extension touches the front wall of every structure kind', () => {
  // A plan's front wall is not always the budget's trench width: an L-trench
  // and a bunker have their own half-width. The extension must use the built
  // plan's width, or it starts with a gap beside the main position.
  for (const kind of ['l-trench', 'bunker', 'bunker-ports']) {
    const world = new ServerWorld();
    const built = [];
    const ctx = makeCtx(world, built);
    const postZ = types.BLUE_FLAG_POS.z + 26;
    const wallZ = postZ + 2;
    const bot = new ServerBot(`extend-${kind}`, { x: 8, y: GROUND_Y, z: postZ }, 'blue', 'Extender');
    bot.job = 'holder';
    bot.engineer = false; // no annex: go straight to the line extension
    bot.lastTrenchAt = -100;
    bot.laneSeed = 1;
    bot.botBlockBudget = 60;
    bot.botBlocks = 60;
    bot.startStructure(ctx, kind, { x: 8, z: postZ });

    assert.strictEqual(bot.lastStructureKind, kind, `${kind} plan starts`);
    const mainXs = bot.trenchPlan.filter((c) => !c.roof && c.z === wallZ).map((c) => c.x);
    const mainMax = Math.max(...mainXs);

    let t = 0;
    for (let i = 0; i < 6000; i++) {
      t += 1 / 20;
      ctx.serverTime = t;
      bot.botUpdate(1 / 20, ctx);
      if (bot.structuresStarted.trench > 0 && bot.trenchPlan) break;
    }

    assert.ok(bot.trenchPlan, `${kind} extension starts`);
    assert.strictEqual(bot.lastStructureKind, 'trench', 'the extension is a straight trench');
    const extXs = bot.trenchPlan.filter((c) => !c.roof && c.z === wallZ).map((c) => c.x);
    assert.strictEqual(Math.min(...extXs), mainMax + 1,
      `${kind}: the extension starts one column past the main wall (gap ${Math.min(...extXs) - mainMax - 1})`);
  }
});

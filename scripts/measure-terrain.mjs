// Worst-case terrain construction and destruction probe.
//
//   node scripts/measure-terrain.mjs            # report
//   node scripts/measure-terrain.mjs --check    # exit 1 when a budget is blown
//   node scripts/measure-terrain.mjs --json     # one JSON object
//
// Uses the real client `VoxelWorld` (setVoxel, dirty chunks, remesh) and the
// real server `ServerWorld` (flat voxel array, batched collapse). Run
// `npm run pretest` first so dist/tests/world.cjs and serverWorld.cjs exist.
//
// `--check` makes it a regression gate. The timings depend on the machine, so
// each one is the best of three trials and the budgets are generous and
// overridable:
//
//   REMESH_MS_BUDGET          default 40   ms to remesh the 40 x 40 wall
//   COLLAPSE_MS_BUDGET        default 60   ms to collapse one 100-block slab (client or server)
//   BATCH_COLLAPSE_MS_BUDGET  default 100  ms to collapse five 100-block slabs in one server call
//
// A reference machine measures ~5 ms remesh, ~5-10 ms single collapse and
// ~13-17 ms batched collapse with the best-of-three rule, so the defaults leave
// room for a busier host; on CI, set the budgets to about 1.5x that host's own
// floor. Collapse counts must match the built slabs in every mode: a miss is a
// correctness failure, not just a slow path.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const args = process.argv.slice(2);
const unknown = args.filter((arg) => arg !== '--check' && arg !== '--json');
if (unknown.length > 0) {
  console.error(`unknown option ${unknown[0]}\nusage: measure-terrain.mjs [--check] [--json]`);
  process.exit(2);
}
const CHECK = args.includes('--check');
const JSON_OUT = args.includes('--json');

const require = createRequire(import.meta.url);
const worldPath = path.join(process.cwd(), 'dist', 'tests', 'world.cjs');
const serverPath = path.join(process.cwd(), 'dist', 'tests', 'serverWorld.cjs');
const sharedPath = path.join(process.cwd(), 'dist', 'tests', 'sharedTypes.cjs');
for (const file of [worldPath, serverPath, sharedPath]) {
  if (!existsSync(file)) {
    console.error(`${path.relative(process.cwd(), file)} is missing — run \`npm run pretest\` first`);
    process.exit(2);
  }
}

// The world modules log to stdout ("Terrain generated"), which would sit in the
// middle of the JSON a caller is parsing, so `--json` keeps stdout for the
// report alone (same as measure-tick and measure-client).
const report = process.stdout.write.bind(process.stdout);
if (JSON_OUT) {
  process.stdout.write = (chunk, encoding, callback) => process.stderr.write(chunk, encoding, callback);
}

const { VoxelWorld } = require(worldPath);
const { ServerWorld } = require(serverPath);
const shared = require(sharedPath);
const { GROUND_LEVEL, VOXEL_BUILT, VOXEL_AIR } = shared;

const budgets = {
  remeshMs: Number(process.env.REMESH_MS_BUDGET) || 40,
  collapseMs: Number(process.env.COLLAPSE_MS_BUDGET) || 60,
  batchCollapseMs: Number(process.env.BATCH_COLLAPSE_MS_BUDGET) || 100,
};

const TRIALS = 3;
const msSince = (start) => Number(process.hrtime.bigint() - start) / 1e6;
const round = (value, digits = 2) => Number(value.toFixed(digits));
const minOf = (values) => Math.min(...values);

/** Top solid block in one column, read through the shared isSolid API. */
function groundTop(world, x, z) {
  for (let y = GROUND_LEVEL + 4; y >= 0; y--) {
    if (world.isSolid(x, y, z)) return y;
  }
  return -1;
}

/** A column whose top is GROUND_LEVEL with no higher ground in its 3 x 3
 *  neighbourhood, so a hill cannot hold a structure up after its pillar goes. */
function baseColumn(world, x0, z0, avoid = [], step = 4) {
  const fits = (x, z) => {
    if (groundTop(world, x, z) !== GROUND_LEVEL) return false;
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (groundTop(world, x + dx, z + dz) > GROUND_LEVEL) return false;
      }
    }
    return avoid.every((used) => Math.hypot(used.x - x, used.z - z) >= 20);
  };
  const scan = (startZ, startX, s) => {
    for (let z = startZ; z < startZ + 160; z += s) {
      for (let x = startX; x < startX + 160; x += s) {
        if (fits(x, z)) return { x, z };
      }
    }
    return null;
  };
  return scan(z0, x0, step) ?? scan(z0, x0, 1) ?? (() => {
    throw new Error('no support column found');
  })();
}

/** A 7 x 7 x 2 slab held up by one 3-block pillar on natural ground. The base
 *  sits one air layer above the highest hill (GROUND_LEVEL + 2), so only the
 *  pillar connects it to the ground and the far top corner stays within
 *  SUPPORT_REACH. Returns the destroyed support cell and the count the collapse
 *  should remove (98 slab blocks + 2 pillar blocks left above the cut). */
function buildSlab(world, x0, z0, setVoxel) {
  const baseY = GROUND_LEVEL + 4;
  const radius = 3;
  for (let y = baseY; y <= baseY + 1; y++) {
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dx = -radius; dx <= radius; dx++) setVoxel(x0 + dx, y, z0 + dz);
    }
  }
  for (let y = GROUND_LEVEL + 1; y < baseY; y++) setVoxel(x0, y, z0);
  return {
    remove: { x: x0, y: GROUND_LEVEL + 1, z: z0 },
    expected: 2 * (2 * radius + 1) * (2 * radius + 1) + 2,
  };
}

const countFailures = [];

// ---- Construction: place a 40 x 40 wall (1,600 blocks) and remesh it. ----
// Each trial builds its wall at a fresh spot and removes it again, so every
// remesh starts from clean chunks. Best of three hides one host stall.
const client = new VoxelWorld();
const WALL_SIZE = 40;
const WALL_Y = GROUND_LEVEL + 8;
const wallTrials = [];
for (let t = 0; t < TRIALS; t++) {
  const wallX = -140 + t * 50, wallZ = -80;
  const cells = [];
  const wallStart = process.hrtime.bigint();
  for (let dz = 0; dz < WALL_SIZE; dz++) {
    for (let dx = 0; dx < WALL_SIZE; dx++) {
      client.setVoxel(wallX + dx, WALL_Y, wallZ + dz, VOXEL_BUILT);
      cells.push({ x: wallX + dx, y: WALL_Y, z: wallZ + dz });
    }
  }
  const setVoxelMs = msSince(wallStart);
  const dirtyChunks = [...client.chunks.values()].filter((chunk) => chunk.dirty).length;
  const remeshStart = process.hrtime.bigint();
  client.update(true);
  const remeshMs = msSince(remeshStart);

  // A wall on the ground surface is destroyed block by block with the same API
  // a pickaxe or a small blast uses.
  const digStart = process.hrtime.bigint();
  for (const cell of cells) client.setVoxel(cell.x, cell.y, cell.z, VOXEL_AIR, 0);
  client.update(true);
  const digAndRemeshMs = msSince(digStart);
  wallTrials.push({ cells: cells.length, setVoxelMs, dirtyChunks, remeshMs, digAndRemeshMs });
}
const bestOf = (key) => minOf(wallTrials.map((trial) => trial[key]));

// ---- Destruction: collapse a 100-block slab on both worlds. ----
// Three slabs per world at separate columns; the reported time is the best one.
const clientSpots = [];
const clientCollapseTimes = [];
let clientCollapsed = 0;
let clientExpected = 0;
for (let t = 0; t < TRIALS; t++) {
  const spot = baseColumn(client, 40 + t * 24, 40 + t * 24, clientSpots);
  clientSpots.push(spot);
  const slab = buildSlab(client, spot.x, spot.z,
    (x, y, z) => client.setVoxel(x, y, z, VOXEL_BUILT));
  client.update(true);
  const clientCollapseStart = process.hrtime.bigint();
  client.setVoxel(slab.remove.x, slab.remove.y, slab.remove.z, VOXEL_AIR, 0);
  const collapsed = client.collapseDisconnected(slab.remove.x, slab.remove.y, slab.remove.z);
  clientCollapseTimes.push(msSince(clientCollapseStart));
  clientCollapsed = collapsed.count;
  clientExpected = slab.expected;
  if (collapsed.count !== slab.expected) {
    countFailures.push(`collapse counts did not match the built slabs: client trial ${t + 1} removed ${collapsed.count} of ${slab.expected}`);
  }
}

const server = new ServerWorld();
const serverSpots = [];
const serverCollapseTimes = [];
let serverCollapsedCount = 0;
let serverExpected = 0;
for (let t = 0; t < TRIALS; t++) {
  const spot = baseColumn(server, 40 + t * 24, 40 + t * 24, serverSpots);
  serverSpots.push(spot);
  const slab = buildSlab(server, spot.x, spot.z,
    (x, y, z) => server.setVoxel(x, y, z, VOXEL_BUILT, shared.VOXEL_MAX_DURABILITY));
  const serverCollapseStart = process.hrtime.bigint();
  // The blast path in ServerWorld removes the supports, then asks for one batched collapse.
  server.damageVoxel(slab.remove.x, slab.remove.y, slab.remove.z, 9999);
  const collapsed = server.collapseManyDisconnected([slab.remove]);
  serverCollapseTimes.push(msSince(serverCollapseStart));
  serverCollapsedCount = collapsed.length;
  serverExpected = slab.expected;
  if (collapsed.length !== slab.expected) {
    countFailures.push(`collapse counts did not match the built slabs: server trial ${t + 1} removed ${collapsed.length} of ${slab.expected}`);
  }
}

// ---- Batched blast: five separate slabs lose their supports at once. ----
// Three batches at fresh columns; the reported time is the best batch.
const batchServer = new ServerWorld();
const batchSpots = [];
const batchTimes = [];
let batchSlabs = 0;
let batchBlocks = 0;
let batchCollapsedCount = 0;
for (let t = 0; t < TRIALS; t++) {
  const batchDestroyed = [];
  let blocks = 0;
  for (let i = 0; i < 5; i++) {
    const slot = t * 5 + i;
    const spot = baseColumn(batchServer, 80 + slot * 7, 120 + slot * 7, batchSpots, 1);
    batchSpots.push(spot);
    const slab = buildSlab(batchServer, spot.x, spot.z,
      (vx, vy, vz) => batchServer.setVoxel(vx, vy, vz, VOXEL_BUILT, shared.VOXEL_MAX_DURABILITY));
    batchServer.damageVoxel(slab.remove.x, slab.remove.y, slab.remove.z, 9999);
    batchDestroyed.push(slab.remove);
    blocks += slab.expected;
  }
  const batchStart = process.hrtime.bigint();
  const collapsed = batchServer.collapseManyDisconnected(batchDestroyed);
  batchTimes.push(msSince(batchStart));
  batchSlabs = batchDestroyed.length;
  batchBlocks = blocks;
  batchCollapsedCount = collapsed.length;
  if (collapsed.length !== blocks) {
    countFailures.push(`collapse counts did not match the built slabs: batched trial ${t + 1} removed ${collapsed.length} of ${blocks}`);
  }
}

const data = {
  construction: {
    blocks: wallTrials[0].cells,
    setVoxelMs: round(bestOf('setVoxelMs')),
    dirtyChunks: wallTrials[0].dirtyChunks,
    remeshMs: round(bestOf('remeshMs')),
    digBlocks: wallTrials[0].cells,
    digAndRemeshMs: round(bestOf('digAndRemeshMs')),
  },
  collapse: {
    slabBlocks: clientExpected,
    expectedCollapse: clientExpected,
    client: { collapsed: clientCollapsed, ms: round(minOf(clientCollapseTimes)) },
    server: { collapsed: serverCollapsedCount, ms: round(minOf(serverCollapseTimes)) },
    batchServer: {
      slabs: batchSlabs, builtBlocks: batchBlocks, collapsed: batchCollapsedCount, ms: round(minOf(batchTimes)),
    },
  },
};

const budgetFailures = [];
if (CHECK) {
  if (data.construction.remeshMs > budgets.remeshMs) {
    budgetFailures.push(`remesh ${data.construction.remeshMs} ms > ${budgets.remeshMs} ms`);
  }
  if (data.collapse.client.ms > budgets.collapseMs) {
    budgetFailures.push(`client collapse ${data.collapse.client.ms} ms > ${budgets.collapseMs} ms`);
  }
  if (data.collapse.server.ms > budgets.collapseMs) {
    budgetFailures.push(`server collapse ${data.collapse.server.ms} ms > ${budgets.collapseMs} ms`);
  }
  if (data.collapse.batchServer.ms > budgets.batchCollapseMs) {
    budgetFailures.push(`batched collapse ${data.collapse.batchServer.ms} ms > ${budgets.batchCollapseMs} ms`);
  }
}
const failures = [...countFailures, ...budgetFailures];
const result = {
  ...data,
  budgets: CHECK ? budgets : null,
  passed: failures.length === 0,
  failures,
};

if (JSON_OUT) {
  report(`${JSON.stringify(result, null, 2)}\n`);
} else {
  console.log('Terrain worst-case probe');
  console.log(`  construction: ${result.construction.blocks} blocks, setVoxel ${result.construction.setVoxelMs} ms, remesh ${result.construction.remeshMs} ms (${result.construction.dirtyChunks} dirty chunks)`);
  console.log(`  dig + remesh: ${result.construction.digBlocks} blocks in ${result.construction.digAndRemeshMs} ms`);
  console.log(`  client collapse: ${result.collapse.client.collapsed}/${result.collapse.slabBlocks} blocks in ${result.collapse.client.ms} ms`);
  console.log(`  server collapse: ${result.collapse.server.collapsed}/${result.collapse.slabBlocks} blocks in ${result.collapse.server.ms} ms`);
  console.log(`  server batched collapse: ${result.collapse.batchServer.slabs} slabs, ${result.collapse.batchServer.builtBlocks} blocks, removed ${result.collapse.batchServer.collapsed} in ${result.collapse.batchServer.ms} ms`);
  console.log(`  timings are the best of ${TRIALS} trials`);
}

if (CHECK) {
  console.log(`\nbudgets: ${budgets.remeshMs} ms remesh, ${budgets.collapseMs} ms single collapse, ${budgets.batchCollapseMs} ms batched collapse`);
  if (countFailures.length > 0) {
    for (const failure of countFailures) console.log(`  MISMATCH  ${failure}`);
  }
  if (budgetFailures.length > 0) {
    for (const failure of budgetFailures) console.log(`  OVER BUDGET  ${failure}`);
    console.log('\nPERFORMANCE REGRESSION');
  }
  if (failures.length > 0) process.exit(1);
  console.log('  all within budget');
} else if (countFailures.length > 0) {
  for (const failure of countFailures) console.error(failure);
  process.exit(1);
}

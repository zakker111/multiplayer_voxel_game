// Worst-case terrain construction and destruction probe.
//
//   node scripts/measure-terrain.mjs           # report
//   node scripts/measure-terrain.mjs --json    # one JSON object
//
// Uses the real client `VoxelWorld` (setVoxel, dirty chunks, remesh) and the
// real server `ServerWorld` (flat voxel array, batched collapse). Run
// `npm run pretest` first so dist/tests/world.cjs and serverWorld.cjs exist.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const JSON_OUT = process.argv.includes('--json');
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
const { VoxelWorld } = require(worldPath);
const { ServerWorld } = require(serverPath);
const shared = require(sharedPath);
const { GROUND_LEVEL, VOXEL_BUILT, VOXEL_AIR } = shared;

const msSince = (start) => Number(process.hrtime.bigint() - start) / 1e6;
const round = (value, digits = 2) => Number(value.toFixed(digits));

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

// ---- Construction: place a 40 x 40 wall (1,600 blocks) and remesh it. ----
const client = new VoxelWorld();
// Drop the load-time pass timing out of the result: only the stress work counts.
// The constructor already built the map; warm one edit so JIT is warm.

const walls = [];
const WALL_X = -80, WALL_Z = -80, WALL_Y = GROUND_LEVEL + 8;
const wallStart = process.hrtime.bigint();
for (let dz = 0; dz < 40; dz++) {
  for (let dx = 0; dx < 40; dx++) {
    client.setVoxel(WALL_X + dx, WALL_Y, WALL_Z + dz, VOXEL_BUILT);
    walls.push({ x: WALL_X + dx, y: WALL_Y, z: WALL_Z + dz });
  }
}
const setVoxelMs = msSince(wallStart);
const dirtyBeforeRemesh = [...client.chunks.values()].filter((chunk) => chunk.dirty).length;
const remeshStart = process.hrtime.bigint();
client.update(true);
const remeshMs = msSince(remeshStart);

// A wall on the ground surface is destroyed block by block with the same API
// a pickaxe or a small blast uses.
const digStart = process.hrtime.bigint();
let dug = 0;
for (const cell of walls) {
  client.setVoxel(cell.x, cell.y, cell.z, VOXEL_AIR, 0);
  dug++;
}
client.update(true);
const digAndRemeshMs = msSince(digStart);

// ---- Destruction: collapse a 100-block slab on both worlds. ----
const server = new ServerWorld();
const clientSpot = baseColumn(client, 40, 40);
const serverSpot = baseColumn(server, 40, 40);
const clientSlab = buildSlab(client, clientSpot.x, clientSpot.z,
  (x, y, z) => client.setVoxel(x, y, z, VOXEL_BUILT));
client.update(true);
const clientCollapseStart = process.hrtime.bigint();
client.setVoxel(clientSlab.remove.x, clientSlab.remove.y, clientSlab.remove.z, VOXEL_AIR, 0);
const clientCollapsed = client.collapseDisconnected(clientSlab.remove.x, clientSlab.remove.y, clientSlab.remove.z);
const clientCollapseMs = msSince(clientCollapseStart);

const serverSlab = buildSlab(server, serverSpot.x, serverSpot.z,
  (x, y, z) => server.setVoxel(x, y, z, VOXEL_BUILT, shared.VOXEL_MAX_DURABILITY));
const serverCollapseStart = process.hrtime.bigint();
// The blast path in ServerWorld removes the supports, then asks for one batched collapse.
server.damageVoxel(serverSlab.remove.x, serverSlab.remove.y, serverSlab.remove.z, 9999);
const serverCollapsed = server.collapseManyDisconnected([serverSlab.remove]);
const serverCollapseMs = msSince(serverCollapseStart);

// ---- Batched blast: five separate slabs lose their supports at once. ----
const batchServer = new ServerWorld();
const batchDestroyed = [];
const batchSpots = [];
let batchBlocks = 0;
for (let i = 0; i < 5; i++) {
  const spot = baseColumn(batchServer, 80 + i * 20, 120 + i * 20, batchSpots, 1);
  batchSpots.push(spot);
  const slab = buildSlab(batchServer, spot.x, spot.z,
    (vx, vy, vz) => batchServer.setVoxel(vx, vy, vz, VOXEL_BUILT, shared.VOXEL_MAX_DURABILITY));
  batchServer.damageVoxel(slab.remove.x, slab.remove.y, slab.remove.z, 9999);
  batchDestroyed.push(slab.remove);
  batchBlocks += slab.expected;
}
const batchStart = process.hrtime.bigint();
const batchCollapsed = batchServer.collapseManyDisconnected(batchDestroyed);
const batchMs = msSince(batchStart);

const report = {
  construction: {
    blocks: walls.length,
    setVoxelMs: round(setVoxelMs),
    dirtyChunks: dirtyBeforeRemesh,
    remeshMs: round(remeshMs),
    digBlocks: dug,
    digAndRemeshMs: round(digAndRemeshMs),
  },
  collapse: {
    slabBlocks: clientSlab.expected,
    expectedCollapse: clientSlab.expected,
    client: { collapsed: clientCollapsed.count, ms: round(clientCollapseMs) },
    server: { collapsed: serverCollapsed.length, ms: round(serverCollapseMs) },
    batchServer: { slabs: batchDestroyed.length, builtBlocks: batchBlocks, collapsed: batchCollapsed.length, ms: round(batchMs) },
  },
};

if (JSON_OUT) {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  console.log('Terrain worst-case probe');
  console.log(`  construction: ${report.construction.blocks} blocks, setVoxel ${report.construction.setVoxelMs} ms, remesh ${report.construction.remeshMs} ms (${report.construction.dirtyChunks} dirty chunks)`);
  console.log(`  dig + remesh: ${report.construction.digBlocks} blocks in ${report.construction.digAndRemeshMs} ms`);
  console.log(`  client collapse: ${report.collapse.client.collapsed}/${report.collapse.slabBlocks} blocks in ${report.collapse.client.ms} ms`);
  console.log(`  server collapse: ${report.collapse.server.collapsed}/${report.collapse.slabBlocks} blocks in ${report.collapse.server.ms} ms`);
  console.log(`  server batched collapse: ${report.collapse.batchServer.slabs} slabs, ${report.collapse.batchServer.builtBlocks} blocks, removed ${report.collapse.batchServer.collapsed} in ${report.collapse.batchServer.ms} ms`);
  const expectedCollapse = clientSlab.expected;
  if (clientCollapsed.count !== expectedCollapse || serverCollapsed.length !== expectedCollapse || batchCollapsed.length !== batchBlocks) {
    console.error('collapse counts did not match the built slabs');
    process.exit(1);
  }
}

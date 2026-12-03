// Client chunk meshing: a dug hole must stay enclosed.
//
// Only the top three layers are generated up front; the rest of each column is
// filled on demand around the player. A hole dug (or blown) outside those
// prepared columns therefore used to have nothing under it and nothing in its
// side walls — face culling drew no floor and no walls, and the pit rendered as
// sky. Every removal now fills the 3x3 columns around it before the chunk
// rebuild reads them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { VoxelWorld, VOXEL_STONE, CHUNK_SIZE } = require('../dist/tests/world.cjs');

/** Integer y of the top solid block in a column. */
const surfaceY = (world, x, z) => Math.round(world.getGroundHeight(x, z) - 0.5);

test('a dug hole always has solid ground under it', () => {
  const world = new VoxelWorld();
  const x = 120, z = 120; // far outside anything the player has prepared
  let y = surfaceY(world, x, z);
  for (let depth = 1; depth <= 4; depth++) {
    world.setVoxel(x, y, z, 0);
    world.update(true);
    assert.ok(world.isSolid(x, y - 1, z), `floor under a ${depth}-block-deep hole`);
    y -= 1;
  }
});

test('a crater keeps its walls', () => {
  const world = new VoxelWorld();
  const cx = 150, cz = 150, top = surfaceY(world, cx, cz);
  for (let dx = -1; dx <= 1; dx++) {
    for (let dz = -1; dz <= 1; dz++) world.setVoxel(cx + dx, top, cz + dz, 0);
  }
  world.update(true);
  for (let dx = -2; dx <= 2; dx++) {
    for (let dz = -2; dz <= 2; dz++) {
      if (Math.abs(dx) < 2 && Math.abs(dz) < 2) continue;
      for (let d = 1; d <= 3; d++) {
        assert.ok(world.isSolid(cx + dx, top - d, cz + dz), `wall at ${dx},${dz} depth ${d}`);
      }
    }
  }
});

test('filling a column never puts a mined block back', () => {
  const world = new VoxelWorld();
  const x = 200, z = 200, top = surfaceY(world, x, z);
  world.setVoxel(x, top, z, 0);
  world.update(true);
  // A second removal in the same neighbourhood runs the column fill again.
  world.setVoxel(x + 1, top, z, 0);
  world.update(true);
  assert.equal(world.getVoxel(x, top, z), null);
  assert.ok(world.isSolid(x, top - 1, z));
});

test('damage recolours the faces a voxel was meshed with', () => {
  const world = new VoxelWorld();
  const x = 60, z = 60, top = surfaceY(world, x, z);
  world.setVoxel(x, top + 1, z, VOXEL_STONE, 3);
  world.update(true);

  // Chunks and their cells are keyed by packed integers (see VoxelWorld): a
  // chunk by (cx, cz) with 8192 slots apiece and a cell by its position inside
  // the chunk, x and z in 0-15 and y offset by 128.
  const chunkKey = (Math.floor(x / CHUNK_SIZE) + 1024) * 8192 + (Math.floor(z / CHUNK_SIZE) + 1024);
  const chunk = world.chunks.get(chunkKey);
  assert.ok(chunk?.slot, 'the built block is meshed into the world batch');
  const batch = world.batchMeshFor(x, z);
  assert.ok(batch, 'the region batch for that chunk exists');
  const packed = chunk.voxelIndices.get(
    (x - chunk.minX) * CHUNK_SIZE * 512 + (z - chunk.minZ) * 512 + (top + 1 + 128),
  );
  assert.equal(typeof packed, 'number', 'a voxel maps to one packed entry, not an array');
  const first = Math.floor(packed / 8);
  const count = (packed % 8) + 1;
  assert.ok(count >= 1 && count <= 6, `a voxel draws between one and six faces, got ${count}`);
  assert.ok(first + count <= batch.count, 'its faces are inside the instance buffer');

  const color = batch.instanceColor;
  const red = [];
  for (let i = 0; i < count; i++) red.push(color.array[(first + i) * 3]);
  world.updateVoxelColor(x, top + 1, z, VOXEL_STONE, 1);
  for (let i = 0; i < count; i++) {
    assert.ok(color.array[(first + i) * 3] < red[i], 'a chipped block darkens every face it owns');
  }
});

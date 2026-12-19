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

test('a run of identical faces is one quad, and damage re-cuts it', () => {
  const world = new VoxelWorld();
  const x = 300, z = 300, y = surfaceY(world, x, z) + 3;
  const batch = world.batchMeshFor(x, z);
  // Quads that are actually drawn in this region: each chunk records how many
  // of its slots hold faces (spare slots are zero-indexed).
  const drawn = () => {
    let count = 0;
    for (const chunk of world.chunks.values()) {
      if (chunk.slot && chunk.slot.batch.mesh === batch) count += chunk.slot.quads;
    }
    return count;
  };
  const empty = drawn();

  for (let dx = 0; dx < 4; dx++) {
    for (let dz = 0; dz < 2; dz++) world.setVoxel(x + dx, y, z + dz, VOXEL_STONE);
  }
  world.update(true);

  const chunk = [...world.chunks.values()].find((c) => x >= c.minX && x <= c.maxX && z >= c.minZ && z <= c.maxZ);
  const keyAt = (wx, wy, wz) => (wx - chunk.minX) * CHUNK_SIZE * 512 + (wz - chunk.minZ) * 512 + (wy + 128);
  assert.ok(chunk.mergedCells.has(keyAt(x, y, z)), 'the plate merges the faces of its run');
  assert.equal(chunk.voxelIndices.has(keyAt(x, y, z)), false, 'a merged face owns no instance of its own');
  const before = drawn();
  const added = before - empty;
  // 4 x 2 blocks: tops, undersides and the four rim strips. Unmerged that is
  // 24 quads; merged it is a handful.
  assert.ok(added > 0 && added < 12, `a 4x2 plate adds a handful of quads, not ${added}`);

  // Chipping one block changes the shape of that quad, so it has to be remeshed:
  // the damaged cell comes back with its own darker quad and the run is re-cut
  // around it, which costs instances. A colour patch could not do this.
  // Durability is a 0-1 fraction of `VOXEL_MAX_DURABILITY`, so half is chipped
  // and 1 would be pristine — the quad would merge again.
  world.setVoxel(x, y, z, VOXEL_STONE, 0.5);
  world.update(true);
  assert.ok(drawn() > before, 'chipping a block re-cuts its merged quad');
  assert.ok(chunk.voxelIndices.has(keyAt(x, y, z)), 'the damaged cell owns the faces it no longer shares');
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
  assert.equal(batch.isMesh, true, 'a region is one plain mesh, not an instanced draw');
  assert.equal(batch.isInstancedMesh, undefined, 'terrain is merged geometry');
  const geometry = batch.geometry;
  const index = geometry.index;
  assert.ok(index && index.count > 0, 'the merged mesh is indexed');
  assert.equal(geometry.attributes.position.itemSize, 3);
  assert.equal(geometry.attributes.normal.normalized, true);
  assert.equal(batch.material.vertexColors, true, 'block tint comes from vertex colours');

  // A lone block's faces are one quad each, so every quad it draws is listed
  // against its cell and a damage recolour can patch its vertices in place.
  const quads = chunk.voxelIndices.get(
    (x - chunk.minX) * CHUNK_SIZE * 512 + (z - chunk.minZ) * 512 + (top + 1 + 128),
  );
  assert.ok(Array.isArray(quads), 'a cell maps to the quads that draw it');
  const count = quads.length;
  assert.ok(count >= 1 && count <= 6, `a voxel draws between one and six faces, got ${count}`);
  const cellKey = (x - chunk.minX) * CHUNK_SIZE * 512 + (z - chunk.minZ) * 512 + (top + 1 + 128);
  assert.equal(chunk.mergedCells.has(cellKey), false, 'a lone block keeps one quad per face');
  assert.ok(Math.max(...quads) < chunk.slot.first + chunk.slot.capacity, 'its quads are inside the chunk slot');
  for (const quad of quads) {
    // Six indices per quad, none of them the degenerate zero triangle.
    assert.ok(index.array.subarray(quad * 6, quad * 6 + 6).some((value) => value !== 0), 'the quad has real triangles');
  }

  const color = geometry.getAttribute('color');
  const red = quads.map((quad) => color.array[quad * 12]);
  world.updateVoxelColor(x, top + 1, z, VOXEL_STONE, 1);
  quads.forEach((quad, i) => {
    assert.ok(color.array[quad * 12] < red[i], 'a chipped block darkens every face it owns');
  });
});

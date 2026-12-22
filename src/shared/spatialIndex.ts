/**
 * Small 2D spatial hash grid for "what is near this point?" checks.
 *
 * Entities and structures keep their positions in the game objects; the grid
 * only stores references in square buckets. A radius query visits the buckets
 * the circle can touch, then the caller still does its exact distance or
 * footprint test. That keeps the result identical to a full scan while
 * skipping everything far away.
 *
 * Keys let a caller update or remove an entry without rebuilding the grid.
 */
export class SpatialGrid<K, T> {
  private readonly buckets = new Map<number, Map<K, T>>();
  private readonly entries = new Map<K, { cell: number; bucket: Map<K, T> }>();
  private readonly cellSize: number;

  constructor(cellSize: number) {
    if (!(cellSize > 0) || !Number.isFinite(cellSize)) {
      throw new RangeError('SpatialGrid cellSize must be a positive finite number');
    }
    this.cellSize = cellSize;
  }

  /** Add or move one entry. A later call with the same key replaces it. */
  set(key: K, x: number, z: number, item: T): void {
    const cell = this.cellKey(x, z);
    const previous = this.entries.get(key);
    if (previous) {
      // Same bucket: replace in place, no allocation and no rehash.
      if (previous.cell === cell) {
        previous.bucket.set(key, item);
        return;
      }
      this.removeFromBucket(previous.bucket, previous.cell, key);
    }
    let bucket = this.buckets.get(cell);
    if (!bucket) {
      bucket = new Map();
      this.buckets.set(cell, bucket);
    }
    bucket.set(key, item);
    this.entries.set(key, { cell, bucket });
  }

  /** Remove one entry. Missing keys are ignored. */
  delete(key: K): void {
    const previous = this.entries.get(key);
    if (!previous) return;
    this.removeFromBucket(previous.bucket, previous.cell, key);
    this.entries.delete(key);
  }

  clear(): void {
    this.buckets.clear();
    this.entries.clear();
  }

  /** Every item whose bucket touches the circle at (x,z) with `radius`. The
   *  result is a superset of the exact circle: callers do their own test. */
  query(x: number, z: number, radius: number): T[] {
    if (!(radius >= 0) || !Number.isFinite(radius) || !Number.isFinite(x) || !Number.isFinite(z)) return [];
    const minX = Math.floor((x - radius) / this.cellSize);
    const maxX = Math.floor((x + radius) / this.cellSize);
    const minZ = Math.floor((z - radius) / this.cellSize);
    const maxZ = Math.floor((z + radius) / this.cellSize);
    const out: T[] = [];
    for (let cz = minZ; cz <= maxZ; cz++) {
      for (let cx = minX; cx <= maxX; cx++) {
        const bucket = this.buckets.get(this.cellKeyFromIndices(cx, cz));
        if (!bucket) continue;
        for (const item of bucket.values()) out.push(item);
      }
    }
    return out;
  }

  private cellKey(x: number, z: number): number {
    return this.cellKeyFromIndices(
      Math.floor(x / this.cellSize),
      Math.floor(z / this.cellSize),
    );
  }

  /** Bucket key with a positive offset so negative map cells stay unique. */
  private cellKeyFromIndices(cx: number, cz: number): number {
    return (cx + 1024) * 2048 + (cz + 1024);
  }

  private removeFromBucket(bucket: Map<K, T>, cell: number, key: K): void {
    bucket.delete(key);
    if (bucket.size === 0) this.buckets.delete(cell);
  }
}

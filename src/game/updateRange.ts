import type * as THREE from 'three';

/**
 * Mark the first `count` items of a buffer attribute for upload without
 * allocating a range object.
 *
 * `BufferAttribute.addUpdateRange()` pushes a new `{ start, count }` object on
 * every call. With ~70 body-part batches, each with up to three attributes,
 * that was ~200 small objects per frame and showed up as GC pauses in the
 * part-bake p99 probe. This keeps one range object and rewrites it in place.
 */
export function markFullRange(attribute: THREE.BufferAttribute, count: number): void {
  const ranges = attribute.updateRanges;
  const first = ranges[0];
  ranges.length = 1;
  if (first) {
    first.start = 0;
    first.count = count;
  } else {
    ranges.push({ start: 0, count });
  }
  attribute.needsUpdate = true;
}

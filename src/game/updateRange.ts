import type * as THREE from 'three';

/**
 * One reusable `{ start, count }` range per buffer attribute.
 *
 * `BufferAttribute.addUpdateRange()` allocates a new range object on every
 * call, and Three.js clears `updateRanges` after each upload. Keeping the range
 * object here means a full-range upload allocates nothing per frame and never
 * leaves an empty slot in the array.
 */
const fullRanges = new WeakMap<THREE.BufferAttribute, { start: number; count: number }>();

/** Mark the first `count` items of a buffer attribute for upload. */
export function markFullRange(attribute: THREE.BufferAttribute, count: number): void {
  const ranges = attribute.updateRanges;
  let range = fullRanges.get(attribute);
  if (!range) {
    range = { start: 0, count };
    fullRanges.set(attribute, range);
  } else {
    range.start = 0;
    range.count = count;
  }
  // Three.js clears the array after upload; start from a clean one-slot list
  // so a stale or sparse entry can never reach its merge step.
  ranges.length = 0;
  ranges.push(range);
  attribute.needsUpdate = true;
}

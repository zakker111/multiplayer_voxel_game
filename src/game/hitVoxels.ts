import * as THREE from 'three';
import { INSTANCE_COLOR_KEY, collectPartEntries, partVisible } from './bodyParts';

/**
 * Visual hit voxels: which parts of a vehicle or structure chip off when a
 * round lands, and which body parts fly off when a player or bot dies. Purely
 * cosmetic — the caller hides the picked parts and throws the tiny debris
 * chips; no hitbox or damage code reads anything from here.
 *
 * Two selection shapes:
 * - `rifleBody`: picks parts close to a bullet line (straight hole through the
 *   body). Kept as a pick shape; living bodies are not hit with it.
 * - `body`, `vehicle`, `structure`: a small burst around a point. `body` is
 *   used for the death burst (torso and legs). A vehicle or structure never
 *   gets the straight-hole pick.
 */

export type HitVoxelKind = 'rifleBody' | 'body' | 'vehicle' | 'structure';

export interface HitVoxelTarget {
  object: THREE.Object3D;
  /** World-space centre of the chipped voxel. */
  x: number;
  y: number;
  z: number;
  /** Hex colour of the part (team paint, gun metal or edited tint). */
  color: number;
}

interface HitConfig {
  maxChunks: number;
  radius: number;
  /** Pick parts along the shot line instead of within a sphere. */
  line: boolean;
  /** How far along the shot line a body part may sit and still be in the hole. */
  maxAlong: number;
  /** Chunk edge size range in metres. */
  minSize: number;
  maxSize: number;
}

const CONFIG: Record<HitVoxelKind, HitConfig> = {
  rifleBody: { maxChunks: 8, radius: 0.85, line: true, maxAlong: 0.9, minSize: 0.16, maxSize: 0.27 },
  body: { maxChunks: 5, radius: 1.0, line: false, maxAlong: 0, minSize: 0.15, maxSize: 0.25 },
  vehicle: { maxChunks: 6, radius: 1.15, line: false, maxAlong: 0, minSize: 0.2, maxSize: 0.34 },
  structure: { maxChunks: 5, radius: 1.05, line: false, maxAlong: 0, minSize: 0.16, maxSize: 0.28 },
};

interface Candidate {
  object: THREE.Object3D;
  x: number;
  y: number;
  z: number;
  d2: number;
}

const MAX_CANDIDATES = 4096;
const candidates: Candidate[] = [];
const scratchPosition = new THREE.Vector3();

function setCandidate(index: number, object: THREE.Object3D, x: number, y: number, z: number, d2: number): void {
  const slot = candidates[index];
  if (slot) {
    slot.object = object;
    slot.x = x;
    slot.y = y;
    slot.z = z;
    slot.d2 = d2;
  } else {
    candidates[index] = { object, x, y, z, d2 };
  }
}

/** Hex colour of one part: prop batches carry it per instance, body/gun
 *  batches carry it on the shared voxel material. */
export function hitVoxelColor(object: THREE.Object3D): number {
  const tint = object.userData[INSTANCE_COLOR_KEY];
  if (typeof tint === 'number' && Number.isFinite(tint)) return tint & 0xffffff;
  const mesh = object as THREE.Mesh;
  const material = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
  const color = (material as { color?: THREE.Color } | undefined)?.color;
  if (color && typeof color.getHex === 'function') return color.getHex() & 0xffffff;
  return 0xaaaaaa;
}

/** Chunk edge size for a kind, varied so a burst is a mix of small chips. */
export function hitVoxelSize(kind: HitVoxelKind): number {
  const config = CONFIG[kind];
  return config.minSize + Math.random() * (config.maxSize - config.minSize);
}

/**
 * Pick the parts that chip off `root` (a body, vehicle or structure group).
 * Only effectively visible voxels are candidates, so hidden tools and empty
 * seat figures never shed chips. The returned targets are ordered nearest
 * first. The caller hides the parts it takes.
 */
export function pickHitVoxels(
  root: THREE.Object3D,
  hitPoint: { x: number; y: number; z: number },
  shotDir: { x: number; y: number; z: number },
  kind: HitVoxelKind,
): HitVoxelTarget[] {
  const config = CONFIG[kind];
  root.updateMatrixWorld(true);
  const entries = collectPartEntries(root as THREE.Group);
  let dx = shotDir.x;
  let dy = shotDir.y;
  let dz = shotDir.z;
  const dirLength = Math.hypot(dx, dy, dz);
  const hasDir = dirLength > 1e-6;
  if (hasDir) {
    dx /= dirLength;
    dy /= dirLength;
    dz /= dirLength;
  }
  const radiusSq = config.radius * config.radius;
  const maxAlong = config.maxAlong;
  let count = 0;
  for (let i = 0; i < entries.length && count < MAX_CANDIDATES; i++) {
    const object = entries[i].object;
    if (!partVisible(object)) continue;
    object.getWorldPosition(scratchPosition);
    const px = scratchPosition.x;
    const py = scratchPosition.y;
    const pz = scratchPosition.z;
    const ox = px - hitPoint.x;
    const oy = py - hitPoint.y;
    const oz = pz - hitPoint.z;
    let d2: number;
    if (config.line && hasDir) {
      const along = ox * dx + oy * dy + oz * dz;
      if (Math.abs(along) > maxAlong) continue;
      const cx = ox - dx * along;
      const cy = oy - dy * along;
      const cz = oz - dz * along;
      d2 = cx * cx + cy * cy + cz * cz;
    } else {
      d2 = ox * ox + oy * oy + oz * oz;
    }
    if (d2 > radiusSq) continue;
    setCandidate(count, object, px, py, pz, d2);
    count++;
  }
  // A hit box can stick out past the painted voxels (the empty back of a gun
  // nest, a vehicle's corner), so a round can land on the box where nothing is
  // within the normal radius. Fall back to the nearest visible voxels within
  // twice that radius: the hit still throws chips off the closest surface.
  // The rifle hole keeps its strict line: it never falls back to a side burst.
  if (count === 0 && !config.line) {
    const fallbackRadiusSq = radiusSq * 4;
    for (let i = 0; i < entries.length && count < MAX_CANDIDATES; i++) {
      const object = entries[i].object;
      if (!partVisible(object)) continue;
      object.getWorldPosition(scratchPosition);
      const ox = scratchPosition.x - hitPoint.x;
      const oy = scratchPosition.y - hitPoint.y;
      const oz = scratchPosition.z - hitPoint.z;
      const d2 = ox * ox + oy * oy + oz * oz;
      if (d2 > fallbackRadiusSq) continue;
      setCandidate(count, object, scratchPosition.x, scratchPosition.y, scratchPosition.z, d2);
      count++;
    }
  }
  if (count === 0) return [];
  const list = candidates.slice(0, count);
  list.sort((a, b) => a.d2 - b.d2);
  const take = Math.min(config.maxChunks, list.length);
  const picks: HitVoxelTarget[] = [];
  for (let i = 0; i < take; i++) {
    const entry = list[i];
    picks.push({
      object: entry.object,
      x: entry.x,
      y: entry.y,
      z: entry.z,
      color: hitVoxelColor(entry.object),
    });
  }
  return picks;
}

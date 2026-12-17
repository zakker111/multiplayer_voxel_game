/**
 * MODEL OVERRIDES
 * ===============
 * The landing-page voxel editor saves edited part lists here. Game builders
 * call `getModelParts(key, fallbackParts)` so saved edits work in every match
 * (bots, online and dev mode) without changing the source tables.
 *
 * Storage is a single JSON object keyed by override key, for example
 * `structure:mgNest`, `fp:rifle`, `vehicle:tank:hull` or `body`.
 */

import { normalizeVoxelParts } from './models/voxel';

export const MODEL_OVERRIDE_STORAGE_KEY = 'voxelModelOverridesV1';

let memory: Record<string, unknown[]> | null = null;

function readStore(): Record<string, unknown[]> {
  if (memory) return memory;
  memory = {};
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(MODEL_OVERRIDE_STORAGE_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const [key, value] of Object.entries(parsed)) {
          if (Array.isArray(value)) memory[key] = value;
        }
      }
    }
  } catch {
    // Private browsing or corrupt data: keep the source models.
  }
  return memory;
}

function writeStore(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(MODEL_OVERRIDE_STORAGE_KEY, JSON.stringify(memory ?? {}));
    }
  } catch {
    // Private browsing or full storage: the in-memory override stays active.
  }
}

/** Saved parts for one model group, or the source table when none are saved. */
export function getModelParts<T>(key: string, fallback: T[]): T[] {
  const saved = readStore()[key];
  return Array.isArray(saved) ? (normalizeVoxelParts(saved as Record<string, any>[]) as unknown as T[]) : fallback;
}

/** Save one model group's parts. The game uses them from the next build on. */
export function setModelParts(key: string, parts: unknown[]): void {
  readStore()[key] = JSON.parse(JSON.stringify(normalizeVoxelParts(parts as Record<string, any>[])));
  writeStore();
}

/** Remove the saved edit for one model group. */
export function clearModelParts(key: string): void {
  const store = readStore();
  delete store[key];
  writeStore();
}

/** Remove every saved model edit. */
export function clearAllModelParts(): void {
  memory = {};
  writeStore();
}

/** Copy of every saved model edit, for downloads and diagnostics. */
export function getAllModelParts(): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const [key, value] of Object.entries(readStore())) {
    out[key] = normalizeVoxelParts(value as Record<string, any>[]);
  }
  return JSON.parse(JSON.stringify(out));
}

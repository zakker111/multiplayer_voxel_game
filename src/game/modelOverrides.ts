/**
 * MODEL OVERRIDES
 * ===============
 * The landing-page voxel editor saves edited part lists here. Game builders
 * call `getModelParts(key, fallbackParts)` so saved edits work in every match
 * (bots, online and dev mode) without changing the source tables.
 *
 * Storage is a single JSON object keyed by override key, for example
 * `structure:mgNest`, `fp:rifle`, `vehicle:tank:hull` or `body`.
 *
 * Saved parts are normalized to box voxels once, when they enter the store, so
 * a builder that asks for the same override hundreds of times (every bot rig,
 * every vehicle, every frame of the editor) does not re-walk every part.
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
          if (Array.isArray(value)) {
            memory[key] = normalizeVoxelParts(value as Record<string, any>[]) as unknown[];
          }
        }
      }
    }
  } catch {
    // Private browsing or corrupt data: keep the source models.
  }
  return memory;
}

function writeStoreNow(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(MODEL_OVERRIDE_STORAGE_KEY, JSON.stringify(memory ?? {}));
    }
  } catch {
    // Private browsing or full storage: the in-memory override stays active.
  }
}

let writeTimer: ReturnType<typeof setTimeout> | null = null;

/** Save the store to localStorage at most once per short burst. The game reads
 *  the in-memory store, so a drag can call setModelParts every frame without a
 *  synchronous storage write per frame; the pending write flushes on reload. */
function writeStore(): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    writeStoreNow();
    return;
  }
  if (writeTimer !== null) return;
  writeTimer = setTimeout(() => {
    writeTimer = null;
    writeStoreNow();
  }, 120);
}

function flushModelOverrides(): void {
  if (writeTimer === null) return;
  clearTimeout(writeTimer);
  writeTimer = null;
  writeStoreNow();
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', flushModelOverrides);
  window.addEventListener('beforeunload', flushModelOverrides);
}

/** Saved parts for one model group, or the source table when none are saved.
 *  The returned list is a shared read-only view: callers must not mutate it. */
export function getModelParts<T>(key: string, fallback: T[]): T[] {
  const saved = readStore()[key];
  return Array.isArray(saved) ? (saved as unknown as T[]) : fallback;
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
  return JSON.parse(JSON.stringify(readStore()));
}

/** Override keys that currently have saved edits. Cheaper than cloning the
 *  whole store when a caller only needs counts or edited markers. */
export function getModelOverrideKeys(): string[] {
  return Object.keys(readStore());
}

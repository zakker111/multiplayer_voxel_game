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
/** Shared edits every player gets (public/model-overrides.json). */
export const MODEL_OVERRIDE_SEED_URL = 'model-overrides.json';

let memory: Record<string, unknown[]> | null = null;
/** Keys saved in this browser (what localStorage holds). */
let localKeys = new Set<string>();
/** Shared edits from MODEL_OVERRIDE_SEED_URL; local edits win over them. */
let shared: Record<string, unknown[]> = {};

/** Accept every override file shape: a flat object keyed by override key
 *  (localStorage and the documented shared file), or the editor's Download
 *  JSON envelope (`overrides` map and `groups` list). Unknown or malformed
 *  entries are skipped. */
export function normalizeOverrideMap(raw: unknown): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const data = raw as Record<string, unknown>;
  const add = (key: unknown, value: unknown): void => {
    if (typeof key !== 'string' || key.length === 0 || !Array.isArray(value)) return;
    out[key] = normalizeVoxelParts(value as Record<string, any>[]) as unknown[];
  };
  // Editor export envelope: `overrides` holds the edited groups and `groups`
  // holds every group of the exported model. `overrides` wins on a shared key.
  if (data.overrides && typeof data.overrides === 'object' && !Array.isArray(data.overrides)) {
    for (const [key, value] of Object.entries(data.overrides as Record<string, unknown>)) add(key, value);
  }
  if (Array.isArray(data.groups)) {
    for (const group of data.groups) {
      if (!group || typeof group !== 'object' || Array.isArray(group)) continue;
      const entry = group as Record<string, unknown>;
      if (typeof entry.overrideKey === 'string' && !(entry.overrideKey in out)) {
        add(entry.overrideKey, entry.parts);
      }
    }
  }
  for (const [key, value] of Object.entries(data)) {
    if (key === 'overrides' || key === 'groups') continue;
    add(key, value);
  }
  return out;
}

function readStore(): Record<string, unknown[]> {
  if (memory) return memory;
  memory = {};
  localKeys = new Set();
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(MODEL_OVERRIDE_STORAGE_KEY) : null;
    if (raw) {
      const parsed = normalizeOverrideMap(JSON.parse(raw));
      for (const [key, value] of Object.entries(parsed)) {
        memory[key] = value;
        localKeys.add(key);
      }
    }
  } catch {
    // Private browsing or corrupt data: keep the source models.
  }
  for (const [key, value] of Object.entries(shared)) {
    if (!(key in memory)) memory[key] = value;
  }
  return memory;
}

function writeStoreNow(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      const local: Record<string, unknown[]> = {};
      for (const key of localKeys) {
        if (memory && key in memory) local[key] = memory[key];
      }
      localStorage.setItem(MODEL_OVERRIDE_STORAGE_KEY, JSON.stringify(local));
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
  localKeys.add(key);
  writeStore();
}

/** Remove the saved edit for one model group. A shared edit (if any) returns. */
export function clearModelParts(key: string): void {
  const store = readStore();
  localKeys.delete(key);
  if (key in shared) store[key] = shared[key];
  else delete store[key];
  writeStore();
}

/** Remove every saved model edit in this browser. Shared edits stay. */
export function clearAllModelParts(): void {
  const store = readStore();
  for (const key of localKeys) {
    if (key in shared) store[key] = shared[key];
    else delete store[key];
  }
  localKeys.clear();
  writeStore();
}

/** Replace the local edits with a snapshot (undo / redo). A key whose parts
 *  match the shared edit stays shared, so a later shared-file update still
 *  reaches this browser instead of being pinned as a local copy. */
export function restoreModelOverrides(snapshot: Record<string, unknown[]>): void {
  const store = readStore();
  for (const key of Object.keys(store)) delete store[key];
  for (const [key, value] of Object.entries(shared)) store[key] = value;
  localKeys.clear();
  for (const [key, value] of Object.entries(snapshot)) {
    if (!Array.isArray(value)) continue;
    if (key in shared && JSON.stringify(shared[key]) === JSON.stringify(value)) continue;
    store[key] = value;
    localKeys.add(key);
  }
  writeStore();
}

/** Load shared model edits before the first model is built. Put the editor's
 *  Download JSON file (or a flat JSON object keyed by override key) in
 *  `public/model-overrides.json` to share edits with every player; an edit
 *  saved in a browser still wins over the shared one. A missing file keeps the
 *  source models, and the fetch gives up after 3 s so a stalled file cannot
 *  hold the game on a blank page. */
export async function loadSharedModelOverrides(url: string = MODEL_OVERRIDE_SEED_URL): Promise<number> {
  try {
    if (typeof fetch !== 'function') return 0;
    const response = await fetch(url, { cache: 'no-cache', signal: AbortSignal.timeout(3000) });
    if (!response.ok) return 0;
    shared = normalizeOverrideMap(JSON.parse(await response.text()));
    if (memory) {
      for (const [key, value] of Object.entries(shared)) {
        if (!localKeys.has(key)) memory[key] = value;
      }
    }
    return Object.keys(shared).length;
  } catch {
    return 0;
  }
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

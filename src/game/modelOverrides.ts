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
 *
 * Moving rig values live in a second store with the same key style. All saved
 * rig values, including a structure muzzle point (the reserved `muzzle` key),
 * live in one generic `joints` map keyed by joint name. A structure rig is
 * keyed `structure:<kind>` and a vehicle rig is keyed `vehicle:<kind>`. Old
 * flat rig fields are migrated into that map when entries load. Both stores
 * accept the editor's Download JSON envelope, so one file shares parts and
 * rigs together.
 */

import { normalizeVoxelParts } from './models/voxel';

export const MODEL_OVERRIDE_STORAGE_KEY = 'voxelModelOverridesV1';
export const MODEL_RIG_STORAGE_KEY = 'voxelModelRigOverridesV1';
/** Shared edits every player gets (public/model-overrides.json). */
export const MODEL_OVERRIDE_SEED_URL = 'model-overrides.json';

export type RigVec3 = [number, number, number];

/** Editable rig values for a model, keyed by joint name. A structure muzzle
 *  point uses the reserved `muzzle` key. Missing names keep the source values.
 *  New model movement adds named joints to its joint tree, never a field here. */
export interface ModelRigOverride {
  joints?: Record<string, RigVec3>;
}

let memory: Record<string, unknown[]> | null = null;
/** Keys saved in this browser (what localStorage holds). */
let localKeys = new Set<string>();
/** Shared edits from MODEL_OVERRIDE_SEED_URL; local edits win over them. */
let shared: Record<string, unknown[]> = {};

let rigMemory: Record<string, ModelRigOverride> | null = null;
let localRigKeys = new Set<string>();
let sharedRigs: Record<string, ModelRigOverride> = {};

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
    // Keep design shapes (sphere, cylinder, torus) so the editor can edit them. The
    // game converts saved parts to box voxels in getModelParts.
    out[key] = value.filter(part => !!part && typeof part === 'object' && !Array.isArray(part));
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

function rigVec3(value: unknown): RigVec3 | undefined {
  if (!Array.isArray(value) || value.length !== 3) return undefined;
  const numbers = value.map(item => Number(item));
  if (!numbers.every(Number.isFinite)) return undefined;
  return numbers.map(item => Math.round(item * 10000) / 10000) as RigVec3;
}

/** Normalize one saved rig object into the generic `joints` map. Old flat rig
 *  fields are the only migration path; unknown fields and broken numbers are
 *  dropped so the game always reads finite coordinates. */
export function normalizeRigEntry(raw: unknown): ModelRigOverride | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const data = raw as Record<string, unknown>;
  const joints: Record<string, RigVec3> = {};
  let count = 0;
  const addJoint = (name: string, value: unknown): void => {
    if (!name || name.length > 64 || count >= 64) return;
    if (name === '__proto__' || name === 'constructor' || name === 'prototype') return;
    if (Object.prototype.hasOwnProperty.call(joints, name)) return;
    const vec = rigVec3(value);
    if (!vec) return;
    joints[name] = vec;
    count++;
  };

  if (data.joints && typeof data.joints === 'object' && !Array.isArray(data.joints)) {
    for (const [name, value] of Object.entries(data.joints as Record<string, unknown>)) {
      addJoint(name, value);
    }
  }

  // Old flat saved rig fields: structure pivot, muzzle, vehicle joints and wheels.
  addJoint('gunPivot', data.pivot);
  addJoint('muzzle', data.muzzle);
  addJoint('turret', data.turretAt);
  addJoint('gun', data.gunAt);
  addJoint('mgMount', data.mgMountAt);
  if (Array.isArray(data.wheels)) {
    const wheels = data.wheels
      .map(rigVec3)
      .filter((vec): vec is RigVec3 => Boolean(vec))
      .slice(0, 8);
    wheels.forEach((wheel, index) => addJoint(`wheel${index + 1}`, wheel));
  }

  return count > 0 ? { joints } : undefined;
}

/** Read rig overrides from an editor envelope (`rigs` object) or from a flat
 *  object keyed by model key. Array entries are part lists and are skipped. */
export function normalizeRigMap(raw: unknown): Record<string, ModelRigOverride> {
  const out: Record<string, ModelRigOverride> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const data = raw as Record<string, unknown>;
  const add = (key: unknown, value: unknown): void => {
    if (typeof key !== 'string' || key.length === 0) return;
    const rig = normalizeRigEntry(value);
    if (rig) out[key] = rig;
  };
  if (data.rigs && typeof data.rigs === 'object' && !Array.isArray(data.rigs)) {
    for (const [key, value] of Object.entries(data.rigs as Record<string, unknown>)) add(key, value);
  }
  for (const [key, value] of Object.entries(data)) {
    if (key === 'rigs' || Array.isArray(value) || !value || typeof value !== 'object') continue;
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

function readRigStore(): Record<string, ModelRigOverride> {
  if (rigMemory) return rigMemory;
  rigMemory = {};
  localRigKeys = new Set();
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(MODEL_RIG_STORAGE_KEY) : null;
    if (raw) {
      const parsed = normalizeRigMap(JSON.parse(raw));
      for (const [key, value] of Object.entries(parsed)) {
        rigMemory[key] = value;
        localRigKeys.add(key);
      }
    }
  } catch {
    // Private browsing or corrupt data: keep the source rigs.
  }
  for (const [key, value] of Object.entries(sharedRigs)) {
    if (!(key in rigMemory)) rigMemory[key] = value;
  }
  return rigMemory;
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

function writeRigStoreNow(): void {
  try {
    if (typeof localStorage !== 'undefined') {
      const local: Record<string, ModelRigOverride> = {};
      for (const key of localRigKeys) {
        if (rigMemory && key in rigMemory) local[key] = rigMemory[key];
      }
      localStorage.setItem(MODEL_RIG_STORAGE_KEY, JSON.stringify(local));
    }
  } catch {
    // Private browsing or full storage: the in-memory rig override stays active.
  }
}

let writeTimer: ReturnType<typeof setTimeout> | null = null;
let rigWriteTimer: ReturnType<typeof setTimeout> | null = null;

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

function writeRigStore(): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') {
    writeRigStoreNow();
    return;
  }
  if (rigWriteTimer !== null) return;
  rigWriteTimer = setTimeout(() => {
    rigWriteTimer = null;
    writeRigStoreNow();
  }, 120);
}

function flushModelOverrides(): void {
  if (writeTimer !== null) {
    clearTimeout(writeTimer);
    writeTimer = null;
    writeStoreNow();
  }
  if (rigWriteTimer !== null) {
    clearTimeout(rigWriteTimer);
    rigWriteTimer = null;
    writeRigStoreNow();
  }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', flushModelOverrides);
  window.addEventListener('beforeunload', flushModelOverrides);
}

const voxelViews = new WeakMap<object, unknown[]>();

/** Box voxels for one stored part list, built once per stored list. */
function voxelView(parts: unknown[]): unknown[] {
  const cached = voxelViews.get(parts);
  if (cached) return cached;
  const view = normalizeVoxelParts(parts as Record<string, any>[]) as unknown[];
  voxelViews.set(parts, view);
  return view;
}

/** Saved design parts for one model group, shapes kept for the editor.
 *  The returned list is a shared read-only view: callers must not mutate it. */
export function getEditableParts<T>(key: string, fallback: T[]): T[] {
  const saved = readStore()[key];
  return Array.isArray(saved) ? (saved as unknown as T[]) : fallback;
}

/** Box voxels for one model group, or the source table when none are saved.
 *  A saved cylinder or torus keeps its shape in the store, so the editor can
 *  edit it; the game always draws the box voxels built here. The returned list
 *  is a shared read-only view: callers must not mutate it. */
export function getModelParts<T>(key: string, fallback: T[]): T[] {
  const saved = readStore()[key];
  return Array.isArray(saved) ? (voxelView(saved) as T[]) : fallback;
}

/** Save one model group's parts. The game uses them from the next build on. */
export function setModelParts(key: string, parts: unknown[]): void {
  const design = (Array.isArray(parts) ? parts : [])
    .filter(part => !!part && typeof part === 'object' && !Array.isArray(part));
  readStore()[key] = JSON.parse(JSON.stringify(design));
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

/** Saved rig for one model, merged over the source values by joint name.
 *  Callers must not mutate the returned arrays. */
export function getModelRig<T extends object>(key: string, fallback: T): T {
  const saved = readRigStore()[key];
  if (!saved) return fallback;
  const base = fallback as { joints?: Record<string, RigVec3> };
  if (base.joints && saved.joints) {
    return { ...fallback, ...saved, joints: { ...base.joints, ...saved.joints } };
  }
  return { ...fallback, ...saved };
}

/** Save one model rig. The game uses it from the next build on. */
export function setModelRig(key: string, rig: unknown): void {
  const normalized = normalizeRigEntry(rig);
  if (!normalized) {
    clearModelRig(key);
    return;
  }
  readRigStore()[key] = normalized;
  localRigKeys.add(key);
  writeRigStore();
}

/** Remove the saved rig for one model. A shared rig (if any) returns. */
export function clearModelRig(key: string): void {
  const store = readRigStore();
  localRigKeys.delete(key);
  if (key in sharedRigs) store[key] = sharedRigs[key];
  else delete store[key];
  writeRigStore();
}

/** Remove every saved rig edit in this browser. Shared rigs stay. */
export function clearAllModelRigs(): void {
  const store = readRigStore();
  for (const key of localRigKeys) {
    if (key in sharedRigs) store[key] = sharedRigs[key];
    else delete store[key];
  }
  localRigKeys.clear();
  writeRigStore();
}

/** Replace the local rig edits with a snapshot (undo / redo). */
export function restoreModelRigs(snapshot: Record<string, unknown>): void {
  const store = readRigStore();
  for (const key of Object.keys(store)) delete store[key];
  for (const [key, value] of Object.entries(sharedRigs)) store[key] = value;
  localRigKeys.clear();
  for (const [key, value] of Object.entries(snapshot)) {
    const rig = normalizeRigEntry(value);
    if (!rig) continue;
    if (key in sharedRigs && JSON.stringify(sharedRigs[key]) === JSON.stringify(rig)) continue;
    store[key] = rig;
    localRigKeys.add(key);
  }
  writeRigStore();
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
    const parsed = JSON.parse(await response.text());
    shared = normalizeOverrideMap(parsed);
    sharedRigs = normalizeRigMap(parsed);
    if (memory) {
      for (const [key, value] of Object.entries(shared)) {
        if (!localKeys.has(key)) memory[key] = value;
      }
    }
    if (rigMemory) {
      for (const [key, value] of Object.entries(sharedRigs)) {
        if (!localRigKeys.has(key)) rigMemory[key] = value;
      }
    }
    return Object.keys(shared).length + Object.keys(sharedRigs).length;
  } catch {
    return 0;
  }
}

/** Copy of every saved model edit, for downloads and diagnostics. */
export function getAllModelParts(): Record<string, unknown[]> {
  const all: Record<string, unknown[]> = {};
  for (const [key, parts] of Object.entries(readStore())) all[key] = voxelView(parts);
  return all;
}

/** Copy of every saved edit with its design shapes, for the editor. */
export function getAllEditableParts(): Record<string, unknown[]> {
  return JSON.parse(JSON.stringify(readStore()));
}

/** Override keys that currently have saved edits. Cheaper than cloning the
 *  whole store when a caller only needs counts or edited markers. */
export function getModelOverrideKeys(): string[] {
  return Object.keys(readStore());
}

/** Copy of every saved rig edit, for downloads and undo snapshots. */
export function getAllModelRigs(): Record<string, ModelRigOverride> {
  return JSON.parse(JSON.stringify(readRigStore()));
}

/** Rig keys that currently have saved edits. */
export function getModelRigKeys(): string[] {
  return Object.keys(readRigStore());
}

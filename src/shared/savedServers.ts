/** Saved lobby servers: newest first, capped, with repeated-failure hiding. */
export const MAX_SAVED_SERVERS = 5;
/** Consecutive offline probes before a saved row is hidden from the lobby. */
export const SAVED_SERVER_HIDE_AFTER = 3;

export type SavedServerFailures = Record<string, number>;
export type SavedServerProbeState = 'checking' | 'online' | 'offline' | 'blocked';

/** Normalise, drop blanks and duplicates from the stored saved-server array. */
export function normalizeSavedServerList(
  raw: unknown,
  normalizeOrigin: (value: string) => string,
): string[] {
  if (!Array.isArray(raw)) return [];
  const origins = raw
    .filter((entry): entry is string => typeof entry === 'string')
    .map(normalizeOrigin)
    .filter(Boolean);
  return origins.filter((origin, index) => origins.indexOf(origin) === index);
}

/** Put one origin at the front, remove its old copy, and keep the list capped. */
export function addSavedServer(
  list: readonly string[],
  origin: string,
  max: number = MAX_SAVED_SERVERS,
): string[] {
  if (!origin) return [...list];
  return [origin, ...list.filter((entry) => entry !== origin)].slice(0, max);
}

/** Remove one or more origins from the saved list. */
export function removeSavedServers(list: readonly string[], origins: readonly string[]): string[] {
  const drop = new Set(origins);
  return list.filter((entry) => !drop.has(entry));
}

/** Read the persisted failure counts, ignoring malformed values. */
export function parseSavedServerFailures(raw: unknown): SavedServerFailures {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const failures: SavedServerFailures = {};
  for (const [origin, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
      failures[origin] = Math.floor(value);
    }
  }
  return failures;
}

/** One probe result: online clears the streak; offline adds one; blocked/checking leave it. */
export function recordSavedServerProbe(
  failures: SavedServerFailures,
  origin: string,
  state: SavedServerProbeState,
): SavedServerFailures {
  const next = { ...failures };
  if (state === 'online') delete next[origin];
  else if (state === 'offline') next[origin] = (next[origin] ?? 0) + 1;
  return next;
}

/** A saved server is hidden only after repeated offline probes. */
export function isSavedServerHidden(failures: SavedServerFailures, origin: string): boolean {
  return (failures[origin] ?? 0) >= SAVED_SERVER_HIDE_AFTER;
}

/** Drop failure counts for origins that are no longer saved. */
export function pruneSavedServerFailures(
  failures: SavedServerFailures,
  savedOrigins: readonly string[],
): SavedServerFailures {
  const keep = new Set(savedOrigins);
  const next: SavedServerFailures = {};
  for (const [origin, count] of Object.entries(failures)) {
    if (keep.has(origin)) next[origin] = count;
  }
  return next;
}

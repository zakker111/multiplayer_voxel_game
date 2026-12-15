#!/usr/bin/env node
/**
 * Wait until a freshly started server reports its bots as active.
 *
 * `/api/status` reports `activeBots` only for bots that are alive and have
 * completed at least one AI update. The wait therefore blocks until the game
 * loop is actually running the roster, not just until the HTTP listener or the
 * bot bodies exist.
 */
import { setTimeout as sleep } from 'node:timers/promises';

/** True when every bot in the roster is alive and has run its AI. */
export function rosterReady(status) {
  if (!status || typeof status !== 'object' || !status.roster) return false;
  const expected = Number(status.roster.bots ?? 0);
  if (!Number.isFinite(expected) || expected < 0) return false;
  return Number(status.activeBots ?? 0) >= expected;
}

/**
 * Poll `getStatus` until every bot in the roster is active (or the roster has
 * zero bots), the server process dies, or the attempts run out.
 *
 * Returns the ready status, or null when the process died or never became
 * ready. `sleep` and `isAlive` are injectable so the wait can be tested
 * without real timers or a server process.
 */
export async function waitForActiveBots({
  getStatus,
  pid = 0,
  isAlive = () => true,
  attempts = 80,
  pollMs = 500,
  sleep: wait = sleep,
} = {}) {
  const total = Math.max(1, Math.floor(Number(attempts) || 1));
  for (let i = 0; i < total; i += 1) {
    const state = await getStatus();
    if (rosterReady(state)) return state;
    if (pid && !isAlive(pid)) return null;
    if (i < total - 1) await wait(pollMs);
  }
  return null;
}

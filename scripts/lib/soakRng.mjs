// Deterministic random numbers and clock for the bot soak.
//
// The bots decide with Math.random() and time their errands with Date.now().
// Both are replaced here, so a soak runs the same match every time the seed is
// the same, and two code versions can be compared on one identical match.

/** The seed a soak uses when the caller gives none. */
export const DEFAULT_SOAK_SEED = 0x5eed;

/** The fixed wall-clock epoch every soak starts from. */
export const SOAK_CLOCK_EPOCH_MS = Date.UTC(2026, 0, 1);

/** Milliseconds per soak tick: the server loop runs at 20 Hz. */
export const SOAK_TICK_MS = 50;

/**
 * A small seeded generator (mulberry32). Same seed, same sequence, in every
 * process and on every machine.
 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function random() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Seed the soak: Math.random becomes the seeded generator, and Date.now becomes
 * a virtual clock that moves only when the caller steps it. A wall clock would
 * make two runs of the same code differ, because bot timers read it.
 *
 * Returns the seeded `random` generator, a `step()` to move the clock one
 * tick, and a `restore()` for tests that need the real clock and random back.
 */
export function seedSoak(seed) {
  const realDateNow = Date.now;
  const realRandom = Math.random;
  const random = mulberry32(seed);
  let clockMs = SOAK_CLOCK_EPOCH_MS;
  Math.random = random;
  Date.now = () => clockMs;
  return {
    random,
    step() {
      clockMs += SOAK_TICK_MS;
    },
    restore() {
      Date.now = realDateNow;
      Math.random = realRandom;
    },
  };
}

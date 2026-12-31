// The soak's seeded random numbers and virtual clock.
//
// A soak must run the same match twice for the same seed, so a version change
// can be judged on one identical match. These tests pin the generator, the
// clock, and the way the measure script wires the seed, the ids and the clock
// into the match before it builds it.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { mulberry32, seedSoak, DEFAULT_SOAK_SEED, SOAK_CLOCK_EPOCH_MS, SOAK_TICK_MS } =
  await import(path.join(root, 'scripts/lib/soakRng.mjs'));

test('one seed gives one sequence of random numbers, and a different seed gives another', () => {
  const a = mulberry32(1234);
  const b = mulberry32(1234);
  const c = mulberry32(4321);
  const first = Array.from({ length: 5 }, () => a());
  const second = Array.from({ length: 5 }, () => b());
  const other = Array.from({ length: 5 }, () => c());
  assert.deepEqual(first, second, 'the same seed must replay the same rolls');
  assert.notDeepEqual(first, other, 'a different seed must give a different match');
  for (const value of first) assert.ok(value >= 0 && value < 1, 'a roll stays in [0, 1)');
  assert.equal(DEFAULT_SOAK_SEED, 0x5eed, 'the default seed must not change');
});

test('seeding replaces the clock and the random source, and restore puts them back', () => {
  const realRandom = Math.random;
  const realNow = Date.now;
  const soak = seedSoak(7);
  try {
    assert.notEqual(Math.random, realRandom, 'the soak must not roll on an unseeded generator');
    assert.equal(Date.now(), SOAK_CLOCK_EPOCH_MS, 'the virtual clock starts at the fixed epoch');
    soak.step();
    assert.equal(Date.now(), SOAK_CLOCK_EPOCH_MS + SOAK_TICK_MS, 'one tick moves the clock one step');
  } finally {
    soak.restore();
  }
  assert.equal(Math.random, realRandom);
  assert.equal(Date.now, realNow);
});

test('the measure script seeds the match, the ids and the clock before it builds the match', () => {
  const script = fs.readFileSync(path.join(root, 'scripts/measure-bots.mjs'), 'utf8');
  assert.match(script, /from '\.\/lib\/soakRng\.mjs'/, 'the script must use the seeded module');
  const seedAt = script.indexOf('seedSoak(seed)');
  const gameAt = script.indexOf('new ServerGame()');
  assert.ok(seedAt > 0, 'the script must seed the run');
  assert.ok(gameAt > seedAt, 'the seed must be set before the match is built');
  assert.match(script, /soak\.step\(\);/, 'the virtual clock must move once per tick');
  assert.match(script, /crypto\.randomBytes = /, 'player ids must come from the seed, not the crypto pool');
  assert.match(script, /\n  seed,\n/, 'the report must print the seed it used');
  assert.match(script, /wallSeconds: Number\(elapsed\)/, 'real compute time is reported apart from the match');
});

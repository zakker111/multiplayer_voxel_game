// Squad grouping: all assault members of a squad approach the flag from one
// wing, and the lane closes on the stand instead of orbiting.
import { test } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const tactics = require('../dist/tests/botTactics.cjs');
const { squadFlankSide } = tactics;

test('squads alternate wings and an unknown squad falls back to the first', () => {
  assert.equal(squadFlankSide(0), 1);
  assert.equal(squadFlankSide(1), -1);
  assert.equal(squadFlankSide(2), 1);
  assert.equal(squadFlankSide(3), -1);
  assert.equal(squadFlankSide(-1), squadFlankSide(0));
});

test('both hosts send each squad down one wing', () => {
  const server = readFileSync(new URL('../src/server/serverBot.ts', import.meta.url), 'utf8');
  const client = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
  assert.match(server, /const squadSide = this\.squadId/, 'squad assaults share one wing');
  assert.match(server, /squadFlankSide\(this\.squadId\)/, 'the server reads the squad wing');
  assert.match(server, /if \(!mateNear && !threatNear/, 'the staging pause still needs a lone runner');
  assert.match(client, /squadFlankSide\(Math\.floor\(i \/ 3\)\)/, 'offline attackers share a squad wing');
});

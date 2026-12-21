// The Tab scoreboard against a server that predates `playerHidden`: that server
// culls out-of-range bodies with `playerLeft`, the same message it uses for a
// real leave. These are the cases that decide whether the client keeps the row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { isLegacyInterestCull, INTEREST_RADIUS } = require('../dist/tests/sharedTypes.cjs');

test('an old server\'s playerLeft is a cull at the interest edge, not a leave', () => {
  // Last streamed at the edge, so the next tick took it out of range: a cull.
  assert.equal(isLegacyInterestCull(INTEREST_RADIUS - 1, INTEREST_RADIUS - 1), true);
  // Streamed nearby, then left behind by a respawn or a round teleport: the
  // viewer moved out of range, so the message is still a cull.
  assert.equal(isLegacyInterestCull(60, INTEREST_RADIUS + 10), true);
  // Streamed nearby and the viewer is still nearby: a real leave.
  assert.equal(isLegacyInterestCull(60, 60), false);
  // Never streamed, so there was no mesh for the server to cull: a real leave
  // even while the viewer is far away.
  assert.equal(isLegacyInterestCull(null, INTEREST_RADIUS + 10), false);
});

// The instanced bake prunes a body whose group has no parent. A cull that
// removed the mesh therefore lost that body's parts for good: the server
// streamed it back, the client re-showed the group, and nothing drew it — an
// invisible bot that stayed invisible for the rest of the match.
test('an interest cull hides the body without losing its instanced parts', () => {
  const src = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
  const start = src.indexOf('private hideRemotePlayer');
  const end = src.indexOf('private updateRemoteBodyVisibility');
  assert.ok(start > 0 && end > start, 'the cull and the visibility pass are both in game.ts');
  const hide = src.slice(start, end);
  assert.match(hide, /remote\.mesh\.visible = false/, 'the cull hides the body');
  assert.doesNotMatch(hide, /scene\.remove/, 'the cull keeps the mesh parented, or the bake drops its parts');
});

// The server streams bodies to INTEREST_RADIUS, and name tags have no distance
// cap. A bot bake cap below the interest radius left a distant bot as a
// floating name tag and shadow with no body.
test('the bot part bake reaches the interest radius', () => {
  const src = readFileSync(new URL('../src/game/game.ts', import.meta.url), 'utf8');
  assert.match(src, /const BOT_PART_RENDER_DISTANCE = INTEREST_RADIUS;/,
    'bot body parts must bake to the interest radius, not stop short of it');
  assert.match(src, /this\.registerBotPartSource\(rig\.group, BOT_PART_RENDER_DISTANCE\)/,
    'a living bot must register its parts with that cap');
});

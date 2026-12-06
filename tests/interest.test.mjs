// The Tab scoreboard against a server that predates `playerHidden`: that server
// culls out-of-range bodies with `playerLeft`, the same message it uses for a
// real leave. These are the cases that decide whether the client keeps the row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { isLegacyInterestCull, INTEREST_RADIUS } = require('../dist/tests/sharedTypes.cjs');

test('an old server\'s playerLeft is a cull at the interest edge, not a leave', () => {
  assert.equal(INTEREST_RADIUS, 190);
  // Last streamed at the edge, so the next tick took it out of range: a cull.
  assert.equal(isLegacyInterestCull(INTEREST_RADIUS - 1, INTEREST_RADIUS - 1, true), true);
  // Streamed nearby, then left behind by a respawn or a round teleport: the
  // viewer moved out of range, so the message is still a cull.
  assert.equal(isLegacyInterestCull(60, 320, true), true);
  // Streamed nearby and the viewer is still nearby: a real leave.
  assert.equal(isLegacyInterestCull(60, 60, true), false);
  // Only ever shipped in init, never in the interest stream: a real leave,
  // however far away the body is.
  assert.equal(isLegacyInterestCull(320, 320, false), false);
});

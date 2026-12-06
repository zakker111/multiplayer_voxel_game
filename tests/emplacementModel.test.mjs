// The cannon's visible barrel and the muzzle marker both feed the shell origin.
// They must stay on the same 1.5 m gun line so the round does not appear to
// leave above the gun.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { cannonModelHeights } = require('../dist/tests/cannonModel.cjs');
const { EMPLACEMENT_GUN_HEIGHT } = require('../dist/tests/sharedTypes.cjs');

test('the cannon barrel and muzzle marker share the gun line', () => {
  const { markerY, barrelCenterY } = cannonModelHeights();
  assert.equal(EMPLACEMENT_GUN_HEIGHT, 1.5, 'the cannon gun line is one block and a half');
  assert.equal(markerY, 1.5, 'the muzzle marker is on the gun line');
  assert.equal(barrelCenterY, 1.5, 'the visible barrel centre is on the gun line');
});

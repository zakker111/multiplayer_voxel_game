// Freeze probe unit tests. The probe decides what the 10-minute bot soak calls
// a freeze, so its rule is pinned here: a body that cannot travel counts once,
// and a body that travels slowly, sits in a gun, or holds a post does not.
import test from 'node:test';
import assert from 'node:assert';
import { createStuckProbe } from '../scripts/lib/botStuckProbe.mjs';

const probe = () => createStuckProbe({ freezeSeconds: 30, freezePathMetres: 2 });

/** Feed one sample per second at a fixed spot and return the freeze count. */
function still(probe, seconds, state = 'ADVANCE') {
  for (let i = 0; i < seconds; i++) {
    probe.sample('b1', { state, position: { x: 4, z: -3 }, name: 'Tester' });
  }
  return probe.freezes;
}

test('a bot that stands still in a mobile state freezes once', () => {
  const p = probe();
  // The first sample only sets the anchor, so 30 steps need 31 samples.
  assert.equal(still(p, 30), 0, 'must not call a freeze before the window fills');
  assert.equal(still(p, 1), 1, 'a full still window is a freeze');
  assert.equal(still(p, 60), 1, 'one episode counts once, not once per second');
});

test('a freeze clears after the bot walks, and a new stall counts again', () => {
  const p = probe();
  still(p, 31);
  for (let i = 1; i <= 10; i++) {
    p.sample('b1', { state: 'ADVANCE', position: { x: 4 + i, z: -3 } });
  }
  assert.equal(p.freezes, 1);
  still(p, 31);
  assert.equal(p.freezes, 2, 'a second stall after real travel is a second freeze');
});

test('slow ground and a short ring walk are travel, not freezes', () => {
  const slope = probe();
  for (let i = 0; i < 60; i++) {
    slope.sample('b1', { state: 'ADVANCE', position: { x: 4 + i * 0.3, z: -3 } });
  }
  assert.equal(slope.freezes, 0, '0.3 m/s up a slope is slow, not frozen');

  const ring = probe();
  for (let i = 0; i < 60; i++) {
    const angle = (i / 60) * Math.PI * 2;
    ring.sample('b1', { state: 'ADVANCE', position: { x: 4 + Math.cos(angle) * 1.5, z: -3 + Math.sin(angle) * 1.5 } });
  }
  assert.equal(ring.freezes, 0, 'circling a 1.5 m site ring is travel');
});

test('posts, digging, duels, seats and dead bodies never freeze', () => {
  for (const state of ['CAMP', 'DEFEND', 'TRENCH', 'BUILD', 'MAN_GUN', 'ENGAGE']) {
    const p = probe();
    still(p, 60, state);
    assert.equal(p.freezes, 0, `${state} is stationary by design`);
  }
  const seated = probe();
  for (let i = 0; i < 60; i++) {
    seated.sample('b1', { state: 'ADVANCE', position: { x: 4, z: -3 }, seated: true });
  }
  assert.equal(seated.freezes, 0, 'a gun or vehicle crew is moved by its seat, not its legs');

  const dead = probe();
  for (let i = 0; i < 60; i++) {
    dead.sample('b1', { state: 'ADVANCE', position: { x: 4, z: -3 }, dead: true });
  }
  assert.equal(dead.freezes, 0, 'a dead body is not a frozen bot');
});

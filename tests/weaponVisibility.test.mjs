// The first-person weapon is the player's own hands: it must not be drawn
// while a jeep seat or a manned gun owns them. The frame loop used to restore
// it every tick, so a driver's camera showed the rifle floating over the wheel
// a frame after boarding, and a passenger carried it too.
//
// Driven through the real Game method, with only the fields it reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { Game } = require('../dist/tests/gameRound.cjs');

function harness() {
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    isSpectating: false,
    mountedEmplacementId: null,
    drivingJeepId: null,
    ridingJeepId: null,
    weaponContainer: { visible: true },
  });
  return game;
}

test('a jeep seat hides the first-person weapon, and leaving shows it again', () => {
  const game = harness();
  game.updateWeaponVisibility();
  assert.equal(game.weaponContainer.visible, true, 'on foot the weapon is drawn');

  game.drivingJeepId = 'jeep1';
  game.updateWeaponVisibility();
  assert.equal(game.weaponContainer.visible, false, 'the driver has both hands on the wheel');

  game.drivingJeepId = null;
  game.ridingJeepId = 'jeep1';
  game.updateWeaponVisibility();
  assert.equal(game.weaponContainer.visible, false, 'a passenger seat hides it too');

  game.ridingJeepId = null;
  game.updateWeaponVisibility();
  assert.equal(game.weaponContainer.visible, true, 'stepping out brings the weapon back');
});

test('spectating and manning a gun still hide the weapon', () => {
  const game = harness();
  game.isSpectating = true;
  game.updateWeaponVisibility();
  assert.equal(game.weaponContainer.visible, false, 'a spectator has no hands in the scene');

  game.isSpectating = false;
  game.mountedEmplacementId = 'nest1';
  game.updateWeaponVisibility();
  assert.equal(game.weaponContainer.visible, false, 'the emplaced gun replaces the hand weapon');
});

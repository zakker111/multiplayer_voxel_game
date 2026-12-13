// Online, the server hides a body through a state message that can land before
// the `playerDied` event. The corpse used to be cloned from that hidden body,
// so it was born invisible: a bot fell and simply vanished. The corpse must be
// drawn even when the body it was copied from is hidden.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import * as THREE from 'three';

const require = createRequire(import.meta.url);
const { RagdollSystem } = require('../dist/tests/ragdoll.cjs');

/** A body root the way createBotRig builds it: a flagged group with parts. */
function bodyRoot() {
  const group = new THREE.Group();
  group.userData.botMeshRoot = true;
  for (const [kind, x, y] of [['body-blue', 0, 1], ['body-blue', 0.4, 1.1], ['body-blue', -0.1, 0.3]]) {
    const part = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.3, 0.3), new THREE.MeshBasicMaterial());
    part.position.set(x, y, 0);
    part.userData.botPartKind = kind;
    part.layers.set(1);
    group.add(part);
  }
  return group;
}

test('a corpse is drawn even when the body it copies is already hidden', () => {
  const scene = new THREE.Scene();
  const ragdolls = new RagdollSystem(scene);
  const source = bodyRoot();
  source.position.set(5, 6, 5);
  scene.add(source);
  // The online state message hides the body first.
  source.visible = false;

  ragdolls.spawn(source, source.position, 0);

  const corpse = scene.children.find((child) => child !== source);
  assert.ok(corpse, 'the corpse must be in the scene');
  assert.equal(corpse.visible, true, 'a corpse must be drawn, not born hidden');
  let parts = 0;
  corpse.traverse((object) => { if (object.userData.botPartKind) parts += 1; });
  assert.equal(parts, 3, 'the corpse keeps the body parts it was built from');
});

test('a corpse falls under gravity and lands on the ground', () => {
  const scene = new THREE.Scene();
  const ragdolls = new RagdollSystem(scene);
  const source = bodyRoot();
  source.position.set(0, 8, 0);
  scene.add(source);
  ragdolls.spawn(source, source.position, 0);
  const corpse = scene.children.find((child) => child !== source);
  const startY = corpse.position.y;
  const ground = () => 1;

  // The throw starts upward, so the body rises first and comes back down.
  for (let i = 0; i < 20; i += 1) ragdolls.update(0.05, ground);
  assert.ok(
    corpse.position.y < startY,
    `a thrown corpse must come down (started ${startY}, now ${corpse.position.y})`,
  );
  for (let i = 0; i < 200; i += 1) ragdolls.update(0.05, ground);
  assert.ok(corpse.position.y >= 0.9 && corpse.position.y <= 1.6, `the corpse must settle on the ground, y=${corpse.position.y}`);
});

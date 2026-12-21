// A label cell is a shared resource: the atlas holds 48 of them, and one is
// only given back when its owner is gone for good. Remote bodies used to keep
// theirs for ever, because the atlas can only free a label whose anchor left
// the scene graph — and an interest-culled body leaves the scene and comes
// back. Enough leaves, or a restart that rebuilds a full roster, then threw
// "name tag atlas is full".
//
// Everything here runs the real Game methods and the real NameTagBatch; only
// the canvas they paint into is a stub, because there is no 2D context in Node.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

/** A no-op 2D context: the atlas owns its cells, not the pixels. */
function stubCanvas() {
  const context = {
    canvas: null,
    save() {}, restore() {}, beginPath() {}, closePath() {}, rect() {}, clip() {},
    clearRect() {}, translate() {}, scale() {}, setTransform() {}, rotate() {},
    moveTo() {}, lineTo() {}, arc() {}, fill() {}, stroke() {}, fillRect() {}, strokeRect() {},
    drawImage() {}, fillText() {}, strokeText() {},
    measureText: (text) => ({ width: String(text).length * 8 }),
    fillStyle: '', strokeStyle: '', font: '', textAlign: 'left', textBaseline: 'alphabetic',
    globalAlpha: 1, lineWidth: 1, shadowColor: '', shadowBlur: 0,
  };
  const canvas = { width: 0, height: 0, getContext: () => context };
  context.canvas = canvas;
  return canvas;
}

globalThis.document = { createElement: (tag) => (tag === 'canvas' ? stubCanvas() : {}) };

const { Game, NameTagBatch, THREE } = require('../dist/tests/nameTagAtlas.cjs');

/** A client with the real atlas, the real remote-body paths, and no world:
 *  the session reset skips terrain it does not have (as a socket test does). */
function client() {
  const scene = new THREE.Scene();
  const game = Object.create(Game.prototype);
  Object.assign(game, {
    scene,
    nameTags: new NameTagBatch(scene),
    remotePlayers: new Map(),
    onlineRoster: new Map(),
    showMessage() {},
    createBotMesh() { return { group: new THREE.Group() }; },
    applyJeeps() {},
    applyEmplacements() {},
  });
  return game;
}

const body = (name, team = 'blue') => ({
  name, team, isBot: true, isDead: false, hp: 100,
  position: { x: 0, y: 0, z: 0 }, rotation: { yaw: 0 },
});

/** Cells held by live labels. TypeScript's `private` is compile-time only. */
const cellsHeld = (game) => game.nameTags.handles.length;

test('repeated restarts never exhaust the 48-cell atlas', () => {
  const game = client();
  for (let session = 0; session < 20; session++) {
    for (let i = 0; i < 30; i++) game.addRemotePlayer(`s${session}_${i}`, body(`Soldier ${i}`));
    assert.equal(cellsHeld(game), 30, 'each body holds exactly one cell');
    game.resetSessionState();
    assert.equal(game.remotePlayers.size, 0, 'the new session has no old bodies');
    assert.equal(cellsHeld(game), 0, 'and every old cell went back to the atlas');
  }
});

test('repeated joins and leaves never exhaust the 48-cell atlas', () => {
  const game = client();
  for (let round = 0; round < 20; round++) {
    for (let i = 0; i < 30; i++) game.addRemotePlayer(`b${round}_${i}`, body(`Soldier ${i}`));
    assert.equal(cellsHeld(game), 30);
    for (let i = 0; i < 30; i++) game.removeRemotePlayer(`b${round}_${i}`);
    assert.equal(cellsHeld(game), 0, 'a body gone for good gives its cell back');
  }
});

test('an interest-culled body comes back to its own label', () => {
  const game = client();
  game.addRemotePlayer('alpha', body('Alpha'));
  const tag = game.remotePlayers.get('alpha').nameTag;
  const cell = tag.cell;
  assert.equal(cellsHeld(game), 1);

  game.hideRemotePlayer('alpha');
  game.nameTags.update(new THREE.PerspectiveCamera());
  assert.equal(tag.cell, cell, 'culling a body must not free its label');

  game.addRemotePlayer('alpha', body('Alpha'));
  assert.equal(game.remotePlayers.get('alpha').nameTag, tag, 'it streams back onto the same label');
  assert.equal(cellsHeld(game), 1, 'no second cell is taken');

  game.removeRemotePlayer('alpha');
  assert.equal(cellsHeld(game), 0, 'a real leave frees it exactly once');
});

test('a live label can be repainted in place', () => {
  const game = client();
  game.addRemotePlayer('alpha', body('Alpha'));
  const tag = game.remotePlayers.get('alpha').nameTag;
  const cell = tag.cell;

  game.nameTags.paint(tag, (ctx) => {
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 32px Arial';
    ctx.textAlign = 'center';
    ctx.fillText('Renamed', 128, 40);
  });

  assert.equal(game.remotePlayers.get('alpha').nameTag, tag, 'the same handle is reused');
  assert.equal(tag.cell, cell, 'the rename keeps its cell');
  assert.equal(cellsHeld(game), 1, 'and takes no extra cell');
  assert.equal(game.nameTags.dirty, true, 'the atlas repaints on the next frame');
});

// Name tags have no distance cap, so hiding them on adaptive quality hid the
// labels that let a player pick out a body at the shortest view distance.
test('a short view distance keeps name tags visible', () => {
  const game = client();
  game.addRemotePlayer('alpha', body('Alpha'));
  game.worldDetailIndex = 6; // WORLD_DISTANCES.at(-1) = 65 m, below DECOR_HIDE_DISTANCE
  game.applyWorldDistance();
  assert.equal(game.nameTags.mesh.visible, true, 'labels must stay on at the shortest view');
});

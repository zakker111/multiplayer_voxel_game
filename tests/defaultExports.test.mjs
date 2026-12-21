// Default exported models snapshot.
//
// Master's editor exports are the source of truth for the default body,
// spade, pickaxe and MG Nest. These tests lock every box's size and position
// in order, so a later edit that moves, resizes or adds/removes a box fails
// here until the change is deliberate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { BODY_MODEL, FIRST_PERSON_MODELS, STRUCTURE_MODELS } = require('../dist/tests/bodyParts.cjs');

/** Every part must be a box with its exact exported [size, at] pair. */
const sizeAndAt = (parts) => parts.map((part) => ({
  shape: part.shape,
  size: part.size,
  at: part.at,
}));

const boxAt = (part) => ({ shape: 'box', size: part.size, at: part.at });

const BODY_EXPORTED = [
  {"size": [0.3,0.266667,0.2],"at": [-0.15,0.833333,-0.1]},
  {"size": [0.3,0.266667,0.2],"at": [-0.15,0.833333,0.1]},
  {"size": [0.3,0.266667,0.2],"at": [-0.15,1.1,-0.1]},
  {"size": [0.3,0.266667,0.2],"at": [-0.15,1.1,0.1]},
  {"size": [0.3,0.266667,0.2],"at": [-0.15,1.366667,-0.1]},
  {"size": [0.3,0.266667,0.2],"at": [-0.15,1.366667,0.1]},
  {"size": [0.3,0.266667,0.2],"at": [0.15,0.833333,-0.1]},
  {"size": [0.3,0.266667,0.2],"at": [0.15,0.833333,0.1]},
  {"size": [0.3,0.266667,0.2],"at": [0.15,1.1,-0.1]},
  {"size": [0.3,0.266667,0.2],"at": [0.15,1.1,0.1]},
  {"size": [0.3,0.266667,0.2],"at": [0.15,1.366667,-0.1]},
  {"size": [0.3,0.266667,0.2],"at": [0.15,1.366667,0.1]},
  {"size": [0.2,0.2,0.2],"at": [-0.1,1.7,-0.1]},
  {"size": [0.2,0.2,0.2],"at": [-0.1,1.7,0.1]},
  {"size": [0.2,0.2,0.2],"at": [-0.1,1.9,-0.1]},
  {"size": [0.2,0.2,0.2],"at": [-0.1,1.9,0.1]},
  {"size": [0.2,0.2,0.2],"at": [0.1,1.7,-0.1]},
  {"size": [0.2,0.2,0.2],"at": [0.1,1.7,0.1]},
  {"size": [0.2,0.2,0.2],"at": [0.1,1.9,-0.1]},
  {"size": [0.2,0.2,0.2],"at": [0.1,1.9,0.1]},
  {"size": [0.08,0.05,0.03],"at": [-0.09,1.83,-0.205]},
  {"size": [0.08,0.05,0.03],"at": [0.09,1.83,-0.205]},
  {"size": [0.23,0.2,0.23],"at": [-0.115,2.05,-0.115]},
  {"size": [0.23,0.2,0.23],"at": [-0.115,2.05,0.115]},
  {"size": [0.23,0.2,0.23],"at": [0.115,2.05,-0.115]},
  {"size": [0.23,0.2,0.23],"at": [0.115,2.05,0.115]},
  {"size": [0.23,0.04,0.1],"at": [-0.115,1.98,-0.26]},
  {"size": [0.23,0.04,0.1],"at": [0.115,1.98,-0.26]},
  {"size": [0.18,0.3,0.2],"at": [-0.4,0.95,0]},
  {"size": [0.18,0.3,0.2],"at": [-0.4,1.25,0]},
  {"size": [0.18,0.3,0.2],"at": [0.4,0.95,0]},
  {"size": [0.18,0.3,0.2],"at": [0.4,1.25,0]},
  {"size": [0.2,0.3,0.25],"at": [-0.15,0.15,0]},
  {"size": [0.16,0.46,0.25],"at": [-0.15,0.45,0]},
  {"size": [0.2,0.3,0.25],"at": [0.15,0.15,0]},
  {"size": [0.16,0.46,0.25],"at": [0.15,0.45,0]},
  {"size": [0.3,0.266667,0.2],"at": [0,1.5,0]},
].map(boxAt);

const SPADE_EXPORTED = [
  {"size": [0.04,0.05,0.04],"at": [0,-0.225,-0.2]},
  {"size": [0.04,0.05,0.04],"at": [0,-0.175,-0.2]},
  {"size": [0.04,0.05,0.04],"at": [0,-0.125,-0.2]},
  {"size": [0.04,0.05,0.04],"at": [0,-0.075,-0.2]},
  {"size": [0.04,0.05,0.04],"at": [0,-0.025,-0.2]},
  {"size": [0.04,0.05,0.04],"at": [0,0.025,-0.2]},
  {"size": [0.04,0.05,0.04],"at": [0,0.075,-0.2]},
  {"size": [0.04,0.05,0.04],"at": [0,0.125,-0.2]},
  {"size": [0.04,0.05,0.04],"at": [0,0.175,-0.2]},
  {"size": [0.04,0.05,0.04],"at": [0,0.225,-0.2]},
  {"size": [0.05,0.02,0.05],"at": [-0.05,-0.25,-0.525]},
  {"size": [0.05,0.02,0.05],"at": [-0.05,-0.25,-0.475]},
  {"size": [0.05,0.02,0.05],"at": [-0.05,-0.25,-0.425]},
  {"size": [0.05,0.02,0.05],"at": [-0.05,-0.25,-0.375]},
  {"size": [0.05,0.02,0.05],"at": [0,-0.25,-0.525]},
  {"size": [0.05,0.02,0.05],"at": [0,-0.25,-0.475]},
  {"size": [0.05,0.02,0.05],"at": [0,-0.25,-0.425]},
  {"size": [0.05,0.02,0.05],"at": [0,-0.25,-0.375]},
  {"size": [0.05,0.02,0.05],"at": [0.05,-0.25,-0.525]},
  {"size": [0.05,0.02,0.05],"at": [0.05,-0.25,-0.475]},
  {"size": [0.05,0.02,0.05],"at": [0.05,-0.25,-0.425]},
  {"size": [0.05,0.02,0.05],"at": [0.05,-0.25,-0.375]},
  {"size": [0.06,0.01,0.21],"at": [0,-0.255,-0.295]},
].map(boxAt);

const PICKAXE_EXPORTED = [
  {"size": [0.04,0.05,0.04],"at": [0,-0.225,-0.2]},
  {"size": [0.04,0.05,0.04],"at": [0,-0.175,-0.2]},
  {"size": [0.04,0.05,0.04],"at": [0,-0.125,-0.2]},
  {"size": [0.04,0.05,0.04],"at": [0,-0.075,-0.2]},
  {"size": [0.04,0.05,0.04],"at": [0,-0.025,-0.2]},
  {"size": [0.04,0.05,0.04],"at": [0,0.025,-0.2]},
  {"size": [0.04,0.05,0.04],"at": [0,0.075,-0.2]},
  {"size": [0.04,0.05,0.04],"at": [0,0.125,-0.2]},
  {"size": [0.04,0.05,0.04],"at": [0,0.175,-0.2]},
  {"size": [0.06,0.11,0.06],"at": [0,0.225,-0.2]},
  {"size": [0.06,0.06,0.26],"at": [0,0.25,-0.35]},
].map(boxAt);

const MG_NEST_EXPORTED = [
  {"size": [0.45,0.55,0.12],"at": [-0.225,1.225,-1.27]},
  {"size": [0.45,0.55,0.12],"at": [0.225,1.225,-1.27]},
  {"size": [0.5,0.42,0.383333],"at": [0,1.23,-1.0333]},
  {"size": [0.5,0.42,0.383333],"at": [0,1.23,-0.7]},
  {"size": [0.5,0.42,0.383333],"at": [0,1.23,-0.3167]},
  {"size": [0.3,0.3,0.55],"at": [0,1.23,-1.47]},
  {"size": [0.16,0.16,1.31],"at": [0,1.23,-2.2167]},
  {"size": [0.42,0.34,0.4],"at": [0.42,1.07,-0.67]},
  {"size": [0.21,1.41,0.16],"at": [0.045,0.705,-0.8667]},
  {"size": [0.81,0.06,0.71],"at": [0.045,0.01,-0.8667]},
].map(boxAt);

test('default body matches the exported 37 boxes exactly', () => {
  assert.equal(BODY_EXPORTED.length, 37, 'fixture has all 37 exported body boxes');
  assert.equal(BODY_MODEL.length, 37, 'default body has 37 boxes');
  assert.deepEqual(sizeAndAt(BODY_MODEL), BODY_EXPORTED);
});

test('default spade matches the exported 23 boxes exactly', () => {
  const spade = FIRST_PERSON_MODELS.spade.parts;
  assert.equal(SPADE_EXPORTED.length, 23, 'fixture has all 23 exported spade boxes');
  assert.equal(spade.length, 23, 'default spade has 23 boxes');
  assert.deepEqual(sizeAndAt(spade), SPADE_EXPORTED);
});

test('default pickaxe matches the exported 11 boxes exactly', () => {
  const pickaxe = FIRST_PERSON_MODELS.pickaxe.parts;
  assert.equal(PICKAXE_EXPORTED.length, 11, 'fixture has all 11 exported pickaxe boxes');
  assert.equal(pickaxe.length, 11, 'default pickaxe has 11 boxes');
  assert.deepEqual(sizeAndAt(pickaxe), PICKAXE_EXPORTED);
});

test('default MG Nest matches the exported 10 boxes exactly', () => {
  const mgNest = STRUCTURE_MODELS.mgNest.parts;
  assert.equal(MG_NEST_EXPORTED.length, 10, 'fixture has all 10 exported MG Nest boxes');
  assert.equal(mgNest.length, 10, 'default MG Nest keeps its 10 exported boxes');
  assert.deepEqual(sizeAndAt(mgNest), MG_NEST_EXPORTED);
});

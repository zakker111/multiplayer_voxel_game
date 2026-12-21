// Default exported models snapshot.
//
// Master's editor exports are the source of truth for the default body,
// spade, pickaxe and MG Nest. These tests lock every box in order: its shape,
// size and position, plus the paint fields that decide how it looks. Body
// parts lock the colour slot, editor tint, animation group and joint pivot.
// Spade and pickaxe parts lock the material key and editor tint. MG Nest parts
// lock the role, aiming pivot and editor tint. A later edit that moves, resizes
// or repaints a box fails here until the change is deliberate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { BODY_MODEL, FIRST_PERSON_MODELS, STRUCTURE_MODELS } = require('../dist/tests/bodyParts.cjs');

/** Body fields: box placement plus colour slot, tint, group and joint pivot.
 *  Missing optional fields become null, so adding or removing one is a change. */
const bodyPart = (part) => ({
  shape: part.shape,
  size: part.size,
  at: part.at,
  color: part.color ?? null,
  tint: part.tint ?? null,
  group: part.group ?? null,
  pivot: part.pivot ?? null,
});

/** Tool fields: box placement plus material key and editor tint. */
const toolPart = (part) => ({
  shape: part.shape,
  size: part.size,
  at: part.at,
  mat: part.mat ?? null,
  tint: part.tint ?? null,
});

/** Structure fields: box placement plus role, aiming pivot and editor tint.
 *  A missing role means 'base' and a missing pivot means false. */
const structurePart = (part) => ({
  shape: part.shape,
  size: part.size,
  at: part.at,
  role: part.role ?? 'base',
  pivot: part.pivot ?? false,
  tint: part.tint ?? null,
});

const BODY_EXPORTED = [
  {"shape":"box","size":[0.3,0.266667,0.2],"at":[-0.15,0.833333,-0.1],"color":"body","tint":null,"group":"body","pivot":[0,1.1,0]},
  {"shape":"box","size":[0.3,0.266667,0.2],"at":[-0.15,0.833333,0.1],"color":"body","tint":null,"group":"body","pivot":[0,1.1,0]},
  {"shape":"box","size":[0.3,0.266667,0.2],"at":[-0.15,1.1,-0.1],"color":"body","tint":null,"group":"body","pivot":[0,1.1,0]},
  {"shape":"box","size":[0.3,0.266667,0.2],"at":[-0.15,1.1,0.1],"color":"body","tint":null,"group":"body","pivot":[0,1.1,0]},
  {"shape":"box","size":[0.3,0.266667,0.2],"at":[-0.15,1.366667,-0.1],"color":"body","tint":null,"group":"body","pivot":[0,1.1,0]},
  {"shape":"box","size":[0.3,0.266667,0.2],"at":[-0.15,1.366667,0.1],"color":"body","tint":null,"group":"body","pivot":[0,1.1,0]},
  {"shape":"box","size":[0.3,0.266667,0.2],"at":[0.15,0.833333,-0.1],"color":"body","tint":null,"group":"body","pivot":[0,1.1,0]},
  {"shape":"box","size":[0.3,0.266667,0.2],"at":[0.15,0.833333,0.1],"color":"body","tint":null,"group":"body","pivot":[0,1.1,0]},
  {"shape":"box","size":[0.3,0.266667,0.2],"at":[0.15,1.1,-0.1],"color":"body","tint":null,"group":"body","pivot":[0,1.1,0]},
  {"shape":"box","size":[0.3,0.266667,0.2],"at":[0.15,1.1,0.1],"color":"body","tint":null,"group":"body","pivot":[0,1.1,0]},
  {"shape":"box","size":[0.3,0.266667,0.2],"at":[0.15,1.366667,-0.1],"color":"body","tint":null,"group":"body","pivot":[0,1.1,0]},
  {"shape":"box","size":[0.3,0.266667,0.2],"at":[0.15,1.366667,0.1],"color":"body","tint":null,"group":"body","pivot":[0,1.1,0]},
  {"shape":"box","size":[0.2,0.2,0.2],"at":[-0.1,1.7,-0.1],"color":"skin","tint":null,"group":"head","pivot":[0,1.8,0]},
  {"shape":"box","size":[0.2,0.2,0.2],"at":[-0.1,1.7,0.1],"color":"skin","tint":null,"group":"head","pivot":[0,1.8,0]},
  {"shape":"box","size":[0.2,0.2,0.2],"at":[-0.1,1.9,-0.1],"color":"skin","tint":null,"group":"head","pivot":[0,1.8,0]},
  {"shape":"box","size":[0.2,0.2,0.2],"at":[-0.1,1.9,0.1],"color":"skin","tint":null,"group":"head","pivot":[0,1.8,0]},
  {"shape":"box","size":[0.2,0.2,0.2],"at":[0.1,1.7,-0.1],"color":"skin","tint":null,"group":"head","pivot":[0,1.8,0]},
  {"shape":"box","size":[0.2,0.2,0.2],"at":[0.1,1.7,0.1],"color":"skin","tint":null,"group":"head","pivot":[0,1.8,0]},
  {"shape":"box","size":[0.2,0.2,0.2],"at":[0.1,1.9,-0.1],"color":"skin","tint":null,"group":"head","pivot":[0,1.8,0]},
  {"shape":"box","size":[0.2,0.2,0.2],"at":[0.1,1.9,0.1],"color":"skin","tint":null,"group":"head","pivot":[0,1.8,0]},
  {"shape":"box","size":[0.08,0.05,0.03],"at":[-0.09,1.83,-0.205],"color":"eye","tint":null,"group":"head","pivot":[0,1.8,0]},
  {"shape":"box","size":[0.08,0.05,0.03],"at":[0.09,1.83,-0.205],"color":"eye","tint":null,"group":"head","pivot":[0,1.8,0]},
  {"shape":"box","size":[0.23,0.2,0.23],"at":[-0.115,2.05,-0.115],"color":"accent","tint":null,"group":"helmet","pivot":[0,2.05,0]},
  {"shape":"box","size":[0.23,0.2,0.23],"at":[-0.115,2.05,0.115],"color":"accent","tint":null,"group":"helmet","pivot":[0,2.05,0]},
  {"shape":"box","size":[0.23,0.2,0.23],"at":[0.115,2.05,-0.115],"color":"accent","tint":null,"group":"helmet","pivot":[0,2.05,0]},
  {"shape":"box","size":[0.23,0.2,0.23],"at":[0.115,2.05,0.115],"color":"accent","tint":null,"group":"helmet","pivot":[0,2.05,0]},
  {"shape":"box","size":[0.23,0.04,0.1],"at":[-0.115,1.98,-0.26],"color":"accent","tint":null,"group":"helmet","pivot":[0,2.05,0]},
  {"shape":"box","size":[0.23,0.04,0.1],"at":[0.115,1.98,-0.26],"color":"accent","tint":null,"group":"helmet","pivot":[0,2.05,0]},
  {"shape":"box","size":[0.18,0.3,0.2],"at":[-0.4,0.95,0],"color":"body","tint":null,"group":"leftArm","pivot":[-0.4,1.1,0]},
  {"shape":"box","size":[0.18,0.3,0.2],"at":[-0.4,1.25,0],"color":"body","tint":null,"group":"leftArm","pivot":[-0.4,1.1,0]},
  {"shape":"box","size":[0.18,0.3,0.2],"at":[0.4,0.95,0],"color":"body","tint":null,"group":"rightArm","pivot":[0.4,1.1,0]},
  {"shape":"box","size":[0.18,0.3,0.2],"at":[0.4,1.25,0],"color":"body","tint":null,"group":"rightArm","pivot":[0.4,1.1,0]},
  {"shape":"box","size":[0.2,0.3,0.25],"at":[-0.15,0.15,0],"color":"legs","tint":null,"group":"leftLeg","pivot":[-0.15,0.3,0]},
  {"shape":"box","size":[0.16,0.46,0.25],"at":[-0.15,0.45,0],"color":"legs","tint":null,"group":"leftLeg","pivot":[-0.15,0.3,0]},
  {"shape":"box","size":[0.2,0.3,0.25],"at":[0.15,0.15,0],"color":"legs","tint":null,"group":"rightLeg","pivot":[0.15,0.3,0]},
  {"shape":"box","size":[0.16,0.46,0.25],"at":[0.15,0.45,0],"color":"legs","tint":null,"group":"rightLeg","pivot":[0.15,0.3,0]},
  {"shape":"box","size":[0.3,0.266667,0.2],"at":[0,1.5,0],"color":"body","tint":null,"group":"body","pivot":[0,1.1,0]},
];

const SPADE_EXPORTED = [
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,-0.225,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,-0.175,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,-0.125,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,-0.075,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,-0.025,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,0.025,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,0.075,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,0.125,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,0.175,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,0.225,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.05,0.02,0.05],"at":[-0.05,-0.25,-0.525],"mat":"toolSteel","tint":null},
  {"shape":"box","size":[0.05,0.02,0.05],"at":[-0.05,-0.25,-0.475],"mat":"toolSteel","tint":null},
  {"shape":"box","size":[0.05,0.02,0.05],"at":[-0.05,-0.25,-0.425],"mat":"toolSteel","tint":null},
  {"shape":"box","size":[0.05,0.02,0.05],"at":[-0.05,-0.25,-0.375],"mat":"toolSteel","tint":null},
  {"shape":"box","size":[0.05,0.02,0.05],"at":[0,-0.25,-0.525],"mat":"toolSteel","tint":null},
  {"shape":"box","size":[0.05,0.02,0.05],"at":[0,-0.25,-0.475],"mat":"toolSteel","tint":null},
  {"shape":"box","size":[0.05,0.02,0.05],"at":[0,-0.25,-0.425],"mat":"toolSteel","tint":null},
  {"shape":"box","size":[0.05,0.02,0.05],"at":[0,-0.25,-0.375],"mat":"toolSteel","tint":null},
  {"shape":"box","size":[0.05,0.02,0.05],"at":[0.05,-0.25,-0.525],"mat":"toolSteel","tint":null},
  {"shape":"box","size":[0.05,0.02,0.05],"at":[0.05,-0.25,-0.475],"mat":"toolSteel","tint":null},
  {"shape":"box","size":[0.05,0.02,0.05],"at":[0.05,-0.25,-0.425],"mat":"toolSteel","tint":null},
  {"shape":"box","size":[0.05,0.02,0.05],"at":[0.05,-0.25,-0.375],"mat":"toolSteel","tint":null},
  {"shape":"box","size":[0.06,0.01,0.21],"at":[0,-0.255,-0.295],"mat":"gunMetal","tint":null},
];

const PICKAXE_EXPORTED = [
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,-0.225,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,-0.175,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,-0.125,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,-0.075,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,-0.025,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,0.025,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,0.075,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,0.125,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.04,0.05,0.04],"at":[0,0.175,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.06,0.11,0.06],"at":[0,0.225,-0.2],"mat":"toolWood","tint":null},
  {"shape":"box","size":[0.06,0.06,0.26],"at":[0,0.25,-0.35],"mat":"toolSteel","tint":null},
];

const MG_NEST_EXPORTED = [
  {"shape":"box","size":[0.45,0.55,0.12],"at":[-0.225,1.225,-1.27],"role":"gun","pivot":true,"tint":0x111111},
  {"shape":"box","size":[0.45,0.55,0.12],"at":[0.225,1.225,-1.27],"role":"gun","pivot":true,"tint":0x111111},
  {"shape":"box","size":[0.5,0.42,0.383333],"at":[0,1.23,-1.0333],"role":"gun","pivot":true,"tint":null},
  {"shape":"box","size":[0.5,0.42,0.383333],"at":[0,1.23,-0.7],"role":"gun","pivot":true,"tint":null},
  {"shape":"box","size":[0.5,0.42,0.383333],"at":[0,1.23,-0.3167],"role":"gun","pivot":true,"tint":null},
  {"shape":"box","size":[0.3,0.3,0.55],"at":[0,1.23,-1.47],"role":"gun","pivot":true,"tint":null},
  {"shape":"box","size":[0.16,0.16,1.31],"at":[0,1.23,-2.2167],"role":"gun","pivot":true,"tint":0x111111},
  {"shape":"box","size":[0.42,0.34,0.4],"at":[0.42,1.07,-0.67],"role":"gun","pivot":true,"tint":null},
  {"shape":"box","size":[0.21,1.41,0.16],"at":[0.045,0.705,-0.8667],"role":"base","pivot":false,"tint":0x555b63},
  {"shape":"box","size":[0.81,0.06,0.71],"at":[0.045,0.01,-0.8667],"role":"base","pivot":false,"tint":null},
];

test('default body matches the exported 37 boxes exactly', () => {
  assert.equal(BODY_EXPORTED.length, 37, 'fixture has all 37 exported body boxes');
  assert.equal(BODY_MODEL.length, 37, 'default body has 37 boxes');
  assert.deepEqual(BODY_MODEL.map(bodyPart), BODY_EXPORTED);
});

test('default spade matches the exported 23 boxes exactly', () => {
  const spade = FIRST_PERSON_MODELS.spade.parts;
  assert.equal(SPADE_EXPORTED.length, 23, 'fixture has all 23 exported spade boxes');
  assert.equal(spade.length, 23, 'default spade has 23 boxes');
  assert.deepEqual(spade.map(toolPart), SPADE_EXPORTED);
});

test('default pickaxe matches the exported 11 boxes exactly', () => {
  const pickaxe = FIRST_PERSON_MODELS.pickaxe.parts;
  assert.equal(PICKAXE_EXPORTED.length, 11, 'fixture has all 11 exported pickaxe boxes');
  assert.equal(pickaxe.length, 11, 'default pickaxe has 11 boxes');
  assert.deepEqual(pickaxe.map(toolPart), PICKAXE_EXPORTED);
});

test('default MG Nest matches the exported 10 boxes exactly', () => {
  const mgNest = STRUCTURE_MODELS.mgNest.parts;
  assert.equal(MG_NEST_EXPORTED.length, 10, 'fixture has all 10 exported MG Nest boxes');
  assert.equal(mgNest.length, 10, 'default MG Nest keeps its 10 exported boxes');
  assert.deepEqual(mgNest.map(structurePart), MG_NEST_EXPORTED);
});

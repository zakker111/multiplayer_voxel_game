// Bundle for tests/botParts.test.mjs: the real rig and the real bake, with one
// copy of three so the test's objects and the bake's matrices are the same class.
import * as THREE from 'three';

export { THREE };
export { createBotRig, TEAM_COLORS } from '../../src/game/botRig';
export {
  bakePartSources,
  collectPartEntries,
  partVisible,
  MAX_BOT_PART_INSTANCES,
  HIDDEN_INSTANCE_MATRIX,
} from '../../src/game/bodyParts';

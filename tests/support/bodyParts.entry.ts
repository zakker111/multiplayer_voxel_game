// Bundle for tests/botParts.test.mjs: the real rig and the real bake, with one
// copy of three so the test's objects and the bake's matrices are the same class.
import * as THREE from 'three';

export { THREE };
export { createBotRig, TEAM_COLORS } from '../../src/game/botRig';
export { BODY_MODEL, BODY_DESIGN, bodyColor, BODY_COLORS, BODY_FALLBACK_COLOR } from '../../src/game/models/body';
export { FIRST_PERSON_MODELS, BOT_GUN_MODELS, BOT_TOOL_MODELS, GUN_MATERIALS, ironSightParts, gunDefaultParts, gunModelParts, getBotGunParts, buildFirstPersonWeapon } from '../../src/game/models/guns';
export { STRUCTURE_MODELS, WORKSHOP_MODEL } from '../../src/game/models/structures';
export { VEHICLE_MODELS, VEHICLE_COLORS, VEHICLE_MATERIALS, CREW_MODEL, vehicleColor, vehicleMaterial } from '../../src/game/models/vehicles';
export { EDITOR_MODELS } from '../../src/editor/modelCatalog';
export { normalizeVoxelParts } from '../../src/game/models/voxel';
export { setModelParts, getModelParts, getEditableParts, clearAllModelParts, getModelOverrideKeys } from '../../src/game/modelOverrides';
export {
  FLAG_POLE_MODEL,
  FLAG_CLOTH_MODEL,
  FLAG_BEACON_MODEL,
  FLAG_PEDESTAL_MODEL,
  FLAG_BACKPACK_MODEL,
  buildFlagVoxels,
} from '../../src/game/models/flags';
export { pickHitVoxels, hitVoxelColor, hitVoxelSize } from '../../src/game/hitVoxels';
export { markFullRange } from '../../src/game/updateRange';
export {
  bakePartSources,
  collectPartEntries,
  partVisible,
  createPartBatch,
  attachInstanceEmissive,
  INSTANCE_COLOR_KEY,
  INSTANCE_EMISSIVE_KEY,
  MAX_BOT_PART_INSTANCES,
} from '../../src/game/bodyParts';
export { SpatialGrid } from '../../src/shared/spatialIndex';

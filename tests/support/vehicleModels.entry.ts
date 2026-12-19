// Bundle for tests/vehicleModels.test.mjs: build the real jeep and tank models
// from the data tables, with one copy of three for the test's own objects.
import * as THREE from 'three';

export { THREE };
export {
  VEHICLE_MODELS,
  JEEP_WHEEL_RADIUS,
  createVehicleModel,
} from '../../src/game/models/vehicles';
export {
  MAX_PROP_PART_INSTANCES,
  createPartBatch,
  bakePartSources,
  collectPartEntries,
  partVisible,
} from '../../src/game/bodyParts';

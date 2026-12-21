// Bundle for tests/editorRigs.test.mjs: rig storage, import/export and live
// checks together with the structure, tank and jeep builders. One bundle keeps
// one copy of the override store and the model tables, as in the game.
import * as THREE from 'three';

export { THREE };
export * as overrides from '../../src/game/modelOverrides';
export { EMPLACEMENTS, VEHICLES } from '../../src/shared/types';
export { readImportedModel } from '../../src/editor/modelFile';
export { EDITOR_MODELS, findEditorModel } from '../../src/editor/modelCatalog';
export { validateEditorModel } from '../../src/editor/modelChecks';
export { buildStructureModel, structureRig, STRUCTURE_MODELS } from '../../src/game/models/structures';
export { createVehicleModel, VEHICLE_MODELS, vehicleRig } from '../../src/game/models/vehicles';
export {
  STRUCTURE_GUN_JOINT,
  applyJointAim,
  applyStructureAim,
  applyTankAim,
  createStructureMuzzleMarker,
  jointAimControls,
  jointAimLabel,
  jointByName,
  jointNodeName,
  jointWorldPivots,
  mergeStructureRig,
  mergeVehicleRig,
  orderedJoints,
  resolveStructureRig,
  resolveVehicleRig,
  structureAimLimits,
  structureJointTree,
  structureMuzzleDirection,
  structureMuzzleLocal,
  structureMuzzlePosition,
  structurePartPose,
  structureRigDefaults,
  tankAimLimits,
  validateJointTree,
  vehicleJointLayout,
  vehicleJointTree,
  vehicleRigDefaults,
  vehicleRigFromJointTree,
  vehicleRigPlacement,
  wrapAngle,
} from '../../src/game/models/rig';

/**
 * RIG, JOINT, AIM AND MUZZLE RULES
 * ================================
 * One source for joint trees, pivots, turn limits, aim rotations and muzzle
 * transforms. The game builders, the game aim loop, the editor preview and the
 * live editor checks all call these helpers, so preview and game cannot drift
 * apart.
 *
 * Joints are named and parented (see models/joints.ts). A joint pivot is in
 * parent joint space; a root joint pivot is in model space. Coordinates are
 * metres; +Y is up and -Z is forward.
 */
import * as THREE from 'three';
import {
  EMPLACEMENTS,
  MANNED_EMPLACEMENTS,
  VEHICLES,
  type EmplacementKind,
} from '../../shared/types';
import { getModelRig, type ModelRigOverride, type RigVec3 } from '../modelOverrides';
import {
  applyJointAim,
  cloneJointVec,
  finiteJointVec,
  jointByName,
  jointWorldPivots,
  orderedJoints,
  wheelJoints,
  type JointDef,
  type JointLimits,
  type JointTree,
} from './joints';

export type {
  JointAxis,
  JointDef,
  JointLimits,
  JointTree,
} from './joints';
export {
  applyJointAim,
  jointAimControls,
  jointAimLabel,
  jointByName,
  jointNodeName,
  jointWorldPivots,
  orderedJoints,
  validateJointTree,
  wheelJoints,
  wrapAngle,
} from './joints';
export type { RigVec3 };

/** Pivot and muzzle of an armed structure, in model space. */
export interface StructureRig {
  pivot: RigVec3;
  muzzle?: RigVec3;
}

/** A vehicle joint in a source model. */
export interface VehicleJointDef extends Omit<JointDef, 'pivot' | 'limits'> {
  /** Source pivot in parent joint space. */
  at: readonly number[] | RigVec3;
  /** Weapon slot on VEHICLES[kind] that gives the turn limits. */
  weapon?: string;
}

/** World aim yaws and local pitches for a tank crew. */
export interface TankAimValues {
  turretYaw?: number;
  turretPitch?: number;
  mgYaw?: number;
  mgPitch?: number;
}

export interface TankRigNodes {
  turret?: THREE.Object3D | null;
  gun?: THREE.Object3D | null;
  mgMount?: THREE.Object3D | null;
}

interface StructurePartPose {
  position: RigVec3;
  quaternion: THREE.Quaternion;
}

const ZERO: RigVec3 = [0, 0, 0];
const Y_AXIS = new THREE.Vector3(0, 1, 0);

/** Name of the single turning joint on an armed structure. */
export const STRUCTURE_GUN_JOINT = 'gunPivot';
/** Reserved joint-map key for a structure muzzle point. */
export const STRUCTURE_MUZZLE_POINT = 'muzzle';

function looseVec3(value: unknown): RigVec3 {
  const list = Array.isArray(value) ? value : [];
  return [Number(list[0]) || 0, Number(list[1]) || 0, Number(list[2]) || 0];
}

/** Saved value for a named joint or point. */
function savedRigValue(source: ModelRigOverride | undefined, name: string): RigVec3 | undefined {
  const joints = source?.joints;
  return joints && typeof joints === 'object' && !Array.isArray(joints)
    ? finiteJointVec(joints[name])
    : undefined;
}

/** First joint that moves the parts of one editor group. */
export function jointForGroup(tree: JointTree, groupKey: string): JointDef | undefined {
  let fallback: JointDef | undefined;
  for (const joint of orderedJoints(tree)) {
    if (joint.group !== groupKey) continue;
    if (joint.pivotEditable !== false) return joint;
    fallback ??= joint;
  }
  return fallback;
}

/** World pivot of every wheel joint for a wheel editor group. */
export function wheelGroupPivots(tree: JointTree, groupKey: string): RigVec3[] | undefined {
  if (groupKey !== 'wheelTire' && groupKey !== 'wheelHub') return undefined;
  const world = jointWorldPivots(tree);
  const wheels = wheelJoints(tree)
    .map(joint => world[joint.name])
    .filter((at): at is RigVec3 => Boolean(at));
  return wheels.length > 0 ? wheels : undefined;
}

/** World pivots for one editor group: wheels use wheel joints, other groups use their moving joint. */
export function groupJointWorldPivots(tree: JointTree, groupKey: string): RigVec3[] {
  const wheels = wheelGroupPivots(tree, groupKey);
  if (wheels) return wheels;
  const world = jointWorldPivots(tree);
  const joint = jointForGroup(tree, groupKey);
  const at = joint ? world[joint.name] : undefined;
  return at ? [at] : [];
}

/* --------------------------------------------------------------------------
 * Structure rig and joint tree
 * ------------------------------------------------------------------------ */

export function structureRigDefaults(baseMuzzle?: readonly number[] | null): ModelRigOverride {
  const muzzle = finiteJointVec(baseMuzzle);
  return {
    joints: {
      [STRUCTURE_GUN_JOINT]: [0, 0, 0],
      ...(muzzle ? { [STRUCTURE_MUZZLE_POINT]: cloneJointVec(muzzle) } : {}),
    },
  };
}

/** Structure rig used by the game and the editor, including the override store. */
export function resolveStructureRig(
  kind: EmplacementKind,
  baseMuzzle?: readonly number[] | null,
  override?: ModelRigOverride,
): StructureRig {
  const source = override ?? getModelRig<ModelRigOverride>(`structure:${kind}`, {});
  const pivot = jointByName(structureJointTree(kind, source), STRUCTURE_GUN_JOINT)?.pivot ?? ZERO;
  const muzzle = savedRigValue(source, STRUCTURE_MUZZLE_POINT) ?? finiteJointVec(baseMuzzle);
  return muzzle ? { pivot, muzzle: cloneJointVec(muzzle) } : { pivot };
}

/** One named gun joint for an armed structure. */
export function structureJointTree(
  kind: EmplacementKind,
  override?: ModelRigOverride,
): JointTree {
  if (!MANNED_EMPLACEMENTS.includes(kind)) return { joints: [] };
  const source = override ?? getModelRig<ModelRigOverride>(`structure:${kind}`, {});
  const pivot = savedRigValue(source, STRUCTURE_GUN_JOINT) ?? ZERO;
  const half = Math.abs(EMPLACEMENTS[kind].arc) / 2;
  return {
    joints: [{
      name: STRUCTURE_GUN_JOINT,
      pivot: cloneJointVec(pivot),
      axis: 'y',
      limits: { min: -half, max: half },
      label: 'Gun',
      group: 'parts',
    }],
  };
}

/* --------------------------------------------------------------------------
 * Vehicle joint tree
 * ------------------------------------------------------------------------ */

function vehicleJointLimits(
  kind: string,
  axis: VehicleJointDef['axis'],
  weapon?: string,
): JointLimits | undefined {
  const specs = VEHICLES as unknown as Record<
    string,
    Record<string, { arc?: number; minPitch?: number; maxPitch?: number } | undefined> | undefined
  >;
  const spec = weapon ? specs[kind]?.[weapon] : undefined;
  if (!spec) return undefined;
  const arc = Number(spec.arc);
  if (!Number.isFinite(arc)) return undefined;
  if (axis === 'x') return { min: Number(spec.minPitch) || 0, max: Number(spec.maxPitch) || 0 };
  const half = Math.abs(arc) / 2;
  return { min: -half, max: half };
}

/**
 * Resolve the named joint tree for a vehicle model.
 *
 * The source model declares every moving joint, including wheels (pivots,
 * parents, axes and weapon limits). Saved pivots come from the named `joints`
 * map. Old flat saved fields are migrated into that map when rigs are loaded.
 */
export function vehicleJointTree(
  kind: string,
  source?: { joints?: readonly VehicleJointDef[] } | null,
  override?: ModelRigOverride,
): JointTree {
  const data = override ?? getModelRig<ModelRigOverride>(`vehicle:${kind}`, {});
  const joints: JointDef[] = [];
  const names = new Set<string>();

  for (const sourceJoint of source?.joints ?? []) {
    if (!sourceJoint?.name || names.has(sourceJoint.name)) continue;
    const { at, weapon, ...base } = sourceJoint;
    const pivot = savedRigValue(data, sourceJoint.name) ?? finiteJointVec(at) ?? ZERO;
    const limits = vehicleJointLimits(kind, sourceJoint.axis, weapon);
    joints.push({
      ...base,
      pivot: cloneJointVec(pivot),
      ...(limits ? { limits } : {}),
    });
    names.add(sourceJoint.name);
  }
  return { joints };
}

/** Source wheel joints for a vehicle with a list of wheel pivots. */
export function wheelJointSource(
  wheels: ReadonlyArray<ReadonlyArray<number>>,
): VehicleJointDef[] {
  return wheels.map((at, index) => ({
    name: `wheel${index + 1}`,
    at,
    axis: 'x',
    label: `Wheel ${index + 1}`,
  }));
}

/* --------------------------------------------------------------------------
 * Aim rotations
 * ------------------------------------------------------------------------ */

const STRUCTURE_AIM_TREE: JointTree = {
  joints: [{ name: STRUCTURE_GUN_JOINT, pivot: ZERO, axis: 'y' }],
};

/** Shared tank joint names, parents, axes, labels and limits. */
const TANK_JOINT_SHAPE: Array<Omit<VehicleJointDef, 'at'>> = [
  {
    name: 'turret', group: 'turret', axis: 'y', weapon: 'cannon',
    label: 'Turret',
  },
  {
    name: 'gun', parent: 'turret', group: 'gun', axis: 'x', weapon: 'cannon',
    label: 'Cannon',
  },
  {
    name: 'mgMount', parent: 'turret', group: 'mgMount', axis: 'y', weapon: 'mg',
    label: 'MG',
  },
  {
    name: 'mgPitch', parent: 'mgMount', node: 'mgMount', group: 'mgMount',
    axis: 'x', weapon: 'mg', label: 'MG', pivotEditable: false,
  },
];

/** Tank joint source with the tank model's pivots. */
export function tankJointSource(pivots: {
  turret: readonly number[];
  gun: readonly number[];
  mgMount: readonly number[];
}): VehicleJointDef[] {
  return TANK_JOINT_SHAPE.map(joint => ({
    ...joint,
    at: pivots[joint.name as keyof typeof pivots] ?? ZERO,
  }));
}

const TANK_AIM_TREE: JointTree = {
  joints: TANK_JOINT_SHAPE.map(joint => ({
    name: joint.name,
    ...(joint.parent ? { parent: joint.parent } : {}),
    pivot: ZERO,
    axis: joint.axis,
    ...(joint.node ? { node: joint.node } : {}),
  })),
};

/** Turn a structure gun group. `yaw` is the local aim, relative to the build. */
export function applyStructureAim(gunPivot: THREE.Object3D | null | undefined, yaw: number): void {
  applyJointAim(
    STRUCTURE_AIM_TREE,
    { [STRUCTURE_GUN_JOINT]: gunPivot },
    { [STRUCTURE_GUN_JOINT]: yaw },
  );
}

/** Aim a tank through the shared joint tree. World yaws become local turns. */
export function applyTankAim(nodes: TankRigNodes, aim: TankAimValues, hullYaw = 0): void {
  applyJointAim(
    TANK_AIM_TREE,
    { turret: nodes.turret, gun: nodes.gun, mgMount: nodes.mgMount },
    {
      turret: aim.turretYaw,
      gun: aim.turretPitch,
      mgMount: aim.mgYaw,
      mgPitch: aim.mgPitch,
    },
    hullYaw,
  );
}

/* --------------------------------------------------------------------------
 * Structure aim and muzzle transforms
 * ------------------------------------------------------------------------ */

/** Rotate a model-space point around a structure's gun pivot. */
function structureAimPoint(point: RigVec3, pivot: RigVec3, yaw: number): RigVec3 {
  const dx = point[0] - pivot[0];
  const dz = point[2] - pivot[2];
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  return [pivot[0] + dx * cos + dz * sin, point[1], pivot[2] - dx * sin + dz * cos];
}

/** Rotate a point and its orientation around a structure's gun pivot. */
export function structureAimTransform(
  center: RigVec3,
  quat: THREE.Quaternion,
  rig: StructureRig,
  yaw: number,
): { position: RigVec3; quaternion: THREE.Quaternion } {
  const position = structureAimPoint(center, rig.pivot, yaw);
  const yawQuat = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, yaw);
  return { position, quaternion: yawQuat.multiply(quat) };
}

/** Pose of one structure part for a given aim yaw. Fixed parts ignore the yaw. */
export function structurePartPose(
  part: { at?: unknown; rot?: unknown; pivot?: unknown } | null | undefined,
  rig: StructureRig | undefined,
  yaw: number,
): StructurePartPose {
  const at = looseVec3(part?.at);
  const rot = looseVec3(part?.rot);
  const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2]));
  if (rig && part?.pivot === true) return structureAimTransform(at, quat, rig, yaw);
  return { position: cloneJointVec(at), quaternion: quat };
}

/** Muzzle position in model space after the gun turns to `yaw`. */
export function structureMuzzlePosition(rig: StructureRig, yaw = 0): RigVec3 | undefined {
  return rig.muzzle ? structureAimPoint(rig.muzzle, rig.pivot, yaw) : undefined;
}

/** Unit direction from the pivot to the muzzle after the gun turns to `yaw`. */
export function structureMuzzleDirection(rig: StructureRig, yaw = 0): RigVec3 | undefined {
  if (!rig.muzzle) return undefined;
  const dx = rig.muzzle[0] - rig.pivot[0];
  const dy = rig.muzzle[1] - rig.pivot[1];
  const dz = rig.muzzle[2] - rig.pivot[2];
  const length = Math.hypot(dx, dy, dz);
  if (length < 1e-4) return [0, 0, -1];
  const nx = dx / length;
  const ny = dy / length;
  const nz = dz / length;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  return [nx * cos + nz * sin, ny, -nx * sin + nz * cos];
}

/** The `emplacementMuzzle` marker attached to a structure's gun pivot group. */
export function createStructureMuzzleMarker(rig: StructureRig): THREE.Object3D | undefined {
  if (!rig.muzzle) return undefined;
  const marker = new THREE.Object3D();
  marker.name = 'emplacementMuzzle';
  marker.position.set(
    rig.muzzle[0] - rig.pivot[0],
    rig.muzzle[1] - rig.pivot[1],
    rig.muzzle[2] - rig.pivot[2],
  );
  return marker;
}

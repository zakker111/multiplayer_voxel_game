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
  jointFromSource,
  orderedJoints,
  type JointDef,
  type JointLimits,
  type JointTree,
} from './joints';

export type {
  JointAxis,
  JointDef,
  JointLimits,
  JointSource,
  JointTree,
} from './joints';
export {
  applyJointAim,
  cloneJointTree,
  jointAimControls,
  jointAimLabel,
  jointByName,
  jointNodeName,
  jointWorldPivots,
  orderedJoints,
  validateJointTree,
  wrapAngle,
} from './joints';
export type { RigVec3 };

/** Pivot and muzzle of an armed structure, in model space. */
export interface StructureRig {
  pivot: RigVec3;
  muzzle?: RigVec3;
}

/** Editor pivots of a vehicle. Gun and MG pivots are relative to the turret. */
export interface VehicleRig {
  turretAt?: RigVec3;
  gunAt?: RigVec3;
  mgMountAt?: RigVec3;
  wheels?: RigVec3[];
}

/** A vehicle joint in a source model or resolved tree. */
export interface VehicleJointDef extends Omit<JointDef, 'pivot' | 'limits'> {
  /** Source pivot in parent joint space. */
  at: readonly number[] | RigVec3;
  /** Weapon slot on VEHICLES[kind] that gives the turn limits. */
  weapon?: string;
  /** Limit range to use. Default: yaw for a Y joint, pitch for an X joint. */
  limit?: 'yaw' | 'pitch';
}

/** Shape of a source vehicle model needed to read its default joints. */
export interface VehicleRigSource {
  joints?: readonly VehicleJointDef[];
  turret?: { at: readonly number[] };
  gun?: { at: readonly number[] };
  mgMount?: { at: readonly number[] };
  wheels?: ReadonlyArray<ReadonlyArray<number>>;
}

/** World positions of every legacy vehicle joint, in vehicle space. */
export interface VehicleJointLayout {
  turret: RigVec3;
  gun: RigVec3;
  mgMount: RigVec3;
  wheels: RigVec3[];
}

export interface RigPlacement {
  at?: RigVec3;
  placements?: RigVec3[];
}

export interface AimLimits {
  yawMin: number;
  yawMax: number;
  pitchMin: number;
  pitchMax: number;
}

export interface TankAimLimits {
  cannon: AimLimits;
  mg: AimLimits | null;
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

export interface StructurePartPose {
  position: RigVec3;
  quaternion: THREE.Quaternion;
}

const ZERO: RigVec3 = [0, 0, 0];
const Y_AXIS = new THREE.Vector3(0, 1, 0);

/** Name of the single turning joint on an armed structure. */
export const STRUCTURE_GUN_JOINT = 'gunPivot';

function finiteVec3(value: unknown): RigVec3 | undefined {
  return finiteJointVec(value);
}

function cloneVec(value: RigVec3): RigVec3 {
  return cloneJointVec(value);
}

function looseVec3(value: unknown): RigVec3 {
  const list = Array.isArray(value) ? value : [];
  return [Number(list[0]) || 0, Number(list[1]) || 0, Number(list[2]) || 0];
}

export function addRigVec(a: RigVec3, b: RigVec3): RigVec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function subtractRigVec(a: RigVec3, b: RigVec3): RigVec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function jointPivotFromSource(
  source: ModelRigOverride | Record<string, unknown> | undefined,
  name: string,
  legacyField?: string,
): RigVec3 | undefined {
  const data = source as Record<string, unknown> | undefined;
  const joints = data?.joints;
  if (joints && typeof joints === 'object' && !Array.isArray(joints)) {
    const value = finiteVec3((joints as Record<string, unknown>)[name]);
    if (value) return value;
  }
  return legacyField ? finiteVec3(data?.[legacyField]) : undefined;
}

/* --------------------------------------------------------------------------
 * Rig resolution (flat, compatibility)
 * ------------------------------------------------------------------------ */

export function structureRigDefaults(baseMuzzle?: readonly number[] | null): StructureRig {
  const muzzle = finiteVec3(baseMuzzle);
  return muzzle ? { pivot: [0, 0, 0], muzzle } : { pivot: [0, 0, 0] };
}

/** Merge saved or live rig fields over a structure's source rig. */
export function mergeStructureRig(
  source: ModelRigOverride | StructureRig | undefined,
  fallback: StructureRig,
): StructureRig {
  const data = source as { pivot?: unknown; muzzle?: unknown } | undefined;
  const pivot = jointPivotFromSource(data, STRUCTURE_GUN_JOINT, 'pivot') ?? cloneVec(fallback.pivot);
  const muzzle = finiteVec3(data?.muzzle) ?? (fallback.muzzle ? cloneVec(fallback.muzzle) : undefined);
  return muzzle ? { pivot, muzzle } : { pivot };
}

/** Structure rig used by the game and the editor, including the override store. */
export function resolveStructureRig(
  kind: EmplacementKind,
  baseMuzzle?: readonly number[] | null,
  override?: ModelRigOverride | StructureRig,
): StructureRig {
  const fallback = structureRigDefaults(baseMuzzle);
  const source = override ?? getModelRig<ModelRigOverride>(`structure:${kind}`, fallback);
  return mergeStructureRig(source, fallback);
}

/** One named gun joint for an armed structure. */
export function structureJointTree(
  kind: EmplacementKind,
  override?: ModelRigOverride | StructureRig,
): JointTree {
  const limits = structureAimLimits(kind);
  if (!limits) return { joints: [] };
  const source = override ?? getModelRig<ModelRigOverride>(`structure:${kind}`, {});
  const pivot = jointPivotFromSource(source, STRUCTURE_GUN_JOINT, 'pivot') ?? ZERO;
  return {
    joints: [{
      name: STRUCTURE_GUN_JOINT,
      pivot: cloneVec(pivot),
      axis: 'y',
      limits: { min: limits.yawMin, max: limits.yawMax },
      label: 'Gun',
      group: 'parts',
    }],
  };
}

function finiteWheels(value: unknown): RigVec3[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .map(wheel => finiteVec3(wheel))
    .filter((wheel): wheel is RigVec3 => Boolean(wheel));
}

export function vehicleRigDefaults(source: VehicleRigSource | null | undefined): VehicleRig {
  const jointAt = (name: string): RigVec3 | undefined =>
    finiteVec3(source?.joints?.find(joint => joint.name === name)?.at);
  const turretAt = jointAt('turret') ?? finiteVec3(source?.turret?.at);
  const gunAt = jointAt('gun') ?? finiteVec3(source?.gun?.at);
  const mgMountAt = jointAt('mgMount') ?? finiteVec3(source?.mgMount?.at);
  const wheels = finiteWheels(source?.wheels);
  return {
    ...(turretAt ? { turretAt } : {}),
    ...(gunAt ? { gunAt } : {}),
    ...(mgMountAt ? { mgMountAt } : {}),
    ...(wheels ? { wheels } : {}),
  };
}

/** Merge saved or live rig fields over a vehicle's source rig. */
export function mergeVehicleRig(
  source: ModelRigOverride | VehicleRig | undefined,
  fallback: VehicleRig,
): VehicleRig {
  const data = source as Record<string, unknown> | undefined;
  const turretAt = jointPivotFromSource(data, 'turret', 'turretAt')
    ?? (fallback.turretAt ? cloneVec(fallback.turretAt) : undefined);
  const gunAt = jointPivotFromSource(data, 'gun', 'gunAt')
    ?? (fallback.gunAt ? cloneVec(fallback.gunAt) : undefined);
  const mgMountAt = jointPivotFromSource(data, 'mgMount', 'mgMountAt')
    ?? (fallback.mgMountAt ? cloneVec(fallback.mgMountAt) : undefined);
  const baseWheels = fallback.wheels ? fallback.wheels.map(cloneVec) : [];
  let wheels: RigVec3[] | undefined;
  if (Array.isArray(data?.wheels)) {
    wheels = finiteWheels(data!.wheels);
  } else if (baseWheels.length > 0) {
    wheels = baseWheels.map((wheel, index) =>
      jointPivotFromSource(data, `wheel${index + 1}`) ?? wheel);
  } else {
    const generic = (data?.joints && typeof data.joints === 'object')
      ? Object.keys(data.joints as Record<string, unknown>)
          .map(name => /^wheel(\d+)$/.exec(name))
          .filter((match): match is RegExpExecArray => Boolean(match))
          .sort((a, b) => Number(a[1]) - Number(b[1]))
          .map(match => jointPivotFromSource(data, `wheel${match[1]}`))
          .filter((wheel): wheel is RigVec3 => Boolean(wheel))
      : [];
    if (generic.length > 0) wheels = generic;
  }
  return {
    ...(turretAt ? { turretAt } : {}),
    ...(gunAt ? { gunAt } : {}),
    ...(mgMountAt ? { mgMountAt } : {}),
    ...(wheels ? { wheels } : {}),
  };
}

/** Vehicle rig used by the game and the editor, including the override store. */
export function resolveVehicleRig(
  kind: string,
  base: VehicleRig,
  override?: ModelRigOverride | VehicleRig,
): VehicleRig {
  const source = override ?? getModelRig<ModelRigOverride>(`vehicle:${kind}`, base);
  return mergeVehicleRig(source, base);
}

/* --------------------------------------------------------------------------
 * Named joint trees
 * ------------------------------------------------------------------------ */

function vehicleJointLimits(kind: string, joint: VehicleJointDef): JointLimits | undefined {
  const specs = VEHICLES as unknown as Record<
    string,
    Record<string, { arc?: number; minPitch?: number; maxPitch?: number } | undefined> | undefined
  >;
  const spec = joint.weapon ? specs[kind]?.[joint.weapon] : undefined;
  if (!spec) return undefined;
  const arc = Number(spec.arc);
  if (!Number.isFinite(arc)) return undefined;
  const pitch = joint.limit === 'pitch' || (joint.limit === undefined && joint.axis === 'x');
  if (pitch) {
    return { min: Number(spec.minPitch) || 0, max: Number(spec.maxPitch) || 0 };
  }
  const half = Math.abs(arc) / 2;
  return { min: -half, max: half };
}

function legacyVehicleJoints(source: VehicleRigSource | null | undefined): VehicleJointDef[] {
  const joints: VehicleJointDef[] = [];
  if (source?.turret) {
    joints.push({
      name: 'turret', group: 'turret', at: source.turret.at, axis: 'y',
      weapon: 'cannon', label: 'Turret', legacyField: 'turretAt',
    });
  }
  if (source?.gun) {
    joints.push({
      name: 'gun', parent: 'turret', group: 'gun', at: source.gun.at, axis: 'x',
      weapon: 'cannon', label: 'Cannon', legacyField: 'gunAt',
    });
  }
  if (source?.mgMount) {
    joints.push({
      name: 'mgMount', parent: 'turret', group: 'mgMount', at: source.mgMount.at, axis: 'y',
      weapon: 'mg', label: 'MG', legacyField: 'mgMountAt',
    });
    joints.push({
      name: 'mgPitch', parent: 'mgMount', node: 'mgMount', group: 'mgMount', at: ZERO, axis: 'x',
      weapon: 'mg', label: 'MG', pivotEditable: false,
    });
  }
  return joints;
}

/**
 * Resolve the named joint tree for a vehicle model.
 *
 * The source model declares its joints (pivots, parents, axes and weapon
 * limits). Saved pivots are read from the generic `joints` map first, then
 * from the legacy flat fields for old files. Wheels become `wheel1`, `wheel2`
 * ... joints so every moving part is in the same tree.
 */
export function vehicleJointTree(
  kind: string,
  source?: VehicleRigSource | null,
  override?: ModelRigOverride | VehicleRig,
): JointTree {
  const data = (override ?? getModelRig<ModelRigOverride>(`vehicle:${kind}`, {})) as ModelRigOverride;
  const sourceJoints = source?.joints && source.joints.length > 0
    ? source.joints
    : legacyVehicleJoints(source);
  const joints: JointDef[] = [];
  const names = new Set<string>();
  for (const sourceJoint of sourceJoints) {
    if (!sourceJoint?.name || names.has(sourceJoint.name)) continue;
    const pivot = jointPivotFromSource(data, sourceJoint.name, sourceJoint.legacyField)
      ?? finiteVec3(sourceJoint.at)
      ?? ZERO;
    joints.push(jointFromSource(sourceJoint, cloneVec(pivot), vehicleJointLimits(kind, sourceJoint)));
    names.add(sourceJoint.name);
  }

  const sourceWheels = finiteWheels(source?.wheels) ?? [];
  const savedWheels = Array.isArray(data.wheels) ? finiteWheels(data.wheels) ?? [] : [];
  const wheelCount = Math.max(sourceWheels.length, savedWheels.length);
  for (let index = 0; index < wheelCount; index++) {
    const name = `wheel${index + 1}`;
    if (names.has(name)) continue;
    const pivot = jointPivotFromSource(data, name)
      ?? savedWheels[index]
      ?? sourceWheels[index]
      ?? ZERO;
    joints.push({
      name,
      pivot: cloneVec(pivot),
      axis: 'x',
      label: `Wheel ${index + 1}`,
      legacyWheel: index,
    });
    names.add(name);
  }
  return { joints };
}

/** Flat compatibility rig built from a resolved joint tree. */
export function vehicleRigFromJointTree(tree: JointTree): VehicleRig {
  const turret = jointByName(tree, 'turret')?.pivot;
  const gun = jointByName(tree, 'gun')?.pivot;
  const mgMount = jointByName(tree, 'mgMount')?.pivot;
  const wheels = orderedJoints(tree)
    .filter(joint => /^wheel\d+$/.test(joint.name))
    .map(joint => cloneVec(joint.pivot));
  return {
    ...(turret ? { turretAt: cloneVec(turret) } : {}),
    ...(gun ? { gunAt: cloneVec(gun) } : {}),
    ...(mgMount ? { mgMountAt: cloneVec(mgMount) } : {}),
    ...(wheels.length > 0 ? { wheels } : {}),
  };
}

/* --------------------------------------------------------------------------
 * Joint layout and aim limits (flat, compatibility)
 * ------------------------------------------------------------------------ */

/** Where one editable group sits, relative to its parent joint. */
export function vehicleRigPlacement(rig: VehicleRig | undefined, groupKey: string): RigPlacement | null {
  if (!rig) return null;
  if (groupKey === 'turret' && rig.turretAt) return { at: cloneVec(rig.turretAt) };
  if (groupKey === 'gun' && rig.gunAt) return { at: cloneVec(rig.gunAt) };
  if (groupKey === 'mgMount' && rig.mgMountAt) return { at: cloneVec(rig.mgMountAt) };
  if ((groupKey === 'wheelTire' || groupKey === 'wheelHub') && rig.wheels) {
    return { placements: rig.wheels.map(cloneVec) };
  }
  return null;
}

/** World positions of every legacy vehicle joint: turret, gun, MG and wheels. */
export function vehicleJointLayout(rig: VehicleRig | undefined): VehicleJointLayout {
  const turret: RigVec3 = rig?.turretAt ? cloneVec(rig.turretAt) : [0, 0, 0];
  return {
    turret,
    gun: addRigVec(turret, rig?.gunAt ?? ZERO),
    mgMount: addRigVec(turret, rig?.mgMountAt ?? ZERO),
    wheels: (rig?.wheels ?? []).map(cloneVec),
  };
}

/** Turn and lift range of a manned structure's mesh. The mesh yaws; it does not tilt. */
export function structureAimLimits(kind: EmplacementKind): AimLimits | null {
  if (!MANNED_EMPLACEMENTS.includes(kind)) return null;
  const arc = EMPLACEMENTS[kind].arc;
  return { yawMin: -arc / 2, yawMax: arc / 2, pitchMin: 0, pitchMax: 0 };
}

/** Turn and lift ranges of the tank cannon and cupola MG. */
export function tankAimLimits(): TankAimLimits {
  const limits = (spec: { arc: number; minPitch: number; maxPitch: number } | undefined): AimLimits => (
    spec
      ? { yawMin: -spec.arc / 2, yawMax: spec.arc / 2, pitchMin: spec.minPitch, pitchMax: spec.maxPitch }
      : { yawMin: 0, yawMax: 0, pitchMin: 0, pitchMax: 0 }
  );
  return {
    cannon: limits(VEHICLES.tank.cannon),
    mg: VEHICLES.tank.mg ? limits(VEHICLES.tank.mg) : null,
  };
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
    label: 'Turret', legacyField: 'turretAt',
  },
  {
    name: 'gun', parent: 'turret', group: 'gun', axis: 'x', weapon: 'cannon',
    label: 'Cannon', legacyField: 'gunAt',
  },
  {
    name: 'mgMount', parent: 'turret', group: 'mgMount', axis: 'y', weapon: 'mg',
    label: 'MG', legacyField: 'mgMountAt',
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
    at: joint.name === 'turret'
      ? pivots.turret
      : joint.name === 'gun'
        ? pivots.gun
        : joint.name === 'mgMount'
          ? pivots.mgMount
          : ZERO,
  }));
}

const TANK_AIM_TREE: JointTree = {
  joints: tankJointSource({ turret: ZERO, gun: ZERO, mgMount: ZERO }).map(joint => ({
    name: joint.name,
    ...(joint.parent ? { parent: joint.parent } : {}),
    pivot: ZERO,
    axis: joint.axis,
    ...(joint.label ? { label: joint.label } : {}),
    ...(joint.group ? { group: joint.group } : {}),
    ...(joint.node ? { node: joint.node } : {}),
    ...(joint.pivotEditable === false ? { pivotEditable: false } : {}),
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
    {
      turret: nodes.turret,
      gun: nodes.gun,
      mgMount: nodes.mgMount,
      mgPitch: nodes.mgMount,
    },
    {
      turret: aim.turretYaw,
      gun: aim.turretPitch,
      mgMount: aim.mgYaw,
      mgPitch: aim.mgPitch,
    },
    hullYaw,
  );
}

/** Rotate a model-space point around a structure's gun pivot. */
export function structureAimPoint(point: RigVec3, pivot: RigVec3, yaw: number): RigVec3 {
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
  return { position: cloneVec(at), quaternion: quat };
}

/* --------------------------------------------------------------------------
 * Muzzle
 * ------------------------------------------------------------------------ */

/** Muzzle position inside the gun pivot group (the game's marker offset). */
export function structureMuzzleLocal(rig: StructureRig): RigVec3 | undefined {
  return rig.muzzle ? subtractRigVec(rig.muzzle, rig.pivot) : undefined;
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
  const local = structureMuzzleLocal(rig);
  if (!local) return undefined;
  const marker = new THREE.Object3D();
  marker.name = 'emplacementMuzzle';
  marker.position.set(local[0], local[1], local[2]);
  return marker;
}

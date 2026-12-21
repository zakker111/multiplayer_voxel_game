/**
 * NAMED JOINT TREES
 * =================
 * One generic shape for every moving model joint. Each joint has a unique
 * name, an optional parent joint, a pivot in parent space, one turn axis and
 * optional turn limits. Model files describe their joints with these values;
 * the builders, game, editor preview and editor controls all walk the same
 * tree instead of reading model-specific fields.
 *
 * Coordinates are metres. +Y is up and -Z is forward.
 */
import * as THREE from 'three';
import type { RigVec3 } from '../modelOverrides';

export type JointAxis = 'x' | 'y' | 'z';

/** Allowed turn range around a joint's own axis, in radians. */
export interface JointLimits {
  min: number;
  max: number;
}

export interface JointDef {
  /** Unique name. Parent links and aim values use this name. */
  name: string;
  /** Parent joint name. Omit when the joint mounts to the model root. */
  parent?: string;
  /** Pivot in parent joint space (model space for a root joint). */
  pivot: RigVec3;
  /** Local axis of the joint turn. */
  axis: JointAxis;
  /** Allowed turn range around `axis`. Omit for a free joint (wheel spin). */
  limits?: JointLimits;
  /** Name shown in editor labels, e.g. "Turret". */
  label?: string;
  /** Editor group that holds the parts moved by this joint. */
  group?: string;
  /** Scene node that carries this joint. Defaults to `name`. Two joints can
   *  share a node, such as the yaw and pitch of a one-node mount. */
  node?: string;
  /** False when the pivot cannot move on its own, like the pitch half of a
   *  one-node mount. Default true. */
  pivotEditable?: boolean;
  /** Old flat saved rig field to read for files written before the tree. */
  legacyField?: string;
  /** Old saved wheel index to read for files written before the tree. */
  legacyWheel?: number;
}

export interface JointTree {
  /** Named joints. A parent must come before its children. */
  joints: JointDef[];
}

/** Source joint in a model file: its pivot is written as `at`. */
export interface JointSource {
  name: string;
  parent?: string;
  at: readonly number[] | RigVec3;
  axis: JointAxis;
  label?: string;
  group?: string;
  node?: string;
  pivotEditable?: boolean;
  legacyField?: string;
  legacyWheel?: number;
}

/** Shortest signed angle, used for joint yaw subtraction. */
export function wrapAngle(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

export function addJointVec(a: RigVec3, b: RigVec3): RigVec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function finiteJointVec(value: unknown): RigVec3 | undefined {
  if (!Array.isArray(value) || value.length !== 3) return undefined;
  const numbers = value.map(Number);
  if (!numbers.every(Number.isFinite)) return undefined;
  return [numbers[0], numbers[1], numbers[2]];
}

export function cloneJointVec(value: RigVec3): RigVec3 {
  return [value[0], value[1], value[2]];
}

/** Joints in parent-before-child order. A bad cycle keeps source order. */
export function orderedJoints(tree: JointTree): JointDef[] {
  const byName = new Map(tree.joints.map(joint => [joint.name, joint]));
  const placed = new Set<string>();
  const result: JointDef[] = [];
  while (result.length < tree.joints.length) {
    let progressed = false;
    for (const joint of tree.joints) {
      if (placed.has(joint.name)) continue;
      if (joint.parent && byName.has(joint.parent) && !placed.has(joint.parent)) continue;
      placed.add(joint.name);
      result.push(joint);
      progressed = true;
    }
    if (!progressed) {
      for (const joint of tree.joints) {
        if (placed.has(joint.name)) continue;
        placed.add(joint.name);
        result.push(joint);
      }
    }
  }
  return result;
}

export function jointByName(tree: JointTree, name: string): JointDef | undefined {
  return tree.joints.find(joint => joint.name === name);
}

/** Why a tree is invalid. An empty list means it is a valid parent tree. */
export function validateJointTree(tree: JointTree): string[] {
  const problems: string[] = [];
  const names = new Set<string>();
  for (const joint of tree.joints) {
    if (!joint.name) problems.push('A joint has no name.');
    else if (names.has(joint.name)) problems.push(`Joint ${joint.name} is named twice.`);
    names.add(joint.name);
    if (!finiteJointVec(joint.pivot)) problems.push(`Joint ${joint.name} has a broken pivot.`);
    if (joint.limits) {
      const { min, max } = joint.limits;
      if (!Number.isFinite(min) || !Number.isFinite(max) || min > max) {
        problems.push(`Joint ${joint.name} has broken turn limits.`);
      }
    }
  }
  for (const joint of tree.joints) {
    if (joint.parent && !names.has(joint.parent)) {
      problems.push(`Joint ${joint.name} has missing parent ${joint.parent}.`);
    }
    if (joint.parent === joint.name) {
      problems.push(`Joint ${joint.name} is its own parent.`);
    }
  }
  for (const joint of tree.joints) {
    const seen = new Set<string>([joint.name]);
    let parent = joint.parent;
    while (parent) {
      if (seen.has(parent)) {
        problems.push(`Joint ${joint.name} is in a parent cycle.`);
        break;
      }
      seen.add(parent);
      parent = jointByName(tree, parent)?.parent;
    }
  }
  return problems;
}

/** World pivot of every joint in model space. */
export function jointWorldPivots(tree: JointTree): Record<string, RigVec3> {
  const out: Record<string, RigVec3> = {};
  for (const joint of orderedJoints(tree)) {
    const parent = joint.parent ? out[joint.parent] : undefined;
    out[joint.name] = parent
      ? addJointVec(parent, joint.pivot)
      : cloneJointVec(joint.pivot);
  }
  return out;
}

/** Scene node a joint turns. Two joints with the same `node` share one node. */
export function jointNodeName(joint: JointDef): string {
  return joint.node ?? joint.name;
}

/** Aim controls with a real turn range, in parent-before-child order. */
export function jointAimControls(tree: JointTree): JointDef[] {
  return orderedJoints(tree).filter(joint =>
    joint.limits
    && Number.isFinite(joint.limits.min)
    && Number.isFinite(joint.limits.max)
    && joint.limits.max - joint.limits.min > 1e-6);
}

/** Editor label for one aim joint: "Turret turn", "Cannon lift", ... */
export function jointAimLabel(joint: Pick<JointDef, 'name' | 'label' | 'axis'>): string {
  const word = joint.axis === 'y' ? 'turn' : joint.axis === 'x' ? 'lift' : 'roll';
  return `${joint.label ?? joint.name} ${word}`;
}

/**
 * Apply aim angles to a joint tree by name.
 *
 * Angles are in model aim space: for a Y joint the value is the world yaw the
 * joint points at (so `baseYaw` and parent yaw turns are removed); for an X or
 * Z joint the value is its local turn. Missing values leave that joint alone.
 * One scene node can carry two joints, such as a yaw joint and a pitch child.
 */
export function applyJointAim(
  tree: JointTree,
  nodes: Record<string, THREE.Object3D | null | undefined>,
  values: Record<string, number | undefined>,
  baseYaw = 0,
): void {
  const jointYaw = new Map<string, number>();
  for (const joint of orderedJoints(tree)) {
    const node = nodes[jointNodeName(joint)] ?? nodes[joint.name];
    const target = values[joint.name];
    if (joint.axis === 'y') {
      const parentYaw = joint.parent ? (jointYaw.get(joint.parent) ?? 0) : baseYaw;
      if (target !== undefined) {
        const local = wrapAngle(target - parentYaw);
        if (node) node.rotation.y = local;
        jointYaw.set(joint.name, target);
      } else {
        const local = node ? node.rotation.y : 0;
        jointYaw.set(joint.name, parentYaw + local);
      }
    } else if (target !== undefined && node) {
      if (joint.axis === 'x') node.rotation.x = target;
      else node.rotation.z = target;
    }
  }
}

/** Build a joint in a resolved tree from a model source entry. */
export function jointFromSource(
  source: JointSource,
  pivot?: RigVec3,
  limits?: JointLimits,
): JointDef {
  const at = finiteJointVec(source.at) ?? [0, 0, 0];
  return {
    name: source.name,
    ...(source.parent ? { parent: source.parent } : {}),
    pivot: pivot ?? at,
    axis: source.axis,
    ...(limits ? { limits } : {}),
    ...(source.label ? { label: source.label } : {}),
    ...(source.group ? { group: source.group } : {}),
    ...(source.node ? { node: source.node } : {}),
    ...(source.pivotEditable === false ? { pivotEditable: false } : {}),
    ...(source.legacyField ? { legacyField: source.legacyField } : {}),
    ...(source.legacyWheel !== undefined ? { legacyWheel: source.legacyWheel } : {}),
  };
}

/** Copy a tree so callers cannot change shared definitions. */
export function cloneJointTree(tree: JointTree): JointTree {
  return {
    joints: tree.joints.map(joint => ({
      ...joint,
      pivot: cloneJointVec(joint.pivot),
      ...(joint.limits ? { limits: { ...joint.limits } } : {}),
    })),
  };
}

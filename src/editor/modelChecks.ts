import * as THREE from 'three';
import { EMPLACEMENTS, MANNED_EMPLACEMENTS, type EmplacementKind } from '../shared/types';
import type { ModelRigOverride, RigVec3 } from '../game/modelOverrides';
import {
  STRUCTURE_GUN_JOINT,
  jointByName,
  jointWorldPivots,
  mergeStructureRig,
  mergeVehicleRig,
  orderedJoints,
  validateJointTree,
  vehicleJointLayout,
} from '../game/models/rig';
import type { EditorGroup, EditorModel, EditorPart } from './modelCatalog';

const fmt = (value: number): string => String(Math.round(value * 100) / 100);

function partLabel(part: EditorPart, index: number): string {
  if (typeof part.name === 'string' && part.name) return part.name;
  if (typeof part.kind === 'string' && part.kind) return part.kind;
  return `Voxel ${index + 1}`;
}

function partHalf(part: EditorPart): THREE.Vector3 {
  if (part.shape === 'cylinder') {
    const radius = Math.max(0.01, Math.abs(Number(part.radius) || 0.2));
    return new THREE.Vector3(radius, Math.max(0.01, Math.abs(Number(part.height) || 0.5) / 2), radius);
  }
  if (part.shape === 'torus') {
    const radius = Math.max(0.01, Math.abs(Number(part.radius) || 0.25));
    const tube = Math.max(0.01, Math.abs(Number(part.tube) || 0.07));
    return new THREE.Vector3(radius + tube, radius + tube, tube);
  }
  const size = Array.isArray(part.size) ? part.size : [0.4, 0.4, 0.4];
  return new THREE.Vector3(
    Math.max(0.01, Math.abs(Number(size[0]) || 0.4) / 2),
    Math.max(0.01, Math.abs(Number(size[1]) || 0.4) / 2),
    Math.max(0.01, Math.abs(Number(size[2]) || 0.4) / 2),
  );
}

function partCenter(part: EditorPart): THREE.Vector3 {
  const at = Array.isArray(part.at) ? part.at : [0, 0, 0];
  return new THREE.Vector3(Number(at[0]) || 0, Number(at[1]) || 0, Number(at[2]) || 0);
}

function partQuat(part: EditorPart): THREE.Quaternion {
  const rot = Array.isArray(part.rot) ? part.rot : [0, 0, 0];
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(
    Number(rot[0]) || 0,
    Number(rot[1]) || 0,
    Number(rot[2]) || 0,
  ));
}

function partCopies(part: EditorPart): THREE.Vector3[] {
  const center = partCenter(part);
  const count = Math.max(1, Math.min(64, Math.round(Number(part.repeat?.count) || 1)));
  const step = Array.isArray(part.repeat?.step) ? part.repeat.step : [0, 0, 0];
  const sx = Number(step[0]) || 0;
  const sy = Number(step[1]) || 0;
  const sz = Number(step[2]) || 0;
  const copies: THREE.Vector3[] = [];
  for (let i = 0; i < count; i++) {
    copies.push(new THREE.Vector3(center.x + sx * i, center.y + sy * i, center.z + sz * i));
  }
  return copies;
}

interface Obb {
  center: THREE.Vector3;
  half: THREE.Vector3;
  axes: [THREE.Vector3, THREE.Vector3, THREE.Vector3];
}

function axesOf(quat: THREE.Quaternion): [THREE.Vector3, THREE.Vector3, THREE.Vector3] {
  const m = new THREE.Matrix4().makeRotationFromQuaternion(quat);
  const e = m.elements;
  return [
    new THREE.Vector3(e[0], e[1], e[2]),
    new THREE.Vector3(e[4], e[5], e[6]),
    new THREE.Vector3(e[8], e[9], e[10]),
  ];
}

function partObb(part: EditorPart, center: THREE.Vector3, yaw = 0, pivot?: RigVec3): Obb {
  let position = center.clone();
  const quat = partQuat(part);
  if (pivot && Math.abs(yaw) > 1e-6) {
    const dx = center.x - pivot[0];
    const dz = center.z - pivot[2];
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    position = new THREE.Vector3(
      pivot[0] + dx * cos + dz * sin,
      center.y,
      pivot[2] - dx * sin + dz * cos,
    );
    quat.premultiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw));
  }
  return { center: position, half: partHalf(part), axes: axesOf(quat) };
}

/** True when two oriented boxes overlap by more than `tolerance` metres. */
function obbOverlap(a: Obb, b: Obb, tolerance = 0.015): boolean {
  const t = b.center.clone().sub(a.center);
  const separated = (axis: THREE.Vector3): boolean => {
    const length = axis.length();
    if (length < 1e-6) return false;
    const n = axis.clone().divideScalar(length);
    const distance = Math.abs(t.dot(n));
    let ra = 0;
    let rb = 0;
    for (let i = 0; i < 3; i++) {
      ra += Math.abs(a.axes[i].dot(n)) * a.half.getComponent(i);
      rb += Math.abs(b.axes[i].dot(n)) * b.half.getComponent(i);
    }
    return distance > ra + rb - tolerance;
  };
  for (const axis of a.axes) if (separated(axis)) return false;
  for (const axis of b.axes) if (separated(axis)) return false;
  for (const axisA of a.axes) {
    for (const axisB of b.axes) {
      if (separated(axisA.clone().cross(axisB))) return false;
    }
  }
  return true;
}

function rigidAabb(part: EditorPart, offset: THREE.Vector3): THREE.Box3 | null {
  const half = partHalf(part);
  const quat = partQuat(part);
  const box = new THREE.Box3();
  for (const copy of partCopies(part)) {
    const center = copy.add(offset);
    for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
      const corner = new THREE.Vector3(half.x * x, half.y * y, half.z * z)
        .applyQuaternion(quat)
        .add(center);
      box.expandByPoint(corner);
    }
  }
  return box.isEmpty() ? null : box;
}

/** Where one editable group sits in model space, used by the ground check. */
function groupOffsets(model: EditorModel, group: EditorGroup, rig: ModelRigOverride): THREE.Vector3[] {
  if (!model.id.startsWith('vehicle-')) return [new THREE.Vector3()];
  if (group.key === 'crew' && group.previewPlacements) {
    return group.previewPlacements.map(at => new THREE.Vector3(at[0], at[1], at[2]));
  }
  const tree = model.jointTreeFor?.(rig);
  if (tree) {
    const world = jointWorldPivots(tree);
    const ordered = orderedJoints(tree);
    if (group.key === 'wheelTire' || group.key === 'wheelHub') {
      const wheels = ordered
        .filter(joint => /^wheel\d+$/.test(joint.name))
        .map(joint => world[joint.name])
        .filter((at): at is RigVec3 => Boolean(at));
      if (wheels.length > 0) return wheels.map(at => new THREE.Vector3(at[0], at[1], at[2]));
    }
    const joint = ordered.find(item => item.group === group.key && item.pivotEditable !== false)
      ?? ordered.find(item => item.group === group.key);
    const at = joint ? world[joint.name] : undefined;
    if (at) return [new THREE.Vector3(at[0], at[1], at[2])];
  }
  const layout = vehicleJointLayout(mergeVehicleRig(rig, model.rigDefaults ?? {}));
  if (group.key === 'turret') return [new THREE.Vector3(...layout.turret)];
  if (group.key === 'gun') return [new THREE.Vector3(...layout.gun)];
  if (group.key === 'mgMount') return [new THREE.Vector3(...layout.mgMount)];
  if (group.key === 'wheelTire' || group.key === 'wheelHub') {
    return layout.wheels.map(at => new THREE.Vector3(at[0], at[1], at[2]));
  }
  return [new THREE.Vector3()];
}


/** Compare the muzzle with the actual moving geometry. The source muzzle sets
 *  the expected barrel direction; the frontmost moving face is the barrel tip.
 *  Works for single long parts and for models split into many voxels. */
function muzzleProblem(moving: EditorPart[], muzzle: RigVec3, refMuzzle: RigVec3 | undefined): string | null {
  if (!refMuzzle) return null;
  const points: THREE.Vector3[] = [];
  const centerSum = new THREE.Vector3();
  let centerCount = 0;
  for (const part of moving) {
    if (!part || typeof part !== 'object') continue;
    const half = partHalf(part);
    const quat = partQuat(part);
    for (const copy of partCopies(part)) {
      centerSum.add(copy);
      centerCount++;
      for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
        points.push(new THREE.Vector3(half.x * x, half.y * y, half.z * z)
          .applyQuaternion(quat)
          .add(copy));
      }
    }
  }
  if (points.length === 0 || centerCount === 0) return null;
  const centroid = centerSum.divideScalar(centerCount);
  const ref = new THREE.Vector3(refMuzzle[0], refMuzzle[1], refMuzzle[2]);
  const axis = ref.clone().sub(centroid);
  if (axis.lengthSq() < 1e-6) return null;
  axis.normalize();
  let maxProj = -Infinity;
  for (const point of points) {
    maxProj = Math.max(maxProj, point.clone().sub(centroid).dot(axis));
  }
  const target = new THREE.Vector3(muzzle[0], muzzle[1], muzzle[2]);
  const gap = maxProj - target.clone().sub(centroid).dot(axis);
  if (gap > 0.18) return 'Muzzle is behind the barrel tip (inside the barrel).';
  if (gap < -0.14) return `Muzzle is ${fmt(-gap)} m past the barrel tip.`;
  const slice: THREE.Vector3[] = [];
  for (const point of points) {
    if (point.clone().sub(centroid).dot(axis) >= maxProj - 0.55) slice.push(point);
  }
  if (slice.length === 0) return null;
  const tipCenter = new THREE.Vector3();
  for (const point of slice) tipCenter.add(point);
  tipCenter.divideScalar(slice.length);
  const delta = target.clone().sub(tipCenter);
  const perp = delta.clone().sub(axis.clone().multiplyScalar(delta.dot(axis))).length();
  if (perp > 0.12) return `Muzzle is ${fmt(perp)} m off the barrel centre line.`;
  return null;
}

/** Live editor checks for the active group. Each string is one visible warning. */
export function validateEditorModel(
  model: EditorModel,
  group: EditorGroup,
  parts: EditorPart[],
  rig: ModelRigOverride,
): string[] {
  const warnings: string[] = [];
  const kind = model.id.startsWith('structure-') ? model.id.slice('structure-'.length) as EmplacementKind : null;
  const armed = kind !== null && MANNED_EMPLACEMENTS.includes(kind);
  const offsets = groupOffsets(model, group, rig);
  const jointTree = model.jointTreeFor?.(rig);
  if (jointTree) {
    for (const problem of validateJointTree(jointTree).slice(0, 3)) {
      warnings.push(`Joint tree: ${problem}`);
    }
  }

  const groundTolerance = model.id === 'workshop' ? -0.2 : -0.06;
  if (group.groundSnap !== false) {
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part || typeof part !== 'object') continue;
      let lowest = Infinity;
      for (const offset of offsets) {
        const box = rigidAabb(part, offset);
        if (box) lowest = Math.min(lowest, box.min.y);
      }
      if (lowest < groundTolerance) {
        warnings.push(`${partLabel(part, i)} is below the ground (y = ${fmt(lowest)}).`);
        break;
      }
    }
  }

  if (armed && kind) {
    const moving = parts.map((part, index) => ({ part, index })).filter(item => item.part?.pivot === true);
    const fixed = parts.map((part, index) => ({ part, index })).filter(item => item.part && item.part.pivot !== true);
    // Only fixed gun-metal parts are checked for a turn collision. Team-paint
    // base plates and pintles are allowed to sit under the turning gun.
    const fixedGun = fixed.filter(item => item.part.role === 'gun');
    const resolved = mergeStructureRig(rig, {
      pivot: model.rigDefaults?.pivot ?? [0, 0, 0],
      muzzle: model.rigDefaults?.muzzle,
    });
    const gunJoint = jointTree ? jointByName(jointTree, STRUCTURE_GUN_JOINT) : undefined;
    const treePivot = jointTree ? jointWorldPivots(jointTree)[STRUCTURE_GUN_JOINT] : undefined;
    const pivot = treePivot ?? resolved.pivot;
    const muzzle = resolved.muzzle;

    if (moving.length === 0) {
      warnings.push('No part turns with aim. Turn on Turns with aim for the gun parts.');
    }

    // The gunner stands at the build origin. Only fixed parts around the torso
    // are checked: the moving gun is allowed to sit at the pivot.
    const gunner: Obb = {
      center: new THREE.Vector3(0, 1.3, 0),
      half: new THREE.Vector3(0.24, 0.75, 0.22),
      axes: [
        new THREE.Vector3(1, 0, 0),
        new THREE.Vector3(0, 1, 0),
        new THREE.Vector3(0, 0, 1),
      ],
    };
    for (const { part, index } of fixed) {
      if (!part || typeof part !== 'object') continue;
      for (const copy of partCopies(part)) {
        if (obbOverlap(gunner, partObb(part, copy), 0.02)) {
          warnings.push(`Fixed part ${partLabel(part, index)} overlaps the gunner at [0, 0, 0].`);
          break;
        }
      }
      if (warnings.some(text => text.includes('overlaps the gunner'))) break;
    }

    const arc = gunJoint?.limits
      ? gunJoint.limits.max - gunJoint.limits.min
      : EMPLACEMENTS[kind].arc;
    const halfArc = Math.max(0, arc) / 2;
    if (moving.length > 0 && fixedGun.length > 0) {
      const samples = 9;
      let collision: string | null = null;
      for (let s = 0; s < samples && !collision; s++) {
        const yaw = -halfArc + (arc * s) / Math.max(1, samples - 1);
        for (const move of moving) {
          if (!move.part || typeof move.part !== 'object') continue;
          for (const copy of partCopies(move.part)) {
            const movingBox = partObb(move.part, copy, yaw, pivot);
            for (const stay of fixedGun) {
              if (!stay.part || typeof stay.part !== 'object') continue;
              for (const stayCopy of partCopies(stay.part)) {
                if (!obbOverlap(movingBox, partObb(stay.part, stayCopy))) continue;
                const deg = Math.round((yaw * 180 / Math.PI) * 10) / 10;
                collision = `Moving part ${partLabel(move.part, move.index)} hits fixed part ${partLabel(stay.part, stay.index)} at ${deg}° turn.`;
                break;
              }
              if (collision) break;
            }
            if (collision) break;
          }
          if (collision) break;
        }
      }
      if (collision) warnings.push(collision);
    }

    if (!muzzle) {
      warnings.push('Muzzle point is missing. Add muzzle coordinates.');
    } else if (moving.length > 0) {
      const problem = muzzleProblem(
        moving.map(item => item.part).filter(Boolean),
        muzzle,
        model.rigDefaults?.muzzle,
      );
      if (problem) warnings.push(problem);
    }
  }

  return warnings;
}

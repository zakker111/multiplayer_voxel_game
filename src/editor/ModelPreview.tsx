import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { geometryKey, geometryOf, type GeometrySpec } from '../game/models/kit';
import { BODY_MODEL } from '../game/models/body';
import { CREW_MODEL, VEHICLE_MODELS } from '../game/models/vehicles';
import { STRUCTURE_MODELS } from '../game/models/structures';
import {
  STRUCTURE_GUN_JOINT,
  applyJointAim,
  jointAimControls,
  jointByName,
  jointNodeName,
  jointWorldPivots,
  orderedJoints,
  resolveStructureRig,
  structureAimTransform,
  structureJointTree,
  structureMuzzleDirection,
  structureMuzzlePosition,
  structurePartPose,
  vehicleJointTree,
  vehicleRigFromJointTree,
  type JointDef,
  type JointTree,
  type StructureRig,
  type VehicleRig,
} from '../game/models/rig';
import {
  resolvePartColor,
  type EditorGroup,
  type EditorOccupant,
  type EditorPart,
  type EditorTeam,
} from './modelCatalog';
import { MANNED_EMPLACEMENTS, type EmplacementKind, type VehicleKind } from '../shared/types';
import type { ModelRigOverride, RigVec3 } from '../game/modelOverrides';

export interface PreviewContextGroup {
  group: EditorGroup;
  parts: EditorPart[];
}

interface ModelPreviewProps {
  modelId: string;
  group: EditorGroup;
  parts: EditorPart[];
  team: EditorTeam;
  selectedIndex: number | null;
  snapStep: number;
  onSelect: (index: number) => void;
  onMove: (index: number, localAt: [number, number, number]) => void;
  /** Clicking a voxel in another group switches to that group and selects it. */
  onPickContext?: (groupKey: string, index: number) => void;
  /** Other groups drawn around the active group (e.g. tank turret and cannon). */
  context?: PreviewContextGroup[];
  /** Where a player or bot stands/sits on this model. */
  occupants?: EditorOccupant[];
  /** Show the translucent occupancy figures (gun, mortar and vehicle seats). */
  showOccupancy?: boolean;
  /** Editable pivot and muzzle values for the model. */
  rig?: ModelRigOverride;
  /** Draw pivot markers, aim axes, range ghosts and highlight moving parts. */
  showPivot?: boolean;
  /** Aim test angles in radians. Omit when this model has no aim test. */
  aim?: PreviewAim;
  /** Point focused by the Centre pivot button. */
  centerOn?: [number, number, number];
}

export interface PreviewAim {
  /** Joint aim angles in radians, keyed by joint name. */
  angles: Record<string, number>;
  showGhosts: boolean;
}

interface ResolvedPreviewRig {
  structure?: StructureRig;
  vehicle?: VehicleRig;
  jointTree?: JointTree;
}

/** Resolve the live editor rig through the same joint trees the game uses. */
function resolvePreviewRig(modelId: string, rig: ModelRigOverride | undefined): ResolvedPreviewRig {
  if (modelId.startsWith('structure-')) {
    const kind = modelId.slice('structure-'.length) as EmplacementKind;
    if (!MANNED_EMPLACEMENTS.includes(kind)) return {};
    const structure = resolveStructureRig(kind, STRUCTURE_MODELS[kind]?.muzzle, rig);
    return { structure, jointTree: structureJointTree(kind, rig) };
  }
  if (modelId.startsWith('vehicle-')) {
    const kind = modelId.slice('vehicle-'.length) as VehicleKind;
    const base = VEHICLE_MODELS[kind];
    if (!base) return {};
    const jointTree = vehicleJointTree(kind, base, rig);
    return { vehicle: vehicleRigFromJointTree(jointTree), jointTree };
  }
  return {};
}

const HIGHLIGHT_EMISSIVE = new THREE.Color(0x38bdf8);
const PIVOT_EMISSIVE = new THREE.Color(0xf59e0b);
const NO_EMISSIVE = new THREE.Color(0x000000);
const EMPTY_CONTEXT: PreviewContextGroup[] = [];
type PreviewFinish = 'normal' | 'highlight' | 'pivot' | 'dim';

/** Geometry and paints are shared by every preview rebuild: a drag or a colour
 *  change never allocates a new material, and equal voxels share one geometry. */
const geometryCache = new Map<string, THREE.BufferGeometry>();
const materialCache = new Map<string, THREE.MeshStandardMaterial>();
const ghostMaterialCache = new Map<EditorTeam, THREE.MeshBasicMaterial>();
const GHOST_BOX = new THREE.BoxGeometry(1, 1, 1);

function previewGeometry(part: EditorPart): THREE.BufferGeometry | null {
  try {
    const spec = part as GeometrySpec;
    const key = `${part.shape}:${geometryKey(spec)}`;
    let geometry = geometryCache.get(key);
    if (!geometry) {
      geometry = geometryOf(spec);
      geometryCache.set(key, geometry);
    }
    return geometry;
  } catch {
    return null;
  }
}

function previewMaterial(color: number, metallic: boolean, finish: PreviewFinish): THREE.MeshStandardMaterial {
  const key = `${color}:${metallic ? 1 : 0}:${finish}`;
  let material = materialCache.get(key);
  if (!material) {
    const shownColor = finish === 'dim'
      ? new THREE.Color(color).multiplyScalar(0.42).getHex()
      : color;
    material = new THREE.MeshStandardMaterial({
      color: shownColor,
      roughness: metallic ? 0.5 : 0.78,
      metalness: metallic ? 0.35 : 0.04,
      emissive: finish === 'highlight' ? HIGHLIGHT_EMISSIVE : finish === 'pivot' ? PIVOT_EMISSIVE : NO_EMISSIVE,
      emissiveIntensity: finish === 'highlight' ? 0.45 : finish === 'pivot' ? 0.35 : 0,
      flatShading: true,
    });
    materialCache.set(key, material);
  }
  return material;
}

function ghostMaterial(team: EditorTeam): THREE.MeshBasicMaterial {
  let material = ghostMaterialCache.get(team);
  if (!material) {
    material = new THREE.MeshBasicMaterial({
      color: team === 'blue' ? 0x7dd3fc : 0xfca5a5,
      transparent: true,
      opacity: 0.34,
      depthTest: false,
      depthWrite: false,
    });
    ghostMaterialCache.set(team, material);
  }
  return material;
}

interface MoveDrag {
  pointerId: number;
  index: number;
  parent: THREE.Object3D;
  plane: THREE.Plane;
  startWorld: THREE.Vector3;
  startHit: THREE.Vector3;
  startX: number;
  startY: number;
  mode: 'ground' | 'up';
  last: [number, number, number];
}

function makeGrid(step: number): THREE.GridHelper {
  const divisions = Math.max(8, Math.min(160, Math.round(8 / Math.max(0.04, step))));
  const grid = new THREE.GridHelper(8, divisions, 0x334155, 0x1e293b);
  grid.position.y = -0.001;
  return grid;
}

interface ViewState {
  yaw: number;
  pitch: number;
  radius: number;
  target: THREE.Vector3;
}

interface BuiltCopy {
  holder: THREE.Group;
  meshes: THREE.Mesh[];
  normalMat: THREE.MeshStandardMaterial;
  highlightMat: THREE.MeshStandardMaterial;
}

/** All copies (placements) of one active part, for fast transform/highlight updates. */
interface BuiltEntry {
  holders: THREE.Group[];
  meshes: THREE.Mesh[];
  normalMat: THREE.MeshStandardMaterial | null;
  highlightMat: THREE.MeshStandardMaterial | null;
}

function groupMoves(modelId: string, group: EditorGroup): boolean {
  if (!modelId.startsWith('vehicle-')) return false;
  return group.key === 'turret' || group.key === 'gun' || group.key === 'mgMount'
    || group.key === 'wheelTire' || group.key === 'wheelHub';
}

function partMoves(modelId: string, group: EditorGroup, part: EditorPart): boolean {
  if (group.extras === 'structure') return part.pivot === true;
  if (modelId.startsWith('vehicle-')) return groupMoves(modelId, group);
  return false;
}

function buildPreviewContent(
  root: THREE.Group,
  group: EditorGroup,
  parts: EditorPart[],
  team: EditorTeam,
  selectedIndex: number | null,
  selectable = true,
  highlightPivot = false,
  modelId = '',
): (BuiltCopy | null)[] {
  const result: (BuiltCopy | null)[] = [];
  const named = new Map<string, THREE.Group>();
  const holders: (THREE.Group | null)[] = [];

  parts.forEach((part, index) => {
    if (!part || typeof part !== 'object' || typeof part.shape !== 'string') {
      holders.push(null);
      result.push(null);
      return;
    }
    const geometry = previewGeometry(part);
    if (!geometry) {
      holders.push(null);
      result.push(null);
      return;
    }
    const color = resolvePartColor(part, team, group);
    const metallic = typeof part.mat === 'string'
      && !['wood', 'woodDark', 'toolWood', 'paint'].includes(part.mat)
      && part.material !== 'tire';
    const finish: PreviewFinish = highlightPivot
      ? (partMoves(modelId, group, part) ? 'pivot' : 'dim')
      : 'normal';
    const isSelected = selectable && index === selectedIndex;
    const normalMat = previewMaterial(color, metallic, finish);
    const highlightMat = selectable ? previewMaterial(color, metallic, 'highlight') : normalMat;
    const holder = new THREE.Group();
    const at = Array.isArray(part.at) ? part.at : [0, 0, 0];
    holder.position.set(Number(at[0]) || 0, Number(at[1]) || 0, Number(at[2]) || 0);
    if (Array.isArray(part.rot)) {
      holder.rotation.set(Number(part.rot[0]) || 0, Number(part.rot[1]) || 0, Number(part.rot[2]) || 0);
    }

    const repeatCount = Math.max(1, Math.min(32, Math.round(Number(part.repeat?.count) || 1)));
    const step = Array.isArray(part.repeat?.step) ? part.repeat.step : [0, 0, 0];
    const meshes: THREE.Mesh[] = [];
    for (let copy = 0; copy < repeatCount; copy++) {
      const mesh = new THREE.Mesh(geometry, isSelected ? highlightMat : normalMat);
      mesh.position.set(
        (Number(step[0]) || 0) * copy,
        (Number(step[1]) || 0) * copy,
        (Number(step[2]) || 0) * copy,
      );
      mesh.userData.partIndex = index;
      if (!selectable) mesh.userData.contextGroupKey = group.key;
      holder.add(mesh);
      meshes.push(mesh);
    }
    holders.push(holder);
    if (typeof part.name === 'string') named.set(part.name, holder);
    result.push({ holder, meshes, normalMat, highlightMat });
  });

  parts.forEach((part, index) => {
    const holder = holders[index];
    if (!holder) return;
    const parent = typeof part?.attach === 'string' ? named.get(part.attach) : undefined;
    if (parent && parent !== holder) parent.add(holder);
    else root.add(holder);
  });
  return result;
}

/** Scene nodes keyed by joint node name (shared nodes appear once). */
type BuiltRigNodes = Record<string, THREE.Group>;

interface BuiltPreview {
  entries: BuiltEntry[];
  rigNodes: BuiltRigNodes;
}

/** Draw the active group together with the other groups around it, in place.
 *  Returns the active part entries the fast update path can move in place. */
function buildAssembledPreview(
  content: THREE.Group,
  activeGroup: EditorGroup,
  activeParts: EditorPart[],
  context: PreviewContextGroup[],
  team: EditorTeam,
  selectedIndex: number | null,
  resolvedRig: ResolvedPreviewRig,
  highlightPivot = false,
  modelId = '',
): BuiltPreview {
  const entries = [
    { group: activeGroup, parts: activeParts, selectable: true },
    ...context.map(item => ({ group: item.group, parts: item.parts, selectable: false })),
  ];
  const vehicleTree = resolvedRig.vehicle ? resolvedRig.jointTree : undefined;
  const jointForGroup = new Map<string, JointDef>();
  if (vehicleTree) {
    for (const joint of orderedJoints(vehicleTree)) {
      if (!joint.group || jointForGroup.has(joint.group)) continue;
      jointForGroup.set(joint.group, joint);
    }
  }
  const groupParents = new Map<string, string | undefined>();
  for (const entry of entries) {
    const joint = jointForGroup.get(entry.group.key);
    if (joint) {
      const parentJoint = joint.parent && vehicleTree ? jointByName(vehicleTree, joint.parent) : undefined;
      groupParents.set(entry.group.key, parentJoint?.group);
    } else {
      groupParents.set(entry.group.key, entry.group.previewParent);
    }
  }
  const holders = new Map<string, THREE.Group[]>();
  for (const entry of entries) {
    const list: THREE.Group[] = [];
    const isWheelGroup = entry.group.key === 'wheelTire' || entry.group.key === 'wheelHub';
    const joint = jointForGroup.get(entry.group.key);
    const placements = isWheelGroup
      ? (resolvedRig.vehicle?.wheels ?? entry.group.previewPlacements)
      : entry.group.previewPlacements;
    if (placements && placements.length > 0) {
      for (const at of placements) {
        const holder = new THREE.Group();
        holder.position.set(at[0], at[1], at[2]);
        list.push(holder);
      }
    } else {
      const holder = new THREE.Group();
      const at = joint?.pivot ?? entry.group.previewAt;
      if (at) holder.position.set(at[0], at[1], at[2]);
      list.push(holder);
    }
    holders.set(entry.group.key, list);
  }
  const rigNodes: BuiltRigNodes = {};
  if (vehicleTree) {
    for (const joint of orderedJoints(vehicleTree)) {
      const nodeName = jointNodeName(joint);
      if (rigNodes[nodeName]) continue;
      const holder = (joint.group ? holders.get(joint.group)?.[0] : undefined)
        ?? holders.get(nodeName)?.[0];
      if (holder) rigNodes[nodeName] = holder;
    }
  }
  const activeEntries: BuiltEntry[] = activeParts.map(() => ({
    holders: [], meshes: [], normalMat: null, highlightMat: null,
  }));
  for (const entry of entries) {
    const list = holders.get(entry.group.key) ?? [];
    const parentKey = groupParents.get(entry.group.key);
    const parent = parentKey ? holders.get(parentKey)?.[0] : undefined;
    for (const holder of list) {
      (parent ?? content).add(holder);
      const built = buildPreviewContent(
        holder,
        entry.group,
        entry.parts,
        team,
        entry.selectable ? selectedIndex : null,
        entry.selectable,
        highlightPivot,
        modelId,
      );
      if (!entry.selectable) continue;
      for (let i = 0; i < built.length; i++) {
        const copy = built[i];
        const target = activeEntries[i];
        if (!copy || !target) continue;
        target.holders.push(copy.holder);
        for (const mesh of copy.meshes) target.meshes.push(mesh);
        target.normalMat = copy.normalMat;
        target.highlightMat = copy.highlightMat;
      }
    }
  }
  return { entries: activeEntries, rigNodes };
}

/** Everything that needs a mesh rebuild when it changes; positions (`at`),
 *  rotations and the selection are handled by the fast in-place path. */
function layoutSignature(
  modelId: string,
  group: EditorGroup,
  parts: EditorPart[],
  team: EditorTeam,
  contextSignature: string,
  stateSignature: string,
): string {
  const partKeys: string[] = [];
  for (const part of parts) {
    if (!part || typeof part !== 'object') {
      partKeys.push(String(part));
      continue;
    }
    const { at: _at, rot: _rot, ...rest } = part;
    partKeys.push(JSON.stringify(rest));
  }
  return `${modelId}#${group.key}#${team}#${partKeys.join('|')}#${contextSignature}#${stateSignature}`;
}

function buildOccupancy(overlay: THREE.Group, occupants: EditorOccupant[], team: EditorTeam): void {
  while (overlay.children.length > 0) overlay.remove(overlay.children[0]);
  if (occupants.length === 0) return;
  const material = ghostMaterial(team);
  for (const occupant of occupants) {
    const holder = new THREE.Group();
    holder.position.set(occupant.at[0], occupant.at[1], occupant.at[2]);
    const model = occupant.pose === 'seat' ? CREW_MODEL : BODY_MODEL;
    for (const part of model) {
      if (!part || part.shape !== 'box') continue;
      const size = Array.isArray(part.size) ? part.size : [0.25, 0.25, 0.25];
      const at = Array.isArray(part.at) ? part.at : [0, 0, 0];
      const mesh = new THREE.Mesh(GHOST_BOX, material);
      mesh.position.set(Number(at[0]) || 0, Number(at[1]) || 0, Number(at[2]) || 0);
      if (Array.isArray(part.rot)) {
        mesh.rotation.set(Number(part.rot[0]) || 0, Number(part.rot[1]) || 0, Number(part.rot[2]) || 0);
      }
      mesh.scale.set(
        Math.max(0.01, Math.abs(Number(size[0]) || 0.25)),
        Math.max(0.01, Math.abs(Number(size[1]) || 0.25)),
        Math.max(0.01, Math.abs(Number(size[2]) || 0.25)),
      );
      mesh.renderOrder = 999;
      holder.add(mesh);
    }
    overlay.add(holder);
  }
}


/* --------------------------------------------------------------------------
 * Guide overlay: pivot markers, aim axes, muzzle marker, range ghosts
 * ------------------------------------------------------------------------ */

const GUIDE_SPHERE = new THREE.SphereGeometry(0.055, 12, 8);
const GUIDE_RING = new THREE.TorusGeometry(0.3, 0.014, 6, 28);
const GUIDE_CONE = new THREE.ConeGeometry(0.065, 0.16, 10);
const guideMaterialCache = new Map<string, THREE.MeshBasicMaterial>();
const guideLineCache = new Map<string, THREE.LineBasicMaterial>();
const RANGE_GHOST_MATERIAL = new THREE.MeshBasicMaterial({
  color: 0xfbbf24,
  transparent: true,
  opacity: 0.16,
  depthWrite: false,
});
const Y_AXIS = new THREE.Vector3(0, 1, 0);

function guideMaterial(color: number, opacity = 1): THREE.MeshBasicMaterial {
  const key = `${color}:${opacity}`;
  let material = guideMaterialCache.get(key);
  if (!material) {
    material = new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity,
      depthTest: false,
      depthWrite: false,
    });
    guideMaterialCache.set(key, material);
  }
  return material;
}

function guideLineMaterial(color: number, opacity = 1): THREE.LineBasicMaterial {
  const key = `${color}:${opacity}`;
  let material = guideLineCache.get(key);
  if (!material) {
    material = new THREE.LineBasicMaterial({
      color,
      transparent: true,
      opacity,
      depthTest: false,
      depthWrite: false,
    });
    guideLineCache.set(key, material);
  }
  return material;
}

interface PreviewMarker {
  label: string;
  at: RigVec3;
  kind: 'pivot' | 'muzzle' | 'joint';
  axis?: 'x' | 'y' | 'z';
  front?: boolean;
  direction?: RigVec3;
  /** Label stack level; null keeps the marker order. */
  level?: number;
}

interface MarkerLabelItem {
  at: THREE.Vector3;
  el: HTMLDivElement;
}

const coordText = (value: RigVec3): string =>
  `[${value.map(item => Math.round(item * 100) / 100).join(', ')}]`;
function collectMarkers(
  modelId: string,
  resolvedRig: ResolvedPreviewRig,
  parts: EditorPart[],
  aim: PreviewAim | undefined,
): PreviewMarker[] {
  const markers: PreviewMarker[] = [];
  if (modelId.startsWith('structure-')) {
    const rig = resolvedRig.structure;
    if (!rig) return markers;
    const yaw = aim?.angles?.[STRUCTURE_GUN_JOINT] ?? 0;
    markers.push({
      label: `Pivot ${coordText(rig.pivot)}`,
      at: rig.pivot,
      kind: 'pivot',
      axis: 'y',
      front: true,
    });
    const muzzle = structureMuzzlePosition(rig, yaw);
    if (muzzle) {
      markers.push({
        label: `Muzzle ${coordText(muzzle)}`,
        at: muzzle,
        kind: 'muzzle',
        direction: structureMuzzleDirection(rig, yaw),
      });
    }
    return markers;
  }
  if (modelId.startsWith('vehicle-')) {
    const tree = resolvedRig.jointTree;
    if (!tree) return markers;
    const world = jointWorldPivots(tree);
    const ordered = orderedJoints(tree);
    ordered.forEach((joint, index) => {
      if (joint.pivotEditable === false) return;
      const at = world[joint.name];
      if (!at) return;
      markers.push({
        label: `${joint.label ?? joint.name} ${coordText(at)}`,
        at,
        kind: 'pivot',
        axis: joint.axis,
        front: joint.axis === 'y' && !joint.parent,
        ...(index < 4 ? { level: index } : {}),
      });
    });
    return markers;
  }
  if (modelId === 'body') {
    const seen = new Set<string>();
    for (const part of parts) {
      const pivot = Array.isArray(part?.pivot) && part.pivot.length === 3
        ? part.pivot.map(Number) as RigVec3
        : null;
      if (!pivot || !pivot.every(Number.isFinite)) continue;
      const label = typeof part.group === 'string' && part.group
        ? part.group
        : typeof part.name === 'string' && part.name ? part.name : 'Joint';
      const key = `${label}:${pivot.map(item => Math.round(item * 100)).join(',')}`;
      if (seen.has(key)) continue;
      seen.add(key);
      markers.push({
        label: `${label} ${coordText(pivot)}`,
        at: pivot,
        kind: 'joint',
      });
    }
  }
  return markers;
}

function addGuideArrow(
  guides: THREE.Group,
  start: THREE.Vector3,
  direction: THREE.Vector3,
  length: number,
  color: number,
): void {
  const dir = direction.clone().normalize();
  const end = start.clone().addScaledVector(dir, length);
  const geometry = new THREE.BufferGeometry().setFromPoints([start.clone(), end]);
  const line = new THREE.Line(geometry, guideLineMaterial(color, 0.9));
  line.renderOrder = 999;
  guides.add(line);
  const cone = new THREE.Mesh(GUIDE_CONE, guideMaterial(color, 0.95));
  cone.position.copy(end);
  cone.quaternion.setFromUnitVectors(Y_AXIS, dir);
  cone.renderOrder = 1000;
  guides.add(cone);
}

function addGhostPart(
  parent: THREE.Object3D,
  part: EditorPart,
  transform?: (center: THREE.Vector3, quat: THREE.Quaternion) => { center: THREE.Vector3; quat: THREE.Quaternion },
): void {
  const geometry = previewGeometry(part);
  if (!geometry) return;
  const at = Array.isArray(part.at) ? part.at : [0, 0, 0];
  const rot = Array.isArray(part.rot) ? part.rot : [0, 0, 0];
  const baseCenter = new THREE.Vector3(Number(at[0]) || 0, Number(at[1]) || 0, Number(at[2]) || 0);
  const baseQuat = new THREE.Quaternion().setFromEuler(new THREE.Euler(
    Number(rot[0]) || 0,
    Number(rot[1]) || 0,
    Number(rot[2]) || 0,
  ));
  const repeatCount = Math.max(1, Math.min(32, Math.round(Number(part.repeat?.count) || 1)));
  const step = Array.isArray(part.repeat?.step) ? part.repeat.step : [0, 0, 0];
  for (let copy = 0; copy < repeatCount; copy++) {
    const center = baseCenter.clone().add(new THREE.Vector3(
      (Number(step[0]) || 0) * copy,
      (Number(step[1]) || 0) * copy,
      (Number(step[2]) || 0) * copy,
    ));
    const quat = baseQuat.clone();
    const placed = transform ? transform(center, quat) : { center, quat };
    const mesh = new THREE.Mesh(geometry, RANGE_GHOST_MATERIAL);
    mesh.position.copy(placed.center);
    mesh.quaternion.copy(placed.quat);
    mesh.renderOrder = 10;
    parent.add(mesh);
  }
}

function addGhostStructure(
  guides: THREE.Group,
  movingParts: EditorPart[],
  rig: StructureRig,
  yaw: number,
): void {
  for (const part of movingParts) {
    addGhostPart(guides, part, (center, quat) => {
      const pose = structureAimTransform([center.x, center.y, center.z], quat, rig, yaw);
      return { center: new THREE.Vector3(...pose.position), quat: pose.quaternion };
    });
  }
}

/** One translucent vehicle copy posed by the shared joint tree. */
function addJointTreeGhost(
  guides: THREE.Group,
  tree: JointTree,
  byGroup: Map<string, EditorPart[]>,
  angles: Record<string, number>,
): void {
  const ghost = new THREE.Group();
  const nodes: Record<string, THREE.Group> = {};
  const groupNode = new Map<string, THREE.Group>();
  const ordered = orderedJoints(tree);
  const byName = new Map(ordered.map(joint => [joint.name, joint]));
  for (const joint of ordered) {
    const nodeName = jointNodeName(joint);
    if (nodes[nodeName]) {
      if (joint.group && !groupNode.has(joint.group)) groupNode.set(joint.group, nodes[nodeName]);
      continue;
    }
    const node = new THREE.Group();
    node.position.set(joint.pivot[0], joint.pivot[1], joint.pivot[2]);
    const parentJoint = joint.parent ? byName.get(joint.parent) : undefined;
    const parentNode = parentJoint ? (nodes[jointNodeName(parentJoint)] ?? ghost) : ghost;
    parentNode.add(node);
    nodes[nodeName] = node;
    if (joint.group && !groupNode.has(joint.group)) groupNode.set(joint.group, node);
  }
  for (const [groupKey, node] of groupNode) {
    for (const part of byGroup.get(groupKey) ?? []) addGhostPart(node, part);
  }
  applyJointAim(tree, nodes, angles);
  guides.add(ghost);
}

function rebuildGuides(
  guides: THREE.Group,
  labelsRoot: HTMLElement | null,
  modelId: string,
  group: EditorGroup,
  parts: EditorPart[],
  context: PreviewContextGroup[],
  resolvedRig: ResolvedPreviewRig,
  aim: PreviewAim | undefined,
  showPivot: boolean,
): MarkerLabelItem[] {
  while (guides.children.length > 0) {
    const child = guides.children[0];
    guides.remove(child);
    child.traverse(object => {
      const line = object as THREE.Line;
      if (line.isLine || (object as THREE.LineSegments).isLineSegments) line.geometry?.dispose();
    });
  }
  if (labelsRoot) {
    while (labelsRoot.firstChild) labelsRoot.removeChild(labelsRoot.firstChild);
  }
  const items: MarkerLabelItem[] = [];
  if (!showPivot) return items;

  const markers = collectMarkers(modelId, resolvedRig, parts, aim);
  const structurePivotMarker = markers.find(item => item.kind === 'pivot');
  const structureMuzzleMarker = markers.find(item => item.kind === 'muzzle');
  if (structurePivotMarker && structureMuzzleMarker) {
    const from = new THREE.Vector3(...structurePivotMarker.at);
    const to = new THREE.Vector3(...structureMuzzleMarker.at);
    const geometry = new THREE.BufferGeometry().setFromPoints([from, to]);
    const line = new THREE.Line(geometry, guideLineMaterial(0xff4d6d, 0.55));
    line.renderOrder = 998;
    guides.add(line);
  }

  for (let markerIndex = 0; markerIndex < markers.length; markerIndex++) {
    const marker = markers[markerIndex];
    const at = new THREE.Vector3(...marker.at);
    const isMuzzle = marker.kind === 'muzzle';
    const color = isMuzzle ? 0xff4d6d : 0xfbbf24;
    const sphere = new THREE.Mesh(GUIDE_SPHERE, guideMaterial(color, 1));
    sphere.position.copy(at);
    sphere.scale.setScalar(isMuzzle ? 0.8 : 1);
    sphere.renderOrder = 1001;
    guides.add(sphere);

    if (marker.axis) {
      const ring = new THREE.Mesh(GUIDE_RING, guideMaterial(0xfbbf24, 0.8));
      ring.position.copy(at);
      if (marker.axis === 'y') ring.rotation.x = Math.PI / 2;
      else if (marker.axis === 'x') ring.rotation.y = Math.PI / 2;
      ring.renderOrder = 997;
      guides.add(ring);

      if (marker.axis === 'y') addGuideArrow(guides, at, new THREE.Vector3(0, 1, 0), 0.55, 0x38bdf8);
      else if (marker.axis === 'x') addGuideArrow(guides, at, new THREE.Vector3(1, 0, 0), 0.4, 0xf97316);
      else addGuideArrow(guides, at, new THREE.Vector3(0, 0, 1), 0.4, 0x22c55e);
    }
    if (marker.front) addGuideArrow(guides, at, new THREE.Vector3(0, 0, -1), 0.55, 0x22c55e);
    if (marker.kind === 'muzzle' && marker.direction) {
      addGuideArrow(guides, at, new THREE.Vector3(...marker.direction), 0.55, 0xff4d6d);
    }

    if (labelsRoot) {
      const el = document.createElement('div');
      el.className = `pointer-events-none absolute whitespace-nowrap rounded px-1.5 py-0.5 text-[10px] leading-none shadow ring-1 ${
        isMuzzle
          ? 'bg-rose-950/85 text-rose-100 ring-rose-700/70'
          : 'bg-slate-950/85 text-slate-100 ring-slate-700/80'
      }`;
      const level = marker.level ?? markerIndex;
      el.style.transform = `translate(-50%, ${markers.length > 2 ? -175 - (level % 4) * 115 : -175}%)`;
      el.textContent = marker.label;
      labelsRoot.appendChild(el);
      items.push({ at, el });
    }
  }

  // Ghost copies at both ends of every yaw joint range, posed by the shared
  // joint tree.
  if (aim?.showGhosts) {
    const tree = resolvedRig.jointTree;
    if (resolvedRig.structure && tree) {
      const gunJoint = jointByName(tree, STRUCTURE_GUN_JOINT);
      if (gunJoint?.limits) {
        const movingParts = parts.filter(part => part?.pivot === true);
        if (movingParts.length > 0) {
          addGhostStructure(guides, movingParts, resolvedRig.structure, gunJoint.limits.min);
          addGhostStructure(guides, movingParts, resolvedRig.structure, gunJoint.limits.max);
        }
      }
    } else if (resolvedRig.vehicle && tree) {
      const byGroup = new Map<string, EditorPart[]>();
      byGroup.set(group.key, parts);
      for (const item of context) byGroup.set(item.group.key, item.parts);
      for (const joint of jointAimControls(tree)) {
        if (joint.axis !== 'y' || !joint.limits) continue;
        for (const angle of [joint.limits.min, joint.limits.max]) {
          addJointTreeGhost(guides, tree, byGroup, { [joint.name]: angle });
        }
      }
    }
  }

  return items;
}

/* --------------------------------------------------------------------------
 * Aim preview: turn structure pivot parts and vehicle turret/gun/MG groups
 * ------------------------------------------------------------------------ */

function placePartHolders(
  holders: THREE.Group[],
  part: EditorPart,
  structureRig: StructureRig | undefined,
  yaw: number,
): void {
  const pose = structurePartPose(part, structureRig, yaw);
  for (const holder of holders) {
    holder.position.set(pose.position[0], pose.position[1], pose.position[2]);
    holder.quaternion.copy(pose.quaternion);
  }
}

function applyAimToContent(
  entries: BuiltEntry[],
  parts: EditorPart[],
  rigNodes: BuiltRigNodes,
  resolvedRig: ResolvedPreviewRig,
  aim: PreviewAim | undefined,
): void {
  const angles = aim?.angles ?? {};
  const yaw = resolvedRig.structure ? (angles[STRUCTURE_GUN_JOINT] ?? 0) : 0;
  for (let i = 0; i < parts.length; i++) {
    const entry = entries[i];
    const part = parts[i];
    if (!entry || !part) continue;
    placePartHolders(entry.holders, part, resolvedRig.structure, yaw);
  }
  if (resolvedRig.vehicle && resolvedRig.jointTree) {
    applyJointAim(resolvedRig.jointTree, rigNodes, angles);
  }
}

export default function ModelPreview({
  modelId,
  group,
  parts,
  team,
  selectedIndex,
  snapStep,
  onSelect,
  onMove,
  onPickContext,
  context = EMPTY_CONTEXT,
  occupants,
  showOccupancy = false,
  rig,
  showPivot = false,
  aim,
  centerOn,
}: ModelPreviewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<THREE.Group | null>(null);
  const overlayRef = useRef<THREE.Group | null>(null);
  const guidesRef = useRef<THREE.Group | null>(null);
  const labelsRef = useRef<HTMLDivElement | null>(null);
  const labelItemsRef = useRef<MarkerLabelItem[]>([]);
  const setViewRef = useRef<((yaw: number, pitch: number) => void) | null>(null);
  const centerPivotRef = useRef<(() => void) | null>(null);
  const centerOnRef = useRef(centerOn);
  const rigRef = useRef(rig);
  const aimRef = useRef(aim);
  const builtRef = useRef<{ signature: string; fitKey: string; entries: BuiltEntry[]; rigNodes: BuiltRigNodes } | null>(null);
  const needsRenderRef = useRef(true);
  const onSelectRef = useRef(onSelect);
  const onMoveRef = useRef(onMove);
  const onPickContextRef = useRef(onPickContext);
  const partsRef = useRef(parts);
  const modelIdRef = useRef(modelId);
  const groupKeyRef = useRef(group.key);
  const pendingContextRef = useRef<{
    pointerId: number;
    groupKey: string;
    index: number;
    x: number;
    y: number;
    mode: 'ground' | 'up';
  } | null>(null);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const fitKeyRef = useRef('');
  const moveRef = useRef<MoveDrag | null>(null);
  const pendingMoveRef = useRef<{ index: number; at: [number, number, number] } | null>(null);
  const moveFrameRef = useRef(0);
  const contextCacheRef = useRef<{ context: PreviewContextGroup[]; signature: string } | null>(null);
  const viewRef = useRef<ViewState>({ yaw: 0.7, pitch: 0.35, radius: 5, target: new THREE.Vector3(0, 1, 0) });
  /** Starting camera distance and target of the current model, used by Reset view. */
  const fitViewRef = useRef<{ radius: number; target: THREE.Vector3 } | null>(null);
  const resetViewRef = useRef<(() => void) | null>(null);
  const dragRef = useRef({ active: false, moved: false, x: 0, y: 0 });

  onSelectRef.current = onSelect;
  onMoveRef.current = onMove;
  onPickContextRef.current = onPickContext;
  partsRef.current = parts;
  modelIdRef.current = modelId;
  groupKeyRef.current = group.key;
  centerOnRef.current = centerOn;
  rigRef.current = rig;
  aimRef.current = aim;
  const highlightPivot = Boolean(showPivot && rig && (modelId.startsWith('structure-') || modelId.startsWith('vehicle-')));

  const contextSignature = (): string => {
    const cached = contextCacheRef.current;
    if (cached && cached.context === context) return cached.signature;
    const signature = context
      .map(item => `${item.group.key}:${JSON.stringify(item.parts)}`)
      .join('~');
    contextCacheRef.current = { context, signature };
    return signature;
  };

  // Renderer, lights, orbit input and resize live for the editor session.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x0b1220, 1);
    // Same filmic roll-off as the game so the preview matches in-match colours.
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.touchAction = 'none';
    renderer.domElement.style.cursor = 'grab';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 1.4));
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
    keyLight.position.set(4, 7, 5);
    scene.add(keyLight);
    const rimLight = new THREE.DirectionalLight(0x93c5fd, 1.1);
    rimLight.position.set(-5, 3, -4);
    scene.add(rimLight);

    const camera = new THREE.PerspectiveCamera(42, 1, 0.05, 200);
    const content = new THREE.Group();
    scene.add(content);
    contentRef.current = content;
    sceneRef.current = scene;
    const guides = new THREE.Group();
    guides.name = 'editorGuides';
    scene.add(guides);
    guidesRef.current = guides;

    const resize = () => {
      const width = Math.max(1, container.clientWidth);
      const height = Math.max(1, container.clientHeight);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      needsRenderRef.current = true;
    };
    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();

    const pointerFromEvent = (clientX: number, clientY: number) => {
      const rect = renderer.domElement.getBoundingClientRect();
      return new THREE.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      );
    };
    const raycaster = new THREE.Raycaster();
    /** One exact pick at a screen point. */
    const pickAt = (clientX: number, clientY: number) => {
      raycaster.setFromCamera(pointerFromEvent(clientX, clientY), camera);
      const hits = raycaster.intersectObjects(content.children, true);
      return hits.find(item => typeof item.object.userData.partIndex === 'number');
    };
    // Gun and tool voxels are small boxes (often a few centimetres). A click
    // that lands a pixel beside one would start an orbit instead of a select,
    // which reads as "the gun cannot be edited". On a miss, sample a small
    // ring of rays around the pointer and take the first part that is hit.
    const PICK_RADII = [4, 8];
    const raycastPart = (clientX: number, clientY: number) => {
      content.updateMatrixWorld(true);
      const exact = pickAt(clientX, clientY);
      if (exact) return exact;
      for (const radius of PICK_RADII) {
        for (let step = 0; step < 8; step++) {
          const angle = (step / 8) * Math.PI * 2;
          const hit = pickAt(clientX + Math.cos(angle) * radius, clientY + Math.sin(angle) * radius);
          if (hit) return hit;
        }
      }
      return undefined;
    };

    // Drag moves are applied at most once per animation frame, so a 120 Hz
    // mouse does not rebuild the editor state twice per frame.
    const flushPendingMove = () => {
      if (moveFrameRef.current) {
        cancelAnimationFrame(moveFrameRef.current);
        moveFrameRef.current = 0;
      }
      const pending = pendingMoveRef.current;
      pendingMoveRef.current = null;
      if (pending) onMoveRef.current(pending.index, pending.at);
    };
    const scheduleMove = (index: number, at: [number, number, number]) => {
      pendingMoveRef.current = { index, at };
      if (moveFrameRef.current) return;
      moveFrameRef.current = requestAnimationFrame(() => {
        moveFrameRef.current = 0;
        const pending = pendingMoveRef.current;
        pendingMoveRef.current = null;
        if (pending) onMoveRef.current(pending.index, pending.at);
      });
    };

    // Touch pinch: two fingers zoom instead of orbiting or dragging a voxel.
    const pointers = new Map<number, { x: number; y: number }>();
    let pinchDistance = 0;
    resetViewRef.current = () => {
      const view = viewRef.current;
      const fit = fitViewRef.current;
      view.yaw = 0.7;
      view.pitch = 0.35;
      view.radius = fit?.radius ?? 5;
      if (fit) view.target.copy(fit.target);
      else view.target.set(0, 1, 0);
      needsRenderRef.current = true;
    };
    setViewRef.current = (yaw: number, pitch: number) => {
      const view = viewRef.current;
      view.yaw = yaw;
      view.pitch = pitch;
      needsRenderRef.current = true;
    };
    centerPivotRef.current = () => {
      const view = viewRef.current;
      const point = centerOnRef.current;
      if (point) view.target.set(point[0], point[1], point[2]);
      else if (fitViewRef.current) view.target.copy(fitViewRef.current.target);
      needsRenderRef.current = true;
    };

    const onPointerDown = (event: PointerEvent) => {
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pointers.size === 2) {
        // Second finger down: cancel any one-finger drag and start a pinch.
        dragRef.current.active = false;
        moveRef.current = null;
        const [a, b] = [...pointers.values()];
        pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
        try { renderer.domElement.setPointerCapture(event.pointerId); } catch { /* ignore */ }
        return;
      }
      if (pointers.size > 2) return;
      if (event.button !== 0) return;
      const hit = raycastPart(event.clientX, event.clientY);
      // Capture keeps a drag alive outside the canvas. It throws when the
      // pointer is already gone (fast click, synthetic event), so guard it:
      // picking a voxel must never be lost to a capture error.
      try { renderer.domElement.setPointerCapture(event.pointerId); } catch { /* pointer not active */ }
      if (hit) {
        const index = hit.object.userData.partIndex as number;
        const contextGroupKey = hit.object.userData.contextGroupKey;
        if (typeof contextGroupKey === 'string') {
          // Switch to the clicked part group here and start the drag there once
          // its preview is rebuilt, so another group's voxel moves in one pull.
          pendingContextRef.current = {
            pointerId: event.pointerId,
            groupKey: contextGroupKey,
            index,
            x: event.clientX,
            y: event.clientY,
            mode: event.shiftKey ? 'up' : 'ground',
          };
          onPickContextRef.current?.(contextGroupKey, index);
          renderer.domElement.style.cursor = 'move';
          return;
        }
        onSelectRef.current(index);
        const holder = hit.object.parent;
        if (!holder) {
          try { renderer.domElement.releasePointerCapture(event.pointerId); } catch { /* already released */ }
          return;
        }
        const parent = holder.parent ?? content;
        holder.updateWorldMatrix(true, false);
        const startWorld = holder.getWorldPosition(new THREE.Vector3());
        const clickRaycaster = new THREE.Raycaster();
        clickRaycaster.setFromCamera(pointerFromEvent(event.clientX, event.clientY), camera);
        const mode: 'ground' | 'up' = event.shiftKey ? 'up' : 'ground';
        let normal: THREE.Vector3;
        if (mode === 'up') {
          normal = new THREE.Vector3();
          camera.getWorldDirection(normal);
          normal.y = 0;
          if (normal.lengthSq() < 0.0001) normal.set(0, 0, -1);
          normal.normalize();
        } else {
          normal = new THREE.Vector3(0, 1, 0);
        }
        const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, startWorld);
        const startHit = new THREE.Vector3();
        if (!clickRaycaster.ray.intersectPlane(plane, startHit)) {
          try { renderer.domElement.releasePointerCapture(event.pointerId); } catch { /* already released */ }
          return;
        }
        const sourceAt = Array.isArray(partsRef.current[index]?.at) ? partsRef.current[index].at : [0, 0, 0];
        moveRef.current = {
          pointerId: event.pointerId,
          index,
          parent,
          plane,
          startWorld,
          startHit,
          startX: event.clientX,
          startY: event.clientY,
          mode,
          last: [Number(sourceAt[0]) || 0, Number(sourceAt[1]) || 0, Number(sourceAt[2]) || 0],
        };
        dragRef.current.active = false;
        renderer.domElement.style.cursor = 'move';
        return;
      }
      dragRef.current = { active: true, moved: false, x: event.clientX, y: event.clientY };
      renderer.domElement.style.cursor = 'grabbing';
    };
    const moveRaycaster = new THREE.Raycaster();
    const moveHit = new THREE.Vector3();
    const moveDelta = new THREE.Vector3();
    const moveWorld = new THREE.Vector3();
    const moveLocal = new THREE.Vector3();

    const onPointerMove = (event: PointerEvent) => {
      const tracked = pointers.get(event.pointerId);
      if (tracked) { tracked.x = event.clientX; tracked.y = event.clientY; }
      if (pointers.size === 2) {
        const [a, b] = [...pointers.values()];
        const distance = Math.hypot(a.x - b.x, a.y - b.y);
        if (pinchDistance > 0 && distance > 0) {
          const view = viewRef.current;
          view.radius = Math.max(0.25, Math.min(40, view.radius * (pinchDistance / distance)));
          needsRenderRef.current = true;
        }
        pinchDistance = distance;
        return;
      }
      const pending = pendingContextRef.current;
      if (pending && event.pointerId === pending.pointerId) {
        const ready = groupKeyRef.current === pending.groupKey
          && builtRef.current?.fitKey === `${modelIdRef.current}:${groupKeyRef.current}`;
        if (!ready) return;
        pendingContextRef.current = null;
        const entry = builtRef.current?.entries[pending.index];
        const holder = entry?.holders[0];
        if (holder) {
          const parent = holder.parent ?? content;
          holder.updateWorldMatrix(true, false);
          const startWorld = holder.getWorldPosition(new THREE.Vector3());
          const startRaycaster = new THREE.Raycaster();
          startRaycaster.setFromCamera(pointerFromEvent(pending.x, pending.y), camera);
          const normal: THREE.Vector3 = new THREE.Vector3(0, 1, 0);
          if (pending.mode === 'up') {
            camera.getWorldDirection(normal);
            normal.y = 0;
            if (normal.lengthSq() < 0.0001) normal.set(0, 0, -1);
            normal.normalize();
          }
          const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, startWorld);
          const startHit = new THREE.Vector3();
          if (startRaycaster.ray.intersectPlane(plane, startHit)) {
            const sourceAt = Array.isArray(partsRef.current[pending.index]?.at) ? partsRef.current[pending.index].at : [0, 0, 0];
            moveRef.current = {
              pointerId: pending.pointerId,
              index: pending.index,
              parent,
              plane,
              startWorld,
              startHit,
              startX: pending.x,
              startY: pending.y,
              mode: pending.mode,
              last: [Number(sourceAt[0]) || 0, Number(sourceAt[1]) || 0, Number(sourceAt[2]) || 0],
            };
          }
        }
        if (!moveRef.current) return;
      }
      const move = moveRef.current;
      if (move && event.pointerId === move.pointerId) {
        if (Math.abs(event.clientX - move.startX) + Math.abs(event.clientY - move.startY) > 1) {
          moveRaycaster.setFromCamera(pointerFromEvent(event.clientX, event.clientY), camera);
          if (moveRaycaster.ray.intersectPlane(move.plane, moveHit)) {
            moveDelta.copy(moveHit).sub(move.startHit);
            moveWorld.copy(move.startWorld).add(moveDelta);
            move.parent.updateWorldMatrix(true, false);
            const local = move.parent.worldToLocal(moveLocal.copy(moveWorld));
            const next: [number, number, number] = [
              Math.round(local.x * 10000) / 10000,
              Math.round(local.y * 10000) / 10000,
              Math.round(local.z * 10000) / 10000,
            ];
            const change = Math.abs(next[0] - move.last[0])
              + Math.abs(next[1] - move.last[1])
              + Math.abs(next[2] - move.last[2]);
            if (change > 0.0001) {
              move.last = next;
              scheduleMove(move.index, next);
            }
          }
        }
        return;
      }
      const drag = dragRef.current;
      if (!drag.active) return;
      const dx = event.clientX - drag.x;
      const dy = event.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      drag.x = event.clientX;
      drag.y = event.clientY;
      const view = viewRef.current;
      view.yaw -= dx * 0.009;
      view.pitch = Math.max(-1.45, Math.min(1.45, view.pitch + dy * 0.008));
      needsRenderRef.current = true;
    };
    const onPointerUp = (event: PointerEvent) => {
      if (pointers.delete(event.pointerId)) {
        if (pointers.size === 2) {
          const [a, b] = [...pointers.values()];
          pinchDistance = Math.hypot(a.x - b.x, a.y - b.y);
          return;
        }
        pinchDistance = 0;
        if (pointers.size > 0) {
          // One finger lifted from a pinch: stay idle until the next touch.
          dragRef.current.active = false;
          moveRef.current = null;
          try { renderer.domElement.releasePointerCapture(event.pointerId); } catch { /* already released */ }
          renderer.domElement.style.cursor = 'grab';
          return;
        }
      }
      const pending = pendingContextRef.current;
      if (pending && event.pointerId === pending.pointerId) {
        pendingContextRef.current = null;
        try { renderer.domElement.releasePointerCapture(event.pointerId); } catch { /* already released */ }
        renderer.domElement.style.cursor = 'grab';
        return;
      }
      const move = moveRef.current;
      if (move && event.pointerId === move.pointerId) {
        flushPendingMove();
        moveRef.current = null;
        try { renderer.domElement.releasePointerCapture(event.pointerId); } catch { /* already released */ }
        renderer.domElement.style.cursor = 'grab';
        return;
      }
      const drag = dragRef.current;
      if (!drag.active) return;
      drag.active = false;
      try { renderer.domElement.releasePointerCapture(event.pointerId); } catch { /* already released */ }
      renderer.domElement.style.cursor = 'grab';
    };
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const view = viewRef.current;
      view.radius = Math.max(0.25, Math.min(40, view.radius * Math.exp(event.deltaY * 0.001)));
      needsRenderRef.current = true;
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', onPointerUp);
    renderer.domElement.addEventListener('pointercancel', onPointerUp);
    renderer.domElement.addEventListener('wheel', onWheel, { passive: false });

    let frame = 0;
    const tick = () => {
      frame = requestAnimationFrame(tick);
      if (!needsRenderRef.current) return;
      needsRenderRef.current = false;
      const view = viewRef.current;
      camera.position.set(
        view.target.x + view.radius * Math.cos(view.pitch) * Math.sin(view.yaw),
        view.target.y + view.radius * Math.sin(view.pitch),
        view.target.z + view.radius * Math.cos(view.pitch) * Math.cos(view.yaw),
      );
      camera.lookAt(view.target);
      for (const item of labelItemsRef.current) {
        const projected = item.at.clone().project(camera);
        if (projected.z < -1 || projected.z > 1) {
          item.el.style.display = 'none';
          continue;
        }
        item.el.style.display = '';
        item.el.style.left = `${(projected.x * 0.5 + 0.5) * 100}%`;
        item.el.style.top = `${(-projected.y * 0.5 + 0.5) * 100}%`;
      }
      renderer.render(scene, camera);
    };
    frame = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(frame);
      if (moveFrameRef.current) cancelAnimationFrame(moveFrameRef.current);
      observer.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointercancel', onPointerUp);
      renderer.domElement.removeEventListener('wheel', onWheel);
      if (overlayRef.current) overlayRef.current.removeFromParent();
      overlayRef.current = null;
      if (guidesRef.current) {
        guidesRef.current.traverse(object => {
          const line = object as THREE.Line;
          if (line.isLine || (object as THREE.LineSegments).isLineSegments) line.geometry?.dispose();
        });
        guidesRef.current.removeFromParent();
      }
      guidesRef.current = null;
      labelItemsRef.current = [];
      if (labelsRef.current) {
        while (labelsRef.current.firstChild) labelsRef.current.removeChild(labelsRef.current.firstChild);
      }
      while (content.children.length > 0) content.remove(content.children[0]);
      renderer.dispose();
      renderer.domElement.remove();
      resetViewRef.current = null;
      setViewRef.current = null;
      centerPivotRef.current = null;
      contentRef.current = null;
      sceneRef.current = null;
      builtRef.current = null;
    };
  }, []);

  // Keep the floor grid at the same size as the snap step.
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    const grid = makeGrid(snapStep);
    scene.add(grid);
    needsRenderRef.current = true;
    return () => {
      scene.remove(grid);
      grid.geometry.dispose();
      const materials = Array.isArray(grid.material) ? grid.material : [grid.material];
      materials.forEach(material => material.dispose());
    };
  }, [snapStep]);

  // Rebuild the preview meshes only when the model's layout, team or context
  // changes. Moving a voxel or changing the selection updates the existing
  // groups and materials in place, so dragging costs no rebuild.
  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    const fitKey = `${modelId}:${group.key}`;
    const stateSignature = `${highlightPivot ? 1 : 0}:${JSON.stringify(rig ?? null)}`;
    const signature = layoutSignature(modelId, group, parts, team, contextSignature(), stateSignature);
    const built = builtRef.current;
    if (built && built.signature === signature && built.fitKey === fitKey) {
      const aimNow = aimRef.current;
      const resolvedNow = resolvePreviewRig(modelId, rigRef.current);
      const yaw = aimNow?.angles?.[STRUCTURE_GUN_JOINT] ?? 0;
      for (let i = 0; i < parts.length; i++) {
        const entry = built.entries[i];
        if (!entry || entry.holders.length === 0) continue;
        const part = parts[i];
        if (!part) continue;
        placePartHolders(entry.holders, part, resolvedNow.structure, yaw);
        const material = i === selectedIndex ? entry.highlightMat : entry.normalMat;
        if (!material) continue;
        for (const mesh of entry.meshes) {
          if (mesh.material !== material) mesh.material = material;
        }
      }
      needsRenderRef.current = true;
      return;
    }

    while (content.children.length > 0) content.remove(content.children[0]);
    const resolvedRig = resolvePreviewRig(modelId, rig);
    const preview = buildAssembledPreview(
      content, group, parts, context, team, selectedIndex, resolvedRig, highlightPivot, modelId,
    );
    builtRef.current = { signature, fitKey, entries: preview.entries, rigNodes: preview.rigNodes };
    applyAimToContent(preview.entries, parts, preview.rigNodes, resolvedRig, aimRef.current);

    // Fit the camera only when the model or group changes. Edits keep the current view.
    if (fitKeyRef.current !== fitKey) {
      fitKeyRef.current = fitKey;
      const box = new THREE.Box3().setFromObject(content);
      if (!box.isEmpty()) {
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const extent = Math.max(size.x, size.y, size.z, 0.35);
        viewRef.current.target.copy(center);
        viewRef.current.radius = extent * 2.15;
        fitViewRef.current = { radius: viewRef.current.radius, target: center.clone() };
      } else {
        viewRef.current.target.set(0, 0, 0);
        viewRef.current.radius = 3;
        fitViewRef.current = { radius: 3, target: new THREE.Vector3(0, 0, 0) };
      }
    }
    needsRenderRef.current = true;
  }, [modelId, group, parts, team, selectedIndex, context, rig, highlightPivot]);

  // Aim changes rotate the gun or turret in place.
  useEffect(() => {
    const built = builtRef.current;
    if (!built) return;
    const resolvedRig = resolvePreviewRig(modelIdRef.current, rigRef.current);
    applyAimToContent(built.entries, partsRef.current, built.rigNodes, resolvedRig, aimRef.current);
    needsRenderRef.current = true;
  }, [aim, rig, modelId]);

  // Pivot markers, coordinate labels and range ghosts.
  useEffect(() => {
    const guides = guidesRef.current;
    if (!guides) return;
    labelItemsRef.current = rebuildGuides(
      guides,
      labelsRef.current,
      modelId,
      group,
      parts,
      context,
      resolvePreviewRig(modelId, rig),
      aim,
      showPivot,
    );
    needsRenderRef.current = true;
  }, [modelId, group, parts, context, rig, aim, showPivot]);

  // Occupancy overlay: where a player or bot stands (gun/mortar) or sits
  // (jeep/tank seats). Kept apart from the editable content so it is never
  // raycast or picked, and drawn through depth so it reads inside the model.
  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    let overlay = overlayRef.current;
    if (!overlay) {
      overlay = new THREE.Group();
      overlay.name = 'occupancyOverlay';
      scene.add(overlay);
      overlayRef.current = overlay;
    }
    buildOccupancy(overlay, showOccupancy && occupants ? occupants : [], team);
    needsRenderRef.current = true;
  }, [showOccupancy, occupants, team]);

  const viewBtn = 'rounded border border-slate-700 bg-slate-950/80 px-2 py-1 text-[10px] font-medium text-slate-200 hover:border-sky-400 hover:text-white';
  return (
    <div className="relative h-full w-full min-h-[220px]">
      <div ref={containerRef} className="h-full w-full overflow-hidden rounded-lg bg-[#0b1220]" />
      <div ref={labelsRef} aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden" />
      <div className="absolute bottom-16 right-2 flex max-w-[calc(100%-1rem)] flex-wrap justify-end gap-1">
        <button type="button" onClick={() => setViewRef.current?.(Math.PI, 0.08)} title="Look at the model front (-Z)" className={viewBtn}>
          Front
        </button>
        <button type="button" onClick={() => setViewRef.current?.(Math.PI / 2, 0.08)} title="Look from the side (+X)" className={viewBtn}>
          Side
        </button>
        <button type="button" onClick={() => setViewRef.current?.(0, 1.45)} title="Look down from above" className={viewBtn}>
          Top
        </button>
        {centerOn && (
          <button type="button" onClick={() => centerPivotRef.current?.()} title="Move the camera target to the main pivot" className={viewBtn}>
            Centre pivot
          </button>
        )}
      </div>
      <button
        type="button"
        onClick={() => resetViewRef.current?.()}
        title="Put the camera back to the starting angle and distance"
        className={`absolute bottom-8 right-2 ${viewBtn}`}
      >
        Reset view
      </button>
    </div>
  );
}

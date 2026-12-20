import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { geometryKey, geometryOf, type GeometrySpec } from '../game/models/kit';
import { BODY_MODEL } from '../game/models/body';
import { CREW_MODEL } from '../game/models/vehicles';
import {
  resolvePartColor,
  type EditorGroup,
  type EditorOccupant,
  type EditorPart,
  type EditorTeam,
} from './modelCatalog';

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
}

const HIGHLIGHT_EMISSIVE = new THREE.Color(0x38bdf8);
const NO_EMISSIVE = new THREE.Color(0x000000);
const EMPTY_CONTEXT: PreviewContextGroup[] = [];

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

function previewMaterial(color: number, metallic: boolean, highlighted: boolean): THREE.MeshStandardMaterial {
  const key = `${color}:${metallic ? 1 : 0}:${highlighted ? 1 : 0}`;
  let material = materialCache.get(key);
  if (!material) {
    material = new THREE.MeshStandardMaterial({
      color,
      roughness: metallic ? 0.5 : 0.78,
      metalness: metallic ? 0.35 : 0.04,
      emissive: highlighted ? HIGHLIGHT_EMISSIVE : NO_EMISSIVE,
      emissiveIntensity: highlighted ? 0.45 : 0,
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

function buildPreviewContent(
  root: THREE.Group,
  group: EditorGroup,
  parts: EditorPart[],
  team: EditorTeam,
  selectedIndex: number | null,
  selectable = true,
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
    const highlighted = selectable && index === selectedIndex;
    const normalMat = previewMaterial(color, metallic, false);
    const highlightMat = selectable ? previewMaterial(color, metallic, true) : normalMat;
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
      const mesh = new THREE.Mesh(geometry, highlighted ? highlightMat : normalMat);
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

/** Draw the active group together with the other groups around it, in place.
 *  Returns the active part entries the fast update path can move in place. */
function buildAssembledPreview(
  content: THREE.Group,
  activeGroup: EditorGroup,
  activeParts: EditorPart[],
  context: PreviewContextGroup[],
  team: EditorTeam,
  selectedIndex: number | null,
): BuiltEntry[] {
  const entries = [
    { group: activeGroup, parts: activeParts, selectable: true },
    ...context.map(item => ({ group: item.group, parts: item.parts, selectable: false })),
  ];
  const holders = new Map<string, THREE.Group[]>();
  for (const entry of entries) {
    const list: THREE.Group[] = [];
    const placements = entry.group.previewPlacements;
    if (placements && placements.length > 0) {
      for (const at of placements) {
        const holder = new THREE.Group();
        holder.position.set(at[0], at[1], at[2]);
        list.push(holder);
      }
    } else {
      const holder = new THREE.Group();
      const at = entry.group.previewAt;
      if (at) holder.position.set(at[0], at[1], at[2]);
      list.push(holder);
    }
    holders.set(entry.group.key, list);
  }
  const activeEntries: BuiltEntry[] = activeParts.map(() => ({
    holders: [], meshes: [], normalMat: null, highlightMat: null,
  }));
  for (const entry of entries) {
    const list = holders.get(entry.group.key) ?? [];
    const parentKey = entry.group.previewParent;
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
  return activeEntries;
}

/** Everything that needs a mesh rebuild when it changes; positions (`at`),
 *  rotations and the selection are handled by the fast in-place path. */
function layoutSignature(
  modelId: string,
  group: EditorGroup,
  parts: EditorPart[],
  team: EditorTeam,
  contextSignature: string,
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
  return `${modelId}#${group.key}#${team}#${partKeys.join('|')}#${contextSignature}`;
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
}: ModelPreviewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<THREE.Group | null>(null);
  const overlayRef = useRef<THREE.Group | null>(null);
  const builtRef = useRef<{ signature: string; fitKey: string; entries: BuiltEntry[] } | null>(null);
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
      while (content.children.length > 0) content.remove(content.children[0]);
      renderer.dispose();
      renderer.domElement.remove();
      resetViewRef.current = null;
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
    const signature = layoutSignature(modelId, group, parts, team, contextSignature());
    const built = builtRef.current;
    if (built && built.signature === signature && built.fitKey === fitKey) {
      for (let i = 0; i < parts.length; i++) {
        const entry = built.entries[i];
        if (!entry || entry.holders.length === 0) continue;
        const part = parts[i];
        const at = Array.isArray(part?.at) ? part.at : [0, 0, 0];
        const rot = Array.isArray(part?.rot) ? part.rot : null;
        const x = Number(at[0]) || 0;
        const y = Number(at[1]) || 0;
        const z = Number(at[2]) || 0;
        const rx = rot ? Number(rot[0]) || 0 : 0;
        const ry = rot ? Number(rot[1]) || 0 : 0;
        const rz = rot ? Number(rot[2]) || 0 : 0;
        for (const holder of entry.holders) {
          holder.position.set(x, y, z);
          holder.rotation.set(rx, ry, rz);
        }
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
    const entries = buildAssembledPreview(content, group, parts, context, team, selectedIndex);
    builtRef.current = { signature, fitKey, entries };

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
  }, [modelId, group, parts, team, selectedIndex, context]);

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

  return (
    <div className="relative h-full w-full min-h-[220px]">
      <div ref={containerRef} className="h-full w-full overflow-hidden rounded-lg bg-[#0b1220]" />
      <button
        type="button"
        onClick={() => resetViewRef.current?.()}
        title="Put the camera back to the starting angle and distance"
        className="absolute bottom-8 right-2 rounded border border-slate-700 bg-slate-950/80 px-2 py-1 text-[10px] font-medium text-slate-200 hover:border-sky-400 hover:text-white"
      >
        Reset view
      </button>
      <span className="pointer-events-none absolute bottom-2 right-2 rounded bg-slate-950/70 px-1.5 py-0.5 text-[10px] text-slate-400">
        Drag to orbit · Scroll or pinch to zoom
      </span>
    </div>
  );
}

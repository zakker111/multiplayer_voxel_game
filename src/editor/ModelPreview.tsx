import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { geometryOf, type GeometrySpec } from '../game/models/kit';
import {
  resolvePartColor,
  type EditorGroup,
  type EditorPart,
  type EditorTeam,
} from './modelCatalog';

interface ModelPreviewProps {
  modelId: string;
  group: EditorGroup;
  parts: EditorPart[];
  team: EditorTeam;
  selectedIndex: number | null;
  snapStep: number;
  onSelect: (index: number) => void;
  onMove: (index: number, localAt: [number, number, number]) => void;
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

function disposeObject(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  root.traverse(object => {
    const mesh = object as THREE.Mesh;
    if (mesh.geometry) geometries.add(mesh.geometry);
    if (Array.isArray(mesh.material)) mesh.material.forEach(material => materials.add(material));
    else if (mesh.material) materials.add(mesh.material);
  });
  geometries.forEach(geometry => geometry.dispose());
  materials.forEach(material => material.dispose());
}

function buildPreviewContent(
  root: THREE.Group,
  group: EditorGroup,
  parts: EditorPart[],
  team: EditorTeam,
  selectedIndex: number | null,
): void {
  const holders: (THREE.Group | null)[] = [];
  const named = new Map<string, THREE.Group>();

  parts.forEach((part, index) => {
    if (!part || typeof part !== 'object' || typeof part.shape !== 'string') {
      holders.push(null);
      return;
    }
    let geometry: THREE.BufferGeometry;
    try {
      geometry = geometryOf(part as GeometrySpec);
    } catch {
      holders.push(null);
      return;
    }
    const color = resolvePartColor(part, team, group);
    const metallic = typeof part.mat === 'string'
      && !['wood', 'woodDark', 'toolWood', 'paint'].includes(part.mat)
      && part.material !== 'tire';
    const material = new THREE.MeshStandardMaterial({
      color,
      roughness: metallic ? 0.5 : 0.78,
      metalness: metallic ? 0.35 : 0.04,
      emissive: index === selectedIndex ? new THREE.Color(0x38bdf8) : new THREE.Color(0x000000),
      emissiveIntensity: index === selectedIndex ? 0.45 : 0,
      flatShading: true,
    });
    const holder = new THREE.Group();
    const at = Array.isArray(part.at) ? part.at : [0, 0, 0];
    holder.position.set(Number(at[0]) || 0, Number(at[1]) || 0, Number(at[2]) || 0);
    if (Array.isArray(part.rot)) {
      holder.rotation.set(Number(part.rot[0]) || 0, Number(part.rot[1]) || 0, Number(part.rot[2]) || 0);
    }

    const repeatCount = Math.max(1, Math.min(32, Math.round(Number(part.repeat?.count) || 1)));
    const step = Array.isArray(part.repeat?.step) ? part.repeat.step : [0, 0, 0];
    for (let copy = 0; copy < repeatCount; copy++) {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(
        (Number(step[0]) || 0) * copy,
        (Number(step[1]) || 0) * copy,
        (Number(step[2]) || 0) * copy,
      );
      mesh.userData.partIndex = index;
      holder.add(mesh);
    }
    holders.push(holder);
    if (typeof part.name === 'string') named.set(part.name, holder);
  });

  parts.forEach((part, index) => {
    const holder = holders[index];
    if (!holder) return;
    const parent = typeof part.attach === 'string' ? named.get(part.attach) : undefined;
    if (parent && parent !== holder) parent.add(holder);
    else root.add(holder);
  });
}

export default function ModelPreview({ modelId, group, parts, team, selectedIndex, snapStep, onSelect, onMove }: ModelPreviewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<THREE.Group | null>(null);
  const needsRenderRef = useRef(true);
  const onSelectRef = useRef(onSelect);
  const onMoveRef = useRef(onMove);
  const partsRef = useRef(parts);
  const sceneRef = useRef<THREE.Scene | null>(null);
  const fitKeyRef = useRef('');
  const moveRef = useRef<MoveDrag | null>(null);
  const viewRef = useRef<ViewState>({ yaw: 0.7, pitch: 0.35, radius: 5, target: new THREE.Vector3(0, 1, 0) });
  const dragRef = useRef({ active: false, moved: false, x: 0, y: 0 });

  onSelectRef.current = onSelect;
  onMoveRef.current = onMove;
  partsRef.current = parts;

  // Renderer, lights, orbit input and resize live for the editor session.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x0b1220, 1);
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
    const raycastPart = (clientX: number, clientY: number) => {
      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(pointerFromEvent(clientX, clientY), camera);
      content.updateMatrixWorld(true);
      const hits = raycaster.intersectObjects(content.children, true);
      return hits.find(item => typeof item.object.userData.partIndex === 'number');
    };

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      const hit = raycastPart(event.clientX, event.clientY);
      renderer.domElement.setPointerCapture(event.pointerId);
      if (hit) {
        const index = hit.object.userData.partIndex as number;
        onSelectRef.current(index);
        const holder = hit.object.parent;
        if (!holder) {
          try { renderer.domElement.releasePointerCapture(event.pointerId); } catch { /* already released */ }
          return;
        }
        const parent = holder.parent ?? content;
        holder.updateWorldMatrix(true, false);
        const startWorld = holder.getWorldPosition(new THREE.Vector3());
        const raycaster = new THREE.Raycaster();
        raycaster.setFromCamera(pointerFromEvent(event.clientX, event.clientY), camera);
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
        if (!raycaster.ray.intersectPlane(plane, startHit)) {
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
    const onPointerMove = (event: PointerEvent) => {
      const move = moveRef.current;
      if (move && event.pointerId === move.pointerId) {
        if (Math.abs(event.clientX - move.startX) + Math.abs(event.clientY - move.startY) > 1) {
          const raycaster = new THREE.Raycaster();
          raycaster.setFromCamera(pointerFromEvent(event.clientX, event.clientY), camera);
          const currentHit = new THREE.Vector3();
          if (raycaster.ray.intersectPlane(move.plane, currentHit)) {
            const delta = currentHit.clone().sub(move.startHit);
            const desiredWorld = move.startWorld.clone().add(delta);
            move.parent.updateWorldMatrix(true, false);
            const local = move.parent.worldToLocal(desiredWorld.clone());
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
              onMoveRef.current(move.index, next);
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
      const move = moveRef.current;
      if (move && event.pointerId === move.pointerId) {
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
      observer.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      renderer.domElement.removeEventListener('pointercancel', onPointerUp);
      renderer.domElement.removeEventListener('wheel', onWheel);
      if (contentRef.current) disposeObject(contentRef.current);
      renderer.dispose();
      renderer.domElement.remove();
      contentRef.current = null;
      sceneRef.current = null;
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

  // Rebuild the preview meshes whenever the selected parts or team change.
  useEffect(() => {
    const content = contentRef.current;
    if (!content) return;
    disposeObject(content);
    while (content.children.length > 0) content.remove(content.children[0]);
    buildPreviewContent(content, group, parts, team, selectedIndex);

    // Fit the camera only when the model or group changes. Edits keep the current view.
    const fitKey = `${modelId}:${group.key}`;
    if (fitKeyRef.current !== fitKey) {
      fitKeyRef.current = fitKey;
      const box = new THREE.Box3().setFromObject(content);
      if (!box.isEmpty()) {
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const extent = Math.max(size.x, size.y, size.z, 0.35);
        viewRef.current.target.copy(center);
        viewRef.current.radius = extent * 2.15;
      } else {
        viewRef.current.target.set(0, 0, 0);
        viewRef.current.radius = 3;
      }
    }
    needsRenderRef.current = true;
  }, [modelId, group, parts, team, selectedIndex]);

  return <div ref={containerRef} className="h-full w-full min-h-[220px] rounded-lg overflow-hidden bg-[#0b1220]" />;
}

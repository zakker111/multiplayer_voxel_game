import * as THREE from 'three';
import { Game } from '../../src/game/game';

/**
 * The cannon model is built by a method on Game, but it does not use Game
 * state. This builds the group without a renderer so tests can read the same
 * barrel and muzzle marker the scene gets.
 */
export function cannonModelHeights(): { markerY: number; barrelCenterY: number } {
  const game = Object.create(Game.prototype) as unknown as {
    createEmplacementMesh: (kind: 'cannon', material: null, weaponMaterial: null) => THREE.Group;
  };
  const group = game.createEmplacementMesh('cannon', null, null);
  group.updateMatrixWorld(true);

  const marker = group.getObjectByName('emplacementMuzzle');
  if (!marker) throw new Error('cannon model has no muzzle marker');
  const markerY = marker.getWorldPosition(new THREE.Vector3()).y;

  // The barrel is a row of 0.28 m wide voxels along the gun line.
  let minY = Infinity;
  let maxY = -Infinity;
  let barrelVoxels = 0;
  group.traverse((object) => {
    const mesh = object as THREE.Mesh;
    if (!mesh.isMesh) return;
    const parameters = (mesh.geometry as THREE.BoxGeometry).parameters;
    if (parameters?.width === 0.28 && parameters.height === 0.28) {
      const bounds = new THREE.Box3().setFromObject(mesh);
      minY = Math.min(minY, bounds.min.y);
      maxY = Math.max(maxY, bounds.max.y);
      barrelVoxels += 1;
    }
  });
  if (barrelVoxels === 0) throw new Error('cannon model has no barrel');
  return { markerY, barrelCenterY: (minY + maxY) / 2 };
}

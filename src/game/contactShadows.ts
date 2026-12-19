import * as THREE from 'three';
import { markFullRange } from './updateRange';

/**
 * CONTACT SHADOWS
 * ===============
 * One instanced batch of soft dark blobs under living bodies, vehicles and
 * supply crates. The arena has no shadow map (the sun casts no shadows), so a
 * body standing on the terrain used to have no ground contact at all: a bot or
 * a jeep could read as floating, especially on bright grass.
 *
 * The whole batch is one `InstancedMesh` and one draw call. Each blob is a flat
 * quad with a radial alpha texture, laid on the terrain just above the ground
 * at the owner's footprint. The game writes a matrix per upright thing each
 * frame (a few dozen `compose` calls) and uploads only the slots it used.
 */

/** Slot cap: 40 bots, 24 remote players, 30 vehicles and a handful of crates
 *  fit in one call; past the cap extra blobs are simply dropped. */
export const MAX_CONTACT_SHADOWS = 192;

/** Metres the blob sits above the sampled ground, clear of the terrain faces. */
const CONTACT_SHADOW_LIFT = 0.04;

/** Alpha strength of a blob (multiplied by the texture's soft falloff). */
const CONTACT_SHADOW_OPACITY = 0.42;

/** Side of the baked blob alpha texture, in texels. */
const BLOB_TEXTURE_SIZE = 64;

const AXIS_UP = new THREE.Vector3(0, 1, 0);

/** White blob with a smooth radial alpha: dense core, zero at the rim. */
function buildBlobTexture(): THREE.DataTexture {
  const size = BLOB_TEXTURE_SIZE;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = ((x + 0.5) / size) * 2 - 1;
      const dy = ((y + 0.5) / size) * 2 - 1;
      const t = Math.max(0, 1 - Math.hypot(dx, dy));
      const alpha = t * t * (3 - 2 * t);
      const i = (y * size + x) * 4;
      data[i] = 255;
      data[i + 1] = 255;
      data[i + 2] = 255;
      data[i + 3] = Math.round(alpha * 255);
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

const scratchPosition = new THREE.Vector3();
const scratchScale = new THREE.Vector3();
const scratchQuaternion = new THREE.Quaternion();
const scratchMatrix = new THREE.Matrix4();

export class ContactShadowBatch {
  readonly mesh: THREE.InstancedMesh;
  /** Adaptive quality turns contact blobs off at the shortest view distance. */
  enabled = true;
  private used = 0;

  constructor(scene: THREE.Scene, capacity = MAX_CONTACT_SHADOWS) {
    const geometry = new THREE.PlaneGeometry(1, 1);
    // Lay the quad flat, facing up; UVs stay put so the blob covers the square.
    geometry.rotateX(-Math.PI / 2);
    const material = new THREE.MeshBasicMaterial({
      map: buildBlobTexture(),
      color: 0x000000,
      transparent: true,
      opacity: CONTACT_SHADOW_OPACITY,
      depthWrite: false,
      fog: false,
      toneMapped: false,
      // Pull the quad toward the camera in depth so terrain at the same height
      // cannot win the depth test at grazing angles.
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.mesh = new THREE.InstancedMesh(geometry, material, capacity);
    this.mesh.name = 'contactShadows';
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  /** Drop last frame's blobs; call before writing this frame's. */
  reset(): void {
    this.used = 0;
  }

  /**
   * Add one blob centred on `(x, groundY, z)`. `width` and `depth` are the
   * blob's full size in metres and `yaw` turns the footprint about Y.
   */
  add(x: number, groundY: number, z: number, width: number, depth: number, yaw: number): void {
    if (!this.enabled || this.used >= this.mesh.instanceMatrix.count) return;
    scratchPosition.set(x, groundY + CONTACT_SHADOW_LIFT, z);
    scratchQuaternion.setFromAxisAngle(AXIS_UP, yaw);
    scratchScale.set(width, 1, depth);
    scratchMatrix.compose(scratchPosition, scratchQuaternion, scratchScale);
    this.mesh.setMatrixAt(this.used, scratchMatrix);
    this.used++;
  }

  /** Publish the slots written this frame, or hide the batch when empty. */
  finish(): void {
    this.mesh.count = this.used;
    this.mesh.visible = this.enabled && this.used > 0;
    if (this.used === 0) return;
    markFullRange(this.mesh.instanceMatrix, this.used * 16);
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    const map = (this.mesh.material as THREE.MeshBasicMaterial).map;
    if (map) map.dispose();
    this.mesh.removeFromParent();
  }
}

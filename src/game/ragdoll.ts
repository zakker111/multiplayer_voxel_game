import * as THREE from 'three';

/**
 * Visual-only death ragdolls.
 *
 * When a character dies the game hides its live body and hands a clone to this
 * system. The clone is thrown a little, tumbles under simple gravity, bounces
 * once, then flops flat on the ground and lies there for a few seconds before
 * shrinking away. Nothing here touches the simulation: bodies block nothing,
 * take no damage and are never read back.
 *
 * Cost control: a fixed cap of corpses, no physics engine, no raycasts. Each
 * ragdoll is one cloned group of the character's own boxes (geometry and
 * materials are shared with the original), stepped with a couple of vector
 * operations per frame.
 */

const MAX_RAGDOLLS = 14;
const GRAVITY = -18;
const BOUNCE = 0.22;
const SETTLE_SECONDS = 0.3;
const LINGER_SECONDS = 5;
const FADE_SECONDS = 0.5;
/** A body lying flat pivots at the feet; lift it by half its thickness so the
 *  shoulder and head rest on the ground instead of sinking into it. */
const LYING_LIFT = 0.24;

interface Ragdoll {
  group: THREE.Group;
  velocity: THREE.Vector3;
  spinAxis: THREE.Vector3;
  spin: number;
  age: number;
  landed: boolean;
  restQuat: THREE.Quaternion;
}

export class RagdollSystem {
  private readonly items: Ragdoll[] = [];
  private readonly euler = new THREE.Euler();

  constructor(private readonly scene: THREE.Scene) {}

  /** Throw a limp copy of `source` from `position`. The caller keeps its own
   *  body and is expected to hide it. */
  spawn(source: THREE.Object3D, position: THREE.Vector3, yaw: number): void {
    if (this.items.length >= MAX_RAGDOLLS) this.remove(0);

    const group = source.clone(true) as THREE.Group;
    // Floating name tags and speech sprites stay with the living.
    group.traverse((object) => {
      if ((object as THREE.Sprite).isSprite) object.visible = false;
    });
    group.position.copy(position);
    group.rotation.set(0, yaw, 0);
    group.scale.setScalar(1);

    // A loose pose: the limbs hang instead of standing to attention. The rig
    // (createCharacterMesh) puts the legs at y 0.3 and the arms at y 1.1 with
    // |x| 0.4, which separates them from the torso, head and helmet.
    for (const child of group.children) {
      if ((child as THREE.Mesh).isMesh && (child.position.y < 0.6 || Math.abs(child.position.x) > 0.3)) {
        child.rotation.z += (Math.random() - 0.5) * 0.7;
        child.rotation.x += (Math.random() - 0.5) * 0.5;
      }
    }

    const push = new THREE.Vector3((Math.random() - 0.5) * 1.8, 1.5 + Math.random() * 1.2, (Math.random() - 0.5) * 1.8);

    this.scene.add(group);
    this.items.push({
      group,
      velocity: push,
      spinAxis: new THREE.Vector3(Math.random() - 0.5, (Math.random() - 0.5) * 0.3, Math.random() - 0.5).normalize(),
      spin: 3 + Math.random() * 4,
      age: 0,
      landed: false,
      restQuat: new THREE.Quaternion(),
    });
  }

  /** Step every corpse. `groundAt` supplies the world's ground height so a body
   *  that dies on a roof or in a ditch lands on that surface. */
  update(dt: number, groundAt: (x: number, z: number) => number): void {
    const step = Math.min(dt, 0.05);
    for (let i = this.items.length - 1; i >= 0; i--) {
      const item = this.items[i];
      item.age += step;
      // Expiry is checked before the branches: a body thrown off the map never
      // lands, and must not sit in the pool until the cap evicts it.
      if (item.age > LINGER_SECONDS + FADE_SECONDS) {
        this.remove(i);
        continue;
      }
      const position = item.group.position;

      if (!item.landed) {
        item.velocity.y += GRAVITY * step;
        position.addScaledVector(item.velocity, step);
        item.group.rotateOnWorldAxis(item.spinAxis, item.spin * step);
        // Air drag on the tumble, so it slows before it hits.
        item.spin *= Math.max(0, 1 - 1.5 * step);

        const ground = groundAt(position.x, position.z);
        if (position.y <= ground) {
          position.y = ground;
          if (item.age < 0.9 && item.velocity.y < -3) {
            // One small bounce, then it settles where it lands.
            item.velocity.y = -item.velocity.y * BOUNCE;
            item.velocity.x *= 0.55;
            item.velocity.z *= 0.55;
          } else {
            item.landed = true;
            position.y = ground + LYING_LIFT;
            // Keep the direction it fell facing, but lay it out flat: a body
            // that dies mid-tumble ends up sprawled rather than upright.
            const yaw = this.euler.setFromQuaternion(item.group.quaternion, 'YXZ').y;
            item.restQuat.setFromEuler(this.euler.set(Math.PI / 2, yaw, 0, 'YXZ'));
          }
        }
        continue;
      }

      item.group.quaternion.slerp(item.restQuat, Math.min(1, step * (1 / SETTLE_SECONDS)));
      const fade = item.age > LINGER_SECONDS ? 1 - (item.age - LINGER_SECONDS) / FADE_SECONDS : 1;
      item.group.scale.setScalar(Math.max(0.001, fade));
    }
  }

  /** Drop one corpse early (cap pressure or expiry). Shared geometry and
   *  materials belong to the living body, so only the clone is detached. */
  private remove(index: number): void {
    const item = this.items[index];
    if (!item) return;
    this.scene.remove(item.group);
    this.items.splice(index, 1);
  }
}

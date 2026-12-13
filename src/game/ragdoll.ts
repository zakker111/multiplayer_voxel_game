import * as THREE from 'three';

/**
 * Visual-only death ragdolls.
 *
 * When a character dies the game hides its live body and hands a clone to this
 * system. The clone's limbs are re-hung under pivots at the shoulders, hips and
 * neck, so instead of one rigid plank tumbling the corpse flails on its joints,
 * hits the ground with a jolt that kicks every limb, then settles into a
 * sprawl with the arms out and the head lolled to one side. Nothing here
 * touches the simulation: bodies block nothing, take no damage and are never
 * read back.
 *
 * Cost control: a fixed cap of corpses, no physics engine, no raycasts. Each
 * ragdoll is one cloned group of the character's own boxes (geometry and
 * materials are shared with the original) plus a handful of empty pivot groups,
 * stepped with a few multiplications per joint per frame. The boxes are not
 * drawn by the clone: it hands its posed parts to the same instanced batches
 * that draw the living bodies, so a corpse costs a few instances instead of a
 * draw call per box (19 of them, or ~300 calls with a dozen bodies down).
 */

const MAX_RAGDOLLS = 14;
const GRAVITY = -18;
const BOUNCE = 0.22;
const SETTLE_SECONDS = 0.45;
const LINGER_SECONDS = 5;
const FADE_SECONDS = 0.5;
/** A body lying flat pivots at the feet; lift it by half its thickness so the
 *  shoulder and head rest on the ground instead of sinking into it. */
const LYING_LIFT = 0.24;
/** Joint heights on the character rig (createBotMesh): hips at 0.6, shoulders
 *  at 1.4, neck at 1.5. A limb box is centred on its middle, so it is
 *  re-parented under a pivot placed at its joint and swings from there. */
const HIP_Y = 0.6;
const SHOULDER_Y = 1.4;
const NECK_Y = 1.5;
/** How fast the limbs flail in the air and how hard the ground kicks them. */
const AIR_FLAIL_MIN = 4;
const AIR_FLAIL_MAX = 9;
const LANDING_KICK = 6;
const SPRING = 55;
/** Close to critical for SPRING, so a kicked limb overshoots a little and then
 *  holds its sprawl instead of swinging through the torso. */
const SPRING_DAMP = 11;
const AIR_DAMP = 1.4;
/** No joint folds past this, so a hard landing splay never bends a limb
 *  through the body. */
const JOINT_LIMIT = 1.6;
/** Slide after touchdown: a corpse skids a little before it stops. */
const SKID_FRICTION = 4.5;

/** One joint: a pivot group with a swing (X, forward/back) and a splay (Z,
 *  out to the side), both sprung to a rest pose once the body is down. */
interface Joint {
  pivot: THREE.Group;
  x: number;
  vx: number;
  restX: number;
  z: number;
  vz: number;
  restZ: number;
}

interface Ragdoll {
  group: THREE.Group;
  velocity: THREE.Vector3;
  spinAxis: THREE.Vector3;
  spin: number;
  age: number;
  landed: boolean;
  restQuat: THREE.Quaternion;
  joints: Joint[];
  skid: THREE.Vector3;
}

const rand = (min: number, max: number): number => min + Math.random() * (max - min);
const sign = (): number => (Math.random() < 0.5 ? -1 : 1);

export class RagdollSystem {
  private readonly items: Ragdoll[] = [];
  private readonly euler = new THREE.Euler();

  /**
   * `onSpawnSource` hands a finished corpse to whatever draws the shared body
   * batches (Game.registerBotPartSource): the clone's parts then keep following
   * their posed pivots inside those batches, and the clone's own meshes sit on
   * a layer the camera skips. Without it the clone draws itself, which is what
   * a standalone use of this class gets.
   */
  constructor(
    private readonly scene: THREE.Scene,
    private readonly onSpawnSource?: (group: THREE.Group) => void,
  ) {}

  /** Throw a limp copy of `source` from `position`. The caller keeps its own
   *  body and is expected to hide it. */
  spawn(source: THREE.Object3D, position: THREE.Vector3, yaw: number): void {
    if (this.items.length >= MAX_RAGDOLLS) this.remove(0);

    const group = source.clone(true) as THREE.Group;
    // Floating name tags and speech sprites stay with the living. The body's
    // boxes are drawn by the shared batches, so the clone's own copies go on
    // the layer the camera skips too, and the bake reads the limbs they hang
    // from. An unbatched clone (no hook) has nothing else to draw it, so it
    // stays on the camera layer.
    group.traverse((object) => {
      if ((object as THREE.Sprite).isSprite) object.visible = false;
      else if ((object as THREE.Mesh).isMesh) object.layers.set(this.onSpawnSource ? 1 : 0);
    });

    const joints = this.hangLimbs(group);

    group.position.copy(position);
    group.rotation.set(0, yaw, 0);
    group.scale.setScalar(1);
    // A clone copies the source's `visible` flag, and online the body is hidden
    // by the state message that can land before `playerDied`: the corpse was
    // then born invisible and never drawn. A corpse is always drawn; the living
    // body is hidden right after the throw by its caller.
    group.visible = true;

    this.scene.add(group);
    this.onSpawnSource?.(group);
    this.items.push({
      group,
      // A body already standing on the ground needs a real toss to read as
      // thrown: enough lift to leave the floor and enough drift to slide on
      // landing, but never so much that it sails out of the fight.
      velocity: new THREE.Vector3((Math.random() - 0.5) * 3.4, 3.2 + Math.random() * 2, (Math.random() - 0.5) * 3.4),
      spinAxis: new THREE.Vector3(Math.random() - 0.5, (Math.random() - 0.5) * 0.3, Math.random() - 0.5).normalize(),
      spin: 3.5 + Math.random() * 4.5,
      age: 0,
      landed: false,
      restQuat: new THREE.Quaternion(),
      joints,
      skid: new THREE.Vector3(),
    });
  }

  /**
   * Re-hang the clone's limbs under pivots at their joints and give each one a
   * random final pose. The rig (createBotMesh) is a flat list of boxes: legs at
   * y 0.3, arms at y 1.1 with |x| 0.4, head/helmet above 1.5 around the centre,
   * and the weapon as a group on the right side. Anything else (torso, gear)
   * stays rigid with the body.
   */
  private hangLimbs(group: THREE.Group): Joint[] {
    const joints: Joint[] = [];
    const armPivots = new Map<number, THREE.Group>();
    const neck = new THREE.Group();
    neck.position.set(0, NECK_Y, 0);
    group.add(neck);
    let neckUsed = false;

    for (const child of [...group.children]) {
      if (child === neck || (child as THREE.Sprite).isSprite) continue;
      if (!(child as THREE.Mesh).isMesh) {
        // The weapon rides the right arm, so it flops with the hand instead of
        // hovering beside the chest.
        if (child.position.x > 0.3 && child.position.y > 0.6) {
          const pivot = this.armPivot(armPivots, group, 1);
          child.position.set(child.position.x - 0.4, child.position.y - SHOULDER_Y, child.position.z);
          pivot.add(child);
        }
        continue;
      }

      if (child.position.y < HIP_Y + 0.05) {
        // A leg: hip pivot, splayed and bent forward on the way down.
        const side = child.position.x < 0 ? -1 : 1;
        const pivot = new THREE.Group();
        pivot.position.set(child.position.x, HIP_Y, 0);
        child.position.y -= HIP_Y;
        pivot.add(child);
        group.add(pivot);
        joints.push(this.joint(pivot, {
          restX: rand(-0.9, 0.5) * side,
          restZ: rand(0.05, 0.55) * side,
        }));
        continue;
      }

      if (Math.abs(child.position.x) > 0.3 && child.position.y > 0.6) {
        // An arm: shoulder pivot, flung out to the side and forward.
        const side = child.position.x < 0 ? -1 : 1;
        const pivot = this.armPivot(armPivots, group, side);
        child.position.set(child.position.x - side * 0.4, child.position.y - SHOULDER_Y, child.position.z);
        pivot.add(child);
        continue;
      }

      if (child.position.y > 1.4) {
        // Head and helmet share the neck pivot so they loll together.
        child.position.y -= NECK_Y;
        neck.add(child);
        neckUsed = true;
      }
    }

    if (neckUsed) {
      joints.push(this.joint(neck, { restX: rand(-0.35, 0.35), restZ: rand(0.3, 0.9) * sign(), flail: 0.6 }));
    }
    for (const [side, pivot] of armPivots) {
      joints.push(this.joint(pivot, { restX: rand(-1.2, -0.3), restZ: rand(0.5, 1.4) * side }));
    }
    return joints;
  }

  private armPivot(map: Map<number, THREE.Group>, group: THREE.Group, side: number): THREE.Group {
    const existing = map.get(side);
    if (existing) return existing;
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.4, SHOULDER_Y, 0);
    group.add(pivot);
    map.set(side, pivot);
    return pivot;
  }

  private joint(pivot: THREE.Group, pose: { restX: number; restZ: number; flail?: number }): Joint {
    const flail = rand(AIR_FLAIL_MIN, AIR_FLAIL_MAX) * (pose.flail ?? 1);
    return {
      pivot,
      x: 0,
      vx: rand(-flail, flail),
      restX: pose.restX,
      z: 0,
      vz: rand(-flail, flail),
      restZ: pose.restZ,
    };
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
        this.flail(item, step, AIR_DAMP, 0);

        const ground = groundAt(position.x, position.z);
        if (position.y <= ground) {
          position.y = ground;
          if (item.age < 1.1 && item.velocity.y < -3) {
            // One small bounce, then it settles where it lands.
            item.velocity.y = -item.velocity.y * BOUNCE;
            this.flail(item, 0.02, 0, LANDING_KICK * 0.6);
            continue;
          }
          item.landed = true;
          position.y = ground + LYING_LIFT;
          // Keep the direction it fell facing, but lay it out flat: a body
          // that dies mid-tumble ends up sprawled rather than upright, and the
          // roll decides which shoulder it comes to rest on.
          const yaw = this.euler.setFromQuaternion(item.group.quaternion, 'YXZ').y;
          const roll = rand(-0.4, 0.4);
          item.restQuat.setFromEuler(this.euler.set(Math.PI / 2, yaw, roll, 'YXZ'));
          // Touchdown jolts every joint and lets the body skid a little.
          this.flail(item, 0, 0, LANDING_KICK);
          item.skid.set(item.velocity.x, 0, item.velocity.z).multiplyScalar(0.55);
        }
        continue;
      }

      // The body keeps sliding and turning a little while the limbs settle.
      if (item.skid.lengthSq() > 1e-4) {
        position.addScaledVector(item.skid, step);
        item.skid.multiplyScalar(Math.max(0, 1 - SKID_FRICTION * step));
      }
      item.group.quaternion.slerp(item.restQuat, Math.min(1, step * (1 / SETTLE_SECONDS)));
      this.flail(item, step, SPRING_DAMP, 0);

      const fade = item.age > LINGER_SECONDS ? 1 - (item.age - LINGER_SECONDS) / FADE_SECONDS : 1;
      item.group.scale.setScalar(Math.max(0.001, fade));
    }
  }

  /** Advance every joint. With `damp` the joints fly free (airborne flail); on
   *  the ground they are springs to their sprawled rest pose. `kick` adds an
   *  impact impulse to both axes. */
  private flail(item: Ragdoll, step: number, damp: number, kick: number): void {
    const settled = item.landed;
    for (const joint of item.joints) {
      if (kick) {
        joint.vx += (Math.random() - 0.5) * kick;
        joint.vz += (Math.random() - 0.5) * kick;
      }
      if (settled) {
        joint.vx += (joint.restX - joint.x) * SPRING * step;
        joint.vz += (joint.restZ - joint.z) * SPRING * step;
      }
      const decay = damp > 0 ? Math.exp(-damp * step) : 1;
      joint.vx *= decay;
      joint.vz *= decay;
      joint.x = Math.max(-JOINT_LIMIT, Math.min(JOINT_LIMIT, joint.x + joint.vx * step));
      joint.z = Math.max(-JOINT_LIMIT, Math.min(JOINT_LIMIT, joint.z + joint.vz * step));
      joint.pivot.rotation.x = joint.x;
      joint.pivot.rotation.z = joint.z;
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

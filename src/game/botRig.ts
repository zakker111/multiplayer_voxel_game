import * as THREE from 'three';
import { BOT_GUN_MODELS, BOT_TOOL_MODELS } from './models/guns';
import { geometryOf, place } from './models/kit';
import { BODY_MODEL, TEAM_COLORS, bodyColor, type Team } from './models/body';

export { TEAM_COLORS };
export type { Team };

/** Builds one part placeholder. The game hands in `botPart`, which allocates a
 *  layer-1 mesh the batches draw; the instancing test hands in a plain mesh.
 *  Both get the same rig, so the test counts the parts the game really has. */
export type BotPartFactory = (
  kind: string,
  geometry: () => THREE.BufferGeometry,
  material: () => THREE.Material,
) => THREE.Object3D;

/** Named parts the game animates. The table lives in models/body.ts. */
const ATTACHED_PARTS = ['head', 'helmet', 'leftArm', 'rightArm', 'leftLeg', 'rightLeg'] as const;

export interface BotRigParts {
  head: THREE.Object3D;
  helmet: THREE.Object3D;
  leftArm: THREE.Object3D;
  rightArm: THREE.Object3D;
  leftLeg: THREE.Object3D;
  rightLeg: THREE.Object3D;
  weaponGroup: THREE.Group;
  spadeGroup: THREE.Group;
  blockGroup: THREE.Group;
}

/**
 * One character's body: torso, head, eyes, helmet, brim, arms, legs, the weapon
 * in the hands and the tools on the belt. The body parts come from BODY_MODEL
 * in models/body.ts.
 *
 * Shared by living bots, remote players, the corpse clone and the instancing
 * regression test (`tests/botParts.test.mjs`), so a part added there is counted
 * by every one of them.
 */
export function createBotRig(
  part: BotPartFactory,
  team: Team,
  weaponType: 'rifle' | 'smg' = 'rifle',
) {
  const group = new THREE.Group();
  group.userData.botMeshRoot = true;

  const named = new Map<string, THREE.Object3D>();
  for (const spec of BODY_MODEL) {
    const kind = spec.kind.split('${team}').join(team);
    const color = bodyColor(team, spec.color);
    const object = part(kind, () => geometryOf(spec), () => new THREE.MeshLambertMaterial({ color }));
    place(object, spec);
    const parent = spec.attach ? named.get(spec.attach) : group;
    if (!parent) {
      throw new Error(`Body part "${spec.name ?? spec.kind}" attaches to unknown part "${spec.attach}"`);
    }
    parent.add(object);
    if (spec.name) named.set(spec.name, object);
  }

  const parts: BotRigParts = {
    head: named.get('head')!,
    helmet: named.get('helmet')!,
    leftArm: named.get('leftArm')!,
    rightArm: named.get('rightArm')!,
    leftLeg: named.get('leftLeg')!,
    rightLeg: named.get('rightLeg')!,
    weaponGroup: new THREE.Group(),
    spadeGroup: new THREE.Group(),
    blockGroup: new THREE.Group(),
  };
  for (const name of ATTACHED_PARTS) {
    if (!named.has(name)) throw new Error(`BODY_MODEL needs a part named "${name}"`);
  }

  // Weapon group (Rifle or SMG). The part tables live in models/guns.ts.
  const weaponGroup = parts.weaponGroup;
  const gun = BOT_GUN_MODELS[weaponType];
  for (const spec of gun.parts) {
    const mesh = part(spec.kind, () => geometryOf(spec), () => new THREE.MeshLambertMaterial({ color: spec.color }));
    place(mesh, spec);
    weaponGroup.add(mesh);
  }
  for (const [name, pos] of Object.entries(gun.sockets)) {
    const socket = new THREE.Object3D();
    socket.name = name;
    socket.position.set(pos[0], pos[1], pos[2]);
    weaponGroup.add(socket);
  }

  weaponGroup.position.set(0.38, 1.1, -0.25);
  group.add(weaponGroup);

  // Spade tool (shown during trench digging)
  const spadeGroup = parts.spadeGroup;
  for (const spec of BOT_TOOL_MODELS.spade) {
    const mesh = part(spec.kind, () => geometryOf(spec), () => new THREE.MeshLambertMaterial({ color: spec.color }));
    place(mesh, spec);
    spadeGroup.add(mesh);
  }
  spadeGroup.position.set(0.4, 1.1, -0.1);
  spadeGroup.visible = false;
  group.add(spadeGroup);

  // Block mesh (shown during cover building)
  const blockGroup = parts.blockGroup;
  for (const spec of BOT_TOOL_MODELS.buildBlock) {
    const mesh = part(spec.kind, () => geometryOf(spec), () => new THREE.MeshLambertMaterial({ color: spec.color }));
    place(mesh, spec);
    blockGroup.add(mesh);
  }
  blockGroup.position.set(0.4, 1.1, -0.1);
  blockGroup.visible = false;
  group.add(blockGroup);

  return { group, parts };
}

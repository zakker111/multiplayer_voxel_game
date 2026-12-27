import * as THREE from 'three';
import { BOT_GUN_MODELS, BOT_TOOL_MODELS, getBotGunParts } from './models/guns';
import { finiteColor, geometryKey, geometryOf, place, type GeometrySpec } from './models/kit';
import { getModelParts } from './modelOverrides';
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
  const bodyGroups = new Map<string, THREE.Group>();
  const bodyParts = getModelParts('body', BODY_MODEL);
  const kindSignatures = new Map<string, string>();
  // Two boxes that share a kind but differ in size or colour each get their
  // own batch key. The game caches a kind's geometry, scale and paint from
  // its first box, so sharing a key would make later boxes borrow the first
  // box's size or colour (for example the exported lower and upper legs).
  const batchKind = (baseKind: string, spec: GeometrySpec, color: number): string => {
    const signature = `${geometryKey(spec)}-${color.toString(16)}`;
    const firstSignature = kindSignatures.get(baseKind);
    if (firstSignature === undefined) {
      kindSignatures.set(baseKind, signature);
      return baseKind;
    }
    return firstSignature === signature ? baseKind : `${baseKind}-${signature}`;
  };
  for (const spec of bodyParts) {
    const kindName = typeof spec.kind === 'string' && spec.kind ? spec.kind : 'body-${team}';
    const baseKind = kindName.split('${team}').join(team);
    // A missing or unknown colour slot must still draw as a visible box.
    const color = finiteColor(spec.tint) ?? bodyColor(team, spec.color);
    const kind = batchKind(baseKind, spec, color);
    const object = part(kind, () => geometryOf(spec), () => new THREE.MeshLambertMaterial({ color }));
    if (typeof spec.group === 'string' && spec.group) {
      // Voxel group: every voxel of a named part turns around one joint holder.
      const groupName = spec.group;
      const pivot = Array.isArray(spec.pivot) ? spec.pivot : [0, 0, 0];
      let holder = bodyGroups.get(groupName);
      if (!holder) {
        holder = new THREE.Group();
        holder.name = groupName;
        holder.position.set(Number(pivot[0]) || 0, Number(pivot[1]) || 0, Number(pivot[2]) || 0);
        group.add(holder);
        bodyGroups.set(groupName, holder);
        named.set(groupName, holder);
      }
      const at = Array.isArray(spec.at) ? spec.at : [0, 0, 0];
      object.position.set(
        (Number(at[0]) || 0) - (Number(pivot[0]) || 0),
        (Number(at[1]) || 0) - (Number(pivot[1]) || 0),
        (Number(at[2]) || 0) - (Number(pivot[2]) || 0),
      );
      if (Array.isArray(spec.rot)) {
        object.rotation.set(Number(spec.rot[0]) || 0, Number(spec.rot[1]) || 0, Number(spec.rot[2]) || 0);
      }
      holder.add(object);
      continue;
    }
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

  // Weapon group (Rifle or SMG). Bots and remote players hold the player gun
  // model, including its iron sights; the editor's player gun edit applies too.
  const weaponGroup = parts.weaponGroup;
  const gun = BOT_GUN_MODELS[weaponType];
  const gunParts = getBotGunParts(weaponType);
  for (const spec of gunParts) {
    const color = spec.tint ?? spec.color;
    const mesh = part(spec.kind, () => geometryOf(spec), () => new THREE.MeshLambertMaterial({ color }));
    // Gun voxels are tiny: beyond the detail radius a bot draws only its body.
    mesh.userData.botPartFine = true;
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
  const spadeParts = getModelParts('botTool:spade', BOT_TOOL_MODELS.spade);
  for (const spec of spadeParts) {
    const color = finiteColor(spec.tint) ?? finiteColor(spec.color) ?? 0x888888;
    const baseKind = typeof spec.kind === 'string' && spec.kind ? spec.kind : 'spade';
    const kind = batchKind(baseKind, spec, color);
    const mesh = part(kind, () => geometryOf(spec), () => new THREE.MeshLambertMaterial({ color }));
    mesh.userData.botPartFine = true;
    place(mesh, spec);
    spadeGroup.add(mesh);
  }
  spadeGroup.position.set(0.4, 1.1, -0.1);
  spadeGroup.visible = false;
  group.add(spadeGroup);

  // Block mesh (shown during cover building)
  const blockGroup = parts.blockGroup;
  const blockParts = getModelParts('botTool:buildBlock', BOT_TOOL_MODELS.buildBlock);
  for (const spec of blockParts) {
    const color = finiteColor(spec.tint) ?? finiteColor(spec.color) ?? 0x888888;
    const baseKind = typeof spec.kind === 'string' && spec.kind ? spec.kind : 'build-block';
    const kind = batchKind(baseKind, spec, color);
    const mesh = part(kind, () => geometryOf(spec), () => new THREE.MeshLambertMaterial({ color }));
    mesh.userData.botPartFine = true;
    place(mesh, spec);
    blockGroup.add(mesh);
  }
  blockGroup.position.set(0.4, 1.1, -0.1);
  blockGroup.visible = false;
  group.add(blockGroup);

  // Everything but the joints the game animates keeps its local transform for
  // its whole life, so the part bake can skip its change test every frame.
  const animated = new Set<THREE.Object3D>([
    parts.head, parts.helmet, parts.leftArm, parts.rightArm,
    parts.leftLeg, parts.rightLeg, parts.weaponGroup, parts.spadeGroup, parts.blockGroup,
  ]);
  for (const object of [group, ...collectRigNodes(group)]) {
    if (!animated.has(object)) object.userData.botPartStatic = true;
  }

  return { group, parts };
}

/** Every object under a rig, parents before children. */
function collectRigNodes(root: THREE.Object3D): THREE.Object3D[] {
  const out: THREE.Object3D[] = [];
  const stack = [...root.children];
  while (stack.length > 0) {
    const object = stack.pop()!;
    out.push(object);
    for (const child of object.children) stack.push(child);
  }
  return out;
}

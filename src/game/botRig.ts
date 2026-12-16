import * as THREE from 'three';
import { BOT_GUN_MODELS, BOT_TOOL_MODELS } from './models/guns';
import { geometryOf, place } from './models/kit';

/** The two sides a body can belong to ("red" | "blue" in shared/types). */
export type Team = 'red' | 'blue';

/** Team palette for a body: torso/arms, helmet/brim, legs. */
export const TEAM_COLORS: Record<Team, { body: number; accent: number; legs: number; label: string }> = {
  red: { body: 0xcc2222, accent: 0xff4444, legs: 0x661111, label: 'RED' },
  blue: { body: 0x2244cc, accent: 0x4488ff, legs: 0x112266, label: 'BLUE' },
};

/** Builds one part placeholder. The game hands in `botPart`, which allocates a
 *  layer-1 mesh the batches draw; the instancing test hands in a plain mesh.
 *  Both get the same rig, so the test counts the parts the game really has. */
export type BotPartFactory = (
  kind: string,
  geometry: () => THREE.BufferGeometry,
  material: () => THREE.Material,
) => THREE.Object3D;

/**
 * One character's body: torso, head, eyes, helmet, brim, arms, legs, the weapon
 * in the hands and the tools on the belt.
 *
 * Shared by living bots, remote players, the corpse clone and the instancing
 * regression test (`tests/botParts.test.mjs`), so a part added here is counted
 * by every one of them.
 */
export function createBotRig(
  part: BotPartFactory,
  team: Team,
  weaponType: 'rifle' | 'smg' = 'rifle',
) {
  const colors = TEAM_COLORS[team];
  const group = new THREE.Group();
  group.userData.botMeshRoot = true;

  // Body (torso)
  const body = part(`body-${team}`, () => new THREE.BoxGeometry(0.6, 0.8, 0.4), () => new THREE.MeshLambertMaterial({ color: colors.body }));
  body.position.y = 1.1;
  group.add(body);

  // Head
  const head = part('head', () => new THREE.BoxGeometry(0.4, 0.4, 0.4), () => new THREE.MeshLambertMaterial({ color: 0xffdbac }));
  head.position.y = 1.8;
  group.add(head);

  // Tactical Eyes / Goggles facing forward along -Z
  const eye = () => part('eye', () => new THREE.BoxGeometry(0.08, 0.05, 0.03), () => new THREE.MeshLambertMaterial({ color: 0x111111 }));
  const leftEye = eye();
  leftEye.position.set(-0.09, 0.03, -0.205);
  head.add(leftEye);
  const rightEye = eye();
  rightEye.position.set(0.09, 0.03, -0.205);
  head.add(rightEye);

  // Helmet with forward visor brim extending along -Z
  const helmet = part(`helmet-${team}`, () => new THREE.BoxGeometry(0.46, 0.2, 0.46), () => new THREE.MeshLambertMaterial({ color: colors.accent }));
  helmet.position.y = 2.05;
  group.add(helmet);

  const brim = part(`brim-${team}`, () => new THREE.BoxGeometry(0.46, 0.04, 0.1), () => new THREE.MeshLambertMaterial({ color: colors.accent }));
  brim.position.set(0, -0.07, -0.26);
  helmet.add(brim);

  // Left arm
  const leftArm = part(`arm-${team}`, () => new THREE.BoxGeometry(0.18, 0.6, 0.2), () => new THREE.MeshLambertMaterial({ color: colors.body }));
  leftArm.position.set(-0.4, 1.1, 0);
  group.add(leftArm);

  // Right arm
  const rightArm = part(`arm-${team}`, () => new THREE.BoxGeometry(0.18, 0.6, 0.2), () => new THREE.MeshLambertMaterial({ color: colors.body }));
  rightArm.position.set(0.4, 1.1, 0);
  group.add(rightArm);

  // Left leg
  const leftLeg = part(`leg-${team}`, () => new THREE.BoxGeometry(0.2, 0.6, 0.25), () => new THREE.MeshLambertMaterial({ color: colors.legs }));
  leftLeg.position.set(-0.15, 0.3, 0);
  group.add(leftLeg);

  // Right leg
  const rightLeg = part(`leg-${team}`, () => new THREE.BoxGeometry(0.2, 0.6, 0.25), () => new THREE.MeshLambertMaterial({ color: colors.legs }));
  rightLeg.position.set(0.15, 0.3, 0);
  group.add(rightLeg);

  // Weapon group (Rifle or SMG). The part tables live in models/guns.ts.
  const weaponGroup = new THREE.Group();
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
  const spadeGroup = new THREE.Group();
  for (const spec of BOT_TOOL_MODELS.spade) {
    const mesh = part(spec.kind, () => geometryOf(spec), () => new THREE.MeshLambertMaterial({ color: spec.color }));
    place(mesh, spec);
    spadeGroup.add(mesh);
  }
  spadeGroup.position.set(0.4, 1.1, -0.1);
  spadeGroup.visible = false;
  group.add(spadeGroup);

  // Block mesh (shown during cover building)
  const blockGroup = new THREE.Group();
  for (const spec of BOT_TOOL_MODELS.buildBlock) {
    const mesh = part(spec.kind, () => geometryOf(spec), () => new THREE.MeshLambertMaterial({ color: spec.color }));
    place(mesh, spec);
    blockGroup.add(mesh);
  }
  blockGroup.position.set(0.4, 1.1, -0.1);
  blockGroup.visible = false;
  group.add(blockGroup);

  const parts = {
    head,
    helmet,
    leftArm,
    rightArm,
    leftLeg,
    rightLeg,
    weaponGroup,
    spadeGroup,
    blockGroup,
  };

  return { group, parts };
}

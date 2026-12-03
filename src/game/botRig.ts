import * as THREE from 'three';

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

  // Weapon group (Rifle or SMG)
  const weaponGroup = new THREE.Group();
  if (weaponType === 'rifle') {
    // Long wooden rifle stock
    const stock = part('rifle-stock', () => new THREE.BoxGeometry(0.07, 0.12, 0.38), () => new THREE.MeshLambertMaterial({ color: 0x7a4b28 }));
    stock.position.set(0, 0, 0.12);
    weaponGroup.add(stock);

    // Dark metal receiver
    const receiver = part('rifle-receiver', () => new THREE.BoxGeometry(0.075, 0.08, 0.26), () => new THREE.MeshLambertMaterial({ color: 0x2e2e2e }));
    receiver.position.set(0, 0.02, -0.15);
    weaponGroup.add(receiver);

    // Long cylindrical rifle barrel
    const barrel = part('rifle-barrel', () => new THREE.CylinderGeometry(0.018, 0.018, 0.52, 8), () => new THREE.MeshLambertMaterial({ color: 0x161616 }));
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.03, -0.45);
    weaponGroup.add(barrel);

    // Front iron sight
    const sight = part('rifle-sight', () => new THREE.BoxGeometry(0.015, 0.03, 0.02), () => new THREE.MeshLambertMaterial({ color: 0x111111 }));
    sight.position.set(0, 0.06, -0.65);
    weaponGroup.add(sight);

    // Bot rifle barrel muzzle locator
    const botMuzzle = new THREE.Object3D();
    botMuzzle.name = 'barrelMuzzle';
    botMuzzle.position.set(0, 0.03, -0.72);
    weaponGroup.add(botMuzzle);

    // Bot rifle receiver ejection port locator
    const botEjection = new THREE.Object3D();
    botEjection.name = 'ejectionPort';
    botEjection.position.set(0.045, 0.03, -0.15);
    weaponGroup.add(botEjection);
  } else {
    // SMG: Compact receiver
    const bodySmg = part('smg-body', () => new THREE.BoxGeometry(0.08, 0.1, 0.32), () => new THREE.MeshLambertMaterial({ color: 0x252525 }));
    bodySmg.position.set(0, 0, -0.08);
    weaponGroup.add(bodySmg);

    // Distinctive drum magazine
    const drum = part('smg-drum', () => new THREE.CylinderGeometry(0.075, 0.075, 0.08, 12), () => new THREE.MeshLambertMaterial({ color: 0x141414 }));
    drum.position.set(0, -0.09, -0.06);
    weaponGroup.add(drum);

    // Tactical front foregrip
    const grip = part('smg-grip', () => new THREE.BoxGeometry(0.035, 0.11, 0.035), () => new THREE.MeshLambertMaterial({ color: 0x181818 }));
    grip.position.set(0, -0.08, -0.22);
    weaponGroup.add(grip);

    // Short barrel shroud
    const barrel = part('smg-barrel', () => new THREE.CylinderGeometry(0.028, 0.028, 0.22, 8), () => new THREE.MeshLambertMaterial({ color: 0x111111 }));
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.02, -0.32);
    weaponGroup.add(barrel);

    // Bot SMG barrel muzzle locator
    const botMuzzle = new THREE.Object3D();
    botMuzzle.name = 'barrelMuzzle';
    botMuzzle.position.set(0, 0.02, -0.44);
    weaponGroup.add(botMuzzle);

    // Bot SMG receiver ejection port locator
    const botEjection = new THREE.Object3D();
    botEjection.name = 'ejectionPort';
    botEjection.position.set(0.048, 0.02, -0.08);
    weaponGroup.add(botEjection);
  }

  weaponGroup.position.set(0.38, 1.1, -0.25);
  group.add(weaponGroup);

  // Spade tool (shown during trench digging)
  const spadeGroup = new THREE.Group();
  const spadeHandle = part('spade-handle', () => new THREE.CylinderGeometry(0.02, 0.02, 0.65, 8), () => new THREE.MeshLambertMaterial({ color: 0x8b5a2b }));
  spadeHandle.rotation.x = Math.PI / 3;
  spadeGroup.add(spadeHandle);

  const spadeBlade = part('spade-blade', () => new THREE.BoxGeometry(0.18, 0.02, 0.22), () => new THREE.MeshLambertMaterial({ color: 0x888888 }));
  spadeBlade.position.set(0, -0.25, -0.22);
  spadeGroup.add(spadeBlade);
  spadeGroup.position.set(0.4, 1.1, -0.1);
  spadeGroup.visible = false;
  group.add(spadeGroup);

  // Block mesh (shown during cover building)
  const blockGroup = new THREE.Group();
  const miniBlock = part('build-block', () => new THREE.BoxGeometry(0.24, 0.24, 0.24), () => new THREE.MeshLambertMaterial({ color: 0x4a7c59 }));
  miniBlock.position.set(0, 0, -0.2);
  blockGroup.add(miniBlock);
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

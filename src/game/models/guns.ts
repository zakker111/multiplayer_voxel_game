import * as THREE from 'three';
import type { EquipmentId, WeaponId } from '../../shared/types';
import { geometryOf, place, type GeometrySpec, type Placement, type Vec3 } from './kit';
import { getModelParts } from '../modelOverrides';
import { voxelizeParts } from './voxel';

/**
 * GUN MODELS
 * ==========
 * Edit the tables in this file to change how guns look. All distances are
 * metres; `at` is always the centre of the part, in the parent's local space
 * (the gun origin). -Z is the muzzle direction, +Y is up.
 *
 * - First-person guns: FIRST_PERSON_MODELS (rifle, smg, spade, pickaxe).
 * - Bots' guns and tools: BOT_GUN_MODELS (rifle, smg), BOT_TOOL_MODELS (spade, build block).
 * - Sight height / aim pose: IRON_SIGHTS at the top of this file.
 *
 * The iron-sight parts are generated from IRON_SIGHTS so the front post, rear
 * notch/ring and the aim ray stay aligned. Change `sightY` to move the whole
 * sight line, or `frontZ` / `rearZ` to slide the sights along the barrel.
 * Keep the marker names ('rifleFrontPost', 'rifleRearSightLeft/Right',
 * 'smgFrontPost', 'smgRearSightRing', 'barrelMuzzle', 'ejectionPort') and the
 * bot part counts; the model tests check them.
 */

/** First-person iron sights for both guns. The front post tip, the rear
 *  notch/ring centre and the camera's eye line all sit at `sightY` above the
 *  gun origin, so the ADS pose puts the sight line exactly on the aim ray
 *  (screen centre) — the same ray bullets follow. */
export interface IronSightSpec {
  /** Local height of the sight line above the gun origin. */
  sightY: number;
  /** How far the gun origin sits in front of the eye while aiming (metres). */
  adsDistance: number;
  /** Local z of the rear sight (nearer the eye) and the front sight post. */
  rearZ: number;
  frontZ: number;
}

export const IRON_SIGHTS: Record<WeaponId, IronSightSpec> = {
  rifle: { sightY: 0.1, adsDistance: 0.72, rearZ: 0.03, frontZ: -0.9 },
  smg: { sightY: 0.1, adsDistance: 0.6, rearZ: 0.02, frontZ: -0.56 },
};

/** Camera-space ADS pose for one gun: y = -sightY puts the sight line on the
 *  camera axis, z = -adsDistance sets how far the gun sits from the eye. */
export function ironSightAdsPosition(gun: WeaponId): THREE.Vector3 {
  const spec = IRON_SIGHTS[gun];
  return new THREE.Vector3(0, -spec.sightY, -spec.adsDistance);
}

/** Colours and finishes for first-person gun parts. */
export type GunMaterialKey =
  | 'gunMetal'
  | 'darkSteel'
  | 'barrelMetal'
  | 'wood'
  | 'woodDark'
  | 'brass'
  | 'toolWood'
  | 'toolSteel';

interface GunMaterialDef {
  color: number;
  metalness?: number;
  roughness?: number;
  /** Tools use the cheaper Lambert material, like the rest of the tool props. */
  lambert?: boolean;
}

export const GUN_MATERIALS: Record<GunMaterialKey, GunMaterialDef> = {
  gunMetal: { color: 0x4d5358, metalness: 0.65, roughness: 0.4 },
  darkSteel: { color: 0x24282c, metalness: 0.6, roughness: 0.36 },
  barrelMetal: { color: 0x383d42, metalness: 0.75, roughness: 0.28 },
  wood: { color: 0x6b3f22, metalness: 0.05, roughness: 0.82 },
  woodDark: { color: 0x452715, metalness: 0.05, roughness: 0.86 },
  brass: { color: 0xc9a24a, metalness: 0.6, roughness: 0.35 },
  toolWood: { color: 0x6b4423, lambert: true },
  toolSteel: { color: 0x888888, lambert: true },
};

export type GunPart = GeometrySpec & Placement & {
  /** Material key from GUN_MATERIALS. */
  mat: GunMaterialKey;
  /** Name needed by gameplay or tests (sight parts, sockets). */
  name?: string;
  /** Editor colour override in hex. Omit to use the material colour. */
  tint?: number;
};

export interface GunModel {
  parts: GunPart[];
  /** Adds the generated rifle/SMG iron sights from IRON_SIGHTS. */
  sights?: WeaponId;
  /** Named points attached to the gun: [x, y, z] in gun space. */
  sockets?: Record<string, Vec3>;
}

/**
 * First-person gun models. Change a part's `size`, `at`, `mat` or `rot`, add a
 * new part to `parts`, or add a socket marker to `sockets`.
 */
const FIRST_PERSON_DESIGN: Record<EquipmentId, GunModel> = {
  // Rifle (M1 Garand style): the stock drops away below the sight line, the
  // receiver carries a tall rear notch leaf, and the hooded front post tip
  // (with a brass bead) marks the point of aim.
  rifle: {
    parts: [
      { shape: 'box', size: [0.062, 0.07, 0.42], at: [0, 0, -0.08], mat: 'gunMetal' },
      // Stock: a slimmer wrist into a wider butt, with a dark butt plate.
      { shape: 'box', size: [0.048, 0.06, 0.1], at: [0, -0.015, 0.145], mat: 'wood' },
      { shape: 'box', size: [0.06, 0.08, 0.15], at: [0, -0.04, 0.26], mat: 'wood' },
      { shape: 'box', size: [0.064, 0.084, 0.008], at: [0, -0.04, 0.339], mat: 'woodDark' },
      { shape: 'box', size: [0.054, 0.042, 0.5], at: [0, 0.002, -0.56], mat: 'wood' },
      { shape: 'cylinder', radius: 0.013, height: 0.55, segments: 10, at: [0, 0.018, -0.655], rot: [Math.PI / 2, 0, 0], mat: 'barrelMetal' },
      { shape: 'box', size: [0.016, 0.014, 0.055], at: [0.036, 0.012, 0], mat: 'gunMetal' }, // bolt handle
    ],
    sights: 'rifle',
    sockets: {
      barrelMuzzle: [0, 0.018, -0.93],
      ejectionPort: [0.036, 0.02, -0.05],
    },
  },

  // SMG (Thompson style): rear peep/aperture ring on a raised tower and a
  // hooded front post with a brass bead.
  smg: {
    parts: [
      { shape: 'box', size: [0.072, 0.072, 0.36], at: [0, 0, -0.1], mat: 'gunMetal' },
      { shape: 'box', size: [0.052, 0.03, 0.18], at: [0, -0.05, -0.06], mat: 'gunMetal' },
      { shape: 'box', size: [0.046, 0.058, 0.08], at: [0, -0.015, 0.14], mat: 'wood' },
      { shape: 'box', size: [0.056, 0.075, 0.12], at: [0, -0.035, 0.235], mat: 'wood' },
      { shape: 'box', size: [0.06, 0.079, 0.008], at: [0, -0.035, 0.299], mat: 'woodDark' },
      { shape: 'box', size: [0.05, 0.036, 0.2], at: [0, -0.008, -0.4], mat: 'wood' },
      { shape: 'cylinder', radius: 0.012, height: 0.34, segments: 10, at: [0, 0.016, -0.45], rot: [Math.PI / 2, 0, 0], mat: 'barrelMetal' },
    ],
    sights: 'smg',
    sockets: {
      barrelMuzzle: [0, 0.016, -0.62],
      ejectionPort: [0.04, 0.02, -0.08],
    },
  },

  spade: {
    parts: [
      { shape: 'cylinder', radius: 0.02, height: 0.5, segments: 8, at: [0, 0, -0.2], mat: 'toolWood' },
      { shape: 'box', size: [0.15, 0.02, 0.2], at: [0, -0.25, -0.45], mat: 'toolSteel' },
    ],
  },

  pickaxe: {
    parts: [
      { shape: 'cylinder', radius: 0.02, height: 0.5, segments: 8, at: [0, 0, -0.2], mat: 'toolWood' },
      { shape: 'box', size: [0.25, 0.04, 0.04], at: [0, 0.25, -0.45], mat: 'toolSteel' },
    ],
  },
};

/** Voxel build of the first-person guns and tools: 0.05 m blocks, same size. */
export const FIRST_PERSON_MODELS: Record<EquipmentId, GunModel> = Object.fromEntries(
  (Object.keys(FIRST_PERSON_DESIGN) as EquipmentId[]).map(type => [
    type,
    { ...FIRST_PERSON_DESIGN[type], parts: voxelizeParts(FIRST_PERSON_DESIGN[type].parts, 0.05) },
  ]),
) as Record<EquipmentId, GunModel>;

const firstPersonMaterials = new Map<string, THREE.Material>();

function firstPersonMaterial(key: GunMaterialKey, tint?: number): THREE.Material {
  const cacheKey = tint === undefined ? key : `${key}:${tint}`;
  let material = firstPersonMaterials.get(cacheKey);
  if (!material) {
    const def = GUN_MATERIALS[key];
    const color = tint ?? def.color;
    material = def.lambert
      ? new THREE.MeshLambertMaterial({ color })
      : new THREE.MeshStandardMaterial({ color, metalness: def.metalness, roughness: def.roughness });
    firstPersonMaterials.set(cacheKey, material);
  }
  return material;
}

function sightBox(
  group: THREE.Group,
  w: number, h: number, d: number,
  mat: GunMaterialKey,
  x: number, y: number, z: number,
  name?: string,
): THREE.Mesh {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), firstPersonMaterial(mat));
  mesh.position.set(x, y, z);
  if (name) mesh.name = name;
  group.add(mesh);
  return mesh;
}

/** Rifle sights: ramp, front post with brass bead, rear leaf with two ears. */
function addRifleSights(group: THREE.Group): void {
  const s = IRON_SIGHTS.rifle;
  sightBox(group, 0.022, 0.045, 0.032, 'darkSteel', 0, 0.0535, s.frontZ);
  const postH = s.sightY - 0.076;
  sightBox(group, 0.009, postH, 0.012, 'darkSteel', 0, 0.076 + postH / 2, s.frontZ, 'rifleFrontPost');
  sightBox(group, 0.0105, 0.004, 0.013, 'brass', 0, s.sightY + 0.0005, s.frontZ - 0.001);
  const earBase = 0.076;
  sightBox(group, 0.026, earBase - 0.035, 0.03, 'darkSteel', 0, (0.035 + earBase) / 2, s.rearZ);
  const earH = s.sightY - earBase;
  sightBox(group, 0.010, earH, 0.018, 'darkSteel', -0.018, earBase + earH / 2, s.rearZ, 'rifleRearSightLeft');
  sightBox(group, 0.010, earH, 0.018, 'darkSteel', 0.018, earBase + earH / 2, s.rearZ, 'rifleRearSightRight');
}

/** SMG sights: hooded front post with bead, rear tower with aperture ring. */
function addSmgSights(group: THREE.Group): void {
  const s = IRON_SIGHTS.smg;
  sightBox(group, 0.02, 0.047, 0.03, 'darkSteel', 0, 0.0515, s.frontZ);
  const postH = s.sightY - 0.075;
  sightBox(group, 0.009, postH, 0.012, 'darkSteel', 0, 0.075 + postH / 2, s.frontZ, 'smgFrontPost');
  sightBox(group, 0.0105, 0.004, 0.013, 'brass', 0, s.sightY + 0.0005, s.frontZ - 0.001);
  sightBox(group, 0.004, 0.058, 0.012, 'darkSteel', -0.015, 0.067, s.frontZ);
  sightBox(group, 0.004, 0.058, 0.012, 'darkSteel', 0.015, 0.067, s.frontZ);
  sightBox(group, 0.024, 0.044, 0.024, 'darkSteel', 0, 0.058, s.rearZ);
  // Voxel ring: small cubes around the aperture, same outer size as a torus.
  const ring = new THREE.Group();
  ring.name = 'smgRearSightRing';
  ring.position.set(0, s.sightY, s.rearZ);
  const ringRadius = 0.019;
  const cube = 0.0064;
  for (let i = 0; i < 12; i++) {
    const angle = (i / 12) * Math.PI * 2;
    sightBox(ring, cube, cube, cube, 'darkSteel', Math.cos(angle) * ringRadius, Math.sin(angle) * ringRadius, 0);
  }
  group.add(ring);
}

/** Build one first-person gun (or tool) model from FIRST_PERSON_MODELS. */
export function buildFirstPersonWeapon(type: EquipmentId): THREE.Group {
  const model = FIRST_PERSON_MODELS[type];
  const group = new THREE.Group();
  for (const spec of getModelParts(`fp:${type}`, model.parts)) {
    const mesh = new THREE.Mesh(geometryOf(spec), firstPersonMaterial(spec.mat, spec.tint));
    place(mesh, spec);
    if (spec.name) mesh.name = spec.name;
    group.add(mesh);
  }
  if (model.sights === 'rifle') addRifleSights(group);
  else if (model.sights === 'smg') addSmgSights(group);
  for (const [name, pos] of Object.entries(model.sockets ?? {})) {
    const socket = new THREE.Object3D();
    socket.name = name;
    socket.position.set(pos[0], pos[1], pos[2]);
    group.add(socket);
  }
  return group;
}

/** One part of a bot's held gun or tool. Bots use flat Lambert colours and batch by `kind`. */
export type BotGunPart = GeometrySpec & Placement & {
  kind: string;
  color: number;
  /** Editor colour override in hex. Omit to use `color`. */
  tint?: number;
};

export interface BotGunModel {
  parts: BotGunPart[];
  sockets: Record<string, Vec3>;
}

/** Third-person guns held by bots and remote players. */
const BOT_GUN_DESIGN: Record<WeaponId, BotGunModel> = {
  rifle: {
    parts: [
      { kind: 'rifle-stock', shape: 'box', size: [0.07, 0.12, 0.38], at: [0, 0, 0.12], color: 0x7a4b28 },
      { kind: 'rifle-receiver', shape: 'box', size: [0.075, 0.08, 0.26], at: [0, 0.02, -0.15], color: 0x2e2e2e },
      { kind: 'rifle-barrel', shape: 'cylinder', radius: 0.018, height: 0.52, segments: 8, at: [0, 0.03, -0.45], rot: [Math.PI / 2, 0, 0], color: 0x161616 },
      { kind: 'rifle-sight', shape: 'box', size: [0.015, 0.03, 0.02], at: [0, 0.06, -0.65], color: 0x111111 },
    ],
    sockets: {
      barrelMuzzle: [0, 0.03, -0.72],
      ejectionPort: [0.045, 0.03, -0.15],
    },
  },
  smg: {
    parts: [
      { kind: 'smg-body', shape: 'box', size: [0.08, 0.1, 0.32], at: [0, 0, -0.08], color: 0x252525 },
      { kind: 'smg-drum', shape: 'cylinder', radius: 0.075, height: 0.08, segments: 12, at: [0, -0.09, -0.06], color: 0x141414 },
      { kind: 'smg-grip', shape: 'box', size: [0.035, 0.11, 0.035], at: [0, -0.08, -0.22], color: 0x181818 },
      { kind: 'smg-barrel', shape: 'cylinder', radius: 0.028, height: 0.22, segments: 8, at: [0, 0.02, -0.32], rot: [Math.PI / 2, 0, 0], color: 0x111111 },
    ],
    sockets: {
      barrelMuzzle: [0, 0.02, -0.44],
      ejectionPort: [0.048, 0.02, -0.08],
    },
  },
};

/** Voxel build of the third-person guns: 0.12 m blocks, same size and sockets. */
export const BOT_GUN_MODELS: Record<WeaponId, BotGunModel> = Object.fromEntries(
  (Object.keys(BOT_GUN_DESIGN) as WeaponId[]).map(type => [
    type,
    { ...BOT_GUN_DESIGN[type], parts: voxelizeParts(BOT_GUN_DESIGN[type].parts, 0.12) },
  ]),
) as Record<WeaponId, BotGunModel>;

/** Bot spade and build-block props (shown during trench digging and cover building). */
const BOT_TOOL_DESIGN: Record<'spade' | 'buildBlock', BotGunPart[]> = {
  spade: [
    { kind: 'spade-handle', shape: 'cylinder', radius: 0.02, height: 0.65, segments: 8, at: [0, 0, 0], rot: [Math.PI / 3, 0, 0], color: 0x8b5a2b },
    { kind: 'spade-blade', shape: 'box', size: [0.18, 0.02, 0.22], at: [0, -0.25, -0.22], color: 0x888888 },
  ],
  buildBlock: [
    { kind: 'build-block', shape: 'box', size: [0.24, 0.24, 0.24], at: [0, 0, -0.2], color: 0x4a7c59 },
  ],
};

/** Voxel build of the bot tools: the spade uses 0.12 m blocks; the block stays one voxel. */
export const BOT_TOOL_MODELS: Record<'spade' | 'buildBlock', BotGunPart[]> = {
  spade: voxelizeParts(BOT_TOOL_DESIGN.spade, 0.12),
  buildBlock: voxelizeParts(BOT_TOOL_DESIGN.buildBlock, 0.24),
};

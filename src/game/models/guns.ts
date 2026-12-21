import * as THREE from 'three';
import type { EquipmentId, WeaponId } from '../../shared/types';
import { finiteColor, geometryKey, geometryOf, ownValue, place, type GeometrySpec, type Placement, type Vec3 } from './kit';
import { getAllModelParts, getModelParts } from '../modelOverrides';
import { voxelizeParts } from './voxel';
import rifleBodyParts from '../../../models/fp-rifle.json';
import smgBodyParts from '../../../models/fp-smg.json';
import spadeBodyParts from '../../../models/fp-spade.json';
import pickaxeBodyParts from '../../../models/fp-pickaxe.json';
import rifleSightPartsJson from '../../../models/fp-rifle-sights.json';
import smgSightPartsJson from '../../../models/fp-smg-sights.json';

/**
 * GUN MODELS
 * ==========
 * Gun part lists live in JSON files in `models/` so you can edit them in
 * GitHub or in the in-game editor. This file loads them and builds the guns.
 *
 * JSON files:
 * - `models/fp-rifle.json` / `models/fp-smg.json` (gun body voxels)
 * - `models/fp-rifle-sights.json` / `models/fp-smg-sights.json` (iron sights)
 *
 * Each part is one box voxel: {shape, size:[x,y,z], at:[x,y,z], mat}. Optional
 * fields: name, rot, tint. All distances are metres. `at` is the centre of the
 * part in gun space. -Z is the muzzle direction, +Y is up.
 *
 * The editor can also save an override in the browser. A saved override is
 * used instead of the JSON file for that model group.
 *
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
  // The scene has no environment map, so a very high metalness reads almost
  // black under direct light. Moderately metallic paints keep the steel look
  // while still showing the sun and sky colour on each face.
  gunMetal: { color: 0x6c757d, metalness: 0.32, roughness: 0.5 },
  darkSteel: { color: 0x3c4248, metalness: 0.28, roughness: 0.5 },
  barrelMetal: { color: 0x545c64, metalness: 0.36, roughness: 0.42 },
  wood: { color: 0x85512d, metalness: 0.05, roughness: 0.8 },
  woodDark: { color: 0x59341f, metalness: 0.04, roughness: 0.85 },
  brass: { color: 0xc9a24a, metalness: 0.4, roughness: 0.42 },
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
  /** Adds the rifle/SMG iron sights from models/fp-<type>-sights.json. */
  sights?: WeaponId;
  /** Named points attached to the gun: [x, y, z] in gun space. */
  sockets?: Record<string, Vec3>;
}

/**
 * First-person gun and tool models. Change a part's `size`, `at`, `mat` or
 * `rot`, add a new part to `parts`, or add a socket marker to `sockets`.
 */
export const FIRST_PERSON_MODELS: Record<EquipmentId, GunModel> = {
  rifle: {
    parts: rifleBodyParts as unknown as GunPart[],
    sights: 'rifle',
    sockets: {
      barrelMuzzle: [0, 0.018, -0.93],
      ejectionPort: [0.036, 0.02, -0.05],
    },
  },
  smg: {
    parts: smgBodyParts as unknown as GunPart[],
    sights: 'smg',
    sockets: {
      barrelMuzzle: [0, 0.016, -0.62],
      ejectionPort: [0.04, 0.02, -0.08],
    },
  },
  spade: {
    parts: spadeBodyParts as unknown as GunPart[],
  },
  pickaxe: {
    parts: pickaxeBodyParts as unknown as GunPart[],
  },
} as unknown as Record<EquipmentId, GunModel>;

const firstPersonMaterials = new Map<string, THREE.Material>();

function firstPersonMaterial(key: GunMaterialKey | string | undefined, tint?: number): THREE.Material {
  const safeKey = ownValue<GunMaterialDef>(GUN_MATERIALS, key) ? key as GunMaterialKey : 'gunMetal';
  const safeTint = finiteColor(tint);
  const cacheKey = safeTint === undefined ? safeKey : `${safeKey}:${safeTint}`;
  let material = firstPersonMaterials.get(cacheKey);
  if (!material) {
    // Unknown or missing materials get the visible gun-metal paint, never a
    // thrown build that leaves the rest of the tool or gun undrawn.
    const def = GUN_MATERIALS[safeKey];
    const color = safeTint ?? def.color;
    material = def.lambert
      ? new THREE.MeshLambertMaterial({ color })
      : new THREE.MeshStandardMaterial({ color, metalness: def.metalness, roughness: def.roughness });
    firstPersonMaterials.set(cacheKey, material);
  }
  return material;
}

const RIFLE_SIGHT_DEFAULTS = rifleSightPartsJson as unknown as GunPart[];
const SMG_SIGHT_DEFAULTS = smgSightPartsJson as unknown as GunPart[];

/** The default iron-sight boxes for one gun. The editor can override them. */
export function ironSightParts(weapon: WeaponId): GunPart[] {
  return (weapon === 'rifle' ? RIFLE_SIGHT_DEFAULTS : SMG_SIGHT_DEFAULTS).map(part => ({ ...part }));
}

/** Override key for one gun's editable parts. The body and its iron sights
 *  are one editable model. Older saves could keep sights under a second key. */
export function gunSightsKey(type: WeaponId): string {
  return `fp:${type}:sights`;
}

/** Every default box of one gun: body plus iron sights, in edit order. */
export function gunDefaultParts(type: WeaponId): GunPart[] {
  return [...FIRST_PERSON_MODELS[type].parts, ...ironSightParts(type)];
}

/** All boxes of one gun, including its iron sights, from one saved override.
 *  Old saves may hold the body under `fp:<type>` and the sights under
 *  `fp:<type>:sights`; those are merged here so old edits still show. */
export function gunModelParts(type: WeaponId): GunPart[] {
  const all = getAllModelParts();
  const bodyDefaults = FIRST_PERSON_MODELS[type].parts;
  const sightDefaults = ironSightParts(type);
  const savedCombined = all[`fp:${type}`];
  const savedSights = all[gunSightsKey(type)];
  const legacySights = Array.isArray(savedSights) ? savedSights as unknown as GunPart[] : sightDefaults;
  if (Array.isArray(savedCombined)) {
    const combined = savedCombined as unknown as GunPart[];
    const sightNames = new Set(sightDefaults.map(part => part.name).filter(Boolean));
    const hasSights = combined.some(part => typeof part.name === 'string' && sightNames.has(part.name));
    // A body-only save from the old editor has no named sight boxes.
    return hasSights ? combined : [...combined, ...legacySights];
  }
  return [...bodyDefaults, ...legacySights];
}

/** Build one first-person gun (or tool) model from FIRST_PERSON_MODELS.
 *  Parts with a shared name (the SMG rear peep ring) go into one named group
 *  so aiming and tests find the whole ring. */
export function buildFirstPersonWeapon(type: EquipmentId): THREE.Group {
  const model = FIRST_PERSON_MODELS[type];
  const group = new THREE.Group();
  const parts = model.sights ? gunModelParts(model.sights) : getModelParts(`fp:${type}`, model.parts);
  const nameCounts = new Map<string, number>();
  for (const part of parts) {
    if (typeof part.name === 'string') nameCounts.set(part.name, (nameCounts.get(part.name) ?? 0) + 1);
  }
  const shared = new Map<string, THREE.Group>();
  for (const spec of parts) {
    const mesh = new THREE.Mesh(geometryOf(spec), firstPersonMaterial(spec.mat, spec.tint));
    place(mesh, spec);
    const name = typeof spec.name === 'string' ? spec.name : '';
    if (name && (nameCounts.get(name) ?? 0) > 1) {
      let holder = shared.get(name);
      if (!holder) {
        holder = new THREE.Group();
        holder.name = name;
        shared.set(name, holder);
        group.add(holder);
      }
      holder.add(mesh);
    } else {
      if (name) mesh.name = name;
      group.add(mesh);
    }
  }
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

/** Convert one player gun part to a flat-colour bot part, batched by look. */
function botPartFromGun(type: WeaponId, part: GunPart): BotGunPart {
  const materialKey = ownValue<GunMaterialDef>(GUN_MATERIALS, part.mat) ? part.mat as GunMaterialKey : 'gunMetal';
  const material = GUN_MATERIALS[materialKey];
  const color = finiteColor(part.tint) ?? material.color;
  const base = {
    ...part,
    kind: `fp-${type}-${materialKey}-${geometryKey(part)}-${color.toString(16)}`,
    color,
  } as Record<string, unknown>;
  delete base.tint;
  delete base.name;
  return base as unknown as BotGunPart;
}

/** Bots and remote players hold the player gun model: same parts, same sights, same edits. */
export function getBotGunParts(type: WeaponId): BotGunPart[] {
  return gunModelParts(type).map(part => botPartFromGun(type, part));
}

/** Default bot gun models; these are the same models players use. */
export const BOT_GUN_MODELS: Record<WeaponId, BotGunModel> = Object.fromEntries(
  (['rifle', 'smg'] as WeaponId[]).map(type => [
    type,
    {
      parts: gunDefaultParts(type).map(part => botPartFromGun(type, part)),
      sockets: FIRST_PERSON_MODELS[type].sockets ?? {},
    },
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

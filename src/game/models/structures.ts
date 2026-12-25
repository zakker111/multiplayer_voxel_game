import * as THREE from 'three';
import { BENCH_OFFSET, type EmplacementKind } from '../../shared/types';
import { geometryKey, geometryOf, place, type GeometrySpec, type Placement, type Vec3 } from './kit';
import { getModelParts } from '../modelOverrides';
import {
  createStructureMuzzleMarker,
  resolveStructureRig,
  type StructureRig,
} from './rig';
import { voxelizeParts } from './voxel';

/**
 * STRUCTURE (EMPLACEMENT) MODELS
 * ==============================
 * Edit STRUCTURE_MODELS to change how placeable builds look:
 * mgNest, cannon, mortar, supplyCrate, ammoCache and spottingPost.
 * Edit STRUCTURE_COLORS / STRUCTURE_MATERIALS for their team paint, gun tint
 * and finishes, and WORKSHOP_MODEL / WORKSHOP_COLORS for the team workshop and
 * blueprint bench props.
 *
 * All distances are metres; `at` is the centre of the part in the build's
 * local space. +Y is up, -Z is the front (barrels point to -Z). The model is
 * built on y = 0 ground level.
 *
 * `role: 'base'` parts use the team paint tint; `role: 'gun'` parts (default
 * 'base') use the dark gun-metal tint. `pivot: true` attaches a part to the
 * aiming `gunPivot` group so it turns with the gun; omitted parts stay fixed on
 * the build's base. Parts with the same kind, role, shape and size share one
 * draw call.
 *
 * Weapon builds also need their marker names: bases get `gunPivot` (the group
 * aimed with the mouse), and armed builds get `emplacementMuzzle` at the tip
 * of the barrel. The muzzle sits in gunPivot space. Keep those entries when
 * you move a barrel: `emplacementModel.test.mjs` checks the cannon's barrel
 * centre and muzzle both sit on the 1.5 m gun line.
 *
 * Armed builds get their named gun joint from the shared joint tree in
 * models/rig.ts: a Y joint at the saved pivot with turn limits from
 * EMPLACEMENTS. The editor reads this tree for pivot and aim controls.
 */

export type StructurePartRole = 'base' | 'gun';

export type StructurePart = GeometrySpec & Placement & {
  /** Which tint/material the part uses. Omit for 'base'. */
  role?: StructurePartRole;
  /** True for parts that aim with `gunPivot` (shield, receiver, barrel). Omit
   *  for fixed base parts. Tint and mounting are separate: a gun-tinted part
   *  can stay fixed (for example the MG nest's pintle post). */
  pivot?: boolean;
  name?: string;
  /** Editor colour override in hex. Omit to use the team/gun tint. */
  tint?: number;
};

export interface StructureModel {
  parts: StructurePart[];
  /** Weapon builds: marker position [x, y, z] in gunPivot space. */
  muzzle?: Vec3;
}

/** The two sides a team-painted build can belong to. */
export type Team = 'red' | 'blue';

/** Structure paint and gun-metal tints. */

/** Editor and game share these values. The pivot and muzzle are in model space;
 *  every `pivot: true` part turns around the pivot. */
export function structureRig(kind: EmplacementKind, baseModel: StructureModel = STRUCTURE_MODELS[kind]): StructureRig {
  return resolveStructureRig(kind, baseModel?.muzzle);
}

export const STRUCTURE_COLORS: {
  /** Team paint for placed builds. */
  team: Record<Team, number>;
  /** Dark metal used by every `role: 'gun'` part. */
  gun: number;
  /** Neutral team tint for the ghost preview and headless model tests. */
  neutralTeam: number;
} = {
  team: { blue: 0x4a6fa8, red: 0xa8544a },
  gun: 0x3d444c,
  neutralTeam: 0x9a9a9a,
};

export type StructureMaterialSlot = 'paint' | 'gun';

/** Roughness / metalness for structure parts (colour is the part's tint). */
export const STRUCTURE_MATERIALS: Record<StructureMaterialSlot, { roughness: number; metalness?: number }> = {
  paint: { roughness: 0.85 },
  gun: { metalness: 0.3, roughness: 0.5 },
};

/** Material factory for one structure batch slot (always white, tinted per part). */
export function structureMaterialFactory(slot: StructureMaterialSlot): () => THREE.Material {
  const def = STRUCTURE_MATERIALS[slot];
  const options: THREE.MeshStandardMaterialParameters = { color: 0xffffff, roughness: def.roughness };
  if (def.metalness !== undefined) options.metalness = def.metalness;
  return () => new THREE.MeshStandardMaterial(options);
}

export interface StructureTints {
  team: number;
  gun: number;
}

export const DEFAULT_STRUCTURE_TINTS: StructureTints = {
  team: STRUCTURE_COLORS.neutralTeam,
  gun: STRUCTURE_COLORS.gun,
};

/** Team paint and gun tint for a placed build. */
export function structureTints(team: Team): StructureTints {
  return { team: STRUCTURE_COLORS.team[team], gun: STRUCTURE_COLORS.gun };
}

const STRUCTURE_DESIGN: Record<EmplacementKind, StructureModel> = {
  // Pintle-mounted MG on a post and base plate.
  mgNest: {
    parts: [
      { shape: 'box', size: [0.45, 0.55, 0.12], at: [-0.225, 1.225, -1.27], role: 'gun', pivot: true, tint: 0x111111 },
      { shape: 'box', size: [0.45, 0.55, 0.12], at: [0.225, 1.225, -1.27], role: 'gun', pivot: true, tint: 0x111111 },
      { shape: 'box', size: [0.5, 0.42, 0.383333], at: [0, 1.23, -1.0333], role: 'gun', pivot: true },
      { shape: 'box', size: [0.5, 0.42, 0.383333], at: [0, 1.23, -0.7], role: 'gun', pivot: true },
      { shape: 'box', size: [0.5, 0.42, 0.383333], at: [0, 1.23, -0.3167], role: 'gun', pivot: true },
      { shape: 'box', size: [0.3, 0.3, 0.55], at: [0, 1.23, -1.47], role: 'gun', pivot: true },
      { shape: 'box', size: [0.16, 0.16, 1.31], at: [0, 1.23, -2.2167], role: 'gun', pivot: true, tint: 0x111111 },
      { shape: 'box', size: [0.42, 0.34, 0.4], at: [0.42, 1.07, -0.67], role: 'gun', pivot: true },
      { shape: 'box', size: [0.21, 1.41, 0.16], at: [0.045, 0.705, -0.8667], role: 'base', tint: 0x555b63 },
      { shape: 'box', size: [0.81, 0.06, 0.71], at: [0.045, 0.01, -0.8667], role: 'base' },
    ],
    muzzle: [0, 1.23, -2.872],
  },

  cannon: {
    parts: [
      // The gun carriage (side cheeks, cradle, post and barrel) turns on the
      // gun pivot at the base centre. The gun sits in front of the gunner at
      // [0, 0, 0], so the breech clears the gunner. The base plate stays
      // fixed and sits on the ground (y = 0).
      { shape: 'box', size: [0.28, 0.28, 2.61], at: [0, 1.5, -1.65], role: 'gun', pivot: true },
      { shape: 'box', size: [1.41, 0.36, 0.4], at: [0, 1.15, -1], role: 'base', pivot: true }, // cradle
      { shape: 'box', size: [0.21, 1.51, 0.16], at: [0, 0.755, -1], role: 'base', pivot: true }, // post
      { shape: 'box', size: [2.06, 0.11, 2.46], at: [0, 0.055, 0], role: 'base' }, // base plate
      { shape: 'box', size: [0.11, 1.36, 2.41], at: [0.75, 0.68, -0.05], role: 'base', pivot: true }, // side cheek
      { shape: 'box', size: [0.11, 1.36, 2.41], at: [-0.76, 0.68, 0], role: 'base', pivot: true }, // side cheek
    ],
    // Barrel tip: centre -1.65 minus half the 2.61 m length.
    muzzle: [0, 1.5, -2.955],
  },

  mortar: {
    parts: [
      { shape: 'box', size: [1.3, 0.18, 1.3], at: [0, 0.09, 0] },
      // Fixed bipod legs.
      { shape: 'box', size: [0.12, 0.85, 0.12], at: [-0.45, 0.575, -0.25], role: 'gun' },
      { shape: 'box', size: [0.12, 0.85, 0.12], at: [0.45, 0.575, -0.25], role: 'gun' },
      // Elevated toward -z (-0.55 rad), the mortar's lob. The tube turns on
      // the pivot.
      { shape: 'box', size: [0.26, 1.9, 0.26], at: [0, 1.3, -0.2], rot: [-0.55, 0, 0], role: 'gun', pivot: true },
    ],
    // Tube tip at the same -0.55 rad tilt: centre + half length along the tube.
    muzzle: [0, 2.109898, -0.696553],
  },

  supplyCrate: {
    parts: [
      { shape: 'box', size: [1.4, 1.0, 1.4], at: [0, 0.5, 0] },
      { shape: 'box', size: [1.5, 0.12, 1.5], at: [0, 1.06, 0] }, // lid
      { shape: 'box', size: [1.46, 0.14, 0.16], at: [0, 0.37, 0.66], role: 'gun' },
      { shape: 'box', size: [1.46, 0.14, 0.16], at: [0, 0.77, 0.66], role: 'gun' },
    ],
  },

  ammoCache: {
    parts: [
      { shape: 'box', size: [1.4, 1.0, 1.4], at: [0, 0.5, 0] },
      { shape: 'box', size: [1.5, 0.12, 1.5], at: [0, 1.06, 0] }, // lid
      { shape: 'box', size: [1.46, 0.14, 0.16], at: [0, 0.37, 0.66], role: 'gun' },
      { shape: 'box', size: [1.46, 0.14, 0.16], at: [0, 0.77, 0.66], role: 'gun' },
      // Rounds stacked on the lid: the cache reads apart from a supply crate.
      { shape: 'box', size: [0.5, 0.5, 0.5], at: [-0.36, 1.3, 0.1], role: 'gun' },
      { shape: 'box', size: [0.5, 0.5, 0.5], at: [0.36, 1.3, 0.1], role: 'gun' },
    ],
  },

  spottingPost: {
    parts: [
      { shape: 'box', size: [0.16, 3.6, 0.16], at: [-0.5, 1.8, -0.5] },
      { shape: 'box', size: [0.16, 3.6, 0.16], at: [0.5, 1.8, -0.5] },
      { shape: 'box', size: [0.16, 3.6, 0.16], at: [-0.5, 1.8, 0.5] },
      { shape: 'box', size: [0.16, 3.6, 0.16], at: [0.5, 1.8, 0.5] },
      { shape: 'box', size: [1.5, 0.16, 1.5], at: [0, 3.68, 0] }, // roof
      { shape: 'box', size: [1.5, 0.12, 0.12], at: [0, 4.26, -0.69], role: 'gun' },
      { shape: 'box', size: [1.5, 0.12, 0.12], at: [0, 4.26, 0.69], role: 'gun' },
      { shape: 'box', size: [0.12, 0.12, 1.5], at: [-0.69, 4.26, 0], role: 'gun' },
      { shape: 'box', size: [0.12, 0.12, 1.5], at: [0.69, 4.26, 0], role: 'gun' },
      { shape: 'box', size: [0.3, 0.4, 0.3], at: [0, 3.96, 0], role: 'gun' }, // scope
    ],
  },
};

/**
 * Voxel build of every placeable structure: same outer size, 0.4 m blocks.
 * The MG Nest keeps the exported 10 boxes exactly, so do not split it again.
 */
export const STRUCTURE_MODELS: Record<EmplacementKind, StructureModel> = Object.fromEntries(
  (Object.keys(STRUCTURE_DESIGN) as EmplacementKind[]).map(kind => {
    const design = STRUCTURE_DESIGN[kind];
    const parts = kind === 'mgNest'
      ? design.parts.map(part => ({ ...part }))
      : voxelizeParts(design.parts, 0.4);
    return [kind, { ...design, parts }];
  }),
) as Record<EmplacementKind, StructureModel>;

/** Batched builds get a shared instanced part; ghosts get a plain mesh. */
export type StructurePartFactory = (
  partKind: string,
  geometry: THREE.BufferGeometry,
  tint: number,
) => THREE.Object3D;

export function buildStructureModel(
  kind: EmplacementKind,
  material: THREE.Material | null,
  weaponMaterial: THREE.Material | null = material,
  batched?: StructurePartFactory,
  tints: StructureTints = DEFAULT_STRUCTURE_TINTS,
): THREE.Group {
  const baseKind: EmplacementKind = STRUCTURE_MODELS[kind] ? kind : 'spottingPost';
  const baseModel = STRUCTURE_MODELS[baseKind];
  const parts = getModelParts(`structure:${baseKind}`, baseModel.parts);
  const rig = structureRig(baseKind, baseModel);
  const group = new THREE.Group();
  // The gun swings inside the build's arc; the base it stands on does not.
  const pivot = new THREE.Group();
  pivot.name = 'gunPivot';
  pivot.position.set(rig.pivot[0], rig.pivot[1], rig.pivot[2]);
  group.add(pivot);

  for (const spec of parts) {
    const weapon = spec.role === 'gun';
    const tint = spec.tint ?? (weapon ? tints.gun : tints.team);
    const geometry = geometryOf(spec);
    const mesh = batched
      ? batched(
          `emp-${kind}-${weapon ? 'gun' : 'base'}-${geometryKey(spec)}`,
          geometry,
          tint,
        )
      : new THREE.Mesh(geometry, weapon ? weaponMaterial! : material!);
    // Remember the paint so a damage flash can restore it exactly.
    mesh.userData.baseColor = tint;
    // Pivot parts are authored in model space. The pivot group moves to the
    // chosen point, so subtract it to keep the model in place at aim zero.
    place(mesh, spec.pivot
      ? { ...spec, at: [spec.at[0] - rig.pivot[0], spec.at[1] - rig.pivot[1], spec.at[2] - rig.pivot[2]] }
      : spec);
    if (spec.name) mesh.name = spec.name;
    (spec.pivot ? pivot : group).add(mesh);
  }

  const marker = createStructureMuzzleMarker(rig);
  if (marker) pivot.add(marker);
  return group;
}

/* --------------------------------------------------------------------------
 * Workshop and blueprint bench props (fixed scenery at each team's base)
 * ------------------------------------------------------------------------ */

export interface WorkshopColors {
  /** Team walls. */
  team: number;
  /** Base floor slab. */
  floor: number;
  /** Roof slab. */
  roof: number;
  /** Yellow front sign above the opening. */
  sign: number;
  /** Outer bench pad. */
  pad: number;
  /** Blueprint bench crate, placed at BENCH_OFFSET so it matches the reach. */
  bench: number;
}

export const WORKSHOP_COLORS: Record<Team, WorkshopColors> = {
  blue: { team: 0x2859bc, floor: 0x555b63, roof: 0x333c49, sign: 0xf0ca48, pad: 0x777c80, bench: 0xa27140 },
  red: { team: 0xb62e2e, floor: 0x555b63, roof: 0x333c49, sign: 0xf0ca48, pad: 0x777c80, bench: 0xa27140 },
};

export type WorkshopPart = GeometrySpec & Placement & {
  /** Colour slot from WORKSHOP_COLORS. */
  color: keyof WorkshopColors;
  /** Editor colour override in hex. Omit to use the colour slot. */
  tint?: number;
};

const WORKSHOP_DESIGN: WorkshopPart[] = [
  { shape: 'box', size: [8, 0.35, 8], at: [0, 0, 0], color: 'floor' },
  { shape: 'box', size: [8, 3.4, 0.7], at: [0, 1.8, -3.7], color: 'team' }, // back wall
  { shape: 'box', size: [0.7, 3.4, 8], at: [-3.7, 1.8, 0], color: 'team' }, // left wall
  { shape: 'box', size: [0.7, 3.4, 8], at: [3.7, 1.8, 0], color: 'team' }, // right wall
  { shape: 'box', size: [8, 0.55, 8], at: [0, 3.7, 0], color: 'roof' },
  { shape: 'box', size: [5, 0.8, 0.3], at: [0, 3, 3.7], color: 'sign' },
  { shape: 'box', size: [8, 0.18, 8], at: [11, 0, 0], color: 'pad' },
  // The bench crate is drawn where BENCH_REACH is measured from, not at the
  // pad centre: a marker 5.8 m away from the interaction point is what made
  // pressing B beside the visible bench say "stand at your blueprint bench".
  { shape: 'box', size: [2.3, 1.1, 1.3], at: [BENCH_OFFSET.x, 0.7, BENCH_OFFSET.z], color: 'bench' },
];

/** Voxel build of the workshop and blueprint bench: 1.5 m blocks, same size. */
export const WORKSHOP_MODEL: WorkshopPart[] = voxelizeParts(WORKSHOP_DESIGN, 1.5) as unknown as WorkshopPart[];

/** Build one team's workshop and bench prop from WORKSHOP_MODEL. */
export function buildWorkshopModel(
  team: Team,
  position: Vec3,
  partFactory: StructurePartFactory,
): THREE.Group {
  const colors = WORKSHOP_COLORS[team];
  const group = new THREE.Group();
  group.position.set(position[0], position[1], position[2]);
  for (const spec of getModelParts('workshop', WORKSHOP_MODEL)) {
    const tint = spec.tint ?? colors[spec.color] ?? 0xffffff;
    const geometry = geometryOf(spec);
    const mesh = partFactory(`workshop-${geometryKey(spec)}`, geometry, tint);
    place(mesh, spec);
    group.add(mesh);
  }
  return group;
}

import * as THREE from 'three';
import type { VehicleKind } from '../../shared/types';
import { finiteColor, geometryKey, geometryOf, ownValue, place, type GeometrySpec, type Placement, type Vec3 } from './kit';
import { getModelParts } from '../modelOverrides';
import {
  jointByName,
  orderedJoints,
  tankJointSource,
  vehicleJointTree,
  vehicleRigFromJointTree,
  type VehicleJointDef,
  type VehicleRig,
  type VehicleRigSource,
} from './rig';
import { voxelizeParts } from './voxel';

/**
 * VEHICLE MODELS
 * ==============
 * Edit VEHICLE_MODELS to change how the jeep and tank look. Part colours come
 * from VEHICLE_TEAM_COLORS (team paint and seated crew) and VEHICLE_COLORS
 * (colours shared by both teams: glass, lights, metal, crew skin). Materials
 * (roughness, flat shading) come from VEHICLE_MATERIALS.
 *
 * All distances are metres; `at` is the centre of the part in its parent's
 * local space. +Y is up, -Z is the front. Hull parts sit in the vehicle's
 * space; turret parts sit inside the turret group, gun parts inside the gun
 * group, and mgMount parts inside the MG group, so their coordinates are
 * relative to that group's `at`.
 *
 * Every part may set `repeat: { count, step }` to make several copies shifted
 * by `step` [dx, dy, dz]. Use it for pairs (headlights) and evenly spaced rows
 * (tank road shoes).
 *
 * Keep the game-required structure when you edit:
 * - A jeep needs its four `wheels` pivots (so the animate loop can roll them)
 *   and two `seats` (crew stand-in figures).
 * - A tank needs `turret`, `gun` and `mgMount` groups (the server and the
 *   animate loop aim them).
 * - If you change the tire size, also update JEEP_WHEEL_RADIUS so the wheels
 *   roll at the right speed.
 *
 * Moving parts are declared in `joints` as a named tree: each joint has a
 * parent joint, a pivot in parent space, one turn axis and optional turn
 * limits taken from its weapon slot in VEHICLES. Wheels become wheel1, wheel2
 * ... joints from `wheels`. The editor preview and its pivot and aim controls
 * read this tree directly, so a new vehicle needs no model-specific editor
 * fields.
 *
 * The vehicle has no fixed part count. Adding or removing parts is data-only.
 */

/** The two sides a vehicle or crew figure can belong to. */
export type Team = 'red' | 'blue';

/** Tire radius in metres. The animate loop rolls wheels at speed / radius. */
export const JEEP_WHEEL_RADIUS = 0.45;

/**
 * Team palette for vehicle paint and seated crew. Add a key to both teams to
 * make a new team colour slot; `color` in VEHICLE_MODELS picks it up.
 */
export const VEHICLE_TEAM_COLORS = {
  blue: { team: 0x335ec4, crewTorso: 0x5b8ae8, crewHelmet: 0x1d3f86 },
  red: { team: 0xb83535, crewTorso: 0xd9635f, crewHelmet: 0x7d2424 },
} as const satisfies Record<Team, Record<string, number>>;

export type VehicleTeamColorSlot = keyof (typeof VEHICLE_TEAM_COLORS)[Team];

/** Colours that are the same for both teams. Add a key to make a new fixed slot. */
export const VEHICLE_COLORS = {
  glass: 0xaad8ee,
  light: 0xffdf77,
  darkMetal: 0x252930,
  midMetal: 0x8a9099,
  gunMetal: 0x66707d,
  mgBarrel: 0x3d434c,
  crewSkin: 0xe0b48c,
} as const;

export type VehicleColorSlot = VehicleTeamColorSlot | keyof typeof VEHICLE_COLORS;

/** Resolve a colour slot for one team to a hex colour. */
export function vehicleColor(team: Team, slot: VehicleColorSlot | string | undefined): number {
  const teamColors = ownValue<Record<string, unknown>>(VEHICLE_TEAM_COLORS, team);
  const teamValue = ownValue<unknown>(teamColors, slot);
  if (typeof teamValue === 'number') return teamValue;
  const shared = ownValue<unknown>(VEHICLE_COLORS, slot);
  if (typeof shared === 'number') return shared;
  // A typo or missing slot must still draw a visible part.
  return VEHICLE_COLORS.midMetal;
}

export interface VehicleMaterialDef {
  roughness: number;
  flatShading?: boolean;
}

/**
 * Roughness / shading per material slot. Colour always comes from the part's
 * colour slot. Add a key to make a new material slot.
 */
export const VEHICLE_MATERIALS = {
  paint: { roughness: 0.8 },
  tire: { roughness: 0.95, flatShading: true },
  hub: { roughness: 0.7 },
  crewBody: { roughness: 0.85 },
  crewHead: { roughness: 0.9 },
  crewHelmet: { roughness: 0.75 },
} as const satisfies Record<string, VehicleMaterialDef>;

export type VehicleMaterialKey = keyof typeof VEHICLE_MATERIALS;

/** Resolve a material slot; unknown or missing slots fall back to paint. */
export function vehicleMaterial(slot: VehicleMaterialKey | string | undefined): VehicleMaterialDef {
  return ownValue<VehicleMaterialDef>(VEHICLE_MATERIALS, slot) ?? VEHICLE_MATERIALS.paint;
}

export type VehiclePart = GeometrySpec & Placement & {
  /** Colour slot from VEHICLE_TEAM_COLORS or VEHICLE_COLORS. */
  color: VehicleColorSlot;
  /** Material slot from VEHICLE_MATERIALS. Default 'paint'. */
  material?: VehicleMaterialKey;
  /** Repeat this part: each copy adds `step` to `at`. Omit for one part. */
  repeat?: { count: number; step: Vec3 };
  /** Editor colour override in hex. Omit to use the colour slot. */
  tint?: number;
};

export interface VehicleModel {
  /** Hull and body parts in vehicle space. */
  hull: VehiclePart[];
  /** Optional turret group; its parts are relative to `at`. */
  turret?: { at: Vec3; parts: VehiclePart[] };
  /** Main gun group, mounted inside the turret. Parts are relative to `at`. */
  gun?: { at: Vec3; parts: VehiclePart[] };
  /** AA machine-gun group, mounted inside the turret. Parts are relative to `at`. */
  mgMount?: { at: Vec3; parts: VehiclePart[] };
  /** Wheel pivots [x, y, z] in vehicle space. */
  wheels?: Vec3[];
  /** Shared wheel voxel parts, repeated at each pivot in `wheels`. */
  wheel?: { tire: VehiclePart[]; hub: VehiclePart[] };
  /** Named joint tree source. Omit for a vehicle with no moving joints. */
  joints?: VehicleJointDef[];
  /** Seat positions [x, baseY, z] in vehicle space. */
  seats: { driver: Vec3; passenger: Vec3 };
}

/**
 * Seated crew figure, built at the origin of each seat group. Both vehicles
 * share it. Sizes and positions are in seat space, measured from the seat base.
 */
const CREW_DESIGN: VehiclePart[] = [
  // Raised so the shoulders clear the tub and the rear deck: a crew reads as
  // two bodies, not two helmets behind the bodywork. Lighter than the body
  // paint so a seated crew reads against it.
  { shape: 'box', size: [0.62, 0.8, 0.42], at: [0, 1.8, 0], color: 'crewTorso', material: 'crewBody' },
  { shape: 'box', size: [0.34, 0.34, 0.34], at: [0, 2.36, 0], color: 'crewSkin', material: 'crewHead' },
  { shape: 'box', size: [0.4, 0.16, 0.4], at: [0, 2.56, 0], color: 'crewHelmet', material: 'crewHelmet' },
];

/** Voxel build of the seated crew, shared by jeep and tank. */
export const CREW_MODEL: VehiclePart[] = voxelizeParts(CREW_DESIGN, 0.5) as unknown as VehiclePart[];

const VEHICLE_DESIGN: Record<VehicleKind, VehicleModel> = {
  jeep: {
    hull: [
      { shape: 'box', size: [2, 0.65, 3.4], at: [0, 0.9, 0], color: 'team' },
      { shape: 'box', size: [1.8, 0.45, 1.15], at: [0, 1.42, -1], color: 'team' }, // hood
      { shape: 'box', size: [1.8, 0.4, 0.7], at: [0, 1.45, 1], color: 'team' }, // rear deck
      { shape: 'box', size: [1.65, 0.65, 0.12], at: [0, 1.8, -0.35], color: 'glass' }, // windshield
      // Headlights: left and right copies.
      { shape: 'box', size: [0.45, 0.25, 0.12], at: [-0.65, 1, -1.76], color: 'light', repeat: { count: 2, step: [1.3, 0, 0] } },
    ],
    // Four wheel pivots so the animate loop can roll them at the jeep's real
    // speed. The tire is a chunky box, matching the blocky voxel world rather
    // than a smooth cylinder; the lighter hub sticking out of both faces is
    // what makes the spin readable.
    wheels: [
      [-1.15, 0.5, -1.1],
      [1.15, 0.5, -1.1],
      [-1.15, 0.5, 1.1],
      [1.15, 0.5, 1.1],
    ],
    wheel: {
      tire: [{
        shape: 'box',
        size: [0.62, JEEP_WHEEL_RADIUS * 2, JEEP_WHEEL_RADIUS * 2],
        at: [0, 0, 0],
        color: 'darkMetal',
        material: 'tire',
      }],
      hub: [{
        shape: 'box',
        size: [0.7, 0.22, 0.5],
        at: [0, 0, 0],
        color: 'midMetal',
        material: 'hub',
      }],
    },
    // Side by side inside the cockpit: behind the windshield (z = -0.35) and
    // in front of the rear deck (z = 0.65), not out on the hood.
    seats: { driver: [-0.45, 0, 0.15], passenger: [0.45, 0, 0.15] },
  },

  tank: {
    hull: [
      // Blocky hull, front deck and rear deck.
      { shape: 'box', size: [3.6, 1.0, 5.4], at: [0, 1.1, 0], color: 'team' },
      { shape: 'box', size: [3.2, 0.5, 1.6], at: [0, 1.78, -1.45], color: 'team' },
      { shape: 'box', size: [3.0, 0.4, 1.3], at: [0, 1.78, 1.5], color: 'team' },
      // Side treads: left and right copies.
      { shape: 'box', size: [0.72, 0.9, 5.2], at: [-2.02, 0.72, 0], color: 'darkMetal', repeat: { count: 2, step: [4.04, 0, 0] } },
      // Road shoes: five per side, 0.95 m apart along the tread.
      { shape: 'box', size: [0.76, 0.18, 0.34], at: [-2.04, 0.38, -1.9], color: 'midMetal', repeat: { count: 5, step: [0, 0, 0.95] } },
      { shape: 'box', size: [0.76, 0.18, 0.34], at: [2.04, 0.38, -1.9], color: 'midMetal', repeat: { count: 5, step: [0, 0, 0.95] } },
      // Headlights: left and right copies.
      { shape: 'box', size: [0.45, 0.22, 0.12], at: [-1.1, 1.55, -2.73], color: 'light', repeat: { count: 2, step: [2.2, 0, 0] } },
    ],
    // Turret, cannon and AA machine gun, all from the same instanced batches.
    turret: {
      at: [0, 2.05, 0.15],
      parts: [
        { shape: 'box', size: [2.4, 0.75, 2.6], at: [0, 0.38, 0], color: 'team' },
      ],
    },
    // The cannon gets its own elevation group on the turret roof. It used to
    // sit near the turret floor with the whole turret box tilting for pitch,
    // so the crew view saw only the roof and the gun was hidden under it; on
    // the roof the barrel is in frame from the sight.
    gun: {
      at: [0, 0.9, -0.85],
      parts: [
        // A readable gunmetal rather than near-black: from the sight this
        // barrel fills the lower centre of the frame, and the old shade read
        // as a black wall against the terrain.
        { shape: 'box', size: [0.38, 0.38, 3.2], at: [0, 0, -1.4], color: 'gunMetal' },
      ],
    },
    mgMount: {
      at: [0.72, 0.92, 0.15],
      parts: [
        { shape: 'box', size: [0.22, 0.55, 0.22], at: [0, 0, 0], color: 'darkMetal' },
        { shape: 'box', size: [0.16, 0.16, 1.25], at: [0, 0.18, -0.72], color: 'mgBarrel' },
      ],
    },
    // Both crew stand in hatches above the turret roof. The old bases put the
    // driver inside the turret box and the gunner inside the hull, so a crewed
    // tank showed no crew at all.
    seats: { driver: [-0.55, 0.95, 0.65], passenger: [0.72, 0.95, 0.95] },
  },
};

function voxelizeVehicleModel(model: VehicleModel, voxel: number): VehicleModel {
  return {
    ...model,
    hull: voxelizeParts(model.hull, voxel) as unknown as VehiclePart[],
    turret: model.turret && {
      ...model.turret,
      parts: voxelizeParts(model.turret.parts, voxel) as unknown as VehiclePart[],
    },
    gun: model.gun && {
      ...model.gun,
      parts: voxelizeParts(model.gun.parts, voxel) as unknown as VehiclePart[],
    },
    mgMount: model.mgMount && {
      ...model.mgMount,
      parts: voxelizeParts(model.mgMount.parts, voxel) as unknown as VehiclePart[],
    },
    wheel: model.wheel && {
      tire: voxelizeParts(model.wheel.tire, 0.45) as unknown as VehiclePart[],
      hub: voxelizeParts(model.wheel.hub, 0.45) as unknown as VehiclePart[],
    },
  };
}

/** Named joints of each vehicle source model, in parent-before-child order. */
const VEHICLE_JOINTS: Record<VehicleKind, VehicleJointDef[]> = {
  jeep: [],
  tank: tankJointSource({
    turret: VEHICLE_DESIGN.tank.turret!.at,
    gun: VEHICLE_DESIGN.tank.gun!.at,
    mgMount: VEHICLE_DESIGN.tank.mgMount!.at,
  }),
};

/** Voxel build of the jeep (0.5 m blocks) and tank (0.75 m blocks), same size. */
export const VEHICLE_MODELS: Record<VehicleKind, VehicleModel> = {
  jeep: { ...voxelizeVehicleModel(VEHICLE_DESIGN.jeep, 0.5), joints: VEHICLE_JOINTS.jeep },
  tank: { ...voxelizeVehicleModel(VEHICLE_DESIGN.tank, 0.75), joints: VEHICLE_JOINTS.tank },
};

/** Resolved flat rig for one vehicle kind, read from its named joint tree. */
export function vehicleRig(kind: VehicleKind): VehicleRig {
  const baseKind: VehicleKind = VEHICLE_MODELS[kind] ? kind : 'jeep';
  return vehicleRigFromJointTree(vehicleJointTree(baseKind, VEHICLE_MODELS[baseKind]));
}

/** Batched vehicles get a shared instanced part per kind. */
export type VehiclePartFactory = (
  partKind: string,
  geometry: () => THREE.BufferGeometry,
  material: () => THREE.Material,
  tint: number,
) => THREE.Object3D;

export interface VehicleModelResult {
  mesh: THREE.Group;
  seats: { driver: THREE.Group; passenger: THREE.Group };
  wheels: THREE.Object3D[];
  turret?: THREE.Group;
  gun?: THREE.Group;
  mgMount?: THREE.Group;
}

/** Build one vehicle from VEHICLE_MODELS and CREW_MODEL. */
export function createVehicleModel(
  kind: VehicleKind,
  team: Team,
  partFactory: VehiclePartFactory,
): VehicleModelResult {
  // Unknown runtime kinds fall back to the jeep, like the old inline builder.
  const baseKind: VehicleKind = VEHICLE_MODELS[kind] ? kind : 'jeep';
  const baseModel = VEHICLE_MODELS[baseKind];
  const model: VehicleModel = {
    ...baseModel,
    hull: getModelParts(`vehicle:${baseKind}:hull`, baseModel.hull),
    turret: baseModel.turret && {
      ...baseModel.turret,
      parts: getModelParts(`vehicle:${baseKind}:turret`, baseModel.turret.parts),
    },
    gun: baseModel.gun && {
      ...baseModel.gun,
      parts: getModelParts(`vehicle:${baseKind}:gun`, baseModel.gun.parts),
    },
    mgMount: baseModel.mgMount && {
      ...baseModel.mgMount,
      parts: getModelParts(`vehicle:${baseKind}:mgMount`, baseModel.mgMount.parts),
    },
  };
  // Saved pivots move the named joints without touching the part lists.
  // Missing fields keep the source pivots.
  const jointTree = vehicleJointTree(baseKind, baseModel as VehicleRigSource);
  const jointAt = (name: string): Vec3 | undefined => {
    const pivot = jointByName(jointTree, name)?.pivot;
    return pivot ? [pivot[0], pivot[1], pivot[2]] : undefined;
  };
  const crewParts = getModelParts('crew', CREW_MODEL);
  const mesh = new THREE.Group();

  const addPart = (parent: THREE.Object3D, prefix: string, spec: VehiclePart): void => {
    const materialKey = ownValue<VehicleMaterialDef>(VEHICLE_MATERIALS, spec.material)
      ? spec.material as VehicleMaterialKey
      : 'paint';
    const finish = vehicleMaterial(materialKey);
    const key = geometryKey(spec);
    const partKind = materialKey === 'paint' ? `${prefix}-${key}` : `${prefix}-${materialKey}-${key}`;
    const tint = finiteColor(spec.tint) ?? vehicleColor(team, spec.color);
    const count = spec.repeat?.count ?? 1;
    const step: Vec3 = spec.repeat?.step ?? [0, 0, 0];
    for (let i = 0; i < count; i++) {
      const part = partFactory(
        partKind,
        () => geometryOf(spec),
        () => new THREE.MeshStandardMaterial({
          color: 0xffffff,
          roughness: finish.roughness,
          flatShading: finish.flatShading === true,
        }),
        tint,
      );
      place(part, {
        ...spec,
        at: [spec.at[0] + step[0] * i, spec.at[1] + step[1] * i, spec.at[2] + step[2] * i],
      });
      parent.add(part);
    }
  };

  for (const spec of model.hull) addPart(mesh, 'vehicle', spec);

  const seatFigure = (pos: Vec3): THREE.Group => {
    const seat = new THREE.Group();
    for (const spec of crewParts) addPart(seat, 'crew', spec);
    seat.position.set(pos[0], pos[1], pos[2]);
    seat.visible = false;
    mesh.add(seat);
    return seat;
  };
  const seats = { driver: seatFigure(model.seats.driver), passenger: seatFigure(model.seats.passenger) };

  let turret: THREE.Group | undefined;
  let gun: THREE.Group | undefined;
  let mgMount: THREE.Group | undefined;
  if (model.turret) {
    const turretAt = jointAt('turret') ?? model.turret.at;
    turret = new THREE.Group();
    turret.position.set(turretAt[0], turretAt[1], turretAt[2]);
    mesh.add(turret);
    for (const spec of model.turret.parts) addPart(turret, 'tank-turret', spec);
    if (model.gun) {
      const gunAt = jointAt('gun') ?? model.gun.at;
      gun = new THREE.Group();
      gun.position.set(gunAt[0], gunAt[1], gunAt[2]);
      turret.add(gun);
      for (const spec of model.gun.parts) addPart(gun, 'tank-gun', spec);
    }
    if (model.mgMount) {
      const mgMountAt = jointAt('mgMount') ?? model.mgMount.at;
      mgMount = new THREE.Group();
      mgMount.position.set(mgMountAt[0], mgMountAt[1], mgMountAt[2]);
      turret.add(mgMount);
      for (const spec of model.mgMount.parts) addPart(mgMount, 'tank-mg', spec);
    }
  }

  const wheels: THREE.Object3D[] = [];
  const treeWheels = orderedJoints(jointTree)
    .filter(joint => /^wheel\d+$/.test(joint.name))
    .map(joint => joint.pivot as Vec3);
  const wheelPivots = treeWheels.length > 0 ? treeWheels : model.wheels;
  if (wheelPivots && model.wheel) {
    const tireParts = getModelParts(`vehicle:${baseKind}:wheelTire`, model.wheel.tire);
    const hubParts = getModelParts(`vehicle:${baseKind}:wheelHub`, model.wheel.hub);
    for (const at of wheelPivots) {
      const pivot = new THREE.Group();
      pivot.position.set(at[0], at[1], at[2]);
      for (const tire of tireParts) addPart(pivot, 'vehicle-tire', tire);
      for (const hub of hubParts) addPart(pivot, 'vehicle-hub', hub);
      mesh.add(pivot);
      wheels.push(pivot);
    }
  }

  return { mesh, seats, wheels, turret, gun, mgMount };
}

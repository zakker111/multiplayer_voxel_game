import * as THREE from 'three';
import type { VehicleKind } from '../../shared/types';
import { geometryKey, geometryOf, place, type GeometrySpec, type Placement, type Vec3 } from './kit';

/**
 * VEHICLE MODELS
 * ==============
 * Edit VEHICLE_MODELS to change how the jeep and tank look. Part colours come
 * from VEHICLE_COLORS (team paint, glass, lights, metal, crew); materials
 * (roughness, flat shading) come from VEHICLE_MATERIALS.
 *
 * All distances are metres; `at` is the centre of the part in its parent's
 * local space. +Y is up, -Z is the front. Hull parts sit in the vehicle's
 * space; turret parts sit inside the turret group, gun parts inside the gun
 * group, and mgMount parts inside the MG group, so their coordinates are
 * relative to that group's `at`.
 *
 * Keep the game-required structure when you edit:
 * - A jeep needs its four `wheels` pivots (so the animate loop can roll them)
 *   and two `seats` (crew stand-in figures).
 * - A tank needs `turret`, `gun` and `mgMount` groups (the server and the
 *   animate loop aim them).
 * - If you change the tire size, also update JEEP_WHEEL_RADIUS so the wheels
 *   roll at the right speed.
 */

/** The two sides a vehicle or crew figure can belong to. */
export type Team = 'red' | 'blue';

/** Tire radius in metres. The animate loop rolls wheels at speed / radius. */
export const JEEP_WHEEL_RADIUS = 0.45;

export interface VehicleColors {
  /** Team body paint. */
  team: number;
  /** Windshield glass. */
  glass: number;
  /** Headlight lenses. */
  light: number;
  /** Tires, treads and MG mount. */
  darkMetal: number;
  /** Wheel hubs and tread shoes. */
  midMetal: number;
  /** Tank cannon barrel. */
  gunMetal: number;
  /** Tank MG barrel. */
  mgBarrel: number;
  /** Seated crew torso. */
  crewTorso: number;
  /** Seated crew face/head. */
  crewSkin: number;
  /** Seated crew helmet. */
  crewHelmet: number;
}

/** Colours shared by both teams (same for blue and red). */
const SHARED_VEHICLE_COLORS: Omit<VehicleColors, 'team' | 'crewTorso' | 'crewHelmet'> = {
  glass: 0xaad8ee,
  light: 0xffdf77,
  darkMetal: 0x252930,
  midMetal: 0x8a9099,
  gunMetal: 0x66707d,
  mgBarrel: 0x3d434c,
  crewSkin: 0xe0b48c,
};

/** Team palette for vehicle paint and seated crew. */
export const VEHICLE_COLORS: Record<Team, VehicleColors> = {
  blue: {
    ...SHARED_VEHICLE_COLORS,
    team: 0x335ec4,
    crewTorso: 0x5b8ae8,
    crewHelmet: 0x1d3f86,
  },
  red: {
    ...SHARED_VEHICLE_COLORS,
    team: 0xb83535,
    crewTorso: 0xd9635f,
    crewHelmet: 0x7d2424,
  },
};

export type VehicleMaterialKey = 'paint' | 'tire' | 'hub' | 'crewBody' | 'crewHead' | 'crewHelmet';

interface VehicleMaterialDef {
  roughness: number;
  flatShading?: boolean;
}

/** Roughness / shading per material slot. Colour always comes from the part's tint. */
export const VEHICLE_MATERIALS: Record<VehicleMaterialKey, VehicleMaterialDef> = {
  paint: { roughness: 0.8 },
  tire: { roughness: 0.95, flatShading: true },
  hub: { roughness: 0.7 },
  crewBody: { roughness: 0.85 },
  crewHead: { roughness: 0.9 },
  crewHelmet: { roughness: 0.75 },
};

export type VehiclePart = GeometrySpec & Placement & {
  /** Colour slot from VEHICLE_COLORS. */
  color: keyof VehicleColors;
  /** Material slot from VEHICLE_MATERIALS. Default 'paint'. */
  material?: VehicleMaterialKey;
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
  /** Shared wheel part, repeated at each pivot in `wheels`. */
  wheel?: { tire: VehiclePart; hub: VehiclePart };
  /** Seat positions [x, baseY, z] in vehicle space. */
  seats: { driver: Vec3; passenger: Vec3 };
}

/**
 * Seated crew figure, built at the origin of each seat group. Both vehicles
 * share it. Sizes and positions are in seat space, measured from the seat base.
 */
export const CREW_MODEL: VehiclePart[] = [
  // Raised so the shoulders clear the tub and the rear deck: a crew reads as
  // two bodies, not two helmets behind the bodywork. Lighter than the body
  // paint so a seated crew reads against it.
  { shape: 'box', size: [0.62, 0.8, 0.42], at: [0, 1.8, 0], color: 'crewTorso', material: 'crewBody' },
  { shape: 'box', size: [0.34, 0.34, 0.34], at: [0, 2.36, 0], color: 'crewSkin', material: 'crewHead' },
  { shape: 'box', size: [0.4, 0.16, 0.4], at: [0, 2.56, 0], color: 'crewHelmet', material: 'crewHelmet' },
];

export const VEHICLE_MODELS: Record<VehicleKind, VehicleModel> = {
  jeep: {
    hull: [
      { shape: 'box', size: [2, 0.65, 3.4], at: [0, 0.9, 0], color: 'team' },
      { shape: 'box', size: [1.8, 0.45, 1.15], at: [0, 1.42, -1], color: 'team' }, // hood
      { shape: 'box', size: [1.8, 0.4, 0.7], at: [0, 1.45, 1], color: 'team' }, // rear deck
      { shape: 'box', size: [1.65, 0.65, 0.12], at: [0, 1.8, -0.35], color: 'glass' }, // windshield
      { shape: 'box', size: [0.45, 0.25, 0.12], at: [-0.65, 1, -1.76], color: 'light' },
      { shape: 'box', size: [0.45, 0.25, 0.12], at: [0.65, 1, -1.76], color: 'light' },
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
      tire: {
        shape: 'box',
        size: [0.62, JEEP_WHEEL_RADIUS * 2, JEEP_WHEEL_RADIUS * 2],
        at: [0, 0, 0],
        color: 'darkMetal',
        material: 'tire',
      },
      hub: {
        shape: 'box',
        size: [0.7, 0.22, 0.5],
        at: [0, 0, 0],
        color: 'midMetal',
        material: 'hub',
      },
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
      // Side treads and road shoes.
      { shape: 'box', size: [0.72, 0.9, 5.2], at: [-2.02, 0.72, 0], color: 'darkMetal' },
      { shape: 'box', size: [0.72, 0.9, 5.2], at: [2.02, 0.72, 0], color: 'darkMetal' },
      { shape: 'box', size: [0.76, 0.18, 0.34], at: [-2.04, 0.38, -1.9], color: 'midMetal' },
      { shape: 'box', size: [0.76, 0.18, 0.34], at: [2.04, 0.38, -1.9], color: 'midMetal' },
      { shape: 'box', size: [0.76, 0.18, 0.34], at: [-2.04, 0.38, -0.95], color: 'midMetal' },
      { shape: 'box', size: [0.76, 0.18, 0.34], at: [2.04, 0.38, -0.95], color: 'midMetal' },
      { shape: 'box', size: [0.76, 0.18, 0.34], at: [-2.04, 0.38, 0], color: 'midMetal' },
      { shape: 'box', size: [0.76, 0.18, 0.34], at: [2.04, 0.38, 0], color: 'midMetal' },
      { shape: 'box', size: [0.76, 0.18, 0.34], at: [-2.04, 0.38, 0.95], color: 'midMetal' },
      { shape: 'box', size: [0.76, 0.18, 0.34], at: [2.04, 0.38, 0.95], color: 'midMetal' },
      { shape: 'box', size: [0.76, 0.18, 0.34], at: [-2.04, 0.38, 1.9], color: 'midMetal' },
      { shape: 'box', size: [0.76, 0.18, 0.34], at: [2.04, 0.38, 1.9], color: 'midMetal' },
      // Headlights.
      { shape: 'box', size: [0.45, 0.22, 0.12], at: [-1.1, 1.55, -2.73], color: 'light' },
      { shape: 'box', size: [0.45, 0.22, 0.12], at: [1.1, 1.55, -2.73], color: 'light' },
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
  const model = VEHICLE_MODELS[kind] ?? VEHICLE_MODELS.jeep;
  const colors = VEHICLE_COLORS[team];
  const mesh = new THREE.Group();

  const addPart = (parent: THREE.Object3D, prefix: string, spec: VehiclePart): THREE.Object3D => {
    const materialKey = spec.material ?? 'paint';
    const finish = VEHICLE_MATERIALS[materialKey];
    const key = geometryKey(spec);
    const partKind = materialKey === 'paint' ? `${prefix}-${key}` : `${prefix}-${materialKey}-${key}`;
    const part = partFactory(
      partKind,
      () => geometryOf(spec),
      () => new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: finish.roughness,
        flatShading: finish.flatShading === true,
      }),
      colors[spec.color],
    );
    place(part, spec);
    parent.add(part);
    return part;
  };

  for (const spec of model.hull) addPart(mesh, 'vehicle', spec);

  const seatFigure = (pos: Vec3): THREE.Group => {
    const seat = new THREE.Group();
    for (const spec of CREW_MODEL) addPart(seat, 'crew', spec);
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
    turret = new THREE.Group();
    turret.position.set(model.turret.at[0], model.turret.at[1], model.turret.at[2]);
    mesh.add(turret);
    for (const spec of model.turret.parts) addPart(turret, 'tank-turret', spec);
    if (model.gun) {
      gun = new THREE.Group();
      gun.position.set(model.gun.at[0], model.gun.at[1], model.gun.at[2]);
      turret.add(gun);
      for (const spec of model.gun.parts) addPart(gun, 'tank-gun', spec);
    }
    if (model.mgMount) {
      mgMount = new THREE.Group();
      mgMount.position.set(model.mgMount.at[0], model.mgMount.at[1], model.mgMount.at[2]);
      turret.add(mgMount);
      for (const spec of model.mgMount.parts) addPart(mgMount, 'tank-mg', spec);
    }
  }

  const wheels: THREE.Object3D[] = [];
  if (model.wheels && model.wheel) {
    for (const at of model.wheels) {
      const pivot = new THREE.Group();
      pivot.position.set(at[0], at[1], at[2]);
      addPart(pivot, 'vehicle-tire', model.wheel.tire);
      addPart(pivot, 'vehicle-hub', model.wheel.hub);
      mesh.add(pivot);
      wheels.push(pivot);
    }
  }

  return { mesh, seats, wheels, turret, gun, mgMount };
}

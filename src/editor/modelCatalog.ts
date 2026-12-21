import {
  STRUCTURE_COLORS,
  STRUCTURE_MODELS,
  WORKSHOP_COLORS,
  WORKSHOP_MODEL,
  type WorkshopColors,
} from '../game/models/structures';
import {
  BOT_TOOL_MODELS,
  FIRST_PERSON_MODELS,
  GUN_MATERIALS,
  gunDefaultParts,
  gunModelParts,
  type GunMaterialKey,
} from '../game/models/guns';
import { BODY_COLORS, BODY_MODEL, TEAM_COLORS, bodyColor } from '../game/models/body';
import {
  CREW_MODEL,
  VEHICLE_COLORS,
  VEHICLE_MODELS,
  VEHICLE_TEAM_COLORS,
  vehicleColor,
} from '../game/models/vehicles';
import { MANNED_EMPLACEMENTS, type EmplacementKind, type EquipmentId, type VehicleKind } from '../shared/types';
import type { ModelRigOverride } from '../game/modelOverrides';
import {
  structureJointTree,
  structureRigDefaults,
  vehicleJointTree,
  vehicleRigDefaults,
  type JointTree,
} from '../game/models/rig';

export type EditorTeam = 'blue' | 'red';
export type EditorPart = Record<string, any>;

export interface EditorGroup {
  /** Stable id inside the selected model (e.g. hull, turret, parts). */
  key: string;
  label: string;
  /** Key used by `getModelParts` in the game builders. */
  overrideKey: string;
  /** Source file to edit so all players get the pasted parts. Missing for
   *  free models (the blank starter) that are not in the game source yet. */
  sourceFile?: string;
  /** Table/array in that file that holds the editable parts. */
  sourceTable?: string;
  defaults: EditorPart[];
  colorOf(part: EditorPart, team: EditorTeam): number;
  makePart(): EditorPart;
  canDelete(part: EditorPart): boolean;
  /** Extra controls shown for this kind of model. */
  extras?: 'structure' | 'gunMaterial' | 'workshop';
  hint?: string;
  /** Where this group sits in the assembled vehicle/character preview. */
  previewAt?: [number, number, number];
  /** Key of the parent group in the assembled preview (e.g. gun inside turret). */
  previewParent?: string;
  /** Repeated copies in the assembled preview (e.g. wheels at each wheel pivot). */
  previewPlacements?: Array<[number, number, number]>;
  /** Snap a dragged voxel down to the ground plane (default true). Turn this
   *  off for held models (first-person guns, tools): their floor is not y = 0. */
  groundSnap?: boolean;
  /** Extra old override keys that belong to this group. They are cleared on
   *  reset and read while loading so older saves keep their edits. */
  legacyOverrideKeys?: string[];
  /** Custom loader for groups that merge more than one old override key. */
  loadParts?: () => EditorPart[];
}

/** One place where a player or bot stands or sits on this model. */
export interface EditorOccupant {
  /** Short name shown with the occupancy toggle (Gunner, Driver, ...). */
  label: string;
  /** Position in the model's own space [x, y, z] (feet for a standing body,
   *  seat base for a seated crew figure). */
  at: [number, number, number];
  /** 'stand' draws the full player/bot body; 'seat' draws the seated crew. */
  pose: 'stand' | 'seat';
}

export interface EditorModel {
  id: string;
  category: string;
  label: string;
  groups: EditorGroup[];
  /** Where a player or bot occupies this model, shown by the Occupancy toggle. */
  occupants?: EditorOccupant[];
  /** Override key for editable pivots and muzzle values. */
  rigKey?: string;
  /** Source pivot and muzzle values shown before any edit. */
  rigDefaults?: ModelRigOverride;
  /** Named joint tree with the source pivots, for inspection and tests. */
  jointTree?: JointTree;
  /** Resolve the named joint tree for a live or saved rig. */
  jointTreeFor?: (rig: ModelRigOverride) => JointTree;
}

/** Blank starter model: no parts, built from nothing. */
export const BLANK_MODEL_ID = 'blank';
export const BLANK_MODEL_OVERRIDE_KEY = 'custom:blank';

export const EDITOR_CATEGORIES = [
  { id: 'custom', label: 'Custom & Blank' },
  { id: 'structures', label: 'Structures & Blueprints' },
  { id: 'guns', label: 'Guns & Tools' },
  { id: 'vehicles', label: 'Vehicles' },
  { id: 'characters', label: 'Characters' },
] as const;

const REQUIRED_BODY_PARTS = new Set(['body', 'head', 'helmet', 'leftArm', 'rightArm', 'leftLeg', 'rightLeg']);
let addCounter = 0;

function hexColor(value: unknown, fallback = 0xffffff): number {
  return typeof value === 'number' && Number.isFinite(value) ? value & 0xffffff : fallback;
}

function safeBodyColor(team: EditorTeam, slot: unknown): number {
  return bodyColor(team, typeof slot === 'string' ? slot : undefined);
}

function safeVehicleColor(team: EditorTeam, slot: unknown): number {
  return vehicleColor(team, typeof slot === 'string' ? slot : undefined);
}

function structureGroup(kind: EmplacementKind, label: string): EditorModel {
  // Every manned gun pins its gunner to the build origin, facing -Z (the model
  // front). Non-manned builds (crates, spotting post) have no occupant.
  const armed = MANNED_EMPLACEMENTS.includes(kind);
  const occupants: EditorOccupant[] | undefined = armed
    ? [{ label: 'Gunner', at: [0, 0, 0], pose: 'stand' }]
    : undefined;
  const muzzle = STRUCTURE_MODELS[kind].muzzle;
  const rigDefaults: ModelRigOverride | undefined = armed
    ? structureRigDefaults(muzzle)
    : undefined;
  return {
    id: `structure-${kind}`,
    category: 'structures',
    label,
    occupants,
    rigKey: armed ? `structure:${kind}` : undefined,
    rigDefaults,
    jointTree: armed ? structureJointTree(kind, {}) : undefined,
    jointTreeFor: armed ? rigValue => structureJointTree(kind, rigValue) : undefined,
    groups: [{
      key: 'parts',
      label: 'Voxel parts',
      overrideKey: `structure:${kind}`,
      sourceFile: 'src/game/models/structures.ts',
      sourceTable: `STRUCTURE_DESIGN.${kind}.parts`,
      defaults: STRUCTURE_MODELS[kind].parts as unknown as EditorPart[],
      colorOf: (part, team) => (part.role === 'gun' ? STRUCTURE_COLORS.gun : STRUCTURE_COLORS.team[team]),
      makePart: () => ({ shape: 'box', size: [0.4, 0.4, 0.4], at: [0, 1, 0], role: 'base' }),
      canDelete: () => true,
      extras: 'structure',
      hint: 'Parts with Turns with aim rotate around the pivot marker. Use Aim test to turn the gun and see the full swing. Keep the muzzle marker on the barrel tip.',
    }],
  };
}

function vehicleGroup(
  model: EditorModel,
  groupKey: string,
  label: string,
  overrideKey: string,
  defaults: EditorPart[],
  makePart: () => EditorPart,
  preview?: { at?: [number, number, number]; parent?: string; placements?: Array<[number, number, number]> },
): void {
  const vehicleKind = overrideKey.split(':')[1];
  const vehicleTables: Record<string, string> = {
    hull: `VEHICLE_DESIGN.${vehicleKind}.hull`,
    turret: `VEHICLE_DESIGN.${vehicleKind}.turret.parts`,
    gun: `VEHICLE_DESIGN.${vehicleKind}.gun.parts`,
    mgMount: `VEHICLE_DESIGN.${vehicleKind}.mgMount.parts`,
    wheelTire: `VEHICLE_DESIGN.${vehicleKind}.wheel.tire`,
    wheelHub: `VEHICLE_DESIGN.${vehicleKind}.wheel.hub`,
  };
  model.groups.push({
    key: groupKey,
    label,
    overrideKey,
    sourceFile: 'src/game/models/vehicles.ts',
    sourceTable: vehicleTables[groupKey],
    defaults,
    colorOf: (part, team) => safeVehicleColor(team, part.color),
    makePart,
    canDelete: () => true,
    previewAt: preview?.at,
    previewParent: preview?.parent,
    previewPlacements: preview?.placements,
  });
}

function buildModels(): EditorModel[] {
  const models: EditorModel[] = [];

  // Blank starter: no parts, so you can build a model from nothing.
  models.push({
    id: BLANK_MODEL_ID,
    category: 'custom',
    label: 'Blank model',
    groups: [{
      key: 'parts',
      label: 'Voxel parts',
      overrideKey: BLANK_MODEL_OVERRIDE_KEY,
      defaults: [],
      colorOf: part => (typeof part.tint === 'number' ? part.tint & 0xffffff : 0x9aa3ad),
      makePart: () => ({
        kind: `voxel-add-${++addCounter}`, shape: 'box', size: [0.25, 0.25, 0.25],
        at: [0, 0.125, 0], tint: 0x9aa3ad,
      }),
      canDelete: () => true,
      hint: 'Empty model: press Add voxel to place the first voxel. Download JSON keeps the model; the game does not use it yet.',
    }],
  });

  // Structures and the workshop / blueprint bench.
  models.push(
    structureGroup('mgNest', 'MG Nest'),
    structureGroup('cannon', 'Cannon'),
    structureGroup('mortar', 'Mortar'),
    structureGroup('supplyCrate', 'Supply Crate'),
    structureGroup('ammoCache', 'Ammo Cache'),
    structureGroup('spottingPost', 'Spotting Post'),
  );
  models.push({
    id: 'workshop',
    category: 'structures',
    label: 'Workshop + Blueprint Bench',
    groups: [{
      key: 'parts',
      label: 'Voxel parts',
      overrideKey: 'workshop',
      sourceFile: 'src/game/models/structures.ts',
      sourceTable: 'WORKSHOP_DESIGN',
      defaults: WORKSHOP_MODEL as unknown as EditorPart[],
      colorOf: (part, team) => WORKSHOP_COLORS[team][part.color as keyof WorkshopColors] ?? 0xffffff,
      makePart: () => ({ shape: 'box', size: [1.5, 1.5, 1.5], at: [0, 0.75, 0], color: 'team' }),
      canDelete: () => true,
      extras: 'workshop',
      hint: 'Move the bench crate only if you also keep the bench interaction reach in mind.',
    }],
  });

  // First-person guns and tools. Players and bots share the same guns.
  const fpLabels: Record<EquipmentId, string> = {
    rifle: 'Rifle (player + bots)',
    smg: 'SMG (player + bots)',
    spade: 'Spade (first person)',
    pickaxe: 'Pickaxe (first person)',
  };
  for (const type of Object.keys(FIRST_PERSON_MODELS) as EquipmentId[]) {
    const gunColor = (part: EditorPart) => hexColor(GUN_MATERIALS[part.mat as GunMaterialKey]?.color);
    const hasSights = type === 'rifle' || type === 'smg';
    const gunSourceFile = hasSights
      ? `models/fp-${type}.json + models/fp-${type}-sights.json`
      : `models/fp-${type}.json`;
    models.push({
      id: `fp-${type}`,
      category: 'guns',
      label: fpLabels[type],
      groups: [{
        key: 'parts',
        label: 'Voxel parts',
        overrideKey: `fp:${type}`,
        sourceFile: gunSourceFile,
        sourceTable: 'parts',
        defaults: (hasSights ? gunDefaultParts(type) : FIRST_PERSON_MODELS[type].parts) as unknown as EditorPart[],
        loadParts: hasSights ? () => gunModelParts(type) as unknown as EditorPart[] : undefined,
        legacyOverrideKeys: hasSights ? [`fp:${type}:sights`] : undefined,
        colorOf: gunColor,
        makePart: () => ({
          shape: 'box', size: [0.05, 0.05, 0.05], at: [0, 0, -0.1], mat: 'gunMetal' as GunMaterialKey,
        }),
        canDelete: () => true,
        extras: 'gunMaterial',
        groundSnap: false,
        hint: hasSights
          ? 'All gun boxes, including the iron sights, are in this one list. Drag any rectangle freely; keep the sight parts on the aim line.'
          : 'Drag any box freely. Tools have no ground plane.',
      }],
    });
  }

  // Bot tools: the spade and build-block props held during digging and building.
  const botToolLabels: Record<'spade' | 'buildBlock', string> = {
    spade: 'Bot spade',
    buildBlock: 'Bot build block',
  };
  for (const type of Object.keys(BOT_TOOL_MODELS) as ('spade' | 'buildBlock')[]) {
    models.push({
      id: `bot-tool-${type}`,
      category: 'guns',
      label: botToolLabels[type],
      groups: [{
        key: 'parts',
        label: 'Voxel parts',
        overrideKey: `botTool:${type}`,
        sourceFile: 'src/game/models/guns.ts',
        sourceTable: `BOT_TOOL_DESIGN.${type}`,
        defaults: BOT_TOOL_MODELS[type] as unknown as EditorPart[],
        colorOf: part => hexColor(part.color),
        makePart: () => ({
          kind: `voxel-add-${++addCounter}`, shape: 'box',
          size: type === 'buildBlock' ? [0.24, 0.24, 0.24] : [0.12, 0.12, 0.12],
          at: [0, 0, -0.2], color: 0x777777,
        }),
        canDelete: () => true,
        groundSnap: false,
      }],
    });
  }

  // Vehicles: hull, moving groups and wheels are separate editable groups.
  for (const kind of Object.keys(VEHICLE_MODELS) as VehicleKind[]) {
    const base = VEHICLE_MODELS[kind];
    const rigDefaults: ModelRigOverride = vehicleRigDefaults(base);
    const model: EditorModel = {
      id: `vehicle-${kind}`,
      category: 'vehicles',
      label: kind === 'jeep' ? 'Jeep' : 'Tank',
      // Seats come from the same table the game builds the crew figures from.
      occupants: [
        { label: 'Driver', at: [...base.seats.driver] as [number, number, number], pose: 'seat' },
        { label: 'Passenger', at: [...base.seats.passenger] as [number, number, number], pose: 'seat' },
      ],
      rigKey: `vehicle:${kind}`,
      rigDefaults,
      jointTree: vehicleJointTree(kind, base, {}),
      jointTreeFor: rigValue => vehicleJointTree(kind, base, rigValue),
      groups: [],
    };
    const voxel = kind === 'tank' ? 0.75 : 0.5;
    const makePaintBox = (): EditorPart => ({
      shape: 'box', size: [voxel, voxel, voxel], at: [0, kind === 'tank' ? 1.5 : 1.2, 0], color: 'team',
    });
    vehicleGroup(model, 'hull', 'Hull', `vehicle:${kind}:hull`, base.hull as unknown as EditorPart[], makePaintBox);
    if (base.turret) {
      vehicleGroup(
        model, 'turret', 'Turret', `vehicle:${kind}:turret`,
        base.turret.parts as unknown as EditorPart[],
        () => ({ shape: 'box', size: [voxel, voxel, voxel], at: [0, 0.4, 0], color: 'team' }),
        { at: base.turret.at },
      );
    }
    if (base.gun) {
      vehicleGroup(
        model, 'gun', 'Main gun', `vehicle:${kind}:gun`,
        base.gun.parts as unknown as EditorPart[],
        () => ({ shape: 'box', size: [voxel, voxel, voxel], at: [0, 0, -0.8], color: 'gunMetal' }),
        { at: base.gun.at, parent: 'turret' },
      );
    }
    if (base.mgMount) {
      vehicleGroup(
        model, 'mgMount', 'MG mount', `vehicle:${kind}:mgMount`,
        base.mgMount.parts as unknown as EditorPart[],
        () => ({ shape: 'box', size: [voxel, voxel, voxel], at: [0, 0.2, 0], color: 'darkMetal' }),
        { at: base.mgMount.at, parent: 'turret' },
      );
    }
    if (base.wheel) {
      vehicleGroup(
        model, 'wheelTire', 'Wheel tire', `vehicle:${kind}:wheelTire`,
        base.wheel.tire as unknown as EditorPart[],
        () => ({ shape: 'box', size: [0.45, 0.45, 0.45], at: [0, 0, 0], color: 'darkMetal', material: 'tire' }),
        { placements: base.wheels },
      );
      vehicleGroup(
        model, 'wheelHub', 'Wheel hub', `vehicle:${kind}:wheelHub`,
        base.wheel.hub as unknown as EditorPart[],
        () => ({ shape: 'box', size: [0.45, 0.45, 0.45], at: [0, 0, 0], color: 'midMetal', material: 'hub' }),
        { placements: base.wheels },
      );
    }
    model.groups.push({
      key: 'crew',
      label: 'Seated crew',
      overrideKey: 'crew',
      sourceFile: 'src/game/models/vehicles.ts',
      sourceTable: 'CREW_DESIGN',
      defaults: CREW_MODEL as unknown as EditorPart[],
      colorOf: (part, team) => safeVehicleColor(team, part.color),
      makePart: () => ({
        shape: 'box', size: [0.5, 0.5, 0.5], at: [0, 2, 0], color: 'crewTorso', material: 'crewBody',
      }),
      canDelete: () => true,
      previewPlacements: [base.seats.driver, base.seats.passenger],
      hint: 'Seated crew are shared by jeep and tank.',
    });
    models.push(model);
  }

  // Player / bot body model.
  models.push({
    id: 'body',
    category: 'characters',
    label: 'Player / Bot Body',
    groups: [{
      key: 'parts',
      label: 'Voxel parts',
      overrideKey: 'body',
      sourceFile: 'src/game/models/body.ts',
      sourceTable: 'BODY_DESIGN',
      defaults: BODY_MODEL as unknown as EditorPart[],
      colorOf: (part, team) => safeBodyColor(team, part.color),
      makePart: () => ({
        kind: `voxel-add-${++addCounter}`, shape: 'box', size: [0.25, 0.25, 0.25],
        at: [0, 1.2, 0], color: 'body',
      }),
      canDelete: part => !REQUIRED_BODY_PARTS.has(part.name),
      hint: 'The game needs the named body, head, helmet, arm and leg parts. Other parts can be added or deleted.',
    }],
  });

  return models;
}

export const EDITOR_MODELS: EditorModel[] = buildModels();

export function findEditorModel(id: string): EditorModel {
  return EDITOR_MODELS.find(model => model.id === id) ?? EDITOR_MODELS[0];
}

export function resolvePartColor(part: EditorPart, team: EditorTeam, group: EditorGroup): number {
  return typeof part.tint === 'number' ? part.tint & 0xffffff : group.colorOf(part, team);
}

export function toHex(color: number): string {
  return `#${(hexColor(color) & 0xffffff).toString(16).padStart(6, '0')}`;
}

export function fromHex(hex: string): number {
  const parsed = parseInt(hex.replace('#', ''), 16);
  return Number.isFinite(parsed) ? parsed & 0xffffff : 0xffffff;
}

export function cloneParts(parts: EditorPart[]): EditorPart[] {
  return JSON.parse(JSON.stringify(parts));
}

export function teamPalette(team: EditorTeam): number[] {
  const structures = [STRUCTURE_COLORS.team[team], STRUCTURE_COLORS.gun];
  const body = [TEAM_COLORS[team].body, TEAM_COLORS[team].accent, TEAM_COLORS[team].legs, BODY_COLORS.skin, BODY_COLORS.eye];
  const vehicle = [VEHICLE_TEAM_COLORS[team].team, ...Object.values(VEHICLE_COLORS)];
  const workshop = Object.values(WORKSHOP_COLORS[team]);
  const gun = Object.values(GUN_MATERIALS).map(def => def.color);
  return [0xffffff, 0x111111, ...structures, ...body, ...workshop, ...vehicle, ...gun];
}

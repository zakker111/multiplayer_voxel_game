import {
  STRUCTURE_COLORS,
  STRUCTURE_MODELS,
  WORKSHOP_COLORS,
  WORKSHOP_MODEL,
  type WorkshopColors,
} from '../game/models/structures';
import {
  BOT_GUN_MODELS,
  BOT_TOOL_MODELS,
  FIRST_PERSON_MODELS,
  GUN_MATERIALS,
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
import type { EmplacementKind, EquipmentId, VehicleKind, WeaponId } from '../shared/types';

export type EditorTeam = 'blue' | 'red';
export type EditorPart = Record<string, any>;

export interface EditorGroup {
  /** Stable id inside the selected model (e.g. hull, turret, parts). */
  key: string;
  label: string;
  /** Key used by `getModelParts` in the game builders. */
  overrideKey: string;
  defaults: EditorPart[];
  colorOf(part: EditorPart, team: EditorTeam): number;
  makePart(): EditorPart;
  canDelete(part: EditorPart): boolean;
  /** Extra controls shown for this kind of model. */
  extras?: 'structure' | 'gunMaterial' | 'workshop';
  hint?: string;
}

export interface EditorModel {
  id: string;
  category: string;
  label: string;
  groups: EditorGroup[];
}

export const EDITOR_CATEGORIES = [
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
  try {
    return bodyColor(team, slot as any);
  } catch {
    return BODY_COLORS.skin;
  }
}

function safeVehicleColor(team: EditorTeam, slot: unknown): number {
  try {
    return vehicleColor(team, slot as any);
  } catch {
    return VEHICLE_COLORS.light;
  }
}

function structureGroup(kind: EmplacementKind, label: string): EditorModel {
  return {
    id: `structure-${kind}`,
    category: 'structures',
    label,
    groups: [{
      key: 'parts',
      label: 'Voxel parts',
      overrideKey: `structure:${kind}`,
      defaults: STRUCTURE_MODELS[kind].parts as unknown as EditorPart[],
      colorOf: (part, team) => (part.role === 'gun' ? STRUCTURE_COLORS.gun : STRUCTURE_COLORS.team[team]),
      makePart: () => ({ shape: 'box', size: [0.4, 0.4, 0.4], at: [0, 1, 0], role: 'base' }),
      canDelete: () => true,
      extras: 'structure',
      hint: 'Gun parts turn with the gun pivot. Keep the barrel and muzzle line if you move a barrel.',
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
  hint?: string,
): void {
  model.groups.push({
    key: groupKey,
    label,
    overrideKey,
    defaults,
    colorOf: (part, team) => safeVehicleColor(team, part.color),
    makePart,
    canDelete: () => true,
    hint,
  });
}

function buildModels(): EditorModel[] {
  const models: EditorModel[] = [];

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
      defaults: WORKSHOP_MODEL as unknown as EditorPart[],
      colorOf: (part, team) => WORKSHOP_COLORS[team][part.color as keyof WorkshopColors] ?? 0xffffff,
      makePart: () => ({ shape: 'box', size: [1.5, 1.5, 1.5], at: [0, 0.75, 0], color: 'team' }),
      canDelete: () => true,
      extras: 'workshop',
      hint: 'Move the bench crate only if you also keep the bench interaction reach in mind.',
    }],
  });

  // First-person guns and tools.
  const fpLabels: Record<EquipmentId, string> = {
    rifle: 'Rifle (first person)',
    smg: 'SMG (first person)',
    spade: 'Spade (first person)',
    pickaxe: 'Pickaxe (first person)',
  };
  for (const type of Object.keys(FIRST_PERSON_MODELS) as EquipmentId[]) {
    models.push({
      id: `fp-${type}`,
      category: 'guns',
      label: fpLabels[type],
      groups: [{
        key: 'parts',
        label: 'Voxel parts',
        overrideKey: `fp:${type}`,
        defaults: FIRST_PERSON_MODELS[type].parts as unknown as EditorPart[],
        colorOf: part => hexColor(GUN_MATERIALS[part.mat as GunMaterialKey]?.color),
        makePart: () => ({
          shape: 'box', size: [0.05, 0.05, 0.05], at: [0, 0, -0.1], mat: 'gunMetal' as GunMaterialKey,
        }),
        canDelete: () => true,
        extras: 'gunMaterial',
        hint: 'Iron sights stay on the aim line. Move the body freely; keep the sight parts clear.',
      }],
    });
  }

  // Third-person guns and tools held by bots and remote players.
  const botGunLabels: Record<WeaponId, string> = {
    rifle: 'Bot rifle (third person)',
    smg: 'Bot SMG (third person)',
  };
  for (const type of Object.keys(BOT_GUN_MODELS) as WeaponId[]) {
    const defaults = BOT_GUN_MODELS[type].parts as unknown as EditorPart[];
    models.push({
      id: `bot-${type}`,
      category: 'guns',
      label: botGunLabels[type],
      groups: [{
        key: 'parts',
        label: 'Voxel parts',
        overrideKey: `bot:${type}`,
        defaults,
        colorOf: part => hexColor(part.color),
        makePart: () => ({
          kind: `voxel-add-${++addCounter}`, shape: 'box', size: [0.12, 0.12, 0.12],
          at: [0, 0.02, -0.1], color: 0x777777,
        }),
        canDelete: () => true,
      }],
    });
  }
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
        defaults: BOT_TOOL_MODELS[type] as unknown as EditorPart[],
        colorOf: part => hexColor(part.color),
        makePart: () => ({
          kind: `voxel-add-${++addCounter}`, shape: 'box',
          size: type === 'buildBlock' ? [0.24, 0.24, 0.24] : [0.12, 0.12, 0.12],
          at: [0, 0, -0.2], color: 0x777777,
        }),
        canDelete: () => true,
      }],
    });
  }

  // Vehicles: hull, moving groups and wheels are separate editable groups.
  for (const kind of Object.keys(VEHICLE_MODELS) as VehicleKind[]) {
    const base = VEHICLE_MODELS[kind];
    const model: EditorModel = {
      id: `vehicle-${kind}`,
      category: 'vehicles',
      label: kind === 'jeep' ? 'Jeep' : 'Tank',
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
      );
    }
    if (base.gun) {
      vehicleGroup(
        model, 'gun', 'Main gun', `vehicle:${kind}:gun`,
        base.gun.parts as unknown as EditorPart[],
        () => ({ shape: 'box', size: [voxel, voxel, voxel], at: [0, 0, -0.8], color: 'gunMetal' }),
      );
    }
    if (base.mgMount) {
      vehicleGroup(
        model, 'mgMount', 'MG mount', `vehicle:${kind}:mgMount`,
        base.mgMount.parts as unknown as EditorPart[],
        () => ({ shape: 'box', size: [voxel, voxel, voxel], at: [0, 0.2, 0], color: 'darkMetal' }),
      );
    }
    if (base.wheel) {
      vehicleGroup(
        model, 'wheelTire', 'Wheel tire', `vehicle:${kind}:wheelTire`,
        base.wheel.tire as unknown as EditorPart[],
        () => ({ shape: 'box', size: [0.45, 0.45, 0.45], at: [0, 0, 0], color: 'darkMetal', material: 'tire' }),
      );
      vehicleGroup(
        model, 'wheelHub', 'Wheel hub', `vehicle:${kind}:wheelHub`,
        base.wheel.hub as unknown as EditorPart[],
        () => ({ shape: 'box', size: [0.45, 0.45, 0.45], at: [0, 0, 0], color: 'midMetal', material: 'hub' }),
      );
    }
    model.groups.push({
      key: 'crew',
      label: 'Seated crew',
      overrideKey: 'crew',
      defaults: CREW_MODEL as unknown as EditorPart[],
      colorOf: (part, team) => safeVehicleColor(team, part.color),
      makePart: () => ({
        shape: 'box', size: [0.5, 0.5, 0.5], at: [0, 2, 0], color: 'crewTorso', material: 'crewBody',
      }),
      canDelete: () => true,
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

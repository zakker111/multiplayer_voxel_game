import type { EditorPart } from './modelCatalog';
import { normalizeRigMap, type ModelRigOverride } from '../game/modelOverrides';

export interface ImportedModelFile {
  entries: Map<string, EditorPart[]>;
  modelId?: string;
  preferredKeys: string[];
  /** Pivot and muzzle overrides from the same file, keyed by model. */
  rigs: Record<string, ModelRigOverride>;
}

function importedPartList(value: unknown, label: string): EditorPart[] {
  if (!Array.isArray(value)) throw new Error(`${label} is not a list of parts.`);
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`${label} has a part that is not an object.`);
    }
    return item as EditorPart;
  });
}

/**
 * Read a downloaded or shared model JSON file.
 *
 * Accepted shapes:
 *  - the editor's Download JSON envelope (`groups` and/or `overrides`),
 *  - a flat object keyed by override key (`public/model-overrides.json`),
 *  - a bare list of parts for the active group.
 */
export function readImportedModel(
  raw: unknown,
  activeOverrideKey: string,
): ImportedModelFile {
  if (Array.isArray(raw)) {
    return {
      entries: new Map([[activeOverrideKey, importedPartList(raw, 'File')]]),
      preferredKeys: [activeOverrideKey],
      rigs: {},
    };
  }
  if (!raw || typeof raw !== 'object') {
    throw new Error('The file must contain a JSON object.');
  }
  const data = raw as Record<string, unknown>;
  const entries = new Map<string, EditorPart[]>();
  const preferredKeys: string[] = [];

  const hasGroups = Array.isArray(data.groups);
  const hasOverrides = !!data.overrides && typeof data.overrides === 'object' && !Array.isArray(data.overrides);
  if (hasGroups) {
    for (const item of data.groups as unknown[]) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error('The file has an invalid group.');
      }
      const groupData = item as Record<string, unknown>;
      if (typeof groupData.overrideKey !== 'string' || !groupData.overrideKey) continue;
      entries.set(groupData.overrideKey, importedPartList(groupData.parts, `Group "${groupData.overrideKey}"`));
    }
  }
  if (hasOverrides) {
    for (const [key, value] of Object.entries(data.overrides as Record<string, unknown>)) {
      entries.set(key, importedPartList(value, `Override "${key}"`));
      preferredKeys.push(key);
    }
  }
  // Flat map keyed by override key: the shared public/model-overrides.json shape.
  if (!hasGroups && !hasOverrides) {
    for (const [key, value] of Object.entries(data)) {
      if (!Array.isArray(value)) continue;
      entries.set(key, importedPartList(value, `Override "${key}"`));
      preferredKeys.push(key);
    }
  }

  let modelId: string | undefined;
  if (data.model && typeof data.model === 'object' && !Array.isArray(data.model)) {
    const id = (data.model as Record<string, unknown>).id;
    if (typeof id === 'string') modelId = id;
  }
  return { entries, modelId, preferredKeys, rigs: normalizeRigMap(raw) };
}

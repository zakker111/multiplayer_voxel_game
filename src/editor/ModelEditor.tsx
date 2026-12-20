import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BLANK_MODEL_ID,
  BLANK_MODEL_OVERRIDE_KEY,
  EDITOR_CATEGORIES,
  EDITOR_MODELS,
  cloneParts,
  findEditorModel,
  fromHex,
  resolvePartColor,
  teamPalette,
  toHex,
  type EditorGroup,
  type EditorPart,
  type EditorTeam,
} from './modelCatalog';
import ModelPreview from './ModelPreview';
import { attachOffset, placeNewVoxel, round4, snapRootPosition, type Vec3 } from './snap';
import {
  clearAllModelParts,
  clearModelParts,
  getAllModelParts,
  getModelOverrideKeys,
  setModelParts,
} from '../game/modelOverrides';
import { GUN_MATERIALS, type GunMaterialKey } from '../game/models/guns';
import { WORKSHOP_COLORS, type WorkshopColors } from '../game/models/structures';

const inputCls = 'w-full rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-slate-100 outline-none focus:border-sky-400';
const smallBtn = 'rounded border border-slate-700 bg-slate-800 px-2 py-1 text-xs font-medium text-slate-200 hover:border-sky-400 hover:text-white disabled:cursor-not-allowed disabled:opacity-40';

function fmtNum(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

function NumField({
  label, value, step = 0.05, min, max, onChange,
}: {
  label: string;
  value: number;
  step?: number;
  min?: number;
  max?: number;
  onChange: (value: number) => void;
}) {
  const [text, setText] = useState(fmtNum(value));
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (document.activeElement !== inputRef.current) setText(fmtNum(value));
  }, [value]);

  return (
    <label className="block min-w-0">
      <span className="mb-0.5 block text-[10px] uppercase tracking-wide text-slate-400">{label}</span>
      <input
        ref={inputRef}
        type="number"
        step={step}
        min={min}
        max={max}
        value={text}
        onChange={event => {
          setText(event.target.value);
          const parsed = Number(event.target.value);
          if (event.target.value.trim() === '' || !Number.isFinite(parsed)) return;
          let next = parsed;
          if (min !== undefined) next = Math.max(min, next);
          if (max !== undefined) next = Math.min(max, next);
          onChange(next);
        }}
        onBlur={() => setText(fmtNum(value))}
        className={inputCls}
      />
    </label>
  );
}

function setField(part: EditorPart, key: string, value: unknown): EditorPart {
  const next = { ...part };
  if (value === undefined) delete next[key];
  else next[key] = value;
  return next;
}

function partLabel(part: EditorPart, index: number): string {
  if (typeof part.name === 'string' && part.name) return part.name;
  if (typeof part.kind === 'string' && part.kind) return part.kind;
  return `${part.shape ?? 'voxel'} ${index + 1}`;
}

function partDetail(part: EditorPart): string {
  const pieces: string[] = [];
  if (typeof part.role === 'string' && part.role === 'gun') pieces.push('gun');
  if (part.pivot) pieces.push('pivot');
  if (typeof part.attach === 'string') pieces.push(`on ${part.attach}`);
  if (part.repeat?.count > 1) pieces.push(`x${part.repeat.count}`);
  return pieces.join(' · ');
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

/** Read a downloaded model JSON file: grouped model parts and/or overrides. */
function readImportedModel(
  raw: unknown,
  activeOverrideKey: string,
): { entries: Map<string, EditorPart[]>; modelId?: string; preferredKeys: string[] } {
  if (Array.isArray(raw)) {
    return {
      entries: new Map([[activeOverrideKey, importedPartList(raw, 'File')]]),
      preferredKeys: [activeOverrideKey],
    };
  }
  if (!raw || typeof raw !== 'object') {
    throw new Error('The file must contain a JSON object.');
  }
  const data = raw as Record<string, unknown>;
  const entries = new Map<string, EditorPart[]>();
  const preferredKeys: string[] = [];

  if (Array.isArray(data.groups)) {
    for (const item of data.groups) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error('The file has an invalid group.');
      }
      const groupData = item as Record<string, unknown>;
      if (typeof groupData.overrideKey !== 'string' || !groupData.overrideKey) continue;
      entries.set(groupData.overrideKey, importedPartList(groupData.parts, `Group "${groupData.overrideKey}"`));
    }
  }
  if (data.overrides && typeof data.overrides === 'object' && !Array.isArray(data.overrides)) {
    for (const [key, value] of Object.entries(data.overrides as Record<string, unknown>)) {
      entries.set(key, importedPartList(value, `Override "${key}"`));
      preferredKeys.push(key);
    }
  }

  let modelId: string | undefined;
  if (data.model && typeof data.model === 'object' && !Array.isArray(data.model)) {
    const id = (data.model as Record<string, unknown>).id;
    if (typeof id === 'string') modelId = id;
  }
  return { entries, modelId, preferredKeys };
}

interface EditorSnapshot {
  modelId: string;
  groupKey: string;
  selected: number | null;
  overrides: Record<string, unknown[]>;
}

interface EditorHistory {
  undo: EditorSnapshot[];
  redo: EditorSnapshot[];
}

const MAX_HISTORY = 50;
const DRAG_COALESCE_MS = 800;

function VectorRow({
  label, values, step, min, onChange,
}: {
  label: string;
  values: [number, number, number];
  step?: number;
  min?: number;
  onChange: (axis: number, value: number) => void;
}) {
  return (
    <div>
      <div className="mb-0.5 text-[10px] uppercase tracking-wide text-slate-400">{label}</div>
      <div className="grid grid-cols-3 gap-1">
        {(['X', 'Y', 'Z'] as const).map((axisLabel, axis) => (
          <NumField
            key={axisLabel}
            label={axisLabel}
            value={values[axis]}
            step={step ?? 0.05}
            min={min}
            onChange={value => onChange(axis, value)}
          />
        ))}
      </div>
    </div>
  );
}

export default function ModelEditor({ onClose }: { onClose: () => void }) {
  const [modelId, setModelId] = useState<string>(EDITOR_MODELS[0].id);
  const model = findEditorModel(modelId);
  const [groupKey, setGroupKey] = useState<string>(model.groups[0].key);
  const group: EditorGroup = model.groups.find(item => item.key === groupKey) ?? model.groups[0];
  const [team, setTeam] = useState<EditorTeam>('blue');
  const [showOccupancy, setShowOccupancy] = useState(true);
  const [snapEnabled, setSnapEnabled] = useState(true);
  const [snapStep, setSnapStep] = useState(0.05);
  const [reloadKey, setReloadKey] = useState(0);
  const [parts, setParts] = useState<EditorPart[]>(() => cloneParts(group.defaults));
  const [selected, setSelected] = useState<number | null>(null);
  const [status, setStatus] = useState('Edits save automatically in this browser.');
  const [query, setQuery] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [history, setHistory] = useState<EditorHistory>({ undo: [], redo: [] });
  const lastChangeRef = useRef<{ key: string; at: number } | null>(null);

  const palette = useMemo(() => Array.from(new Set(teamPalette(team))), [team]);
  const savedParts = getAllModelParts();
  const savedKeys = new Set(getModelOverrideKeys());
  const savedCount = savedKeys.size;
  const filteredModels = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return EDITOR_MODELS;
    return EDITOR_MODELS.filter(item =>
      `${item.label} ${item.id} ${item.category}`.toLowerCase().includes(needle));
  }, [query]);

  // Other groups stay visible around the active group so a tank shows its
  // turret, cannon and wheels while you edit the hull, and so on.
  const previewContext = useMemo(() => {
    if (model.groups.length <= 1 || group.key === 'crew') return [];
    const saved = getAllModelParts();
    return model.groups
      .filter(item => item.key !== group.key && item.key !== 'crew')
      .map(item => ({
        group: item,
        parts: (Array.isArray(saved[item.overrideKey]) ? saved[item.overrideKey] : item.defaults) as EditorPart[],
      }));
  }, [model, group.key, reloadKey]);

  useEffect(() => {
    const saved = getAllModelParts()[group.overrideKey];
    const next = Array.isArray(saved)
      ? cloneParts(saved as EditorPart[])
      : cloneParts(group.defaults);
    setParts(next);
    setSelected(current => {
      if (next.length === 0) return null;
      return current !== null && current >= 0 && current < next.length ? current : 0;
    });
  }, [modelId, groupKey, group.overrideKey, group.defaults, reloadKey]);

  const selectedPart = selected !== null ? parts[selected] : undefined;

  const captureSnapshot = (): EditorSnapshot => ({
    modelId,
    groupKey,
    selected,
    overrides: getAllModelParts(),
  });

  const recordHistory = (coalesceKey?: string) => {
    const now = Date.now();
    const last = lastChangeRef.current;
    if (coalesceKey && last && last.key === coalesceKey && now - last.at < DRAG_COALESCE_MS) {
      last.at = now;
      return;
    }
    const snapshot = captureSnapshot();
    setHistory(prev => ({
      undo: [...prev.undo, snapshot].slice(-MAX_HISTORY),
      redo: [],
    }));
    lastChangeRef.current = coalesceKey ? { key: coalesceKey, at: now } : null;
  };

  const restoreSnapshot = (snapshot: EditorSnapshot) => {
    clearAllModelParts();
    for (const [key, value] of Object.entries(snapshot.overrides)) {
      setModelParts(key, value);
    }
    const restoredModel = findEditorModel(snapshot.modelId);
    const restoredGroup = restoredModel.groups.find(item => item.key === snapshot.groupKey) ?? restoredModel.groups[0];
    const saved = snapshot.overrides[restoredGroup.overrideKey];
    setModelId(snapshot.modelId);
    setGroupKey(snapshot.groupKey);
    setParts(cloneParts(Array.isArray(saved) ? saved as EditorPart[] : restoredGroup.defaults));
    setSelected(snapshot.selected);
    setReloadKey(value => value + 1);
    lastChangeRef.current = null;
  };

  const undoEdit = () => {
    const previous = history.undo[history.undo.length - 1];
    if (!previous) return;
    const current = captureSnapshot();
    setHistory(prev => ({
      undo: prev.undo.slice(0, -1),
      redo: [...prev.redo, current].slice(-MAX_HISTORY),
    }));
    restoreSnapshot(previous);
    setStatus('Undid the last edit.');
  };

  const redoEdit = () => {
    const next = history.redo[history.redo.length - 1];
    if (!next) return;
    const current = captureSnapshot();
    setHistory(prev => ({
      undo: [...prev.undo, current].slice(-MAX_HISTORY),
      redo: prev.redo.slice(0, -1),
    }));
    restoreSnapshot(next);
    setStatus('Redone the last edit.');
  };

  const applyParts = (next: EditorPart[], coalesceKey?: string) => {
    recordHistory(coalesceKey);
    setParts(next);
    setModelParts(group.overrideKey, next);
    setStatus('Saved. The game will use this edit in the next model build.');
  };

  const editSelected = (change: (part: EditorPart) => EditorPart, coalesceKey?: string) => {
    if (selected === null) return;
    const current = parts[selected];
    if (!current) return;
    const next = parts.slice();
    next[selected] = change(current);
    applyParts(next, coalesceKey);
  };

  const loadPartsFor = (targetGroup: EditorGroup): EditorPart[] => {
    const saved = getAllModelParts()[targetGroup.overrideKey];
    return Array.isArray(saved)
      ? cloneParts(saved as EditorPart[])
      : cloneParts(targetGroup.defaults);
  };

  const chooseModel = (id: string) => {
    const next = findEditorModel(id);
    const nextGroup = next.groups[0];
    const nextParts = loadPartsFor(nextGroup);
    lastChangeRef.current = null;
    setModelId(id);
    setGroupKey(nextGroup.key);
    setParts(nextParts);
    setSelected(nextParts.length > 0 ? 0 : null);
    setStatus('Edits save automatically in this browser.');
  };

  const chooseGroup = (key: string) => {
    const targetGroup = model.groups.find(item => item.key === key) ?? model.groups[0];
    const nextParts = loadPartsFor(targetGroup);
    lastChangeRef.current = null;
    setGroupKey(key);
    setParts(nextParts);
    setSelected(nextParts.length > 0 ? 0 : null);
    setStatus('Edits save automatically in this browser.');
  };

  /** Start from an empty canvas: open the blank model and clear its parts. */
  const startBlankModel = () => {
    const saved = getAllModelParts()[BLANK_MODEL_OVERRIDE_KEY];
    if (Array.isArray(saved) && saved.length > 0
      && !window.confirm('Start a new blank model? This clears the blank model voxels saved in this browser.')) return;
    recordHistory();
    clearModelParts(BLANK_MODEL_OVERRIDE_KEY);
    lastChangeRef.current = null;
    setModelId(BLANK_MODEL_ID);
    setGroupKey('parts');
    setParts([]);
    setSelected(null);
    setReloadKey(value => value + 1);
    setStatus('Blank model ready. Press Add voxel to place the first voxel.');
  };

  const addPart = () => {
    const base = group.makePart();
    const nextPart = setField(base, 'at', placeNewVoxel(parts, selected, base));
    // A voxel added on an animated body part joins that part's joint group.
    if (selectedPart && typeof selectedPart.group === 'string' && typeof nextPart.group !== 'string') {
      nextPart.group = selectedPart.group;
      if (Array.isArray(selectedPart.pivot)) nextPart.pivot = [...selectedPart.pivot];
    }
    const next = [...parts, nextPart];
    applyParts(next);
    setSelected(next.length - 1);
    setStatus('Added a voxel on top of the selected voxel. Drag it to move it.');
  };

  const movePartTo = (index: number, localAt: [number, number, number]) => {
    const part = parts[index];
    if (!part) return;
    const offset = attachOffset(parts, index);
    const rootTarget: Vec3 = [
      localAt[0] + offset[0],
      localAt[1] + offset[1],
      localAt[2] + offset[2],
    ];
    const rootSnapped = snapEnabled
      ? snapRootPosition(parts, index, rootTarget, snapStep, undefined, { ground: group.groundSnap !== false })
      : rootTarget.map(round4) as Vec3;
    const local: Vec3 = [
      round4(rootSnapped[0] - offset[0]),
      round4(rootSnapped[1] - offset[1]),
      round4(rootSnapped[2] - offset[2]),
    ];
    const currentAt = Array.isArray(part.at) ? part.at : [0, 0, 0];
    if (
      Math.abs(local[0] - (Number(currentAt[0]) || 0)) < 0.0001
      && Math.abs(local[1] - (Number(currentAt[1]) || 0)) < 0.0001
      && Math.abs(local[2] - (Number(currentAt[2]) || 0)) < 0.0001
    ) return;
    const next = parts.slice();
    next[index] = setField(part, 'at', local);
    applyParts(next, `drag:${group.overrideKey}:${index}`);
  };

  const moveStep = () => (snapEnabled ? snapStep : 0.05);

  const nudgeSelected = (axis: number, delta: number) => {
    if (selected === null || !selectedPart) return;
    editSelected(part => {
      const at = Array.isArray(part.at) ? [...part.at] : [0, 0, 0];
      const moved = (Number(at[axis]) || 0) + delta;
      // With Snap on, every nudge lands on the grid, the same as a drag.
      at[axis] = round4(snapEnabled ? Math.round(moved / snapStep) * snapStep : moved);
      return setField(part, 'at', at);
    }, `nudge:${group.overrideKey}:${selected}:${axis}`);
    setStatus('Moved the selected voxel.');
  };

  const deletePartAt = (index: number) => {
    const part = parts[index];
    if (!part || !group.canDelete(part)) return;
    const next = parts.filter((_, itemIndex) => itemIndex !== index);
    applyParts(next);
    setSelected(next.length > 0 ? Math.min(index, next.length - 1) : null);
  };

  /** Copy the selected voxel beside itself. A required named part loses its
   *  name on the copy, so the game never sees two parts with one name. */
  const duplicateSelected = () => {
    if (selected === null || !selectedPart) return;
    const copy = cloneParts([selectedPart])[0];
    const size = Array.isArray(copy.size) ? copy.size : [0.4, 0.4, 0.4];
    const at = Array.isArray(copy.at) ? copy.at : [0, 0, 0];
    const width = Math.abs(Number(size[0]) || 0.4);
    copy.at = [round4((Number(at[0]) || 0) + width), Number(at[1]) || 0, Number(at[2]) || 0];
    if (typeof copy.name === 'string') delete copy.name;
    const next = [...parts, copy];
    applyParts(next);
    setSelected(next.length - 1);
    setStatus('Duplicated the selected voxel beside it.');
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target) {
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
          // Escape leaves the field instead of closing the whole editor.
          if (event.key === 'Escape') {
            event.preventDefault();
            target.blur();
          }
          return;
        }
      }
      if (event.key === 'Escape') {
        onClose();
        return;
      }
      if (!(event.ctrlKey || event.metaKey) && !event.altKey) {
        if (
          (event.key === 'Delete' || event.key === 'Backspace')
          && selected !== null && selectedPart && group.canDelete(selectedPart)
        ) {
          event.preventDefault();
          deletePartAt(selected);
          return;
        }
        const step = moveStep();
        let axis = -1;
        let delta = 0;
        if (event.key === 'ArrowLeft') { axis = 0; delta = -step; }
        else if (event.key === 'ArrowRight') { axis = 0; delta = step; }
        else if (event.key === 'ArrowUp') { axis = event.shiftKey ? 1 : 2; delta = -step; }
        else if (event.key === 'ArrowDown') { axis = event.shiftKey ? 1 : 2; delta = step; }
        else if (event.key === 'PageUp') { axis = 1; delta = step; }
        else if (event.key === 'PageDown') { axis = 1; delta = -step; }
        if (axis >= 0) {
          event.preventDefault();
          nudgeSelected(axis, delta);
          return;
        }
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'z') {
        event.preventDefault();
        if (event.shiftKey) redoEdit();
        else undoEdit();
      } else if (key === 'y') {
        event.preventDefault();
        redoEdit();
      } else if (key === 'd') {
        event.preventDefault();
        duplicateSelected();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, undoEdit, redoEdit, duplicateSelected, nudgeSelected, selected, selectedPart, group, snapEnabled, snapStep]);

  const resetModel = () => {
    if (!window.confirm(`Reset ${model.label} to the original game graphics?`)) return;
    recordHistory();
    // Some groups are shared between models (the jeep and tank both use the
    // `crew` override key). Keep a shared key so resetting one model never
    // wipes the other model's edits.
    const otherKeys = new Set(
      EDITOR_MODELS.filter(other => other.id !== model.id)
        .flatMap(other => other.groups.map(item => item.overrideKey)),
    );
    const kept: string[] = [];
    model.groups.forEach(item => {
      if (otherKeys.has(item.overrideKey)) kept.push(item.overrideKey);
      else clearModelParts(item.overrideKey);
    });
    setReloadKey(value => value + 1);
    setStatus(kept.length > 0
      ? `${model.label} reset. Shared parts (${kept.join(', ')}) are kept because another model uses them.`
      : 'Model reset to the original graphics.');
  };

  const resetAll = () => {
    if (!window.confirm('Reset every edited model to the original game graphics?')) return;
    recordHistory();
    clearAllModelParts();
    setReloadKey(value => value + 1);
    setStatus('All models reset to the original graphics.');
  };

  const downloadModel = () => {
    const saved = getAllModelParts();
    const exportedGroups = model.groups.map(item => {
      const edited = saved[item.overrideKey];
      const itemParts = item.overrideKey === group.overrideKey
        ? parts
        : (Array.isArray(edited) ? edited : cloneParts(item.defaults));
      return {
        key: item.key,
        label: item.label,
        overrideKey: item.overrideKey,
        parts: itemParts,
      };
    });
    const payload = {
      format: 'voxel-model-edit-v1',
      exportedAt: new Date().toISOString(),
      model: { id: model.id, category: model.category, label: model.label },
      overrides: { [group.overrideKey]: parts },
      groups: exportedGroups,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${model.id}.json`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(`Downloaded ${model.id}.json`);
  };

  const importModel = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      let raw: unknown;
      try {
        raw = JSON.parse(await file.text());
      } catch {
        throw new Error('The file is not valid JSON.');
      }
      const imported = readImportedModel(raw, group.overrideKey);
      if (imported.entries.size === 0) throw new Error('The file has no model parts.');

      const knownKeys = new Set<string>();
      for (const item of EDITOR_MODELS) {
        for (const itemGroup of item.groups) knownKeys.add(itemGroup.overrideKey);
      }
      const toApply: Array<[string, EditorPart[]]> = [];
      for (const [key, importedParts] of imported.entries) {
        if (knownKeys.has(key)) toApply.push([key, importedParts]);
      }
      const loaded = toApply.length;
      if (loaded === 0) throw new Error('The file has no parts for an editor model.');

      let target: { model: typeof model; group: EditorGroup } | null = null;
      const pickGroup = (item: typeof model): EditorGroup | undefined => (
        item.groups.find(groupItem => imported.preferredKeys.includes(groupItem.overrideKey) && imported.entries.has(groupItem.overrideKey))
        ?? item.groups.find(groupItem => imported.entries.has(groupItem.overrideKey))
      );
      if (imported.modelId) {
        const preferred = EDITOR_MODELS.find(item => item.id === imported.modelId);
        const preferredGroup = preferred ? pickGroup(preferred) : undefined;
        if (preferred && preferredGroup) target = { model: preferred, group: preferredGroup };
      }
      if (!target) {
        for (const item of EDITOR_MODELS) {
          const itemGroup = pickGroup(item);
          if (itemGroup) {
            target = { model: item, group: itemGroup };
            break;
          }
        }
      }
      if (!target) throw new Error('The file has no parts for an editor model.');

      recordHistory();
      for (const [key, importedParts] of toApply) setModelParts(key, importedParts);
      const saved = getAllModelParts()[target.group.overrideKey];
      const nextParts = cloneParts(Array.isArray(saved) ? saved as EditorPart[] : target.group.defaults);
      setModelId(target.model.id);
      setGroupKey(target.group.key);
      setParts(nextParts);
      setSelected(nextParts.length > 0 ? 0 : null);
      setReloadKey(value => value + 1);
      setStatus(`Imported ${file.name}. Loaded ${loaded} model part ${loaded === 1 ? 'group' : 'groups'} into ${target.model.label}.`);
    } catch (error) {
      setStatus(`Import failed: ${error instanceof Error ? error.message : 'Unknown error.'}`);
    }
  };

  const canUndo = history.undo.length > 0;
  const canRedo = history.redo.length > 0;

  const sizeValues: [number, number, number] = Array.isArray(selectedPart?.size)
    ? [Number(selectedPart.size[0]) || 0, Number(selectedPart.size[1]) || 0, Number(selectedPart.size[2]) || 0]
    : [0.4, 0.4, 0.4];
  const atValues: [number, number, number] = Array.isArray(selectedPart?.at)
    ? [Number(selectedPart.at[0]) || 0, Number(selectedPart.at[1]) || 0, Number(selectedPart.at[2]) || 0]
    : [0, 0, 0];
  const rotValues: [number, number, number] = Array.isArray(selectedPart?.rot)
    ? [
      Math.round((Number(selectedPart.rot[0]) || 0) * 180 / Math.PI * 10) / 10,
      Math.round((Number(selectedPart.rot[1]) || 0) * 180 / Math.PI * 10) / 10,
      Math.round((Number(selectedPart.rot[2]) || 0) * 180 / Math.PI * 10) / 10,
    ]
    : [0, 0, 0];

  return (
    <div className="fixed inset-0 z-[200] overflow-y-auto bg-slate-950/95 text-slate-100 backdrop-blur-sm">
      <div className="mx-auto flex h-full w-full max-w-7xl flex-col gap-2 p-2 sm:gap-3 sm:p-4">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-lg font-bold sm:text-xl">Voxel Model Editor</h1>
            <p className="text-[11px] text-slate-400">
              Pick a model in the list. Click or drag a voxel in the view. Edits save in this browser and apply in the game.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              aria-label="Import model JSON file"
              onChange={importModel}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className={smallBtn}
              title="Load a model JSON file downloaded from this editor"
            >
              Import JSON
            </button>
            <button type="button" onClick={downloadModel} className="rounded-md bg-sky-500 px-3 py-1.5 text-xs font-semibold text-white hover:bg-sky-400">
              Download JSON
            </button>
            <button
              type="button"
              onClick={undoEdit}
              disabled={!canUndo}
              className={smallBtn}
              title="Undo the last edit (Ctrl+Z)"
            >
              Undo
            </button>
            <button
              type="button"
              onClick={redoEdit}
              disabled={!canRedo}
              className={smallBtn}
              title="Redo the last edit (Ctrl+Shift+Z or Ctrl+Y)"
            >
              Redo
            </button>
            <button type="button" onClick={resetModel} className={smallBtn}>Reset model</button>
            <button type="button" onClick={onClose} className="rounded-md border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-white hover:border-slate-400">
              Close
            </button>
          </div>
        </header>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-sky-900/70 bg-sky-950/30 px-3 py-1.5 text-[11px] text-slate-300">
          <span className="font-semibold text-sky-200">Share with all players:</span>
          <span>
            <strong>Download JSON</strong>, then save the file as{' '}
            <code className="rounded bg-slate-950/70 px-1.5 py-0.5 font-mono text-slate-100">public/model-overrides.json</code>{' '}
            (a JSON object keyed by model group). Every player loads it at start; your own browser edits still win.
          </span>
          {group.sourceFile && group.sourceTable && (
          <span className="whitespace-nowrap">
            Source edit route:{' '}
            <code className="rounded bg-slate-950/70 px-1.5 py-0.5 font-mono text-slate-100">{group.sourceFile}</code>
            {' → '}
            <code className="rounded bg-slate-950/70 px-1.5 py-0.5 font-mono text-slate-100">{group.sourceTable}</code>
          </span>
          )}
          {!group.sourceFile && (
            <span className="text-amber-200">
              This free model is not in the game source. Download JSON to keep it.
            </span>
          )}
          {modelId === 'body' && (
            <span className="text-amber-200">
              The body table takes design parts, not already-voxel parts: use the shared JSON file for body edits.
            </span>
          )}
        </div>

        <main className="grid min-h-0 flex-1 grid-cols-1 gap-2 overflow-y-auto sm:gap-3 lg:grid-cols-[220px_minmax(0,1fr)_340px] lg:overflow-hidden">
          <aside className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-slate-800 bg-slate-900/60">
            <div className="border-b border-slate-800 px-3 py-2">
              <div className="mb-1.5 flex items-center justify-between">
                <span className="text-xs font-semibold">All models</span>
                <span className="text-[10px] text-slate-400">
                  {filteredModels.length === EDITOR_MODELS.length
                    ? `${EDITOR_MODELS.length} models`
                    : `${filteredModels.length} of ${EDITOR_MODELS.length}`}
                </span>
              </div>
              <button
                type="button"
                onClick={startBlankModel}
                className="mb-1.5 w-full rounded border border-emerald-500/50 bg-emerald-500/10 px-2 py-1 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/20"
                title="Start a new empty model"
              >
                + New blank model
              </button>
              <input
                type="search"
                value={query}
                onChange={event => setQuery(event.target.value)}
                placeholder="Search models…"
                aria-label="Search models"
                className={inputCls}
              />
            </div>
            <div className="max-h-56 space-y-3 overflow-y-auto p-2 lg:max-h-none lg:flex-1">
              {EDITOR_CATEGORIES.filter(cat => filteredModels.some(item => item.category === cat.id)).map(cat => (
                <div key={cat.id}>
                  <div className="mb-1 px-1 text-[10px] font-semibold uppercase tracking-wide text-slate-500">{cat.label}</div>
                  <div className="grid grid-cols-2 gap-1 lg:grid-cols-1">
                    {filteredModels.filter(item => item.category === cat.id).map(item => {
                      const active = item.id === modelId;
                      const edited = item.groups.some(g => savedKeys.has(g.overrideKey));
                      const firstGroup = item.groups[0];
                      const savedFirst = savedParts[firstGroup.overrideKey];
                      const count = Array.isArray(savedFirst) ? savedFirst.length : firstGroup.defaults.length;
                      const meta = item.groups.length > 1 ? `${item.groups.length} groups` : `${count} ${count === 1 ? 'voxel' : 'voxels'}`;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => chooseModel(item.id)}
                          title={item.label}
                          className={`flex w-full items-center gap-2 rounded border px-2 py-1.5 text-left transition ${
                            active
                              ? 'border-sky-400 bg-sky-500/20 text-white'
                              : 'border-slate-800 bg-slate-950/40 text-slate-200 hover:border-slate-600 hover:bg-slate-800/70'
                          }`}
                        >
                          <span className={`h-6 w-1 shrink-0 rounded-full ${active ? 'bg-sky-400' : 'bg-slate-700'}`} />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-xs font-medium">{item.label}</span>
                            <span className="block text-[10px] text-slate-400">{meta}</span>
                          </span>
                          {edited && <span className="h-2 w-2 shrink-0 rounded-full bg-emerald-400" title="Edited" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
              {filteredModels.length === 0 && (
                <div className="rounded border border-dashed border-slate-700 p-3 text-center text-xs text-slate-400">
                  No models match “{query}”.
                </div>
              )}
            </div>
          </aside>

          <section className="flex min-h-[280px] min-w-0 flex-col overflow-hidden rounded-lg border border-slate-800 bg-[#0b1220] lg:min-h-0">
            {model.groups.length > 1 && (
              <div className="flex flex-wrap items-center gap-1 border-b border-slate-800 bg-slate-900/70 p-1.5">
                <span className="px-1 text-[10px] uppercase tracking-wide text-slate-500">Part group:</span>
                {model.groups.map(item => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => chooseGroup(item.key)}
                    className={`rounded px-2 py-0.5 text-xs ${
                      item.key === group.key
                        ? 'bg-emerald-500/25 text-emerald-100 ring-1 ring-emerald-400'
                        : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            )}
            <div className="relative min-h-0 flex-1">
              <div className="h-[42vh] min-h-[280px] w-full lg:h-full">
                <ModelPreview
                  modelId={model.id}
                  group={group}
                  parts={parts}
                  team={team}
                  selectedIndex={selected}
                  snapStep={snapStep}
                  onSelect={index => setSelected(index)}
                  onMove={movePartTo}
                  context={previewContext}
                  occupants={model.occupants}
                  showOccupancy={showOccupancy}
                />
              </div>
              <div className="pointer-events-none absolute left-2 top-2 max-w-[calc(100%-7rem)] rounded bg-slate-950/75 px-2 py-1 text-[10px] text-slate-300">
                <span className="font-semibold text-slate-100">
                  {model.label}{model.groups.length > 1 ? ` · ${group.label}` : ''}
                </span>
                <span className="block">Drag a voxel to move it · Arrow keys nudge · Shift+↑/↓ lift · Ctrl+Z undo · Drag empty space to turn</span>
                {showOccupancy && model.occupants && model.occupants.length > 0 && (
                  <span className="block text-sky-300">
                    {model.occupants
                      .map(occupant => `${occupant.label} ${occupant.pose === 'seat' ? 'sits' : 'stands'} at [${occupant.at.map(value => fmtNum(value)).join(', ')}]`)
                      .join(' · ')}
                  </span>
                )}
              </div>
              <div className="absolute right-2 top-2 flex gap-1 rounded bg-slate-950/70 p-1">
                {(['blue', 'red'] as const).map(side => (
                  <button
                    key={side}
                    type="button"
                    onClick={() => setTeam(side)}
                    className={`rounded px-2 py-0.5 text-[11px] font-semibold capitalize ${
                      team === side
                        ? side === 'blue' ? 'bg-blue-500 text-white' : 'bg-red-500 text-white'
                        : 'text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    {side}
                  </button>
                ))}
              </div>
              <div className="absolute bottom-2 left-2 flex items-center gap-2 rounded-lg bg-slate-950/85 px-2 py-1.5 text-[11px] text-slate-200">
                <label className="flex cursor-pointer select-none items-center gap-1" title="Voxels snap to the grid and to nearby voxel faces">
                  <input
                    type="checkbox"
                    checked={snapEnabled}
                    onChange={event => setSnapEnabled(event.target.checked)}
                    className="h-3.5 w-3.5 accent-sky-500"
                  />
                  Snap
                </label>
                <select
                  aria-label="Snap step"
                  value={snapStep}
                  disabled={!snapEnabled}
                  onChange={event => setSnapStep(Number(event.target.value))}
                  className="rounded border border-slate-700 bg-slate-900 px-1 py-0.5 text-[11px] disabled:opacity-40"
                >
                  {[0.01, 0.02, 0.05, 0.1, 0.25, 0.5].map(step => (
                    <option key={step} value={step}>{step} m</option>
                  ))}
                </select>
                {model.occupants && model.occupants.length > 0 && (
                  <label
                    className="flex cursor-pointer select-none items-center gap-1 border-l border-slate-700 pl-2"
                    title="Show where the player or bot stands or sits when using this model"
                  >
                    <input
                      type="checkbox"
                      checked={showOccupancy}
                      onChange={event => setShowOccupancy(event.target.checked)}
                      className="h-3.5 w-3.5 accent-sky-500"
                    />
                    Show player/bot
                  </label>
                )}
              </div>
            </div>
          </section>

          <aside className="flex min-h-0 flex-col gap-2 lg:overflow-y-auto lg:pr-1">
            <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-2">
              <div className="mb-1 flex items-center justify-between gap-2">
                <div className="text-xs font-semibold">Parts ({parts.length})</div>
                <button type="button" onClick={addPart} className="rounded bg-emerald-500 px-2 py-1 text-xs font-semibold text-white hover:bg-emerald-400">
                  + Add voxel
                </button>
              </div>
              <p className="mb-1 text-[10px] text-slate-400">Add voxel stacks a new voxel on the selected one.</p>
              {group.hint && <p className="mb-1 text-[10px] text-slate-400">{group.hint}</p>}
              <div className="max-h-52 space-y-1 overflow-y-auto pr-1">
                {parts.length === 0 && (
                  <div className="rounded border border-dashed border-slate-700 p-2 text-center text-xs text-slate-400">
                    No voxels. Use Add voxel.
                  </div>
                )}
                {parts.map((part, index) => {
                  const color = resolvePartColor(part, team, group);
                  const detail = partDetail(part);
                  return (
                    <div
                      key={index}
                      className={`flex items-center gap-1 rounded border ${
                        selected === index
                          ? 'border-sky-400 bg-sky-500/15'
                          : 'border-slate-800 bg-slate-950/40 hover:border-slate-600'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => setSelected(index)}
                        className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1 text-left"
                      >
                        <span
                          className="h-4 w-4 shrink-0 rounded border border-white/20"
                          style={{ backgroundColor: toHex(color) }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs text-slate-100">{partLabel(part, index)}</span>
                          {detail && <span className="block truncate text-[10px] text-slate-400">{detail}</span>}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => deletePartAt(index)}
                        disabled={!group.canDelete(part)}
                        title={group.canDelete(part) ? 'Delete voxel' : 'This part is required by the game'}
                        className="px-2 py-1 text-xs text-slate-400 hover:text-red-400 disabled:cursor-not-allowed disabled:opacity-25"
                      >
                        ✕
                      </button>
                    </div>
                  );
                })}
              </div>
            </section>

            <section className="rounded-lg border border-slate-800 bg-slate-900/60 p-2">
              {!selectedPart ? (
                <div className="py-3 text-center text-xs text-slate-400">
                  Select a voxel in the list or in the preview.
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-xs font-semibold">{partLabel(selectedPart, selected ?? 0)}</div>
                      <div className="text-[10px] text-slate-400">Voxel {String((selected ?? 0) + 1).padStart(2, '0')}</div>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={duplicateSelected}
                        title="Duplicate selected voxel beside it (Ctrl+D)"
                        className="rounded border border-slate-600 bg-slate-800 px-2 py-1 text-xs font-medium text-slate-200 hover:border-sky-400"
                      >
                        Duplicate
                      </button>
                      <button
                        type="button"
                        onClick={() => { if (selected !== null) deletePartAt(selected); }}
                        disabled={!group.canDelete(selectedPart)}
                        title={group.canDelete(selectedPart) ? 'Delete selected voxel' : 'This part is required by the game'}
                        className="rounded border border-red-500/40 bg-red-500/10 px-2 py-1 text-xs font-medium text-red-300 hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-30"
                      >
                        Delete
                      </button>
                    </div>
                  </div>

                  <div className="rounded border border-slate-800 bg-slate-950/40 p-2">
                    <div className="mb-1 flex items-center justify-between">
                      <span className="text-[10px] uppercase tracking-wide text-slate-400">Move voxel</span>
                      <span className="text-[10px] text-slate-500">Step {moveStep()} m</span>
                    </div>
                    <div className="grid grid-cols-2 gap-1">
                      {([
                        ['X −', 0, -1, 'Move on X minus'],
                        ['X +', 0, 1, 'Move on X plus'],
                        ['Y −', 1, -1, 'Move down'],
                        ['Y +', 1, 1, 'Move up'],
                        ['Z −', 2, -1, 'Move on Z minus'],
                        ['Z +', 2, 1, 'Move on Z plus'],
                      ] as const).map(([label, axis, direction, title]) => (
                        <button
                          key={label}
                          type="button"
                          title={title}
                          onClick={() => nudgeSelected(axis, direction * moveStep())}
                          className="rounded border border-slate-700 bg-slate-800 px-2 py-1 text-[11px] font-medium text-slate-100 hover:border-sky-400 hover:bg-slate-700"
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <p className="mt-1 text-[10px] text-slate-500">Drag a voxel in the view to snap it to nearby faces (hold Shift to move it up or down). Arrow keys nudge, Delete removes.</p>
                  </div>

                  <VectorRow
                    label="Size (m)"
                    values={sizeValues}
                    step={0.05}
                    min={0.01}
                    onChange={(axis, value) => editSelected(part => {
                      const size = Array.isArray(part.size) ? [...part.size] : [0.4, 0.4, 0.4];
                      size[axis] = value;
                      return setField(part, 'size', size);
                    }, `size:${group.overrideKey}:${selected}:${axis}`)}
                  />

                  {group.extras === 'structure' && (
                    <div className="grid grid-cols-2 gap-2 rounded border border-slate-800 bg-slate-950/40 p-2">
                      <label className="block">
                        <span className="mb-0.5 block text-[10px] uppercase tracking-wide text-slate-400">Role</span>
                        <select
                          value={selectedPart.role === 'gun' ? 'gun' : 'base'}
                          onChange={event => editSelected(part => setField(part, 'role', event.target.value))}
                          className={inputCls}
                        >
                          <option value="base">Base (team paint)</option>
                          <option value="gun">Gun (dark metal)</option>
                        </select>
                      </label>
                      <label className="flex items-end gap-2 pb-1 text-xs text-slate-200">
                        <input
                          type="checkbox"
                          checked={Boolean(selectedPart.pivot)}
                          onChange={event => editSelected(part => setField(part, 'pivot', event.target.checked ? true : undefined))}
                          className="h-4 w-4 accent-sky-500"
                        />
                        Turns with aim
                      </label>
                    </div>
                  )}

                  {group.extras === 'gunMaterial' && (
                    <label className="block">
                      <span className="mb-0.5 block text-[10px] uppercase tracking-wide text-slate-400">Material</span>
                      <select
                        value={typeof selectedPart.mat === 'string' ? selectedPart.mat : 'gunMetal'}
                        onChange={event => editSelected(part => setField(part, 'mat', event.target.value))}
                        className={inputCls}
                      >
                        {(Object.keys(GUN_MATERIALS) as GunMaterialKey[]).map(key => (
                          <option key={key} value={key}>{key} ({toHex(GUN_MATERIALS[key].color)})</option>
                        ))}
                      </select>
                    </label>
                  )}

                  {group.extras === 'workshop' && (
                    <label className="block">
                      <span className="mb-0.5 block text-[10px] uppercase tracking-wide text-slate-400">Colour slot</span>
                      <select
                        value={typeof selectedPart.color === 'string' ? selectedPart.color : 'team'}
                        onChange={event => editSelected(part => setField(part, 'color', event.target.value))}
                        className={inputCls}
                      >
                        {(Object.keys(WORKSHOP_COLORS.blue) as (keyof WorkshopColors)[]).map(key => (
                          <option key={key} value={key}>{key}</option>
                        ))}
                      </select>
                    </label>
                  )}

                  <VectorRow
                    label="Position (m)"
                    values={atValues}
                    step={0.05}
                    onChange={(axis, value) => editSelected(part => {
                      const at = Array.isArray(part.at) ? [...part.at] : [0, 0, 0];
                      at[axis] = value;
                      return setField(part, 'at', at);
                    }, `pos:${group.overrideKey}:${selected}:${axis}`)}
                  />
                  <VectorRow
                    label="Rotation (degrees)"
                    values={rotValues}
                    step={5}
                    onChange={(axis, value) => editSelected(part => {
                      const degrees = Array.isArray(part.rot)
                        ? part.rot.map((item: number) => (Number(item) || 0) * 180 / Math.PI)
                        : [0, 0, 0];
                      degrees[axis] = value;
                      if (degrees.every((item: number) => Math.abs(item) < 0.001)) {
                        return setField(part, 'rot', undefined);
                      }
                      const radians = degrees.map((item: number) => Math.round(item * Math.PI / 180 * 10000) / 10000);
                      return setField(part, 'rot', radians);
                    }, `rot:${group.overrideKey}:${selected}:${axis}`)}
                  />

                  <div className="rounded border border-slate-800 bg-slate-950/40 p-2">
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <span className="text-[10px] uppercase tracking-wide text-slate-400">Color wheel</span>
                      {typeof selectedPart.tint === 'number' && (
                        <button
                          type="button"
                          onClick={() => editSelected(part => setField(part, 'tint', undefined))}
                          className="text-[10px] text-sky-300 hover:text-sky-200"
                        >
                          Use default color
                        </button>
                      )}
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="color"
                        aria-label="Part color wheel"
                        value={toHex(resolvePartColor(selectedPart, team, group))}
                        onChange={event => editSelected(part => setField(part, 'tint', fromHex(event.target.value)), `tint:${group.overrideKey}:${selected}`)}
                        className="h-10 w-14 cursor-pointer rounded border border-slate-600 bg-transparent p-0.5"
                      />
                      <div className="min-w-0 text-xs">
                        <div className="font-mono text-slate-100">{toHex(resolvePartColor(selectedPart, team, group))}</div>
                        <div className="text-[10px] text-slate-400">
                          {typeof selectedPart.tint === 'number'
                            ? 'Custom color'
                            : `Default: ${toHex(group.colorOf(selectedPart, team))}`}
                        </div>
                      </div>
                    </div>
                    <div className="mt-2 text-[10px] uppercase tracking-wide text-slate-500">Palette</div>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {palette.map(color => (
                        <button
                          key={color}
                          type="button"
                          title={toHex(color)}
                          onClick={() => editSelected(part => setField(part, 'tint', color))}
                          className="h-4 w-4 rounded border border-white/20 hover:scale-110"
                          style={{ backgroundColor: toHex(color) }}
                        />
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </section>
          </aside>
        </main>

        <footer className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
          <span>{status} Saved edits: {savedCount}</span>
          <button type="button" onClick={resetAll} className="text-red-300 underline-offset-2 hover:underline">
            Reset all edits
          </button>
        </footer>
      </div>
    </div>
  );
}

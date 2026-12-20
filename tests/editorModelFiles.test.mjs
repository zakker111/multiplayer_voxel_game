// Model editor file format regression tests.
//
// Download JSON, Import JSON and the shared public/model-overrides.json file
// must all read the same edits: the editor envelope and the flat keyed map are
// both accepted, and undo keeps a shared edit shared.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { readImportedModel } = require('../dist/tests/modelFile.cjs');
const overrides = require('../dist/tests/modelOverrides.cjs');

const part = (at) => ({ shape: 'box', size: [0.1, 0.1, 0.1], at, color: '#ff0000' });

test('an editor Download JSON envelope imports every group and override', () => {
  const file = {
    format: 'voxel-model-edit-v1',
    exportedAt: '2026-12-20T00:00:00.000Z',
    model: { id: 'rifle', category: 'guns', label: 'Rifle' },
    overrides: { 'fp:rifle': [part([0, 0, 0])] },
    groups: [
      { key: 'parts', label: 'Rifle', overrideKey: 'fp:rifle', parts: [part([0, 0, 0])] },
      { key: 'sights', label: 'Sights', overrideKey: 'fp:rifle:sights', parts: [part([0, 1, 0])] },
    ],
  };
  const imported = readImportedModel(file, 'custom:blank');
  assert.strictEqual(imported.modelId, 'rifle');
  assert.deepStrictEqual([...imported.entries.keys()].sort(), ['fp:rifle', 'fp:rifle:sights']);
  assert.deepStrictEqual(imported.preferredKeys, ['fp:rifle']);
  assert.strictEqual(imported.entries.get('fp:rifle').length, 1);
});

test('a flat override map (shared model-overrides.json) imports by override key', () => {
  const imported = readImportedModel({
    'structure:mgNest': [part([0, 0, 0])],
    'fp:rifle': [part([1, 0, 0]), part([1, 1, 0])],
  }, 'custom:blank');
  assert.deepStrictEqual([...imported.entries.keys()].sort(), ['fp:rifle', 'structure:mgNest']);
  assert.strictEqual(imported.entries.get('fp:rifle').length, 2);
  assert.deepStrictEqual(imported.preferredKeys.slice().sort(), ['fp:rifle', 'structure:mgNest']);
});

test('a malformed imported file is rejected', () => {
  assert.throws(
    () => readImportedModel({ groups: [{ overrideKey: 'fp:rifle', parts: 'not a list' }] }, 'custom:blank'),
    /not a list of parts/,
  );
  assert.throws(() => readImportedModel('hello', 'custom:blank'), /JSON object/);
});

test('override files accept the editor envelope and the flat map alike', () => {
  const envelope = overrides.normalizeOverrideMap({
    format: 'voxel-model-edit-v1',
    exportedAt: '2026-12-20T00:00:00.000Z',
    model: { id: 'rifle' },
    overrides: { 'fp:rifle': [part([0, 0, 0])] },
    groups: [{ overrideKey: 'fp:rifle', parts: [part([0, 0, 0])] }],
  });
  assert.deepStrictEqual(Object.keys(envelope), ['fp:rifle']);
  assert.strictEqual(envelope['fp:rifle'].length, 1, 'the envelope metadata is not stored as an override');
  const flat = overrides.normalizeOverrideMap({ 'structure:mgNest': [part([0, 0, 0])] });
  assert.deepStrictEqual(Object.keys(flat), ['structure:mgNest']);
  assert.deepStrictEqual(overrides.normalizeOverrideMap(null), {});
});

test('a shared edit loads from the envelope file and stays shared after undo', async () => {
  const sharedFile = {
    format: 'voxel-model-edit-v1',
    model: { id: 'mgNest' },
    overrides: { 'structure:mgNest': [part([0, 0, 0])] },
  };
  globalThis.fetch = async () => ({ ok: true, text: async () => JSON.stringify(sharedFile) });
  const count = await overrides.loadSharedModelOverrides('model-overrides.json');
  assert.strictEqual(count, 1);
  assert.strictEqual(overrides.getModelParts('structure:mgNest', []).length, 1,
    'the shared edit replaces the source model');

  const before = overrides.getAllModelParts();
  overrides.setModelParts('structure:mgNest', [part([0, 0, 0]), part([1, 0, 0])]);
  overrides.restoreModelOverrides(before);
  assert.deepStrictEqual(overrides.getAllModelParts(), before, 'undo restores the shared parts');

  const updated = { 'structure:mgNest': [part([0, 0, 0]), part([2, 0, 0])] };
  globalThis.fetch = async () => ({ ok: true, text: async () => JSON.stringify(updated) });
  await overrides.loadSharedModelOverrides('model-overrides.json');
  assert.strictEqual(overrides.getModelParts('structure:mgNest', []).length, 2,
    'the restored edit still follows the shared file');
});

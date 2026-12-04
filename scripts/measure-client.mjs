// Client render-cost probe: draw calls, materials and per-frame bake cost.
//
//   node scripts/measure-client.mjs            # report
//   node scripts/measure-client.mjs --check    # exit 1 when a budget is blown
//   node scripts/measure-client.mjs --json
//   node scripts/measure-client.mjs --bots 24 --props 14
//
// The client renders in a browser, so this does not open one: it builds the same
// scene out of the same modules in Node (see tests/support/clientPerf.entry.ts)
// and counts what the renderer would be asked to draw. That makes the numbers a
// code fact rather than a machine reading, which is what makes them checkable:
// draw calls and materials depend only on how many part kinds exist, not on how
// many bodies and props are in the scene, and the bake cost is the one machine-
// dependent number, bounded generously.
//
// What it covers: terrain region batches (`VoxelWorld`), bot bodies
// (`createBotRig`), and the instancing path the jeep and emplacement builders use
// (`createPartBatch` / `bakePartSources`). What it does not: GPU time, effects,
// name tags and the HUD, none of which exist outside a browser.
//
//   DRAW_CALLS_BUDGET   default 120  meshes drawn from the probe's camera
//   MATERIALS_BUDGET    default 80   distinct materials among them
//   BAKE_MS_BUDGET      default 4    ms of one frame's part bake (p99)
//
// Run `npm run pretest` first so dist/tests/clientPerf.cjs exists.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const args = process.argv.slice(2);
const VALUE_FLAGS = new Set(['--bots', '--props', '--frames']);
const values = new Map();
const plain = [];
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (VALUE_FLAGS.has(arg)) {
    const value = Number(args[++i]);
    if (!Number.isFinite(value) || value < 1) {
      console.error(`${arg} needs a positive number`);
      process.exit(2);
    }
    values.set(arg, Math.floor(value));
    continue;
  }
  if (arg !== '--check' && arg !== '--json') {
    console.error(`unknown option ${arg}\nusage: measure-client.mjs [--check] [--json] [--bots N] [--props N] [--frames N]`);
    process.exit(2);
  }
  plain.push(arg);
}
const CHECK = plain.includes('--check');
const JSON_OUT = plain.includes('--json');

const require = createRequire(import.meta.url);
const bundlePath = path.join(process.cwd(), 'dist', 'tests', 'clientPerf.cjs');
if (!existsSync(bundlePath)) {
  console.error('dist/tests/clientPerf.cjs is missing — run `npm run pretest` first');
  process.exit(2);
}

// Same as measure-tick: `--json` keeps stdout for the report alone.
const report = process.stdout.write.bind(process.stdout);
if (JSON_OUT) {
  process.stdout.write = (chunk, encoding, callback) => process.stderr.write(chunk, encoding, callback);
}

const { measureClientScene } = require(bundlePath);

const budgets = {
  drawCalls: Number(process.env.DRAW_CALLS_BUDGET) || 120,
  materials: Number(process.env.MATERIALS_BUDGET) || 80,
  bakeMs: Number(process.env.BAKE_MS_BUDGET) || 4,
};

// Two runs: the scene as configured, and a lighter roster with the same props.
// A draw-call or material count that grows with the roster means the batching
// lost its sharing; that is reported even when the absolute number is in budget.
const scene = measureClientScene({
  bots: values.get('--bots') ?? 13,
  props: values.get('--props') ?? 6,
  frames: values.get('--frames') ?? 120,
});
const light = measureClientScene({ bots: 3, props: scene.props, frames: 20 });

const shared = scene.drawCalls === light.drawCalls && scene.materials === light.materials;
const perKind = scene.createdMaterials === scene.distinctKinds && scene.createdGeometries === scene.distinctKinds;

const failures = [];
if (scene.drawCalls > budgets.drawCalls) failures.push(`${scene.drawCalls} draw calls > ${budgets.drawCalls}`);
if (scene.materials > budgets.materials) failures.push(`${scene.materials} materials > ${budgets.materials}`);
if (scene.bakeMs.p99 > budgets.bakeMs) failures.push(`bake p99 ${scene.bakeMs.p99} ms > ${budgets.bakeMs} ms`);
if (!shared) {
  failures.push(`draw calls/materials scale with the roster (${light.drawCalls} calls for 3 bots vs ${scene.drawCalls} for ${scene.bots}): batching is no longer shared`);
}
if (!perKind) {
  failures.push(`${scene.createdMaterials} materials and ${scene.createdGeometries} geometries created for ${scene.distinctKinds} kinds: parts are not sharing a batch`);
}

if (JSON_OUT) {
  report(JSON.stringify({
    scene,
    lightRoster: { bots: light.bots, props: light.props, drawCalls: light.drawCalls, materials: light.materials },
    perKind,
    budgets: CHECK ? budgets : null,
    passed: failures.length === 0,
    failures,
  }, null, 2) + '\n');
} else {
  console.log(`\n=== client draw cost (${scene.bots} bots, ${scene.props} props) ===`);
  console.log(`  draw calls   ${scene.drawCalls}   (${scene.instancedMeshes} instanced of ${scene.meshes} meshes, ${scene.instances} instances)`);
  console.log(`  materials    ${scene.materials}   ${scene.textures} textures`);
  console.log(`  part kinds   ${scene.distinctKinds}   ${scene.createdMaterials} materials and ${scene.createdGeometries} geometries created for them`);
  console.log(`  sharing      ${shared ? `ok: ${light.bots} bots and ${scene.bots} bots draw the same ${scene.drawCalls} calls` : `BROKEN: ${light.drawCalls} calls for ${light.bots} bots, ${scene.drawCalls} for ${scene.bots}`}`);

  console.log('\n=== per-frame part bake (syncBotPartBatches) ===');
  console.log(`  p50 ${scene.bakeMs.p50} ms   p95 ${scene.bakeMs.p95} ms   p99 ${scene.bakeMs.p99} ms   max ${scene.bakeMs.max} ms   mean ${scene.bakeMs.mean} ms`);
  console.log(`  ${scene.frames} frames`);
  console.log('\n  terrain and body counts are analysed from the scene graph, not from a GPU;');
  console.log('  framebuffer and HUD costs do not exist outside a browser and are not measured.');
}

if (CHECK) {
  console.log(`\nbudgets: ${budgets.drawCalls} draw calls, ${budgets.materials} materials, ${budgets.bakeMs} ms bake p99`);
  if (failures.length > 0) {
    for (const failure of failures) console.log(`  OVER BUDGET  ${failure}`);
    console.log('\nPERFORMANCE REGRESSION');
    process.exit(1);
  }
  console.log('  all within budget');
}

// Allocation probe for one muzzle flash.
//
//   npm run measure:alloc
//
// The game spawns a flash per shot. Each path is measured in its own process so
// the previous run's retained flashes cannot move the next heap reading. The
// probe retains every measured shot and forces a GC after the loop, so the
// delta is live objects the spawn path allocated rather than semi-space noise.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const bundlePath = path.join(process.cwd(), 'dist', 'tests', 'effectAlloc.cjs');
if (!existsSync(bundlePath)) {
  console.error('dist/tests/effectAlloc.cjs is missing — run `npm run pretest` first');
  process.exit(2);
}

const mode = process.argv.find(
  (arg) => arg === '--legacy' || arg === '--pooled' || arg === '--cold' || arg === '--control',
);
if (mode) {
  const {
    measureLegacyAllocation, measurePooledAllocation, measureColdAllocation, measureControlAllocation,
  } = require(bundlePath);
  const result = mode === '--legacy'
    ? measureLegacyAllocation()
    : mode === '--pooled'
      ? measurePooledAllocation()
      : mode === '--cold'
        ? measureColdAllocation()
        : measureControlAllocation();
  process.stdout.write(JSON.stringify(result));
  process.exit(0);
}

function measureInChild(modeName) {
  const out = execFileSync(
    process.execPath,
    ['--expose-gc', '--max-semi-space-size=256', fileURLToPath(import.meta.url), `--${modeName}`],
    { encoding: 'utf8' },
  );
  return JSON.parse(out);
}

const { combineAllocationReports } = require(bundlePath);
const report = combineAllocationReports(
  measureInChild('legacy'),
  measureInChild('pooled'),
  measureInChild('cold'),
  measureInChild('control'),
);

const kb = (bytes) => (bytes / 1024).toFixed(1);
const kbps = (bytes) => (bytes / 1024).toFixed(2);
const signedKbps = (bytes) => `${bytes < 0 ? '-' : ''}${kbps(Math.abs(bytes))}`;

console.log(`\n=== muzzle flash spawn allocation (${report.shots} shots after ${report.warmupShots} warm-up) ===`);
console.log(`  old path    ${kbps(report.legacy.bytesPerShot)} KiB/shot   (${kb(report.legacy.bytes)} KiB total)`);
console.log(`  pooled      ${kbps(report.pooled.bytesPerShot)} KiB/shot   (steady reuse; every slot warmed once first)`);
console.log(`  cold        ${kbps(report.cold.bytesPerShot)} KiB/shot   (${kb(report.cold.bytes)} KiB for ${report.shots} one-time slot warm-ups)`);
console.log(`  control     ${kbps(report.control.bytesPerShot)} KiB/shot   (same loop, no spawn)`);
console.log(`  net         ${signedKbps(report.pooledOverControlBytesPerShot)} KiB/shot   (pooled reuse minus control)`);
console.log(`  saved       ${kbps(report.savedBytesPerShot)} KiB/shot   (${report.reductionPercent.toFixed(1)}% less)`);
console.log('\n  each path measured in its own node process, retained, and GCed after the loop;');
console.log('  the control runs the identical retain/GC loop with no spawn, so its reading');
console.log('  is the noise floor; pooled-minus-control is the steady-state spawn allocation.');
console.log('  cold is the old probe: 10,000 distinct pool slots each get their first retained');
console.log('  spawn inside the loop, so its one-time per-slot cost is divided by every shot.');
console.log('  the pooled reading warms every slot once before measuring, so it is reuse.');
console.log('  the old path is a headless copy of the former createMuzzleFlash.');

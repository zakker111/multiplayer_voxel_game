// One-click local game server.
//
//   node scripts/start-local.mjs [port | --port N] [--open] [--rebuild] [--print-config]
//
// Wraps the steps in README "Run your own server": install dependencies the
// first time, build the client + server bundle when it is missing, then hand off
// to `run-server.mjs`, which is the headless server itself (no UI, logs and the
// host console in this terminal). It only prints the addresses and opens a
// browser tab when `--open` is passed.
//
// `start-server.bat` (Windows) and `start-server.sh` (Linux/macOS) are thin
// wrappers around this file, so both platforms run exactly the same logic.
//
// The decisions this file makes live in `launcher.mjs` so tests can cover them
// without installing, building or binding a port; this file only runs them.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { USAGE, bundleState, needsBuild, parseArgs } from './launcher.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
process.chdir(root);

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(`[server] ${error.message}`);
  console.error(USAGE);
  process.exit(1);
}

const isWindows = process.platform === 'win32';
const npm = isWindows ? 'npm.cmd' : 'npm';

/** Run a build step and stop with its exit code if it fails. */
function run(command, argv, label) {
  console.log(`\n[server] ${label}...`);
  // A shell is only needed on Windows, where npm is a .cmd shim.
  const result = spawnSync(command, argv, { stdio: 'inherit', shell: isWindows });
  if (result.status !== 0) {
    console.error(`\n[server] ${label} failed (exit ${result.status ?? '?'}).`);
    console.error('[server] Fix the error above and run this launcher again.');
    process.exit(result.status ?? 1);
  }
}

if (!existsSync('node_modules')) {
  run(npm, ['install'], 'installing dependencies (first run, this takes a minute)');
}

if (needsBuild({ ...bundleState(existsSync, root), rebuild: options.rebuild })) {
  run(npm, ['run', 'build'], 'building the game (client + server)');
}

// Everything after this point is the server, and the server is `run-server.mjs`:
// it resolves the settings, keeps the browser closed unless `--open` was passed
// and forwards --print-config. --rebuild is spent above (the build already ran).
const serverArgs = ['scripts/run-server.mjs', ...process.argv.slice(2).filter((arg) => arg !== '--rebuild')];

if (options.printConfig) {
  const result = spawnSync(process.execPath, serverArgs, { stdio: 'inherit' });
  process.exit(result.status ?? 1);
}

const child = spawn(process.execPath, serverArgs, { stdio: 'inherit' });

// Ctrl+C on Windows does not reach the child through stdio inherit, so stop it
// ourselves and exit cleanly; any other exit keeps the server's own status so a
// crash does not look like a normal shutdown to the .bat/.sh wrapper.
let stopping = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    stopping = true;
    child.kill(signal);
  });
}

child.on('exit', (code) => process.exit(stopping ? 0 : (code ?? 1)));
child.on('error', (error) => {
  console.error('[server] could not start:', error.message);
  process.exit(1);
});

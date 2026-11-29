// The headless server: this file just runs it.
//
//   node scripts/run-server.mjs [port | --port N] [--open] [--print-config]
//
// No install, no build and no game UI — it runs `dist/server.cjs` (built by
// `npm run build`) with the resolved settings (environment > server-settings.json
// > default) and inherits this terminal's stdio, so the startup banner, the live
// logs and the host console (`players`, `status`, `kick`, `ban`, `stop`, `help`)
// all appear right here. The browser stays closed unless `--open` is passed.
//
// `scripts/start-local.mjs` (what start-server.bat/.sh run) does the one-time
// install/build and then hands off to this file, so the server itself always
// starts from exactly one place.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RUN_USAGE, launchEnv, parseArgs } from './launcher.mjs';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
process.chdir(root);

let options;
try {
  options = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(`[server] ${error.message}`);
  console.error(RUN_USAGE);
  process.exit(1);
}

if (options.rebuild) {
  console.error('[server] --rebuild only applies to start-server[.bat|.sh], which builds first.');
  console.error(RUN_USAGE);
  process.exit(1);
}

const bundle = path.join(root, 'dist', 'server.cjs');
if (!existsSync(bundle)) {
  console.error('[server] dist/server.cjs is missing: the server has not been built yet.');
  console.error('[server] Run ./start-server.sh (Windows: start-server.bat) once, or `npm run build`.');
  process.exit(1);
}

const env = launchEnv(process.env, options);

// Resolve and print the settings this launch would use, without binding a port.
if (options.printConfig) {
  const result = spawnSync(process.execPath, [bundle, '--print-config'], { stdio: 'inherit', env });
  process.exit(result.status ?? 1);
}

const child = spawn(process.execPath, [bundle], { stdio: 'inherit', env });

// Ctrl+C in the console stops the server (and its tick loop); a crash keeps its
// own exit status so a .bat/.sh wrapper can tell the two apart.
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

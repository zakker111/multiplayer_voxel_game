#!/usr/bin/env node
/**
 * Default `npm run build`.
 *
 * Locally, and for LAN play, this stays the development build (unminified with
 * sourcemaps). Render sets RENDER=true in its build environment; a dashboard
 * service whose build command is `npm run build` (or `npm run build:dev`) must
 * publish the same minified release bundle as `render.yaml`'s
 * `npm run build:prod`, so on Render both paths select `build:prod`.
 */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

/** Pick the package.json script to run for a build request. */
export function selectBuildTarget(env = process.env) {
  return env.RENDER === 'true' ? 'build:prod' : 'build:local';
}

/** Run the selected build script and return its exit code. */
export function runBuild({
  env = process.env,
  spawn = spawnSync,
  platform = process.platform,
  log = console.log,
  error = console.error,
} = {}) {
  const target = selectBuildTarget(env);
  log(`[build] using ${target}${env.RENDER === 'true' ? ' (Render production build)' : ''}`);
  const npm = platform === 'win32' ? 'npm.cmd' : 'npm';
  const result = spawn(npm, ['run', target], { stdio: 'inherit', shell: platform === 'win32' });
  if (result.error) {
    error(`[build] failed to start npm run ${target}: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

const invoked = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '';
if (invoked === import.meta.url) process.exit(runBuild());

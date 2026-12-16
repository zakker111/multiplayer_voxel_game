#!/usr/bin/env node
/**
 * Deploy the latest `main` to the running server, with no hand-copying.
 *
 * A push cannot reach a home machine, so `voxel-deploy.timer` runs this every
 * minute. It fetches a dedicated checkout (~/voxel-fps-src), and when main has
 * moved past the last deployed commit it:
 *
 *   1. hard-resets the checkout to origin/main,
 *   2. builds the client + server with the project's own build script,
 *   3. gates on `tsc --noEmit`, the full test suite and a headless gameplay
 *      smoke (join, craft at the bench, shoot) run against a throwaway port, so
 *      a commit nobody can actually play never reaches the running game,
 *   4. backs up dist, rsyncs the new dist/scripts into ~/voxel-fps,
 *   5. restarts voxel-fps, waits for /api/health, and rolls the old dist back
 *      (plus a restart) if the new build does not come up.
 *
 * Nothing is printed when there is nothing to do, so a once-a-minute timer keeps
 * a quiet journal. A failing commit is retried after 15 minutes rather than
 * every minute.
 *
 * The private dev server runs the same script from its own checkout
 * (~/voxel-fps-src-dev) against its own runtime (~/voxel-fps-dev), listening on
 * 3355, so `main` cannot drift between the two servers.
 *
 * Usage: node scripts/deploy.mjs [--force]
 *   env DEPLOY_SRC, DEPLOY_RUNTIME, DEPLOY_SERVICE, DEPLOY_DASHBOARD,
 *       DEPLOY_PORT (health-check port, default 3333), DEPLOY_HEALTH_URL
 */

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = os.homedir();
const SRC = process.env.DEPLOY_SRC || path.join(HOME, 'voxel-fps-src');
const RUNTIME = process.env.DEPLOY_RUNTIME || path.join(HOME, 'voxel-fps');
const NODE = process.env.DEPLOY_NODE || path.join(RUNTIME, 'runtime', 'node');
const GIT = process.env.DEPLOY_GIT || 'git';
const SERVICE = process.env.DEPLOY_SERVICE || 'voxel-fps.service';
// An explicitly empty DEPLOY_DASHBOARD means "this runtime has no dashboard",
// which is how the private dev server is deployed beside the public one.
const DASHBOARD = 'DEPLOY_DASHBOARD' in process.env
  ? process.env.DEPLOY_DASHBOARD
  : 'voxel-dashboard.service';
const PORT = process.env.DEPLOY_PORT || '3333';
const HEALTH_URL = process.env.DEPLOY_HEALTH_URL || `http://127.0.0.1:${PORT}/api/health`;
// A second runtime (the private dev server) can reuse the dist another runtime
// already built and health-checked for the same commit, instead of paying for a
// second build and a second full test run on every push.
const REUSE_FROM = process.env.DEPLOY_REUSE_FROM || '';
const REUSE_WAIT_MS = Number(process.env.DEPLOY_REUSE_WAIT_SECONDS ?? 180) * 1000;
const STATE = path.join(RUNTIME, 'logs', 'deploy-state.json');
const BACKOFF_MS = 15 * 60 * 1000;
const HEALTH_TIMEOUT_MS = 40 * 1000;
const FORCE = process.argv.includes('--force');

const log = (msg) => console.log(`deploy: ${msg}`);
const stamp = () => new Date().toISOString();

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE, 'utf8'));
  } catch {
    return {};
  }
}

function writeState(patch) {
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  fs.writeFileSync(STATE, JSON.stringify({ ...readState(), ...patch }, null, 2) + '\n');
}

const env = () => ({
  ...process.env,
  PATH: [path.join(SRC, 'node_modules', '.bin'), path.dirname(NODE), '/opt/Freebuff/resources/git/bin', '/usr/bin', '/bin'].join(':'),
  GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes -o StrictHostKeyChecking=accept-new',
});

function git(...args) {
  return execFileSync(GIT, args, { cwd: SRC, encoding: 'utf8', env: env(), stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Delete the source maps this build leaves in dist: the runtime tree is served
 *  to players, and a .map file there hands out the game's source (and ~1.1 MB of
 *  transfer nobody asked for). */
function stripSourceMaps() {
  let removed = 0;
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.map')) {
        fs.unlinkSync(full);
        removed++;
      }
    }
  };
  walk(path.join(SRC, 'dist'));
  return removed;
}

/** Quiet runner: captured output, replayed only on failure. */
function run(label, command) {
  const r = spawnSync('bash', ['-c', command], { cwd: SRC, env: env(), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) {
    const tailOut = (r.stdout || '').split('\n').slice(-25).join('\n');
    const tailErr = (r.stderr || '').split('\n').slice(-25).join('\n');
    throw new Error(`${label} failed (exit ${r.status})\n${tailOut}\n${tailErr}`.trim());
  }
  return r.stdout || '';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readStateAt(runtime) {
  try {
    return JSON.parse(fs.readFileSync(path.join(runtime, 'logs', 'deploy-state.json'), 'utf8'));
  } catch {
    return {};
  }
}

/** A dist that can be served: the page, the server bundle and its entry chunk. */
function distLooksComplete(dir) {
  if (!fs.existsSync(path.join(dir, 'server.cjs')) || !fs.existsSync(path.join(dir, 'index.html'))) return false;
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  const entry = /assets\/index-[A-Za-z0-9_-]+\.js/.exec(html);
  return entry !== null && fs.existsSync(path.join(dir, entry[0]));
}

/**
 * Copy the dist another runtime deployed and health-checked for this commit into
 * the checkout, so build, typecheck and the test suite do not run twice.
 *
 * Waits (up to REUSE_WAIT_MS) for that runtime to reach the commit, because the
 * two timers fire at different seconds and this one can easily arrive first. It
 * gives up and builds locally if the other runtime failed this commit, never
 * reaches it, or moves on while the copy is in flight.
 */
async function reuseDistIfReady(commit) {
  if (!REUSE_FROM) return false;
  const label = path.basename(REUSE_FROM);
  const short = commit.slice(0, 7);
  const deadline = Date.now() + REUSE_WAIT_MS;
  let announced = false;
  for (;;) {
    const other = readStateAt(REUSE_FROM);
    if (other.failedCommit === commit) {
      log(`reuse: ${label} failed ${short}, building here`);
      return false;
    }
    if (other.commit === commit) break;
    if (Date.now() >= deadline) {
      log(`reuse: ${label} is not on ${short} yet, building here`);
      return false;
    }
    if (!announced) {
      log(`reuse: waiting for ${label} to finish ${short}`);
      announced = true;
    }
    await sleep(5000);
  }

  const source = path.join(REUSE_FROM, 'dist');
  if (!distLooksComplete(source)) {
    log(`reuse: ${label}/dist is incomplete, building here`);
    return false;
  }
  run('reuse dist', `rsync -a --delete ${JSON.stringify(`${source}/`)} dist/`);
  // The other timer can start the next commit while this copy runs; then the
  // half-copied tree belongs to no tested build, so build locally instead.
  if (readStateAt(REUSE_FROM).commit !== commit) {
    log(`reuse: ${label} moved to a newer commit mid-copy, building here`);
    return false;
  }
  if (!distLooksComplete(path.join(SRC, 'dist'))) {
    log('reuse: copied dist did not validate, building here');
    return false;
  }
  log(`reuse: took the tested dist from ${label} for ${short}`);
  return true;
}

function systemctl(...args) {
  const r = spawnSync('systemctl', ['--user', ...args], { encoding: 'utf8', env: process.env });
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}`.trim() };
}

function copyIntoRuntime() {
  const steps = [
    ['rsync', ['-a', '--delete', `${SRC}/dist/`, `${RUNTIME}/dist/`]],
    ['rsync', ['-a', `${SRC}/scripts/`, `${RUNTIME}/scripts/`, '--include=*/', '--include=*.mjs', '--exclude=*']],
    ['cp', ['-a', `${SRC}/package.json`, `${SRC}/DEPLOYMENT.md`, `${RUNTIME}/`]],
  ];
  for (const [cmd, args] of steps) {
    const r = spawnSync(cmd, args, { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed: ${r.stderr || r.status}`);
  }
}

async function healthy(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(HEALTH_URL, { signal: AbortSignal.timeout(3000) });
      if (res.ok) return true;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

async function main() {
  if (!fs.existsSync(path.join(SRC, '.git'))) {
    console.error(`deploy: no checkout at ${SRC} — clone the repo there first.`);
    process.exit(2);
  }

  const state = readState();
  try {
    git('fetch', '--quiet', 'origin', 'main');
  } catch (err) {
    console.error(`deploy: fetch failed — ${String(err.message).split('\n')[0]}`);
    process.exit(1);
  }
  const remote = git('rev-parse', 'origin/main');
  const short = remote.slice(0, 7);

  if (!FORCE && remote === state.commit) return;
  if (!FORCE && remote === state.failedCommit && Date.now() - Date.parse(state.failedAt || 0) < BACKOFF_MS) {
    return;
  }

  const subject = git('log', '-1', '--format=%s', remote);
  log(`${stamp()} deploying ${short} — ${subject}`);

  // Set once this run starts replacing the runtime tree: a failure before
  // that (fetch, build, tests, smoke) must not roll back or restart anything.
  let swapped = false;
  try {
    git('reset', '--hard', '--quiet', remote);
    // Keep the node_modules symlink: the ignore rule ends in '/', so it does
    // not protect a symlink from git clean.
    git('clean', '-fdq', '-e', 'node_modules');
    // Self-heal the dependency symlink in case an earlier clean removed it.
    if (!fs.existsSync(path.join(SRC, 'node_modules'))) {
      fs.symlinkSync(path.join(RUNTIME, 'node_modules'), path.join(SRC, 'node_modules'), 'dir');
    }
    if (!fs.existsSync(path.join(SRC, 'node_modules', 'vite'))) {
      throw new Error(`node_modules in ${SRC} has no build tools — expected a link to ${RUNTIME}/node_modules`);
    }

    const reused = await reuseDistIfReady(remote);
    if (reused) {
      // The reused tree was built from this commit and health-checked elsewhere;
      // its maps are already stripped, and stripping again is a no-op.
      stripSourceMaps();
    } else {
      spawnSync('rm', ['-rf', path.join(SRC, 'dist')], { stdio: 'ignore' });
      const pkg = JSON.parse(fs.readFileSync(path.join(SRC, 'package.json'), 'utf8'));
      log('building…');
      run('build', pkg.scripts.build);
      // The project's `build` is the development build (unminified, with source
      // maps); the public tree must not carry the maps.
      const maps = stripSourceMaps();
      if (maps > 0) log(`stripped ${maps} source maps from dist`);
      log('typecheck…');
      run('typecheck', 'tsc --noEmit');
      log('tests…');
      run('pretest bundles', pkg.scripts.pretest);
      const testOut = run('tests', 'node --test tests/*.test.mjs');
      const summary = testOut.split('\n').filter((l) => /^ℹ (tests|pass|fail) /.test(l)).join(' · ');
      log(`tests ok${summary ? ` (${summary})` : ''}`);
    }

    // Unit tests cannot see a match nobody can play. Play one: the script boots
    // its own server on a throwaway port (never the live one), joins, crafts at
    // the bench and fires, so a bench outside its own reach or a refused join
    // fails here instead of reaching players.
    log('gameplay smoke…');
    run('gameplay smoke', `${JSON.stringify(NODE)} scripts/game-smoke.mjs`);

    log('swapping dist…');
    spawnSync('rm', ['-rf', path.join(RUNTIME, 'dist.prev')], { stdio: 'ignore' });
    if (fs.existsSync(path.join(RUNTIME, 'dist'))) {
      spawnSync('cp', ['-a', path.join(RUNTIME, 'dist'), path.join(RUNTIME, 'dist.prev')], { stdio: 'ignore' });
    }
    swapped = true;
    copyIntoRuntime();

    log('restarting service…');
    systemctl('restart', SERVICE);
    if (!(await healthy(HEALTH_TIMEOUT_MS))) {
      throw new Error(`service did not answer /api/health within ${HEALTH_TIMEOUT_MS / 1000}s`);
    }
    if (DASHBOARD) systemctl('restart', DASHBOARD); // pick up any dashboard.mjs change

    writeState({
      commit: remote,
      subject,
      deployedAt: stamp(),
      failedCommit: null,
      failedAt: null,
      reusedFrom: reused ? REUSE_FROM : null,
    });
    log(`${stamp()} deployed ${short} — healthy${reused ? ` (reused dist from ${path.basename(REUSE_FROM)})` : ''}`);
  } catch (err) {
    console.error(`deploy: ${short} FAILED — ${String(err.message).split('\n')[0]}`);
    for (const line of String(err.message).split('\n').slice(1)) console.error(`  ${line}`);
    if (swapped && fs.existsSync(path.join(RUNTIME, 'dist.prev'))) {
      log('rolling back dist to the previous build…');
      spawnSync('rm', ['-rf', path.join(RUNTIME, 'dist')], { stdio: 'ignore' });
      spawnSync('cp', ['-a', path.join(RUNTIME, 'dist.prev'), path.join(RUNTIME, 'dist')], { stdio: 'ignore' });
      systemctl('restart', SERVICE);
      log((await healthy(HEALTH_TIMEOUT_MS)) ? 'rolled back, service healthy' : 'rolled back, service still unhealthy');
    }
    writeState({ failedCommit: remote, failedAt: stamp() });
    process.exit(1);
  }
}

await main();

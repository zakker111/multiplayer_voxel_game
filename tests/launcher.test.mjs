// The launcher is the file a host actually runs — start-server.bat/.sh both exec
// it — so its own path is covered here: the port its arguments ask for, the
// defaults a missing settings file leaves, and the build step that must not run
// when dist/ is already there.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { bundleState, launchEnv, needsBuild, parseArgs } from '../scripts/launcher.mjs';

const require = createRequire(import.meta.url);
const { DEFAULT_SETTINGS, loadServerSettings } = require('../dist/tests/serverSettings.cjs');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dirs = [];
const tempDir = (name) => {
  const dir = mkdtempSync(path.join(tmpdir(), `voxel-launcher-${name}-`));
  dirs.push(dir);
  return dir;
};
after(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

test('a missing settings file starts the launcher on the default port', () => {
  const cwd = tempDir('empty');
  const env = launchEnv({}, parseArgs([]));
  const { settings, source } = loadServerSettings({ cwd, env });
  assert.equal(source, null, 'no file was read');
  assert.equal(env.PORT, undefined, 'no port argument leaves PORT unset for the server to resolve');
  assert.equal(settings.port, DEFAULT_SETTINGS.port);
  assert.equal(settings.port, 3000);
});

test('--port overrides the settings file through the launcher environment', () => {
  const cwd = tempDir('file');
  writeFileSync(path.join(cwd, 'server-settings.json'), JSON.stringify({ port: 3100 }));

  // A plain double-click serves the file's port.
  const plain = loadServerSettings({ cwd, env: launchEnv({}, parseArgs([])) });
  assert.equal(plain.settings.port, 3100);

  // --port is the last word, over the file and over an inherited PORT.
  const env = launchEnv({ PORT: '4444' }, parseArgs(['--port', '4100']));
  assert.equal(env.PORT, '4100');
  assert.equal(loadServerSettings({ cwd, env }).settings.port, 4100);
});

test('the documented launcher spellings parse to the same options', () => {
  assert.equal(parseArgs(['4100']).portText, '4100', 'bare port, as start-server.bat/.sh document');
  assert.equal(parseArgs(['--port', '4100']).portText, '4100');
  assert.equal(parseArgs(['--port=4100']).portText, '4100');
  assert.equal(parseArgs([]).portText, null);
  assert.equal(parseArgs(['--no-open', '4100', '--rebuild']).openBrowser, false);
  assert.equal(parseArgs(['--rebuild']).rebuild, true);
  assert.equal(parseArgs(['--print-config']).printConfig, true);
  assert.equal(parseArgs([]).openBrowser, false, 'the server is headless by default');
  assert.equal(parseArgs(['--open']).openBrowser, true);
});

test('the launcher keeps the browser closed unless --open is asked for', () => {
  assert.equal(launchEnv({}, parseArgs([])).OPEN_BROWSER, '0');
  assert.equal(launchEnv({}, parseArgs(['--open'])).OPEN_BROWSER, '1');
  assert.equal(launchEnv({ NO_OPEN: '1' }, parseArgs(['--open'])).OPEN_BROWSER, '0', 'NO_OPEN still vetoes');
  assert.equal(launchEnv({}, parseArgs([])).NODE_ENV, 'production');
});

test('run-server is the server entry and only the launcher rebuilds', () => {
  const run = spawnSync(process.execPath, ['scripts/run-server.mjs', '--rebuild'], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /--rebuild only applies to start-server/);
  assert.match(run.stderr, /usage: node scripts\/run-server\.mjs/);
});

test('a bad launcher argument is refused', () => {
  assert.throws(() => parseArgs(['--port']), /needs a port number/);
  assert.throws(() => parseArgs(['--port', 'http']), /not a valid port/);
  assert.throws(() => parseArgs(['--port', '70000']), /not a valid port/);
  assert.throws(() => parseArgs(['--bogus']), /unknown option/);
});

test('start-local.mjs itself refuses a bad --port before doing anything', () => {
  const run = spawnSync(process.execPath, ['scripts/start-local.mjs', '--port', 'http'], { cwd: root, encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /not a valid port/);
  assert.match(run.stderr, /usage: start-server/);
});

test('the build is skipped when dist/ already exists', () => {
  assert.equal(needsBuild({ serverBundle: true, clientBundle: true }), false);
  assert.equal(needsBuild({ serverBundle: true, clientBundle: false }), true, 'client missing');
  assert.equal(needsBuild({ serverBundle: false, clientBundle: true }), true, 'server bundle missing');
  assert.equal(needsBuild({ serverBundle: true, clientBundle: true, rebuild: true }), true, '--rebuild forces it');
});

const built = bundleState(existsSync, root);

test(
  'the double-click path serves as-is once dist/ exists',
  { skip: built.serverBundle && built.clientBundle ? false : 'needs dist/ from a build first' },
  () => {
    // No settings file, so the only port in play is the argument. --print-config
    // resolves the settings the server would boot with and exits without
    // binding a port, so this is the launcher path end to end.
    const empty = tempDir('no-settings');
    const run = spawnSync(process.execPath, ['scripts/start-local.mjs', '--port', '3333', '--no-open', '--print-config'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, SERVER_SETTINGS: path.join(empty, 'none.json') },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /"port": 3333/, 'the port argument reaches the resolved server settings');
    assert.doesNotMatch(run.stdout, /building the game/, 'both outputs exist, so no rebuild');
    assert.doesNotMatch(run.stdout, /installing dependencies/);
  },
);

test(
  'run-server.mjs runs the server itself, with the launcher fresh resolver',
  { skip: built.serverBundle ? false : 'needs dist/server.cjs from a build first' },
  () => {
    const empty = tempDir('run-server');
    const run = spawnSync(process.execPath, ['scripts/run-server.mjs', '--port', '3334', '--print-config'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, SERVER_SETTINGS: path.join(empty, 'none.json') },
    });
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /"port": 3334/, 'the port reaches the resolved settings without a launcher');
  },
);

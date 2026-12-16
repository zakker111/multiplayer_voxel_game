import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { selectBuildTarget, runBuild } from '../scripts/build.mjs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const renderYaml = readFileSync(new URL('../render.yaml', import.meta.url), 'utf8');

test('Render selects the production build that render.yaml names', () => {
  assert.match(renderYaml, /buildCommand:\s*npm ci --include=dev && npm run build:prod/,
    'the Blueprint names the production build');
  assert.equal(selectBuildTarget({ RENDER: 'true' }), 'build:prod',
    'on Render, npm run build selects the production build');
  assert.equal(selectBuildTarget({}), 'build:local',
    'a local npm run build stays the unminified development build');
  assert.equal(selectBuildTarget({ RENDER: 'false' }), 'build:local',
    'RENDER=false is not a Render build');
});

test('build scripts keep local dev and production builds separate', () => {
  assert.equal(pkg.scripts.build, 'node scripts/build.mjs');
  assert.equal(pkg.scripts['build:dev'], 'node scripts/build.mjs');
  assert.match(pkg.scripts['build:local'], /vite build --mode development --minify false --sourcemap/,
    'the local build stays unminified with sourcemaps');
  assert.match(pkg.scripts['build:prod'], /^vite build && /,
    'the production build uses Vite production mode');
  assert.doesNotMatch(pkg.scripts['build:prod'], /--minify false/,
    'the production build stays minified');
  for (const target of [selectBuildTarget({}), selectBuildTarget({ RENDER: 'true' })]) {
    assert.ok(pkg.scripts[target], `selected target ${target} exists`);
    assert.doesNotMatch(pkg.scripts[target], /scripts\/build\.mjs/, 'the wrapper never calls itself');
  }
});

test('the wrapper runs the selected npm script and propagates its exit code', () => {
  const calls = [];
  const spawn = (cmd, args, opts) => {
    calls.push({ cmd, args, opts });
    return { status: 0 };
  };
  const quiet = { log: () => {}, error: () => {} };

  assert.equal(runBuild({ env: { RENDER: 'true' }, spawn, platform: 'linux', ...quiet }), 0);
  assert.equal(calls[0].cmd, 'npm');
  assert.deepEqual(calls[0].args, ['run', 'build:prod']);
  assert.equal(calls[0].opts.shell, false);

  assert.equal(runBuild({ env: {}, spawn, platform: 'win32', ...quiet }), 0);
  assert.equal(calls[1].cmd, 'npm.cmd');
  assert.deepEqual(calls[1].args, ['run', 'build:local']);
  assert.equal(calls[1].opts.shell, true, 'Windows needs a shell to start npm.cmd');

  assert.equal(runBuild({ env: {}, spawn: () => ({ status: 3 }), ...quiet }), 3,
    'a failed build keeps its exit code');
  assert.equal(runBuild({ env: {}, spawn: () => ({ error: new Error('missing npm') }), ...quiet }), 1,
    'a spawn error fails the build');
});

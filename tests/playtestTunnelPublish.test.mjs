// End-to-end check of the playtest_1 supervisor: a fake cloudflared prints a
// quick-tunnel URL or runs the named tunnel, the supervisor checks it, writes
// public/servers.json, commits that file and pushes it to a temporary git
// remote. Everything runs in a copied temp repo, so the real checkout is not
// changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FAKE_HOST = 'supervisor-e2e-test.trycloudflare.com';
const FAKE_URL = `https://${FAKE_HOST}`;
const EXPECTED_WS = `wss://${FAKE_HOST}`;
const QUICK_TUNNEL_PATTERN = '^https://[a-z0-9-]+\\.trycloudflare\\.com(/.*)?$';
const NAMED_TUNNEL_PATTERN = '^https://play\\.voxel\\.example\\.test(/.*)?$';
const OLD_SERVERS = [
  { name: 'playtest_1', url: 'wss://old.trycloudflare.com' },
  { name: 'playtest_0', url: 'wss://other.example' },
];

// The supervisor starts the game with `node dist/server.cjs`. This fake
// server answers the status and health checks the supervisor uses.
const FAKE_SERVER = `
const http = require('node:http');
const server = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.url === '/api/status') {
    res.end(JSON.stringify({
      version: 'e2e-test',
      roster: { bots: 1, blue: 1, red: 0, total: 1 },
      activeBots: 1,
    }));
    return;
  }
  if (req.url === '/api/health') {
    res.end(JSON.stringify({ status: 'ok' }));
    return;
  }
  res.statusCode = 404;
  res.end(JSON.stringify({ error: 'not found' }));
});
server.listen(Number(process.env.PORT), process.env.HOST || '127.0.0.1');
const stop = () => server.close(() => process.exit(0));
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
`;

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr || result.stdout || result.error?.message}`);
  }
  return result.stdout;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function copySupervisorScripts(root) {
  mkdirSync(path.join(root, 'scripts'), { recursive: true });
  for (const name of ['supervise-playtest.mjs', 'wait-for-active-bots.mjs', 'process-check.mjs', 'tunnel-config.mjs']) {
    copyFileSync(path.join(REPO, 'scripts', name), path.join(root, 'scripts', name));
  }
}

function waitForExit(child, ms) {
  if (child.exitCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    let timer;
    const finish = (exited) => {
      clearTimeout(timer);
      child.off('exit', onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    timer = setTimeout(() => finish(false), ms);
    child.once('exit', onExit);
  });
}

function killTree(child) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']);
  else child.kill('SIGTERM');
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  const gone = waitForExit(child, 5000);
  killTree(child);
  if (!(await gone) && child.exitCode === null) {
    const hardGone = waitForExit(child, 2000);
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']);
    else child.kill('SIGKILL');
    await hardGone;
  }
}

function removeTemp(temp) {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}

// Node's fetch would try the public hostname. The preload rewrites health
// probes that match PLAYTEST_E2E_TUNNEL_PATTERN to the local fake server.
function writePreload(temp) {
  const preload = path.join(temp, 'fetch-rewrite.mjs');
  writeFileSync(preload, `
const target = process.env.PLAYTEST_E2E_TUNNEL_TARGET;
const source = process.env.PLAYTEST_E2E_TUNNEL_PATTERN;
if (target && source) {
  const pattern = new RegExp(source, 'i');
  const realFetch = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    const match = String(raw ?? '').match(pattern);
    if (match) return realFetch(target + (match[1] ?? ''), init);
    return realFetch(input, init);
  };
}
`);
  return preload;
}

// Fake cloudflared at `<root>/tunnel`; tests set CLOUDFLARED to node.
function writeFakeTunnel(root, body) {
  writeFileSync(path.join(root, 'tunnel'), `${body}\nsetInterval(() => {}, 60000);\n`);
}

// A copied repo with the supervisor scripts, a free port and the fake server.
async function openTempRepo(prefix, { domain = '', servers = null } = {}) {
  const temp = mkdtempSync(path.join(os.tmpdir(), prefix));
  const root = path.join(temp, 'repo');
  try {
    mkdirSync(path.join(root, 'dist'), { recursive: true });
    copySupervisorScripts(root);
    mkdirSync(path.join(root, 'logs'), { recursive: true });
    if (domain) {
      writeFileSync(path.join(root, 'tunnel.config.json'), `${JSON.stringify({ domain }, null, 2)}\n`);
    }
    if (servers) {
      mkdirSync(path.join(root, 'public'), { recursive: true });
      writeFileSync(path.join(root, 'public', 'servers.json'), `${JSON.stringify(servers, null, 2)}\n`);
    }
    const port = await freePort();
    writeFileSync(path.join(root, 'dist', 'server.cjs'), FAKE_SERVER);
    writeFileSync(path.join(root, 'server-settings.playtest.json'), `${JSON.stringify({ port }, null, 2)}\n`);
    return { temp, root, port, children: [] };
  } catch (error) {
    removeTemp(temp);
    throw error;
  }
}

// A bare temporary remote and the initial commit the supervisor can push to.
function initTempRemote(temp, root) {
  const remote = path.join(temp, 'remote.git');
  mkdirSync(remote, { recursive: true });
  git(temp, ['init', '--bare', 'remote.git']);
  git(root, ['init', '-b', 'main']);
  git(root, ['config', 'user.name', 'Supervisor E2E']);
  git(root, ['config', 'user.email', 'supervisor-e2e@example.invalid']);
  writeFileSync(path.join(root, '.gitignore'), 'logs/\n');
  git(root, ['add', '.']);
  git(root, ['commit', '-m', 'Initial test repository']);
  git(root, ['remote', 'add', 'origin', remote]);
  git(root, ['push', '-u', 'origin', 'main']);
  return remote;
}

// Run the supervisor with node as the fake cloudflared and capture its log.
// When tunnelPattern is set, fetch probes for that host go to the fake server.
function spawnSupervisor(repo, { env = {}, tunnelPattern = '' } = {}) {
  const preload = tunnelPattern ? writePreload(repo.temp) : '';
  const args = preload
    ? ['--import', pathToFileURL(preload).href, 'scripts/supervise-playtest.mjs']
    : ['scripts/supervise-playtest.mjs'];
  const child = spawn(process.execPath, args, {
    cwd: repo.root,
    env: {
      ...process.env,
      PLAYTEST1_PORT: String(repo.port),
      PLAYTEST1_SETTINGS: 'server-settings.playtest.json',
      PLAYTEST1_INTERVAL_MS: '250',
      PLAYTEST1_READY_POLL_MS: '100',
      PLAYTEST1_GIT_SSH_KEY: '',
      TUNNEL_CONFIG: '',
      PLAYTEST1_TUNNEL_CONFIG: '',
      CLOUDFLARED: process.execPath,
      ...(tunnelPattern
        ? {
            PLAYTEST_E2E_TUNNEL_TARGET: `http://127.0.0.1:${repo.port}`,
            PLAYTEST_E2E_TUNNEL_PATTERN: tunnelPattern,
          }
        : {}),
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const run = { child, output: '' };
  child.stdout.on('data', (chunk) => { run.output += chunk; });
  child.stderr.on('data', (chunk) => { run.output += chunk; });
  repo.children.push(child);
  return run;
}

// Wait for the pushed servers.json to name `expectedUrl` for playtest_1.
async function waitForPushedServer(remote, run, expectedUrl, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let pushed = null;
  while (Date.now() < deadline && !pushed) {
    const show = spawnSync('git', ['-C', remote, 'show', 'main:public/servers.json'], { encoding: 'utf8' });
    if (show.status === 0) {
      try {
        const list = JSON.parse(show.stdout);
        if (list.find((row) => row?.name === 'playtest_1')?.url === expectedUrl) pushed = list;
      } catch {
        /* remote not updated yet */
      }
    }
    if (run.child.exitCode !== null) break;
    await sleep(100);
  }
  return pushed;
}

// Create a temp repo, run the test body, then stop children and remove it.
async function withTempRepo(prefix, options, fn) {
  if (typeof options === 'function') {
    fn = options;
    options = {};
  }
  const repo = await openTempRepo(prefix, options);
  try {
    await fn(repo);
  } finally {
    for (const child of repo.children) await stopChild(child);
    removeTemp(repo.temp);
  }
}

test('the supervisor publishes a fake tunnel URL to a temporary git remote', async () => {
  const realListPath = path.join(REPO, 'public', 'servers.json');
  const realListBefore = readFileSync(realListPath, 'utf8');
  const realHeadBefore = git(REPO, ['rev-parse', 'HEAD']);

  await withTempRepo('voxel-supervisor-e2e-', { servers: OLD_SERVERS }, async (repo) => {
    // The supervisor runs cloudflared with `cwd` set to the repo root. Pointing
    // CLOUDFLARED at node and putting this script at `tunnel` gives a fake
    // cloudflared that works on every platform: `node tunnel --url ...`.
    writeFakeTunnel(repo.root, `process.stdout.write('INF |  ${FAKE_URL}  |\\n');`);
    const remote = initTempRemote(repo.temp, repo.root);
    const run = spawnSupervisor(repo, { tunnelPattern: QUICK_TUNNEL_PATTERN });

    const pushed = await waitForPushedServer(remote, run, EXPECTED_WS);
    assert.ok(pushed, `the new playtest_1 URL was pushed to the temp remote\n--- supervisor output ---\n${run.output}`);
    assert.deepEqual(pushed, [
      { name: 'playtest_1', url: EXPECTED_WS },
      { name: 'playtest_0', url: 'wss://other.example' },
    ]);
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(repo.root, 'public', 'servers.json'), 'utf8')),
      pushed,
      'the temp repo file matches the pushed file',
    );
    assert.equal(
      git(remote, ['log', '-1', '--format=%s', 'main']).trim(),
      'Point playtest_1 at the current tunnel URL',
    );

    assert.equal(readFileSync(realListPath, 'utf8'), realListBefore, 'the real servers.json is unchanged');
    assert.equal(git(REPO, ['rev-parse', 'HEAD']), realHeadBefore, 'the real repo has no new commit');
  });
});

test('the supervisor restarts cloudflared when it never prints a tunnel URL', async () => {
  await withTempRepo('voxel-supervisor-nourl-', async (repo) => {
    // This fake cloudflared records each start but never prints a URL.
    const startsFile = path.join(repo.root, 'logs', 'tunnel-starts.log');
    writeFakeTunnel(repo.root, `const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(startsFile)}, process.pid + '\\n');`);
    const run = spawnSupervisor(repo, {
      env: {
        PLAYTEST1_INTERVAL_MS: '200',
        PLAYTEST1_TUNNEL_READY_TIMEOUT_MS: '1000',
        PLAYTEST1_PUBLISH: '0',
      },
    });

    const deadline = Date.now() + 15000;
    let starts = [];
    while (Date.now() < deadline) {
      try {
        starts = readFileSync(startsFile, 'utf8').split(/\r?\n/).filter(Boolean);
      } catch {
        starts = [];
      }
      if (starts.length >= 2 && run.output.includes('did not become ready within 1 s; restarting')) break;
      if (run.child.exitCode !== null) break;
      await sleep(100);
    }

    assert.ok(
      starts.length >= 2,
      `cloudflared should restart after the short test timeout\n--- supervisor output ---\n${run.output}`,
    );
    assert.notEqual(starts[0], starts[1], 'the restart is a new cloudflared process');
    assert.match(
      run.output,
      /cloudflared did not become ready within 1 s; restarting/,
      'the supervisor used the short test timeout',
    );
    assert.equal(run.child.exitCode, null, 'the supervisor stays running');
  });
});

test('the supervisor uses the fixed named tunnel when tunnel.config.json has a domain', async () => {
  const fixedWs = 'wss://play.voxel.example.test';
  await withTempRepo('voxel-supervisor-named-', { domain: 'example.test', servers: OLD_SERVERS }, async (repo) => {
    const argsFile = path.join(repo.root, 'logs', 'tunnel-args.log');
    writeFakeTunnel(repo.root, `const fs = require('node:fs');
fs.appendFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)) + '\\n');
process.stdout.write('INF Registered tunnel connection\\n');`);
    const remote = initTempRemote(repo.temp, repo.root);
    const run = spawnSupervisor(repo, { tunnelPattern: NAMED_TUNNEL_PATTERN });

    const pushed = await waitForPushedServer(remote, run, fixedWs);
    assert.ok(pushed, `the fixed playtest_1 URL was pushed to the temp remote\n--- supervisor output ---\n${run.output}`);
    assert.deepEqual(pushed, [
      { name: 'playtest_1', url: fixedWs },
      { name: 'playtest_0', url: 'wss://other.example' },
    ]);
    const starts = readFileSync(argsFile, 'utf8').trim().split(/\r?\n/);
    const args = JSON.parse(starts[0]);
    assert.equal(args.includes('--url'), false, 'the named tunnel is not started as a quick tunnel');
    assert.ok(args.includes('run') && args.includes('voxel'), `cloudflared should run the named tunnel: ${args.join(' ')}`);
    assert.match(run.output, /named tunnel voxel/, 'the log names the fixed tunnel');
  });
});

// Headless game smoke test over the real WebSocket transport.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const freePort = () => new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

async function startServer(env = {}) {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(root, 'dist/tests/server.cjs')], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      NODE_ENV: 'production',
      SERVER_BOT_COUNT: '0',
      MOVE_VALIDATION: 'off',
      OPEN_BROWSER: '0',
      LOG_FILE: '',
      RESPAWN_SECONDS: '2',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error('server exited early');
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return { child, port };
    } catch { /* not up yet */ }
    await sleep(150);
  }
  child.kill('SIGKILL');
  throw new Error('server did not answer');
}

function makeClient(url) {
  const client = { ws: null, frames: [] };
  client.open = async () => {
    client.ws = new WebSocket(url);
    client.ws.on('message', (data) => {
      try { client.frames.push(JSON.parse(String(data))); } catch { /* ignore */ }
    });
    await once(client.ws, 'open');
  };
  client.waitFor = (pred, ms = 8000) => new Promise((resolve) => {
    const hit = client.frames.find(pred);
    if (hit) return resolve(hit);
    const timer = setTimeout(() => resolve(null), ms);
    const check = setInterval(() => {
      const h = client.frames.find(pred);
      if (h) { clearInterval(check); clearTimeout(timer); resolve(h); }
    }, 25);
  });
  return client;
}

test('a server started with bots reports activeBots equal to the roster bot count', async (t) => {
  const perTeam = 2;
  const server = await startServer({ SERVER_BOT_COUNT: String(perTeam) });
  t.after(() => server.child.kill('SIGKILL'));

  const deadline = Date.now() + 15_000;
  let status = null;
  while (Date.now() < deadline) {
    const res = await fetch(`http://127.0.0.1:${server.port}/api/status`);
    assert.equal(res.status, 200, '/api/status answers while using bots');
    status = await res.json();
    if (status.roster?.bots === perTeam * 2 && status.activeBots === status.roster.bots) break;
    await sleep(100);
  }

  assert.equal(status.roster.bots, perTeam * 2, 'both teams spawned their bots');
  assert.equal(status.activeBots, status.roster.bots, 'all roster bots are reported as active');
});

test('two players join and show in /api/status', async (t) => {
  const server = await startServer();
  t.after(() => server.child.kill('SIGKILL'));

  const blue = makeClient(`ws://127.0.0.1:${server.port}`);
  const red = makeClient(`ws://127.0.0.1:${server.port}`);
  t.after(() => { blue.ws.close(); red.ws.close(); });

  await blue.open();
  await red.open();

  blue.ws.send(JSON.stringify({ type: 'join', team: 'blue', name: 'Blue Smoke' }));
  red.ws.send(JSON.stringify({ type: 'join', team: 'red', name: 'Red Smoke' }));

  assert.ok(await blue.waitFor((f) => f.type === 'joined'), 'blue joined');
  assert.ok(await red.waitFor((f) => f.type === 'joined'), 'red joined');
  assert.ok(await blue.waitFor((f) => f.type === 'roundUpdate'), 'round is running');

  const res = await fetch(`http://127.0.0.1:${server.port}/api/status`);
  assert.equal(res.status, 200);
  const status = await res.json();
  assert.equal(status.connectedPlayers, 2, 'both players show in /api/status');
});

test('forced death broadcasts playerDied, counts stats, and respawns', async (t) => {
  const server = await startServer();
  t.after(() => server.child.kill('SIGKILL'));

  const victim = makeClient(`ws://127.0.0.1:${server.port}`);
  const killer = makeClient(`ws://127.0.0.1:${server.port}`);
  t.after(() => { victim.ws.close(); killer.ws.close(); });

  await victim.open();
  await killer.open();

  victim.ws.send(JSON.stringify({ type: 'join', team: 'blue', name: 'Victim' }));
  killer.ws.send(JSON.stringify({ type: 'join', team: 'red', name: 'Killer' }));

  const victimJoined = await victim.waitFor((f) => f.type === 'joined');
  const killerJoined = await killer.waitFor((f) => f.type === 'joined');
  assert.ok(victimJoined && killerJoined, 'both joined');

  const res = await fetch(`http://127.0.0.1:${server.port}/api/admin/kill`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ target: 'Victim', attacker: 'Killer' }),
  });
  assert.equal(res.status, 200, 'admin kill accepted');

  const died = await victim.waitFor((f) => f.type === 'playerDied');
  assert.ok(died, 'victim received playerDied');
  assert.ok(await killer.waitFor((f) => f.type === 'playerDied'), 'killer received playerDied');

  const stats = await victim.waitFor((f) => f.type === 'statsUpdate');
  assert.ok(stats, 'statsUpdate broadcast after death');
  assert.equal(stats.stats[died.playerId].deaths, 1, 'death counted');
  assert.equal(stats.stats[killerJoined.state.id].kills, 1, 'kill counted for attacker');

  const respawned = await victim.waitFor((f) => f.type === 'playerRespawned');
  assert.ok(respawned, 'victim respawned');
  assert.equal(respawned.playerId, died.playerId, 'respawn matches victim');
});

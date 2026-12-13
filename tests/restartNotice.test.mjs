// A restart must never surprise the players. The restart script posts a notice
// to /api/admin/announce and only then stops the process, so this test starts
// the real server bundle, joins a client, sends that notice the way the script
// does, and checks the client actually receives it.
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

async function startServer() {
  const port = await freePort();
  let output = '';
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
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const collect = (chunk) => { output = (output + String(chunk)).slice(-8000); };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early\n${output}`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return { child, port, output: () => output };
    } catch { /* not up yet */ }
    await sleep(150);
  }
  child.kill('SIGKILL');
  throw new Error(`server did not answer\n${output}`);
}

test('a restart notice reaches the players before the server stops', async (t) => {
  const server = await startServer();
  t.after(() => server.child.kill('SIGKILL'));

  const ws = new WebSocket(`ws://127.0.0.1:${server.port}`);
  t.after(() => ws.close());
  const frames = [];
  ws.on('message', (data) => {
    try { frames.push(JSON.parse(String(data))); } catch { /* not ours */ }
  });
  await once(ws, 'open');
  const waitFor = async (type, ms = 4000) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const hit = frames.find((frame) => frame.type === type);
      if (hit) return hit;
      await sleep(25);
    }
    return null;
  };

  assert.ok(await waitFor('init'), 'the client got its init frame');
  ws.send(JSON.stringify({ type: 'join', team: 'blue', name: 'Notice Test' }));
  assert.ok(await waitFor('joined'), 'the client joined');

  const notice = '⏳ Server restarting in 20 seconds — no action needed';
  const res = await fetch(`http://127.0.0.1:${server.port}/api/admin/announce`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: notice }),
  });
  assert.equal(res.status, 200, 'the announce endpoint accepted the notice');
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.players, 1, 'it counts the player who is in the round');

  const heard = await waitFor('announcement');
  assert.ok(heard, 'the player received the announcement frame');
  assert.equal(heard.message, notice);

  // An empty notice is a mistake, not a quiet broadcast.
  const empty = await fetch(`http://127.0.0.1:${server.port}/api/admin/announce`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: '   ' }),
  });
  assert.equal(empty.status, 400);
});

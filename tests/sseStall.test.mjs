// A stalled SSE reader must not keep a session forever. This test opens a raw
// HTTP stream, reads only the `init` frame, then pauses the socket so the
// kernel buffers fill. Another client floods footsteps (which are broadcast to
// every other connection) until the server's 512 KiB outbound buffer guard
// destroys the stalled stream and removes its player.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer as createNetServer, connect as netConnect } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function freePort() {
  const probe = createNetServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function startServer() {
  const port = await freePort();
  const dir = mkdtempSync(path.join(tmpdir(), 'voxel-sse-stall-'));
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
      WORKSHOP_INCOME_PER_SECOND: '0',
      OPEN_BROWSER: '0',
      LOG_FILE: '',
      BAN_FILE: path.join(dir, 'bans.json'),
      // Let one test client send the burst that fills the stalled stream.
      WS_MSG_RATE: '1000000',
      WS_MSG_BURST: '1000000',
      CONNECT_RATE_MAX: '100',
      CONNECT_RATE_WINDOW_MS: '10000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const collect = (chunk) => { output = (output + String(chunk)).slice(-12000); };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  const cleanupDir = () => rmSync(dir, { recursive: true, force: true });

  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      cleanupDir();
      throw new Error(`server exited early (${child.exitCode})\n${output}`);
    }
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return { child, port, dir, output: () => output };
    } catch { /* not up yet */ }
    await sleep(100);
  }
  child.kill('SIGKILL');
  cleanupDir();
  throw new Error(`server did not answer /api/health\n${output}`);
}

/** Open an SSE stream, read only its init frame, then pause the socket. */
function openStalledSse(port) {
  return new Promise((resolve, reject) => {
    const socket = netConnect(port, '127.0.0.1');
    socket.setEncoding('utf8');
    let buffer = '';
    let settled = false;
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`SSE stream sent no init frame: ${buffer.slice(-500)}`));
    }, 5000);

    socket.once('error', (error) => {
      if (settled) return;
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    });
    socket.once('connect', () => {
      socket.write(
        `GET /api/game/events HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${port}\r\n` +
        'Accept: text/event-stream\r\n' +
        'Connection: keep-alive\r\n\r\n',
      );
    });
    socket.on('data', (chunk) => {
      if (settled) return;
      buffer += chunk;
      for (const line of buffer.split('\n')) {
        if (!line.startsWith('data:')) continue;
        let message;
        try { message = JSON.parse(line.slice(5).trim()); } catch { continue; }
        if (message?.type !== 'init') continue;
        settled = true;
        clearTimeout(timer);
        socket.removeAllListeners('error');
        socket.on('error', () => { /* the server tears the stream down */ });
        socket.pause();
        resolve({ socket, init: message });
        return;
      }
    });
  });
}

async function adminPlayers(port) {
  const res = await fetch(`http://127.0.0.1:${port}/api/admin/players`);
  assert.equal(res.status, 200, `admin players returned ${res.status}`);
  const body = await res.json();
  return body.players;
}

test('a stalled SSE stream past the 512 KiB buffer is dropped and its session removed', async (t) => {
  const server = await startServer();
  t.after(() => {
    server.child.kill('SIGKILL');
    rmSync(server.dir, { recursive: true, force: true });
  });

  const stalled = await openStalledSse(server.port);
  t.after(() => { stalled.socket.destroy(); });
  const { playerId, sessionToken, mapSize } = stalled.init;
  assert.match(playerId, /^player_/, 'the SSE init frame identifies the session');

  // Join the stalled session over the HTTP fallback so it is a real roster
  // player and its removal is visible through the admin API.
  const join = await fetch(`http://127.0.0.1:${server.port}/api/game/message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      token: sessionToken,
      message: { type: 'join', team: 'blue', name: 'Stalled SSE', mapSize },
    }),
  });
  const joinBody = await join.text();
  assert.equal(join.status, 200, `SSE join returned ${join.status}: ${joinBody}`);
  assert.equal(JSON.parse(joinBody).ok, true);
  assert.ok(
    (await adminPlayers(server.port)).some((player) => player.id === playerId),
    'the joined SSE session is a roster player before the stall',
  );

  // A joined WebSocket client whose footsteps are broadcast to everyone else.
  const floodSocket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`);
  t.after(() => { try { floodSocket.close(); } catch { /* already closed */ } });
  const frames = [];
  floodSocket.on('error', () => { /* surfaced by the close wait below */ });
  floodSocket.on('message', (data) => {
    try { frames.push(JSON.parse(String(data))); } catch { /* ignore non-JSON */ }
  });
  await once(floodSocket, 'open');
  const waitForFrame = async (type, ms = 5000) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const hit = frames.find((frame) => frame.type === type);
      if (hit) return hit;
      await sleep(20);
    }
    return null;
  };
  const floodInit = await waitForFrame('init');
  assert.ok(floodInit, 'the flooding WebSocket got its init frame');
  floodSocket.send(JSON.stringify({
    type: 'join', team: 'red', name: 'Flood Client', mapSize: floodInit.mapSize,
  }));
  assert.ok(await waitForFrame('joined'), 'the flooding WebSocket joined');

  const footstep = JSON.stringify({ type: 'footstep', volume: 1, pitch: 1 });
  const sseFrameBytes = Buffer.byteLength(
    `data: ${JSON.stringify({ type: 'footstep', playerId, volume: 1, pitch: 1 })}\n\n`,
  );
  const closedLine = new RegExp(
    `SSE client closed id=${escapeRegExp(playerId)} \\((?:request closed|response closed)\\)`,
  );
  const waitForOutput = async (pattern, ms = 3000) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (pattern.test(server.output())) return true;
      await sleep(20);
    }
    return pattern.test(server.output());
  };
  assert.doesNotMatch(server.output(), closedLine, 'the session was still open before the flood');

  const BATCH = 1000;
  const MAX_FRAMES = 500_000;
  let sent = 0;
  let removed = false;
  while (sent < MAX_FRAMES && !removed) {
    for (let i = 0; i < BATCH; i++) floodSocket.send(footstep);
    sent += BATCH;
    // Give the server process time to read the frames, fill the socket buffers
    // and run the close handler before checking the session list.
    await sleep(15);
    removed = !(await adminPlayers(server.port)).some((player) => player.id === playerId);
    if (!removed && closedLine.test(server.output())) {
      // The log can land a tick before the admin snapshot reflects the removal.
      await sleep(50);
      removed = !(await adminPlayers(server.port)).some((player) => player.id === playerId);
    }
  }

  assert.ok(
    sent * sseFrameBytes > 512 * 1024,
    `the stalled stream was written past 512 KiB (${sent * sseFrameBytes} bytes over ${sent} frames)`,
  );
  assert.ok(removed, `the stalled SSE session must be removed within ${MAX_FRAMES} broadcast frames`);
  assert.ok(await waitForOutput(closedLine), 'the server logged tearing down the stalled SSE stream');
  assert.ok(
    !(await adminPlayers(server.port)).some((player) => player.id === playerId),
    'the stalled player is gone from the roster',
  );
});

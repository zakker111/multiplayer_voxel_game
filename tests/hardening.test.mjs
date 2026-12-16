// The small hardening items from the port-3333 audit, checked against a real
// server: no framework banner, CORS answered per caller instead of `*`, a
// private ban file, a relayed loopback request that is remote for the caps and
// bans as well as for admin auth, and new connections bounded per IP inside a
// window (the concurrent caps alone let a client open and close sockets in a
// loop).
//
// `npm run pretest` bundles dist/tests/server.cjs for this file.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const ALLOWED = 'https://pages.example';
const ADMIN = 'hardening-admin-token';
// Three, not two: the CORS case above already opens one stream to check its
// headers, so the rate case spends the remaining two and the next is refused.
const RATE_MAX = 3;
const RATE_WINDOW_MS = 10_000;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let server;
let base;
let banFile;
let output = '';

before(async () => {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  base = `http://127.0.0.1:${port}`;
  const dir = mkdtempSync(path.join(tmpdir(), 'voxel-hardening-'));
  banFile = path.join(dir, 'bans.json');
  server = spawn(process.execPath, [path.join(root, 'dist/tests/server.cjs')], {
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
      BAN_FILE: banFile,
      ALLOWED_ORIGINS: ALLOWED,
      // Set on purpose: the loopback fallback has to survive a configured token,
      // or the CLI on this box would need to pass it for every local call.
      ADMIN_TOKEN: ADMIN,
      CONNECT_RATE_MAX: String(RATE_MAX),
      CONNECT_RATE_WINDOW_MS: String(RATE_WINDOW_MS),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (chunk) => { output = (output + String(chunk)).slice(-8000); });
  server.stderr.on('data', (chunk) => { output = (output + String(chunk)).slice(-8000); });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`server exited early (${server.exitCode})\n${output}`);
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await sleep(100);
  }
  throw new Error(`server did not answer /api/health\n${output}`);
});

after(() => { server?.kill(); });

/** Open the SSE stream and read its `init` payload; the caller closes it. */
async function openSession(origin) {
  const controller = new AbortController();
  const res = await fetch(`${base}/api/game/events`, {
    headers: { Accept: 'text/event-stream', ...(origin ? { Origin: origin } : {}) },
    signal: controller.signal,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    controller.abort();
    return { status: res.status, headers: res.headers, body };
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let init = null;
  const deadline = Date.now() + 5000;
  while (!init && Date.now() < deadline) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    for (const line of buffer.split('\n')) {
      if (!line.startsWith('data:')) continue;
      try {
        const message = JSON.parse(line.slice(5).trim());
        if (message.type === 'init') init = message;
      } catch { /* partial frame */ }
    }
  }
  return { status: res.status, headers: res.headers, init, close: () => controller.abort() };
}

function upgrade(origin, extraHeaders) {
  const headers = { ...(origin ? { Origin: origin } : {}), ...extraHeaders };
  const socket = new WebSocket(
    `ws://127.0.0.1:${new URL(base).port}/ws`,
    Object.keys(headers).length ? { headers } : undefined,
  );
  return new Promise((resolve) => {
    const done = (result, established = false) => {
      socket.removeAllListeners();
      if (established) { try { socket.close(); } catch { /* gone */ } }
      resolve(result);
    };
    socket.on('open', () => done({ opened: true, status: 101 }, true));
    socket.on('unexpected-response', (request, response) => {
      response.resume();
      // Node's `ws` gives a request to destroy; Bun's has none, and closes the
      // refused handshake itself.
      request.destroy?.();
      done({ opened: false, status: response.statusCode });
    });
    socket.on('error', (error) => done({ opened: false, status: error.message }));
  });
}

test('the framework banner is gone and CORS is answered per caller, not with a wildcard', async () => {
  const plain = await fetch(`${base}/api/status`);
  assert.equal(plain.status, 200);
  assert.equal(plain.headers.get('x-powered-by'), null, 'X-Powered-By must not be sent');

  // A tunnel also connects from 127.0.0.1, so a relayed request must not inherit
  // the localhost-only admin fallback: kick/ban would be open to anyone holding
  // the tunnel URL. The local path is a trust decision, not a credential check:
  // a plain loopback caller (the CLI) gets in with ADMIN_TOKEN set, and a token
  // it does not know changes nothing.
  for (const headers of [{}, { Authorization: 'Bearer wrong' }]) {
    const local = await fetch(`${base}/api/admin/status`, { headers });
    assert.equal(local.status, 200, `a loopback caller keeps the fallback (${JSON.stringify(headers)})`);
  }
  // Every header a supported front end stamps: cloudflared sends the cf-* pair,
  // the nginx option sends X-Real-IP and X-Forwarded-For. Any one means relayed.
  const RELAYED = [
    { 'cf-connecting-ip': '203.0.113.9' },
    { 'cf-ray': '8f0f6c9d1e2a3b4c' },
    { 'x-forwarded-for': '203.0.113.9' },
    { 'x-real-ip': '203.0.113.9' },
  ];
  for (const headers of RELAYED) {
    const name = Object.keys(headers)[0];
    const bare = await fetch(`${base}/api/admin/status`, { headers });
    assert.equal(bare.status, 401, `${name} must not count as local`);
    const wrong = await fetch(`${base}/api/admin/status`, { headers: { ...headers, Authorization: 'Bearer wrong' } });
    assert.equal(wrong.status, 401, `${name} with the wrong token is refused`);
  }
  // Remote access still works the way it is documented: the token, and only it.
  const tunneledAuthed = await fetch(`${base}/api/admin/status`, {
    headers: { 'cf-connecting-ip': '203.0.113.9', Authorization: `Bearer ${ADMIN}` },
  });
  assert.equal(tunneledAuthed.status, 200, 'a relayed caller with the right token is allowed');

  // A third-party page gets no CORS grant at all — on any /api route, whatever
  // its status, and not on the preflight either.
  for (const path of ['/api/status', '/api/health', '/api/admin/players', '/api/not-a-route']) {
    const foreign = await fetch(base + path, { headers: { Origin: 'https://evil.example' } });
    assert.equal(foreign.headers.get('access-control-allow-origin'), null, `${path} must not grant a foreign origin`);
    assert.notEqual(foreign.headers.get('access-control-allow-origin'), '*');
    assert.equal(foreign.headers.get('cache-control'), 'no-store', `${path} must not be cached`);
    assert.match(String(foreign.headers.get('vary') ?? ''), /Origin/i);
  }
  const preflight = await fetch(`${base}/api/game/message`, {
    method: 'OPTIONS',
    headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' },
  });
  assert.equal(preflight.headers.get('access-control-allow-origin'), null, 'a foreign preflight gets no grant');

  // The static client's origin is echoed back, exactly and only itself.
  const allowed = await fetch(`${base}/api/status`, { headers: { Origin: ALLOWED } });
  assert.equal(allowed.headers.get('access-control-allow-origin'), ALLOWED);
  assert.match(String(allowed.headers.get('vary') ?? ''), /Origin/i);
  assert.equal(allowed.headers.get('cache-control'), 'no-store');

  // A page served by the server itself is same-origin and keeps working.
  const own = await fetch(`${base}/api/status`, { headers: { Origin: base } });
  assert.equal(own.headers.get('access-control-allow-origin'), base);

  // The stream's own headers follow the same rule (it used to hardcode `*`).
  const session = await openSession(ALLOWED);
  assert.equal(session.status, 200);
  assert.equal(session.headers.get('access-control-allow-origin'), ALLOWED);
  session.close();
  await sleep(200);
});

test('the ban file is written owner-only', async () => {
  const res = await fetch(`${base}/api/admin/ban`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'name', value: 'griefer', reason: 'hardening test' }),
  });
  assert.equal(res.status, 200, await res.text());
  const mode = statSync(banFile).mode & 0o777;
  assert.equal(mode.toString(8), '600', `bans.json mode is ${mode.toString(8)}`);
  assert.match(readFileSync(banFile, 'utf8'), /griefer/);
});

test('a relayed loopback request is remote for the client IP too, not only for admin auth', async () => {
  // The supported front ends stamp different headers: cloudflared sends
  // cf-connecting-ip, the nginx option in DEPLOYMENT.md sends X-Real-IP and
  // X-Forwarded-For. The table above already makes any one of them "relayed"
  // for admin auth. The caps, IP bans and the join audit have to resolve the
  // same caller to the same address, or the nginx path is remote for kick/ban
  // and still one 127.0.0.1 client for everything the players touch.
  const clientIp = '198.51.100.44';
  const banned = await fetch(`${base}/api/admin/ban`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'ip', value: clientIp, reason: 'client-ip agreement test' }),
  });
  assert.equal(banned.status, 200, await banned.text());

  for (const name of ['cf-connecting-ip', 'x-real-ip', 'x-forwarded-for']) {
    // The HTTP fallback stream: refused as the banned client, not admitted as a
    // loopback session.
    const stream = await fetch(`${base}/api/game/events`, {
      headers: { Accept: 'text/event-stream', [name]: clientIp },
    });
    if (stream.ok) await stream.body?.cancel?.().catch(() => {});
    assert.equal(stream.status, 403, `${name} must resolve the caller to ${clientIp} on the stream`);
    const body = await stream.json().catch(() => ({}));
    assert.equal(body.error, 'Banned', `${name} must be refused by the ban check, not by a cap`);

    // The socket transport: same address, same refusal, before the handshake.
    const socket = await upgrade(null, { [name]: clientIp });
    assert.equal(socket.opened, false, `${name} must not open a socket as ${clientIp}`);
    assert.equal(socket.status, 403, `${name} must be refused at the upgrade (got ${socket.status})`);
  }
});

test('new connections are bounded per IP inside a window, across both transports', async () => {
  // This test intentionally spends the whole quota, so it runs last.
  const first = await openSession();
  assert.equal(first.status, 200);
  const second = await openSession();
  assert.equal(second.status, 200);

  const third = await openSession();
  assert.equal(third.status, 429, 'the third stream inside the window is refused');
  assert.equal(third.headers.get('retry-after'), String(Math.ceil(RATE_WINDOW_MS / 1000)));

  // Switching transport is not a way around the shared window.
  const socket = await upgrade();
  assert.equal(socket.opened, false);
  assert.equal(socket.status, 429);

  first.close();
  second.close();
  await sleep(200);
  assert.match(output, /new streams per/);
});

test('duplicate admin token query params are refused, not a 500', async () => {
  const res = await fetch(`${base}/api/admin/players?token=${ADMIN}&token=${ADMIN}`, {
    headers: { 'cf-connecting-ip': '198.51.100.77' },
  });
  assert.equal(res.status, 401, 'an array token is not a valid credential');
});

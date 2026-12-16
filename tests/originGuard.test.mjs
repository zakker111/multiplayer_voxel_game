// A page on another site must not be able to open a game session through a
// visitor's browser. The unit cases pin the policy; the live cases run the real
// server and prove the SSE endpoint, the HTTP fallback and the WebSocket upgrade
// all refuse a foreign Origin while the page's own origin keeps working.
//
// `npm run pretest` bundles dist/tests/originGuard.cjs and dist/tests/server.cjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const { isOriginAllowed, normalizeAllowedOrigins } = require('../dist/tests/originGuard.cjs');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ALLOWED = 'https://pages.example';

test('isOriginAllowed: a foreign site is refused', () => {
  assert.equal(isOriginAllowed({ origin: 'https://evil.example' }, 'game.local:3333', []), false);
  assert.equal(isOriginAllowed({ origin: 'https://evil.example' }, 'game.local:3333', [ALLOWED]), false);
  // A different port is a different origin.
  assert.equal(isOriginAllowed({ origin: 'http://game.local:3334' }, 'game.local:3333', []), false);
  // An opaque origin cannot be vouched for.
  assert.equal(isOriginAllowed({ origin: 'null' }, 'game.local:3333', [ALLOWED]), false);
  // Unparseable origins are refused rather than passed through.
  assert.equal(isOriginAllowed({ origin: 'not a url' }, 'game.local:3333', []), false);
});

test('isOriginAllowed: the page own origin and the allowlist pass', () => {
  assert.equal(isOriginAllowed({ origin: 'http://game.local:3333' }, 'game.local:3333', []), true);
  // A TLS proxy terminates https while the server sees http: same host:port.
  assert.equal(isOriginAllowed({ origin: 'https://game.local:3333' }, 'game.local:3333', []), true);
  assert.equal(isOriginAllowed({ origin: ALLOWED }, 'game.local:3333', normalizeAllowedOrigins(ALLOWED)), true);
  // The list is trimmed, lowercased and tolerates a trailing slash.
  assert.equal(
    isOriginAllowed({ origin: 'https://Pages.Example/' }, 'game.local:3333', normalizeAllowedOrigins(' https://pages.example/ , https://other.example ')),
    true,
  );
});

test('isOriginAllowed: non-browser callers keep working, cross-site labels do not', () => {
  // No Origin header at all: a script, the CLI, the test harness.
  assert.equal(isOriginAllowed({}, 'game.local:3333', []), true);
  // The browser can omit Origin but still label the request cross-site.
  assert.equal(isOriginAllowed({ secFetchSite: 'cross-site' }, 'game.local:3333', [ALLOWED]), false);
  assert.equal(isOriginAllowed({ secFetchSite: 'same-site' }, 'game.local:3333', [ALLOWED]), false);
  assert.equal(isOriginAllowed({ secFetchSite: 'same-origin' }, 'game.local:3333', []), true);
});

/** A port nobody is listening on, reserved by binding and releasing it. */
async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function startServer(overrides = {}) {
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
      WORKSHOP_INCOME_PER_SECOND: '0',
      OPEN_BROWSER: '0',
      LOG_FILE: '',
      ALLOWED_ORIGINS: ALLOWED,
      ...overrides,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => { output = (output + String(chunk)).slice(-8000); });
  child.stderr.on('data', (chunk) => { output = (output + String(chunk)).slice(-8000); });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})\n${output}`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return { child, port, output: () => output };
    } catch { /* not up yet */ }
    await sleep(100);
  }
  child.kill();
  throw new Error(`server did not answer /api/health\n${output}`);
}

/** Open the SSE stream and read the first `init` payload. The caller owns the
 *  stream from there: dropping it would end the session and invalidate the
 *  token, so `close()` is the only way to give the session back. */
async function openSession(port, origin) {
  const controller = new AbortController();
  const res = await fetch(`http://127.0.0.1:${port}/api/game/events`, {
    headers: { Accept: 'text/event-stream', ...(origin ? { Origin: origin } : {}) },
    signal: controller.signal,
  });
  if (!res.ok) {
    controller.abort();
    return { status: res.status, init: null, close: () => {} };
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
  return { status: res.status, init, close: () => controller.abort() };
}

function openSocket(port, origin) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, origin ? { headers: { Origin: origin } } : undefined);
  return new Promise((resolve) => {
    const done = (result, established = false) => {
      socket.removeAllListeners();
      if (established) {
        try { socket.close(); } catch { /* already gone */ }
      }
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

test('live: the endpoints open a session for the page, refuse another site', async (t) => {
  const server = await startServer();
  t.after(() => server.child.kill());
  const same = `http://127.0.0.1:${server.port}`;

  // Same origin: the stream opens and hands out the session token. It stays
  // open for the POST checks below, because closing it ends the session.
  const own = await openSession(server.port, same);
  t.after(() => own.close());
  assert.equal(own.status, 200);
  assert.ok(own.init?.sessionToken, 'same-origin SSE must issue a session token');

  // Another site: refused before any player/session is registered.
  const foreign = await openSession(server.port, 'https://evil.example');
  assert.equal(foreign.status, 403);
  assert.equal(foreign.init, null);

  // An explicitly allowed client host still works (the GitHub Pages build).
  const allowed = await openSession(server.port, ALLOWED);
  t.after(() => allowed.close());
  assert.equal(allowed.status, 200);
  assert.ok(allowed.init?.sessionToken, 'allowlisted origin must issue a session token');

  // The HTTP fallback is refused from another site even with a real token.
  const post = (headers) => fetch(`${same}/api/game/message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ token: own.init.sessionToken, message: { type: 'join', team: 'blue' } }),
  });
  const foreignPost = await post({ Origin: 'https://evil.example' });
  assert.equal(foreignPost.status, 403);
  const ownPost = await post({ Origin: same });
  assert.equal(ownPost.status, 200);
  // No Origin at all stays accepted: scripts and the harness use the same API.
  const scriptPost = await post({});
  assert.equal(scriptPost.status, 200);

  // The socket refuses the handshake for another site and opens for this one.
  const foreignSocket = await openSocket(server.port, 'https://evil.example');
  assert.equal(foreignSocket.opened, false);
  assert.equal(foreignSocket.status, 403);
  const ownSocket = await openSocket(server.port, same);
  assert.equal(ownSocket.opened, true);
  const scriptSocket = await openSocket(server.port, undefined);
  assert.equal(scriptSocket.opened, true);

  assert.match(server.output(), /cross-origin request refused/, 'a refusal is logged');
});

test('live: the GitHub Pages origin works without ALLOWED_ORIGINS set', async (t) => {
  const pages = 'https://zakker111.github.io';
  const server = await startServer({ ALLOWED_ORIGINS: '' });
  t.after(() => server.child.kill());
  const same = `http://127.0.0.1:${server.port}`;

  // The lobby probes /api/status with an Origin header; without CORS the
  // browser hides the answer and shows the server as offline.
  const status = await fetch(`${same}/api/status`, { headers: { Origin: pages } });
  assert.equal(status.status, 200);
  assert.equal(status.headers.get('access-control-allow-origin'), pages);

  const session = await openSession(server.port, pages);
  t.after(() => session.close());
  assert.equal(session.status, 200);
  assert.ok(session.init?.sessionToken, 'Pages origin must get a session token');

  const socket = await openSocket(server.port, pages);
  assert.equal(socket.opened, true, 'Pages origin may open a game socket');
});

// Server transport audit tests against a real production-mode process:
// DNS-rebinding Host check, rightmost X-Forwarded-For, the Vite upgrade reject
// in production and the 64 KiB WebSocket frame cap.
process.env.SERVER_BOT_COUNT = '0';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer as createNetServer, connect as netConnect } from 'node:net';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

let server;
let port;
let output = '';

before(async () => {
  const probe = createNetServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  ({ port } = probe.address());
  await new Promise((resolve) => probe.close(resolve));
  const dir = mkdtempSync(path.join(tmpdir(), 'voxel-audit-server-'));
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
      BAN_FILE: path.join(dir, 'bans.json'),
      ALLOWED_ORIGINS: 'https://pages.example',
      ADMIN_TOKEN: '',
      TRUST_PROXY: '1',
      CONNECT_RATE_MAX: '100',
      CONNECT_RATE_WINDOW_MS: '10000',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.on('data', (chunk) => { output = (output + String(chunk)).slice(-6000); });
  server.stderr.on('data', (chunk) => { output = (output + String(chunk)).slice(-6000); });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (server.exitCode !== null) throw new Error(`server exited early (${server.exitCode})\n${output}`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return;
    } catch { /* not up yet */ }
    await sleep(100);
  }
  throw new Error(`server did not answer /api/health\n${output}`);
});

after(() => { server?.kill(); });

/** HTTP GET with an explicit Host header (fetch forbids overriding Host). */
function rawGet(pathname, headers) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: pathname, method: 'GET', headers,
    }, (res) => {
      res.resume();
      res.on('end', () => resolve({ status: res.statusCode }));
    });
    req.on('error', reject);
    req.end();
  });
}

/** Raw HTTP upgrade so the exact status line is visible. */
function rawUpgrade(pathname) {
  return new Promise((resolve, reject) => {
    const socket = netConnect(port, '127.0.0.1', () => {
      socket.write(
        `GET ${pathname} HTTP/1.1\r\n` +
        `Host: 127.0.0.1:${port}\r\n` +
        'Connection: Upgrade\r\n' +
        'Upgrade: websocket\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
        'Sec-WebSocket-Version: 13\r\n\r\n',
      );
    });
    let data = '';
    socket.on('data', (chunk) => { data += chunk.toString('utf8'); });
    socket.on('end', () => resolve(data));
    socket.on('close', () => resolve(data));
    socket.on('error', reject);
    setTimeout(() => { socket.destroy(); resolve(data); }, 2000).unref?.();
  });
}

test('a tokenless admin request with a non-loopback Host is refused (DNS rebinding)', async () => {
  const bad = await rawGet('/api/admin/status', { Host: 'evil.example' });
  assert.equal(bad.status, 401, 'Host evil.example must not borrow the local admin fallback');
  const good = await rawGet('/api/admin/status', { Host: `127.0.0.1:${port}` });
  assert.equal(good.status, 200, 'a loopback Host still reaches the local admin fallback');
});

test('X-Forwarded-For resolves to the rightmost hop, not a client-supplied first entry', async () => {
  const bannedIp = '198.51.100.7';
  const ban = await fetch(`http://127.0.0.1:${port}/api/admin/ban`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'ip', value: bannedIp, reason: 'xff audit' }),
  });
  assert.equal(ban.status, 200, await ban.text());

  const stream = await fetch(`http://127.0.0.1:${port}/api/game/events`, {
    headers: { Accept: 'text/event-stream', 'x-forwarded-for': `203.0.113.9, ${bannedIp}` },
  });
  if (stream.ok) await stream.body?.cancel?.().catch(() => {});
  assert.equal(stream.status, 403, 'the rightmost (proxy-seen) hop is banned');
  const body = await stream.json().catch(() => ({}));
  assert.equal(body.error, 'Banned');
});

test('a Vite HMR upgrade is rejected in production instead of bypassing the checks', async () => {
  const response = await rawUpgrade('/@vite/client');
  assert.match(response, /^HTTP\/1\.1 404 /, `production Vite upgrade is answered 404, got: ${response.slice(0, 80)}`);
});

test('a WebSocket frame above 64 KiB closes the socket', async () => {
  const outcome = await new Promise((resolve) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`);
    const timer = setTimeout(() => {
      socket.terminate();
      resolve({ timeout: true });
    }, 5000);
    const finish = (result) => {
      clearTimeout(timer);
      resolve(result);
    };
    socket.on('open', () => {
      socket.send(Buffer.alloc(70 * 1024, 0x61));
    });
    socket.on('close', (code, reason) => finish({ code, reason: String(reason) }));
    socket.on('error', (error) => finish({ error: error.message }));
  });
  assert.equal(outcome.timeout, undefined, 'server must close an oversized frame');
  assert.ok(
    outcome.code === 1009 || /max payload/i.test(outcome.error ?? ''),
    `oversized frame closed with ${JSON.stringify(outcome)}`,
  );
});

#!/usr/bin/env node
/**
 * Full-lobby reconnect check.
 *
 * The transport caps are there to refuse abuse, but the same numbers decide
 * whether a legitimate lobby can come back after a restart. This boots a real
 * server sized for twelve seats on a throwaway port and asks the question the
 * caps are supposed to answer yes to:
 *
 *   1. the caps the server logs are the ones a 12-seat lobby needs,
 *   2. twelve players connect over the socket transport, and the roster says 12,
 *   3. after a restart, the same twelve reconnect inside the caps,
 *   4. a whole lobby behind one NAT (one address) joins and reconnects,
 *   5. twelve SSE fallback streams fit, and fit again after a restart,
 *   6. the ceilings still refuse the connection past them, per transport.
 *
 * Each player is given its own `CF-Connecting-IP` (trusted only from the
 * loopback peer, exactly as the tunnel is), so per-IP behaviour is exercised
 * instead of every test client sharing 127.0.0.1.
 *
 * Usage: node scripts/lobby-reconnect.mjs   (env LOBBY_PORT, LOBBY_VERBOSE=1)
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const START_PORT = Number(process.env.LOBBY_PORT || 3321);
const SEATS = 12;
const VERBOSE = process.env.LOBBY_VERBOSE === '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

async function freePort(from) {
  for (let port = from; port < from + 10; port++) {
    const free = await new Promise((resolve) => {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.once('listening', () => srv.close(() => resolve(true)));
      srv.listen(port, '127.0.0.1');
    });
    if (free) return port;
  }
  throw new Error(`no free port in ${from}..${from + 9}`);
}

async function getJson(url, timeoutMs = 3000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'Cache-Control': 'no-store' } });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function waitForHealth(base, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const { status, body } = await getJson(`${base}/api/health`, 2000);
      if (status === 200 && body?.status === 'ok') return body;
    } catch {
      /* not up yet */
    }
    await sleep(250);
  }
  return null;
}

/** A throwaway server: twelve seats, two bots, no password, its own ban file. */
class TestServer {
  constructor(port, bansFile) {
    this.port = port;
    this.base = `http://127.0.0.1:${port}`;
    this.bansFile = bansFile;
    this.log = '';
    this.exited = null;
  }

  async start() {
    this.log = '';
    this.exited = null;
    this.child = spawn(process.execPath, [path.join(ROOT, 'dist', 'server.cjs')], {
      cwd: ROOT,
      env: {
        ...process.env,
        PORT: String(this.port),
        NODE_ENV: 'production',
        MAX_PLAYERS: String(SEATS),
        SERVER_BOT_COUNT: '2',
        SERVER_PRIVATE: '0',
        SERVER_PASSWORD: '',
        SERVER_BETA: '0',
        MOVE_VALIDATION: 'off',
        LOG_FILE: '',
        LOG_LEVEL: VERBOSE ? 'debug' : 'info',
        BAN_FILE: this.bansFile,
        ADMIN_TOKEN: '',
        ALLOWED_ORIGINS: '',
        CONNECT_RATE_MAX: process.env.LOBBY_CONNECT_RATE_MAX ?? '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const collect = (chunk) => {
      this.log += chunk.toString();
      if (VERBOSE) process.stdout.write(chunk);
    };
    this.child.stdout.on('data', collect);
    this.child.stderr.on('data', collect);
    this.child.on('exit', (code, signal) => {
      this.exited = signal ?? code;
    });
    const health = await waitForHealth(this.base, 60_000);
    if (!health) throw new Error(`server never became healthy — ${this.log.slice(-400)}`);
    return health;
  }

  async stop() {
    if (this.exited !== null) return;
    this.child.kill('SIGTERM');
    for (let i = 0; i < 60 && this.exited === null; i++) await sleep(50);
    if (this.exited === null) this.child.kill('SIGKILL');
    for (let i = 0; i < 40 && this.exited === null; i++) await sleep(50);
  }

  /** The startup line with the resolved caps, or undefined. */
  capsLine() {
    return /transport caps: .*/.exec(this.log)?.[0];
  }
}

/** One socket, as one player at `ip`. Resolves on open, or with the refusal reason. */
function openSocket(port, ip) {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { 'cf-connecting-ip': ip } });
    let settled = false;
    const settle = (result) => {
      if (settled) return;
      settled = true;
      resolve({ ...result, ws });
    };
    ws.once('open', () => settle({ ok: true }));
    ws.once('unexpected-response', (_req, res) => settle({ ok: false, status: res.statusCode }));
    ws.once('error', (err) => settle({ ok: false, error: err.message }));
    ws.once('close', (code, reason) => settle({ ok: false, status: code, error: reason?.toString() }));
  });
}

/** One SSE fallback stream, as one player at `ip`. Stays open until destroyed. */
function openStream(port, ip) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/api/game/events', headers: { 'cf-connecting-ip': ip } },
      (res) => resolve({ ok: res.statusCode === 200, status: res.statusCode, res, req }),
    );
    req.on('error', (err) => resolve({ ok: false, status: 0, error: err.message, req }));
  });
}

/** Wait until the server has released every socket, so the next phase starts clean. */
async function waitForSocketsGone(server, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { body } = await getJson(`${server.base}/api/status`, 2000).catch(() => ({ body: null }));
    if ((body?.connectedPlayers ?? 0) === 0) return true;
    await sleep(100);
  }
  return false;
}

async function closeAll(handles) {
  for (const handle of handles) {
    try {
      handle.ws?.close();
      handle.res?.destroy();
      handle.req?.destroy();
    } catch {
      /* already gone */
    }
  }
  await sleep(200);
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'dist', 'server.cjs'))) {
    throw new Error('dist/server.cjs is missing — build first (npm run build)');
  }
  const port = await freePort(START_PORT);
  const bansFile = path.join(os.tmpdir(), `voxel-lobby-bans-${process.pid}.json`);
  const server = new TestServer(port, bansFile);
  const opened = [];

  try {
    // ---------- a fresh server, sized for twelve seats ----------
    await server.start();
    const caps = server.capsLine();
    check(
      'the caps are the ones a 12-seat lobby needs',
      caps === 'transport caps: 12 seats → SSE 14 (13/ip), WS 14 (13/ip)',
      caps ?? `log: ${server.log.slice(-300)}`,
    );

    // ---------- a full lobby over the socket transport ----------
    for (let i = 1; i <= SEATS; i++) opened.push(await openSocket(port, `203.0.113.${i}`));
    const socketsOk = opened.filter((o) => o.ok).length;
    const status = await getJson(`${server.base}/api/status`);
    check('twelve players connect and the roster shows twelve', socketsOk === SEATS && status.body?.connectedPlayers === SEATS,
      `${socketsOk}/${SEATS} sockets, server says ${status.body?.connectedPlayers}`);
    await closeAll(opened.splice(0));

    // ---------- a whole lobby on one address (NAT, hairpin, proxy) ----------
    check('the sockets of the first lobby are released before the next phase',
      await waitForSocketsGone(server));
    for (let i = 0; i < SEATS + 1; i++) opened.push(await openSocket(port, '198.51.100.7'));
    const natOk = opened.filter((o) => o.ok).length;
    check('a lobby behind one NAT fits and includes a reconnect', natOk === SEATS + 1,
      `${natOk}/${SEATS + 1} from one address: ${opened.map((o) => (o.ok ? 'ok' : `${o.status ?? o.error}`)).join(',')}`);
    const overflowSocket = await openSocket(port, '198.51.100.7');
    check('the per-address socket ceiling still refuses the next one', !overflowSocket.ok,
      overflowSocket.ok ? 'it was accepted' : `refused (${overflowSocket.status ?? overflowSocket.error})`);
    overflowSocket.ws?.close();
    await closeAll(opened.splice(0));

    // ---------- a full lobby over the SSE fallback ----------
    for (let i = 21; i < 21 + SEATS; i++) opened.push(await openStream(port, `203.0.113.${i}`));
    const streamsOk = opened.filter((o) => o.ok).length;
    check('twelve SSE fallback streams fit', streamsOk === SEATS, `${streamsOk}/${SEATS} streams`);
    await closeAll(opened.splice(0));

    for (let i = 0; i < SEATS + 1; i++) opened.push(await openStream(port, '198.51.100.9'));
    const natStreams = opened.filter((o) => o.ok).length;
    const overflowStream = await openStream(port, '198.51.100.9');
    check('one address holds a lobby of streams, and the cap refuses the next',
      natStreams === SEATS + 1 && overflowStream.status === 503,
      `${natStreams}/${SEATS + 1} streams, next one ${overflowStream.status}`);
    overflowStream.req?.destroy();
    await closeAll(opened.splice(0));

    // ---------- a restart, and the same lobby comes back ----------
    await waitForSocketsGone(server);
    await server.stop();
    await server.start();
    for (let i = 1; i <= SEATS; i++) opened.push(await openSocket(port, `203.0.113.${i}`));
    const afterRestart = opened.filter((o) => o.ok).length;
    const restarted = await getJson(`${server.base}/api/status`);
    check('the full lobby reconnects after a restart', afterRestart === SEATS && restarted.body?.connectedPlayers === SEATS,
      `${afterRestart}/${SEATS} sockets, server says ${restarted.body?.connectedPlayers}`);
    await closeAll(opened.splice(0));

    for (let i = 21; i < 21 + SEATS; i++) opened.push(await openStream(port, `203.0.113.${i}`));
    const streamsAfterRestart = opened.filter((o) => o.ok).length;
    check('the fallback streams reconnect after a restart', streamsAfterRestart === SEATS,
      `${streamsAfterRestart}/${SEATS} streams`);
    await closeAll(opened.splice(0));
  } finally {
    await closeAll(opened.splice(0));
    await server.stop();
    try {
      fs.unlinkSync(bansFile);
    } catch {
      /* never created */
    }
  }
}

try {
  await main();
} catch (err) {
  failures++;
  console.error(`FAIL lobby reconnect check threw — ${err.message}`);
}
if (failures > 0) {
  console.error(`lobby reconnect check: ${failures} check(s) failed`);
  process.exit(1);
}

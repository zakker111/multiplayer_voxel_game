#!/usr/bin/env node
/**
 * Headless gameplay smoke for the deploy gate.
 *
 * A build can pass typecheck and the unit suite and still ship a match nobody can
 * play: the bench that stood outside its own reach, a join the server ignored, a
 * loop that stopped ticking. So this boots a real server on a throwaway port
 * (never the live one), plays it as a client, and checks the things a player
 * would notice first:
 *
 *   1. the server answers /api/health with a ticking loop,
 *   2. a client connects, gets `init`, joins, and appears in the roster,
 *   3. standing on the team's workshop pad, one blueprint can be crafted at the
 *      bench (the regression behind "walk to the bench" refusing on the pad),
 *   4. a shot is accepted and reaches another client,
 *   5. the round clock and the roster keep moving afterwards.
 *
 * Exits 0 with `PASS …` lines, 1 with `FAIL …` lines and the server's own log tail
 * on failure. `deploy.mjs` runs it before swapping dist, so a break stops the
 * deploy and the previous build keeps serving.
 *
 * Usage: node scripts/game-smoke.mjs      (env SMOKE_PORT, SMOKE_VERBOSE=1)
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const START_PORT = Number(process.env.SMOKE_PORT || 3311);
const VERBOSE = process.env.SMOKE_VERBOSE === '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

/** A port nothing is listening on, so the smoke can never touch a live match. */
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

class Client {
  constructor(label) {
    this.label = label;
    this.messages = [];
  }

  async connect(url) {
    this.ws = new WebSocket(url);
    this.ws.on('message', (data) => {
      try {
        this.messages.push(JSON.parse(data.toString()));
      } catch {
        /* not JSON: ignored like the real client ignores it */
      }
    });
    await new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
  }

  send(message) {
    if (this.ws.readyState !== WebSocket.OPEN) throw new Error(`${this.label} socket is closed`);
    this.ws.send(JSON.stringify(message));
  }

  async waitFor(type, ms = 2000, predicate = () => true) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const found = this.messages.find((m) => m.type === type && predicate(m));
      if (found) return found;
      await sleep(20);
    }
    return null;
  }

  last(type) {
    return this.messages.filter((m) => m.type === type).pop();
  }

  types() {
    return [...new Set(this.messages.map((m) => m.type))].join(',') || 'nothing';
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      /* already gone */
    }
  }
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
    await sleep(500);
  }
  return null;
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'dist', 'server.cjs'))) {
    throw new Error('dist/server.cjs is missing — build first (npm run build:server)');
  }
  const port = await freePort(START_PORT);
  const base = `http://127.0.0.1:${port}`;
  const bansFile = path.join(os.tmpdir(), `voxel-smoke-bans-${process.pid}.json`);

  // A throwaway server: two bots a side, no password, its own ban file, no log
  // file, and movement validation off because this client teleports to the pad.
  const server = spawn(process.execPath, [path.join(ROOT, 'dist', 'server.cjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'production',
      MAX_PLAYERS: '2',
      SERVER_BOT_COUNT: '2',
      SERVER_PRIVATE: '0',
      SERVER_PASSWORD: '',
      SERVER_BETA: '0',
      MOVE_VALIDATION: 'off',
      LOG_FILE: '',
      LOG_LEVEL: VERBOSE ? 'debug' : 'info',
      BAN_FILE: bansFile,
      ADMIN_TOKEN: '',
      ALLOWED_ORIGINS: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  const collect = (chunk) => {
    serverLog += chunk.toString();
    if (VERBOSE) process.stdout.write(chunk);
  };
  server.stdout.on('data', collect);
  server.stderr.on('data', collect);
  let exited = null;
  server.on('exit', (code, signal) => {
    exited = signal ?? code;
  });

  const player = new Client('player');
  const observer = new Client('observer');
  try {
    const health = await waitForHealth(base, 60_000);
    check('server answers /api/health with a ticking loop', !!health, health ? `lastTick ${health.lastTickAgoMs}ms ago` : `log: ${serverLog.slice(-300)}`);
    if (!health) throw new Error('server never became healthy');

    const statusUrl = `${base}/api/status`;
    const before = await getJson(statusUrl);
    check('/api/status reports the bot roster', (before.body?.roster?.bots ?? 0) >= 2,
      JSON.stringify(before.body?.roster));

    await player.connect(`ws://127.0.0.1:${port}`);
    await observer.connect(`ws://127.0.0.1:${port}`);
    const init = await player.waitFor('init', 5000);
    check('a client connects and receives init', !!init, init ? `playerId ${init.playerId}` : 'no init');
    if (!init) throw new Error('no init frame');

    player.send({ type: 'join', team: 'blue', name: 'SmokePlayer' });
    observer.send({ type: 'join', team: 'red', name: 'SmokeObserver' });
    const joined = await player.waitFor('joined', 5000);
    check('join is accepted', !!joined, joined ? `team ${joined.state?.team}` : `saw ${player.types()}`);
    if (!joined) throw new Error('join refused');

    const roster = await getJson(statusUrl);
    check('the roster shows the joined human', (roster.body?.roster?.humans ?? 0) >= 1 && (roster.body?.connectedPlayers ?? 0) >= 2,
      `humans ${roster.body?.roster?.humans}, sockets ${roster.body?.connectedPlayers}`);

    // Monitoring reads the resolved ceilings from /api/status, so the endpoint
    // has to carry them: this server runs 2 seats, and every cap must exist and
    // stay inside its own total.
    const caps = roster.body?.transport;
    const capsOk = !!caps && caps.seats === 2 &&
      [caps.sseMaxSessions, caps.sseMaxPerIp, caps.wsMaxClients, caps.wsMaxPerIp].every((n) => Number.isFinite(n) && n > 0) &&
      caps.sseMaxPerIp <= caps.sseMaxSessions && caps.wsMaxPerIp <= caps.wsMaxClients;
    check('/api/status reports the resolved transport caps', capsOk,
      caps ? JSON.stringify(caps) : 'no "transport" field');

    // ---------- craft at the bench ----------
    // Stand on the workshop pad the server itself reports, not on a coordinate
    // copied from the client: the check is that a player where the bench is drawn
    // can craft. A bench pushed out of its own reach fails here.
    const shop = init.workshops?.blue?.position;
    check('init carries the workshops', !!shop, shop ? `blue pad ${shop.x},${shop.y},${shop.z}` : 'none');
    if (!shop) throw new Error('no workshop position');
    const stand = { x: Math.floor(shop.x) + 0.5, y: shop.y, z: Math.floor(shop.z) + 0.5 };
    player.send({
      type: 'playerInput',
      input: {
        moveX: 0, moveZ: 0, jump: false, crouch: false, sprint: false,
        yaw: 0, pitch: 0, position: stand, equipment: 'rifle', isAiming: false,
      },
    });
    await sleep(250);

    player.messages.length = 0;
    player.send({ type: 'craftBlueprint', kind: 'supplyCrate', slot: 0 });
    const crafted = await player.waitFor('blueprintsUpdated', 3000, (m) => m.blueprints?.[0] === 'supplyCrate');
    const refusal = player.last('emplacementMessage')?.message;
    check('one blueprint can be crafted at the bench', !!crafted,
      crafted ? JSON.stringify(crafted.blueprints) : `refused: ${refusal ?? 'no answer'} (saw ${player.types()})`);

    // ---------- fire a shot ----------
    observer.messages.length = 0;
    player.send({
      type: 'shoot',
      origin: { x: stand.x, y: stand.y + 1.6, z: stand.z },
      direction: { x: 1, y: 0, z: 0 },
    });
    const shot = await observer.waitFor('playerShot', 2500);
    check('a shot is accepted and reaches another client', !!shot,
      shot ? `weapon ${shot.weapon ?? 'rifle'}` : `observer saw ${observer.types()}`);

    // ---------- the match keeps running ----------
    const first = await getJson(statusUrl);
    await sleep(1500);
    const second = await getJson(statusUrl);
    const ticked = (second.body?.round?.timeLeft ?? 0) < (first.body?.round?.timeLeft ?? 0);
    check('the round clock advances between samples', ticked,
      `${first.body?.round?.timeLeft?.toFixed?.(1)} → ${second.body?.round?.timeLeft?.toFixed?.(1)}`);
    const alive = await getJson(`${base}/api/health`, 2000);
    check('the loop is still ticking after the round of play', alive.status === 200 && (alive.body?.lastTickAgoMs ?? 9999) < 1000,
      `lastTick ${alive.body?.lastTickAgoMs}ms ago`);
  } finally {
    player.close();
    observer.close();
    if (exited === null) {
      server.kill('SIGTERM');
      for (let i = 0; i < 40 && exited === null; i++) await sleep(50);
      if (exited === null) server.kill('SIGKILL');
    }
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
  console.error(`FAIL gameplay smoke threw — ${err.message}`);
}
if (failures > 0) {
  console.error(`gameplay smoke: ${failures} check(s) failed`);
  process.exit(1);
}
console.log('gameplay smoke: all checks passed');

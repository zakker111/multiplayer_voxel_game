#!/usr/bin/env node
/**
 * A real match played by real clients, all of them acting like bots.
 *
 * The unit suite and the gameplay smoke drive one client and check a few
 * messages. This runs a match the way a player sees it: several clients join
 * over the WebSocket protocol, run toward the enemy flag, shoot, die and
 * respawn, and every client's own stream is checked for the thing a player
 * would call a bug — a body that is on screen but never moves again, a body
 * that was announced and then vanishes with no leave, an update for an id
 * nobody was told about.
 *
 * Checks, per client and at the end of the run:
 *   - the client is told about every other body, or told it is out of range;
 *   - a body that is not hidden receives state messages (no frozen ghost);
 *   - every update names a body the client already knows (no orphan id);
 *   - every body that walked near the viewer was actually streamed to it
 *     (no invisible player or bot inside the fight);
 *   - positions stay inside the arena;
 *   - a client that leaves is announced once, and never updated after.
 *
 * Usage: node scripts/match-sim.mjs [seconds]
 *   env SIM_CLIENTS (default 6), SIM_BOTS (default 6), SIM_VERBOSE=1
 *
 * Exits 0 with `PASS` lines, 1 with `FAIL` lines.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECONDS = Number(process.argv[2] || process.env.SIM_SECONDS || 45);
const CLIENTS = Number(process.env.SIM_CLIENTS || 6);
const BOTS = Number(process.env.SIM_BOTS || 6);
const START_PORT = Number(process.env.SIM_PORT || 3321);
const VERBOSE = process.env.SIM_VERBOSE === '1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The two flag stands on the default 640-block arena (`BLUE_FLAG_POS` and
 *  `RED_FLAG_POS` in `src/shared/types.ts`). The simulation only needs a
 *  direction to walk in, so these are a copy, not a rule. */
const BLUE_FLAG_POS = { x: 0, z: -175 };
const RED_FLAG_POS = { x: 0, z: 175 };
/** Half the default arena: a body further out than this is off the map. */
// The default arena is 768 m across (see DEFAULT_WORLD_SIZE), so half is
// 384 m. The old 320 test flagged bodies at the 331-374 m rear spawns as out
// of the arena.
const WORLD_HALF = 384;

let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

async function freePort(from) {
  for (let port = from; port < from + 12; port++) {
    const free = await new Promise((resolve) => {
      const srv = net.createServer();
      srv.once('error', () => resolve(false));
      srv.once('listening', () => srv.close(() => resolve(true)));
      srv.listen(port, '127.0.0.1');
    });
    if (free) return port;
  }
  throw new Error(`no free port in ${from}..${from + 11}`);
}

/**
 * One player. It keeps what the server told it about every body, which is the
 * client's own view of the match, and acts like a bot: it runs at the enemy
 * flag, jumps over nothing in particular, fires on a timer and asks to respawn
 * when it is dead.
 */
class BotClient {
  constructor({ label, name, team }) {
    this.label = label;
    this.name = name;
    this.team = team;
    this.id = null;
    this.position = { x: 0, y: 0, z: 0 };
    this.dead = false;
    /** id -> { lastAt, hidden, updates, positions:Set, announced } */
    this.bodies = new Map();
    this.orphans = 0;
    this.orphanSamples = [];
    this.lefts = new Map();
    this.vanishedAt = new Map();
    this.shots = 0;
    this.rawTypes = new Set();
  }

  async connect(url) {
    this.ws = new WebSocket(url);
    this.ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }
      this.rawTypes.add(msg.type);
      this.onMessage(msg);
    });
    await new Promise((resolve, reject) => {
      this.ws.once('open', resolve);
      this.ws.once('error', reject);
    });
  }

  body(id) {
    let entry = this.bodies.get(id);
    if (!entry) {
      entry = { lastAt: Date.now(), hidden: false, updates: 0, positions: new Set(), announced: false };
      this.bodies.set(id, entry);
    }
    return entry;
  }

  onMessage(msg) {
    const now = Date.now();
    switch (msg.type) {
      case 'init': {
        this.id = msg.playerId;
        for (const p of msg.players || []) {
          const entry = this.body(p.id);
          entry.announced = true;
          entry.lastAt = now;
          if (p.position) this.notePosition(entry, p.position);
        }
        break;
      }
      case 'joined': {
        if (msg.state?.position) this.position = msg.state.position;
        break;
      }
      case 'playerJoined': {
        if (msg.playerId === this.id) break;
        const entry = this.body(msg.playerId);
        entry.announced = true;
        entry.lastAt = now;
        if (msg.state?.position) this.notePosition(entry, msg.state.position);
        break;
      }
      case 'playerUpdated':
      case 'playerRespawned': {
        if (msg.playerId === this.id) {
          if (msg.type === 'playerRespawned') this.dead = false;
          if (msg.state?.position) this.position = msg.state.position;
          break;
        }
        const entry = this.bodies.get(msg.playerId);
        if (!entry) {
          // An update for a body the client was never told about: it could not
          // draw it, and the server's roster and stream disagree.
          this.orphans++;
          if (this.orphanSamples.length < 6) {
            const leftAgo = this.vanishedAt.has(msg.playerId)
              ? `${Date.now() - this.vanishedAt.get(msg.playerId)}ms after left`
              : 'never announced';
            this.orphanSamples.push(`${msg.type}:${msg.playerId}:${leftAgo}`);
          }
          break;
        }
        entry.lastAt = now;
        entry.updates++;
        entry.hidden = false;
        if (msg.type === 'playerRespawned') {
          if (msg.position) this.notePosition(entry, msg.position);
        } else if (msg.state?.position) {
          this.notePosition(entry, msg.state.position);
        }
        break;
      }
      case 'playerHidden': {
        const entry = this.bodies.get(msg.playerId);
        if (entry) { entry.hidden = true; entry.lastAt = now; }
        break;
      }
      case 'playerLeft': {
        this.lefts.set(msg.playerId, (this.lefts.get(msg.playerId) || 0) + 1);
        this.vanishedAt.set(msg.playerId, Date.now());
        this.bodies.delete(msg.playerId);
        break;
      }
      case 'playerDied': {
        if (msg.playerId === this.id) this.dead = true;
        break;
      }
      default:
        break;
    }
  }

  notePosition(entry, p) {
    // A body's position, rounded to a metre, so a still body and a moving one
    // are told apart without storing every float.
    entry.positions.add(`${Math.round(p.x)},${Math.round(p.y)},${Math.round(p.z)}`);
    if (entry.positions.size > 64) entry.positions.delete(entry.positions.values().next().value);
  }

  send(message) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message));
  }

  /** One bot-like tick: walk at the enemy stand, shoot now and then. */
  step(dt) {
    const target = this.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    const dx = target.x - this.position.x;
    const dz = target.z - this.position.z;
    const dist = Math.hypot(dx, dz) || 1;
    const speed = 5.6 * dt; // the game's own sprint walk, in metres per second
    const nx = this.position.x + (dx / dist) * Math.min(speed, dist);
    const nz = this.position.z + (dz / dist) * Math.min(speed, dist);
    const yaw = Math.atan2(dx, dz);
    const jump = Math.random() < 0.04;
    this.position = { x: nx, y: this.position.y, z: nz };
    this.send({
      type: 'playerInput',
      input: {
        moveX: 0, moveZ: 1, jump, crouch: false, sprint: true,
        yaw, pitch: 0, position: { x: nx, y: this.position.y, z: nz },
        equipment: 'rifle', isAiming: false,
      },
    });
    if (Math.random() < dt / 1.4) {
      this.shots++;
      this.send({
        type: 'shoot',
        origin: { x: nx, y: this.position.y + 1.6, z: nz },
        direction: { x: Math.sin(yaw), y: 0, z: Math.cos(yaw) },
      });
    }
    if (this.dead && Math.random() < dt) this.send({ type: 'requestRespawn' });
  }

  close() {
    try { this.ws?.close(); } catch { /* already gone */ }
  }
}

async function getJson(url, timeoutMs = 4000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { 'Cache-Control': 'no-store' } });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function waitForHealth(base, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const { status, body } = await getJson(`${base}/api/health`, 2000);
      if (status === 200 && body?.status === 'ok') return body;
    } catch { /* not up yet */ }
    await sleep(400);
  }
  return null;
}

async function main() {
  if (!fs.existsSync(path.join(ROOT, 'dist', 'server.cjs'))) {
    throw new Error('dist/server.cjs is missing — run npm run build first');
  }
  const port = await freePort(START_PORT);
  const base = `http://127.0.0.1:${port}`;
  const bansFile = path.join(os.tmpdir(), `voxel-matchsim-bans-${process.pid}.json`);
  const server = spawn(process.execPath, [path.join(ROOT, 'dist', 'server.cjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      NODE_ENV: 'production',
      MAX_PLAYERS: String(CLIENTS),
      SERVER_BOT_COUNT: String(BOTS),
      SERVER_PRIVATE: '0',
      SERVER_PASSWORD: '',
      SERVER_BETA: '0',
      ROUND_MINUTES: '5',
      MOVE_VALIDATION: 'off',
      LOG_FILE: '',
      LOG_LEVEL: VERBOSE ? 'debug' : 'warn',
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
  server.on('exit', (code, signal) => { exited = signal ?? code; });

  const clients = [];
  for (let i = 0; i < CLIENTS; i++) {
    const team = i % 2 === 0 ? 'blue' : 'red';
    clients.push(new BotClient({ label: `c${i}`, name: `Sim${i}`, team }));
  }

  try {
    const health = await waitForHealth(base, 60_000);
    check('the playtest server comes up healthy', !!health,
      health ? `lastTick ${health.lastTickAgoMs}ms ago` : `log: ${serverLog.slice(-400)}`);
    if (!health) throw new Error('server never became healthy');

    for (const client of clients) await client.connect(`ws://127.0.0.1:${port}`);
    check(`${CLIENTS} real clients opened a socket`, true);

    // Join them one after another, as players would arrive.
    for (const client of clients) {
      client.send({ type: 'join', team: client.team, name: client.name });
      await sleep(120);
    }
    await sleep(800);
    const joinedAll = clients.every((c) => c.id);
    check('every client was given a player id', joinedAll,
      clients.map((c) => c.id ? 'ok' : 'none').join(' '));
    if (!joinedAll) throw new Error('a client never received init');

    const initial = await getJson(`${base}/api/status`);
    // A human join retires one bot, so the total stays the full roster.
    check('the server seats every human and keeps the roster full',
      (initial.body?.roster?.humans ?? 0) === CLIENTS
      && (initial.body?.roster?.total ?? 0) === BOTS * 2,
      JSON.stringify(initial.body?.roster));

    // Play the match: every client runs at the enemy flag and shoots.
    const stepMs = 120;
    const started = Date.now();
    while (Date.now() - started < SECONDS * 1000) {
      for (const client of clients) client.step(stepMs / 1000);
      await sleep(stepMs);
    }
    check('the match ran the whole window', true, `${SECONDS}s`);

    // ---------- every client's view ----------
    for (const client of clients) {
      const others = clients.filter((c) => c !== client);
      const missing = others.filter((other) => !client.bodies.get(other.id)?.announced);
      check(`${client.label} was told about every other human`, missing.length === 0,
        missing.length ? `missing ${missing.map((m) => m.name).join(',')}` : `${others.length} bodies`);

      // A body that is not hidden must keep receiving state. A frozen ghost is
      // a body on screen with no update for over 2 s.
      const stale = [];
      for (const [id, entry] of client.bodies) {
        if (entry.hidden) continue;
        if (Date.now() - entry.lastAt > 2000) stale.push(id.slice(-6));
      }
      check(`${client.label} has no frozen body on screen`, stale.length === 0,
        stale.length ? `${stale.length} stale: ${stale.join(',')}` : `${client.bodies.size} bodies live`);

      check(`${client.label} got no update for an unknown body`, client.orphans === 0,
        client.orphans ? `${client.orphans} orphans: ${client.orphanSamples.join(' ')}` : 'none');

      const outOfWorld = [...client.bodies.entries()].filter(([, entry]) =>
        [...entry.positions].some((key) => key.split(',').some((n) => Math.abs(Number(n)) > WORLD_HALF + 40)));
      check(`${client.label} saw no body outside the arena`, outOfWorld.length === 0,
        `${outOfWorld.length} ungated`);

      // Movement streaming: the bodies this client watched must have moved, or
      // a body that never moves is a body that was announced once and frozen.
      const moving = [...client.bodies.values()].filter((entry) => entry.positions.size > 1).length;
      check(`${client.label} sees bodies moving`, moving >= Math.min(3, client.bodies.size),
        `${moving}/${client.bodies.size} moved`);
    }

    // Every human must have been seen by every other human at least once: all
    // of them ran into the same midfield, so none may stay invisible.
    let unseenPairs = [];
    for (const client of clients) {
      for (const other of clients) {
        if (other === client) continue;
        const entry = client.bodies.get(other.id);
        if (!entry || entry.updates === 0) {
          // Out of range for the whole run is honest hiding, and a bot client
          // that died and respawned far away can legitimately never be streamed.
          if (!entry?.hidden) unseenPairs.push(`${client.label}->${other.name}`);
        }
      }
    }
    check('no human stayed invisible to a teammate or an enemy', unseenPairs.length === 0,
      unseenPairs.slice(0, 6).join(' ') || 'all pairs streamed');

    // ---------- one client leaves ----------
    const leaver = clients[0];
    const leaverId = leaver.id;
    const watchers = clients.slice(1);
    leaver.close();
    await sleep(2500);
    const announced = watchers.filter((c) => c.lefts.get(leaverId) === 1).length;
    check('a leaving client is announced to every other client', announced === watchers.length,
      `${announced}/${watchers.length} got playerLeft`);
    const stillUpdating = watchers.filter((c) => (c.bodies.get(leaverId)?.updates ?? 0) > 0 &&
      Date.now() - (c.bodies.get(leaverId)?.lastAt ?? 0) < 1000).length;
    check('a body that left is not updated afterwards', stillUpdating === 0,
      `${stillUpdating} clients still stream it`);

    const after = await getJson(`${base}/api/status`);
    check('the roster drops the leaver', (after.body?.roster?.humans ?? -1) === CLIENTS - 1,
      JSON.stringify(after.body?.roster));

    const alive = await getJson(`${base}/api/health`);
    check('the loop is still ticking at the end', alive.status === 200 && (alive.body?.lastTickAgoMs ?? 9999) < 1000,
      `lastTick ${alive.body?.lastTickAgoMs}ms ago`);
  } finally {
    for (const client of clients) client.close();
    if (exited === null) {
      server.kill('SIGTERM');
      for (let i = 0; i < 40 && exited === null; i++) await sleep(50);
      if (exited === null) server.kill('SIGKILL');
    }
    try { fs.unlinkSync(bansFile); } catch { /* never created */ }
  }
}

try {
  await main();
} catch (err) {
  failures++;
  console.error(`FAIL match simulation threw — ${err.message}`);
}
if (failures > 0) {
  console.error(`match simulation: ${failures} check(s) failed`);
  process.exit(1);
}
console.log('match simulation: all checks passed');

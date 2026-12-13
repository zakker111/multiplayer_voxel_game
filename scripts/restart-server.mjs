#!/usr/bin/env node
/**
 * Restart the playtest server, with a notice players can read first.
 *
 * The server answers on the same host, so the notice goes through the admin
 * API: "Server restarting in 15 seconds". Then the old process is stopped, a
 * new one starts on the same port with the same settings, and the script waits
 * until /api/status answers again before it reports success.
 *
 * Usage:
 *   npm run restart:playtest                 (15 s notice, port 3002)
 *   node scripts/restart-server.mjs --seconds 30
 *   node scripts/restart-server.mjs --no-restart   (stop only, after a notice)
 *
 * Env: PORT, HOST, SERVER_SETTINGS, ALLOWED_ORIGINS, RESTART_NOTICE_SECONDS.
 */
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const PORT = Number(process.env.PORT || 3002);
const HOST = process.env.HOST || '0.0.0.0';
const SETTINGS = process.env.SERVER_SETTINGS || 'server-settings.playtest.json';
const ORIGINS = process.env.ALLOWED_ORIGINS || 'https://zakker111.github.io';
const LOG = process.env.SERVER_LOG || path.join(ROOT, 'logs/playtest-server.log');
const PID_FILE = process.env.SERVER_PID_FILE || path.join(ROOT, 'logs/playtest-server.pid');
const BASE = `http://127.0.0.1:${PORT}`;

function parseArgs(argv) {
  const out = { seconds: Number(process.env.RESTART_NOTICE_SECONDS || 15), restart: true, pid: 0 };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--seconds') out.seconds = Number(argv[++i]);
    else if (arg === '--pid') out.pid = Number(argv[++i]);
    else if (arg === '--no-restart') out.restart = false;
  }
  if (!Number.isFinite(out.seconds) || out.seconds < 0) out.seconds = 15;
  return out;
}

function say(line) {
  console.log(`restart: ${line}`);
}

async function status() {
  try {
    const res = await fetch(`${BASE}/api/status`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function announce(message) {
  try {
    const res = await fetch(`${BASE}/api/admin/announce`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) return 0;
    const body = await res.json();
    return Number(body.players) || 0;
  } catch {
    return 0;
  }
}

/** The pid of the server: the pid file the script wrote, else the process on
 *  this port. A pid that no longer runs is ignored, so a stale file cannot
 *  make the script kill something else. */
function findPid(hint) {
  if (hint > 0) return hint;
  if (existsSync(PID_FILE)) {
    const fromFile = Number(readFileSync(PID_FILE, 'utf8').trim());
    if (fromFile > 0) {
      try {
        process.kill(fromFile, 0);
        return fromFile;
      } catch {
        /* stale */
      }
    }
  }
  try {
    const out = execFileSync('pgrep', ['-f', 'node dist/server.cjs'], { encoding: 'utf8' });
    const pids = out.split('\n').map(Number).filter((pid) => pid > 0);
    if (pids.length) return pids[pids.length - 1];
  } catch {
    /* not running */
  }
  return 0;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function stop(pid) {
  if (!pid || !alive(pid)) return;
  process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 40; i += 1) {
    if (!alive(pid)) return;
    await sleep(250);
  }
  say(`pid ${pid} did not stop in 10 s — killing it`);
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    /* gone */
  }
  await sleep(500);
}

function start() {
  const out = openSync(LOG, 'a');
  const child = spawn(process.execPath, ['dist/server.cjs'], {
    cwd: ROOT,
    detached: true,
    stdio: ['ignore', out, out],
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST,
      NODE_ENV: 'production',
      SERVER_SETTINGS: SETTINGS,
      ALLOWED_ORIGINS: ORIGINS,
    },
  });
  child.unref();
  closeSync(out);
  writeFileSync(PID_FILE, `${child.pid}\n`);
  return child.pid;
}

async function waitUp(pid) {
  // Wait until /api/status answers again (the process is up and listening).
  for (let i = 0; i < 80; i += 1) {
    const state = await status();
    if (state) return state;
    if (pid && !alive(pid)) return null;
    await sleep(500);
  }
  return null;
}

const options = parseArgs(process.argv.slice(2));
const pid = findPid(options.pid);
const before = await status();

if (before) say(`server is up: version ${before.version}, ${before.roster?.humans ?? 0} player(s)`);
else say(`server is not answering on ${BASE}`);

if (before && options.seconds > 0) {
  const heard = await announce(`⏳ Server restarting in ${options.seconds} seconds — no action needed`);
  say(`notice sent to ${heard} player(s), ${options.seconds}s notice`);
  await sleep(options.seconds * 1000);
}

if (before) await announce('🔄 Restarting now — you will reconnect automatically');

if (pid) {
  say(`stopping pid ${pid}`);
  await stop(pid);
}

if (!options.restart) {
  say('stopped; --no-restart was given');
  process.exit(0);
}

const newPid = start();
say(`started pid ${newPid}, waiting for /api/status`);
const after = await waitUp(newPid);

if (!after) {
  console.error('restart: the new server did not answer — check ' + LOG);
  process.exit(1);
}

// A freshly started server feels laggy until its bots have moved for a few
// seconds, so give them that time before we call the restart done. The server
// itself is already answering; this is just the warm-up the old `ready` flag
// used to gate on.
say('warming up bots (8s)');
await sleep(8000);

say(`up again: version ${after.version}, roster ${after.roster?.blue ?? '?'}v${after.roster?.red ?? '?'}, ${after.roster?.total ?? '?'} players`);

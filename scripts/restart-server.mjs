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
 *   npm run restart:playtest                 (15 s notice, port from settings/3360)
 *   node scripts/restart-server.mjs --seconds 30
 *   node scripts/restart-server.mjs --no-restart   (stop only, after a notice)
 *
 * Env: PORT, PLAYTEST1_PORT, HOST, SERVER_SETTINGS, PLAYTEST1_SETTINGS,
 *      ALLOWED_ORIGINS, RESTART_NOTICE_SECONDS, SERVER_LOG, SERVER_PID_FILE,
 *      PLAYTEST1_PID_FILE.
 */
import { execFileSync, spawn } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import path from 'node:path';
import { waitForActiveBots } from './wait-for-active-bots.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const SETTINGS = process.env.SERVER_SETTINGS || process.env.PLAYTEST1_SETTINGS || 'server-settings.playtest.json';
const SETTINGS_PATH = path.resolve(ROOT, SETTINGS);
let settings = {};
try {
  settings = JSON.parse(readFileSync(SETTINGS_PATH, 'utf8'));
} catch {
  // Missing settings still lets an explicit port or the playtest default work.
}
const PORT = Number(process.env.PORT || process.env.PLAYTEST1_PORT || settings.port || 3360);
if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error(`restart: invalid port "${process.env.PORT || process.env.PLAYTEST1_PORT || settings.port}"`);
  process.exit(2);
}
const HOST = process.env.HOST || '0.0.0.0';
const ORIGINS = process.env.ALLOWED_ORIGINS || 'https://zakker111.github.io';
const LOG = process.env.SERVER_LOG || path.join(ROOT, 'logs/playtest-server.log');
const PID_FILE = process.env.SERVER_PID_FILE || path.join(ROOT, 'logs/playtest-server.pid');
const SUPERVISOR_PID_FILE = process.env.PLAYTEST1_PID_FILE || path.join(ROOT, 'logs/playtest1-supervisor.pid');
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

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === 'EPERM';
  }
}

/** The command line of a process, or '' when it cannot be read. */
function commandOf(pid) {
  if (!alive(pid)) return '';
  if (process.platform === 'linux') {
    try {
      return readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim();
    } catch {
      return '';
    }
  }
  if (process.platform === 'win32') {
    try {
      const out = execFileSync('powershell.exe', [
        '-NoProfile', '-NonInteractive', '-Command',
        `(Get-CimInstance Win32_Process -Filter "ProcessId=${pid}").CommandLine`,
      ], { encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'] });
      return out.trim();
    } catch {
      return '';
    }
  }
  try {
    return execFileSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' }).trim();
  } catch {
    return '';
  }
}

function isServerCommand(command) {
  return /dist[\\/]server\.cjs(?:[\s"']|$)/i.test(String(command));
}

function isServerPid(pid) {
  return pid > 0 && alive(pid) && isServerCommand(commandOf(pid));
}

function isSupervisorCommand(command) {
  return /supervise-playtest\.mjs(?:[\s"']|$)/i.test(String(command));
}

/** A live supervisor pid, or 0. The supervisor restarts its own server child,
 *  so starting a second server beside it would collide on the port. */
function findSupervisorPid() {
  const candidates = [];
  if (existsSync(SUPERVISOR_PID_FILE)) {
    const fromFile = Number(readFileSync(SUPERVISOR_PID_FILE, 'utf8').trim());
    if (fromFile > 0) candidates.push(fromFile);
  }
  if (process.platform !== 'win32') {
    try {
      const out = execFileSync('pgrep', ['-f', 'supervise-playtest.mjs'], { encoding: 'utf8' });
      for (const line of out.split('\n')) {
        const pid = Number(line.trim());
        if (pid > 0) candidates.push(pid);
      }
    } catch {
      /* not running */
    }
  }
  for (const pid of candidates) {
    if (pid !== process.pid && alive(pid) && isSupervisorCommand(commandOf(pid))) return pid;
  }
  return 0;
}

/** Pid listening on PORT (unix lsof/ss, Windows netstat), or 0. */
function pidOnPort() {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8' });
      for (const line of out.split('\n')) {
        const cols = line.trim().split(/\s+/);
        if (cols.length >= 5 && /LISTENING/i.test(cols[3]) && cols[1].endsWith(`:${PORT}`)) {
          const pid = Number(cols[4]);
          if (isServerPid(pid)) return pid;
        }
      }
      return 0;
    }
    try {
      const out = execFileSync('lsof', ['-nP', `-iTCP:${PORT}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      for (const line of out.split('\n')) {
        const pid = Number(line.trim());
        if (isServerPid(pid)) return pid;
      }
    } catch {
      /* lsof missing or nothing listening */
    }
    try {
      const out = execFileSync('ss', ['-ltnp', `sport = :${PORT}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      for (const match of out.matchAll(/pid=(\d+)/g)) {
        const pid = Number(match[1]);
        if (isServerPid(pid)) return pid;
      }
    } catch {
      /* ss missing */
    }
  } catch {
    /* probe failed */
  }
  return 0;
}

/** The pid of the game server: the hint, our pid file, or the listener on the
 *  playtest port. Every candidate is checked against its command line so a
 *  stale file or a reused pid can never make the script kill something else. */
function findPid(hint) {
  if (hint > 0) {
    if (isServerPid(hint)) return hint;
    say(`pid ${hint} is not a dist/server.cjs process — ignoring it`);
  }
  if (existsSync(PID_FILE)) {
    const fromFile = Number(readFileSync(PID_FILE, 'utf8').trim());
    if (isServerPid(fromFile)) return fromFile;
  }
  const fromPort = pidOnPort();
  if (fromPort) return fromPort;
  if (process.platform !== 'win32') {
    try {
      const out = execFileSync('pgrep', ['-f', 'dist/server.cjs'], { encoding: 'utf8' });
      const pids = out.split('\n').map(Number).filter((pid) => pid > 0 && isServerPid(pid));
      // Prefer a server started with our settings/port when several exist.
      if (pids.length === 1) return pids[0];
    } catch {
      /* not running */
    }
  }
  return 0;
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
  // Wait until /api/status answers with every bot active. Active means the
  // bot is alive and the game loop has updated it, so a fresh server is not
  // called "up" while its bots are only spawned and have not run yet.
  return await waitForActiveBots({
    getStatus: status,
    pid,
    isAlive: alive,
    attempts: 80,
    pollMs: 500,
  });
}

const options = parseArgs(process.argv.slice(2));
const pid = findPid(options.pid);
const supervisorPid = findSupervisorPid();
const before = await status();

if (before) say(`server is up: version ${before.version}, ${before.roster?.humans ?? 0} player(s)`);
else say(`server is not answering on ${BASE}`);
if (supervisorPid) say(`supervisor is running (pid ${supervisorPid})`);

// Answering but no verified server pid: never start a second listener on the
// playtest port. The user can stop the unknown process and run this again.
if (before && !pid && !supervisorPid) {
  console.error(`restart: something answers on ${BASE} but no dist/server.cjs pid was found; refusing to start a duplicate`);
  process.exit(1);
}

if (supervisorPid && !options.restart) {
  console.error(`restart: supervisor pid ${supervisorPid} restarts the server automatically; stop the supervisor first to leave it stopped`);
  process.exit(1);
}

// The supervisor owns a child we could not identify: stopping nothing and
// polling status would report the old server as a successful restart.
if (supervisorPid && before && !pid) {
  console.error(`restart: supervisor pid ${supervisorPid} is running but the server pid could not be verified; refusing to report a false restart`);
  process.exit(1);
}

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

if (supervisorPid) {
  // The supervisor owns the child and starts a fresh one after it exits.
  // Starting our own here would race it for the port.
  say('waiting for the supervisor to start a new server');
  const after = await waitForActiveBots({
    getStatus: status,
    attempts: 80,
    pollMs: 500,
  });
  if (!after) {
    console.error('restart: the supervisor did not bring up a ready server with active bots');
    process.exit(1);
  }
  say(`up again: version ${after.version}, roster ${after.roster?.blue ?? '?'}v${after.roster?.red ?? '?'}, ${after.roster?.total ?? '?'} players`);
} else {
  const newPid = start();
  say(`started pid ${newPid}, waiting for /api/status`);
  const after = await waitUp(newPid);

  if (!after) {
    console.error('restart: the new server did not become ready with active bots — check ' + LOG);
    process.exit(1);
  }

  say(`up again: version ${after.version}, roster ${after.roster?.blue ?? '?'}v${after.roster?.red ?? '?'}, ${after.roster?.total ?? '?'} players`);
}

#!/usr/bin/env node
/**
 * Keep the lobby's tunnel entry on the address the tunnel answers on now.
 *
 * A free localhost.run tunnel gets a new hostname each time it reconnects, so
 * public/servers.json goes stale and players see an offline row. This script
 * reads the newest hostname from the tunnel log, checks that it answers, and
 * commits the change. `--restart` starts a new tunnel when none answers.
 *
 * Usage: node scripts/tunnel-links.mjs [--dry-run] [--restart] [--quiet]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

/** The lobby name of the tunnel server entry. */
export const TUNNEL_NAME = 'playtest_0';
export const SERVER_LIST = 'public/servers.json';
export const DIST_LIST = 'dist/servers.json';
const HOST_PATTERN = /https:\/\/[a-z0-9.-]*[a-z0-9]\.(?:app\.lhr\.life|trycloudflare\.com|serveousercontent\.com|pinggy-free\.link|pinggy\.net)/g;
const DEFAULT_LOGS = [
  'logs/tunnel-auto.log',
  'logs/serveo.log',
  'logs/pinggy.log',
  'logs/tunnel3.log',
  'logs/tunnel2.log',
  'logs/tunnel-lhr.log',
];
const HEALTH_TIMEOUT_MS = 8000;

/** Every hostname in a log, newest last. */
export function hostnamesOf(text) {
  return String(text).match(HOST_PATTERN) ?? [];
}

/** The newest hostname across the given logs, newest log first. */
export function candidatesFromLogs(files) {
  const found = [];
  for (const file of files) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const url of hostnamesOf(text).reverse()) found.push(url);
  }
  return [...new Set(found)];
}

/** The websocket form the lobby needs: https://host -> wss://host. */
export function websocketUrlOf(url) {
  return `wss:${String(url).replace(/^https:/, '')}`;
}

/**
 * servers.json text with the tunnel entry set to `url`; null when it already
 * matches. A list without the entry gets one added, so a rewrite that dropped
 * it does not leave players without the tunnel server.
 */
export function withTunnelUrl(text, url) {
  let list;
  try {
    list = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const wanted = websocketUrlOf(url);
  const entry = list.find((item) => item && item.name === TUNNEL_NAME);
  if (!entry) {
    list.push({ name: TUNNEL_NAME, url: wanted });
    return `${JSON.stringify(list, null, 2)}\n`;
  }
  if (entry.url === wanted) return null;
  entry.url = wanted;
  return `${JSON.stringify(list, null, 2)}\n`;
}

async function healthy(url) {
  try {
    const res = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * True when one `ps` command line is a tunnel. It must be the program itself,
 * not a shell that mentions it, or a dead tunnel never comes back.
 */
export function isTunnelCommand(args) {
  return /^(?:\S*\/)?ssh(\.exe)?\s/.test(String(args).trim())
    && /:localhost:3002\b/.test(args)
    && /serveo|pinggy|localhost\.run/.test(args);
}

/**
 * True when the `ps` listing holds an ssh process that forwards port 3002.
 * Only an ssh process counts: a shell, a log reader or this script's own
 * command line can mention the forward rule without being a tunnel, and
 * counting those blocked every restart.
 */
export function tunnelProcessFromPs(text, ignore = []) {
  const skip = new Set(ignore.map(String));
  for (const line of String(text).split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(.*)$/);
    if (!match || skip.has(match[1])) continue;
    const args = match[2];
    if (isTunnelCommand(args)) return true;
  }
  return false;
}

/** True when an ssh process already forwards port 3002 through localhost.run. */
export function tunnelProcessRunning() {
  try {
    const text = execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' });
    return tunnelProcessFromPs(text, [process.pid, process.ppid]);
  } catch {
    return false;
  }
}

/**
 * Stop every tunnel process. A free tunnel can expire while its ssh process
 * stays alive, and the running-process guard would then block every restart.
 */
export function killTunnelProcesses() {
  let text;
  try {
    text = execFileSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' });
  } catch {
    return 0;
  }
  const skip = new Set([String(process.pid), String(process.ppid)]);
  let killed = 0;
  for (const line of text.split('\n')) {
    const match = line.trim().match(/^(\d+)\s+(.*)$/);
    if (!match || skip.has(match[1]) || !isTunnelCommand(match[2])) continue;
    try {
      process.kill(Number(match[1]), 'SIGKILL');
      killed += 1;
    } catch {
      // already gone
    }
  }
  return killed;
}

/**
 * Start a tunnel and return the hostname it printed, or ''. Serveo is used
 * because its free link carries both the game's WebSocket frames and a plain
 * JSON answer a browser may read. localhost.run slowed down and dropped the
 * frames, Pinggy puts a warning page in front of every request, and
 * Cloudflare's edge port is blocked from this machine.
 */
async function restartTunnel(quiet) {
  // A dead game server makes every tunnel answer 502, and the caller clears
  // stale tunnel processes first, so this starts exactly one new tunnel.
  const log = 'logs/tunnel-auto.log';
  fs.mkdirSync('logs', { recursive: true });
  const out = fs.openSync(log, 'a');
  const port = process.env.PLAYTEST_PORT ?? '3002';
  const child = spawn(
    'ssh',
    ['-o', 'StrictHostKeyChecking=no', '-o', 'ServerAliveInterval=30',
      '-o', 'ExitOnForwardFailure=yes', '-R', '80:localhost:' + port, 'serveo.net'],
    { detached: true, stdio: ['ignore', out, out] },
  );
  child.unref();
  for (let i = 0; i < 30; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const urls = hostnamesOf(fs.readFileSync(log, 'utf8'));
    const last = urls[urls.length - 1];
    if (last && (await healthy(last))) {
      if (!quiet) console.log(`tunnel-links: started tunnel ${last}`);
      return last;
    }
  }
  if (!quiet) console.error('tunnel-links: the new tunnel did not answer');
  return '';
}

function git(args) {
  const key = path.join(process.env.HOME ?? '', '.ssh', 'voxel_push');
  const env = { ...process.env };
  if (fs.existsSync(key)) env.GIT_SSH_COMMAND = `ssh -i ${key} -o IdentitiesOnly=yes`;
  return execFileSync('git', args, { env, encoding: 'utf8' }).trim();
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const quiet = args.has('--quiet');
  const dryRun = args.has('--dry-run');
  const say = (line) => { if (!quiet) console.log(`tunnel-links: ${line}`); };

  let live = '';
  for (const url of candidatesFromLogs(DEFAULT_LOGS)) {
    if (await healthy(url)) { live = url; break; }
  }
  if (!live && args.has('--restart')) {
    const stopped = killTunnelProcesses();
    if (stopped && !quiet) console.error(`tunnel-links: stopped ${stopped} dead tunnel process(es)`);
    live = await restartTunnel(quiet);
  }
  if (!live) {
    console.error('tunnel-links: no tunnel answers; run with --restart to start one');
    process.exitCode = 1;
    return;
  }

  const text = fs.readFileSync(SERVER_LIST, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    console.error(`tunnel-links: ${SERVER_LIST} is not valid JSON, not touching it`);
    process.exitCode = 1;
    return;
  }
  if (!Array.isArray(parsed)) {
    console.error(`tunnel-links: ${SERVER_LIST} is not a list, not touching it`);
    process.exitCode = 1;
    return;
  }
  const next = withTunnelUrl(text, live);
  if (!next) { say(`${live} is already in ${SERVER_LIST}`); return; }
  if (dryRun) { say(`would publish ${live}`); return; }

  fs.writeFileSync(SERVER_LIST, next);
  try {
    fs.writeFileSync(DIST_LIST, next);
  } catch {
    // dist/ is optional: a machine that only serves the static build has it.
  }
  say(`published ${live}`);
  git(['add', SERVER_LIST]);
  git(['commit', '-m', `Point the tunnel test server at ${live}\n\n🤖 Generated with Codebuff\nCo-Authored-By: Codebuff <noreply@codebuff.com>`]);
  try {
    git(['push', 'origin', 'main']);
  } catch {
    // Someone else pushed first: replay our one commit on top, then push again.
    git(['pull', '--rebase', '--autostash', 'origin', 'main']);
    git(['push', 'origin', 'main']);
  }
  say('pushed');
}

const runDirectly = process.argv[1]
  && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (runDirectly) {
  main().catch((error) => {
    console.error(`tunnel-links: ${error.message}`);
    process.exitCode = 1;
  });
}

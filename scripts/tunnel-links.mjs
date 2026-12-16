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
import { deliver, messageFor, notifyConfig } from './notify.mjs';

/** The lobby name of the tunnel server entry. */
export const TUNNEL_NAME = 'playtest_0';
/** The public laptop server. Its row is never adopted as the tunnel row. */
export const PUBLIC_NAME = 'playtest_1';
const TUNNEL_HOST = /(?:app\.lhr\.life|trycloudflare\.com|serveousercontent\.com|pinggy-free\.link|pinggy\.net|localhost\.run)$/i;

/** True for an address that a free tunnel hands out. */
export function isTunnelHost(url) {
  try {
    const host = new URL(String(url).replace(/^ws/i, 'http')).hostname;
    return TUNNEL_HOST.test(host);
  } catch {
    return false;
  }
}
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
/** Where the per-server down timers live between one-minute runs. */
export const HEALTH_STATE = 'logs/server-health.json';
/** The published health file the links page reads. */
export const HEALTH_FILE = 'public/health.json';
const DIST_HEALTH_FILE = 'dist/health.json';
/** A server must be down this long before it is called out. */
export const DEFAULT_ALERT_SECONDS = Number(process.env.ALERT_AFTER_MINUTES ?? 3) * 60;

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
  let index = list.findIndex((item) => item && item.name === TUNNEL_NAME);
  if (index < 0) {
    // An older copy of refresh-links.mjs wrote the tunnel under another name
    // (playtest1). Adopt that row instead of adding a second tunnel row that
    // would sit offline for ever.
    index = list.findIndex((item) => item && item.name !== PUBLIC_NAME && isTunnelHost(item.url));
  }
  if (index < 0) {
    list.push({ name: TUNNEL_NAME, url: wanted });
    return `${JSON.stringify(list, null, 2)}\n`;
  }
  const entry = list[index];
  if (entry.name === TUNNEL_NAME && entry.url === wanted) return null;
  list[index] = { ...entry, name: TUNNEL_NAME, url: wanted };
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
export function isTunnelCommand(args, port = process.env.PLAYTEST_PORT ?? '3002') {
  return /^(?:\S*\/)?ssh(\.exe)?\s/.test(String(args).trim())
    && new RegExp(`:localhost:${port}\\b`).test(args)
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
 * Compare this run's checks with the last one and describe what changed.
 * `checks` is one `{ name, url, online }` per advertised server. A server that
 * has been down for `alertSeconds` raises one `down` event and stays flagged
 * until it answers again, which raises one `recovered` event. The returned
 * `state` is what the next run compares against.
 */
export function updateHealth(previous, checks, nowMs, alertSeconds) {
  const state = {};
  const servers = [];
  const events = [];
  for (const check of checks) {
    const prior = previous && previous[check.name] ? previous[check.name] : null;
    const downSince = check.online ? null : (prior?.downSince ?? nowMs);
    const downSeconds = downSince === null ? 0 : Math.max(0, Math.round((nowMs - downSince) / 1000));
    const alert = !check.online && downSeconds >= alertSeconds;
    const alerted = alert ? Boolean(prior?.alerted) : false;
    state[check.name] = {
      online: check.online,
      downSince,
      alerted,
    };
    servers.push({ name: check.name, url: check.url, online: check.online, downSeconds, alert });
    if (alert && !alerted) {
      state[check.name].alerted = true;
      events.push({ kind: 'down', name: check.name, downSeconds });
    }
    if (check.online && prior && prior.downSince !== null && prior.downSince !== undefined) {
      events.push({
        kind: 'recovered',
        name: check.name,
        downSeconds: Math.max(0, Math.round((nowMs - prior.downSince) / 1000)),
      });
    }
  }
  return { state, servers, events };
}

/** One line per event, in the words the log and the health file use. */
export function describeEvent(event) {
  const minutes = Math.max(1, Math.round(event.downSeconds / 60));
  const plural = minutes === 1 ? 'minute' : 'minutes';
  return event.kind === 'down'
    ? `ALERT: ${event.name} has not answered for ${minutes} ${plural}`
    : `RECOVERED: ${event.name} answers again after ${minutes} ${plural}`;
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

/** Ask every advertised server for /api/status; ws:// entries are asked over http. */
async function probeServers(list) {
  const checks = [];
  for (const entry of list) {
    if (!entry || typeof entry.url !== 'string') continue;
    const url = entry.url.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
    checks.push({ name: String(entry.name ?? url), url, online: await healthy(url) });
  }
  return checks;
}

function readHealthState() {
  try {
    return JSON.parse(fs.readFileSync(HEALTH_STATE, 'utf8'));
  } catch {
    return {};
  }
}

/**
 * Watch every advertised server and publish what it found. The timer state is
 * local (logs/), the result is public (public/health.json), so the links page
 * can name a server that has been down for minutes without opening the log.
 */
async function checkHealth({ quiet, dryRun, list, alertSeconds }) {
  const checks = await probeServers(list);
  if (checks.length === 0) return;
  const previous = readHealthState();
  const { state, servers, events } = updateHealth(previous, checks, Date.now(), alertSeconds);
  for (const event of events) console.error(describeEvent(event));

  // The same lines go to the owner's phone. This also runs with no event, so a
  // message held for quiet hours leaves at the first check after they end.
  try {
    const messages = events.map((event) => messageFor(event, describeEvent(event)));
    const result = await deliver(messages, { config: notifyConfig(), dryRun });
    if (result.quiet) console.error(`tunnel-links: quiet hours; ${result.held} message(s) held`);
    else if (result.skipped) console.error(`tunnel-links: phone message skipped (${result.skipped})`);
    else if (result.sent) console.error(`tunnel-links: sent ${result.sent} phone message(s)`);
  } catch (error) {
    console.error(`tunnel-links: phone message failed: ${error.message}`);
  }

  const body = JSON.stringify(
    { changedAt: new Date().toISOString(), alertSeconds, servers },
    null,
    2,
  ) + '\n';
  const changed = (() => {
    try {
      const before = JSON.parse(fs.readFileSync(HEALTH_FILE, 'utf8'));
      return JSON.stringify(before.servers) !== JSON.stringify(servers)
        || before.alertSeconds !== alertSeconds;
    } catch {
      return true;
    }
  })();
  if (!dryRun) {
    fs.mkdirSync('logs', { recursive: true });
    fs.writeFileSync(HEALTH_STATE, JSON.stringify(state, null, 2) + '\n');
    if (changed) {
      fs.writeFileSync(HEALTH_FILE, body);
      try {
        fs.writeFileSync(DIST_HEALTH_FILE, body);
      } catch {
        // dist/ is optional
      }
      if (!quiet) console.log('tunnel-links: server health changed, publishing it');
      git(['add', HEALTH_FILE]);
      try {
        git(['commit', '-m', `Publish server health ${new Date().toISOString()}`]);
      } catch {
        // Nothing staged: a second run (the loop plus a manual one) already
        // published these bytes. That is not an error.
      }
      try {
        git(['push', 'origin', 'main']);
      } catch {
        try {
          git(['pull', '--rebase', '--autostash', 'origin', 'main']);
          git(['push', 'origin', 'main']);
        } catch (retryError) {
          try { git(['rebase', '--abort']); } catch { /* no rebase in progress */ }
          throw retryError;
        }
      }
    }
  }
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
  const alertMinutes = Number(process.env.ALERT_AFTER_MINUTES ?? 3);
  const alertSeconds = (Number.isFinite(alertMinutes) && alertMinutes >= 0 ? alertMinutes : 3) * 60;

  let live = '';
  for (const url of candidatesFromLogs(DEFAULT_LOGS)) {
    if (await healthy(url)) { live = url; break; }
  }
  if (!live && args.has('--restart')) {
    const stopped = killTunnelProcesses();
    if (stopped && !quiet) console.error(`tunnel-links: stopped ${stopped} dead tunnel process(es)`);
    live = await restartTunnel(quiet);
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

  if (!live) {
    // The health check below still runs: an entry nobody answers is what the
    // owner must hear about.
    console.error('tunnel-links: no tunnel answers; run with --restart to start one');
    process.exitCode = 1;
  } else {
    const next = withTunnelUrl(text, live);
    if (!next) {
      say(`${live} is already in ${SERVER_LIST}`);
    } else if (dryRun) {
      say(`would publish ${live}`);
    } else {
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
        try {
          git(['pull', '--rebase', '--autostash', 'origin', 'main']);
          git(['push', 'origin', 'main']);
        } catch (retryError) {
          try { git(['rebase', '--abort']); } catch { /* no rebase in progress */ }
          throw retryError;
        }
      }
      say('pushed');
    }
  }

  let list = parsed;
  try {
    list = JSON.parse(fs.readFileSync(SERVER_LIST, 'utf8'));
  } catch {
    // Keep the list read above.
  }
  await checkHealth({ quiet, dryRun, list, alertSeconds });
}

const runDirectly = process.argv[1]
  && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (runDirectly) {
  main().catch((error) => {
    console.error(`tunnel-links: ${error.message}`);
    process.exitCode = 1;
  });
}

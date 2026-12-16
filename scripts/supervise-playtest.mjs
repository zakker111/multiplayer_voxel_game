#!/usr/bin/env node
/**
 * Keep the laptop playtest server (`playtest_1`) up without hand starts.
 *
 * The supervisor owns two child processes:
 *   - the game server: `node dist/server.cjs` with server-settings.playtest.json
 *   - a Cloudflare tunnel: `cloudflared tunnel --no-autoupdate run <name>` for
 *     the fixed `play.voxel.<domain>` host when tunnel.config.json has a
 *     `domain`, or `cloudflared tunnel --url http://127.0.0.1:<port>` while it
 *     is empty.
 *
 * It waits for `/api/status` to report the bots active before it calls the
 * server ready, starts the tunnel after that, and publishes the tunnel URL
 * into public/servers.json (and pushes it) so the lobby can find the laptop
 * after every boot or tunnel restart. A named tunnel publishes the same fixed
 * `wss://play.voxel.<domain>` address on every boot; a quick tunnel publishes
 * each new hostname.
 *
 * Restarts:
 *   - a child that exits is started again after a short backoff;
 *   - a live server that fails `/api/health` gets an announcement first, then
 *     a restart after the notice delay;
 *   - a tunnel that stops answering is restarted; its URL is published again
 *     only when it differs (a quick tunnel's new hostname).
 *
 * Usage:
 *   node scripts/supervise-playtest.mjs
 *   npm run supervise:playtest1
 *
 * Env: PLAYTEST1_SETTINGS, PLAYTEST1_PORT, ALLOWED_ORIGINS, CLOUDFLARED,
 *      RESTART_NOTICE_SECONDS, PLAYTEST1_NO_TUNNEL, PLAYTEST1_PUBLISH,
 *      TUNNEL_CONFIG, PLAYTEST1_TUNNEL_CONFIG, PLAYTEST1_TUNNEL_NAME.
 */
import { spawn, execFileSync } from 'node:child_process';
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  statSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { rosterReady } from './wait-for-active-bots.mjs';
import { pidAlive } from './process-check.mjs';
import { playtestTunnelUrl, readTunnelConfig, tunnelHosts } from './tunnel-config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The lobby entry this supervisor keeps current. */
export const SERVER_NAME = 'playtest_1';
/** Default named Cloudflare tunnel that carries the play.voxel.<domain> host. */
export const TUNNEL_NAME = 'voxel';
const SERVER_LIST = 'public/servers.json';
const TUNNEL_URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/gi;
const READY_TIMEOUT_MS = 90_000;
const SERVER_FAIL_THRESHOLD = 3;
const TUNNEL_PROBE_MS = 3_000;
const TUNNEL_READY_TIMEOUT_MS = 120_000;
const TUNNEL_CHECK_MS = 30_000;
const TUNNEL_FAIL_THRESHOLD = 3;
const PUBLISH_RETRY_MS = 60_000;
const STABLE_MS = 60_000;

/** The last Cloudflare quick-tunnel URL in a log or output chunk. */
export function tunnelUrlFromText(text) {
  const found = String(text ?? '').match(TUNNEL_URL_PATTERN);
  return found && found.length ? found[found.length - 1].toLowerCase() : null;
}

/** What the game speaks: the tunnel's TLS origin as a WebSocket URL. */
export function serverUrlOf(tunnelUrl) {
  return `wss:${String(tunnelUrl).replace(/^https:/i, '')}`;
}

/**
 * Set one lobby entry to `wsUrl`. Returns `{ text, changed }`, or null when
 * the file is not a JSON list. Other entries and their order are kept.
 */
export function withServerUrl(text, wsUrl, name = SERVER_NAME) {
  let list;
  try {
    list = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(list)) return null;
  const index = list.findIndex((item) => item && item.name === name);
  if (index !== -1 && list[index].url === wsUrl) return { text, changed: false };
  if (index === -1) list.push({ name, url: wsUrl });
  else list[index] = { ...list[index], url: wsUrl };
  return { text: `${JSON.stringify(list, null, 2)}\n`, changed: true };
}

/**
 * Tunnel settings for playtest_1: a filled `domain` in tunnel.config.json
 * selects the fixed named tunnel (`play.voxel.<domain>`); an empty domain or a
 * missing config file keeps the quick-tunnel fallback.
 */
export function playtestTunnelSettings({ configPath = '', env = process.env } = {}) {
  const file = configPath || env.PLAYTEST1_TUNNEL_CONFIG || env.TUNNEL_CONFIG || '';
  let config = { domain: '' };
  try {
    config = readTunnelConfig(file || undefined);
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  const { playHost } = tunnelHosts(config.domain);
  return {
    domain: config.domain,
    playHost,
    fixedUrl: playHost ? playtestTunnelUrl(config.domain) : '',
    name: env.PLAYTEST1_TUNNEL_NAME || TUNNEL_NAME,
  };
}

/** Wait before a restart: 2 s, 4 s, 8 s, 16 s, then 30 s at most. */
export function restartDelayMs(failures, baseMs = 2000, maxMs = 30000) {
  const n = Math.max(1, Math.floor(Number(failures) || 1));
  return Math.min(maxMs, baseMs * 2 ** Math.min(n - 1, 10));
}

/** Find cloudflared in a custom location or on PATH. */
function findOnPath(command, env = process.env) {
  const pathValue = env.PATH || env.Path || '';
  const exts = process.platform === 'win32'
    ? String(env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';')
    : [''];
  for (const dir of pathValue.split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const suffix = ext && !command.toLowerCase().endsWith(ext.toLowerCase()) ? ext : '';
      const file = path.join(dir, command + suffix);
      try {
        if (statSync(file).isFile()) return file;
      } catch {
        /* keep looking */
      }
    }
  }
  return '';
}

/** The cloudflared binary to run, or the bare name when none was found. */
export function resolveCloudflared(root, env = process.env) {
  if (env.CLOUDFLARED) return env.CLOUDFLARED;
  const exe = process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared';
  const candidates = [
    path.join(root, exe),
    path.join(root, '.tools', exe),
  ];
  if (process.platform === 'win32') {
    if (env.LOCALAPPDATA) candidates.push(path.join(env.LOCALAPPDATA, 'cloudflared', exe));
    if (env.ProgramFiles) candidates.push(path.join(env.ProgramFiles, 'cloudflared', exe));
    if (env['ProgramFiles(x86)']) candidates.push(path.join(env['ProgramFiles(x86)'], 'cloudflared', exe));
    if (env.USERPROFILE) candidates.push(path.join(env.USERPROFILE, 'cloudflared.exe'));
    candidates.push('C:\\cloudflared\\cloudflared.exe');
  } else {
    candidates.push(
      path.join(os.homedir(), '.local', 'bin', 'cloudflared'),
      '/usr/local/bin/cloudflared',
      '/opt/homebrew/bin/cloudflared',
    );
  }
  for (const candidate of candidates) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      /* keep looking */
    }
  }
  return findOnPath(exe, env) || exe;
}

function envNumber(name, fallback, min = 0) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

function loadConfig() {
  const settingsPath = path.resolve(
    ROOT,
    process.env.PLAYTEST1_SETTINGS || 'server-settings.playtest.json',
  );
  let settings;
  try {
    settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
  } catch (error) {
    throw new Error(`cannot read ${settingsPath}: ${error.message}`);
  }
  const port = Number(process.env.PLAYTEST1_PORT || settings.port || 3360);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`invalid port "${process.env.PLAYTEST1_PORT || settings.port}"`);
  }

  const logsDir = path.join(ROOT, 'logs');
  const serverLog = process.env.PLAYTEST1_SERVER_LOG || path.join(logsDir, 'playtest1-server.log');
  const tunnelLog = process.env.PLAYTEST1_TUNNEL_LOG || path.join(logsDir, 'tunnel-playtest1.log');
  const supervisorLog = process.env.PLAYTEST1_SUPERVISOR_LOG || path.join(logsDir, 'playtest1-supervisor.log');
  const pidFile = process.env.PLAYTEST1_PID_FILE || path.join(logsDir, 'playtest1-supervisor.pid');
  for (const file of [serverLog, tunnelLog, supervisorLog, pidFile]) {
    mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  }

  let gitSshKey = process.env.PLAYTEST1_GIT_SSH_KEY || '';
  if (!gitSshKey) {
    const candidate = path.join(os.homedir(), '.ssh', 'voxel_push');
    if (existsSync(candidate)) gitSshKey = candidate;
  }

  let tunnel;
  try {
    tunnel = playtestTunnelSettings({ env: process.env });
  } catch (error) {
    throw new Error(`cannot read tunnel config: ${error.message}`);
  }

  return {
    root: ROOT,
    port,
    settingsPath,
    host: '0.0.0.0',
    origins: process.env.ALLOWED_ORIGINS || 'https://zakker111.github.io',
    intervalMs: Math.max(250, envNumber('PLAYTEST1_INTERVAL_MS', 5000)),
    readyPollMs: Math.max(100, envNumber('PLAYTEST1_READY_POLL_MS', 500)),
    tunnelReadyTimeoutMs: Math.max(100, envNumber('PLAYTEST1_TUNNEL_READY_TIMEOUT_MS', TUNNEL_READY_TIMEOUT_MS)),
    noticeSeconds: envNumber('RESTART_NOTICE_SECONDS', 15),
    serverBundle: path.join(ROOT, 'dist', 'server.cjs'),
    serverLog,
    tunnelLog,
    supervisorLog,
    pidFile,
    cloudflared: resolveCloudflared(ROOT, process.env),
    tunnelName: tunnel.name,
    tunnelHost: tunnel.playHost,
    tunnelFixedUrl: tunnel.fixedUrl,
    git: process.env.PLAYTEST1_GIT || 'git',
    gitSshKey,
    publish: process.env.PLAYTEST1_PUBLISH !== '0',
    noTunnel: process.env.PLAYTEST1_NO_TUNNEL === '1',
  };
}

function releaseLock(pidFile) {
  try {
    if (Number(readFileSync(pidFile, 'utf8').trim()) === process.pid) unlinkSync(pidFile);
  } catch {
    /* already gone */
  }
}

function acquireLock(pidFile, say) {
  try {
    if (existsSync(pidFile)) {
      const pid = Number(readFileSync(pidFile, 'utf8').trim());
      if (Number.isInteger(pid) && pid > 0 && pid !== process.pid && pidAlive(pid)) {
        say(`another supervisor is already running (pid ${pid}); exiting`);
        return false;
      }
    }
    writeFileSync(pidFile, `${process.pid}\n`);
  } catch (error) {
    say(`cannot write lock file ${pidFile}: ${error.message}`);
    return false;
  }
  process.on('exit', () => releaseLock(pidFile));
  return true;
}

async function getJson(url, timeoutMs) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function healthOk(baseUrl, timeoutMs) {
  try {
    const res = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(timeoutMs) });
    await res.body?.cancel();
    return res.ok;
  } catch {
    return false;
  }
}

function gitOutput(error) {
  const stderr = error?.stderr ? String(error.stderr).trim() : '';
  if (stderr) return stderr.split(/\r?\n/).filter(Boolean).slice(-1)[0];
  return error?.message || String(error);
}

function runGit(cfg, args) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', LANG: 'C' };
  if (cfg.gitSshKey) {
    env.GIT_SSH_COMMAND = `ssh -i "${cfg.gitSshKey.replace(/\\/g, '/')}" -o IdentitiesOnly=yes -o BatchMode=yes`;
  }
  return execFileSync(cfg.git, args, {
    cwd: cfg.root,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 15000,
  });
}

/** True while a merge, rebase, cherry-pick or revert is in progress in the repo. */
function gitOperationInProgress(cfg) {
  for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply']) {
    try {
      const gitPath = runGit(cfg, ['rev-parse', '--git-path', name]).trim();
      if (existsSync(path.resolve(cfg.root, gitPath))) return true;
    } catch {
      return true;
    }
  }
  return false;
}

function publishIfNeeded(cfg, say) {
  try {
    const branch = runGit(cfg, ['rev-parse', '--abbrev-ref', 'HEAD']).trim();
    if (branch !== 'main') {
      say(`cannot publish: current branch is ${branch || 'detached'}, not main`);
      return false;
    }
    if (gitOperationInProgress(cfg)) {
      say('cannot publish: a git merge, rebase or similar operation is in progress');
      return false;
    }
    const dirty = runGit(cfg, ['status', '--porcelain', '--', SERVER_LIST]).trim();
    if (dirty) {
      runGit(cfg, [
        'commit',
        '--only',
        '-m',
        'Point playtest_1 at the current tunnel URL\n\n🤖 Generated with Codebuff\nCo-Authored-By: Codebuff <noreply@codebuff.com>',
        '--',
        SERVER_LIST,
      ]);
    }
    try {
      runGit(cfg, ['push', 'origin', 'main']);
    } catch (pushError) {
      const detail = String(pushError?.stderr || pushError?.stdout || pushError?.message || '');
      if (!/non-fast-forward|fetch first|rejected/i.test(detail)) throw pushError;
      say(`git push was rejected (${gitOutput(pushError)}); trying pull --rebase`);
      try {
        runGit(cfg, ['pull', '--rebase', '--autostash', 'origin', 'main']);
        runGit(cfg, ['push', 'origin', 'main']);
      } catch (error) {
        try {
          runGit(cfg, ['rebase', '--abort']);
        } catch {
          /* no rebase in progress */
        }
        throw error;
      }
    }
    say(`published ${SERVER_LIST} to origin/main`);
    return true;
  } catch (error) {
    say(`could not publish ${SERVER_LIST}: ${gitOutput(error)} — will retry`);
    return false;
  }
}

function updateServerList(wsUrl, cfg, say) {
  const listPath = path.join(cfg.root, SERVER_LIST);
  let text;
  try {
    text = readFileSync(listPath, 'utf8');
  } catch (error) {
    say(`cannot read ${SERVER_LIST}: ${error.message}`);
    return false;
  }
  const next = withServerUrl(text, wsUrl);
  if (!next) {
    say(`${SERVER_LIST} is not a valid server list; cannot publish ${wsUrl}`);
    return false;
  }
  try {
    if (next.changed) writeFileSync(listPath, next.text);
    const distPath = path.join(cfg.root, 'dist', 'servers.json');
    if (existsSync(path.dirname(distPath))) writeFileSync(distPath, next.text);
  } catch (error) {
    say(`cannot write ${SERVER_LIST}: ${error.message}`);
    return false;
  }
  if (next.changed) say(`updated ${SERVER_LIST}: ${SERVER_NAME} -> ${wsUrl}`);
  return true;
}

async function main() {
  const cfg = loadConfig();
  const say = (line) => {
    const text = `${new Date().toISOString()} [supervisor] ${line}`;
    console.log(text);
    try {
      appendFileSync(cfg.supervisorLog, `${text}\n`);
    } catch {
      /* the console still has the line */
    }
  };

  if (!acquireLock(cfg.pidFile, say)) return;

  const localBase = `http://127.0.0.1:${cfg.port}`;
  let stopping = false;
  const intentionalStops = new WeakSet();

  let server = null;
  let serverStartedAt = 0;
  let serverReady = false;
  let serverFailures = 0;
  let serverHealthFailures = 0;
  let serverStableSince = 0;
  let nextServerStartAt = 0;

  let tunnel = null;
  let tunnelStartedAt = 0;
  let tunnelUrl = '';
  let tunnelReady = false;
  let tunnelFailures = 0;
  let tunnelHealthFailures = 0;
  let tunnelBuffer = '';
  let nextTunnelStartAt = 0;
  let nextTunnelProbeAt = 0;
  let lastTunnelCheckAt = 0;

  let lastPublishedUrl = '';
  let needsPublish = false;
  let nextPublishAt = 0;

  async function announce(message) {
    try {
      const res = await fetch(`${localBase}/api/admin/announce`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
        signal: AbortSignal.timeout(3000),
      });
      if (!res.ok) return null;
      const body = await res.json().catch(() => null);
      return Number(body?.players) || 0;
    } catch {
      return null;
    }
  }

  function startServer() {
    if (stopping || server) return;
    if (!existsSync(cfg.serverBundle)) {
      say(`missing ${cfg.serverBundle}; run "npm ci && npm run build" first`);
      nextServerStartAt = Date.now() + 30000;
      return;
    }

    let fd;
    try {
      fd = openSync(cfg.serverLog, 'a');
    } catch (error) {
      say(`cannot open ${cfg.serverLog}: ${error.message}`);
      nextServerStartAt = Date.now() + 30000;
      return;
    }

    let child;
    try {
      child = spawn(process.execPath, ['dist/server.cjs'], {
        cwd: cfg.root,
        env: {
          ...process.env,
          PORT: String(cfg.port),
          HOST: cfg.host,
          NODE_ENV: 'production',
          SERVER_SETTINGS: cfg.settingsPath,
          ALLOWED_ORIGINS: cfg.origins,
          OPEN_BROWSER: '0',
        },
        stdio: ['ignore', fd, fd],
        windowsHide: true,
      });
    } catch (error) {
      closeSync(fd);
      serverFailures += 1;
      nextServerStartAt = Date.now() + restartDelayMs(serverFailures);
      say(`could not start game server: ${error.message}`);
      return;
    }
    closeSync(fd);

    server = child;
    serverStartedAt = Date.now();
    serverReady = false;
    serverHealthFailures = 0;
    serverStableSince = 0;
    say(`started game server pid ${child.pid} on port ${cfg.port}`);

    let finished = false;
    const finish = (reason) => {
      if (finished) return;
      finished = true;
      if (server !== child) return;
      server = null;
      serverReady = false;
      if (stopping) {
        say(`game server pid ${child.pid} stopped`);
        return;
      }
      if (intentionalStops.has(child)) return;
      serverFailures += 1;
      const delay = restartDelayMs(serverFailures);
      nextServerStartAt = Date.now() + delay;
      say(`game server pid ${child.pid} exited (${reason}); restarting in ${Math.round(delay / 1000)} s`);
    };
    child.on('exit', (code, signal) => finish(signal ? `signal ${signal}` : `code ${code}`));
    child.on('error', (error) => {
      say(`game server error: ${error.message}`);
      finish(error.message);
    });
  }

  async function stopServer(reason) {
    const child = server;
    if (!child) return;
    say(`stopping game server pid ${child.pid} (${reason})`);
    intentionalStops.add(child);
    const gone = new Promise((resolve) => child.once('exit', () => resolve('gone')));
    try {
      child.kill('SIGTERM');
    } catch {
      /* already gone */
    }
    const result = await Promise.race([gone, sleep(10000).then(() => 'timeout')]);
    if (result === 'timeout' && server === child) {
      say(`game server pid ${child.pid} did not stop in 10 s; killing it`);
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      await Promise.race([gone, sleep(2000)]);
    }
  }

  function startTunnel() {
    if (stopping || tunnel || cfg.noTunnel) return;

    let fd;
    try {
      fd = openSync(cfg.tunnelLog, 'a');
    } catch (error) {
      say(`cannot open ${cfg.tunnelLog}: ${error.message}`);
      nextTunnelStartAt = Date.now() + 30000;
      return;
    }

    const named = Boolean(cfg.tunnelFixedUrl);
    const args = named
      ? ['tunnel', '--no-autoupdate', 'run', cfg.tunnelName]
      : ['tunnel', '--url', `http://127.0.0.1:${cfg.port}`, '--no-autoupdate'];
    let child;
    try {
      child = spawn(cfg.cloudflared, args, {
        cwd: cfg.root,
        env: { ...process.env },
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (error) {
      closeSync(fd);
      tunnelFailures += 1;
      nextTunnelStartAt = Date.now() + restartDelayMs(tunnelFailures);
      say(`could not start cloudflared: ${error.message}`);
      return;
    }

    tunnel = child;
    tunnelStartedAt = Date.now();
    tunnelUrl = named ? cfg.tunnelFixedUrl : '';
    tunnelReady = false;
    tunnelHealthFailures = 0;
    tunnelBuffer = '';
    nextTunnelProbeAt = 0;
    say(named
      ? `started cloudflared pid ${child.pid} (named tunnel ${cfg.tunnelName}) for ${cfg.tunnelFixedUrl}`
      : `started cloudflared pid ${child.pid} for http://127.0.0.1:${cfg.port}`);

    const onChunk = (chunk) => {
      try {
        writeSync(fd, chunk);
      } catch {
        /* log file closed during shutdown */
      }
      if (named) return;
      tunnelBuffer += chunk.toString('utf8');
      if (tunnelBuffer.length > 16384) tunnelBuffer = tunnelBuffer.slice(-8192);
      const found = tunnelUrlFromText(tunnelBuffer);
      if (found && found !== tunnelUrl) {
        tunnelUrl = found;
        tunnelReady = false;
        nextTunnelProbeAt = 0;
        say(`tunnel URL: ${tunnelUrl}`);
      }
    };
    child.stdout?.on('data', onChunk);
    child.stderr?.on('data', onChunk);

    let finished = false;
    const finish = (reason) => {
      if (finished) return;
      finished = true;
      try {
        closeSync(fd);
      } catch {
        /* already closed */
      }
      if (tunnel !== child) return;
      tunnel = null;
      tunnelUrl = '';
      tunnelReady = false;
      tunnelBuffer = '';
      if (stopping) {
        say('cloudflared stopped');
        return;
      }
      if (intentionalStops.has(child)) return;
      tunnelFailures += 1;
      const delay = restartDelayMs(tunnelFailures);
      nextTunnelStartAt = Date.now() + delay;
      say(`cloudflared pid ${child.pid} exited (${reason}); restarting in ${Math.round(delay / 1000)} s`);
    };
    child.on('exit', (code, signal) => finish(signal ? `signal ${signal}` : `code ${code}`));
    child.on('error', (error) => {
      const hint = error?.code === 'ENOENT'
        ? ` — cloudflared not found (${cfg.cloudflared}); install it or set CLOUDFLARED`
        : '';
      say(`cloudflared error: ${error.message}${hint}`);
      finish(error.message);
    });
  }

  async function stopTunnel(reason) {
    const child = tunnel;
    if (!child) return;
    say(`stopping cloudflared pid ${child.pid} (${reason})`);
    intentionalStops.add(child);
    const gone = new Promise((resolve) => child.once('exit', () => resolve('gone')));
    try {
      child.kill('SIGTERM');
    } catch {
      /* already gone */
    }
    const result = await Promise.race([gone, sleep(5000).then(() => 'timeout')]);
    if (result === 'timeout' && tunnel === child) {
      say(`cloudflared pid ${child.pid} did not stop in 5 s; killing it`);
      try {
        child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
      await Promise.race([gone, sleep(2000)]);
    }
  }

  async function tick() {
    // ---- game server ----
    if (!server && Date.now() >= nextServerStartAt) startServer();

    if (server) {
      if (!serverReady) {
        const status = await getJson(`${localBase}/api/status`, 2000);
        if (status && rosterReady(status)) {
          serverReady = true;
          serverHealthFailures = 0;
          serverStableSince = Date.now();
          say(`game server is ready: ${status.roster.blue}v${status.roster.red}, ${status.activeBots ?? 0} active bots`);
        } else if (Date.now() - serverStartedAt > READY_TIMEOUT_MS) {
          say(`game server was not ready within ${Math.round(READY_TIMEOUT_MS / 1000)} s; restarting`);
          await stopServer('not ready');
          serverReady = false;
          serverHealthFailures = 0;
          nextServerStartAt = 0;
          return;
        }
      } else {
        const ok = await healthOk(localBase, 2500);
        if (ok) {
          serverHealthFailures = 0;
          if (serverStableSince && Date.now() - serverStableSince >= STABLE_MS) serverFailures = 0;
        } else {
          serverHealthFailures += 1;
          if (serverHealthFailures >= SERVER_FAIL_THRESHOLD) {
            say(`game server failed health check ${serverHealthFailures} times; restarting`);
            const heard = await announce(`⏳ Server restarting in ${cfg.noticeSeconds} seconds — no action needed`);
            if (heard !== null && heard > 0) {
              say(`restart notice sent to ${heard} player(s); waiting ${cfg.noticeSeconds} s`);
              await sleep(cfg.noticeSeconds * 1000);
            } else {
              say('no player heard the restart notice; restarting now');
            }
            if (server) await stopServer('health check failed');
            serverReady = false;
            serverHealthFailures = 0;
            nextServerStartAt = 0;
            return;
          }
        }
      }
    }

    // ---- tunnel ----
    if (!cfg.noTunnel) {
      if (!tunnel && serverReady && Date.now() >= nextTunnelStartAt) startTunnel();

      if (tunnel) {
        const now = Date.now();
        if (tunnelUrl && !tunnelReady && now >= nextTunnelProbeAt) {
          nextTunnelProbeAt = now + TUNNEL_PROBE_MS;
          if (await healthOk(tunnelUrl, 8000)) {
            tunnelReady = true;
            tunnelHealthFailures = 0;
            tunnelFailures = 0;
            lastTunnelCheckAt = Date.now();
            say(`tunnel answers at ${tunnelUrl}`);
            if (cfg.publish) {
              const wsUrl = serverUrlOf(tunnelUrl);
              if (lastPublishedUrl !== wsUrl) {
                if (updateServerList(wsUrl, cfg, say)) {
                  lastPublishedUrl = wsUrl;
                  needsPublish = true;
                  nextPublishAt = 0;
                }
              }
            }
          }
        }

        if (!tunnelReady && Date.now() - tunnelStartedAt > cfg.tunnelReadyTimeoutMs) {
          const hint = cfg.tunnelFixedUrl
            ? ` (${cfg.tunnelUrl} did not answer through named tunnel ${cfg.tunnelName}; check its DNS route and ingress for http://127.0.0.1:${cfg.port})`
            : '';
          say(`cloudflared did not become ready within ${Math.round(cfg.tunnelReadyTimeoutMs / 1000)} s; restarting${hint}`);
          await stopTunnel('not ready');
          tunnelReady = false;
          nextTunnelStartAt = 0;
          return;
        }

        if (serverReady && tunnelReady && Date.now() - lastTunnelCheckAt >= TUNNEL_CHECK_MS) {
          lastTunnelCheckAt = Date.now();
          if (await healthOk(tunnelUrl, 8000)) {
            tunnelHealthFailures = 0;
          } else {
            tunnelHealthFailures += 1;
            say(`tunnel health check failed (${tunnelHealthFailures}/${TUNNEL_FAIL_THRESHOLD})`);
            if (tunnelHealthFailures >= TUNNEL_FAIL_THRESHOLD) {
              say('tunnel stopped answering; restarting cloudflared');
              await stopTunnel('health check failed');
              tunnelReady = false;
              tunnelHealthFailures = 0;
              tunnelUrl = '';
              nextTunnelStartAt = 0;
              return;
            }
          }
        }
      }

      if (needsPublish && Date.now() >= nextPublishAt) {
        if (publishIfNeeded(cfg, say)) needsPublish = false;
        else nextPublishAt = Date.now() + PUBLISH_RETRY_MS;
      }
    }
  }

  const fail = (error) => {
    say(`fatal: ${error?.stack || error}`);
    stopping = true;
    for (const child of [server, tunnel]) {
      try {
        child?.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }
    process.exit(1);
  };
  process.on('uncaughtException', fail);
  process.on('unhandledRejection', fail);

  let shutdownPromise = null;
  const shutdown = (signal) => {
    if (shutdownPromise) return shutdownPromise;
    stopping = true;
    say(`received ${signal}; shutting down`);
    shutdownPromise = (async () => {
      await Promise.all([stopServer('shutdown'), stopTunnel('shutdown')]);
      releaseLock(cfg.pidFile);
      process.exit(0);
    })();
    return shutdownPromise;
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
  if (process.platform === 'win32') process.once('SIGBREAK', () => shutdown('SIGBREAK'));

  say(`starting supervisor for ${SERVER_NAME} on port ${cfg.port} (settings ${cfg.settingsPath})`);
  say(cfg.tunnelFixedUrl
    ? `tunnel mode: named ${cfg.tunnelName} -> ${cfg.tunnelFixedUrl}`
    : 'tunnel mode: Cloudflare quick tunnel (set domain in tunnel.config.json for a fixed address)');
  if (cfg.noTunnel) say('tunnel supervision is disabled (PLAYTEST1_NO_TUNNEL=1)');
  if (!cfg.publish) say('publishing is disabled (PLAYTEST1_PUBLISH=0)');

  while (!stopping) {
    try {
      await tick();
    } catch (error) {
      say(`loop error: ${error?.stack || error}`);
    }
    if (stopping) break;
    let waitMs = cfg.intervalMs;
    if (server && !serverReady) waitMs = Math.min(waitMs, cfg.readyPollMs);
    if (!server) waitMs = Math.min(waitMs, Math.max(100, nextServerStartAt - Date.now()));
    if (!cfg.noTunnel && !tunnel && serverReady) {
      waitMs = Math.min(waitMs, Math.max(100, nextTunnelStartAt - Date.now()));
    }
    if (!cfg.noTunnel && tunnel && !tunnelReady) waitMs = Math.min(waitMs, 1000);
    await sleep(Math.max(100, waitMs));
  }
}

const runDirectly = process.argv[1]
  && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (runDirectly) {
  main().catch((error) => {
    console.error(`supervisor: ${error?.stack || error}`);
    process.exitCode = 1;
  });
}

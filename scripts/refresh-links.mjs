#!/usr/bin/env node
/**
 * Keep the advertised playtest_1 server address current. Once the Cloudflare
 * named tunnel is authorized, the fixed hostname `play.voxel.<domain>` comes
 * from the one `domain` value in tunnel.config.json; until then the script
 * falls back to the newest quick-tunnel URL in the public tunnel log, exactly
 * as it did before.
 *
 * The client lobby already fetches `servers.json` from its own origin and probes
 * each entry, and the GitHub Pages build publishes `public/servers.json`. So the
 * one permanent address is the Pages site: this script resolves the public
 * tunnel origin, checks that it answers `/api/health`, and — when it differs
 * from what the repo advertises — commits that single file and pushes it to
 * `main`. Pages then rebuilds and every player's lobby lists the live server
 * again.
 *
 *   npm run links:refresh            # publish if the address changed
 *   npm run links:refresh -- --print # just print the current links
 *   npm run links:refresh -- --dry-run
 *
 * A quick hostname must answer health and stay the same across two runs (the
 * timer runs every two minutes) before it is published, so a tunnel that is
 * flapping during a network drop never writes a chain of commits. A fixed name
 * is already stable, so it publishes as soon as it answers health. A checkout
 * with uncommitted changes, or with commits of its own, is left untouched.
 *
 * env: TUNNEL_CONFIG, TUNNEL_LOG, REFRESH_LINKS_REPO, REFRESH_LINKS_STATE,
 *      PAGES_BASE, GIT
 * Exit: 0 published / already current / printed; 1 tunnel or publish failed.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { playtestTunnelUrl, readTunnelConfig, tunnelHosts } from './tunnel-config.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO = path.resolve(process.env.REFRESH_LINKS_REPO || ROOT);
const LOG = process.env.TUNNEL_LOG || path.join(os.homedir(), 'voxel-fps', 'logs', 'tunnel.log');
const STATE = process.env.REFRESH_LINKS_STATE || path.join(os.homedir(), '.cache', 'voxel-links.json');
const PUBLIC_DIR = path.join(REPO, 'public');
const SERVER_LIST = path.join(PUBLIC_DIR, 'servers.json');
const GIT = process.env.GIT || 'git';
const GIT_ENV = { ...process.env, GIT_EXEC_PATH: process.env.GIT_EXEC_PATH || '' };
const TIMEOUT_MS = 8000;
const URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/g;
const COMMIT_MESSAGE = [
  'Publish the current public server address',
  '',
  'The lobby advertises the fixed named-tunnel hostname from',
  'tunnel.config.json, or the current quick-tunnel hostname while that config is',
  'empty. The address is health-checked before it is committed.',
].join('\n');

/** The newest tunnel hostname cloudflared logged, or null. */
export function latestTunnelUrl(text) {
  const found = String(text).match(URL_PATTERN);
  return found && found.length ? found[found.length - 1] : null;
}

/** What the game speaks: the tunnel's TLS origin as a WebSocket URL. */
export function serverUrlOf(tunnelUrl) {
  return tunnelUrl.replace(/^https:/, 'wss:');
}

/** The name of the tunnel server entry in the lobby list. */
export const TUNNEL_SERVER_NAME = 'playtest_0';
/** The name of the public server entry in the lobby list. */
export const PUBLIC_SERVER_NAME = 'playtest_1';

/** The tunnel server entry already in the list, so a rewrite keeps it. */
export function playtestUrlOf(text) {
  try {
    const list = JSON.parse(text);
    const hit = Array.isArray(list)
      ? list.find((item) => item && item.name === TUNNEL_SERVER_NAME)
      : null;
    return hit && typeof hit.url === 'string' ? hit.url : '';
  } catch {
    return '';
  }
}

/** The exact bytes of public/servers.json, which is what the lobby reads. */
export function serverListJson(publicUrl, playtestUrl = '') {
  const list = [{ name: PUBLIC_SERVER_NAME, url: publicUrl }];
  if (playtestUrl) list.push({ name: TUNNEL_SERVER_NAME, url: playtestUrl });
  return `${JSON.stringify(list, null, 2)}\n`;
}

/** A join link on the Pages build for one server. */
export function playLink(pageBase, publicUrl) {
  return `${pageBase}?mode=online&server=${encodeURIComponent(publicUrl)}`;
}

/** https://<owner>.github.io/<repo>/ from the origin remote, or ''. */
export function pagesBaseFromRemote(remote) {
  const match = String(remote).match(/github\.com[:/]+([^/]+)\/([^/\s]+?)(?:\.git)?\s*$/);
  return match ? `https://${match[1]}.github.io/${match[2]}/` : '';
}

async function healthy(tunnelUrl) {
  try {
    const res = await fetch(`${tunnelUrl}/api/health`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) return false;
    const body = await res.json();
    return body?.status === 'ok';
  } catch {
    return false;
  }
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE, 'utf8'));
  } catch {
    return {};
  }
}

function writeState(value) {
  fs.mkdirSync(path.dirname(STATE), { recursive: true });
  fs.writeFileSync(STATE, `${JSON.stringify(value, null, 2)}\n`);
}

function git(args) {
  return execFileSync(GIT, ['-C', REPO, ...args], { encoding: 'utf8', env: GIT_ENV });
}

/** Commit and push the one file, fast-forwarding the checkout if it is behind. */
function publish(fileText) {
  if (git(['status', '--porcelain', '--untracked-files=no']).trim()) {
    throw new Error(`${REPO} has uncommitted changes; leaving it alone`);
  }
  git(['fetch', '--quiet', 'origin', 'main']);
  if (git(['rev-list', '--count', 'origin/main..HEAD']).trim() !== '0') {
    throw new Error(`${REPO} has commits that origin/main does not; leaving it alone`);
  }
  if (git(['rev-list', '--count', 'HEAD..origin/main']).trim() !== '0') {
    git(['merge', '--ff-only', '--quiet', 'origin/main']);
    // The fast-forward may already carry the same list (an earlier run pushed
    // it); committing nothing would fail, and there is nothing left to do.
    if (fs.readFileSync(SERVER_LIST, 'utf8') === fileText) return false;
  }
  fs.writeFileSync(SERVER_LIST, fileText);
  git(['add', 'public/servers.json']);
  git([
    '-c', 'user.name=Voxel FPS links',
    '-c', 'user.email=links@voxel-fps.invalid',
    'commit', '--quiet', '-m', COMMIT_MESSAGE,
  ]);
  try {
    git(['push', '--quiet', 'origin', 'HEAD:main']);
  } catch {
    // Someone pushed while this ran: replay the single-file commit on top.
    git(['fetch', '--quiet', 'origin', 'main']);
    try {
      git(['rebase', '--quiet', 'origin/main']);
      git(['push', '--quiet', 'origin', 'HEAD:main']);
    } catch (retryError) {
      // A conflicting replay leaves the checkout mid-rebase. Put it back on
      // our commit so the next timer run starts from a clean tree.
      try { git(['rebase', '--abort']); } catch { /* no rebase in progress */ }
      throw retryError;
    }
  }
  return true;
}

async function main() {
  const args = new Set(process.argv.slice(2));
  const configPath = process.env.TUNNEL_CONFIG || path.join(REPO, 'tunnel.config.json');

  let config;
  try {
    config = readTunnelConfig(configPath);
  } catch (error) {
    console.error(`refresh-links: cannot read ${configPath} (${error.code || error.message})`);
    process.exitCode = 1;
    return;
  }
  const { publicHost, devHost, playHost } = tunnelHosts(config.domain);
  let tunnelUrl;

  if (publicHost) {
    tunnelUrl = playtestTunnelUrl(config.domain);
  } else {
    let log;
    try {
      log = fs.readFileSync(LOG, 'utf8');
    } catch (error) {
      console.error(`refresh-links: cannot read ${LOG} (${error.code || error.message})`);
      process.exitCode = 1;
      return;
    }
    tunnelUrl = latestTunnelUrl(log);
    if (!tunnelUrl) {
      console.error(`refresh-links: no tunnel URL in ${LOG} yet`);
      process.exitCode = 1;
      return;
    }
  }
  const publicUrl = serverUrlOf(tunnelUrl);

  if (args.has('--print')) {
    let base = process.env.PAGES_BASE || '';
    if (!base) {
      try {
        base = pagesBaseFromRemote(git(['remote', 'get-url', 'origin']));
      } catch {
        // Printed below as unknown; still useful locally.
      }
    }
    if (publicHost) {
      console.log(`domain  ${config.domain}  (${config.file})`);
      console.log(`play    ${tunnelUrl}`);
      console.log(`public  https://${publicHost}`);
      console.log(`dev     https://${devHost}`);
    } else {
      console.log(`tunnel  ${tunnelUrl}`);
    }
    console.log(`server  ${publicUrl}`);
    if (base) {
      console.log(`join    ${playLink(base, publicUrl)}`);
      console.log(`links   ${base}links.html`);
    }
    return;
  }

  if (!(await healthy(tunnelUrl))) {
    if (publicHost) {
      console.error(
        `refresh-links: ${tunnelUrl} is not answering /api/health yet — check ` +
        `\`cloudflared tunnel run voxel\` and the DNS route for ${playHost}`,
      );
    } else {
      console.error(`refresh-links: ${tunnelUrl} is not answering /api/health yet`);
    }
    process.exitCode = 1;
    return;
  }

  let current = '';
  try {
    current = fs.readFileSync(SERVER_LIST, 'utf8');
  } catch {
    // First run: the file is created below.
  }
  const fileText = serverListJson(publicUrl, playtestUrlOf(current));
  if (current === fileText) return;

  if (args.has('--dry-run')) {
    console.log(`refresh-links: would advertise ${publicUrl} in ${SERVER_LIST}`);
    return;
  }

  // A quick hostname is published only after a full timer interval passed with
  // the same one answering: a tunnel reconnecting in a loop must not spam
  // commits. A named tunnel's hostname is fixed, so it needs no debounce.
  if (!publicHost) {
    const state = readState();
    if (state.url !== tunnelUrl) {
      writeState({ url: tunnelUrl, seenAt: new Date().toISOString() });
      console.log(`refresh-links: ${tunnelUrl} is new; publishing on the next run if it holds`);
      return;
    }
  }

  try {
    if (!publish(fileText)) return;
  } catch (error) {
    console.error(`refresh-links: ${error.message}`);
    process.exitCode = 1;
    return;
  }
  console.log(`refresh-links: advertising ${publicUrl} in public/servers.json`);
}

const invokedDirectly =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) await main();

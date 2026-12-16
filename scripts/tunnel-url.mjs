#!/usr/bin/env node
// Prints the CURRENT tunnel URLs and checks each one's /api/health.
//
//   npm run tunnel:url                  # public + dev hosts (shared host)
//   npm run tunnel:url -- playtest_1    # playtest_1 host (play.voxel.<domain>)
//   npm run tunnel:url -- all           # all three fixed hosts
//   TUNNEL_CONFIG=/tmp/tunnel.json npm run tunnel:url
//   TUNNEL_LOG=/tmp/t.log npm run tunnel:url
//
// With `domain` filled in tunnel.config.json, the named tunnel's fixed hosts
// are used: voxel.<domain> (public :3333), dev.voxel.<domain> (dev :3355) and
// play.voxel.<domain> (playtest_1 :3360). While it is empty, the script keeps
// the quick-tunnel behaviour for the public and dev hosts: cloudflared gets a
// fresh hostname every start, logs it, and the last URL in each log is the
// live one. Either way each URL is asked for /api/health, because a log (or a
// stopped named tunnel) can also hold an address that is no longer answering.
//
// Exit status: 0 when every checked tunnel answers, 1 otherwise (the lines
// still print).
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readTunnelConfig, tunnelHosts } from './tunnel-config.mjs';

const TIMEOUT_MS = 8000;
const URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/g;
const PLAY_ARGS = new Set(['play', 'playtest', 'playtest_1', 'playtest1']);

/** The hosts to check for one config domain and selection mode. */
export function tunnelTargets(domain, mode = 'default', env = process.env) {
  const { publicHost, devHost, playHost } = tunnelHosts(domain);
  if (publicHost) {
    const fixed = [
      { label: 'public', port: 3333, url: `https://${publicHost}` },
      { label: 'dev', port: 3355, url: `https://${devHost}` },
      { label: 'play', port: 3360, url: `https://${playHost}` },
    ];
    if (mode === 'play') return fixed.filter((target) => target.label === 'play');
    if (mode === 'all') return fixed;
    return fixed.filter((target) => target.label !== 'play');
  }
  return [
    { label: 'public', port: 3333, file: env.TUNNEL_LOG || path.join(os.homedir(), 'voxel-fps', 'logs', 'tunnel.log') },
    { label: 'dev', port: 3355, file: env.TUNNEL_DEV_LOG || path.join(os.homedir(), 'voxel-fps', 'logs', 'tunnel-dev.log') },
  ];
}

function lastUrl(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    return { error: error.code === 'ENOENT' ? 'log not found' : error.message };
  }
  const found = text.match(URL_PATTERN);
  return found && found.length ? { url: found[found.length - 1] } : { error: 'no URL in log yet' };
}

async function health(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${url}/api/health`, { signal: controller.signal });
    await res.body?.cancel();
    return res.ok ? 'health 200' : `health ${res.status}`;
  } catch (error) {
    return controller.signal.aborted ? 'no answer (timed out)' : `no answer (${error.cause?.code || error.message})`;
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const args = new Set(process.argv.slice(2).map((arg) => arg.toLowerCase()));
  const mode = [...args].some((arg) => PLAY_ARGS.has(arg))
    ? 'play'
    : args.has('all') ? 'all' : 'default';

  let config;
  try {
    config = readTunnelConfig();
  } catch (error) {
    console.error(`tunnel-url: cannot read ${process.env.TUNNEL_CONFIG || 'tunnel.config.json'} (${error.code || error.message})`);
    process.exitCode = 1;
    return;
  }

  const { publicHost, devHost, playHost } = tunnelHosts(config.domain);
  const fixed = Boolean(publicHost);
  if (!fixed && mode === 'play') {
    console.log('play   :3360  — no fixed playtest_1 host until domain is set in tunnel.config.json');
    process.exitCode = 1;
    return;
  }

  let ok = true;
  for (const target of tunnelTargets(config.domain, mode, process.env)) {
    const { label, port, file } = target;
    const { url, error } = target.url ? { url: target.url } : lastUrl(file);
    if (!url) {
      ok = false;
      console.log(`${label.padEnd(7)}:${port}  — ${error} (${file}); is voxel-tunnel${label === 'dev' ? '-dev' : ''}.service running?`);
      continue;
    }
    const status = await health(url);
    if (status !== 'health 200') ok = false;
    console.log(`${label.padEnd(7)}:${port}  ${url}  ${status}`);
  }

  if (!ok) {
    console.log('\nA URL above is missing or not answering. Unknown = re-run after the tunnel reconnects;');
    if (fixed) {
      if (mode === 'play') {
        console.log(`check the playtest_1 supervisor and the DNS route for ${playHost}.`);
      } else {
        console.log(`still failing = \`systemctl --user status voxel-tunnel.service voxel-tunnel-dev.service\` and the DNS route for ${publicHost}.`);
      }
    } else {
      console.log('still failing = `systemctl --user status voxel-tunnel.service voxel-tunnel-dev.service`.');
    }
  }
  process.exitCode = ok ? 0 : 1;
}

const runDirectly = process.argv[1]
  && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (runDirectly) await main();

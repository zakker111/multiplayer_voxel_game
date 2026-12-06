#!/usr/bin/env node
// Prints the CURRENT public and dev tunnel URLs.
//
//   npm run tunnel:url                  # both, each checked against /api/health
//   TUNNEL_CONFIG=/tmp/tunnel.json npm run tunnel:url
//   TUNNEL_LOG=/tmp/t.log npm run tunnel:url
//
// With `domain` filled in tunnel.config.json, the named tunnel's fixed hosts
// are used: voxel.<domain> and dev.voxel.<domain>. While it is empty, the script
// keeps the quick-tunnel behaviour: cloudflared gets a fresh hostname every
// start, logs it, and the last URL in each log is the live one. Either way each
// URL is asked for /api/health, because a log (or a stopped named tunnel) can
// also hold an address that is no longer answering.
//
// Exit status: 0 when both tunnels answer, 1 otherwise (the lines still print).
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readTunnelConfig, tunnelHosts } from './tunnel-config.mjs';

const TIMEOUT_MS = 8000;
const URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/g;

let config;
try {
  config = readTunnelConfig();
} catch (error) {
  console.error(`tunnel-url: cannot read ${process.env.TUNNEL_CONFIG || 'tunnel.config.json'} (${error.code || error.message})`);
  process.exit(1);
}

const { publicHost, devHost } = tunnelHosts(config.domain);
const fixed = Boolean(publicHost);
const targets = fixed
  ? [
      { label: 'public', port: 3333, url: `https://${publicHost}` },
      { label: 'dev', port: 3355, url: `https://${devHost}` },
    ]
  : [
      { label: 'public', port: 3333, file: process.env.TUNNEL_LOG || path.join(os.homedir(), 'voxel-fps', 'logs', 'tunnel.log') },
      { label: 'dev', port: 3355, file: process.env.TUNNEL_DEV_LOG || path.join(os.homedir(), 'voxel-fps', 'logs', 'tunnel-dev.log') },
    ];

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

let ok = true;
for (const target of targets) {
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
    console.log(`still failing = \`systemctl --user status voxel-tunnel.service voxel-tunnel-dev.service\` and the DNS route for ${publicHost}.`);
  } else {
    console.log('still failing = `systemctl --user status voxel-tunnel.service voxel-tunnel-dev.service`.');
  }
}
process.exit(ok ? 0 : 1);

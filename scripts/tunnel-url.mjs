#!/usr/bin/env node
// Prints the CURRENT public and dev quick-tunnel URLs.
//
//   npm run tunnel:url                  # both, each checked against /api/health
//   TUNNEL_LOG=/tmp/t.log npm run tunnel:url
//
// A Cloudflare quick tunnel gets a fresh hostname every time cloudflared starts,
// so the link in yesterday's chat message is dead after a reboot. cloudflared
// logs the new one when it connects, and the units append to a fixed file — the
// last URL in that file is the live one. Each URL is then asked for
// /api/health, because a log can also hold the URL of a tunnel that has since
// died (cloudflared restarting, server not up yet).
//
// Exit status: 0 when both tunnels answer, 1 otherwise (the lines still print).
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TIMEOUT_MS = 8000;
const URL_PATTERN = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/g;

const logs = [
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
for (const { label, port, file } of logs) {
  const { url, error } = lastUrl(file);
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
  console.log('still failing = `systemctl --user status voxel-tunnel.service voxel-tunnel-dev.service`.');
}
process.exit(ok ? 0 : 1);

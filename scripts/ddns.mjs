#!/usr/bin/env node
/**
 * Keep a DuckDNS name pointed at this line's current public IPv4.
 *
 * A home line's address changes on reconnect, which breaks a shared
 * `http://<ip>:3333` link. DuckDNS is free, needs no card, and refreshes a
 * record with one HTTPS GET, so this script detects the current IPv4 and
 * re-points the A record. `voxel-ddns.timer` runs it every five minutes as the
 * user, so a reconnect is picked up within minutes and no root is involved.
 *
 * Only actual changes (or failures) print a line, so a quiet timer stays quiet.
 *
 * Usage: node scripts/ddns.mjs [--dry-run] [--verbose] [--config <file>]
 *   env  DUCKDNS_DOMAIN / DUCKDNS_SUBDOMAIN, DUCKDNS_TOKEN, DDNS_CONFIG
 *   file DDNS_CONFIG (default ~/.config/voxel-fps/ddns.env), KEY=VALUE lines:
 *        DUCKDNS_DOMAIN=my-voxel
 *        DUCKDNS_TOKEN=xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
 *
 * Exit codes: 0 updated or already correct, 1 update failed, 2 not configured.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log('usage: node scripts/ddns.mjs [--dry-run] [--verbose] [--config FILE]');
  console.log('  env: DUCKDNS_DOMAIN, DUCKDNS_TOKEN, DDNS_CONFIG');
  process.exit(0);
}
const dryRun = args.includes('--dry-run');
const verbose = args.includes('--verbose');
const configFlag = args.indexOf('--config');
const configPath =
  configFlag !== -1 && args[configFlag + 1]
    ? path.resolve(args[configFlag + 1])
    : process.env.DDNS_CONFIG || path.join(os.homedir(), '.config', 'voxel-fps', 'ddns.env');

/** KEY=VALUE lines; quotes and # comments tolerated. Never printed. */
function readConfigFile(file) {
  const out = {};
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return out;
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[line.slice(0, eq).trim()] = value;
  }
  return out;
}

const fileConfig = readConfigFile(configPath);
const rawDomain = (process.env.DUCKDNS_DOMAIN || process.env.DUCKDNS_SUBDOMAIN || fileConfig.DUCKDNS_DOMAIN || fileConfig.DUCKDNS_SUBDOMAIN || '').trim();
const token = (process.env.DUCKDNS_TOKEN || fileConfig.DUCKDNS_TOKEN || '').trim();

// Accept either "name" or "name.duckdns.org", and DuckDNS's comma-separated list.
const domains = rawDomain
  .split(',')
  .map((d) => d.trim().replace(/\.duckdns\.org$/i, ''))
  .filter(Boolean);

if (!domains.length || !token) {
  console.error('ddns: no DuckDNS domain/token configured.');
  console.error('  1. Sign in at https://www.duckdns.org (GitHub sign-in works) and add a subdomain.');
  console.error('  2. Save the token, out of the repo:');
  console.error('       mkdir -p ~/.config/voxel-fps');
  console.error("       printf 'DUCKDNS_DOMAIN=<subname>\\nDUCKDNS_TOKEN=<token>\\n' > ~/.config/voxel-fps/ddns.env");
  console.error('       chmod 600 ~/.config/voxel-fps/ddns.env');
  console.error('  3. Run this script again, then enable voxel-ddns.timer.');
  process.exit(2);
}

const names = domains.map((d) => `${d}.duckdns.org`).join(', ');
const display = domains.length === 1 ? domains[0] : domains.join(',');

async function publicIp() {
  for (const url of ['https://api.ipify.org', 'https://ifconfig.me/ip']) {
    try {
      const text = (await (await fetch(url, { signal: AbortSignal.timeout(8000) })).text()).trim();
      if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(text)) return text;
    } catch {
      // try the next endpoint
    }
  }
  return null;
}

const ip = await publicIp();
if (!ip) {
  console.error('ddns: could not detect the public IPv4 (ipify and ifconfig.me both failed) — will retry on the next timer run.');
  process.exit(1);
}

if (dryRun) {
  console.log(`ddns: would point ${names} at ${ip} (config ${configPath}, token ${token ? 'loaded' : 'missing'})`);
  process.exit(0);
}

// The URL carries the token, so it is never printed or logged.
const url =
  'https://www.duckdns.org/update' +
  `?domains=${domains.map(encodeURIComponent).join(',')}` +
  `&token=${encodeURIComponent(token)}` +
  `&ip=${encodeURIComponent(ip)}` +
  '&verbose=true';

let body;
try {
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  body = (await res.text()).trim();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
} catch (err) {
  console.error(`ddns: update request failed for ${display} — ${err.message}`);
  process.exit(1);
}

const lines = body.split(/\r?\n/);
if (lines[0] !== 'OK') {
  console.error(`ddns: DuckDNS said ${JSON.stringify(lines[0] || 'nothing')} for ${display} — check the subdomain and token.`);
  process.exit(1);
}

const changed = lines.includes('UPDATED');
if (changed) console.log(`ddns: ${names} now points at ${ip}`);
else if (verbose) console.log(`ddns: ${names} already pointed at ${ip} (no change)`);

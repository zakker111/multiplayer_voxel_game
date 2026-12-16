#!/usr/bin/env node
// Is the game reachable from the internet? Run:
//
//   node scripts/port-check.mjs                 # public IP of this line, port 3333
//   node scripts/port-check.mjs 84.249.14.158:3333
//   GAME_PORT=4000 node scripts/port-check.mjs  # another port
//   NODES=6 node scripts/port-check.mjs         # more vantage points
//
// The local server answering on 127.0.0.1 only proves the process is up; it says
// nothing about the router's port forward. This asks check-host.net to open a
// TCP connection to <public-ip>:<port> from several countries, which is exactly
// what a player's browser does first. A closed port is almost always one of:
//
//   1. no Virtual Server rule on the router (Advanced Setup -> NAT -> Virtual
//      Servers: TCP <port> -> this PC's LAN IP), or
//   2. the rule points at an address this PC no longer has, or
//   3. the line is behind carrier NAT — the router's own WAN page then shows a
//      private / 100.64.x address instead of the public one printed here.
//
// Exit codes: 0 = reachable from at least one outside node, 1 = every node timed
// out or refused, 2 = the check itself could not run.
//
// No dependencies: Node 18+ has fetch.

const API = 'https://check-host.net';
const HEADERS = { accept: 'application/json', 'user-agent': 'voxel-fps-port-check' };
const POLL_MS = 6000;
const POLL_TRIES = 15;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log('usage: node scripts/port-check.mjs [host:port]   (env: GAME_PORT, NODES)');
  process.exit(0);
}

const nodes = Math.max(1, Math.min(10, Number(process.env.NODES || 4)));
const localPort = Number(process.env.GAME_PORT || 3333);

async function publicIp() {
  for (const url of ['https://api.ipify.org', 'https://ifconfig.me/ip']) {
    try {
      const text = (await (await fetch(url)).text()).trim();
      if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(text)) return text;
    } catch { /* try the next one */ }
  }
  return null;
}

/** host:port from the argument, else <public ip>:<GAME_PORT>. */
async function target() {
  const arg = args.find((a) => !a.startsWith('-'));
  if (arg) {
    const [host, port] = arg.includes(':') ? arg.split(':') : [arg, String(localPort)];
    return { host, port: Number(port), source: 'argument' };
  }
  const ip = await publicIp();
  if (!ip) return null;
  return { host: ip, port: localPort, source: 'public IP of this line' };
}

/** Is the game itself answering on this machine? Context for the verdict. */
async function localServer() {
  try {
    const r = await fetch(`http://127.0.0.1:${localPort}/api/health`);
    if (!r.ok) return `not ok (HTTP ${r.status})`;
    const body = await r.json();
    return body.status === 'ok' ? 'ok' : `unexpected body ${JSON.stringify(body)}`;
  } catch (e) {
    return `not answering (${e.cause?.code ?? e.message})`;
  }
}

async function check(host, port) {
  const submit = await fetch(`${API}/check-tcp?host=${encodeURIComponent(host)}:${port}&max_nodes=${nodes}`, { headers: HEADERS });
  if (!submit.ok) throw new Error(`check-host submit failed: HTTP ${submit.status}`);
  const { request_id: id, nodes: points } = await submit.json();
  if (!id) throw new Error('check-host returned no request id');

  for (let attempt = 0; attempt < POLL_TRIES; attempt++) {
    await sleep(POLL_MS);
    const res = await fetch(`${API}/check-result/${id}`, { headers: HEADERS });
    if (!res.ok) throw new Error(`check-host result failed: HTTP ${res.status}`);
    const results = await res.json();
    const pending = Object.values(results).filter((v) => v === null).length;
    if (pending === 0) return { results, points };
  }
  throw new Error(`check-host did not answer within ${(POLL_TRIES * POLL_MS) / 1000}s`);
}

const t = await target();
if (!t || !Number.isFinite(t.port) || t.port < 1 || t.port > 65535) {
  console.error('Could not work out what to check. Pass host:port, e.g. node scripts/port-check.mjs 84.249.14.158:3333');
  process.exit(2);
}

console.log(`Checking ${t.host}:${t.port} (${t.source}) from ${nodes} outside vantage points…`);
console.log(`Local server on 127.0.0.1:${localPort}: ${await localServer()}`);
console.log('');

let out;
try {
  out = await check(t.host, t.port);
} catch (e) {
  console.error(`Port check could not run: ${e.message}`);
  process.exit(2);
}

let open = 0;
let closed = 0;
for (const [node, entries] of Object.entries(out.results)) {
  const first = Array.isArray(entries) ? entries[0] : entries;
  const name = node.replace('.node.check-host.net', '');
  if (!first) {
    console.log(`  SKIP  ${name} — no result`);
    continue;
  }
  if (first.error) {
    closed++;
    console.log(`  CLOSED ${name} — ${first.error}`);
  } else {
    open++;
    console.log(`  OPEN   ${name} — connected in ${first.time}s`);
  }
}

console.log('');
if (open > 0) {
  console.log(`RESULT: port ${t.port} on ${t.host} is OPEN from ${open}/${open + closed} nodes — reachable from the internet.`);
  console.log(`If this is your line, players can join at http://${t.host}:${t.port}`);
  process.exit(0);
}

console.log(`RESULT: port ${t.port} is CLOSED from ${closed} nodes — nothing arrives from the internet.`);
console.log('Smallest next fix, in order:');
console.log(`  1. Router: Advanced Setup -> NAT -> Virtual Servers -> Add: TCP, external ${t.port},`);
console.log(`     internal ${localPort} -> this PC's LAN IP (${process.env.LAN_IP ?? 'see: hostname -I'}).`);
console.log('  2. Router status page: WAN IPv4 must equal the address checked above. If it shows');
console.log('     10.x, 172.16-31.x or 100.64-100.127.x, the line is behind carrier NAT (CGNAT)');
console.log('     and no forwarding rule can help — a tunnel or public IP is needed instead.');
console.log('  3. Nothing to test from this machine with the public IP: many routers do not');
console.log('     loop back NAT, so use a phone on mobile data or this script.');
process.exit(1);

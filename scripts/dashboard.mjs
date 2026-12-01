#!/usr/bin/env node
/**
 * Local ops dashboard: who is on right now, and the live server log.
 *
 * One small HTTP server that reads the running game (loopback /api/status,
 * /api/admin/status, /api/admin/players) and tails logs/systemd.log, and serves
 * a single self-refreshing page. It is for the machine's own operator, so it
 * binds to 127.0.0.1 by default: the admin player list and the log are not
 * meant for the internet. Set HOST=0.0.0.0 deliberately if the LAN needs it.
 *
 * It also watches the public link: the line's current public IP, the
 * http://<ip>:<port> address players are given, and whether an outside host can
 * open that port. The outside check is the same one scripts/port-check.mjs runs
 * by hand (check-host.net vantage points), cached and repeated every
 * PUBLIC_CHECK_MS so a dropped port-forward or a changed public IP is visible
 * at a glance instead of only when someone fails to connect.
 *
 * Usage: node scripts/dashboard.mjs
 *   env  PORT (3334), HOST (127.0.0.1), GAME_URL, LOG_FILE, ADMIN_TOKEN
 *        LOG_LINES (how many lines the page asks for, default 250)
 *        PUBLIC_CHECK_MS (outside re-check interval, default 180000)
 *        GAME_PORT (public port to test, default the port in GAME_URL)
 */

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const PORT = Number(process.env.PORT || 3334);
const HOST = process.env.HOST || '127.0.0.1';
const GAME_URL = (process.env.GAME_URL || 'http://127.0.0.1:3333').replace(/\/+$/, '');
const LOG_FILE = process.env.LOG_FILE || path.join(process.cwd(), 'logs', 'systemd.log');
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
const DEFAULT_LINES = Math.max(10, Math.min(1000, Number(process.env.LOG_LINES || 250)));
const REFRESH_MS = 5000;
const GAME_PORT = Number(process.env.GAME_PORT || new URL(GAME_URL).port || 3333);
// check-host.net asks players' networks for a TCP connection; once every three
// minutes is often enough to notice a break and gentle enough not to be throttled.
const PUBLIC_CHECK_MS = Math.max(60_000, Number(process.env.PUBLIC_CHECK_MS || 180_000));
const OUTSIDE_NODES = 4;

async function getJson(url, headers = {}) {
  const res = await fetch(url, {
    headers: { accept: 'application/json', ...headers },
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) {
    const err = new Error(`${url.replace(GAME_URL, '')} -> HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

const isBot = (p) =>
  String(p.id || '').startsWith('bot_') ||
  String(p.name || '').startsWith('🤖') ||
  /^bot\d+$/.test(String(p.name || ''));

// ---------- public link ----------

/** Latest verdict, filled in by the background poller and served as-is. */
const publicLink = {
  ip: null,
  url: null,
  status: 'checking', // checking | open | closed | unknown
  open: 0,
  closed: 0,
  nodes: [],
  checkedAt: null,
  error: null,
  previousIp: null,
  changedAt: null,
};
let publicBusy = false;

async function publicIp() {
  for (const url of ['https://api.ipify.org', 'https://ifconfig.me/ip']) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) continue;
      const text = (await res.text()).trim();
      if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(text)) return text;
    } catch {
      // try the next echo service
    }
  }
  return null;
}

/** Ask check-host.net to open host:port from a few countries. */
async function checkOutside(host, port) {
  const headers = { accept: 'application/json', 'user-agent': 'voxel-fps-dashboard' };
  const submit = await fetch(
    `https://check-host.net/check-tcp?host=${encodeURIComponent(`${host}:${port}`)}&max_nodes=${OUTSIDE_NODES}`,
    { headers, signal: AbortSignal.timeout(10_000) },
  );
  if (!submit.ok) throw new Error(`check-host submit HTTP ${submit.status}`);
  const { request_id: id } = await submit.json();
  if (!id) throw new Error('check-host returned no request id');

  for (let attempt = 0; attempt < 12; attempt++) {
    await new Promise((r) => setTimeout(r, 5000));
    const res = await fetch(`https://check-host.net/check-result/${id}`, {
      headers,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`check-host result HTTP ${res.status}`);
    const results = await res.json();
    if (Object.values(results).some((v) => v === null)) continue; // still dialling
    return Object.entries(results).map(([node, entries]) => {
      const first = Array.isArray(entries) ? entries[0] : entries;
      const name = node.replace('.node.check-host.net', '');
      if (!first) return { name, ok: null, detail: 'no result' };
      if (first.error) return { name, ok: false, detail: String(first.error) };
      return { name, ok: true, detail: `connected in ${first.time}s` };
    });
  }
  throw new Error('check-host did not answer in time');
}

async function pollPublicLink() {
  if (publicBusy) return;
  publicBusy = true;
  try {
    const ip = await publicIp();
    if (!ip) {
      publicLink.error = 'could not read the public IP';
      if (!publicLink.checkedAt) publicLink.status = 'unknown';
      return;
    }
    if (publicLink.ip && publicLink.ip !== ip) {
      publicLink.previousIp = publicLink.ip;
      publicLink.changedAt = Date.now();
    }
    publicLink.ip = ip;
    publicLink.url = `http://${ip}:${GAME_PORT}`;

    const nodes = await checkOutside(ip, GAME_PORT);
    const open = nodes.filter((n) => n.ok === true).length;
    const closed = nodes.filter((n) => n.ok === false).length;
    publicLink.nodes = nodes;
    publicLink.open = open;
    publicLink.closed = closed;
    publicLink.checkedAt = Date.now();
    publicLink.error = null;
    publicLink.status = open > 0 ? 'open' : closed > 0 ? 'closed' : 'unknown';
  } catch (err) {
    // Keep the last verdict: one failed check is not proof the link broke.
    publicLink.error = err.name === 'TimeoutError' ? 'the outside check timed out' : String(err.message || err);
    if (!publicLink.checkedAt) publicLink.status = 'unknown';
  } finally {
    publicBusy = false;
  }
}

function publicSnapshot() {
  return { ...publicLink, intervalMs: PUBLIC_CHECK_MS };
}

async function summary() {
  const out = { fetchedAt: Date.now(), gameUrl: GAME_URL, online: false, error: null, publicLink: publicSnapshot() };
  let status;
  try {
    status = await getJson(`${GAME_URL}/api/status`);
  } catch (err) {
    out.error = err.name === 'TimeoutError' ? 'game server timed out' : 'game server unreachable';
    return out;
  }
  out.online = true;
  out.status = {
    status: status.status,
    version: status.version,
    serverTime: status.serverTime,
    maxPlayers: status.maxPlayers,
    requiresPassword: status.requiresPassword,
  };
  out.round = status.round || {};
  out.roster = status.roster || {};

  const auth = ADMIN_TOKEN ? { authorization: `Bearer ${ADMIN_TOKEN}` } : {};
  try {
    const admin = await getJson(`${GAME_URL}/api/admin/status`, auth);
    if (typeof admin.uptimeSec === 'number') out.uptimeSec = admin.uptimeSec;
  } catch (err) {
    if (err.status !== 401 && err.status !== 403 && err.status !== 404) {
      // Not fatal: the page simply omits uptime.
    }
  }
  try {
    const listed = await getJson(`${GAME_URL}/api/admin/players`, auth);
    out.players = (listed.players || []).filter((p) => !isBot(p));
  } catch (err) {
    out.players = null;
    out.playersError =
      err.status === 401 || err.status === 403
        ? 'player names need ADMIN_TOKEN'
        : 'player list unavailable';
  }
  return out;
}

/** Last `count` lines without loading a whole (possibly large) log file. */
function tailLines(file, count) {
  const st = fs.statSync(file);
  const window = 512 * 1024;
  const start = Math.max(0, st.size - window);
  const len = st.size - start;
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buf, 0, len, start);
  } finally {
    fs.closeSync(fd);
  }
  const lines = buf.toString('utf8').split('\n');
  if (start > 0) lines.shift(); // first line is a fragment
  return {
    file,
    size: st.size,
    mtime: st.mtimeMs,
    partial: start > 0,
    lines: lines.map((l) => l.replace(/\r$/, '')).filter(Boolean).slice(-count),
  };
}

const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Voxel FPS · live ops</title>
<style>
  :root {
    --bg: #0d1117; --panel: #161b22; --line: #232b36; --text: #e6edf3; --muted: #8b98a9;
    --blue: #4f9cf9; --red: #f4645f; --green: #3fb950; --amber: #d29922;
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--text);
    font: 14px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  .wrap { max-width: 1100px; margin: 0 auto; padding: 22px 20px 40px; }
  header { display: flex; align-items: baseline; gap: 14px; flex-wrap: wrap; margin-bottom: 18px; }
  h1 { font-size: 19px; margin: 0; letter-spacing: .2px; }
  h1 span { color: var(--muted); font-weight: 400; font-size: 13px; margin-left: 8px; }
  .spacer { flex: 1; }
  .pill { border: 1px solid var(--line); background: var(--panel); color: var(--muted);
    border-radius: 999px; padding: 3px 11px; font-size: 12px; white-space: nowrap; }
  .pill.on { color: var(--green); border-color: #1e4027; }
  .pill.off { color: var(--red); border-color: #4a2222; }
  button { font: inherit; font-size: 12px; color: var(--text); background: var(--panel);
    border: 1px solid var(--line); border-radius: 7px; padding: 4px 10px; cursor: pointer; }
  button:hover { border-color: #33405180; }
  .grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
  @media (max-width: 760px) { .grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 11px; padding: 13px 15px; }
  .card h2 { margin: 0 0 8px; font-size: 11px; font-weight: 600; letter-spacing: .09em;
    text-transform: uppercase; color: var(--muted); }
  .big { font-size: 24px; font-weight: 650; font-variant-numeric: tabular-nums; }
  .sub { color: var(--muted); font-size: 12px; margin-top: 2px; }
  .teams { display: flex; gap: 10px; margin-top: 12px; }
  .team { flex: 1; background: var(--panel); border: 1px solid var(--line); border-radius: 11px; padding: 12px 14px; }
  .team .n { font-size: 20px; font-weight: 650; font-variant-numeric: tabular-nums; }
  .team.blue .n { color: var(--blue); } .team.red .n { color: var(--red); }
  .bar { height: 6px; border-radius: 999px; background: #1f2733; overflow: hidden; margin-top: 8px; }
  .bar > i { display: block; height: 100%; background: var(--green); border-radius: 999px; transition: width .4s; }
  .alert { display: none; margin: 14px 0 0; padding: 10px 13px; border-radius: 9px;
    border: 1px solid #4a2222; background: #2a1616; color: #ffb4b0; font-size: 13px; }
  .alert.show { display: block; }
  .pubbar { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
  .puburl { font: 650 17px/1.25 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    color: var(--blue); text-decoration: none; word-break: break-all; }
  .puburl:hover { text-decoration: underline; }
  .copybtn { font-size: 11px; padding: 3px 10px; }
  .copybtn.ok { color: var(--green); border-color: #1e4027; }
  .links { margin-top: 12px; border-top: 1px solid var(--line); padding-top: 11px;
    display: flex; flex-direction: column; gap: 7px; }
  .linkrow { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .linklabel { flex: 0 0 82px; font-size: 11px; font-weight: 600; letter-spacing: .08em;
    text-transform: uppercase; color: var(--muted); }
  .linklabel.blue { color: var(--blue); } .linklabel.red { color: var(--red); }
  .linkurl { flex: 1 1 260px; min-width: 0; font: 12px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    color: #9fb0c4; word-break: break-all; }
  .nodes { display: flex; gap: 6px; flex-wrap: wrap; margin-top: 9px; }
  .node { font-size: 11px; padding: 1px 8px; border-radius: 999px;
    border: 1px solid var(--line); color: var(--muted); font-variant-numeric: tabular-nums; }
  .node.ok { color: var(--green); border-color: #1e4027; }
  .node.bad { color: var(--red); border-color: #4a2222; }
  section { margin-top: 16px; }
  table { width: 100%; border-collapse: collapse; font-variant-numeric: tabular-nums; }
  th, td { text-align: left; padding: 7px 8px; border-bottom: 1px solid var(--line); font-size: 13px; }
  th { color: var(--muted); font-size: 11px; letter-spacing: .08em; text-transform: uppercase; font-weight: 600; }
  tr:last-child td { border-bottom: 0; }
  .tag { font-size: 11px; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--line); }
  .tag.blue { color: var(--blue); } .tag.red { color: var(--red); }
  .tag.dead { color: var(--muted); } .tag.alive { color: var(--green); } .tag.spectating { color: var(--amber); }
  .empty { color: var(--muted); font-size: 13px; padding: 6px 2px; }
  .logcard { padding: 0; overflow: hidden; }
  .loghead { display: flex; align-items: center; gap: 10px; padding: 11px 14px; border-bottom: 1px solid var(--line); }
  .loghead h2 { margin: 0; }
  .loghead .meta { color: var(--muted); font-size: 12px; margin-left: auto; }
  #log { margin: 0; padding: 10px 14px 14px; height: 420px; overflow: auto; font: 12px/1.6
    ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre-wrap; word-break: break-word; }
  #log .t { color: #6b7787; }
  #log .i { color: #9fb0c4; }
  #log .w { color: var(--amber); }
  #log .e { color: var(--red); }
  #log .d { color: #6b7787; }
  footer { margin-top: 14px; color: var(--muted); font-size: 12px; display: flex; gap: 14px; flex-wrap: wrap; }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>Voxel FPS <span>live ops</span></h1>
    <span class="spacer"></span>
    <span id="conn" class="pill">connecting…</span>
    <span id="next" class="pill">refresh in 5s</span>
    <button id="pause" type="button">Pause</button>
  </header>

  <div class="grid">
    <div class="card"><h2>Round</h2><div class="big" id="round">—</div><div class="sub" id="roundSub">—</div></div>
    <div class="card"><h2>Clock</h2><div class="big" id="clock">—</div><div class="sub" id="clockSub">—</div></div>
    <div class="card"><h2>Humans</h2><div class="big" id="humans">—</div><div class="sub" id="humansSub">—</div></div>
    <div class="card"><h2>Uptime</h2><div class="big" id="uptime">—</div><div class="sub" id="uptimeSub">—</div></div>
  </div>

  <div class="teams">
    <div class="team blue"><h2 style="margin:0 0 4px;font-size:11px;letter-spacing:.09em;text-transform:uppercase;color:var(--muted)">Blue</h2>
      <div class="n" id="blue">—</div><div class="bar"><i id="blueBar" style="width:0%"></i></div></div>
    <div class="team red"><h2 style="margin:0 0 4px;font-size:11px;letter-spacing:.09em;text-transform:uppercase;color:var(--muted)">Red</h2>
      <div class="n" id="red">—</div><div class="bar"><i id="redBar" style="width:0%;background:var(--red)"></i></div></div>
  </div>

  <div class="alert" id="alert"></div>
  <div class="alert" id="pubbanner"></div>

  <section class="card">
    <h2>Public link</h2>
    <div class="pubbar">
      <a id="puburl" class="puburl" rel="noreferrer" target="_blank">—</a>
      <span id="pubpill" class="pill">checking…</span>
      <button id="copypublic" class="copybtn" type="button">Copy</button>
    </div>
    <div class="sub" id="pubsub">asking check-host.net from outside vantage points…</div>
    <div class="nodes" id="pubnodes"></div>
    <div class="links">
      <div class="linkrow">
        <span class="linklabel blue">Blue team</span>
        <code class="linkurl" id="linkblue">—</code>
        <button id="copyblue" class="copybtn" type="button">Copy</button>
      </div>
      <div class="linkrow">
        <span class="linklabel red">Red team</span>
        <code class="linkurl" id="linkred">—</code>
        <button id="copyred" class="copybtn" type="button">Copy</button>
      </div>
    </div>
  </section>

  <section class="card">
    <h2>Online now</h2>
    <div id="players" class="empty">—</div>
  </section>

  <section class="card logcard">
    <div class="loghead">
      <h2>Server log</h2>
      <span class="meta" id="logMeta">—</span>
    </div>
    <pre id="log"></pre>
  </section>

  <footer>
    <span id="source">—</span>
    <span id="updated">—</span>
  </footer>
</div>
<script>
const REFRESH_MS = ${REFRESH_MS};
const LOG_LINES = ${DEFAULT_LINES};
const $ = (id) => document.getElementById(id);
let paused = false;
let tick = REFRESH_MS / 1000;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clock = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
const mmss = (s) => { const t = Math.max(0, Math.round(s)); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); };
const up = (s) => { s = Math.max(0, Math.round(s)); const d = Math.floor(s/86400), h = Math.floor(s%86400/3600), m = Math.floor(s%3600/60);
  return d ? d + 'd ' + h + 'h' : h ? h + 'h ' + String(m).padStart(2,'0') + 'm' : m ? m + 'm ' + String(s%60).padStart(2,'0') + 's' : s + 's'; };
const ago = (s) => { s = Math.max(0, Math.round(s));
  return s < 60 ? s + 's' : s < 3600 ? Math.round(s / 60) + ' min' : Math.round(s / 3600) + ' h'; };

// The links players get. The invite URLs are the same shape the game's own
// "Invite a friend" button copies (?mode=online&team=blue|red), which boots the
// client straight into that team on whichever server served the page.
let shareUrls = { public: '', blue: '', red: '' };

function legacyCopy(text) {
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch (err) {
    return false;
  }
}

function copyLink(text, btn) {
  if (!text) return;
  const flash = (label) => {
    btn.textContent = label;
    btn.classList.toggle('ok', label === 'Copied');
    clearTimeout(btn._flash);
    btn._flash = setTimeout(() => { btn.textContent = 'Copy'; btn.classList.remove('ok'); }, 2000);
  };
  const fallback = () => flash(legacyCopy(text) ? 'Copied' : 'Ctrl+C');
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(() => flash('Copied'), fallback);
  } else {
    fallback();
  }
}

$('copypublic').addEventListener('click', () => copyLink(shareUrls.public, $('copypublic')));
$('copyblue').addEventListener('click', () => copyLink(shareUrls.blue, $('copyblue')));
$('copyred').addEventListener('click', () => copyLink(shareUrls.red, $('copyred')));

function renderPublic(p) {
  if (!p) return;
  const url = $('puburl');
  if (p.url) { url.textContent = p.url; url.href = p.url; }
  else { url.textContent = '—'; url.removeAttribute('href'); }

  // No regex here: the page is a template literal, and an escaped slash would
  // reach the browser as a broken one.
  let base = String(p.url || '');
  while (base.endsWith('/')) base = base.slice(0, -1);
  shareUrls = {
    public: base,
    blue: base ? base + '/?mode=online&team=blue' : '',
    red: base ? base + '/?mode=online&team=red' : '',
  };
  $('linkblue').textContent = shareUrls.blue || '—';
  $('linkred').textContent = shareUrls.red || '—';

  const pill = $('pubpill'), sub = $('pubsub'), banner = $('pubbanner'), nodes = $('pubnodes');
  const total = p.open + p.closed;
  const since = p.checkedAt ? 'checked ' + ago((Date.now() - p.checkedAt) / 1000) + ' ago' : '';
  const every = 're-checked every ' + Math.round((p.intervalMs || 180000) / 60000) + ' min';

  nodes.innerHTML = (p.nodes || []).map((n) => {
    const cls = n.ok === true ? 'ok' : n.ok === false ? 'bad' : '';
    const mark = n.ok === true ? '✓' : n.ok === false ? '✗' : '·';
    return '<span class="node ' + cls + '" title="' + esc(n.detail || '') + '">' + esc(n.name) + ' ' + mark + '</span>';
  }).join('');

  if (p.status === 'open') {
    pill.textContent = 'reachable'; pill.className = 'pill on';
    banner.classList.remove('show');
    sub.textContent = 'OPEN from ' + p.open + '/' + total + ' outside nodes · ' + [since, every].filter(Boolean).join(' · ');
  } else if (p.status === 'closed') {
    pill.textContent = 'not reachable'; pill.className = 'pill off';
    sub.textContent = 'no outside node could connect · ' + [since, every].filter(Boolean).join(' · ');
    banner.textContent = 'Public link broken — nobody outside can reach ' + (p.url || 'this server') +
      '. The router port forward may be off, or the line got a new public IP. Local and LAN play still work.';
    banner.classList.add('show');
  } else if (p.status === 'checking') {
    pill.textContent = 'checking…'; pill.className = 'pill';
    sub.textContent = 'asking check-host.net from outside vantage points…';
    banner.classList.remove('show');
  } else {
    pill.textContent = 'check failed'; pill.className = 'pill';
    sub.textContent = 'no verdict yet' + (p.error ? ' — ' + p.error : '') + ' · retrying every ' +
      Math.round((p.intervalMs || 180000) / 60000) + ' min';
    banner.classList.remove('show');
  }

  if (p.error && p.checkedAt) sub.textContent += ' · last check error: ' + p.error;
  if (p.previousIp && p.changedAt && Date.now() - p.changedAt < 30 * 60000) {
    sub.textContent += ' · public IP changed from ' + p.previousIp;
  }
}

function renderSummary(d) {
  renderPublic(d.publicLink);
  const conn = $('conn');
  if (!d.online) {
    conn.textContent = 'server offline'; conn.className = 'pill off';
    $('alert').textContent = 'Game server not answering at ' + d.gameUrl + ' — ' + (d.error || 'unreachable');
    $('alert').classList.add('show');
    return;
  }
  $('alert').classList.remove('show');
  conn.textContent = 'server online'; conn.className = 'pill on';

  const r = d.round || {}, roster = d.roster || {};
  const intermission = r.phase === 'intermission';
  const left = Math.max(0, Number(intermission ? r.intermission : r.timeLeft) || 0);
  const flip = d.status.serverTime + left * 1000;

  $('round').textContent = r.round ?? '—';
  $('roundSub').textContent = 'blue ' + (r.wins?.blue ?? 0) + ' — ' + (r.wins?.red ?? 0) + ' red rounds won';
  $('clock').textContent = mmss(left);
  $('clockSub').textContent = intermission ? 'intermission · next round ' + clock(flip)
    : r.phase ? r.phase + ' · ends ' + clock(flip) : '—';
  $('humans').textContent = (roster.humans ?? 0) + '/' + (d.status.maxPlayers ?? '?');
  $('humansSub').textContent = (roster.bots ?? 0) + ' bots · ' + (roster.total ?? 0) + ' players';
  $('uptime').textContent = typeof d.uptimeSec === 'number' ? up(d.uptimeSec) : '—';
  $('uptimeSub').textContent = typeof d.uptimeSec === 'number' ? 'since ' + clock(d.status.serverTime - d.uptimeSec * 1000) : 'admin status unavailable';

  const blue = roster.blue ?? 0, red = roster.red ?? 0, most = Math.max(1, blue, red);
  $('blue').textContent = blue; $('red').textContent = red;
  $('blueBar').style.width = Math.round(blue / most * 100) + '%';
  $('redBar').style.width = Math.round(red / most * 100) + '%';

  $('source').textContent = d.gameUrl;
  $('updated').textContent = 'updated ' + clock(d.fetchedAt);

  const box = $('players');
  if (d.players === null) { box.className = 'empty'; box.textContent = d.playersError || 'player list unavailable'; return; }
  if (!d.players.length) { box.className = 'empty'; box.textContent = 'No humans connected — the match is bots only.'; return; }
  box.className = '';
  box.innerHTML = '<table><thead><tr><th>Name</th><th>Team</th><th>HP</th><th>State</th><th>Round</th></tr></thead><tbody>' +
    d.players.slice().sort((a, b) => String(a.team).localeCompare(String(b.team)) || String(a.name).localeCompare(String(b.name)))
      .map((p) => {
        const state = p.isSpectating ? 'spectating' : p.isDead ? 'dead' : 'alive';
        return '<tr><td>' + esc(p.name) + '</td><td><span class="tag ' + esc(p.team) + '">' + esc(p.team) + '</span></td>' +
          '<td>' + esc(p.hp) + '</td><td><span class="tag ' + state + '">' + state + '</span></td>' +
          '<td>' + (r.round ?? '—') + '</td></tr>';
      }).join('') + '</tbody></table>';
}

function renderLogs(d) {
  if (d.error) { $('logMeta').textContent = d.error; return; }
  $('logMeta').textContent = d.lines.length + ' lines · ' + (d.size / 1024).toFixed(1) + ' KB · UTC' + (d.partial ? ' · tail' : '');
  const atBottom = $('log').scrollHeight - $('log').scrollTop - $('log').clientHeight < 40;
  $('log').innerHTML = d.lines.map((line) => {
    const m = line.match(/^(\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z)\\s+\\[(INFO |WARN |ERROR|DEBUG)\\]\\s+(.*)$/);
    if (!m) return '<div><span class="i">' + esc(line) + '</span></div>';
    const cls = m[2].trim() === 'ERROR' ? 'e' : m[2].trim() === 'WARN' ? 'w' : m[2].trim() === 'DEBUG' ? 'd' : 'i';
    return '<div><span class="t">' + esc(m[1].slice(11, 19)) + '</span> <span class="' + cls + '">' + esc(m[3]) + '</span></div>';
  }).join('');
  if (atBottom) $('log').scrollTop = $('log').scrollHeight;
}

let busy = false;
async function refresh() {
  if (busy) return; // a slow game server must not stack refreshes
  busy = true;
  try {
    const [s, l] = await Promise.all([
      fetch('/api/summary', { cache: 'no-store' }).then((r) => r.json()),
      fetch('/api/logs?lines=' + LOG_LINES, { cache: 'no-store' }).then((r) => r.json()),
    ]);
    renderSummary(s);
    renderLogs(l);
  } catch (err) {
    $('conn').textContent = 'dashboard error'; $('conn').className = 'pill off';
  }
  busy = false;
  tick = REFRESH_MS / 1000;
  $('next').textContent = paused ? 'paused' : 'refresh in ' + tick + 's';
}

// Browsers throttle timers in a background tab, so a page left hidden can show
// an old count; refresh the moment it becomes visible again.
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !paused) refresh();
});

$('pause').addEventListener('click', () => {
  paused = !paused;
  $('pause').textContent = paused ? 'Resume' : 'Pause';
  $('next').textContent = paused ? 'paused' : 'refresh in ' + tick + 's';
  if (!paused) refresh();
});

setInterval(() => {
  if (paused) return;
  tick -= 1;
  if (tick <= 0) refresh();
  else $('next').textContent = 'refresh in ' + tick + 's';
}, 1000);

refresh();
</script>
</body>
</html>`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  res.setHeader('Cache-Control', 'no-store');

  if (url.pathname === '/api/summary') {
    let body;
    try {
      body = await summary();
    } catch (err) {
      body = { fetchedAt: Date.now(), gameUrl: GAME_URL, online: false, error: err.message };
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
    return;
  }

  if (url.pathname === '/api/logs') {
    const asked = Number(url.searchParams.get('lines') || DEFAULT_LINES);
    const count = Number.isFinite(asked) ? Math.max(10, Math.min(1000, Math.trunc(asked))) : DEFAULT_LINES;
    let body;
    try {
      body = tailLines(LOG_FILE, count);
    } catch (err) {
      body = { file: LOG_FILE, lines: [], error: `cannot read ${LOG_FILE}: ${err.code || err.message}` };
    }
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
    return;
  }

  if (url.pathname === '/' || url.pathname === '/index.html') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(page);
    return;
  }

  res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

server.listen(PORT, HOST, () => {
  console.log(`voxel dashboard on http://${HOST}:${PORT} (game ${GAME_URL}, log ${LOG_FILE})`);
  pollPublicLink();
  setInterval(pollPublicLink, PUBLIC_CHECK_MS).unref();
  if (HOST !== '127.0.0.1' && HOST !== 'localhost' && HOST !== '::1') {
    console.log('WARNING: bound beyond loopback — the admin player list and server log are reachable on the network.');
  }
});

for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  });
}

// Resolves server-settings.json into process.env. First import on purpose: the
// bot roster and round clock are read from the environment when their modules
// load, so the file must be applied before anything else runs.
import { activeSettings, settingsWarnings } from './src/server/settingsBoot';
import express, { type Request, type Response } from 'express';
import http from 'http';
import path from 'path';
import { WebSocketServer, WebSocket } from 'ws';
// `vite` is a devDependency, imported only in the development branch below.
// A static import would put require('vite') at the top of the bundled
// dist/server.cjs, so a production install (npm ci --omit=dev, the Docker
// image) would crash before serving anything.
import { ServerGame, GameConnection } from './src/server/serverGame';
import { normalizeIp } from './src/server/banStore';
import { ConnectionLimiter, ConnectionRateWindow, SessionRateLimiter, TokenBucket, connectRateMax, transportCaps } from './src/server/limits';
import { isOriginAllowed, normalizeAllowedOrigins } from './src/server/originGuard';
import { TickClock } from './src/server/tickClock';
import { GAME_VERSION, type ClientMessage } from './src/shared/types';
import { createLogger } from './src/server/logger';
import { openInBrowser, serverBanner } from './src/server/banner';
import type { ConsoleContext } from './src/server/consoleCommands';
import { attachConsole, DEFAULT_STOP_NOTICE_SECONDS } from './src/server/consoleCommands';
import { createGracefulStop, createShutdown } from './src/server/shutdown';
import { LoopHealth } from './src/server/loopHealth';
import { cacheControlFor } from './src/server/staticCache';
import { encodedStatic } from './src/server/compression';
import {
  createCrashReporter, describeThrown, installProcessErrorHandlers, startLoopWatchdog,
} from './src/server/crashReport';

const log = createLogger('server');
/** Host-facing record; joins/kicks/bans land in the same file as the game log. */
const audit = createLogger('audit');

/** `npm start -- --print-config`: the resolved settings, without binding a port. */
if (process.argv.includes('--print-config')) {
  console.log(JSON.stringify(activeSettings, null, 2));
  process.exit(0);
}

// Out-of-band failure reports, configured like ADMIN_TOKEN (process env). Both
// entry points share this file — `npm run dev` (tsx) and `npm start`
// (dist/server.cjs) — so the dev unit and the public server are covered by the
// same handlers, and a boot that dies before the listener is reported too.
const crashReporter = createCrashReporter({
  url: process.env.ALERT_WEBHOOK_URL,
  service: process.env.ALERT_SERVICE,
  environment: process.env.ALERT_ENVIRONMENT || process.env.NODE_ENV || 'development',
  release: GAME_VERSION,
  log: (level, message) => (level === 'error' ? log.error(message) : log.warn(message)),
});
installProcessErrorHandlers({
  reporter: crashReporter,
  log: (level, message) => (level === 'error' ? log.error(message) : log.warn(message)),
});
log.info(crashReporter.enabled
  ? `error reporting enabled service=${crashReporter.service}`
  : 'error reporting off (set ALERT_WEBHOOK_URL to report crashes off-host)');

interface AliveWebSocket extends WebSocket {
  isAlive: boolean;
  /** Consecutive keepalive windows that arrived without any traffic. */
  missedPings?: number;
  clientIp?: string;
}

/** Simple timing-safe-ish comparison for the admin token. */
function tokenOk(provided: string | undefined, required: string): boolean {
  // An empty requirement authorizes nothing: with no ADMIN_TOKEN the admin API is
  // loopback-only, and that decision belongs to adminAuth, not to this compare.
  if (!required || !provided) return false;
  if (provided.length !== required.length) return false;
  let diff = 0;
  for (let i = 0; i < provided.length; i++) diff |= provided.charCodeAt(i) ^ required.charCodeAt(i);
  return diff === 0;
}

async function startServer() {
  const app = express();
  // server-settings.json -> environment -> default, already resolved and
  // validated. Hosted platforms (Render, Railway, Fly.io) still win via PORT.
  const PORT = activeSettings.port;
  // Bind address: loopback keeps a local or test server off the network (and
  // avoids a firewall prompt on Windows). Hosted platforms still reach the
  // container through their own proxy, so the default stays public.
  const HOST = process.env.HOST || '0.0.0.0';
  const startedAt = Date.now();
  // Resolved before any route, not down by the transport code: /api/status
  // reports these numbers, and it has to answer with the limits this process is
  // actually running under (env overrides applied), not a second guess.
  const caps = transportCaps(activeSettings.maxPlayers);
  const transportLimits = {
    seats: caps.seats,
    sseMaxSessions: caps.sseTotal,
    sseMaxPerIp: caps.ssePerIp,
    wsMaxClients: caps.wsTotal,
    wsMaxPerIp: caps.wsPerIp,
  };
  // Answers /api/health; boot counts as its first beat (see loopHealth.ts).
  const loopHealth = new LoopHealth();
  // The health endpoint can only tell whoever asks; a loop nobody is watching
  // needs the report pushed out. One alert per stale episode, plus recovery.
  const stopLoopWatchdog = startLoopWatchdog({
    reporter: crashReporter,
    health: loopHealth,
    log: (level, message) => log[level](message),
  });
  for (const warning of settingsWarnings) log.warn(warning);

  // Nothing a client needs, and it names the framework for free.
  app.disable('x-powered-by');
  // Client messages are tiny. Refuse oversized HTTP bodies before parsing.
  app.use(express.json({ limit: '64kb' }));

  // Cross-origin session guard. /api/game/events hands out a session token on
  // open and /api/game/message or the socket then drives the match, so a page on
  // another site must not be able to open a session through a visitor's browser.
  // Same-origin and Origin-less requests pass; ALLOWED_ORIGINS covers a client
  // served from another host. The project's GitHub Pages build is always
  // allowed, because it is the static public client for this server. A
  // third-party page gets no CORS header and is refused on the session
  // endpoints.
  const PAGES_ORIGIN = 'https://zakker111.github.io';
  const ALLOWED_ORIGINS = [...new Set([
    ...normalizeAllowedOrigins(process.env.ALLOWED_ORIGINS),
    PAGES_ORIGIN,
  ])];
  log.info(
    ALLOWED_ORIGINS.length
      ? `origin policy: same-origin + ${ALLOWED_ORIGINS.join(', ')}`
      : 'origin policy: same-origin only (set ALLOWED_ORIGINS for a client on another host)',
  );
  const originAllowedFor = (req: express.Request): boolean => isOriginAllowed(
    { origin: req.headers.origin, secFetchSite: req.headers['sec-fetch-site'] },
    req.headers.host,
    ALLOWED_ORIGINS,
  );
  const refuseForeignOrigin = (req: express.Request, res: express.Response): boolean => {
    if (originAllowedFor(req)) return false;
    const seen = req.headers.origin ?? req.headers['sec-fetch-site'] ?? 'unknown';
    log.warn(`cross-origin request refused origin=${seen} path=${req.path}`);
    res.status(403).json({ error: 'Cross-origin game requests are not allowed' });
    return true;
  };

  // CORS is answered per caller rather than with a wildcard. A static client
  // (the GitHub Pages build) is served from another host, and that host has to be
  // in ALLOWED_ORIGINS; a third-party page gets no CORS header at all, so it can
  // neither read /api/status nor post a game message. Requests without an Origin
  // (scripts, the CLI) are unaffected either way.
  app.use('/api', (req, res, next) => {
    // CORS answers differ per caller, so no cache may reuse one answer for
    // another origin — not the browser's own heuristic cache, not a proxy. The
    // API answers are live state anyway, so none of it is worth caching.
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Vary', 'Origin');
    const origin = req.headers.origin;
    if (typeof origin === 'string' && originAllowedFor(req)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  const server = http.createServer(app);

  // Create game instance & WebSocket server
  const game = new ServerGame();
  // A normal frame is far smaller than this. The old 100 MiB default let a
  // single client force a huge parse before the message budget saw it.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const MAX_OUTBOUND_BUFFER_BYTES = 512 * 1024;

  // Health and status check endpoints
  app.get('/api/health', (_req, res) => {
    // Health means the game loop is advancing, not just that Express is up: a
    // loop whose frames all throw still answers HTTP but simulates nothing.
    // 503 (not a 200 carrying a flag) is what `curl -f` in the Docker
    // HEALTHCHECK and Render's probe fail on.
    const loop = loopHealth.check();
    res.status(loop.ok ? 200 : 503).json({
      status: loop.ok ? 'ok' : 'unhealthy',
      time: Date.now(),
      lastTickAgoMs: loop.lastOkAgoMs,
      staleAfterMs: loop.staleMs,
    });
  });

  app.get('/api/status', (_req, res) => {
    res.json({
      status: 'online',
      serverTime: Date.now(),
      connectedPlayers: wss.clients.size + sseSessions.size,
      tickRate: 20,
      version: GAME_VERSION,
      // Arena side length, so a client can size its own world before joining.
      mapSize: activeSettings.mapSize,
      // Live head-count (bots included): `connectedPlayers` is human sessions
      // (WebSocket and SSE), so an active bot match would otherwise look empty
      // to monitoring.
      roster: game.getRosterCounts(),
      activeBots: game.getActiveBotCount(),
      // Host policy: the lobby asks for a password only when this says so, and
      // the server row can show the seat cap.
      maxPlayers: activeSettings.maxPlayers,
      // The resolved transport ceilings, so monitoring can see a deploy's real
      // limits instead of reading the startup log line.
      transport: transportLimits,
      private: activeSettings.private,
      requiresPassword: activeSettings.private && !!activeSettings.password,
      // Round clock: lets ops see which round is live without opening the game.
      round: game.getRoundSnapshot(),
      // Seconds a dead player waits before respawning (RESPAWN_SECONDS).
      respawnSeconds: activeSettings.respawnSeconds,
    });
  });

  // ---------------- Admin API (CLI + curl) ----------------
  const ADMIN_TOKEN = process.env.ADMIN_TOKEN || '';
  if (!ADMIN_TOKEN) {
    log.warn('ADMIN_TOKEN not set — admin API open to localhost only. Set ADMIN_TOKEN to allow remote access.');
  }

  // Client identity for per-IP caps and IP bans. X-Forwarded-For is client
  // controlled, so it is only honoured when the deployment really sits behind a
  // reverse proxy (TRUST_PROXY=1). Otherwise a caller could rotate fake IPs to
  // dodge the caps and bans, or forge one to get another player banned.
  const TRUST_PROXY = process.env.TRUST_PROXY === '1';
  // Headers a forwarding proxy (cloudflared, nginx, a tunnel) stamps on a request
  // it relayed. A loopback socket alone does not mean "this machine": a tunnel
  // also connects from 127.0.0.1, so without this every player behind it looked
  // like one client and the admin API looked local. Presence is the whole test,
  // and all four names have to stay: cloudflared stamps cf-ray and
  // cf-connecting-ip, the nginx option in DEPLOYMENT.md stamps X-Real-IP and
  // X-Forwarded-For, and dropping either pair fails open — the server would
  // treat the internet's requests as local.
  const PROXY_HEADERS = ['cf-connecting-ip', 'cf-ray', 'x-forwarded-for', 'x-real-ip'];
  // The subset of those headers that carries the client's address (cf-ray is a
  // presence-only marker). The caps, IP bans and the join audit read the same
  // list the admin path calls "relayed", so one caller cannot be remote for
  // kick/ban and still 127.0.0.1 for everything the players touch: cloudflared
  // stamps cf-connecting-ip and the nginx option in DEPLOYMENT.md stamps
  // X-Real-IP and X-Forwarded-For, and all three resolve the same way.
  const CLIENT_IP_HEADERS = ['cf-connecting-ip', 'x-real-ip', 'x-forwarded-for'];
  const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
  const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1', '::ffff:127.0.0.1']);
  const socketIpOf = (req: { socket: { remoteAddress?: string } }): string =>
    normalizeIp(req.socket.remoteAddress);
  /** A request is local only when its Host names loopback too. A page on
   *  evil.example that resolves to 127.0.0.1 (DNS rebinding) sends that name
   *  in Host, so it cannot borrow the tokenless admin fallback. */
  const hostIsLoopback = (req: { headers: http.IncomingHttpHeaders }): boolean => {
    const raw = req.headers.host;
    if (typeof raw !== 'string' || !raw.trim()) return false;
    const host = raw.trim().toLowerCase();
    let hostname = host;
    if (host.startsWith('[')) {
      const end = host.indexOf(']');
      if (end < 0) return false;
      hostname = host.slice(0, end + 1);
    } else {
      const colon = host.indexOf(':');
      if (colon >= 0) hostname = host.slice(0, colon);
    }
    return LOOPBACK_HOSTS.has(hostname);
  };
  const originIsLoopback = (req: { headers: http.IncomingHttpHeaders }): boolean => {
    const origin = req.headers.origin;
    if (typeof origin !== 'string' || !origin.trim()) return true;
    try {
      const host = new URL(origin).hostname.toLowerCase();
      return LOOPBACK_HOSTS.has(host) || host === '[::1]';
    } catch {
      return false;
    }
  };
  const relayed = (req: { headers: http.IncomingHttpHeaders }): boolean =>
    PROXY_HEADERS.some((name) => req.headers[name] !== undefined);
  /** The client address a front end stamped on the request, or null if no header
   *  carries one (a bare cf-ray marks it relayed but names nobody). */
  const relayedClientIp = (req: { headers: http.IncomingHttpHeaders }): string | null => {
    for (const name of CLIENT_IP_HEADERS) {
      const value = req.headers[name];
      const raw = Array.isArray(value) ? value[0] : value;
      if (typeof raw !== 'string' || !raw.trim()) continue;
      // X-Forwarded-For is appended by each proxy; nginx's $proxy_add_forwarded_for
      // keeps a client-supplied first entry. The rightmost hop is the one our
      // trusted proxy saw, so a caller cannot rotate fake addresses in front.
      const parts = raw.split(',').map((part) => part.trim()).filter(Boolean);
      if (!parts.length) continue;
      const picked = name === 'x-forwarded-for' ? parts[parts.length - 1] : parts[0];
      return normalizeIp(picked);
    }
    return null;
  };
  const clientIpOf = (req: {
    headers: http.IncomingHttpHeaders;
    socket: { remoteAddress?: string };
  }): string => {
    if (TRUST_PROXY) {
      const forwarded = relayedClientIp(req);
      if (forwarded) return forwarded;
    }
    const peer = socketIpOf(req);
    // A loopback peer that stamped a client address is our own tunnel: trust
    // that header, so per-IP caps and bans see the real player instead of
    // treating everyone behind the tunnel as 127.0.0.1. Every address header a
    // supported front end sends counts, not just Cloudflare's, or the nginx
    // path would be remote for admin and loopback here. That is a local trust
    // decision, not authentication: a process already on this machine can pick
    // its own client IP for caps, bans and the join audit — and can already
    // reach the admin API without a token — so it gains no reach it lacked.
    if (LOOPBACK_IPS.has(peer)) return relayedClientIp(req) ?? peer;
    return peer;
  };

  const adminAuth = (req: express.Request, res: express.Response, next: express.NextFunction) => {
    // Two ways in. An unrelayed loopback caller — the `npm run who` /
    // `npm run admin` CLI on this same box — is the operator's own shell, so it
    // keeps working with or without ADMIN_TOKEN; the token gates the tunnel URL,
    // it does not make local tooling log in. A relayed request is never local,
    // however its socket looks (a tunnel also connects from 127.0.0.1), so it
    // needs the token, and with ADMIN_TOKEN unset nothing remote gets in at all.
    // The "localhost-only" fallback is decided from the REAL socket address, so
    // a forged X-Forwarded-For can never reach kick/ban while ADMIN_TOKEN is
    // unset.
    const socketIp = socketIpOf(req);
    const ip = clientIpOf(req);
    // One rule, shared with clientIpOf: a loopback socket that nothing relayed.
    const isLocal = LOOPBACK_IPS.has(socketIp) && !relayed(req)
      && hostIsLoopback(req) && originIsLoopback(req);
    const header = req.headers.authorization || '';
    const queryToken = typeof req.query.token === 'string' ? req.query.token : '';
    const provided = header.startsWith('Bearer ') ? header.slice(7) : queryToken;
    if (isLocal || tokenOk(provided, ADMIN_TOKEN)) {
      return next();
    }
    log.warn(`admin request denied from ${ip} (socket ${socketIp})`);
    res.status(401).json({ error: 'Unauthorized: provide Authorization: Bearer <ADMIN_TOKEN>' });
  };

  const findTargets = (target: string): string[] => {
    // exact player id, else name match (case-insensitive)
    if (game.listPlayers().some((p) => p.id === target)) return [target];
    return game
      .listPlayers()
      .filter((p) => p.name.toLowerCase() === target.toLowerCase())
      .map((p) => p.id);
  };

  app.get('/api/admin/status', adminAuth, (_req, res) => {
    res.json({
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      players: game.listPlayers().length,
      bans: game.bans.list().length,
      banFile: game.bans.filePath,
      tickRate: 20,
    });
  });

  app.get('/api/admin/players', adminAuth, (_req, res) => {
    res.json({ players: game.listPlayers() });
  });

  // A restart is announced before it happens: the restart script posts the
  // notice here, waits, and only then stops the process. Without this the
  // players would just lose the socket with no word.
  app.post('/api/admin/announce', adminAuth, (req, res) => {
    const message = String((req.body && req.body.message) || '').trim().slice(0, 200);
    if (!message) return res.status(400).json({ error: 'Missing "message"' });
    const players = game.listPlayers().length;
    game.announce(message);
    log.info(`ADMIN announce: "${message}" (${players} player(s))`);
    res.json({ ok: true, players, message });
  });

  app.get('/api/admin/bans', adminAuth, (_req, res) => {
    res.json({ bans: game.bans.list() });
  });

  app.post('/api/admin/kick', adminAuth, (req, res) => {
    const { target, reason } = req.body || {};
    if (!target) return res.status(400).json({ error: 'Missing "target" (playerId or name)' });
    const ids = findTargets(String(target));
    if (!ids.length) return res.status(404).json({ error: `No connected player matches "${target}"` });
    for (const id of ids) game.kickPlayer(id, reason || 'kicked by admin', false);
    log.info(`ADMIN kick: ${ids.join(',')} reason="${reason || 'n/a'}"`);
    res.json({ ok: true, kicked: ids });
  });

  // Debug-only: force a player death without a shot, for tests and tooling.
  // Admin-gated (localhost or ADMIN_TOKEN), so it is never reachable by players.
  app.post('/api/admin/kill', adminAuth, (req, res) => {
    const { target, attacker } = req.body || {};
    if (!target) return res.status(400).json({ error: 'Missing "target" (playerId or name)' });
    const ids = findTargets(String(target));
    if (!ids.length) return res.status(404).json({ error: `No connected player matches "${target}"` });
    const attackerIds = attacker ? findTargets(String(attacker)) : [];
    const attackerId = attackerIds[0];
    const killed = [];
    for (const id of ids) {
      if (game.debugForceDeath(id, attackerId)) killed.push(id);
    }
    log.info(`ADMIN kill: ${killed.join(',')} attacker=${attackerId || 'none'}`);
    res.json({ ok: true, killed });
  });

  app.post('/api/admin/ban', adminAuth, (req, res) => {
    const { kind = 'ip', value, reason } = req.body || {};
    if (!value) return res.status(400).json({ error: 'Missing "value" (ip or name)' });
    if (kind !== 'ip' && kind !== 'name') return res.status(400).json({ error: 'kind must be "ip" or "name"' });
    const kicked: string[] = [];
    if (kind === 'ip') {
      const norm = normalizeIp(String(value));
      const before = new Set(game.listPlayers().map((p) => p.id));
      game.banIp(norm, reason || 'banned by admin');
      const after = new Set(game.listPlayers().map((p) => p.id));
      for (const id of before) if (!after.has(id)) kicked.push(id);
    } else {
      game.bans.add('name', String(value).toLowerCase(), reason || 'banned by admin');
      const ids = game.listPlayers().filter((p) => p.name.toLowerCase() === String(value).toLowerCase()).map((p) => p.id);
      for (const id of ids) { game.kickPlayer(id, reason || 'banned by admin', true); kicked.push(id); }
      log.info(`ADMIN name-ban: ${value} reason="${reason || 'n/a'}"`);
    }
    res.json({ ok: true, kicked, bansTotal: game.bans.list().length });
  });

  app.post('/api/admin/unban', adminAuth, (req, res) => {
    const { kind = 'ip', value } = req.body || {};
    if (!value) return res.status(400).json({ error: 'Missing "value" (ip or name)' });
    if (kind !== 'ip' && kind !== 'name') return res.status(400).json({ error: 'kind must be "ip" or "name"' });
    const removed = kind === 'ip' ? game.unbanIp(String(value)) : game.bans.remove('name', String(value));
    res.json({ ok: true, removed });
  });

  // ---------------- SSE fallback sessions ----------------
  // Every SSE GET registers a server-side player, and EventSource reconnects on
  // its own — so a client that keeps losing the stream minted a new "unnamed"
  // ghost player per attempt, each one receiving state and occupying a slot.
  // Bound the sessions and make teardown run exactly once per session.
  // Sized from the seats this server offers (see transportCaps): a full lobby on
  // one transport, plus the reconnect overlaps a reload creates, with the per-IP
  // cap holding a whole NAT/hairpin lobby. Env overrides still win. The numbers
  // are resolved at the top of startServer, because /api/status reports them.
  log.info(
    `transport caps: ${caps.seats} seats → SSE ${caps.sseTotal} (${caps.ssePerIp}/ip), WS ${caps.wsTotal} (${caps.wsPerIp}/ip)`,
  );
  const SSE_MAX_SESSIONS = caps.sseTotal;
  const SSE_MAX_PER_IP = caps.ssePerIp;
  // The caps above bound how many connections stand open at once, not how fast
  // they are opened and closed. Both transports spend one shared window, so
  // alternating between them is not a way around the limit.
  // A lobby on one address must be able to arrive (and reconnect) together, so
  // the shared window is sized from the seats rather than left at ten.
  const CONNECT_RATE_MAX = Number(process.env.CONNECT_RATE_MAX) || connectRateMax(caps.seats);
  const CONNECT_RATE_WINDOW_MS = Number(process.env.CONNECT_RATE_WINDOW_MS) || 10_000;
  const connectRate = new ConnectionRateWindow(CONNECT_RATE_MAX, CONNECT_RATE_WINDOW_MS);
  const sseSessions = new Map<string, { ip: string; res: express.Response }>();
  let lastSseRejectLog = 0;

  // ---------------- Message budget (both transports) ----------------
  // One player's input stream — 20Hz input plus shooting, building and driving —
  // fits comfortably in 60/s sustained. A WebSocket spends this budget per
  // socket. The HTTP fallback authenticates by session token and can be driven
  // from many connections at once, so it spends the same budget per session.
  // The WS_MSG_* names are what existing deploys already set for the socket
  // budget; both transports now share them.
  const MSG_RATE = Number(process.env.WS_MSG_RATE) || 60;
  const MSG_BURST = Number(process.env.WS_MSG_BURST) || 120;
  const httpLimiter = new SessionRateLimiter(MSG_RATE, MSG_BURST);
  let lastHttpOverBudgetLog = 0;

  /** Tear down one fallback session: close its stream and drop its player. */
  const closeSseSession = (playerId: string, reason: string): void => {
    const session = sseSessions.get(playerId);
    if (!session) return; // already torn down (close and error can both fire)
    sseSessions.delete(playerId);
    try {
      if (!session.res.writableEnded) session.res.end();
    } catch {
      /* the client is already gone */
    }
    game.removePlayer(playerId);
    log.info(`SSE client closed id=${playerId} (${reason}) sessions=${sseSessions.size}`);
  };

  // SSE Game stream fallback (guarantees connectivity behind HTTP proxies, iframes, and restrictive firewalls)
  app.get('/api/game/events', (req, res) => {
    if (refuseForeignOrigin(req, res)) return;
    const ip = clientIpOf(req);

    // Banned clients are refused here too, or the fallback would be a way back in.
    if (game.isIpBanned(ip)) {
      log.warn(`SSE rejected ip=${ip} (banned)`);
      res.status(403).json({ error: 'Banned' });
      return;
    }
    // Connection churn: EventSource retries on its own, so a refused stream is
    // answered with 429 and the client backs off instead of spinning.
    if (!connectRate.tryAdd(ip)) {
      log.warn(`SSE rejected ip=${ip} (${CONNECT_RATE_MAX} new streams per ${CONNECT_RATE_WINDOW_MS}ms)`);
      res.setHeader('Retry-After', String(Math.ceil(CONNECT_RATE_WINDOW_MS / 1000)));
      res.status(429).json({ error: 'Too many connection attempts — wait a moment' });
      return;
    }

    let ipSessions = 0;
    for (const session of sseSessions.values()) if (session.ip === ip) ipSessions++;
    if (sseSessions.size >= SSE_MAX_SESSIONS || ipSessions >= SSE_MAX_PER_IP) {
      // Reject rather than register another player. EventSource retries on its
      // own, so throttle this line instead of logging one per retry.
      const now = Date.now();
      if (now - lastSseRejectLog > 10000) {
        lastSseRejectLog = now;
        log.warn(`SSE rejected ip=${ip} (sessions ${sseSessions.size}/${SSE_MAX_SESSIONS}, this ip ${ipSessions}/${SSE_MAX_PER_IP})`);
      }
      res.status(503).json({ error: 'Too many fallback streams — connect with the WebSocket server' });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    // The /api middleware already answered CORS for the callers it accepts; a
    // wildcard here would have undone that for the stream itself.
    res.flushHeaders?.();

    // Send initial keepalive comment to open the stream
    res.write(': sse-connected\n\n');

    const sseConn: GameConnection & { close?: (code?: number, reason?: string) => void } = {
      send: (data: string) => {
        if (res.writableEnded || res.destroyed) return;
        // A stalled reader must not grow server memory at 20 Hz. Drop the
        // stream; its close handler removes the player.
        if (res.writableLength > MAX_OUTBOUND_BUFFER_BYTES) {
          res.destroy();
          return;
        }
        res.write(`data: ${data}\n\n`);
      },
      isOpen: () => {
        if (res.writableEnded || res.destroyed) return false;
        // Broadcasts check isOpen() before send(), so the stalled-reader drop
        // has to happen here; the close handler then removes the player.
        if (res.writableLength > MAX_OUTBOUND_BUFFER_BYTES) {
          res.destroy();
          return false;
        }
        return true;
      },
      close: () => { if (!res.writableEnded) res.end(); },
    };

    const playerId = game.addPlayer(sseConn, ip);
    sseSessions.set(playerId, { ip, res });
    log.info(`SSE client connected id=${playerId} ip=${ip} sessions=${sseSessions.size}`);

    // A client that vanished while this request sat queued has already fired
    // 'close' before these listeners existed, so nothing would ever tear the
    // session down: it would hold a stream slot (and a player) until the
    // process restarted, shrinking the cap by one every time.
    if (req.destroyed || res.writableEnded) {
      closeSseSession(playerId, 'client gone before the stream opened');
      return;
    }

    // Request close, response close and write errors can all fire for one dead
    // stream; closeSseSession is idempotent so the player is removed once.
    req.on('close', () => closeSseSession(playerId, 'request closed'));
    res.on('close', () => closeSseSession(playerId, 'response closed'));
    res.on('error', () => closeSseSession(playerId, 'response error'));
  });

  app.post('/api/game/message', (req, res) => {
    if (refuseForeignOrigin(req, res)) return;
    // The HTTP fallback is not bound to a socket, so it must present the session
    // token issued in `init`. Trusting a client-supplied playerId let anyone act
    // as any player (spoof captures, rejoin, respawn someone else).
    const { token, message } = req.body || {};
    const playerId = game.resolveSessionToken(token);
    if (!playerId) return res.status(401).json({ error: 'Invalid or missing session token' });
    if (!message || typeof message !== 'object') {
      return res.status(400).json({ error: 'Missing message' });
    }
    // The same budget a socket gets: one token can be POSTed from any number of
    // connections, so without this the fallback fed the 20Hz loop at whatever
    // rate the caller liked. 429 rather than a dropped frame, because HTTP has
    // no silent-drop channel; the client's next frame simply retries.
    if (!httpLimiter.tryConsume(playerId)) {
      const now = Date.now();
      if (now - lastHttpOverBudgetLog >= 10_000) {
        lastHttpOverBudgetLog = now;
        log.warn(`HTTP message over budget id=${playerId} (${MSG_RATE}/s, burst ${MSG_BURST})`);
      }
      res.setHeader('Retry-After', '1');
      return res.status(429).json({ error: 'Message rate exceeded' });
    }
    try {
      game.handleMessage(playerId, message as ClientMessage);
      return res.json({ ok: true });
    } catch (error) {
      log.error('error handling HTTP message', (error as Error).message);
      return res.status(500).json({ error: 'Message failed' });
    }
  });

  // Keep-alive heartbeat to prevent reverse proxies (Cloud Run, Nginx, Cloudflare) from dropping idle connections
  const heartbeatInterval = setInterval(() => {
    wss.clients.forEach((ws) => {
      const extWs = ws as AliveWebSocket;
      if (extWs.isAlive === false) {
        // A hidden or throttled browser tab pauses its frame loop, so it can
        // miss a window while perfectly healthy. The same is true of a tab that
        // is still booting: the client joins immediately, then blocks its main
        // thread building the arena, so it answers nothing until the first
        // frame lands. Measured on an Intel HD 4600 through ANGLE: 21s to create
        // the WebGL context, 28s to render the first frame. Two misses (50s)
        // hung up on players whose join had already reached the server, which
        // the client shows as "cannot connect". Six misses (150s) covers a slow
        // boot and still reaps sockets that are really gone.
        extWs.missedPings = (extWs.missedPings ?? 0) + 1;
        if (extWs.missedPings >= 6) {
          log.warn(`terminating inactive ws ip=${extWs.clientIp || 'client'}`);
          return ws.terminate();
        }
      } else {
        extWs.missedPings = 0;
      }
      extWs.isAlive = false;
      ws.ping();
    });
  }, 25000);

  // ---------------- WebSocket limits ----------------
  // Every socket registers a player and every frame is handled on the 20Hz
  // loop, so one client could otherwise open thousands of sockets or spam
  // input. Bound the sockets (globally and per IP); the message budget they
  // also spend is declared once above, next to the HTTP fallback that shares it.
  const WS_MAX_CLIENTS = caps.wsTotal;
  const WS_MAX_PER_IP = caps.wsPerIp;
  const wsLimiter = new ConnectionLimiter(WS_MAX_CLIENTS, WS_MAX_PER_IP);
  let lastWsRejectLog = 0;

  wss.on('connection', (ws: WebSocket, request: http.IncomingMessage) => {
    const extWs = ws as AliveWebSocket;
    extWs.isAlive = true;

    const clientIp = clientIpOf(request);
    extWs.clientIp = clientIp;

    // Take the slot and register its release before any early return below, so
    // a banned client or a throwing addPlayer cannot leak a slot for the rest of
    // the process's life.
    if (!wsLimiter.tryAdd(clientIp)) {
      log.warn(`ws closed over-cap socket ip=${clientIp} (sockets ${wsLimiter.total}/${WS_MAX_CLIENTS})`);
      ws.close(1013, 'server full');
      return;
    }

    // Per-socket message budget: a flood is dropped here so it never reaches
    // the game loop.
    const messageBudget = new TokenBucket(MSG_RATE, MSG_BURST);
    let droppedFrames = 0;
    let playerId: string | undefined;

    ws.on('close', () => {
      wsLimiter.remove(clientIp);
      if (playerId) game.removePlayer(playerId);
      log.info(`ws client disconnected id=${playerId ?? 'unjoined'} ip=${clientIp} total=${wsLimiter.total}/${WS_MAX_CLIENTS}`);
    });

    log.info(`ws client connected ip=${clientIp} total=${wsLimiter.total}/${WS_MAX_CLIENTS}`);
    const id = game.addPlayer(ws, clientIp);
    playerId = id;

    ws.on('pong', () => {
      extWs.isAlive = true;
    });

    ws.on('message', (data: Buffer | string) => {
      // Any inbound frame proves the peer is still there. Several proxies and
      // tunnels (Serveo, localhost.run) do not relay WebSocket control frames,
      // so a pong-only liveness check hung up perfectly healthy players every
      // 25s and the client reconnected in a loop.
      extWs.isAlive = true;
      if (!messageBudget.tryConsume()) {
        // Over budget: drop the frame. A client that keeps flooding is hung up
        // on rather than left burning parse time every frame (queued frames
        // still arrive while closing, so only act on the open socket).
        if (++droppedFrames > 200 && ws.readyState === WebSocket.OPEN) {
          log.warn(`ws closing flooding client id=${id} ip=${clientIp}`);
          ws.close(1008, 'message rate exceeded');
        }
        return;
      }
      // Consecutive drops only: a socket that overruns its budget occasionally
      // must not accumulate its way to a disconnect over hours of play.
      droppedFrames = 0;
      let parsed: unknown;
      try {
        parsed = JSON.parse(data.toString());
      } catch {
        // Garbage frame from a client (or a proxy). Not a server fault, and it
        // must not be able to flood the error log — drop it at debug level.
        log.debug('dropped malformed frame');
        return;
      }
      if (!parsed || typeof parsed !== 'object' || typeof (parsed as { type?: unknown }).type !== 'string') {
        log.debug('dropped frame without a message type');
        return;
      }
      try {
        game.handleMessage(id, parsed as ClientMessage);
      } catch (error) {
        log.error('error handling message', (error as Error).message);
      }
    });

    ws.on('error', (error) => {
      log.error('websocket error', (error as Error)?.message ?? String(error));
    });
  });

  // Handle WebSocket upgrade for root path and /ws
  server.on('upgrade', (request, socket, head) => {
    const { url, headers } = request;
    // Vite HMR owns its own upgrade in development only. In production the
    // bypass left the raw socket unanswered, outside the ban, origin and rate
    // checks every other upgrade passes through.
    const viteUpgrade = (
      url?.startsWith('/@vite') ||
      url?.includes('vite') ||
      headers['sec-websocket-protocol'] === 'vite-hmr'
    );
    // Refuse banned clients and over-cap sockets before the handshake completes:
    // a banned client never gets a socket or a player slot, and a flood cannot
    // open thousands of connections just to have them closed afterwards.
    const upgradeIp = clientIpOf(request);
    const now = Date.now();
    const rejectUpgrade = (status: string, detail: string) => {
      if (now - lastWsRejectLog > 10000) {
        lastWsRejectLog = now;
        log.warn(`ws upgrade rejected ip=${upgradeIp} (${detail})`);
      }
      socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    };
    if (viteUpgrade) {
      if (process.env.NODE_ENV !== 'production') return;
      rejectUpgrade('404 Not Found', 'vite upgrade in production');
      return;
    }
    if (game.isIpBanned(upgradeIp)) {
      rejectUpgrade('403 Forbidden', 'banned');
      return;
    }
    if (!isOriginAllowed(
      { origin: request.headers.origin, secFetchSite: request.headers['sec-fetch-site'] },
      request.headers.host,
      ALLOWED_ORIGINS,
    )) {
      rejectUpgrade('403 Forbidden', `cross-origin origin=${request.headers.origin ?? request.headers['sec-fetch-site'] ?? 'unknown'}`);
      return;
    }
    if (!wsLimiter.canAccept(upgradeIp)) {
      rejectUpgrade(
        '503 Service Unavailable',
        `sockets ${wsLimiter.total}/${WS_MAX_CLIENTS}, this ip ${wsLimiter.countFor(upgradeIp)}/${WS_MAX_PER_IP}`,
      );
      return;
    }
    if (!connectRate.tryAdd(upgradeIp)) {
      rejectUpgrade(
        '429 Too Many Requests',
        `${CONNECT_RATE_MAX} upgrades per ${CONNECT_RATE_WINDOW_MS}ms, this ip ${connectRate.countFor(upgradeIp)}`,
      );
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  // Game tick loop - 20 ticks per second of *simulation*, anchored to the wall
  // clock. setInterval fires at most once per interval however long a tick took,
  // so one step per fire silently lost the missed time and ran the whole
  // simulation in slow motion on a CPU-thin host. Catch up instead, capped so an
  // undersized host gives up the oldest time rather than bursting it here.
  const TICK_RATE = 20;
  const TICK_INTERVAL = 1000 / TICK_RATE;
  const STEP_SECONDS = TICK_INTERVAL / 1000;
  const MAX_CATCHUP_STEPS = 10; // at most half a second of sim per fire
  const tickClock = new TickClock(TICK_INTERVAL, MAX_CATCHUP_STEPS);
  let lastBehindLogMs = 0;
  let lastTickErrorLogMs = 0;
  const gameInterval = setInterval(() => {
    const now = Date.now();
    const { steps, droppedSeconds } = tickClock.advance(now);
    try {
      for (let i = 0; i < steps; i++) game.update(STEP_SECONDS);
      game.broadcastState();
      // Only a frame that finished counts: a throw above leaves the last beat
      // behind, so /api/health goes stale instead of reporting ok.
      loopHealth.beat(now);
    } catch (error) {
      // A throw from one frame used to escape this callback and take the whole
      // process with it: one bad tick (bots, a build, a broadcast) ended every
      // match on the server. Frames do not depend on each other, so log the
      // first failure of a second and keep the round running.
      if (now - lastTickErrorLogMs >= 1000) {
        lastTickErrorLogMs = now;
        log.error('game tick failed', (error as Error)?.stack ?? String(error));
      }
      // The rate gate above is for the host log; the reporter has its own
      // dedupe and budget, so a tick failing every frame is one incident, not
      // twenty a second, and still shows up off-host.
      const thrown = describeThrown(error);
      void crashReporter.report({
        kind: 'tick-failure',
        ...thrown,
        context: {
          sockets: wss.clients.size,
          ...game.getRosterCounts(),
          phase: game.getRoundSnapshot().phase,
        },
      });
    }
    if (droppedSeconds > 0 && now - lastBehindLogMs >= 10_000) {
      lastBehindLogMs = now;
      log.warn(`game loop is behind: dropped ${droppedSeconds.toFixed(2)}s of simulation (host short of CPU)`);
    }
  }, TICK_INTERVAL);

  log.info(`game loop started tickRate=${TICK_RATE}Hz`);

  server.on('close', () => {
    clearInterval(heartbeatInterval);
    clearInterval(gameInterval);
  });

  // Vite middleware in dev / static in prod
  if (process.env.NODE_ENV !== 'production') {
    // When the dev server is reached through a proxy (hosted preview, tunnel),
    // Vite rejects the proxied Host header with 403 Forbidden and nothing
    // renders. Allow exactly the hosts listed in VITE_ALLOWED_HOSTS
    // (comma-separated) — never a blanket allowlist.
    const allowedHosts = (process.env.VITE_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean);
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : undefined,
        ...(allowedHosts.length > 0 ? { allowedHosts } : {}),
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    const shellPath = path.join(distPath, 'index.html');
    /** Serve a compressed copy of a text asset, or answer false when this
     *  request has nothing to compress (the caller then falls through to the
     *  plain static handler). */
    const sendCompressed = (req: Request, res: Response, filePath: string): boolean => {
      const encoded = encodedStatic(filePath, String(req.headers['accept-encoding'] ?? ''));
      if (!encoded) return false;
      res.setHeader('Content-Type', encoded.type);
      res.setHeader('Content-Encoding', encoded.encoding);
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Cache-Control', cacheControlFor(filePath));
      res.setHeader('ETag', encoded.etag);
      if (req.headers['if-none-match'] === encoded.etag) {
        res.status(304).end();
        return true;
      }
      res.setHeader('Content-Length', encoded.body.length);
      res.end(req.method === 'HEAD' ? undefined : encoded.body);
      return true;
    };
    // The built client is ~1.8 MB of unminified JS and the wire was most of a
    // measured 12.2 s cold load, so every text asset goes out compressed (see
    // compression.ts). dist/ also holds the server bundle, the admin CLI and the
    // test bundles, which a browser never needs: a source map or a .cjs is
    // refused here, before the static handler can answer with it.
    const PRIVATE_FILE = /\.(?:map|cjs)$/i;
    app.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next();
      let decoded: string;
      try {
        decoded = decodeURIComponent(req.path);
      } catch {
        return next(); // malformed escape: let the static handler answer it
      }
      // Decoded *before* the private-file test: `/app.js%2Emap` names the same
      // source map as `/app.js.map`, and testing the raw path let the encoded
      // spelling through to express.static, which decodes it again.
      if (PRIVATE_FILE.test(decoded)) return res.status(404).end();
      // `/` is the SPA shell: a directory has no bytes of its own, so without
      // this the shell was the one asset sent uncompressed.
      const filePath = decoded === '/' ? shellPath : path.join(distPath, decoded);
      // Anything outside dist (".." after decoding) falls through to the
      // static handler, which applies its own containment rules.
      if (!filePath.startsWith(distPath + path.sep)) return next();
      if (sendCompressed(req, res, filePath)) return;
      next();
    });
    // Fingerprinted assets are immutable and the shell revalidates; that rule
    // lives in cacheControlFor() so tests/staticCache.test.mjs can pin it.
    app.use(
      express.static(distPath, {
        setHeaders(res, filePath) {
          res.setHeader('Cache-Control', cacheControlFor(filePath));
        },
      }),
    );
    // Express 5 (path-to-regexp v8) has no bare `*` route, so the old
    // `app.get('*all')` fallback never matched: any deep link (a shared
    // /?mode=online URL with a path, a bookmark) answered 404 instead of the
    // SPA shell. `/{*splat}` is the v8 spelling and also matches `/`.
    app.get('/{*splat}', (req, res, next) => {
      // Unknown API paths stay real 404s instead of returning HTML.
      if (req.path.startsWith('/api/')) return next();
      // A deep link is the same shell: send its compressed copy too.
      if (sendCompressed(req, res, shellPath)) return;
      // Root-relative on purpose: res.sendFile() with an absolute path applies
      // its dotfile rule to the whole path, so an install under a dotted folder
      // (~/.local/app, this repo's .freebuff worktree) answered 404 for every
      // deep link even though the file was there.
      res.sendFile(
        'index.html',
        { root: distPath, headers: { 'Cache-Control': 'no-cache' } },
        (error) => {
          if (error && !res.headersSent) next(error);
        },
      );
    });
  }

  let detachConsole: () => void = () => {};
  /**
   * One ordered exit for the console's `stop` and SIGTERM/SIGINT. `docker stop`,
   * a Render redeploy and systemd all send SIGTERM, and without a handler the
   * process was killed mid-tick with live sockets and a half-written stdout
   * pipe. The order and the run-once rule live in createShutdown() so
   * tests/shutdown.test.mjs can pin them without a port.
   */
  const shutdown = createShutdown({
    stopIntake: () => {
      log.info('stopping server');
      detachConsole();
      clearInterval(heartbeatInterval);
      clearInterval(gameInterval);
      stopLoopWatchdog();
    },
    closeClients: () => {
      // 1001 ("going away") so a browser reads a deploy as an intentional
      // restart rather than a network fault. SSE streams are long-lived HTTP
      // responses, not idle sockets, so server.close() would wait on them for
      // as long as the page is open; end them with their players.
      for (const client of wss.clients) {
        try {
          client.close(1001, 'server shutting down');
        } catch {
          /* already gone */
        }
      }
      for (const playerId of [...sseSessions.keys()]) {
        closeSseSession(playerId, 'server shutting down');
      }
    },
    closeListener: (done) => {
      wss.close();
      server.close(() => done());
      // Keepalive sockets are not live players; without this a browser tab
      // idling on /api/status held the listener open until its own timeout.
      server.closeIdleConnections();
    },
    exit: () => {
      // process.exit() discards stdout still queued in a pipe, which is exactly
      // how `docker logs` and Render's viewer read it: let both streams flush
      // before the process goes.
      let pending = 2;
      const drained = () => {
        if (--pending === 0) process.exit(0);
      };
      process.stdout.write('', drained);
      process.stderr.write('', drained);
    },
    onError: (step, error) => {
      const thrown = describeThrown(error);
      log.error(`shutdown step failed: ${step}`, thrown.stack ?? thrown.message);
      void crashReporter.report({ kind: 'shutdown-step', ...thrown, context: { step } });
    },
  });

  /** Warn every player, then run the ordered exit after the notice. */
  const announce = (message: string): number => {
    game.announce(message);
    return game.listPlayers().length;
  };
  /**
   * A console `stop` (and Ctrl+C) closes politely: players get a notice they can
   * read before their sockets go. SIGTERM stays immediate below — systemd,
   * docker and redeploys are restarting us on their own clock, and a minute of
   * waiting would just get the process killed at the unit's stop timeout.
   */
  const gracefulStop = createGracefulStop({
    announce,
    shutdown,
    seconds: Number(process.env.SHUTDOWN_NOTICE_SECONDS ?? DEFAULT_STOP_NOTICE_SECONDS),
    onAnnounced: (players, seconds) =>
      log.info(`shutdown announced to ${players} player(s); closing in ${seconds}s`),
  });

  // Exit code 0 on both: a requested stop is a clean stop, whatever signalled it.
  // A repeat signal is ignored by the run-once plan rather than killing mid-drain.
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      log.info(`received ${signal}`);
      shutdown();
    });
  }

  // The same rules as the admin API, typed in the host's terminal.
  const consoleContext: ConsoleContext = {
    players: () => game.listPlayers(),
    kick: (playerId, reason) => game.kickPlayer(playerId, reason, false),
    ban: (kind, value, reason) => {
      game.bans.add(kind, value, reason);
      audit.warn(`ban kind=${kind} value="${value}" reason="${reason}" (console)`);
      // A ban must also drop live sessions, or the banned player keeps playing
      // until they happen to reconnect.
      for (const player of game.listPlayers()) {
        const hit = kind === 'ip'
          ? player.ip === normalizeIp(value)
          : player.name.toLowerCase() === value.toLowerCase();
        if (hit) game.kickPlayer(player.id, `Banned: ${reason}`, false);
      }
      return game.bans.list().length;
    },
    unban: (kind, value) => {
      const removed = game.bans.remove(kind, value);
      if (removed) audit.info(`unban kind=${kind} value="${value}" (console)`);
      return removed;
    },
    bans: () => game.bans.list().map((entry) => ({
      kind: entry.kind,
      value: entry.value,
      reason: entry.reason,
      expiresAt: entry.expiresAt,
    })),
    status: () => ({
      port: PORT,
      uptimeSec: Math.round((Date.now() - startedAt) / 1000),
      ...game.getRosterCounts(),
      maxPlayers: activeSettings.maxPlayers,
      private: activeSettings.private,
      round: game.getRoundSnapshot(),
      bans: game.bans.list().length,
      banFile: game.bans.filePath,
      logFile: activeSettings.logFile,
    }),
    announce,
    stop: (seconds) => gracefulStop(seconds),
  };

  server.listen(PORT, HOST, () => {
    log.info(`Voxel FPS server listening on 0.0.0.0:${PORT} (admin: ${ADMIN_TOKEN ? 'token-protected' : 'localhost-only'})`);
    // The banner lives here because only the server knows the resolved port.
    console.log(serverBanner({ settings: activeSettings }));
    openInBrowser(`http://localhost:${PORT}`);
    detachConsole = attachConsole(consoleContext);
  });
}

startServer().catch(async (err) => {
  const thrown = describeThrown(err);
  log.error('failed to start server', thrown.stack ?? thrown.message);
  // A deploy that dies here used to leave one line in the host log and a
  // platform restart nobody was told about.
  await crashReporter.report({ kind: 'boot-failure', ...thrown });
  process.exit(1);
});

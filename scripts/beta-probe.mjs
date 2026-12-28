// One-off Beta end-to-end probe over the wire protocol the browser uses.
// PHASE=core : connection, bots, join, movement, dig, build, shooting, reload,
//              ping, spectator, respawn, second client  (safe with bots on)
// PHASE=move : server movement validation — teleport refused, speed hack
//              throttled, ordinary movement accepted (validation ON)
// PHASE=limits: websocket socket cap + per-socket message flood throttle. Run
//              that server with WS_MAX_PER_IP=2 WS_MSG_RATE=20 WS_MSG_BURST=30.
// PHASE=guard : banned IPs are refused before the handshake (403) and the SSE
//              per-IP cap rejects the extra stream. Needs a server with
//              TRUST_PROXY=1 ADMIN_TOKEN=<token>, and the same ADMIN_TOKEN here.
//              The SSE check reads SSE_MAX_PER_IP from this environment, so pass
//              it whenever the server overrides it (it must be at least 2: the
//              probe's own clients share one address).
// PHASE=structures: craft, place, man and fire a cannon, watch the shell reach
//              another client, then wreck the gun with rifle fire. Needs a
//              botless server with MOVE_VALIDATION=off (it teleports).
// PHASE=emplacements: the Phase 4 build rules over the real protocol — a
//              refused ghost, the charge landing once at the bench (not at
//              placement), a refused second placement, the arc clamp, a fired
//              round spending ammo and hitting an enemy, and the per-team limit.
//              Needs a botless server with MOVE_VALIDATION=off (it teleports)
//              and a freshly started server: round resets clear emplacements,
//              so a dirty map fails the scan. Round cleanup itself is covered
//              by tests/emplacements.test.mjs (a reset clears builds and
//              carried blueprints without a refund).
// PHASE=support: craft and place a supply crate, fill it with mined blocks and
//              draw them back out. Needs a botless server with
//              MOVE_VALIDATION=off (it teleports).
// PHASE=bots : a live roster (SERVER_BOT_COUNT > 0). Bots must stand up a
//              structure, crew it and drive a jeep, observed over the real
//              protocol. This client never places a build or a jeep, so
//              anything that appears on the wire came from the bot AI, and the
//              init roster supplies the ids to attribute it. It watches for up
//              to BOT_PHASE_SECONDS (default 600): the AI's blueprint lottery,
//              not the transport, decides how soon a crewable gun appears.
// PHASE=all  : also workshop deposit, jeep build/enter/drive/exit and a flag
//              capture (deterministic when the server runs without bots). It
//              teleports the probe on purpose, so that server needs
//              MOVE_VALIDATION=off, on a freshly started server: flag state
//              persists between runs, so a dirty flag fails the CTF checks.
import { readFileSync } from 'node:fs';
import { WebSocket } from 'ws';

/** Flag stands are defined once in src/shared/types.ts; read them from the
 *  source so an arena resize cannot leave this probe teleporting at the old
 *  coordinates (the 512m layout moved the stands from ±160 to ±140). */
const SHARED_TYPES = readFileSync(new URL('../src/shared/types.ts', import.meta.url), 'utf8');
const flagStandZ = (name) => {
  // `applyWorldSize()` rewrites the stands, so they are `let` bindings; accept
  // either keyword and keep reading the 640m literal written beside it.
  const match = SHARED_TYPES.match(new RegExp(`export (?:const|let) ${name} = \\{ x: [^,]+, z: (-?[0-9.]+) \\}`));
  if (!match) throw new Error(`could not read ${name} from src/shared/types.ts`);
  return Number(match[1]);
};

const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const PHASE = process.env.PHASE || 'core';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
const check = (name, ok, detail = '') => results.push({ name, ok, detail });

class Client {
  constructor(label) {
    this.label = label;
    this.messages = [];
    this.token = null;
    this.playerId = null;
    this.abort = new AbortController();
  }
  async connect() {
    const res = await fetch(`${BASE}/api/game/events`, {
      signal: this.abort.signal, headers: { Accept: 'text/event-stream' },
    });
    if (!res.ok) throw new Error(`SSE HTTP ${res.status}`);
    (async () => {
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          let i;
          while ((i = buf.indexOf('\n\n')) !== -1) {
            const raw = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const data = raw.split('\n').filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5).trim()).join('\n');
            if (!data) continue;
            try { this.messages.push(JSON.parse(data)); } catch { /* ignore */ }
          }
        }
      } catch { /* aborted */ }
    })();
  }
  async waitFor(type, ms = 3000, pred = () => true) {
    const start = Date.now();
    while (Date.now() - start < ms) {
      const m = this.messages.find((x) => x.type === type && pred(x));
      if (m) return m;
      await sleep(20);
    }
    return null;
  }
  async waitAny(types, ms = 1500) {
    const start = Date.now();
    while (Date.now() - start < ms) {
      const m = this.messages.find((x) => types.includes(x.type));
      if (m) return m;
      await sleep(20);
    }
    return null;
  }
  last(type) { return this.messages.filter((m) => m.type === type).pop(); }
  types() { return [...new Set(this.messages.map((m) => m.type))].join(','); }
  async send(message) {
    const r = await fetch(`${BASE}/api/game/message`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: this.token, message }),
    });
    return r.status;
  }
  place(pos, equipment = 'rifle') {
    return this.send({
      type: 'playerInput',
      input: {
        moveX: 0, moveZ: 0, jump: false, crouch: false, sprint: false, yaw: 0, pitch: 0,
        position: { x: pos.x, y: pos.y, z: pos.z }, equipment, isAiming: false,
      },
    });
  }
  close() { this.abort.abort(); }
}

const A = new Client('A');
const observer = new Client('observer');
try {
  await A.connect();
  await observer.connect();

  // ---------- connect / init / bots ----------
  const init = await A.waitFor('init', 6000);
  check('SSE connect delivers init', !!init);
  if (!init) throw new Error('no init');
  A.token = init.sessionToken;
  A.playerId = init.playerId;
  check('init carries session token + player id',
    typeof A.token === 'string' && typeof A.playerId === 'string');
  const bots = init.players.filter((p) => p.id.startsWith('bot_'));
  // Phase 2 deliberately runs the server botless so jeeps/CTF are deterministic.
  const botless = PHASE === 'all' || PHASE === 'structures' || PHASE === 'support' || PHASE === 'emplacements';
  const expectedBots = botless ? 0 : 20;
  // Bots refill on a timer, so a server that recently had a human can be one
  // bot short of the target for a few seconds.
  const botsOk = botless ? bots.length === 0 : bots.length >= 18 && bots.length <= 20;
  check('init roster holds the expected bots', botsOk, `${bots.length} bots`);
  if (expectedBots > 0) {
    check('both teams in the roster', new Set(bots.map((b) => b.state.team)).size === 2);
  }
  check('init has round / workshops / flags state',
    !!init.round && !!init.workshops && !!init.flags, `phase=${init.round?.phase}`);

  // ---------- join ----------
  await A.send({ type: 'join', team: 'blue', name: 'Probe_A' });
  const joined = await A.waitFor('joined', 4000);
  check('join acknowledged', !!joined);
  const spawn = joined?.state?.position ?? init.state.position;
  check('joined on the requested team', joined?.state?.team === 'blue');
  check('spawn position is finite', Number.isFinite(spawn?.x) && Number.isFinite(spawn?.y));
  const pos = { x: Math.floor(spawn.x) + 0.5, y: spawn.y, z: Math.floor(spawn.z) + 0.5 };

  // ---------- transport limits: socket cap + per-socket message budget ----------
  if (PHASE === 'limits') {
    const wsUrl = BASE.replace(/^http/, 'ws');
    const openSocket = () => new Promise((resolve) => {
      const ws = new WebSocket(wsUrl);
      let settled = false;
      const done = (result) => { if (!settled) { settled = true; resolve({ ws, ...result }); } };
      ws.on('open', () => done({ opened: true }));
      ws.on('unexpected-response', (_req, res) => done({ opened: false, status: res.statusCode }));
      ws.on('error', (err) => done({ opened: false, error: err.message }));
      ws.on('message', () => {});
    });

    const sockets = [];
    let refused = null;
    for (let i = 0; i < 6; i++) {
      const s = await openSocket();
      if (s.opened) sockets.push(s.ws);
      else { refused = s; break; }
    }
    check('sockets beyond the per-IP cap are refused', !!refused,
      refused ? String(refused.status ?? refused.error) : 'six sockets all accepted');
    check('the refusal is a 503 before the handshake', refused?.status === 503, String(refused?.status));
    check('sockets under the cap stay open', sockets.length === 2, `${sockets.length} accepted`);

    for (const ws of sockets) ws.close();
    await sleep(500);

    const pongs = new Set();
    const listener = await openSocket();
    check('closing sockets frees their slots', !!listener.opened);
    if (listener.opened) {
      listener.ws.on('message', (data) => {
        try {
          const m = JSON.parse(String(data));
          if (m.type === 'pong') pongs.add(m.t);
        } catch { /* ignore */ }
      });

      // A normal client must be unaffected: ten pings over ~500ms.
      for (let i = 0; i < 10; i++) {
        listener.ws.send(JSON.stringify({ type: 'ping', t: 1000 + i }));
        await sleep(50);
      }
      await sleep(300);
      const normalReplies = [...pongs].filter((t) => t >= 1000).length;
      check('normal-rate traffic still gets replies', normalReplies >= 9, `${normalReplies}/10 pongs`);

      // A flood is throttled to the budget instead of reaching the game loop.
      pongs.clear();
      for (let i = 0; i < 400; i++) listener.ws.send(JSON.stringify({ type: 'ping', t: i }));
      await sleep(1200);
      check('a message flood is throttled', pongs.size > 0 && pongs.size < 400,
        `${pongs.size}/400 pongs answered`);
      try { listener.ws.close(); } catch { /* already closed by the server */ }
    }
    throw { done: true };
  }

  // ---------- movement validation: teleport / speed hack / normal ----------
  if (PHASE === 'guard') {
    // Needs a server started with TRUST_PROXY=1 and ADMIN_TOKEN=<token>; the
    // probe reads the same token from its own environment. Spoofed client
    // addresses stand in for "some other player".
    const wsUrl = BASE.replace(/^http/, 'ws');
    const admin = process.env.ADMIN_TOKEN;
    const bannedIp = '203.0.113.77';
    const sseIp = '203.0.113.78';
    if (!admin) {
      console.log('[PHASE=guard] needs ADMIN_TOKEN on the server and in this environment — skipped');
    } else {
      const adminCall = (path, body) =>
        fetch(`${BASE}${path}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${admin}` },
          body: JSON.stringify(body),
        });
      const attempt = (ip) => new Promise((resolve) => {
        const ws = new WebSocket(wsUrl, { headers: { 'x-forwarded-for': ip } });
        let settled = false;
        const done = (result) => {
          if (settled) return;
          settled = true;
          try { ws.terminate(); } catch { /* already gone */ }
          resolve(result);
        };
        ws.on('open', () => done({ handshake: true }));
        ws.on('unexpected-response', (_req, res) => done({ handshake: false, status: res.statusCode }));
        ws.on('error', (err) => done({ handshake: false, status: `error: ${err.message}` }));
        setTimeout(() => done({ handshake: false, status: 'timeout' }), 4000);
      });

      await adminCall('/api/admin/ban', { kind: 'ip', value: bannedIp });
      const banned = await attempt(bannedIp);
      check('a banned IP is refused before the handshake', banned.handshake === false && banned.status === 403, String(banned.status));

      const other = await attempt('203.0.113.79');
      check('unrelated clients still complete the handshake', other.handshake === true, String(other.status ?? 'open'));

      await adminCall('/api/admin/unban', { kind: 'ip', value: bannedIp });
      const unbanned = await attempt(bannedIp);
      check('unbanning lets the same address back in', unbanned.handshake === true, String(unbanned.status ?? 'open'));

      // The SSE fallback must not be a way around a ban either.
      await adminCall('/api/admin/ban', { kind: 'ip', value: bannedIp });
      const bannedSse = await fetch(`${BASE}/api/game/events`, {
        headers: { Accept: 'text/event-stream', 'x-forwarded-for': bannedIp },
      });
      check('a banned IP is refused by the SSE fallback', bannedSse.status === 403, String(bannedSse.status));
      await adminCall('/api/admin/unban', { kind: 'ip', value: bannedIp });

      // SSE fallback cap: open exactly SSE_MAX_PER_IP streams from one address,
      // then expect the next one to be refused. The probe reads the cap from its
      // own environment (default 16, the server default).
      const sseCap = Number(process.env.SSE_MAX_PER_IP || 12);
      const openSse = async (ip) => {
        const abort = new AbortController();
        const res = await fetch(`${BASE}/api/game/events`, {
          headers: { Accept: 'text/event-stream', 'x-forwarded-for': ip },
          signal: abort.signal,
        });
        return { status: res.status, close: () => abort.abort() };
      };
      const streams = [];
      for (let i = 0; i < sseCap; i++) streams.push(await openSse(sseIp));
      const over = await openSse(sseIp);
      const opened = streams.filter((s) => s.status === 200).length;
      check('the SSE per-IP cap refuses the extra stream', opened === sseCap && over.status === 503, `${opened}/${sseCap} open, extra ${over.status}`);

      over.close();
      streams[0]?.close();
      let freed = { status: 0 };
      for (let i = 0; i < 20 && freed.status !== 200; i++) {
        await sleep(100);
        freed = await openSse(sseIp);
      }
      check('closing an SSE stream frees its slot', freed.status === 200, String(freed.status));
      freed.close();
      for (const s of streams.slice(1)) s.close();
    }
  }

  if (PHASE === 'move') {
    // The server never echoes our own position, so read it from the observer.
    const seenPosition = () => observer.messages
      .filter((m) => m.type === 'playerUpdated' && m.playerId === A.playerId)
      .pop()?.state?.position;

    const legalFrom = (await (async () => {
      observer.messages.length = 0;
      await A.place(pos);
      await sleep(300);
      return seenPosition();
    })()) ?? pos;

    const legalT0 = Date.now();
    for (let i = 1; i <= 20; i++) {
      await A.place({ x: legalFrom.x + 0.4 * i, y: legalFrom.y, z: legalFrom.z });
      await sleep(50);
    }
    await sleep(200);
    const legalTo = seenPosition();
    const legalDist = legalTo ? Math.hypot(legalTo.x - legalFrom.x, legalTo.z - legalFrom.z) : 0;
    check('ordinary movement is accepted', legalDist > 5,
      `${legalDist.toFixed(1)}u in ${((Date.now() - legalT0) / 1000).toFixed(2)}s`);

    // A teleport aimed at the enemy flag must not arrive.
    observer.messages.length = 0;
    await A.place({ x: 0.5, y: legalFrom.y, z: 160.5 });
    await sleep(500);
    const afterTeleport = seenPosition() ?? legalTo;
    const flagGap = afterTeleport ? Math.hypot(afterTeleport.x - 0.5, afterTeleport.z - 160.5) : Infinity;
    check('teleport to the enemy flag is refused', flagGap > 100,
      `still ${flagGap.toFixed(0)}u short of the flag`);

    A.messages.length = 0;
    await A.send({ type: 'pickupFlag' });
    const stolen = await A.waitFor('flagPickedUp', 1500, (m) => m.playerId === A.playerId);
    check('a teleport cannot steal the flag', !stolen);

    // A speed hack gains no ground.
    const hackFrom = seenPosition() ?? legalTo;
    const hackT0 = Date.now();
    for (let i = 1; i <= 10; i++) {
      await A.place({ x: hackFrom.x + 25 * i, y: hackFrom.y, z: hackFrom.z });
      await sleep(20);
    }
    await sleep(400);
    const hackTo = seenPosition();
    const hackDist = hackTo ? Math.hypot(hackTo.x - hackFrom.x, hackTo.z - hackFrom.z) : 0;
    check('speed hack is throttled to legal speed', hackDist > 0.5 && hackDist < 25,
      `${hackDist.toFixed(1)}u of 250 requested in ${((Date.now() - hackT0) / 1000).toFixed(2)}s`);

    // These checks deliberately walk the player away from spawn, so the
    // position-dependent feature checks below would run from a stale spot.
    // Ordinary play under validation is covered by PHASE=core.
    throw { done: true };
  }

  // ---------- digging (pickaxe harvests; spade only digs) ----------
  await A.place(pos, 'spade');
  await sleep(120);
  A.messages.length = 0;
  let dug = null;
  // The spawn can sit on a lip with air beneath it, so sweep a few columns.
  for (const [ox, oz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [2, 2], [-2, -2]]) {
    for (const dy of [1, 2, 3, 4]) {
      const target = { x: Math.floor(pos.x) + ox, y: Math.floor(pos.y) - dy, z: Math.floor(pos.z) + oz };
      A.messages.length = 0;
      await A.send({ type: 'useTool', tool: 'spade', target });
      // Attribute the change to our own coordinate: bots dig too and broadcast.
      dug = await A.waitFor('voxelChanged', 700,
        (m) => m.change.x === target.x && m.change.y === target.y && m.change.z === target.z);
      if (dug) break;
    }
    if (dug) break;
  }
  check('digging removes a voxel and broadcasts it', !!dug,
    dug ? `y=${dug.change.y} -> type ${dug.change.type}` : 'no voxelChanged');

  // ---------- building ----------
  // Build back into the cell the spade just cleared: it is air, touches solid
  // ground and sits below the player's body, so every CanBuild rule (empty cell,
  // no body or vehicle overlap, support in reach) already holds.
  A.messages.length = 0;
  let built = null;
  if (dug) {
    const cell = { x: dug.change.x, y: dug.change.y, z: dug.change.z };
    await A.send({ type: 'build', position: cell });
    built = await A.waitFor('voxelChanged', 900,
      (m) => m.change.x === cell.x && m.change.y === cell.y && m.change.z === cell.z);
  }
  check('building places a voxel and broadcasts it', !!built);
  check('building spends inventory',
    !!A.messages.find((m) => m.type === 'inventoryUpdated' && m.inventory < 20),
    JSON.stringify(A.messages.filter((m) => m.type === 'inventoryUpdated').map((m) => m.inventory)));

  // ---------- shooting + reload ----------
  observer.messages.length = 0;
  await A.place(pos, 'rifle');
  await A.send({ type: 'shoot', origin: { x: pos.x, y: pos.y + 1.6, z: pos.z }, direction: { x: 1, y: 0, z: 0 } });
  const shotSeen = await observer.waitFor('playerShot', 2000);
  check('shooting fires and reaches other clients', !!shotSeen,
    shotSeen ? `weapon=${shotSeen.weapon}` : `observer saw: ${observer.types()}`);
  A.messages.length = 0;
  await A.send({ type: 'reload' });
  const reload = await A.waitAny(['playerUpdated', 'ammoUpdated', 'reloadStarted'], 1200);
  check('reload is accepted', !!reload, reload ? reload.type : 'no feedback');

  // ---------- latency probe ----------
  const t = Date.now();
  await A.send({ type: 'ping', t });
  const pong = await A.waitFor('pong', 2000, (m) => m.t === t);
  check('ping/pong round-trips', !!pong, pong ? `${Date.now() - t}ms` : 'no pong');

  // ---------- spectator + respawn ----------
  A.messages.length = 0;
  await A.send({ type: 'toggleSpectator' });
  const spec = await A.waitAny(['spectatorToggled', 'playerUpdated'], 1500);
  check('spectator toggle handled', !!spec, spec ? spec.type : 'no response');
  await A.send({ type: 'toggleSpectator' });
  await sleep(250);
  A.messages.length = 0;
  await A.send({ type: 'requestRespawn' });
  // Leaving spectator early keeps the death clock that entering the camera
  // started (onlineBots.test covers that rule), so the body comes back on the
  // scheduled respawn, not on the request. Wait out one clock.
  const respawnWaitMs = ((typeof init.respawnSeconds === 'number' ? init.respawnSeconds : 4) + 2) * 1000;
  const resp = await A.waitFor('playerRespawned', respawnWaitMs, (m) => m.playerId === A.playerId)
    ?? await A.waitAny(['joined', 'playerUpdated'], 500);
  check('respawn handled', !!resp, resp ? resp.type : 'no response');

  // ---------- two players see each other ----------
  const B = new Client('B');
  await B.connect();
  const initB = await B.waitFor('init', 6000);
  B.token = initB?.sessionToken;
  B.playerId = initB?.playerId;
  check('second client connects', !!initB);
  A.messages.length = 0;
  await B.send({ type: 'join', team: 'red', name: 'Probe_B' });
  const seenB = await A.waitFor('playerJoined', 4000, (m) => m.playerId === B.playerId)
    ?? await A.waitFor('playerUpdated', 4000, (m) => m.playerId === B.playerId);
  check('other clients see the second player', !!seenB, seenB ? seenB.type : 'not seen');
  B.close();
  const leftSeen = await A.waitFor('playerLeft', 3000, (m) => m.playerId === B.playerId);
  check('disconnect removes the player for others', !!leftSeen);

  // ---------- bots online: build, crew, drive ----------
  // Observation only: A joins and stands still, so any build, gunner or driver
  // in these broadcasts is the bot AI's doing. What gates this window is the
  // AI's own blueprint lottery, not the transport: measured on fresh 20-bot
  // servers, the first structure lands anywhere from 30s to 4min, a crewable
  // gun (crates and spotting posts have no seat) takes 2-5min, and a bot then
  // has to walk to it and mount. A 300s ceiling caught all three in barely half
  // the runs, so the budget is ten minutes (BOT_PHASE_SECONDS to override) and
  // the loop exits as soon as it has seen everything.
  if (PHASE === 'bots') {
    const botIds = new Set(bots.map((b) => b.id));
    const started = Date.now();
    const budgetSeconds = Number(process.env.BOT_PHASE_SECONDS || 600);
    const deadline = started + budgetSeconds * 1000;
    const elapsed = () => Math.round((Date.now() - started) / 1000);
    // Each milestone keeps the second it landed and what was seen.
    let built = null;
    let crewed = null;
    let driven = null;
    const jeepStart = new Map();
    let lastNoteAt = 0;
    while (botIds.size > 0 && Date.now() < deadline && !(built && crewed && driven)) {
      for (const m of A.messages) {
        if (m.type === 'emplacementsUpdated') {
          for (const e of m.emplacements ?? []) {
            if (e.wreck) continue;
            if (!built) built = { at: elapsed(), what: `${e.kind} ${e.id}` };
            if (!crewed && e.gunnerId && botIds.has(e.gunnerId)) {
              crewed = { at: elapsed(), what: `${e.kind} gunner=${e.gunnerId}` };
            }
          }
        } else if (m.type === 'jeepsUpdated') {
          for (const j of m.jeeps ?? []) {
            if (j.wreck || !j.driverId || !botIds.has(j.driverId)) continue;
            const from = jeepStart.get(j.id);
            if (!from) jeepStart.set(j.id, j.position);
            else if (!driven && Math.hypot(j.position.x - from.x, j.position.z - from.z) > 2) {
              driven = { at: elapsed(), what: `${j.id} driver=${j.driverId}` };
            }
          }
        }
      }
      // Bot positions stream every tick; keep only what the next poll needs.
      A.messages.length = 0;
      // A slow draw should be visible in the CI log, not only in the final
      // failure line: say what is still missing once a minute.
      if (Date.now() - lastNoteAt >= 60000 && !(built && crewed && driven)) {
        lastNoteAt = Date.now();
        const missing = [!built && 'structure', !crewed && 'crewed gun', !driven && 'driven jeep'].filter(Boolean);
        console.log(`  [bots] ${elapsed()}s: waiting for ${missing.join(', ')}`);
      }
      await sleep(500);
    }
    const why = botIds.size === 0 ? 'no bots on this server (needs SERVER_BOT_COUNT)' : '';
    const waited = `${elapsed()}s of ${budgetSeconds}s`;
    check('bots build a structure online', !!built,
      built ? `${built.what} at ${built.at}s` : why || `nothing placed in ${waited}`);
    check('a bot crews its structure online', !!crewed,
      crewed ? `${crewed.what} at ${crewed.at}s` : why || `no bot gunner in ${waited}`);
    check('bots drive a jeep online', !!driven,
      driven ? `${driven.what} at ${driven.at}s` : why || `no bot-driven jeep moved in ${waited}`);
  }

  // ---------- player-built emplacements: craft, place, man, fire, wreck ----------
  if (PHASE === 'structures') {
    const shop = init.workshops.blue.position;
    // Stock starts at 50 and a cannon costs 90, so dig and deposit first.
    let stock = init.workshops.blue.stock;
    // A voxel is worth one block, so mining a cannon's cost takes a few trips.
    const seams = [];
    for (const r of [8, 12, 16, 20]) {
      for (const [ox, oz] of [[0, r], [r, 0], [0, -r], [-r, 0], [r, r], [-r, r], [r, -r], [-r, -r]]) seams.push([ox, oz]);
    }
    for (let seam = 0; seam < seams.length && stock < 90; seam++) {
      const [ox, oz] = seams[seam];
      await A.place({ x: shop.x + ox + 0.5, y: shop.y, z: shop.z + oz + 0.5 }, 'pickaxe');
      await sleep(180);
      for (const dy of [1, 2, 3, 4, 5, 6, 7, 8]) {
        await A.send({
          type: 'useTool', tool: 'pickaxe',
          target: { x: Math.floor(shop.x + ox), y: Math.floor(shop.y) - dy, z: Math.floor(shop.z + oz) },
        });
        await sleep(520);
      }
      await A.place(shop, 'rifle');
      await sleep(180);
      await A.send({ type: 'depositWorkshop', team: 'blue' });
      const upd = await A.waitFor('workshopsUpdated', 2500, (m) => m.workshops.blue.stock > stock);
      if (upd) stock = upd.workshops.blue.stock;
      A.messages.length = 0;
    }
    check('the workshop can fund a cannon', stock >= 90, `stock=${stock}`);
    const bench = { x: shop.x - 3, y: shop.y, z: shop.z + 5 };
    await A.place(bench);
    await sleep(150);
    A.messages.length = 0;
    await A.send({ type: 'craftBlueprint', kind: 'cannon', slot: 0 });
    const crafted = await A.waitFor('blueprintsUpdated', 2000, (m) => m.blueprints?.[0] === 'cannon');
    check('crafting at the bench fills a blueprint slot', !!crafted,
      crafted ? JSON.stringify(crafted.blueprints) : `saw ${A.types()}`);

    let gun = null;
    let refusal = '';
    // Preview is a cheap 90 ms server-side check: scan for a pad the server
    // accepts, then place there. The map is only flat in bands, so sweep it.
    let pad = null;
    let scans = 0;
    outer:
    for (let z = -32; z <= 32; z += 4) {
      for (let x = -64; x <= 64; x += 4) {
        if (Math.abs(x) < 16 || scans >= 220) continue;
        scans++;
        A.messages.length = 0;
        await A.send({ type: 'previewEmplacement', kind: 'cannon', position: { x, y: shop.y, z }, yaw: 0, slot: 0 });
        await sleep(105);
        const good = A.last('emplacementPreview');
        if (good?.ok && good.position) { pad = good.position; break outer; }
        if (good && !good.ok) refusal = good.reason ?? refusal;
      }
    }
    if (pad) {
      // The server only accepts a placement within reach of the body.
      await A.place({ x: pad.x + 3, y: pad.y, z: pad.z }, 'rifle');
      await sleep(150);
      A.messages.length = 0;
      await A.send({ type: 'placeEmplacement', kind: 'cannon', position: pad, yaw: 0, slot: 0 });
      const upd = await A.waitFor('emplacementsUpdated', 1500,
        (m) => (m.emplacements ?? []).some((e) => e.kind === 'cannon'));
      gun = upd?.emplacements?.find((e) => e.kind === 'cannon') ?? null;
    }
    check('a crafted cannon can be placed', !!gun,
      gun ? `at ${gun.position.x},${gun.position.z} hp=${gun.hp}`
        : `no accepted spot after ${scans} previews (${refusal || A.last('emplacementMessage')?.message || 'silent'})`);

    if (gun) {
      // Climb in from beside the gun; manning needs to be within reach.
      await A.place({ x: gun.position.x + 1.5, y: gun.position.y, z: gun.position.z }, 'rifle');
      await sleep(150);
      await A.send({ type: 'mountEmplacement', emplacementId: gun.id });
      const mounted = await A.waitFor('emplacementMounted', 2000, (m) => m.emplacementId === gun.id);
      check('the cannon can be manned with F', !!mounted, mounted ? '' : `saw ${A.types()}`);

      observer.messages.length = 0;
      await A.send({ type: 'fireEmplacement' });
      const fired = await observer.waitFor('shellFired', 3000, (m) => m.kind === 'cannon');
      check('firing the cannon sends a shell to other clients', !!fired,
        fired ? `v=(${fired.velocity.x.toFixed(1)},${fired.velocity.y.toFixed(1)},${fired.velocity.z.toFixed(1)})`
          : `observer saw ${observer.types()}`);
      const impact = fired ? await observer.waitFor('shellImpact', 6000, (m) => m.id === fired.id) : null;
      check('the shell lands and reports its impact', !!impact,
        impact ? `radius=${impact.radius}` : 'no shellImpact');

      // An enemy rifleman tears the gun down.
      const R = new Client('R');
      await R.connect();
      const initR = await R.waitFor('init', 6000);
      R.token = initR?.sessionToken;
      R.playerId = initR?.playerId;
      await R.send({ type: 'join', team: 'red', name: 'Probe_R' });
      await R.waitFor('joined', 4000);
      const muzzle = { x: gun.position.x, y: gun.position.y, z: gun.position.z + 3 };
      await R.place(muzzle);
      await sleep(150);
      const origin = { x: muzzle.x, y: gun.position.y + 1.6, z: muzzle.z };
      const dx = gun.position.x - origin.x;
      const dy = gun.position.y + 0.8 - origin.y;
      const dz = gun.position.z - origin.z;
      const len = Math.hypot(dx, dy, dz);
      const aim = { x: dx / len, y: dy / len, z: dz / len };
      let damaged = false;
      let gone = false;
      const startHp = gun.hp;
      R.messages.length = 0;
      for (let shot = 0; shot < 30 && !gone; shot++) {
        await R.send({ type: 'shoot', origin, direction: aim });
        await sleep(140);
        const upd = R.last('emplacementsUpdated');
        const live = upd?.emplacements?.find((e) => e.id === gun.id);
        if (upd) {
          if (!live) gone = true;
          else if (live.hp < startHp) damaged = true;
        }
      }
      // A destroyed build stays on the map as a smoking wreck for
      // WRECK_LIFETIME_SECONDS, so "damaged and still listed" is a pass.
      check('rifle fire damages and eventually wrecks an enemy emplacement', damaged || gone,
        gone ? 'destroyed' : damaged ? 'damaged but standing' : 'no damage seen');
    }
  }

  // ---------- Phase 4 hardware rules over the wire ----------
  if (PHASE === 'emplacements') {
    const shop = init.workshops.blue.position;
    const bench = { x: shop.x - 3, y: shop.y, z: shop.z + 5 };
    const NEST_COST = 70;
    const CRATE_COST = 20;
    const NEEDED_STOCK = NEST_COST + 4 * CRATE_COST; // a nest, three crates and one refused fourth
    // The bench, the ghost preview and the placement click all build their
    // team-limit refusal from emplacementLimitNote() in src/shared/types.ts, so
    // the probe asserts that exact sentence: it still proves the refusal names
    // the limit (3/3) and the way out, while a bare "team limit" phrase — what
    // the ghost used to answer — is no longer what a player reads anywhere.
    const crateLimitNote = 'Team already has 3/3 Supply crate — dismantle one first';
    // Stock arrives through coalesced broadcasts, so keep one number and refresh
    // it only after the action being checked. Reading whatever broadcast happened
    // to arrive last reported a mining deposit as the craft charge.
    let stock = init.workshops.blue.stock;
    const syncStock = async (ms = 250) => {
      await sleep(ms);
      const m = A.last('workshopsUpdated');
      if (m?.workshops?.blue) stock = m.workshops.blue.stock;
      return stock;
    };
    const since = (mark, type) => A.messages.slice(mark).filter((m) => m.type === type);

    // Fund the run out of the team stockpile, so mine and deposit first.
    const seams = [];
    for (const r of [8, 12, 16, 20, 24, 28]) {
      for (const [ox, oz] of [[0, r], [r, 0], [0, -r], [-r, 0], [r, r], [-r, r], [r, -r], [-r, -r]]) seams.push([ox, oz]);
    }
    for (let seam = 0; seam < seams.length && stock < NEEDED_STOCK; seam++) {
      const [ox, oz] = seams[seam];
      await A.place({ x: shop.x + ox + 0.5, y: shop.y, z: shop.z + oz + 0.5 }, 'pickaxe');
      await sleep(180);
      for (const dy of [1, 2, 3, 4, 5, 6, 7, 8]) {
        await A.send({
          type: 'useTool', tool: 'pickaxe',
          target: { x: Math.floor(shop.x + ox), y: Math.floor(shop.y) - dy, z: Math.floor(shop.z + oz) },
        });
        await sleep(480);
      }
      await A.place(shop, 'rifle');
      await sleep(180);
      await A.send({ type: 'depositWorkshop', team: 'blue' });
      const upd = await A.waitFor('workshopsUpdated', 2000, (m) => m.workshops.blue.stock > stock);
      if (upd) stock = upd.workshops.blue.stock;
    }
    check('the workshop can fund the hardware probes', stock >= NEEDED_STOCK, `stock=${stock}`);

    await A.place(bench);
    await sleep(150);

    /** Scan the mid-map band for pads the server answers for `kind`: the first
     *  accepted pads, or with `refuseReason`, the first pad refused for exactly
     *  that reason — its spot checks passed, so the named rule is what stopped it. */
    const findPads = async (kind, used, count = 1, refuseReason = null) => {
      // `refuseReason` is a RegExp for a class of refusals (the enemy-base
      // ghost) or the exact sentence a rule answers with (the team limit).
      const refusedAs = refuseReason instanceof RegExp
        ? (text) => refuseReason.test(text)
        : (text) => refuseReason !== null && text === refuseReason;
      const found = [];
      let scans = 0;
      let reason = '';
      for (let z = -36; z <= 36 && found.length < count && scans < 400; z += 4) {
        for (let x = -68; x <= 68 && found.length < count && scans < 400; x += 4) {
          if (Math.abs(x) < 16) continue;
          if (used.some((u) => Math.hypot(u.x - x, u.z - z) < 6)) continue;
          if (found.some((f) => Math.hypot(f.x - x, f.z - z) < 6)) continue;
          scans++;
          A.messages.length = 0;
          await A.send({ type: 'previewEmplacement', kind, position: { x, y: shop.y, z }, yaw: 0, slot: 0 });
          await sleep(105);
          const verdict = A.last('emplacementPreview');
          if (!verdict) continue;
          if (refuseReason) {
            if (verdict.ok === false && refusedAs(verdict.reason ?? '')) found.push({ x, y: shop.y, z });
            else reason = verdict.reason ?? reason;
          } else if (verdict.ok) {
            found.push(verdict.position);
          } else {
            reason = verdict.reason ?? reason;
          }
        }
      }
      if (found.length < count) {
        throw new Error(`only ${found.length}/${count} ${kind} pads after ${scans} previews (${reason || 'silent'})`);
      }
      return found;
    };

    const craft = async (kind) => {
      A.messages.length = 0;
      await A.send({ type: 'craftBlueprint', kind, slot: 0 });
      return A.waitFor('blueprintsUpdated', 2000, (m) => m.blueprints?.[0] === kind);
    };
    const placeKind = async (kind, pad) => {
      // Stand beside the pad: placement is refused beyond the server's reach,
      // and the body must stay clear of the footprint.
      await A.place({ x: pad.x + 3, y: pad.y, z: pad.z }, 'rifle');
      await sleep(150);
      A.messages.length = 0;
      await A.send({ type: 'placeEmplacement', kind, position: pad, yaw: 0, slot: 0 });
      return A.waitFor('emplacementsUpdated', 2000,
        (m) => (m.emplacements ?? []).some((e) => e.kind === kind && Math.hypot(e.position.x - pad.x, e.position.z - pad.z) < 0.6));
    };

    // A ghost over the enemy base is refused. The stand scales with the map.
    const mapScale = (typeof init.mapSize === 'number' && init.mapSize > 0 ? init.mapSize : 640) / 640;
    const enemyStandZ = Math.round(flagStandZ('RED_FLAG_POS') * mapScale);
    A.messages.length = 0;
    await A.send({ type: 'previewEmplacement', kind: 'mgNest', position: { x: 0, y: shop.y, z: enemyStandZ }, yaw: 0, slot: 0 });
    await sleep(150);
    const ghost = A.last('emplacementPreview');
    check('the ghost refuses the enemy base',
      ghost?.ok === false && /enemy base/i.test(ghost?.reason ?? ''), `reason=${ghost?.reason}`);

    // The bench is the only charge point: craft once, place for free.
    const stockBeforeCraft = await syncStock();
    const craftedNest = await craft('mgNest');
    check('crafting a nest fills its blueprint slot', !!craftedNest,
      craftedNest ? '' : A.last('emplacementMessage')?.message ?? `saw ${A.types()}`);
    const stockAfterCraft = await syncStock();
    check('the bench charges exactly the build cost once',
      stockAfterCraft === stockBeforeCraft - NEST_COST, `${stockBeforeCraft} -> ${stockAfterCraft}`);

    const pads = [];
    const [nestPad, spareNestPad] = await findPads('mgNest', pads, 2);
    pads.push(nestPad);
    const placedNest = await placeKind('mgNest', nestPad);
    const nest = placedNest?.emplacements?.find((e) => e.kind === 'mgNest') ?? null;
    check('a crafted nest places on a pad the ghost approved', !!nest,
      nest ? `at ${nest.position.x},${nest.position.z} hp=${nest.hp} ammo=${nest.ammo}` : 'no emplacementsUpdated');
    check('placement does not charge the stockpile a second time',
      (await syncStock(150)) === stockAfterCraft, `stock=${stock}`);

    if (nest) {
      // The slot is empty now, so a second, otherwise valid pad is refused.
      const mark = A.messages.length;
      await A.send({ type: 'placeEmplacement', kind: 'mgNest', position: spareNestPad, yaw: 0, slot: 0 });
      await sleep(300);
      const repeat = since(mark, 'emplacementMessage').pop();
      check('placing without a blueprint is refused',
        !!repeat && /blueprint/i.test(repeat.message), `reason=${repeat?.message}`);
      // Nothing was built: the nest placed above is still the only one.
      const nests = (A.last('emplacementsUpdated')?.emplacements ?? []).filter((e) => e.kind === 'mgNest').length;
      check('the refused placement builds nothing', nests === 1, `nests=${nests}`);

      // Manning, the arc clamp, and a round that spends ammo and hurts an enemy.
      await A.place({ x: nest.position.x + 1.5, y: nest.position.y, z: nest.position.z }, 'rifle');
      await sleep(150);
      A.messages.length = 0;
      await A.send({ type: 'mountEmplacement', emplacementId: nest.id });
      const mounted = await A.waitFor('emplacementMounted', 2000, (m) => m.emplacementId === nest.id);
      check('the nest can be manned over the wire', !!mounted, mounted ? '' : `saw ${A.types()}`);

      const R = new Client('R');
      await R.connect();
      const initR = await R.waitFor('init', 6000);
      R.token = initR?.sessionToken;
      R.playerId = initR?.playerId;
      await R.send({ type: 'join', team: 'red', name: 'Probe_Target' });
      await R.waitFor('joined', 4000);
      // In front of the nest (yaw 0 faces -z), clear of spawn protection.
      await R.place({ x: nest.position.x, y: nest.position.y, z: nest.position.z - 6 }, 'rifle');
      await sleep(3500);

      A.messages.length = 0;
      await A.send({ type: 'playerInput', input: { moveX: 0, moveZ: 0, jump: false, crouch: false, sprint: false, yaw: Math.PI, pitch: 0 } });
      await sleep(250);
      const aimed = (A.last('emplacementsUpdated')?.emplacements ?? []).find((e) => e.id === nest.id);
      check('the arc clamps the gun to its placement facing',
        !!aimed && Math.abs(aimed.yaw) <= Math.PI / 2 + 1e-6 && Math.abs(aimed.yaw) > 1.4,
        aimed ? `yaw=${aimed.yaw.toFixed(2)}` : 'no emplacementsUpdated');

      // Aim back down the lane so the target is in front of the barrel.
      await A.send({ type: 'playerInput', input: { moveX: 0, moveZ: 0, jump: false, crouch: false, sprint: false, yaw: 0, pitch: 0 } });
      await sleep(150);
      R.messages.length = 0;
      A.messages.length = 0;
      await A.send({ type: 'fireEmplacement' });
      await sleep(400);
      const firedNest = (A.last('emplacementsUpdated')?.emplacements ?? []).find((e) => e.id === nest.id);
      check('firing spends one round from the belt',
        !!firedNest && firedNest.ammo === nest.ammo - 1, `ammo=${firedNest?.ammo}`);
      check('the round reaches the enemy in the lane',
        A.messages.some((m) => m.type === 'hitConfirmed'), `saw ${A.types()}`);
      R.close();
      await A.send({ type: 'dismountEmplacement' });
      await sleep(250);

      // ---------- dismantle: a misplaced friendly nest is not permanent ----------
      // The refund is broadcast before the removal, so the latest workshop
      // snapshot is already here once the removal arrives.
      const stockBeforeDismantle = A.last('workshopsUpdated')?.workshops?.blue?.stock ?? 0;
      await A.place({ x: nest.position.x + 1.5, y: nest.position.y, z: nest.position.z }, 'rifle');
      await sleep(150);
      A.messages.length = 0;
      // Dismantling is a hands-on hold (EMPLACEMENT_DISMANTLE_SECONDS = 5 s): the
      // server resets the timer when the hold refreshes stop, so this keeps
      // sending X the way the client does while it waits for the removal.
      const holding = setInterval(() => {
        A.send({ type: 'dismantleEmplacement', emplacementId: nest.id }).catch(() => {});
      }, 200);
      const nestGone = await A.waitFor('emplacementsUpdated', 8000,
        (m) => !(m.emplacements ?? []).some((e) => e.id === nest.id));
      clearInterval(holding);
      check('a friendly nest can be dismantled over the wire', !!nestGone,
        nestGone ? '' : `saw ${A.types()}`);
      const stockAfterDismantle = A.last('workshopsUpdated')?.workshops?.blue?.stock ?? 0;
      check('dismantling refunds the build to the workshop', stockAfterDismantle > stockBeforeDismantle,
        `stock ${stockBeforeDismantle} -> ${stockAfterDismantle}`);
    }

    // Per-team limit: three crates place, the fourth is refused and free.
    const placedCrates = [];
    for (let i = 0; i < 3; i++) {
      await A.place(bench);
      await sleep(120);
      const crafted = await craft('supplyCrate');
      if (!crafted) break;
      const [pad] = await findPads('supplyCrate', pads, 1);
      pads.push(pad);
      const placed = await placeKind('supplyCrate', pad);
      const crate = placed?.emplacements?.find((e) => e.kind === 'supplyCrate'
        && Math.hypot(e.position.x - pad.x, e.position.z - pad.z) < 0.6);
      if (!crate) break;
      placedCrates.push(crate);
      await syncStock(120);
    }
    check('the team can field its supply crates', placedCrates.length === 3, `${placedCrates.length}/3 placed`);

    if (placedCrates.length === 3) {
      await A.place(bench);
      await sleep(120);
      // The bench will not sell a spare that no team slot is left for: with
      // three crates down the limit is already met, so the craft itself is
      // refused (and nothing is charged) instead of a blueprint that could
      // never be placed. The ghost below is refused for the same reason.
      const fourth = await craft('supplyCrate');
      const benchRefusal = A.last('emplacementMessage');
      check('the bench refuses a fourth crate the team cannot field',
        !fourth && benchRefusal?.message === crateLimitNote,
        `crafted=${!!fourth} reason=${benchRefusal?.message}`);
      // The limit refuses the ghost too, so scan for a pad whose only complaint
      // is the limit (findPads throws if there is none).
      const [pad] = await findPads('supplyCrate', pads, 1, crateLimitNote);
      const mark = A.messages.length;
      await A.send({ type: 'placeEmplacement', kind: 'supplyCrate', position: pad, yaw: 0, slot: 0 });
      await sleep(300);
      const refusal = since(mark, 'emplacementMessage').pop();
      check('the per-team limit refuses the fourth build',
        refusal?.message === crateLimitNote, `reason=${refusal?.message}`);
    }
  }

  // ---------- forward supply crate: craft, place, fill, draw ----------
  if (PHASE === 'support') {
    const shop = init.workshops.blue.position;
    check('the workshop can fund a supply crate', init.workshops.blue.stock >= 20,
      `stock=${init.workshops.blue.stock}`);

    const bench = { x: shop.x - 3, y: shop.y, z: shop.z + 5 };
    await A.place(bench);
    await sleep(150);
    A.messages.length = 0;
    await A.send({ type: 'craftBlueprint', kind: 'supplyCrate', slot: 0 });
    const crafted = await A.waitFor('blueprintsUpdated', 2000, (m) => m.blueprints?.[0] === 'supplyCrate');
    check('crafting a crate fills a blueprint slot', !!crafted, crafted ? '' : `saw ${A.types()}`);

    let crate = null;
    let scans = 0;
    let refusal = '';
    outerCrate:
    for (let z = -32; z <= 32; z += 4) {
      for (let x = -64; x <= 64; x += 4) {
        if (Math.abs(x) < 16 || scans >= 160) continue;
        scans++;
        A.messages.length = 0;
        await A.send({ type: 'previewEmplacement', kind: 'supplyCrate', position: { x, y: shop.y, z }, yaw: 0, slot: 0 });
        await sleep(105);
        const good = A.last('emplacementPreview');
        if (good?.ok && good.position) {
          await A.place({ x: good.position.x + 3, y: good.position.y, z: good.position.z }, 'rifle');
          await sleep(150);
          A.messages.length = 0;
          await A.send({ type: 'placeEmplacement', kind: 'supplyCrate', position: good.position, yaw: 0, slot: 0 });
          const upd = await A.waitFor('emplacementsUpdated', 1500,
            (m) => (m.emplacements ?? []).some((e) => e.kind === 'supplyCrate'));
          crate = upd?.emplacements?.find((e) => e.kind === 'supplyCrate') ?? null;
          break outerCrate;
        }
        if (good && !good.ok) refusal = good.reason ?? refusal;
      }
    }
    check('a crafted supply crate can be placed', !!crate,
      crate ? `at ${crate.position.x},${crate.position.z}`
        : `no accepted spot after ${scans} previews (${refusal || 'silent'})`);

    if (crate) {
      // Mine a few blocks; the pickaxe is the only thing that yields supply.
      let depositable = 0;
      outerMine:
      for (const [ox, oz] of [[8, 0], [-8, 0], [0, 8], [0, -8]]) {
        const spot = { x: Math.floor(shop.x) + ox + 0.5, y: shop.y, z: Math.floor(shop.z) + oz + 0.5 };
        await A.place(spot, 'pickaxe');
        await sleep(120);
        for (const dy of [1, 2, 3]) {
          A.messages.length = 0;
          await A.send({ type: 'useTool', tool: 'pickaxe', target: { x: Math.floor(spot.x), y: Math.floor(spot.y) - dy, z: Math.floor(spot.z) } });
          await sleep(520);
          const res = A.last('resourcesUpdated');
          if (res) depositable = res.depositable;
          if (depositable >= 2) break outerMine;
        }
      }
      check('the player carries mined blocks', depositable >= 2, `carried=${depositable}`);

      await A.place({ x: crate.position.x + 1.5, y: crate.position.y, z: crate.position.z }, 'rifle');
      await sleep(150);
      A.messages.length = 0;
      await A.send({ type: 'useSupplyCrate', emplacementId: crate.id, action: 'deposit' });
      const filled = await A.waitFor('emplacementsUpdated', 2000,
        (m) => (m.emplacements ?? []).some((e) => e.id === crate.id && e.stock > 0));
      const stock = filled?.emplacements?.find((e) => e.id === crate.id)?.stock ?? 0;
      check('depositing mined blocks fills the crate', stock >= 2, `stock=${stock}`);
      check('depositing empties the carried blocks',
        A.last('resourcesUpdated')?.depositable === 0,
        `depositable=${A.last('resourcesUpdated')?.depositable}`);

      A.messages.length = 0;
      await A.send({ type: 'useSupplyCrate', emplacementId: crate.id, action: 'draw' });
      const drawn = await A.waitFor('emplacementsUpdated', 2000,
        (m) => (m.emplacements ?? []).some((e) => e.id === crate.id && e.stock < stock));
      const left = drawn?.emplacements?.find((e) => e.id === crate.id)?.stock ?? stock;
      check('teammates can draw blocks back out', left < stock, `stock ${stock} -> ${left}`);
      check('a draw refills build inventory', !!A.last('inventoryUpdated'),
        A.last('inventoryUpdated') ? `inventory=${A.last('inventoryUpdated').inventory}` : 'no inventoryUpdated');
    }
  }

  if (PHASE !== 'all') throw { done: true };

  // ---------- workshop: harvest with the pickaxe, deposit, build a jeep ----------
  let depositable = 0;
  outer:
  for (const [ox, oz] of [[8, 0], [-8, 0], [0, 8], [0, -8], [14, 14], [-14, -14]]) {
    const spot = { x: Math.floor(spawn.x) + ox + 0.5, y: spawn.y, z: Math.floor(spawn.z) + oz + 0.5 };
    await A.place(spot, 'pickaxe');
    await sleep(120);
    for (const dy of [1, 2, 3]) {
      await A.send({ type: 'useTool', tool: 'pickaxe', target: { x: Math.floor(spot.x), y: Math.floor(spot.y) - dy, z: Math.floor(spot.z) } });
      await sleep(430);
      const r = A.messages.filter((m) => m.type === 'resourcesUpdated').pop();
      if (r) depositable = r.depositable;
      if (depositable >= 2) break outer;
    }
  }
  check('pickaxe harvest yields depositable blocks', depositable >= 1, `depositable=${depositable}`);

  const workshopPos = init.workshops?.blue?.position;
  await A.place(workshopPos, 'rifle');
  await sleep(150);
  A.messages.length = 0;
  await A.send({ type: 'depositWorkshop', team: 'blue' });
  const stockMsg = await A.waitFor('workshopsUpdated', 2500);
  check('depositing feeds workshop stock', !!stockMsg && stockMsg.workshops.blue.stock > 0,
    stockMsg ? `stock=${stockMsg.workshops.blue.stock}` : 'no workshopsUpdated');

  A.messages.length = 0;
  await A.send({ type: 'buildJeep' });
  await A.waitFor('jeepsUpdated', 2500);
  const jeepMsg = A.messages.find((m) => m.type === 'jeepMessage');
  const jeep = A.last('jeepsUpdated')?.jeeps?.find((j) => j.team === 'blue');
  check('building a jeep produces a vehicle', !!jeep,
    jeep ? jeep.id : jeepMsg ? `rejected: ${jeepMsg.message}` : A.types());

  // ---------- enter, drive, exit ----------
  let entered = null;
  for (let attempt = 0; attempt < 5 && jeep; attempt++) {
    const live = A.last('jeepsUpdated')?.jeeps?.find((j) => j.id === jeep.id) ?? jeep;
    // Stand just outside the jeep footprint (the server discards a position that
    // lands inside a vehicle) but inside the 4m enter reach.
    await A.place({ x: live.position.x, y: live.position.y, z: live.position.z + 3.2 }, 'rifle');
    await A.send({ type: 'enterJeep', vehicleId: jeep.id });
    entered = await A.waitFor('jeepsUpdated', 700,
      (m) => m.jeeps.some((j) => j.id === jeep.id && j.driverId === A.playerId));
    if (entered) break;
    await sleep(150);
  }
  check('entering the jeep makes the client the driver', !!entered,
    entered ? '' : A.last('jeepMessage')?.message ?? `saw: ${A.types()}`);

  if (entered) {
    const startPos = A.last('jeepsUpdated').jeeps.find((j) => j.id === jeep.id).position;
    A.messages.length = 0;
    for (let i = 0; i < 8; i++) {
      await A.send({ type: 'driveJeep', throttle: 1, steering: 0, brake: false });
      await sleep(150);
    }
    const drove = A.waitFor('jeepsUpdated', 1200,
      (m) => m.jeeps.some((j) => j.id === jeep.id && Math.hypot(j.position.x - startPos.x, j.position.z - startPos.z) > 0.5));
    check('driving moves the jeep', !!(await drove), 'throttle held ~1.2s');

    // Assert the seat itself is free: a plain jeepsUpdated can be the 10Hz sync
    // tick from before the exit landed, which would leave the passenger check
    // below convinced that A still drives.
    A.messages.length = 0;
    await A.send({ type: 'exitJeep' });
    const exited = await A.waitFor('jeepsUpdated', 2000,
      (m) => m.jeeps.some((j) => j.id === jeep.id && j.driverId === null));
    check('exiting the jeep frees the driver seat', !!exited, exited ? '' : 'still seated');
  }

  // ---------- passenger seat: a second player rides along ----------
  // The drive test left A on foot, so A takes the wheel and P boards second.
  const seatJeep = jeep ? A.last('jeepsUpdated')?.jeeps?.find((j) => j.id === jeep.id) : null;
  if (seatJeep) {
    const P = new Client('P');
    await P.connect();
    const initP = await P.waitFor('init', 6000);
    P.token = initP?.sessionToken;
    P.playerId = initP?.playerId;
    await P.send({ type: 'join', team: 'blue', name: 'Probe_P' });
    await P.waitFor('joined', 4000);
    // Stand just outside the jeep footprint (the server discards a position that
    // lands inside a vehicle) but inside the enter reach.
    const beside = { x: seatJeep.position.x, y: seatJeep.position.y, z: seatJeep.position.z + 3.2 };
    if (!seatJeep.driverId) {
      await A.place(beside, 'rifle');
      await A.send({ type: 'enterJeep', vehicleId: jeep.id });
      await A.waitFor('jeepsUpdated', 1500,
        (m) => m.jeeps.some((j) => j.id === jeep.id && j.driverId === A.playerId));
    }
    await P.place(beside, 'rifle');
    await sleep(120);
    await P.send({ type: 'enterJeep', vehicleId: jeep.id });
    const passengerSeen = await P.waitFor('jeepsUpdated', 2000,
      (m) => m.jeeps.some((j) => j.id === jeep.id && j.passengerId === P.playerId));
    const seats = P.last('jeepsUpdated')?.jeeps?.find((j) => j.id === jeep.id);
    const seatName = (id) => (id === A.playerId ? 'A' : id === P.playerId ? 'P' : id ? 'other' : 'none');
    check('a second player takes the jeep passenger seat', !!passengerSeen,
      passengerSeen ? '' : `driver=${seatName(seats?.driverId)} passenger=${seatName(seats?.passengerId)}`);
    if (passengerSeen) {
      await P.send({ type: 'exitJeep' });
      const cleared = await P.waitFor('jeepsUpdated', 2000,
        (m) => m.jeeps.some((j) => j.id === jeep.id && j.passengerId === null));
      check('the passenger can step out of the jeep', !!cleared,
        cleared ? '' : P.last('jeepMessage')?.message ?? `saw ${P.types()}`);
      // Leave the driver's seat so the scuttle check below is allowed.
      await A.send({ type: 'exitJeep' });
      await A.waitFor('jeepsUpdated', 2000, (m) => m.jeeps.some((j) => j.id === jeep.id && j.driverId === null));
    }
    P.close();
  }

  // ---------- scuttle: a friendly jeep in reach refunds its cost ----------
  // refundWorkshop and the removal are broadcast before the jeepMessage, so the
  // latest snapshots are already here once the message arrives.
  if (jeep) {
    const stockBefore = A.last('workshopsUpdated')?.workshops?.blue?.stock ?? 0;
    const live = A.last('jeepsUpdated')?.jeeps?.find((j) => j.id === jeep.id);
    if (live) {
      await A.place({ x: live.position.x, y: live.position.y, z: live.position.z + 3 }, 'rifle');
      await sleep(150);
    }
    A.messages.length = 0;
    await A.send({ type: 'scuttleJeep', vehicleId: jeep.id });
    const msg = await A.waitFor('jeepMessage', 2500);
    const remaining = A.last('jeepsUpdated')?.jeeps ?? [];
    check('a friendly jeep can be scuttled over the wire', !!msg && /Scuttled jeep/.test(msg.message),
      msg ? msg.message : `saw ${A.types()}`);
    check('scuttling refunds the jeep cost to the workshop',
      (A.last('workshopsUpdated')?.workshops?.blue?.stock ?? 0) > stockBefore,
      `stock ${stockBefore} -> ${A.last('workshopsUpdated')?.workshops?.blue?.stock}`);
    check('a scuttled jeep leaves the map', !remaining.some((j) => j.id === jeep.id), `jeeps=${remaining.length}`);
  }

  // ---------- CTF: pick the red flag up at its base, capture at ours ----------
  // The literals are authored for the 640 m arena; applyWorldSize() scales the
  // live stands to the server's map size, which init carries.
  const mapScale = (typeof init.mapSize === 'number' && init.mapSize > 0 ? init.mapSize : 640) / 640;
  const redStandZ = Math.round(flagStandZ('RED_FLAG_POS') * mapScale);
  const blueStandZ = Math.round(flagStandZ('BLUE_FLAG_POS') * mapScale);
  let picked = null;
  let captured = null;
  for (let attempt = 0; attempt < 3 && !captured; attempt++) {
    A.messages.length = 0;
    await A.place({ x: 0.5, y: spawn.y, z: redStandZ + 0.5 }, 'rifle');
    await sleep(120);
    await A.send({ type: 'pickupFlag' });
    picked = await A.waitFor('flagPickedUp', 1500, (m) => m.playerId === A.playerId);
    if (!picked) { await sleep(800); continue; }
    await A.place({ x: 0.5, y: spawn.y, z: blueStandZ + 0.5 }, 'rifle');
    await sleep(80);
    await A.send({ type: 'captureFlag', team: 'red' });
    captured = await A.waitFor('flagCaptured', 2000, (m) => m.playerId === A.playerId);
    if (!captured) await sleep(2500);
  }
  check('enemy flag can be picked up', !!picked, picked ? `flag=${picked.flagTeam}` : A.types());
  check('carried flag captures at base and scores', !!captured,
    captured ? `blue captures=${captured.captures.blue}` : A.types());
} catch (err) {
  if (!err?.done) check('probe crashed', false, err?.message ?? String(err));
} finally {
  A.close();
  observer.close();
}

const pad = Math.max(...results.map((r) => r.name.length));
for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name.padEnd(pad)}  ${r.detail}`);
const failed = results.filter((r) => !r.ok).length;
console.log(`\n[PHASE=${PHASE}] ${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);

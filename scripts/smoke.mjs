// Live smoke test for the production server (run: node .smoke.mjs).
// Covers the WebSocket join/input/respawn path, garbage-frame resilience, the
// HTTP fallback auth (token required, playerId alone rejected) and SSE init.
//
// Clients only hear about bodies within the interest radius (and never about
// themselves), so an observer has to spawn near the player it watches: both
// clients join the same team here, and the observer's join is retried until the
// random spawns land inside the radius.
import WebSocket from 'ws';
import http from 'node:http';

const PORT = Number(process.env.SMOKE_PORT || 3110);
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}`;
/** ServerGame.INTEREST_RADIUS (src/shared/types.ts): how far the tick stream
 *  carries a body. A join still ships the whole roster; only positions stream. */
const INTEREST_RADIUS = 400;

let failures = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The last position a client was told about for a body. Between keyframes
 *  playerUpdated carries only the fields that changed, so the newest message for
 *  a body often has no position in it: take the newest one that does. */
const lastPosition = (frames, playerId) => frames
  .filter((f) => f.type === 'playerUpdated' && f.playerId === playerId && f.state?.position)
  .at(-1)?.state.position;

function wsClient() {
  const ws = new WebSocket(WS_URL);
  const frames = [];
  ws.on('message', (data) => {
    try { frames.push(JSON.parse(data.toString())); } catch { /* ignore */ }
  });
  return { ws, frames };
}

async function post(body) {
  const res = await fetch(`${BASE}/api/game/message`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function main() {
  // ---------- WebSocket ----------
  const a = wsClient();
  let b = wsClient();
  await Promise.all([
    new Promise((resolve, reject) => { a.ws.once('open', resolve); a.ws.once('error', reject); }),
    new Promise((resolve, reject) => { b.ws.once('open', resolve); b.ws.once('error', reject); }),
  ]);
  await sleep(400);

  const init = a.frames.find((f) => f.type === 'init');
  check('init received', !!init);
  check('init has playerId', typeof init?.playerId === 'string' && init.playerId.length > 0);
  check('init has sessionToken', typeof init?.sessionToken === 'string' && init.sessionToken.length > 10);
  check('init has round snapshot', !!init?.round && typeof init.round.timeLeft === 'number');

  // Init ships the whole roster on purpose: a client has to know which bodies
  // exist to attribute scoreboard entries and bot-driven builds. Their positions
  // still stream by interest radius, which is where the bandwidth is. The client
  // itself is never one of those rows.
  const initBodies = init?.players ?? [];
  const initIds = initBodies.map((p) => p?.id);
  const duplicateIds = initIds.length - new Set(initIds).size;
  check(
    'init ships the whole roster, without the client itself',
    initBodies.length > 0 && duplicateIds === 0 && !initIds.includes(init?.playerId),
    `${initBodies.length} bodies, ${duplicateIds} duplicate ids, client ${initIds.includes(init?.playerId) ? 'listed' : 'absent'}`,
  );

  a.ws.send(JSON.stringify({ type: 'join', team: 'blue', name: 'SmokeWS' }));
  await sleep(400);
  const joinedA = a.frames.find((f) => f.type === 'joined');
  const spawn = joinedA?.state?.position ?? init.state.position;
  check('join accepted', !!joinedA?.state?.position, joinedA ? 'joined' : 'no joined frame');

  // The observer must be near the mover to hear about it, and spawns are random.
  let observer = null;
  for (let attempt = 1; attempt <= 12; attempt++) {
    b.ws.close();
    b = wsClient();
    await new Promise((resolve, reject) => { b.ws.once('open', resolve); b.ws.once('error', reject); });
    await sleep(200);
    b.ws.send(JSON.stringify({ type: 'join', team: 'blue', name: 'SmokeObserver' }));
    await sleep(400);
    const joinedB = b.frames.find((f) => f.type === 'joined')?.state?.position;
    if (joinedB && Math.hypot(joinedB.x - spawn.x, joinedB.z - spawn.z) < INTEREST_RADIUS - 10) {
      observer = joinedB;
      break;
    }
  }
  check('an observer spawns inside the interest radius', !!observer,
    observer ? `${Math.hypot(observer.x - spawn.x, observer.z - spawn.z).toFixed(0)}u away` : '12 spawns out of range');

  // Movement is observed from the other client: the server never echoes a
  // player's own movement back to them. The step must be small enough for the
  // movement budget: the old fixed target (0, -210) was a cross-map teleport
  // that validation rightly refused.
  const target = { x: spawn.x, y: spawn.y, z: spawn.z + 2 };
  for (let i = 0; i < 15; i++) {
    a.ws.send(JSON.stringify({
      type: 'playerInput',
      input: { moveX: 0, moveZ: 1, yaw: 0, pitch: 0, sprint: true, position: target },
    }));
    await sleep(50);
  }
  await sleep(300);
  const observed = lastPosition(b.frames, init.playerId);
  check('the observer heard the mover at all', !!observed, `${observed ? 'in range' : 'nothing'}`);
  const legalStep = observed
    ? Math.hypot(observed.x - target.x, observed.z - target.z)
    : Infinity;
  check(
    'player input reaches other clients',
    legalStep < 0.05,
    `observed ${legalStep === Infinity ? 'nothing' : `${legalStep.toFixed(2)}u from the step`}`,
  );

  // ...and an illegal teleport gains no ground under movement validation. The
  // target is 150m away and stays far, however the spawn was rolled.
  const hackTarget = { x: spawn.x > 0 ? spawn.x - 150 : spawn.x + 150, y: spawn.y, z: spawn.z };
  for (let i = 0; i < 5; i++) {
    a.ws.send(JSON.stringify({
      type: 'playerInput',
      input: { moveX: 0, moveZ: 1, yaw: 0, pitch: 0, sprint: true, position: hackTarget },
    }));
    await sleep(50);
  }
  await sleep(300);
  const afterHack = lastPosition(b.frames, init.playerId);
  const gap = afterHack ? Math.hypot(afterHack.x - hackTarget.x, afterHack.z - hackTarget.z) : 0;
  check('a teleport is clamped under movement validation', gap > 100, `still ${gap.toFixed(0)}u short`);

  // Garbage frames must not kill the connection or log errors.
  const wsClosed = { v: false };
  a.ws.once('close', () => { wsClosed.v = true; });
  a.ws.send('this is not json');
  a.ws.send(JSON.stringify({ type: 'playerInput' }));
  a.ws.send(JSON.stringify({ type: 'shoot' }));
  a.ws.send(JSON.stringify({ type: 'shoot', origin: { x: 999, y: 50, z: 999 }, direction: { x: 0, y: 0, z: 1 } }));
  a.ws.send(JSON.stringify({ type: 'join', team: 'purple' }));
  a.ws.send(JSON.stringify({ type: 'footstep', volume: 'loud', pitch: null }));
  await sleep(300);
  check('survives malformed frames', !wsClosed.v);

  a.ws.send(JSON.stringify({ type: 'requestRespawn' }));
  await sleep(250);
  check('respawn while alive is safe', !wsClosed.v && !a.frames.some((f) => f.type === 'playerDied' && f.playerId === init.playerId));

  a.ws.send(JSON.stringify({ type: 'ping', t: 12345 }));
  await sleep(250);
  check('ping/pong echoes token', a.frames.some((f) => f.type === 'pong' && f.t === 12345));

  // ---------- HTTP fallback auth ----------
  const noToken = await post({ playerId: init.playerId, message: { type: 'join', team: 'red' } });
  check('HTTP rejects playerId without token', noToken.status === 401, `status ${noToken.status}`);

  const badToken = await post({ token: 'forged', message: { type: 'join', team: 'red' } });
  check('HTTP rejects forged token', badToken.status === 401, `status ${badToken.status}`);

  const goodToken = await post({ token: init.sessionToken, message: { type: 'join', team: 'blue', name: 'SmokeWS' } });
  check('HTTP accepts its own session token', goodToken.status === 200, `status ${goodToken.status}`);

  // ---------- SSE (stream stays open while messages are posted) ----------
  const sse = { req: null, init: null };
  await new Promise((resolve) => {
    const req = http.get(`${BASE}/api/game/events`, (res) => {
      sse.req = req;
      let buffer = '';
      const timer = setTimeout(resolve, 4000);
      res.on('data', (chunk) => {
        buffer += chunk.toString();
        const events = buffer.split('\n\n');
        buffer = events.pop() ?? ''; // A large init event may span multiple chunks.
        for (const event of events) {
          if (!event.startsWith('data: ')) continue;
          let message;
          try { message = JSON.parse(event.slice(6)); } catch { continue; }
          if (message.type === 'init') {
            sse.init = message;
            clearTimeout(timer);
            resolve();
            break;
          }
        }
      });
    });
    req.on('error', () => resolve());
  });
  check('SSE init received', !!sse.init?.playerId);
  check('SSE init carries a session token', typeof sse.init?.sessionToken === 'string');
  if (sse.init?.sessionToken) {
    const ssePost = await post({ token: sse.init.sessionToken, message: { type: 'join', team: 'red', name: 'SmokeSSE' } });
    check('SSE session token authorizes HTTP messages', ssePost.status === 200, `status ${ssePost.status}`);
  }
  sse.req?.destroy();
  await sleep(200);

  a.ws.close();
  b.ws.close();
  await sleep(300);
  check('server stays up after disconnect', (await fetch(`${BASE}/`)).status === 200);

  console.log(failures === 0 ? '\nSMOKE OK' : `\nSMOKE FAILED (${failures})`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('SMOKE ERROR', err);
  process.exit(1);
});

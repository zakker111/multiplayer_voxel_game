// Live check for the MG nest's distance-scaled cone, over the real server and
// the real WebSocket protocol (scripts/measure-mg-nest.mjs measures the same
// fire path in-process). Starts the built server itself:
//
//   npm run build:server && node scripts/measure-mg-nest-live.mjs
//
// It finds a nest pad and a clear lane by firing at a real second player, then
// compares the tracer cone of a close burst with the cone of a burst aimed down
// the full band, and checks that rounds which land still deal full damage.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  ${detail}` : ''}`);
};

/** A port nobody is listening on, reserved by binding and releasing it. */
const freePort = () => new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

async function startServer() {
  const port = await freePort();
  let output = '';
  const child = spawn(process.execPath, [path.join(root, 'dist/server.cjs')], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      NODE_ENV: 'production',
      SERVER_BOT_COUNT: '0',
      MOVE_VALIDATION: 'off', // this probe scripts positions, like beta-probe
      WORKSHOP_INCOME_PER_SECOND: '0',
      OPEN_BROWSER: '0',
      LOG_FILE: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const collect = (chunk) => { output = (output + String(chunk)).slice(-8000); };
  child.stdout.on('data', collect);
  child.stderr.on('data', collect);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})\n${output}`);
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return { child, port, output: () => output };
    } catch { /* not up yet */ }
    await sleep(150);
  }
  child.kill('SIGKILL');
  throw new Error(`server did not answer on ${port}\n${output}`);
}

class Client {
  constructor(label) {
    this.label = label;
    this.messages = [];
    this.playerId = null;
  }

  async open(url) {
    this.ws = new WebSocket(url);
    this.ws.on('message', (data) => {
      try { this.messages.push(JSON.parse(String(data))); } catch { /* ignore */ }
    });
    await once(this.ws, 'open');
    const init = await this.waitFor((m) => m.type === 'init', 10_000);
    if (!init) throw new Error(`${this.label}: no init`);
    this.playerId = init.playerId;
    this.state = init.state;
    return init;
  }

  send(message) { this.ws.send(JSON.stringify(message)); }
  mark() { return this.messages.length; }
  since(mark, pred) { return this.messages.slice(mark).filter(pred); }

  waitFor(pred, ms = 4000, from = 0) {
    const start = Date.now();
    for (;;) {
      const hit = this.messages.slice(from).find(pred);
      if (hit) return Promise.resolve(hit);
      if (Date.now() - start > ms) return Promise.resolve(null);
      return sleep(20).then(() => this.waitFor(pred, ms - 20, from));
    }
  }

  close() { try { this.ws.close(); } catch { /* already gone */ } }
}

/** The aim line for a yaw/pitch pair: the same basis the shared cone uses. */
const aimDirection = (yaw, pitch) => {
  const cosPitch = Math.cos(pitch);
  return { x: -Math.sin(yaw) * cosPitch, y: Math.sin(pitch), z: -Math.cos(yaw) * cosPitch };
};

const angleFromAim = (shot, aim) => Math.acos(Math.min(1,
  shot.direction.x * aim.x + shot.direction.y * aim.y + shot.direction.z * aim.z));

const server = await startServer();
const wsUrl = `ws://127.0.0.1:${server.port}/`;
const A = new Client('gunner');
const R = new Client('target');
let nest = null;
try {
  const initA = await A.open(wsUrl);
  A.send({ type: 'join', team: 'blue', name: 'MG_Probe' });
  const joinedA = await A.waitFor((m) => m.type === 'joined', 5000);
  check('the gunner joins the live server', !!joinedA, joinedA ? '' : 'no joined frame');
  const standing = { ...(joinedA?.state?.position ?? A.state.position) };

  await R.open(wsUrl);
  R.send({ type: 'join', team: 'red', name: 'MG_Target' });
  const joinedR = await R.waitFor((m) => m.type === 'joined', 5000);
  check('a target joins the other team', !!joinedR, joinedR ? '' : 'no joined frame');
  const rSpawn = { ...(joinedR?.state?.position ?? R.state.position) };

  // ---------- craft at the bench, then place and man a nest ----------
  const NEST_COST = 70;
  // The bench is the only charge point and crafting is reach-checked, so stand
  // at it (the wire probe scripts positions, like beta-probe).
  const shop = initA.workshops?.blue?.position;
  if (!shop) throw new Error('init carries no blue workshop');
  A.send({
    type: 'playerInput',
    input: {
      moveX: 0, moveZ: 0, jump: false, crouch: false, sprint: false, yaw: 0, pitch: 0,
      position: { x: shop.x - 3, y: shop.y, z: shop.z + 5 }, equipment: 'rifle', isAiming: false,
    },
  });
  await sleep(300);
  const stockNow = () => A.messages.filter((m) => m.type === 'workshopsUpdated').at(-1)?.workshops?.blue?.stock ?? 0;
  const stockBefore = initA.workshops?.blue?.stock ?? stockNow();
  A.send({ type: 'craftBlueprint', kind: 'mgNest', slot: 0 });
  const crafted = await A.waitFor((m) => m.type === 'blueprintsUpdated' && m.blueprints?.[0] === 'mgNest', 3000);
  check('the bench crafts an MG nest', !!crafted, crafted ? '' : A.messages.filter((m) => m.type === 'emplacementMessage').at(-1)?.message ?? 'no reply');

  // The 88m lane scripts/measure-mg-nest.mjs validates runs from this pad at
  // this yaw; face the nest down it so the live arc can reach both bands.
  const LANE_YAW = 3.207;
  const preview = async (position) => {
    const mark = A.mark();
    A.send({ type: 'previewEmplacement', kind: 'mgNest', position, yaw: LANE_YAW, slot: 0 });
    return A.waitFor((m) => m.type === 'emplacementPreview', 900, mark);
  };

  // The terrain is procedural and deterministic, so the lane that
  // scripts/measure-mg-nest.mjs validates offline exists on the live server too;
  // try it first and fall back to a bounded scan of pads the live validator
  // approves. Logging keeps a slow scan visible in the background log.
  console.log('scanning for a nest pad…');
  const candidates = [{ x: -68, y: 7.5, z: -74 }];
  for (let z = -60; z <= 60; z += 6) {
    for (let x = -100; x <= 100; x += 6) {
      if (Math.abs(x) < 16) continue;
      if (Math.hypot(x - rSpawn.x, z - rSpawn.z) < 12) continue;
      candidates.push({ x, y: standing.y, z });
    }
  }
  let pad = null;
  let silent = 0;
  for (const [index, candidate] of candidates.slice(0, 220).entries()) {
    const verdict = await preview(candidate);
    if (verdict?.ok) {
      pad = verdict.position ?? candidate;
      console.log(`pad approved at ${pad.x},${pad.z} (candidate ${index})`);
      break;
    }
    silent = verdict ? 0 : silent + 1;
    if (silent >= 20) throw new Error('the preview validator stopped answering');
    if (index > 0 && index % 25 === 0) console.log(`  …${index} pads refused (${verdict?.reason ?? 'silent'})`);
  }
  check('a valid nest pad is found', !!pad, pad ? `at ${pad.x},${pad.z}` : 'scan found none');
  if (!pad) throw new Error('no nest pad');

  A.send({ type: 'placeEmplacement', kind: 'mgNest', position: pad, yaw: LANE_YAW, slot: 0 });
  const placed = await A.waitFor((m) => m.type === 'emplacementsUpdated'
    && (m.emplacements ?? []).some((e) => e.kind === 'mgNest'), 3000);
  nest = placed?.emplacements?.find((e) => e.kind === 'mgNest') ?? null;
  check('the nest is placed from the crafted blueprint', !!nest,
    nest ? `at ${nest.position.x},${nest.position.z} ammo=${nest.ammo}` : 'no emplacementsUpdated');
  if (!nest) throw new Error('no nest');
  check('placement charges the stockpile once, at the bench',
    stockNow() === stockBefore - NEST_COST, `${stockBefore} -> ${stockNow()}`);

  // Mounting is reach-checked, so step up to the gun first.
  A.send({
    type: 'playerInput',
    input: {
      moveX: 0, moveZ: 0, jump: false, crouch: false, sprint: false, yaw: 0, pitch: 0,
      position: { x: nest.position.x + 1.5, y: nest.position.y, z: nest.position.z },
      equipment: 'rifle', isAiming: false,
    },
  });
  await sleep(350);
  A.send({ type: 'mountEmplacement', emplacementId: nest.id });
  const mounted = await A.waitFor((m) => m.type === 'emplacementMounted' && m.emplacementId === nest.id, 3000);
  check('the gunner mans the nest over the wire', !!mounted,
    mounted ? '' : A.messages.filter((m) => m.type === 'emplacementMessage').at(-1)?.message ?? 'no emplacementMounted');
  const nestPos = nest.position;
  const facing = nest.baseYaw ?? nest.yaw;

  // ---------- helpers ----------
  const aim = async (yaw, pitch) => {
    A.send({
      type: 'playerInput',
      input: {
        moveX: 0, moveZ: 0, jump: false, crouch: false, sprint: false,
        yaw, pitch, position: { ...nestPos }, equipment: 'rifle', isAiming: false,
      },
    });
    await sleep(260); // the 20Hz loop applies the input, then the nest aims
  };

  /** Fire until `count` rounds are seen on the wire, respecting the cadence. */
  const burst = async (count, timeoutMs = 12_000) => {
    const mark = A.mark();
    const deadline = Date.now() + timeoutMs;
    let shots = [];
    while (shots.length < count && Date.now() < deadline) {
      A.send({ type: 'fireEmplacement' });
      await sleep(100);
      shots = A.since(mark, (m) => m.type === 'playerShot' && m.weapon === 'mgNest');
    }
    return { mark, shots };
  };

  const hitsSince = (mark) => A.since(mark, (m) => m.type === 'hitConfirmed');
  const diedSince = (mark) => A.since(mark, (m) => m.type === 'playerDied' && m.playerId === R.playerId);
  /** The rounds fired while the target was still standing. A round fired after
   *  the kill no longer has a body on its aim line, so it probes the backstop
   *  and would contaminate a cone measurement of the target's own range. */
  const shotsWhileAlive = (mark) => {
    const frames = A.messages.slice(mark);
    const death = frames.findIndex((m) => m.type === 'playerDied' && m.playerId === R.playerId);
    return frames.slice(0, death < 0 ? frames.length : death)
      .filter((m) => m.type === 'playerShot' && m.weapon === 'mgNest');
  };

  /** Wait out spawn protection after a join or respawn. */
  const clearProtection = async () => { await sleep(3200); };

  /** Put the target on the ground at (x,z): drop them in a little high and let
   *  the server's own physics settle them, then read the settled position back
   *  from the roster updates. A blind teleport can leave the body inside a rise
   *  (rounds hit the hill) or above a dip (rounds fly over it). */
  const dropTo = async (x, z) => {
    const mark = A.mark();
    R.send({
      type: 'playerInput',
      input: {
        moveX: 0, moveZ: 0, jump: false, crouch: false, sprint: false, yaw: 0, pitch: 0,
        position: { x, y: nestPos.y + 3, z }, equipment: 'rifle', isAiming: false,
      },
    });
    await sleep(1400);
    return A.since(mark, (m) => m.type === 'playerUpdated' && m.playerId === R.playerId).at(-1)?.state?.position ?? null;
  };

  const bearingTo = (point) => Math.atan2(-(point.x - nestPos.x), -(point.z - nestPos.z));
  const pitchTo = (point) => Math.atan2(
    point.y + 1.0 - (nestPos.y + 1.15),
    Math.hypot(point.x - nestPos.x, point.z - nestPos.z),
  );

  /** Find a bearing where a burst reaches a body `range` metres out, without
   *  burning the target down: one round per bearing close in, two far out. */
  const findLane = async (range, roundsPerBearing) => {
    for (const offset of [0, 0.12, -0.12, 0.24, -0.24, 0.36, -0.36, 0.5, -0.5, 0.65, -0.65, 0.8, -0.8, 0.95, -0.95, 1.1, -1.1]) {
      const bearing = facing + offset;
      const dir = { x: -Math.sin(bearing), z: -Math.cos(bearing) };
      const tx = nestPos.x + dir.x * range;
      const tz = nestPos.z + dir.z * range;
      if (Math.abs(tx) > 150 || Math.abs(tz) > 150) continue;
      const target = await dropTo(tx, tz);
      const live = A.messages.filter((m) => m.type === 'playerUpdated' && m.playerId === R.playerId).at(-1)?.state;
      const miss = target ? Math.hypot(target.x - tx, target.z - tz).toFixed(2) : 'none';
      if (!target || Math.hypot(target.x - tx, target.z - tz) > 4) {
        console.log(`  bearing ${bearing.toFixed(2)}: target ${miss}m off spot (${live?.hp ?? '?'}hp, dead=${live?.isDead ?? '?'})`);
        continue;
      }
      await aim(bearingTo(target), pitchTo(target));
      const { mark } = await burst(roundsPerBearing, 4000);
      await sleep(120);
      const hits = hitsSince(mark).length;
      console.log(`  bearing ${bearing.toFixed(2)}: target ${miss}m off spot (${live?.hp ?? '?'}hp), ${hits} hit(s)`);
      if (hits > 0) {
        console.log(`lane at ${range}m found on bearing ${bearing.toFixed(2)}`);
        return { bearing: bearingTo(target), target };
      }
    }
    return null;
  };

  // ---------- close burst: tight cone, and a hit is worth full damage ----------
  await clearProtection();
  console.log('probing the close lane…');
  const nearLane = await findLane(6, 1);
  check('a close lane reaches the target', !!nearLane, nearLane ? `bearing ${nearLane.bearing.toFixed(2)}` : 'no bearing landed a round');
  if (!nearLane) throw new Error('no close lane');

  // Settle the target once more, then aim at where it actually stands.
  const nearTarget = await dropTo(nearLane.target.x, nearLane.target.z) ?? nearLane.target;
  const nearAim = { bearing: bearingTo(nearTarget), pitch: pitchTo(nearTarget) };
  await aim(nearAim.bearing, nearAim.pitch);
  const near = await burst(4);
  const nearAngles = shotsWhileAlive(near.mark)
    .map((shot) => angleFromAim(shot, aimDirection(nearAim.bearing, nearAim.pitch)));
  const nearHits = hitsSince(near.mark);
  const nearDied = diedSince(near.mark).length > 0;
  check('a 6m burst puts every round in the tight cone',
    nearAngles.length >= 3 && nearAngles.every((angle) => angle < 0.020),
    `max ${Math.max(...nearAngles).toFixed(4)} rad over ${nearAngles.length} rounds`);
  check('rounds that land deal full damage up close',
    nearHits.length >= 3 && nearHits.every((hit) => hit.damage === 30 || (hit.isHeadshot && hit.damage === 45)),
    nearHits.map((hit) => hit.damage).join(','));
  check('four rounds kill a 100 HP player', nearDied, nearDied ? '' : `${nearHits.length} hits`);

  // ---------- far burst: wait for the respawn, then find an 88m lane ----------
  const respawned = await R.waitFor((m) => m.type === 'playerRespawned' && m.playerId === R.playerId, 8000);
  check('the target respawns for the long-range check', !!respawned, respawned ? '' : 'no playerRespawned');
  await clearProtection();
  console.log('probing the 88m lane…');
  const farLane = await findLane(88, 2);
  check('an 88m lane reaches the target', !!farLane, farLane ? `bearing ${farLane.bearing.toFixed(2)}` : 'no bearing landed a round');

  let farAngles = [];
  let farHits = [];
  let farDied = false;
  if (farLane) {
    const farTarget = await dropTo(farLane.target.x, farLane.target.z) ?? farLane.target;
    const farPitch = pitchTo(farTarget);
    await aim(bearingTo(farTarget), farPitch);
    const far = await burst(40);
    farAngles = shotsWhileAlive(far.mark)
      .map((shot) => angleFromAim(shot, aimDirection(bearingTo(farTarget), farPitch)));
    farHits = hitsSince(far.mark);
    farDied = diedSince(far.mark).length > 0;
    check('rounds that land deal full damage at 88m',
      farHits.length > 0 && farHits.every((hit) => hit.damage === 30 || (hit.isHeadshot && hit.damage === 45)),
      farHits.map((hit) => hit.damage).join(','));
    check('the long burst kills the target', farDied || farHits.length * 30 >= 100,
      farDied ? `${farHits.length} hits` : `hp left after ${farHits.length} hits`);
  }

  // ---------- the same gun aimed down the full band sprays much wider ----------
  await aim(facing, 0.5);
  const sky = await burst(40);
  const skyAngles = sky.shots.map((shot) => angleFromAim(shot, aimDirection(facing, 0.5)));
  const nearMax = nearAngles.length ? Math.max(...nearAngles) : 0;
  const skyMax = skyAngles.length ? Math.max(...skyAngles) : 0;
  check('the live cone opens with the distance the burst has to cover',
    skyMax > 0.020 && skyMax > nearMax * 1.4,
    `6m max ${nearMax.toFixed(4)} rad, band max ${skyMax.toFixed(4)} rad`);
  if (farAngles.length) {
    const farMax = Math.max(...farAngles);
    console.log(`  88m lane: ${farAngles.length} rounds aimed at the target, max ${farMax.toFixed(4)} rad`);
  }
} catch (error) {
  check('the live probe crashed', false, error?.message ?? String(error));
} finally {
  A.close();
  R.close();
  server.child.kill('SIGTERM');
  await once(server.child, 'exit').catch(() => null);
}

const failed = results.filter((result) => !result.ok).length;
const pad = Math.max(...results.map((result) => result.name.length));
console.log(`\n${results.length - failed}/${results.length} live checks passed`);
for (const result of results.filter((entry) => !entry.ok)) {
  console.log(`  FAILED: ${result.name.padEnd(pad)} ${result.detail}`);
}
process.exitCode = failed ? 1 : 0;

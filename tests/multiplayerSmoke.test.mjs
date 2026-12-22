// Headless multiplayer smoke test over the real WebSocket transport.
//
// Starts the actual server bundle (HTTP + WS + 20 Hz game loop) on a loopback
// port with no bots and drives two players on blue through the bench economy.
// Every step is asserted on a frame the server sends and every wait is on a
// frame rather than a sleep, so a pass means the rules held:
//
//   * join: distinct ids, one team workshop, opening stock
//   * reach: a craft from spawn is refused ("Stand at your blueprint bench"),
//     the same craft at the bench is accepted — that pair proves the walk moved
//     the server-side player, with no settle timer
//   * team limit: A's post blocks B ("A teammate is holding 1 …"), A's own
//     spare blocks A ("already in slot 5"), and neither refusal changes a frame
//   * return: the post's cost comes back to the team stock
//   * team tally: B's craft is counted in the frame A receives
//   * placement: a mid-air spot is refused, the ghost reports the server's
//     ground, the build takes that ground even when the client sends its own y,
//     the slot is spent and the stock is re-broadcast unchanged
//   * builds limit: a fourth crate is refused at the bench ("Team already has
//     3/3 …") and the refusal spends nothing
//   * dismantle: refused out of reach, a single frame does nothing (the hold
//     lapses), a held five seconds pays the crate's cost back into the stock and
//     frees the team slot for another craft
//
// Movement uses `playerInput` frames with MOVE_VALIDATION=off, as the other
// headless harnesses do. Everything else — costs, limits, reach, ghost snapping,
// the dismantle timer — is the server's own code path, which is the point of a
// transport-level test.
//
// `npm run pretest` bundles dist/tests/server.cjs for this file; the suite runs
// `pretest` before `node --test tests/*.test.mjs`.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const {
  EMPLACEMENTS, EMPLACEMENT_DISMANTLE_SECONDS, EMPLACEMENT_DISMANTLE_HOLD_GRACE,
  EMPLACEMENT_USE_REACH, BENCH_REACH, WORKSHOP_START_STOCK, benchPosition,
} = require('../dist/tests/sharedTypes.cjs');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const distanceXZ = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);

/** A port nobody is listening on, reserved by binding and releasing it. */
const freePort = () => new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

/** The real server, botless, on loopback. Output is kept for failure messages. */
async function startServer() {
  const port = await freePort();
  let output = '';
  const child = spawn(process.execPath, [path.join(root, 'dist/tests/server.cjs')], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      NODE_ENV: 'production',           // skip the Vite dev middleware
      SERVER_BOT_COUNT: '0',            // deterministic rosters
      MOVE_VALIDATION: 'off',           // the harness scripts positions
      WORKSHOP_INCOME_PER_SECOND: '0',  // exact stock arithmetic
      OPEN_BROWSER: '0',                // never launch a browser from a test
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

/** One WebSocket client that records every frame the server sends it. */
class Client {
  constructor(url, label) {
    this.url = url;
    this.label = label;
    this.messages = [];
    /** Pending waitFor calls, settled by the frame that matches them. */
    this.waiters = new Set();
  }

  async open() {
    this.ws = new WebSocket(this.url);
    this.ws.on('message', (data) => {
      let message;
      try { message = JSON.parse(String(data)); } catch { return; }
      this.messages.push(message);
      for (const waiter of [...this.waiters]) {
        const hit = this.messages.slice(waiter.from).find(waiter.pred);
        if (!hit) continue;
        this.waiters.delete(waiter);
        waiter.settle(hit);
      }
    });
    await once(this.ws, 'open');
    const init = await this.waitFor((m) => m.type === 'init', 10_000);
    assert.ok(init, `${this.label} received init`);
    this.at = { ...init.state.position };
    return init;
  }

  send(message) { this.ws.send(JSON.stringify(message)); }
  mark() { return this.messages.length; }
  since(mark) { return this.messages.slice(mark); }

  /** The first frame at or after `from` that matches, or null on timeout. The
   *  promise settles on the next matching frame, so a wait adds no latency and
   *  no polling interval to tune. */
  waitFor(pred, ms = 4000, from = 0) {
    const hit = this.messages.slice(from).find(pred);
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve) => {
      const waiter = { pred, from, settle: resolve };
      this.waiters.add(waiter);
      setTimeout(() => {
        if (this.waiters.delete(waiter)) resolve(null);
      }, ms).unref?.();
    });
  }

  /** Round-trip barrier: the pong proves every frame the server sent this client
   *  before now is already queued before it, so a mark taken after the barrier
   *  cannot pick up a teammate's frame from an earlier request. */
  async barrier(ms = 2000) {
    const mark = this.mark();
    this.send({ type: 'ping', t: Date.now() });
    assert.ok(await this.waitFor((m) => m.type === 'pong', ms, mark), `${this.label}: no pong`);
  }

  close() { try { this.ws.close(); } catch { /* already gone */ } }
}

// ---------- frame helpers ----------

const framesOf = (frames, type) => frames.filter((m) => m.type === type);
const lastFrame = (frames, type) => framesOf(frames, type).at(-1);
const said = (frames) => framesOf(frames, 'emplacementMessage').map((m) => m.message);
const matches = (frames, pattern) => said(frames).find((m) => pattern.test(m));

const isCraftReply = (m) => m.type === 'blueprintsUpdated' || m.type === 'emplacementMessage';
const isPlaceReply = (m) => m.type === 'workshopsUpdated' || m.type === 'emplacementMessage';
const isToast = (m) => m.type === 'emplacementMessage';

/** Send one message and wait for the frame that answers it. */
async function request(client, message, answers, ms = 4000) {
  await client.barrier();
  const mark = client.mark();
  client.send(message);
  const hit = await client.waitFor(answers, ms, mark);
  const frames = client.since(mark);
  assert.ok(hit, `${client.label}: no reply to ${message.type} — got ${said(frames).join(' | ') || 'nothing'}`);
  return { frames, hit };
}

/** A refusal must say why and must not have changed stock, slots or builds.
 *  Only state frames that actually arrived are checked, and each is compared
 *  with the state the request found: a teammate's frame can land in the same
 *  window under load, and that is not the refusal's doing. */
function expectRefusal(frames, pattern, label, before) {
  const message = matches(frames, pattern);
  assert.ok(message, `${label}: expected ${pattern}, got ${said(frames).join(' | ') || 'no message'}`);
  for (const frame of framesOf(frames, 'workshopsUpdated')) {
    assert.equal(frame.workshops.blue.stock, before.stock, `${label}: the refusal changed the stock`);
  }
  for (const frame of framesOf(frames, 'blueprintsUpdated')) {
    assert.deepEqual(frame.blueprints, before.slots, `${label}: the refusal changed the slots`);
  }
  for (const frame of framesOf(frames, 'emplacementsUpdated')) {
    const crates = frame.emplacements.filter((e) => e.kind === 'supplyCrate').length;
    assert.equal(crates, before.crates, `${label}: the refusal changed the builds`);
  }
  return message;
}

function expectMessage(frames, pattern, label) {
  const message = matches(frames, pattern);
  assert.ok(message, `${label}: expected ${pattern}, got ${said(frames).join(' | ') || 'no message'}`);
  return message;
}

const stockOf = (frames) => lastFrame(frames, 'workshopsUpdated')?.workshops.blue.stock;
const slotsOf = (frames) => lastFrame(frames, 'blueprintsUpdated')?.blueprints;

/** Step a client to a spot in input frames. With MOVE_VALIDATION=off the server
 *  takes the position as given; the reach check of the next request is what
 *  proves the move landed, so no settle sleep is needed. */
function walk(client, to, steps = 16) {
  const from = client.at;
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    client.send({
      type: 'playerInput',
      input: {
        moveX: 0, moveZ: 0, jump: false, crouch: false, sprint: true,
        yaw: 0, pitch: 0, equipment: 'pickaxe', isAiming: false,
        position: {
          x: from.x + (to.x - from.x) * t,
          y: from.y + (to.y - from.y) * t,
          z: from.z + (to.z - from.z) * t,
        },
      },
    });
  }
  client.at = { x: to.x, y: to.y, z: to.z };
}

/** Craft one blueprint and return the frames the server answered it with. */
async function craft(client, kind, slot) {
  const { frames } = await request(client, { type: 'craftBlueprint', kind, slot }, isCraftReply);
  return { frames, slots: slotsOf(frames), stock: stockOf(frames) };
}

test('two players drive the bench, every limit refusal, placement and dismantle over WS', { timeout: 120_000 }, async (t) => {
  const server = await startServer();
  t.after(() => {
    server.child.kill('SIGTERM');
    setTimeout(() => { if (server.child.exitCode === null) server.child.kill('SIGKILL'); }, 2000).unref();
  });

  const url = `ws://127.0.0.1:${server.port}/ws`;
  const clientA = new Client(url, 'A');
  const clientB = new Client(url, 'B');
  t.after(() => { clientA.close(); clientB.close(); });

  try {
    // ---------- join ----------
    const initA = await clientA.open();
    const initB = await clientB.open();
    assert.notEqual(initA.playerId, initB.playerId, 'two distinct players');
    assert.ok(distanceXZ(initA.workshops.blue.position, initB.workshops.blue.position) < 0.01,
      'both see the same blue workshop');
    assert.equal(initA.workshops.blue.stock, WORKSHOP_START_STOCK, 'a round opens on the start stock');

    clientA.send({ type: 'join', team: 'blue', name: 'Smoke A' });
    clientB.send({ type: 'join', team: 'blue', name: 'Smoke B' });
    const joinA = await clientA.waitFor((m) => m.type === 'joined', 4000);
    const joinB = await clientB.waitFor((m) => m.type === 'joined', 4000);
    assert.ok(joinA && joinB, 'the server acknowledged both joins');

    const workshop = initA.workshops.blue.position;
    const bench = benchPosition(workshop);
    const crate = EMPLACEMENTS.supplyCrate;      // 20 blocks, 3 per team
    const post = EMPLACEMENTS.spottingPost;      // 40 blocks, 1 per team

    // ---------- reach: the bench refuses a craft from spawn ----------
    clientA.at = { ...joinA.state.position };
    assert.ok(distance(clientA.at, bench) > BENCH_REACH, 'spawn is out of bench reach');
    const fromSpawn = await request(clientA, { type: 'craftBlueprint', kind: 'spottingPost', slot: 0 }, isCraftReply);
    expectRefusal(fromSpawn.frames, /Stand at your blueprint bench to craft/, 'craft from spawn',
      { stock: WORKSHOP_START_STOCK, slots: [null, null, null], crates: 0 });

    // The same craft from the bench is accepted: the server's player moved.
    walk(clientA, bench);
    walk(clientB, bench);
    const postCraft = await craft(clientA, 'spottingPost', 0);
    assert.deepEqual(postCraft.slots, ['spottingPost', null, null], 'the bench sells the post at reach');
    assert.equal(postCraft.stock, WORKSHOP_START_STOCK - post.cost, 'the bench charged the post');

    // ---------- team limit: the teammate and the own spare are both refused ----------
    const mateRefusal = await craft(clientB, 'spottingPost', 0);
    expectRefusal(mateRefusal.frames, /A teammate is holding 1 Spotting post blueprint/, 'teammate holds the team limit',
      { stock: WORKSHOP_START_STOCK - post.cost, slots: [null, null, null], crates: 0 });

    const ownRefusal = await craft(clientA, 'spottingPost', 1);
    expectRefusal(ownRefusal.frames, /already in slot 5/, 'A holds its own spare',
      { stock: WORKSHOP_START_STOCK - post.cost, slots: ['spottingPost', null, null], crates: 0 });

    // ---------- return: the cost goes back to the team stock ----------
    const backMark = clientA.mark();
    clientA.send({ type: 'returnBlueprint', slot: 0 });
    assert.ok(await clientA.waitFor(isToast, 4000, backMark), 'the return is answered');
    const returned = clientA.since(backMark);
    expectMessage(returned, /Returned Spotting post to team stock \(\+40 blocks\)/, 'return refund');
    assert.deepEqual(slotsOf(returned), [null, null, null], 'the post leaves its slot');
    assert.equal(stockOf(returned), WORKSHOP_START_STOCK, 'and its cost is back in the stock');

    // ---------- three crate crafts: the team tally reaches the teammate ----------
    const firstCraft = await craft(clientA, 'supplyCrate', 0);
    assert.deepEqual(firstCraft.slots, ['supplyCrate', null, null], 'A holds crate #1');
    assert.equal(firstCraft.stock, WORKSHOP_START_STOCK - crate.cost, 'A paid from the team stock');

    const tallyMark = clientA.mark();
    const secondCraft = await craft(clientB, 'supplyCrate', 0);
    assert.deepEqual(secondCraft.slots, ['supplyCrate', null, null], 'B holds crate #2');
    assert.equal(secondCraft.stock, WORKSHOP_START_STOCK - crate.cost * 2, 'B paid from the team stock');
    const tally = await clientA.waitFor(
      (m) => m.type === 'blueprintsUpdated' && m.teamBlueprints?.supplyCrate === 2, 4000, tallyMark);
    assert.ok(tally, 'the team tally reaches the teammate who did not craft');

    const thirdCraft = await craft(clientA, 'supplyCrate', 1);
    assert.deepEqual(thirdCraft.slots, ['supplyCrate', 'supplyCrate', null], 'A holds crate #3');
    const stockAtLimit = thirdCraft.stock;
    assert.equal(stockAtLimit, WORKSHOP_START_STOCK - crate.cost * 3, 'three crafts paid for');

    // ---------- placement: ground rule, ghost snap, spent slot, free charge ----------
    const candidates = [];
    for (const dx of [12, 18, 24, 30]) {
      for (const dz of [12, 18, 24, 30]) candidates.push({ x: workshop.x + dx, y: workshop.y, z: workshop.z + dz });
    }
    const placed = [];
    const buildIn = (frames, at) => framesOf(frames, 'emplacementsUpdated')
      .flatMap((m) => m.emplacements)
      .find((e) => e.kind === 'supplyCrate' && distanceXZ(e.position, at) < 0.01);

    const place = async (client, slot, label) => {
      const reasons = [];
      for (const candidate of candidates) {
        if (placed.some((p) => distanceXZ(p.position, candidate) < 6)) continue;
        walk(client, { x: candidate.x - 3.5, y: candidate.y, z: candidate.z });
        const { frames, hit } = await request(client,
          { type: 'placeEmplacement', kind: 'supplyCrate', position: candidate, yaw: 0, slot }, isPlaceReply);
        if (hit.type === 'emplacementMessage') {
          reasons.push(`${candidate.x},${candidate.z}: ${hit.message}`);
          for (const frame of framesOf(frames, 'emplacementsUpdated')) {
            assert.equal(frame.emplacements.length, placed.length, `${label}: a refused spot built something`);
          }
          continue;
        }

        const build = buildIn(frames, candidate);
        assert.ok(build, `${label}: the crate is in the broadcast`);
        assert.deepEqual([build.position.x, build.position.z], [candidate.x, candidate.z],
          `${label}: the build keeps the requested spot`);
        assert.equal(slotsOf(frames)?.[slot], null, `${label}: the slot is spent`);
        assert.equal(stockOf(frames), stockAtLimit, `${label}: placement is free, the bench already charged`);
        placed.push(build);
        return build;
      }
      assert.fail(`${label}: the server refused every spot (${reasons.join('; ')})`);
    };

    const firstBuild = await place(clientA, 0, 'A crate 1');

    // A crate cannot hang in the air: the server wants the ground it sees.
    const airborne = candidates.find((c) => placed.every((p) => distanceXZ(p.position, c) > 8));
    assert.ok(airborne, 'a free spot for the mid-air refusal');
    const airRefusal = await request(clientA, {
      type: 'placeEmplacement', kind: 'supplyCrate', slot: 1,
      position: { ...airborne, y: airborne.y + 3 }, yaw: 0,
    }, isPlaceReply);
    expectRefusal(airRefusal.frames, /Needs flat, solid ground/, 'a crate in mid-air',
      { stock: stockAtLimit, slots: [null, 'supplyCrate', null], crates: 1 });

    // The ghost reports the server's ground, and placement takes that ground
    // even when the client sends a different y: the height is not the client's.
    const ghostSpot = candidates.find((c) => placed.every((p) => distanceXZ(p.position, c) > 8));
    const ghost = await request(clientB,
      { type: 'previewEmplacement', kind: 'supplyCrate', position: ghostSpot, yaw: 0, slot: 0 },
      (m) => m.type === 'emplacementPreview');
    assert.equal(ghost.hit.ok, true, `the ghost spot is valid (${ghost.hit.reason ?? 'ok'})`);

    const raised = { ...ghost.hit.position, y: ghost.hit.position.y + 0.6 };
    walk(clientB, { x: ghost.hit.position.x - 3.5, y: ghost.hit.position.y, z: ghost.hit.position.z });
    const placedB = await request(clientB,
      { type: 'placeEmplacement', kind: 'supplyCrate', position: raised, yaw: ghost.hit.yaw, slot: 0 }, isPlaceReply);
    assert.equal(placedB.hit.type, 'workshopsUpdated', 'placing at the ghosted spot is accepted');
    const builtB = buildIn(placedB.frames, ghost.hit.position);
    assert.ok(builtB, 'B crate 1: the crate is in the broadcast');
    assert.deepEqual(builtB.position, ghost.hit.position, 'B crate 1: the build sits on the ghosted ground');
    assert.notEqual(builtB.position.y, raised.y, 'B crate 1: the client-supplied y is ignored');
    assert.equal(slotsOf(placedB.frames)?.[0], null, 'B crate 1: the slot is spent');
    assert.equal(stockOf(placedB.frames), stockAtLimit, 'B crate 1: placement is free');
    placed.push(builtB);

    await place(clientA, 1, 'A crate 2');
    assert.equal(placed.length, 3, 'all three crates stand');

    // ---------- builds limit: the placed crates fill the team allowance ----------
    walk(clientA, bench);
    const fullRefusal = await craft(clientA, 'supplyCrate', 0);
    expectRefusal(fullRefusal.frames, /Team already has 3\/3 Supply crate/, 'three builds fill the team limit',
      { stock: stockAtLimit, slots: [null, null, null], crates: 3 });

    // ---------- dismantle: out of reach, a tap, then the five-second hold ----------
    const target = firstBuild;
    assert.ok(distance(bench, target.position) > EMPLACEMENT_USE_REACH, 'the build is out of reach from the bench');
    const farTap = await request(clientA, { type: 'dismantleEmplacement', emplacementId: target.id }, isToast);
    expectRefusal(farTap.frames, /Walk up to the build to dismantle it/, 'dismantle from the bench',
      { stock: stockAtLimit, slots: [null, null, null], crates: 3 });

    const stand = { x: target.position.x + 2, y: target.position.y, z: target.position.z + 2 };
    walk(clientA, stand);

    // One frame is not a hold: the server drops the work after the grace window.
    const tap = await request(clientA, { type: 'dismantleEmplacement', emplacementId: target.id }, isToast);
    expectMessage(tap.frames, /Hold X to keep dismantling/, 'a single dismantle frame does nothing');
    for (const frame of framesOf(tap.frames, 'emplacementsUpdated')) {
      assert.ok(frame.emplacements.some((e) => e.id === target.id), 'the build survives the tap');
    }

    const holdMark = clientA.mark();
    const holdStart = Date.now();
    const cadence = (EMPLACEMENT_DISMANTLE_HOLD_GRACE * 1000) / 3; // well inside the hold grace
    const holdDeadline = holdStart + (EMPLACEMENT_DISMANTLE_SECONDS + 8) * 1000;
    let gone = null;
    while (Date.now() < holdDeadline && !gone) {
      clientA.send({ type: 'dismantleEmplacement', emplacementId: target.id });
      await sleep(cadence);
      gone = framesOf(clientA.since(holdMark), 'emplacementsUpdated')
        .find((m) => !m.emplacements.some((e) => e.id === target.id));
    }
    assert.ok(gone, 'the build comes down while X is held');
    const heldFor = Date.now() - holdStart;
    assert.ok(heldFor >= EMPLACEMENT_DISMANTLE_SECONDS * 1000 - 500,
      `the hold is the server's ${EMPLACEMENT_DISMANTLE_SECONDS}s timer, not a keypress (took ${heldFor} ms)`);

    const dismantleFrames = clientA.since(holdMark);
    const refundMessage = expectMessage(dismantleFrames, /Dismantled supplyCrate \(\+\d+ blocks\)/, 'dismantle refund');
    const refund = Number(/\+(\d+) blocks/.exec(refundMessage)[1]);
    assert.equal(refund, crate.cost, 'a fresh crate refunds what it cost');
    assert.equal(stockOf(dismantleFrames), stockAtLimit + refund, 'the refund lands in the team stock');

    // ---------- the freed team slot sells a blueprint again ----------
    walk(clientA, bench);
    const rebuilt = await craft(clientA, 'supplyCrate', 0);
    assert.deepEqual(rebuilt.slots, ['supplyCrate', null, null],
      'with one build down, the bench sells a crate again');
    assert.equal(rebuilt.stock, stockAtLimit + refund - crate.cost, 'and charges it');
  } catch (error) {
    console.error(server.output());
    throw error;
  }
});

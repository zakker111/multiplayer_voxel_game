// Tick-cost and snapshot-size probe for the server hot path.
//
//   node scripts/measure-tick.mjs            # report
//   node scripts/measure-tick.mjs --check    # exit 1 when a budget is blown
//   node scripts/measure-tick.mjs --json
//   node scripts/measure-tick.mjs --mix      # 100 bots plus 8 human players
//   node scripts/measure-tick.mjs --humans 4 # 100 bots plus 4 human players
//
// Runs the real ServerGame with its bot roster and no sockets, so it measures
// the two things every tick spends time on and a client pays for: the
// simulation step and the JSON serialisation `broadcastState` does. No network,
// no browser, no wall-clock loop: each sample is a fixed count of 20 Hz ticks,
// so a change to bot AI, canBuild or the snapshot shape shows up as a number
// instead of a feeling.
//
// `--check` makes it a regression gate. The snapshot size is deterministic for a
// given code state, so its budget is tight; the tick cost depends on the machine,
// so its budget is generous and overridable:
//
//   TICK_MS_BUDGET       default 15   ms of CPU per tick (30% of a 50 ms tick)
//   SNAPSHOT_KIB_BUDGET  default 320  KiB/s one client receives
//   SNAPSHOT_BYTES_BUDGET default 600 bytes of one playerUpdated message
//
// `--mix` and `--humans N` run the online case: a full 50-bots-per-team field
// plus N real human players. Each player joins through the same `join` path a
// socket uses and retires one bot from its team, as on the live server; the
// bot count is raised by the humans per team, so the default 8 humans end with
// 100 bots and 8 players (108 bodies, 54 per team) unless SERVER_BOT_COUNT is
// set. Fake connections make no network traffic; the bandwidth is still built
// and timed, because that is the cost the server pays per client. The mix
// report also counts the client draw calls for the same roster through the
// client probe.
//
// A reference machine measures ~5 ms/tick and ~250 KiB/s, so the defaults leave
// room for a busier host; on CI, set TICK_MS_BUDGET to about 1.5x that host's
// own floor. The snapshot budget is deterministic and can stay tight.
//
// Run `npm run pretest` first so dist/tests/serverGame.cjs exists.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/** Human players the mix mode adds by default. */
const MIX_HUMANS = 8;
/** Bots per team in the mix: 50 per side is the full 100-bot field. */
const MIX_BOTS_PER_TEAM = 50;
/** Teams a human can join in the mix: one bot retires per human. */
const MIX_TEAMS = 2;

const args = process.argv.slice(2);
const unknown = [];
let HUMAN_COUNT = 0;
let MIX = false;
for (let i = 0; i < args.length; i++) {
  const arg = args[i];
  if (arg === '--check' || arg === '--json') continue;
  if (arg === '--mix') {
    MIX = true;
    continue;
  }
  if (arg === '--humans') {
    const value = Number(args[++i]);
    if (!Number.isInteger(value) || value < 0) {
      console.error('--humans needs a whole number, 0 or more');
      process.exit(2);
    }
    HUMAN_COUNT = value;
    continue;
  }
  unknown.push(arg);
}
if (unknown.length > 0) {
  console.error(`unknown option ${unknown[0]}\nusage: measure-tick.mjs [--check] [--json] [--mix] [--humans N]`);
  process.exit(2);
}
if (MIX && HUMAN_COUNT === 0) HUMAN_COUNT = MIX_HUMANS;
const CHECK = args.includes('--check');
const JSON_OUT = args.includes('--json');

// The logger reads its level when the bundle loads, so set it before require.
if (JSON_OUT || HUMAN_COUNT > 0) process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';

const require = createRequire(import.meta.url);
const bundlePath = path.join(process.cwd(), 'dist', 'tests', 'serverGame.cjs');
if (!existsSync(bundlePath)) {
  console.error('dist/tests/serverGame.cjs is missing — run `npm run pretest` first');
  process.exit(2);
}

// The game logs to stdout (terrain, bot spawns) and would sit in the middle of
// the JSON a caller is parsing, so `--json` keeps stdout for the report alone.
const report = process.stdout.write.bind(process.stdout);
if (JSON_OUT) {
  process.env.LOG_LEVEL = process.env.LOG_LEVEL || 'error';
  process.stdout.write = (chunk, encoding, callback) => process.stderr.write(chunk, encoding, callback);
}

const botsPerTeamEnv = process.env.SERVER_BOT_COUNT;
process.env.SERVER_BOT_COUNT = botsPerTeamEnv || '20';
// A human retires one bot from its team on join. Raise the roster by the
// humans per team so the match still ends with 50 bots per team on the field
// (100 bots + 8 humans by default), unless the caller chose a bot count.
if (HUMAN_COUNT > 0 && botsPerTeamEnv === undefined) {
  process.env.SERVER_BOT_COUNT = String(MIX_BOTS_PER_TEAM + Math.ceil(HUMAN_COUNT / MIX_TEAMS));
}
const { ServerGame } = require(bundlePath);

/** The client probe, for the draw calls the same roster costs one player. */
const clientBundlePath = path.join(process.cwd(), 'dist', 'tests', 'clientPerf.cjs');
let measureClientScene = null;
if (existsSync(clientBundlePath)) measureClientScene = require(clientBundlePath).measureClientScene;

const TICK_RATE = 20;
const STEP = 1 / TICK_RATE;
const WARMUP_TICKS = 100;
const SAMPLES = 5;
const TICKS_PER_SAMPLE = 120;

const budgets = {
  tickMs: Number(process.env.TICK_MS_BUDGET) || 15,
  clientKib: Number(process.env.SNAPSHOT_KIB_BUDGET) || 320,
  messageBytes: Number(process.env.SNAPSHOT_BYTES_BUDGET) || 600,
};

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const mean = (values) => values.reduce((sum, value) => sum + value, 0) / values.length;
const percentile = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
const msSince = (start) => Number(process.hrtime.bigint() - start) / 1e6;

const game = new ServerGame();
// Real joined players through the same addPlayer + join path a socket uses.
// The connection is a stub, so nothing goes over a wire, but the server still
// simulates, streams and times every message it would send them.
const humanIds = [];
const mapSize = Number(process.env.SERVER_MAP_SIZE) || 768;
for (let i = 0; i < HUMAN_COUNT; i++) {
  const id = game.addPlayer({ send: () => {}, isOpen: () => true }, `10.1.0.${i + 1}`);
  game.handleMessage(id, {
    type: 'join',
    team: i % MIX_TEAMS === 0 ? 'blue' : 'red',
    mapSize,
    name: `Perf${i + 1}`,
  });
  humanIds.push(id);
}
const joinedHumans = humanIds.filter((id) => game.joinedPlayers?.has(id)).length;
if (HUMAN_COUNT > 0 && joinedHumans !== HUMAN_COUNT) {
  console.error(`only ${joinedHumans} of ${HUMAN_COUNT} players joined — check SERVER_MAP_SIZE or MAX_PLAYERS`);
  process.exit(2);
}
for (let i = 0; i < WARMUP_TICKS; i++) game.update(STEP);

// One sample = one batch of ticks, timed end to end. The median across samples
// is the number quoted: a single batch catches a JIT tier-up or a GC pause.
const updateSamples = [];
for (let sample = 0; sample < SAMPLES; sample++) {
  const started = process.hrtime.bigint();
  for (let i = 0; i < TICKS_PER_SAMPLE; i++) game.update(STEP);
  updateSamples.push(msSince(started) / TICKS_PER_SAMPLE);
}

const updateMs = median(updateSamples);

// Per-client wire cost, measured from the messages the server actually builds
// for one client: interest filtering, deltas and keyframes all apply, so this is
// what the socket would carry rather than a model of it.
const roster = [...game.players.entries()].filter(([id, player]) => game.isRosterBody(id, player));
if (roster.length === 0) {
  console.error('no roster bodies to measure — SERVER_BOT_COUNT is 0?');
  process.exit(2);
}
const bodies = roster.length;
// Bodies are spread over the map, so one client's cost depends on where it
// stands. Sample five positions across the roster and report the median client,
// which is what a random player on this server gets.
const fromCentre = ([, player]) => Math.hypot(player.position.x, player.position.z);
const byCentre = roster.slice().sort((a, b) => fromCentre(a) - fromCentre(b));
// In a mix run the players are the clients that matter, so the median client is
// a player, not a bot.
const clientPool = humanIds.length > 0
  ? byCentre.filter(([, player]) => humanIds.includes(player.id))
  : byCentre;
if (HUMAN_COUNT > 0 && clientPool.length === 0) {
  console.error('the added players are not in the measured roster');
  process.exit(2);
}
const sampleCount = Math.min(5, clientPool.length);
const recipients = [];
for (let i = 0; i < sampleCount; i++) {
  recipients.push(clientPool[Math.floor(((i + 0.5) * clientPool.length) / sampleCount)][0]);
}
const SIZE_TICKS = 40; // two seconds at 20 Hz
// Serialisation is timed on this same path rather than on `broadcastState`,
// which needs live sockets to do anything: one client's messages, built from the
// state that tick actually produced.
const serializeSamples = [];
const sizes = [];
const perRecipient = [];
for (const recipientId of recipients) {
  const recipientSizes = [];
  for (let i = 0; i < SIZE_TICKS; i++) {
    game.update(STEP);
    // Like broadcastState: one snapshot per body, then this client's messages.
    const states = game.rosterStates();
    const started = process.hrtime.bigint();
    const messages = game.tickMessagesFor(recipientId, false, states);
    serializeSamples.push(msSince(started));
    for (const message of messages) { recipientSizes.push(message.length); sizes.push(message.length); }
  }
  perRecipient.push({ recipientId, sizes: recipientSizes });
}
const broadcastMs = median(serializeSamples);
const sizeSeconds = SIZE_TICKS / TICK_RATE;
const messagesPerSecond = Math.round(sizes.length / sizeSeconds);
// Median client across the sampled positions, not the sum over all of them.
const clientKib = median(perRecipient.map(({ sizes: recipientSizes }) =>
  recipientSizes.reduce((sum, bytes) => sum + bytes, 0) / sizeSeconds / 1024));

// The same client under the old model (every body, full state, every tick), so a
// run always reports both sides of the change it is measuring.
const fullStateSizes = roster
  .filter(([playerId]) => playerId !== recipients[0])
  .map(([playerId, player]) => JSON.stringify({ type: 'playerUpdated', playerId, state: player.getState() }).length)
  .sort((a, b) => a - b);
const unfilteredKib = fullStateSizes.length === 0 ? 0
  : ((bodies - 1) * TICK_RATE * percentile(fullStateSizes, 0.5)) / 1024;
const sampledClients = recipients.length;

sizes.sort((a, b) => a - b);
const messageBytes = sizes.length === 0
  ? { min: 0, median: 0, p95: 0, max: 0, mean: 0 }
  : { min: sizes[0], median: percentile(sizes, 0.5), p95: percentile(sizes, 0.95), max: sizes[sizes.length - 1], mean: Math.round(mean(sizes)) };
const egressMib = Object.fromEntries(
  [1, 6, 13].map((humans) => [humans, (clientKib * humans) / 1024]),
);

// What one player's own client would draw for this roster: the part batches are
// shared, so this is the same scene a full 100-bot match builds.
const client = measureClientScene
  ? measureClientScene({ bots: bodies, props: 6, frames: 60, spread: true })
  : null;

const failures = [];
if (updateMs > budgets.tickMs) failures.push(`simulation ${updateMs.toFixed(2)} ms/tick > ${budgets.tickMs} ms`);
if (clientKib > budgets.clientKib) failures.push(`client ${clientKib.toFixed(0)} KiB/s > ${budgets.clientKib}`);
if (messageBytes.median > budgets.messageBytes) failures.push(`playerUpdated ${messageBytes.median} B > ${budgets.messageBytes} B`);

if (JSON_OUT) {
  report(JSON.stringify({
    bots: bodies - humanIds.length,
    humans: humanIds.length,
    mix: humanIds.length > 0,
    bodies,
    client: client ? {
      drawCalls: client.drawCalls,
      materials: client.materials,
      batchedMeshes: client.batchedMeshes,
      parts: client.parts,
      bakeMsP99: client.bakeMs.p99,
    } : null,
    samples: SAMPLES,
    ticksPerSample: TICKS_PER_SAMPLE,
    tickMs: { simulation: Number(updateMs.toFixed(3)), broadcast: Number(broadcastMs.toFixed(3)) },
    cpuMsPerSecond: { simulation: Math.round(updateMs * TICK_RATE), broadcast: Math.round(broadcastMs * TICK_RATE) },
    playerUpdatedBytes: messageBytes,
    perClient: {
      messagesPerSecond,
      kibPerSecond: Number(clientKib.toFixed(1)),
      unfilteredKibPerSecond: Number(unfilteredKib.toFixed(1)),
    },
    egressMibPerSecond: Object.fromEntries(Object.entries(egressMib).map(([humans, mib]) => [humans, Number(mib.toFixed(2))])),
    budgets: CHECK ? budgets : null,
    passed: failures.length === 0,
    failures,
  }, null, 2) + '\n');
} else {
  const rosterLabel = humanIds.length > 0
    ? `${bodies - humanIds.length} bots + ${humanIds.length} players`
    : `${bodies} bots`;
  console.log(`\n=== server tick cost (${rosterLabel}, no sockets) ===`);
  console.log(`  simulation   ${updateMs.toFixed(2)} ms/tick   ${Math.round(updateMs * TICK_RATE)} ms CPU per second (${(updateMs * TICK_RATE / 10).toFixed(1)}% of one core)`);
  console.log(`  broadcast    ${broadcastMs.toFixed(3)} ms/tick per client   ${Math.round(broadcastMs * TICK_RATE)} ms CPU per second per client`);
  console.log(`  median of ${SAMPLES} x ${TICKS_PER_SAMPLE} ticks, after ${WARMUP_TICKS} warm-up ticks`);

  console.log('\n=== snapshot size ===');
  console.log(`  playerUpdated  ${messageBytes.median} B median (${messageBytes.min} min, ${messageBytes.p95} p95, ${messageBytes.max} max, ${messageBytes.mean} mean)`);
  console.log(`  per client     ${clientKib.toFixed(0)} KiB/s median of ${sampledClients} clients, ${messagesPerSecond} messages/s at ${TICK_RATE} Hz`);
  console.log(`  before         ${unfilteredKib.toFixed(0)} KiB/s for the same client (every body, full state, every tick)`);
  console.log(`  server egress  ${Object.entries(egressMib).map(([humans, mib]) => `${mib.toFixed(2)} MiB/s at ${humans}`).join(', ')}`);
  if (client) {
    console.log("\n=== what one player's client draws (same roster) ===");
    console.log(`  draw calls    ${client.drawCalls}   (${client.batchedMeshes} merged part batches, ${client.parts} parts)`);
    console.log(`  materials     ${client.materials}`);
    console.log(`  part bake     p99 ${client.bakeMs.p99.toFixed(2)} ms per frame`);
  } else {
    console.log('\n  draw calls    not measured: run `npm run pretest` for dist/tests/clientPerf.cjs');
  }
}

if (CHECK) {
  console.log(`\nbudgets: ${budgets.tickMs} ms/tick, ${budgets.clientKib} KiB/s per client, ${budgets.messageBytes} B per message`);
  if (failures.length > 0) {
    for (const failure of failures) console.log(`  OVER BUDGET  ${failure}`);
    console.log('\nPERFORMANCE REGRESSION');
    process.exit(1);
  }
  console.log('  all within budget');
}

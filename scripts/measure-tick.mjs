// Tick-cost and snapshot-size probe for the server hot path.
//
//   node scripts/measure-tick.mjs            # report
//   node scripts/measure-tick.mjs --check    # exit 1 when a budget is blown
//   node scripts/measure-tick.mjs --json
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
// A reference machine measures ~5 ms/tick and ~250 KiB/s, so the defaults leave
// room for a busier host; on CI, set TICK_MS_BUDGET to about 1.5x that host's
// own floor. The snapshot budget is deterministic and can stay tight.
//
// Run `npm run pretest` first so dist/tests/serverGame.cjs exists.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const args = process.argv.slice(2);
const unknown = args.filter((arg) => arg !== '--check' && arg !== '--json');
if (unknown.length > 0) {
  console.error(`unknown option ${unknown[0]}\nusage: measure-tick.mjs [--check] [--json]`);
  process.exit(2);
}
const CHECK = args.includes('--check');
const JSON_OUT = args.includes('--json');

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

process.env.SERVER_BOT_COUNT = process.env.SERVER_BOT_COUNT || '12';
const { ServerGame } = require(bundlePath);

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
const roster = [...game.players.entries()].filter(([, player]) => typeof player.getState === 'function');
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
const sampleCount = Math.min(5, roster.length);
const recipients = [];
for (let i = 0; i < sampleCount; i++) {
  recipients.push(byCentre[Math.floor(((i + 0.5) * byCentre.length) / sampleCount)][0]);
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

const failures = [];
if (updateMs > budgets.tickMs) failures.push(`simulation ${updateMs.toFixed(2)} ms/tick > ${budgets.tickMs} ms`);
if (clientKib > budgets.clientKib) failures.push(`client ${clientKib.toFixed(0)} KiB/s > ${budgets.clientKib}`);
if (messageBytes.median > budgets.messageBytes) failures.push(`playerUpdated ${messageBytes.median} B > ${budgets.messageBytes} B`);

if (JSON_OUT) {
  report(JSON.stringify({
    bots: bodies,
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
  console.log(`\n=== server tick cost (${bodies} bots, no sockets) ===`);
  console.log(`  simulation   ${updateMs.toFixed(2)} ms/tick   ${Math.round(updateMs * TICK_RATE)} ms CPU per second (${(updateMs * TICK_RATE / 10).toFixed(1)}% of one core)`);
  console.log(`  broadcast    ${broadcastMs.toFixed(3)} ms/tick per client   ${Math.round(broadcastMs * TICK_RATE)} ms CPU per second per client`);
  console.log(`  median of ${SAMPLES} x ${TICKS_PER_SAMPLE} ticks, after ${WARMUP_TICKS} warm-up ticks`);

  console.log('\n=== snapshot size ===');
  console.log(`  playerUpdated  ${messageBytes.median} B median (${messageBytes.min} min, ${messageBytes.p95} p95, ${messageBytes.max} max, ${messageBytes.mean} mean)`);
  console.log(`  per client     ${clientKib.toFixed(0)} KiB/s median of ${sampledClients} clients, ${messagesPerSecond} messages/s at ${TICK_RATE} Hz`);
  console.log(`  before         ${unfilteredKib.toFixed(0)} KiB/s for the same client (every body, full state, every tick)`);
  console.log(`  server egress  ${Object.entries(egressMib).map(([humans, mib]) => `${mib.toFixed(2)} MiB/s at ${humans}`).join(', ')}`);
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

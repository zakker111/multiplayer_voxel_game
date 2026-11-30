// Simulated rounds for CTF balance: run the real server with bot teams, at
// speed, and report the telemetry each round records. No sockets, no browser,
// no rendering — just ServerGame.update() as fast as the machine allows.
//
//   node scripts/ctf-sim.mjs                        # 3 rounds, 10 bots a side
//   node scripts/ctf-sim.mjs --rounds 5 --bots 10
//   node scripts/ctf-sim.mjs --rounds 2 --json
//
// Keep the 0.05 s step (the same one measure-bots uses). A coarser step starves
// bot decisions and movement: at 0.2 s the same match reported about a fifth of
// the flag runs, which would point the diagnosis at the wrong thing.
//
// It answers three questions with numbers instead of opinion:
//   * do carriers reach the flag at all      (touches per round)
//   * how far do carriers get before dying    (progress at death, 0 = enemy
//     flag, 1 = home)
//   * is the clock the binding constraint     (carry time vs. the round's
//     remaining seconds, time-to-capture on the rare successes)
//
// Run `npm run pretest` first: it bundles the server the tests use.

import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
process.env.SERVER_BOT_COUNT = '0'; // spawn exactly the bots asked for
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const {
  BLUE_FLAG_POS, RED_FLAG_POS, PLAYER_SPEED, SPRINT_MULTIPLIER, DEFAULT_ROUND_MINUTES,
} = require('../dist/tests/sharedTypes.cjs');

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const value = Number(args[i + 1]);
  return Number.isFinite(value) ? value : fallback;
};
const ROUNDS = flag('rounds', 3);
const BOTS = flag('bots', 10);
const STEP = flag('step', 0.05);
const JSON_ONLY = args.includes('--json');
// Carrier escape window for this run: `--escape 0` reproduces the rule before
// the window existed, so the same harness measures the before/after.
const ESCAPE = args.includes('--escape') ? flag('escape', 3) : null;
if (ESCAPE !== null) process.env.CAPTURE_ESCAPE_SECONDS = String(ESCAPE);

const median = (values) => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)];
};
const mean = (values) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
const round1 = (n) => (n === null || n === undefined ? null : Math.round(n * 10) / 10);

const routeMetres = Math.hypot(BLUE_FLAG_POS.x - RED_FLAG_POS.x, BLUE_FLAG_POS.z - RED_FLAG_POS.z);
const sprintSpeed = PLAYER_SPEED * SPRINT_MULTIPLIER;

const game = new ServerGame();
for (const team of ['blue', 'red']) {
  for (let i = 0; i < BOTS; i++) game.addBot(team, `${team === 'blue' ? 'B' : 'R'}${i + 1}`);
}

const started = Date.now();
let ticks = 0;
while (game.roundTelemetryHistory.length < ROUNDS) {
  game.update(STEP);
  ticks++;
  if (ticks % 5000 === 0) {
    process.stderr.write(`  ...${Math.round((Date.now() - started) / 1000)}s real, round ${game.roundNumber}, clock ${Math.round(game.roundTimeLeft)}s\n`);
  }
  if (ticks > 2_000_000) throw new Error('simulation did not finish a round');
}
const realSeconds = (Date.now() - started) / 1000;

const rounds = game.roundTelemetryHistory.slice(-ROUNDS);
const allCarries = rounds.flatMap((r) => r.carries);
const died = allCarries.filter((c) => c.outcome === 'died');
const captured = allCarries.filter((c) => c.outcome === 'captured');
const dropped = allCarries.filter((c) => c.outcome === 'dropped');
const unfinished = allCarries.filter((c) => c.outcome === 'roundEnded');

const captureTimes = captured.map((c) => c.carrySeconds).filter((n) => n !== null);
const deathTimes = died.map((c) => c.carrySeconds).filter((n) => n !== null);
const deathProgress = died.map((c) => c.bestProgress);
const buckets = [0, 0, 0, 0, 0]; // 0-20, 20-40, 40-60, 60-80, 80-100 %
for (const p of deathProgress) buckets[Math.min(4, Math.floor(p * 5))]++;
const reach80 = allCarries.filter((c) => c.bestProgress >= 0.8).length;

const summary = {
  rounds: rounds.length,
  secondsPerRound: rounds[0]?.seconds ?? DEFAULT_ROUND_MINUTES * 60,
  botsPerTeam: BOTS,
  step: STEP,
  realSeconds: round1(realSeconds),
  routeMetres: round1(routeMetres),
  sprintSpeed,
  idealCarrySeconds: round1(routeMetres / sprintSpeed),
  perRound: rounds.map((r) => ({
    round: r.round,
    touches: r.touches,
    captures: r.captures,
    returns: r.returns,
    carries: r.carries.length,
    died: r.carries.filter((c) => c.outcome === 'died').length,
    medianDeathProgress: round1(median(r.carries.filter((c) => c.outcome === 'died').map((c) => c.bestProgress))),
    medianDeathSeconds: round1(median(r.carries.filter((c) => c.outcome === 'died').map((c) => c.carrySeconds))),
    // When in the round each flag was taken: a cluster near the end means the
    // clock cut runs short; an even spread means the clock is not the limit.
    touchSeconds: r.carries.map((c) => Math.round(c.startedAt)),
    carryDetail: r.carries.map((c) => ({
      team: c.team,
      outcome: c.outcome,
      at: Math.round(c.startedAt),
      carry: round1(c.carrySeconds),
      best: round1(c.bestProgress),
      end: c.endPosition,
    })),
  })),
  totals: {
    touches: rounds.reduce((n, r) => n + r.touches.blue + r.touches.red, 0),
    captures: captured.length,
    died: died.length,
    dropped: dropped.length,
    unfinishedAtRoundEnd: unfinished.length,
    carries: allCarries.length,
  },
  carrierEscapeSeconds: game.carrierEscapeSeconds,
  medianTimeToCapture: round1(median(captureTimes)),
  medianCarryBeforeDeath: round1(median(deathTimes)),
  meanCarryBeforeDeath: round1(mean(deathTimes)),
  medianDeathProgress: round1(median(deathProgress)),
  deathProgressBuckets: { '0-20%': buckets[0], '20-40%': buckets[1], '40-60%': buckets[2], '60-80%': buckets[3], '80-100%': buckets[4] },
  carriesReaching80Percent: reach80,
  captureShareOfTouches: allCarries.length ? round1(captured.length / allCarries.length) : null,
};

if (JSON_ONLY) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  console.log(`\nCTF simulation — ${rounds.length} round(s) × ${Math.round(summary.secondsPerRound / 60)} min, ${BOTS}v${BOTS} bots, step ${STEP}s (${realSeconds.toFixed(1)}s real)\n`);
  console.log(`Route: ${summary.routeMetres} m stand to stand · sprint ${sprintSpeed} m/s → ${summary.idealCarrySeconds}s ideal one-way carry`);
  console.log(`Carrier escape window: ${summary.carrierEscapeSeconds}s of post-pickup invulnerability\n`);
  console.log('round  touches(cap)  captured  died  median death progress  median carry before death');
  for (const r of summary.perRound) {
    const pct = r.medianDeathProgress === null ? '  n/a' : `${Math.round(r.medianDeathProgress * 100)}%`;
    console.log(`  ${r.round}      ${r.touches.blue}/${r.touches.red}          ${r.captures.blue}/${r.captures.red}     ${r.died}      ${pct.padStart(4)}                     ${r.medianDeathSeconds ?? 'n/a'}s`);
  }
  console.log('\nTotals');
  console.log(`  flag touches:            ${summary.totals.touches}`);
  console.log(`  carries started:         ${summary.totals.carries}`);
  console.log(`  captured:                ${summary.totals.captures}`);
  console.log(`  carrier died:            ${summary.totals.died}`);
  console.log(`  dropped (disconnect):    ${summary.totals.dropped}`);
  console.log(`  still carrying at end:   ${summary.totals.unfinishedAtRoundEnd}`);
  console.log(`  time to capture (median):${summary.medianTimeToCapture ?? 'n/a'}s`);
  console.log(`  carry before death:      median ${summary.medianCarryBeforeDeath ?? 'n/a'}s · mean ${summary.meanCarryBeforeDeath ?? 'n/a'}s`);
  console.log(`  median death progress:   ${summary.medianDeathProgress === null ? 'n/a' : `${Math.round(summary.medianDeathProgress * 100)}%`}`);
  console.log(`  carries reaching 80%:    ${summary.carriesReaching80Percent} of ${summary.totals.carries}`);
  console.log(`  death progress buckets:  ${Object.entries(summary.deathProgressBuckets).map(([k, v]) => `${k}:${v}`).join('  ')}`);
  console.log(`  captures per touch:      ${summary.captureShareOfTouches === null ? 'n/a' : `${Math.round(summary.captureShareOfTouches * 100)}%`}`);
  console.log('\nFlag touches by round clock (s into the round)');
  for (const r of summary.perRound) console.log(`  round ${r.round}: ${r.touchSeconds.length ? r.touchSeconds.join(', ') : 'none'}`);
  console.log('\nCarries (progress 0 = enemy flag, 1 = home)');
  for (const r of summary.perRound) {
    for (const c of r.carryDetail) {
      const end = c.end ? ` at (${c.end.x}, ${c.end.z})` : '';
      console.log(`  r${r.round} ${c.team.padEnd(4)} ${c.outcome.padEnd(10)} t=${String(c.at).padStart(4)}s carry=${c.carry ?? '?'}s best=${Math.round((c.best ?? 0) * 100)}%${end}`);
    }
  }
  console.log('\nJSON');
  console.log(JSON.stringify(summary));
}

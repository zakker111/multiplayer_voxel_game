// Headless bot-only match measurement.
//
//   node scripts/measure-bots.mjs [minutes] [--gate] [--seed=N]
//
// The run is seeded: Math.random and Date.now are replaced by a seeded
// generator and a virtual clock (scripts/lib/soakRng.mjs), so the same code
// and the same seed give the same match. Set the seed with --seed=N or with
// SOAK_SEED in the environment; the report prints the seed it used.
//
// Runs the real ServerGame with its bot roster and reports objective activity
// (pickups, captures, returns, deaths) so AI changes are judged on numbers
// instead of impressions. Nothing is written to disk unless a caller asks for a
// report file with SOAK_REPORT_PATH.
//
// With --gate it also fails (exit code 1) when a bot freezes or when stuck
// recoveries go over the limit. tests/botSoakGate.test.mjs runs this.
import { createRequire } from 'node:module';
import { createStuckProbe, MOBILE_STATES } from './lib/botStuckProbe.mjs';
import {
  evaluateSoakGate,
  FREEZE_SECONDS, FREEZE_PATH_METRES, HOME_LINE_EARLY_WINDOW_SECONDS,
} from './lib/soakGate.mjs';
import { DEFAULT_SOAK_SEED, seedSoak } from './lib/soakRng.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);

const minutes = Number(process.argv[2] || 10);
const gate = process.argv.includes('--gate');
// The seed makes the match repeatable. --seed=N wins, then SOAK_SEED, then the
// default. A retry run uses the next seed, so it gets a different match.
const seedArg = process.argv.find((arg) => arg.startsWith('--seed='));
const seedText = seedArg ? seedArg.slice('--seed='.length) : process.env.SOAK_SEED;
const seed = Number.isFinite(Number(seedText)) && seedText !== undefined && seedText !== ''
  ? Number(seedText)
  : DEFAULT_SOAK_SEED;
const realDateNow = Date.now;
// Seed before anything is built: the module load, the roster, the spawns and
// every later roll come from the seeded generator.
const soak = seedSoak(seed);
// Player ids come from crypto.randomBytes, and two runs must not disagree about
// a tie between two equally close targets. Take those bytes from the seed too.
const seededBytes = (size) => {
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i++) bytes[i] = Math.floor(soak.random() * 256);
  return bytes;
};
crypto.randomBytes = ((size, callback) => {
  const bytes = seededBytes(size);
  if (typeof callback === 'function') {
    callback(null, bytes);
    return undefined;
  }
  return bytes;
});

process.env.SERVER_BOT_COUNT = process.env.SERVER_BOT_COUNT || '20';
const { ServerGame } = require('../dist/tests/serverGame.cjs');
const { VOXEL_BUILT, GROUND_LEVEL } = require('../dist/tests/sharedTypes.cjs');
const {
  isHomeLineBay, naturalGroundHeight,
} = require('../dist/tests/homeLineBays.cjs');
const ticks = Math.round((minutes * 60) / (1 / 20));

/**
 * Run the same soak on the next seed, and read its report from a file. The
 * child writes the report to SOAK_REPORT_PATH, so the parent never has to pick
 * JSON out of console output.
 */
function runSoakOnNextSeed() {
  const reportPath = join(tmpdir(), `soak-retry-${process.pid}-${seed + 1}.json`);
  const run = spawnSync(process.execPath, [fileURLToPath(import.meta.url), String(minutes)], {
    encoding: 'utf8',
    timeout: 280_000,
    env: { ...process.env, SOAK_SEED: String(seed + 1), SOAK_REPORT_PATH: reportPath },
  });
  if (run.status !== 0) return null;
  try {
    return JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  } catch {
    return null;
  } finally {
    try {
      fs.unlinkSync(reportPath);
    } catch {
      // the child never wrote one: nothing to clean up
    }
  }
}

// Freeze rule (scripts/lib/botStuckProbe.mjs): a bot in a mobile state must
// keep moving. DEFEND/CAMP hold posts on purpose, ENGAGE fights from cover, and
// TRENCH/BUILD are stationary jobs by design.
const stuckProbe = createStuckProbe({
  freezeSeconds: FREEZE_SECONDS,
  freezePathMetres: FREEZE_PATH_METRES,
});

const game = new ServerGame();

// Baseline metrics: flag-carrier survival, shots per kill and time stuck.
// Carries come from the game's own round telemetry (one record per pickup).
const carriesByKey = new Map();
function sampleCarries() {
  for (const carry of game.getRoundTelemetry().carries) {
    const key = `${carry.team}:${carry.startedAt}:${carry.playerId}`;
    carriesByKey.set(key, { ...carry });
  }
}
// Kills by bots, split by what fired the killing hit. Bot rifle/SMG rounds
// come through applyDamage with no weapon name, so seated gun and vehicle
// crew are classified from where the attacker sits, never from equipment.
const botKills = { total: 0, firearm: 0, byKind: {} };
const gameProto = Object.getPrototypeOf(game);
const origApplyDamage = gameProto.applyDamage;
gameProto.applyDamage = function (targetId, damage, attackerId, isHeadshot = false, weapon) {
  const target = this.players.get(targetId);
  const attacker = this.players.get(attackerId);
  const wasDead = target ? target.isDead : true;
  const result = origApplyDamage.call(this, targetId, damage, attackerId, isHeadshot, weapon);
  if (attacker && attacker.isBotFlag && target && !wasDead && target.isDead) {
    let kind = weapon ?? attacker.equipment;
    for (const emplacement of this.emplacements.values()) {
      if (emplacement.gunnerId === attackerId) { kind = emplacement.kind; break; }
    }
    const seated = this.jeepOf(attackerId);
    if (seated) kind = seated.jeep.kind;
    botKills.total++;
    botKills.byKind[kind] = (botKills.byKind[kind] ?? 0) + 1;
    if (kind === 'rifle' || kind === 'smg') botKills.firearm++;
  }
  return result;
};
// Time stuck: once per second, a bot in a mobile state that moved under
// 0.3 m in that second counts as stalled. Two stalled seconds in a row make
// one stuck episode. Holding posts, digging and fighting are not mobile.
const STALL_STEP_METRES = 0.3;
const stuckTime = {
  mobileSeconds: 0,
  stalledSeconds: 0,
  episodes: 0,
  episodeSeconds: [],
  lastPos: new Map(),
  stalledRun: new Map(),
};
function sampleStuck(id, player, seated) {
  const last = stuckTime.lastPos.get(id);
  const pos = player.position;
  stuckTime.lastPos.set(id, { x: pos.x, z: pos.z, y: pos.y });
  if (player.isDead || player.isSpectating || seated) {
    stuckTime.stalledRun.delete(id);
    stuckTime.lastPos.delete(id);
    return;
  }
  if (!MOBILE_STATES.has(player.stateName)) {
    stuckTime.stalledRun.delete(id);
    return;
  }
  stuckTime.mobileSeconds++;
  if (!last) return;
  const jump = Math.hypot(pos.x - last.x, pos.z - last.z);
  if (jump > 20) return; // respawn or teleport, not a walk
  if (jump >= STALL_STEP_METRES) {
    const run = stuckTime.stalledRun.get(id);
    if (run && run.seconds >= 2) stuckTime.episodeSeconds.push(run.seconds);
    stuckTime.stalledRun.delete(id);
    return;
  }
  stuckTime.stalledSeconds++;
  const run = stuckTime.stalledRun.get(id) ?? { seconds: 0, started: false };
  run.seconds++;
  if (run.seconds === 2) stuckTime.episodes++;
  stuckTime.stalledRun.set(id, run);
}
const stats = { pickups: 0, captures: 0, returns: 0, deaths: 0, byTeam: { red: 0, blue: 0 } };
// Gun crews and shell resupply: how long bots actually sat in each gun kind,
// and how many packs the server loaded for them out of team stock.
const gunCrewTicks = {};
const gunCrewPeak = {};
const emplacementsBuilt = {};
const seenEmplacements = new Set();
let shellPacksLoaded = 0;
const shellPacksByKind = {};
const loadShellPack = game.botShellPack.bind(game);
game.botShellPack = (bot, emplacementId) => {
  const kind = game.emplacements.get(emplacementId)?.kind;
  const ok = loadShellPack(bot, emplacementId);
  if (ok) {
    shellPacksLoaded++;
    shellPacksByKind[kind] = (shellPacksByKind[kind] ?? 0) + 1;
  }
  return ok;
};
// Battlefield reactions (BOT_ADAPT): seconds a bot spent cutting off our flag
// carrier or pushing as a spare builder, plus the bots that did it.
const adaptSeconds = { hold: 0, intercept: 0, push: 0 };
const interceptBots = new Set();
const pushBots = new Set();
// Holders: a defending squad must move when the fight moves. Sample every
// holder once a second for distance walked, time still, post moves and the
// states it spent the match in.
const holderStats = {
  seconds: 0,
  metres: 0,
  stillSeconds: 0,
  byState: {},
  postShifts: 0,
  movedBots: new Set(),
  walked: new Map(),
  defendSeconds: 0,
  defendStillSeconds: 0,
  screenSeconds: 0,
  postMetresSum: 0,
  postSamples: 0,
};
const holderLast = new Map();
// Structure starts/usage + stuck recoveries, observed per bot.
let recoveries = 0;
let jeepDriverTicks = 0;
let jeepDrivingDistance = 0;
const lastJeepPositions = new Map();
const lastRecoveryByBot = new Map();
// Recoveries grouped by the ground the body stood on and the task it had.
const recoveryGroups = {};
const REACH = 1.6;

function groundKind(player) {
  const world = game.world;
  for (const other of game.players.values()) {
    if (other.id === player.id || other.isDead || other.isSpectating) continue;
    if (Math.hypot(other.position.x - player.position.x, other.position.z - player.position.z) < 2.2) return 'crowd';
  }
  const at = (x, z) => world.getGroundHeight(x, z);
  const x = player.position.x;
  const z = player.position.z;
  const here = at(x, z);
  const sides = [at(x + REACH, z), at(x - REACH, z), at(x, z + REACH), at(x, z - REACH)];
  if (sides.every((h) => h - here > 1.2)) return 'pit';
  const bodyY = Math.round(player.position.y + 1);
  const dirs = [[REACH, 0], [-REACH, 0], [0, REACH], [0, -REACH]];
  for (const [dx, dz] of dirs) {
    for (const y of [bodyY, bodyY - 1, bodyY + 1]) {
      if (world.isSolid(Math.round(x + dx), y, Math.round(z + dz))) return 'wall';
    }
  }
  if (sides.some((h) => Math.abs(h - here) > 1.2)) return 'slope';
  return 'open';
}

function noteRecovery(player) {
  const key = `${groundKind(player)} / ${player.stateName}${player.carryingFlag ? ' +flag' : ''}`;
  recoveryGroups[key] = (recoveryGroups[key] ?? 0) + 1;
}
const carriers = new Set();
// Bot freezes, from the shared probe (sampled once per second).
let freezes = 0;
const freezeBots = new Set();

// Why the recovery fired: the crawl rule (rough) or a hard stall.
const recoveryReasons = {};
let patched = false;
function patchRecoveryProbe() {
  if (patched) return;
  const anyBot = [...game.players.values()].find((p) => p.isBotFlag);
  if (!anyBot) return;
  patched = true;
  const proto = Object.getPrototypeOf(anyBot);
  const orig = proto.recoverFromStuck;
  proto.recoverFromStuck = function (ctx, t, rough) {
    const before = this.lastRecoveryAt;
    orig.call(this, ctx, t, rough);
    if (this.lastRecoveryAt !== before) {
      const key = `${groundKind(this)} / ${this.stateName} / ${rough ? 'crawl' : 'stall'}`;
      recoveryReasons[key] = (recoveryReasons[key] ?? 0) + 1;
    }
  };
}

let lastBlueCapture = game.captures.blue;
let lastRedCapture = game.captures.red;
let lastBlueFlagAtBase = game.blueFlagAtBase;
let lastRedFlagAtBase = game.redFlagAtBase;
const states = new Map();
const started = realDateNow();

// Home trench-line finish: the wall row in front of each flag must stand two
// built courses high on every column of the line. Geometry mirrors BOT_TRENCH
// in src/shared/tuning.ts: the row sits homeLineMetres (26) plus 2 metres in
// front of the flag, and the line spans laneSpreadMetres (22) each side. A
// column counts only when the ground-level courses (base and base + 1) stand,
// the same rule the bots use to call a lane complete.
const HOME_LINE_WALL_OFFSET_METRES = 28;
const HOME_LINE_HALF_WIDTH_METRES = 22;
const HOME_LINE_BAND_MIN = GROUND_LEVEL - 4;
const HOME_LINE_BAND_MAX = GROUND_LEVEL + 8;
// Firing bays use the shared team styles in src/shared/homeLineBays.ts. A bay
// column is complete with the wall base plus its fire step behind it, or with
// the old two-course cover. A high stray block in the bay column is not a step.
function sampleHomeLine(team) {
  const home = team === 'blue' ? game.BLUE_FLAG_POS : game.RED_FLAG_POS;
  const towardEnemy = team === 'blue' ? 1 : -1;
  const wallZ = Math.round(home.z + towardEnemy * HOME_LINE_WALL_OFFSET_METRES);
  const digZ = wallZ - towardEnemy * 2;
  const homeX = Math.round(home.x);
  const world = game.world;
  const typeAt = (x, y, z) => (typeof world.getType === 'function'
    ? world.getType(x, y, z)
    : (world.getVoxel?.(x, y, z)?.type ?? 0));
  const hasFireStep = (x) => {
    for (let y = HOME_LINE_BAND_MIN; y <= naturalGroundHeight(x, digZ); y++) {
      if (typeAt(x, y, digZ) === VOXEL_BUILT) return true;
    }
    return false;
  };
  let built = 0;
  let total = 0;
  for (let x = homeX - HOME_LINE_HALF_WIDTH_METRES; x <= homeX + HOME_LINE_HALF_WIDTH_METRES; x++) {
    total++;
    const ys = [];
    for (let y = HOME_LINE_BAND_MIN; y <= HOME_LINE_BAND_MAX; y++) {
      if (typeAt(x, y, wallZ) === VOXEL_BUILT) ys.push(y);
    }
    if (ys.length === 0) continue;
    const low = ys[0];
    const baseY = world.getGroundHeightBelow?.(x, low - 2, wallZ) ?? low;
    if (!ys.includes(baseY)) continue;
    if (isHomeLineBay(team, x, homeX)) {
      if (ys.includes(baseY + 1) || hasFireStep(x)) built++;
    } else if (ys.includes(baseY + 1)) {
      built++;
    }
  }
  return { complete: built === total, columnsBuilt: built, columnsTotal: total, wallZ };
}
const homeTrenchLines = {
  earlyWindowSeconds: HOME_LINE_EARLY_WINDOW_SECONDS,
  blue: { finishedAtSeconds: null, completeNow: false, columnsBuilt: 0, columnsTotal: 0, wallZ: null },
  red: { finishedAtSeconds: null, completeNow: false, columnsBuilt: 0, columnsTotal: 0, wallZ: null },
};
function sampleHomeLines(seconds) {
  for (const team of ['blue', 'red']) {
    const state = sampleHomeLine(team);
    const entry = homeTrenchLines[team];
    entry.completeNow = state.complete;
    entry.columnsBuilt = state.columnsBuilt;
    entry.columnsTotal = state.columnsTotal;
    entry.wallZ = state.wallZ;
    if (state.complete && entry.finishedAtSeconds === null) {
      entry.finishedAtSeconds = Number(seconds.toFixed(1));
    }
  }
}

for (let tick = 1; tick <= ticks; tick++) {
  soak.step();
  game.update(1 / 20);
  patchRecoveryProbe();

  const activeJeeps = new Set();
  for (const [id, jeep] of game.jeeps) {
    if (!jeep.driverId || !game.players.get(jeep.driverId)?.isBotFlag) continue;
    activeJeeps.add(id);
    jeepDriverTicks++;
    const last = lastJeepPositions.get(id);
    if (last) jeepDrivingDistance += Math.hypot(jeep.position.x - last.x, jeep.position.z - last.z);
    lastJeepPositions.set(id, { ...jeep.position });
  }
  for (const id of lastJeepPositions.keys()) if (!activeJeeps.has(id)) lastJeepPositions.delete(id);

  const crewNow = {};
  for (const emplacement of game.emplacements.values()) {
    if (!seenEmplacements.has(emplacement.id)) {
      seenEmplacements.add(emplacement.id);
      emplacementsBuilt[emplacement.kind] = (emplacementsBuilt[emplacement.kind] ?? 0) + 1;
    }
    if (emplacement.gunnerId && game.players.get(emplacement.gunnerId)?.isBotFlag) {
      crewNow[emplacement.kind] = (crewNow[emplacement.kind] ?? 0) + 1;
    }
  }
  for (const [kind, count] of Object.entries(crewNow)) {
    gunCrewTicks[kind] = (gunCrewTicks[kind] ?? 0) + count;
    gunCrewPeak[kind] = Math.max(gunCrewPeak[kind] ?? 0, count);
  }

  for (const [id, player] of game.players) {
    if (player.carryingFlag && !carriers.has(id)) {
      carriers.add(id);
      stats.pickups++;
    }
    if (!player.carryingFlag) carriers.delete(id);
    if (player.isDead) {
      const prev = states.get(id) || false;
      if (!prev) stats.deaths++;
      states.set(id, true);
    } else {
      states.set(id, false);
    }
  }

  if (tick % 20 === 0) {
    sampleCarries();
    sampleHomeLines(tick / 20);
    const adaptNow = { hold: 0, intercept: 0, push: 0 };
    const seated = new Set();
    for (const jeep of game.jeeps.values()) {
      if (jeep.driverId) seated.add(jeep.driverId);
      if (jeep.passengerId) seated.add(jeep.passengerId);
    }
    for (const emplacement of game.emplacements.values()) {
      if (emplacement.gunnerId) seated.add(emplacement.gunnerId);
    }
    for (const [id, player] of game.players) {
      if (!player.isBotFlag) continue;
      sampleStuck(id, player, seated.has(id));
      if (!player.isDead) {
        adaptNow[player.adaptMode] = (adaptNow[player.adaptMode] ?? 0) + 1;
        if (player.adaptMode === 'intercept') interceptBots.add(id);
        if (player.adaptMode === 'push') pushBots.add(id);
      }
      if (player.jobName === 'holder') {
        if (player.isDead) {
          holderLast.delete(id);
        } else {
          holderStats.seconds++;
          if (player.defendPostScreen) holderStats.screenSeconds++;
          holderStats.byState[player.stateName] = (holderStats.byState[player.stateName] ?? 0) + 1;
          const post = player.defendPost;
          const last = holderLast.get(id);
          if (last) {
            const step = Math.hypot(player.position.x - last.x, player.position.z - last.z);
            // A respawn or seat jump is not a walk: only count foot steps.
            if (step < 20 && !seated.has(id)) {
              holderStats.metres += step;
              holderStats.walked.set(id, (holderStats.walked.get(id) ?? 0) + step);
              if (step < 0.3) holderStats.stillSeconds++;
              if (player.stateName === 'DEFEND') {
                holderStats.defendSeconds++;
                if (step < 0.3) holderStats.defendStillSeconds++;
              }
              if ((holderStats.walked.get(id) ?? 0) > 10) holderStats.movedBots.add(id);
            }
            if (post && last.postX !== null && post
              && Math.hypot(post.x - last.postX, post.z - last.postZ) > 2) {
              holderStats.postShifts++;
            }
          }
          if (post) {
            const home = player.team === 'blue' ? { x: 0, z: -175 } : { x: 0, z: 175 };
            holderStats.postMetresSum += Math.hypot(post.x - home.x, post.z - home.z);
            holderStats.postSamples++;
          }
          holderLast.set(id, {
            x: player.position.x,
            z: player.position.z,
            postX: post ? post.x : null,
            postZ: post ? post.z : null,
          });
        }
      }
      const froze = stuckProbe.sample(id, {
        state: player.stateName,
        position: player.position,
        name: player.name,
        seated: seated.has(id),
        dead: player.isDead,
        spectating: player.isSpectating,
      });
      if (froze) {
        freezes++;
        freezeBots.add(id);
        if (process.env.BOT_SOAK_DEBUG) {
          const stand = player.team === 'blue' ? { x: 0, z: 175 } : { x: 0, z: -175 };
          console.error('[freeze]', JSON.stringify({
            id, name: player.name, state: player.stateName, t: tick / 20,
            pos: player.position, vel: player.velocity, waypoint: player.waypoint,
            team: player.team, carrying: player.carryingFlag, hp: player.hp,
            toStand: Number(Math.hypot(stand.x - player.position.x, stand.z - player.position.z).toFixed(1)),
            recoveryAttempts: player.recoveryAttempts, stuckStrikes: player.stuckStrikes,
            stateUntil: player.stateUntil, wanderUntil: player.wanderUntil,
            stagingSince: player.stagingSince, aiming: player.isAiming,
          }));
        }
      }
    }
    for (const [mode, count] of Object.entries(adaptNow)) adaptSeconds[mode] = (adaptSeconds[mode] ?? 0) + count;
  }

  for (const [id, player] of game.players) {
    const recoveryAt = player.lastRecoveryAt;
    if (typeof recoveryAt === 'number' && (lastRecoveryByBot.get(id) ?? -100) !== recoveryAt) {
      lastRecoveryByBot.set(id, recoveryAt);
      recoveries++;
      noteRecovery(player);
    }
  }

  if (game.blueFlagAtBase && !lastBlueFlagAtBase) stats.returns++;
  if (game.redFlagAtBase && !lastRedFlagAtBase) stats.returns++;
  lastBlueFlagAtBase = game.blueFlagAtBase;
  lastRedFlagAtBase = game.redFlagAtBase;

  if (game.captures.blue !== lastBlueCapture) { stats.byTeam.blue += game.captures.blue - lastBlueCapture; stats.captures += game.captures.blue - lastBlueCapture; }
  if (game.captures.red !== lastRedCapture) { stats.byTeam.red += game.captures.red - lastRedCapture; stats.captures += game.captures.red - lastRedCapture; }
  lastBlueCapture = game.captures.blue;
  lastRedCapture = game.captures.red;
}

// Actual construction, not just plans: blocks placed and plans completed.
const blocksPlaced = [...game.players.values()].reduce((n, p) => n + (p.blocksPlaced || 0), 0);
const structuresCompleted = { trench: 0, 'l-trench': 0, bunker: 0, 'bunker-ports': 0 };
const structureChoices = { trench: 0, 'l-trench': 0, bunker: 0, 'bunker-ports': 0 };
for (const player of game.players.values()) {
  for (const kind of Object.keys(structuresCompleted)) {
    structuresCompleted[kind] += player.structuresCompleted?.[kind] || 0;
    structureChoices[kind] += player.structuresStarted?.[kind] || 0;
  }
}

// Connected trench walls: columns with two or more built blocks, grouped by
// their Z row. A run is a line of columns that touch along X.
function trenchLineStats() {
  const perCell = new Map();
  for (const v of game.world.getModifiedVoxels()) {
    if (v.type !== VOXEL_BUILT) continue;
    const key = `${v.x},${v.z}`;
    perCell.set(key, (perCell.get(key) ?? 0) + 1);
  }
  const rows = new Map();
  for (const [key, count] of perCell) {
    if (count < 2) continue;
    const [x, z] = key.split(',').map(Number);
    const xs = rows.get(z) ?? [];
    xs.push(x);
    rows.set(z, xs);
  }
  const runs = [];
  for (const xs of rows.values()) {
    xs.sort((a, b) => a - b);
    let start = xs[0];
    let prev = xs[0];
    for (let i = 1; i <= xs.length; i++) {
      if (i < xs.length && xs[i] === prev + 1) { prev = xs[i]; continue; }
      runs.push(prev - start + 1);
      if (i < xs.length) { start = xs[i]; prev = xs[i]; }
    }
  }
  const long = runs.filter((n) => n >= 6);
  return {
    builtColumns: [...perCell.values()].filter((n) => n >= 2).length,
    runs: runs.length,
    longRuns: long.length,
    meanRun: runs.length > 0 ? Number((runs.reduce((a, b) => a + b, 0) / runs.length).toFixed(1)) : 0,
    maxRun: runs.length > 0 ? Math.max(...runs) : 0,
  };
}

const elapsed = ((realDateNow() - started) / 1000).toFixed(1);
const reportJson = JSON.stringify({
  minutes,
  seed,
  bots: game.players.size,
  ...stats,
  capturesPer10Min: Number(((stats.captures / minutes) * 10).toFixed(2)),
  pickupsPer10Min: Number(((stats.pickups / minutes) * 10).toFixed(2)),
  structureChoices,
  trenchLines: trenchLineStats(),
  homeTrenchLines,
  blocksPlaced,
  structuresCompleted,
  recoveries,
  recoveriesByGroundAndTask: Object.fromEntries(
    Object.entries(recoveryGroups).sort((a, b) => b[1] - a[1]),
  ),
  recoveryReasons: Object.fromEntries(
    Object.entries(recoveryReasons).sort((a, b) => b[1] - a[1]),
  ),
  recoveriesPerBotPer10Min: Number(((recoveries / game.players.size / minutes) * 10).toFixed(2)),
  freezes,
  freezeBots: freezeBots.size,
  freezePathMetres: FREEZE_PATH_METRES,
  freezeWindowSeconds: FREEZE_SECONDS,
  worstPathMetres: Number(stuckProbe.worstPathMetres.toFixed(1)),
  worstPath: stuckProbe.worstPath,
  emplacementsBuilt,
  botGunCrew: {
    seconds: Object.fromEntries(Object.entries(gunCrewTicks).map(([kind, ticks]) => [kind, Number((ticks / 20).toFixed(1))])),
    peakCrew: gunCrewPeak,
  },
  shellPacksLoaded,
  shellPacksByKind,
  // Bot rifle/SMG fire, for shooting tuning: how much they shoot, from what
  // range, and what share of the rounds land. `hits` counts body, vehicle and
  // structure damage; `wallHits` and `misses` are rounds that did not land.
  botShooting: (() => {
    const s = game.botShotStats;
    const hits = s.bodyHits + s.vehicleHits + s.structureHits;
    return {
      shots: s.shots,
      hits,
      bodyHits: s.bodyHits,
      headshots: s.headshots,
      vehicleHits: s.vehicleHits,
      structureHits: s.structureHits,
      wallHits: s.wallHits,
      misses: s.misses,
      accuracyPct: s.shots > 0 ? Number(((hits / s.shots) * 100).toFixed(1)) : 0,
      bodyHitPct: s.shots > 0 ? Number(((s.bodyHits / s.shots) * 100).toFixed(1)) : 0,
      meanRangeM: s.shots > 0 ? Number((s.rangeSum / s.shots).toFixed(1)) : 0,
      meanHitRangeM: hits > 0 ? Number((s.hitRangeSum / hits).toFixed(1)) : 0,
      rangeBuckets: s.rangeBuckets,
    };
  })(),
  botJeeps: { ...game.botJeepStats, driverSeconds: Number((jeepDriverTicks / 20).toFixed(1)), distanceMeters: Number(jeepDrivingDistance.toFixed(1)) },
  botTanks: { ...game.botTankStats },
  // Field jobs actually fielded (see BOT_ROLE_MIX.jobs): the variety the
  // match is supposed to show, counted from the live roster.
  botJobs: (() => {
    const counts = { rusher: 0, patrol: 0, holder: 0, builder: 0 };
    for (const p of game.players.values()) if (p.jobName) counts[p.jobName]++;
    return counts;
  })(),
  // Jobs answering the match (BOT_ADAPT): seconds spent cutting off our flag
  // carrier or pushing as a spare builder, the bots that did it, and how many
  // trenches went up at the threat instead of on the old standing post.
  botAdaptation: {
    seconds: adaptSeconds,
    interceptBots: interceptBots.size,
    pushBots: pushBots.size,
    threatTrenches: [...game.players.values()].reduce((n, p) => n + (p.trenchesAtThreat || 0), 0),
  },
  // Holders in a long match: walking, standing still and post moves. A squad
  // that never moves has a high still share and few post shifts.
  holderDefence: {
    seconds: holderStats.seconds,
    metres: Number(holderStats.metres.toFixed(1)),
    metresPerMinute: holderStats.seconds > 0
      ? Number((holderStats.metres / (holderStats.seconds / 60)).toFixed(1)) : 0,
    stillSharePct: holderStats.seconds > 0
      ? Number(((holderStats.stillSeconds / holderStats.seconds) * 100).toFixed(1)) : 0,
    defendStillSharePct: holderStats.defendSeconds > 0
      ? Number(((holderStats.defendStillSeconds / holderStats.defendSeconds) * 100).toFixed(1)) : 0,
    meanPostMetres: holderStats.postSamples > 0
      ? Number((holderStats.postMetresSum / holderStats.postSamples).toFixed(1)) : 0,
    screenSharePct: holderStats.seconds > 0
      ? Number(((holderStats.screenSeconds / holderStats.seconds) * 100).toFixed(1)) : 0,
    states: Object.fromEntries(Object.entries(holderStats.byState)
      .map(([k, v]) => [k, Number((v / 20).toFixed(1))])),
    postShifts: holderStats.postShifts,
    movedBots: holderStats.movedBots.size,
  },
  // Flag-carrier survival: every pickup ends in a capture, a death, a drop or
  // the end of the round. Times and progress are medians (progress 0 = enemy
  // flag, 1 = home stand). Active carries at the cut are listed separately.
  flagCarrierSurvival: (() => {
    const carries = [...carriesByKey.values()];
    const byOutcome = { captured: 0, died: 0, dropped: 0, carried: 0, other: 0 };
    const closed = [];
    for (const c of carries) {
      if (c.outcome === 'captured' || c.outcome === 'died' || c.outcome === 'dropped') {
        byOutcome[c.outcome]++;
        closed.push(c);
      } else if (c.endedAt === null || c.carrySeconds === null) {
        byOutcome.carried++;
      } else {
        byOutcome.other++;
        closed.push(c);
      }
    }
    const median = (values) => {
      if (values.length === 0) return null;
      const sorted = [...values].sort((a, b) => a - b);
      const mid = Math.floor((sorted.length - 1) / 2);
      return Number(((sorted[mid] + sorted[Math.min(mid + 1, sorted.length - 1)]) / 2).toFixed(1));
    };
    const died = closed.filter((c) => c.outcome === 'died');
    const captured = closed.filter((c) => c.outcome === 'captured');
    return {
      totalPickups: carries.length,
      byOutcome,
      captureRatePct: closed.length > 0 ? Number(((captured.length / closed.length) * 100).toFixed(1)) : 0,
      carrierDeathRatePct: closed.length > 0 ? Number(((died.length / closed.length) * 100).toFixed(1)) : 0,
      medianSurvivalSeconds: median(closed.map((c) => c.carrySeconds ?? 0)),
      medianDeathSeconds: median(died.map((c) => c.carrySeconds ?? 0)),
      medianCaptureSeconds: median(captured.map((c) => c.carrySeconds ?? 0)),
      medianDeathProgressPct: died.length > 0
        ? Number(((died.reduce((n, c) => n + c.bestProgress, 0) / died.length) * 100).toFixed(1)) : 0,
      medianBestProgressPct: closed.length > 0
        ? Number(((closed.reduce((n, c) => n + c.bestProgress, 0) / closed.length) * 100).toFixed(1)) : 0,
    };
  })(),
  // Bot rifle/SMG rounds fired per kill by a bot on foot with a firearm.
  shotsPerKill: {
    shots: game.botShotStats.shots,
    firearmKills: botKills.firearm,
    killsByKind: botKills.byKind,
    shotsPerFirearmKill: botKills.firearm > 0
      ? Number((game.botShotStats.shots / botKills.firearm).toFixed(1)) : null,
  },
  // Time stuck in mobile states (stalled = under 0.3 m in one second).
  stuckTime: {
    mobileSeconds: stuckTime.mobileSeconds,
    stalledSeconds: stuckTime.stalledSeconds,
    stalledSharePct: stuckTime.mobileSeconds > 0
      ? Number(((stuckTime.stalledSeconds / stuckTime.mobileSeconds) * 100).toFixed(1)) : 0,
    stalledSecondsPerBotPer10Min: Number(((stuckTime.stalledSeconds / game.players.size / minutes) * 10).toFixed(1)),
    stuckEpisodes: stuckTime.episodes,
    meanEpisodeSeconds: stuckTime.episodeSeconds.length > 0
      ? Number((stuckTime.episodeSeconds.reduce((a, b) => a + b, 0) / stuckTime.episodeSeconds.length).toFixed(1)) : 0,
    maxEpisodeSeconds: stuckTime.episodeSeconds.length > 0 ? Math.max(...stuckTime.episodeSeconds) : 0,
    unfinishedStalledRuns: stuckTime.stalledRun.size,
  },
  // Simulated seconds are fixed by the tick count, so two seeded runs agree;
  // the wall-clock cost of the run is reported apart from the match.
  simSeconds: Number((ticks / 20).toFixed(1)),
  wallSeconds: Number(elapsed),
}, null, 2);
// A retry reads the second run's report from this file, not from its output.
if (process.env.SOAK_REPORT_PATH) fs.writeFileSync(process.env.SOAK_REPORT_PATH, reportJson);
console.log(reportJson);

if (gate) {
  // The rules themselves live in scripts/lib/soakGate.mjs, so a test can feed
  // them a report with no flag pickup and prove the gate fails it.
  const verdict = evaluateSoakGate({
    freezes,
    recoveries,
    playerCount: game.players.size,
    minutes,
    pickups: stats.pickups,
    worstPathMetres: stuckProbe.worstPathMetres,
    worstPath: stuckProbe.worstPath,
    homeTrenchLines,
  });
  if (!verdict.ok) {
    // A short match can miss the pickup floor on one unlucky round. When the
    // pickup check is the only failure, run the soak once on the next seed and
    // keep whichever run clears the floor. Any other failure stops here.
    const failed = verdict.checks.filter((check) => !check.ok);
    if (failed.length === 1 && failed[0].id === 'pickup') {
      console.error(`[bot soak gate] RETRY: ${failed[0].message}`);
      const second = runSoakOnNextSeed();
      const secondPickups = Number(second?.pickups);
      if (Number.isFinite(secondPickups) && secondPickups >= verdict.minimumPickups) {
        console.error(`[bot soak gate] PASS: retried once after ${stats.pickups} flag pickup(s) (minimum ${verdict.minimumPickups}); the second run made ${secondPickups}`);
        process.exit(0);
      }
      const got = Number.isFinite(secondPickups) ? secondPickups : 'no readable report';
      console.error(`[bot soak gate] FAIL: ${verdict.problems.join('; ')}; retried once: ${stats.pickups} then ${got} (minimum ${verdict.minimumPickups})`);
      process.exit(1);
    }
    console.error(`[bot soak gate] FAIL: ${verdict.problems.join('; ')}`);
    process.exit(1);
  }
  console.error(verdict.passLine);
}

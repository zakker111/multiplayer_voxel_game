// Headless bot-only match measurement.
//
//   node scripts/measure-bots.mjs [minutes]
//
// Runs the real ServerGame with its bot roster and reports objective activity
// (pickups, captures, returns, deaths) so AI changes are judged on numbers
// instead of impressions. Nothing is written to disk.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

process.env.SERVER_BOT_COUNT = process.env.SERVER_BOT_COUNT || '20';
const { ServerGame } = require('../dist/tests/serverGame.cjs');

const minutes = Number(process.argv[2] || 10);
const ticks = Math.round((minutes * 60) / (1 / 20));

const game = new ServerGame();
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
// Structure starts/usage + stuck recoveries, observed per bot.
let recoveries = 0;
let jeepDriverTicks = 0;
let jeepDrivingDistance = 0;
const lastJeepPositions = new Map();
const lastRecoveryByBot = new Map();
const carriers = new Set();

let lastBlueCapture = game.captures.blue;
let lastRedCapture = game.captures.red;
let lastBlueFlagAtBase = game.blueFlagAtBase;
let lastRedFlagAtBase = game.redFlagAtBase;
const states = new Map();
const started = Date.now();

for (let tick = 1; tick <= ticks; tick++) {
  game.update(1 / 20);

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

  for (const [id, player] of game.players) {
    const recoveryAt = player.lastRecoveryAt;
    if (typeof recoveryAt === 'number' && (lastRecoveryByBot.get(id) ?? -100) !== recoveryAt) {
      lastRecoveryByBot.set(id, recoveryAt);
      recoveries++;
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

const elapsed = ((Date.now() - started) / 1000).toFixed(1);
console.log(JSON.stringify({
  minutes,
  bots: game.players.size,
  ...stats,
  capturesPer10Min: Number(((stats.captures / minutes) * 10).toFixed(2)),
  pickupsPer10Min: Number(((stats.pickups / minutes) * 10).toFixed(2)),
  structureChoices,
  blocksPlaced,
  structuresCompleted,
  recoveries,
  emplacementsBuilt,
  botGunCrew: {
    seconds: Object.fromEntries(Object.entries(gunCrewTicks).map(([kind, ticks]) => [kind, Number((ticks / 20).toFixed(1))])),
    peakCrew: gunCrewPeak,
  },
  shellPacksLoaded,
  shellPacksByKind,
  botJeeps: { ...game.botJeepStats, driverSeconds: Number((jeepDriverTicks / 20).toFixed(1)), distanceMeters: Number(jeepDrivingDistance.toFixed(1)) },
  botTanks: { ...game.botTankStats },
  simSeconds: Number(elapsed),
}, null, 2));

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { WebSocket } from 'ws';
import { ServerPlayer } from './serverPlayer';
import { ServerWorld } from './serverWorld';
import { ServerBot, BotContext, BotTargetInfo, BotGunContext, BotGunSeat } from './serverBot';
import { createLogger } from './logger';
import { footstepProfile } from '../shared/footsteps';
import { SQUAD_BUILD_SHARE_RADIUS } from '../shared/botBrain';
import { BOT_ACCURACY, BOT_GRAB } from '../shared/tuning';
import { shotSpread } from '../shared/accuracy';
const log = createLogger('game');
/** Host-facing record: who joined from where, round changes, admin actions.
 *  Kept under its own scope so a host can grep `[audit]` in the log file. */
const audit = createLogger('audit');

/** Shape check for client-supplied positions/vectors.
 *
 *  Message payloads arrive from untrusted sockets: a null `origin`, `target` or
 *  `position` used to throw inside the raycast/build handlers and log an
 *  `error handling message` line for every bad frame. Reject them quietly at
 *  the protocol boundary instead. */
function isVec3(value: unknown): value is Position {
  if (!value || typeof value !== 'object') return false;
  const v = value as { x?: unknown; y?: unknown; z?: unknown };
  return Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

/** Team ids are a closed set. An unknown value from a client must never reach
 *  spawn logic, scoring or spawn-protection lookups. */
function isTeam(value: unknown): value is 'red' | 'blue' {
  return value === 'red' || value === 'blue';
}

export type CarryOutcome = 'carried' | 'captured' | 'died' | 'dropped' | 'roundEnded';

/** One flag pickup, from the moment the flag leaves its post until the carrier
 *  scores, dies, drops it or the round ends. `progress` is the fraction of the
 *  stand-to-stand route covered (0 = enemy flag, 1 = home), which is the useful
 *  "where did the carrier die" number: raw x/z needs the map to read. */
export interface CarryTelemetry {
  team: 'blue' | 'red';
  playerId: string;
  /** Round seconds when the flag was taken and when the carry ended. */
  startedAt: number;
  endedAt: number | null;
  carrySeconds: number | null;
  startProgress: number;
  bestProgress: number;
  endProgress: number | null;
  outcome: CarryOutcome;
  endPosition: { x: number; z: number } | null;
}

/** One round of CTF evidence. A round that records no captures has to leave
 *  behind why: how many flags were touched, how far each carrier got, how long
 *  they held it and what ended the carry. */
export interface RoundTelemetry {
  round: number;
  seconds: number;
  captures: { blue: number; red: number };
  touches: { blue: number; red: number };
  returns: { blue: number; red: number };
  carries: CarryTelemetry[];
}

/** Optional numeric tweak from the environment: blank or junk keeps the
 *  default instead of silently becoming 0 or NaN. */
function envNumber(name: string, fallback: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  return Number.isFinite(value) ? value : fallback;
}

/** Check the private-server password without leaking its length.
 *  The join gate treats a missing/wrong value as a plain refusal. */
function passwordMatches(provided: unknown, expected: string): boolean {
  if (typeof provided !== 'string' || provided.length === 0) return false;
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}
import { BanStore, normalizeIp } from './banStore';
import {
  ClientMessage,
  ServerMessage,
  PlayerState,
  PlayerStats,
  Position,
  WEAPONS,
  TOOLS,
  weaponDamage,
  RoundPhase,
  RoundSnapshot,
  RoundWinner,
  DEFAULT_ROUND_MINUTES,
  DEFAULT_RESPAWN_SECONDS,
  INTERMISSION_SECONDS,
  SPAWN_PROTECTION_SECONDS,
  FLAG_PICKUP_RADIUS,
  FLAG_BASE_GROUND_TOLERANCE,
  FLAG_DROPPED_GROUND_TOLERANCE,
  CAPTURE_ESCAPE_SECONDS,
  healedHp,
  VOXEL_AIR,
  BLUE_SPAWN_Z_MIN,
  BLUE_SPAWN_Z_MAX,
  RED_SPAWN_Z_MIN,
  RED_SPAWN_Z_MAX,
  SPAWN_X_RANGE,
  BLUE_FLAG_POS,
  RED_FLAG_POS,
  VOXEL_BUILT,
  VOXEL_MAX_DURABILITY,
  VOXEL_SHOT_DAMAGE,
  WORKSHOP_CENTERS,
  WORKSHOP_START_STOCK,
  WORKSHOP_CAPACITY,
  WORKSHOP_TRICKLE_PER_SECOND,
  WORKSHOP_TRICKLE_FLOOR,
  CAPTURE_BLOCK_REWARD,
  WORKSHOP_REACH,
  GROUND_LEVEL,
  jeepRoundDamage,
  MAX_BUILD_UP,
  gunStats,
  isOutOfWorld,
  WORLD_FLOOR_Y,
  isWorkshopProtectedCell,
  Workshops,
  JeepSnapshot,
  WORLD_HALF, WORLD_SIZE, applyWorldSize, DEFAULT_WORLD_SIZE, vehicleSpec, emplacementSpec, EMPLACEMENTS, BENCH_REACH, benchPosition, EmplacementKind,
  MANNED_EMPLACEMENTS, EMPLACEMENT_MOUNT_REACH, EMPLACEMENT_USE_REACH, EMPLACEMENT_PLACE_REACH,
  SUPPLY_CRATE_CAPACITY, SUPPLY_CRATE_DRAW, SPOTTING_POST_RADIUS, STARTING_BUILD_BLOCKS,
  SHELL_PACK_COST, SHELL_PACK_LIMIT, SHELL_PACK_ROUNDS, WRECK_LIFETIME_SECONDS, JEEP_IDLE_LIFETIME_SECONDS,
  emplacementAmmoCap, emplacementDismantleRefund, EMPLACEMENT_DISMANTLE_SECONDS,
  EMPLACEMENT_DISMANTLE_HOLD_GRACE,
  emplacementTeamLimit, emplacementLimitNote, AMMO_CACHE_RADIUS, EMPLACEMENT_MAX_FOOTPRINT_RADIUS, EMPLACEMENT_LABELS,
  EMPLACEMENT_FIRE_INTERVAL, EMPLACEMENT_ROUND_DAMAGE, EMPLACEMENT_MAX_PITCH, EMPLACEMENT_GUN_HEIGHT, emplacedShotDirection,
  emplacementMgSpread, roundStrikesBody,
  EMPLACEMENT_SHELL_GRAVITY, CANNON_BLAST_RADIUS, CANNON_BLAST_DAMAGE, MORTAR_BLAST_RADIUS, MORTAR_BLAST_DAMAGE,
  GRENADE_THROW_COOLDOWN_SECONDS, GRENADE_BOT_COOLDOWN_SECONDS,
  GRENADE_BOT_MIN_RANGE, GRENADE_BOT_MAX_RANGE, GRENADE_BOT_CLUSTER_RADIUS,
  GRENADE_LANDING_FUSE_SECONDS, GRENADE_BLAST_RADIUS, GRENADE_CRATER_POWER,
  GRENADE_GRAVITY, GRENADE_THROW_SPEED, MAX_LIVE_GRENADES,
  vehicleDamageTaken, clampVehicleAim, vehicleDirectHitDamage,
  INTEREST_RADIUS,
  DEV_MODE_BOTS_PER_TEAM,
  type Footprint, type EmplacementSpec, type EmplacementSnapshot, type BlueprintSlots, type BlueprintCounts, type SpotContact,
  type VehicleKind, type VehicleDamageSource, type VoxelChange,
} from '../shared/types';
import { rayVehicleDistance, surfaceGround, vehicleBlocksStep, vehicleClear, vehicleExitSpot, vehicleGround, vehicleRectsOverlap, type ClearanceBodies } from '../shared/vehiclePhysics';
import { fragThreat, shellThreat } from '../shared/incoming';
import { SpatialGrid } from '../shared/spatialIndex';
import { BLAST_MAX_STRETCH, CANNON_SHELL_SPEED, MORTAR_SHELL_SPEED, SHELL_IMPACT_SAMPLE, ballisticRange, ballisticVelocity, blastBuildHits, blastDistance, blastFalloff, blastVoxelHits, droppedShotImpact, grenadeThrowFlightSeconds, leadPoint, lobVelocity, mortarImpactPoint, shellHitsObstacle, shellStopsAt, type ShellObstacle } from '../shared/ballistics';
import { autoShellPack, gunNeedsAmmoCache, gunWantsShellPack } from '../shared/gunSupply';
import { botGrenadeThrow, botMayThrowGrenade, grenadeThrowClears, stepOfflineGrenades, type OfflineGrenade } from '../game/localGrenades';

export interface GameConnection {
  send(data: string): void;
  isOpen?: () => boolean;
  readyState?: number;
  /** Optional close hook — SSE connections use this to end the HTTP response. */
  close?(code?: number, reason?: string): void;
}

type BotJeepTask = {
  phase: 'approach' | 'drive' | 'reverse' | 'detour';
  jeepId: string | null;
  startedAt: number;
  lastProgressAt: number;
  lastPosition: Position;
  recoveries: number;
  recoveryUntil: number;
  detour: Position | null;
  nextSteeringAt: number;
  plannedSteering: number;
  plannedThrottle: number;
  /** Lateral lane (-1..1): the bot's own approach corridor. */
  lane: number;
  /** True once the flank run has reached its staging point near the stand. */
  staged: boolean;
};

/** Wire precision: 1 mm for lengths, 0.0001 rad (0.006 deg) for angles. */
const WIRE_LENGTH_SCALE = 1000;
const WIRE_ANGLE_SCALE = 10000;

/** Round one value to the wire precision; `-0` serialises as `0`. */
function wireNumber(value: number, scale: number): number {
  const rounded = Math.round(value * scale) / scale;
  return rounded === 0 ? 0 : rounded;
}

const BOT_JEEP_MAX_DRIVERS_PER_TEAM = 1;
const BOT_JEEP_HUMAN_PRIORITY_RADIUS = 24;
const BOT_JEEP_COOLDOWN = 25;
// A bot jeep takes its own flank lane instead of driving down the centre line.
// The straight garage-to-stand run crossed the middle of the map, which is
// exactly where both teams fight: half the driving seconds were spent with an
// enemy inside rifle range and only 63% of jeeps arrived. The flank ends at a
// staging point short of the stand, then the final leg goes in.
const BOT_JEEP_LANE_WIDTH = 85;
const BOT_JEEP_STAGE_DISTANCE = 115;
const BOT_JEEP_STAGE_REACH = 24;
const BOT_JEEP_FINAL_LANE = 20;
// How close to the enemy stand the assault jeep stops. The home line's wall
// spans about 26 m each side of the stand, so the jeep rolls in on a lane
// outside its end and drops the runner a few steps from the flag.
const BOT_JEEP_DISMOUNT_METRES = 55;
/** A bot tank detail. The offline Dev Mode match runs the same errand with the
 *  same numbers, so the dev server and the offline battle field one tank a side
 *  the same way. */
type BotTankTask = {
  phase: 'approach' | 'drive' | 'reverse' | 'detour';
  tankId: string | null;
  startedAt: number;
  /** When the driver took the wheel: the hull waits here for its gunner. */
  boardWaitAt: number;
  lastProgressAt: number;
  lastPosition: Position;
  recoveries: number;
  recoveryUntil: number;
  detour: Position | null;
  nextSteeringAt: number;
  plannedSteering: number;
  plannedThrottle: number;
  lane: number;
  staged: boolean;
};

/** The gunner's half of the detail: walk to the hull, take the cupola, fire. */
type BotTankGunnerTask = { tankId: string; startedAt: number };

// The tank errand's numbers, shared with the offline Dev Mode match
// (`BOT_TANK_*` in src/game/game.ts): a save starts after the opening minutes,
// the hull waits briefly for its gunner, and the errand gives up in bounded
// time. tests/tank.test.mjs pins the two files together.
const BOT_TANK_EARLIEST_SECONDS = 100;
const BOT_TANK_DRIVE_SECONDS = 150;
const BOT_TANK_ARRIVE_RADIUS = 60;
const BOT_TANK_WAIT_FOR_GUNNER_SECONDS = 12;
const BOT_TANK_GUNNER_APPROACH_SECONDS = 40;
const BOT_TANK_CANNON_RANGE = 85;
const BOT_TANK_COOLDOWN_SECONDS = 45;
const BOT_TANK_CREW_RADIUS = 140;
/** One bot lob considers a few bodies, not the whole field. */
const BOT_GRENADE_AIM_CANDIDATES = 4;

/** Route state a jeep and a tank errand share (lane and staging point). */
type BotRouteTask = { lane: number; staged: boolean };

const BOT_LOGISTICS_PER_TEAM = 2;
const BOT_LOGISTICS_CAPACITY = 12;
// Watermark the logistics bots keep the workshop stocked to. It has to cover
// the most expensive thing a bot buys on its own initiative: an emplacement
// (cannon, cost 90). Lower values starve emplacements; higher values waste
// mining trips on stock the bots cannot spend on their own.
const BOT_LOGISTICS_MIN_STOCK = 110;
const BOT_LOGISTICS_MINE_RADIUS = 8;
// How long a logistics bot may stand still on the way to its target before the
// task hands the body back to the bot AI (which can dig itself out), and how
// long the bot stays off supply duty so that recovery gets time to work.
const BOT_LOGISTICS_STUCK_SECONDS = 4;
const BOT_LOGISTICS_COOLDOWN = 10;

// Emplacement placement rules (Phase 4). Your own base may be fortified, but
// nothing goes near the enemy base, on the flag stand or on the workshop pad.
const EMPLACEMENT_ENEMY_BASE_RING = 40;
const EMPLACEMENT_OWN_FLAG_CLEARANCE = 10;
const EMPLACEMENT_WORKSHOP_CLEARANCE = 8;
const EMPLACEMENT_SEPARATION = 0.5;
/** Minimum gap between ghost validity replies for one player, in ms. */
const EMPLACEMENT_PREVIEW_INTERVAL = 90;
/** Slack allowed at the end of a shot ray. A solid further short of the target
 *  than this is cover and must stop the round; only float rounding at the
 *  endpoint is forgiven. */
const LOS_TOLERANCE = 0.1;
/** A client that stops reading is dropped instead of queueing state forever. */
const MAX_OUTBOUND_BUFFER_BYTES = 512 * 1024;

/** One shell in flight. Stepped on the server tick, drawn on the client from the
 *  same spawn point, velocity and gravity. */
interface ServerShell {
  id: string;
  kind: EmplacementKind;
  team: 'red' | 'blue';
  ownerId: string;
  position: Position;
  velocity: Position;
  /** Server clock when it left the barrel, for the flight timeout. */
  firedAt: number;
}

/** One server-owned frag in flight. It uses the same pure flight, bounce and
 *  blast module as Dev Mode, so the online and offline frags cannot drift. */
interface ServerGrenade extends OfflineGrenade {
  /** Player or bot id that threw it, for kill credit and damage attribution. */
  ownerId: string;
}

interface ServerJeep extends JeepSnapshot {
  throttle: number;
  steering: number;
  brake: boolean;
  lastInput: number;
  wreckUntil: number;
  /** Tank ammunition and the two independent mounted-weapon trains. A jeep
   *  initialises them to zero and never reads them. */
  cannonRounds: number;
  mgRounds: number;
  mgClips: number;
  lastCannonAt: number;
  lastMgAt: number;
  turretYaw: number;
  turretPitch: number;
  mgYaw: number;
  mgPitch: number;
  /** Server clock when the last occupant left (or the jeep was built). An
   *  empty jeep untouched for JEEP_IDLE_LIFETIME_SECONDS scuttles itself: it
   *  explodes into a wreck, which is towed once WRECK_LIFETIME_SECONDS is up. */
  idleSince: number;
}

const BOT_AMMO_STOCK_FLOOR = 25;

/** The bot count the host asked for.
 *
 *  `Number(process.env.SERVER_BOT_COUNT ?? 20)` turns an empty value into 0,
 *  which silently stops every backfill and every spectator stand-in. A broken
 *  or missing value means the default 20 (the Dev Mode roster). */
export function botCountFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.SERVER_BOT_COUNT;
  if (raw === undefined || String(raw).trim() === '') return DEV_MODE_BOTS_PER_TEAM;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : DEV_MODE_BOTS_PER_TEAM;
}

export class ServerGame {
  private players: Map<string, ServerPlayer> = new Map();
  /** Scratch list for jeepClear; vehicleClear consumes it synchronously. */
  private clearancePlayers: ServerPlayer[] = [];
  private world: ServerWorld;
  private connections: Map<string, WebSocket | GameConnection> = new Map();
  private scores = { red: 0, blue: 0 };
  private captures = { red: 0, blue: 0 };
  /** Enemy-flag pickups per team, per round: a steal that never finished. First
   *  tiebreak step after captures, so a round where one side crossed the map
   *  and touched the flag is not scored as a 0:0 draw. */
  private flagTouches = { red: 0, blue: 0 };
  /** Live carry tracking per team (both flags can be on the move at once). */
  private activeCarries = new Map<'blue' | 'red', CarryTelemetry>();
  private closedCarries: CarryTelemetry[] = [];
  /** Last 20 finished rounds, newest last: what the balance probes read. */
  roundTelemetryHistory: RoundTelemetry[] = [];
  /** Own dropped flag walked back home by a teammate, per round. Second
   *  tiebreak step: defence that actually recovered the flag counts. Automatic
   *  returns (the drop timer) are not a team action and are not counted. */
  private flagReturns = { red: 0, blue: 0 };
  /** Kills this round. `scores` is the running match total, so it cannot be the
   *  last tiebreak step: using it would let an earlier round decide this one. */
  private roundKills = { red: 0, blue: 0 };

  // ---------------- Rounds ----------------
  // A round is a fixed-length window of CTF. When the clock runs out the round
  // is decided by captures, then by flag touches, then by flag returns, then by
  // kills; only a round level on all four is a draw. Everything resets during a
  // short intermission and the next round starts. Rounds are long on purpose:
  // the arena is 512m wide and a flag run crosses ~280m, so shorter rounds
  // would mostly be travel.
  private roundSeconds: number = Math.max(
    60,
    (Number(process.env.ROUND_MINUTES) || DEFAULT_ROUND_MINUTES) * 60,
  );
  /** Seconds a dead player (or bot) waits before the server respawns them.
   *  Hosts set `RESPAWN_SECONDS` (or `respawnSeconds` in server-settings.json);
   *  it is read once at construction so a value cannot change mid-match and
   *  leave the HUD countdown disagreeing with the server's clock. */
  private readonly respawnSeconds = Math.max(
    0,
    Math.min(120, envNumber('RESPAWN_SECONDS', DEFAULT_RESPAWN_SECONDS)),
  );
  private roundNumber: number = 1;
  private roundPhase: RoundPhase = 'live';
  private roundTimeLeft: number = this.roundSeconds;
  private intermissionTimeLeft: number = 0;
  private roundWins = { red: 0, blue: 0 };
  /** Throttles the periodic roundUpdate broadcast to ~1Hz. */
  private roundSyncAccumulator: number = 0;

  // ---------------- Spawn protection & regeneration ----------------
  /** world.serverTime at which each player's spawn shield expires. */
  private spawnProtectedUntil = new Map<string, number>();
  /** Fresh flag carriers are briefly invulnerable so a grab at the enemy stand
   *  is not an automatic death: telemetry showed most carrier deaths within a
   *  few seconds of the pickup, at 0-10% of the return route. */
  private carrierEscapeUntil = new Map<string, number>();
  /** Seconds of that window. `CAPTURE_ESCAPE_SECONDS=0` turns it off, which is
   *  how scripts/ctf-sim.mjs measures the before/after of this rule. */
  carrierEscapeSeconds = envNumber('CAPTURE_ESCAPE_SECONDS', CAPTURE_ESCAPE_SECONDS);
  /** world.serverTime of each player's last damage (drives regen delay). */
  private lastDamagedAt = new Map<string, number>();
  /** Last integer HP broadcast, so regen syncs at ~1-2Hz instead of 20Hz. */
  private lastHpBroadcast = new Map<string, number>();

  /** Per-combatant kill/death/capture tallies for the Tab scoreboard. */
  private playerStats: Map<string, PlayerStats> = new Map();
  /** Opaque per-connection tokens for the HTTP/SSE transport. A WebSocket
   *  frame is already bound to its socket; a POSTed message was not, so it
   *  used to trust a client-supplied playerId (anyone could act as anyone). */
  private sessionTokens: Map<string, string> = new Map();
  private lastShootTime: Map<string, number> = new Map();
  private lastToolTime: Map<string, number> = new Map();
  private inventories: Map<string, number> = new Map();
  /** Public servers can keep the spectator camera for admins: a player flying
   *  it sees the whole map and every enemy position, which is a cheat when the
   *  server is open to strangers. SERVER_ADMIN_ONLY_SPECTATE=1 turns it off. */
  /** The spectator camera is available on every server; the old admin-only
   *  env switch is ignored so no deployment can lock players out of it. */
  private readonly spectatorsAllowed = true;

  /** Dev Mode's server-side sandbox flag (`SERVER_DEV_MODE=1`): like the
   *  offline Dev Mode match, a player may bank the spawn block stack at the
   *  workshop, so the shop can be funded without a mining trip. Off by default:
   *  a public server keeps the mined-only rule. */
  private readonly devMode = process.env.SERVER_DEV_MODE === '1'
    || process.env.SERVER_DEV_MODE === 'true';

  /** Build blocks a human spawns with: SERVER_STARTING_BLOCKS, else the default. */
  private static startingBlocks(): number {
    const raw = Number(process.env.SERVER_STARTING_BLOCKS);
    return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : STARTING_BUILD_BLOCKS;
  }
  /** Build blocks a human gets back on respawn (and at a round restart):
   *  SERVER_RESPAWN_BLOCKS when set (0 = respawn empty-handed), otherwise the
   *  spawn budget, so a host that never touches it keeps the old behaviour. */
  private static respawnBlocks(): number {
    const raw = process.env.SERVER_RESPAWN_BLOCKS;
    if (raw === undefined || raw.trim() === '') return ServerGame.startingBlocks();
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : ServerGame.startingBlocks();
  }
  /** Natural blocks carried for deposit (and optionally ordinary building). */
  private depositableBlocks = new Map<string, number>();
  private joinedPlayers = new Set<string>();
  private workshopStock = { red: WORKSHOP_START_STOCK, blue: WORKSHOP_START_STOCK };
  /** Unpaid fractions of the HQ trickle, per team: 0.4 blocks/s must pay one
   *  block every 2.5s rather than rounding to nothing each tick. */
  private workshopTrickle = { red: 0, blue: 0 };
  /** Blocks per second a workshop earns while a round is live. Hosts can tune
   *  it with `WORKSHOP_INCOME_PER_SECOND`; tests that assert exact stock switch
   *  it off with 0 so the trickle cannot move the numbers under them. */
  workshopIncomeRate = envNumber('WORKSHOP_INCOME_PER_SECOND', WORKSHOP_TRICKLE_PER_SECOND);
  /** Crafted-but-unplaced blueprints the player carries. Consumed on placement,
   *  cleared on round reset with no refund — they are spent supply, like a
   *  bought jeep that rolled off the shop floor. */
  private craftedBlueprints = new Map<string, BlueprintSlots>();
  private jeeps = new Map<string, ServerJeep>();
  private jeepSequence = 0;
  private emplacements = new Map<string, EmplacementSnapshot>();
  /** Structures indexed by map cell, for nearby-build and blast queries. */
  private readonly emplacementGrid = new SpatialGrid<string, EmplacementSnapshot>(16);
  /** Bodies indexed by map cell, rebuilt each tick after vehicles move. */
  private readonly playerGrid = new SpatialGrid<string, ServerPlayer>(16);
  /** True only while the current tick's body grid matches this tick's positions. */
  private playerGridFresh = false;
  /** Server clock when each wrecked build stops smoking and leaves the map. */
  private emplacementWreckUntil = new Map<string, number>();
  private emplacementSequence = 0;
  private emplacementPreviewAt = new Map<string, number>();
  /** Server clock of the last refused block placement, per player, so a held
   *  button on a bad spot cannot flood the HUD with the same sentence. */
  private buildRefusalAt = new Map<string, number>();
  /** Last round fired per emplacement, on the server clock. */
  private emplacementFireAt = new Map<string, number>();
  /** Dismantles in progress, one per player: which build, and when it drops. */
  private dismantles = new Map<string, { emplacementId: string; endsAt: number; lastHoldAt: number }>();
  private shells = new Map<string, ServerShell>();
  private shellSequence = 0;
  /** Live server-owned frags, stepped by the shared Dev Mode grenade module. */
  private grenades: ServerGrenade[] = [];
  private grenadeSequence = 0;
  private emplacementSync = 0;
  /** Throttles spotting reports to 4Hz; markers are HUD hints, not physics. */
  private spotSync = 0;
  /** Whether each team had a live spotting post on the last report, so the
   *  frame that clears stale markers is sent exactly once. */
  private spotHadPost = { red: false, blue: false };
  private jeepSync = 0;
  private botJeepTasks = new Map<string, BotJeepTask>();
  /** Bots riding shotgun, so the foot AI leaves their body to the jeep. */
  private botRideTasks = new Map<string, { jeepId: string; since: number }>();
  private botJeepCooldown = new Map<string, number>();
  private botJeepVehicleCooldown = new Map<string, number>();
  /** One tank detail a side: a driver and an MG gunner, as in Dev Mode. */
  private botTankTasks = new Map<string, BotTankTask>();
  private botTankGunners = new Map<string, BotTankGunnerTask>();
  private botTankCooldown = new Map<string, number>();
  private botLogisticsTasks = new Map<string, {
    target: Position | null;
    phase: 'gather' | 'return';
    nextMineAt: number;
    still: number;
    anchorX: number;
    anchorZ: number;
  }>();
  /** Bots that just lost a supply task to being stuck; no new task until then. */
  private botLogisticsCooldown = new Map<string, number>();
  /** Columns a miner has already skimmed this round. Re-mining one digs a
   *  shaft one block at a time, and a shaft is where a body falls in and stays,
   *  so the second layer of a column is never taken. */
  private botSkimmedColumns = new Set<string>();
  /** Cumulative diagnostics used by the headless match measurement. */
  readonly botJeepStats = { built: 0, entered: 0, arrived: 0, damagedExits: 0, recoveries: 0, abandoned: 0, humanYields: 0, passengerRides: 0 };
  readonly botTankStats = { built: 0, crewed: 0, arrived: 0, abandoned: 0, cannonShots: 0, mgShots: 0 };
  /** Bot rifle and SMG fire, for shooting tuning: what was shot at, from how
   *  far, and what the round hit. Counted in `botShoot`, the one place every
   *  bot shot passes through. */
  readonly botShotStats = {
    shots: 0,
    bodyHits: 0,
    headshots: 0,
    vehicleHits: 0,
    structureHits: 0,
    wallHits: 0,
    misses: 0,
    rangeSum: 0,
    hitRangeSum: 0,
    rangeBuckets: {} as Record<string, { shots: number; hits: number }>,
  };

  private jeepSnapshots(): JeepSnapshot[] {
    return [...this.jeeps.values()].map((jeep) => {
      const { id, kind, team, position, yaw, speed, hp, driverId, passengerId, wreck, idleSince } = jeep;
      const spec = vehicleSpec(kind);
      return {
        id, kind, team, position: { ...position }, yaw, speed, hp, driverId, passengerId, wreck,
        ...(spec.cannon || spec.mg ? {
          cannonRounds: jeep.cannonRounds,
          mgRounds: jeep.mgRounds,
          mgClips: jeep.mgClips,
          turretYaw: jeep.turretYaw,
          turretPitch: jeep.turretPitch,
          mgYaw: jeep.mgYaw,
          mgPitch: jeep.mgPitch,
        } : {}),
        // The idle clock rides along so a client can warn before the scuttle;
        // it only runs while both seats are empty.
        idleRemaining: wreck || driverId || passengerId
          ? null
          : Math.max(0, JEEP_IDLE_LIFETIME_SECONDS - (this.world.serverTime - idleSince)),
      };
    });
  }

  private broadcastJeeps(): void {
    this.broadcast({ type: 'jeepsUpdated', jeeps: this.jeepSnapshots() });
  }

  private emplacementSnapshots(): EmplacementSnapshot[] {
    return [...this.emplacements.values()].map(e => ({
      ...e,
      position: { ...e.position },
      wreck: Boolean(e.wreck),
    }));
  }

  private broadcastEmplacements(): void {
    // Structures are not interest-filtered like bodies. This message replaces
    // the client's whole list, and there is no re-sync when one comes into
    // range, so a filtered list made a build invisible until some unrelated
    // change happened nearby. There are only a handful per team, so the saving
    // was not worth hiding a structure the client had already been told about.
    this.broadcast({ type: 'emplacementsUpdated', emplacements: this.emplacementSnapshots() });
  }

  /** Enemy contacts for each team that owns a live spotting post. Only that
   *  team receives the positions, so a tower spots for its own side and the
   *  other team never gets a free radar. When a team's last post goes down one
   *  empty report clears its markers instead of leaving them on the HUD. */
  private broadcastSpotReports(): void {
    const posts: Record<'red' | 'blue', EmplacementSnapshot[]> = { red: [], blue: [] };
    for (const emplacement of this.emplacements.values()) {
      if (emplacement.kind === 'spottingPost' && !emplacement.wreck) posts[emplacement.team].push(emplacement);
    }
    const hasPost = { red: posts.red.length > 0, blue: posts.blue.length > 0 };

    for (const [id, player] of this.players) {
      if (!this.isRosterBody(id, player) || player instanceof ServerBot || player.isDead || player.isSpectating) continue;
      if (!hasPost[player.team]) {
        if (this.spotHadPost[player.team]) this.sendToPlayer(id, { type: 'spotReport', contacts: [] });
        continue;
      }
      const contacts: SpotContact[] = [];
      for (const [otherId, other] of this.players) {
        if (!this.isRosterBody(otherId, other) || other.team === player.team || other.isDead || other.isSpectating) continue;
        const seen = posts[player.team].some((post) =>
          Math.hypot(other.position.x - post.position.x, other.position.z - post.position.z) <= SPOTTING_POST_RADIUS);
        if (seen) contacts.push({ id: other.id, team: other.team, position: { ...other.position } });
      }
      this.sendToPlayer(id, { type: 'spotReport', contacts });
    }
    this.spotHadPost = hasPost;
  }

  private emplacementMessage(playerId: string, message: string): void {
    this.sendToPlayer(playerId, { type: 'emplacementMessage', message });
  }

  /**
   * Place player-built hardware from a blueprint. The server owns every rule:
   * where it may stand, whether the ground fits, and what it costs. Nothing is
   * charged unless the build is accepted, so a rejected ghost costs nothing.
   */
  private emplacementSpotVerdict(
    playerId: string, kind: unknown, position: unknown, yaw: unknown,
  ): { ok: true; spec: EmplacementSpec; spot: Position; rotation: number } | { ok: false; reason: string } {
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating || this.roundPhase !== 'live') return { ok: false, reason: 'Cannot build right now' };
    if (typeof kind !== 'string' || !isVec3(position)) return { ok: false, reason: 'Bad blueprint' };
    const spec = emplacementSpec(kind);
    if (!spec) return { ok: false, reason: 'Unknown blueprint' };
    // The ammo cache is a beta rule: standard servers never see the kind.
    if (spec.kind === 'ammoCache' && !this.betaDev) return { ok: false, reason: 'Unknown blueprint' };

    const extent = Math.hypot(spec.halfWidth, spec.halfLength);
    if (Math.abs(position.x) > WORLD_HALF - extent - 1 || Math.abs(position.z) > WORLD_HALF - extent - 1) {
      return { ok: false, reason: 'Outside the map' };
    }

    const ownFlag = player.team === 'blue' ? BLUE_FLAG_POS : RED_FLAG_POS;
    const enemyFlag = player.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    if (Math.hypot(position.x - enemyFlag.x, position.z - enemyFlag.z) < EMPLACEMENT_ENEMY_BASE_RING) {
      return { ok: false, reason: 'Too close to the enemy base' };
    }
    if (Math.hypot(position.x - ownFlag.x, position.z - ownFlag.z) < EMPLACEMENT_OWN_FLAG_CLEARANCE) {
      return { ok: false, reason: 'Too close to your flag stand' };
    }
    const workshop = this.getWorkshops()[player.team].position;
    if (Math.hypot(position.x - workshop.x, position.z - workshop.z) < EMPLACEMENT_WORKSHOP_CLEARANCE) {
      return { ok: false, reason: 'Keep the workshop pad clear' };
    }

    // Snap to the ground the server sees, never to the client's y.
    const ground = surfaceGround(this.world, position.x, position.z, position.y);
    if (ground === null) return { ok: false, reason: 'Needs flat, solid ground' };
    const spot = { x: position.x, y: ground, z: position.z };
    const rotation = typeof yaw === 'number' && Number.isFinite(yaw) ? yaw : 0;

    if (!this.jeepClear(spot, rotation, spec)) return { ok: false, reason: 'No room there' };
    const padded = { ...spec, halfWidth: spec.halfWidth + EMPLACEMENT_SEPARATION, halfLength: spec.halfLength + EMPLACEMENT_SEPARATION };
    // An overlapping build's centre is within the two corner radii of this
    // spot, so the circle sees every neighbour the exact overlap test needs.
    const searchRadius = Math.hypot(padded.halfWidth, padded.halfLength) + EMPLACEMENT_MAX_FOOTPRINT_RADIUS;
    for (const other of this.emplacementGrid.query(spot.x, spot.z, searchRadius)) {
      if (other.wreck) continue;
      const otherSpec = emplacementSpec(other.kind) ?? spec;
      if (Math.abs(other.position.y - ground) >= (spec.height + otherSpec.height) / 2) continue;
      if (vehicleRectsOverlap(spot.x, spot.z, rotation, padded, other.position.x, other.position.z, other.yaw, otherSpec)) {
        return { ok: false, reason: 'Too close to another emplacement' };
      }
    }

    const limit = emplacementTeamLimit(spec.kind, this.betaDev);
    const built = this.builtCount(player.team, spec.kind);
    // Same sentence the bench refuses with: the ghost says how full the team is
    // and what frees a slot, instead of a bare "limit reached".
    if (built >= limit) {
      return { ok: false, reason: emplacementLimitNote(spec.kind, built, limit) };
    }

    return { ok: true, spec, spot, rotation };
  }

  private emplacementVerdict(
    playerId: string, kind: unknown, position: unknown, yaw: unknown, slot: unknown,
  ): { ok: true; spec: EmplacementSpec; spot: Position; rotation: number; slot: number } | { ok: false; reason: string } {
    const spotVerdict = this.emplacementSpotVerdict(playerId, kind, position, yaw);
    if (!spotVerdict.ok) return spotVerdict;

    // Placement consumes a crafted blueprint (one charge in the bench) instead
    // of drawing from the team stockpile directly. The bench is the only place
    // supply turns into deployment rights.
    if (!this.validSlot(slot)) return { ok: false, reason: 'No blueprint in that slot' };
    if (!this.hasBlueprint(playerId, slot, spotVerdict.spec.kind)) {
      return { ok: false, reason: 'No blueprint in that slot' };
    }

    return { ...spotVerdict, ok: true, slot };
  }

  private placeEmplacement(playerId: string, kind: unknown, position: unknown, yaw: unknown, slot: unknown): void {
    const player = this.players.get(playerId);
    if (!player) return;
    const verdict = this.emplacementVerdict(playerId, kind, position, yaw, slot);
    if (!verdict.ok) return this.emplacementMessage(playerId, verdict.reason);
    if (Math.hypot(verdict.spot.x - player.position.x, verdict.spot.z - player.position.z) > EMPLACEMENT_PLACE_REACH) {
      return this.emplacementMessage(playerId, 'Too far away — walk closer');
    }

    this.consumeBlueprint(playerId, verdict.slot);
    this.createEmplacement(player.team, verdict.spec, verdict.spot, verdict.rotation);
    this.broadcastBlueprints(playerId);
    this.broadcastWorkshops();
    // The cache is a one-shot resupply: every friendly gun in range is topped
    // up the moment the crate lands, then it sits as ordinary hardware.
    if (verdict.spec.kind === 'ammoCache') {
      const rearmed = this.rearmTeamGuns(player.team, verdict.spot);
      this.emplacementMessage(playerId, rearmed > 0
        ? `Ammo cache resupplied ${rearmed} structure${rearmed === 1 ? '' : 's'}`
        : 'Ammo cache placed — no friendly guns in range');
    }
  }

  /** Beta ammo cache: refill each friendly gun within AMMO_CACHE_RADIUS to its
   *  belt cap and report how many builds took rounds. */
  private rearmTeamGuns(team: 'red' | 'blue', at: Position): number {
    let rearmed = 0;
    for (const emplacement of this.emplacementGrid.query(at.x, at.z, AMMO_CACHE_RADIUS)) {
      if (emplacement.wreck || emplacement.team !== team) continue;
      if (!MANNED_EMPLACEMENTS.includes(emplacement.kind)) continue;
      if (Math.hypot(emplacement.position.x - at.x, emplacement.position.z - at.z) > AMMO_CACHE_RADIUS) continue;
      const cap = emplacementAmmoCap(emplacement.kind);
      if (emplacement.ammo >= cap) continue;
      emplacement.ammo = cap;
      rearmed++;
    }
    if (rearmed > 0) this.broadcastEmplacements();
    return rearmed;
  }

  private createEmplacement(team: 'red' | 'blue', spec: EmplacementSpec, spot: Position, rotation: number): EmplacementSnapshot {
    const emplacement: EmplacementSnapshot = {
      id: `emp_${++this.emplacementSequence}`,
      kind: spec.kind,
      team,
      position: spot,
      yaw: rotation,
      hp: spec.maxHp,
      ammo: spec.ammo,
      stock: 0,
      baseYaw: rotation,
      gunnerId: null,
      wreck: false,
    };
    this.emplacements.set(emplacement.id, emplacement);
    this.emplacementGrid.set(emplacement.id, emplacement.position.x, emplacement.position.z, emplacement);
    this.broadcastEmplacements();
    // A crafted blueprint is the player's own purchase: a build landing after
    // the fact — a bot's, a teammate's — never takes it out of their slot. The
    // team limit refuses the placement (and says so in the spot verdict) until
    // one of the builds is gone, and the bench's return refunds it whenever the
    // holder wants the blocks back.
    return emplacement;
  }

  /** Add blocks to a team's workshop, capped by its capacity, and sync the HUD.
   *  Refunds, the HQ trickle and the capture reward all come through here, so no
   *  credit path can overflow the workshop. Returns what actually fit. */
  private creditWorkshop(team: 'red' | 'blue', blocks: number): number {
    // Stock above capacity (an admin or an old round) must not make a refund
    // negative: the workshop simply has no room and returns nothing.
    const refund = Math.max(0, Math.min(blocks, WORKSHOP_CAPACITY - this.workshopStock[team]));
    this.workshopStock[team] += refund;
    this.broadcastWorkshops();
    return refund;
  }

  /**
   * Tear down a friendly build and return what it cost to the team stock. A
   * misplaced nest used to be permanent — only enemy fire could clear it — so
   * one wrong click taxed the team's blocks for the whole round.
   */
  private dismantleEmplacement(playerId: string, emplacementId: unknown): void {
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating || this.roundPhase !== 'live' || typeof emplacementId !== 'string') return;
    if (this.jeepOf(playerId) || this.gunnerEmplacement(playerId)) return;
    const emplacement = this.emplacements.get(emplacementId);
    if (!emplacement || emplacement.wreck) return;
    if (emplacement.team !== player.team) return this.emplacementMessage(playerId, 'Only your own team builds can be dismantled');
    // A crewed build is not refused: removeEmplacement puts the occupant out
    // through the same safe exit a wrecked build uses, so a bot parked on a
    // misplaced nest cannot make it permanent.
    const spec = emplacementSpec(emplacement.kind);
    if (!spec) return;
    const distance = Math.hypot(
      player.position.x - emplacement.position.x,
      player.position.y - emplacement.position.y,
      player.position.z - emplacement.position.z,
    );
    if (distance > EMPLACEMENT_USE_REACH) return this.emplacementMessage(playerId, 'Walk up to the build to dismantle it');

    // Tearing a build down is hands-on work: five seconds standing at it, traced
    // by the HUD bar, before the blocks come back. An instant keypress made a
    // misplaced nest free to undo and impossible to punish.
    // Holding X is the work: every message is a hold refresh. A repeat that
    // arrives after a gap means the player let go and pressed again, so the
    // five seconds start over instead of resuming.
    const now = this.world.serverTime;
    const pending = this.dismantles.get(playerId);
    if (pending?.emplacementId === emplacement.id) {
      if (now - pending.lastHoldAt > EMPLACEMENT_DISMANTLE_HOLD_GRACE) {
        pending.endsAt = now + EMPLACEMENT_DISMANTLE_SECONDS;
      }
      pending.lastHoldAt = now;
      return;
    }
    this.dismantles.set(playerId, {
      emplacementId: emplacement.id,
      endsAt: now + EMPLACEMENT_DISMANTLE_SECONDS,
      lastHoldAt: now,
    });
  }

  /** X released: drop the work immediately. The HUD bar is client-side, but the
   *  server's timer is the one that pays out, so both have to stop. */
  private cancelDismantle(playerId: string): void {
    this.dismantles.delete(playerId);
  }

  /** The build's cost comes back less the rounds it has already fired, plus
   *  anything a supply crate held. Without that deduction a drained gun could
   *  be torn down and rebuilt for full value, refilling its belt for free. */
  private completeDismantle(playerId: string, emplacement: EmplacementSnapshot): void {
    const player = this.players.get(playerId);
    const spec = emplacementSpec(emplacement.kind);
    if (!player || !spec) return;
    const refund = this.creditWorkshop(
      player.team,
      emplacementDismantleRefund(spec, emplacement.ammo, emplacement.stock, emplacement.hp),
    );
    this.removeEmplacement(emplacement);
    const label = emplacement.kind === 'mgNest' ? 'MG nest' : emplacement.kind;
    this.emplacementMessage(
      playerId,
      refund > 0 ? `Dismantled ${label} (+${refund} blocks)` : `Dismantled ${label} (workshop full)`,
    );
  }

  /** Finish or drop every dismantle a player started with X. The work counts
   *  only while they stand at the build: walking off, dying, boarding a vehicle
   *  or losing the build cancels it, and nothing is refunded. */
  private updateDismantles(): void {
    if (this.dismantles.size === 0) return;
    const now = this.world.serverTime;
    for (const [playerId, pending] of [...this.dismantles]) {
      const player = this.players.get(playerId);
      const emplacement = this.emplacements.get(pending.emplacementId);
      if (!player || player.isDead || player.isSpectating || this.jeepOf(playerId)
        || this.gunnerEmplacement(playerId)
        || !emplacement || emplacement.wreck || emplacement.team !== player.team) {
        this.dismantles.delete(playerId);
        continue;
      }
      const distance = Math.hypot(
        player.position.x - emplacement.position.x,
        player.position.y - emplacement.position.y,
        player.position.z - emplacement.position.z,
      );
      if (distance > EMPLACEMENT_USE_REACH) {
        this.dismantles.delete(playerId);
        this.emplacementMessage(playerId, 'Step back to the build to dismantle it');
        continue;
      }
      // Letting go of X resets the work: the player has to hold it again.
      if (now - pending.lastHoldAt > EMPLACEMENT_DISMANTLE_HOLD_GRACE) {
        this.dismantles.delete(playerId);
        this.emplacementMessage(playerId, 'Hold X to keep dismantling');
        continue;
      }
      if (now < pending.endsAt) continue;
      this.dismantles.delete(playerId);
      this.completeDismantle(playerId, emplacement);
    }
  }

  /**
   * Hardware a team can still pay for and place. The bot AI picks from this
   * list so a squad fields the whole blueprint catalogue instead of stacking
   * nests: cost and team limits stay server rules, merely read by the AI.
   */
  private botEmplacementOptions(
    team: 'red' | 'blue',
    // A supply trip needs the kind the squad wants, not only what it can pay
    // for now: the price is the trip's target, so it must not filter the list.
    ignoreStock = false,
  ): Array<{ kind: string; standing: number }> {
    const options: Array<{ kind: string; standing: number }> = [];
    // A supply crate and a spotting post only work for a human: bots never
    // draw from a crate, and the post marks enemies on the team HUD, which
    // only reaches human clients. On a bot-only team that stock belongs to
    // guns and the beta ammo cache instead.
    const hasHuman = this.teamHasHuman(team);
    const cacheWanted = this.botAmmoCacheNeeded(team);
    for (const kind of Object.keys(EMPLACEMENTS) as EmplacementKind[]) {
      const spec = EMPLACEMENTS[kind];
      if ((kind === 'supplyCrate' || kind === 'spottingPost') && !hasHuman) continue;
      // Bots only place the beta cache when a gun is low and no cache covers it.
      if (kind === 'ammoCache' && !cacheWanted) continue;
      if (!ignoreStock && this.workshopStock[team] < spec.cost) continue;
      const standing = this.botEmplacementStanding(team, kind);
      if (standing >= emplacementTeamLimit(kind, this.betaDev)) continue;
      options.push({ kind, standing });
    }
    return options;
  }

  /** A human who is on this team and can use its support builds. A spectator
   *  is watching instead of playing, so it does not count. */
  private teamHasHuman(team: 'red' | 'blue'): boolean {
    for (const player of this.players.values()) {
      if (player.team !== team || player instanceof ServerBot || player.isSpectating) continue;
      return true;
    }
    return false;
  }

  /** True when a friendly gun within a cache's reach is covered by a standing
   *  friendly cache. */
  private ammoCacheCovers(gun: EmplacementSnapshot): boolean {
    for (const other of this.emplacements.values()) {
      if (other.wreck || other.team !== gun.team || other.kind !== 'ammoCache') continue;
      if (Math.hypot(other.position.x - gun.position.x, other.position.z - gun.position.z) <= AMMO_CACHE_RADIUS) return true;
    }
    return false;
  }

  /** True when any friendly gun is low enough that a beta ammo cache pays for
   *  itself and no standing cache already refills it. */
  private botAmmoCacheNeeded(team: 'red' | 'blue'): boolean {
    if (!this.betaDev) return false;
    for (const emplacement of this.emplacements.values()) {
      if (emplacement.wreck || emplacement.team !== team) continue;
      if (!gunNeedsAmmoCache(emplacement.kind, emplacement.ammo)) continue;
      if (!this.ammoCacheCovers(emplacement)) return true;
    }
    return false;
  }

  /** Position of the nearest friendly gun a beta ammo cache would refill. */
  private botAmmoCacheTarget(team: 'red' | 'blue', from: Position): Position | null {
    if (!this.betaDev) return null;
    let best: Position | null = null;
    let bestDist = Infinity;
    for (const emplacement of this.emplacements.values()) {
      if (emplacement.wreck || emplacement.team !== team) continue;
      if (!gunNeedsAmmoCache(emplacement.kind, emplacement.ammo)) continue;
      if (this.ammoCacheCovers(emplacement)) continue;
      const d = Math.hypot(emplacement.position.x - from.x, emplacement.position.z - from.z);
      if (d < bestDist) {
        bestDist = d;
        const { x, y, z } = emplacement.position;
        best = { x, y, z };
      }
    }
    return best;
  }

  private botEmplacementStanding(team: 'red' | 'blue', kind: EmplacementKind): number {
    let standing = 0;
    for (const emplacement of this.emplacements.values()) {
      if (!emplacement.wreck && emplacement.team === team && emplacement.kind === kind) standing++;
    }
    return standing;
  }

  /** Slot check that ignores stock: mining raises the stock but cannot free a
   *  team-limit slot, so a base engineer needs to tell the two stalls apart. */
  private botEmplacementSlotFree(team: 'red' | 'blue', kind: string): boolean {
    if (!emplacementSpec(kind)) return false;
    const emplacementKind = kind as EmplacementKind;
    return this.botEmplacementStanding(team, emplacementKind) <
      emplacementTeamLimit(emplacementKind, this.betaDev);
  }

  /** Bots skip the bench but not the bill: a bot build pays the team stock
   *  directly, through the same placement rules a player's ghost is judged by. */
  private botPlaceEmplacement(bot: ServerBot, kind: unknown, position: unknown, yaw: unknown): boolean {
    if (typeof kind !== 'string') return false;
    const spec = emplacementSpec(kind);
    if (!spec) return false;
    const verdict = this.emplacementSpotVerdict(bot.id, kind, position, yaw);
    if (!verdict.ok) return false;
    if (this.workshopStock[bot.team] < spec.cost) return false;
    // A squad saving for its tank holds that price back, as Dev Mode's shop
    // turn does, so an emplacement cannot spend the reserve. The first cannon
    // and the first mortar are exempt: with the reserve held, the bench never
    // reached their price and a whole round passed with no heavy gun at all
    // (measured: 7 minutes, 0 cannon attempts). A team still fields one of
    // each, and the tank keeps the rest.
    const heavyGun = kind === 'cannon' || kind === 'mortar';
    const firstOfKind = heavyGun
      && this.botEmplacementStanding(bot.team, kind as EmplacementKind) === 0;
    if (!firstOfKind && this.botTankWanted(bot.team)
      && this.workshopStock[bot.team] - spec.cost < vehicleSpec('tank').cost) return false;
    this.workshopStock[bot.team] -= spec.cost;
    this.createEmplacement(bot.team, verdict.spec, verdict.spot, verdict.rotation);
    // A player's placement refills the guns as it lands; a bot's cache must
    // do the same or the 100 blocks buy nothing.
    if (spec.kind === 'ammoCache') this.rearmTeamGuns(bot.team, verdict.spot);
    this.broadcastWorkshops();
    return true;
  }

  /** Ammo issue for a dry bot: one magazine at the bench price, paid from
   *  team stock. Bots are issued at the armoury rather than walking back to the
   *  bench, but the purchase still leaves a build budget in the stockpile, so
   *  mining keeps paying for ammo and a team that stops mining runs dry. */
  private botBuyAmmo(bot: ServerPlayer): boolean {
    if (this.roundPhase !== 'live' || bot.isDead) return false;
    const stats = gunStats(bot.equipment);
    if (!stats || bot.reserveAmmo > 0) return false;
    // Leave the engineers their budget: bots only dip in above this floor.
    if (this.workshopStock[bot.team] < stats.ammoCost + BOT_AMMO_STOCK_FLOOR) return false;
    this.workshopStock[bot.team] -= stats.ammoCost;
    bot.reserveAmmo = stats.magazineSize;
    this.broadcastWorkshops();
    return true;
  }

  /** Consume one crafted blueprint slot. Called only on a successful
   *  placement — the verdict already asserts the slot holds that kind. */
  private consumeBlueprint(playerId: string, slot: number): void {
    const slots = this.craftedBlueprints.get(playerId);
    if (!slots || slots[slot] === null) return;
    slots[slot] = null;
    this.broadcastBlueprints(playerId);
  }

  /** True when the player holds that kind in the requested slot. */
  private hasBlueprint(playerId: string, slot: number, kind: string): boolean {
    const slots = this.craftedBlueprints.get(playerId);
    return Boolean(slots && slots[slot] === kind);
  }

  /** Hand one slot's blueprint back for its full cost and free the slot. The
   *  bench charged the whole cost up front, so the refund is the whole cost too
   *  (capped by the workshop, like every other credit). Null for an empty slot. */
  private giveBackBlueprint(playerId: string, slot: number): { kind: EmplacementKind; refund: number } | null {
    const player = this.players.get(playerId);
    const slots = this.craftedBlueprints.get(playerId);
    const kind = slots?.[slot];
    if (!player || !slots || !kind) return null;
    const refund = this.creditWorkshop(player.team, emplacementSpec(kind)?.cost ?? 0);
    slots[slot] = null;
    this.broadcastBlueprints(playerId);
    return { kind, refund };
  }

  /** "(+N blocks)" or "(workshop full)" for a credit that returned nothing. */
  private static blocksNote(blocks: number): string {
    return blocks > 0 ? `+${blocks} blocks` : 'workshop full';
  }

  /** Standing within the bench's reach: the gate craft, return and the ammo rows
   *  all share, so the four callers cannot drift apart. */
  private atBench(player: ServerPlayer): boolean {
    const bench = benchPosition(this.getWorkshops()[player.team].position);
    return Math.hypot(
      player.position.x - bench.x,
      player.position.y - bench.y,
      player.position.z - bench.z,
    ) <= BENCH_REACH;
  }

  /** A bench slot index (0-2). The wire carries anything, so every slot-taking
   *  message validates with this instead of repeating the check. */
  private validSlot(slot: unknown): slot is number {
    return typeof slot === 'number' && Number.isInteger(slot) && slot >= 0 && slot <= 2;
  }

  /** Standing builds of one kind on a team — the number every per-team limit
   *  counts (bench sale, ghost, placement and the spare release). */
  private builtCount(team: 'red' | 'blue', kind: EmplacementKind): number {
    let built = 0;
    for (const entry of this.emplacements.values()) {
      if (!entry.wreck && entry.team === team && entry.kind === kind) built++;
    }
    return built;
  }

  /** Return a crafted blueprint from the bench: it is not on the ground yet, so
   *  the build it pays for is still the player's to give up. */
  private returnBlueprint(playerId: string, slot: unknown): void {
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating || this.roundPhase !== 'live') {
      return this.emplacementMessage(playerId, 'Cannot return a blueprint right now');
    }
    if (!this.validSlot(slot)) {
      return this.emplacementMessage(playerId, 'Choose slot 1, 2 or 3');
    }
    if (!this.atBench(player)) {
      return this.emplacementMessage(playerId, 'Stand at your blueprint bench to return a blueprint');
    }
    if (!this.craftedBlueprints.get(playerId)?.[slot]) {
      return this.emplacementMessage(playerId, 'That slot is empty');
    }

    const back = this.giveBackBlueprint(playerId, slot);
    if (back) {
      this.emplacementMessage(
        playerId,
        `↩ Returned ${EMPLACEMENT_LABELS[back.kind]} to team stock (${ServerGame.blocksNote(back.refund)})`,
      );
    }
  }

  /** Same rules as a real placement, so the ghost tint can be trusted. The
   *  slot is checked the same way as a placement uses it, so a ghost over an
   *  empty slot goes red with 'No blueprint in that slot'. */
  private previewEmplacement(playerId: string, kind: unknown, position: unknown, yaw: unknown, slot: unknown): void {
    const now = Date.now();
    if (now - (this.emplacementPreviewAt.get(playerId) ?? 0) < EMPLACEMENT_PREVIEW_INTERVAL) return;
    this.emplacementPreviewAt.set(playerId, now);
    const verdict = this.emplacementVerdict(playerId, kind, position, yaw, slot);
    this.sendToPlayer(
      playerId,
      verdict.ok
        ? { type: 'emplacementPreview', ok: true, position: verdict.spot, yaw: verdict.rotation }
        : { type: 'emplacementPreview', ok: false, reason: verdict.reason },
    );
  }

  /** The nest this player is manning, if any. */
  private gunnerEmplacement(playerId: string): EmplacementSnapshot | undefined {
    if (this.emplacements.size === 0) return undefined;
    for (const emplacement of this.emplacements.values()) {
      if (emplacement.gunnerId === playerId) return emplacement;
    }
    return undefined;
  }

  /** The nearest nest this player could climb into right now (own team only). */
  nearestMannableEmplacement(playerId: string): EmplacementSnapshot | undefined {
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating) return undefined;
    let best: EmplacementSnapshot | undefined;
    let bestDistance = Infinity;
    for (const emplacement of this.emplacements.values()) {
      if (emplacement.wreck || !MANNED_EMPLACEMENTS.includes(emplacement.kind) || emplacement.team !== player.team) continue;
      const occupant = emplacement.gunnerId ? this.players.get(emplacement.gunnerId) : undefined;
      if (occupant && occupant.id !== playerId && !occupant.isDead && !occupant.isSpectating) continue;
      const distance = Math.hypot(
        player.position.x - emplacement.position.x,
        player.position.y - emplacement.position.y,
        player.position.z - emplacement.position.z,
      );
      if (distance <= EMPLACEMENT_MOUNT_REACH && distance < bestDistance) { best = emplacement; bestDistance = distance; }
    }
    return best;
  }

  /** Climb into an MG nest. The server owns the seat: ownership, distance and
   *  occupancy are all checked here, and the gunner is snapped onto the nest so
   *  a modified client cannot man it from across the map. */
  private mountEmplacement(playerId: string, emplacementId: unknown): void {
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating || this.roundPhase !== 'live' || typeof emplacementId !== 'string') return;
    if (this.jeepOf(playerId) || this.gunnerEmplacement(playerId)) return;
    if (player.carryingFlag) return this.emplacementMessage(playerId, 'Drop the flag before manning a nest');
    const emplacement = this.emplacements.get(emplacementId);
    if (!emplacement || emplacement.wreck) return;
    if (!MANNED_EMPLACEMENTS.includes(emplacement.kind)) return this.emplacementMessage(playerId, 'That build cannot be manned');
    if (emplacement.team !== player.team) return this.emplacementMessage(playerId, 'That nest belongs to the other team');
    const occupant = emplacement.gunnerId ? this.players.get(emplacement.gunnerId) : undefined;
    if (occupant && !occupant.isDead && !occupant.isSpectating) return this.emplacementMessage(playerId, 'That nest is already manned');
    const seat = emplacement.position;
    if (Math.hypot(player.position.x - seat.x, player.position.y - seat.y, player.position.z - seat.z) > EMPLACEMENT_MOUNT_REACH) {
      return this.emplacementMessage(playerId, 'Walk up to the nest to man it');
    }

    emplacement.gunnerId = playerId;
    emplacement.yaw = emplacement.baseYaw;
    player.position = { x: seat.x, y: seat.y, z: seat.z };
    player.velocity = { x: 0, y: 0, z: 0 };
    this.clearSpawnProtection(playerId);
    this.sendToPlayer(playerId, {
      type: 'emplacementMounted',
      emplacementId: emplacement.id,
      kind: emplacement.kind,
      position: { ...seat },
      yaw: emplacement.yaw,
    });
    this.broadcast({ type: 'playerUpdated', playerId, state: this.wireStateOf(player) });
    this.broadcastEmplacements();
  }

  /** Stand clear of the nest. Mirrors the jeep exit: try a ring of spots, and
   *  only fall back to the team spawn when the exit is forced (death, reset). */
  private safeEmplacementExit(emplacement: EmplacementSnapshot, playerId: string): Position | null {
    const player = this.players.get(playerId);
    const spec = emplacementSpec(emplacement.kind);
    if (!player || !spec) return null;
    const base = Math.hypot(spec.halfWidth, spec.halfLength);
    for (const radius of [base + 1.2, base + 2.2, base + 3.4]) {
      for (let i = 0; i < 8; i++) {
        const angle = emplacement.yaw + i * Math.PI / 4;
        const x = emplacement.position.x + Math.cos(angle) * radius;
        const z = emplacement.position.z + Math.sin(angle) * radius;
        const y = surfaceGround(this.world, x, z, emplacement.position.y);
        if (y === null || Math.abs(x) >= WORLD_HALF - 1 || Math.abs(z) >= WORLD_HALF - 1) continue;
        let clear = true;
        for (const dx of [-0.45, 0.45]) for (const dz of [-0.45, 0.45]) for (const dy of [0.3, 1, 1.8]) {
          if (this.world.isSolid(Math.round(x + dx), Math.round(y + dy), Math.round(z + dz))) clear = false;
        }
        if (!clear || [...this.players.values()].some(p => this.isRosterBody(p.id, p) && p.id !== playerId && !p.isDead && !p.isSpectating && Math.abs(p.position.y - y) < 2 && Math.hypot(p.position.x - x, p.position.z - z) < 1)) continue;
        if ([...this.emplacements.values()].some(e => e.id !== emplacement.id && Math.abs(e.position.y - y) < 2 && Math.hypot(e.position.x - x, e.position.z - z) < 2)) continue;
        return { x, y, z };
      }
    }
    return null;
  }

  private dismountEmplacement(playerId: string, forced = false): boolean {
    const emplacement = this.gunnerEmplacement(playerId);
    if (!emplacement) return false;
    const player = this.players.get(playerId);
    const exit = this.safeEmplacementExit(emplacement, playerId);
    if (!exit && !forced) { this.emplacementMessage(playerId, 'No clear way out of the nest'); return false; }
    emplacement.gunnerId = null;
    emplacement.yaw = emplacement.baseYaw;
    this.emplacementFireAt.delete(emplacement.id);
    if (player && !player.isDead) {
      player.position = exit ?? this.getSpawnPosition(player.team);
      this.sendToPlayer(playerId, { type: 'emplacementExited', position: { ...player.position } });
      this.broadcast({ type: 'playerUpdated', playerId, state: this.wireStateOf(player) });
    }
    this.broadcastEmplacements();
    return true;
  }

  /** Aim the manned nest from the gunner's look direction, clamped to its arc. */
  private aimEmplacement(playerId: string, yaw: number, pitch: number): void {
    const emplacement = this.gunnerEmplacement(playerId);
    const spec = emplacement ? emplacementSpec(emplacement.kind) : undefined;
    if (!emplacement || !spec) return;
    const half = Math.max(0, spec.arc) / 2;
    const offset = Math.atan2(Math.sin(yaw - emplacement.baseYaw), Math.cos(yaw - emplacement.baseYaw));
    const clamped = offset > half || offset < -half ? emplacement.baseYaw + Math.sign(offset) * half : yaw;
    emplacement.yaw = clamped;
    void pitch; // pitch is read at fire time from the gunner's rotation
  }

  /** Distance an unspread nest round would cover before it meets something: an
   *  enemy body, a hostile jeep or build, or the ground. The round's cone is
   *  scaled by it, so a burst aimed across a valley sprays wider than one on a
   *  target at the muzzle. */
  private nestEngagementRange(
    origin: Position,
    direction: { x: number; y: number; z: number },
    maxRange: number,
    emplacement: { position: Position; team: 'red' | 'blue'; gunnerId: string | null },
  ): number {
    let range = maxRange;
    const vehicle = this.hitJeep(origin, direction, range, emplacement.team);
    if (vehicle) range = vehicle.distance;
    const structure = this.hitEmplacement(origin, direction, range, emplacement.team);
    if (structure) range = Math.min(range, structure.distance);
    for (const [id, target] of this.players) {
      if (!this.isRosterBody(id, target) || id === emplacement.gunnerId || target.isDead || target.isSpectating || target.team === emplacement.team) continue;
      const hit = roundStrikesBody(origin, direction, target.position, range);
      if (hit) range = Math.min(range, hit.distance);
    }
    const terrain = this.world.raycast(origin, direction, range);
    if (terrain) range = Math.min(range, terrain.distance);
    return range;
  }

  /** Fire one round from the manned nest. Direction comes from the nest's own
   *  yaw and the gunner's pitch, never from the client's ray. */
  private fireEmplacement(playerId: string, target?: unknown): void {
    const emplacement = this.gunnerEmplacement(playerId);
    const player = this.players.get(playerId);
    if (!emplacement || emplacement.wreck || !player || player.isDead || player.isSpectating || this.roundPhase !== 'live') return;
    const spec = emplacementSpec(emplacement.kind);
    if (!spec) return;
    if (emplacement.ammo <= 0) return this.emplacementMessage(playerId, 'The nest is out of rounds');
    const now = this.world.serverTime;
    // A bot whose aim a near miss spoiled holds the trigger even in the seat:
    // the seat cannot dodge, so the pause is the only cover the gunner has.
    // Enforced here, at the shot itself, so no seat path can fire around it.
    if (player instanceof ServerBot && player.holdsFire(now)) return;
    const interval = spec.fireInterval || EMPLACEMENT_FIRE_INTERVAL;
    // No previous shot means the first round is always allowed; a -1 sentinel
    // silently blocked long reloads while the server clock was still near zero.
    const lastFire = this.emplacementFireAt.get(emplacement.id);
    if (lastFire !== undefined && now - lastFire < interval) return;

    const pitch = Math.max(-EMPLACEMENT_MAX_PITCH, Math.min(EMPLACEMENT_MAX_PITCH, player.rotation.pitch ?? 0));

    // Cannon and mortar lob a shell the whole server steps; only the nest is
    // hitscan, because a 200-round belt cannot be 200 projectiles.
    if (emplacement.kind === 'cannon' || emplacement.kind === 'mortar') {
      // The mortar is indirect fire: the gunner names the ground point (their
      // crosshair) and the server solves the arc. No turret spinning, and the
      // round bursts inside the landing ring the client drew.
      let aim: Position | null = null;
      if (emplacement.kind === 'mortar') {
        const solution = this.mortarAimPoint(emplacement, target);
        if ('reason' in solution) return this.emplacementMessage(playerId, solution.reason);
        aim = solution.point;
      }
      this.emplacementFireAt.set(emplacement.id, now);
      emplacement.ammo -= 1;
      this.fireShell(emplacement, player, emplacement.yaw, pitch, aim);
      this.autoLoadDryGun(emplacement, player);
      return;
    }

    this.emplacementFireAt.set(emplacement.id, now);
    emplacement.ammo -= 1;
    const yaw = emplacement.yaw;

    // The cone opens with the distance the burst has to cover: probe the aim
    // line (no spread) for the nearest thing it would meet, then spray around
    // that line by the matching half-angle. A held trigger hoses an area
    // instead of drilling one point, and a close burst stays tight.
    const aim = emplacedShotDirection(yaw, pitch, 0);
    const probeOrigin = {
      x: emplacement.position.x + aim.x * 0.9,
      y: emplacement.position.y + EMPLACEMENT_GUN_HEIGHT,
      z: emplacement.position.z + aim.z * 0.9,
    };
    const engagement = this.nestEngagementRange(probeOrigin, aim, spec.maxRange, emplacement);
    const direction = emplacedShotDirection(yaw, pitch, emplacementMgSpread(engagement, spec.maxRange));
    const origin = {
      x: emplacement.position.x + direction.x * 0.9,
      y: emplacement.position.y + EMPLACEMENT_GUN_HEIGHT,
      z: emplacement.position.z + direction.z * 0.9,
    };

    // Tracers and muzzle sound reuse the existing player-shot event. The
    // gunner gets it too: the client suppresses its own rifle shots (it draws
    // them locally) but has nothing local for a nest, so excluding the shooter
    // made the nest fire invisibly and silently.
    this.broadcast({ type: 'playerShot', playerId, origin, direction, weapon: 'mgNest' });

    const terrainHit = this.world.raycast(origin, direction, spec.maxRange);
    const maxDist = terrainHit ? terrainHit.distance : spec.maxRange;
    const vehicleHit = this.hitJeep(origin, direction, maxDist, emplacement.team);
    const structureHit = this.hitEmplacement(origin, direction, maxDist, emplacement.team);

    // Enemy hardware stops the round: whichever build is nearer takes it, and
    // nothing behind that build can be hit by the same burst.
    let limit = maxDist;
    if (structureHit && (!vehicleHit || structureHit.distance <= vehicleHit.distance)) {
      limit = structureHit.distance;
      this.damageEmplacement(structureHit.emplacement.id, EMPLACEMENT_ROUND_DAMAGE);
    } else if (vehicleHit) {
      limit = vehicleHit.distance;
      this.damageJeep(vehicleHit.jeep, EMPLACEMENT_ROUND_DAMAGE, playerId);
    }

    // Nearest enemy body intersecting the round; torso and head are sampled so a
    // shot that clips the head counts as one.
    let best: { id: string; distance: number; headshot: boolean } | null = null;
    for (const [id, target] of this.players) {
      if (!this.isRosterBody(id, target) || id === playerId || target.isDead || target.isSpectating || target.team === emplacement.team) continue;
      const hit = roundStrikesBody(origin, direction, target.position, limit);
      if (hit && (!best || hit.distance < best.distance)) {
        best = { id, distance: hit.distance, headshot: hit.headshot };
      }
    }

    if (best) {
      const damage = EMPLACEMENT_ROUND_DAMAGE * (best.headshot ? 1.5 : 1);
      // applyDamage already confirms the hit to the shooter.
      this.applyDamage(best.id, damage, playerId, best.headshot);
    }

    // Slight terrain damage: a nest chips the voxel it actually hits, so a
    // sustained burst can dig through a wall one round at a time. Rounds that
    // stopped on a body, a vehicle or a build never reach the ground.
    const blockerDistance = Math.min(
      best ? best.distance : Infinity,
      structureHit ? structureHit.distance : Infinity,
      vehicleHit ? vehicleHit.distance : Infinity,
    );
    if (terrainHit && terrainHit.distance < blockerDistance) {
      const { x, y, z } = terrainHit.voxelPos;
      this.damageVoxelAndBroadcast(x, y, z, VOXEL_SHOT_DAMAGE);
    } else if (!terrainHit && blockerDistance === Infinity) {
      // Nothing was in the way and the ground was out of reach: the round falls
      // short instead of ending in mid-air, and chips where it lands.
      const drop = droppedShotImpact(origin, direction, spec.maxRange, (o, d, max) => this.world.raycast(o, d, max));
      if (drop) this.damageVoxelAndBroadcast(drop.voxel.x, drop.voxel.y, drop.voxel.z, VOXEL_SHOT_DAMAGE);
    }
  }

  /**
   * Where a mortar round should land. `target` is the ground point the gunner
   * aimed at; without one (an old client, a bot that only aimed the seat) the
   * shot falls along the gun's facing at maximum range.
   *
   * The shot is clamped into the mortar's range band, scattered inside the
   * blast ring and snapped to the ground, and the gun is turned to face it — a
   * mortar is always pointed at the fight, so nobody has to spin the emplacement
   * before firing.
   */
  private mortarAimPoint(
    emplacement: EmplacementSnapshot, target: unknown,
  ): { point: Position } | { reason: string } {
    const spec = emplacementSpec('mortar');
    if (!spec) return { reason: 'Unknown blueprint' };
    const forward = { x: -Math.sin(emplacement.yaw), z: -Math.cos(emplacement.yaw) };
    let point: Position;
    if (isVec3(target)) {
      point = { x: target.x, y: target.y, z: target.z };
    } else {
      point = {
        x: emplacement.position.x + forward.x * spec.maxRange,
        y: emplacement.position.y,
        z: emplacement.position.z + forward.z * spec.maxRange,
      };
    }

    const dx = point.x - emplacement.position.x;
    const dz = point.z - emplacement.position.z;
    const flat = Math.hypot(dx, dz);
    if (!Number.isFinite(flat) || flat < 1e-3) return { reason: 'Aim somewhere ahead of the mortar' };
    if (flat < spec.minRange) return { reason: `Too close for the mortar — ${Math.round(spec.minRange)}m minimum` };

    const dirX = dx / flat;
    const dirZ = dz / flat;
    const capped = Math.min(flat, spec.maxRange);
    const x = emplacement.position.x + dirX * capped;
    const z = emplacement.position.z + dirZ * capped;
    if (Math.abs(x) >= WORLD_HALF - 1 || Math.abs(z) >= WORLD_HALF - 1) return { reason: 'That is outside the map' };
    // Face the shot: the model and every following round point at the fight.
    emplacement.yaw = Math.atan2(-dirX, -dirZ);
    // Area fire: the round bursts inside the ring, clamped to the range band and
    // snapped to the ground under the scattered point.
    return {
      point: mortarImpactPoint(
        { x, z },
        emplacement.position,
        spec,
        (ix, iz) => this.world.getGroundHeight(ix, iz),
      ),
    };
  }

  /** Put a shell in the air. Cannon rounds are flat and fast; mortar rounds are
   *  solved to land on `aim` (or lobbed at 45° when no aim point was given). */
  private fireShell(
    emplacement: EmplacementSnapshot,
    player: ServerPlayer,
    yaw: number,
    pitch: number,
    aim: Position | null = null,
  ): void {
    const forward = { x: -Math.sin(yaw), z: -Math.cos(yaw) };
    const isMortar = emplacement.kind === 'mortar';
    const speed = isMortar ? MORTAR_SHELL_SPEED : CANNON_SHELL_SPEED;
    const launchPitch = isMortar ? Math.max(pitch, Math.PI / 4) : pitch;
    const cosPitch = Math.cos(launchPitch);
    // Start clear of the barrel so the shell cannot explode on its own nest,
    // and from the gun line so a 1-block wall in front is cleared by the round
    // instead of stopping it at the muzzle.
    const muzzle = isMortar ? 1.0 : 1.6;
    const position = {
      x: emplacement.position.x + forward.x * muzzle,
      y: emplacement.position.y + (isMortar ? 1.2 : EMPLACEMENT_GUN_HEIGHT),
      z: emplacement.position.z + forward.z * muzzle,
    };
    const solved = isMortar && aim
      ? ballisticVelocity(position, aim, MORTAR_SHELL_SPEED, EMPLACEMENT_SHELL_GRAVITY, 'high')
      : null;
    const velocity = solved ?? {
      x: forward.x * speed * cosPitch,
      y: Math.sin(launchPitch) * speed,
      z: forward.z * speed * cosPitch,
    };
    const id = `shell_${++this.shellSequence}`;
    this.shells.set(id, {
      id,
      kind: emplacement.kind,
      team: emplacement.team,
      ownerId: player.id,
      position,
      velocity,
      firedAt: this.world.serverTime,
    });
    // Muzzle flash and report reuse the shot event every client already draws.
    this.broadcast({ type: 'playerShot', playerId: player.id, origin: position, direction: { ...velocity }, weapon: emplacement.kind });
    this.broadcast({ type: 'shellFired', id, kind: emplacement.kind, position: { ...position }, velocity: { ...velocity } });
  }

  /** Advance every shell and resolve what it ran into. */
  private updateShells(dt: number): void {
    if (this.shells.size === 0) return;
    const step = Math.min(dt, 0.05);
    // Bodies and hardware do not move inside a tick, so build one obstacle list
    // for all shells. Rebuild only after an explosion changes the world.
    let obstacles = this.shellObstacles();
    let obstaclesDirty = false;
    for (const shell of [...this.shells.values()]) {
      if (obstaclesDirty) {
        obstacles = this.shellObstacles();
        obstaclesDirty = false;
      }
      // Warn the bots standing where this one is about to land before it does.
      this.warnBotsIncoming(shell);
      // Two integration substeps, and `shellImpactAt` samples the whole travel
      // of each one, so a fast cannon round cannot tunnel through a wall.
      for (let i = 0; i < 2; i++) {
        const half = step / 2;
        shell.velocity.y -= EMPLACEMENT_SHELL_GRAVITY * half;
        const next = {
          x: shell.position.x + shell.velocity.x * half,
          y: shell.position.y + shell.velocity.y * half,
          z: shell.position.z + shell.velocity.z * half,
        };
        const impact = this.shellImpactAt(shell, shell.position, next, obstacles);
        if (impact) {
          this.explodeShell(shell, impact);
          obstaclesDirty = true;
          break;
        }
        shell.position = next;
      }
      if (!this.shells.has(shell.id)) continue;
      if (this.world.serverTime - shell.firedAt > 8 || Math.abs(shell.position.y) > 80) {
        this.shells.delete(shell.id);
        this.broadcast({ type: 'shellImpact', id: shell.id, kind: shell.kind, position: { ...shell.position }, radius: 0 });
      }
    }
  }

  /**
   * A shell in the air is a landing ring every bot can read: warn the ones
   * standing inside it so they break sideways and lose their aim. Team-mates
   * are skipped — a blast never hurts its own side, and diving from its own
   * guns would read as panic.
   */
  private warnBotsIncoming(shell: ServerShell): void {
    if (shell.kind !== 'cannon' && shell.kind !== 'mortar') return;
    const threat = shellThreat(
      shell.position, shell.velocity, EMPLACEMENT_SHELL_GRAVITY,
      (x, z) => this.world.getGroundHeight(x, z),
      shell.kind === 'mortar' ? MORTAR_BLAST_RADIUS : CANNON_BLAST_RADIUS,
    );
    if (!threat) return;
    for (const player of this.players.values()) {
      if (!(player instanceof ServerBot) || player.isDead || player.team === shell.team) continue;
      if (Math.hypot(player.position.x - threat.x, player.position.z - threat.z) > threat.radius) continue;
      player.noteIncomingShell(threat.x, threat.z, this.world.serverTime);
    }
  }

  /** Tell one thrower's HUD what is left in the pouch and when G is ready. */
  private sendGrenadeState(player: ServerPlayer): void {
    if (player instanceof ServerBot) return;
    this.sendToPlayer(player.id, {
      type: 'grenadeState',
      grenades: player.grenades,
      cooldown: player.grenadeCooldown,
    });
  }

  /** A human asked to throw a frag. The server owns the stack, cooldown, arc,
   *  spawn shield, flight, blast and crater; the client only asks. */
  private handleThrowGrenade(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating || this.roundPhase !== 'live') return;
    if (this.jeepOf(playerId) || this.gunnerEmplacement(playerId)) return;
    if (player.grenades <= 0 || player.grenadeCooldown > 0) {
      this.sendGrenadeState(player);
      return;
    }
    if (this.grenades.length >= MAX_LIVE_GRENADES) {
      this.sendGrenadeState(player);
      return;
    }
    const forward = { x: -Math.sin(player.rotation.yaw), z: -Math.cos(player.rotation.yaw) };
    const origin = {
      x: player.position.x + forward.x * 0.45,
      y: player.position.y + 1.5,
      z: player.position.z + forward.z * 0.45,
    };
    const velocity = this.solvePlayerGrenadeThrow(player, origin);
    player.grenades -= 1;
    player.grenadeCooldown = GRENADE_THROW_COOLDOWN_SECONDS;
    // Throwing gives up the spawn shield, exactly like firing a gun.
    this.clearSpawnProtection(playerId);
    // Send the new stack before the throw event so the client's "N left"
    // message and HUD read the post-throw count.
    this.sendGrenadeState(player);
    this.spawnServerGrenade(player.team, player.id, origin, velocity);
  }

  /** Solve the human throw onto the point under the crosshair, using the
   *  server's stored yaw/pitch and the same range-scaled lob as Dev Mode.
   *  When the aim point is unusable (out of bounds, straight down) this falls
   *  back to a forward lob, exactly like the Dev Mode solver. */
  private solvePlayerGrenadeThrow(player: ServerPlayer, origin: Position): Position {
    const maxRange = ballisticRange(GRENADE_THROW_SPEED, GRENADE_GRAVITY);
    const yaw = player.rotation.yaw;
    const pitch = player.rotation.pitch;
    const cosPitch = Math.cos(pitch);
    const direction = {
      x: -Math.sin(yaw) * cosPitch,
      y: Math.sin(pitch),
      z: -Math.cos(yaw) * cosPitch,
    };
    const eye = { x: player.position.x, y: player.position.y + 1.5, z: player.position.z };
    const hit = this.world.raycast(eye, direction, maxRange);
    let dx: number;
    let dz: number;
    if (hit) {
      dx = hit.voxelPos.x + 0.5 - origin.x;
      dz = hit.voxelPos.z + 0.5 - origin.z;
    } else {
      let dirX = direction.x;
      let dirZ = direction.z;
      const horizontal = Math.hypot(dirX, dirZ);
      if (horizontal < 0.2) {
        dirX = -Math.sin(yaw);
        dirZ = -Math.cos(yaw);
      } else {
        dirX /= horizontal;
        dirZ /= horizontal;
      }
      dx = dirX * maxRange;
      dz = dirZ * maxRange;
    }
    const flat = Math.hypot(dx, dz);
    if (Number.isFinite(flat) && flat >= 1e-3) {
      const capped = Math.min(Math.max(flat, 1.5), maxRange);
      const x = origin.x + (dx / flat) * capped;
      const z = origin.z + (dz / flat) * capped;
      if (Math.abs(x) < WORLD_HALF - 1 && Math.abs(z) < WORLD_HALF - 1) {
        const aim = { x, y: this.world.getGroundHeight(x, z), z };
        const range = Math.hypot(aim.x - origin.x, aim.z - origin.z);
        const flightSeconds = grenadeThrowFlightSeconds(range);
        const solved = lobVelocity(origin, aim, GRENADE_THROW_SPEED, GRENADE_GRAVITY, flightSeconds)
          ?? ballisticVelocity(origin, aim, GRENADE_THROW_SPEED, GRENADE_GRAVITY, 'high');
        if (solved) return solved;
      }
    }
    return {
      x: -Math.sin(yaw) * GRENADE_THROW_SPEED,
      y: 1.8,
      z: -Math.cos(yaw) * GRENADE_THROW_SPEED,
    };
  }

  /** Put one frag in the air and tell every client to draw it. */
  private spawnServerGrenade(
    team: 'red' | 'blue', ownerId: string, origin: Position, velocity: Position,
  ): ServerGrenade | null {
    if (this.grenades.length >= MAX_LIVE_GRENADES) return null;
    const id = `grenade_${++this.grenadeSequence}`;
    const grenade: ServerGrenade = {
      id,
      team,
      owner: ownerId,
      ownerId,
      position: { ...origin },
      velocity: { ...velocity },
      thrownAt: this.world.serverTime,
      landedAt: null,
    };
    this.grenades.push(grenade);
    this.broadcast({
      type: 'grenadeFired',
      id,
      team,
      ownerId,
      position: { ...origin },
      velocity: { ...velocity },
    });
    return grenade;
  }

  /** Advance every server-owned frag and resolve its blast through the same
   *  damage, vehicle, build and voxel paths the shells use. */
  private updateGrenades(dt: number): void {
    for (const player of this.players.values()) {
      if (player.grenadeCooldown > 0) {
        player.grenadeCooldown = Math.max(0, player.grenadeCooldown - dt);
      }
    }
    if (this.grenades.length === 0) return;
    const obstacles = this.shellObstacles();
    const targets = [...this.players.values()];
    for (const grenade of this.grenades) this.warnBotsIncomingGrenade(grenade);
    stepOfflineGrenades(
      this.grenades,
      dt,
      this.world,
      obstacles,
      this.world.serverTime,
      {
        bots: targets,
        jeeps: this.jeeps.values(),
        builds: this.emplacements.values(),
        player: null,
        playerTeam: 'blue',
      },
      {
        damageBot: (grenade, target, damage) => {
          this.applyDamage(target.id, damage, grenade.ownerId, false, 'grenade');
        },
        damageJeep: (grenade, jeep, damage) => {
          this.damageJeep(jeep, damage, grenade.ownerId, 'grenade');
        },
        damageBuild: (_grenade, build, damage) => {
          this.damageEmplacement(build.id, damage);
        },
        damagePlayer: () => {},
        onBounce: (grenade, impact, speed) => {
          this.broadcast({ type: 'grenadeBounced', id: grenade.id, position: { ...impact }, speed });
        },
        onExplode: (grenade, impact, radius) => {
          this.explodeGrenade(grenade, impact, radius);
        },
      },
    );
  }

  /** Warn enemy bots inside a frag's landing ring so they break sideways. */
  private warnBotsIncomingGrenade(grenade: ServerGrenade): void {
    const threat = fragThreat(
      grenade.position,
      grenade.velocity,
      grenade.landedAt,
      this.world.serverTime,
      GRENADE_LANDING_FUSE_SECONDS,
      (x, z) => this.world.getGroundHeight(x, z),
      GRENADE_BLAST_RADIUS,
      GRENADE_GRAVITY,
    );
    if (!threat) return;
    for (const player of this.playerGrid.query(threat.x, threat.z, threat.radius)) {
      if (!(player instanceof ServerBot) || player.isDead || player.team === grenade.team) continue;
      if (Math.hypot(player.position.x - threat.x, player.position.z - threat.z) > threat.radius) continue;
      player.noteIncomingShell(threat.x, threat.z, this.world.serverTime);
    }
  }

  /** A frag burst: damage was already resolved by the shared stepper, so this
   *  carves the lighter frag crater and tells clients where the blast went. */
  private explodeGrenade(grenade: ServerGrenade, impact: Position, radius: number): void {
    this.damageVoxelsInBlast(impact, radius, GRENADE_CRATER_POWER, grenade.velocity);
    this.broadcast({
      type: 'grenadeExploded',
      id: grenade.id,
      position: { ...impact },
      radius,
    });
  }

  /** Apply one blast's voxel damage and broadcast every chip or break. Shared
   *  by shells and frags so their craters use the same distance falloff. */
  private damageVoxelsInBlast(impact: Position, radius: number, power: number, direction?: Position): void {
    const destroyedCells: Array<{ x: number; y: number; z: number }> = [];
    for (const { x, y, z, damage } of blastVoxelHits(
      impact, radius, power,
      (vx, vy, vz) => this.world.isSolid(vx, vy, vz),
      direction,
    )) {
      const before = this.world.getVoxel(x, y, z)?.durability ?? 0;
      const destroyed = this.world.damageVoxel(x, y, z, damage);
      const voxel = this.world.getVoxel(x, y, z);
      if (!destroyed && (voxel?.durability ?? 0) === before) continue; // protected cell
      this.broadcast({
        type: 'voxelChanged',
        change: { x, y, z, type: voxel ? voxel.type : VOXEL_AIR, durability: voxel ? voxel.durability : 0 },
      });
      if (destroyed) destroyedCells.push({ x, y, z });
    }
    // One shared support walk for the whole crater instead of one per broken
    // block: a centre hit can break dozens at once and each used to repeat the
    // same flood fill over the same neighbours.
    if (destroyedCells.length > 0) this.collapseManyAndBroadcast(destroyedCells);
  }

  /** Server bots carry the same frag stack as Dev Mode bots and throw under the
   *  same rules: a covered or clustered enemy in the 7–30 m band, a traced
   *  throw that clears their own cover, and a frag spent only when it goes. */
  private maybeBotThrowGrenade(bot: ServerBot, ctx: BotContext): void {
    if (this.roundPhase !== 'live' || this.grenades.length >= MAX_LIVE_GRENADES) return;
    if (!botMayThrowGrenade(bot, true)) return;
    if (this.jeepOf(bot.id) || this.gunnerEmplacement(bot.id)) return;
    for (const aim of this.findBotGrenadeAims(bot, ctx)) {
      if (!this.throwBotGrenade(bot, aim)) continue;
      bot.grenades -= 1;
      bot.grenadeCooldown = GRENADE_BOT_COOLDOWN_SECONDS;
      break;
    }
  }

  /** Enemy bodies a bot can lob at, nearest first: inside the throw band and
   *  either behind cover or part of a cluster. Mirrors Dev Mode's aim picker. */
  private findBotGrenadeAims(bot: ServerBot, ctx: BotContext): Position[] {
    const targets = ctx.targets;
    const hand = { x: bot.position.x, y: bot.position.y + 1.5, z: bot.position.z };
    const landed = (x: number, z: number) => this.world.getGroundHeight(x, z) + 0.35;
    const aims: Array<{ aim: Position; distance: number }> = [];
    const still = { x: 0, z: 0 };
    const bx = bot.position.x, bz = bot.position.z;
    const team = bot.team;
    const min2 = GRENADE_BOT_MIN_RANGE * GRENADE_BOT_MIN_RANGE;
    const max2 = GRENADE_BOT_MAX_RANGE * GRENADE_BOT_MAX_RANGE;
    const cluster2 = GRENADE_BOT_CLUSTER_RADIUS * GRENADE_BOT_CLUSTER_RADIUS;
    for (const candidate of targets) {
      if (candidate.id === bot.id || candidate.emplacement || candidate.isDead || candidate.team === team) continue;
      const dx = candidate.position.x - bx, dz = candidate.position.z - bz;
      const d2 = dx * dx + dz * dz;
      if (d2 > max2 * (1 + 1e-12) + 1e-9) continue;
      if (d2 < min2 * (1 - 1e-12) - 1e-9) continue;
      const flat = Math.hypot(dx, dz);
      if (flat < GRENADE_BOT_MIN_RANGE || flat > GRENADE_BOT_MAX_RANGE) continue;
      const cx = candidate.position.x, cz = candidate.position.z;
      const chest = { x: cx, y: candidate.position.y + 1.1, z: cz };
      const behindCover = !this.hasLineOfSight(hand, chest);
      if (!behindCover) {
        // A target in the open only earns a frag when it stands in a cluster:
        // at least one other candidate within the cluster radius.
        let cluster = 0;
        for (const other of targets) {
          if (other.id === bot.id || other.emplacement || other.isDead || other.team === team) continue;
          const ox = other.position.x - cx, oz = other.position.z - cz;
          if (ox * ox + oz * oz <= cluster2) {
            cluster++;
            if (cluster >= 2) break;
          }
        }
        if (cluster < 2) continue;
      }
      const velocity = candidate.velocity ?? still;
      const aimPoint = leadPoint(
        chest,
        velocity,
        hand.y,
        (point) => botGrenadeThrow(hand, { x: point.x, y: landed(point.x, point.z), z: point.z }),
        GRENADE_GRAVITY,
        landed,
      );
      aims.push({ aim: aimPoint, distance: flat });
    }
    aims.sort((a, b) => a.distance - b.distance);
    const limit = Math.min(aims.length, BOT_GRENADE_AIM_CANDIDATES);
    const result: Position[] = [];
    for (let i = 0; i < limit; i++) result.push(aims[i].aim);
    return result;
  }

  /** Solve and trace one bot frag; false when the arc cannot clear its cover. */
  private throwBotGrenade(bot: ServerBot, aim: Position): boolean {
    if (this.grenades.length >= MAX_LIVE_GRENADES) return false;
    const origin = { x: bot.position.x, y: bot.position.y + 1.5, z: bot.position.z };
    const spread = (1 - bot.skill) * 2.5;
    const target = {
      x: aim.x + (Math.random() - 0.5) * spread * 2,
      y: 0,
      z: aim.z + (Math.random() - 0.5) * spread * 2,
    };
    target.y = this.world.getGroundHeight(target.x, target.z) + 0.35;
    const solved = botGrenadeThrow(origin, target);
    if (!solved) return false;
    if (!grenadeThrowClears(origin, solved, bot.team, this.world, this.shellObstacles())) return false;
    this.spawnServerGrenade(bot.team, bot.id, origin, solved);
    return true;
  }

  /** Where a shell would stop, or null when the path is clear. Marches the
   *  whole segment, not just its end: a cannon round covers more than two
   *  metres per substep, so an endpoint test alone lets it pass through a
   *  one-voxel wall and burst behind cover. */
  private shellImpactAt(shell: ServerShell, previous: Position, next: Position, obstacles: readonly ShellObstacle[]): Position | null {
    const dx = next.x - previous.x;
    const dy = next.y - previous.y;
    const dz = next.z - previous.z;
    const length = Math.hypot(dx, dy, dz);
    const samples = Math.max(1, Math.ceil(length / SHELL_IMPACT_SAMPLE));
    for (let i = 1; i <= samples; i++) {
      const t = i / samples;
      const point = { x: previous.x + dx * t, y: previous.y + dy * t, z: previous.z + dz * t };
      if (this.world.isSolid(Math.round(point.x), Math.round(point.y), Math.round(point.z))) return point;
      if (shellStopsAt(point, shell.team, obstacles)) return point;
    }
    if (Math.abs(next.x) >= WORLD_HALF || Math.abs(next.z) >= WORLD_HALF) return next;
    return null;
  }

  /** Every body, vehicle and build a shell could burst on. The same records
   *  feed the client's preview ring through the shared `shellStopsAt` test, so
   *  the marker can never promise a burst the projectile does not deliver. */
  private shellObstacles(): ShellObstacle[] {
    const obstacles: ShellObstacle[] = [];
    for (const [id, player] of this.players) {
      if (!this.isRosterBody(id, player) || player.isDead || player.isSpectating) continue;
      obstacles.push({ kind: 'body', team: player.team, position: player.position });
    }
    for (const jeep of this.jeeps.values()) {
      if (jeep.wreck) continue;
      obstacles.push({ kind: 'footprint', team: jeep.team, position: jeep.position, footprint: vehicleSpec(jeep.kind) });
    }
    for (const emplacement of this.emplacements.values()) {
      if (emplacement.wreck) continue;
      const spec = emplacementSpec(emplacement.kind);
      if (!spec) continue;
      obstacles.push({ kind: 'footprint', team: emplacement.team, position: emplacement.position, footprint: spec });
    }
    return obstacles;
  }

  /** Blast: enemies only, falling off with distance. Terrain and rounds are
   *  permanent, players are not, so the same shell can ruin a trench and soften
   *  the squad behind it. */
  private explodeShell(shell: ServerShell, position: Position): void {
    // A direct call outside update() can follow teleported positions; refresh
    // the body grid first so the query never reads stale cells.
    if (!this.playerGridFresh) this.rebuildPlayerGrid();
    this.shells.delete(shell.id);
    const isMortar = shell.kind === 'mortar';
    const radius = isMortar ? MORTAR_BLAST_RADIUS : CANNON_BLAST_RADIUS;
    const maxDamage = isMortar ? MORTAR_BLAST_DAMAGE : CANNON_BLAST_DAMAGE;

    // The blast oval stretches across the ground and along the flight line, so
    // a hit can sit up to BLAST_MAX_STRETCH radii out on the flat plane.
    for (const target of this.playerGrid.query(position.x, position.z, radius * BLAST_MAX_STRETCH)) {
      const id = target.id;
      if (!this.isRosterBody(id, target) || target.isDead || target.isSpectating || target.team === shell.team) continue;
      // An armoured tank's crew is behind its hull: the shell resolves against
      // the vehicle below and must never kill the crew through the armour.
      if (this.jeepOf(id)?.jeep.kind === 'tank') continue;
      const distance = blastDistance(position, { x: target.position.x, y: target.position.y + 1, z: target.position.z }, shell.velocity);
      if (distance > radius) continue;
      this.applyDamage(id, blastFalloff(maxDamage, radius, distance), shell.ownerId, false);
    }
    for (const jeep of this.jeeps.values()) {
      if (jeep.wreck || jeep.team === shell.team) continue;
      // A shell that burst on the vehicle itself is a direct hit. Both the
      // cannon and the mortar wreck a jeep in one round; a nearby burst keeps
      // the ordinary distance falloff.
      const direct = shellHitsObstacle(position, shell.team, {
        kind: 'footprint', team: jeep.team, position: jeep.position, footprint: vehicleSpec(jeep.kind),
      });
      if (direct) {
        this.damageJeep(
          jeep,
          vehicleDirectHitDamage(jeep.kind, isMortar) ?? jeep.hp,
          shell.ownerId,
          isMortar ? 'mortar' : 'cannon',
        );
        continue;
      }
      const distance = blastDistance(position, { x: jeep.position.x, y: jeep.position.y + 1, z: jeep.position.z }, shell.velocity);
      if (distance > radius) continue;
      this.damageJeep(jeep, blastFalloff(maxDamage, radius, distance), shell.ownerId, isMortar ? 'mortar' : 'cannon');
    }
    // One list of builds, each hit once and already at the shared falloff; a
    // build the shell struck directly is the full-power entry.
    const blastReach = Math.max(radius * BLAST_MAX_STRETCH, EMPLACEMENT_MAX_FOOTPRINT_RADIUS);
    const standingBuilds = this.emplacementGrid
      .query(position.x, position.z, blastReach)
      .filter(e => !e.wreck);
    for (const { build, damage } of blastBuildHits(shell.team, position, radius, maxDamage, standingBuilds, shell.velocity)) {
      this.damageEmplacement(build.id, damage);
    }
    // Terrain takes the blast by distance from the burst: blocks at the centre
    // break, the ring outside them is chipped, and the same helper serves any
    // future explosive. Chipped blocks must reach clients too, or their
    // durability shading drifts from the server's.
    this.damageVoxelsInBlast(position, radius, maxDamage, shell.velocity);
    this.broadcast({ type: 'shellImpact', id: shell.id, kind: shell.kind, position: { ...position }, radius });
  }

  private driverJeep(playerId: string): ServerJeep | undefined {
    return [...this.jeeps.values()].find(jeep => jeep.driverId === playerId && !jeep.wreck);
  }

  /** Aim the tank weapon owned by this seat, clamped to its traverse arc. */
  private aimTank(playerId: string, yaw: number, pitch: number): void {
    const found = this.jeepOf(playerId);
    if (!found || found.jeep.kind !== 'tank') return;
    const spec = vehicleSpec('tank');
    const weapon = found.seat === 'driver' ? spec.cannon : spec.mg;
    if (!weapon) return;
    const aim = clampVehicleAim(weapon, found.jeep.yaw, yaw, pitch);
    if (found.seat === 'driver') {
      found.jeep.turretYaw = aim.yaw;
      found.jeep.turretPitch = aim.pitch;
    } else {
      found.jeep.mgYaw = aim.yaw;
      found.jeep.mgPitch = aim.pitch;
    }
  }

  /** One trigger pull from a tank seat. The driver owns the cannon, the second
   *  seat owns the MG; no other seat or weapon shape can fire. */
  private fireVehicle(playerId: string, weapon: 'cannon' | 'mg'): void {
    const found = this.jeepOf(playerId);
    const player = this.players.get(playerId);
    if (!found || !player || player.isDead || player.isSpectating || this.roundPhase !== 'live') return;
    const { jeep, seat } = found;
    if (jeep.kind !== 'tank' || jeep.wreck) return;
    const spec = vehicleSpec('tank');
    if (weapon === 'cannon' && (seat !== 'driver' || !spec.cannon)) return;
    if (weapon === 'mg' && (seat !== 'passenger' || !spec.mg)) return;
    const now = this.world.serverTime;

    if (weapon === 'cannon' && spec.cannon) {
      if (jeep.cannonRounds <= 0) return this.jeepMessage(playerId, 'The cannon is out of rounds');
      if (now - jeep.lastCannonAt < spec.cannon.fireInterval) return;
      const yaw = jeep.turretYaw;
      const pitch = jeep.turretPitch;
      const forward = { x: -Math.sin(yaw), z: -Math.cos(yaw) };
      const cosPitch = Math.cos(pitch);
      const position = {
        x: jeep.position.x + forward.x * 2.9,
        y: jeep.position.y + 2.0,
        z: jeep.position.z + forward.z * 2.9,
      };
      const velocity = {
        x: forward.x * CANNON_SHELL_SPEED * cosPitch,
        y: Math.sin(pitch) * CANNON_SHELL_SPEED,
        z: forward.z * CANNON_SHELL_SPEED * cosPitch,
      };
      const id = `shell_${++this.shellSequence}`;
      this.shells.set(id, {
        id, kind: 'cannon', team: jeep.team, ownerId: playerId, position, velocity, firedAt: now,
      });
      jeep.cannonRounds -= 1;
      jeep.lastCannonAt = now;
      this.broadcast({ type: 'vehicleShot', vehicleId: jeep.id, seat, weapon, origin: position, direction: velocity });
      this.broadcast({ type: 'shellFired', id, kind: 'cannon', position: { ...position }, velocity: { ...velocity } });
      // Refill before the broadcast, so one jeepsUpdated carries the shot and
      // the pack the crew spent on it.
      this.autoLoadDryTank(jeep, player);
      this.broadcastJeeps();
      return;
    }

    if (!spec.mg) return;
    if (jeep.mgRounds <= 0) return this.jeepMessage(playerId, 'The machine gun is out of ammunition');
    if (now - jeep.lastMgAt < spec.mg.fireInterval) return;
    const yaw = jeep.mgYaw;
    const pitch = jeep.mgPitch;
    const cosPitch = Math.cos(pitch);
    const direction = { x: -Math.sin(yaw) * cosPitch, y: Math.sin(pitch), z: -Math.cos(yaw) * cosPitch };
    const origin = { x: jeep.position.x, y: jeep.position.y + 2.6, z: jeep.position.z };
    const terrain = this.world.raycast(origin, direction, spec.mg.maxRange);
    let maxDist = terrain ? terrain.distance : spec.mg.maxRange;
    const vehicleHit = this.hitJeep(origin, direction, maxDist, jeep.team);
    const structureHit = this.hitEmplacement(origin, direction, maxDist, jeep.team);
    if (vehicleHit) maxDist = Math.min(maxDist, vehicleHit.distance);
    if (structureHit) maxDist = Math.min(maxDist, structureHit.distance);
    let bodyHit: { id: string; distance: number; headshot: boolean } | null = null;
    for (const [id, target] of this.players) {
      if (!this.isRosterBody(id, target) || target.isDead || target.isSpectating || target.team === jeep.team) continue;
      if (this.jeepOf(id)?.jeep.kind === 'tank') continue;
      const hit = roundStrikesBody(origin, direction, target.position, maxDist);
      if (hit && (!bodyHit || hit.distance < bodyHit.distance)) bodyHit = { id, distance: hit.distance, headshot: hit.headshot };
    }
    jeep.mgRounds -= 1;
    jeep.mgClips = Math.ceil(jeep.mgRounds / spec.mg.clipSize);
    jeep.lastMgAt = now;
    this.broadcast({ type: 'vehicleShot', vehicleId: jeep.id, seat, weapon, origin, direction });
    if (vehicleHit && vehicleHit.distance <= (bodyHit?.distance ?? maxDist) && vehicleHit.distance <= (structureHit?.distance ?? maxDist)) {
      this.damageJeep(vehicleHit.jeep, spec.mg.damage, playerId, 'smallArms');
    } else if (structureHit && structureHit.distance <= (bodyHit?.distance ?? maxDist)) {
      this.damageEmplacement(structureHit.emplacement.id, spec.mg.damage);
    } else if (bodyHit) {
      this.applyDamage(bodyHit.id, spec.mg.damage, playerId, bodyHit.headshot);
    } else if (terrain?.voxelPos) {
      this.damageVoxelAndBroadcast(terrain.voxelPos.x, terrain.voxelPos.y, terrain.voxelPos.z, VOXEL_SHOT_DAMAGE);
    }
    this.broadcastJeeps();
  }

  private jeepMessage(playerId: string, message: string): void {
    this.sendToPlayer(playerId, { type: 'jeepMessage', message });
  }

  /** Ground, footprint and body collisions all come from the shared vehicle
   *  rules, so the offline client judges a jeep exactly the way this server
   *  does. The wrappers only hand the helpers this game's world and bodies. */
  private jeepClear(
    position: Position, yaw: number, spec: Footprint,
    ignoreId?: string, ignorePlayerId?: string, ignorePlayerIds: string[] = [],
    prepared?: ClearanceBodies,
  ): boolean {
    if (prepared) return vehicleClear(this.world, position, yaw, spec, prepared);
    // Both seats sit inside the footprint, so both bodies must be ignored or
    // the jeep collides with its own passengers and refuses to move.
    const players = this.clearancePlayers;
    players.length = 0;
    for (const p of this.players.values()) {
      if (p.id === ignorePlayerId || !this.isRosterBody(p.id, p)) continue;
      if (ignorePlayerIds.length > 0 && ignorePlayerIds.includes(p.id)) continue;
      players.push(p);
    }
    return vehicleClear(this.world, position, yaw, spec, {
      vehicles: this.jeeps.values(),
      structures: this.emplacements.values(),
      players,
      ignoreVehicleId: ignoreId ?? null,
      ignorePlayerId: null,
    });
  }

  /** Which seat, if any, this player holds in a live jeep. */
  private jeepOf(playerId: string): { jeep: ServerJeep; seat: 'driver' | 'passenger' } | undefined {
    if (this.jeeps.size === 0) return undefined;
    for (const jeep of this.jeeps.values()) {
      if (jeep.wreck) continue;
      if (jeep.driverId === playerId) return { jeep, seat: 'driver' };
      if (jeep.passengerId === playerId) return { jeep, seat: 'passenger' };
    }
    return undefined;
  }

  private jeepGround(position: Position, yaw: number, spec: Footprint): number | null {
    return vehicleGround(this.world, position, yaw, spec);
  }

  private buildJeep(playerId: string): void {
    this.buildVehicle(playerId, 'jeep');
  }

  /** Build any VEHICLES kind on the workshop pad. The whole path is shared so
   *  a tank obeys the same reach, stock, team-limit and clearance rules as a
   *  jeep, and a new vehicle only needs a data record. */
  private buildVehicle(playerId: string, kind: VehicleKind): void {
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating || this.jeepOf(playerId) || this.roundPhase !== 'live') return;
    if (kind !== 'jeep' && kind !== 'tank') return;
    const workshop = this.getWorkshops()[player.team];
    if (Math.hypot(player.position.x - workshop.position.x, player.position.y - workshop.position.y, player.position.z - workshop.position.z) > WORKSHOP_REACH) return;
    const spec = vehicleSpec(kind);
    if (this.workshopStock[player.team] < spec.cost) return this.jeepMessage(playerId, 'Not enough workshop blocks');
    if ([...this.jeeps.values()].filter(v => v.team === player.team && v.kind === kind && !v.wreck).length >= spec.teamLimit) {
      return this.jeepMessage(playerId, `Team ${kind} limit reached`);
    }
    const position = { x: workshop.position.x + 11, y: workshop.position.y, z: workshop.position.z };
    const yaw = player.team === 'blue' ? Math.PI : 0;
    if (this.jeepGround(position, yaw, spec) === null || !this.jeepClear(position, yaw, spec)) return this.jeepMessage(playerId, 'Garage pad is blocked');
    const jeep: ServerJeep = {
      id: `${kind === 'jeep' ? 'jeep' : 'tank'}_${++this.jeepSequence}`, kind: spec.kind, team: player.team, position, yaw, speed: 0, hp: spec.maxHp,
      driverId: null, passengerId: null, wreck: false, throttle: 0, steering: 0, brake: false,
      lastInput: this.world.serverTime, wreckUntil: 0, idleSince: this.world.serverTime,
      cannonRounds: spec.cannon?.rounds ?? 0,
      mgRounds: spec.mg ? spec.mg.clips * spec.mg.clipSize : 0,
      mgClips: spec.mg?.clips ?? 0,
      lastCannonAt: -Infinity,
      lastMgAt: -Infinity,
      turretYaw: yaw,
      turretPitch: 0,
      mgYaw: yaw,
      mgPitch: 0,
    };
    this.workshopStock[player.team] -= spec.cost;
    this.jeeps.set(jeep.id, jeep);
    this.broadcastWorkshops();
    this.broadcastJeeps();
  }

  /**
   * Scuttle a friendly jeep in reach: the vehicle leaves the map and its cost
   * goes back to the workshop, capped exactly like a dismantled build. A crewed
   * jeep is not refused — both seats are put out through the same safe exit a
   * wreck uses, so a bot-driven jeep cannot make it permanent.
   */
  private scuttleJeep(playerId: string, vehicleId: unknown): void {
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating || this.roundPhase !== 'live' || typeof vehicleId !== 'string') return;
    const seated = this.jeepOf(playerId);
    if (seated) return this.jeepMessage(playerId, `Step out of the ${seated.jeep.kind} before scuttling it`);
    const jeep = this.jeeps.get(vehicleId);
    if (!jeep || jeep.wreck) return;
    const label = jeep.kind;
    if (jeep.team !== player.team) return this.jeepMessage(playerId, `Only your own team ${label}s can be scuttled`);
    const distance = Math.hypot(
      player.position.x - jeep.position.x,
      player.position.y - jeep.position.y,
      player.position.z - jeep.position.z,
    );
    if (distance > EMPLACEMENT_USE_REACH) return this.jeepMessage(playerId, `Walk up to the ${label} to scuttle it`);

    const refund = this.creditWorkshop(player.team, vehicleSpec(jeep.kind).cost);
    // The driver's exit puts the passenger out too; a jeep cannot have a
    // passenger without one.
    if (jeep.driverId) this.exitJeep(jeep.driverId, true);
    this.jeeps.delete(jeep.id);
    this.botJeepVehicleCooldown.delete(jeep.id);
    this.broadcastJeeps();
    this.jeepMessage(playerId, refund > 0 ? `Scuttled ${label} (+${refund} blocks)` : `Scuttled ${label} (workshop full)`);
  }

  private humanNearJeep(team: 'red' | 'blue', position: Position): boolean {
    const reach2 = BOT_JEEP_HUMAN_PRIORITY_RADIUS * BOT_JEEP_HUMAN_PRIORITY_RADIUS;
    for (const p of this.players.values()) {
      if (p.isBotFlag || p.team !== team || p.isDead || p.isSpectating || !this.isRosterBody(p.id, p)) continue;
      const dx = p.position.x - position.x, dy = p.position.y - position.y, dz = p.position.z - position.z;
      if (dx * dx + dy * dy + dz * dz > reach2 * (1 + 1e-12) + 1e-9) continue;
      if (Math.hypot(dx, dy, dz) <= BOT_JEEP_HUMAN_PRIORITY_RADIUS) return true;
    }
    return false;
  }

  private enterJeep(playerId: string, vehicleId: unknown): void {
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating || this.roundPhase !== 'live' || player.carryingFlag || this.blueFlagCarrier === playerId || this.redFlagCarrier === playerId || this.jeepOf(playerId) || typeof vehicleId !== 'string') return;
    if (!(player instanceof ServerBot) && !this.joinedPlayers.has(playerId)) return;
    const jeep = this.jeeps.get(vehicleId);
    if (!jeep || jeep.wreck || jeep.team !== player.team || Math.hypot(player.position.x - jeep.position.x, player.position.y - jeep.position.y, player.position.z - jeep.position.z) > vehicleSpec(jeep.kind).enterReach) return;
    if (jeep.driverId && !jeep.passengerId && !(player instanceof ServerBot)) {
      const occupant = this.players.get(jeep.driverId);
      const workshop = this.getWorkshops()[player.team].position;
      if (occupant instanceof ServerBot && Math.hypot(jeep.position.x - workshop.x, jeep.position.z - workshop.z) <= BOT_JEEP_HUMAN_PRIORITY_RADIUS && Math.abs(jeep.speed) < 1) {
        this.finishBotJeepTask(occupant, 'human');
      }
    }
    // Empty jeep: the boarder drives. A driven jeep with the second seat free
    // takes them as passenger; a full jeep turns them away.
    const seat: 'driver' | 'passenger' | null = !jeep.driverId ? 'driver' : !jeep.passengerId ? 'passenger' : null;
    if (!seat) return;
    if (seat === 'driver') {
      jeep.driverId = playerId;
      jeep.lastInput = this.world.serverTime;
      jeep.throttle = 0; jeep.steering = 0; jeep.brake = false; jeep.speed = 0;
    } else {
      jeep.passengerId = playerId;
    }
    jeep.idleSince = this.world.serverTime; // crew aboard: the idle clock is off
    player.position = { ...jeep.position };
    player.velocity = { x: 0, y: 0, z: 0 };
    this.clearSpawnProtection(playerId);
    this.broadcastJeeps();
  }

  private safeJeepExit(jeep: ServerJeep, playerId: string): Position | null {
    if (!this.players.has(playerId)) return null;
    return vehicleExitSpot(this.world, jeep, {
      vehicles: this.jeeps.values(),
      players: [...this.players.values()].filter((p) => this.isRosterBody(p.id, p)),
      ignoreVehicleId: jeep.id,
      ignorePlayerId: playerId,
    });
  }

  private exitJeep(playerId: string, forced = false): boolean {
    const found = this.jeepOf(playerId);
    if (!found) return false;
    const { jeep, seat } = found;
    const player = this.players.get(playerId);
    const exit = this.safeJeepExit(jeep, playerId);
    if (!exit && !forced) { this.jeepMessage(playerId, 'No safe exit: stop the jeep in the open first'); return false; }
    if (seat === 'driver') {
      jeep.driverId = null;
      jeep.speed = 0;
      jeep.throttle = 0;
      // Nobody rides a driverless jeep: the passenger is put out with the driver.
      if (jeep.passengerId) this.exitJeep(jeep.passengerId, true);
    } else {
      jeep.passengerId = null;
    }
    // The five-minute idle clock runs from the moment the last person left.
    jeep.idleSince = this.world.serverTime;
    this.botRideTasks.delete(playerId);
    if (player && !player.isDead) {
      player.position = exit ?? this.getSpawnPosition(player.team);
      player.velocity = { x: 0, y: 0, z: 0 };
      this.sendToPlayer(playerId, { type: 'jeepExited', position: { ...player.position } });
      this.broadcast({ type: 'playerUpdated', playerId, state: this.wireStateOf(player) });
    }
    this.broadcastJeeps();
    return true;
  }

  private updateJeeps(dt: number): void {
    if (this.jeeps.size === 0) return;
    const step = Math.min(dt, 0.05);
    let removed = false;
    for (const jeep of this.jeeps.values()) {
      if (jeep.wreck) {
        // A wreck has no seats, and the client draws no crew on one. Anyone
        // still held in a seat here would be pinned to a hull that cannot show
        // them, which is exactly an invisible body walking nothing.
        if (jeep.driverId) this.exitJeep(jeep.driverId, true);
        if (jeep.passengerId) this.exitJeep(jeep.passengerId, true);
        if (this.world.serverTime >= jeep.wreckUntil) { this.jeeps.delete(jeep.id); this.botJeepVehicleCooldown.delete(jeep.id); removed = true; }
        continue;
      }
      // Abandoned and untouched: an empty jeep does not litter the map forever.
      // A crewed jeep never idles out, and structures have no idle rule at all.
      // The leftovers go up in a scuttle blast and burn as a wreck, so the map
      // is cleared with the same smoke and tow-away as any other destruction.
      if (!jeep.driverId && !jeep.passengerId && this.world.serverTime - jeep.idleSince >= JEEP_IDLE_LIFETIME_SECONDS) {
        jeep.wreck = true; jeep.speed = 0; jeep.wreckUntil = this.world.serverTime + WRECK_LIFETIME_SECONDS;
        this.botJeepVehicleCooldown.delete(jeep.id);
        this.broadcast({ type: 'jeepExploded', jeepId: jeep.id, position: { ...jeep.position } });
        removed = true;
        continue;
      }
      const driver = jeep.driverId ? this.players.get(jeep.driverId) : undefined;
      if (!driver || driver.isDead || driver.isSpectating) { if (jeep.driverId) this.exitJeep(jeep.driverId, true); continue; }
      const passenger = jeep.passengerId ? this.players.get(jeep.passengerId) : undefined;
      if (jeep.passengerId && (!passenger || passenger.isDead || passenger.isSpectating)) this.exitJeep(jeep.passengerId, true);
      if (this.world.serverTime - jeep.lastInput > 0.5) { jeep.throttle = 0; jeep.steering = 0; jeep.brake = true; }
      const spec = vehicleSpec(jeep.kind);
      const targetSpeed = jeep.brake ? 0 : jeep.throttle * (jeep.throttle < 0 ? spec.reverseSpeed : spec.topSpeed);
      jeep.speed += Math.max(-spec.acceleration * step, Math.min(spec.acceleration * step, targetSpeed - jeep.speed));
      const turn = jeep.steering * Math.min(Math.abs(jeep.speed) / spec.fullTurnSpeed, 1) * (jeep.speed < 0 ? -1 : 1) * spec.turnRate * step;
      const yaw = jeep.yaw + turn;
      const x = jeep.position.x - Math.sin(yaw) * jeep.speed * step;
      const z = jeep.position.z - Math.cos(yaw) * jeep.speed * step;
      const y = this.jeepGround({ x, y: jeep.position.y, z }, yaw, spec);
      if (y !== null && this.jeepClear({ x, y, z }, yaw, spec, jeep.id, driver.id, jeep.passengerId ? [jeep.passengerId] : [])) {
        jeep.position = { x, y, z }; jeep.yaw = yaw;
      } else jeep.speed = 0;
      driver.position = { ...jeep.position };
      const seatedPassenger = jeep.passengerId ? this.players.get(jeep.passengerId) : undefined;
      if (seatedPassenger && !seatedPassenger.isDead) {
        seatedPassenger.position = { ...jeep.position };
        seatedPassenger.velocity = { x: 0, y: 0, z: 0 };
      }
    }
    this.jeepSync += dt;
    if (removed || this.jeepSync >= 0.1) { this.jeepSync = 0; this.broadcastJeeps(); }
  }

  /** Vehicles keep whole HP: a fractional weapon or blast hit is rounded once,
   *  here, so the synced number never shows a part point of damage. */
  private damageJeep(jeep: ServerJeep, damage: number, shooterId?: string, source: VehicleDamageSource = 'smallArms'): void {
    if (jeep.wreck || !(damage > 0)) return;
    const taken = vehicleDamageTaken(jeep.kind, source, damage);
    // The wire carries the damage but not its source, so a host that wants the
    // armour rule in numbers (a live test, a balance run) turns this on. Off by
    // default: it is one line per hit, not a gameplay change.
    const auditDamage = process.env.LOG_VEHICLE_DAMAGE === '1';
    if (!(taken > 0)) {
      if (auditDamage) {
        log.info(`vehicle damage id=${jeep.id} kind=${jeep.kind} source=${source} raw=${Math.round(damage)} applied=0 hp=${jeep.hp}`);
      }
      return;
    }
    const applied = Math.max(1, Math.round(taken));
    jeep.hp = Math.max(0, jeep.hp - applied);
    if (auditDamage) {
      log.info(`vehicle damage id=${jeep.id} kind=${jeep.kind} source=${source} raw=${Math.round(damage)} applied=${applied} hp=${jeep.hp}`);
    }
    // Only attributed fire (a player's round or an MG nest they fired) gets a
    // damage event. Bots and blast splash stay silent, as they have no shooter
    // to credit and no hull-impact feedback to send.
    if (shooterId) {
      this.broadcast({
        type: 'jeepDamaged', jeepId: jeep.id, damage: applied, shooterId,
        position: { ...jeep.position },
      });
    }
    if (jeep.hp === 0) {
      // The driver's exit also puts the passenger out: a jeep cannot carry a
      // passenger without a driver.
      if (jeep.driverId) this.exitJeep(jeep.driverId, true);
      jeep.wreck = true; jeep.speed = 0; jeep.wreckUntil = this.world.serverTime + WRECK_LIFETIME_SECONDS;
    }
    this.broadcastJeeps();
  }

  /** Spent rounds hurt structures too; at zero hp the build becomes a smoking
   *  wreck that no longer counts against its team's limit. */
  private damageEmplacement(emplacementId: string, damage: number): void {
    const emplacement = this.emplacements.get(emplacementId);
    if (!emplacement || emplacement.wreck || !(damage > 0)) return;
    const maxHp = emplacementSpec(emplacement.kind)?.maxHp ?? 0;
    // Builds keep whole HP: round the hit once, here, so every caller (rounds,
    // blast splash) leaves the structure at an integer.
    const applied = Math.max(1, Math.round(damage));
    emplacement.hp = Math.max(0, emplacement.hp - applied);
    // Send a discrete hit event so the client can flash the build and show a
    // health bar; the full-list broadcast that follows is only for position/
    // yaw sync and removal, not for damage feedback.
    this.broadcast({
      type: 'emplacementDamaged',
      emplacementId,
      damage: applied,
      hp: emplacement.hp,
      maxHp,
    });
    if (emplacement.hp > 0) {
      this.broadcastEmplacements();
      return;
    }
    this.wreckEmplacement(emplacement);
  }

  /** Keep a destroyed build on the map as a smoking wreck for a few minutes.
   *  Its gunner is set down, its ammo and cargo are lost, and it stops counting
   *  toward the team limit immediately. */
  private wreckEmplacement(emplacement: EmplacementSnapshot): void {
    if (emplacement.wreck) return;
    if (emplacement.gunnerId) this.dismountEmplacement(emplacement.gunnerId, true);
    emplacement.wreck = true;
    emplacement.gunnerId = null;
    emplacement.ammo = 0;
    emplacement.stock = 0;
    this.emplacementFireAt.delete(emplacement.id);
    this.emplacementWreckUntil.set(emplacement.id, this.world.serverTime + WRECK_LIFETIME_SECONDS);
    this.broadcastEmplacements();
  }

  /** Drop wrecks whose smoke has burned out. */
  private updateEmplacements(): void {
    if (this.emplacementWreckUntil.size === 0) return;
    let removed = false;
    for (const [id, until] of this.emplacementWreckUntil) {
      if (this.world.serverTime < until) continue;
      // Wrecking a build already put its gunner out, so only the husk is left.
      this.emplacementWreckUntil.delete(id);
      this.emplacements.delete(id);
      this.emplacementGrid.delete(id);
      this.emplacementFireAt.delete(id);
      removed = true;
    }
    if (removed) this.broadcastEmplacements();
  }

  /** Take a structure off the map; a gunner inside it is put back on the ground. */
  private removeEmplacement(emplacement: EmplacementSnapshot): void {
    if (emplacement.gunnerId) this.dismountEmplacement(emplacement.gunnerId, true);
    this.emplacements.delete(emplacement.id);
    this.emplacementGrid.delete(emplacement.id);
    this.emplacementWreckUntil.delete(emplacement.id);
    this.emplacementFireAt.delete(emplacement.id);
    this.broadcastEmplacements();
  }

  /** Ray versus a placed structure; terrain still occludes hits. */
  private hitEmplacement(origin: Position, direction: Position, maxDist: number, team: 'red' | 'blue'): { emplacement: EmplacementSnapshot; distance: number } | null {
    let best: { emplacement: EmplacementSnapshot; distance: number } | null = null;
    for (const emplacement of this.emplacements.values()) {
      if (emplacement.wreck || emplacement.team === team) continue;
      const spec = emplacementSpec(emplacement.kind);
      if (!spec) continue;
      let near = 0;
      let far = maxDist;
      const cos = Math.cos(emplacement.yaw);
      const sin = Math.sin(emplacement.yaw);
      const dx = origin.x - emplacement.position.x;
      const dz = origin.z - emplacement.position.z;
      const localX = cos * dx - sin * dz;
      const localZ = sin * dx + cos * dz;
      const localDirX = cos * direction.x - sin * direction.z;
      const localDirZ = sin * direction.x + cos * direction.z;
      const slabs: Array<[number, number, number, number]> = [
        [localX, localDirX, -spec.halfWidth, spec.halfWidth],
        [origin.y, direction.y, emplacement.position.y, emplacement.position.y + spec.height],
        [localZ, localDirZ, -spec.halfLength, spec.halfLength],
      ];
      for (const [o, d, low, high] of slabs) {
        if (Math.abs(d) < 1e-8) {
          if (o < low || o > high) { far = -1; break; }
          continue;
        }
        const a = (low - o) / d;
        const b = (high - o) / d;
        near = Math.max(near, Math.min(a, b));
        far = Math.min(far, Math.max(a, b));
      }
      if (near <= far && near <= maxDist && (!best || near < best.distance)) best = { emplacement, distance: near };
    }
    return best;
  }

  /** Ray versus a rotated jeep bounding box; terrain still occludes hits. */
  private hitJeep(origin: Position, direction: Position, maxDist: number, team: 'red' | 'blue'): { jeep: ServerJeep; distance: number } | null {
    let best: { jeep: ServerJeep; distance: number } | null = null;
    for (const jeep of this.jeeps.values()) {
      if (jeep.wreck || jeep.team === team) continue;
      // The offline Beta runs the same shared slab test, so the two sides
      // cannot disagree about what bodywork stops a round.
      const near = rayVehicleDistance(origin, direction, jeep, vehicleSpec(jeep.kind), maxDist);
      if (near !== null && (!best || near < best.distance)) best = { jeep, distance: near };
    }
    return best;
  }

  private getWorkshops(): Workshops {
    const make = (team: 'red' | 'blue') => {
      const { x, z } = WORKSHOP_CENTERS[team];
      return { position: { x, y: GROUND_LEVEL + 0.5, z }, stock: this.workshopStock[team], capacity: WORKSHOP_CAPACITY };
    };
    return { red: make('red'), blue: make('blue') };
  }

  private broadcastWorkshops(): void {
    this.broadcast({ type: 'workshopsUpdated', workshops: this.getWorkshops() });
  }

  /** Blueprints are per player: only the crafter sees their own bench slots. */
  private broadcastBlueprints(playerId: string): void {
    const player = this.players.get(playerId);
    if (player) this.broadcastTeamBlueprints(player.team);
  }

  /** Each teammate gets their own slots plus the team's blueprint tally, which
   *  the bench counts against the per-team limit alongside placed builds. */
  private broadcastTeamBlueprints(team: 'red' | 'blue'): void {
    const teamBlueprints = this.teamBlueprintCounts(team);
    for (const [id, mate] of this.players) {
      if (mate.team !== team) continue;
      this.sendToPlayer(id, {
        type: 'blueprintsUpdated',
        blueprints: [...(this.craftedBlueprints.get(id) ?? [null, null, null])] as BlueprintSlots,
        teamBlueprints,
      });
    }
  }

  /** Spares of one kind a team is holding. The limit checks need this single
   *  number; building the full per-kind map for it was wasted work. */
  private spareCount(team: 'red' | 'blue', kind: EmplacementKind): number {
    let spares = 0;
    for (const [id, slots] of this.craftedBlueprints) {
      if (this.players.get(id)?.team !== team) continue;
      for (const held of slots) if (held === kind) spares++;
    }
    return spares;
  }

  /** Blueprints this team is holding in slots right now, by kind. Each one will
   *  take a team slot when it is placed, so the limit has to count them. */
  private teamBlueprintCounts(team: 'red' | 'blue'): BlueprintCounts {
    const counts: BlueprintCounts = {};
    for (const [id, slots] of this.craftedBlueprints) {
      if (this.players.get(id)?.team !== team) continue;
      for (const kind of slots) {
        if (kind) counts[kind] = (counts[kind] ?? 0) + 1;
      }
    }
    return counts;
  }

  private resetResources(playerId: string): void {
    this.depositableBlocks.set(playerId, 0);
    this.sendToPlayer(playerId, { type: 'resourcesUpdated', depositable: 0 });
  }

  /** Craft one blueprint into the requested slot at this team's bench. Charges
   *  the full spec cost from that team's stockpile and stores the kind in the
   *  slot so subsequent placement can consume it. Rejected (cheap) rejections
   *  never touch stock — the bench is expensive and final. */
  private craftBlueprint(playerId: string, kind: unknown, slot: unknown): void {
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating || this.roundPhase !== 'live') {
      return this.emplacementMessage(playerId, 'Cannot craft right now');
    }
    if (typeof kind !== 'string' || !emplacementSpec(kind)) {
      return this.emplacementMessage(playerId, 'That is not a real blueprint');
    }
    if (!this.validSlot(slot)) {
      return this.emplacementMessage(playerId, 'Choose slot 1, 2 or 3');
    }
    if (!this.atBench(player)) {
      return this.emplacementMessage(playerId, 'Stand at your blueprint bench to craft');
    }

    const slots = this.craftedBlueprints.get(playerId) ?? [null, null, null];
    if (slots[slot] !== null) {
      return this.emplacementMessage(playerId, 'That slot already has a blueprint in it');
    }

    const spec = emplacementSpec(kind)!;
    if (spec.kind === 'ammoCache' && !this.betaDev) {
      return this.emplacementMessage(playerId, 'That is not a real blueprint');
    }
    // The team limit is a placement rule, but charging for a blueprint that can
    // never be placed burns team stock for nothing: refuse it at the bench too.
    // Blueprints in this player's slots will take a team slot when placed, so
    // they count as well — otherwise the bench sells a spare that cannot go down.
    const limit = emplacementTeamLimit(spec.kind, this.betaDev);
    const built = this.builtCount(player.team, spec.kind);
    const spares = this.spareCount(player.team, spec.kind);
    if (built + spares >= limit) {
      const spareSlot = slots.indexOf(spec.kind);
      return this.emplacementMessage(
        playerId,
        built >= limit
          ? emplacementLimitNote(spec.kind, built, limit)
          : spareSlot !== -1
            ? `${EMPLACEMENT_LABELS[spec.kind]} already in slot ${spareSlot + 5} — place it before crafting another`
            : `A teammate is holding ${spares} ${EMPLACEMENT_LABELS[spec.kind]} blueprint${spares === 1 ? '' : 's'} — the team limit is full`,
      );
    }
    if (this.workshopStock[player.team] < spec.cost) {
      return this.emplacementMessage(playerId, 'Not enough workshop blocks for that build');
    }

    this.workshopStock[player.team] -= spec.cost;
    slots[slot] = spec.kind;
    this.craftedBlueprints.set(playerId, slots);
    this.broadcastWorkshops();
    this.broadcastBlueprints(playerId);
  }

  /** Buy one magazine of the equipped gun at this team's bench, paid from the
   *  workshop stock. Reach, stock and pouch space are checked before anything
   *  is charged, so a refused purchase never costs the team blocks. */
  private craftAmmo(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating || this.roundPhase !== 'live') {
      return this.ammoMessage(playerId, 'Cannot buy ammo right now');
    }
    const stats = gunStats(player.equipment);
    if (!stats) {
      return this.ammoMessage(playerId, 'Equip a rifle or SMG to buy ammo');
    }
    if (!this.atBench(player)) {
      return this.ammoMessage(playerId, 'Stand at your blueprint bench to buy ammo');
    }
    if (player.reserveAmmo + stats.magazineSize > player.reserveCapacity()) {
      return this.ammoMessage(playerId, 'Your ammo pouch is full');
    }
    if (this.workshopStock[player.team] < stats.ammoCost) {
      return this.ammoMessage(playerId, 'Not enough workshop blocks for a magazine');
    }

    this.workshopStock[player.team] -= stats.ammoCost;
    player.reserveAmmo += stats.magazineSize;
    this.broadcastWorkshops();
    this.sendToPlayer(playerId, { type: 'playerUpdated', playerId, state: this.wireStateOf(player) });
    this.ammoMessage(playerId, `🔫 ${stats.name} magazine loaded into your pouch · -${stats.ammoCost} blocks`);
  }

  private ammoMessage(playerId: string, message: string): void {
    this.sendToPlayer(playerId, { type: 'ammoMessage', message });
  }

  /** Buy one carried shell pack at the bench, paid from the team stock. The
   *  pack is loaded beside a gun later, so a gunner can carry rounds forward
   *  instead of walking the gun back to spawn. */
  private craftShellPack(playerId: string): void {
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating || this.roundPhase !== 'live') {
      return this.emplacementMessage(playerId, 'Cannot buy a shell pack right now');
    }
    if (player.shellPacks >= SHELL_PACK_LIMIT) {
      return this.emplacementMessage(playerId, `You already carry ${SHELL_PACK_LIMIT} shell packs`);
    }
    if (!this.atBench(player)) {
      return this.emplacementMessage(playerId, 'Stand at your blueprint bench to buy a shell pack');
    }
    if (this.workshopStock[player.team] < SHELL_PACK_COST) {
      return this.emplacementMessage(playerId, 'Not enough workshop blocks for a shell pack');
    }
    this.workshopStock[player.team] -= SHELL_PACK_COST;
    player.shellPacks += 1;
    this.broadcastWorkshops();
    this.sendToPlayer(playerId, { type: 'playerUpdated', playerId, state: this.wireStateOf(player) });
    this.emplacementMessage(
      playerId,
      `🐚 Shell pack ready (${player.shellPacks}/${SHELL_PACK_LIMIT}) · -${SHELL_PACK_COST} blocks`,
    );
  }

  /** Load one shell pack into a friendly cannon or mortar. A pack in hand is
   *  spent first; beside the gun, blocks can buy one directly so a gunner does
   *  not have to walk back to the bench. A pack only loads when it fits whole,
   *  so no shell is ever paid for and discarded. */
  private loadShellPack(playerId: string, emplacementId: unknown): void {
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating || this.roundPhase !== 'live') {
      return this.emplacementMessage(playerId, 'Cannot load shells right now');
    }
    if (typeof emplacementId !== 'string') return;
    const emplacement = this.emplacements.get(emplacementId);
    if (!emplacement || emplacement.wreck) return;
    if (emplacement.team !== player.team) return this.emplacementMessage(playerId, 'That gun belongs to the other team');
    const rounds = SHELL_PACK_ROUNDS[emplacement.kind];
    if (!rounds) return this.emplacementMessage(playerId, 'Only cannons and mortars take shell packs');
    const cap = emplacementAmmoCap(emplacement.kind);
    if (emplacement.ammo >= cap) return this.emplacementMessage(playerId, 'That gun is already full');
    // A pack is only loaded when it fits whole: charging 30 blocks for one
    // shell because the belt was nearly full is a bad deal, and silently
    // discarding the rest is worse.
    if (emplacement.ammo + rounds > cap) {
      return this.emplacementMessage(
        playerId,
        `No room for a full pack — ${emplacement.ammo}/${cap} rounds. Fire some first`,
      );
    }

    // The gunner is already at the seat; anyone else must walk up to the gun.
    const manning = emplacement.gunnerId === playerId;
    const distance = Math.hypot(
      player.position.x - emplacement.position.x,
      player.position.y - emplacement.position.y,
      player.position.z - emplacement.position.z,
    );
    if (!manning && distance > EMPLACEMENT_USE_REACH) {
      return this.emplacementMessage(playerId, 'Walk up to the gun to load shells');
    }

    let bought = false;
    if (player.shellPacks > 0) {
      player.shellPacks -= 1;
    } else {
      if (this.workshopStock[player.team] < SHELL_PACK_COST) {
        return this.emplacementMessage(
          playerId,
          `No shell pack in hand — buy one here or at the bench (${SHELL_PACK_COST} blocks)`,
        );
      }
      this.workshopStock[player.team] -= SHELL_PACK_COST;
      bought = true;
      this.broadcastWorkshops();
    }

    const loaded = rounds; // the room check above guarantees a whole pack fits
    emplacement.ammo += loaded;
    this.broadcastEmplacements();
    this.sendToPlayer(playerId, { type: 'playerUpdated', playerId, state: this.wireStateOf(player) });
    this.emplacementMessage(
      playerId,
      `Loaded ${loaded} ${emplacement.kind} shell${loaded === 1 ? '' : 's'} · ${emplacement.ammo}/${cap} rounds`
        + (bought ? ` · -${SHELL_PACK_COST} blocks` : ''),
    );
  }

  /** A dry cannon or mortar reloads itself from the gunner's pouch: the shot
   *  after the last round spends a carried pack, so the seat never sits on dead
   *  hardware and nobody has to press the load key. Bots carry no pouch and
   *  keep buying packs out of team stock on their supply errand. */
  private autoLoadDryGun(emplacement: EmplacementSnapshot, gunner: ServerPlayer): void {
    const load = autoShellPack(
      emplacement.kind, emplacement.ammo, emplacementAmmoCap(emplacement.kind), gunner.shellPacks,
    );
    if (!load) return;
    emplacement.ammo = load.ammo;
    gunner.shellPacks = load.packs;
    this.broadcastEmplacements();
    this.sendToPlayer(gunner.id, { type: 'playerUpdated', playerId: gunner.id, state: this.wireStateOf(gunner) });
    this.emplacementMessage(gunner.id, load.message);
  }

  /** A tank cannon reloads from the crew's pouch by the same rule: one pack is
   *  five cannon rounds and the fixed load is the cap, so the driver pays with a
   *  pack instead of parking a gun with no shells. */
  private autoLoadDryTank(tank: ServerJeep, crew: ServerPlayer): void {
    const spec = vehicleSpec('tank').cannon;
    if (!spec) return;
    const load = autoShellPack('cannon', tank.cannonRounds, spec.rounds, crew.shellPacks);
    if (!load) return;
    tank.cannonRounds = load.ammo;
    crew.shellPacks = load.packs;
    this.sendToPlayer(crew.id, { type: 'playerUpdated', playerId: crew.id, state: this.wireStateOf(crew) });
    this.jeepMessage(crew.id, load.message);
  }

  private depositWorkshop(playerId: string, team: unknown): void {
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating || this.roundPhase !== 'live' || !isTeam(team) || player.team !== team) return;
    const position = this.getWorkshops()[team].position;
    if (Math.hypot(player.position.x - position.x, player.position.y - position.y, player.position.z - position.z) > WORKSHOP_REACH) return;
    // Only natural terrain mined this life can be banked. The free spawn/respawn
    // stack stays a build grant, otherwise a player could die, respawn and
    // deposit it forever to fill team stock without mining a block — except on a
    // Dev Mode server, whose sandbox banks the spawn stack exactly as the
    // offline Dev Mode match does. Recovered build blocks still return to that
    // free stack rather than the mined tally.
    const mined = this.depositableBlocks.get(playerId) ?? 0;
    const spawn = this.devMode ? (this.inventories.get(playerId) ?? 0) : 0;
    const amount = Math.min(mined + spawn, WORKSHOP_CAPACITY - this.workshopStock[team]);
    if (amount <= 0) return;
    // Mined blocks are spent first, then the Dev Mode spawn stack, so a mixed
    // deposit cannot strand mined stock behind it.
    const fromMined = Math.min(mined, amount);
    this.depositableBlocks.set(playerId, mined - fromMined);
    this.sendToPlayer(playerId, { type: 'resourcesUpdated', depositable: mined - fromMined });
    const fromStack = amount - fromMined;
    if (fromStack > 0) {
      const inventory = (this.inventories.get(playerId) ?? 0) - fromStack;
      this.inventories.set(playerId, inventory);
      this.sendToPlayer(playerId, { type: 'inventoryUpdated', inventory });
    }
    this.workshopStock[team] += amount;
    this.broadcastWorkshops();
  }

  /** A forward supply crate: mined blocks go in so a squad can resupply away
   *  from the workshop, and teammates draw them back into build inventory.
   *  Server-validated team, reach and capacity; the crate's stock dies with it. */
  private useSupplyCrate(playerId: string, emplacementId: unknown, action: unknown): void {
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating || this.roundPhase !== 'live') return;
    if (typeof emplacementId !== 'string' || (action !== 'deposit' && action !== 'draw')) return;
    const crate = this.emplacements.get(emplacementId);
    if (!crate || crate.wreck || crate.kind !== 'supplyCrate') return this.emplacementMessage(playerId, 'That build is not a supply crate');
    if (crate.team !== player.team) return this.emplacementMessage(playerId, 'That crate belongs to the other team');
    const distance = Math.hypot(
      player.position.x - crate.position.x,
      player.position.y - crate.position.y,
      player.position.z - crate.position.z,
    );
    if (distance > EMPLACEMENT_USE_REACH) return this.emplacementMessage(playerId, 'Walk up to the crate to use it');

    if (action === 'deposit') {
      const carried = this.depositableBlocks.get(playerId) ?? 0;
      const amount = Math.min(carried, SUPPLY_CRATE_CAPACITY - crate.stock);
      if (amount <= 0) {
        return this.emplacementMessage(playerId, carried > 0 ? 'The crate is full' : 'Mine blocks to fill the crate');
      }
      crate.stock += amount;
      this.depositableBlocks.set(playerId, carried - amount);
      this.sendToPlayer(playerId, { type: 'resourcesUpdated', depositable: carried - amount });
    } else {
      if (crate.stock <= 0) return this.emplacementMessage(playerId, 'The crate is empty');
      const amount = Math.min(SUPPLY_CRATE_DRAW, crate.stock);
      crate.stock -= amount;
      const inventory = (this.inventories.get(playerId) ?? 0) + amount;
      this.inventories.set(playerId, inventory);
      this.sendToPlayer(playerId, { type: 'inventoryUpdated', inventory });
    }
    this.broadcastEmplacements();
  }
  
  // Flag positions (must match client)
  // Getters, not field initializers: the constructor applies the host's map
  // size before anything derives a position, and a captured field would keep
  // the 640 m stand coordinates on a resized arena.
  private get BLUE_FLAG_POS() { return BLUE_FLAG_POS; }
  private get RED_FLAG_POS() { return RED_FLAG_POS; }
  private readonly CAPTURE_DISTANCE = FLAG_PICKUP_RADIUS; // Pickup radius, shared with the offline match
  /** Distance from home base that scores. One rule for the automatic and the
   *  client-driven path; they used to disagree (6.5 vs 7.0). */
  private readonly CAPTURE_SCORE_RADIUS = 7.0;
  /** How far from the player's body a build request may target. */
  /** Beta development rules: `SERVER_BETA=1` on the server, `?mode=beta` on the
   *  client. Read lazily so a host or a test can flip it without a restart. */
  private get betaDev(): boolean {
    return process.env.SERVER_BETA === '1' || process.env.SERVER_BETA === 'true';
  }

  private readonly BUILD_REACH = 6.5;
  
  // Flag state tracking
  private blueFlagAtBase: boolean = true;
  private redFlagAtBase: boolean = true;
  private blueFlagCarrier: string | null = null; // Player ID carrying blue flag
  private redFlagCarrier: string | null = null; // Player ID carrying red flag
  private blueFlagRespawnTimer: number = 0; // Disappears while respawning after capture
  private redFlagRespawnTimer: number = 0; // Disappears while respawning after capture
  private droppedFlags: Array<{ position: Position; team: 'red' | 'blue'; respawnTimer: number }> = [];

  // Respawn timers for networked players (client is authoritative on movement;
  // the server schedules respawns itself so dead players don't ghost-update)
  private respawnTimers: Map<string, number> = new Map();

  /** Persistent IP ban list shared with the admin CLI via BAN_FILE. */
  readonly bans: BanStore = BanStore.default();

  /** Session start time per player, for the audit leave line's duration. */
  private joinedAt = new Map<string, number>();
  /** One audit line per death, only when the host opted in (LOG_DEATHS=1). */
  private readonly logDeaths: boolean = process.env.LOG_DEATHS === '1';

  constructor() {
    // settingsBoot.ts has already put the resolved SERVER_MAP_SIZE in the
    // environment before this module's first game is constructed. Both the
    // world array and every scaled flag/spawn/workshop position read it here.
    const requestedMapSize = Number(process.env.SERVER_MAP_SIZE);
    applyWorldSize(Number.isFinite(requestedMapSize) && requestedMapSize > 0 ? requestedMapSize : DEFAULT_WORLD_SIZE);
    this.world = new ServerWorld();
    this.bans.loadFromDisk();
    log.info(`initialized (ban file: ${this.bans.filePath}, bans active: ${this.bans.list().length})`);
    this.spawnDefaultBots();
  }

  // ---------------- AI Bots ----------------

  /** Bot that took a spectating human's slot, keyed by the human's id. */
  private spectatorReplacements = new Map<string, string>();

  /** Furthest a shot may be rewound. This cap is what a tampered client could
   *  gain from reporting a huge latency, so it stays under a quarter second
   *  (about two metres at walking speed). */
  private static readonly MAX_REWIND_SECONDS = 0.25;
  /** Remote bodies are drawn from snapshots that arrive late and are smoothed
   *  toward the newest one (`mesh.position.lerp(..., dt * 14)`), so the shooter's
   *  screen is behind the server by about half the round trip plus this lag. */
  private static readonly REMOTE_SMOOTHING_SECONDS = 0.07;
  /** A ping reading older than this is dropped from the scoreboard table.
   *  Probes run every two seconds, so this allows four missed answers. */
  private static readonly PING_READING_MAX_AGE_MS = 10_000;
  /** One second of 20 Hz snapshots: enough to cover the whole rewind cap. */
  private static readonly HISTORY_SECONDS = 1.0;

  /** Every body's positions by rewind-clock time, newest last. */
  private positionHistory = new Map<string, Array<{ t: number; x: number; y: number; z: number }>>();
  /** Latency the client last reported with a shot, in milliseconds. */
  private reportedLatency = new Map<string, number>();
  /** Round trip measured by the host's own probe, per player id. This is the
   *  number every client sees for every other player on the Tab scoreboard, so
   *  it is timed host-side instead of trusting a client's self-report. */
  private latencyByPlayer = new Map<string, number>();
  /** When each ping reading was last refreshed. A client that stops answering
   *  probes must not keep its last number on every scoreboard forever. */
  private latencySeenAt = new Map<string, number>();
  private latencyProbeAt = 0;

  /** Names for every bot the server spawns itself — the opening roster, the
   *  backfill for a vacated seat, and the stand-in for a spectating human.
   *  Callsigns, so a roster reads as soldiers rather than a numbered list;
   *  numbering stays only as the fallback once the pool is used up. */
  private static readonly BOT_CALLSIGNS = [
    'Ash', 'Bishop', 'Cobalt', 'Delta', 'Ember', 'Falcon', 'Ghost', 'Havoc',
    'Ironside', 'Juno', 'Kestrel', 'Lancer', 'Maverick', 'Nomad', 'Onyx', 'Pilot',
    'Quill', 'Raven', 'Saber', 'Talon', 'Umber', 'Vandal', 'Warden', 'Xenon',
    'Yeti', 'Zulu', 'Anvil', 'Bastion', 'Cinder', 'Drift', 'Echo', 'Flint',
    'Granite', 'Hollow', 'Ivory', 'Jasper', 'Kite', 'Lynx', 'Meteor', 'Nova',
    'Osprey', 'Pike', 'Quarry', 'Rogue', 'Sparrow', 'Tundra', 'Ursa', 'Viper',
    'Wraith', 'Zenith',
  ];

  /** Lower-cased names already on the roster, so a new name stays unique. */
  private namesInUse(): Set<string> {
    return new Set([...this.players.values()].map((p) => (p.name ?? '').toLowerCase()));
  }

  /** Name for a new bot: a callsign prefixed Bot, unique against the roster. */
  private nextBotName(): string {
    const taken = this.namesInUse();
    const pool = ServerGame.BOT_CALLSIGNS;
    for (let attempt = 0; attempt < 200; attempt++) {
      const name = `Bot ${pool[Math.floor(Math.random() * pool.length)]}`;
      if (!taken.has(name.toLowerCase())) return name;
    }
    // Every callsign is taken: only a roster larger than the pool gets here.
    for (let n = 1; ; n++) {
      const name = `Bot ${n}`;
      if (!taken.has(name.toLowerCase())) return name;
    }
  }

  /** A player who typed no name still joins as a soldier, never as "unnamed". */
  private defaultSoldierName(): string {
    const taken = this.namesInUse();
    for (let attempt = 0; attempt < 200; attempt++) {
      const name = `Soldier_${100 + Math.floor(Math.random() * 900)}`;
      if (!taken.has(name.toLowerCase())) return name;
    }
    // The random range is full: take the first free number instead.
    for (let n = 100; n < 10000; n++) {
      const name = `Soldier_${n}`;
      if (!taken.has(name.toLowerCase())) return name;
    }
    return 'Soldier_0';
  }

  /** Keep the last second of every body's positions, so a shot can be tested
   *  against where the shooter's screen had the target when they fired. */
  private recordPositions(): void {
    const now = this.world.serverTime;
    const cutoff = now - ServerGame.HISTORY_SECONDS;
    for (const [id, player] of this.players) {
      let history = this.positionHistory.get(id);
      if (!history) {
        history = [];
        this.positionHistory.set(id, history);
      }
      // An expired sample is moved to the tail and overwritten with the new
      // one: the ring stays sorted and a steady tick allocates nothing.
      let sample = history.length > 2 && history[0].t < cutoff ? history.shift()! : null;
      while (history.length > 2 && history[0].t < cutoff) history.shift();
      if (sample) {
        sample.t = now;
        sample.x = player.position.x;
        sample.y = player.position.y;
        sample.z = player.position.z;
      } else {
        sample = { t: now, x: player.position.x, y: player.position.y, z: player.position.z };
      }
      history.push(sample);
    }
  }

  /** Where `playerId` stood `seconds` ago, or null when there is nothing to
   *  rewind to. Damage always lands on the live body; only the hit test moves. */
  private rewoundPosition(playerId: string, seconds: number): Position | null {
    if (!(seconds > 0)) return null;
    const history = this.positionHistory.get(playerId);
    if (!history || history.length === 0) return null;
    const want = this.world.serverTime - seconds;
    let best = history[0];
    for (const sample of history) {
      if (Math.abs(sample.t - want) < Math.abs(best.t - want)) best = sample;
    }
    return { x: best.x, y: best.y, z: best.z };
  }

  /** How far back a shot from `playerId` is rewound: half the round trip the
   *  client measured (the time the target's position spent in flight) plus the
   *  smoothing lag of the shooter's own view, capped. A client may report a
   *  larger latency, but never more than the cap, and the muzzle itself is
   *  validated separately against the shooter's live position. */
  private shotRewindSeconds(playerId: string, clientLatencyMs?: number): number {
    const reported = Number(clientLatencyMs);
    if (Number.isFinite(reported) && reported >= 0) {
      this.reportedLatency.set(playerId, Math.min(reported, 1000));
    }
    const rttMs = this.reportedLatency.get(playerId) ?? 0;
    const seconds = rttMs / 2000 + ServerGame.REMOTE_SMOOTHING_SECONDS;
    return Math.min(seconds, ServerGame.MAX_REWIND_SECONDS);
  }

  /** Spawn a balanced set of AI bots (flank / camp / build / trench behaviors).
   *  Default fills the match to 15v15; humans replacing bots via makeRoomForHuman(). */
  spawnDefaultBots(countPerTeam: number = botCountFromEnv()): void {
    // Interleave the sides rather than filling blue first, so a half-started
    // roster is not lopsided and the last bot added is not always a blue one.
    for (let n = 0; n < countPerTeam; n++) {
      this.addBot('blue', this.nextBotName());
      this.addBot('red', this.nextBotName());
    }
  }

  /** Kick one bot off the human's newly chosen team so teams stay balanced
   *  and total roster size stays constant (e.g. 15 per side in a 15v15). */
  private makeRoomForHuman(team: 'red' | 'blue'): void {
    if (!team) return;
    const standIns = new Set(this.spectatorReplacements.values());
    const bots = [...this.players.values()].filter(
      (p): p is ServerBot => p instanceof ServerBot && p.team === team && !standIns.has(p.id),
    );
    if (bots.length === 0) return; // no bots left on this team — allow overflow
    // Remove the most recently added bot (last spawned) for a stable feel.
    const victim = bots[bots.length - 1];
    log.info(`human joined ${team} — retiring bot "${victim.name}" (${victim.id}) to keep balance`);
    // Kill it where it stands, so the slot change reads as a death in the
    // arena and any carried flag drops, instead of a body fading out.
    if (!victim.isDead) {
      victim.hp = 0;
      victim.isDead = true;
      this.broadcast({ type: 'playerDied', playerId: victim.id });
      this.broadcast({ type: 'playerUpdated', playerId: victim.id, state: this.wireStateOf(victim) });
    }
    this.removeBot(victim.id);
  }

  /** Spectating takes the body out of the round (the camera is a dev tool, not
   *  an immortal player): it dies where it stands and a bot takes the vacant
   *  slot, so the teams keep the same number of bodies while somebody watches.
   *  `returnFromSpectator` trades the bot back for the human. */
  private killBodyIntoSpectator(player: ServerPlayer): void {
    const playerId = player.id;
    if (!player.isDead) {
      player.hp = 0;
      player.isDead = true;
      this.handlePlayerDeath(playerId, false); // flag, jeep and gun seat — no death
      this.broadcast({ type: 'playerDied', playerId });
      this.broadcast({ type: 'playerUpdated', playerId, state: this.wireStateOf(player) });
      // The body starts its normal death clock now. Time in the camera counts,
      // so leaving spectator early cannot skip the wait: only the scheduled
      // respawn revives it. The loop drops an expired clock for a spectator
      // instead of reviving it mid-watch.
      this.respawnTimers.set(playerId, this.respawnSeconds);
    }
    // Count every body on the team, the way the roster does, and leave out the
    // spectator itself. Counting only living bodies read a dead teammate who is
    // waiting to respawn as a free slot, so entering spectator mode beside one
    // added a stand-in bot on top of a full team: the HUD showed 16v15 and the
    // extra bot stayed for good when the spectator left.
    const target = botCountFromEnv();
    const bodies = [...this.players.entries()].filter(([id, p]) =>
      id !== playerId
      && p.team === player.team
      && this.isRosterBody(id, p)
      && !(p.isSpectating && this.spectatorReplacements.has(id)),
    ).length;
    if (bodies >= target) return;
    const botId = this.addBot(player.team, this.nextBotName());
    this.spectatorReplacements.set(playerId, botId);
    log.info(`bot ${botId} took the slot freed by spectating id=${playerId} team=${player.team}`);
  }

  /** Leaving spectator mode hands the slot back to the human: the stand-in bot
   *  retires and the player respawns at their own base. */
  private returnFromSpectator(player: ServerPlayer): void {
    const standIn = this.spectatorReplacements.get(player.id);
    this.spectatorReplacements.delete(player.id);
    // The stand-in leaves the roster so the human can have the slot back. That
    // is an administrative retirement, not a kill: counting it added a death
    // to the scoreboard with no `playerDied` to match it.
    if (standIn) this.removeBot(standIn, false);
    if (this.respawnTimers.has(player.id)) {
      // The death clock that entering the camera started is still running.
      // The seat comes back, but not the body: the scheduled respawn revives
      // it at base, so leaving early cannot skip the normal death wait.
      this.broadcast({ type: 'playerUpdated', playerId: player.id, state: this.wireStateOf(player) });
      log.info(`player ${player.id} left spectator mode early — still waiting to respawn`);
      return;
    }
    const spawnPos = this.getSpawnPosition(player.team);
    player.respawn(spawnPos);
    this.grantSpawnProtection(player.id);
    this.sendGrenadeState(player);
    this.inventories.set(player.id, ServerGame.respawnBlocks());
    this.resetResources(player.id);
    this.broadcast({ type: 'playerRespawned', playerId: player.id, position: spawnPos });
    this.sendToPlayer(player.id, { type: 'inventoryUpdated', inventory: ServerGame.respawnBlocks() });
    log.info(`player ${player.id} left spectator mode — retired its stand-in${standIn ? ` ${standIn}` : ''}`);
  }

  addBot(team: 'red' | 'blue', name: string, idOverride?: string): string {
    // A caller (the battle simulator) may pass a fixed id so a seeded run
    // reproduces the same per-bot role, skill and lane hash every time.
    const botId = idOverride && !this.players.has(idOverride)
      ? idOverride
      : `bot_${Date.now().toString(36)}_${randomBytes(4).toString('hex')}`;
    const spawnPos = this.getSpawnPosition(team);
    const teamBots = [...this.players.values()].filter(
      (p): p is ServerBot => p instanceof ServerBot && p.team === team,
    );
    const engineerCount = teamBots.filter((p) => p.isEngineer).length;
    const logisticsCount = teamBots.filter((p) => p.isLogistics).length;
    // Two miners per team: a single one could not keep 12 shooters supplied
    // (measured: the workshop sat near empty under a 12v12 roster). Small
    // rosters keep one, so a four-bot team still has a line bot to ride a jeep.
    // Keep logistics assignment separate from the two firebase engineers.
    // Jobs are otherwise hashed per bot (~70% attack). The base engineer is
    // left to that hash on purpose: once its position is built it joins the wave
    // like any other attacker. The garrison engineer (the second one, which
    // keeps the old firebase job) is pinned to support: tryGunBuild only runs
    // from a defend post, and a team with two attacking engineers went whole
    // matches without a forward emplacement (measured: bimodal, 0 or 6+ builds
    // in five minutes).
    // Three bots to a squad: the first of each trio leads, the other two
    // follow and help with its builds.
    const squadSlot = teamBots.length;
    const squadId = Math.floor(squadSlot / 3);
    const squadLeaderId = squadSlot % 3 === 0
      ? null
      : (teamBots[squadId * 3]?.id ?? null);
    // The third squad (slots 6-8) is the gun crew: support bots that hold the
    // team's cannon and mortar, guard them and run shell packs when they run
    // low, instead of walking off on the assault lane.
    const gunCrewSquad = squadSlot >= 6 && squadSlot < 9;
    // Support bots take the home-line lanes in balanced order (0,1,2,...)
    // so every lane is covered and the front line has no holes. The base
    // engineer does not take a lane: it is busy at the stand, and holding a
    // single lane slot left that lane open through the opening minutes.
    const baseEngineer = engineerCount === 0;
    const supportLane = baseEngineer ? null : teamBots.filter(
      (p) => p.role === 'support' && !p.isBaseEngineer,
    ).length;
    const bot = new ServerBot(
      botId, spawnPos, team, name,
      engineerCount < 2,
      engineerCount >= 2 && logisticsCount < (teamBots.length >= 6 ? 2 : 1),
      engineerCount === 1 || gunCrewSquad,
      // The first engineer is the base engineer: it digs the home position
      // before it moves out. The second keeps the forward/defend job, so every
      // team has both a garrison and a wave.
      baseEngineer,
      squadId,
      squadLeaderId,
      supportLane,
    );
    // One grab squad per team: the first assault bots get a standing order to
    // take the enemy stand. They cross on one flank, together, instead of
    // feeding into the home line one body at a time.
    const grabCount = [...this.players.values()].filter(
      (p): p is ServerBot => p instanceof ServerBot && p.team === team && p.hasGrabOrder,
    ).length;
    if (bot.roleName === 'assault' && !bot.isEngineer && grabCount < BOT_GRAB.squadSize) {
      // Two squads per team, one on each wing. Blue crosses on its right and
      // red on its left first; the next squad takes the other wing, so one
      // squad can slip in while the defence turns to meet the other.
      const wing: 1 | -1 = grabCount < BOT_GRAB.squadSize / 2 ? 1 : -1;
      bot.markGrabSquad(team === 'blue' ? wing : (wing === 1 ? -1 : 1));
    }
    this.players.set(botId, bot);
    this.inventories.set(botId, 0);
    this.depositableBlocks.set(botId, 0);
    // No connection entry: broadcasts/sendToPlayer naturally skip bots,
    // and their state flows to clients via playerUpdated/broadcastState.
    this.broadcast({
      type: 'playerJoined',
      playerId: botId,
      state: bot.getState(),
    });
    log.info(`bot spawned id=${botId} name=${name} team=${team} total=${this.players.size}`);
    return botId;
  }

  removeBot(botId: string, countDeath = true): void {
    if (!this.players.has(botId)) return;
    this.botJeepTasks.delete(botId);
    this.botJeepCooldown.delete(botId);
    this.botLogisticsTasks.delete(botId);
    this.botLogisticsCooldown.delete(botId);
    this.botRideTasks.delete(botId);
    this.botTankTasks.delete(botId);
    this.botTankGunners.delete(botId);
    this.botTankCooldown.delete(botId);
    this.dismantles.delete(botId);
    this.emplacementPreviewAt.delete(botId);
    this.buildRefusalAt.delete(botId);
    // Always closes an open carry; `countDeath` is false when the roster, not
    // a weapon, takes the bot out.
    this.handlePlayerDeath(botId, countDeath);
    this.players.delete(botId);
    this.respawnTimers.delete(botId);
    this.lastShootTime.delete(botId);
    this.lastToolTime.delete(botId);
    this.inventories.delete(botId);
    this.depositableBlocks.delete(botId);
    this.craftedBlueprints.delete(botId);
    this.spawnProtectedUntil.delete(botId);
    this.carrierEscapeUntil.delete(botId);
    this.lastDamagedAt.delete(botId);
    this.lastHpBroadcast.delete(botId);
    this.joinedAt.delete(botId);
    // A retired bot leaves the roster, so its per-bot state goes with it.
    // Keeping these maps grew with every human join and shipped dead ids in
    // the scoreboard snapshot.
    this.playerStats.delete(botId);
    this.positionHistory.delete(botId);
    this.reportedLatency.delete(botId);
    this.latencyByPlayer.delete(botId);
    this.latencySeenAt.delete(botId);
    // A removed stand-in must not leave a stale slot on its spectator: the
    // roster would keep skipping that human and the seat would read as filled.
    for (const [playerId, standIn] of this.spectatorReplacements) {
      if (standIn === botId) this.spectatorReplacements.delete(playerId);
    }
    this.broadcast({ type: 'playerLeft', playerId: botId });
  }

  /** Snapshot a gun for the AI: only what aiming and firing need. */
  private botGunSeat(emplacement: EmplacementSnapshot | undefined): BotGunSeat | null {
    if (!emplacement) return null;
    const spec = emplacementSpec(emplacement.kind);
    if (!spec) return null;
    return {
      id: emplacement.id,
      kind: emplacement.kind,
      position: { ...emplacement.position },
      yaw: emplacement.yaw,
      baseYaw: emplacement.baseYaw,
      ammo: emplacement.ammo,
      arc: spec.arc,
      minRange: spec.minRange,
      maxRange: spec.maxRange,
    };
  }

  /** The gun hooks bots use. Mount, aim and fire all go through the same
   *  private seat methods humans use, so a bot can never do more than a player.
   *  Every armed build is crew-able: the nest is hitscan while the cannon and
   *  mortar lob shells, but the seat/aim/fire path is shared with humans. */
  private botGunContext(): BotGunContext {
    const crewable = (emplacement: EmplacementSnapshot) => MANNED_EMPLACEMENTS.includes(emplacement.kind);
    return {
      manned: (bot) => this.botGunSeat(this.gunnerEmplacement(bot.id)),
      freeNear: (bot, radius) => {
        let best: EmplacementSnapshot | undefined;
        let bestDistance = radius;
        for (const emplacement of this.emplacements.values()) {
          if (emplacement.wreck || emplacement.team !== bot.team || !crewable(emplacement) || emplacement.ammo <= 0) continue;
          if (emplacement.gunnerId && emplacement.gunnerId !== bot.id) continue;
          const distance = Math.hypot(
            emplacement.position.x - bot.position.x,
            emplacement.position.z - bot.position.z,
          );
          if (distance <= bestDistance) { best = emplacement; bestDistance = distance; }
        }
        return this.botGunSeat(best);
      },
      mount: (bot, emplacementId) => {
        this.mountEmplacement(bot.id, emplacementId);
        return this.gunnerEmplacement(bot.id)?.id === emplacementId;
      },
      leave: (bot) => {
        this.dismountEmplacement(bot.id);
      },
      aim: (bot, point) => {
        const gun = this.gunnerEmplacement(bot.id);
        if (!gun) return;
        const dx = point.x - gun.position.x;
        const dz = point.z - gun.position.z;
        const yaw = Math.atan2(-dx, -dz);
        const flat = Math.hypot(dx, dz) || 1;
        const pitch = Math.atan2(point.y - (gun.position.y + EMPLACEMENT_GUN_HEIGHT), flat);
        bot.rotation.yaw = yaw;
        bot.rotation.pitch = pitch;
        this.aimEmplacement(bot.id, yaw, pitch);
      },
      fire: (bot, point) => {
        this.fireEmplacement(bot.id, point);
      },
      supplyNear: (bot, radius) => {
        if (this.workshopStock[bot.team] < SHELL_PACK_COST) return null;
        let best: EmplacementSnapshot | undefined;
        let bestDistance = radius;
        for (const emplacement of this.emplacements.values()) {
          if (emplacement.wreck || emplacement.team !== bot.team) continue;
          if (!gunWantsShellPack(emplacement.kind, emplacement.ammo)) continue;
          const distance = Math.hypot(
            emplacement.position.x - bot.position.x,
            emplacement.position.z - bot.position.z,
          );
          if (distance <= bestDistance) { best = emplacement; bestDistance = distance; }
        }
        return this.botGunSeat(best);
      },
      load: (bot, emplacementId) => this.botShellPack(bot, emplacementId),
      ammoCacheTarget: (bot) => this.botAmmoCacheTarget(bot.team, bot.position),
    };
  }

  /** A bot loads a shell pack from team stock: no pouch and no bench trip, at
   *  the same 30 blocks a human pays and under the same whole-pack rule. Reach,
   *  team, room and price are all re-checked here, so the AI only asks. */
  private botShellPack(bot: ServerBot, emplacementId: string): boolean {
    const emplacement = this.emplacements.get(emplacementId);
    if (!emplacement || emplacement.wreck || emplacement.team !== bot.team) return false;
    const rounds = SHELL_PACK_ROUNDS[emplacement.kind];
    if (!rounds) return false;
    if (!gunWantsShellPack(emplacement.kind, emplacement.ammo)) return false;
    if (this.workshopStock[bot.team] < SHELL_PACK_COST) return false;
    const distance = Math.hypot(
      bot.position.x - emplacement.position.x,
      bot.position.y - emplacement.position.y,
      bot.position.z - emplacement.position.z,
    );
    if (distance > EMPLACEMENT_USE_REACH) return false;
    this.workshopStock[bot.team] -= SHELL_PACK_COST;
    emplacement.ammo += rounds;
    this.broadcastWorkshops();
    this.broadcastEmplacements();
    return true;
  }

  /** Refresh the body spatial grid after the positions it holds have changed
   *  (once per tick after vehicles move, or before a direct blast call). */
  private rebuildPlayerGrid(): void {
    this.playerGrid.clear();
    for (const [id, player] of this.players) {
      this.playerGrid.set(id, player.position.x, player.position.z, player);
    }
    this.playerGridFresh = true;
  }

  private getBotContext(): BotContext {
    const targets: BotTargetInfo[] = [];
    for (const [id, p] of this.players) {
      if (!this.isRosterBody(id, p)) continue;
      const bot = p instanceof ServerBot ? p : null;
      // Every target carries the same keys in the same order: perception reads
      // them for every bot every tick, and one hidden class keeps those reads
      // monomorphic.
      targets.push({
        id,
        position: { ...p.position },
        team: p.team,
        isDead: p.isDead || p.isSpectating,
        carryingFlag: p.carryingFlag,
        // A shell gunner leads a running body by its own speed.
        velocity: { ...p.velocity },
        // The stance read: a crouched body is a shorter aim point.
        crouching: p.isCrouching,
        emplacement: undefined,
        manningGun: bot ? !!this.gunnerEmplacement(id) : false,
        squadId: bot ? bot.squadId : undefined,
        squadLeaderId: bot ? bot.squadLeaderId : undefined,
      });
    }
    // Emplacements are valid targets and obstacles for bots; a manned nest in
    // particular must be fightable, not invisible. Both teams' builds are listed
    // and each bot filters its own side out in perception (same as players).
    for (const e of this.emplacements.values()) {
      if (e.wreck) continue;
      targets.push({
        id: e.id,
        position: { ...e.position },
        team: e.team,
        isDead: false,
        carryingFlag: false,
        velocity: undefined,
        crouching: false,
        emplacement: {
          id: e.id,
          kind: e.kind,
          manned: e.gunnerId !== null,
        },
        manningGun: false,
        squadId: undefined,
        squadLeaderId: undefined,
      });
    }
    const ctx: BotContext = {
      world: this.world,
      serverTime: this.world.serverTime,
      targets,
      teamStock: (bot) => this.workshopStock[bot.team],
      // Battlefield state for the jobs: a team behind on captures pushes its
      // spare builders instead of only digging (see BOT_ADAPT).
      captures: { red: this.captures.red, blue: this.captures.blue },
      friendlyDroppedFlagPos: null, // filled per-bot below via closure default
      enemyFlagDropPos: null, // filled per-bot in updateBots
      squadAssist: (leader, cells, center, t) => {
        if (cells.length < 4) return null;
        const withinShare = (p: { position: { x: number; z: number } }, at: { x: number; z: number }) =>
          Math.hypot(p.position.x - at.x, p.position.z - at.z) <= SQUAD_BUILD_SHARE_RADIUS;
        if (!withinShare(leader, center)) return null;
        const helper = [...this.players.values()].find((p): p is ServerBot =>
          p instanceof ServerBot && p !== leader && p.team === leader.team
          && p.squadId === leader.squadId && p.squadLeaderId === leader.id
          && p.canAssistSquadBuild()
          && withinShare(p, center) && withinShare(p, leader.position));
        if (!helper) return null;
        // Split on a column boundary so a helper never gets the top of a
        // column without its base.
        let split = Math.floor(cells.length / 2);
        while (split < cells.length - 1
          && cells[split].x === cells[split - 1].x && cells[split].z === cells[split - 1].z) split++;
        if (split <= 0 || split >= cells.length) return null;
        const share = cells.slice(split);
        helper.assistSquadBuild(share, { x: share[0].x, z: share[0].z }, t);
        return cells.slice(0, split);
      },
      availableEmplacements: (bot) => this.botEmplacementOptions(bot.team),
      wantedEmplacements: (bot) => this.botEmplacementOptions(bot.team, true),
      emplacementSlotFree: (bot, kind) => this.botEmplacementSlotFree(bot.team, kind),
      canSee: (from, to) => this.hasLineOfSight(from, to),
      fireWeapon: (bot, target, aimDir, eyeY) => {
        const origin = { x: bot.position.x, y: bot.position.y + eyeY, z: bot.position.z };
        // The same stance cone the player and the offline bots use: a settled
        // aimed shot is tight, a walking hip shot is loose.
        const spread = shotSpread(WEAPONS[bot.equipment as 'rifle' | 'smg'], {
          aimed: bot.isAiming,
          crouched: bot.isCrouching,
          speed: Math.hypot(bot.velocity.x, bot.velocity.z),
        });
        const dir = {
          x: aimDir.x + (Math.random() - 0.5) * spread,
          y: aimDir.y + (Math.random() - 0.5) * spread,
          z: aimDir.z + (Math.random() - 0.5) * spread,
        };
        this.botShoot(bot.id, origin, dir, target.id);
      },
      buildBlock: (bot, pos) => {
        this.botBuild(bot.id, pos);
      },
      digBlock: (bot, pos) => {
        this.botDig(bot.id, pos);
      },
      placeEmplacement: (bot, kind, position, yaw) => this.botPlaceEmplacement(bot, kind, position, yaw),
      // Bots buy magazines from the same team stock at the same price, so a
      // squad's ammo is paid for by its miners like the humans' is.
      requestAmmo: (bot) => this.botBuyAmmo(bot),
      guns: this.botGunContext(),
      // Bots walk around built structures instead of grinding into them; a
      // manned nest especially must not be steppable, or a bot would stand
      // inside a gun that is shooting at its friends.
      blockedBy: (x, z, y) => {
        for (const emplacement of this.emplacements.values()) {
          const spec = emplacementSpec(emplacement.kind);
          if (!spec) continue;
          const dx = x - emplacement.position.x;
          const dz = z - emplacement.position.z;
          // Outer bound of the rotated rectangle plus the 0.5 m body margin.
          const reach = spec.halfWidth + spec.halfLength + 1;
          if (Math.abs(dx) > reach || Math.abs(dz) > reach) continue;
          const cos = Math.cos(emplacement.yaw);
          const sin = Math.sin(emplacement.yaw);
          const localX = cos * dx - sin * dz;
          const localZ = sin * dx + cos * dz;
          if (Math.abs(localX) <= spec.halfWidth + 0.5 && Math.abs(localZ) <= spec.halfLength + 0.5) return true;
        }
        // A vehicle is terrain to a walking bot too: the shared jeep hitbox
        // keeps the AI off a parked or moving jeep, and off its wreck until the
        // husk is towed.
        for (const jeep of this.jeeps.values()) {
          const spec = vehicleSpec(jeep.kind);
          if (Math.abs(jeep.position.y - y) >= spec.height) continue;
          const dx = x - jeep.position.x, dz = z - jeep.position.z;
          const reach = spec.halfWidth + spec.halfLength + 0.9;
          if (Math.abs(dx) > reach || Math.abs(dz) > reach) continue;
          if (vehicleBlocksStep(x, z, y, jeep)) return true;
        }
        return false;
      },
    };
    return ctx;
  }

  private hasLineOfSight(from: Position, to: Position): boolean {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const dz = to.z - from.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < 0.5) return true;
    // The numeric path allocates no direction or hit object: this runs for
    // every bot/target pair each tick.
    const hit = this.world.raycastDistanceXYZ(
      from.x, from.y, from.z, dx / dist, dy / dist, dz / dist, dist,
    );
    return hit >= dist - LOS_TOLERANCE;
  }

  /** Shortest distance from a shot ray to a point. A bot's accuracy roll aims
   *  its misses beside the target, so the round must really pass the body to
   *  count as a hit instead of applying damage from the target id alone. */
  private shotRayMissDistance(origin: Position, direction: Position, point: Position): number {
    const len = Math.hypot(direction.x, direction.y, direction.z) || 1;
    const dx = point.x - origin.x;
    const dy = point.y - origin.y;
    const dz = point.z - origin.z;
    const along = Math.max(0, (dx * direction.x + dy * direction.y + dz * direction.z) / (len * len));
    return Math.hypot(dx - direction.x * along, dy - direction.y * along, dz - direction.z * along);
  }

  /** Bot fired at a validated target: apply weapon damage through the same
   *  authoritative pipeline used for humans (no client-reported hits). The target
   *  may be a player or an emplacement; an emplacement blocks shots aimed through
   *  it, and if the emplacement itself is the target the round damages it directly. */
  private botShoot(botId: string, origin: Position, direction: Position, targetId: string): void {
    const bot = this.players.get(botId);
    if (!bot) return;

    const weapon = WEAPONS[bot.equipment as 'rifle' | 'smg'];
    if (!weapon) return;

    const stats = this.botShotStats;
    const rangeBucket = (d: number) =>
      d < 15 ? '0-15' : d < 30 ? '15-30' : d < 60 ? '30-60' : d < 100 ? '60-100' : '100+';
    const noteHit = (distance: number, kind: 'body' | 'vehicle' | 'structure') => {
      stats.hitRangeSum += distance;
      if (kind === 'body') stats.bodyHits++;
      else if (kind === 'vehicle') stats.vehicleHits++;
      else stats.structureHits++;
      const entry = (stats.rangeBuckets[rangeBucket(distance)] ??= { shots: 0, hits: 0 });
      entry.hits++;
    };
    // Range of the shot at the target the bot fired on, before any geometry
    // check, so a shot at a body behind a wall still lands in the range table.
    const shotTarget = this.emplacements.get(targetId)?.position ?? this.players.get(targetId)?.position;
    if (shotTarget) {
      const shotRange = Math.hypot(shotTarget.x - origin.x, shotTarget.y - origin.y, shotTarget.z - origin.z);
      stats.shots++;
      stats.rangeSum += shotRange;
      const entry = (stats.rangeBuckets[rangeBucket(shotRange)] ??= { shots: 0, hits: 0 });
      entry.shots++;
    }

    // Broadcast the shot so other clients render tracer/flash/sound
    this.broadcastExcept(botId, {
      type: 'playerShot',
      playerId: botId,
      origin,
      direction,
      weapon: bot.equipment,
    });
    this.broadcast({ type: 'playerUpdated', playerId: botId, state: this.wireStateOf(bot) });

    // When the target is a build, shoot the build instead of sampling a player
    // body. Ids come from `createEmplacement` (`emp_<n>`), so look the target
    // up rather than guessing its prefix: a mismatched prefix silently turned
    // every bot round aimed at a nest into a no-op.
    const emplacement = this.emplacements.get(targetId);
    if (emplacement) {
      if (emplacement.wreck || emplacement.team === bot.team) return;
      const aimPoint = { x: emplacement.position.x, y: emplacement.position.y + 0.8, z: emplacement.position.z };
      if (!this.hasLineOfSight(origin, aimPoint)) {
        stats.wallHits++;
        const hit = this.world.raycast(origin, direction, 350);
        if (hit && hit.voxelPos) this.damageAndBroadcastVoxel(hit.voxelPos);
        return;
      }
      if (this.shotRayMissDistance(origin, direction, aimPoint) > BOT_ACCURACY.hitRadiusEmplacement) {
        stats.misses++;
        const hit = this.world.raycast(origin, direction, 350);
        if (hit && hit.voxelPos) this.damageAndBroadcastVoxel(hit.voxelPos);
        return;
      }
      const dist = Math.hypot(aimPoint.x - origin.x, aimPoint.y - origin.y, aimPoint.z - origin.z);
      const vehicleHit = this.hitJeep(origin, direction, dist, bot.team);
      const structureHit = this.hitEmplacement(origin, direction, dist, bot.team);
      if (vehicleHit && (!structureHit || vehicleHit.distance <= structureHit.distance)) {
        noteHit(vehicleHit.distance, 'vehicle');
        this.damageJeep(vehicleHit.jeep, jeepRoundDamage(weapon));
        return;
      }
      if (structureHit && structureHit.emplacement.id === targetId) {
        noteHit(dist, 'structure');
        this.damageEmplacement(targetId, weaponDamage(weapon, false, dist));
      }
      return;
    }

    const targetPlayer = this.players.get(targetId);
    if (!targetPlayer || !this.isRosterBody(targetId, targetPlayer) || bot.isDead || targetPlayer.isDead) return;
    if (targetPlayer.team === bot.team) return;

    // Terrain must not block the bullet. A crouched body is shorter, so the
    // aim point drops to its torso instead of passing over its head.
    const aimPoint = {
      x: targetPlayer.position.x,
      y: targetPlayer.position.y + (targetPlayer.isCrouching ? 0.8 : 1.1),
      z: targetPlayer.position.z,
    };
    if (!this.hasLineOfSight(origin, aimPoint)) {
      // Hit wall instead — damage voxel along the ray
      stats.wallHits++;
      const hit = this.world.raycast(origin, direction, 350);
      if (hit && hit.voxelPos) this.damageAndBroadcastVoxel(hit.voxelPos);
      return;
    }
    // A rolled miss flies beside the body; the round may still chip the wall
    // behind the target but does not hurt the player.
    if (this.shotRayMissDistance(origin, direction, aimPoint) > BOT_ACCURACY.hitRadiusPlayer) {
      stats.misses++;
      const hit = this.world.raycast(origin, direction, 350);
      if (hit && hit.voxelPos) this.damageAndBroadcastVoxel(hit.voxelPos);
      return;
    }

    const dist = Math.hypot(aimPoint.x - origin.x, aimPoint.y - origin.y, aimPoint.z - origin.z);
    // Headshot chance scales with accuracy distance
    const isHeadshot = dist < BOT_ACCURACY.headshotRange && Math.random() < BOT_ACCURACY.headshotChance;
    const damage = weaponDamage(weapon, isHeadshot, dist);

    // Enemy bodywork or a structure lined up in front of the target takes the round.
    const vehicleHit = this.hitJeep(origin, direction, dist, bot.team);
    const structureHit = this.hitEmplacement(origin, direction, dist, bot.team);
    if (vehicleHit && (!structureHit || vehicleHit.distance <= structureHit.distance)) {
      noteHit(vehicleHit.distance, 'vehicle');
      this.damageJeep(vehicleHit.jeep, jeepRoundDamage(weapon));
      return;
    }
    if (structureHit) {
      noteHit(structureHit.distance, 'structure');
      this.damageEmplacement(structureHit.emplacement.id, weaponDamage(weapon, false, structureHit.distance));
      return;
    }

    this.clearSpawnProtection(botId);
    const occupiedJeep = this.jeepOf(targetId)?.jeep;
    if (occupiedJeep) {
      noteHit(dist, 'vehicle');
      this.damageJeep(occupiedJeep, jeepRoundDamage(weapon));
    } else {
      noteHit(dist, 'body');
      if (isHeadshot) stats.headshots++;
      this.applyDamage(targetId, damage, botId, isHeadshot);
    }
  }


  /** Damage a block and sync the result (a chip or a break) to every client.
   *  A protected cell is left untouched and not broadcast; `false` is returned
   *  when nothing changed. */
  private damageVoxelAndBroadcast(x: number, y: number, z: number, damage: number): boolean {
    const before = this.world.getVoxel(x, y, z);
    if (!before) return false;
    // `getVoxel` returns a record snapshot, but read the old values explicitly
    // so this stays correct if the world ever hands back a live object again.
    const beforeType = before.type;
    const beforeDurability = before.durability;
    const destroyed = this.world.damageVoxel(x, y, z, damage);
    const after = this.world.getVoxel(x, y, z);
    if (!destroyed && (!after || (after.type === beforeType && after.durability === beforeDurability))) {
      return false;
    }
    this.broadcast({
      type: 'voxelChanged',
      change: { x, y, z, type: after ? after.type : VOXEL_AIR, durability: after ? after.durability : 0 },
    });
    if (destroyed) this.collapseAndBroadcast(x, y, z);
    return destroyed;
  }

  /** Drop every neighbour that lost its path to the ground and tell the clients.
   *  These go out without `by`: the cell a tool took is silent for the digger,
   *  but a block that falls because its support is gone is a collapse, and every
   *  client draws debris for it. */
  private collapseAndBroadcast(x: number, y: number, z: number): void {
    this.broadcastCollapses(this.world.collapseDisconnected(x, y, z));
  }

  /** Batch version for blasts: one support walk, then one broadcast per cell. */
  private collapseManyAndBroadcast(cells: ReadonlyArray<{ x: number; y: number; z: number }>): void {
    this.broadcastCollapses(this.world.collapseManyDisconnected(cells));
  }

  private broadcastCollapses(changes: VoxelChange[]): void {
    for (const change of changes) {
      // Marked so clients draw a whole block coming down: a collapse is not a
      // dig and not a blast, and without the flag it looked like a silent dig
      // that made the block vanish.
      this.broadcast({ type: 'voxelChanged', change: { ...change, collapsed: true } });
    }
  }

  private damageAndBroadcastVoxel(pos: Position): void {
    this.damageVoxelAndBroadcast(pos.x, pos.y, pos.z, VOXEL_SHOT_DAMAGE);
  }

  /** Centralized damage application (used by bot shots). Human shots keep
   *  their own path but respect the same death/respawn bookkeeping. */
  private applyDamage(targetId: string, damage: number, attackerId: string, isHeadshot: boolean = false, weapon?: string): void {
    if (this.roundPhase !== 'live') return;
    const target = this.players.get(targetId);
    const attacker = this.players.get(attackerId);
    if (!target || target.isDead || !this.isRosterBody(targetId, target)) return;
    // Generic last line of defence: no body-damage path can hurt a tank crew
    // through the hull, whatever routed it here.
    if (this.jeepOf(targetId)?.jeep.kind === 'tank') return;
    // Shields soak the round: a spawn shield, or the escape window a carrier
    // gets right after taking the flag.
    if (this.isSpawnProtected(targetId) || this.isCarrierEscaped(targetId)) return;

    target.takeDamage(damage);
    this.noteDamaged(targetId);

    // Threat memory for bot victims: they hunt back toward their attacker
    if (target instanceof ServerBot && attackerId) {
      target.noteHitBy(attackerId, this.world.serverTime);
    }

    // Confirm the hit to the SHOOTER, not the victim: the client renders the
    // hit marker + headshot sound from this event, so sending it to the victim
    // made players see "you hit someone" feedback whenever a bot shot them.
    this.sendToPlayer(attackerId, { type: 'hitConfirmed', targetId, damage, isHeadshot });

    this.broadcast({ type: 'playerDamaged', playerId: targetId, damage, attackerId });
    this.broadcast({ type: 'playerUpdated', playerId: targetId, state: this.wireStateOf(target) });

    if (target.isDead) {
      const deathWeapon = weapon ?? attacker?.equipment;
      this.auditDeath(target, attackerId, deathWeapon, isHeadshot);
      this.handlePlayerDeath(targetId);
      if (attacker) {
        if (attacker.team === 'red') this.addTeamScore('red');
        else this.addTeamScore('blue');
        this.getStats(attacker.id).kills++;
        this.broadcastStats();
      }
      this.broadcast({
        type: 'playerDied',
        playerId: targetId,
        killerId: attackerId,
        weapon: deathWeapon,
        isHeadshot,
      });
      this.respawnTimers.set(targetId, this.respawnSeconds);
    }
  }

  /** Debug-only: force a player death without a shot. Used by tests and admin
   *  tooling. Bypasses spawn protection and damage; otherwise mirrors the death
   *  path in applyDamage (playerDied broadcast, respawn timer, scoreboard). */
  public debugForceDeath(targetId: string, attackerId?: string): boolean {
    const target = this.players.get(targetId);
    if (!target || target.isDead) return false;
    this.clearSpawnProtection(targetId);
    target.takeDamage(999999);
    if (!target.isDead) return false;
    const attacker = attackerId ? this.players.get(attackerId) : undefined;
    if (attacker) {
      if (attacker.team === 'red') this.addTeamScore('red');
      else this.addTeamScore('blue');
      this.getStats(attacker.id).kills++;
    }
    this.auditDeath(target, attackerId || '', attacker?.equipment, false);
    this.handlePlayerDeath(targetId);
    this.broadcast({
      type: 'playerDied',
      playerId: targetId,
      killerId: attackerId || '',
      weapon: attacker?.equipment,
      isHeadshot: false,
    });
    this.respawnTimers.set(targetId, this.respawnSeconds);
    return true;
  }

  // ---------------- Spawn protection & regeneration ----------------

  /** Give a freshly spawned/joined player a short invulnerability window. */
  private grantSpawnProtection(playerId: string): void {
    this.spawnProtectedUntil.set(playerId, this.world.serverTime + SPAWN_PROTECTION_SECONDS);
    const player = this.players.get(playerId);
    if (player) player.spawnProtected = true;
  }

  /** Drop the shield early — a player's own shot cancels it, so it can never be
   *  used as an attack shield from inside cover. */
  private clearSpawnProtection(playerId: string): void {
    if (!this.spawnProtectedUntil.delete(playerId)) return;
    const player = this.players.get(playerId);
    if (player) player.spawnProtected = false;
  }

  private isSpawnProtected(playerId: string): boolean {
    const until = this.spawnProtectedUntil.get(playerId) ?? 0;
    return until > this.world.serverTime;
  }

  /** Start the escape window on a fresh pickup. Bots get a long window so they
   *  can run the flag home (same as the client). Human players use the configured
   *  value; 0 turns it off (measurement runs). */
  private grantCarrierEscape(playerId: string): void {
    const isBot = this.players.get(playerId) instanceof ServerBot;
    const seconds = isBot ? 60 : this.carrierEscapeSeconds;
    if (seconds <= 0) return;
    this.carrierEscapeUntil.set(playerId, this.world.serverTime + seconds);
  }

  /** True while the carrier's escape window is still open. Expired entries are
   *  dropped on read so the map cannot grow across a round. */
  private isCarrierEscaped(playerId: string): boolean {
    const until = this.carrierEscapeUntil.get(playerId) ?? 0;
    if (until === 0) return false;
    if (until <= this.world.serverTime) {
      this.carrierEscapeUntil.delete(playerId);
      return false;
    }
    return true;
  }

  /** Reset the regeneration delay for a player that just took damage. */
  private noteDamaged(playerId: string): void {
    this.lastDamagedAt.set(playerId, this.world.serverTime);
  }

  /** Tick spawn shields and out-of-combat regeneration. */
  private updateHealth(dt: number): void {
    const now = this.world.serverTime;
    for (const player of this.players.values()) {
      if (!this.isRosterBody(player.id, player)) continue;
      // Shield expiry: flip the flag and tell clients the shield is gone.
      const escapeUntil = this.carrierEscapeUntil.get(player.id) ?? 0;
      if (escapeUntil > 0 && escapeUntil <= now) this.carrierEscapeUntil.delete(player.id);

      const until = this.spawnProtectedUntil.get(player.id) ?? 0;
      if (until > 0 && until <= now && player.spawnProtected) {
        player.spawnProtected = false;
        this.spawnProtectedUntil.delete(player.id);
        this.broadcast({ type: 'playerUpdated', playerId: player.id, state: this.wireStateOf(player) });
      }

      if (player.isDead || player.isSpectating || player.spawnProtected) continue;

      const lastHit = this.lastDamagedAt.get(player.id) ?? -Infinity;
      const healed = healedHp(player.hp, player.maxHp, now - lastHit, dt);
      if (healed === player.hp) continue;
      player.hp = healed;
      // Sync only when the visible integer changes (and on the final full heal).
      const shown = Math.floor(player.hp);
      if (this.lastHpBroadcast.get(player.id) !== shown) {
        this.lastHpBroadcast.set(player.id, shown);
        this.broadcast({ type: 'playerUpdated', playerId: player.id, state: this.wireStateOf(player) });
      }
    }
  }

  // ---------------- Round lifecycle ----------------

  /** Authoritative round snapshot (join payload + every roundUpdate). */
  getRoundSnapshot(): RoundSnapshot {
    return {
      round: this.roundNumber,
      phase: this.roundPhase,
      timeLeft: this.roundTimeLeft,
      intermission: this.intermissionTimeLeft,
      captures: { ...this.captures },
      touches: { ...this.flagTouches },
      returns: { ...this.flagReturns },
      wins: { ...this.roundWins },
      duration: this.roundSeconds,
    };
  }

  private broadcastRound(): void {
    this.broadcast({ type: 'roundUpdate', round: this.getRoundSnapshot() });
  }

  /** Round clock and phase transitions, driven from the game loop. */
  private updateRound(dt: number): void {
    if (this.roundPhase === 'live') {
      this.updateWorkshopIncome(dt);
      this.roundTimeLeft = Math.max(0, this.roundTimeLeft - dt);
      if (this.roundTimeLeft <= 0) {
        this.endRound();
        return;
      }
    } else {
      this.intermissionTimeLeft = Math.max(0, this.intermissionTimeLeft - dt);
      if (this.intermissionTimeLeft <= 0) {
        this.startNextRound();
        return;
      }
    }

    this.roundSyncAccumulator += dt;
    if (this.roundSyncAccumulator >= 1) {
      this.roundSyncAccumulator = 0;
      this.broadcastRound();
    }
  }

  /** HQ trickle: a maintenance floor that needs no miner, so a team that loses
   *  everything can still field its next build. It stops at WORKSHOP_TRICKLE_FLOOR
   *  (the opening stock) rather than at capacity: a trickle that ran to 200 kept
   *  the shop full for a whole round, so the miners never left the bench and
   *  mined blocks had nowhere to go (measured in a 12v12 round). Fractions
   *  accumulate per team, so 0.4 blocks/s pays one block every 2.5s instead of
   *  flooring to nothing on every tick. */
  private updateWorkshopIncome(dt: number): void {
    for (const team of ['red', 'blue'] as const) {
      if (this.workshopStock[team] >= WORKSHOP_TRICKLE_FLOOR) {
        this.workshopTrickle[team] = 0;
        continue;
      }
      this.workshopTrickle[team] += this.workshopIncomeRate * dt;
      const blocks = Math.floor(this.workshopTrickle[team]);
      if (blocks <= 0) continue;
      this.workshopTrickle[team] -= blocks;
      this.creditWorkshop(team, blocks);
    }
  }

  /** Who takes the round when the whistle blows.
   *
   *  Captures decide it first, as they always have. A 0:0 round is no longer an
   *  automatic draw: the tiebreak chain is captures, then enemy-flag touches
   *  (steals that did not finish), then returns of your own dropped flag, then
   *  kills. Only a round level on all four ends as a draw. */
  private roundWinner(): RoundWinner {
    const leader = (tally: { red: number; blue: number }): RoundWinner | null => {
      if (tally.red === tally.blue) return null;
      return tally.red > tally.blue ? 'red' : 'blue';
    };
    for (const tally of [this.captures, this.flagTouches, this.flagReturns, this.roundKills]) {
      const winner = leader(tally);
      if (winner) return winner;
    }
    return 'draw';
  }

  /** Time is up: decide with the tiebreak chain and start the intermission. */
  private endRound(): void {
    const { red, blue } = this.captures;
    const winner = this.roundWinner();
    if (winner !== 'draw') this.roundWins[winner]++;

    this.roundPhase = 'intermission';
    this.roundTimeLeft = 0;
    this.intermissionTimeLeft = INTERMISSION_SECONDS;
    this.roundSyncAccumulator = 0;

    // Close any flag run still in progress so the round's telemetry adds up,
    // then keep it for the balance probes before the next round clears it.
    for (const team of ['red', 'blue'] as const) this.finishCarry(team, 'roundEnded');
    const telemetry = this.getRoundTelemetry();
    this.roundTelemetryHistory.push(telemetry);
    if (this.roundTelemetryHistory.length > 20) this.roundTelemetryHistory.shift();
    this.logRoundTelemetry(telemetry);

    this.resetFlags();
    // Nothing fired at the whistle may land during the intermission.
    this.shells.clear();
    this.grenades.length = 0;
    this.broadcast({
      type: 'roundEnded',
      round: this.roundNumber,
      winner,
      captures: { ...this.captures },
      touches: { ...this.flagTouches },
      returns: { ...this.flagReturns },
      wins: { ...this.roundWins },
    });
    this.broadcastRound();
    audit.info(
      `round ${this.roundNumber} ended — winner=${winner} ` +
      `(caps blue:${blue} red:${red}, touches blue:${this.flagTouches.blue} red:${this.flagTouches.red}, ` +
      `returns blue:${this.flagReturns.blue} red:${this.flagReturns.red}) ` +
      `rounds blue:${this.roundWins.blue} red:${this.roundWins.red}`,
    );
  }

  private startNextRound(): void {
    this.roundNumber++;
    this.captures = { red: 0, blue: 0 };
    this.activeCarries.clear();
    this.closedCarries = [];
    this.flagTouches = { red: 0, blue: 0 };
    this.flagReturns = { red: 0, blue: 0 };
    this.roundKills = { red: 0, blue: 0 };
    this.roundPhase = 'live';
    this.roundTimeLeft = this.roundSeconds;
    this.intermissionTimeLeft = 0;
    this.roundSyncAccumulator = 0;

    this.resetFlags();
    this.botJeepTasks.clear();
    this.botJeepCooldown.clear();
    this.botLogisticsCooldown.clear();
    this.botJeepVehicleCooldown.clear();
    this.botTankTasks.clear();
    this.botTankGunners.clear();
    this.botTankCooldown.clear();
    for (const jeep of this.jeeps.values()) if (jeep.driverId) this.exitJeep(jeep.driverId, true);
    // Emplacements are spent supply, like a wrecked vehicle: nothing refunded.
    if (this.emplacements.size > 0) {
      for (const emplacement of this.emplacements.values()) {
        if (emplacement.gunnerId) this.dismountEmplacement(emplacement.gunnerId, true);
      }
      this.emplacements.clear();
      this.emplacementGrid.clear();
      this.dismantles.clear();
      this.emplacementWreckUntil.clear();
      this.emplacementFireAt.clear();
      this.broadcastEmplacements();
    }
    // Shells and frags outlive emplacements: a round fired at the whistle would
    // otherwise land in the next round's fresh map. Nothing stays in flight.
    this.shells.clear();
    this.grenades.length = 0;
    this.jeeps.clear();
    this.broadcastJeeps();
    this.workshopStock = { red: WORKSHOP_START_STOCK, blue: WORKSHOP_START_STOCK };
    this.broadcastWorkshops();
    // Fresh terrain below, so every column is skimmable again.
    this.botSkimmedColumns.clear();
    // The map is part of the round: every hole, crater and player build from the
    // finished match is wiped so the next one starts on virgin terrain. The
    // server, its sockets and every session stay up; clients rebuild the same
    // procedural terrain locally when they get `worldReset`.
    this.world.resetTerrain();
    this.broadcast({ type: 'worldReset' });
    this.resetPlayersForRound();
    this.broadcastRound();
    audit.info(`round ${this.roundNumber} started — ${Math.round(this.roundSeconds / 60)} minute round`);
  }

  /** Flags back on their stands: nothing carried, nothing lying on the ground.
   *  Crafted-but-unplaced blueprints are spent supply: they survive the player
   *  respawning, but the round reset clears them with no refund, matching the
   *  emplacements and workshop stock that also reset. */
  private resetFlags(): void {
    this.blueFlagAtBase = true;
    this.redFlagAtBase = true;
    this.blueFlagCarrier = null;
    this.redFlagCarrier = null;
    this.blueFlagRespawnTimer = 0;
    this.redFlagRespawnTimer = 0;
    this.droppedFlags = [];
    for (const player of this.players.values()) {
      player.carryingFlag = false;
    }
    this.craftedBlueprints.clear();
    for (const id of this.players.keys()) this.broadcastBlueprints(id);
    // Clients reposition the flag meshes from these events.
    this.broadcast({ type: 'flagReturned', flagTeam: 'blue' });
    this.broadcast({ type: 'flagReturned', flagTeam: 'red' });
  }

  /** Every combatant restarts the round alive at their own spawn. */
  private resetPlayersForRound(): void {
    for (const player of this.players.values()) {
      if (!this.isRosterBody(player.id, player)) continue;
      this.resetResources(player.id);
      if (player.isSpectating) continue; // spectators keep watching
      this.respawnTimers.delete(player.id);
      const spawnPos = this.getSpawnPosition(player.team);
      player.respawn(spawnPos);
      this.grantSpawnProtection(player.id);
      this.sendGrenadeState(player);
      this.inventories.set(player.id, ServerGame.respawnBlocks());
      if (player instanceof ServerBot) player.refillBlocks();
      this.broadcast({ type: 'playerRespawned', playerId: player.id, position: spawnPos });
      this.sendToPlayer(player.id, { type: 'inventoryUpdated', inventory: ServerGame.respawnBlocks() });
    }
  }

  /**
   * Increment a team's kill score and broadcast the authoritative totals to
   * every client. Without this sync, clients only learn scores at `init`, so
   * kill feeds / HUD scores drift out of sync for everyone but the local
   * killer (whose optimistic increment never matches the server tally).
   */
  private addTeamScore(team: 'red' | 'blue'): void {
    this.scores[team]++;
    this.roundKills[team]++;
    this.broadcast({ type: 'scoreUpdate', scores: { ...this.scores } });
  }

  /** Get (creating if needed) the scoreboard tally record for a combatant. */
  private getStats(id: string): PlayerStats {
    let s = this.playerStats.get(id);
    if (!s) {
      s = { kills: 0, deaths: 0, captures: 0 };
      this.playerStats.set(id, s);
    }
    return s;
  }

  /** Push the host-measured round trip per player, so the Tab scoreboard can
   *  show everyone's ping, not only the viewer's own. */
  private broadcastPings(): void {
    const pings: Record<string, number> = {};
    const cutoff = Date.now() - ServerGame.PING_READING_MAX_AGE_MS;
    for (const [id, ms] of this.latencyByPlayer) {
      const seenAt = this.latencySeenAt.get(id) ?? 0;
      if (seenAt < cutoff) {
        this.latencyByPlayer.delete(id);
        this.latencySeenAt.delete(id);
        continue;
      }
      pings[id] = ms;
    }
    this.broadcast({ type: 'pings', pings });
  }

  /** Push authoritative per-player K/D/captures to every client so the Tab
   *  scoreboard stays in sync across all viewers (not just local estimates). */
  private broadcastStats(): void {
    const stats: Record<string, PlayerStats> = {};
    for (const [id, s] of this.playerStats) stats[id] = { ...s };
    this.broadcast({ type: 'statsUpdate', stats });
  }

  /** Bot places a building block (validated like human builds). */
  private botBuild(botId: string, position: Position): void {
    const bot = this.players.get(botId);
    if (!bot || !(bot instanceof ServerBot) || bot.isDead) return;
    const { x, y, z } = position;
    if (!this.canBuildAt(x, y, z)) return;
    this.world.setVoxel(x, y, z, VOXEL_BUILT, VOXEL_MAX_DURABILITY);
    this.broadcast({
      type: 'voxelChanged',
      change: { x, y, z, type: VOXEL_BUILT, durability: VOXEL_MAX_DURABILITY },
    });
  }

  /**
   * Bot clears one voxel it is jammed against. Reach-limited and only used by
   * stuck recovery, so it cannot be used to chew through the map remotely.
   */
  private botDig(botId: string, position: Position): void {
    const bot = this.players.get(botId);
    if (!bot || !(bot instanceof ServerBot) || bot.isDead || bot.isSpectating) return;
    const x = Math.round(position.x);
    const y = Math.round(position.y);
    const z = Math.round(position.z);
    if (!this.world.isSolid(x, y, z) || isWorkshopProtectedCell(x, z)) return;
    if (Math.hypot(x - bot.position.x, z - bot.position.z) > 3.5) return;
    this.world.setVoxel(x, y, z, VOXEL_AIR);
    // Soil dug out of a foxhole is usable material, like a mined block: the
    // bot's budget goes up, capped at its spawn allowance so digging is never
    // a free block farm.
    bot.creditDugBlock();
    this.broadcast({
      type: 'voxelChanged',
      change: { x, y, z, type: VOXEL_AIR, durability: 0, by: botId },
    });
  }

  private finishBotJeepTask(bot: ServerBot, reason: 'arrived' | 'damaged' | 'stuck' | 'human' | 'unavailable'): void {
    const task = this.botJeepTasks.get(bot.id);
    if (!task) return;
    if (this.driverJeep(bot.id) && !this.exitJeep(bot.id)) {
      // Try to move to a safe exit first. After bounded retries, forced cleanup
      // uses the existing safe team-spawn fallback rather than trapping the bot.
      if (reason === 'human' || task.recoveries >= 3) this.exitJeep(bot.id, true);
      else {
        task.recoveries++;
        task.phase = 'reverse';
        task.recoveryUntil = this.world.serverTime + 2;
        return;
      }
    }
    this.botJeepTasks.delete(bot.id);
    this.botJeepCooldown.set(bot.id, this.world.serverTime + BOT_JEEP_COOLDOWN);
    if (reason === 'stuck' && task.jeepId) this.botJeepVehicleCooldown.set(task.jeepId, this.world.serverTime + 60);
    if (reason === 'arrived') this.botJeepStats.arrived++;
    else if (reason === 'damaged') this.botJeepStats.damagedExits++;
    else if (reason === 'human') this.botJeepStats.humanYields++;
    else if (reason === 'stuck') this.botJeepStats.abandoned++;
    bot.resumeAfterJeep(this.world.serverTime);
  }

  private assignBotJeepTasks(): void {
    if (this.roundPhase !== 'live') return;
    const now = this.world.serverTime;
    const jeepSpec = vehicleSpec('jeep');
    for (const team of ['blue', 'red'] as const) {
      // A squad with a jeep already and a tank save under way holds the shop for
      // the tank; a squad with no jeep at all still gets its first one.
      let liveJeep = false;
      let errandJeeps = 0;
      for (const jeep of this.jeeps.values()) {
        if (jeep.team === team && jeep.kind === 'jeep' && !jeep.wreck) liveJeep = true;
      }
      if (liveJeep && this.botTankWanted(team)) continue;
      for (const [id, task] of this.botJeepTasks) {
        if (task && this.players.get(id)?.team === team) errandJeeps++;
      }
      if (errandJeeps >= BOT_JEEP_MAX_DRIVERS_PER_TEAM) continue;
      const workshop = this.getWorkshops()[team].position;
      if (this.humanNearJeep(team, workshop)) continue;
      let available: ServerJeep | undefined;
      let padJeep = false;
      for (const j of this.jeeps.values()) {
        if (j.team !== team || j.wreck) continue;
        if (Math.hypot(j.position.x - workshop.x, j.position.z - workshop.z) > 35) continue;
        if (!j.driverId) padJeep = true;
        if (j.kind !== 'jeep') continue;
        if (!available && j.hp > jeepSpec.maxHp * 0.3 && !j.driverId
          && now >= (this.botJeepVehicleCooldown.get(j.id) ?? 0)
          && !this.humanNearJeep(team, j.position)) {
          available = j;
        }
      }
      if (!available && (this.workshopStock[team] < jeepSpec.cost || padJeep)) continue;
      const target = available?.position ?? workshop;
      let bot: ServerBot | undefined;
      let bestDist = Infinity;
      for (const p of this.players.values()) {
        if (!(p instanceof ServerBot) || p.team !== team || p.roleName !== 'assault') continue;
        if (p.isEngineer || p.isLogistics || p.isDead || p.isSpectating || p.carryingFlag) continue;
        if (this.botJeepTasks.has(p.id) || this.botTankTasks.has(p.id) || this.botTankGunners.has(p.id)) continue;
        if (this.jeepOf(p.id) || now < (this.botJeepCooldown.get(p.id) ?? 0)) continue;
        if (p.hp <= p.maxHp * 0.5) continue;
        const state = p.stateName;
        if (state === 'TRENCH' || state === 'BUILD' || state === 'ESCORT') continue;
        const dist = Math.hypot(p.position.x - target.x, p.position.z - target.z);
        if (dist < 90 && dist < bestDist) {
          bestDist = dist;
          bot = p;
        }
      }
      if (!bot) continue;
      // Stable per-bot lane (no RNG draw, same as the bot role split).
      let laneHash = 0;
      for (const ch of bot.id) laneHash = (laneHash * 31 + ch.charCodeAt(0)) >>> 0;
      this.botJeepTasks.set(bot.id, { phase: 'approach', jeepId: available?.id ?? null, startedAt: this.world.serverTime,
        lastProgressAt: this.world.serverTime, lastPosition: { ...bot.position }, recoveries: 0, recoveryUntil: 0, detour: null,
        // Start the 0.25 s planning clock at a different phase per bot so two
        // jeeps do not run all 400 steering trials in the same tick.
        nextSteeringAt: this.world.serverTime + ((laneHash % 5) * 0.05), plannedSteering: 0, plannedThrottle: 1,
        lane: (laneHash % 101) / 50 - 1, staged: false });
    }
  }

  /** Evaluate reachable turning arcs using the same ground and collision checks as driving. */
  private planBotJeepSteering(jeep: ServerJeep, target: { x: number; z: number }): { steering: number; throttle: number } {
    let bestScore = -Infinity;
    let best = { steering: 0, throttle: 1 };
    const initialDistance = Math.hypot(target.x - jeep.position.x, target.z - jeep.position.z);
    // 10 arcs x 40 steps = 400 clearance checks. The old code rebuilt the
    // vehicle spec, a Set and a filtered player list on every step. Build the
    // bodies once; neither the world nor the passengers move inside this plan.
    const spec = vehicleSpec(jeep.kind);
    const ignoreDriver = jeep.driverId;
    const ignorePassenger = jeep.passengerId;
    const jx = jeep.position.x, jz = jeep.position.z;
    // A plan moves at most 40 steps x 0.05 s x max(|speed|, 12 m/s) = 2x that
    // speed. Bodies farther than that plus both reaches cannot meet any arc.
    const keepRadius = 2 * Math.max(Math.abs(jeep.speed), 12) + Math.hypot(spec.halfLength, spec.halfWidth) + 12;
    const bodies: ClearanceBodies = {
      vehicles: [...this.jeeps.values()].filter((v) =>
        v.id === jeep.id || (Math.abs(v.position.x - jx) <= keepRadius && Math.abs(v.position.z - jz) <= keepRadius)),
      structures: [...this.emplacements.values()].filter((e) =>
        Math.abs(e.position.x - jx) <= keepRadius && Math.abs(e.position.z - jz) <= keepRadius),
      players: [...this.players.values()].filter((p) =>
        p.id !== ignoreDriver && p.id !== ignorePassenger && this.isRosterBody(p.id, p) &&
        Math.abs(p.position.x - jx) <= keepRadius && Math.abs(p.position.z - jz) <= keepRadius),
      ignoreVehicleId: jeep.id,
      ignorePlayerId: null,
    };
    const probe: Position = { x: 0, y: 0, z: 0 };
    for (const steering of [0, -0.5, 0.5, -1, 1]) {
      for (const throttle of [1, 0.45]) {
        let { x, y, z } = jeep.position;
        let yaw = jeep.yaw, speed = jeep.speed, travelled = 0;
        let blocked = false;
        // The physics runs at 20 Hz; use the same steps to avoid skipping obstacles.
        for (let step = 0; step < 40; step++) {
          speed += Math.max(-0.5, Math.min(0.5, throttle * 12 - speed));
          yaw += steering * Math.min(Math.abs(speed) / 4, 1) * (speed < 0 ? -1 : 1) * 1.4 * 0.05;
          const nx = x - Math.sin(yaw) * speed * 0.05;
          const nz = z - Math.cos(yaw) * speed * 0.05;
          probe.x = nx; probe.y = y; probe.z = nz;
          const ground = this.jeepGround(probe, yaw, spec);
          if (ground === null) { blocked = true; break; }
          probe.y = ground;
          if (!this.jeepClear(probe, yaw, spec, jeep.id, undefined, [], bodies)) { blocked = true; break; }
          travelled += Math.hypot(nx - x, nz - z);
          x = nx; y = ground; z = nz;
        }
        const progress = initialDistance - Math.hypot(target.x - x, target.z - z);
        const score = progress + travelled * 0.08 - (blocked ? 7 : 0) - Math.abs(steering) * 0.15;
        if (score > bestScore) { bestScore = score; best = { steering, throttle }; }
      }
    }
    return best;
  }

  /** A passing team jeep with a free second seat is a free ride to the fight.
   *  Bots only hop in when someone else is driving, so they never displace a
   *  driver or take a jeep out from under a human. */
  private maybeBoardBotPassenger(bot: ServerBot): boolean {
    if (this.roundPhase !== 'live' || bot.isDead || bot.isSpectating || bot.carryingFlag) return false;
    if (bot.isEngineer || bot.isLogistics || this.jeeps.size === 0) return false;
    const state = bot.stateName;
    if (state === 'TRENCH' || state === 'BUILD' || state === 'RETREAT' || state === 'RETURN') return false;
    if (this.botJeepTasks.has(bot.id) || this.botLogisticsTasks.has(bot.id) || this.botRideTasks.has(bot.id)) return false;
    if (this.botTankTasks.has(bot.id) || this.botTankGunners.has(bot.id)) return false;
    if (bot.hp <= bot.maxHp * 0.5) return false;
    let jeep: ServerJeep | undefined;
    for (const candidate of this.jeeps.values()) {
      if (candidate.kind !== 'jeep' || candidate.team !== bot.team || candidate.wreck) continue;
      if (!candidate.driverId || candidate.driverId === bot.id || candidate.passengerId) continue;
      const spec = vehicleSpec(candidate.kind);
      if (candidate.hp <= spec.maxHp * 0.3) continue;
      if (Math.hypot(
        candidate.position.x - bot.position.x,
        candidate.position.y - bot.position.y,
        candidate.position.z - bot.position.z,
      ) <= spec.enterReach - 0.25) {
        jeep = candidate;
        break;
      }
    }
    if (!jeep) return false;
    const driver = jeep.driverId ? this.players.get(jeep.driverId) : undefined;
    if (!driver || driver.isDead || driver.isSpectating) return false;
    this.enterJeep(bot.id, jeep.id);
    if (jeep.passengerId !== bot.id) return false;
    this.botRideTasks.set(bot.id, { jeepId: jeep.id, since: this.world.serverTime });
    this.botJeepStats.passengerRides++;
    return true;
  }

  private updateBotJeepTask(bot: ServerBot, ctx: BotContext): boolean {
    const task = this.botJeepTasks.get(bot.id);
    if (!task) return false;
    const now = this.world.serverTime;
    const workshop = this.getWorkshops()[bot.team].position;
    const nearHuman = this.humanNearJeep(bot.team, workshop);
    if (task.phase === 'approach') {
      if (this.roundPhase !== 'live' || bot.carryingFlag || bot.hp <= bot.maxHp * 0.5 || nearHuman || now - task.startedAt > 22) {
        this.finishBotJeepTask(bot, nearHuman ? 'human' : 'unavailable'); return false;
      }
      let jeep = task.jeepId ? this.jeeps.get(task.jeepId) : undefined;
      if (!jeep && task.jeepId) { this.finishBotJeepTask(bot, 'unavailable'); return false; }
      if (!jeep) {
        if (Math.hypot(bot.position.x - workshop.x, bot.position.z - workshop.z) > WORKSHOP_REACH - 1) {
          bot.approachJeep(workshop, ctx, this.tickDt); return true;
        }
        const before = new Set(this.jeeps.keys());
        this.buildJeep(bot.id);
        jeep = [...this.jeeps.values()].find(j => !before.has(j.id));
        if (!jeep) { this.finishBotJeepTask(bot, 'unavailable'); return false; }
        this.botJeepStats.built++;
        task.jeepId = jeep.id;
      }
      if (jeep.wreck || jeep.hp <= vehicleSpec(jeep.kind).maxHp * 0.3 || jeep.driverId || this.humanNearJeep(bot.team, jeep.position)) {
        this.finishBotJeepTask(bot, 'unavailable'); return false;
      }
      const distance = Math.hypot(bot.position.x - jeep.position.x, bot.position.y - jeep.position.y, bot.position.z - jeep.position.z);
      if (distance <= vehicleSpec(jeep.kind).enterReach - 0.25) {
        this.enterJeep(bot.id, jeep.id);
        if (jeep.driverId === bot.id) {
          this.botJeepStats.entered++;
          task.phase = 'drive'; task.lastPosition = { ...jeep.position }; task.lastProgressAt = now;
        }
      } else bot.approachJeep(jeep.position, ctx, this.tickDt);
      return true;
    }

    const jeep = task.jeepId ? this.jeeps.get(task.jeepId) : undefined;
    if (!jeep || jeep.driverId !== bot.id || jeep.wreck) {
      this.finishBotJeepTask(bot, 'unavailable'); return false;
    }
    const enemyFlag = bot.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    const distance = Math.hypot(jeep.position.x - enemyFlag.x, jeep.position.z - enemyFlag.z);
    // Stop nearer the stand than the old 75 m. A runner dropped at 75 m had to
    // cross the last stretch alone on foot with the enemy home line ahead, and
    // almost none of them lived (measured: 5-10 jeep arrivals per match, 0-3
    // flag pickups). Driving inside 30 m wrecked every jeep on the line, so
    // this stops a little short of the wall.
    if (distance < BOT_JEEP_DISMOUNT_METRES || jeep.hp <= vehicleSpec(jeep.kind).maxHp * 0.3 || this.roundPhase !== 'live') {
      this.finishBotJeepTask(bot, distance < BOT_JEEP_DISMOUNT_METRES ? 'arrived' : 'damaged'); return this.botJeepTasks.has(bot.id);
    }
    if (nearHuman && Math.hypot(jeep.position.x - workshop.x, jeep.position.z - workshop.z) < BOT_JEEP_HUMAN_PRIORITY_RADIUS && Math.abs(jeep.speed) < 1) {
      this.finishBotJeepTask(bot, 'human'); return this.botJeepTasks.has(bot.id);
    }
    if (now - task.startedAt > 80) { this.finishBotJeepTask(bot, 'stuck'); return this.botJeepTasks.has(bot.id); }

    if (now - task.lastProgressAt >= 2) {
      const moved = Math.hypot(jeep.position.x - task.lastPosition.x, jeep.position.z - task.lastPosition.z);
      task.lastPosition = { ...jeep.position }; task.lastProgressAt = now;
      if (moved < 1 && task.phase !== 'reverse') {
        task.recoveries++;
        if (task.recoveries > 3) { this.finishBotJeepTask(bot, 'stuck'); return this.botJeepTasks.has(bot.id); }
        this.botJeepStats.recoveries++;
        task.phase = 'reverse'; task.recoveryUntil = now + 2; task.detour = null;
      }
    }
    if (task.phase === 'reverse') {
      jeep.throttle = -1; jeep.steering = task.recoveries % 2 ? 1 : -1; jeep.brake = false; jeep.lastInput = now;
      if (now >= task.recoveryUntil) {
        const side = task.recoveries % 2 ? 1 : -1;
        task.detour = { x: jeep.position.x + Math.cos(jeep.yaw) * side * 14, y: jeep.position.y, z: jeep.position.z - Math.sin(jeep.yaw) * side * 14 };
        task.phase = 'detour'; task.recoveryUntil = now + 6;
      }
      return true;
    }
    if (task.phase === 'detour' && (now >= task.recoveryUntil || (task.detour && Math.hypot(task.detour.x - jeep.position.x, task.detour.z - jeep.position.z) < 4))) {
      task.phase = 'drive'; task.detour = null;
    }
    const target = task.detour ?? this.botJeepRouteTarget(bot, jeep, task);
    if (now >= task.nextSteeringAt) {
      const plan = this.planBotJeepSteering(jeep, target);
      task.plannedSteering = plan.steering; task.plannedThrottle = plan.throttle;
      task.nextSteeringAt = now + 0.25;
    }
    jeep.steering = task.plannedSteering;
    jeep.throttle = task.plannedThrottle;
    jeep.brake = false; jeep.lastInput = now;
    return true;
  }

  /**
   * Where a bot jeep steers next: its own flank lane to a staging point short
   * of the stand, then the final leg in. `task.detour` (stuck recovery) still
   * overrides this for a moment.
   */
  private botJeepRouteTarget(bot: ServerBot, jeep: ServerJeep, task: BotRouteTask): Position {
    const enemyFlag = bot.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    // Along z, home is behind our own base: blue runs south to north.
    const homeward = bot.team === 'blue' ? -1 : 1;
    const stage: Position = {
      x: enemyFlag.x + task.lane * BOT_JEEP_LANE_WIDTH,
      y: jeep.position.y,
      z: enemyFlag.z + homeward * BOT_JEEP_STAGE_DISTANCE,
    };
    if (
      !task.staged &&
      Math.hypot(jeep.position.x - stage.x, jeep.position.z - stage.z) < BOT_JEEP_STAGE_REACH
    ) {
      task.staged = true;
    }
    if (!task.staged) return stage;
    return { x: enemyFlag.x + task.lane * BOT_JEEP_FINAL_LANE, y: jeep.position.y, z: enemyFlag.z };
  }

  /** A bot tank detail: one driver and one MG gunner a side, the same errand
   *  the offline Dev Mode match runs. It arrives after the opening minutes and
   *  only when the shop can pay the 120 blocks (or a hull is standing empty for
   *  a re-man). The two seats are the same seats a human uses, so the aim, fire,
   *  armour and wreck rules need no second path. */
  private assignBotTankTasks(): void {
    if (this.roundPhase !== 'live' || this.roundElapsed() < BOT_TANK_EARLIEST_SECONDS) return;
    const spec = vehicleSpec('tank');
    for (const team of ['blue', 'red'] as const) {
      if ([...this.botTankTasks.keys()].some(id => this.players.get(id)?.team === team)) continue;
      const workshop = this.getWorkshops()[team].position;
      if (this.humanNearJeep(team, workshop)) continue;
      const live = [...this.jeeps.values()].find(j => j.team === team && j.kind === 'tank' && !j.wreck);
      // A hull without a driver is re-manned where it stands, but only near the
      // pad: a tank the last crew left at the front is not driven back home by
      // a fresh errand (the offline rule). A crewed one only needs its gunner.
      const waiting = live && !live.driverId &&
        Math.hypot(live.position.x - workshop.x, live.position.z - workshop.z) <= 120 ? live : null;
      if (live && !waiting) {
        if (!live.driverId) continue;
        if (live.passengerId || [...this.botTankGunners.keys()].some(id => this.players.get(id)?.team === team)) continue;
        const gunner = this.findTankCrew(team, live.position, live.driverId);
        if (gunner) this.botTankGunners.set(gunner.id, { tankId: live.id, startedAt: this.world.serverTime });
        continue;
      }
      if (!waiting && this.workshopStock[team] < spec.cost) continue;
      const target = waiting?.position ?? workshop;
      const driver = this.findTankCrew(team, target, null);
      if (!driver) continue;
      let laneHash = 0;
      for (const ch of driver.id) laneHash = (laneHash * 31 + ch.charCodeAt(0)) >>> 0;
      this.botTankTasks.set(driver.id, {
        phase: 'approach', tankId: waiting?.id ?? null, startedAt: this.world.serverTime, boardWaitAt: 0,
        lastProgressAt: this.world.serverTime, lastPosition: { ...driver.position }, recoveries: 0,
        recoveryUntil: 0, detour: null, nextSteeringAt: 0, plannedSteering: 0, plannedThrottle: 1,
        lane: (laneHash % 101) / 50 - 1, staged: false,
      });
      const gunner = this.findTankCrew(team, target, driver.id);
      if (gunner) {
        this.botTankGunners.set(gunner.id, { tankId: waiting?.id ?? '', startedAt: this.world.serverTime });
      }
    }
  }

  /** A bot free to walk to the tank, near its pad or the hull, and not already
   *  on another job. */
  private findTankCrew(team: 'red' | 'blue', target: Position, skipId: string | null): ServerBot | undefined {
    // A patrol bot wants the seat; distance breaks the tie. Both seats of a
    // tank go to patrols first, so a tank reads as a crew with a job, and the
    // rest of the wave keeps running on foot.
    const now = this.world.serverTime;
    let best: ServerBot | undefined;
    let bestPatrol = false;
    let bestDist = Infinity;
    for (const p of this.players.values()) {
      if (!(p instanceof ServerBot) || p.team !== team || p.roleName !== 'assault') continue;
      if (p.isEngineer || p.isLogistics || p.isDead || p.isSpectating || p.carryingFlag || p.id === skipId) continue;
      if (this.jeepOf(p.id) || this.botJeepTasks.has(p.id) || this.botLogisticsTasks.has(p.id)) continue;
      if (this.botRideTasks.has(p.id) || this.botTankTasks.has(p.id) || this.botTankGunners.has(p.id)) continue;
      if (this.gunnerEmplacement(p.id) || p.hp <= p.maxHp * 0.5) continue;
      const state = p.stateName;
      if (state === 'TRENCH' || state === 'BUILD' || state === 'ESCORT') continue;
      if (now < (this.botTankCooldown.get(p.id) ?? 0)) continue;
      const dist = Math.hypot(p.position.x - target.x, p.position.z - target.z);
      if (dist >= BOT_TANK_CREW_RADIUS) continue;
      const patrol = p.jobName === 'patrol';
      if (!best || (patrol && !bestPatrol) || (patrol === bestPatrol && dist < bestDist)) {
        best = p;
        bestPatrol = patrol;
        bestDist = dist;
      }
    }
    return best;
  }

  /** The tank errand owns the driver's frame: walk to the pad, build, board,
   *  steer and fire the cannon, then step out near the stand. */
  private updateBotTankTask(bot: ServerBot, ctx: BotContext): boolean {
    const task = this.botTankTasks.get(bot.id);
    if (!task) return false;
    const now = this.world.serverTime;
    const workshop = this.getWorkshops()[bot.team].position;
    const spec = vehicleSpec('tank');
    if (this.roundPhase !== 'live' || bot.carryingFlag || bot.hp <= bot.maxHp * 0.5) {
      this.finishBotTankTask(bot, 'unavailable'); return false;
    }
    if (task.phase === 'approach') {
      if (now - task.startedAt > BOT_TANK_DRIVE_SECONDS) { this.finishBotTankTask(bot, 'stuck'); return false; }
      let tank = task.tankId ? this.jeeps.get(task.tankId) : undefined;
      if (!tank) {
        if (Math.hypot(bot.position.x - workshop.x, bot.position.z - workshop.z) > WORKSHOP_REACH - 1) {
          bot.approachJeep(workshop, ctx, this.tickDt); return true;
        }
        const before = new Set(this.jeeps.keys());
        this.buildVehicle(bot.id, 'tank');
        tank = [...this.jeeps.values()].find(j => !before.has(j.id));
        if (!tank) {
          // A hull already on the pad (a jeep errand) blocks the buy for a
          // moment. Wait for it to clear, unless the team can no longer pay or
          // already has its one tank.
          const live = [...this.jeeps.values()].filter(j => j.team === bot.team && j.kind === 'tank' && !j.wreck).length;
          if (live >= spec.teamLimit || this.workshopStock[bot.team] < spec.cost) {
            this.finishBotTankTask(bot, 'unavailable'); return false;
          }
          return true;
        }
        this.botTankStats.built++;
        task.tankId = tank.id;
      }
      if (tank.wreck || tank.driverId || tank.team !== bot.team) { this.finishBotTankTask(bot, 'unavailable'); return false; }
      const distance = Math.hypot(bot.position.x - tank.position.x, bot.position.z - tank.position.z);
      if (distance <= spec.enterReach - 0.4) {
        this.enterJeep(bot.id, tank.id);
        if (tank.driverId === bot.id) {
          task.phase = 'drive';
          task.boardWaitAt = now;
          task.lastPosition = { ...tank.position };
          task.lastProgressAt = now;
        }
      } else bot.approachJeep(tank.position, ctx, this.tickDt);
      return true;
    }

    const tank = task.tankId ? this.jeeps.get(task.tankId) : undefined;
    if (!tank || tank.wreck || tank.driverId !== bot.id) { this.finishBotTankTask(bot, 'unavailable'); return false; }
    const enemyFlag = bot.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    const distance = Math.hypot(tank.position.x - enemyFlag.x, tank.position.z - enemyFlag.z);
    if (distance <= BOT_TANK_ARRIVE_RADIUS || now - task.startedAt > BOT_TANK_DRIVE_SECONDS) {
      this.finishBotTankTask(bot, 'arrived'); return false;
    }
    this.botTankCrewFire(bot, tank, 'driver');
    // Hold at the pad until the gunner has climbed in, so the MG seat is not
    // left at the start line. Only wait while a live gunner errand for this
    // hull exists, and keep the progress clock fresh during the wait: the old
    // hold returned before the clock refresh, so leaving the pad after 12 s
    // looked like a stuck tank and abandoned the run.
    const gunnerComing = [...this.botTankGunners.entries()].some(([id, errand]) => {
      const crew = this.players.get(id);
      return crew instanceof ServerBot && crew.team === bot.team && !crew.isDead
        && (errand.tankId === tank.id || !errand.tankId);
    });
    if (!tank.passengerId && gunnerComing && now - task.boardWaitAt < BOT_TANK_WAIT_FOR_GUNNER_SECONDS) {
      task.lastProgressAt = now;
      task.lastPosition = { ...tank.position };
      tank.throttle = 0; tank.steering = 0; tank.brake = true; tank.lastInput = now;
      return true;
    }
    if (now - task.lastProgressAt >= 2) {
      const moved = Math.hypot(tank.position.x - task.lastPosition.x, tank.position.z - task.lastPosition.z);
      task.lastPosition = { ...tank.position }; task.lastProgressAt = now;
      if (moved < 1 && task.phase !== 'reverse') {
        task.recoveries++;
        if (task.recoveries > 3) { this.finishBotTankTask(bot, 'stuck'); return false; }
        task.phase = 'reverse'; task.recoveryUntil = now + 2; task.detour = null;
      }
    }
    if (task.phase === 'reverse') {
      tank.throttle = -1; tank.steering = task.recoveries % 2 ? 1 : -1; tank.brake = false; tank.lastInput = now;
      if (now >= task.recoveryUntil) {
        const side = task.recoveries % 2 ? 1 : -1;
        task.detour = { x: tank.position.x + Math.cos(tank.yaw) * side * 14, y: tank.position.y, z: tank.position.z - Math.sin(tank.yaw) * side * 14 };
        task.phase = 'detour'; task.recoveryUntil = now + 6;
      }
      return true;
    }
    if (task.phase === 'detour' && (now >= task.recoveryUntil || (task.detour && Math.hypot(task.detour.x - tank.position.x, task.detour.z - tank.position.z) < 4))) {
      task.phase = 'drive'; task.detour = null;
    }
    const target = task.detour ?? this.botJeepRouteTarget(bot, tank, task);
    if (now >= task.nextSteeringAt) {
      const plan = this.planBotJeepSteering(tank, target);
      task.plannedSteering = plan.steering; task.plannedThrottle = plan.throttle;
      task.nextSteeringAt = now + 0.25;
    }
    tank.steering = task.plannedSteering;
    tank.throttle = task.plannedThrottle;
    tank.brake = false; tank.lastInput = now;
    return true;
  }

  /** The gunner's half: walk to the hull, take the cupola, fire the MG. */
  private updateBotTankGunner(bot: ServerBot, ctx: BotContext): boolean {
    const errand = this.botTankGunners.get(bot.id);
    if (!errand) return false;
    const drop = (): boolean => { this.botTankGunners.delete(bot.id); return false; };
    if (bot.isDead || bot.carryingFlag) {
      if (this.jeepOf(bot.id)) this.exitJeep(bot.id, true);
      return drop();
    }
    const tank = (errand.tankId ? this.jeeps.get(errand.tankId) : undefined)
      ?? [...this.jeeps.values()].find(j => j.team === bot.team && j.kind === 'tank' && !j.wreck);
    if (!tank) {
      // The driver is still walking to the pad: wait there, and start the clock
      // when a hull exists.
      bot.approachJeep(this.getWorkshops()[bot.team].position, ctx, this.tickDt);
      errand.startedAt = this.world.serverTime;
      return true;
    }
    if (tank.wreck) return drop();
    errand.tankId = tank.id;
    if (tank.passengerId === bot.id) {
      this.botTankCrewFire(bot, tank, 'passenger');
      return true;
    }
    if (tank.passengerId && tank.passengerId !== bot.id) return drop();
    if (this.world.serverTime - errand.startedAt > BOT_TANK_GUNNER_APPROACH_SECONDS) return drop();
    if (!tank.driverId) {
      // Wait by the hull only while a living driver errand is still coming for
      // it. If the driver died or left, the errand ends instead of walking the
      // gunner to an empty tank forever.
      const driverComing = [...this.botTankTasks.entries()].some(([id, task]) => {
        const driver = this.players.get(id);
        return driver instanceof ServerBot && driver.team === bot.team && !driver.isDead
          && (task.tankId === tank.id || !task.tankId);
      });
      if (!driverComing) return drop();
      bot.approachJeep(tank.position, ctx, this.tickDt);
      return true;
    }
    const distance = Math.hypot(bot.position.x - tank.position.x, bot.position.y - tank.position.y, bot.position.z - tank.position.z);
    if (distance > vehicleSpec('tank').enterReach - 0.4) {
      bot.approachJeep(tank.position, ctx, this.tickDt);
      return true;
    }
    this.enterJeep(bot.id, tank.id);
    if (tank.passengerId === bot.id) this.botTankStats.crewed++;
    return true;
  }

  /** A bot crew aims and fires its own seat. Enemies must be inside the seat's
   *  arc and range, so the turret swings to a target instead of firing through
   *  the hull. The seat picks the nearest enemy it can bear on, not the nearest
   *  enemy overall (the lesson from the offline crew). */
  private botTankCrewFire(bot: ServerBot, tank: ServerJeep, role: 'driver' | 'passenger'): void {
    const spec = vehicleSpec('tank');
    const weapon = role === 'driver' ? spec.cannon : spec.mg;
    if (!weapon) return;
    const range = role === 'driver' ? BOT_TANK_CANNON_RANGE : spec.mg?.maxRange ?? 0;
    const half = weapon.arc / 2;
    let target: Position | null = null;
    let best = range;
    for (const [otherId, other] of this.players) {
      if (!this.isRosterBody(otherId, other) || other.team === bot.team || other.isDead || other.isSpectating) continue;
      const dx = other.position.x - tank.position.x;
      const dz = other.position.z - tank.position.z;
      const distance = Math.hypot(dx, dz);
      if (distance > best) continue;
      const heading = Math.atan2(-dx, -dz);
      const offset = Math.atan2(Math.sin(heading - tank.yaw), Math.cos(heading - tank.yaw));
      if (Math.abs(offset) > half) continue;
      best = distance;
      target = other.position;
    }
    if (!target) return;
    const dx = target.x - tank.position.x;
    const dz = target.z - tank.position.z;
    const yaw = Math.atan2(-dx, -dz);
    const flat = Math.hypot(dx, dz);
    const pitch = Math.max(weapon.minPitch, Math.min(weapon.maxPitch,
      Math.atan2(target.y + 0.8 - (tank.position.y + 1.9), flat)));
    const rounds = role === 'driver' ? tank.cannonRounds : tank.mgRounds;
    this.aimTank(bot.id, yaw, pitch);
    this.fireVehicle(bot.id, role === 'driver' ? 'cannon' : 'mg');
    if (role === 'driver' && tank.cannonRounds < rounds) this.botTankStats.cannonShots++;
    if (role === 'passenger' && tank.mgRounds < rounds) this.botTankStats.mgShots++;
  }

  /** End the detail: put both crew out on their feet and start the cooldown. */
  private finishBotTankTask(bot: ServerBot, reason: 'arrived' | 'unavailable' | 'stuck'): void {
    const task = this.botTankTasks.get(bot.id);
    if (!task) return;
    if (this.jeepOf(bot.id) && !this.exitJeep(bot.id)) this.exitJeep(bot.id, true);
    for (const [id, errand] of [...this.botTankGunners]) {
      if (errand.tankId && task.tankId && errand.tankId !== task.tankId) continue;
      if (this.jeepOf(id)) this.exitJeep(id, true);
      this.botTankGunners.delete(id);
      this.botTankCooldown.set(id, this.world.serverTime + BOT_TANK_COOLDOWN_SECONDS);
    }
    this.botTankTasks.delete(bot.id);
    this.botTankCooldown.set(bot.id, this.world.serverTime + BOT_TANK_COOLDOWN_SECONDS);
    if (reason === 'arrived') this.botTankStats.arrived++;
    else if (reason === 'stuck') this.botTankStats.abandoned++;
    bot.resumeAfterJeep(this.world.serverTime);
  }

  /** True while the squad is saving for its tank: the miners fill to its price
   *  and the other builds wait, the way Dev Mode holds the shop's turn. */
  private botTankWanted(team: 'red' | 'blue'): boolean {
    if (this.roundPhase !== 'live' || this.roundElapsed() < BOT_TANK_EARLIEST_SECONDS) return false;
    for (const jeep of this.jeeps.values()) {
      if (jeep.team === team && jeep.kind === 'tank' && !jeep.wreck) return false;
    }
    return true;
  }

  /** Stock the miners fill to: the tank price while a tank is wanted. */
  private botLogisticsWatermark(team: 'red' | 'blue'): number {
    return this.botTankWanted(team) ? Math.max(BOT_LOGISTICS_MIN_STOCK, vehicleSpec('tank').cost) : BOT_LOGISTICS_MIN_STOCK;
  }

  /** Field-work blocks can come from team stock once a bot's own stack runs
   *  low: the workshop keeps its logistics watermark for guns, ammo and the
   *  tank, and only the surplus above it pays for walls. */
  private topUpBotBlocks(bot: ServerBot): void {
    const surplus = this.workshopStock[bot.team] - this.botLogisticsWatermark(bot.team);
    const taken = bot.drawWorkshopBlocks(surplus);
    if (taken <= 0) return;
    this.workshopStock[bot.team] -= taken;
    this.broadcastWorkshops();
  }

  private assignBotLogisticsTasks(): void {
    if (this.roundPhase !== 'live') return;
    const now = this.world.serverTime;
    for (const team of ['blue', 'red'] as const) {
      let active = 0;
      for (const id of this.botLogisticsTasks.keys()) {
        if (this.players.get(id)?.team === team) active++;
      }
      if (active >= BOT_LOGISTICS_PER_TEAM || this.workshopStock[team] >= this.botLogisticsWatermark(team)) continue;
      // A dig with blocks left to place must not be pulled off, but a bot
      // standing in TRENCH/BUILD with no plan left is free: the base engineer
      // used to idle there until the state timer ran out instead of starting
      // the supply trip it had just asked for.
      let wantedSupply: ServerBot | undefined;
      let miner: ServerBot | undefined;
      for (const p of this.players.values()) {
        if (!(p instanceof ServerBot) || p.team !== team || p.isDead || p.isSpectating || p.carryingFlag) continue;
        if (this.botJeepTasks.has(p.id) || this.botLogisticsTasks.has(p.id) || this.jeepOf(p.id)) continue;
        if (now < (this.botLogisticsCooldown.get(p.id) ?? 0)) continue;
        const state = p.stateName;
        if ((state === 'TRENCH' || state === 'BUILD') && p.hasPendingWork) continue;
        if (state === 'RETURN' || state === 'RETREAT' || state === 'ESCORT') continue;
        // A base engineer whose gun the bench could not pay for supplies the
        // stockpile itself, so the trip it asked for happens now instead of
        // waiting on the dedicated miners' general trickle.
        if (!wantedSupply && p.wantsBenchSupply) wantedSupply = p;
        if (!miner && p.isLogistics) miner = p;
        if (wantedSupply) break;
      }
      const candidate = wantedSupply ?? miner;
      if (candidate) {
        this.botLogisticsTasks.set(candidate.id, {
          target: null,
          phase: 'gather',
          nextMineAt: 0,
          still: 0,
          anchorX: candidate.position.x,
          anchorZ: candidate.position.z,
        });
      }
    }
  }

  /** Close a supply task. Only a run that actually handed stock to the workshop
   *  counts as a delivery; a cancelled trip leaves the request standing so the
   *  base engineer can be sent out again. */
  private endBotLogisticsTask(bot: ServerBot, delivered = false): void {
    this.botLogisticsTasks.delete(bot.id);
    if (delivered) bot.noteBenchSupplyDelivered();
  }

  private updateBotLogisticsTask(bot: ServerBot, ctx: BotContext): boolean {
    const task = this.botLogisticsTasks.get(bot.id);
    if (!task) return false;
    const stock = this.workshopStock[bot.team];
    const carried = this.depositableBlocks.get(bot.id) ?? 0;
    const workshop = this.getWorkshops()[bot.team].position;
    const walkTo = (goal: Position): boolean => {
      const moved = Math.hypot(bot.position.x - task.anchorX, bot.position.z - task.anchorZ);
      if (moved > 0.6) {
        task.still = 0;
        task.anchorX = bot.position.x;
        task.anchorZ = bot.position.z;
      } else {
        task.still += this.tickDt;
      }
      if (task.still >= BOT_LOGISTICS_STUCK_SECONDS) {
        // A miner pinned on the way (a hole, or a wall the walk probe cannot
        // pass) used to stand there for the rest of the match: the task owned
        // the body, so botUpdate's stuck recovery never ran. Hand the body back
        // and keep the bot off supply duty long enough to climb out.
        this.endBotLogisticsTask(bot);
        this.botLogisticsCooldown.set(bot.id, this.world.serverTime + BOT_LOGISTICS_COOLDOWN);
        return false;
      }
      bot.approachJeep(goal, ctx, this.tickDt);
      return true;
    };
    let threat = false;
    for (const enemy of ctx.targets) {
      if (enemy.isDead || enemy.team === bot.team) continue;
      const ex = enemy.position.x - bot.position.x;
      const ez = enemy.position.z - bot.position.z;
      if (ex * ex + ez * ez < 324) { threat = true; break; }
    }
    if (this.roundPhase !== 'live' || bot.carryingFlag || threat) {
      this.endBotLogisticsTask(bot);
      return false;
    }
    const watermark = this.botLogisticsWatermark(bot.team);
    if (stock >= watermark && carried === 0) {
      this.endBotLogisticsTask(bot);
      return false;
    }
    if (task.phase === 'gather' && carried > 0 && (
      carried >= BOT_LOGISTICS_CAPACITY ||
      stock >= watermark - 1
    )) {
      // Head for the workshop, not the old dig spot: a full load must not pull
      // the miner back to the column it already finished.
      task.phase = 'return';
      task.target = { ...workshop };
    }
    if (stock >= WORKSHOP_CAPACITY) {
      this.endBotLogisticsTask(bot);
      return false;
    }
    if (task.phase === 'return' && !task.target) task.target = { ...workshop };
    if (!task.target) {
      const bx = Math.round(bot.position.x), bz = Math.round(bot.position.z);
      let best: Position | null = null, bestDistance2 = Infinity;
      const mineRadius2 = BOT_LOGISTICS_MINE_RADIUS * BOT_LOGISTICS_MINE_RADIUS;
      for (let dx = -BOT_LOGISTICS_MINE_RADIUS; dx <= BOT_LOGISTICS_MINE_RADIUS; dx++) {
        for (let dz = -BOT_LOGISTICS_MINE_RADIUS; dz <= BOT_LOGISTICS_MINE_RADIUS; dz++) {
          const x = bx + dx, z = bz + dz;
          if (dx * dx + dz * dz > mineRadius2 || isWorkshopProtectedCell(x, z)) continue;
          // Never the column the miner stands on, and never one already skimmed:
          // one layer off the top of each column, so no shaft to fall into.
          if (dx === 0 && dz === 0) continue;
          const ox = x - bot.position.x, oz = z - bot.position.z;
          const distance2 = ox * ox + oz * oz;
          // The nearest candidate wins, so skip far cells before the costly
          // ground and voxel lookups (121 cells per scan used to touch all).
          if (distance2 >= bestDistance2) continue;
          if (this.botSkimmedColumns.has(`${x},${z}`)) continue;
          const y = this.world.getGroundHeight(x, z) - 1;
          const type = this.world.getType(x, y, z);
          if (type === VOXEL_AIR || type === VOXEL_BUILT) continue;
          best = { x, y, z };
          bestDistance2 = distance2;
        }
      }
      if (!best) { this.endBotLogisticsTask(bot); return false; }
      task.target = best;
    }
    const target = task.target;
    if (task.phase === 'gather') {
      const type = this.world.getType(target.x, target.y, target.z);
      if (type === VOXEL_AIR || type === VOXEL_BUILT || isWorkshopProtectedCell(target.x, target.z)) {
        task.target = null;
        return true;
      }
    }
    if (Math.hypot(target.x - bot.position.x, target.z - bot.position.z) > 2.8) {
      return walkTo(target);
    }
    if (task.phase === 'return') {
      if (Math.hypot(bot.position.x - workshop.x, bot.position.y - workshop.y, bot.position.z - workshop.z) > WORKSHOP_REACH) {
        return walkTo(workshop);
      }
      this.depositableBlocks.set(bot.id, carried);
      let deposited = 0;
      if (carried > 0) {
        deposited = Math.min(carried, WORKSHOP_CAPACITY - this.workshopStock[bot.team]);
        if (deposited > 0) {
          this.depositableBlocks.set(bot.id, carried - deposited);
          this.workshopStock[bot.team] += deposited;
          this.broadcastWorkshops();
        }
      }
      this.endBotLogisticsTask(bot, deposited > 0);
      return false;
    }
    // Standing at the face to mine is the job, not a stall.
    task.still = 0;
    task.anchorX = bot.position.x;
    task.anchorZ = bot.position.z;
    if (this.world.serverTime >= task.nextMineAt) {
      const type = this.world.getType(target.x, target.y, target.z);
      if (type !== VOXEL_AIR && type !== VOXEL_BUILT && !isWorkshopProtectedCell(target.x, target.z)) {
        const destroyed = this.world.damageVoxel(target.x, target.y, target.z, TOOLS.pickaxe.damage);
        task.nextMineAt = this.world.serverTime + TOOLS.pickaxe.cooldown;
        if (destroyed) {
          this.depositableBlocks.set(bot.id, carried + 1);
          this.broadcast({ type: 'voxelChanged', change: { x: target.x, y: target.y, z: target.z, type: VOXEL_AIR, durability: 0, by: bot.id } });
          // A miner's pickaxe leaves no chip for the cell it took, but gravity
          // applies to bots too: anything that was standing on the block it
          // mined is unsupported now and comes down for every client.
          this.collapseAndBroadcast(target.x, target.y, target.z);
          this.botSkimmedColumns.add(`${target.x},${target.z}`);
          task.target = carried + 1 >= BOT_LOGISTICS_CAPACITY ? { ...workshop } : null;
        }
      } else task.target = null;
    }
    return true;
  }

  /** Server bots walk with the same footsteps as humans. They have no input
   *  vector, so read their measured ground speed and stance instead. Bots have
   *  no sprint stance (botUpdate keeps isSprinting false); their cadence and
   *  volume match the offline bot match, crouch-walk only when crouched. */
  private broadcastBotFootsteps(ctx: BotContext): void {
    for (const player of this.players.values()) {
      if (!player.isBotFlag) continue;
      const bot = player as ServerBot;
      // Sample every bot every tick, even while silent, so a dead body, a jeep
      // seat or a gunner never returns with a stale position sample.
      const speed = bot.measureFootstepSpeed(this.world.serverTime);
      if (player.isDead || !player.isGrounded || this.jeepOf(player.id)) continue;
      if (ctx.guns?.manned(bot)) continue;
      if (speed < 0.8) continue;
      const { interval, volume } = footstepProfile(player.isCrouching, false);
      if (this.world.serverTime - player.lastFootstepTime < interval) continue;
      player.lastFootstepTime = this.world.serverTime;
      this.broadcastExcept(player.id, {
        type: 'footstep',
        playerId: player.id,
        position: { x: player.position.x, y: player.position.y, z: player.position.z },
        volume,
        pitch: 0.9 + Math.random() * 0.2,
      });
    }
  }

  private updateBots(ctx: BotContext): void {
    this.assignBotLogisticsTasks();
    this.assignBotJeepTasks();
    this.assignBotTankTasks();
    let blueDrop: Position | null = null;
    let redDrop: Position | null = null;
    for (const flag of this.droppedFlags) {
      if (flag.team === 'blue') blueDrop = flag.position;
      else redDrop = flag.position;
    }
    let blueCarrierPos: Position | null = null;
    let redCarrierPos: Position | null = null;
    for (const p of this.players.values()) {
      if (p.isDead || p.isSpectating || !p.carryingFlag) continue;
      const pos = { x: p.position.x, y: p.position.y, z: p.position.z };
      if (p.team === 'blue') blueCarrierPos = pos; else redCarrierPos = pos;
    }
    const grenadeTick = Math.round(this.world.serverTime * 20);
    for (const [id, player] of this.players) {
      if (!(player instanceof ServerBot)) continue;
      if (player.isDead) {
        this.botJeepTasks.delete(id); this.botLogisticsTasks.delete(id); this.botRideTasks.delete(id);
        this.botTankTasks.delete(id); this.botTankGunners.delete(id);
        continue;
      }
      this.topUpBotBlocks(player);
      player.hasTicked = true;
      // A bot in a gun is run by the seat, not by the jeep/logistics tasks.
      let inJeep = false;
      if (this.gunnerEmplacement(id)) {
        this.botJeepTasks.delete(id);
        this.botLogisticsTasks.delete(id);
        this.botTankTasks.delete(id);
        this.botTankGunners.delete(id);
        inJeep = !!this.jeepOf(id);
      } else {
        if (this.updateBotTankGunner(player, ctx)) continue;
        if (this.updateBotTankTask(player, ctx)) continue;
        if (this.updateBotJeepTask(player, ctx)) continue;
        if (this.updateBotLogisticsTask(player, ctx)) continue;
        // A passenger's body belongs to the jeep: updateJeeps positions it.
        inJeep = !!this.jeepOf(player.id);
        if (inJeep) continue;
        if (this.maybeBoardBotPassenger(player)) continue;
        const ride = this.botRideTasks.get(id);
        if (ride && this.jeeps.get(ride.jeepId)?.passengerId !== id) this.botRideTasks.delete(id);
      }
      // Per-bot view of dropped flags: our own (to return) and theirs (to steal)
      ctx.friendlyDroppedFlagPos = player.team === 'blue' ? blueDrop : redDrop;
      ctx.enemyFlagDropPos = player.team === 'blue' ? redDrop : blueDrop;
      ctx.friendlyCarrierPos = player.team === 'blue' ? blueCarrierPos : redCarrierPos;
      ctx.enemyCarrierPos = player.team === 'blue' ? redCarrierPos : blueCarrierPos;
      player.botUpdate(this.tickDt, ctx);
      // A frag chance changes over tenths of a second, not every 50 ms tick.
      // Spread the aim scans over four ticks per bot (at most 0.15 s later);
      // the direct method still checks on every call for tests and scripted throws.
      if ((grenadeTick + player.idPhase) % 4 === 0) this.maybeBotThrowGrenade(player, ctx);
      // Direct movements (strafe, break-contact) bypass the probe list; keep a
      // walking bot from ending a tick inside a vehicle's body. botUpdate and
      // the grenade throw cannot board or leave a jeep, so the earlier answer
      // still holds.
      if (!inJeep) this.pushBotOutOfVehicles(player);
      ctx.friendlyDroppedFlagPos = null;
      ctx.enemyFlagDropPos = null;
      ctx.friendlyCarrierPos = null;
      ctx.enemyCarrierPos = null;
    }
  }

  /** Shortest push out of any vehicle body a walking bot overlaps. */
  private pushBotOutOfVehicles(bot: ServerBot): void {
    if (this.jeeps.size === 0) return;
    for (const jeep of this.jeeps.values()) {
      if (jeep.driverId === bot.id || jeep.passengerId === bot.id) continue;
      const spec = vehicleSpec(jeep.kind);
      if (Math.abs(jeep.position.y - bot.position.y) >= spec.height) continue;
      const dx = bot.position.x - jeep.position.x, dz = bot.position.z - jeep.position.z;
      // The rectangle plus the 0.45 m body clearance fits inside this square;
      // far vehicles skip the sin/cos below.
      const reach = spec.halfWidth + spec.halfLength + 0.9;
      if (Math.abs(dx) > reach || Math.abs(dz) > reach) continue;
      const cos = Math.cos(jeep.yaw), sin = Math.sin(jeep.yaw);
      let localX = cos * dx - sin * dz, localZ = sin * dx + cos * dz;
      const radius = 0.45;
      if (Math.abs(localX) >= spec.halfWidth + radius || Math.abs(localZ) >= spec.halfLength + radius) continue;
      const pushX = spec.halfWidth + radius - Math.abs(localX);
      const pushZ = spec.halfLength + radius - Math.abs(localZ);
      if (pushX < pushZ) localX += (localX < 0 ? -1 : 1) * pushX;
      else localZ += (localZ < 0 ? -1 : 1) * pushZ;
      bot.position.x = jeep.position.x + cos * localX + sin * localZ;
      bot.position.z = jeep.position.z - sin * localX + cos * localZ;
    }
  }

  private readonly tickDt: number = 1 / 20;

  /** Issue the opaque token the HTTP transport must present with messages. */
  issueSessionToken(playerId: string): string {
    // The token is the only credential for POST /api/game/message, so it must
    // not come from Math.random(). 24 random bytes cannot be guessed from the
    // public player/bot ids.
    const token = `${Date.now().toString(36)}_${randomBytes(24).toString('base64url')}`;
    this.sessionTokens.set(token, playerId);
    return token;
  }

  /** Resolve a POSTed token back to its player; unknown tokens resolve to null. */
  resolveSessionToken(token: unknown): string | null {
    if (typeof token !== 'string' || token.length === 0) return null;
    return this.sessionTokens.get(token) ?? null;
  }

  addPlayer(ws: WebSocket | GameConnection, ip?: string): string {
    const playerId = `player_${Date.now()}_${randomBytes(8).toString('hex')}`;
    const spawnPos = this.getSpawnPosition('blue');
    
    const player = new ServerPlayer(playerId, spawnPos, 'blue');
    player.ip = normalizeIp(ip);
    this.players.set(playerId, player);
    this.connections.set(playerId, ws);
    this.inventories.set(playerId, ServerGame.startingBlocks());
    this.depositableBlocks.set(playerId, 0);
    
    // Send full init state to the new player. A connection that has not joined
    // is not a body yet: shipping it here is how an idle tab showed up on
    // everyone's screen (and in the HUD's "Live: N Players") as an unnamed
    // player standing at blue spawn.
    const existingPlayersList: Array<{ id: string; state: PlayerState }> = [];
    for (const [id, p] of this.players) {
      // The roster is complete: a client has to know which bodies exist to
      // attribute scoreboard entries and bot-driven builds. Their positions
      // still stream by interest radius, which is where the bandwidth is.
      if (!this.isRosterBody(id, p) || id === playerId) continue;
      existingPlayersList.push({ id, state: p.getState() });
    }

    this.sendToPlayer(playerId, {
      type: 'init',
      playerId,
      // The client picks this up before it builds its own world, so a resized
      // host generates exactly the terrain the server did.
      mapSize: WORLD_SIZE,
      sessionToken: this.issueSessionToken(playerId),
      state: player.getState(),
      players: existingPlayersList,
      scores: this.scores,
      captures: this.captures,
      stats: Object.fromEntries(
        [...this.playerStats].map(([id, s]) => [id, { ...s }]),
      ),
      inventory: this.inventories.get(playerId) ?? ServerGame.startingBlocks(),
      canSpectate: this.spectatorsAllowed,
      // Capability: culls arrive as `playerHidden`, not as a `playerLeft` the
      // client would have to guess about. Older servers omit the flag.
      playerHidden: true,
      depositable: this.depositableBlocks.get(playerId) ?? 0,
      workshops: this.getWorkshops(),
      jeeps: this.jeepSnapshots(),
      emplacements: this.emplacementSnapshots(),
      blueprints: [...(this.craftedBlueprints.get(playerId) ?? [null, null, null])] as BlueprintSlots,
      teamBlueprints: this.teamBlueprintCounts(player.team),
      // The HUD's income line reads this rather than the compiled-in default, so
      // a host that tunes WORKSHOP_INCOME_PER_SECOND sees the truth.
      workshopIncomePerSecond: this.workshopIncomeRate,
      // The death-screen countdown reads this, so a host's RESPAWN_SECONDS is
      // what players see, not the compiled-in 4 s.
      respawnSeconds: this.respawnSeconds,
      // The ruleset lives on the server: a host running beta rules gives the
      // ammo cache and the four-per-team caps to every client, whatever mode the
      // page opened in.
      betaRules: this.betaDev,
      voxelChanges: this.world.getModifiedVoxels(),
      // Full authoritative flag snapshot so late joiners see flags that were
      // picked up / dropped / captured BEFORE they connected (events alone
      // would leave their visuals desynced).
      flags: {
        blue: {
          atBase: this.blueFlagAtBase,
          carrierId: this.blueFlagCarrier,
          respawnTimer: this.blueFlagRespawnTimer,
          droppedPosition: this.droppedFlags.find(f => f.team === 'blue')?.position ?? null,
        },
        red: {
          atBase: this.redFlagAtBase,
          carrierId: this.redFlagCarrier,
          respawnTimer: this.redFlagRespawnTimer,
          droppedPosition: this.droppedFlags.find(f => f.team === 'red')?.position ?? null,
        },
      },
      // Late joiners need the current round/clock immediately, otherwise their
      // HUD shows round 1 with a full clock until the next 1Hz sync.
      round: this.getRoundSnapshot(),
    });
    
    log.info(`player connected id=${playerId} ip=${player.ip} name=${player.name ?? 'unnamed'} total=${this.players.size}`);
    return playerId;
  }

  removePlayer(playerId: string): void {
    const player = this.players.get(playerId);
    // Two teardowns can name one player: an explicit `disconnect` message and
    // the socket close that follows it. The second one used to broadcast a
    // second `playerLeft` and write a second audit line for a body that was
    // already gone, which made the log and the clients see one leave twice.
    if (!player) return;
    // Forget this client's interest state and everyone's copy of its body, so a
    // rejoin starts from a full state instead of a delta against a stale one.
    this.lastSentState.delete(playerId);
    this.visibleBodies.delete(playerId);
    for (const sent of this.lastSentState.values()) sent.delete(playerId);
    for (const visible of this.visibleBodies.values()) visible.delete(playerId);
    this.hiddenBodies.delete(playerId);
    for (const hidden of this.hiddenBodies.values()) hidden.delete(playerId);

    // Drop any carried flag BEFORE the player is deleted. handlePlayerDeath()
    // bails out when the player is already gone, which used to strand the flag
    // on a disconnected ghost carrier and deadlock the round.
    this.dropCarriedFlag(playerId);
    this.exitJeep(playerId, true);
    this.dismountEmplacement(playerId, true);
    this.botJeepTasks.delete(playerId);
    this.botJeepCooldown.delete(playerId);
    this.botRideTasks.delete(playerId);
    this.botTankTasks.delete(playerId);
    this.botTankGunners.delete(playerId);
    this.botTankCooldown.delete(playerId);
    this.botLogisticsTasks.delete(playerId);
    this.botLogisticsCooldown.delete(playerId);
    this.dismantles.delete(playerId);
    this.emplacementPreviewAt.delete(playerId);
    this.buildRefusalAt.delete(playerId);

    const leavingTeam = player?.team;
    this.players.delete(playerId);
    this.craftedBlueprints.delete(playerId);
    // The departed player's slots leave the tally, freeing a team-limit place.
    if (leavingTeam) this.broadcastTeamBlueprints(leavingTeam);
    this.connections.delete(playerId);
    this.inventories.delete(playerId);
    this.depositableBlocks.delete(playerId);
    this.joinedPlayers.delete(playerId);
    // A spectator left the game while its stand-in bot held the slot. Retiring
    // the stand-in keeps the roster at the host's count instead of leaving the
    // team one body over; the backfill below then adds a bot only if the team
    // is short. It is not a death (nothing killed it).
    const standIn = this.spectatorReplacements.get(playerId);
    this.spectatorReplacements.delete(playerId);
    if (standIn) this.removeBot(standIn, false);
    this.positionHistory.delete(playerId);
    this.reportedLatency.delete(playerId);
    this.latencyByPlayer.delete(playerId);
    this.latencySeenAt.delete(playerId);
    const joinedAt = this.joinedAt.get(playerId);
    this.joinedAt.delete(playerId);
    if (joinedAt) {
      const minutes = Math.round((Date.now() - joinedAt) / 6000) / 10;
      audit.info(`leave id=${playerId} name=${player?.name ?? 'unnamed'} ip=${player?.ip ?? 'unknown'} played=${minutes}min`);
    }
    this.lastShootTime.delete(playerId);
    // Scoreboard tallies and session tokens must not outlive the player: bots
    // churn on every join/leave, so keeping them leaked memory (and bandwidth —
    // broadcastStats ships the whole map on every death).
    this.playerStats.delete(playerId);
    for (const [token, id] of this.sessionTokens) {
      if (id === playerId) this.sessionTokens.delete(token);
    }
    this.lastToolTime.delete(playerId);
    this.respawnTimers.delete(playerId);
    this.spawnProtectedUntil.delete(playerId);
    this.carrierEscapeUntil.delete(playerId);
    this.lastDamagedAt.delete(playerId);
    this.lastHpBroadcast.delete(playerId);
    
    this.broadcast({
      type: 'playerLeft',
      playerId,
    });
    
    log.info(`player left id=${playerId} ip=${player?.ip ?? '?'} name=${player?.name ?? 'unnamed'} total=${this.players.size}`);

    // Maintain the 15v15 roster: when a human vacates a slot, backfill it
    // with a fresh bot on the SAME team so teams never fall short.
    const team = player?.team;
    const wasHuman = !!player && !(player instanceof ServerBot);
    if (wasHuman && team) {
      // Roster bodies only: `players` also holds lobby connections that have
      // not joined yet, and they sit on blue. Counting them made an idle tab
      // suppress the backfill, leaving the team one body short.
      const countOnTeam = [...this.players]
        .filter(([id, p]) => p.team === team && this.isRosterBody(id, p))
        .length;
      const target = botCountFromEnv();
      if (countOnTeam < target) {
        this.addBot(team, this.nextBotName());
        log.info(`backfill bot spawned for team=${team} to keep ${target}v${target}`);
      }
    }
  }

  /**
   * Forcibly disconnect a player. If `ban` is true, their IP is also added to
   * the persistent ban list (which live-reloads from BAN_FILE so the CLI can
   * edit it while the server runs).
   */
  kickPlayer(playerId: string, reason = 'kicked by admin', ban = false): boolean {
    const player = this.players.get(playerId);
    if (!player) return false;

    if (ban && player.ip && player.ip !== 'unknown') {
      this.bans.add('ip', player.ip, reason);
      audit.warn(`ban ip=${player.ip} player=${player.name ?? 'unnamed'} (${playerId}) reason="${reason}" file=${this.bans.filePath}`);
    } else {
      audit.warn(`kick id=${playerId} ip=${player.ip ?? '?'} name=${player.name ?? 'unnamed'} reason="${reason}"`);
    }

    // Tell the client why it was disconnected before closing the socket.
    this.sendToPlayer(playerId, {
      type: 'kicked',
      reason,
      banned: ban,
    });
    this.closeConnection(playerId);
    this.removePlayer(playerId);
    return true;
  }

  banIp(ip: string, reason = 'banned by admin'): void {
    this.bans.add('ip', normalizeIp(ip), reason);
    audit.warn(`ban ip=${normalizeIp(ip)} reason="${reason}"`);
    // Also kick anyone currently connected with that IP.
    for (const [id, p] of [...this.players]) {
      if (!(p instanceof ServerBot) && p.ip === normalizeIp(ip)) {
        this.kickPlayer(id, reason, false);
      }
    }
  }

  unbanIp(ip: string): boolean {
    const removed = this.bans.remove('ip', normalizeIp(ip));
    if (removed) audit.info(`unban ip=${normalizeIp(ip)}`);
    return removed;
  }

  isIpBanned(ip: string | undefined): boolean {
    return this.bans.isIpBanned(normalizeIp(ip)) !== null;
  }

  /** Bots that are alive and have run at least one AI update. A freshly
   *  spawned bot is alive from the constructor, so counting alive bots alone
   *  made readiness pass before the game loop had run it. */
  getActiveBotCount(): number {
    let count = 0;
    for (const p of this.players.values()) {
      if (p instanceof ServerBot && !p.isDead && p.hasTicked) count++;
    }
    return count;
  }

  /** Head-count of the live roster for ops: bots included, per team and total.
   *
   *  `connectedPlayers` in /api/status is `wss.clients.size`, so a healthy
   *  bot-filled match reports 0 there. This is the number a human sees on the
   *  scoreboard: both sides of the map, humans and bots together. */
  /** Who is in the match right now: bots, plus the humans who joined.
   *  A connection that has only opened a stream is a *session*, not a player: it
   *  holds its token and slot, but it has not picked a side or retired a bot, so
   *  counting it made an idle tab read as `humans: 1, blue: 13` next to a full
   *  bot roster. The body appears in the roster the moment it joins. */
  getRosterCounts(): { red: number; blue: number; total: number; humans: number; bots: number } {
    let red = 0;
    let blue = 0;
    let humans = 0;
    let bots = 0;
    for (const [id, p] of this.players) {
      const isBot = p instanceof ServerBot;
      if (!isBot && !this.joinedPlayers.has(id)) continue;
      // A spectating human keeps its body in `players`, and a stand-in bot took
      // its slot: counting both read 16v15 for a 15v15 match.
      if (!isBot && p.isSpectating && this.spectatorReplacements.has(id)) continue;
      if (p.team === 'red') red++;
      else blue++;
      if (isBot) bots++;
      else humans++;
    }
    return { red, blue, total: red + blue, humans, bots };
  }

  /** Whether other clients may see this body at all.
   *
   *  Every bot is a body. A human connection is one only once it has taken a
   *  seat: until `join` lands it is a session waiting in the lobby, and giving
   *  it a body made an abandoned tab appear as an unnamed player to everyone
   *  else and inflated the HUD's "Live: N Players" past the real roster (which
   *  already counted only seated humans). */
  private isRosterBody(playerId: string, player: ServerPlayer): boolean {
    // isBotFlag also covers a ServerBot instance created by a test bundle,
    // where `instanceof` against this bundle's class would be false.
    return player instanceof ServerBot || player.isBotFlag || this.joinedPlayers.has(playerId);
  }

  /** Human seats in use and the host's cap (0 = no cap). Bots never count. */
  private humanSeats(): { taken: number; maxPlayers: number } {
    const configured = Number(process.env.MAX_PLAYERS ?? 0);
    const maxPlayers = Number.isInteger(configured) && configured > 0 ? configured : 0;
    let taken = 0;
    for (const id of this.joinedPlayers) {
      const player = this.players.get(id);
      if (player && !(player instanceof ServerBot)) taken++;
    }
    return { taken, maxPlayers };
  }

  /** Death trail. A death that touches a human player is always logged: the
   *  host needs a record of what happened while someone was playing. Bot on
   *  bot deaths churn the log, so those wait for `logDeaths` in the settings
   *  file. */
  private auditDeath(victim: ServerPlayer, killerId?: string, weapon?: string, headshot = false): void {
    const killer = killerId ? this.players.get(killerId) : undefined;
    const humanInvolved = !(victim instanceof ServerBot)
      || (killer !== undefined && !(killer instanceof ServerBot));
    if (!this.logDeaths && !humanInvolved) return;
    audit.info(
      `death victim=${victim.name ?? 'unnamed'}(${victim.id}) team=${victim.team} ` +
      `killer=${killer ? `${killer.name ?? 'unnamed'}(${killer.id})` : 'world'}` +
      `${weapon ? ` weapon=${weapon}` : ''}${headshot ? ' headshot' : ''}`,
    );
  }

  /** Snapshot of connected (non-bot) players for logs / status endpoint / CLI. */
  /** Host announcement to every connected player (console `announce` and the
   *  shutdown warning). Bots have no connection, so only humans hear it. */
  announce(message: string): void {
    this.broadcast({ type: 'announcement', message });
  }

  listPlayers(): Array<{ id: string; name: string; team: string; ip: string; hp: number; isDead: boolean; isSpectating: boolean }> {
    const out: Array<{ id: string; name: string; team: string; ip: string; hp: number; isDead: boolean; isSpectating: boolean }> = [];
    for (const [id, p] of this.players) {
      if (p instanceof ServerBot) continue;
      // A connection that never joined has no body: it must not read as an
      // unnamed player in /api/admin/players or the admin CLI.
      if (!this.isRosterBody(id, p)) continue;
      out.push({
        id,
        name: p.name ?? 'unnamed',
        team: p.team,
        ip: p.ip ?? 'unknown',
        hp: Math.round(p.hp),
        isDead: p.isDead,
        isSpectating: p.isSpectating,
      });
    }
    return out;
  }

  private closeConnection(playerId: string): void {
    const conn = this.connections.get(playerId);
    if (!conn) return;
    try {
      // WebSocket has .close(); SSE connections created by server.ts also
      // expose an optional close() that ends the HTTP response. Prefer the
      // explicit close hook so kicked SSE clients stop receiving events and
      // the browser's EventSource actually terminates (previously we only
      // sent a sentinel message and left the stream open forever).
      if (typeof conn.close === 'function') {
        conn.close(4000, 'kicked');
      } else if ('close' in conn && typeof (conn as WebSocket).close === 'function') {
        (conn as WebSocket).close(4000, 'kicked');
      } else if (typeof conn.send === 'function') {
        // Legacy SSE connection without a close hook — send sentinel then
        // end via isOpen contract.
        conn.send(JSON.stringify({ type: 'kicked', reason: 'kicked', banned: false }));
      }
    } catch {
      /* ignore */
    }
  }

  handleMessage(playerId: string, message: ClientMessage): void {
    const player = this.players.get(playerId);
    if (!player) return;
    // A connection is only a lobby session until it sends `join`. Letting any
    // other action through gave an unjoined body a gun and a place in the
    // world before it had chosen a team or retired its bot.
    if (!(player instanceof ServerBot) && !this.joinedPlayers.has(playerId)
      && message.type !== 'join'
      && message.type !== 'ping'
      && message.type !== 'latencyProbeReply'
      && message.type !== 'disconnect') return;

    switch (message.type) {
      case 'join':
        if (this.joinedPlayers.has(playerId)) break;
        // The client built its arena before this session from /api/status. If
        // that probe failed it fell back to 640, and an old client does not
        // send a size at all; both are unsafe on a resized host. Refuse before
        // taking a seat, with a reason the lobby can show.
        {
          const clientSize = typeof message.mapSize === 'number' && Number.isFinite(message.mapSize)
            ? message.mapSize
            : DEFAULT_WORLD_SIZE;
          if (clientSize !== WORLD_SIZE) {
            const clientDetail = typeof message.mapSize === 'number'
              ? `uses ${clientSize}`
              : `did not report a size (old client, assumed ${DEFAULT_WORLD_SIZE})`;
            const reason = `Arena size mismatch: this server uses ${WORLD_SIZE} blocks, but the client ${clientDetail}. Reload the page to re-detect the map, or update the client.`;
            log.warn(`join refused: ${reason} id=${playerId} ip=${player.ip ?? 'unknown'}`);
            this.kickPlayer(playerId, reason, false);
            return;
          }
        }
        // Host policy from server-settings.json. Seats count humans only: a
        // refused client is told why, and never takes a slot or retires a bot.
        {
          const seats = this.humanSeats();
          if (seats.maxPlayers > 0 && seats.taken >= seats.maxPlayers) {
            log.warn(`join refused: server full (${seats.taken}/${seats.maxPlayers}) id=${playerId} ip=${player.ip ?? 'unknown'}`);
            this.kickPlayer(playerId, `Server full (${seats.taken}/${seats.maxPlayers})`, false);
            return;
          }
          const password = process.env.SERVER_PASSWORD ?? '';
          if (process.env.SERVER_PRIVATE === '1' && password) {
            if (!passwordMatches(message.password, password)) {
              log.warn(`join refused: wrong password id=${playerId} ip=${player.ip ?? 'unknown'}`);
              this.kickPlayer(playerId, 'This server is private — wrong password', false);
              return;
            }
          }
        }
        this.joinedPlayers.add(playerId);
        this.joinedAt.set(playerId, Date.now());
        // Team selection and the display name come from the client, so both are
        // validated here: an unknown team breaks every comparison downstream,
        // and an unbounded name ends up in logs and on every scoreboard.
        {
          const team = isTeam(message.team) ? message.team : player.team;
          player.team = team;
          // Keep teams balanced: retire one bot from this team so the human
          // takes their slot (e.g. stays 15v15 with bots filling the roster).
          // A spectating body holds no fighting slot — its stand-in bot keeps it.
          if (!player.isSpectating) this.makeRoomForHuman(team);
          if (typeof message.name === 'string' && message.name.trim()) {
            const name = message.name.trim().slice(0, 24);
            player.name = name;
            // Name-based ban check: kick + extend to an IP ban for this session.
            const nameBan = this.bans.list().find(
              (b) => b.kind === 'name' && b.value.toLowerCase() === name.toLowerCase(),
            );
            if (nameBan) {
              log.warn(`Rejected join by banned name "${name}" from ${player.ip ?? '?'}`);
              this.kickPlayer(playerId, `Banned account: ${nameBan.reason}`, true);
              return;
            }
          } else if (!player.name || player.name === 'unnamed') {
            // No name typed: the server still needs a soldier to report. A
            // reconnect that omits the name keeps the one it already has.
            player.name = this.defaultSoldierName();
          }
          // Never accept a client-selected spawn: it could bypass workshop reach
          // and other server-side proximity checks.
          player.position = this.getSpawnPosition(team);
        }
        // The connect line has no name yet; this is the first record that ties
        // a display name to an address, which is what a host needs after a match.
        audit.info(
          `join id=${playerId} name=${player.name ?? 'unnamed'} ip=${player.ip ?? 'unknown'} team=${player.team} ` +
          `humans=${this.humanSeats().taken}/${this.humanSeats().maxPlayers || 'unlimited'}`,
        );
        // Rejoining connections must never start life dead/eliminated: clear any
        // stale death and pending respawn timers from a previous session before
        // the join is acknowledged ("spawn already dead" bug). A spectating body
        // is the exception: it stays out of the round until the player leaves
        // spectator mode, which respawns it explicitly. Reviving it here put an
        // immortal, un-fightable body back on the field with no slot and no bot.
        if (!player.isSpectating) {
          this.respawnTimers.delete(playerId);
          player.respawn(player.position);
          this.grantSpawnProtection(playerId);
        } else {
          // A spectating body keeps its death clock across the reconnect, so
          // rejoining cannot skip the wait that entering the camera started.
          this.killBodyIntoSpectator(player);
        }
        this.sendToPlayer(playerId, { type: 'joined', state: player.getState() });
        this.sendGrenadeState(player);
        // Announce the body before any state for it. The other order sent an
        // update for a body nobody had been told about, so a strict client had
        // to drop it and could not draw the player until the next message.
        this.broadcastExcept(playerId, {
          type: 'playerJoined',
          playerId,
          state: player.getState(),
        });
        this.broadcast({
          type: 'playerUpdated',
          playerId,
          state: player.getState(),
        });
        // A rejoining player brings its crafted slots back into the team tally.
        this.broadcastBlueprints(playerId);
        break;

      case 'playerInput': {
        // A gunner may look around but not walk: the nest owns their position.
        const manned = this.gunnerEmplacement(playerId);
        if (manned) {
          if (Number.isFinite(message.input?.yaw) && Number.isFinite(message.input?.pitch)) {
            player.rotation.yaw = message.input.yaw;
            player.rotation.pitch = message.input.pitch;
            this.aimEmplacement(playerId, message.input.yaw, message.input.pitch);
          }
          break;
        }
        // A tank crew may look around but never walk: the hull owns their
        // position. Their view is the turret/MG aim, so it must reach the
        // vehicle even though generic movement is refused below.
        const tankSeat = this.jeepOf(playerId);
        if (tankSeat?.jeep.kind === 'tank') {
          if (Number.isFinite(message.input?.yaw) && Number.isFinite(message.input?.pitch)) {
            player.rotation.yaw = message.input.yaw;
            player.rotation.pitch = message.input.pitch;
            this.aimTank(playerId, message.input.yaw, message.input.pitch);
          }
          break;
        }
        // Reject movement from dead players (prevents ghost position updates
        // while the respawn timer runs) and spectators (no world presence)
        if (message.input && typeof message.input === 'object'
          && !player.isDead && !player.isSpectating && !this.jeepOf(playerId)) {
          const heldBefore = player.equipment;
          const pos = message.input.position;
          if (isVec3(pos) && [...this.jeeps.values()].some(jeep => {
            const spec = vehicleSpec(jeep.kind);
            return Math.abs(pos.y - jeep.position.y) < spec.height &&
              Math.hypot(pos.x - jeep.position.x, pos.z - jeep.position.z) < Math.hypot(spec.halfWidth, spec.halfLength) + 0.45;
          })) {
            const { position: _blocked, ...input } = message.input;
            player.applyInput(input);
          } else player.applyInput(message.input);
          // A swap refills the pouch for the new gun, and the client keeps no
          // pouch of its own: without this its HUD and reload check go stale.
          if (player.equipment !== heldBefore) {
            this.sendToPlayer(playerId, { type: 'playerUpdated', playerId, state: this.wireStateOf(player) });
          }
        }
        break;
      }

      case 'buildJeep':
        this.buildJeep(playerId);
        break;
      case 'buildVehicle':
        this.buildVehicle(playerId, message.kind as VehicleKind);
        break;
      case 'scuttleJeep':
        this.scuttleJeep(playerId, message.vehicleId);
        break;
      case 'placeEmplacement':
        this.placeEmplacement(playerId, message.kind, message.position, message.yaw, message.slot);
        break;
      case 'previewEmplacement':
        this.previewEmplacement(playerId, message.kind, message.position, message.yaw, message.slot);
        break;
      case 'craftBlueprint':
        this.craftBlueprint(playerId, message.kind, message.slot);
        break;
      case 'returnBlueprint':
        this.returnBlueprint(playerId, message.slot);
        break;
      case 'mountEmplacement':
        this.mountEmplacement(playerId, message.emplacementId);
        break;
      case 'dismantleEmplacement':
        this.dismantleEmplacement(playerId, message.emplacementId);
        break;
      case 'cancelDismantle':
        this.cancelDismantle(playerId);
        break;

      case 'dismountEmplacement':
        this.dismountEmplacement(playerId);
        break;
      case 'fireEmplacement':
        this.fireEmplacement(playerId, message.target);
        break;
      case 'enterJeep':
        this.enterJeep(playerId, message.vehicleId);
        break;
      case 'exitJeep':
        this.exitJeep(playerId);
        break;
      case 'driveJeep': {
        const jeep = this.driverJeep(playerId);
        if (!jeep || player.isDead || player.isSpectating || typeof message.throttle !== 'number' || !Number.isFinite(message.throttle) || typeof message.steering !== 'number' || !Number.isFinite(message.steering) || typeof message.brake !== 'boolean') break;
        jeep.throttle = Math.max(-1, Math.min(1, message.throttle));
        jeep.steering = Math.max(-1, Math.min(1, message.steering));
        jeep.brake = message.brake;
        jeep.lastInput = this.world.serverTime;
        jeep.idleSince = this.world.serverTime;
        break;
      }
      case 'fireVehicle':
        if (message.weapon === 'cannon' || message.weapon === 'mg') this.fireVehicle(playerId, message.weapon);
        break;
      case 'shoot':
        if (!isVec3(message.origin) || !isVec3(message.direction)) break;
        this.handleShoot(playerId, message.origin, message.direction, message.targetId, message.isHeadshot, message.latencyMs);
        break;

      case 'throwGrenade':
        this.handleThrowGrenade(playerId);
        break;

      case 'useTool':
        if (!isVec3(message.target)) break;
        this.handleUseTool(playerId, message.tool, message.target);
        break;

      case 'build':
        if (!isVec3(message.position)) break;
        this.handleBuild(playerId, message.position);
        break;

      case 'depositWorkshop':
        this.depositWorkshop(playerId, message.team);
        break;

      case 'useSupplyCrate':
        this.useSupplyCrate(playerId, message.emplacementId, message.action);
        break;

      case 'craftAmmo':
        this.craftAmmo(playerId);
        break;

      case 'craftShellPack':
        this.craftShellPack(playerId);
        break;

      case 'loadShellPack':
        this.loadShellPack(playerId, message.emplacementId);
        break;

      case 'reload':
        if (!this.driverJeep(playerId) && player.startReload()) {
          this.broadcast({
            type: 'playerUpdated',
            playerId,
            state: player.getState(),
          });
        }
        break;

      case 'pickupFlag':
        this.handleFlagPickup(playerId);
        break;

      case 'captureFlag':
        this.handleFlagCapture(playerId);
        break;

      case 'toggleSpectator':
        // A dead body must wait for its respawn timer. Entering spectator mode
        // and leaving again used to respawn it immediately, skipping the clock.
        if (player.isDead && !player.isSpectating) break;
        // A spectator is frozen out of play, so a flag they were carrying would
        // be stranded on a non-moving player forever — drop it first.
                  if (!player.isSpectating) {
            this.dropCarriedFlag(playerId);
            this.exitJeep(playerId, true);
            // A spectator's body no longer moves, so a seat it held would stay
            // occupied (and unmannable by teammates) for the rest of the round.
            this.dismountEmplacement(playerId, true);
            player.isSpectating = true;
            // Spectating is a dev tool, not a way to sit invulnerable in the
            // world: the body dies where it stands and a bot takes its slot.
            this.killBodyIntoSpectator(player);
          } else {
            player.isSpectating = false;
            this.returnFromSpectator(player);
          }
        this.broadcast({
          type: 'spectatorToggled',
          playerId,
          isSpectating: player.isSpectating,
          // Sent only when leaving early leaves the body dead, so the client
          // can show the wait that is still left on the death screen.
          respawnSecondsRemaining: !player.isSpectating && this.respawnTimers.has(playerId)
            ? this.respawnTimers.get(playerId)
            : undefined,
        });
        log.info(`player ${playerId} ${player.isSpectating ? 'entered' : 'exited'} spectator mode`);
        break;

      case 'footstep': {
        // Cosmetic but still client-controlled: clamp so a crafted frame cannot
        // broadcast NaN or an ear-splitting volume to everyone else.
        const volume = Number(message.volume);
        const pitch = Number(message.pitch);
        if (!Number.isFinite(volume) || !Number.isFinite(pitch)) break;
        const walker = this.players.get(playerId);
        // Old clients can still send the legacy footstep message; a dead body,
        // a spectator or a seated gunner is not walking.
        if (!walker || walker.isDead || walker.isSpectating || this.jeepOf(playerId) || this.gunnerEmplacement(playerId)) break;
        this.broadcastExcept(playerId, {
          type: 'footstep',
          playerId,
          // The walker's spot lets listeners pan and fade the step.
          position: { x: walker.position.x, y: walker.position.y, z: walker.position.z },
          volume: Math.min(1, Math.max(0, volume)),
          pitch: Math.min(2, Math.max(0.5, pitch)),
        });
        break;
      }

      case 'requestRespawn':
        // Server-authoritative safe spawn. The client fires this right after
        // joining so the player materializes at a terrain-checked team spawn
        // instead of a stale (or hostile) client-reported position that could
        // place them inside enemy lines/terrain where hazards kill them on
        // the very first tick ("instant elimination on join" bug).
        {
          // A spectator's body stays dead until they leave spectator mode,
          // which respawns it explicitly.
          if (player.isSpectating) break;
          if (!player.isDead) {
            // A live driver's position belongs to the jeep: a stale seat
            // position must never read as a fall.
            if (this.jeepOf(playerId)) break;
            // The client dies the moment it falls out of the world, and
            // `applyInput` refuses that spot as movement, so the request is the
            // only place the server can see it. Re-asserting the last legal
            // position instead revived the player on the map-edge lip they fell
            // from, and they fell again every six seconds. Terrain is solid down
            // to WORLD_FLOOR_Y, so a miner at the bedrock is not a fall, and a
            // request without a position keeps the old behaviour.
            const reported = isVec3(message.position) ? message.position : null;
            if (reported && (isOutOfWorld(reported) || reported.y < WORLD_FLOOR_Y)) {
              player.hp = 0;
              player.isDead = true;
              this.handlePlayerDeath(playerId);
              this.broadcast({ type: 'playerDied', playerId });
              this.broadcast({ type: 'playerUpdated', playerId, state: this.wireStateOf(player) });
              this.respawnTimers.set(playerId, this.respawnSeconds);
              log.info(`player ${playerId} fell out of the world — respawning at base`);
              break;
            }
            // Already alive on real ground: the server owns this player's
            // position. Re-assert it so a client that wrongly believes it died
            // recovers, but never teleport a live player back to
            // spawn — that was a free full-heal + escape (and let a flag
            // carrier teleport home with the enemy flag).
            this.broadcast({
              type: 'playerRespawned',
              playerId,
              position: { ...player.position },
            });
            this.broadcast({
              type: 'playerUpdated',
              playerId,
              state: player.getState(),
            });
            log.info(`player ${playerId} requested respawn while alive — re-asserted position`);
            break;
          }

          // The 4 s death timer is the respawn clock. The client asks for a
          // respawn on its first dead frame (its liveness net), and honouring
          // that request here made every death an instant respawn, whatever the
          // match or server. A pending timer means the tick will respawn at the
          // right moment; a request with no timer left is still honoured, so a
          // lost playerRespawned event cannot strand a body.
          if (this.respawnTimers.has(playerId)) break;

          // Dead: drop anything they were carrying at the death spot first.
          this.dropCarriedFlag(playerId);

          const spawnPos = this.getSpawnPosition(player.team);
          player.respawn(spawnPos);
          this.grantSpawnProtection(playerId);
          this.sendGrenadeState(player);
          // Clear any pending respawn timer so the scheduled respawn doesn't
          // fire redundantly on top of this one.
          this.respawnTimers.delete(playerId);
          this.inventories.set(playerId, ServerGame.respawnBlocks());
          this.resetResources(playerId);
          this.broadcast({
            type: 'playerRespawned',
            playerId,
            position: spawnPos,
          });
          this.sendToPlayer(playerId, {
            type: 'inventoryUpdated',
            inventory: ServerGame.respawnBlocks(),
          });
          this.broadcast({
            type: 'playerUpdated',
            playerId,
            state: player.getState(),
          });
          log.info(`player ${playerId} requested respawn at safe spawn`);
        }
        break;

      case 'ping': {
        // Echo only a short scalar timestamp. An arbitrary object would be
        // serialised again on every frame or make JSON.stringify throw.
        const rawT: unknown = message.t;
        if (typeof rawT === 'number' && Number.isFinite(rawT)) {
          this.sendToPlayer(playerId, { type: 'pong', t: rawT });
        }
        break;
      }

      case 'latencyProbeReply': {
        // The host's own probe came back: the elapsed time is this player's
        // round trip, independent of the client's clock or honesty.
        const sentAt = Number(message.t);
        if (!Number.isFinite(sentAt)) break;
        const rtt = Math.round(Date.now() - sentAt);
        if (rtt < 0 || rtt > 5000) break;
        this.latencyByPlayer.set(playerId, Math.max(1, rtt));
        this.latencySeenAt.set(playerId, Date.now());
        this.broadcastPings();
        break;
      }

      case 'disconnect': {
        // Remove the body first, then release the transport. Leaving the
        // socket or SSE stream open kept its server-side slot occupied until
        // the client happened to close the connection.
        const conn = this.connections.get(playerId);
        this.removePlayer(playerId);
        try { conn?.close?.(1000, 'disconnect'); } catch { /* already gone */ }
        break;
      }
    }
  }

  /** Test the server's aim ray against one target's body. Headshot is
   *  decided here from the hit point, never from the client's flag. */
  private playerRayHit(
    origin: Position, aim: Position, feet: Position, maxDist: number,
  ): { along: number; distance: number; isHeadshot: boolean } | null {
    const dx = feet.x - origin.x;
    const dy = feet.y + 1.0 - origin.y;
    const dz = feet.z - origin.z;
    const along = dx * aim.x + dy * aim.y + dz * aim.z;
    if (!(along > 0) || along >= maxDist + LOS_TOLERANCE) return null;
    const px = origin.x + aim.x * along - feet.x;
    const py = origin.y + aim.y * along - feet.y;
    const pz = origin.z + aim.z * along - feet.z;
    if (Math.hypot(px, pz) >= 0.85 || py < -0.3 || py > 2.3) return null;
    return {
      along,
      distance: Math.hypot(dx, dy, dz),
      isHeadshot: py >= 1.45,
    };
  }

  private handleShoot(playerId: string, origin: Position, direction: Position, clientTargetId?: string, clientIsHeadshot?: boolean, clientLatencyMs?: number): void {
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating || this.roundPhase !== 'live' || !this.isRosterBody(playerId, player) || this.driverJeep(playerId)) return;
    // A mounted gunner owns only the emplacement gun: personal weapons, tools
    // and building stay locked until they step out.
    if (this.gunnerEmplacement(playerId)) return;
    // Tank crew weapons live on the vehicle; a personal rifle must never fire
    // from either seat.
    if (this.jeepOf(playerId)?.jeep.kind === 'tank') return;

    // Direction is client-supplied, but the ray starts at the server's eye.
    // A crafted origin a few metres ahead of the body used to raycast through
    // cover. The client origin is still distance-checked for sanity, then
    // ignored for every geometric test below.
    const eyeOffset = 1.6;
    const originDx = origin.x - player.position.x;
    const originDz = origin.z - player.position.z;
    const originDy = origin.y - (player.position.y + eyeOffset);
    if (Math.hypot(originDx, originDz) > 4.0 || Math.abs(originDy) > 2.5) return;
    const dirLength = Math.hypot(direction.x, direction.y, direction.z);
    if (!(dirLength > 0.9 && dirLength < 1.1)) return;
    const aim = { x: direction.x / dirLength, y: direction.y / dirLength, z: direction.z / dirLength };
    const rayOrigin = { x: player.position.x, y: player.position.y + eyeOffset, z: player.position.z };
    // Lag compensation: a shooter aims at the picture they were sent, which is
    // half a round trip plus the client's smoothing behind the server, so the
    // hit test uses where each enemy stood back then. Damage still lands on the
    // live body, and terrain/vehicles are tested where they are now.
    const rewind = this.shotRewindSeconds(playerId, clientLatencyMs);

    const now = Date.now() / 1000;
    const weapon = WEAPONS[player.equipment as 'rifle' | 'smg'];
    if (!weapon) return;

    // Check magazine state. Finish a reload whose timer elapsed since the last
    // 20 Hz tick first, so a shot sent at the end of the reload bar is not
    // rejected while the server is waiting for its next update.
    player.updateReload();
    if (player.isReloading) return;

    // Rate limit BEFORE consuming ammo: a shot rejected here must not cost a
    // round (spamming the trigger under lag used to silently drain magazines).
    const lastTime = this.lastShootTime.get(playerId) || 0;
    // Tolerance is for network jitter only. It used to be 25%, which let a
    // modified client fire a full 33% faster than the weapon's real fire rate.
    if (now - lastTime < weapon.fireRate * 0.9) return;
    if (!player.useAmmo()) return; // false when the magazine is empty

    this.lastShootTime.set(playerId, now);
    // Shooting gives up your spawn shield (never an attack shield).
    this.clearSpawnProtection(playerId);
    
    // Set shooting state for sound effects. The game loop clears this flag
    // after ~100ms (see update()), so no per-shot timer is needed here.
    player.isShooting = true;
    
    // Broadcast updated magazine state
    this.broadcast({
      type: 'playerUpdated',
      playerId,
      state: player.getState(),
    });

    // Broadcast shot event to all other players for tracers, flash and sound
    this.broadcastExcept(playerId, {
      type: 'playerShot',
      playerId,
      origin: rayOrigin,
      direction: aim,
      weapon: player.equipment,
    });

    // Raycast to find terrain hit distance (extended battlefield bullet range)
    const hit = this.world.raycast(rayOrigin, aim, 350);
    const maxDist = hit ? hit.distance : 350;
    const vehicleHit = this.hitJeep(rayOrigin, aim, maxDist, player.team);
    const structureHit = this.hitEmplacement(rayOrigin, aim, maxDist, player.team);

    // Suppression awareness: enemies within ~2m of the bullet's path were
    // nearly hit — bot victims react by seeking/digging cover ("pinned down").
    if (player.team !== undefined) {
      const rayLen = maxDist;
      for (const [tid, tgt] of this.players) {
        if (tid === playerId || tgt.isDead || tgt.isSpectating || tgt.team === player.team) continue;
        if (!(tgt instanceof ServerBot) || !this.isRosterBody(tid, tgt)) continue;
        const tx = tgt.position.x - rayOrigin.x;
        const ty = tgt.position.y + 1.0 - rayOrigin.y;
        const tz = tgt.position.z - rayOrigin.z;
        const dot = tx * aim.x + ty * aim.y + tz * aim.z;
        if (dot <= 0 || dot > rayLen) continue;
        const px = rayOrigin.x + aim.x * dot - tgt.position.x;
        const py = rayOrigin.y + aim.y * dot - (tgt.position.y + 1.0);
        const pz = rayOrigin.z + aim.z * dot - tgt.position.z;
        if (Math.hypot(px, py, pz) < 2.0) {
          tgt.noteIncoming(this.world.serverTime);
        }
      }
    }

    let confirmedTarget: { id: string; player: ServerPlayer; isHeadshot: boolean; distance: number } | null = null;

    // 1. First priority: validate a client-reported target against the same
    // body ray as every other hit. The old check only asked whether the enemy
    // was somewhere in front along the ray, so a shot aimed 45 degrees away
    // still hit, and the client's headshot flag was trusted outright.
    if (clientTargetId && clientTargetId !== playerId) {
      const target = this.players.get(clientTargetId);
      if (target && this.isRosterBody(target.id, target)
        && !target.isDead && !target.isSpectating && target.team !== player.team) {
        const seen = this.rewoundPosition(target.id, rewind) ?? target.position;
        const candidateHit = this.playerRayHit(rayOrigin, aim, seen, maxDist);
        if (candidateHit) {
          // A claimed target is only valid when no other enemy is closer on
          // the same ray; otherwise a client could name a body behind cover.
          let blockedByCloser = false;
          for (const [otherId, other] of this.players) {
            if (otherId === playerId || otherId === clientTargetId || other.isDead || other.isSpectating) continue;
            if (!this.isRosterBody(otherId, other) || other.team === player.team) continue;
            const otherSeen = this.rewoundPosition(otherId, rewind) ?? other.position;
            const otherHit = this.playerRayHit(rayOrigin, aim, otherSeen, maxDist);
            if (otherHit && otherHit.along < candidateHit.along) { blockedByCloser = true; break; }
          }
          if (!blockedByCloser) {
            confirmedTarget = {
              id: clientTargetId,
              player: target,
              isHeadshot: candidateHit.isHeadshot,
              distance: candidateHit.distance,
            };
          }
        }
      }
    }

    // 2. Second priority / fallback: the same ray test against every enemy.
    if (!confirmedTarget) {
      let closestAlong = maxDist + LOS_TOLERANCE;

      for (const [targetId, target] of this.players) {
        if (targetId === playerId || target.isDead || target.isSpectating) continue;
        if (!this.isRosterBody(targetId, target)) continue;
        if (target.team === player.team) continue; // No friendly fire

        const seen = this.rewoundPosition(targetId, rewind) ?? target.position;
        const rayHit = this.playerRayHit(rayOrigin, aim, seen, maxDist);
        if (rayHit && rayHit.along < closestAlong) {
          confirmedTarget = {
            id: targetId,
            player: target,
            isHeadshot: rayHit.isHeadshot,
            distance: rayHit.distance,
          };
          closestAlong = rayHit.along;
        }
      }
    }

    if (vehicleHit && (!confirmedTarget || vehicleHit.distance < confirmedTarget.distance)) {
      this.damageJeep(vehicleHit.jeep, jeepRoundDamage(weapon), playerId);
      return;
    }

    if (structureHit && (!confirmedTarget || structureHit.distance < confirmedTarget.distance)) {
      this.damageEmplacement(structureHit.emplacement.id, weaponDamage(weapon, false, structureHit.distance));
      return;
    }

    if (confirmedTarget) {
      // A round that resolves against a tank crew member still belongs to the
      // hull, never to the body behind the armour.
      const crewedTank = this.jeepOf(confirmedTarget.id)?.jeep;
      if (crewedTank?.kind === 'tank') {
        this.damageJeep(crewedTank, jeepRoundDamage(weapon), playerId, 'smallArms');
        return;
      }
      const damage = weaponDamage(weapon, confirmedTarget.isHeadshot, confirmedTarget.distance);
      const target = confirmedTarget.player;
      const targetId = confirmedTarget.id;

      // Spawn shield or carrier escape window: the round lands on nothing.
      // Returning here also skips the hit marker and every death/score path, so
      // the shield cannot leak kills.
      if (this.isSpawnProtected(targetId) || this.isCarrierEscaped(targetId)) return;

      target.takeDamage(damage);
      this.noteDamaged(targetId);

      // Threat memory: bot victims hunt back toward whoever shot them
      if (target instanceof ServerBot) {
        target.noteHitBy(playerId, this.world.serverTime);
      }

      // Notify attacker of confirmed hit
      this.sendToPlayer(playerId, {
        type: 'hitConfirmed',
        targetId,
        damage,
        isHeadshot: confirmedTarget.isHeadshot,
      });

      // Notify victim and everyone of damage
      this.broadcast({
        type: 'playerDamaged',
        playerId: targetId,
        damage,
        attackerId: playerId,
      });

      // Broadcast updated target state (HP sync)
      this.broadcast({
        type: 'playerUpdated',
        playerId: targetId,
        state: target.getState(),
      });

      if (target.isDead) {
        this.auditDeath(target, playerId, player.equipment, confirmedTarget.isHeadshot);
        // Handle flag drop
        this.handlePlayerDeath(targetId);

        if (player.team === 'red') {
          this.addTeamScore('red');
        } else {
          this.addTeamScore('blue');
        }
        this.getStats(playerId).kills++;
        this.broadcastStats();
        this.broadcast({
          type: 'playerDied',
          playerId: targetId,
          killerId: playerId,
          weapon: player.equipment,
          isHeadshot: confirmedTarget.isHeadshot,
        });

        // Respawn after 4s via the game loop tick (no setTimeout: survives
        // connection churn and dead players can't ghost-update meanwhile)
        this.respawnTimers.set(targetId, this.respawnSeconds);
      }

      return;
    }

    // Hit voxel (if bullet hit block and didn't hit player first)
    if (hit && hit.voxelPos) {
      const { x, y, z } = hit.voxelPos;
      const destroyed = this.world.damageVoxel(x, y, z, VOXEL_SHOT_DAMAGE);
      
      if (destroyed) {
        const voxel = this.world.getVoxel(x, y, z);
        this.broadcast({
          type: 'voxelChanged',
          change: {
            x,
            y,
            z,
            type: voxel ? voxel.type : VOXEL_AIR,
            durability: voxel ? voxel.durability : 0,
          },
        });
        
        // Check for collapse
        this.collapseAndBroadcast(x, y, z);
      } else {
        const voxel = this.world.getVoxel(x, y, z);
        if (voxel) {
          this.broadcast({
            type: 'voxelChanged',
            change: {
              x,
              y,
              z,
              type: voxel.type,
              durability: voxel.durability,
            },
          });
        }
      }
    }
  }

  private handleUseTool(playerId: string, tool: 'pickaxe' | 'spade', target: Position): void {
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating || this.roundPhase !== 'live' || this.jeepOf(playerId) || this.gunnerEmplacement(playerId)) return;

    if ((tool !== 'pickaxe' && tool !== 'spade') || player.equipment !== tool) return;
    const { x, y, z } = target;
    if (![x, y, z].every(Number.isInteger) || isWorkshopProtectedCell(x, z)) return;
    const eye = { x: player.position.x, y: player.position.y + 1.45, z: player.position.z };
    const dx = x - eye.x, dy = y - eye.y, dz = z - eye.z;
    const distance = Math.hypot(dx, dy, dz);
    if (distance > 6 || distance < 0.01) return;
    const hit = this.world.raycast(eye, { x: dx / distance, y: dy / distance, z: dz / distance }, distance + 0.9);
    if (!hit || hit.voxelPos.x !== x || hit.voxelPos.y !== y || hit.voxelPos.z !== z) return;

    const now = Date.now() / 1000;
    const toolData = TOOLS[tool];
    
    const lastTime = this.lastToolTime.get(playerId) || 0;
    if (now - lastTime < toolData.cooldown * 0.75) return;
    
    this.lastToolTime.set(playerId, now);

    const original = this.world.getVoxel(x, y, z);
    if (!original) return;
    const destroyed = this.world.damageVoxel(x, y, z, toolData.damage);
    
    if (destroyed) {
      if (toolData.harvests) {
        // Only natural terrain is bankable. A recovered build block goes back
        // to the free build stack: banking one placed from that stack would
        // turn a free respawn grant into team stock without any mining.
        if (original.type === VOXEL_BUILT) {
          const inventory = (this.inventories.get(playerId) ?? 0) + 1;
          this.inventories.set(playerId, inventory);
          this.sendToPlayer(playerId, { type: 'inventoryUpdated', inventory });
        } else {
          const depositable = (this.depositableBlocks.get(playerId) ?? 0) + 1;
          this.depositableBlocks.set(playerId, depositable);
          this.sendToPlayer(playerId, { type: 'resourcesUpdated', depositable });
        }
      }
      
      const voxel = this.world.getVoxel(x, y, z);
      // `by` names the miner: their own client drops a chip for the block,
      // everyone else draws nothing for digging.
      this.broadcast({
        type: 'voxelChanged',
        change: {
          x,
          y,
          z,
          type: voxel ? voxel.type : VOXEL_AIR,
          durability: voxel ? voxel.durability : 0,
          by: playerId,
        },
      });
      
      // A tool takes the cell it struck. Whatever that cell was holding up is
      // unsupported now and comes down with it (below, once the spade's trench
      // is dug as well): a tunnel keeps its walls because its ceiling still
      // reaches the ground within reach, not because tools are exempt from
      // gravity. Only the dug cell itself is silent for the digger.
    } else {
      const voxel = this.world.getVoxel(x, y, z);
      if (voxel) {
        this.broadcast({
          type: 'voxelChanged',
          change: {
            x,
            y,
            z,
            type: voxel.type,
            durability: voxel.durability,
            by: playerId,
          },
        });
      }
    }

    // The spade is the trenching tool: the cell under the one dug goes with it,
    // exactly as the offline path digs it. The pickaxe is the gathering tool and
    // takes only the cell it hit — the trench never applies to it.
    if (tool === 'spade' && !isWorkshopProtectedCell(x, z)) {
      const belowY = y - 1;
      const broke = this.world.damageVoxel(x, belowY, z, toolData.damage);
      const below = this.world.getVoxel(x, belowY, z);
      if (below && below.type !== VOXEL_AIR) {
        // Cracked but not through: the same partial-durability echo as above.
        this.broadcast({
          type: 'voxelChanged',
          change: { x, y: belowY, z, type: below.type, durability: below.durability, by: playerId },
        });
      } else if (broke) {
        this.broadcast({
          type: 'voxelChanged',
          change: { x, y: belowY, z, type: VOXEL_AIR, durability: 0, by: playerId },
        });
      }
    }

    // Gravity does not care which tool removed the support: anything above the
    // dug cell (or above the spade's trench) that can no longer reach the ground
    // falls now, and every client sees it fall.
    if (destroyed) {
      this.collapseAndBroadcast(x, y, z);
      if (tool === 'spade') this.collapseAndBroadcast(x, y - 1, z);
    }
  }

  /** The same rules as before, but each refusal is named: a player who clicks a
   *  spot and watches nothing happen gets told which rule stopped it instead of
   *  having to guess. Bots still use the boolean wrapper below. */
  private buildVerdict(x: number, y: number, z: number): { ok: true } | { ok: false; reason: string } {
    if (isWorkshopProtectedCell(x, z)) return { ok: false, reason: 'That is the workshop pad' };
    if (this.world.isSolid(x, y, z)) return { ok: false, reason: 'That spot is already filled' };
    if (!this.world.canBuild(x, y, z)) {
      return {
        ok: false,
        reason: y > GROUND_LEVEL + MAX_BUILD_UP
          ? 'Too high to build here'
          : 'It must touch a block or the ground',
      };
    }
    for (const jeep of this.jeeps.values()) {
      const spec = vehicleSpec(jeep.kind);
      if (Math.abs(y - jeep.position.y) < spec.height + 0.5 &&
        Math.hypot(x - jeep.position.x, z - jeep.position.z) < Math.hypot(spec.halfWidth, spec.halfLength) + 0.71) {
        return { ok: false, reason: 'A vehicle is in the way' };
      }
    }
    for (const [id, player] of this.players) {
      if (!this.isRosterBody(id, player) || player.isDead || player.isSpectating) continue;
      const pr = 0.45;
      const ph = 1.9;
      if (
        player.position.x + pr > x && player.position.x - pr < x + 1 &&
        player.position.y + ph > y && player.position.y < y + 1 &&
        player.position.z + pr > z && player.position.z - pr < z + 1
      ) {
        return { ok: false, reason: 'Someone is standing there' };
      }
    }
    return { ok: true };
  }

  private canBuildAt(x: number, y: number, z: number): boolean {
    return this.buildVerdict(x, y, z).ok;
  }

  /** Tell a player why a block placement was refused, at most once a second. */
  private buildRefusal(playerId: string, reason: string): void {
    const now = this.world.serverTime;
    if (now - (this.buildRefusalAt.get(playerId) ?? -10) < 1) return;
    this.buildRefusalAt.set(playerId, now);
    this.emplacementMessage(playerId, reason);
  }

  private handleBuild(playerId: string, position: Position): void {
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating || this.roundPhase !== 'live' || this.jeepOf(playerId) || this.gunnerEmplacement(playerId)) return;

    const inventory = this.inventories.get(playerId) ?? 0;
    const depositable = this.depositableBlocks.get(playerId) ?? 0;
    if (inventory + depositable <= 0) return this.buildRefusal(playerId, 'You have no blocks — mine some first');

    const { x, y, z } = position;

    // Reach check: the placement coordinate is client-supplied, so without this
    // a modified client could build anywhere on the map (e.g. sealing a flag
    // stand or a spawn from a distance).
    const reach = Math.hypot(
      x + 0.5 - player.position.x,
      y + 0.5 - (player.position.y + 1.0),
      z + 0.5 - player.position.z,
    );
    if (reach > this.BUILD_REACH) return this.buildRefusal(playerId, 'Too far away — walk closer');

    const verdict = this.buildVerdict(x, y, z);
    if (!verdict.ok) return this.buildRefusal(playerId, verdict.reason);

    this.world.setVoxel(x, y, z, VOXEL_BUILT, VOXEL_MAX_DURABILITY);
    if (inventory > 0) {
      this.inventories.set(playerId, inventory - 1);
      this.sendToPlayer(playerId, { type: 'inventoryUpdated', inventory: inventory - 1 });
    } else {
      this.depositableBlocks.set(playerId, depositable - 1);
      this.sendToPlayer(playerId, { type: 'resourcesUpdated', depositable: depositable - 1 });
    }

    this.broadcast({
      type: 'voxelChanged',
      change: {
        x,
        y,
        z,
        type: VOXEL_BUILT,
        durability: VOXEL_MAX_DURABILITY,
      },
    });
  }

  /** True when a body stands on the floor of a flag stand, not under or over it. */
  private isOnFlagGround(player: ServerPlayer, stand: { x: number; z: number }): boolean {
    const groundY = this.world.getGroundHeight(stand.x, stand.z);
    return Math.abs(player.position.y - groundY) <= FLAG_BASE_GROUND_TOLERANCE;
  }

  private handleFlagPickup(playerId: string): void {
    if (this.roundPhase !== 'live') return; // no objective play between rounds
    const player = this.players.get(playerId);
    if (!player || !this.isRosterBody(playerId, player) || player.isDead || player.isSpectating || this.jeepOf(playerId)) return;

    // Check if player is already carrying a flag
    if (this.blueFlagCarrier === playerId || this.redFlagCarrier === playerId) {
      return;
    }

    // Check if player is near enemy flag at base. The flag stands on the base
    // floor: a body far above or below it cannot reach it. This must not block
    // dropped flags, which can lie on ground of any height.
    const enemyFlagPos = player.team === 'blue' ? this.RED_FLAG_POS : this.BLUE_FLAG_POS;
    const atBaseFlag = Math.hypot(player.position.x - enemyFlagPos.x, player.position.z - enemyFlagPos.z) < this.CAPTURE_DISTANCE
      && this.isOnFlagGround(player, enemyFlagPos);
    if (atBaseFlag) {
      // Check if flag is at base
      if (player.team === 'blue' && this.redFlagAtBase) {
        this.redFlagAtBase = false;
        this.redFlagCarrier = playerId;
        player.carryingFlag = true;
        this.beginCarry(player.team, playerId, player.position);
        this.grantCarrierEscape(playerId);
        this.flagTouches.blue++;
        log.info(`RED flag picked up by ${playerId}`);
        
        this.broadcast({
          type: 'flagPickedUp',
          playerId: playerId,
          flagTeam: 'red',
        });
      } else if (player.team === 'red' && this.blueFlagAtBase) {
        this.blueFlagAtBase = false;
        this.blueFlagCarrier = playerId;
        player.carryingFlag = true;
        this.beginCarry(player.team, playerId, player.position);
        this.grantCarrierEscape(playerId);
        this.flagTouches.red++;
        log.info(`BLUE flag picked up by ${playerId}`);
        
        this.broadcast({
          type: 'flagPickedUp',
          playerId: playerId,
          flagTeam: 'blue',
        });
      }
    }

    // A base pickup ends this call. Without the early return the dropped-flag
    // loop below could consume a second flag entry in the same tick (silently
    // deleting it from every client's view) and overwrite the carrier id.
    if (player.carryingFlag) return;

    // Check if player is near dropped flags
    const enemyFlagTeam = player.team === 'blue' ? 'red' : 'blue';
    for (let i = this.droppedFlags.length - 1; i >= 0; i--) {
      const droppedFlag = this.droppedFlags[i];
      const dx = player.position.x - droppedFlag.position.x;
      const dz = player.position.z - droppedFlag.position.z;
      const distance = Math.sqrt(dx * dx + dz * dz);
      const inReach = Math.abs(player.position.y - droppedFlag.position.y) <= FLAG_DROPPED_GROUND_TOLERANCE;

      if (inReach && distance < this.CAPTURE_DISTANCE) {
        if (droppedFlag.team === enemyFlagTeam) {
          // Pick up dropped enemy flag. A recovered enemy flag is still a steal:
          // it counts toward the touch tiebreak even though it was not at base.
          this.droppedFlags.splice(i, 1);
          this.flagTouches[player.team]++;
          
          if (enemyFlagTeam === 'red') {
            this.redFlagCarrier = playerId;
          } else {
            this.blueFlagCarrier = playerId;
          }
          player.carryingFlag = true;
          this.beginCarry(player.team, playerId, player.position);
          this.grantCarrierEscape(playerId);
          
          this.broadcast({
            type: 'flagPickedUp',
            playerId: playerId,
            flagTeam: enemyFlagTeam,
          });
        } else if (droppedFlag.team === player.team) {
          // Return friendly dropped flag to base: a defensive recovery that
          // breaks a touch tie when neither side converted a steal.
          this.droppedFlags.splice(i, 1);
          this.flagReturns[player.team]++;
          if (player.team === 'blue') {
            this.blueFlagAtBase = true;
          } else {
            this.redFlagAtBase = true;
          }
          this.broadcast({
            type: 'flagReturned',
            flagTeam: player.team,
          });
        }
      }
    }
  }

  private handleFlagCapture(playerId: string): void {
    if (this.roundPhase !== 'live') return; // clock already stopped this round
    const player = this.players.get(playerId);
    if (!player || player.isDead || player.isSpectating || this.jeepOf(playerId)) return;

    // Validation: only a LIVE player who is actually carrying the enemy flag
    // AND standing at their home base may score. This blocks malicious or
    // buggy clients from sending fake 'captureFlag' messages for instant wins.
    const carryingEnemyFlag = player.team === 'blue'
      ? this.redFlagCarrier === playerId
      : this.blueFlagCarrier === playerId;
    if (!carryingEnemyFlag) return;

    const homeBase = player.team === 'blue' ? this.BLUE_FLAG_POS : this.RED_FLAG_POS;
    if (Math.hypot(player.position.x - homeBase.x, player.position.z - homeBase.z) > this.CAPTURE_SCORE_RADIUS) return; // matches the client radius
    if (!this.isOnFlagGround(player, homeBase)) return;

    this.awardCapture(playerId, player);
  }

  /**
   * The single place a capture is scored.
   *
   * Both entry points — the automatic proximity check in `checkFlagCaptures`
   * and the client's optimistic `captureFlag` message — go through here, so the
   * score, flag state, respawn timer and the per-player `captures` tally can
   * never diverge again (the automatic path used to skip the tally entirely,
   * which is why bot captures never appeared on the scoreboard).
   */
  private awardCapture(playerId: string, player: ServerPlayer): void {
    // Close the carry before the carrier flag is cleared: this is the only place
    // a run can succeed, so its time-to-capture is recorded here.
    this.finishCarry(player.team, 'captured', player.position);
    if (player.team === 'blue') {
      this.captures.blue++;
      this.redFlagAtBase = false; // captured flag disappears while respawning
      this.redFlagCarrier = null;
      this.redFlagRespawnTimer = 8.0;
    } else {
      this.captures.red++;
      this.blueFlagAtBase = false;
      this.blueFlagCarrier = null;
      this.blueFlagRespawnTimer = 8.0;
    }
    player.carryingFlag = false;
    this.getStats(playerId).captures++;
    this.broadcastStats();
    audit.info(`flag captured by ${playerId} (${player.team}) — score blue:${this.captures.blue} red:${this.captures.red}`);

    // A capture pays the squad as well as the scoreboard, so a team that plays
    // the objective can afford its next build without a miner on the roster.
    const reward = this.creditWorkshop(player.team, CAPTURE_BLOCK_REWARD);
    this.sendToPlayer(playerId, {
      type: 'emplacementMessage',
      message: reward > 0
        ? `🚩 Capture scored · +${reward} workshop blocks`
        : '🚩 Capture scored · workshop full',
    });

    this.broadcast({
      type: 'flagCaptured',
      team: player.team,
      // The captured flag is the ENEMY flag (blue scores by carrying red home)
      flagTeam: player.team === 'blue' ? 'red' : 'blue',
      playerId,
      captures: this.captures,
    });
  }

  /**
   * Drop any flag this player is carrying onto the ground at their feet.
   *
   * Every path that takes a carrier out of play (death, disconnect, entering
   * spectator, teleport-respawn) MUST call this while the player still exists
   * in `players`. Otherwise the carrier id keeps pointing at a player who is
   * gone or frozen, no dropped-flag entry is created, and the flag can never be
   * picked up, returned or captured again — the CTF round deadlocks.
   */
  private dropCarriedFlag(playerId: string, outcome: 'died' | 'dropped' = 'dropped'): void {
    const player = this.players.get(playerId);
    if (!player || !player.carryingFlag) return;

    // One hook closes the carry for every way out of it: a death, a disconnect,
    // a spectator switch and a teleport-respawn all land here.
    this.finishCarry(player.team, outcome, player.position);
    player.carryingFlag = false;
    this.carrierEscapeUntil.delete(playerId);

    // Snap the dropped flag to solid ground so clients (and late joiners
    // reading the init snapshot) never render it floating in mid-air.
    const dropY = this.world.getGroundHeightBelow(player.position.x, player.position.y, player.position.z);
    const position = { x: player.position.x, y: dropY + 0.5, z: player.position.z };

    if (this.blueFlagCarrier === playerId) {
      this.blueFlagCarrier = null;
      this.droppedFlags.push({ position, team: 'blue', respawnTimer: 60 });
      this.broadcast({ type: 'flagDropped', position, flagTeam: 'blue', playerId });
    } else if (this.redFlagCarrier === playerId) {
      this.redFlagCarrier = null;
      this.droppedFlags.push({ position, team: 'red', respawnTimer: 60 });
      this.broadcast({ type: 'flagDropped', position, flagTeam: 'red', playerId });
    }
  }

  private handlePlayerDeath(playerId: string, countDeath = true): void {
    const player = this.players.get(playerId);
    if (!player) return;

    // Scoreboard bookkeeping: count the death (handlePlayerDeath is the single
    // choke point every kill path funnels through, so deaths can't be missed).
    // Leaving the round to spectate is not a death and passes false.
    if (countDeath) {
      this.getStats(playerId).deaths++;
      this.broadcastStats();
    }

    this.clearSpawnProtection(playerId);
    // 'died' rather than 'dropped': the carry record keeps the spot where the
    // carrier fell, which is the whole point of the death telemetry.
    this.dropCarriedFlag(playerId, 'died');
    this.exitJeep(playerId, true);
    this.dismountEmplacement(playerId, true);
  }

  /** Seconds elapsed in the current round — the clock telemetry stamps. */
  private roundElapsed(): number {
    return Math.max(0, this.roundSeconds - this.roundTimeLeft);
  }

  /** Fraction of the flag route covered at `position`: 0 at the enemy stand,
   *  1 at home. Distance-to-home over the stand-to-stand distance, so it reads
   *  the same on any map size. */
  private carryProgress(team: 'blue' | 'red', position: Position): number {
    const home = team === 'blue' ? this.BLUE_FLAG_POS : this.RED_FLAG_POS;
    const enemy = team === 'blue' ? this.RED_FLAG_POS : this.BLUE_FLAG_POS;
    const route = Math.hypot(home.x - enemy.x, home.z - enemy.z) || 1;
    const remaining = Math.hypot(home.x - position.x, home.z - position.z);
    return Math.max(0, Math.min(1, 1 - remaining / route));
  }

  /** A flag was picked up: open the carry record that placement telemetry reads. */
  private beginCarry(team: 'blue' | 'red', playerId: string, position: Position): void {
    if (this.activeCarries.has(team)) return; // one flag per team, one carrier
    const progress = this.carryProgress(team, position);
    this.activeCarries.set(team, {
      team,
      playerId,
      startedAt: this.roundElapsed(),
      endedAt: null,
      carrySeconds: null,
      startProgress: progress,
      bestProgress: progress,
      endProgress: null,
      outcome: 'carried',
      endPosition: null,
    });
  }

  /** Close the team's open carry. Called on every ending a flag run can have, so
   *  a carry is never left open across a round boundary. */
  private finishCarry(team: 'blue' | 'red', outcome: CarryOutcome, position?: Position): void {
    const carry = this.activeCarries.get(team);
    if (!carry) return;
    this.activeCarries.delete(team);
    const progress = position ? this.carryProgress(team, position) : carry.bestProgress;
    carry.outcome = outcome;
    carry.endedAt = this.roundElapsed();
    carry.carrySeconds = Math.max(0, carry.endedAt - carry.startedAt);
    carry.endProgress = progress;
    carry.bestProgress = Math.max(carry.bestProgress, progress);
    carry.endPosition = position ? { x: Math.round(position.x), z: Math.round(position.z) } : null;
    this.closedCarries.push(carry);
  }

  /** Best progress is sampled every tick: a carrier that jinks or backtracks
   *  still keeps the deepest point it reached, which is what tells "died over
   *  the halfway line" from "died twenty steps from the enemy flag". */
  private updateCarryProgress(): void {
    for (const [team, carry] of this.activeCarries) {
      const carrier = this.players.get(carry.playerId);
      if (!carrier) continue;
      carry.bestProgress = Math.max(carry.bestProgress, this.carryProgress(team, carrier.position));
    }
  }

  /** Current round's CTF evidence (finished carries plus any still running). */
  getRoundTelemetry(): RoundTelemetry {
    const carries = [...this.closedCarries, ...[...this.activeCarries.values()].map(c => ({ ...c }))];
    return {
      round: this.roundNumber,
      seconds: this.roundSeconds,
      captures: { ...this.captures },
      touches: { ...this.flagTouches },
      returns: { ...this.flagReturns },
      carries,
    };
  }

  /** One log line a round: the numbers a balance pass needs, without replaying
   *  the match. Medians, because one lucky run would skew a mean. */
  private logRoundTelemetry(telemetry: RoundTelemetry): void {
    const median = (values: number[]): number | null => {
      if (values.length === 0) return null;
      const sorted = [...values].sort((a, b) => a - b);
      return Math.round(sorted[Math.floor((sorted.length - 1) / 2)]);
    };
    const captured = telemetry.carries.filter(c => c.outcome === 'captured');
    const died = telemetry.carries.filter(c => c.outcome === 'died');
    log.info(
      `round ${telemetry.round} ctf — carries:${telemetry.carries.length} captured:${captured.length} died:${died.length} ` +
      `touches blue:${telemetry.touches.blue} red:${telemetry.touches.red} ` +
      `medianTimeToCapture:${median(captured.map(c => c.carrySeconds ?? 0))}s ` +
      `medianDeathProgress:${median(died.map(c => Math.round(c.bestProgress * 100)))}%`,
    );
  }

  update(dt: number): void {
    // Advance authoritative server clock (used for footstep throttling etc.)
    this.world.updateTime(dt);

    // Every two seconds bounce a timestamp off each human client and time the
    // answer, so every scoreboard row has a host-measured ping. Bots have no
    // network leg and are left out.
    const nowMs = Date.now();
    if (nowMs >= this.latencyProbeAt) {
      this.latencyProbeAt = nowMs + 2000;
      for (const [id, conn] of this.connections) {
        const player = this.players.get(id);
        if (!player || player instanceof ServerBot || !this.joinedPlayers.has(id)) continue;
        if (!this.isConnOpen(conn)) continue;
        this.sendToPlayer(id, { type: 'latencyProbe', t: nowMs });
      }
      this.broadcastPings();
    }

    // Round clock + phase transitions (live -> intermission -> next round)
    this.updateRound(dt);
    this.updateJeeps(dt);
    this.rebuildPlayerGrid();
    this.updateEmplacements();
    this.updateDismantles();
    this.updateShells(dt);
    this.updateGrenades(dt);
    // A manned nest turns with its gunner; 10Hz is enough to read as smooth and
    // keeps aim updates off the per-message broadcast path.
    if (this.emplacements.size > 0) {
      this.emplacementSync += dt;
      if (this.emplacementSync >= 0.1) {
        this.emplacementSync = 0;
        let manned = false;
        for (const emplacement of this.emplacements.values()) {
          if (emplacement.gunnerId) { manned = true; break; }
        }
        if (manned) this.broadcastEmplacements();
      }
    }
    // Spotting posts are HUD hints: four reports a second are enough to track
    // a running enemy, and cheap enough to send only to the owning team.
    this.spotSync += dt;
    if (this.spotSync >= 0.25) {
      this.spotSync = 0;
      this.broadcastSpotReports();
    }

    // Clear stale shooting flags once the 100ms window has elapsed.
    // Done in the game loop instead of per-shot setTimeout so state stays
    // consistent even if a socket closes mid-timeout. (lastShootTime is in seconds)
    const nowSec = Date.now() / 1000;
    for (const player of this.players.values()) {
      if (player instanceof ServerBot) continue; // bots manage their own shoot flag via botUpdate
      if (player.isShooting && nowSec - (this.lastShootTime.get(player.id) || 0) > 0.1) {
        player.isShooting = false;
      }
    }

    // Process scheduled respawns for dead networked players
    if (this.respawnTimers.size > 0) {
      for (const [playerId, timer] of this.respawnTimers) {
        const remaining = timer - dt;
        if (remaining <= 0) {
          this.respawnTimers.delete(playerId);
          const player = this.players.get(playerId);
          // A spectating body is out of the round: a timer left over from a
          // death must never put it back in the world mid-spectate.
          if (player?.isSpectating) continue;
          if (player && player.isDead) {
            const spawnPos = this.getSpawnPosition(player.team);
            player.respawn(spawnPos);
            this.grantSpawnProtection(playerId);
            this.sendGrenadeState(player);
            // Restore build inventory on respawn: the host's respawn budget
            // (SERVER_RESPAWN_BLOCKS), else the join-time value.
            this.inventories.set(playerId, ServerGame.respawnBlocks());
            this.resetResources(playerId);
            if (player instanceof ServerBot) {
              player.refillBlocks();
            }
            this.broadcast({
              type: 'playerRespawned',
              playerId,
              position: spawnPos,
            });
            this.sendToPlayer(playerId, {
              type: 'inventoryUpdated',
              inventory: ServerGame.respawnBlocks(),
            });
          }
        } else {
          this.respawnTimers.set(playerId, remaining);
        }
      }
    }

    // Update all players (humans use client-authoritative input; bots run AI)
    const botCtx = this.getBotContext();
    for (const player of this.players.values()) {
      if (player instanceof ServerBot) continue; // handled below via botUpdate
      if (!this.isRosterBody(player.id, player)) continue;
      player.update(dt, this.world);
      // A jeep or tank seat, a manned nest, a dead body and a spectator all keep
      // stale move input on the server; none of them is walking.
      if (player.isDead || player.isSpectating || this.jeepOf(player.id) || this.gunnerEmplacement(player.id)) continue;

      // Check and broadcast footstep sounds
      const footstepData = player.getFootstepData(this.world);
      if (footstepData) {
        this.broadcastExcept(player.id, {
          type: 'footstep',
          playerId: player.id,
          // The walker's spot lets listeners pan and fade the step.
          position: { x: player.position.x, y: player.position.y, z: player.position.z },
          volume: footstepData.volume,
          pitch: footstepData.pitch,
        });
      }
    }

    // Run bot AI (movement, aiming, flanking, camping, building)
    this.updateBots(botCtx);
    this.broadcastBotFootsteps(botCtx);
    // Snapshot every body for the next shot's lag compensation.
    this.recordPositions();
    
    // Update dropped flag timers
    this.updateDroppedFlags(dt);

    // Update captured flags respawn timers (flags disappear during this period)
    if (this.blueFlagRespawnTimer > 0) {
      this.blueFlagRespawnTimer -= dt;
      if (this.blueFlagRespawnTimer <= 0) {
        this.blueFlagRespawnTimer = 0;
        this.blueFlagAtBase = true;
        this.broadcast({
          type: 'flagReturned',
          flagTeam: 'blue',
        });
      }
    }
    if (this.redFlagRespawnTimer > 0) {
      this.redFlagRespawnTimer -= dt;
      if (this.redFlagRespawnTimer <= 0) {
        this.redFlagRespawnTimer = 0;
        this.redFlagAtBase = true;
        this.broadcast({
          type: 'flagReturned',
          flagTeam: 'red',
        });
      }
    }
    
    // Check for flag captures — only while a round is live, so the intermission
    // is a genuine pause in scoring even though the world keeps simulating.
    if (this.roundPhase === 'live') {
      this.checkFlagCaptures();
      this.updateCarryProgress();
    }

    // Spawn shields + out-of-combat regeneration
    this.updateHealth(dt);
    this.playerGridFresh = false;
  }
  
  private updateDroppedFlags(dt: number): void {
    for (let i = this.droppedFlags.length - 1; i >= 0; i--) {
      const droppedFlag = this.droppedFlags[i];
      droppedFlag.respawnTimer -= dt;
      
      if (droppedFlag.respawnTimer <= 0) {
        // Return flag to base
        this.droppedFlags.splice(i, 1);
        
        if (droppedFlag.team === 'blue') {
          this.blueFlagAtBase = true;
        } else {
          this.redFlagAtBase = true;
        }
        
        this.broadcast({
          type: 'flagReturned',
          flagTeam: droppedFlag.team,
        });
      }
    }
  }
  
  private checkFlagCaptures(): void {
    for (const [playerId, player] of this.players) {
      if (!this.isRosterBody(playerId, player) || player.isDead || player.isSpectating || this.jeepOf(playerId)) continue;

      if (!player.carryingFlag) {
        // Auto-check flag pickup
        this.handleFlagPickup(playerId);
      } else {
        // Same validation as the client-driven captureFlag message.
        this.handleFlagCapture(playerId);
      }

      // Check if player walks over friendly dropped flag to return it
      const friendlyTeam = player.team;
      for (let i = this.droppedFlags.length - 1; i >= 0; i--) {
        const droppedFlag = this.droppedFlags[i];
        if (droppedFlag.team === friendlyTeam) {
          const dx = player.position.x - droppedFlag.position.x;
          const dz = player.position.z - droppedFlag.position.z;
          if (Math.hypot(dx, dz) < 3.5
            && Math.abs(player.position.y - droppedFlag.position.y) <= 2.5) {
            this.droppedFlags.splice(i, 1);
            this.flagReturns[friendlyTeam]++;
            if (friendlyTeam === 'blue') this.blueFlagAtBase = true;
            else this.redFlagAtBase = true;

            this.broadcast({
              type: 'flagReturned',
              flagTeam: friendlyTeam,
            });
          }
        }
      }
    }
  }

  /** A client is told about bodies only within this many metres. The map is
   *  640 m across and fog ends at 400, so a body past this is a dot nobody can
   *  act on: its update is bytes without information. */
  static readonly INTEREST_RADIUS = INTEREST_RADIUS;
  /** Full body state every this many broadcasts, so one lost or skipped delta
   *  heals on its own. 40 broadcasts is two seconds at 20 Hz. */
  static readonly KEYFRAME_EVERY = 40;

  /** The last full state each client was sent for each body, for deltas. */
  private lastSentState = new Map<string, Map<string, PlayerState>>();
  /** Bodies currently inside each client's interest radius. */
  private visibleBodies = new Map<string, Set<string>>();
  /** Bodies already told to this client as out of range. A body that was never
   *  streamed (it came in `init` or `playerJoined` beyond the radius) still has
   *  a mesh on that client, so it needs one `playerHidden` too. */
  private hiddenBodies = new Map<string, Set<string>>();
  private stateTick = 0;

  private withinInterest(viewer: ServerPlayer, other: ServerPlayer): boolean {
    const dx = viewer.position.x - other.position.x;
    const dz = viewer.position.z - other.position.z;
    return dx * dx + dz * dz <= ServerGame.INTEREST_RADIUS * ServerGame.INTEREST_RADIUS;
  }

  private withinPoint(viewer: ServerPlayer, point: { x: number; z: number }): boolean {
    const dx = viewer.position.x - point.x;
    const dz = viewer.position.z - point.z;
    return dx * dx + dz * dz <= ServerGame.INTEREST_RADIUS * ServerGame.INTEREST_RADIUS;
  }

  /** The fields of `state` that differ from `previous`, or null when none do.
   *  Nested values (position, rotation, velocity) are compared field by field,
   *  so a body that only moved sends only its position. */
  private deltaSince(previous: PlayerState | undefined, state: PlayerState): Partial<PlayerState> | null {
    if (!previous) return state;
    let delta: Partial<PlayerState> | null = null;
    for (const key of Object.keys(state) as Array<keyof PlayerState>) {
      if (key === 'id') continue;
      const before = previous[key] as unknown;
      const after = state[key] as unknown;
      if (before === after) continue;
      if (typeof before === 'object' && before && typeof after === 'object' && after) {
        const beforeFields = before as Record<string, unknown>;
        const afterFields = after as Record<string, unknown>;
        const fields = Object.keys(afterFields);
        if (Object.keys(beforeFields).length === fields.length
          && fields.every((field) => beforeFields[field] === afterFields[field])) continue;
      }
      if (!delta) delta = {};
      (delta as Record<string, unknown>)[key as string] = after;
    }
    return delta;
  }

  /**
   * The state as one client needs it, at wire precision.
   *
   * `position` and `rotation` are rounded to 1 mm and 0.0001 rad. Nothing in the
   * match resolves anything finer (a tick moves a body 40 cm, a voxel is 1 m),
   * and every hit, pickup and capture is decided on the server's exact state;
   * the wire copy only drives the picture. Without the rounding, JSON spent ~12
   * characters per number on digits no client could use.
   *
   * `velocity` is left out: no client reads it for another body, which was ~50
   * bytes of every moving body's update.
   */
  private wireStateOf(player: ServerPlayer): PlayerState {
    return {
      id: player.id,
      name: player.name,
      position: {
        x: wireNumber(player.position.x, WIRE_LENGTH_SCALE),
        y: wireNumber(player.position.y, WIRE_LENGTH_SCALE),
        z: wireNumber(player.position.z, WIRE_LENGTH_SCALE),
      },
      rotation: {
        yaw: wireNumber(player.rotation.yaw, WIRE_ANGLE_SCALE),
        pitch: wireNumber(player.rotation.pitch, WIRE_ANGLE_SCALE),
      },
      hp: player.hp,
      team: player.team,
      isDead: player.isDead,
      equipment: player.equipment,
      isAiming: player.isAiming,
      isCrouching: player.isCrouching,
      isSprinting: player.isSprinting,
      isShooting: player.isShooting,
      currentAmmo: player.currentAmmo,
      magazineSize: player.magazineSize,
      reserveAmmo: player.reserveAmmo,
      shellPacks: player.shellPacks,
      grenades: player.grenades,
      isReloading: player.isReloading,
      aimTransition: player.isAiming ? 1 : 0,
      carryingFlag: player.carryingFlag,
      spawnProtected: player.spawnProtected,
      isBot: player.isBotFlag || undefined,
      botGoal: player instanceof ServerBot ? player.goalLabel() : undefined,
    };
  }

  /**
   * One client's tick, as the messages it would be sent: bodies inside its
   * interest radius, deltas once a full state has gone out, a `playerHidden`
   * when a body drops out of range (it is still on the roster, so the
   * scoreboard keeps its row), and a full state on every keyframe.
   *
   * `broadcastState` sends exactly this and `measure:tick` measures exactly
   * this, so the number the probe reports is the number the wire carries.
   */
  tickMessagesFor(recipientId: string, keyframe = false, states?: Map<string, PlayerState>): string[] {
    const messages: string[] = [];
    const viewer = this.players.get(recipientId);
    let sent = this.lastSentState.get(recipientId);
    if (!sent) { sent = new Map(); this.lastSentState.set(recipientId, sent); }
    let visible = this.visibleBodies.get(recipientId);
    if (!visible) { visible = new Set(); this.visibleBodies.set(recipientId, visible); }
    let hidden = this.hiddenBodies.get(recipientId);
    if (!hidden) { hidden = new Set(); this.hiddenBodies.set(recipientId, hidden); }

    for (const [playerId, player] of this.players) {
      if (playerId === recipientId) continue;
      if (!this.isRosterBody(playerId, player)) continue;
      if (viewer && !this.withinInterest(viewer, player)) {
        // Out of range: the ghost leaves the client's screen once, and its next
        // full state is sent when it comes back rather than as a delta. This is
        // `playerHidden`, not `playerLeft`: the body is still in the match, and
        // the client's roster (the Tab scoreboard) must keep its row.
        //
        // `init` and `playerJoined` carry every roster body, however far away,
        // so a body that never streamed still has a mesh on this client. Hide it
        // once here too, or it stands frozen at its spawn until it first walks
        // inside the radius.
        sent.delete(playerId);
        if (!hidden.has(playerId)) {
          hidden.add(playerId);
          messages.push(JSON.stringify({ type: 'playerHidden', playerId }));
        }
        visible.delete(playerId);
        continue;
      }
      hidden.delete(playerId);
      visible.add(playerId);
      // One state snapshot per body per tick, shared by every recipient: with
      // ten clients, rebuilding it per recipient was most of the serialising.
      const state = states?.get(playerId) ?? this.wireStateOf(player);
      const delta = keyframe ? state : this.deltaSince(sent.get(playerId), state);
      if (!delta) continue;
      sent.set(playerId, state);
      messages.push(JSON.stringify({ type: 'playerUpdated', playerId, state: delta }));
    }

    for (const playerId of [...visible]) {
      if (!this.players.has(playerId)) { visible.delete(playerId); sent.delete(playerId); }
    }
    for (const playerId of [...hidden]) {
      if (!this.players.has(playerId)) hidden.delete(playerId);
    }
    return messages;
  }

  /** One snapshot per roster body for this tick, shared by every recipient. */
  rosterStates(): Map<string, PlayerState> {
    const states = new Map<string, PlayerState>();
    for (const [playerId, player] of this.players) {
      if (this.isRosterBody(playerId, player)) states.set(playerId, this.wireStateOf(player));
    }
    return states;
  }

  broadcastState(): void {
    this.stateTick++;
    // A bot-only server (the common case, and the headless measurement runs)
    // has nobody to send to: skip building 40 state snapshots every tick.
    if (this.connections.size === 0) return;
    const keyframe = this.stateTick % ServerGame.KEYFRAME_EVERY === 0;
    const states = this.rosterStates();
    for (const [recipientId, conn] of this.connections) {
      if (!this.isConnOpen(conn)) continue;
      for (const data of this.tickMessagesFor(recipientId, keyframe, states)) conn.send(data);
    }
  }

  private getSpawnPosition(team: 'red' | 'blue'): Position {
    const zMin = team === 'blue' ? BLUE_SPAWN_Z_MIN : RED_SPAWN_Z_MIN;
    const zMax = team === 'blue' ? BLUE_SPAWN_Z_MAX : RED_SPAWN_Z_MAX;
    let bestX = (Math.random() - 0.5) * SPAWN_X_RANGE * 2;
    let bestZ = zMin + Math.random() * (zMax - zMin);
    let bestY = this.world.getGroundHeight(bestX, bestZ);

    for (let attempt = 0; attempt < 20; attempt++) {
      const x = (Math.random() - 0.5) * SPAWN_X_RANGE * 2;
      const z = zMin + Math.random() * (zMax - zMin);
      const y = this.world.getGroundHeight(x, z);
      const vx = Math.round(x);
      const vz = Math.round(z);
      if (!this.world.isSolid(vx, Math.round(y + 0.8), vz) && !this.world.isSolid(vx, Math.round(y + 1.6), vz)) {
        bestX = x;
        bestZ = z;
        bestY = y;
        break;
      }
    }
    return { x: bestX, y: bestY, z: bestZ };
  }

  private isConnOpen(conn: WebSocket | GameConnection): boolean {
    const open = 'isOpen' in conn && typeof conn.isOpen === 'function'
      ? conn.isOpen()
      : (conn as WebSocket).readyState === WebSocket.OPEN;
    if (!open) return false;
    // A peer that stops reading must not make the server queue every 20 Hz
    // state frame forever. Drop that connection when its buffer is full.
    const buffered = (conn as { bufferedAmount?: unknown }).bufferedAmount;
    if (typeof buffered === 'number' && buffered > MAX_OUTBOUND_BUFFER_BYTES) {
      try {
        const socket = conn as WebSocket;
        if (typeof socket.terminate === 'function') socket.terminate();
      } catch { /* already gone */ }
      return false;
    }
    return true;
  }

  private sendToPlayer(playerId: string, message: ServerMessage): void {
    const conn = this.connections.get(playerId);
    if (conn && this.isConnOpen(conn)) {
      conn.send(JSON.stringify(message));
    }
  }

  /** A body's own client always hears about it; other clients only when they
   *  could see it. Without this, a respawn or an equipment change anywhere on
   *  the map put a ghost back on every screen. */
  private seesBody(recipientId: string, playerId: string, point?: Position): boolean {
    if (recipientId === playerId) return true;
    const viewer = this.players.get(recipientId);
    const subject = point ?? this.players.get(playerId)?.position;
    if (!viewer || !subject) return true;
    return this.withinPoint(viewer, subject);
  }

  private broadcast(message: ServerMessage): void {
    const data = JSON.stringify(message);
    // Joins are roster events and go to every client; only the full-state
    // playerUpdated chatter is limited to the bodies a client could see.
    const bodyPoint = message.type === 'playerUpdated' ? message.state?.position : undefined;
    const bodyId = message.type === 'playerUpdated' ? message.playerId : undefined;
    if (bodyId !== undefined) {
      for (const [playerId, conn] of this.connections) {
        if (!this.isConnOpen(conn)) continue;
        if (!this.seesBody(playerId, bodyId, bodyPoint)) continue;
        conn.send(data);
      }
      return;
    }
    for (const conn of this.connections.values()) {
      if (this.isConnOpen(conn)) {
        conn.send(data);
      }
    }
  }

  private broadcastExcept(exceptPlayerId: string, message: ServerMessage): void {
    const data = JSON.stringify(message);
    const bodyPoint = message.type === 'playerUpdated' ? message.state?.position : undefined;
    const bodyId = message.type === 'playerUpdated' ? message.playerId : undefined;
    for (const [playerId, conn] of this.connections) {
      if (playerId === exceptPlayerId || !this.isConnOpen(conn)) continue;
      if (bodyId !== undefined && !this.seesBody(playerId, bodyId, bodyPoint)) continue;
      conn.send(data);
    }
  }
}

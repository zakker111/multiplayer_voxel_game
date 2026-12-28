// AI Bots for Capture The Flag
//
// Behavior model: finite state machine with personality weights.
//   ENGAGE   -> strafe & shoot visible enemies (with LOS checks)
//   FLANK    -> swing wide around the enemy before pushing in
//   CAMP     -> hold a shaded spot, pre-aim common lanes, snipe on sight
//   ADVANCE  -> push toward the objective (grab enemy flag / return own flag)
//   GRABFLAG -> head to the enemy flag and take it
//   RETURN   -> carry the flag home; jink, and drop cover behind when chased
//   ESCORT   -> screen our flag carrier: follow, engage pursuers, build cover
//   DEFEND   -> hold a prepared ring in front of our own stand and dig in
//   BUILD    -> engineer work: build a defensive structure near the objective
//   TRENCH   -> dig/wall a fighting position; plans come from a four-structure
//               pool (trench, L-trench, bunker, firing-port bunker) chosen by
//               affordability and terrain viability
//   RETREAT  -> fall back when low HP, out of ammo, or surrounded
//
// Difficulty knobs (env):
//   SERVER_BOT_COUNT  bots per team (default 20)
//   SERVER_BOT_BLOCKS building budget per bot life (default 36)
//   SERVER_BOT_HP     max HP for bots (default 130 — beefier than players)
import { ServerPlayer } from './serverPlayer';
import type { ServerWorld } from './serverWorld';
import {
  BOT_BUILD_BLOCK_SECONDS, BOT_BUILD_SIGHT_RANGE, BOT_DEFAULT_MAX_HP, BOT_EYE_HEIGHT,
  GUN_RECRUIT_RANGE, SQUAD_FOLLOW_GAP, SQUAD_FOLLOW_RADIUS,
  botShouldAbandonIdleGun, botShouldLeaveGun,
} from '../shared/botBrain';
import {
  GUN_SUPPLY_COOLDOWN_SECONDS, GUN_SUPPLY_FIGHT_RANGE, GUN_SUPPLY_RADIUS,
} from '../shared/gunSupply';
import { INBOUND_DODGE_SECONDS, INBOUND_SUPPRESS_SECONDS } from '../shared/incoming';
import {
  chooseHeading, nextFlankLeg, pitEscape, squadFlankSide, stepWallCell,
} from '../shared/botTactics';
import { BOT_STEP_UP } from '../shared/tunnel';
import { ledShellPoint, measuredVelocity } from '../shared/ballistics';
import { BOT_ACCURACY, BOT_ADAPT, BOT_GUNS, BOT_ROLE_MIX, BOT_SORTIE, BOT_TRENCH } from '../shared/tuning';
import {
  isFiringBayOffset, isHomeLineBay, naturalGroundHeight,
} from '../shared/homeLineBays';
import { botHitChance, stanceAccuracyFactor, stanceDistanceWeight } from '../shared/accuracy';

import {
  Position,
  PLAYER_SPEED,
  SPRINT_MULTIPLIER,
  WEAPONS,
  BLUE_FLAG_POS,
  RED_FLAG_POS,
  BLUE_SPAWN_Z_MAX,
  RED_SPAWN_Z_MIN,
  GROUND_LEVEL,
  WORLD_SIZE,
  CHUNK_SIZE,
  EMPLACEMENT_MOUNT_REACH,
  EMPLACEMENT_USE_REACH,
  EMPLACEMENT_GUN_HEIGHT,
  EMPLACEMENT_SHELL_GRAVITY,
  SHELL_PACK_COST,
  SHELL_PACK_ROUNDS,
  emplacementSpec,
  EMPLACEMENTS,
  isWorkshopProtectedCell,
  VOXEL_AIR,
  VOXEL_BUILT,
} from '../shared/types';

export type BotState =
  | 'ENGAGE'
  | 'FLANK'
  | 'CAMP'
  | 'ADVANCE'
  | 'GRABFLAG'
  | 'RETURN'
  | 'ESCORT'
  | 'DEFEND'
  | 'BUILD'
  | 'TRENCH'
  | 'MAN_GUN'
  | 'RETREAT';

/** States that may borrow a shell-pack errand: on the way to the fight, or a
 *  gun-crew defender holding the gun. A retreat is not the time to go
 *  shopping. */
const GUN_SUPPLY_STATES: ReadonlySet<BotState> = new Set<BotState>(['ADVANCE', 'FLANK', 'GRABFLAG', 'ESCORT', 'DEFEND']);

export interface BotTargetInfo {
  id: string;
  position: Position;
  team: 'red' | 'blue';
  isDead: boolean;
  carryingFlag: boolean;
  /** Last known ground speed, for leading a shell at a running body. */
  velocity?: Position;
  /** True while the target body is crouched: a shorter body needs a lower aim. */
  crouching?: boolean;
  /** If this target is an emplacement, the build details the bot can engage. */
  emplacement?: {
    id: string;
    kind: string;
    /** True when a gunner is seated in it (the gun is live). */
    manned: boolean;
  };
  /** True while this bot is seated in a friendly gun (squad gun crews). */
  manningGun?: boolean;
  /** Bot roster grouping, used for squad cohesion. Omitted for humans. */
  squadId?: number;
  /** The leader this bot follows, or null when it leads its own squad. */
  squadLeaderId?: string | null;
}

/** The part of a placed gun the AI needs to work it. */
export interface BotGunSeat {
  id: string;
  kind: string;
  position: Position;
  yaw: number;
  /** Facing chosen at placement; the gun may swing `arc / 2` either way. */
  baseYaw: number;
  ammo: number;
  arc: number;
  minRange: number;
  maxRange: number;
}

/** Server-owned gun hooks: every mount, aim and shot is re-checked there, so a
 *  bot can only do what a human gunner could. */
export interface BotGunContext {
  /** The gun this bot is seated at, or null. */
  manned: (bot: ServerBot) => BotGunSeat | null;
  /** Closest loaded friendly gun with a free seat within `radius`. */
  freeNear: (bot: ServerBot, radius: number) => BotGunSeat | null;
  /** Try to climb in; false when the seat was refused. */
  mount: (bot: ServerBot, emplacementId: string) => boolean;
  /** Step out; the server finds a safe spot. */
  leave: (bot: ServerBot) => void;
  /** Point the gun at a world position (the server clamps it to the arc). */
  aim: (bot: ServerBot, point: Position) => void;
  /** Fire one round if the belt has ammo and the reload is done. `point` is the
   *  ground the round should land on (the mortar needs it; the other guns aim
   *  themselves from the seat). */
  fire: (bot: ServerBot, point?: Position) => void;
  /** Closest friendly shell gun that is low on rounds and has room for a whole
   *  pack, within `radius`. */
  supplyNear?: (bot: ServerBot, radius: number) => BotGunSeat | null;
  /** Load one shell pack into a friendly gun from team stock. False when the
   *  server refused it (reach, team, room, price). */
  load?: (bot: ServerBot, emplacementId: string) => boolean;
}

export interface BotContext {
  world: ServerWorld;
  serverTime: number;
  targets: BotTargetInfo[]; // all living players (humans + other bots)
  friendlyDroppedFlagPos: Position | null; // dropped flag of MY team to return
  /** Enemy flag lying on the ground: the one we are attacking, dropped by a
   *  carrier who died. Filled per bot by the server each tick. */
  enemyFlagDropPos?: Position | null;
  /** Optional: hardware this team can still pay for and legally place. The AI
   *  picks from this list, so a squad fields the whole blueprint catalogue
   *  (guns, eyes, forward store) instead of stacking one kind. */
  availableEmplacements?: (bot: ServerBot) => Array<{ kind: string; standing: number }>;
  /** The same list with the price ignored: what the squad still has room for.
   *  A bot that wants a cannon the bench cannot pay for mines the difference. */
  wantedEmplacements?: (bot: ServerBot) => Array<{ kind: string; standing: number }>;
  /** Whether a kind is still under its team limit, ignoring stock. Mining can
   *  raise the stock but never free a slot, so the two stalls differ. */
  emplacementSlotFree?: (bot: ServerBot, kind: string) => boolean;
  /** The team's current workshop stock. A base engineer compares it with the
   *  price of its next gun and mines the difference instead of standing at an
   *  unarmed position. */
  teamStock?: (bot: ServerBot) => number;
  /** Match capture count per team. A team that is behind pushes its spare
   *  builders instead of only digging. */
  captures?: { red: number; blue: number };
  canSee: (from: Position, to: Position) => boolean; // LOS check (terrain raycast)
  fireWeapon: (bot: ServerBot, target: BotTargetInfo, aimDir: Position, eyeY: number) => void;
  /** Fire the bot's weapon at an emplacement (used when the target is a build). */
  fireAtEmplacement?: (bot: ServerBot, emplacementId: string, aimDir: Position, eyeY: number) => void;
  buildBlock: (bot: ServerBot, pos: Position) => void;
  /** Optional: clear a blocking voxel (used by stuck recovery when available). */
  digBlock?: (bot: ServerBot, pos: Position) => void;
  /** Optional: is this ground point inside a built structure or a vehicle? */
  blockedBy?: (x: number, z: number, y: number) => boolean;
  /** Optional: try to emplace a build for this bot. False means refused (cost,
   *  ground, team limit, another body in the way) and nothing was spent. */
  placeEmplacement?: (bot: ServerBot, kind: string, position: Position, yaw: number) => boolean;
  /** Optional: buy one magazine out of team stock when the pouch runs empty
   *  (bots do not walk to the bench; the armoury issues it at the same price). */
  requestAmmo?: (bot: ServerBot) => boolean;
  /** Optional: guns left behind by engineers can be worked by nearby bots. */
  guns?: BotGunContext;
  /** Give a nearby squad follower the far half of a new structure. Returns the
   *  cells left for the leader, or null when nobody could join. */
  squadAssist?: (
    leader: ServerBot, cells: TrenchCell[], center: { x: number; z: number }, t: number,
  ) => TrenchCell[] | null;
}

const AIM_TOLERANCE_RAD = 0.14; // ~8 degrees
// Human reaction beat when a bot switches to a different target (seconds).
const TARGET_ACQUISITION_MIN = 0.25;
const TARGET_ACQUISITION_VARIANCE = 0.3;
const VISIBLE_RANGE = 75;
// How many seconds a single placed block "costs" in trench pace. Shared with
// the offline host so both raise a wall at the same human beat.
const TRENCH_BUILD_INTERVAL = BOT_BUILD_BLOCK_SECONDS;
// Vertical band scanned on the home-line row for built wall blocks: ground
// undulates around GROUND_LEVEL and parapets add a few cells above it.
const HOME_LINE_BAND_MIN = GROUND_LEVEL - 4;
const HOME_LINE_BAND_MAX = GROUND_LEVEL + 8;
// Most holes one home-line repair look digs (one lane's width).
const HOME_LINE_DIG_PLAN_LIMIT = 9;

// How often an engineer will try to emplace a gun at its firebase. A refusal
// (no stock, rough ground) is retried on the next window, not every tick.
const GUN_BUILD_COOLDOWN = BOT_GUNS.buildCooldownSeconds;
// A base engineer walks back to the stand from further than this before it
// starts fortifying, so the position is built where it belongs.
const BASE_ENGINEER_HOME_RANGE = 34;
// Bots do not build in their own rear spawn area. The zone covers the spawn
// band and this far in front of it: runners and engineers used to dig small
// walls and bunkers around spawn on the way to the line.
const SPAWN_BUILD_CLEARANCE = 48;
// The base gun's spots, relative to the position: the post itself, then
// alternating along the wall and pulled back toward the stand. A refused gun
// gets each next spot after a growing wait longer than the shared gun cooldown
// (a failed attempt still stamps it), and after the last one the position stays
// unarmed rather than holding the bot all match.
/** How long a base engineer holds an empty site waiting for the next base
 *  task before it finishes the position and rejoins the fight (seconds). */
const BASE_SITE_HOLD_SECONDS = 55;
/** How long a base engineer waits for a bench-supply trip before it gives
 *  up on the gun and finishes the position unarmed (seconds). */
const BASE_SUPPLY_PATIENCE_SECONDS = 20;
const BASE_GUN_ATTEMPTS = [
  { dx: 0, back: 0, wait: 0 },
  { dx: -4, back: 2, wait: GUN_BUILD_COOLDOWN + 1 },
  { dx: 4, back: 4, wait: GUN_BUILD_COOLDOWN + 5 },
  { dx: -8, back: 6, wait: GUN_BUILD_COOLDOWN + 10 },
] as const;
// Bots work the guns engineers leave behind, on the recruit radius, idle limit
// and low-HP exit both hosts share (`src/shared/botBrain.ts`).
// Withdrawal: how long a bot falls back before rejoining the fight, and how
// long it waits before it is willing to fall back again.
const RETREAT_MAX_SECONDS = 6;
const RETREAT_COOLDOWN_SECONDS = 10;
// A bot running for the enemy flag only aborts the run for enemies inside this
// range. Without it, any visible enemy anywhere on the map cancelled GRABFLAG,
// so a bot-only match never reached a flag stand at all (measured: zero flag
// pickups in 10 simulated minutes with a full 10v10 roster).
const OBJECTIVE_COMMIT_RANGE = 24;
// Inside this radius of the enemy stand the pickup is worth more than a
// midfield duel, so bots keep pushing for the flag instead of brawling.
const OBJECTIVE_PUSH_RANGE = 45;
// Inside this radius of a pickable enemy flag the pickup owns the bot: it walks
// the last metres straight at the stand and stays there. The run used to keep
// its lane and its anti-defender swing right up to the flag, so a runner 12m out
// with a defender nearby curved 14-34m off the stand and never touched it.
const FLAG_GRAB_RANGE = 14;
// Ground a walking bot must cover in one progress second, or it is a crawler.
// A real walk on rough ground is about 3-4 m/s; a body pressed against a wall
// or sliding along a ridge stays under 1.5.
const CRAWL_STEP_METRES = 1.5;
// How close a bot must be to the enemy carrying our flag before it breaks off
// to chase the carrier down. Humans hear the "flag taken" call and react.
const CARRIER_HUNT_RANGE = 85;
// A flag runner only abandons the run at this fraction of max HP (normal bots
// retreat at 25%). Giving up at 25% near the enemy base meant nobody ever
// arrived with the flag.
const OBJECTIVE_RETREAT_HP = 0.15;
// Assault bots ignore contacts beyond this range while running for the flag.
// Duelling every 75m sighting is what kept the roster at midfield (measured:
// zero pickups in a 10-minute 10v10 bot-only match).
const ASSAULT_IGNORE_RANGE = 9;
// How long a lone runner waits at the rally point for a wave to form up before
// pushing on alone. The wait is deliberate: the stuck detector has to know
// about it, or it cancelled the run while the bot was standing to order
// (measured: 86% of the stuck recoveries on blue flag runs happened during
// this pause, median 2.1s into it, and each one dropped the run for a 4s
// ADVANCE — half of all run abandonments and most of the zero-capture seeds).
const ASSAULT_STAGING_SECONDS = 2.5;
// A carrier re-rolls its escape lane this often, and may drop cover this often.
// A straight line is a death sentence: chasers hold the same sight line and
// rifle fire lands at 60m+. Jinking and screening on the same short beat is
// what turns a steal into a capture.
const CARRIER_JINK_SECONDS = 1.7;
const CARRIER_SCREEN_COOLDOWN = 1.6;
const PANIC_COVER_COOLDOWN = 3;
// Escort screen: an escort belongs between the carrier and the chase. The
// chase comes from the enemy base, so the screen sits on that side, fires out
// to rifle range and walls the pursuer off much earlier than before.
const ESCORT_ENGAGE_RANGE = 75;
const ESCORT_COVER_RANGE = 60;
// A bot fighting a placed build holds this ring instead of closing on it, so it
// never walks into a manned nest's footprint or its muzzle.
const EMPLACEMENT_STANDOFF_RANGE = 12;
// A manned nest outguns a rifle inside 90m, so a bot that only "sees" targets at
// 75m walked blind into its kill zone. Builds are sighted further out instead
// (`BOT_BUILD_SIGHT_RANGE`, beyond the nest's 200 m reach), so the bot backs
// out instead of walking blind into the kill zone.
// How long a bot plinks at a manned gun from outside its range before giving up
// on the standoff and committing. Without a cap, a squad could stall at 100m
// forever trading misses with a 300 HP build.
const EMPLACEMENT_SUPPRESS_SECONDS = 6;
/** Beyond this range a rifle bot stops and aims instead of strafing. */
const BOT_STEADY_SHOT_RANGE = 45;

// Difficulty knobs (env-overridable so Render can tune without code changes)
const BOT_MAX_HP = Number(process.env.SERVER_BOT_HP ?? BOT_DEFAULT_MAX_HP); // beefier than players (100)
const BOT_BLOCKS = Number(process.env.SERVER_BOT_BLOCKS ?? 36); // building budget per life
/** Beta development: bots spawn with 50 blocks, not the standard budget. */
const BOT_BLOCKS_BETA = 50;

function spawnBlocks(): number {
  return process.env.SERVER_BETA === '1' || process.env.SERVER_BETA === 'true' ? BOT_BLOCKS_BETA : BOT_BLOCKS;
}

type TrenchCell = { x: number; y: number; z: number; roof?: boolean; step?: boolean };

/** Defensive structures a builder may choose from. */
export type StructureKind = 'trench' | 'l-trench' | 'bunker' | 'bunker-ports';

/** What a bot does with its whole life: see BOT_ROLE_MIX.jobs. */
export type BotJob = 'rusher' | 'patrol' | 'holder' | 'builder';

/** Unit-ish steering probes relative to the heading: straight, then ±22.5°,
 *  ±45°, ±67.5° and hard left/right. Consumed as (ax, ay): left = ax*x - ay*z. */
const MOVE_PROBES: ReadonlyArray<readonly [number, number]> = [
  [1, 0],
  [0.92, 0.38],
  [0.92, -0.38],
  [0.7, 0.7],
  [0.7, -0.7],
  [0.38, 0.92],
  [0.38, -0.92],
  [0, 1],
  [0, -1],
];

export class ServerBot extends ServerPlayer {
  private botState: BotState = 'ADVANCE';
  private stateUntil: number = 0;
  private waypoint: Position | null = null;
  private campSpot: Position | null = null;
  private lastSeenEnemy: Position | null = null;
  private lastShotAt: number = -10;
  private aimTargetId: string | null = null;
  // Which manned gun this bot is currently out-ranging, and since when.
  private suppressTargetId: string | null = null;
  private suppressSince = 0;
  private aimTargetAt: number = 0;
  /** When this bot last held a settled aim, so the pose can fade after a fight. */
  private lastAimAt: number = -10;
  private lastCampCheck: number = -10;
  private lastDecisionAt: number = -10;
  private wanderUntil: number = 0;
  private strafeSign: number = Math.random() < 0.5 ? -1 : 1;
  private flankSide: number = Math.random() < 0.5 ? -1 : 1;
  // Threat memory: bots remember who shot them and hunt back briefly
  private lastAttackerId: string | null = null;
  private lastAttackedAt: number = -100;
  // Trench construction plan (list of cells to wall, consumed over ticks)
  private trenchPlan: TrenchCell[] | null = null;
  /** Half-width of the wall a trench plan was laid out with. */
  private trenchWallHalf = 0;
  private lastTrenchCell: number = 0;
  private trenchPaceTick: number = 0;
  private trenchCenter: Position | null = null;
  private trenchDoneAt: number | null = null; // when the plan drained (hold deadline)
  /** Starts at zero: nobody digs in during the opening seconds of a round. */
  private lastTrenchAt: number = 0;
  /** Last look for a hole in the home-line wall (repair runs under contact). */
  private lastLineFillAt: number = -100;
  private pinnedDownUntil: number = -100; // recently shot at -> dig/roof cover
  private retreatCooldownUntil: number = -100; // don't withdraw again immediately
  // Engineer blueprint: ordered list of remaining build cells (bastion/ramp)
  private buildPlan: TrenchCell[] | null = null;
  /** Cells to excavate before the parapet goes up (a dug-in position, not a
   *  wall standing in the open). Soil dug out pays for the wall. */
  private digPlan: TrenchCell[] | null = null;
  /** Field job for life: rushers and patrols attack, holders and builders hold.
   *  It fixes the tactical side, so there is no second role to keep in step.
   *  Tests may pin it; the server sets it once at spawn. */
  public job: BotJob;
  /** The server pinned this body to the defence (garrison engineer, gun crew),
   *  even when its hashed job is an attacking one. */
  private readonly pinnedSupport: boolean;
  /** Perpendicular offset (-1..1) used to spread the assault wave on approach. */
  private readonly laneSeed: number;
  /** Fixed home-line lane offset (metres) for balanced squad coverage. */
  private readonly homeLaneOffset: number | null;
  /** Carrier escape waypoint + when to re-roll the jink. */
  private returnWaypoint: Position | null = null;
  private nextJinkAt: number = 0;
  private lastCoverBuildAt: number = -100;
  /** Last time an assault runner broke off to flank a defender on its lane. */
  private lastFlankAt: number = -100;
  /** Distance to the stand when that flank started: a runner only flanks again
   *  once it has actually got closer, so a stationary defender cannot keep it
   *  dancing in midfield forever. */
  private lastFlankFlagDist: number = Infinity;
  /** Consecutive flanks without getting into fighting range. Two arcs are a
   *  flank; a third is a bot orbiting a defender that will not come out. */
  private flankChain: number = 0;
  /** The wing point of the current flank leg. Cut when the run starts (and when
   *  the leg is reached) instead of every tick: a wing solved from the live body
   *  turns as the runner moves, and the approach curves into an orbit. */
  private flankPoint: { x: number; z: number } | null = null;
  /** Last time a defender with nothing to defend sortied into the midfield.
   *  Starts at zero so the opening seconds of a round are spent on the post. */
  private lastSortieAt: number = 0;
  /** Latest position of our own flag carrier, refreshed each tick for ESCORT. */
  private escortCarrierPos: Position | null = null;
  /** Where this support bot holds the line (in front of our own flag). */
  private defendPost: Position | null = null;
  /** True when the post was pulled out toward a nearby fight (BOT_ADAPT). */
  private defendPostScreen = false;
  /** The post was moved to answer our flag carrier: rebuild it once the threat
   *  is gone (see doDefend). */
  private defendPostThreat = false;
  /** True while defendPost is the grid home-line post, not a screen or cut-off. */
  private defendPostLine = false;
  /** A builder with a spare spade: when the team is behind on captures it
   *  pushes the enemy flag instead of digging (BOT_ADAPT). */
  private readonly spareBuilder: boolean;
  /** The spare builder is on the wave this match (team behind on captures). */
  private pushingAsBuilder = false;
  /** What the match made of this bot's job this tick: hold a post, cut off our
   *  flag carrier, or push with the wave. The soak reports the split. */
  public adaptMode: 'hold' | 'intercept' | 'push' = 'hold';
  /** Structures started while answering our flag carrier. */
  public trenchesAtThreat = 0;
  /** Support firebase plan: 0 main structure, 1 annex, 2 spent for this life. */
  private fortifyStage: number = 0;
  /** Dedicated engineer: only these bots start firebases (panic cover stays universal). */
  private readonly engineer: boolean;
  private readonly logistics: boolean;
  /** One of a team's two engineers likes the base more than the wave: it digs
   *  the home position before it moves out. The other keeps the old job. */
  private readonly baseEngineer: boolean;
  /** Gun-crew squad member: a support bot that may emplace and crew guns. */
  private readonly gunCrew: boolean;
  /** Base job: 0 main position, 1 second position, 2 gun, 3 done. */
  private baseStage: number = 0;
  private basePost: Position | null = null;
  /** Front-row half-width of the main base position, for a flush annex. */
  private baseHalf: number = 2;
  /** Structure kind of the main base position, so its annex matches it. */
  private baseMainKind: StructureKind | null = null;
  /** Roof height of the main base position, so the annex shares one roofline. */
  private baseRoofY: number | null = null;
  /** The bench could not pay for the position's gun: a mining trip is due. */
  private benchSupplyDue: boolean = false;
  /** When the bench-supply wait started, to bound it (0 = not waiting). */
  private benchSupplySince: number = 0;
  /** Blocks the supply trip must raise the team stock to (the wanted gun). */
  private benchSupplyNeed: number = 0;
  /** Index into BASE_GUN_ATTEMPTS: how many base-gun spots have been refused. */
  private baseGunTries = 0;
  /** No base-gun retry before this time (bounded backoff). */
  private baseGunRetryAt = 0;
  /** First tick the engineer stood on its site waiting for the next base
   *  task (0 = it is not waiting). Bounds a wait that never ends. */
  private siteHoldSince = 0;
  /** Signature of the base task the last hold waited on. */
  private siteHoldStamp = '';
  /** Last structure this bot started (for tests / diagnostics). */
  private lastStructureKind: StructureKind | null = null;
  /** True while this bot builds only a squad mate's half of a structure. */
  private assistingBuild = false;
  /** True for a home-line trench; it keeps the lane grid clean without annexes. */
  private trenchOnLine = false;
  // Stuck detection: sampled once per second, needs two strikes to act.
  private lastProgressCheckAt: number = 0;
  private progressPos: Position = { x: 0, y: 0, z: 0 };
  private stuckStrikes: number = 0;
  private lastRecoveryAt: number = -100;
  /** When this bot last had a target in its gun (idle gunners eventually leave). */
  private gunIdleAt: number = 0;
  /** After leaving a gun, keep the bot from walking straight back into it. */
  private gunCooldownUntil: number = -100;
  /** Next tick this bot is willing to run a shell pack out to a dry gun. */
  private gunSupplyCooldownUntil: number = -100;
  /** Squad roster slot and the leader this bot follows (null when leading). */
  public readonly squadId: number;
  public readonly squadLeaderId: string | null;

  /** True after the server's AI loop has updated this bot at least once. */
  hasTicked: boolean = false;
  /** Diagnostics for headless simulations/tests (not used for gameplay). */
  blocksPlaced: number = 0;
  structuresCompleted: Record<StructureKind, number> = {
    trench: 0,
    'l-trench': 0,
    bunker: 0,
    'bunker-ports': 0,
  };
  /** Guns this bot has emplaced for its team (telemetry + one-per-life gate). */
  gunsBuilt = 0;
  /** Bench supply trips this bot completed (telemetry + tests). */
  benchSupplies = 0;
  /** Which blueprint kinds this bot actually placed (diagnostics only). */
  emplacedByKind: Record<string, number> = {};
  private lastGunAt = -Infinity;
  structuresStarted: Record<StructureKind, number> = {
    trench: 0,
    'l-trench': 0,
    bunker: 0,
    'bunker-ports': 0,
  };
  private structureBlocksPlaced: number = 0;
  private recoveryAttempts: number = 0;
  /** When the current assault push started staging (null = not waiting). */
  private stagingSince: number | null = null;
  // Wall-slide state: fully blocked movement picks a perpendicular direction
  // for a moment instead of pressing into the obstacle.
  private detourUntil: number = -1;
  private detourDir: number = 1;
  // Incoming shell suppression: the round is in the air, so the body breaks
  // sideways and holds its fire until it has settled.
  private suppressedUntil: number = -1;
  private dodgeUntil: number = -1;
  private dodgeX: number = 0;
  private dodgeZ: number = 0;
  /** Last second in which a movement sample showed no progress (pacing, not travel). */
  private lastStuckAt: number = -100;
  /** Previous server-time position sample for the measured footstep speed. */
  private footstepSampleX: number | null = null;
  private footstepSampleZ: number = 0;
  private footstepSampleAt: number = 0;

  // Personality weights (per bot, slightly randomized)
  private aggroBias: number;
  private campBias: number;
  private buildBias: number;
  /** Throw accuracy, 0.65..0.95, derived from the id like the offline bots. */
  skill: number = 0.8;
  /** Stable tick phase used to spread per-bot periodic work. */
  readonly idPhase: number;
  /** Per-tick memo for findFlagThreat (a bot asks up to three times a tick). */
  private flagThreatCtx: BotContext | null = null;
  private flagThreatTime = -1;
  private flagThreatHomeX = 0;
  private flagThreatHomeZ = 0;
  private flagThreatValue: { pos: Position; carried: boolean; target: BotTargetInfo | null } | null = null;

  constructor(
    id: string,
    position: Position,
    team: 'red' | 'blue',
    name: string,
    engineer?: boolean,
    logistics?: boolean,
    /** Pin the tactical side to support (see addBot's garrison engineer). */
    supportOverride?: boolean,
    /** Pin the base job instead of hashing it (see addBot). */
    baseEngineer?: boolean,
    squadId: number = -1,
    squadLeaderId: string | null = null,
    /** Home-line lane slot for a support bot; null keeps the hashed lane. */
    supportLane: number | null = null,
  ) {
    super(id, position, team);
    this.squadId = squadId;
    this.squadLeaderId = squadLeaderId;
    this.name = name;
    this.isBotFlag = true; // scoreboard: mark AI combatants as bots
    // Take the pick through the shared swap path, so magazine, reload time and
    // pouch all come from the weapon table instead of being set again here.
    // Rifles answer long shots, smgs hold the close lanes: 60/40 keeps enough
    // riflemen to contest the 100m+ field without turning every bot into one.
    this.changeEquipment(Math.random() < 0.6 ? 'rifle' : 'smg');
    // Vicious: tougher than players (respawn() also honors maxHp)
    this.maxHp = BOT_MAX_HP;
    this.hp = BOT_MAX_HP;
    this.botBlockBudget = spawnBlocks();
    this.botBlocks = this.botBlockBudget;
    let hash = 0;
    for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    this.skill = 0.65 + ((hash % 31) / 30) * 0.3;
    // Stable tick on which this bot runs its frag aim scan (1 in 4 ticks).
    this.idPhase = hash % 4;
    // Field job, fixed for life from the same id hash (no extra RNG draw, so a
    // bot keeps its job across respawns). The assault/support split falls out
    // of the job: rushers and patrols run, holders and builders hold. Tune the
    // mix in BOT_ROLE_MIX.jobs.
    const jobs = BOT_ROLE_MIX.jobs;
    const slot = hash % 100;
    const assaultJobs = jobs.rusherPercent + jobs.patrolPercent;
    const hashedJob: BotJob = slot < jobs.rusherPercent ? 'rusher'
      : slot < assaultJobs ? 'patrol'
      : slot < assaultJobs + jobs.holderPercent ? 'holder'
      : 'builder';
    this.job = hashedJob;
    this.pinnedSupport = supportOverride === true;
    // Personality is one spread for every job. The job itself supplies the
    // behaviour, so it does not also shift the random weights.
    this.aggroBias = BOT_ROLE_MIX.aggroMin + Math.random() * BOT_ROLE_MIX.aggroSpread;
    this.campBias = BOT_ROLE_MIX.campMin + Math.random() * BOT_ROLE_MIX.campSpread;
    this.buildBias = BOT_ROLE_MIX.buildMin + Math.random() * BOT_ROLE_MIX.buildSpread;
    // The server normally assigns a guaranteed two engineers per team; the
    // hash is the fallback for standalone/test bots. Engineers build the
    // firebase while the rest of the squad fights and screens it.
    this.engineer = engineer ?? (hash % 5 === 0);
    this.logistics = logistics ?? false;
    // The server pins one of a team's two engineers as the base engineer. A
    // standalone bot keeps the wave job unless a caller asks for a garrison.
    this.baseEngineer = baseEngineer === true;
    // The server's third squad (slots 6-8) is pinned to support: let it emplace
    // the cannon and mortar it crews instead of waiting for an engineer.
    this.gunCrew = this.pinnedSupport && squadId === 2;
    this.laneSeed = (hash % 97) / 48.5 - 1; // -1..1, stable per bot
    // Balanced support lanes: the server hands out 0,1,2,... in roster order,
    // so a squad with five or more defenders covers every home-line lane
    // instead of leaving a random gap in the line.
    this.homeLaneOffset = supportLane === null
      ? null
      : ((supportLane % 5) - 2) * BOT_TRENCH.lineSpacingMetres;
    // A second hash slice, independent of the job slot: when the team is
    // behind on captures this builder swaps the spade for the flag.
    this.spareBuilder = !this.pinnedSupport
      && this.job === 'builder'
      && (((hash >>> 8) % 100) / 100) < BOT_ADAPT.pushBuilderShare;
  }

  get stateName(): BotState {
    return this.botState;
  }

  /** Real ground speed since the last tick, measured from where the body
   *  actually stood. Stationary jobs (mining, building, manning a gun) and
   *  seats leave it at 0 even when a movement command set `velocity`, and
   *  measuredVelocity drops a respawn or jeep teleport faster than a sprint. */
  measureFootstepSpeed(serverTime: number): number {
    const previousX = this.footstepSampleX;
    const measured = previousX === null
      ? { x: 0, z: 0 }
      : measuredVelocity(
        { x: previousX, z: this.footstepSampleZ },
        this.position,
        serverTime - this.footstepSampleAt,
      );
    this.footstepSampleX = this.position.x;
    this.footstepSampleZ = this.position.z;
    this.footstepSampleAt = serverTime;
    return Math.hypot(measured.x, measured.z);
  }

  /** Forget the standoff clock; the next fight with a gun starts its own 6s. */
  private resetSuppression(): void {
    this.suppressTargetId = null;
    this.suppressSince = 0;
  }

  /** The tactical side: a holder or builder defends, and so does a pinned
   *  garrison body. The role is not stored; it is read from those two facts. */
  get role(): 'assault' | 'support' {
    return this.pinnedSupport || this.job === 'holder' || this.job === 'builder'
      ? 'support' : 'assault';
  }

  /** Assault bots push the objective; support bots hold and dig in. */
  get roleName(): 'assault' | 'support' {
    return this.role;
  }

  /** What this bot was made to do (diagnostics and crew picks). */
  get jobName(): BotJob {
    return this.job;
  }

  /** Kind of the last defensive structure this bot started. */
  get lastStructure(): StructureKind | null {
    return this.lastStructureKind;
  }

  /** Whether this bot is one of the team's dedicated firebase engineers. */
  get isEngineer(): boolean {
    return this.engineer;
  }

  /** Whether this bot has the separate workshop logistics assignment. */
  get isLogistics(): boolean {
    return this.logistics;
  }

  /** Whether this engineer fortifies its own base before joining the wave. */
  get isBaseEngineer(): boolean {
    return this.baseEngineer;
  }

  /** Home-line lane centre offset in metres, snapped to the trench grid. */
  private get lineLaneOffset(): number {
    return this.homeLaneOffset ?? Math.round(
      (this.laneSeed * BOT_TRENCH.laneSpreadMetres) / BOT_TRENCH.lineSpacingMetres,
    ) * BOT_TRENCH.lineSpacingMetres;
  }

  /** Voxel type at a cell without allocating a record for plain terrain. */
  private typeAt(ctx: BotContext, x: number, y: number, z: number): number {
    return typeof ctx.world.getType === 'function'
      ? ctx.world.getType(x, y, z)
      : (ctx.world.getVoxel?.(x, y, z)?.type ?? VOXEL_AIR);
  }

  /** True when a fire step stands near the trench floor in this bay column.
   *  A high stray block in the same column does not count as the step. */
  private hasFireStep(ctx: BotContext, x: number, z: number): boolean {
    for (let y = HOME_LINE_BAND_MIN; y <= naturalGroundHeight(x, z); y++) {
      if (this.typeAt(ctx, x, y, z) === VOXEL_BUILT) return true;
    }
    return false;
  }

  /** Whether the bot is mid-dig or mid-blueprint and must not be pulled off. */
  get hasPendingWork(): boolean {
    return this.trenchPlan !== null || this.buildPlan !== null;
  }

  /** Hands are busy with a blueprint; a frag waits for the next free frame. */
  get isBuilding(): boolean {
    return this.botState === 'BUILD';
  }

  /** Hands are busy digging a trench; a frag waits for the next free frame. */
  get isDigging(): boolean {
    return this.botState === 'TRENCH';
  }

  /** True while this base engineer waits for a bench supply trip. The server
   *  hands it a mining task; it resumes the base job when the trip is done.
   *  An idle TRENCH is eligible (the position's dig is finished and the gun was
   *  refused); a dig with blocks left to place is not. */
  get wantsBenchSupply(): boolean {
    return this.baseEngineer && this.benchSupplyDue && !this.carryingFlag &&
      !this.hasPendingWork;
  }

  /** The supply trip delivered stock, so the position can be armed again.
   *  Only the base engineer tracks trips: the dedicated miners deliver too, and
   *  their runs are not its bench count. */
  noteBenchSupplyDelivered(): void {
    this.benchSupplyDue = false;
    this.benchSupplyNeed = 0;
    this.benchSupplySince = 0;
    if (this.baseEngineer) this.benchSupplies += 1;
  }

  /** Move toward a point using normal infantry obstacle avoidance. */
  approachJeep(target: Position, ctx: BotContext, dt: number): void {
    this.moveTo(target, dt, ctx, true);
  }

  /** One block back for soil dug out of a fighting position (the server dig
   *  path calls this), capped at the spawn allowance so it is never a farm. */
  creditDugBlock(): void {
    this.botBlocks = Math.min(this.botBlockBudget, this.botBlocks + 1);
  }

  /** Vehicle travel is not an infantry stuck sample or a continuation of a job. */
  resumeAfterJeep(now: number): void {
    this.velocity = { x: 0, y: 0, z: 0 };
    this.lastProgressCheckAt = now;
    this.progressPos = { ...this.position };
    this.stuckStrikes = 0;
    this.transition('GRABFLAG', now, 15);
  }

  /** Called by serverGame when this bot takes damage — enables revenge targeting. */
  noteHitBy(attackerId: string, now: number): void {
    this.lastAttackerId = attackerId;
    this.lastAttackedAt = now;
    // Being shot at counts as "pinned down": the bot will prefer digging a
    // fighting trench (with an anti-grenade roof) on its next decision.
    this.pinnedDownUntil = now + 6;
  }

  /** Called by serverGame when an enemy bullet snaps past this bot. */
  noteIncoming(now: number): void {
    if (now > this.pinnedDownUntil) this.pinnedDownUntil = now + 3;
  }

  /** A near miss has the sight picture spoiled. The seat fire is refused on the
   *  server too (a gunner cannot dodge out of the ring), so this answer is the
   *  one rule, wherever the trigger is pulled from. */
  holdsFire(now: number): boolean {
    return now < this.suppressedUntil;
  }

  /**
   * A shell the bot can see in the air is about to land on it: break away
   * from the ring and lose the aim for a moment. Public because the game owns
   * the shells and reads them once a tick for the whole side.
   */
  noteIncomingShell(threatX: number, threatZ: number, now: number): void {
    this.suppressedUntil = now + INBOUND_SUPPRESS_SECONDS;
    // Already breaking: keep the aim spoiled, but do not re-aim or extend the
    // break every tick. A slow mortar would otherwise drag the body around for
    // the whole flight instead of taking one step out of the ring.
    if (now < this.dodgeUntil) return;
    const dx = this.position.x - threatX;
    const dz = this.position.z - threatZ;
    const length = Math.hypot(dx, dz);
    this.dodgeX = length < 0.001 ? 1 : dx / length;
    this.dodgeZ = length < 0.001 ? 0 : dz / length;
    this.dodgeUntil = now + INBOUND_DODGE_SECONDS;
    this.noteIncoming(now);
  }

  /**
   * Called every server tick instead of player.update(). Moves the bot,
   * aims, shoots, camps, flanks and builds through the provided context.
   */
  botUpdate(_dt: number, ctx: BotContext): void {
    if (this.isDead) return;
    this.adaptMode = this.pushingAsBuilder ? 'push' : 'hold';
    // The aimed pose fades out once no shot has been aimed for a moment, so a
    // bot that leaves a fight does not walk the map with its rifle raised.
    if (ctx.serverTime - this.lastAimAt > 0.5) this.isAiming = false;
    // The synced shoot flag is a 100 ms pulse, the same as a human's. Clear it
    // once the last shot is old so clients and the action cam do not see a bot
    // as firing forever after its first bullet.
    if (this.isShooting && ctx.serverTime - this.lastShotAt > 0.1) this.isShooting = false;
    this.updateReload();
    // Keep the gun fed wherever we are: a dry magazine mid-run should cost a
    // reload, not the objective. With the pouch empty there is nothing to
    // reload from, so ask the armoury for a magazine — it is paid for out of
    // team stock, and a team that stops mining eventually goes quiet.
    if (this.currentAmmo <= 0 && !this.isReloading) {
      if (this.reserveAmmo <= 0) ctx.requestAmmo?.(this);
      this.startReload();
    }
    this.checkProgress(ctx);

    const t = ctx.serverTime;
    const enemyFlag = this.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    const homeBase = this.team === 'blue' ? BLUE_FLAG_POS : RED_FLAG_POS;

    // --- Perception: nearest visible enemy (with threat/revenge weighting) ---
    let nearest: BotTargetInfo | null = null;
    let nearestDist = Infinity;
    let nearestEmplacement: BotTargetInfo | null = null;
    let nearestEmplacementDist = Infinity;
    const revengeActive = t - this.lastAttackedAt < 8;
    // Own flag carrier: first living teammate (or self) carrying, in list order.
    let friendlyCarrier: BotTargetInfo | null = null;
    let enemyCarrier: BotTargetInfo | null = null;
    const selfX = this.position.x, selfY = this.position.y, selfZ = this.position.z;
    const eye = this.eyePos();
    for (const cand of ctx.targets) {
      if (friendlyCarrier === null && !cand.isDead && cand.team === this.team && cand.carryingFlag) {
        friendlyCarrier = cand;
      }
      if (enemyCarrier === null && !cand.isDead && cand.team !== this.team && cand.carryingFlag) {
        enemyCarrier = cand;
      }
      if (cand.id === this.id || cand.isDead || cand.team === this.team) continue;
      const dx = cand.position.x - selfX, dy = cand.position.y - selfY, dz = cand.position.z - selfZ;
      const reach = cand.emplacement ? BOT_BUILD_SIGHT_RANGE : VISIBLE_RANGE;
      // Squared precheck skips Math.hypot for targets well outside sight; the
      // margin keeps every target the exact test would accept.
      if (dx * dx + dy * dy + dz * dz > reach * reach * (1 + 1e-12) + 1e-9) continue;
      const d = Math.hypot(dx, dy, dz);
      if (d > reach) continue;
      // Smart targeting: flag carriers are priority; recent attackers get a
      // distance discount so bots "hunt back" toward whoever hurt them.
      let score = d;
      if (revengeActive && cand.id === this.lastAttackerId) score *= 0.45;
      // A carrier is still the priority target, but not to the point of
      // ignoring the rifleman 10m away: the old 0.5 discount made every enemy
      // within sight tunnel onto the carrier and abandon the fight in front of
      // it (carriers died ~7s after pickup).
      if (cand.carryingFlag) score *= 0.65;
      // Emplacements are valid targets too: a manned nest is worth pushing
      // toward (it outguns a rifle), and any enemy build is a thing to fight.
      const menacing = !!cand.emplacement && cand.emplacement.manned;
      const canBeNearest = score < nearestDist;
      const canBeEmplacement = menacing && d < nearestEmplacementDist;
      // A target that cannot win either slot needs no line-of-sight ray.
      if (!canBeNearest && !canBeEmplacement) continue;
      if (!ctx.canSee(eye, cand.position)) continue;
      if (canBeNearest) {
        nearestDist = score;
        nearest = cand;
      }
      if (canBeEmplacement) {
        nearestEmplacementDist = d;
        nearestEmplacement = cand;
      }
    }
    if (nearest) this.lastSeenEnemy = { ...nearest.position };
    if (nearestEmplacement && !nearest) this.lastSeenEnemy = { ...nearestEmplacement.position };

    // Our flag is on the move: support bots screen the carrier home. This is
    // what turns a lucky pickup into an actual capture — a lone carrier dies
    // to the first chaser (measured: 1 pickup, 0 captures before escorts).
    this.escortCarrierPos = friendlyCarrier
      ? { x: friendlyCarrier.position.x, y: friendlyCarrier.position.y, z: friendlyCarrier.position.z }
      : null;

    // A seated gunner is run by the emplacement, not by a movement state: the
    // seat owns the bot's position, so nothing below may walk it away. It
    // still aims and fires, and leaves on its own when the gun is done.
    const seat = ctx.guns?.manned(this) ?? null;
    if (seat) {
      this.doManGun(seat, nearest, ctx, t, enemyFlag);
      this.isSprinting = false;
      this.isCrouching = false;
      this.isGrounded = true;
      return;
    }

    // A round about to land here owns the step for the length of the break.
    // It sits above every movement state on purpose: a duel, a dig errand or a
    // standoff would otherwise pin the body in the landing ring. The offline
    // host overrides its move direction in the same place, above its jobs.
    if (this.breakOutOfRing(dtOf(ctx), ctx)) {
      this.isSprinting = true;
      this.isCrouching = false;
      return;
    }


    // Going to the fight with a dry friendly gun on the way: top it up. A gun
    // that ran out is dead hardware until somebody loads a pack, and the bot
    // that walks past it is the cheapest crew it will get.
    if (this.supplyGun(ctx, t, nearest, nearestDist)) return;

    // A defender beside a free gun takes it, even with an enemy in sight: the
    // nest beats its rifle. Knife-range contacts and low HP still come first.
    if (
      ctx.guns &&
      this.hp > this.maxHp * 0.5 &&
      !this.carryingFlag &&
      this.botState !== 'MAN_GUN' &&
      this.botState !== 'RETREAT' &&
      this.botState !== 'GRABFLAG' &&
      this.botState !== 'RETURN' &&
      this.botState !== 'ESCORT' &&
      t >= this.gunCooldownUntil &&
      nearestDist > 10 &&
      (this.role === 'support' ? this.hasHomeLineLane(ctx, homeBase) : this.engineer)
    ) {
      const gun = ctx.guns.freeNear(this, GUN_RECRUIT_RANGE);
      if (gun) this.transition('MAN_GUN', t, 20);
    }

    // --- Reactive overrides (checked every tick) ---
    const distToEnemyFlag = Math.hypot(
      enemyFlag.x - this.position.x,
      enemyFlag.z - this.position.z,
    );
    const onObjectiveRun = this.botState === 'GRABFLAG' || this.botState === 'RETURN';
    if (this.needsRetreat(nearestDist, onObjectiveRun, t)) {
      // Only START a withdrawal; re-transitioning every tick kept resetting
      // the retreat deadline, so the bot never finished falling back.
      if (this.botState !== 'RETREAT' && t >= this.retreatCooldownUntil) {
        this.transition('RETREAT', t, RETREAT_MAX_SECONDS);
      }
    } else if (this.carryingFlag) {
      // Long enough for a 280m run home; the old 10s window expired mid-run
      // and flipped the carrier back into GRABFLAG waypoint churn.
      if (this.botState !== 'RETURN') this.transition('RETURN', t, 60);
    } else if (
      this.botState !== 'RETREAT' &&
      this.botState !== 'ESCORT' &&
      this.nearbyEnemyDrop(ctx, 45)
    ) {
      // The enemy flag is on the ground next to us: pick it up before it goes
      // home. Anything else (a duel, a wander) just delays the objective.
      if (this.botState !== 'GRABFLAG') this.transition('GRABFLAG', t, 20);
    } else if (
      !this.carryingFlag &&
      distToEnemyFlag <= FLAG_GRAB_RANGE &&
      this.botState !== 'RETREAT' &&
      !this.enemyFlagAway(ctx)
    ) {
      // The stand is inside touching distance: take it. A duel or an escort
      // from here is how a runner ends up circling the flag it came for. Only
      // while the flag is actually on the stand: with a teammate carrying it
      // the stand is empty, and camping it wastes the runner.
      if (this.botState !== 'GRABFLAG') this.transition('GRABFLAG', t, 10);
    } else if (
      this.escortCarrierPos &&
      this.botState !== 'RETREAT' &&
      this.botState !== 'ESCORT' &&
      Math.hypot(this.escortCarrierPos.x - this.position.x, this.escortCarrierPos.z - this.position.z) < 120
    ) {
      this.transition('ESCORT', t, 8);
    } else if (
      // A holder or builder does not leave its post to chase while our flag is
      // out: its post is the cut-off line, it digs there, and doDefend fires
      // from it. Without this the carrier branch or a visible rifleman pulled
      // the defender off the post every time and the threat trench never went
      // up (BOT_ADAPT).
      this.role === 'support' &&
      !this.pushingAsBuilder &&
      (this.job === 'holder' || this.job === 'builder') &&
      !this.carryingFlag &&
      this.botState !== 'RETREAT' &&
      this.botState !== 'RETURN' &&
      this.botState !== 'MAN_GUN' &&
      this.botState !== 'TRENCH' &&
      this.botState !== 'BUILD' &&
      this.findFlagThreat(ctx, homeBase) !== null
    ) {
      if (this.botState !== 'DEFEND') this.transition('DEFEND', t, 10);
    } else if (nearest && this.botState !== 'RETREAT') {
      // A visible manned nest is a concrete threat, not distant scenery: fight
      // it even while on the objective run, because it outguns a rifle.
      const fightingAnEmplacement = nearest.emplacement && nearest.emplacement.manned;
      // An assault runner treats distant player contacts as scenery: only an
      // enemy inside ASSAULT_IGNORE_RANGE (or one carrying our flag) pulls it
      // into a fight. This is what lets a wave actually reach the stand.
      const assaultPush =
        this.role === 'assault' &&
        !nearest.carryingFlag &&
        !fightingAnEmplacement &&
        nearestDist > ASSAULT_IGNORE_RANGE;
      // A flank already under way owns the bot until it lands or the stand is
      // close enough that the flag matters more. Without this the objective
      // override below re-issued GRABFLAG every tick, so an assault bot that
      // did pick FLANK was pulled back onto its lane immediately (measured: 0%
      // FLANK for assault bots across a full round).
      const flankInProgress =
        this.botState === 'FLANK' &&
        nearestDist < 55 &&
        !nearest.carryingFlag &&
        distToEnemyFlag > OBJECTIVE_PUSH_RANGE;
      // Checked before the objective push, because assaultPush above is true
      // for every visible contact and would otherwise swallow the flank: a
      // defender between this runner and the stand gets swung around instead of
      // walked past. Four seconds of arc, then the run resumes (FLANK ends in
      // ENGAGE at 12 m, and ENGAGE expires into chooseObjective).
      if (
        this.role === 'assault' &&
        this.botState !== 'FLANK' &&
        this.botState !== 'ENGAGE' &&
        nearestDist >= 12 && nearestDist <= 65 &&
        distToEnemyFlag > 30 &&
        distToEnemyFlag < this.lastFlankFlagDist - 15 &&
        this.flankChain < 2 &&
        t - this.lastFlankAt > 3.5
      ) {
        this.lastFlankAt = t;
        this.lastFlankFlagDist = distToEnemyFlag;
        this.flankChain += 1;
        const ex = nearest.position.x - this.position.x;
        const ez = nearest.position.z - this.position.z;
        const fx = enemyFlag.x - this.position.x;
        const fz = enemyFlag.z - this.position.z;
        this.flankSide = ex * fz - ez * fx > 0 ? -1 : 1;
        this.transition('FLANK', t, 4 + (this.laneSeed + 1) * 1.5);
      } else if ((distToEnemyFlag < OBJECTIVE_PUSH_RANGE || assaultPush) && !flankInProgress) {
        // In the enemy base: take the stand. Without this a bot that saw any
        // defender within ~75m picked a duel instead and the flag was never
        // touched (measured: zero pickups in a bot-only match).
        if (this.botState !== 'GRABFLAG') this.transition('GRABFLAG', t, 15);
      } else if (fightingAnEmplacement) {
        // A manned nest in sight is worth leaving the run for.
        this.transition('ENGAGE', t, 4);
      } else {
        // A runner keeps running: only close contacts may pull it off the
        // objective. It still shoots back from inside doGrabFlag.
        const committedToRun =
          this.botState === 'GRABFLAG' && nearestDist > OBJECTIVE_COMMIT_RANGE;
        if (!committedToRun) this.combatReaction(nearest, nearestDist, ctx, t);
      }
    } else if (
      enemyCarrier &&
      // Holders and builders keep the cut-off post instead (doDefend): leaving
      // the post to chase was the reason their threat trench never went up.
      this.job !== 'holder' && this.job !== 'builder' &&
      Math.hypot(enemyCarrier.position.x - selfX, enemyCarrier.position.z - selfZ) < CARRIER_HUNT_RANGE &&
      this.botState !== 'RETREAT' &&
      this.botState !== 'RETURN' &&
      this.botState !== 'MAN_GUN' &&
      !this.carryingFlag
    ) {
      // Our flag is on the move: cut the carrier off even before it is in
      // sight. Humans hear the "flag taken" call and chase; bots kept running
      // the other way while a carrier walked home behind them.
      this.lastSeenEnemy = { ...enemyCarrier.position };
      if (this.botState !== 'ENGAGE' && this.botState !== 'FLANK') {
        this.transition('ENGAGE', t, 4);
      }
    } else if (nearestEmplacement && nearestEmplacementDist < 40 && this.botState !== 'RETREAT') {
      // A manned enemy nest in range is worth abandoning a wander for: it
      // outguns a rifle and is a proper thing to fight over.
      this.transition('ENGAGE', t, 4);
    } else if (t >= this.stateUntil) {
      this.chooseObjective(ctx, t, enemyFlag);
    }

    // --- Act out current state ---
    switch (this.botState) {
      case 'ENGAGE':
        this.doEngage(nearest, nearestDist, ctx, t);
        break;
      case 'FLANK':
        this.doFlank(nearest, nearestDist, ctx, t);
        break;
      case 'CAMP':
        this.doCamp(nearest, nearestDist, ctx, t);
        break;
      case 'ADVANCE':
        this.doAdvance(ctx, enemyFlag);
        break;
      case 'GRABFLAG':
        // A dropped enemy flag is the same objective, just lying on the ground.
        // Any distance counts: the stand it came from is empty until it goes
        // back, so a bot that only looked 110 m around itself ran to the stand
        // and waited there instead.
        this.doGrabFlag(ctx, ctx.enemyFlagDropPos ?? enemyFlag, nearest, nearestDist, t);
        break;
      case 'RETURN':
        this.doReturn(ctx, homeBase, nearest, nearestDist, t);
        break;
      case 'ESCORT':
        this.doEscort(ctx, nearest, nearestDist, t);
        break;
      case 'DEFEND':
        this.doDefend(ctx, homeBase, nearest, nearestDist, t);
        break;
      case 'BUILD':
        this.doBuild(ctx, enemyFlag, t);
        break;
      case 'TRENCH':
        this.doTrench(ctx, t);
        break;
      case 'MAN_GUN': {
        // Not seated yet: the recruit check above chose the closest free gun,
        // so keep walking to it; a gun taken by someone else is dropped below.
        const gun = ctx.guns?.freeNear(this, GUN_RECRUIT_RANGE) ?? null;
        if (gun) this.doManGun(gun, nearest, ctx, t, enemyFlag);
        else {
          this.gunCooldownUntil = t + 10;
          this.transition(this.role === 'support' ? 'DEFEND' : 'ADVANCE', t, 8);
        }
        break;
      }
      case 'RETREAT':
        this.doRetreat(ctx, homeBase, t);
        break;
    }

    // Keep the synced state honest so clients render reload/stance properly
    this.isSprinting = false;
    this.isCrouching = this.botState === 'CAMP' || this.botState === 'TRENCH';
    this.isGrounded = true;
  }

  // ---------------- State transitions ----------------

  private transition(state: BotState, now: number, duration: number): void {
    // Never interrupt an engineer mid-dig / mid-blueprint: a half-finished
    // wall is worse than none, so random re-decisions (GRABFLAG coin-flips,
    // BUILD rolls, wander timers) must not cancel it. Explicit overrides
    // still apply: carryingFlag -> RETURN and needsRetreat -> RETREAT are
    // checked earlier in botUpdate() and call transition('RETURN'/'RETREAT'),
    // which is allowed.
    if (this.botState === 'TRENCH' || this.botState === 'BUILD') {
      // The lock only holds while a plan is actually pending. Finishing (or
      // abandoning) the work clears the plan and then asks to leave
      // TRENCH/BUILD itself; blocking that trapped the bot in the state with
      // no plan left to execute, so it stood frozen for the rest of the round.
      const planPending = this.botState === 'TRENCH' ? this.trenchPlan !== null : this.buildPlan !== null;
      if (planPending && state !== 'RETURN' && state !== 'RETREAT') {
        // Still refresh the timer so doTrench()/doBuild()'s "done" hold logic
        // doesn't expire while we're mid-wall and keep us locked in state.
        this.stateUntil = now + Math.max(duration, 2);
        return;
      }
      this.trenchPlan = null; // abandoning the dig to flee/return the flag
      this.digPlan = null;
      this.trenchCenter = null;
      this.trenchDoneAt = null;
      this.buildPlan = null;
    }
    if (this.botState !== state) {
      // The standoff clock belongs to one continuous fight with one gun. A bot
      // that broke off and comes back must get the full window again: leaving
      // the timestamp behind let a returning bot believe it had already waited
      // out the 6s cap and charge the muzzle on its first tick back.
      if (this.botState === 'ENGAGE') this.resetSuppression();
      this.botState = state;
      this.waypoint = null;
      this.stagingSince = null;
      if (state !== 'CAMP') this.campSpot = null;
      // A flank leg belongs to one run: leaving the run drops it.
      if (state !== 'FLANK') this.flankPoint = null;
    }
    this.stateUntil = now + duration;
  }

  private needsRetreat(nearestDist: number, objectiveRun: boolean = false, now: number = 0): boolean {
    const lowHp = this.hp <= (objectiveRun ? OBJECTIVE_RETREAT_HP : 0.25) * this.maxHp;
    // An empty magazine is NOT a reason to retreat: it used to send a runner
    // 300m home every time a mag ran dry (measured: 5-7 of 20 bots permanently
    // withdrawing). Reloading is handled in botUpdate, so only real danger
    // (low HP or a close-range beating) triggers a fallback.
    const closeContact = nearestDist < 9 && this.hp <= 0.55 * this.maxHp;
    // A body taking fire with its health down does not stand in the open and
    // trade: it breaks contact, gets behind a dropped column, and comes back.
    const hurtUnderFire = now < this.pinnedDownUntil && this.hp <= 0.6 * this.maxHp;
    return lowHp || closeContact || hurtUnderFire;
  }

  private combatReaction(enemy: BotTargetInfo, dist: number, ctx: BotContext, t: number): void {
    // A gun is a plan: do not detour to a duel on the way to the seat.
    if (this.botState === 'MAN_GUN') return;
    // Only re-decide occasionally so bots don't flip states every tick
    if (t - this.lastDecisionAt < 0.8) return;
    this.lastDecisionAt = t;

    // Already in an active combat state? keep it unless very close
    if ((this.botState === 'ENGAGE' || this.botState === 'FLANK') && t < this.stateUntil && dist > 6) return;

    if (dist < 14) {
      // Point blank: fight or bail sideways
      this.transition('ENGAGE', t, 2 + Math.random() * 2);
      return;
    }

    const roll = Math.random();
    // Mid-range contacts are flanked far more often than duelled head-on: a
    // wide arc past the enemy buys a shot from its side or back, while a
    // straight trade at 20-70m is a coin flip on who saw whom first.
    const flankChance = Math.min(0.9, this.aggroBias + (dist > 22 ? 0.2 : 0));
    if (roll < flankChance && this.flankChain < 2) {
      // Flank: swing wide around the enemy's position
      this.flankSide = Math.random() < 0.5 ? -1 : 1;
      this.flankChain += 1;
      this.lastFlankAt = t;
      this.transition('FLANK', t, 5 + Math.random() * 3);
    } else if (roll < this.aggroBias + this.campBias && dist > 25 && this.botState !== 'CAMP') {
      // Camp: settle into nearby cover and pre-aim
      const threatPos = enemy.emplacement ? enemy.position : enemy.position;
      const spot = this.findCampSpot(ctx, threatPos);
      if (spot) {
        this.campSpot = spot;
        this.waypoint = { ...spot };
        this.transition('CAMP', t, 6 + Math.random() * 6);
      } else {
        this.transition('ENGAGE', t, 3);
      }
    } else {
      this.transition('ENGAGE', t, 3 + Math.random() * 2);
    }
  }

  private chooseObjective(ctx: BotContext, t: number, enemyFlag: { x: number; z: number }): void {
    // Battlefield state: a team behind on captures needs bodies on the flag,
    // not more earth. Most builders have a second duty for such a match.
    const caps = ctx.captures;
    const behind = caps !== undefined
      && (this.team === 'blue' ? caps.red - caps.blue : caps.blue - caps.red) >= BOT_ADAPT.behindBy;
    const pushAsBuilder = this.spareBuilder && behind;
    this.pushingAsBuilder = pushAsBuilder;
    if (pushAsBuilder) this.adaptMode = 'push';
    // Support role: hold the defensive ring instead of joining the attack.
    // (Returning our own dropped flag is still handled first.) A spare builder
    // on a team that is behind pushes with the wave instead.
    const supportDefend = this.role === 'support' && !pushAsBuilder;

    // Priority 1: return a friendly dropped flag if one exists nearby-ish
    if (ctx.friendlyDroppedFlagPos) {
      const d = Math.hypot(ctx.friendlyDroppedFlagPos.x - this.position.x, ctx.friendlyDroppedFlagPos.z - this.position.z);
      if (d < 95 && Math.random() < 0.8) {
        this.transition('ADVANCE', t, 8);
        // Set the leg after the transition: a state change clears the waypoint,
        // and a stale wanderUntil would replace the drop leg with a random one.
        if (this.botState === 'ADVANCE') {
          this.waypoint = { ...ctx.friendlyDroppedFlagPos };
          this.wanderUntil = t + 8;
        }
        return;
      }
    }

    // Priority 1b: the enemy flag is on the ground (its carrier died). The
    // next touch continues the steal, so runners converge on it instead of
    // letting it lie there until it returns itself — that idle window is what
    // turned a lost carrier into minutes with no objective activity at all.
    if (this.nearbyEnemyDrop(ctx, 110)) {
      this.transition('GRABFLAG', t, 20);
      return;
    }

    const distToEnemyFlag = Math.hypot(enemyFlag.x - this.position.x, enemyFlag.z - this.position.z);

    // Priority 1c: a base engineer fortifies the home approach before it joins
    // the wave. This runs ahead of the assault/support split on purpose: the
    // position is the job, and a few seconds of walls outranks the push.
    if (this.baseEngineer && this.baseStage < 3 && this.hp > this.maxHp * 0.5 && !this.carryingFlag) {
      const home = this.team === 'blue' ? BLUE_FLAG_POS : RED_FLAG_POS;
      const dHome = Math.hypot(home.x - this.position.x, home.z - this.position.z);
      if (dHome > BASE_ENGINEER_HOME_RANGE) {
        // Spawned or pushed away from the stand: walk back to the site first.
        this.waypoint = { x: home.x, y: GROUND_LEVEL, z: home.z + (this.team === 'blue' ? 16 : -16) };
        this.transition('ADVANCE', t, 12);
        return;
      }
      if (!this.hasNearbyEnemy(ctx, 26)) {
        // Someone already topped the stock up: no trip needed after all.
        if (this.benchSupplyDue && ctx.teamStock && ctx.teamStock(this) >= this.benchSupplyNeed) {
          this.benchSupplyDue = false;
          this.benchSupplyNeed = 0;
          this.benchSupplySince = 0;
        }
        // A supply trip that never came must not hold the engineer forever: the
        // trip goes to the team's two logistics bots, and when both are busy
        // this bot stood at the empty site through the whole round (measured:
        // 36-123 s still, three recoveries that could not move it). After this
        // wait it finishes the position unarmed and joins the fight.
        if (this.benchSupplyDue && t - this.benchSupplySince >= BASE_SUPPLY_PATIENCE_SECONDS) {
          this.benchSupplyDue = false;
          this.benchSupplyNeed = 0;
          this.benchSupplySince = 0;
          this.baseStage = 3;
        }
        if (this.benchSupplyDue) {
          // The bench cannot pay for the gun: the supply run comes first.
          this.transition('ADVANCE', t, 8);
          return;
        }
        this.startBaseWork(ctx, t);
        return;
      }
      // Enemies at the wire outrank the blueprint: fall through to the role,
      // which defends or engages with what is already standing.
    }

    if (supportDefend) {
      // A defender with nothing to defend goes hunting: with no enemy inside
      // 110m of the home stand and enough HP, it sorties into the midfield and
      // comes back the moment the base is threatened. Standing on the post for
      // a whole round was 53% of a support bot's life.
      const home = this.team === 'blue' ? BLUE_FLAG_POS : RED_FLAG_POS;
      // Our flag in enemy hands is a home threat too, even before the carrier
      // reaches the 110 m ring, so no defender sorties while it is out.
      const homeThreatened = this.findFlagThreat(ctx, home) !== null || ctx.targets.some((p) =>
        !p.isDead &&
        p.team !== this.team &&
        Math.hypot(p.position.x - home.x, p.position.z - home.z) < BOT_SORTIE.homeThreatRadius,
      );
      // A holder is a rifle on a post: it never sorties, it waits for the wave.
      // A builder digs its own home-line lane first: at the start of a round
      // (and after a lane is wiped) it stays to raise the trench instead of
      // walking into midfield.
      if (
        this.job !== 'holder' &&
        !homeThreatened &&
        this.hp > this.maxHp * BOT_SORTIE.minHpFraction &&
        !this.carryingFlag &&
        t - this.lastSortieAt > BOT_SORTIE.cooldownSeconds &&
        this.hasHomeLineLane(ctx, home)
      ) {
        this.lastSortieAt = t;
        // A sortie that can see someone flanking them rather than walking
        // straight at them: defenders were the one group that never flanked.
        const prey = ctx.targets.find((p) =>
          !p.isDead &&
          p.team !== this.team &&
          Math.hypot(p.position.x - this.position.x, p.position.z - this.position.z) < BOT_SORTIE.preyRadius &&
          ctx.canSee(this.eyePos(), p.position),
        );
        if (prey) {
          const ez = prey.position.z - this.position.z;
          this.flankSide = ez >= 0 ? 1 : -1;
          this.flankChain = 1;
          this.transition('FLANK', t, 6);
          return;
        }
        this.transition('ADVANCE', t, BOT_SORTIE.windowSeconds);
        return;
      }
      this.transition('DEFEND', t, 10);
      return;
    }

    // Assault role, and a spare builder on a team that is behind: keep pressure
    // on the stand. The only detours are a friendly flag to return (handled
    // above) and an occasional forward firebase dug 40-95m short of the stand,
    // so the last push starts from cover.
    if (!supportDefend) {
      // Fresh from spawn, advance first: no foxhole or bunker in the rear.
      // The spawn area is a build-free zone; once out of it an engineer may
      // dig, or a pinned runner may cut cover.
      const inSpawnZone = this.inSpawnBuildZone(this.position.z);
      // Forward firebases belong 40-95 m short of the enemy stand, the last
      // covered step before the push. Outside that band an assault engineer
      // keeps running instead of scattering structures across the rear and
      // midfield.
      const inForwardBand = distToEnemyFlag >= 40 && distToEnemyFlag <= 95;
      if (
        !inSpawnZone &&
        this.engineer &&
        this.fortifyStage === 0 &&
        inForwardBand &&
        this.remainingBlocks >= 12 &&
        t - this.lastTrenchAt > 22 &&
        Math.random() < this.buildBias * 0.5
      ) {
        this.startStructure(ctx);
        return;
      }
      // Digging in on the way is for the defence and the engineers. Every
      // assault runner cutting a foxhole on each life held the wave at
      // midfield (one structure per life, 8-14% of bot time): let the runners
      // push when the field is quiet, and dig only when someone shoots at them.
      if (
        !inSpawnZone &&
        this.fortifyStage === 0 &&
        inForwardBand &&
        (this.engineer || t < this.pinnedDownUntil) &&
        this.remainingBlocks >= 14 &&
        t - this.lastTrenchAt > 16 &&
        this.remainingBlocks >= this.botBlockBudget * 0.6 &&
        !this.hasNearbyEnemy(ctx, 30)
      ) {
        this.startStructure(ctx);
        return;
      }
      this.transition('GRABFLAG', t, 15);
      return;
    }

    // Both roles returned above; there is no fall-through path.
  }

  // ---------------- Behaviors ----------------

  private doEngage(enemy: BotTargetInfo | null, dist: number, ctx: BotContext, t: number): void {
    const step = dtOf(ctx);
    // The standoff clock is per continuous fight: any change of target (or a
    // target that is not a live gun) starts a fresh window, so re-engaging the
    // same nest later cannot inherit an expired timer.
    const suppressing = enemy?.emplacement?.manned ? enemy.id : null;
    if (this.suppressTargetId !== suppressing) {
      this.suppressTargetId = suppressing;
      this.suppressSince = suppressing ? t : 0;
    }
    if (!enemy) {
      this.aimTargetId = null;
      this.isAiming = false;
      // Lost sight: push toward last known position, then re-decide
      if (this.lastSeenEnemy && Math.hypot(this.lastSeenEnemy.x - this.position.x, this.lastSeenEnemy.z - this.position.z) > 2) {
        this.moveTo(this.lastSeenEnemy, step, ctx, false);
      } else if (ctx.serverTime >= this.wanderUntil) {
        this.pickWander(ctx);
      } else if (this.waypoint) {
        this.moveTo(this.waypoint, step, ctx, false);
      }
      return;
    }

    // Kiting: with an empty magazine, break line of sight and reload instead of
    // standing in the open. A rifle bot also holds its range band (see strafe).
    if (this.isReloading && dist < 26) {
      this.breakContact(enemy.position, step, ctx);
    } else if (enemy.emplacement) {
      // A build is a fixed target: hold a ring instead of closing on it.
      // blockedBy already keeps bots out of the pad, but walking up to the
      // footprint put them in the muzzle of a manned nest. A manned gun is
      // answered from outside its range (`spec.maxRange`, up to 200 m).
      if (enemy.emplacement.manned) {
        const spec = emplacementSpec(enemy.emplacement.kind as Parameters<typeof emplacementSpec>[0]);
        // Never time out while still inside the gun's reach: a bot that starts
        // the fight too close has to finish backing out first (measured: 5s of
        // retreat covers only ~25m, and charging early fed it to the muzzle).
        const givingUp = t - this.suppressSince > EMPLACEMENT_SUPPRESS_SECONDS
          && dist > (spec?.maxRange ?? 0) + 4;
        const standoff = givingUp
          ? EMPLACEMENT_STANDOFF_RANGE
          : Math.max(EMPLACEMENT_STANDOFF_RANGE, (spec?.maxRange ?? 0) + 12);
        if (dist > standoff + 4) {
          this.moveTo(enemy.position, step, ctx, false);
        } else if (dist < standoff - 12) {
          // Inside the gun's reach: back out while still firing at it. moveTo
          // turns the body toward the retreat point, so restore the facing
          // afterwards — otherwise the muzzle never comes back to the gun and
          // the bot retreats without shooting.
          const len = Math.hypot(this.position.x - enemy.position.x, this.position.z - enemy.position.z) || 1;
          const facing = this.rotation.yaw;
          this.moveTo({
            x: this.position.x + ((this.position.x - enemy.position.x) / len) * 8,
            y: this.position.y,
            z: this.position.z + ((this.position.z - enemy.position.z) / len) * 8,
          }, step, ctx, false);
          this.rotation.yaw = facing;
        } else {
          this.velocity.x = 0;
          this.velocity.z = 0;
          this.snapToGround(ctx);
        }
      } else if (dist > EMPLACEMENT_STANDOFF_RANGE) {
        this.moveTo(enemy.position, step, ctx, false);
      } else {
        this.velocity.x = 0;
        this.velocity.z = 0;
        this.snapToGround(ctx);
      }
    } else if (this.equipment === 'rifle' && dist > BOT_STEADY_SHOT_RANGE
      && this.hp > this.maxHp * 0.35 && !this.isReloading) {
      // Long rifle shot: plant the feet and let the aimed shot settle. The
      // same stance rule that steadies a human rewards the still shooter.
      this.velocity.x = 0;
      this.velocity.z = 0;
      this.snapToGround(ctx);
    } else {
      // Strafe while shooting — never walk straight into the barrel
      this.strafeAround(enemy.position, step, ctx, dist);
      // In a real fight now: the next flank may start a fresh pair of arcs.
      if (dist < 25) this.flankChain = 0;
    }
    this.aimAndShoot(enemy, ctx, t);

    // Trading shots in the open at low HP: put a block between us and the gun.
    if (this.hp < this.maxHp * 0.6 && t < this.pinnedDownUntil && !enemy.emplacement) {
      this.buildPanicCover(enemy.position, ctx, t);
    }

    if (dist > 40 && Math.random() < 0.01) this.startReloadIfNeeded();
  }

  private doFlank(enemy: BotTargetInfo | null, dist: number, ctx: BotContext, t: number): void {
    const anchor = enemy?.position ?? this.lastSeenEnemy;
    if (!anchor) {
      this.transition('ADVANCE', ctx.serverTime, 5);
      return;
    }
    // The same wing geometry the offline Dev Mode crew runs
    // (botTactics.nextFlankLeg): one flank curve on both hosts, cut once per
    // leg from where the body stands, so the run closes on the point instead
    // of the target turning with the runner and circling the stand.
    this.flankPoint = nextFlankLeg(this.flankPoint, this.position, anchor, this.flankSide);
    const target: Position = { x: this.flankPoint.x, y: GROUND_LEVEL, z: this.flankPoint.z };
    this.moveTo(target, dtOf(ctx), ctx, true);
    // Opportunistic shots while circling
    if (enemy) this.aimAndShoot(enemy, ctx, t, /* allowTurnPenalty */ true);
    if (dist < 12 || t >= this.stateUntil) this.transition('ENGAGE', t, 3);
  }

  private doCamp(enemy: BotTargetInfo | null, dist: number, ctx: BotContext, t: number): void {
    const step = dtOf(ctx);
    if (this.campSpot) {
      const d = Math.hypot(this.campSpot.x - this.position.x, this.campSpot.z - this.position.z);
      if (d > 1.2) {
        this.moveTo(this.campSpot, step, ctx, false);
      } else {
        // Hold position; face toward the enemy lane / enemy flag axis
        const look = enemy?.position ?? this.campSpot;
        this.faceToward(look.x, look.z);
        this.velocity = { x: 0, y: 0, z: 0 };
      }
    }
    if (enemy && dist < 60) this.aimAndShoot(enemy, ctx, t);
    // Re-check cover periodically; relocate if something stands in our lap
    if (t - this.lastCampCheck > 2.5) {
      this.lastCampCheck = t;
      const threatened = ctx.targets.some(
        (p) => !p.isDead && p.team !== this.team && Math.hypot(p.position.x - this.position.x, p.position.z - this.position.z) < 8,
      );
      if (threatened) this.transition('RETREAT', t, 2.5);
    }
  }

  private doAdvance(ctx: BotContext, enemyFlag: { x: number; z: number }): void {
    // A base engineer heading to its site is not pushing the enemy flag: the
    // walk home is part of the job, and the generic advance would retarget the
    // bot at the enemy stand within a few seconds (measured: the garrison
    // marched 300m past its own base and never built a block).
    // Only a healthy engineer holds the site. chooseObjective skips the base
    // job below half HP, but this branch did not, so a hurt engineer sent on
    // a sortie (ADVANCE) stood frozen on the site for up to the 55s hold.
    if (this.baseEngineer && this.baseStage < 3 && this.hp > this.maxHp * 0.5 && !this.carryingFlag) {
      const home = this.team === 'blue' ? BLUE_FLAG_POS : RED_FLAG_POS;
      const towardEnemy = this.team === 'blue' ? 1 : -1;
      const site = this.basePost ?? { x: home.x, y: GROUND_LEVEL, z: home.z + towardEnemy * 14 };
      const dSite = Math.hypot(site.x - this.position.x, site.z - this.position.z);
      if (dSite > 2) {
        // Reset both the clock and its stamp: returning to the site with the
        // old stamp left the clock at 0, so the first tick back expired a hold
        // that had only just started.
        this.siteHoldSince = 0;
        this.siteHoldStamp = '';
        this.moveTo({ x: site.x, y: GROUND_LEVEL, z: site.z }, dtOf(ctx), ctx, true);
      } else {
        // On the site: hold until the next decision starts the build. A
        // planned wait (the gun ladder's next spot, a supply request) changes
        // the stamp below and restarts the clock, so only a wait that keeps
        // re-deciding the same thing runs out of time.
        const stamp = `${this.baseStage}:${this.baseGunTries}:${this.benchSupplyDue}:${Math.round(this.baseGunRetryAt)}`;
        if (stamp !== this.siteHoldStamp) {
          this.siteHoldStamp = stamp;
          this.siteHoldSince = ctx.serverTime;
        }
        // A wait that keeps re-deciding into ADVANCE (a gun spot the bench
        // cannot pay for, a retry the stage keeps deferring) left the engineer
        // standing on an empty site for minutes. After this long the position
        // finishes unarmed and the engineer goes back to the fight.
        if (ctx.serverTime - this.siteHoldSince < BASE_SITE_HOLD_SECONDS) {
          // Wait on the site, but do not freeze on it: a refused gun spot waits
          // out the bench cooldown for up to half a minute, and a body that
          // stands that long looks stuck (and cannot dodge a shot). Walk a
          // short ring around the site so the engineer keeps its ground and
          // stays inside the 2 m arrival test for the next base task.
          if (!this.waypoint || ctx.serverTime >= this.wanderUntil) {
            const angle = Math.random() * Math.PI * 2;
            this.waypoint = {
              x: site.x + Math.cos(angle) * 1.5,
              y: GROUND_LEVEL,
              z: site.z + Math.sin(angle) * 1.5,
            };
            this.wanderUntil = ctx.serverTime + 1.5 + Math.random();
          }
          this.moveTo(this.waypoint, dtOf(ctx), ctx, false);
          return;
        }
        this.baseStage = 3;
        this.siteHoldSince = 0;
      }
      if (this.baseStage < 3) return;
    }

    // Squad cohesion: a follower that has dropped behind its leader closes
    // onto the leader's flank instead of wandering off on its own lane.
    const leader = this.squadLeader(ctx);
    if (leader) {
      const dx = leader.position.x - this.position.x;
      const dz = leader.position.z - this.position.z;
      const gap = Math.hypot(dx, dz);
      if (gap > SQUAD_FOLLOW_GAP && gap < SQUAD_FOLLOW_RADIUS) {
        const side = (this.squadId % 2 === 0 ? 1 : -1) * 3.5;
        this.waypoint = {
          x: leader.position.x - (dz / gap) * side,
          y: GROUND_LEVEL,
          z: leader.position.z + (dx / gap) * side,
        };
        this.wanderUntil = ctx.serverTime + 0.5;
        this.moveTo(this.waypoint, dtOf(ctx), ctx, true);
        return;
      }
    }
    if (!this.waypoint || ctx.serverTime >= this.wanderUntil) {
      // Head somewhere between midfield and the enemy flag with jitter, and on
      // this bot's own lane: a squad that walks one straight line gets mown
      // down together, while spread lanes arrive from several angles.
      const jitterX = (Math.random() - 0.5) * 40;
      const progress = 0.45 + Math.random() * 0.35;
      const lane = this.laneSeed * 60;
      const z = this.position.z + (enemyFlag.z - this.position.z) * progress;
      this.waypoint = { x: enemyFlag.x + jitterX + lane, y: GROUND_LEVEL, z };
      this.wanderUntil = ctx.serverTime + 4 + Math.random() * 4;
    }
    this.moveTo(this.waypoint, dtOf(ctx), ctx, true);
  }

  private doGrabFlag(
    ctx: BotContext,
    enemyFlag: { x: number; z: number },
    enemy: BotTargetInfo | null,
    dist: number,
    t: number,
  ): void {
    const startDist = Math.hypot(enemyFlag.x - this.position.x, enemyFlag.z - this.position.z);
    // Our own team already has the flag, and this bot reached the empty stand:
    // turn around at once instead of holding the timer out. Escort the carrier
    // when one is in reach, otherwise push on with the attack.
    if (
      startDist <= FLAG_GRAB_RANGE &&
      !ctx.enemyFlagDropPos &&
      ctx.targets.some(cand => !cand.isDead && cand.team === this.team && cand.carryingFlag)
    ) {
      const escort = this.escortCarrierPos;
      const escortNear = escort
        ? Math.hypot(escort.x - this.position.x, escort.z - this.position.z) < 140
        : false;
      this.transition(escortNear ? 'ESCORT' : 'ADVANCE', t, 8);
      this.velocity.x = 0;
      this.velocity.z = 0;
      return;
    }
    // Close enough to touch it: no lane, no swing, no pause. A bot that has
    // reached the stand finishes the pickup before anything else.
    if (startDist <= FLAG_GRAB_RANGE) {
      this.stagingSince = null;
      this.moveTo({ x: enemyFlag.x, y: GROUND_LEVEL, z: enemyFlag.z }, dtOf(ctx), ctx, true);
      const gap = Math.hypot(enemyFlag.x - this.position.x, enemyFlag.z - this.position.z);
      if (gap < 3) this.velocity = { x: 0, y: 0, z: 0 };
      return;
    }
    // Don't trickle into the stand alone: if no teammate is nearby and no
    // enemy is already in our face, pause briefly at the rally point so the
    // next wave can form up. The pause must happen *outside* the nest's reach:
    // at 90m it stood in the MG's 90m kill zone for 2.5s and was shot dead
    // before moving (measured: 130 HP to 0 in 0.75s, 0 pickups in 30 min).
    const mateReach2 = 18 * 18;
    let mateNear = false;
    for (const mate of ctx.targets) {
      if (mate.id === this.id || mate.isDead || mate.team !== this.team) continue;
      const mx = mate.position.x - this.position.x, mz = mate.position.z - this.position.z;
      if (mx * mx + mz * mz < mateReach2) {
        mateNear = true;
        break;
      }
    }
    const threatNear = enemy !== null && dist < 25;
    if (!mateNear && !threatNear && startDist > 110 && startDist < 200) {
      if (this.stagingSince === null) this.stagingSince = t;
      if (t - this.stagingSince < ASSAULT_STAGING_SECONDS) {
        this.velocity.x = 0;
        this.velocity.z = 0;
        this.snapToGround(ctx);
        this.faceToward(enemyFlag.x, enemyFlag.z);
        if (enemy && dist < 45) this.aimAndShoot(enemy, ctx, t);
        return;
      }
    } else {
      this.stagingSince = null;
    }
    // A squad flanks one wing together: every assault member keeps its usual
    // spacing (18-80 m off the line) but on the squad's side, not a random one.
    // The lanes close on the stand, so a spread squad still arrives from its
    // flank instead of a single file.
    const squadSide = this.squadId >= 0 ? squadFlankSide(this.squadId) : 0;
    const lane = this.role === 'assault'
      ? (squadSide !== 0 ? squadSide : Math.sign(this.laneSeed) || 1)
        * (18 + Math.abs(this.laneSeed) * 62)
        * Math.min(1, Math.max(0, (startDist - 25) / 120))
      : 0;
    // Flank the defender watching the approach: swing to the side it is NOT
    // covering instead of running down its sight line. A defender 20m off the
    // lane used to get a free burst on every runner that walked past it.
    let flankShift = 0;
    if (enemy && dist < 70) {
      const ex = enemy.position.x - this.position.x;
      const ez = enemy.position.z - this.position.z;
      const fx = enemyFlag.x - this.position.x;
      const fz = enemyFlag.z - this.position.z;
      const cross = ex * fz - ez * fx; // >0: the threat is to our left
      flankShift = (cross > 0 ? -1 : 1) * Math.min(34, 14 + dist * 0.35);
    }
    const approachLen = startDist || 1;
    const perpX = -(enemyFlag.z - this.position.z) / approachLen;
    const perpZ = (enemyFlag.x - this.position.x) / approachLen;
    const wp: Position = {
      x: enemyFlag.x + lane + perpX * flankShift,
      y: GROUND_LEVEL,
      z: enemyFlag.z + perpZ * flankShift,
    };
    this.moveTo(wp, dtOf(ctx), ctx, true);
    // Fire on the move: a committed runner must not be a free kill.
    if (enemy && dist < 45) this.aimAndShoot(enemy, ctx, t);
    // Suppressing fire is not worth stopping for; keep the feet moving.
    const d = Math.hypot(wp.x - this.position.x, wp.z - this.position.z);
    if (d < 3) {
      // Attempt pickup via context-driven game logic: rely on auto-pickup
      // in serverGame.checkFlagCaptures which runs each tick — just linger.
      this.velocity = { x: 0, y: 0, z: 0 };
    }
  }

  private doReturn(ctx: BotContext, homeBase: { x: number; z: number }, enemy: BotTargetInfo | null, dist: number, t: number): void {
    const step = dtOf(ctx);

    // Jink: re-roll a lateral escape point so a chaser cannot hold a straight
    // line on us. Speed alone does not save a carrier (same sprint speed as the
    // chaser), so the run is about breaking line of sight, not outrunning.
    if (t >= this.nextJinkAt || !this.returnWaypoint) {
      // Evaluate a few escape lanes and prefer one the nearest threat cannot
      // see. Carriers were dying in the open to rifle fire from 60m+; walls
      // only help once the shooter is close, so terrain cover is the real kite.
      // A wider ladder of lanes: a chaser holds the line it last saw, so a
      // 40m sidestep through terrain cover beats a 12m shuffle.
      const candidates = [0, -12, 12, -26, 26, -40, 40];
      // With nothing in sight, route as though the enemy base is watching:
      // defenders hold the line in front of their own stand.
      const stand = this.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
      const threat: Position = enemy?.position ?? { x: stand.x, y: GROUND_LEVEL, z: stand.z };
      let best: Position | null = null;
      let bestScore = -Infinity;
      for (const off of candidates) {
        const cand: Position = { x: homeBase.x + off, y: GROUND_LEVEL, z: homeBase.z };
        let score = 100 - Math.abs(off) * 0.25; // slight preference for a direct run
        if (threat) {
          const hidden = !ctx.canSee(
            { x: threat.x, y: threat.y + 1.1, z: threat.z },
            { x: cand.x, y: GROUND_LEVEL + 1.2, z: cand.z },
          );
          if (hidden) score += 70;
          score += Math.min(40, Math.hypot(cand.x - threat.x, cand.z - threat.z) * 0.2);
        }
        if (score > bestScore) {
          bestScore = score;
          best = cand;
        }
      }
      this.returnWaypoint = best ?? { x: homeBase.x, y: GROUND_LEVEL, z: homeBase.z };
      this.nextJinkAt = t + CARRIER_JINK_SECONDS;
    }
    this.moveTo(this.returnWaypoint, step, ctx, true);

    if (enemy) {
      // Fire on the move out to rifle range: a carrier that never shoots back
      // is a free kill for the chaser behind it. Feet keep moving either way.
      // moveTo re-faces the body at the walk direction every tick, which undoes
      // the turn aimAndShoot just made, so the shot's 8° cone is never entered:
      // aim again after moving, or the carrier can only shoot forwards.
      if (dist < 45) {
        this.faceToward(enemy.position.x, enemy.position.z);
        this.aimAndShoot(enemy, ctx, t);
      }
      // Wall off the chaser early and often. One wall per 3s screened only the
      // first few metres of a 280m run; at 1.6s the screen keeps pace with the
      // carrier, and the pickup zone is exactly where the chase starts.
      if (dist < 120) this.buildPanicCover(enemy.position, ctx, t, CARRIER_SCREEN_COOLDOWN, 2);
    }
  }

  /**
   * Screen the carrier: travel a few metres behind, shoot anything that closes
   * on it, and drop cover between the carrier and a nearby pursuer.
   */
  private doEscort(ctx: BotContext, enemy: BotTargetInfo | null, dist: number, t: number): void {
    const carrier = this.escortCarrierPos;
    if (!carrier) {
      this.transition('ADVANCE', t, 5);
      return;
    }
    // Stand between the carrier and the chase. The old trail point sat behind
    // the carrier on our own side — the one place a chaser never is. Defenders
    // come from their base, so the screen belongs on that side, five metres out.
    const enemyBase = this.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    const threat: Position = enemy?.position ?? { x: enemyBase.x, y: GROUND_LEVEL, z: enemyBase.z };
    const tx = threat.x - carrier.x;
    const tz = threat.z - carrier.z;
    const len = Math.hypot(tx, tz) || 1;
    const fx = tx / len;
    const fz = tz / len;
    // A little lateral spread keeps two escorts from stacking into one target.
    const side = this.laneSeed * 2.5;
    const wp: Position = {
      x: carrier.x + fx * 5 + fz * side,
      y: GROUND_LEVEL,
      z: carrier.z + fz * 5 - fx * side,
    };
    const d = Math.hypot(wp.x - this.position.x, wp.z - this.position.z);
    if (d > 2) this.moveTo(wp, dtOf(ctx), ctx, true);

    if (enemy) {
      // Rifle range, not 55m: the shot that kills the carrier often comes from
      // further out than the escort used to answer.
      if (dist < ESCORT_ENGAGE_RANGE) this.aimAndShoot(enemy, ctx, t);
      if (dist < ESCORT_COVER_RANGE) this.buildPanicCover(enemy.position, ctx, t);
    }

    const carrierDist = Math.hypot(carrier.x - this.position.x, carrier.z - this.position.z);
    if (carrierDist > 110) this.transition(this.role === 'assault' ? 'GRABFLAG' : 'ADVANCE', t, 5);
  }

  /** Our flag is out and answerable: an enemy carries it, or it lies on our
   *  side of the field. A carrier deep in enemy country is left to the wave. */
  private findFlagThreat(
    ctx: BotContext,
    home: { x: number; z: number },
  ): { pos: Position; carried: boolean; target: BotTargetInfo | null } | null {
    if (this.flagThreatCtx === ctx && this.flagThreatTime === ctx.serverTime
      && this.flagThreatHomeX === home.x && this.flagThreatHomeZ === home.z) {
      return this.flagThreatValue;
    }
    let best: { pos: Position; carried: boolean; target: BotTargetInfo | null } | null = null;
    let bestDist = Infinity;
    const radius2 = BOT_ADAPT.threatRadiusMetres * BOT_ADAPT.threatRadiusMetres;
    for (const p of ctx.targets) {
      if (p.isDead || p.team === this.team || !p.carryingFlag) continue;
      const onOurSide = this.team === 'blue' ? p.position.z >= home.z - 12 : p.position.z <= home.z + 12;
      if (!onOurSide) continue;
      const hx = p.position.x - home.x, hz = p.position.z - home.z;
      if (hx * hx + hz * hz > radius2) continue;
      const d = Math.hypot(p.position.x - this.position.x, p.position.z - this.position.z);
      if (d < bestDist) {
        bestDist = d;
        best = { pos: p.position, carried: true, target: p };
      }
    }
    if (!best) {
      const drop = ctx.friendlyDroppedFlagPos;
      if (drop) {
        const onOurSide = this.team === 'blue' ? drop.z >= home.z - 12 : drop.z <= home.z + 12;
        const hx = drop.x - home.x, hz = drop.z - home.z;
        if (onOurSide && hx * hx + hz * hz <= radius2) {
          best = { pos: drop, carried: false, target: null };
        }
      }
    }
    this.flagThreatCtx = ctx;
    this.flagThreatTime = ctx.serverTime;
    this.flagThreatHomeX = home.x;
    this.flagThreatHomeZ = home.z;
    this.flagThreatValue = best;
    return best;
  }

  /** The post a holder uses when a fight is near: a point toward the closest
   *  enemy inside `holderScreenRange` of our stand, never further out than
   *  `holderScreenMetres`. It is leashed, so the holder screens the fight and
   *  does not join the wave. */
  private holderScreenPoint(
    ctx: BotContext,
    home: { x: number; z: number },
  ): Position | null {
    let best: Position | null = null;
    let bestDist = Infinity;
    const outer2 = BOT_ADAPT.holderScreenRange * BOT_ADAPT.holderScreenRange;
    const inner2 = BOT_ADAPT.holderScreenInner * BOT_ADAPT.holderScreenInner;
    for (const p of ctx.targets) {
      if (p.isDead || p.team === this.team || p.carryingFlag) continue;
      const hx = p.position.x - home.x, hz = p.position.z - home.z;
      const d2 = hx * hx + hz * hz;
      if (d2 > outer2) continue;
      if (d2 < inner2) continue;
      if (d2 < bestDist) {
        bestDist = d2;
        best = p.position;
      }
    }
    if (!best) return null;
    const dx = best.x - home.x;
    const dz = best.z - home.z;
    const len = Math.hypot(dx, dz) || 1;
    // Stop short of the enemy, so the post is cover between it and the stand.
    const standoff = Math.min(len - 8, BOT_ADAPT.holderScreenMetres);
    return {
      x: home.x + (dx / len) * standoff + this.laneSeed * 6,
      y: GROUND_LEVEL,
      z: home.z + (dz / len) * standoff,
    };
  }

  /** The spot a defender digs when our flag is out: a standing line on the
   *  carrier's path, `threatLineMetres` out from our own stand. It does not run
   *  with the carrier, so the post is reached and the trench is finished. */
  private cutOffPoint(threat: Position, home: { x: number; z: number }): Position {
    const dx = threat.x - home.x;
    const dz = threat.z - home.z;
    const len = Math.hypot(dx, dz) || 1;
    // With the carrier closer than the line, the post is the carrier itself.
    const standoff = Math.min(len, BOT_ADAPT.threatLineMetres);
    return {
      x: home.x + (dx / len) * standoff,
      y: GROUND_LEVEL,
      z: home.z + (dz / len) * standoff,
    };
  }

  /**
   * Hold the line: stand on a prepared post in front of our own flag, shoot the
   * approach, dig in when shot at, and break off to intercept a carrier.
   */
  private doDefend(
    ctx: BotContext,
    homeBase: { x: number; z: number },
    enemy: BotTargetInfo | null,
    dist: number,
    t: number,
  ): void {
    const towardEnemy = this.team === 'blue' ? 1 : -1;
    const linePost = {
      x: homeBase.x + this.lineLaneOffset,
      y: GROUND_LEVEL,
      z: homeBase.z + towardEnemy * BOT_TRENCH.homeLineMetres,
    };
    // Our flag is out: an enemy carries it, or it lies on our side of the
    // field. A holder or builder answers that first: it walks to a cut-off
    // point ahead of the carrier and digs its post there, so the trench line
    // lands on the threat instead of at the old standing spot (BOT_ADAPT).
    const threat = this.findFlagThreat(ctx, homeBase);
    const cut = threat ? this.cutOffPoint(threat.pos, homeBase) : null;
    const cutsOff = cut !== null && !this.pinnedSupport
      && (this.job === 'holder' || this.job === 'builder');
    // A gun crew squad holds the gun, not a separate post: if a squadmate is
    // manning a friendly cannon or mortar, the rest of the squad guards it and
    // runs packs to it when it runs low (supplyGun above).
    let crewGun: BotTargetInfo | undefined;
    for (const mate of ctx.targets) {
      if (mate.id === this.id || mate.isDead || mate.team !== this.team) continue;
      if (mate.squadId !== this.squadId || !mate.manningGun) continue;
      const mx = mate.position.x - this.position.x, mz = mate.position.z - this.position.z;
      if (mx * mx + mz * mz < 45 * 45) { crewGun = mate; break; }
    }
    if (cutsOff) {
      // Rebuild the post only after the threat has moved well clear of it: a
      // post that follows the carrier every tick would never finish a trench.
      if (!this.defendPostThreat || !this.defendPost
        || Math.hypot(this.defendPost.x - cut.x, this.defendPost.z - cut.z) > BOT_ADAPT.postRebuildMetres) {
        this.defendPost = { x: cut.x + this.laneSeed * 5, y: GROUND_LEVEL, z: cut.z };
        this.defendPostThreat = true;
        this.defendPostScreen = false;
        this.defendPostLine = false;
      }
      this.adaptMode = 'intercept';
    } else {
      if (this.defendPostThreat) {
        this.defendPost = null;
        this.defendPostThreat = false;
        this.defendPostScreen = false;
        this.defendPostLine = false;
      }
      if (crewGun) {
        this.defendPostScreen = false;
        this.defendPostLine = false;
        this.defendPost = {
          x: crewGun.position.x + this.laneSeed * 4,
          y: GROUND_LEVEL,
          z: crewGun.position.z + towardEnemy * 4,
        };
      } else {
        // The home post sits on one shared line in front of the stand. Lanes
        // snap to a trench-width grid, so a squad's 9-wide walls touch and read
        // as one long trench instead of separate sheds. A holder's screen moves
        // it out when a fight is near; a builder holds here and digs.
        // A holder follows the fight without chasing it: when an enemy is in
        // the forward band around our stand, the post steps out toward that
        // enemy, leashed to holderScreenMetres. The squad digs where the fight
        // is, then walks back when the band is clear. The post moves only after
        // a real shift, so a trench on it still gets finished.
        const screen = this.job === 'holder' ? this.holderScreenPoint(ctx, homeBase) : null;
        if (screen) {
          if (!this.defendPostScreen || !this.defendPost
            || Math.hypot(this.defendPost.x - screen.x, this.defendPost.z - screen.z)
              > BOT_ADAPT.holderScreenRebuildMetres) {
            this.defendPost = screen;
            this.defendPostScreen = true;
            this.defendPostLine = false;
          }
        } else if (this.defendPostScreen) {
          this.defendPost = linePost;
          this.defendPostScreen = false;
          this.defendPostLine = true;
        } else if (!this.defendPost) {
          this.defendPost = linePost;
          this.defendPostLine = true;
        }
      }
    }
    const post = this.defendPost;
    const lineCenter = { x: Math.round(linePost.x), z: Math.round(linePost.z) };
    // A home-line defender repairs the line while it walks to its post or from
    // a screen post. A cut-off or gun-crew errand owns the bot instead.
    const repairHomeLine = (): boolean => {
      if (cutsOff || crewGun || t - this.lastLineFillAt <= 4) return false;
      this.lastLineFillAt = t;
      return this.startLineFill(ctx, lineCenter, towardEnemy);
    };

    // A carrier heading for our flag outranks the post: cut it off at the
    // point between it and our stand. It need not be the nearest visible
    // enemy: the flag is the objective, not the rifleman beside the runner.
    const carrier = threat?.carried ? threat.target : null;
    if (carrier && cut && cutsOff) {
      this.adaptMode = 'intercept';
      const carrierDist = Math.hypot(carrier.position.x - this.position.x, carrier.position.z - this.position.z);
      // Rifle fire from the post while the carrier closes.
      if (carrierDist < 50) this.aimAndShoot(carrier, ctx, t);
      // A holder or builder does not sprint into the carrier: its post has
      // already moved to the cut-off point, so it walks there and digs. The
      // trench sits where the carrier must pass, and the wave still chases.
      // A pinned gun crew or garrison member keeps its own post or gun.
    }

    const dPost = Math.hypot(post.x - this.position.x, post.z - this.position.z);
    if (dPost > 2.5) {
      // Walking back to the post is no reason to leave the line open: check
      // for a home-line hole on the way, so a dead or busy lane bot is covered.
      if (repairHomeLine()) return;
      this.moveTo(post, dtOf(ctx), ctx, true);
    } else {
      this.velocity.x = 0;
      this.velocity.z = 0;
      this.snapToGround(ctx);
      this.faceToward(homeBase.x, homeBase.z + towardEnemy * 100);
      // Build before contact, not only after being shot. A prepared engineer
      // turns the post into cover; waiting for `pinnedDownUntil` meant most
      // support bots died before placing more than a couple of blocks.
      const quietPost = !enemy || dist > 32;
      const underFire = t < this.pinnedDownUntil;
      // A gun for the post, whenever the workshop can pay for one. A base
      // engineer's post is part of the garrison, so it takes the defensive pick.
      this.tryGunBuild(ctx, { x: Math.round(post.x), z: Math.round(post.z) }, t,
        this.baseEngineer ? 'base' : 'front');
      // A home-line wall must be the full 9-column trench (24 blocks with its
      // end parapets) or it leaves a hole at the edge of its lane. Off the
      // line, engineers may still build the structure they can afford.
      // Pin the plan to the post, not the body's rounded spot: a body a metre
      // off the grid shifted its wall row and opened gaps in the front line.
      const center = { x: Math.round(post.x), z: Math.round(post.z) };
      const ready = t - this.lastTrenchAt > 16 && (quietPost || underFire);
      // Once a lane stands, keep watching the line: a shell hole or a cell
      // refused while someone stood in it is refilled on the next look.
      if (this.defendPostLine && ready && this.fortifyStage === 0 && this.remainingBlocks >= 24) {
        this.startStructure(ctx, 'trench', center, undefined, undefined, true);
        if (this.trenchPlan) return;
      }
      // Repair runs even under contact: waiting for a quiet post left one
      // shelled column open for minutes while the fight went on. Any defender
      // on home-line duty closes any hole, not only its own lane: the lane's
      // bot may be dead, fighting or manning a gun.
      if (repairHomeLine()) return;
      if (this.defendPostLine) {
        if (ready) this.lastTrenchAt = t;
      } else if (
        ready &&
        this.fortifyStage === 0 &&
        this.remainingBlocks >= 14 &&
        (this.engineer || this.remainingBlocks >= 20)
      ) {
        this.startStructure(ctx, undefined, center);
        return;
      }
    }

    if (enemy && dist < 65) this.aimAndShoot(enemy, ctx, t);
    if (enemy && dist < 25) this.buildPanicCover(enemy.position, ctx, t);
  }

  /**
   * Top up a dry friendly cannon or mortar on the way to the fight: walk to
   * the gun, load one pack out of team stock, carry on. Reach, team, room and
   * price are re-checked server-side in the context's `load`, so the AI can
   * only do what a human gunner could. Returns true while the errand owns the
   * tick.
   */
  private supplyGun(
    ctx: BotContext,
    t: number,
    enemy: BotTargetInfo | null,
    enemyDist: number,
  ): boolean {
    const guns = ctx.guns;
    if (!guns?.supplyNear || !guns.load) return false;
    if (this.carryingFlag || t < this.gunSupplyCooldownUntil) return false;
    // A fight in front of the gun is the fight, not the errand.
    if (enemy && enemyDist < GUN_SUPPLY_FIGHT_RANGE) return false;
    if (!GUN_SUPPLY_STATES.has(this.botState)) return false;
    const gun = guns.supplyNear(this, GUN_SUPPLY_RADIUS);
    if (!gun) return false;
    const distance = Math.hypot(gun.position.x - this.position.x, gun.position.z - this.position.z);
    if (distance > EMPLACEMENT_USE_REACH - 0.4) {
      this.moveTo(gun.position, dtOf(ctx), ctx, false);
      return true;
    }
    this.gunSupplyCooldownUntil = t + (guns.load(this, gun.id) ? GUN_SUPPLY_COOLDOWN_SECONDS : 8);
    return true;
  }

  /**
   * Work a friendly gun: walk up to it, then aim and fire through the seat.
   * The server owns the seat, so its arc, reload, ammo and exit spot are all
   * re-checked there; the AI only picks which visible enemy to point at.
   */
  private doManGun(seat: BotGunSeat, enemy: BotTargetInfo | null, ctx: BotContext, t: number, flag: { x: number; z: number }): void {
    const guns = ctx.guns;
    if (!guns) return;
    const seated = guns.manned(this);

    // A flag comes first: the seat would hold a carrier in place.
    if (this.carryingFlag) {
      if (seated) guns.leave(this);
      this.transition('RETURN', t, 60);
      return;
    }
    // A shell gun down to its last pack is worth topping up before it runs
    // dry: step out and let supplyGun load a pack from team stock. The gun
    // stays where it is and the seat is free for the next crew.
    const packRounds = SHELL_PACK_ROUNDS[seat.kind as keyof typeof SHELL_PACK_ROUNDS] ?? 0;
    const lowShells = packRounds > 0 && seat.ammo <= packRounds
      && this.hp > this.maxHp * 0.35
      && (ctx.teamStock?.(this) ?? 0) >= SHELL_PACK_COST;
    if (lowShells) {
      if (seated) guns.leave(this);
      this.gunCooldownUntil = t + 10;
      this.transition('ADVANCE', t, 8);
      return;
    }

    // A dry belt, a wrecked nest or a losing fight sends the bot back to its
    // post; the seat stays ready for the next defender. A dry shell gun sends
    // the bot to ADVANCE so the supply errand can refill it.
    if (botShouldLeaveGun({ ammo: seat.ammo, hp: this.hp, maxHp: this.maxHp })) {
      if (seated) guns.leave(this);
      this.gunCooldownUntil = t + 10;
      const dry = seat.ammo <= 0;
      this.transition(dry ? 'ADVANCE' : (this.role === 'support' ? 'DEFEND' : 'ADVANCE'), t, 8);
      return;
    }

    if (!seated) {
      // Walk to the nest, but give up if it cannot be reached inside one state
      // window instead of grinding against its sandbags forever.
      if (t >= this.stateUntil) {
        this.gunCooldownUntil = t + 15;
        this.transition(this.role === 'support' ? 'DEFEND' : 'ADVANCE', t, 8);
        return;
      }
      const distance = Math.hypot(seat.position.x - this.position.x, seat.position.z - this.position.z);
      if (distance > EMPLACEMENT_MOUNT_REACH - 0.25) {
        this.moveTo(seat.position, dtOf(ctx), ctx, false);
        return;
      }
      if (guns.mount(this, seat.id)) this.gunIdleAt = t;
      return;
    }

    // A target only counts if this gun can actually bear on it. A cannon has a
    // 60° arc and a mortar a 25m dead zone, so a gunner handed an impossible
    // target used to sit in the seat indefinitely without firing a round
    // (measured: a cannon crewed 25 times, zero rounds fired).
    const bears = enemy ? this.gunCanBear(seat, enemy, ctx) : false;
    if (bears) this.gunIdleAt = t;
    // A shell gun with nothing in sight still has work: a mortar drops its
    // rounds over cover and a cannon puts one on a knot of bodies it can only
    // hear. The offline Dev Mode crew fires the same way (its
    // findNestAreaTarget), so a public-server gunner is not idle where a Dev
    // Mode one would be firing.
    const shellGun = seat.kind === 'cannon' || seat.kind === 'mortar';
    const area = !bears && shellGun ? this.findGunAreaTarget(seat, ctx, flag) : null;
    if (!bears && !area) {
      // Nothing this gun can shoot at for a long stretch: go back to the post.
      if (botShouldAbandonIdleGun(t - this.gunIdleAt)) {
        guns.leave(this);
        this.gunCooldownUntil = t + 10;
        this.transition(this.role === 'support' ? 'DEFEND' : 'ADVANCE', t, 8);
      }
      return;
    }

    // Aim from the nest's own muzzle at the target's torso. The server clamps
    // the yaw to the gun's arc and reads the pitch when the round leaves.
    const origin = { x: seated.position.x, y: seated.position.y + EMPLACEMENT_GUN_HEIGHT, z: seated.position.z };
    const raw = bears && enemy
      ? { x: enemy.position.x, y: enemy.position.y + 1.0, z: enemy.position.z }
      : { x: area!.x, y: area!.y, z: area!.z };
    // Lead the shot by its own flight time: a mortar's round is seconds in the
    // air, and a body at a run is a ring's width past where it stood.
    const aim = this.leadGunAim(seat, raw, bears ? enemy : null, ctx);
    const dx = aim.x - origin.x;
    const dz = aim.z - origin.z;
    const distance = Math.hypot(dx, aim.y - origin.y, dz);
    const yaw = Math.atan2(-dx, -dz);
    guns.aim(this, aim);

    if (bears) {
      // Fire only at targets the gun actually bears on: a clamped shot would
      // just chew the belt against its own sandbags.
      const offset = Math.atan2(Math.sin(yaw - seated.baseYaw), Math.cos(yaw - seated.baseYaw));
      if (Math.abs(offset) > seated.arc / 2 + 1e-3) return;
      if (distance < seated.minRange || distance > seated.maxRange) return;
      if (!ctx.canSee(origin, raw)) return;

      // The same human reaction beat as a rifle shot, for a new target only.
      if (this.aimTargetId !== enemy!.id) {
        this.aimTargetId = enemy!.id;
        this.aimTargetAt = t + TARGET_ACQUISITION_MIN + Math.random() * TARGET_ACQUISITION_VARIANCE;
      }
      if (t < this.aimTargetAt) return;
    } else {
      // Area fire is a steady beat, not a reaction to a body: the seat is busy.
      this.gunIdleAt = t;
    }

    // A round about to land on the nest spoils the sight picture: the body
    // stays in the seat and holds the trigger until it has settled.
    if (this.holdsFire(t)) return;
    guns.fire(this, aim);
  }

  /**
   * The point a shell gun drops area fire on when nothing is in sight: the
   * biggest knot of enemy bodies inside the gun's band (a mortar needs no line
   * of sight, a cannon does), then the enemy flag stand, which is where the
   * other team keeps walking.
   */
  private findGunAreaTarget(seat: BotGunSeat, ctx: BotContext, flag: { x: number; z: number }): Position | null {
    const origin = { x: seat.position.x, y: seat.position.y + EMPLACEMENT_GUN_HEIGHT, z: seat.position.z };
    const inBand = (x: number, z: number): boolean => {
      const flat = Math.hypot(x - origin.x, z - origin.z);
      return flat >= Math.max(1, seat.minRange) && flat <= seat.maxRange;
    };
    // Bodies and enemy builds are both worth a round. A manned gun gets a
    // counter-battery bonus, and a standing structure a smaller one, so a shell
    // gun answers the enemy's guns instead of only farming infantry.
    const candidates = ctx.targets.filter((target) =>
      !target.isDead && target.team !== this.team
      && inBand(target.position.x, target.position.z));
    const scored = candidates.map((target) => ({
      point: { x: target.position.x, y: target.position.y, z: target.position.z },
      score: candidates.filter((other) => !other.emplacement && Math.hypot(
        other.position.x - target.position.x, other.position.z - target.position.z,
      ) <= 6).length * 1000
        + (target.emplacement ? (target.emplacement.manned ? 400 : 250) : 0)
        - Math.hypot(target.position.x - origin.x, target.position.z - origin.z),
    }));
    if (flag && inBand(flag.x, flag.z)) {
      scored.push({
        point: { x: flag.x, y: ctx.world.getGroundHeight(flag.x, flag.z), z: flag.z },
        score: -Math.hypot(flag.x - origin.x, flag.z - origin.z),
      });
    }
    scored.sort((a, b) => b.score - a.score);
    for (const entry of scored) {
      const point = {
        x: entry.point.x,
        y: ctx.world.getGroundHeight(entry.point.x, entry.point.z),
        z: entry.point.z,
      };
      // A cannon fires flat, so it takes the first point its line reaches; a
      // mortar's arc is what carries a round over the cover in between.
      if (seat.kind === 'cannon' && !ctx.canSee(origin, { x: point.x, y: point.y + 1, z: point.z })) continue;
      return point;
    }
    return null;
  }

  /**
   * Where a shell gun should aim at a running body: ahead of it by the flight
   * of the round it is about to fire. The flight is solved with the arc the gun
   * actually uses (a mortar's high arc, a cannon's flat line), so the lead
   * matches the shot it leads.
   */
  private leadGunAim(seat: BotGunSeat, aim: Position, target: BotTargetInfo | null, ctx: BotContext): Position {
    if (seat.kind !== 'cannon' && seat.kind !== 'mortar') return aim;
    const velocity = target?.velocity;
    if (!velocity || Math.hypot(velocity.x, velocity.z) <= 0.05) return aim;
    const origin = { x: seat.position.x, y: seat.position.y + EMPLACEMENT_GUN_HEIGHT, z: seat.position.z };
    const led = ledShellPoint(
      seat.kind, origin, aim, velocity, (x, z) => ctx.world.getGroundHeight(x, z),
    );
    // The pitch is solved from the aim's own height when the round leaves.
    return { x: led.x, y: aim.y, z: led.z };
  }

  /** Can this gun put a round on that target at all? Arc, range band and LOS
   *  are exactly the checks the shot itself would face, so the AI never holds a
   *  seat it cannot shoot from. */
  private gunCanBear(seat: BotGunSeat, enemy: BotTargetInfo, ctx: BotContext): boolean {
    const origin = { x: seat.position.x, y: seat.position.y + EMPLACEMENT_GUN_HEIGHT, z: seat.position.z };
    const aim = { x: enemy.position.x, y: enemy.position.y + 1.0, z: enemy.position.z };
    const dx = aim.x - origin.x;
    const dz = aim.z - origin.z;
    const distance = Math.hypot(dx, aim.y - origin.y, dz);
    if (distance < seat.minRange || distance > seat.maxRange) return false;
    const yaw = Math.atan2(-dx, -dz);
    const offset = Math.atan2(Math.sin(yaw - seat.baseYaw), Math.cos(yaw - seat.baseYaw));
    if (Math.abs(offset) > seat.arc / 2 + 1e-3) return false;
    return ctx.canSee(origin, aim);
  }

  private doBuild(ctx: BotContext, enemyFlag: { x: number; z: number }, t: number): void {
    // Engineer work: generate one blueprint (bastion + L ramp) on entry, then
    // consume it cell by cell. If a friendly structure already exists in the
    // area, link our wall onto it instead of building an isolated shed.
    if (!this.buildPlan) {
      if (this.inSpawnBuildZone(this.position.z)) {
        this.transition('GRABFLAG', t, 10);
        return;
      }
      const towardEnemy = enemyFlag.z > this.position.z ? 1 : -1;
      const center = { x: Math.round(this.position.x), z: Math.round(this.position.z) };
      const plan = this.chooseStructure(ctx, center, towardEnemy);
      this.buildPlan = plan ? plan.cells : [];
      if (plan) {
        this.lastStructureKind = plan.kind;
        this.structuresStarted[plan.kind] += 1;
        this.structureBlocksPlaced = 0;
      }
      if (this.buildPlan.length === 0) {
        this.transition('GRABFLAG', t, 10);
        return;
      }
    }
    // Move to the worksite (first cell's ground position) until we're close
    const site = this.buildPlan[0];
    const near: Position = { x: site.x + 0.5, y: GROUND_LEVEL, z: site.z + 2.5 };
    const d = Math.hypot(near.x - this.position.x, near.z - this.position.z);
    if (d > 3) {
      this.moveTo(near, dtOf(ctx), ctx, true);
      return;
    }
    // Pace: one placed block every TRENCH_BUILD_INTERVAL seconds
    this.trenchPaceTick += dtOf(ctx);
    if (this.trenchPaceTick >= TRENCH_BUILD_INTERVAL && this.remainingBlocks > 0) {
      this.trenchPaceTick -= TRENCH_BUILD_INTERVAL;
      let attempts = 0;
      while (this.buildPlan.length > 0 && attempts < 8) {
        const cell = this.buildPlan.shift()!;
        attempts++;
        if (!ctx.world.canBuild(cell.x, cell.y, cell.z)) continue;
        if (this.cellOverlapsBody(cell)) continue;
        ctx.buildBlock(this, { x: cell.x, y: cell.y, z: cell.z });
        this.botBlocks--;
        this.blocksPlaced++;
        this.structureBlocksPlaced++;
        break;
      }
    }
    if (this.buildPlan.length === 0 || this.remainingBlocks <= 1 || t >= this.stateUntil + 8) {
      if (this.buildPlan.length === 0 && this.structureBlocksPlaced > 0) {
        if (this.lastStructureKind) this.structuresCompleted[this.lastStructureKind]++;
        // Walls are up: the engineer's next job is a gun covering them.
        this.tryGunBuild(ctx, { x: Math.round(this.position.x), z: Math.round(this.position.z) }, t);
      }
      this.buildPlan = null;
      this.structureBlocksPlaced = 0;
      this.transition('GRABFLAG', t, 10);
    }
  }

  private doRetreat(ctx: BotContext, homeBase: { x: number; z: number }, t: number): void {
    const step = dtOf(ctx);
    // Dropping a short column between the body and its last shooter gives the
    // withdrawal real cover, not just distance. buildPanicCover throttles
    // itself and refuses to wall off the body's own lane.
    if (this.lastAttackedAt > 0 && t - this.lastAttackedAt < 2.5) {
      const attacker = ctx.targets.find((target) => target.id === this.lastAttackerId);
      if (attacker) this.buildPanicCover(attacker.position, ctx, t);
    }
    // A recovery leg owns the withdrawal only until the body reaches it:
    // standing on the leg for the rest of its timer wasted the retreat window.
    const leg = this.waypoint;
    const reachedLeg = !leg || t >= this.wanderUntil ||
      Math.hypot(leg.x - this.position.x, leg.z - this.position.z) <= 2;
    const retreatGoal: Position = reachedLeg
      ? { x: homeBase.x, y: GROUND_LEVEL, z: homeBase.z + (this.team === 'blue' ? -18 : 18) }
      : leg;
    this.moveTo(retreatGoal, step, ctx, true);
    // The withdrawal is time-boxed rather than waiting for health: a bot under
    // fire does not heal, so a "leave once hp > 45" gate never came true and
    // low-HP bots sat at the rear for the rest of the round. Rejoin when the
    // retreat window expires, then only fall back again after a cooldown so
    // they don't ping-pong.
    if (t >= this.stateUntil) {
      this.retreatCooldownUntil = t + RETREAT_COOLDOWN_SECONDS;
      this.transition('ADVANCE', t, 6);
    }
  }

  // ---------------- Trench building ----------------

  /**
   * Lay out a trench plan: a fighting position perpendicular to the advance
   * axis, centered on the bot. Smarts:
   *  - adaptive length from the remaining block budget (short wall when low)
   *  - follows the terrain contour: each column's height is measured at its
   *    own X so the wall stays exactly 2 blocks high even on slopes
   *  - parapet steps at both ends for firing over
   *  - an overhead roof strip when the bot was pinned down while digging
   * Cells are consumed one per paced tick in doTrench(), so the trench rises
   * progressively like real engineers working.
   */
  // ---------------- Defensive structure pool ----------------

  /** Every structure a builder can choose from. */
  private static readonly STRUCTURE_KINDS: StructureKind[] = [
    'trench',
    'l-trench',
    'bunker',
    'bunker-ports',
  ];

  /**
   * Start digging/building a defensive structure at the bot's position.
   * Picks randomly from the structures that are affordable and valid for the
   * terrain here; a `forced` kind is used by tests and diagnostics.
   */
  private startStructure(
    ctx: BotContext,
    forced?: StructureKind,
    centerOverride?: { x: number; z: number },
    preferred?: StructureKind[],
    flush?: { centerX: number; half: number; z: number; side: 1 | -1; roofY?: number },
    onLine = false,
  ): void {
    this.trenchOnLine = onLine;
    const enemyFlag = this.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    const towardEnemy = enemyFlag.z > this.position.z ? 1 : -1;
    const wanted = centerOverride ?? { x: Math.round(this.position.x), z: Math.round(this.position.z) };
    if (this.inSpawnBuildZone(wanted.z)) {
      // No structures in the rear spawn area, whatever asked for them.
      this.lastTrenchAt = ctx.serverTime;
      this.transition('ADVANCE', ctx.serverTime, 3);
      return;
    }
    // A new wall links onto the nearest wall on its own row, so separate
    // pieces grow into one trench line. Only a defending holder or builder
    // joins a line: an assault engineer builds its own firebase, and a bunker
    // there must stay a bunker. A caller that pins the centre (base work,
    // threat line, extension) keeps it.
    const defender = this.job === 'holder' || this.job === 'builder';
    const linked = centerOverride || !defender
      ? null
      : this.linkTrenchCenter(ctx, wanted, towardEnemy);
    // A linked structure always continues the line as a straight trench. A
    // random bunker beside a wall would only make another short piece.
    const plan = this.chooseStructure(
      ctx, linked ?? wanted, towardEnemy, linked ? 'trench' : forced, preferred, flush,
    );
    this.lastTrenchAt = ctx.serverTime;
    if (!plan || plan.cells.some((c) => this.inSpawnBuildZone(c.z))) {
      // Nothing affordable or valid on this ground: don't stand around "digging".
      this.transition('ADVANCE', ctx.serverTime, 3);
      return;
    }
    const center = plan.center;
    // The whole structure keeps its width even when a squadmate takes half.
    const planHalf = plan.half;
    // Co-work: a nearby free squad follower takes the far half of the plan,
    // so the position rises from both ends at the same paced beat.
    const shared = ctx.squadAssist?.(this, plan.cells, center, ctx.serverTime) ?? null;
    if (shared && shared.length > 0) plan.cells = shared;
    this.lastStructureKind = plan.kind;
    // A trench dug while our flag is out is a trench on the threat (and the
    // soak reports how many the defenders raised there).
    if (this.adaptMode === 'intercept') this.trenchesAtThreat++;
    this.assistingBuild = false;
    this.structuresStarted[plan.kind]++;
    this.structureBlocksPlaced = 0;
    this.trenchPlan = plan.cells;
    this.trenchWallHalf = planHalf;
    this.digPlan = plan.dig.length > 0 ? [...plan.dig] : null;
    this.lastTrenchCell = 0;
    this.trenchPaceTick = 0;
    this.trenchDoneAt = null;
    this.trenchCenter = { x: center.x, y: GROUND_LEVEL, z: center.z };
    this.transition('TRENCH', ctx.serverTime, 14);
  }

  /** Finish a home-line wall by filling its missing wall columns (2 courses
   *  each). Once any lane is complete, defenders can close holes anywhere on
   *  the line, including a fully empty lane. */
  private startLineFill(
    ctx: BotContext,
    center: { x: number; z: number },
    towardEnemy: number,
  ): boolean {
    if (this.inSpawnBuildZone(center.z)) return false;
    const half = 4;
    const wallZ = center.z + towardEnemy * 2;
    const homeX = this.team === 'blue' ? BLUE_FLAG_POS.x : RED_FLAG_POS.x;
    const lineHalf = Math.round(BOT_TRENCH.laneSpreadMetres);
    // Read the wall row column by column straight from the type array. The
    // old scan copied every modified voxel in the map (thousands late in a
    // round, plus an array allocation) on every repair check.
    const builtAt = new Map<number, number[]>();
    for (let x = homeX - lineHalf; x <= homeX + lineHalf; x++) {
      const ys: number[] = [];
      for (let y = HOME_LINE_BAND_MIN; y <= HOME_LINE_BAND_MAX; y++) {
        if (this.typeAt(ctx, x, y, wallZ) === VOXEL_BUILT) ys.push(y);
      }
      if (ys.length > 0) builtAt.set(x, ys);
    }
    // Base height of the wall course at x. A high leftover block (a parapet
    // or roof stub) must not become the new base: stacking on it raised a
    // thin spire above the line.
    const baseYAt = (x: number): number => {
      const ys = builtAt.get(x);
      if (!ys || ys.length === 0) return ctx.world.getGroundHeight(x, wallZ);
      const low = Math.min(...ys);
      return ctx.world.getGroundHeightBelow?.(x, low - 2, wallZ) ?? low;
    };
    const isBay = (x: number): boolean => isHomeLineBay(this.team, x, homeX);
    let ownLaneStarted = false;
    for (let x = center.x - half; x <= center.x + half; x++) {
      if (builtAt.has(x)) {
        ownLaneStarted = true;
        break;
      }
    }
    // Once one full home-line lane stands (cover columns two courses, firing
    // bays base plus fire step) the home line is established, and any defender
    // may close a hole anywhere on it: a shell can flatten a whole lane, and
    // the lane's assigned bot may be dead or busy. A lane with no wall yet
    // waits for its own full plan until then. A column only counts when its
    // ground-level wall base and its cover top or fire step stand: high
    // leftover blocks are not a lane.
    const laneComplete = (laneX: number): boolean => {
      for (let x = laneX - half; x <= laneX + half; x++) {
        const ys = builtAt.get(x);
        if (!ys || ys.length === 0) return false;
        const baseY = baseYAt(x);
        if (!ys.includes(baseY)) return false;
        // A firing bay stands complete with the base course plus its fire
        // step, or with the old two-course cover; a cover column needs both.
        if (isBay(x)) {
          if (!ys.includes(baseY + 1) && !this.hasFireStep(ctx, x, center.z)) return false;
        } else if (!ys.includes(baseY + 1)) {
          return false;
        }
      }
      return true;
    };
    let lineEstablished = false;
    for (
      let laneX = homeX - lineHalf + half;
      laneX <= homeX + lineHalf - half;
      laneX += BOT_TRENCH.lineSpacingMetres
    ) {
      if (laneComplete(laneX)) {
        lineEstablished = true;
        break;
      }
    }
    if (!lineEstablished && !ownLaneStarted) return false;
    const columns: number[] = [];
    if (lineEstablished) {
      // Close gaps anywhere on the line, including a fully empty lane (a shell
      // flattening, or a lane whose defender left before digging). Once one
      // full lane stands the whole 45-column line is the objective: nearest
      // first, so a limited budget fixes the closest gaps.
      for (let x = homeX - lineHalf; x <= homeX + lineHalf; x++) columns.push(x);
      columns.sort((a, b) => Math.abs(a - center.x) - Math.abs(b - center.x));
    } else {
      for (let dx = -half; dx <= half; dx++) columns.push(center.x + dx);
    }
    const cells: TrenchCell[] = [];
    const planned = new Set<string>();
    for (const x of columns) {
      if (cells.length >= this.remainingBlocks) break;
      const builtYs = builtAt.get(x) ?? [];
      const baseY = baseYAt(x);
      const bay = isBay(x);
      const stepThere = bay && this.hasFireStep(ctx, x, center.z);
      // A cover column needs both wall courses; a firing bay needs the base
      // course and its fire step (or the old two-course cover). A high
      // leftover block does not count as a finished column.
      if (builtYs.includes(baseY) && builtYs.includes(baseY + 1)) continue;
      if (bay && builtYs.includes(baseY) && stepThere) continue;
      const wallCourses = bay && !builtYs.includes(baseY + 1) ? 1 : 2;
      for (let h = 0; h < wallCourses; h++) {
        if (cells.length >= this.remainingBlocks) break;
        const y = baseY + h;
        if (builtYs.includes(y)) continue;
        const key = `${x},${y},${wallZ}`;
        const below = `${x},${y - 1},${wallZ}`;
        const placeable = ctx.world.canBuild(x, y, wallZ)
          || builtYs.includes(y - 1) || planned.has(below);
        if (!placeable) continue;
        cells.push({ x, y, z: wallZ });
        planned.add(key);
      }
      if (bay && !builtYs.includes(baseY + 1) && !stepThere
        && cells.length < this.remainingBlocks) {
        // A stray block above the floor raises getGroundHeight; keep the step
        // at the natural trench floor (or lower on a crater floor).
        const stepY = Math.min(ctx.world.getGroundHeight(x, center.z), naturalGroundHeight(x, center.z));
        if (this.typeAt(ctx, x, stepY, center.z) !== VOXEL_BUILT
          && ctx.world.canBuild(x, stepY, center.z)) {
          cells.push({ x, y: stepY, z: center.z, step: true });
        }
      }
    }
    // The wall stands on these columns: dig the trench floor behind it where
    // the ground is still at natural height. Keep the wall task first so a
    // hole is closed before any digging starts.
    const digCells: TrenchCell[] = [];
    if (cells.length === 0 && ctx.digBlock) {
      const digZ = center.z;
      for (const x of columns) {
        if (digCells.length >= HOME_LINE_DIG_PLAN_LIMIT) break;
        if (isBay(x)) continue;
        const builtYs = builtAt.get(x);
        if (!builtYs || builtYs.length < 2) continue;
        const baseY = baseYAt(x);
        if (!builtYs.includes(baseY) || !builtYs.includes(baseY + 1)) continue;
        const targetGround = naturalGroundHeight(x, digZ) - 1;
        const ground = ctx.world.getGroundHeight(x, digZ);
        if (ground <= targetGround) continue;
        const y = ground - 1;
        if (!ctx.world.isSolid(x, y, digZ)) continue;
        if (this.typeAt(ctx, x, y, digZ) === VOXEL_BUILT) continue;
        digCells.push({ x, y, z: digZ });
      }
      if (digCells.length === 0) return false;
    } else if (cells.length === 0) {
      return false;
    }
    this.lastTrenchAt = ctx.serverTime;
    this.lastStructureKind = 'trench';
    this.assistingBuild = false;
    this.structureBlocksPlaced = 0;
    this.trenchPlan = cells;
    this.trenchWallHalf = half;
    this.digPlan = digCells.length > 0 ? digCells : null;
    this.lastTrenchCell = 0;
    this.trenchPaceTick = 0;
    this.trenchDoneAt = null;
    this.trenchOnLine = true;
    // Walk to the gap being repaired, not to the bot's own lane centre: a
    // neighbour lane can be 18 m away.
    const planXs = [...new Set((digCells.length > 0 ? digCells : cells).map((c) => c.x))];
    const workX = planXs.reduce((sum, x) => sum + x, 0) / planXs.length;
    this.trenchCenter = { x: workX, y: GROUND_LEVEL, z: center.z };
    this.transition('TRENCH', ctx.serverTime, 14);
    return true;
  }

  /** True when a built wall column stands in this bot's own home-line lane. */
  private hasHomeLineLane(ctx: BotContext, home: { x: number; z: number }): boolean {
    const towardEnemy = this.team === 'blue' ? 1 : -1;
    const wallZ = home.z + towardEnemy * (BOT_TRENCH.homeLineMetres + 2);
    const laneX = Math.round(home.x + this.lineLaneOffset);
    // Type-only read: getVoxel allocates for untouched terrain, and this gate
    // runs for every support bot each tick while it looks for a gun or a sortie.
    for (let dx = -4; dx <= 4; dx++) {
      for (let y = HOME_LINE_BAND_MIN; y <= HOME_LINE_BAND_MAX; y++) {
        if (this.typeAt(ctx, laneX + dx, y, wallZ) === VOXEL_BUILT) return true;
      }
    }
    return false;
  }

  /**
   * The base engineer's build order: a firing-port bunker covering the home
   * approach, a second position beside it, then a gun behind those walls. It
   * runs before the wave leaves and keeps its stage across a respawn, so a bot
   * finishes the position it started instead of scattering blocks each life.
   */
  private startBaseWork(ctx: BotContext, t: number): void {
    if (!this.basePost) this.basePost = this.chooseBasePost(ctx);
    const post = this.basePost;

    if (this.baseStage === 0) {
      // The base plan owns this life's one firebase; the generic support annex
      // would only duplicate the second position built below.
      this.fortifyStage = 2;
      this.startStructure(ctx, undefined, { x: Math.round(post.x), z: Math.round(post.z) },
        ['bunker-ports', 'bunker', 'l-trench', 'trench']);
      // Keep the main wall width and roof line so the annex can sit flush
      // against it as one compound.
      if (this.trenchPlan) {
        this.baseHalf = this.trenchWallHalf;
        this.baseMainKind = this.lastStructureKind;
        const roofs = this.trenchPlan.filter((c) => c.roof);
        this.baseRoofY = roofs.length > 0 ? roofs[0].y : null;
      }
      // Rough ground can refuse every plan: do not stand at an empty site.
      this.baseStage = this.trenchPlan ? 1 : 3;
      return;
    }
    if (this.baseStage === 1) {
      if (this.remainingBlocks >= 10) {
        const side = this.laneSeed >= 0 ? 1 : -1;
        const mainX = Math.round(post.x);
        const mainZ = Math.round(post.z);
        const half = this.baseHalf;
        const mainKind: StructureKind = this.baseMainKind ?? 'bunker-ports';
        const preferred = ([mainKind, 'bunker-ports', 'bunker', 'l-trench'] as StructureKind[])
          .filter((k, i, arr) => arr.indexOf(k) === i);
        this.startStructure(ctx, undefined,
          { x: mainX + side * (half + 1 + this.flushKindHalfWidth(mainKind)), z: mainZ },
          preferred,
          {
            centerX: mainX, half, z: mainZ, side,
            roofY: this.baseRoofY ?? undefined,
          });
        this.baseStage = 2;
        if (this.trenchPlan) return;
      } else {
        this.baseStage = 2;
      }
    }
    if (this.baseStage === 2) {
      if (t < this.baseGunRetryAt) {
        // Backoff before the next spot. The stage stays open; the first
        // decision after the wait tries again.
        this.transition('ADVANCE', t, this.baseGunRetryAt - t);
        return;
      }
      const built = this.tryGunBuild(
        ctx, this.baseGunSpot(post, BASE_GUN_ATTEMPTS[this.baseGunTries]), t, 'base');
      if (built) {
        this.baseStage = 3;
        return;
      }
      // No stock is a supply job, not a refused spot: the trip keeps the stage
      // open and the gun is tried again once the bench can pay for it. The wait
      // is bounded for the same reason as above.
      if (this.benchSupplyDue) {
        if (t - this.benchSupplySince < BASE_SUPPLY_PATIENCE_SECONDS) return;
        this.benchSupplyDue = false;
        this.benchSupplyNeed = 0;
        this.benchSupplySince = 0;
      }
      this.baseGunTries += 1;
      const next = BASE_GUN_ATTEMPTS[this.baseGunTries];
      if (!next) {
        // Bounded: the ground here will not take a gun and the engineer has a
        // war to fight, so only now does the position finish unarmed.
        this.baseStage = 3;
        return;
      }
      this.baseGunRetryAt = t + next.wait;
      this.transition('ADVANCE', t, next.wait);
      return;
    }
    this.baseStage = 3;
    this.transition(this.role === 'support' ? 'DEFEND' : 'GRABFLAG', t, 10);
  }

  /** Where the base engineer fortifies: a level spot just off the enemy-facing
   *  side of the stand, with a clear lane toward the midfield and far enough
   *  out that the flag itself stays reachable. */
  private chooseBasePost(ctx: BotContext): Position {
    const home = this.team === 'blue' ? BLUE_FLAG_POS : RED_FLAG_POS;
    const enemy = this.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    const towardEnemy = enemy.z > home.z ? 1 : -1;
    const approach = { x: home.x, y: GROUND_LEVEL + 1.6, z: home.z + towardEnemy * 60 };
    let best: Position | null = null;
    let bestScore = -Infinity;
    for (const dz of [10, 13, 16, 19]) {
      for (const dx of [-14, -9, -4, 0, 4, 9, 14]) {
        const x = Math.round(home.x + dx + this.laneSeed * 4);
        const z = Math.round(home.z + towardEnemy * dz);
        if (isWorkshopProtectedCell(x, z)) continue;
        const neighbors = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, 1], [-1, 1], [1, -1]]
          .map(([ox, oz]) => ctx.world.getGroundHeight(x + ox, z + oz));
        const spread = Math.max(...neighbors) - Math.min(...neighbors);
        if (spread > 2) continue;
        const y = ctx.world.getGroundHeight(x, z);
        // Cover is only worth building where it can shoot the approach.
        const seesApproach = ctx.canSee({ x: x + 0.5, y: y + 1.6, z: z + 0.5 }, approach);
        const score =
          (seesApproach ? 4 : 0) +
          (spread === 0 ? 2 : spread === 1 ? 1 : 0) -
          Math.abs(dz - 14) * 0.2;
        if (score > bestScore) {
          bestScore = score;
          best = { x, y, z };
        }
      }
    }
    // Nothing level enough nearby: pick the standard stand-off anyway; the
    // structure planner still refuses ground it cannot wall.
    return best ?? {
      x: Math.round(home.x + this.laneSeed * 8),
      y: GROUND_LEVEL,
      z: Math.round(home.z + towardEnemy * 14),
    };
  }

  /** A base-gun attempt's search centre: the post, or a spot along the wall
   *  pulled back toward the stand so a refused scan gets different ground. */
  private baseGunSpot(
    post: Position,
    spot: { dx: number; back: number },
  ): { x: number; z: number } {
    const home = this.team === 'blue' ? BLUE_FLAG_POS : RED_FLAG_POS;
    const towardHome = Math.sign(home.z - post.z) || 1;
    return {
      x: Math.round(post.x + spot.dx),
      z: Math.round(post.z + towardHome * spot.back),
    };
  }

  /**
   * Emplace a gun for the team, angled at the enemy base. Bots have no bench,
   * so the server charges the build to the team stock and judges the spot with
   * the same rules a player's ghost gets; candidates walk outward from the
   * firebase because rough ground is the usual refusal.
   */
  tryGunBuild(
    ctx: BotContext,
    center: { x: number; z: number },
    t: number,
    purpose: 'front' | 'base' = 'front',
  ): boolean {
    if (!ctx.placeEmplacement || (!this.engineer && !this.gunCrew)) return false;
    if (t - this.lastGunAt < GUN_BUILD_COOLDOWN) return false;
    const kind = this.chooseEmplacementKind(ctx, purpose);
    if (!kind) {
      // A base engineer that cannot afford a gun has a job to do: mine the
      // bench's stockpile instead of standing at an unarmed position. Mining
      // buys stock, not slots, so a kind the team is already at its limit for
      // is not a supply job. The trip is priced from the gun the squad still
      // has room for, so a team at its nest limit mines for its cannon or
      // mortar instead of idling.
      if (purpose === 'base' && this.baseEngineer && ctx.teamStock) {
        const wanted = this.chooseWantedKind(ctx, purpose);
        const cost = wanted ? (EMPLACEMENTS[wanted as keyof typeof EMPLACEMENTS]?.cost ?? 0) : 0;
        this.benchSupplyNeed = cost;
        const due = cost > 0 && ctx.teamStock(this) < cost;
        if (due && !this.benchSupplyDue) this.benchSupplySince = t;
        this.benchSupplyDue = due;
        if (!due) this.benchSupplySince = 0;
      }
      return false;
    }
    this.lastGunAt = t;

    const enemyFlag = this.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    const dx = enemyFlag.x - center.x;
    const dz = enemyFlag.z - center.z;
    const len = Math.hypot(dx, dz) || 1;
    const fx = dx / len;
    const fz = dz / len;
    // Facing convention matches vehicles: forward is (-sin(yaw), -cos(yaw)).
    const yaw = Math.atan2(-fx, -fz);

    for (const radius of [2, 3, 4, 5, 6]) {
      for (const turn of [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.6, -1.6]) {
        const cos = Math.cos(turn);
        const sin = Math.sin(turn);
        const spot = {
          x: Math.round(center.x + (fx * cos - fz * sin) * radius),
          y: this.position.y,
          z: Math.round(center.z + (fx * sin + fz * cos) * radius),
        };
        if (ctx.placeEmplacement(this, kind, spot, yaw)) {
          this.gunsBuilt++;
          this.emplacedByKind[kind] = (this.emplacedByKind[kind] ?? 0) + 1;
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Which hardware to emplace at this firebase. Bots build the whole
   * catalogue, not just nests: a nest for the firing line, a cannon or mortar
   * for the heavy punch, a spotting post for eyes and a supply crate as a
   * forward block store. Only what the team can still pay for and has room for
   * is considered, and a kind the team has none of yet is preferred, so a
   * squad actually fields every blueprint instead of stacking nests.
   */
  private chooseEmplacementKind(ctx: BotContext, purpose: 'front' | 'base' = 'front'): string | null {
    const options = ctx.availableEmplacements?.(this);
    // No server feed (standalone bots / unit contexts): the classic nest.
    if (!options) return 'mgNest';
    if (options.length === 0) return null;
    // Base work is a garrison: a belt-fed nest is what a defending position
    // needs, with a spotting post for early warning. Take the nest whenever the
    // team can pay for one and has a slot, instead of rolling the catalogue
    // into a mortar at a position that enemies walk up to. While the nest is
    // unaffordable, hold out for the supply run rather than spending the little
    // stock there is on something else (measured: a poor bench bought two
    // supply crates at the stand and never armed it).
    if (purpose === 'base') {
      if (options.some((option) => option.kind === 'mgNest')) return 'mgNest';
      if (ctx.teamStock && ctx.teamStock(this) < EMPLACEMENTS.mgNest.cost) return null;
    }
    const weights = this.emplacementWeights(purpose);
    let total = 0;
    const scored = options.map((option) => {
      const base = weights[option.kind] ?? 1;
      const score = base * (option.standing === 0 ? 2 : 0.6);
      total += score;
      return { kind: option.kind, score };
    });
    let roll = Math.random() * total;
    for (const entry of scored) {
      roll -= entry.score;
      if (roll <= 0) return entry.kind;
    }
    return scored[scored.length - 1].kind;
  }

  /** How much this bot wants each kind, by role and by job. Shared by the
   *  affordable pick and the supply trip's target. */
  private emplacementWeights(purpose: 'front' | 'base'): Record<string, number> {
    return purpose === 'base'
      ? BOT_GUNS.weights.base
      : this.role === 'support'
        ? BOT_GUNS.weights.support
        : BOT_GUNS.weights.assault;
  }

  /**
   * The kind this bot would build if the bench could pay: the price is ignored
   * and only the team limit is checked, so a poor team still knows which gun
   * its next mining trip is for. Null when every kind is at its limit.
   */
  private chooseWantedKind(ctx: BotContext, purpose: 'front' | 'base' = 'front'): string | null {
    const options = ctx.wantedEmplacements?.(this);
    // No server feed (unit contexts): the classic nest is the wanted gun, and
    // a nest at its team limit is the only reason not to go mining.
    if (!options) {
      const free = ctx.emplacementSlotFree ? ctx.emplacementSlotFree(this, 'mgNest') : true;
      return free ? 'mgNest' : null;
    }
    if (options.length === 0) return null;
    const weights = this.emplacementWeights(purpose);
    if (purpose === 'base' && options.some((option) => option.kind === 'mgNest')) return 'mgNest';
    let best: string | null = null;
    let bestScore = 0;
    for (const option of options) {
      const score = (weights[option.kind] ?? 1) * (option.standing === 0 ? 2 : 0.6);
      if (score > bestScore) {
        bestScore = score;
        best = option.kind;
      }
    }
    return best;
  }

  /** True when the flag we are attacking is not standing on its base: a
   *  teammate (or this bot) is carrying it, or it is lying on the ground. A
   *  GRABFLAG bot that walked to the empty stand then had nothing to pick up
   *  and stood there for the rest of its state timer (measured: 18-36 s at
   *  the stand). `carryingFlag` means the enemy flag, so a carrier on our own
   *  team is the one who took the flag this bot came for; an enemy carrier
   *  runs with our flag and does not empty their stand. */
  private enemyFlagAway(ctx: BotContext): boolean {
    if (ctx.enemyFlagDropPos || this.carryingFlag) return true;
    return ctx.targets.some(cand =>
      !cand.isDead && cand.team === this.team && cand.carryingFlag,
    );
  }

  /** The enemy flag lying on the ground within `radius`, if any. */
  private nearbyEnemyDrop(ctx: BotContext, radius: number): Position | null {
    const drop = ctx.enemyFlagDropPos;
    if (!drop) return null;
    return Math.hypot(drop.x - this.position.x, drop.z - this.position.z) <= radius ? drop : null;
  }

  /** True when this squad follower is free to help a leader's build. */
  canAssistSquadBuild(): boolean {
    if (this.isDead || this.carryingFlag || this.squadLeaderId === null) return false;
    if (this.remainingBlocks < 3) return false;
    return this.botState !== 'RETREAT' && this.botState !== 'MAN_GUN'
      && this.botState !== 'GRABFLAG' && this.botState !== 'RETURN'
      && this.botState !== 'ESCORT' && this.botState !== 'TRENCH'
      // A pending blueprint locks BUILD, so a helper there cannot be switched.
      && this.botState !== 'BUILD';
  }

  /** Join a squad leader's structure, building the cells assigned to this bot. */
  assistSquadBuild(cells: TrenchCell[], center: { x: number; z: number }, t: number): void {
    if (cells.length === 0) return;
    this.assistingBuild = true;
    this.structureBlocksPlaced = 0;
    this.trenchPlan = cells;
    this.digPlan = null;
    this.lastTrenchCell = 0;
    this.trenchPaceTick = 0;
    this.trenchDoneAt = null;
    this.trenchCenter = { x: center.x, y: GROUND_LEVEL, z: center.z };
    this.lastTrenchAt = t;
    this.transition('TRENCH', t, 14);
  }

  /** The squad leader's current target entry, when it is alive. */
  private squadLeader(ctx: BotContext): BotTargetInfo | null {
    if (this.squadLeaderId === null) return null;
    return ctx.targets.find((target) => target.id === this.squadLeaderId
      && target.team === this.team && !target.isDead && target.squadId === this.squadId) ?? null;
  }

  /** The nearest built wall on this plan's front row, shifted one wall-width
   *  to its side. Returns null when no wall is close enough to join. */
  private linkTrenchCenter(
    ctx: BotContext,
    center: { x: number; z: number },
    towardEnemy: number,
  ): { x: number; z: number } | null {
    const wallZ = center.z + towardEnemy * 2;
    // Never join a wall on the enemy half: it is the other team's line, and a
    // link across the middle would build onto their trench.
    const homeZ = this.team === 'blue' ? BLUE_FLAG_POS.z : RED_FLAG_POS.z;
    if (wallZ * homeZ < 0) return null;
    // Count the built blocks of each nearby column on that row in one pass,
    // straight from the type array (no modified-voxel array copy).
    const heights = new Map<number, number>();
    for (let x = Math.round(center.x) - 20; x <= Math.round(center.x) + 20; x++) {
      const d = Math.abs(x - center.x);
      if (d < 4 || d > 20) continue;
      let height = 0;
      for (let y = HOME_LINE_BAND_MIN; y <= HOME_LINE_BAND_MAX; y++) {
        if (this.typeAt(ctx, x, y, wallZ) === VOXEL_BUILT) height++;
      }
      if (height > 0) heights.set(x, height);
    }
    // Join the closest two-high column: one block is not a wall.
    let bestX: number | null = null;
    let bestDist = Infinity;
    for (const [x, height] of heights) {
      if (height < 2) continue;
      const d = Math.abs(x - center.x);
      if (d < bestDist) {
        bestDist = d;
        bestX = x;
      }
    }
    if (bestX === null) return null;
    const side = Math.sign(center.x - bestX) || (this.laneSeed >= 0 ? 1 : -1);
    // Start one column past the wall we join, so the two runs touch.
    return { x: bestX + side * (this.trenchHalfWidth() + 1), z: center.z };
  }

  /** Random valid structure for this ground and block budget (null = none). */
  private chooseStructure(
    ctx: BotContext,
    center: { x: number; z: number },
    towardEnemy: number,
    forced?: StructureKind,
    preferred?: StructureKind[],
    flush?: { centerX: number; half: number; z: number; side: 1 | -1; roofY?: number },
  ): {
    kind: StructureKind; cells: TrenchCell[]; dig: TrenchCell[]; half: number;
    center: { x: number; z: number };
  } | null {
    const budget = this.remainingBlocks;
    const kinds = forced ? [forced] : preferred ?? ServerBot.STRUCTURE_KINDS;
    const builtColumns = this.builtColumns(ctx);
    const options: Array<{
      kind: StructureKind; cells: TrenchCell[]; dig: TrenchCell[]; half: number;
      center: { x: number; z: number };
    }> = [];
    for (const kind of kinds) {
      // An annex sits flush against its main position: its front row starts
      // one column past the main wall, so the two read as one compound.
      const kindCenter = flush
        ? {
          x: flush.centerX
            + flush.side * (flush.half + 1 + this.flushKindHalfWidth(kind)),
          z: flush.z,
        }
        : center;
      const cells = this.planStructure(ctx, kind, kindCenter, towardEnemy,
        flush ? { innerSide: flush.side, roofY: flush.roofY } : undefined);
      if (cells.length === 0) continue;
      if (cells.length > budget) continue; // resource limit
      if (!this.structureIsViable(ctx, kind, cells)) continue;
      // The trench kinds are dug in behind their parapet; bunkers are built
      // above ground and get no pit.
      const dig = kind === 'trench' || kind === 'l-trench' ? this.planFoxhole(ctx, kindCenter, cells, towardEnemy) : [];
      // getGroundHeight reads a built block as ground. A new plan on the same
      // footprint would start on top of the old structure and raise a thin
      // tower, so leave occupied spots alone.
      if (this.footprintHitsBuilt(ctx, cells, dig, builtColumns)) continue;
      options.push({
        kind, cells, dig,
        half: this.frontRowHalfWidth(cells, kindCenter, towardEnemy),
        center: kindCenter,
      });
    }
    if (options.length === 0) return null;
    // An ordered preference (base work) takes the strongest cover the ground
    // supports; the generic pool stays random so a squad fields variety.
    if (preferred && !forced) return options[0];
    return options[Math.floor(Math.random() * options.length)];
  }

  /** Column keys ("x,z") that already hold a player or bot built block. */
  private builtColumns(ctx: BotContext): Set<string> {
    const columns = new Set<string>();
    for (const v of ctx.world.getModifiedVoxels?.() ?? []) {
      if (v.type === VOXEL_BUILT) columns.add(`${v.x},${v.z}`);
    }
    return columns;
  }

  /** True when a plan's build or dig cells use a column that already holds a
   *  built block. Starting there would stack a new structure on the old one. */
  private footprintHitsBuilt(
    ctx: BotContext,
    cells: TrenchCell[],
    dig: TrenchCell[],
    builtColumns: Set<string>,
  ): boolean {
    const direct = typeof ctx.world.hasBuiltInColumn === 'function';
    const hasBuilt = (x: number, z: number): boolean => (
      direct ? ctx.world.hasBuiltInColumn(x, z) : builtColumns.has(`${x},${z}`)
    );
    if (!direct && builtColumns.size === 0) return false;
    for (const c of cells) {
      if (hasBuilt(c.x, c.z)) return true;
    }
    for (const c of dig) {
      if (hasBuilt(c.x, c.z)) return true;
    }
    return false;
  }

  /** Front-row half-width of a flush annex kind. A firing-port annex is a
   *  3-wide wing (half 1) that shares the main wall height and roof line. */
  private flushKindHalfWidth(kind: StructureKind): number {
    if (kind === 'bunker-ports') return 1;
    return this.kindHalfWidth(kind);
  }

  /** Front-row half-width of a structure kind on level ground. */
  private kindHalfWidth(kind: StructureKind): number {
    switch (kind) {
      case 'l-trench': return 2;
      case 'bunker': return 1;
      case 'bunker-ports': return 2;
      case 'trench':
      default: return this.trenchHalfWidth();
    }
  }

  /** Half-width of the plan's front wall row, measured from its centre. */
  private frontRowHalfWidth(
    cells: TrenchCell[],
    center: { x: number; z: number },
    towardEnemy: number,
  ): number {
    const wallZ = center.z + towardEnemy * 2;
    let half = 0;
    for (const c of cells) {
      if (c.roof || c.z !== wallZ) continue;
      half = Math.max(half, Math.abs(c.x - center.x));
    }
    return half;
  }

  /**
   * The trench behind the parapet: one surface block out of each wall column on
   * the bot's row, so the position is a dug trench with a wall in front rather
   * than a wall alone. A return arm (L-trench) keeps its own columns, and low
   * ground or an existing hole is skipped. The natural surface is the target,
   * so a second look never digs deeper.
   */
  private planFoxhole(
    ctx: BotContext,
    center: { x: number; z: number },
    cells: TrenchCell[],
    towardEnemy: number,
  ): TrenchCell[] {
    const wallZ = center.z + towardEnemy * 2;
    const wallXs = [...new Set(
      cells.filter((c) => !c.roof && c.z === wallZ).map((c) => c.x),
    )].sort((a, b) => Math.abs(a - center.x) - Math.abs(b - center.x) || a - b);
    const reserved = new Set(cells.filter((c) => c.z === center.z).map((c) => c.x));
    const dig: TrenchCell[] = [];
    for (const x of wallXs) {
      if (reserved.has(x)) continue;
      if (isFiringBayOffset(this.team, x - center.x)) continue;
      const z = center.z;
      const targetGround = naturalGroundHeight(x, z) - 1;
      const ground = ctx.world.getGroundHeight(x, z);
      if (ground <= targetGround) continue; // already a hole or a cliff
      const y = ground - 1;
      if (!ctx.world.isSolid(x, y, z)) continue;
      if (this.typeAt(ctx, x, y, z) === VOXEL_BUILT) continue;
      dig.push({ x, y, z });
    }
    return dig;
  }

  private planStructure(
    ctx: BotContext,
    kind: StructureKind,
    center: { x: number; z: number },
    towardEnemy: number,
    join?: { innerSide: 1 | -1; roofY?: number },
  ): TrenchCell[] {
    switch (kind) {
      case 'l-trench':
        return this.planLTrench(ctx, center, towardEnemy);
      case 'bunker':
        return this.planBunker(ctx, center, towardEnemy, false, join);
      case 'bunker-ports':
        return this.planBunker(ctx, center, towardEnemy, true, join);
      case 'trench':
      default:
        return this.planFireTrench(ctx, center, towardEnemy);
    }
  }

  /**
   * Viability: enough of the wall cells must be placeable on this ground, and
   * bunkers need a roughly flat footprint (roof cells are skipped — they only
   * become buildable once their wall exists).
   */
  private structureIsViable(ctx: BotContext, kind: StructureKind, cells: TrenchCell[]): boolean {
    const walls = cells.filter((c) => !c.roof);
    if (walls.length === 0) return false;
    // Cells are built bottom-up, so an upper wall cell is viable when the
    // planned cell under it is. Checking the whole plan against the empty
    // world made the 3-high firing-port bunker fail on flat ground (1/3
    // "placeable", under the 0.5 limit) even though its base row supports it.
    let placeable = 0;
    const planned = new Set<string>();
    for (const c of walls) {
      const key = `${c.x},${c.y},${c.z}`;
      const below = `${c.x},${c.y - 1},${c.z}`;
      if (ctx.world.canBuild(c.x, c.y, c.z) || planned.has(below)) {
        placeable++;
        planned.add(key);
      }
    }
    const ratio = placeable / walls.length;
    if (kind === 'bunker' || kind === 'bunker-ports') {
      if (ratio < 0.5) return false;
      const grounds = walls.map((c) => ctx.world.getGroundHeight(c.x, c.z));
      return Math.max(...grounds) - Math.min(...grounds) <= 2;
    }
    return ratio >= 0.4;
  }

  /** Half-width of a straight trench wall the current block budget can pay for. */
  private trenchHalfWidth(): number {
    const budget = this.remainingBlocks;
    return budget >= 24 ? 4 : budget >= 16 ? 3 : budget >= 10 ? 2 : 1;
  }

  /**
   * Straight fighting wall: adaptive width, a base course across the lane, a
   * second course on the cover columns, end shoulders when the budget allows,
   * and a roof strip when dug under fire. Firing bay columns keep only the
   * base course and get a raised fire step behind it, so a defender can stand
   * in the trench and shoot over the notch. Cells rest at `getGroundHeight()`
   * (the first air cell), which is what `canBuild()` accepts as supported.
   */
  private planFireTrench(
    ctx: BotContext,
    center: { x: number; z: number },
    towardEnemy: number,
  ): TrenchCell[] {
    const cells: TrenchCell[] = [];
    const underFire = ctx.serverTime < this.pinnedDownUntil;
    const budget = this.remainingBlocks;
    const half = this.trenchHalfWidth();
    // The wall goes BETWEEN the bot and the enemy; the bot crouches behind it.
    const wallZ = center.z + towardEnemy * 2;
    for (let dx = -half; dx <= half; dx++) {
      const x = center.x + dx;
      const groundY = ctx.world.getGroundHeight(x, wallZ);
      const bay = isFiringBayOffset(this.team, dx, half);
      cells.push({ x, y: groundY, z: wallZ });
      if (bay) {
        // Fire step in the trench: one block on the natural floor, level with
        // the gap row behind the wall. It lifts the defender's eye over the
        // low base course that forms the firing notch.
        const stepY = ctx.world.getGroundHeight(x, center.z);
        if (!ctx.world.isSolid(x, stepY, center.z)) {
          cells.push({ x, y: stepY, z: center.z, step: true });
        }
      } else {
        cells.push({ x, y: groundY + 1, z: wallZ });
        if (Math.abs(dx) === half && budget >= 16) {
          cells.push({ x, y: groundY + 2, z: wallZ });
        }
      }
    }
    if (underFire && budget >= 20) {
      const roofY = ctx.world.getGroundHeight(center.x, center.z) + 3;
      for (let dx = -1; dx <= 1; dx++) {
        if (isFiringBayOffset(this.team, dx, half)) continue;
        cells.push({ x: center.x + dx, y: roofY, z: wallZ, roof: true });
      }
    }
    return cells;
  }

  /** L-shaped trench: a short front wall plus a perpendicular return arm. */
  private planLTrench(
    ctx: BotContext,
    center: { x: number; z: number },
    towardEnemy: number,
  ): TrenchCell[] {
    const cells: TrenchCell[] = [];
    const half = 2;
    const wallZ = center.z + towardEnemy * 2;
    // Return arm on the bot's preferred side, running back toward friendly ground.
    const side = this.laneSeed >= 0 ? 1 : -1;
    const armX = center.x + side * half;
    for (let dx = -half; dx <= half; dx++) {
      const x = center.x + dx;
      const groundY = ctx.world.getGroundHeight(x, wallZ);
      const bay = isFiringBayOffset(this.team, dx, half) && x !== armX;
      cells.push({ x, y: groundY, z: wallZ });
      if (bay) {
        const stepY = ctx.world.getGroundHeight(x, center.z);
        if (!ctx.world.isSolid(x, stepY, center.z)) {
          cells.push({ x, y: stepY, z: center.z, step: true });
        }
      } else {
        cells.push({ x, y: groundY + 1, z: wallZ });
      }
    }
    for (let i = 1; i <= 3; i++) {
      const z = wallZ - towardEnemy * i;
      const groundY = ctx.world.getGroundHeight(armX, z);
      for (let h = 0; h < 2; h++) {
        cells.push({ x: armX, y: groundY + h, z });
      }
    }
    return cells;
  }

  /**
   * Small bunker: front wall, two short side walls, and a roofed front row.
   * The `ports` variant is one block taller and leaves two head-height firing
   * slits in the front wall. The back stays open so the bot can walk in.
   */
  private planBunker(
    ctx: BotContext,
    center: { x: number; z: number },
    towardEnemy: number,
    ports: boolean,
    join?: { innerSide: 1 | -1; roofY?: number },
  ): TrenchCell[] {
    const cells: TrenchCell[] = [];
    // Basic bunker is 3 wide / 2 high; the firing-port variant is 5 wide /
    // 3 high with two head-height slits (at dx -1 and +1). A flush firing-port
    // annex is a 3-wide wing with one slit: it shares the main wall height and
    // roof line and fits one engineer's block budget.
    const wing = ports && join !== undefined;
    const offsets = ports ? (wing ? [-1, 0, 1] : [-2, -1, 0, 1, 2]) : [-1, 0, 1];
    const height = ports ? 3 : 2;
    const wallZ = center.z + towardEnemy * 2;
    const sideZ = center.z + towardEnemy;
    const roofY = join?.roofY ?? ctx.world.getGroundHeight(center.x, center.z) + height;
    const columnTop = (groundY: number): number =>
      join?.roofY !== undefined ? Math.max(groundY + height - 1, roofY - 1) : groundY + height - 1;
    for (const dx of offsets) {
      const x = center.x + dx;
      const groundY = ctx.world.getGroundHeight(x, wallZ);
      const topY = columnTop(groundY);
      for (let y = groundY; y <= topY; y++) {
        const h = y - groundY;
        const isFiringPort = ports && h === 1 && (wing ? dx === 0 : dx === -1 || dx === 1);
        if (isFiringPort) continue;
        cells.push({ x, y, z: wallZ });
      }
    }
    // Side walls run back one cell from the front row. A flush annex leaves
    // the shared seam open: the main position's side wall is already there.
    const innerEdge = join && join.innerSide > 0 ? offsets[0] : offsets[offsets.length - 1];
    for (const edge of [offsets[0], offsets[offsets.length - 1]]) {
      if (join && edge === innerEdge) continue;
      const x = center.x + edge;
      const groundY = ctx.world.getGroundHeight(x, sideZ);
      for (let h = 0; h < 2; h++) {
        cells.push({ x, y: groundY + h, z: sideZ });
      }
    }
    // Roof only over the front row: those cells sit on the finished wall, which
    // is what the support check requires. Built last, so it arrives supported.
    for (const dx of offsets) {
      const x = center.x + dx;
      const groundY = ctx.world.getGroundHeight(x, wallZ);
      const topY = columnTop(groundY);
      cells.push({ x, y: Math.max(roofY, topY + 1), z: wallZ, roof: true });
    }
    return cells;
  }

  // ---------------- Stuck detection & recovery ----------------

  /** Sample movement once per second; two dead samples in a row mean stuck. */
  private checkProgress(ctx: BotContext): void {
    const t = ctx.serverTime;
    if (t - this.lastProgressCheckAt < 1) return;
    this.lastProgressCheckAt = t;
    const moved = Math.hypot(
      this.position.x - this.progressPos.x,
      this.position.z - this.progressPos.z,
    );
    this.progressPos = { x: this.position.x, y: this.position.y, z: this.position.z };

    // These states are supposed to stand still (digging, holding a post, or
    // waiting at the enemy stand for the automatic flag pickup). Treating the
    // stand wait as "stuck" made runners abandon a flag they were touching.
    const objectiveStand = this.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    const waitingAtStand =
      this.botState === 'GRABFLAG' &&
      !this.enemyFlagAway(ctx) &&
      Math.hypot(objectiveStand.x - this.position.x, objectiveStand.z - this.position.z) < 4;
    // Standing at the rally point to let a wave form up is a decision, not a
    // stall. Without this the recovery fired 2.1s into the 2.5s pause and its
    // final rung replaced the flag run with a 4s ADVANCE.
    const stagingPause =
      this.botState === 'GRABFLAG' &&
      this.stagingSince !== null &&
      t - this.stagingSince < ASSAULT_STAGING_SECONDS;
    const stationaryByDesign =
      // A bot holding a settled aim is standing still on purpose, exactly as
      // it would on a post. Without this, the 1.2 s recovery would break it
      // out of the firing position it just chose.
      (this.botState === 'ENGAGE' && this.isAiming) ||
      this.botState === 'CAMP' ||
      this.botState === 'TRENCH' ||
      this.botState === 'BUILD' ||
      this.botState === 'DEFEND' ||
      this.botState === 'MAN_GUN' ||
      waitingAtStand ||
      stagingPause;
    // A body that wants to walk but covers almost no ground is not
    // travelling: sliding along a ridge at a crawl still measured as progress,
    // so the recovery never fired and the body ground along the rough ground
    // for the whole round. The step is compared with a fixed slow-walk floor,
    // not a share of the commanded speed: the server caps walking speed on
    // rough ground, so a bot climbing at 3 m/s against a commanded 8 m/s was
    // called a crawler and re-planned out of its run (measured: most of the
    // soak's stuck recoveries). A blocked body covers well under 1.5 m/s.
    // `wanted` stays a guard so a body that holds position on purpose, with no
    // speed asked for, is never called a crawler.
    const wanted = Math.hypot(this.velocity.x, this.velocity.z);
    // A duelist strafes sideways and swaps sides, so its net step is small
    // while it moves at full speed. An ENGAGE bot is never called a crawler:
    // counting strafing as a crawl sent fighters into stuck recovery
    // (measured: 63 ENGAGE recoveries in 5 minutes), which re-planned them out
    // of the fight. One that truly stops still recovers below.
    const crawling = this.botState !== 'ENGAGE' && wanted > 1 && moved < CRAWL_STEP_METRES;
    if (moved > 0.6 && !crawling) {
      this.stuckStrikes = 0;
      this.recoveryAttempts = 0;
      return;
    }
    // Standing still is only by design while the bot could step away from the
    // post. A shell crater two blocks deep or a roof over its head can block
    // every step, so the recovery below should mine its way out.
    if (stationaryByDesign && !this.isEnclosed(ctx)) {
      this.stuckStrikes = 0;
      return;
    }
    this.lastStuckAt = t;
    this.stuckStrikes++;
    if (this.stuckStrikes >= 2) this.recoverFromStuck(ctx, t, crawling);
  }

  /**
   * True when no cardinal step is clear by the movement probe's own test. That
   * is a pit or a roofed cell, not a firing position: a trench, nest or bunker
   * keeps its wall a cell away and leaves the firing side open. Only voxels
   * count, because digging back out is the only way recovery can open a step.
   */
  private isEnclosed(ctx: BotContext): boolean {
    // The shared rule the offline crew uses: a hole is a place with no walk out
    // on any heading. Reading just the four neighbours at 1.4 m missed a body
    // standing on a ledge beside a deeper crater floor — that side tested
    // "clear" because it was air, so the body held its post (or ground its
    // wheel) at the bottom of a crater for the rest of the round instead of
    // taking the spade to the rim above it.
    // The shared geometry is authored for the client VoxelWorld height probe
    // (top solid cell + 0.5); ServerWorld answers top + 1, so shift both the
    // body and the probe by half a block. Without this the rim cell to cut
    // came back as the empty cell above the rim and the pit test kept failing.
    if (pitEscape(
      { x: this.position.x, y: this.position.y - 0.5, z: this.position.z },
      (x, z) => ctx.world.getGroundHeight(x, z) - 0.5,
    )) return true;
    // A roofed cell is not a hole to walk out of but it is still no firing
    // position: keep the voxel-clearance test as well.
    const reach = 1.4; // the movement probe's look-ahead
    return (
      !this.stepClear(ctx, this.position.x + reach, this.position.z) &&
      !this.stepClear(ctx, this.position.x - reach, this.position.z) &&
      !this.stepClear(ctx, this.position.x, this.position.z + reach) &&
      !this.stepClear(ctx, this.position.x, this.position.z - reach)
    );
  }

  /**
   * Bounded recovery: clear a block ahead if possible, otherwise re-route to a
   * fresh waypoint. Attempts are rate-limited and capped; once the cap is hit
   * the bot drops its current task and re-plans instead of retrying forever.
   */
  private recoverFromStuck(ctx: BotContext, t: number, rough = false): void {
    this.stuckStrikes = 0;
    if (t - this.lastRecoveryAt < 2.5) return; // no retry storms
    this.lastRecoveryAt = t;
    this.recoveryAttempts++;

    // A body at the bottom of a hole: every side rises more than a step, so
    // the probes below dig at whichever wall it happens to face. Take the
    // lowest rim instead, the way the offline Dev Mode crew does
    // (botTactics.pitEscape): walk it out where the rim is a step, cut it
    // where it is not.
    const pit = pitEscape(
      { x: this.position.x, y: this.position.y - 0.5, z: this.position.z },
      (x, z) => ctx.world.getGroundHeight(x, z) - 0.5,
    );
    if (pit) {
      if (ctx.digBlock && pit.wall && ctx.world.isSolid(pit.wall.x, pit.wall.y, pit.wall.z)) {
        ctx.digBlock(this, { x: pit.wall.x, y: pit.wall.y, z: pit.wall.z });
      }
      const out = { x: this.position.x + pit.dirX * 4, y: GROUND_LEVEL, z: this.position.z + pit.dirZ * 4 };
      // Transition first: it clears the waypoint when the state changes, so
      // setting the waypoint before it threw the fresh escape heading away.
      // A retreat or a duel keeps its state here too: the spade gets the body
      // out without cancelling the withdrawal or breaking off the fight.
      if (this.botState !== 'RETREAT' && this.botState !== 'ENGAGE') {
        this.transition('ADVANCE', t, 4);
      }
      this.waypoint = out;
      this.wanderUntil = t + 4;
      this.moveTo(out, dtOf(ctx), ctx, false);
      return;
    }

    // Not a hole, but a body crawling on rough ground: let the shared heading
    // planner find the flattest way on before anything is cut, and hand the
    // spade the column that stops the goal line when no heading is a step it
    // can take. This is the open-ground twin of the pit escape above.
    if (rough && this.planRoughGround(ctx, t)) {
      if (this.recoveryAttempts >= 4) this.abandonStalledTask(t);
      return;
    }

    // A carrier's "ahead" is home, not whichever way it happens to be facing
    // while shooting back at the chaser: digging at the chaser never opens the
    // wall that trapped it. Without the flag, the facing is the right direction.
    const home = this.team === 'blue' ? BLUE_FLAG_POS : RED_FLAG_POS;
    let fwd = this.forwardDir();
    if (this.carryingFlag) {
      const hx = (this.returnWaypoint?.x ?? home.x) - this.position.x;
      const hz = (this.returnWaypoint?.z ?? home.z) - this.position.z;
      const hlen = Math.hypot(hx, hz) || 1;
      fwd = { x: hx / hlen, y: 0, z: hz / hlen };
    }
    const bodyY = Math.round(this.position.y + 1);

    // 1. Clear the obstruction if the server allows digging and we haven't
    //    already spent this recovery cycle's attempts on blocks. A carrier
    //    checks wider and further: its own panic cover lands 2.4m out, which a
    //    1.4m probe never sees, so it used to grind against a wall it built.
    if (ctx.digBlock && (this.carryingFlag || this.recoveryAttempts <= 3)) {
      const probes = this.carryingFlag
        ? [[1.5, 0], [2.6, 0], [1.8, -1], [1.8, 1], [2.8, -1], [2.8, 1]]
        // A three-block ridge stops the walker two metres out, and only the
        // 1.4 m probe existed: it read the low ground in front of the ridge,
        // found nothing to cut and let the body stand at the foot of it. The
        // extra rings find the column that actually blocks the step.
        : [[1.4, 0], [2.4, 0], [3.4, 0], [2.0, -1], [2.0, 1]];
      for (const [ahead, side] of probes) {
        const gx = Math.round(this.position.x + fwd.x * ahead - fwd.z * side);
        const gz = Math.round(this.position.z + fwd.z * ahead + fwd.x * side);
        // Head, above the head and the feet: the first two are the clearance
        // cells `stepClear` checks on flat ground. Without the above-head cell a
        // bot in a two-deep trench cleared the bottom of the wall and still
        // could not step out.
        for (const y of [bodyY + 1, bodyY, bodyY - 1]) {
          if (ctx.world.isSolid(gx, y, gz)) {
            ctx.digBlock(this, { x: gx, y, z: gz });
            this.detourDir *= -1; // try the other side once the block is gone
            return;
          }
        }
      }
    }

    // 1b. Nothing to cut on the facing line: moveTo refused every probe and
    //     left the velocity at zero, which is not a crawl, so the planner above
    //     never ran. Ask it now before the side shuffle: it reads the ground
    //     around the body and digs the column on the goal line.
    if (!rough && this.planRoughGround(ctx, t)) {
      if (this.recoveryAttempts >= 4) this.abandonStalledTask(t);
      return;
    }

    // 2. A carrier cannot hand control to ADVANCE (carrying the flag forces
    //    RETURN again next tick), so give it a committed side lane instead and
    //    keep it in RETURN. Re-rolling every jink kept picking the blocked lane.
    if (this.carryingFlag) {
      this.detourDir *= -1;
      this.returnWaypoint = { x: home.x + 26 * this.detourDir, y: GROUND_LEVEL, z: home.z };
      this.nextJinkAt = t + 2.5;
      return;
    }

    // 3. Reposition: a new waypoint off to the side forces a fresh path.
    const side = this.detourDir;
    const wx = this.position.x + -fwd.z * side * 10 + fwd.x * 4;
    const wz = this.position.z + fwd.x * side * 10 + fwd.z * 4;
    if (this.botState !== 'RETREAT' && this.botState !== 'ENGAGE') {
      this.transition('ADVANCE', t, 4);
    }
    this.waypoint = { x: wx, y: GROUND_LEVEL, z: wz };
    this.wanderUntil = t + 4;

    // 3. Repeated failures: ditch the task, clear plans and re-plan from scratch.
    if (this.recoveryAttempts >= 4) this.abandonStalledTask(t);
  }

  /** Drop a task that has repeatedly failed to move the body. */
  private abandonStalledTask(t: number): void {
    this.recoveryAttempts = 0;
    this.trenchPlan = null;
    this.buildPlan = null;
    this.defendPost = null;
    this.defendPostThreat = false;
    this.defendPostScreen = false;
    // A retreat or a duel keeps its state: switching it to ADVANCE sent a
    // withdrawn bot back toward the enemy flag after a run of failed escapes.
    if (this.botState !== 'RETREAT' && this.botState !== 'ENGAGE') {
      this.botState = 'ADVANCE';
    }
    this.stateUntil = t + 5;
    this.waypoint = null;
  }

  /**
   * Free a body crawling over open, rough ground: the shared heading planner
   * scores every line within 90° of the goal and picks the flattest one, and
   * when the goal line itself is a wall no step can take, the spade lowers the
   * column that stops it. Returns true when this owned the recovery.
   */
  private planRoughGround(ctx: BotContext, t: number): boolean {
    const home = this.team === 'blue' ? BLUE_FLAG_POS : RED_FLAG_POS;
    const goal = this.carryingFlag
      ? (this.returnWaypoint ?? home)
      : this.botState === 'RETREAT'
        ? home
        : (this.waypoint ?? (this.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS));
    // Half-block shift to the client ground convention the shared planner uses.
    const groundAt = (x: number, z: number) => ctx.world.getGroundHeight(x, z) - 0.5;
    const from = { x: this.position.x, y: this.position.y - 0.5, z: this.position.z };
    const blocked = (x: number, y: number, z: number) =>
      !!ctx.blockedBy?.(x, z, y) || ctx.world.isSolid(x, y, z);
    const heading = chooseHeading(from, goal, groundAt, blocked);
    if (heading && !heading.blocked && heading.rise <= BOT_STEP_UP) {
      // Commit a fresh leg along the chosen heading: keeping the old waypoint
      // would steer straight back into the ridge that stopped the body. A
      // retreat (or a duel) keeps its state: switching it to ADVANCE sent a
      // withdrawn bot back toward the enemy flag.
      if (this.botState !== 'RETREAT' && this.botState !== 'ENGAGE') {
        this.transition('ADVANCE', t, 4);
      }
      this.waypoint = {
        x: this.position.x + heading.x * 6,
        y: GROUND_LEVEL,
        z: this.position.z + heading.z * 6,
      };
      this.wanderUntil = t + 4;
      return true;
    }
    // Every heading within the arc is a wall: cut the column on the goal line,
    // one course at a time, so the next step is one the walker can take.
    const wall = stepWallCell(from, goal.x - this.position.x, goal.z - this.position.z, groundAt);
    if (wall && ctx.digBlock && ctx.world.isSolid(wall.x, wall.y, wall.z)) {
      ctx.digBlock(this, wall);
      this.detourDir *= -1;
      return true;
    }
    return false;
  }

  private doTrench(ctx: BotContext, t: number): void {
    const step = dtOf(ctx);
    const digging = !!(this.digPlan && this.digPlan.length > 0);
    if (!this.trenchPlan || (this.remainingBlocks <= 0 && !digging)) {
      this.finishTrench(ctx, t);
      return;
    }
    // Dig before building: the position is a foxhole, and the soil pays for the
    // parapet (the server credits a dug block back to the bot's budget).
    if (this.digPlan && this.digPlan.length > 0 && ctx.digBlock) {
      this.trenchPaceTick += step;
      const next = this.digPlan[0];
      // The server spade reach is 3.5 m. A lane edge behind a 9-wide wall is
      // farther than that from the lane centre, so step to the next hole when
      // it is out of reach, then dig it.
      if (Math.hypot(next.x - this.position.x, next.z - this.position.z) > 3) {
        this.moveTo({ x: next.x, y: GROUND_LEVEL, z: next.z }, step, ctx, false);
        this.isCrouching = true;
        return;
      }
      if (this.trenchPaceTick >= TRENCH_BUILD_INTERVAL) {
        this.trenchPaceTick -= TRENCH_BUILD_INTERVAL;
        const cell = this.digPlan.shift()!;
        if (ctx.world.isSolid(cell.x, cell.y, cell.z)) {
          ctx.digBlock(this, { x: cell.x, y: cell.y, z: cell.z });
        }
      }
      const digCenter = this.trenchCenter ?? { x: this.position.x, y: GROUND_LEVEL, z: this.position.z };
      if (Math.hypot(digCenter.x - this.position.x, digCenter.z - this.position.z) > 1.5) {
        this.moveTo(digCenter, step, ctx, false);
      } else {
        this.velocity.x = 0;
        this.velocity.z = 0;
        this.snapToGround(ctx);
      }
      this.isCrouching = true;
      return;
    }
    // A fire step goes under the firing bay where the builder stands. Step
    // aside for it, then build it, so the block is not placed inside the body.
    const pending = this.trenchPlan[this.lastTrenchCell];
    if (pending?.step && this.cellOverlapsBody(pending)
      && ctx.world.canBuild(pending.x, pending.y, pending.z)) {
      // Step straight back out of the trench row: the rear is level ground,
      // while the side neighbours are dug one block down (and an L-trench arm
      // can block one side). Then climb the one-block step back to the post.
      const towardEnemy = this.team === 'blue' ? 1 : -1;
      // 2.4 m leaves room for the 0.4 m arrival stop: cellOverlapsBody counts
      // the cell up to 1.4 m from the body, so a 1.6 m target stopped short.
      this.moveTo(
        { x: pending.x, y: GROUND_LEVEL, z: pending.z - towardEnemy * 2.4 },
        step, ctx, false,
      );
      this.isCrouching = true;
      return;
    }
    // Pace construction: one placed block every TRENCH_BUILD_INTERVAL seconds,
    // skipping cells we can't legally build on (occupied / unsupported / OOB).
    this.trenchPaceTick += step;
    if (this.trenchPaceTick >= TRENCH_BUILD_INTERVAL) {
      this.trenchPaceTick -= TRENCH_BUILD_INTERVAL;
      let attempts = 0;
      while (this.lastTrenchCell < this.trenchPlan.length && attempts < 8) {
        const cell = this.trenchPlan[this.lastTrenchCell];
        this.lastTrenchCell++;
        attempts++;
        if (ctx.world.canBuild(cell.x, cell.y, cell.z)) {
          // Never bury ourselves or occupy stand-inside cells
          if (this.cellOverlapsBody(cell)) continue;
          ctx.buildBlock(this, { x: cell.x, y: cell.y, z: cell.z });
          this.botBlocks--;
          this.blocksPlaced++;
          this.structureBlocksPlaced++;
          break; // one placed block per paced tick
        }
      }
    }
    // Stand inside the trench center while building (crouch behind the wall).
    // The center is captured at layout time so walking there never cancels
    // the dig (the old code compared the bot against its own position —
    // distance always 0 — which silently froze progress once it moved).
    const center = this.trenchCenter ?? { x: this.position.x, y: GROUND_LEVEL, z: this.position.z };
    const d = Math.hypot(center.x - this.position.x, center.z - this.position.z);
    if (d > 1.5) this.moveTo(center, step, ctx, false);
    else {
      this.velocity.x = 0;
      this.velocity.z = 0;
      this.snapToGround(ctx);
    }
    this.isCrouching = true;

    if (this.lastTrenchCell >= this.trenchPlan.length) {
      // Done digging: hold the trench briefly, scanning toward the enemy lane.
      // The hold has its own deadline: combat re-decisions refresh stateUntil,
      // so waiting on that timer could postpone the exit forever.
      if (this.trenchDoneAt === null) {
        this.trenchDoneAt = t;
        // A squad helper does not own the plan: no completion credit for it.
        if (!this.assistingBuild && this.structureBlocksPlaced > 0 && this.lastStructureKind) {
          this.structuresCompleted[this.lastStructureKind]++;
        }
        // The dug position is a firebase: put a gun behind its parapet. A base
        // engineer's staged dig is the exception — its own job arms the
        // position with the garrison nest (purpose 'base'). Letting this
        // generic front gun run first spent the shared 20 s cooldown, so the
        // nest was never placed (measured in a 10-minute 12v12 match: a
        // spotting post, or nothing at all).
        const baseDig = this.baseEngineer && this.baseStage > 0 && this.baseStage < 3;
        if (!this.assistingBuild && this.trenchCenter && !baseDig) {
          this.tryGunBuild(ctx, { x: Math.round(this.trenchCenter.x), z: Math.round(this.trenchCenter.z) }, t);
        }
      }
      if (t - this.trenchDoneAt >= 2) {
        this.finishTrench(ctx, t);
      }
    }
  }

  /** Cleanly exit the dig: clear the plan and transition onward. */
  private finishTrench(ctx: BotContext, t: number): void {
    const assisted = this.assistingBuild;
    const finishedCenter = this.trenchCenter;
    const finishedHalf = this.trenchWallHalf;
    const onLine = this.trenchOnLine;
    this.trenchOnLine = false;
    this.assistingBuild = false;
    this.trenchPlan = null;
    this.trenchWallHalf = 0;
    this.digPlan = null;
    this.trenchCenter = null;
    const enemyFlag = this.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;

    // The base plan continues on its own: a finished position gets its second
    // firing cell or its gun instead of the generic post flow. A started
    // structure leaves the bot in TRENCH, so stop before the annex logic.
    if (this.baseEngineer && this.baseStage > 0 && this.baseStage < 3) {
      this.startBaseWork(ctx, t);
      if (this.botState === 'TRENCH') return;
    }

    // A support engineer's job is a position, not a single wall. When the
    // first structure is finished and the site is quiet, add an annex flush
    // against its wall using the remaining blocks. The annex comes first: the
    // line extension below must not replace it.
    if (
      !assisted &&
      !onLine &&
      finishedCenter &&
      this.engineer &&
      this.role === 'support' &&
      this.fortifyStage === 0 &&
      this.remainingBlocks >= 10 &&
      !this.hasNearbyEnemy(ctx, 28)
    ) {
      this.fortifyStage = 1;
      const annexMain = { x: Math.round(finishedCenter.x), z: Math.round(finishedCenter.z) };
      const annexSide = this.laneSeed >= 0 ? 1 : -1;
      this.startStructure(ctx, undefined, {
        x: annexMain.x + annexSide * (finishedHalf + 1 + this.trenchHalfWidth()),
        z: annexMain.z,
      }, undefined, {
        centerX: annexMain.x, half: finishedHalf, z: annexMain.z, side: annexSide,
      });
      return;
    }

    // A defender with blocks left extends the line it just built: one more
    // straight wall beside the finished one, on the same Z row and overlapping
    // a column. The squad leaves a long trench, not a row of sheds. Stage 2
    // spends the one extension of this life.
    if (
      !assisted &&
      !onLine &&
      finishedCenter &&
      this.role === 'support' &&
      this.fortifyStage <= 1 &&
      this.remainingBlocks >= 10 &&
      !this.hasNearbyEnemy(ctx, 28)
    ) {
      const side = this.laneSeed >= 0 ? 1 : -1;
      this.fortifyStage = 2;
      this.startStructure(ctx, 'trench', {
        x: Math.round(finishedCenter.x)
          + side * (finishedHalf + 1 + this.trenchHalfWidth()),
        z: Math.round(finishedCenter.z),
      });
      return;
    }
    // One firebase per life: never let an engineer chain-build across the map.
    this.fortifyStage = 2;

    const spot = this.findCampSpot(ctx, { x: enemyFlag.x, y: GROUND_LEVEL, z: enemyFlag.z });
    if (spot && this.remainingBlocks > 0) {
      // Hold our own new trench as a camp first — don't wander off cover
      this.campSpot = { x: this.position.x, y: GROUND_LEVEL, z: this.position.z };
      this.waypoint = { ...this.campSpot };
      this.transition('CAMP', t, 6);
    } else {
      this.transition('ADVANCE', t, 6);
    }
  }

  private cellOverlapsBody(cell: { x: number; y: number; z: number }): boolean {
    const feetY = Math.floor(this.position.y);
    const headY = Math.floor(this.position.y + 1.8);
    return (
      cell.x >= Math.floor(this.position.x - 0.4) &&
      cell.x <= Math.floor(this.position.x + 0.4) &&
      cell.z >= Math.floor(this.position.z - 0.4) &&
      cell.z <= Math.floor(this.position.z + 0.4) &&
      cell.y >= feetY &&
      cell.y <= headY
    );
  }

  // ---------------- Movement / aiming primitives ----------------

  private eyePos(): Position {
    return { x: this.position.x, y: this.position.y + BOT_EYE_HEIGHT, z: this.position.z };
  }

  /**
   * Steer toward a target using simple collision avoidance: probe the next
   * step plus two diagonals, pick the first non-solid option.
   */
  private moveTo(target: Position, dt: number, ctx: BotContext, sprint: boolean): void {
    const speed = PLAYER_SPEED * (sprint ? SPRINT_MULTIPLIER : 1);
    const dx = target.x - this.position.x;
    const dz = target.z - this.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.4) {
      this.velocity.x = 0;
      this.velocity.z = 0;
      this.snapToGround(ctx);
      return;
    }
    const nx = dx / dist;
    const nz = dz / dist;

    const lookAhead = 1.4;
    const now = ctx.serverTime;
    // Only a bot that is actually pacing should commit to a detour side. A bot
    // that is travelling may zig-zag freely; forcing commitment there would
    // change its line around every wall, not just break a deadlock.
    const pacing = now - this.lastStuckAt < 1.5;
    let chosenX = 0, chosenZ = 0, hasChosen = false;
    let chosenSide = 0; // -1/+1 while the step is sideways rather than progress
    for (const [ax, ay] of MOVE_PROBES) {
      const px = nx * ax - nz * ay;
      const pz = nz * ax + nx * ay;
      if (this.stepBlockedDir(ctx, px, pz, lookAhead)) continue; // structures and vehicles are not steppable
      // A pure sideways step is a detour, not progress. Commit to one side
      // for a moment: without the hold, the next tick's mirror probe wins,
      // the two steps cancel out and the bot paces in front of a crate or
      // emplacement forever (measured: a flag carrier held for 623s).
      const along = px * nx + pz * nz;
      if (along < 0.25) {
        const side = px * -nz + pz * nx > 0 ? 1 : -1;
        if (pacing && now < this.detourUntil && side !== this.detourDir) continue;
        chosenSide = side;
      }
      chosenX = px; chosenZ = pz; hasChosen = true;
      break;
    }
    if (!hasChosen) {
      // Fully blocked (wall / trench / vehicle). Pressing straight into it just
      // pins the bot against the body, so slide along it and look for a gap.
      // The side is held for a beat even when the bot is not pacing: re-rolling
      // every tick turns the slide into a jitter on the spot. The slide itself
      // must be clear too, or a jeep's long side becomes a wall the bot keeps
      // walking into.
      if (now >= this.detourUntil) {
        this.detourDir = Math.random() < 0.5 ? -1 : 1;
        this.detourUntil = now + 0.8;
      }
      // Check the slide at the distance this tick will actually cover, not the
      // 1.4m anticipation probe: a bot a step away from a jeep or wall is not
      // blocked, and stopping there is what turned a graze into a stuck sample.
      const slideAhead = Math.min(lookAhead, Math.max(0.35, speed * dt));
      const slideX = -nz * this.detourDir, slideZ = nx * this.detourDir;
      if (!this.stepBlockedDir(ctx, slideX, slideZ, slideAhead)) {
        chosenX = slideX; chosenZ = slideZ; hasChosen = true;
        chosenSide = this.detourDir;
      } else {
        const mirrorX = nz * this.detourDir, mirrorZ = -nx * this.detourDir;
        if (!this.stepBlockedDir(ctx, mirrorX, mirrorZ, slideAhead)) {
          chosenX = mirrorX; chosenZ = mirrorZ; hasChosen = true;
          chosenSide = -this.detourDir;
          this.detourDir = -this.detourDir;
        }
      }
      if (!hasChosen) {
        // The shared heading planner reads the ground around the body and
        // picks the flattest line toward the goal: a crater lip or a parapet
        // that blocks every fixed probe is walked round instead of ground into.
        const heading = chooseHeading(
          { x: this.position.x, y: this.position.y - 0.5, z: this.position.z },
          target,
          (x, z) => ctx.world.getGroundHeight(x, z) - 0.5,
          (x, y, z) => !!ctx.blockedBy?.(x, z, y) || ctx.world.isSolid(x, y, z),
        );
        if (heading && !heading.blocked && heading.rise <= BOT_STEP_UP) {
          chosenX = heading.x; chosenZ = heading.z; hasChosen = true;
        }
      }
      if (!hasChosen) {
        this.velocity.x = 0;
        this.velocity.z = 0;
        this.snapToGround(ctx);
        return;
      }
    }
    if (chosenSide !== 0 && pacing) {
      this.detourDir = chosenSide;
      this.detourUntil = now + 0.8;
    }

    this.velocity.x = chosenX * speed;
    this.velocity.z = chosenZ * speed;
    this.position.x += this.velocity.x * dt;
    this.position.z += this.velocity.z * dt;
    this.snapToGround(ctx);
    this.faceToward(target.x, target.z);
  }

  /** Is the step at this heading blocked by voxels, a build or a vehicle? */
  /**
   * The near-miss break: one sideways step out of the landing ring, probed
   * against the same walls and vehicles the walk uses, with the two
   * perpendiculars as fallbacks when the straight way out is blocked. Returns
   * true while it owns the frame. When every side is blocked it returns false
   * and the body holds its ground instead of being shoved into a wall.
   */
  private breakOutOfRing(dt: number, ctx: BotContext): boolean {
    if (ctx.serverTime >= this.dodgeUntil) return false;
    const speed = PLAYER_SPEED * SPRINT_MULTIPLIER;
    const steps: ReadonlyArray<[number, number]> = [
      [this.dodgeX, this.dodgeZ],
      [-this.dodgeZ, this.dodgeX],
      [this.dodgeZ, -this.dodgeX],
    ];
    for (const [dx, dz] of steps) {
      if (Math.hypot(dx, dz) < 1e-3) continue;
      if (this.stepBlocked(ctx, [dx, dz], 1.4)) continue;
      // A wall is not a step. The ground probe counts a built block's own top
      // as walkable, so without this a panic step would be lifted onto the
      // wall and read as "through" it. One voxel is still a step a body takes.
      if (this.groundProbe(ctx, this.position.x + dx * speed * dt, this.position.z + dz * speed * dt) - this.position.y > 1.05) continue;
      this.velocity.x = dx * speed;
      this.velocity.z = dz * speed;
      this.position.x += dx * speed * dt;
      this.position.z += dz * speed * dt;
      this.snapToGround(ctx);
      return true;
    }
    return false;
  }

  private stepBlocked(ctx: BotContext, [dx, dz]: [number, number], lookAhead: number): boolean {
    return this.stepBlockedDir(ctx, dx, dz, lookAhead);
  }

  private stepBlockedDir(ctx: BotContext, dx: number, dz: number, lookAhead: number): boolean {
    const x = this.position.x + dx * lookAhead;
    const z = this.position.z + dz * lookAhead;
    return !!ctx.blockedBy?.(x, z, this.position.y) || !this.stepClear(ctx, x, z);
  }

  private strafeAround(enemyPos: Position, dt: number, ctx: BotContext, dist: number): void {
    const dx = enemyPos.x - this.position.x;
    const dz = enemyPos.z - this.position.z;
    const len = Math.hypot(dx, dz) || 1;
    // Weapon-aware spacing: the rifle holds a marksman band and kites away from
    // SMG range; the SMG closes to knife range instead of duelling at 30m.
    const preferred = this.equipment === 'rifle' ? 34 : 9;
    const band = this.equipment === 'rifle' ? 14 : 5;
    const speed = PLAYER_SPEED * 0.9;
    const probe = Math.max(0.2, speed * dt);
    let moved = false;
    for (let attempt = 0; attempt < 2 && !moved; attempt++) {
      // Tangent direction (perpendicular to enemy vector)
      let mx = (-dz / len) * this.strafeSign;
      let mz = (dx / len) * this.strafeSign;
      if (dist < preferred - band) { mx -= (dx / len) * 0.9; mz -= (dz / len) * 0.9; }
      else if (dist > preferred + band) { mx += (dx / len) * 0.6; mz += (dz / len) * 0.6; }
      const mlen = Math.hypot(mx, mz) || 1;
      const dir: [number, number] = [mx / mlen, mz / mlen];
      // A duel step obeys the same walls, builds and vehicles as the walk.
      // Without this check a strafing bot slid straight through solid voxels.
      if (this.stepBlocked(ctx, dir, probe)) { this.strafeSign *= -1; continue; }
      const nextX = this.position.x + dir[0] * speed * dt;
      const nextZ = this.position.z + dir[1] * speed * dt;
      // One voxel is a step; a wall is not. Do not climb onto a build or bank.
      if (this.groundProbe(ctx, nextX, nextZ) - this.position.y > 1.05) { this.strafeSign *= -1; continue; }
      this.velocity.x = dir[0] * speed;
      this.velocity.z = dir[1] * speed;
      this.position.x = nextX;
      this.position.z = nextZ;
      this.snapToGround(ctx);
      moved = true;
    }
    if (!moved) {
      this.velocity.x = 0;
      this.velocity.z = 0;
    }
    this.faceToward(enemyPos.x, enemyPos.z);
    // Occasionally swap strafe direction to look unpredictable
    if (Math.random() < 0.02) this.strafeSign *= -1;
  }

  private faceToward(x: number, z: number): void {
    this.rotation.yaw = Math.atan2(-(x - this.position.x), -(z - this.position.z));
  }

  private forwardDir(): Position {
    // Matches rotation.yaw convention used by the client camera
    return { x: -Math.sin(this.rotation.yaw), y: 0, z: -Math.cos(this.rotation.yaw) };
  }

  /**
   * Kiting fallback: move away from the threat, preferring a step that puts a
   * solid block between us and it. Used while reloading, when standing still
   * and aiming is strictly worse than repositioning.
   */
  private breakContact(enemyPos: Position, dt: number, ctx: BotContext): void {
    const dx = this.position.x - enemyPos.x;
    const dz = this.position.z - enemyPos.z;
    const len = Math.hypot(dx, dz) || 1;
    const ax = dx / len;
    const az = dz / len;
    const candidates: Array<[number, number]> = [
      [ax, az],
      [ax * 0.7 - az * 0.7, az * 0.7 + ax * 0.7],
      [ax * 0.7 + az * 0.7, az * 0.7 - ax * 0.7],
    ];
    let best: Position | null = null;
    let bestScore = -Infinity;
    for (const [px, pz] of candidates) {
      const wx = this.position.x + px * 7;
      const wz = this.position.z + pz * 7;
      const gy = ctx.world.getGroundHeight(Math.round(wx), Math.round(wz));
      // Cover counts if a solid block sits between the destination and the enemy.
      const covered = ctx.world.isSolid(
        Math.round(wx - ax * 1.5),
        Math.round(gy + 1),
        Math.round(wz - az * 1.5),
      );
      const score = (covered ? 3 : 0) + (px * ax + pz * az);
      if (score > bestScore) {
        bestScore = score;
        best = { x: wx, y: GROUND_LEVEL, z: wz };
      }
    }
    if (best) this.moveTo(best, dt, ctx, true);
  }

  /**
   * Emergency combat engineering: drop a 2-high block between us and a shooter.
   * Throttled by PANIC_COVER_COOLDOWN and the per-life block budget.
   */
  private buildPanicCover(
    enemyPos: Position,
    ctx: BotContext,
    t: number,
    cooldown: number = PANIC_COVER_COOLDOWN,
    minBlocks: number = 3,
  ): void {
    if (this.remainingBlocks < minBlocks || t - this.lastCoverBuildAt < cooldown) return;
    const dx = enemyPos.x - this.position.x;
    const dz = enemyPos.z - this.position.z;
    const len = Math.hypot(dx, dz) || 1;
    // Never drop the wall in our own lane. With the threat roughly where we are
    // heading (a carrier leaving the stand runs straight at the defenders), the
    // column would box us in and the bot would grind against its own cover for
    // minutes — measured as a carrier stuck 178s in RETURN. Sides and rear are
    // the directions that need screening.
    if (this.carryingFlag) {
      // A wedged carrier must dig or re-route, never add more geometry: while it
      // jitters between two blocked steps its velocity still looks like movement
      // and the heading guard passes, so it walled off its own run home one
      // 2-high column every 1.6s (measured: 6 columns and a 96s carry).
      if (this.recoveryAttempts > 0 || this.stuckStrikes > 0) return;
      const base = this.team === 'blue' ? BLUE_FLAG_POS : RED_FLAG_POS;
      const hx = base.x - this.position.x;
      const hz = base.z - this.position.z;
      const hlen = Math.hypot(hx, hz) || 1;
      const homeward = (dx / len) * (hx / hlen) + (dz / len) * (hz / hlen);
      if (homeward > 0.2) return; // the column would land between us and home
    }
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    if (speed > 0.5) {
      const heading = (this.velocity.x * (dx / len) + this.velocity.z * (dz / len)) / speed;
      if (heading > 0.4) return;
    }
    const gx = Math.round(this.position.x + (dx / len) * 2.4);
    const gz = Math.round(this.position.z + (dz / len) * 2.4);
    if (this.inSpawnBuildZone(this.position.z) || this.inSpawnBuildZone(gz)) return;
    const gy = ctx.world.getGroundHeight(gx, gz);
    if (this.cellOverlapsBody({ x: gx, y: gy, z: gz })) return;
    // A lone two-block column in the open blocks a one-metre slice, and the
    // strafing bot leaves it behind: the field filled with thin spires that
    // gave no real cover. Add a panic column only where it touches existing
    // cover (a wall, a bunker or a terrain step) and so widens it into a
    // useful screen.
    if (!this.touchesCover(ctx, gx, gy, gz)) return;
    this.lastCoverBuildAt = t;
    this.tryBuildColumnAt(ctx, gx, gy, gz, 2);
  }

  /** True when a full two-block solid face sits on a cardinal side of the
   *  cell, so a new column joins a wall or a cliff instead of standing beside
   *  a one-block step as an isolated spire. */
  private touchesCover(ctx: BotContext, gx: number, gy: number, gz: number): boolean {
    const face = (x: number, z: number) =>
      ctx.world.isSolid(x, gy, z) && ctx.world.isSolid(x, gy + 1, z);
    return face(gx + 1, gz) || face(gx - 1, gz) || face(gx, gz + 1) || face(gx, gz - 1);
  }

  private aimAndShoot(enemy: BotTargetInfo, ctx: BotContext, t: number, allowTurnPenalty = false): void {
    const weapon = WEAPONS[this.equipment as 'rifle' | 'smg'];
    if (!weapon) return;
    if (this.isReloading) return;
    // Suppressed: the sight picture is gone for a moment after a near miss.
    if (this.holdsFire(t)) return;

    // Decide the aim pose before the fire-rate gate. A rifle waits 0.7 s
    // between shots; updating the pose only on a firing tick made it blink
    // off between shots and could miss the stuck sample.
    const eye = this.eyePos();
    const aimY = enemy.emplacement
      ? enemy.position.y + 0.8
      : enemy.position.y + (enemy.crouching ? 0.8 : 1.1);
    const distToTarget = Math.hypot(
      enemy.position.x - eye.x, aimY - eye.y, enemy.position.z - eye.z,
    ) || 1;
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    this.isAiming = (this.equipment === 'rifle' ? distToTarget > 22 : distToTarget > 34) && speed < 1.2;
    if (this.isAiming) this.lastAimAt = t;

    if (t - this.lastShotAt < weapon.fireRate) return;

    // Reaction time: acquiring a different target costs a short human beat.
    if (this.aimTargetId !== enemy.id) {
      this.aimTargetId = enemy.id;
      this.aimTargetAt = t + TARGET_ACQUISITION_MIN + Math.random() * TARGET_ACQUISITION_VARIANCE;
    }
    const acquiring = t < this.aimTargetAt;

    // Aim at the emplacement body for builds, at the torso for players. A
    // crouched body is shorter, so aim lower or the round flies over its head.
    const aimPoint: Position = {
      x: enemy.position.x,
      y: enemy.emplacement
        ? enemy.position.y + 0.8
        : enemy.position.y + (enemy.crouching ? 0.8 : 1.1),
      z: enemy.position.z,
    };
    const fwd = this.forwardDir();
    const dx = aimPoint.x - eye.x;
    const dy = aimPoint.y - eye.y;
    const dz = aimPoint.z - eye.z;
    const dist = Math.hypot(dx, dy, dz) || 1;
    const dot = (fwd.x * dx + fwd.y * dy + fwd.z * dz) / dist;
    const angle = Math.acos(Math.max(-1, Math.min(1, dot)));
    if (angle > AIM_TOLERANCE_RAD) {
      // Snap-turn faster when not flanking; flanking bots lead with movement
      const turnSpeed = allowTurnPenalty ? 6 : 12;
      const desired = Math.atan2(-dx, -dz);
      let diff = desired - this.rotation.yaw;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      this.rotation.yaw += diff * Math.min(1, turnSpeed * dtOf(ctx));
      return;
    }

    if (!ctx.canSee(eye, aimPoint)) return;
    if (acquiring) return; // still reacting; do not fire until the beat elapses

    // Accuracy: a range curve from the shared rules, with the shared stance
    // rule weighted by distance. Crouching helps and running spoils the shot,
    // but only where a wobble can miss: inside a doorway a moving bot is still
    // deadly, and at 40 m a settled crouch is the only way to land anything.
    // A rolled miss must really miss: the aim vector is pushed sideways by
    // 2-3 m at the target plane, so the server's shot ray passes beside the
    // body.
    const baseAcc = this.equipment === 'rifle' ? BOT_ACCURACY.rifleHitChance : BOT_ACCURACY.smgHitChance;
    const stanceAcc = Math.max(BOT_ACCURACY.movingAccuracyFloor, Math.min(BOT_ACCURACY.stanceBonusCap, stanceAccuracyFactor({
      aimed: this.isAiming,
      crouched: this.isCrouching,
      speed,
      sprinting: this.isSprinting,
    })));
    const stanceFactor = 1 + (stanceAcc - 1) * stanceDistanceWeight(dist);
    const falloffRange = this.equipment === 'rifle'
      ? BOT_ACCURACY.rifleFalloffRange : BOT_ACCURACY.smgFalloffRange;
    const hitChance = botHitChance(baseAcc, dist, falloffRange, stanceFactor);
    const acc = Math.min(1, hitChance);
    let aimDir = { x: dx / dist, y: dy / dist, z: dz / dist };
    if (Math.random() > acc) {
      const side = Math.random() * Math.PI * 2;
      const off = (BOT_ACCURACY.missOffsetMin + Math.random() * BOT_ACCURACY.missOffsetSpread) / dist;
      const rx = -dz / dist;
      const rz = dx / dist;
      const rl = Math.hypot(rx, rz) || 1;
      aimDir = {
        x: aimDir.x + (rx / rl) * Math.cos(side) * off,
        y: aimDir.y + Math.sin(side) * off * 0.6,
        z: aimDir.z + (rz / rl) * Math.cos(side) * off,
      };
      const l = Math.hypot(aimDir.x, aimDir.y, aimDir.z) || 1;
      aimDir = { x: aimDir.x / l, y: aimDir.y / l, z: aimDir.z / l };
    }

    if (this.useAmmo()) {
      this.lastShotAt = t;
      this.isShooting = true;
      if (enemy.emplacement && ctx.fireAtEmplacement) {
        ctx.fireAtEmplacement(this, enemy.id, aimDir, BOT_EYE_HEIGHT);
      } else {
        ctx.fireWeapon(this, enemy, aimDir, BOT_EYE_HEIGHT);
      }
    } else {
      this.startReloadIfNeeded();
    }
  }

  private startReloadIfNeeded(): void {
    if (!this.isReloading && this.currentAmmo < this.magazineSize) {
      this.startReload();
    }
  }

  // ---------------- Building helpers ----------------

  private get remainingBlocks(): number {
    // Bots get a per-life building budget tracked externally; default 12
    return this.botBlocks;
  }
  private botBlocks: number = 12;
  /** The budget this life started with (36 normally, 50 under SERVER_BETA).
   *  Thresholds that mean "most of the budget is left" must scale with it. */
  private botBlockBudget: number = 12;

  /** True in the team's rear spawn area, including a buffer in front of the
   *  spawn band. Bots advance out of it before they dig or build. */
  private inSpawnBuildZone(z: number): boolean {
    return this.team === 'blue'
      ? z <= BLUE_SPAWN_Z_MAX + SPAWN_BUILD_CLEARANCE
      : z >= RED_SPAWN_Z_MIN - SPAWN_BUILD_CLEARANCE;
  }

  private tryBuildColumnAt(ctx: BotContext, gx: number, gy: number, gz: number, height: number): void {
    // getGroundHeight reads a built wall as ground: a panic column aimed at an
    // old trench or bunker would start on its top and raise the same single
    // column again. Never add blocks to a column that already holds a built
    // block, and never raise a column past two blocks.
    height = Math.min(height, 2);
    if (ctx.world.getVoxel?.(gx, gy - 1, gz)?.type === VOXEL_BUILT) return;
    const builtInColumn = typeof ctx.world.hasBuiltInColumn === 'function'
      ? ctx.world.hasBuiltInColumn(gx, gz)
      : (ctx.world.getModifiedVoxels?.() ?? []).some(
        (v) => v.type === VOXEL_BUILT && v.x === gx && v.z === gz,
      );
    if (builtInColumn) return;
    for (let i = 0; i < height; i++) {
      if (this.botBlocks <= 0) return;
      const y = gy + i;
      if (!ctx.world.canBuild(gx, y, gz)) continue;
      // Don't bury ourselves
      if (Math.abs(gx - this.position.x) < 0.9 && Math.abs(gz - this.position.z) < 0.9 && y <= Math.ceil(this.position.y + 1.7)) continue;
      ctx.buildBlock(this, { x: gx, y, z: gz });
      this.botBlocks--;
      this.blocksPlaced++;
    }
  }

  // ---------------- Misc ----------------

  private snapToGround(ctx: BotContext): void {
    const g = ctx.world.getGroundHeightBelow(this.position.x, this.position.y, this.position.z);
    // Smooth vertical follow: climb steps, fall quickly
    if (this.position.y < g) {
      this.position.y = Math.min(g, this.position.y + Math.max(0.25, 6 * dtOf(ctx)));
    } else if (this.position.y > g + 0.05) {
      this.position.y = Math.max(g, this.position.y - Math.min(9 * dtOf(ctx), this.position.y - g));
    } else {
      this.position.y = g;
    }
  }

  private groundProbe(ctx: BotContext, x: number, z: number): number {
    return ctx.world.getGroundHeightBelow(x, this.position.y, z);
  }

  /**
   * The head cell and the cell above it are free: the movement probe's own
   * clearance test, shared so enclosure detection and stuck recovery agree
   * with the step the bot is trying to take.
   */
  private stepClear(ctx: BotContext, x: number, z: number): boolean {
    const ground = this.groundProbe(ctx, x, z);
    return (
      !ctx.world.isSolid(Math.round(x), Math.round(ground + 0.8), Math.round(z)) &&
      !ctx.world.isSolid(Math.round(x), Math.round(ground + 1.6), Math.round(z))
    );
  }

  private hasNearbyEnemy(ctx: BotContext, range: number): boolean {
    return ctx.targets.some((cand) =>
      !cand.isDead &&
      cand.team !== this.team &&
      Math.hypot(cand.position.x - this.position.x, cand.position.z - this.position.z) < range,
    );
  }

  private findCampSpot(ctx: BotContext, threat: Position): Position | null {
    // Look for a solid block within 12m that has clear LOS toward the threat
    const ix = Math.round(this.position.x);
    const iz = Math.round(this.position.z);
    let best: Position | null = null;
    let bestScore = -Infinity;
    for (let r = 2; r <= 12; r++) {
      for (let a = 0; a < 8; a++) {
        const ang = (a / 8) * Math.PI * 2;
        const cx = ix + Math.round(Math.cos(ang) * r);
        const cz = iz + Math.round(Math.sin(ang) * r);
        const cy = ctx.world.getGroundHeight(cx, cz);
        // Need cover adjacent (solid at head height next to spot) but spot itself open
        if (ctx.world.isSolid(cx, Math.round(cy + 0.8), cz)) continue;
        const hasWallBehind =
          ctx.world.isSolid(cx + Math.round(Math.cos(ang)), Math.round(cy + 0.8), cz + Math.round(Math.sin(ang)));
        const seesThreat = ctx.canSee({ x: cx, y: cy + BOT_EYE_HEIGHT, z: cz }, threat);
        if (!seesThreat) continue;
        const score = (hasWallBehind ? 2 : 0) + Math.random();
        if (score > bestScore) {
          bestScore = score;
          best = { x: cx, y: cy, z: cz };
        }
      }
    }
    return best;
  }

  private pickWander(ctx: BotContext): void {
    // Stay inside the (enlarged) battlefield bounds with a margin; the old
    // hardcoded half=100 kept bots penned in on the 448-wide map.
    const half = WORLD_SIZE / 2 - CHUNK_SIZE;
    this.waypoint = {
      x: Math.max(-half, Math.min(half, this.position.x + (Math.random() - 0.5) * 40)),
      y: GROUND_LEVEL,
      z: Math.max(-half, Math.min(half, this.position.z + (Math.random() - 0.5) * 40)),
    };
    this.wanderUntil = ctx.serverTime + 3 + Math.random() * 4;
  }

  refillBlocks(): void {
    this.botBlockBudget = spawnBlocks();
    this.botBlocks = this.botBlockBudget;
    this.aimTargetId = null;
    this.isShooting = false;
    this.trenchPlan = null; // drop any half-built trench on death/respawn
    this.trenchWallHalf = 0;
    this.buildPlan = null; // ...and any unfinished bastion blueprint
    this.digPlan = null;
    this.assistingBuild = false;
    this.trenchPaceTick = 0;
    this.lastTrenchCell = 0;
    this.lastStructureKind = null;
    this.structureBlocksPlaced = 0;
    this.fortifyStage = 0;
    this.trenchOnLine = false;
    this.stagingSince = null;
    this.trenchCenter = null;
    this.trenchDoneAt = null;
    // A death ends the work state too: starting the next life still in TRENCH
    // or BUILD ran the old job without a plan and lost the annex or gun job.
    this.botState = 'ADVANCE';
    this.stateUntil = 0;
    this.waypoint = null;
    this.campSpot = null;
    this.flankPoint = null;
    this.resetSuppression();
    this.gunCooldownUntil = -100;
    this.gunIdleAt = 0;
    // A fresh life starts with a clean stuck record: strikes and recovery
    // attempts from the death spot must not shorten the new run's patience.
    this.stuckStrikes = 0;
    this.recoveryAttempts = 0;
    this.lastRecoveryAt = -100;
    this.lastProgressCheckAt = 0;
    this.progressPos = { x: this.position.x, y: this.position.y, z: this.position.z };
    this.detourUntil = -1;
    this.gunSupplyCooldownUntil = -100;
  }
}

// dt helper: bots run at fixed server tick rate
const TICK_DT = 1 / 20;
function dtOf(_ctx: BotContext): number {
  return TICK_DT;
}

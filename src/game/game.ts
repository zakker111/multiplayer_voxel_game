import * as THREE from 'three';
import { VoxelWorld, VOXEL_BUILT, VOXEL_SIZE, WORLD_SIZE, CHUNK_SIZE } from './world';
import { VoxelDebrisSystem } from './voxelDebris';
import { pickHitVoxels, hitVoxelSize, type HitVoxelKind } from './hitVoxels';
import { FallingBlocks } from './fallingBlocks';
import { RagdollSystem } from './ragdoll';
import { createBotRig } from './botRig';
import { buildFirstPersonWeapon, IRON_SIGHTS, ironSightAdsPosition } from './models/guns';
import { createVehicleModel, JEEP_WHEEL_RADIUS, VEHICLE_MODELS } from './models/vehicles';
import { applyStructureAim, applyTankAim, jointByName, vehicleJointTree } from './models/rig';
import {
  buildFlagVoxels, FLAG_POLE_MODEL, FLAG_CLOTH_MODEL, FLAG_BEACON_MODEL,
  FLAG_PEDESTAL_MODEL, FLAG_BACKPACK_MODEL,
} from './models/flags';
import {
  DEFAULT_STRUCTURE_TINTS, buildStructureModel, buildWorkshopModel,
  structureMaterialFactory, structureTints, type StructureTints,
} from './models/structures';
import { INSTANCE_COLOR_KEY, INSTANCE_EMISSIVE_KEY, MAX_BOT_PART_INSTANCES, MAX_PROP_PART_INSTANCES, bakePartSources, collectPartEntries, createPartBatch, type PartBatch, type PartSource } from './bodyParts';
import { NameTagBatch, type NameTagHandle } from './nameTags';
import { ContactShadowBatch } from './contactShadows';
import { frameProfile } from './frameProfile';
import { createSkyDome, createVoxelClouds, updateCloudDrift, SKY_HORIZON_COLOR, SUN_DIRECTION } from './sky';
import { EFFECT_FAMILIES, EFFECT_FORWARD, EFFECT_NO_ROTATION, EFFECT_ONE, EFFECT_X_AXIS, EffectWriter, MAX_LIVE_TRACERS, createEffectBatch, pushRetiringOldest, type EffectFamily } from './effectInstances';
import { MuzzleFlashPool, type MuzzleFlash } from './muzzleFlashPool';
import { Player } from './player';
import { rayVehicleDistance, vehicleBlocksStep, vehicleClear, vehicleExitSpot, vehicleGround, type ClearanceBodies } from '../shared/vehiclePhysics';
import { SoundManager, distanceGain } from './sounds';
import { NetworkClient } from './networkClient';
import { spotContactRanges, spotPostCoverage, type SpotPostCoverage } from '../shared/spotting';
import { BOT_STEP_UP, tunnelCutCell } from '../shared/tunnel';
import { TEAM_PARAPET } from '../shared/homeLineBays';
import {
  HOME_LINE_HALF, homeLineLaneCentres, homeLineRows, planFireTrench, planFoxhole,
  planHomeLineRepair, planWorkStructure, workIsViable,
  type StructureKind, type WorkCell, type WorkWorld,
} from '../shared/botWorks';
import {
  bridgeCell, chooseHeading, nextFlankLeg, parapetCells, pitEscape, pitEscapeReady, pitRampCell, squadFlankSide, stepWallCell, type PitEscape,
} from '../shared/botTactics';
import {
  chooseFlagGoal, flagLaneOffsetMetres,
  type FlagGoalRules,
} from '../shared/botGoals';
import {
  GUN_SUPPLY_COOLDOWN_SECONDS, GUN_SUPPLY_ERRAND_SECONDS, GUN_SUPPLY_FIGHT_RANGE,
  GUN_SUPPLY_RADIUS, autoShellPack, gunNeedsAmmoCache, gunWantsShellPack,
} from '../shared/gunSupply';
import { liftCameraOverSightLine } from '../shared/spectatorCamera';
import { shotSpread } from '../shared/accuracy';
import { PlayerState, Position, PlayerStats, Workshops, JeepSnapshot, WorkshopSnapshot, isLegacyInterestCull } from '../shared/types';
import { footstepProfile, footstepStance, LOCAL_FOOTSTEP_VOLUME } from '../shared/footsteps';
import { LatencyTracker } from '../shared/latency';


import { SpatialGrid } from '../shared/spatialIndex';
import { explainRound, roundOutcome, roundResultNote } from '../shared/roundResult';
// Dev Mode and dev-server inventory numbers (shared with the server).
import {
  DEV_MODE_BOTS_PER_TEAM,
  DEV_MODE_PLAYER_BLOCKS,
  DEV_MODE_BOT_BLOCKS,
  BETA_BOT_BLOCKS,
  type CustomMatchSettings,
  DEFAULT_CUSTOM_MATCH_SETTINGS,
  MAX_BUILD_UP,
  customEmplacementLimit as sharedCustomEmplacementLimit,
  normalizeCustomMatchSettings,
} from '../shared/types';

// Local copies previously drifted from the server (shared/types) values;
// now sourced from the shared module so client and server agree on spawns/flags.
import {
  BLUE_SPAWN_Z_MIN,
  BLUE_SPAWN_Z_MAX,
  RED_SPAWN_Z_MIN,
  RED_SPAWN_Z_MAX,
  SPAWN_X_RANGE,
  STARTING_BUILD_BLOCKS,
  BLUE_FLAG_POS,
  RED_FLAG_POS,
  WEAPONS,
  weaponDamage,
  gunStats,
  DEFAULT_ROUND_MINUTES,
  DEFAULT_RESPAWN_SECONDS,
  INTERMISSION_SECONDS,
  relativeBearingDegrees,
  WORKSHOP_REACH, JEEP_ENTER_REACH, BENCH_REACH, BENCH_OFFSET, benchPosition, TOOLS,
  WORKSHOP_CENTERS, WORKSHOP_START_STOCK, WORKSHOP_CAPACITY, WORKSHOP_TRICKLE_PER_SECOND, CAPTURE_BLOCK_REWARD,
  SHELL_PACK_COST, SHELL_PACK_LIMIT, SHELL_PACK_ROUNDS, MAX_RESERVE_MAGAZINES,
  CAPTURE_ESCAPE_SECONDS, FLAG_PICKUP_RADIUS, FLAG_BASE_GROUND_TOLERANCE, FLAG_DROPPED_GROUND_TOLERANCE, INTEREST_RADIUS, SPAWN_PROTECTION_SECONDS,
  healedHp,
  WORLD_HALF, applyWorldSize, DEFAULT_WORLD_SIZE, vehicleSpec, WRECK_LIFETIME_SECONDS, JEEP_IDLE_LIFETIME_SECONDS, JEEP_SCUTTLE_WARNING_SECONDS, isOutOfWorld,
  VOXEL_AIR, VOXEL_DIRT, VOXEL_GRASS, GROUND_LEVEL, WORLD_FLOOR_Y,
  VOXEL_MAX_DURABILITY, VOXEL_SHOT_DAMAGE,
  emplacementSpec, emplacementDismantleRefund, EMPLACEMENTS, EMPLACEMENT_DISMANTLE_SECONDS, type EmplacementKind, type BlueprintSlots, type BlueprintCounts, type EmplacementSnapshot,
  MANNED_EMPLACEMENTS, EMPLACEMENT_MOUNT_REACH, EMPLACEMENT_SHELL_GRAVITY,
  emplacementLimitNote, emplacementAmmoCap, AMMO_CACHE_RADIUS, EMPLACEMENT_LABELS,
  EMPLACEMENT_USE_REACH, EMPLACEMENT_MAX_PITCH, EMPLACEMENT_GUN_HEIGHT, emplacedShotDirection,
  emplacementMgSpread, roundStrikesBody,
  CANNON_BLAST_RADIUS, MORTAR_BLAST_RADIUS, CANNON_BLAST_DAMAGE, MORTAR_BLAST_DAMAGE,
  GRENADE_THROW_SPEED, GRENADE_GRAVITY, GRENADE_CRATER_POWER, GRENADE_LANDING_FUSE_SECONDS,
  GRENADE_BLAST_RADIUS, grenadesForMode,
  GRENADE_THROW_COOLDOWN_SECONDS, GRENADE_BOT_COOLDOWN_SECONDS,
  GRENADE_BOT_MIN_RANGE, GRENADE_BOT_MAX_RANGE, GRENADE_BOT_CLUSTER_RADIUS,
  MAX_LIVE_GRENADES,
  jeepRoundDamage,
  vehicleDamageTaken, clampVehicleAim,
  type VehicleDamageSource,
  type VehicleKind,
  SUPPLY_CRATE_CAPACITY, SUPPLY_CRATE_DRAW, SPOTTING_POST_RADIUS,
  type EmplacementSpec, type Footprint, type SpotContact,
  isWorkshopProtectedCell,
  type WeaponStats,
  type RoundPhase,
  type RoundSnapshot,
  type RoundWinner,
} from '../shared/types';
import {
  CANNON_SHELL_SPEED, MORTAR_SHELL_SPEED, ballisticVelocity, lobVelocity, blastVoxelHits, shellArc, mortarImpactPoint,
  ballisticRange, grenadeThrowFlightSeconds, droppedShotImpact, leadPoint, ledShellPoint, measuredVelocity,
  shellStopsAt, type ShellObstacle,
} from '../shared/ballistics';
import {
  INBOUND_DODGE_SECONDS, INBOUND_SUPPRESS_SECONDS, fragThreat, incomingDodge,
  shellThreat, type IncomingThreatSource,
} from '../shared/incoming';
import { SHELL_STEP, stepOfflineShells } from './localShells';
import { BOT_TRENCH } from '../shared/tuning';
import { botGrenadeThrow, botMayThrowGrenade, grenadeThrowClears, stepOfflineGrenades, type OfflineGrenade } from './localGrenades';
import {
  BOT_BUILD_BLOCK_SECONDS, BOT_BUILD_SIGHT_RANGE, BOT_DEFAULT_MAX_HP, BOT_EYE_HEIGHT,
  BOT_IDLE_WATCHDOG_SECONDS,
  GUN_RECRUIT_RANGE, SQUAD_BUILD_SHARE_RADIUS, SQUAD_FOLLOW_GAP, SQUAD_FOLLOW_RADIUS,
  botCanSee, botShouldAbandonIdleGun, botShouldLeaveGun,
} from '../shared/botBrain';
import {
  botRoundRecipient, buildBlocksStep, mannedNestEngageTarget,
  MANNED_NEST_ENGAGE_RANGE, nearestBuildTarget, rayCastBuilds, shooterDamage,
} from './localCombat';

/** Step height reported for a build in the movement probe: taller than any wall a
 *  bot climbs, so the existing 45-degree steering turns it around the build. */
const BUILD_STEP_HEIGHT = 99;

/**
 * Draw a seat's stand-in figure only for someone else's body, never your own
 * (the first-person camera is in that seat) and never on a wreck.
 */
function showSeatFigure(id: string | null | undefined, localId: string, wreck: boolean): boolean {
  return !!id && !wreck && id !== localId;
}
/** Fireball drawn where an abandoned jeep burns itself down. */
const JEEP_SCUTTLE_BLAST_RADIUS = 2.6;
import { WreckSmokeSystem } from './wreckSmoke';

/** How long a killfeed row stays on screen. */
const KILLFEED_SECONDS = 8;
/** A muzzle flash lives 70 ms; the capped list keeps its cost bounded (see
 *  createMuzzleFlash — batched parts and sparks, no light). */
const MUZZLE_FLASH_SECONDS = 0.07;
const MAX_MUZZLE_FLASHES = 32;
/** Lowest render pixel ratio adaptive quality will use, in device pixels per
 *  CSS pixel. 0.5 keeps every block edge, weapon and label crisp instead of
 *  letting slow frames smear a 0.35 image back up. A small window is limited
 *  by this ratio, a large one by the pixel cap below. The headroom is paid for
 *  by batching wreck smoke into one draw and drawing only live debris slots. */
const MIN_ADAPTIVE_PIXEL_RATIO = 0.5;
/** Large windows also cap the 3D backing store at this many pixels: a 1080p
 *  window holds 0.5, a 1440p window settles near 0.42, a 4K window near 0.28,
 *  a small 502x788 window stays at 0.5. */
const MAX_ADAPTIVE_LOW_PIXELS = 640000;
const ADAPTIVE_SCALE_STEP = 0.25;
/** Average frame time over one adaptive window (seconds of sampled frames). */
const ADAPTIVE_WINDOW_SECONDS = 0.75;
/** Average frame time over a window that lowers the render scale. 22 ms is
 *  below 45 fps, so a 60 Hz display with a slower frame steps down instead of
 *  sitting in the 30-45 fps band. */
const ADAPTIVE_SLOW_SECONDS = 0.022;
/** Average frame time that also shortens the terrain view distance. 32 ms is
 *  slower than 30 fps; below that, shortening the view is the biggest win.
 *  At the minimum pixel ratio the same 22 ms limit also shortens the view:
 *  with no more pixels to cut, this is the only way to get a weak GPU back
 *  toward 60 fps without making the image blurry again. */
const ADAPTIVE_VERY_SLOW_SECONDS = 0.032;
/** Average frame time that counts as healthy and may raise the scale again.
 *  20 ms includes a 60 Hz vsync frame (~16.7 ms); the old 15 ms limit could
 *  never be met on a 60 Hz display, so a lowered scale never recovered. */
const ADAPTIVE_GOOD_SECONDS = 0.020;
/** Healthy 2 s windows needed before a raise. */
const ADAPTIVE_GOOD_WINDOWS = 3;
/** Seconds after a drop before the scale may rise again. A raise that is
 *  followed by a drop doubles this wait (up to the cap), so a scale that is
 *  too slow cannot bounce up and down. */
const ADAPTIVE_RAISE_COOLDOWN = 8;
const ADAPTIVE_RAISE_COOLDOWN_MAX = 120;
/** Seconds a raised scale must hold before the backoff resets. */
const ADAPTIVE_PROBATION = 20;
/** Seconds of startup frames adaptive quality ignores: terrain bake, shader
 *  compile and first uploads are a one-time cost, not a steady frame cost, and
 *  counting them dropped the scale and the view at load with no way back up. */
const ADAPTIVE_START_GRACE = 4;
/** Exposure for the filmic tone curve on lit surfaces. Unlit art (sky,
 *  clouds, effects, labels, contact blobs) opts out with `toneMapped: false`
 *  and keeps its authored palette, so this only tunes shaded colours. */
const TONE_MAPPING_EXPOSURE = 1.12;
/** Landing bursts alive at once; the oldest is retired to make room. The
 *  per-family caps for tracers and sparks live in `effectInstances.ts`, where
 *  the client render probe asserts them (`measureSustainedFire`). */
const MAX_IMPACT_BURSTS = 60;
/** Hit feedback on a build. At the old 180 ms/0.6 peak the glow spent most of
 *  its life near white and flattened the nest into a silhouette, so it now
 *  peaks lower and clears sooner while staying unmistakable at night. */
const HIT_FLASH_SECONDS = 0.14;
const HIT_FLASH_EMISSIVE = 0.4;

/** Per-frame scratch for the tumbling shells and fireworks: rotation deltas are
 *  built here, never allocated per shell. */
const SHELL_SPIN = new THREE.Quaternion();
const SHELL_SPIN_EULER = new THREE.Euler();
const FIREWORK_SPIN = new THREE.Quaternion();
const FIREWORK_SPIN_EULER = new THREE.Euler();
/** Scale and spin scratch for the effect batches, which copy on write. */
const EFFECT_SCALE = new THREE.Vector3();
const EFFECT_SPIN = new THREE.Quaternion();
/** Eight cube positions on a unit circle: the voxel ring left by an impact. */
const IMPACT_MARK_DIRECTIONS: ReadonlyArray<readonly [number, number]> = [
  [1, 0], [0.7071, 0.7071], [0, 1], [-0.7071, 0.7071],
  [-1, 0], [-0.7071, -0.7071], [0, -1], [0.7071, -0.7071],
];
const IMPACT_MARK_RIGHT = new THREE.Vector3();
const IMPACT_MARK_UP = new THREE.Vector3();
const IMPACT_MARK_POS = new THREE.Vector3();
/** Blast fireball voxels: [x, y, z, size, colour] in unit radius. */
const BLAST_VOXELS: ReadonlyArray<readonly [number, number, number, number, number]> = [
  [0, 0, 0, 1.0, 0xfff0a0],
  [0.42, 0.2, 0.08, 0.72, 0xffd75e],
  [-0.42, 0.15, -0.08, 0.72, 0xffd75e],
  [0.08, 0.46, 0.05, 0.7, 0xffe066],
  [0.05, -0.42, 0.1, 0.7, 0xffb347],
  [0.08, 0.12, 0.44, 0.68, 0xffc247],
  [-0.06, 0.08, -0.44, 0.68, 0xffc247],
  [0.36, -0.24, 0.34, 0.6, 0xffa53d],
  [-0.36, -0.2, 0.3, 0.6, 0xffa53d],
  [0.34, 0.32, -0.3, 0.58, 0xffb347],
  [-0.34, 0.28, -0.34, 0.58, 0xffb347],
  [0.12, 0.3, 0.34, 0.56, 0xff9a3d],
];
/** Tracer-step scratch: the whiz check runs per tracer per frame and used to
 *  allocate five vectors each time, which a firefight paid as GC pauses. */
const TRACER_PREV = new THREE.Vector3();
const TRACER_DIR = new THREE.Vector3();
const TRACER_TO_PLAYER = new THREE.Vector3();
const TRACER_CLOSEST = new THREE.Vector3();
const TRACER_HEAD = new THREE.Vector3();
const REACH_SCRATCH = new THREE.Vector3();
/** Where a vehicle mesh is lerped to each frame. Written before every lerp, so
 *  a 24-vehicle match no longer allocates a Vector3 per vehicle per frame. */
const VEHICLE_LERP_TARGET = new THREE.Vector3();
const SPECTATOR_DESIRED = new THREE.Vector3();
const SPECTATOR_FORWARD = new THREE.Vector3();
const SPECTATOR_RIGHT = new THREE.Vector3();
const TANK_BACK = new THREE.Vector3();
const TANK_SEAT = new THREE.Vector3();
const TANK_UP = new THREE.Vector3(0, 1, 0);
/** Where the first-person weapon is pulled each frame (hip / ADS / reload). */
const WEAPON_TARGET = new THREE.Vector3();

// Gun sight constants live with the gun models in models/guns.ts; keep them
// re-exported here for callers and tests that import from game.
export { IRON_SIGHTS, ironSightAdsPosition };
export type { IronSightSpec } from './models/guns';
/** Paint burned off a destroyed vehicle or build. Dark enough to read as
 *  charcoal, light enough that the facets still catch the light. */
const WRECK_CHAR_COLOR = 0x57514a;
/** Scratch for the per-instance flash colour: the flash loop runs per part per
 *  frame for the flash window, so it must not allocate a Color each time. */
const FLASH_SCRATCH = new THREE.Color();
/** A hit build's own paint, re-read per part per frame while the flash lasts. */
const BASE_COLOR_SCRATCH = new THREE.Color();
/** How long a damage-direction arc lingers after you are hit. */
const DAMAGE_INDICATOR_SECONDS = 2;
/** Seconds between latency probes. */
const PING_INTERVAL_SECONDS = 2;

/** One round's landing: a flash, a ground/wall ring and a few debris chips. */
interface ImpactBurst {
  /** Where the round landed, and the surface normal it hit. */
  position: THREE.Vector3;
  surface: THREE.Vector3;
  /** Orientation of the ring, which lies along the surface. */
  ringQuaternion: THREE.Quaternion;
  chips: Array<{ position: THREE.Vector3; velocity: THREE.Vector3; angle: number }>;
  life: number;
  maxLife: number;
}

/** Offline Beta judges build spots with the server's own layout rules
 *  (serverGame.ts), so a ghost that reads green places exactly the same way. */
const LOCAL_EMPLACEMENT_ENEMY_BASE_RING = 40;
const LOCAL_EMPLACEMENT_OWN_FLAG_CLEARANCE = 10;
const LOCAL_EMPLACEMENT_WORKSHOP_CLEARANCE = 8;
const LOCAL_EMPLACEMENT_SEPARATION = 0.5;
const LOCAL_EMPLACEMENT_PREVIEW_INTERVAL = 120;

/** Dev Mode's named guest: blue's first body answers to this, so an offline
 *  match always has one bot a viewer can pick out and follow by name. Every
 *  other body keeps the dev server's `bot1…botN` numbering. */
const DEV_MODE_SPECIAL_BOT_NAME = 'seppo';

/** Separating-axis test for two oriented footprints on the XZ plane, the same
 *  rectangle test the server uses, so different build sizes compare correctly. */
function localRectsOverlap(
  ax: number, az: number, ayaw: number, aSpec: Footprint,
  bx: number, bz: number, byaw: number, bSpec: Footprint,
): boolean {
  const rect = (yaw: number) => ({
    f: { x: -Math.sin(yaw), z: -Math.cos(yaw) },
    s: { x: Math.cos(yaw), z: -Math.sin(yaw) },
  });
  const a = rect(ayaw), b = rect(byaw);
  for (const axis of [a.f, a.s, b.f, b.s]) {
    const pa = ax * axis.x + az * axis.z;
    const pb = bx * axis.x + bz * axis.z;
    const ha = aSpec.halfLength * Math.abs(a.f.x * axis.x + a.f.z * axis.z) +
      aSpec.halfWidth * Math.abs(a.s.x * axis.x + a.s.z * axis.z);
    const hb = bSpec.halfLength * Math.abs(b.f.x * axis.x + b.f.z * axis.z) +
      bSpec.halfWidth * Math.abs(b.s.x * axis.x + b.s.z * axis.z);
    if (Math.abs(pa - pb) >= ha + hb) return false;
  }
  return true;
}

/** Scratch vectors for the offline perception ray: botCanSee is synchronous
 *  and never re-enters, so one set is enough for every candidate check. */
const BOT_SEE_EYE = new THREE.Vector3();
const BOT_SEE_TARGET = new THREE.Vector3();
const BOT_SEE_DIR = new THREE.Vector3();

/** What an offline bot shoots at: a body (player or bot) or an enemy build. */
type BotTarget = {
  pos: THREE.Vector3;
  isPlayer: boolean;
  bot?: Bot;
  emplacement?: EmplacementSnapshot;
};


/** One offline miner's supply trip: dig a carry, then bank it. */
interface BotLogisticsTask {
  /** `bank` first hands the shop this bot's Dev Mode spawn stack, so a stocked
   *  workshop ends the trip before a single block is dug. */
  phase: 'bank' | 'gather' | 'return';
  target: { x: number; y: number; z: number } | null;
  nextMineAt: number;
  carried: number;
  /** Columns this trip already took, so a miner scrapes across the ground
   *  instead of digging a shaft beside itself. */
  mined: Set<string>;
}

/** Offline workshop logistics, sized like the server's: two miners a team on a
 *  real roster, 12-block carries, and a 110-block watermark, which is what the
 *  server's own bots keep the shop stocked to. */
/** An SMG does full damage only inside 18 m and collapses past it; a bot that
 *  sprays from 60 m just gives its position away, so it holds fire and closes. */
const LOCAL_SMG_FIRE_RANGE = 32;
/** How many in-band bodies one lob considers, nearest first: a throw that cover
 *  would swallow is repositioned onto the next body instead of skipped. */
const BOT_GRENADE_AIM_CANDIDATES = 4;
const BOT_LOGISTICS_PER_TEAM = 2;
const BOT_LOGISTICS_CAPACITY = 12;
const BOT_LOGISTICS_MIN_STOCK = 110;
const BOT_LOGISTICS_MINE_RADIUS = 8;

/** What the offline shop can spend a team's stock on. */
type LocalPurchase = EmplacementKind | 'jeep' | 'tank';
/** The offline shop's spending order (see localSpendTurnIs). The jeep turn
 *  comes first so bots build and drive jeeps sooner in Custom Match, instead
 *  of waiting behind the MG nest, cannon, mortar and spotting post; the guns
 *  and the spotting post follow, and the supply crate is last. */
const LOCAL_SPEND_ORDER: LocalPurchase[] = ['jeep', 'mgNest', 'cannon', 'mortar', 'ammoCache', 'spottingPost', 'supplyCrate'];
/** The offline squads only start saving for a tank after the opening minutes.
 *  Early on the shop's 80 blocks belong to the nest and the first jeep, and a
 *  120-block tank at the whistle would starve the line and be waiting at the
 *  pad before anyone has a position. Late enough to let the opening play out,
 *  early enough that a 30-minute round still fields one. */
const BOT_TANK_EARLIEST_SECONDS = 100;
/** A turn that has not bought in this long is skipped: long enough for most
 *  purchases to be funded from the 0.4 blocks/s trickle (the nest's 70 takes
 *  175 s) when it can, but short enough to keep the rotation moving so bots
 *  build more cannons, MGs and mortars instead of waiting on one stuck turn. */
const LOCAL_SPEND_TURN_TIMEOUT_SECONDS = 120;
/** Offline Beta runs one bot jeep errand per team at a time, like the server. */
const BOT_JEEP_MAX_DRIVERS_PER_TEAM = 1;
/** Seconds between speculative rounds from a shell gun that has nothing it can
 *  see: slow enough to keep the belt for the fight, often enough that a mortar
 *  is not scenery. */
const BOT_AREA_FIRE_SECONDS = 8;
/** Terrain view distance steps, longest first. Adaptive quality steps down
 *  this list on slow frames; the fog end follows the same number, so nothing
 *  pops at the edge of the drawn terrain. */
const WORLD_DISTANCES = [400, 300, 220, 160, 120, 90, 65] as const;
/** Fog starts at this fraction of the view distance. 0.62 keeps the near and
 *  mid field clear (the old 0.42 let haze reach into midfield) and still fades
 *  the last 38% into the horizon, so the terrain draw edge never shows. */
const WORLD_FOG_START = 0.62;
/** At this view distance and below, adaptive quality hides the cloud layer.
 *  The sky dome, name tags and contact shadows stay on at every level: name
 *  tags are how a player picks out a body, and the sky and shadows are one
 *  cheap draw each that keep the horizon and bodies grounded. */
const DECOR_HIDE_DISTANCE = 120;
/** Bots (and corpses) beyond this camera distance are not baked into the part
 *  batches. It matches the server's interest radius (and the longest view
 *  distance), so a body is drawn as far as its name tag and contact shadow;
 *  the bake still caps it at the current fog distance. */
const BOT_PART_RENDER_DISTANCE = INTEREST_RADIUS;
/** Past this distance a bot skips its tiny gun, spade and build-block voxels
 *  (about 56 of its 92 boxes) and draws only the body silhouette. */
const BOT_PART_DETAIL_DISTANCE = 55;
/** Capacity of one merged box batch. All opaque box parts of the same finish
 *  share it: on this project's Intel test adapter each instanced draw costs
 *  ~0.3 ms, so 40 bot/prop kinds as 40 draws cost ~12 ms while the same boxes
 *  in one instanced draw cost a fraction of that. 16k slots cover 40 bodies
 *  plus corpses and every prop, vehicle and structure part in view. */
const MERGED_BOX_CAPACITY = 16384;
/** Another body's footsteps fade out by this distance in metres. */
const FOOTSTEP_AUDIBLE_RANGE = 40;
/** A blast throws its blocks into view up to this far from the camera — the
 *  distance the fog starts at, so every explosion a player can see throws
 *  chips. The debris pool is fixed, so a longer throw adds no draw calls: only
 *  the existing single instanced mesh draws more of its 240 chips. */
const MAX_DEBRIS_SPAWN_DISTANCE = 120;
const BOT_JEEP_COOLDOWN_SECONDS = 30;
/** The tank detail is rarer than a jeep errand: one per team, and the
 *  team has to have saved the whole 120-block price. */
const BOT_TANK_COOLDOWN_SECONDS = 45;
/** A tank is slower than a jeep, so its errand gets longer to reach the stand. */
const BOT_TANK_DRIVE_SECONDS = 150;
/** Drops the crew this far from the enemy stand, wider than a jeep's stop. */
const BOT_TANK_ARRIVE_RADIUS = 60;
/** The tank waits at the pad this long for its MG gunner to climb aboard. */
const BOT_TANK_WAIT_FOR_GUNNER_SECONDS = 12;
/** How long the assigned gunner may take to walk to the tank before the errand
 *  carries on with the driver alone. */
const BOT_TANK_GUNNER_APPROACH_SECONDS = 40;
/** A bot driver opens fire at the nearest enemy inside this range: direct fire
 *  from a moving hull is short-ranged, and the traverse arc does the rest. */
const BOT_TANK_CANNON_RANGE = 85;
/** A jeep errand ends once it is this close to the enemy flag stand. Tight
 *  enough that the body it drops is inside the base and can run the flag, and
 *  loose enough that the jeep still gets there: at 22 m the errands died in
 *  the defences before they could stop. */
const BOT_JEEP_ARRIVE_RADIUS = 45;
/** Inside this radius of a pickable enemy flag the pickup owns the bot: the
 *  last metres are walked straight at the flag itself. The lane and the flank
 *  wing both keep their offsets down here, so a runner that reached the stand
 *  could keep circling it while a fight was on. */
const BOT_FLAG_GRAB_RANGE = 14;
/** The flank legs close on the stand only down to a 25 m ring. Inside this
 *  distance the runner takes the closing lane instead, so it reaches the
 *  grab range and takes the flag instead of circling the stand. */
const BOT_FLAG_FLANK_CLOSE_METRES = 40;
/** The defenders' home line is a 2-block-high wall 26 m in front of the stand
 *  (2 m further out on the field side). A runner walks round its end instead
 *  of into it: the wall is taller than BOT_STEP_UP and stopped runners 28-45 m
 *  from the stand. */
const HOME_LINE_WALL_FROM_FLAG = BOT_TRENCH.homeLineMetres + 2;
const HOME_LINE_END_X = Math.floor(BOT_TRENCH.laneSpreadMetres / BOT_TRENCH.lineSpacingMetres)
  * BOT_TRENCH.lineSpacingMetres + HOME_LINE_HALF;
const HOME_LINE_WING_X = HOME_LINE_END_X + 5;
/** A line that crosses the wall row this far out clears its end with the body radius. */
const HOME_LINE_CLEAR_X = HOME_LINE_END_X + 2;
/** Within this many metres of the goal, a blocked straight line goes by the wing. */
const HOME_LINE_ROUTE_RANGE = 80;

/** The flag-goal rules the offline match uses. The priority order itself lives
 * in src/shared/botGoals.ts, shared with the server bots, so the two hosts
 * cannot grow two different orders again. The numbers are this match's own:
 * a runner always goes for a dropped enemy flag, a home defender always
 * rescues its own, and only runners escort. */
const LOCAL_FLAG_GOAL_RULES: FlagGoalRules = {
  grabRange: BOT_FLAG_GRAB_RANGE,
  dropRescueRange: 60,
  ownDropRange: 95,
  carrierChaseRange: 85,
  escortRange: 120,
  homeRolesAlwaysChase: true,
  homeDefendersAlwaysRescue: true,
  escortForRunnersOnly: false,
  dropForRunnersAlways: true,
  waitAtRespawningStand: true,
};
/** A bot is "wounded" below this share of its health: the name tag and the
 *  radio call say so. A share, not a hit-point count, so a 130 HP bot calls it
 *  at the same point of its life as the server's bot does. */
const BOT_WOUNDED_HP_FRACTION = 0.3;
/** Cover goes up for a defender under fire, or for any bot this badly hurt. */
const BOT_COVER_HP_FRACTION = 0.55;
/** Give up walking to the workshop / driving if the errand stalls this long. */
const BOT_JEEP_APPROACH_SECONDS = 35;
/** Walking pace of Dev Mode's digger between pickaxe swings: a body carrying a
 *  spade does not sprint. */
const BOT_TUNNEL_SPEED = 5.2;
/** Inside this many metres of an enemy the spade is put away and the normal AI
 *  fights; the dig picks its line back up once the enemy is gone. */
const BOT_TUNNEL_FIGHT_RANGE = 9;
/** How long a body sits at the bottom of a crater before the spade comes out:
 *  the walker's own jump and step-up get first refusal. */
const BOT_ESCAPE_DELAY = 0.35;
// How long a body may sit in a hole before it stops respecting built blocks:
// a shaft with a parapet on its rim has no room for a ramp, and "climb it, do
// not chew it" must not mean "stay in the hole for the rest of the match".
const BOT_ESCAPE_PATIENCE = 6;
/** An enemy this close is the fight, not the wall: a body digging its way out
 *  under fire only dies tired. */
const BOT_ESCAPE_FIGHT_RANGE = 12;
/** Pace across the floor of a pit toward its lowest rim. */
const BOT_ESCAPE_STEP_SPEED = 4.4;
/** Pace of a shell-pack run to a dry gun: a body carrying rounds walks. */
const BOT_GUN_SUPPLY_SPEED = 6.2;
/** How often a body that is not already escaping spends a probe on the ground
 *  around it: each sample walks a whole column, so this stays coarse. */
const BOT_ESCAPE_PROBE_SECONDS = 0.4;
// The jeep collides with infantry exactly as it does on the server, so a
// crowded midfield costs a wait or a wide route. The window allows for that
// without letting a genuinely stuck errand run forever.
const BOT_JEEP_DRIVE_SECONDS = 75;
/** Bots do not build in their rear spawn area (the server's clearance). */
const BOT_SPAWN_BUILD_CLEARANCE = 48;
/** Inside this range of the enemy stand, an attacker or flanker without the
 *  flag is on the flag run: the run owns the body, as the server's GRABFLAG
 *  does. No firebase dig, no field work and no panic cover on the way in. */
const BOT_FLAG_RUN_OWNS_BODY_METRES = 120;
/** A forward firebase belongs this far short of the enemy stand. */
const BOT_FOXHOLE_MIN_METRES = 40;
const BOT_FOXHOLE_MAX_METRES = 95;
/** A finished forward firebase is held this long before the runner pushes on. */
const BOT_FIREBASE_HOLD_SECONDS = 9;
/** An enemy inside this range pauses the tools: the fight takes the frame. */
const BOT_WORK_PAUSE_RANGE = 26;
/** Errand routing works on this many metres per cell, which is more than the
 *  jeep's own body, so a fortification between the pad and the flag is a run of
 *  blocked cells the route can go around. */
const JEEP_ROUTE_STEP = 4;
/** Route cells A* may expand before an errand falls back to steering straight. */
const JEEP_ROUTE_BUDGET = 2500;
/** Extra route cost per metre inside this many metres of the centre line: the
 *  fight lives there, so a jeep swings wide around it when the detour is short
 *  enough, which is what keeps an errand alive to reach the far flag. */
const JEEP_ROUTE_DANGER = 80;

/** Squared distance to a plain snapshot position, so the per-frame reach checks
 *  allocate nothing. */
function distanceSquared(from: { x: number; y: number; z: number }, to: Position): number {
  const dx = from.x - to.x;
  const dy = from.y - to.y;
  const dz = from.z - to.z;
  return dx * dx + dy * dy + dz * dz;
}

/** One row of the killfeed. Names are resolved on the client because the server
 *  only sends ids (it never needs to know display names). */
export interface KillfeedEntry {
  id: number;
  killerId: string | null;
  victimId: string;
  killerName: string;
  killerTeam: Team | null;
  victimName: string;
  victimTeam: Team | null;
  weapon: string;
  isHeadshot: boolean;
  /** Wall-clock ms, used only to expire the row. */
  at: number;
}

/* ---------- Tab-held scoreboard data model ---------- */

export interface ScoreboardRow {
  id: string;
  name: string;
  isBot: boolean;
  kills: number;
  deaths: number;
  captures: number;
  kd: number;
  isLocalPlayer: boolean;
  isTopCapturer: boolean;
  /** Round trip in ms, host-measured for online play (the local row reads the
   *  same tracker as the HUD chip). Absent offline and for bots. */
  pingMs?: number;
}

export interface ScoreboardTeamPanel {
  team: 'blue' | 'red';
  points: number;      // flag captures = points
  killPoints: number;  // total team kills (secondary score)
  rows: ScoreboardRow[];
}

export interface ScoreboardData {
  teams: ScoreboardTeamPanel[];   // own team first
  leadingTeam: 'blue' | 'red' | null; // which side is on top
  topCapturerName: string | null;
}

// Game Constants

export type EquipmentType = 'rifle' | 'smg' | 'spade' | 'pickaxe';
type Team = 'red' | 'blue';
type GameMode = 'multiplayer' | 'singleplayer' | 'online' | 'beta' | 'dev';

export interface RadioMessage {
  id: string;
  sender: string;
  text: string;
  team: Team;
  time: number;
}

/** One enemy the HUD marks because a friendly spotting post can see them. */
export interface SpotMarker {
  id: string;
  team: Team;
  /** Screen position in percent of the viewport. */
  xPct: number;
  yPct: number;
  /** Ground distance from the player, in metres. */
  distance: number;
}

export interface GameState {
  hp: number;
  maxHp: number;
  equipment: EquipmentType;
  inventory: number;
  depositable: number;
  workshopStock: number;
  workshopCapacity: number;
  /** Blocks per second this workshop earns: the server's rate online, the
   *  compiled-in default offline. The HUD quotes it as blocks/minute. */
  workshopIncomePerSecond: number;
  /** Whole metres to the team workshop; null before the workshop state arrives. */
  workshopDistance: number | null;
  /** True inside the workshop's deposit reach (exact distance, not the display metres). */
  workshopNearby: boolean;
  /** Distance to this team's blueprint bench; null before the workshop state
   *  arrives or outside online play. */
  benchDistance: number | null;
  /** The bench panel is open. Opening it frees the cursor, so it is UI state
   *  owned by the game loop rather than by React. */
  benchOpen: boolean;
  /** Blueprints crafted into the bench slots, in slot order (5/6/7). */
  blueprints: BlueprintSlots;
  /** Every blueprint this team is holding in slots, by kind. They count toward
   *  the per-team limit with the placed builds, because each one will take a
   *  team slot when it is placed. */
  teamBlueprints: BlueprintCounts;
  /** What each slot builds, so the HUD can name an empty one. */
  blueprintCatalogue: EmplacementKind[];
  /** The bench menu overlay is up; the cursor is free and the game keys idle. */
  benchMenuOpen: boolean;
  /** The F1 help page is up; the match keeps running but the keys and the
   *  mouse belong to the page until it closes. */
  helpOpen: boolean;
  /** Beta development rules (`?mode=beta`): beta-only builds appear at the bench. */
  betaDev: boolean;
  /** Custom match settings, present only for a Custom (offline) match. */
  customSettings?: CustomMatchSettings | null;
  /** Live (non-wreck) builds this player's team holds, by kind. The bench
   *  disables a build the team is already at its limit for: stock spent on it
   *  could never be placed. */
  teamBuildCounts: Partial<Record<EmplacementKind, number>>;
  /** Latest craft answer from the server, shown inside the bench menu because
   *  the menu overlay covers the normal HUD message line. */
  benchFeedback: string;
  /** True while manning an emplacement; the HUD swaps to its gun hints. */
  manningEmplacement: boolean;
  /** Which gun is manned, for the HUD line. */
  manningKind: EmplacementKind | null;
  /** Rounds left in the manned nest, or null when not manning one. */
  manningAmmo: number | null;
  /** Aimed landing point of a manned mortar (the ring centre), or null. */
  manningAim: { x: number; z: number; range: number } | null;
  /** A mannable nest of your own team is within reach. */
  emplacementNearby: boolean;
  /** A supply crate of your own team is within use reach. */
  crateNearby: boolean;
  /** Blocks held by that crate, for the HUD prompt. */
  crateStock: number | null;
  /** What the dismantle key would tear down from here, or null. */
  dismantleTarget: 'build' | 'jeep' | null;
  /** 0..1 while a build is coming apart with X, null when the key is idle. */
  dismantleProgress: number | null;
  /** Human name of the build being dismantled, for the bar's caption. */
  dismantleLabel: string | null;
  /** Shell packs carried for the next cannon or mortar resupply. */
  shellPacks: number;
  /** A friendly cannon or mortar is in reach (or manned) for an R reload. */
  shellGunNearby: boolean;
  /** Frag grenades left this life; Dev Mode and online play, 0 elsewhere. */
  grenades: number;
  /** Seconds until G can throw another grenade; 0 when ready or not armed with frags. */
  grenadeCooldown: number;
  jeepNearby: boolean;
  jeepDriving: boolean;
  jeepRiding: boolean;
  jeepHp: number;
  jeepSpeed: number;
  /** Which vehicle kind the local player is in, and which seat. Null on foot. */
  vehicleKind: VehicleKind | null;
  vehicleRole: 'driver' | 'passenger' | null;
  /** Fixed tank loadout for the HUD; null in a jeep or on foot. */
  cannonRounds: number | null;
  mgRounds: number | null;
  mgClips: number | null;
  isDead: boolean;
  respawnTimer: number;
  hitMarker: boolean;
  /** The toast to show, '' when none is up. */
  message: string;
  buildMode: boolean;
  buildValid: boolean;
  blueKills: number;
  redKills: number;
  blueCaptures: number;
  redCaptures: number;
  isAiming: boolean;
  currentAmmo: number;
  magazineSize: number;
  /** Rounds in the pouch besides the magazine (online); mirrored from the
   *  server so the HUD counts down as reloads spend it. */
  ammoReserve: number;
  /** Blocks one magazine of the equipped gun costs at the bench, or null for
   *  a tool that cannot buy ammo. */
  ammoCost: number | null;
  isReloading: boolean;
  playerCarryingFlag: boolean;
  flagCarrierName: string;
  isSpectating: boolean;
  spectatorMode?: 'action' | 'free';
  spectatorTrackedName?: string;
  isOnline?: boolean;
  connectedPlayersCount?: number;
  isNetworkConnected?: boolean;
  transportName?: string;
  localPlayerId?: string | null;
  // Round HUD: online the server reports the clock, a local match runs it here.
  roundsEnabled: boolean;
  roundNumber: number;
  roundPhase: RoundPhase;
  roundTimeLeft: number;
  roundIntermission: number;
  roundDuration: number;
  roundWins: { red: number; blue: number };
  roundWinner: RoundWinner | null;
  /** Why the round was won, in the server's rung order: which tiebreak decided
   *  it. Null when the client cannot tell (a live round, or an online result
   *  whose deciding tally the server did not send). */
  roundWinnerNote: string | null;
  /** Round tiebreak tallies for the after-match report. */
  roundTouches: { red: number; blue: number };
  roundReturns: { red: number; blue: number };
  blueFlagStatus?: 'at_base' | 'carried' | 'dropped' | 'captured';
  redFlagStatus?: 'at_base' | 'carried' | 'dropped' | 'captured';
  blueFlagTimer?: number;
  redFlagTimer?: number;
  radioLog?: RadioMessage[];
  scoreboard?: ScoreboardData;
  showScoreboard?: boolean;
  // Feedback layer (Phase A): killfeed, damage direction, latency, spawn shield
  killfeed: KillfeedEntry[];
  /** Bearings of recent damage sources in degrees (0 = ahead, +90 = right). */
  damageIndicators: number[];
  /** Enemies currently inside a friendly spotting post's radius. */
  spotContacts: SpotMarker[];
  /** Range to each of those enemies, nearest first, for a crewed gun's HUD.
   *  `spotContacts` is culled to the view; a gunner aimed at the ground is
   *  not, so the metres come from this list instead of the markers. */
  spotRanges: Array<{ id: string; team: Team; distance: number }>;
  /** This team's live spotting post, or null when it has none. */
  spotPost: SpotPostCoverage | null;
  /** Round-trip latency in ms; 0 when offline or not measured yet. */
  pingMs: number;
  /** Spawn invulnerability is active right now. */
  spawnProtected: boolean;
  /** Master audio muted (M key or the HUD audio control). */
  audioMuted: boolean;
  /** Master audio volume, 0..1. */
  audioVolume: number;
}

interface LocalBotWork {
  kind: StructureKind;
  /** Cells left to place, in build order (base before the course above it). */
  build: WorkCell[];
  /** Cells left to dig out: the trench floor behind the parapet. */
  dig: WorkCell[];
  /** Seconds toward the next spade swing or placed block. */
  pace: number;
  /** Site centre behind the wall, used to hold the position afterwards. */
  center: { x: number; z: number };
  /** True for a home-line position (the post is the lane bay, not the site). */
  onLine: boolean;
  /** Consecutive refused placements, so one blocked cell cannot stall a plan. */
  failures: number;
}

interface Bot {
  mesh: THREE.Group;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  hp: number;
  maxHp: number;
  isDead: boolean;
  respawnTimer: number;
  targetPos: THREE.Vector3;
  moveTimer: number;
  shootTimer: number;
  burstRemaining: number;
  burstTimer: number;
  headY: number;
  grounded: boolean;
  /** Seconds until this offline bot's next footsteps. */
  footstepTimer: number;
  team: Team;
  name: string;
  /** Dev Mode's named guest (`seppo`): its tag wears gold instead of the team
   *  colour, so the one bot with a name of its own reads apart. */
  isDevGuest: boolean;
  role: 'attacker' | 'defender' | 'flanker' | 'support';
  laneOffset: number;
  /** Anchor the atlas draws this bot's label at. */
  nameTag: THREE.Object3D;
  isCrouching: boolean;
  crouchTimer: number;
  behaviorState: string;
  behaviorTimer: number;
  strafeDirection: number;
  stuckTimer: number;
  lastPos: THREE.Vector3;
  /** Distance covered over the current slow-progress sample, and its length.
   *  The per-frame `stuckTimer` only sees a dead stop, so a body sliding along
   *  rough ground at a crawl read as moving and never handed the frame to the
   *  heading planner or the spade. */
  progressMoved: number;
  progressSeconds: number;
  /** True while the last sample showed the body barely moving with somewhere
   *  to be: rough ground rather than a firefight from cover. */
  slowStuck: boolean;
  /** Where the body stood on the previous frame, for its measured ground speed. */
  trackX: number;
  trackZ: number;
  jumpCooldown: number;
  skill: number;
  aggression: number;
  lastDamageTime: number;
  /** Local time when this bot last moved, shot, or worked a plan. The idle
   *  watchdog gives a body that stays stale too long a walking errand. */
  lastUsefulAt: number;
  /** Wall-clock ms until which this fresh spawn cannot be hurt: the offline
   *  twin of the server's `spawnProtectedUntil` map. The body's own shot ends
   *  it early, so it can never be used as an attack shield. */
  spawnProtectedUntil: number;
  /** Local time (seconds) until which this carrier cannot be hurt after a
   *  pickup: the offline twin of the server's escape window. The window ends
   *  if the flag drops. */
  carrierEscapeUntil: number;
  /** Who last hurt this bot and when: a bot that is being shot at turns on the
   *  shooter instead of trading with whichever body happens to be nearest. */
  lastAttackerName: string | null;
  lastAttackedAt: number;
  dodgeTimer: number;
  coverTimer: number;
  weapon: 'rifle' | 'smg';
  weaponMesh: THREE.Group | null;
  ammo: number;
  maxAmmo: number;
  /** Frag grenades left this life (Dev Mode stack or server grenadeState). */
  grenades: number;
  /** Seconds before this bot will lob another one. */
  grenadeCooldown: number;
  isReloading: boolean;
  reloadTimer: number;
  aimPitch: number;
  bodyParts?: {
    head: THREE.Object3D;
    helmet: THREE.Object3D;
    leftArm: THREE.Object3D;
    rightArm: THREE.Object3D;
    leftLeg: THREE.Object3D;
    rightLeg: THREE.Object3D;
    weaponGroup: THREE.Group;
    spadeGroup: THREE.Group;
    blockGroup: THREE.Group;
  };
  isAiming: boolean;
  aimTransition: number;
  carryingFlag: boolean;
  flagMesh: THREE.Group | null;
  lookAroundTimer: number;
  lookAroundTarget: number;
  walkCycle: number;
  // Human-like behavior properties
  hasSpade: boolean;
  isDigging: boolean;
  digTimer: number;
  digTarget: { x: number; y: number; z: number } | null;
  trenchDepth: number;
  isInTrench: boolean;
  panicLevel: number;
  confidence: number;
  /** Seconds the aim stays spoiled after a near miss (an inbound round landed
   *  close enough to throw the body off). Shots are held while it runs. */
  suppressionTimer: number;
  /** Local clock until which an incoming blast has this body breaking sideways,
   *  and the unit heading it breaks along. */
  dodgeUntil: number;
  dodgeX: number;
  dodgeZ: number;
  /** Local clock until which this body breaks away from incoming small-arms
   *  fire, and the unit heading of that break. */
  fleeUntil: number;
  fleeX: number;
  fleeZ: number;
  lastSeenEnemy: THREE.Vector3 | null;
  memoryPosition: THREE.Vector3 | null;
  memoryTimer: number;
  flankRoute: Array<{ x: number; z: number }> | null;
  flankProgress: number;
  /** Which side of the stand this body runs its flank from: +1 or -1, or 0
   *  for a body that walks its lane straight in. */
  flankSide: number;
  /** The wing point of the current flank leg, and the run it was cut for. Held
   *  until the leg is reached: a wing solved from the live body every frame
   *  turns with the runner, so the approach orbits the stand instead of closing
   *  on it. */
  flankPoint: { x: number; z: number } | null;
  /** Seconds spent at the bottom of a hole, and the clock of its next spade
   *  swing or block on the way out. */
  pitTimer: number;
  /** The rim this escape committed to, as a unit direction, held across frames
   *  so the body cannot pace between two rims instead of cutting one. */
  escapeRim?: { x: number; z: number };
  escapeSwingAt: number;
  /** Local clock of the next ground probe for a hole, throttled. */
  pitProbeAt: number;
  squadId: number;
  isLeading: boolean;
  /** Squad role: scout pushes fast, flanker takes the wide route, assault runs straight at the stand. */
  squadRole: 'scout' | 'flanker' | 'assault';
  // Building behavior properties
  hasBlocks: boolean;
  inventoryBlocks: number;
  /** MG nest this bot is manning, or null. */
  nestId: string | null;
  /** Seconds seated without a target before it steps back out. */
  nestIdleTimer: number;
  /** Seconds before this bot looks for another MG post. */
  nestCooldown: number;
  isBuilding: boolean;
  buildTimer: number;
  buildTarget: { x: number; y: number; z: number } | null;
  // Dynamic tactical state & overhead badge system
  tacticalState: 'shooting' | 'building' | 'capturing' | 'returning' | 'digging' | 'defending' | 'flanking';
  tacticalStateTimer: number;
  buildCooldown: number;
  digCooldown: number;
  /** Seconds before this bot may run another shell pack out to a dry gun. */
  supplyCooldown: number;
  tacticalBlocksQueued: Array<{ x: number; y: number; z: number }>;
  /** Field-work job for this life: home-line builder, base engineer, line
   *  holder, forward-firebase builder, or none (rusher, flanker, gun crew,
   *  miner, tunnel digger). */
  job: 'none' | 'line' | 'base' | 'holder' | 'foxhole';
  /** Home-line lane centre (x) a defender works and holds from. */
  lineLane: number;
  /** Side of the stand a base engineer builds on: +1 right, -1 left. */
  jobSide: 1 | -1;
  /** Active field-work plan, or null. */
  work: LocalBotWork | null;
  /** Local clock before which no new work plan is searched for. */
  workSearchAt: number;
  /** Forward firebases started this life: one per life. */
  fortifyStage: number;
  /** Local clock until which a finished forward firebase is held, and the
   *  target it holds stays at (the site centre). */
  postHoldUntil: number;
  /** Building budget of this life: dug soil credits back up to it. */
  blockBudget: number;
  /** Base engineer's bunker site and plan, kept across respawns so a
   *  half-finished bunker is completed instead of doubled. */
  basePost: { x: number; z: number } | null;
  basePlan: WorkCell[] | null;
  /** Atlas cell the batch draws for this bot. */
  nameTagTag?: NameTagHandle;
  lastDrawnState?: string;
  /** The label the tag was last painted with, so a healing body can repaint its
   *  health bar without changing the callout. */
  lastTagAction?: string;
  lastTagColor?: string;
  // Bot archetype, voice radio & breaching capabilities
  archetype: 'assault' | 'marksman' | 'breacher' | 'engineer';
  /** Separate workshop-logistics assignment: the offline stand-in for the
   *  server's miners, so the shop has an income above the HQ trickle. */
  logistics: boolean;
  /** Dev Mode's digger: one bot a side mines its way along the straight line
   *  to the enemy flag instead of walking the squad's lanes. */
  tunnelRat: boolean;
  /** localTime of the next pickaxe swing on the tunnel face, so a hill is a
   *  few tool cooldowns of work rather than one frame of clearing. */
  tunnelNextSwingAt: number;
  speechText?: string;
  speechTimer: number;
  combatJumpCooldown: number;
  flinchTimer: number;
  isBreaching: boolean;
  breachTimer: number;
  breachTarget: { x: number; y: number; z: number } | null;
  lastRadioCallTime: number;
  // Human combat & aiming characteristics
  reactionDelay: number;
  currentTargetKey: string | null;
  consecutiveShots: number;
}

interface Flag {
  team: Team;
  basePos: { x: number; z: number };
  currentPos: THREE.Vector3;
  carrier: { isPlayer: boolean; bot?: Bot; name: string } | null;
  isDropped: boolean;
  dropTimer: number;
  isCaptured: boolean;
  capturedTimer: number;
  mesh: THREE.Group;
  clothMesh: THREE.Object3D;
  light: THREE.PointLight;
}

interface Weapon extends WeaponStats {
  lastFired: number;
  currentAmmo: number;
  isReloading: boolean;
  reloadStartTime: number;
}

/** Per-instance runtime state around the shared authoritative stats. */
function makeWeapon(stats: WeaponStats): Weapon {
  return {
    ...stats,
    damage: { ...stats.damage },
    currentAmmo: stats.magazineSize,
    lastFired: 0,
    isReloading: false,
    reloadStartTime: 0,
  };
}

/** How a moving body travels relative to where it faces. A carrier keeps its
 *  chest on the chaser while its feet run the escape lane, so its legs must not
 *  swing as if it were sprinting forwards or it reads as running backwards. */
type Gait = 'forward' | 'strafe' | 'backpedal';

function gaitFor(travelX: number, travelZ: number, yaw: number): Gait {
  const len = Math.hypot(travelX, travelZ);
  if (len < 1e-4) return 'forward';
  // The model's front is -Z, so its forward vector is (-sin yaw, -cos yaw).
  const forwardness = (travelX * -Math.sin(yaw) + travelZ * -Math.cos(yaw)) / len;
  if (forwardness < -0.35) return 'backpedal';
  if (forwardness < 0.35) return 'strafe';
  return 'forward';
}

/** One offline bot's vehicle errand: walk to the workshop, build or collect a
 *  jeep, drive it at the enemy base, then hand the field back to the AI. */
interface BotJeepMission {
  /** A jeep errand in every mode; the tank detail is one per side. */
  kind: VehicleKind;
  phase: 'workshop' | 'board' | 'drive';
  jeepId: string | null;
  /** When the tank reached the pad: it holds there briefly for its gunner. */
  boardWaitAt: number;
  startedAt: number;
  lastProgressAt: number;
  lastPos: { x: number; z: number };
  recoveries: number;
  reverseUntil: number;
  /** Route waypoints still to drive, next first; empty asks for a fresh plan. */
  route: { x: number; z: number }[];
  nextRouteAt: number;
  /** Cells a stall proved impassable, keyed like a grid cell (jeepRouteKey). */
  walls: Set<string>;
  /** Look-ahead drive plan, refreshed a few times a second. */
  plannedSteering: number;
  plannedThrottle: number;
  nextPlanAt: number;
}

/** MSAA 4x is cheap on a discrete GPU and expensive on an integrated or
 *  software adapter: on this project's Intel test adapter turning it off cut
 *  the 3D frame from ~35 ms to ~18 ms at the low-quality render scale. Probe
 *  the adapter once; keep antialiasing everywhere else. */
function gpuWantsAntialias(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') ?? probe.getContext('webgl');
    if (!gl) return false;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return !/intel|llvmpipe|swiftshader|software|basic render|microsoft basic|mesa|adreno|mali|powervr|videocore/i.test(name);
  } catch {
    return false;
  }
}

/** A cached decision for one original part kind: either the shared merged
 *  box batch (unit box scaled per placeholder) or its own per-kind batch. */
interface PartKindCache {
  key: string;
  batch: PartBatch;
  merged: boolean;
  sx: number;
  sy: number;
  sz: number;
  /** Material colour for merged body parts (props pass their own tint). */
  color: number;
}

/** Shared opaque box batch key + material factory, or null when the part must
 *  keep its own batch (non-box geometry, transparent/textured/unusual finish).
 *  White material + per-instance colour lets every finish share one draw. */
function mergedBoxBucket(geometry: THREE.BufferGeometry, material: THREE.Material, requireWhite: boolean): { key: string; make: () => THREE.Material } | null {
  if (!(geometry instanceof THREE.BoxGeometry)) return null;
  const p = geometry.parameters;
  if (!(p.width > 0 && p.height > 0 && p.depth > 0)) return null;
  const m = material as THREE.MeshLambertMaterial & { map?: unknown; alphaMap?: unknown };
  if (m.transparent || m.opacity < 1 || m.map || m.alphaMap || m.side !== THREE.FrontSide) return null;
  if (m.depthWrite === false || m.toneMapped === false) return null;
  if (requireWhite && m.color && m.color.getHex() !== 0xffffff) return null;
  if (material instanceof THREE.MeshLambertMaterial) {
    return { key: '__box:lambert', make: () => new THREE.MeshLambertMaterial({ color: 0xffffff }) };
  }
  if (material instanceof THREE.MeshStandardMaterial) {
    const roughness = material.roughness;
    const metalness = material.metalness;
    const flat = material.flatShading === true;
    return {
      key: `__box:std:${roughness.toFixed(2)}:${metalness.toFixed(2)}:${flat ? 1 : 0}`,
      make: () => new THREE.MeshStandardMaterial({ color: 0xffffff, roughness, metalness, flatShading: flat }),
    };
  }
  if (material instanceof THREE.MeshBasicMaterial) {
    const toneMapped = material.toneMapped !== false;
    return { key: `__box:basic:${toneMapped ? 1 : 0}`, make: () => new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped }) };
  }
  return null;
}

export class Game {
  scene: THREE.Scene;
  renderer: THREE.WebGLRenderer;
  world: VoxelWorld;
  player: Player;
  bots: Bot[] = [];
  /** The render loop, stoppable on destroy so a retry cannot leave the old
   *  match running behind the new one. */
  private running = false;
  private animationFrame: number | null = null;
  equipment: EquipmentType = 'rifle';
  inventory: number = 0;
  depositable: number = 0;
  workshops: Workshops | null = null;
  /** Offline fraction of the HQ trickle, per team (the server owns it online). */
  private localTrickle = { red: 0, blue: 0 };
  private workshopMeshes: THREE.Group[] = [];
  private jeeps = new Map<string, {
    state: JeepSnapshot; mesh: THREE.Group;
    seats: { driver: THREE.Object3D; passenger: THREE.Object3D };
    /** The four wheel pivots, spun from the jeep's speed each frame. */
    wheels: THREE.Object3D[];
    /** Tank-only pivots: cannon turret and cupola MG, aimed from snapshots. */
    turret?: THREE.Object3D;
    gun?: THREE.Object3D;
    mgMount?: THREE.Object3D;
    charred: boolean;
  }>();
  private drivingJeepId: string | null = null;
  /** The jeep whose second seat this player is riding in, online or offline. */
  private ridingJeepId: string | null = null;
  /** Client-owned vehicles for a local match. A connected server owns jeeps
   *  instead; offline Beta keeps the vehicle roadmap playable on the client with
   *  the same build/board/drive rules the server applies. */
  private localJeeps: JeepSnapshot[] = [];
  /** Local clock when each offline wreck should vanish, keyed `jeep:<id>` or
   *  `build:<id>`. Online wrecks are removed by the server. */
  private localWreckExpiry = new Map<string, number>();
  /** Local clock when each offline jeep last had nobody aboard, for the same
   *  five-minute idle removal the server applies. */
  private localJeepIdleAt = new Map<string, number>();
  /** Rising smoke over every wreck currently on the map, one batched mesh. */
  private wreckSmoke!: WreckSmokeSystem;
  /** Next beat of each abandoned jeep's pre-scuttle hiss, on the browser clock.
   *  Keyed by jeep id, so a rescue or a wreck stops the fuse sound at once. */
  private scuttleHissDue = new Map<string, number>();
  private localJeepSeq = 0;
  private localJeepSync = 0;
  /** Browser ms when this client's own shot already threw a vehicle's hit
   *  voxels at the exact impact point, keyed by vehicle id. The server's
   *  jeepDamaged event then skips its centre-of-hull burst for that hit. */
  private localVehicleHitFxAt = new Map<string, number>();
  /** Offline Beta builds and their shells, owned by the client like the jeeps. */
  private localEmplacements: EmplacementSnapshot[] = [];
  private localEmplacementSeq = 0;
  /** Each team's turn in the offline shop's spend rotation (localSpendTurnIs). */
  private localSpendTurn: Record<Team, LocalPurchase> = { red: 'jeep', blue: 'jeep' };
  /** Local clock when the current turn was handed out, so one stuck kind (a
   *  dead engineer, a crowded crate spot) cannot freeze the shop. */
  private localSpendTurnAt: Record<Team, number> = { red: 0, blue: 0 };
  private localEmplacementFireAt = new Map<string, number>();
  private localShells: Array<{
    id: string; kind: 'cannon' | 'mortar'; team: Team; owner: string; mesh: THREE.Mesh;
    position: THREE.Vector3; velocity: THREE.Vector3; firedAt: number;
  }> = [];
  /** Local tank weapon cooldowns, keyed by vehicle id, so a held trigger obeys
   *  the same intervals the server enforces. */
  private localTankCannonAt = new Map<string, number>();
  private localTankMgAt = new Map<string, number>();
  private localShellSeq = 0;
  /** Blast rings in the air this frame (shells and frags), one prediction for
   *  the whole squad: each bot then only has to test its own distance. */
  private incomingThreats: IncomingThreatSource[] = [];
  /** Dev Mode's frag grenades: the player's remaining stack, the cooldown, and
   *  every live round. Bot Match/Online never populate any of it. */
  private playerGrenades = 0;
  private grenadeCooldown = 0;
  private localGrenades: Array<OfflineGrenade & { mesh: THREE.Mesh }> = [];
  private localGrenadeSeq = 0;
  /** Server-owned frags drawn locally in online play; the server owns the blast. */
  private onlineGrenades: Array<OfflineGrenade & { mesh: THREE.Mesh }> = [];
  /** One shared sphere for every thrown grenade; meshes are removed on burst. */
  private grenadeGeometry: THREE.BoxGeometry | null = null;
  /** Cannon and mortar rounds share one box and material each instead of
   *  allocating and disposing them on every shot. */
  private shellGeometry: { cannon: THREE.BoxGeometry; mortar: THREE.BoxGeometry } | null = null;
  private shellMaterial: { cannon: THREE.MeshBasicMaterial; mortar: THREE.MeshBasicMaterial } | null = null;
  private grenadeMaterial: THREE.MeshLambertMaterial | null = null;
  /** Bot vehicle errands, keyed by bot name, plus a per-team cooldown between them. */
  private botJeepMissions = new Map<string, BotJeepMission>();
  /** Dev Mode's second tank crewman: the bot assigned to the cupola MG. */
  private botTankGunners = new Map<string, { tankId: string; startedAt: number }>();
  private botJeepTeamReadyAt = new Map<Team, number>();
  /** Offline mining trips, keyed by bot name. */
  private botLogistics = new Map<string, BotLogisticsTask>();
  /** Bots walking a shell pack out to a dry friendly cannon or mortar. */
  private botGunSupply = new Map<string, { gunId: string; startedAt: number }>();
  /** Columns a miner has already skimmed this match. Re-mining one digs a
   *  shaft one block at a time, and a shaft is where a body falls in and stays,
   *  so only the top layer of each column is ever taken. */
  private botSkimmedColumns = new Set<string>();
  /** Seconds of local match time; the only clock the offline errands need. */
  private localTime = 0;
  /** Escape diagnostics: `?pitlog=1` prints why a trapped body is not out yet.
   *  A rare long episode is otherwise invisible — the 322 s one could only be
   *  pinned down by instrumenting a live match by hand. Off by default. */
  private readonly pitLogging = typeof window !== 'undefined'
    && new URLSearchParams(window.location.search).has('pitlog');
  private readonly pitLogAt = new Map<string, number>();

  // ---- Blueprint placement (Phase 4 prototype) ----
  /** What the bench can build into each slot (slot 1..3 = index 0..2). */
  private readonly benchKinds: EmplacementKind[] = ['mgNest', 'supplyCrate', 'spottingPost'];

  /** The bench offers the beta-only ammo cache on top of the standard builds. */
  private get blueprintCatalogue(): EmplacementKind[] {
    return this.betaRules ? [...this.benchKinds, 'ammoCache'] : this.benchKinds;
  }
  /** Server-owned crafted blueprints. A slot must be filled at the bench before
   *  its ghost can go green; placing consumes it. */
  private craftedSlots: BlueprintSlots = [null, null, null];
  /** The team's blueprints by kind, online from the server. Offline this is
   *  computed from `craftedSlots`, which are the only slots in the match. */
  private teamBlueprints: BlueprintCounts = {};
  /** Income rate the server reported at join; null offline or before init. */
  private serverWorkshopIncome: number | null = null;
  private benchOpen = false;
  private benchMenuOpen = false;
  /** F1's field manual: drawn by the HUD, and the only key owner while it is up. */
  private helpOpen = false;
  /** Last craft success/refusal, mirrored into the menu overlay. */
  private benchFeedback = '';
  /** Online pouch rounds, mirrored from the server's own PlayerState. */
  private ammoReserve = 0;
  /** Dev Mode's pouch per gun, the local twin of serverPlayer's `carriedAmmo`:
   *  magazines bought for the SMG cannot top up a rifle. Online takes its pouch
   *  from the server, and a Bot Match has no pouch at all. */
  private localPouches: Record<'rifle' | 'smg', number> = { rifle: 0, smg: 0 };
  /** Shell packs carried, mirrored from the server's PlayerState. */
  private shellPacks = 0;
  /** Emplacements the server has broadcast, and the meshes drawn for them. */
  private emplacedSnapshots = new Map<string, EmplacementSnapshot>();
  /** Structures indexed by map cell for the per-frame nearby reach checks. */
  private readonly emplacementGrid = new SpatialGrid<string, EmplacementSnapshot>(16);
  private emplacementMeshes = new Map<string, THREE.Group>();
  /** World-space health-bar bar+background for each emplacement, hidden when full. */
  private emplacementHealthBars = new Map<string, {
    bar: THREE.Mesh;
    bg: THREE.Mesh;
    material: THREE.MeshBasicMaterial;
    bgMaterial: THREE.MeshBasicMaterial;
  }>();
  /** Brief white flash applied to a build right after it takes a hit. */
  private emplacementFlashes = new Map<string, { until: number; color: THREE.Color }>();
  private mountedEmplacementId: string | null = null;
  /** Gunner zoom while manning a cannon/mortar (right-click). */
  private manningZoom = false;
  /** Optional zoom from a tank seat; LMB stays the mounted weapon. */
  private tankZoom = false;
  private lastEmplacementFire = 0;
  /** Predicted shell path and landing ring for the manned cannon/mortar. */
  private shellPreviewLine: THREE.Line | null = null;
  private shellPreviewMarker: THREE.Mesh | null = null;
  private shellPreviewRadius = 0;
  /** Shells in flight, drawn from the same spawn/velocity/gravity the server
   *  uses so the round you see is the round that lands. */
  private shells = new Map<string, { mesh: THREE.Mesh; spawn: THREE.Vector3; velocity: THREE.Vector3; spawnedAt: number }>();
  private shellBlasts: Array<{ mesh: THREE.Mesh; material: THREE.MeshBasicMaterial; until: number }> = [];
  /** The slot whose crafted blueprint is being placed (5/6/7). */
  private blueprintIndex: number | null = null;
  private ghost: THREE.Group | null = null;
  private ghostMaterial: THREE.MeshStandardMaterial | null = null;
  private ghostPosition: { x: number; y: number; z: number } | null = null;
  private ghostYaw = 0;
  private ghostValid = false;
  /** Why the server refused the last ghost check, in its own words. Kept so a
   *  click on a red ghost can say the reason instead of doing nothing. */
  private ghostReason: string | null = null;
  /** The reason already announced while aiming, so sweeping the ground does not
   *  repeat the same line every preview tick. */
  private ghostHintReason: string | null = null;
  private ghostRequestedAt = 0;
  /** Last time a refused block placement was explained, in ms of performance.now. */
  private buildHintAt = 0;
  private lastDriveInput = 0;
  private jeepBrake = false;
  lastActionTime: number = 0;
  isMouseDown: boolean = false;
  // Separate per-button state so right-click (build/aim) never triggers the
  // left-click auto-fire loop, and vice versa.
  isLeftDown: boolean = false;
  isRightDown: boolean = false;
  highlightMesh: THREE.Mesh;
  buildPreviewMesh: THREE.Mesh;
  /** Gradient sky dome that follows the camera (one draw call, no depth). */
  private skyDome!: THREE.Mesh;
  /** Merged cloud mesh; hidden by adaptive quality at short view distances. */
  private clouds!: THREE.Mesh;
  /** Seconds of wind for the clouds and their shadows. */
  private cloudClock: number = 0;
  /** Highest pixel ratio this display allows (capped at 2). */
  private maxPixelRatio: number = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
  /** Pixel ratio in use; adaptive quality lowers it on slow frames on any
   *  display, down to MIN_ADAPTIVE_SCALE of maxPixelRatio. */
  private renderPixelRatio: number = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
  private adaptFrameSum: number = 0;
  private adaptFrameCount: number = 0;
  private adaptGoodWindows: number = 0;
  /** Seconds left before the scale may rise again. */
  private adaptRaiseCooldown: number = 0;
  /** Current wait after a drop; doubles when a raise fails. */
  private adaptBackoff: number = ADAPTIVE_RAISE_COOLDOWN;
  /** True after a raise, until it holds for ADAPTIVE_PROBATION seconds. */
  private adaptRaised: boolean = false;
  private adaptSinceRaise: number = 0;
  /** Index into WORLD_DISTANCES; 0 is full view, higher is shorter. */
  private worldDetailIndex: number = 0;
  /** Settings toggle: distance haze on (default). Off keeps the full view. */
  private fogOfWar: boolean = true;
  /** Settings toggle: native pixel ratio and full view, adaptive quality off. */
  private sharpGraphics: boolean = false;
  /** Startup seconds adaptive quality ignores (ADAPTIVE_START_GRACE). */
  private adaptGrace: number = ADAPTIVE_START_GRACE;
  /** One instanced draw per body-part kind: 24 online players, 30 dev bots (DEV_MODE_BOT_BLOCKS=100), a
   *  corpse or two, plus the local body and a reconnect in flight. */
  private botPartBatches = new Map<string, PartBatch>();
  /** Every overhead label in the match, drawn from one atlas in one call. */
  private nameTags!: NameTagBatch;
  /** Soft contact blobs under bodies, vehicles and crates: one instanced call. */
  private contactShadows!: ContactShadowBatch;
  /** Frame counter for throttling expensive per-frame work. */
  private perfFrame: number = 0;
  /** Every part object of every body mesh (living or corpse), baked into those
   *  batches by `bakePartSources`. */
  private botPartSources: PartSource[] = [];
  /** Camera volume for the bake's whole-body cull, rebuilt every frame so it
   *  matches what this frame renders. */
  private bakeFrustum = new THREE.Frustum();
  private bakeFrustumMatrix = new THREE.Matrix4();
  /** First-seen decision per original part kind (shared box batch or own). */
  private partKindCache = new Map<string, PartKindCache>();
  /** Flag pedestals and base rings: hidden past the current view distance. */
  private flagDecor: Array<{ object: THREE.Object3D; x: number; z: number }> = [];
  muzzleTimer: number = 0;
  hitMarkerTimer: number = 0;
  // Feedback layer
  killfeed: KillfeedEntry[] = [];
  private killfeedSeq: number = 0;
  /** Recent damage sources, kept in world space so the HUD arc tracks as you turn. */
  private damageSources: Array<{ x: number; z: number; until: number }> = [];
  /** Latest server spot report (online play) and when it arrived. */
  private spottedContacts: SpotContact[] = [];
  private spotReportAt = 0;
  /** Round-trip readout: samples come from the pongs the wall-clock probe asks for. */
  private latency = new LatencyTracker();
  private latencyProbe: ReturnType<typeof setInterval> | null = null;
  /** Host-measured round trip per online player id, for the Tab scoreboard. */
  private playerPings = new Map<string, number>();
  private spawnProtected: boolean = false;
  message: string = '';
  messageTimer: number = 0;
  blueKills: number = 0;
  redKills: number = 0;
  blueCaptures: number = 0;
  redCaptures: number = 0;
  isSpectating: boolean = false;
  /** The spectator camera is available on every server. Kept true even when an
   *  old server sends `canSpectate: false`, so no deployment can lock it out. */
  canSpectate: boolean = true;
  spectatorPos: THREE.Vector3 = new THREE.Vector3(0, 22, -40);
  spectatorTarget: THREE.Vector3 = new THREE.Vector3(0, 5, 0);
  spectatorMode: 'action' | 'free' = 'action';
  spectatorTrackedName: string = 'Midfield Cam';
  spectatorAngle: number = 0;
  spectatorPitch: number = -0.3;
  spectatorSpeed: number = 28;
  spectatorFlyUp: boolean = false;
  spectatorFlyDown: boolean = false;
  spectatorMoveForward: boolean = false;
  spectatorMoveBackward: boolean = false;
  spectatorMoveLeft: boolean = false;
  spectatorMoveRight: boolean = false;
  spectatorTurnLeft: boolean = false;
  spectatorTurnRight: boolean = false;
  spectatorPitchUp: boolean = false;
  spectatorPitchDown: boolean = false;
  spectatorSprint: boolean = false;
  lastManualControlTime: number = 0;
  buildMode: boolean = false;
  clock: THREE.Clock;
  onStateChange: ((state: GameState) => void) | null = null;
  /** The server refused this client (wrong password, ban). The lobby owns the
   *  retry, so it gets the reason and puts the player back in front of it. */
  onKicked: ((reason: string) => void) | null = null;
  canvas: HTMLCanvasElement;
  playerTeam: Team = 'blue';
  sounds: SoundManager;

  weaponModels: Map<EquipmentType, THREE.Group> = new Map();
  currentWeaponModel: THREE.Group | null = null;
  weaponContainer: THREE.Group;
  /** The first-person view model is drawn in its own scene after the world,
   *  with the depth buffer cleared, so a wall the camera touches can never
   *  clip through the gun. Its camera copies the player camera's pose. */
  private weaponScene!: THREE.Scene;
  private weaponCamera!: THREE.PerspectiveCamera;
  localPlayerMesh: THREE.Group | null = null;
  isAiming: boolean = false;
  aimTransition: number = 0;

  hipPosition: THREE.Vector3 = new THREE.Vector3(0.28, -0.28, -0.55);
  /** Per-gun ADS pose, precomputed once: the iron-sight line sits on the aim ray. */
  readonly adsPositions: Record<'rifle' | 'smg', THREE.Vector3> = {
    rifle: ironSightAdsPosition('rifle'),
    smg: ironSightAdsPosition('smg'),
  };

  pickaxeAnimationTime: number = 0;
  isPickaxeAnimating: boolean = false;
  pickaxeAnimationDuration: number = 0.3;

  deathAnimations: Map<string, { mesh: THREE.Group; timer: number; startPos: THREE.Vector3 }> = new Map();

  bulletTracers: Array<{
    position: THREE.Vector3;
    /** Aimed down the shot, the same orientation `lookAt` gave its old mesh. */
    quaternion: THREE.Quaternion;
    velocity: THREE.Vector3;
    life: number;
    maxLife: number;
    hasWhizzed: boolean;
    hasImpacted: boolean;
    /** False for a round that vanished in the air: no burst at its endpoint. */
    sparkAtEnd?: boolean;
    targetDistance?: number;
    startPos?: THREE.Vector3;
  }> = [];

  /** Landing bursts, stepped in one pass so a spraying nest cannot spawn a
   *  requestAnimationFrame loop per round. */
  private impactBursts: ImpactBurst[] = [];
  /** Last hull burst per vehicle, so a hit that arrives both as an attributed
   *  `jeepDamaged` and as an HP drop in the next snapshot bursts once. */
  private hullBurstGuards = new Map<string, number>();
  /** Visual-only debris chips thrown by a blast: see voxelDebris.ts. */
  private readonly voxelDebris: VoxelDebrisSystem;
  /** Visual-only whole blocks that lost their support: see fallingBlocks.ts. */
  private readonly fallingBlocks: FallingBlocks;
  /** Visual-only death bodies: see ragdoll.ts. A dying body is cloned, thrown,
   *  tipped over and left lying for a few seconds. */
  private readonly ragdolls: RagdollSystem;
  /** Ground height under a point, shared by the cosmetic systems (debris that
   *  is thrown sideways, ragdolls that land where they fell). */
  private readonly groundAt: (x: number, z: number) => number;
  /** Per-frame memo for contact-shadow ground probes (cleared each frame). */
  private readonly shadowGroundCache = new Map<number, number>();
  /** How removals being applied right now are drawn: combat damage and blasts
   *  fall, tools draw nothing at all. Set around the removal and put back to
   *  'fall' immediately after. */
  private debrisMode: 'fall' | 'none' = 'fall';
  /** The HUD is a React tree; rebuilding and reconciling it every frame cost
   *  more than the render did. Twenty updates a second keeps hit markers and
   *  the weapon readout snappy without re-rendering every frame. */
  private stateEmitTimer = 0;
  /** Seconds until the local player's next footstep sound. */
  private localFootstepTimer = 0;
  /** The last state handed to React, serialised. A tick that produces the same
   *  numbers is not sent again: a new object re-renders the whole HUD tree. */
  private lastEmittedStateJson = '';
  /** Where the shell being applied landed: a blast throws its chunks out from
   *  the crater, not from the shooter's camera. Null when nothing exploded. */
  private debrisOrigin: THREE.Vector3 | null = null;
  /** One instanced draw per effect family: tracers, flash parts, sparks,
   *  impacts, shells and fireworks. Created on the first effect of the family so
   *  an idle scene carries none of them. */
  private effectWriters = new Map<EffectFamily, EffectWriter>();

  collapseAnimations: Array<{
    mesh: THREE.Mesh;
    velocity: THREE.Vector3;
    angularVelocity: THREE.Vector3;
    life: number;
    maxLife: number;
  }> = [];

  reloadAnimationTime: number = 0;
  isReloadAnimating: boolean = false;
  reloadAnimationDuration: number = 1.5;
  /** Viewmodel recoil kick, 0..1: rises on every shot and eases back to rest. */
  private weaponKick: number = 0;

  bulletShells: Array<{
    position: THREE.Vector3;
    quaternion: THREE.Quaternion;
    velocity: THREE.Vector3;
    rotationSpeed: THREE.Vector3;
    life: number;
    maxLife: number;
    groundBounces?: number;
  }> = [];

  /** Pooled parts and sparks: a sustained firefight reuses these objects. */
  muzzleFlashes: MuzzleFlash[] = [];
  private readonly muzzleFlashPool = new MuzzleFlashPool(MAX_MUZZLE_FLASHES);

  captureFireworks: Array<{
    position: THREE.Vector3;
    quaternion: THREE.Quaternion;
    velocity: THREE.Vector3;
    life: number;
    maxLife: number;
    color: number;
  }> = [];

  radioLog: RadioMessage[] = [];

  blueFlag!: Flag;
  redFlag!: Flag;
  // Server-authoritative flag status (online mode) for rendering sync
  serverBlueFlagAtBase: boolean = true;
  serverRedFlagAtBase: boolean = true;
  serverBlueFlagCarrierId: string | null = null;
  serverRedFlagCarrierId: string | null = null;
  // Which flag team the LOCAL player is currently carrying (online mode).
  // Needed to clear the correct carrier id when we die or score a capture —
  // without it, the stale carrier id keeps the flag "hidden at post" while the
  // server simultaneously marks it dropped/at-base, producing ghost duplicates.
  serverCarriedFlagTeam: 'blue' | 'red' | null = null;
  // True while the LOCAL player carries the enemy flag (online mode). The
  // server does not echo a flagPickedUp event back to the picker, so we set
  // this optimistically on pickup and clear it on capture/death. It is purely
  // for HUD display — all scoring logic stays server-authoritative.
  serverCarryingEnemyFlag: boolean = false;
  captureZoneSize: number = 4;

  gameMode: GameMode = 'multiplayer';
  /** Dev Mode: the offline 15v15 bot match that mirrors the dev server. It runs
   *  local bots like `multiplayer` but keeps its own mode so the roster size
   *  and the HUD badge stay distinguishable. */
  private devMode = false;
  private customSettings: CustomMatchSettings | null = null;
  /** Workshops, blueprints, emplacements, jeeps and shells are the standard
   *  game: every mode except Free Sandbox runs them, online or offline, so this
   *  follows the mode instead of any beta-only flag. */
  get fieldSystems(): boolean {
    return this.gameMode !== 'singleplayer';
  }

  networkClient: NetworkClient | null = null;
  private onlineJoinConfirmed = false;
  serverUrl?: string;
  playerName?: string;
  /** Timestamp (ms) of the last client-initiated respawn request — used by the
   *  online safety net so a dropped/raced playerRespawned event can never leave
   *  the player permanently stuck dead at spawn. */
  private lastRespawnRequestTime = 0;
  /** Set after the first spawn request of a death, so the rest back off to 6s. */
  private respawnRequested = false;
  /** Seconds the server waits before respawning a dead player, from its `init`
   *  frame (RESPAWN_SECONDS). Offline play keeps the shared 4 s default. */
  private respawnSeconds = DEFAULT_RESPAWN_SECONDS;
  /** Wall-clock time of the last hit the local player took, for the healing
   *  delay. Bots keep the same stamp in `lastDamageTime`. */
  private playerLastHitAt = -Infinity;
  /** Wall-clock ms until which the local player's fresh spawn is shielded:
   *  the offline twin of the server's spawn-shield map. The shared rule gives
   *  `SPAWN_PROTECTION_SECONDS`, and the player's own shot gives it up. */
  private localSpawnShieldUntil = 0;
  remotePlayers: Map<string, {
    mesh: THREE.Group; /** The body's atlas label; its cell is released when the body is deleted. */
    nameTag: NameTagHandle; state: PlayerState; targetPosition: THREE.Vector3; targetRotation: THREE.Euler;
    lastShootingTime: number; flagMesh?: THREE.Group; damageFlashTimer: number;
    /** Viewer distance when it last streamed; null until it joins the stream.
     *  An old server's cull check reads this. */
    lastViewerDistance: number | null;
    /** Out of the interest radius: the body is out of the scene, but the entry
     *  and its last state stay so a per-frame visibility pass cannot draw a
     *  frozen ghost. Only a fresh stream (a full state) clears it. */
    hiddenByInterest: boolean;
    /** This death already threw its corpse. The server's dead `playerUpdated`
     *  can arrive before `playerDied`, so `state.isDead` cannot be the guard. */
    corpseSpawned: boolean;
    /** Recent position samples for interpolation (render a little behind). */
    snapshots: Array<{ t: number; x: number; y: number; z: number; yaw: number }>;
  }> = new Map();
  /** Every body in the server's match, by id, whether or not interest streaming
   *  currently draws it. The Tab scoreboard and the "Live" count read this:
   *  a body outside the interest radius is off screen, not out of the match. */
  private onlineRoster = new Map<string, { name: string; team: 'blue' | 'red'; isBot: boolean }>();
  /** Whether this server culls with `playerHidden` (new) or `playerLeft` (old).
   *  An old server's one message has to be read for both a cull and a leave. */
  private serverHidesWithPlayerHidden = false;

  // ---- Tab-held scoreboard state ----
  /** Authoritative (online) or locally tallied (singleplayer) K/D/captures. */
  statsById: Map<string, PlayerStats> = new Map();
  tabHeld = false;
  private lastScoreboardJson = '';
  private cachedScoreboard: ScoreboardData | undefined = undefined;
  /** Last frame's death flag, so an offline death is tallied exactly once. */
  private playerWasDead = false;
  private boundBlur: () => void;
  private boundContextMenu: (e: Event) => void;
  localPlayerId: string | null = null;
  /** The seat id local play uses before (or without) a server assignment. */
  private get localPlayerKey(): string {
    return this.localPlayerId ?? 'local-player';
  }
  lastInputSendTime: number = 0;
  inputSendRate: number = 50;

  // ---- Round state (online the server owns this clock; local matches run it here) ----
  /** Set once a server reports rounds, and by a local match that runs its own
   *  clock, so the HUD shows rounds wherever they are actually happening. */
  roundsEnabled: boolean = false;
  roundNumber: number = 1;
  roundPhase: RoundPhase = 'live';
  roundTimeLeft: number = DEFAULT_ROUND_MINUTES * 60;
  roundIntermission: number = 0;
  roundDuration: number = DEFAULT_ROUND_MINUTES * 60;
  roundWins: { red: number; blue: number } = { red: 0, blue: 0 };
  /** Dev Mode's round-clock multiplier: 1 normally, 60 with the fast clock on.
   *  Only the live round is scaled; the intermission keeps real time. */
  devClockSpeed: number = 1;
  roundWinner: RoundWinner | null = null;
  roundWinnerNote: string | null = null;
  roundTouches: { red: number; blue: number } = { red: 0, blue: 0 };
  roundReturns: { red: number; blue: number } = { red: 0, blue: 0 };
  /** Per-round scoring tallies for the winner chain, mirroring the server's
   *  `captures`/`flagTouches`/`flagReturns`/`roundKills`, which all start over
   *  every round. The team kill totals are not in here: like the server's
   *  `scores`, they run for the session. */
  private localFlagTouches: { red: number; blue: number } = { red: 0, blue: 0 };
  private localFlagReturns: { red: number; blue: number } = { red: 0, blue: 0 };
  private roundKillBase: { red: number; blue: number } = { red: 0, blue: 0 };

  private boundResize: () => void;
  private boundMouseDown: (e: MouseEvent) => void;
  private boundMouseUp: (e: MouseEvent) => void;
  private boundWheel: (e: WheelEvent) => void;
  private boundKeyDown: (e: KeyboardEvent) => void;
  private boundKeyUp: (e: KeyboardEvent) => void;
  private boundMouseMove: (e: MouseEvent) => void;

  weapons: Record<string, Weapon> = {
    // Gun stats come from the shared table (single source of truth with the
    // server); only the mutable per-instance state is added here.
    rifle: makeWeapon(WEAPONS.rifle),
    smg: makeWeapon(WEAPONS.smg),
    // Tools are not fireable weapons (voxel damage comes from TOOLS); these
    // entries exist only for the ammo/reload UI, so the range fields are
    // neutral.
    spade: {
      fireRate: 0.5, lastFired: 0, damage: { head: 40, body: 25 }, spread: 0, aimedSpread: 0,
      name: 'Spade', magazineSize: 0, currentAmmo: 0, reloadTime: 0,
      ammoCost: 0, reserveMagazines: 0,
      fullRange: 0, falloffRange: 0, minMultiplier: 1,
      isReloading: false, reloadStartTime: 0
    },
    pickaxe: {
      fireRate: 0.5, lastFired: 0, damage: { head: 40, body: 25 }, spread: 0, aimedSpread: 0,
      name: 'Pickaxe', magazineSize: 0, currentAmmo: 0, reloadTime: 0,
      ammoCost: 0, reserveMagazines: 0,
      fullRange: 0, falloffRange: 0, minMultiplier: 1,
      isReloading: false, reloadStartTime: 0
    },
  };

  /** Password for a private server; empty for an open one. */
  private serverPassword = '';

  /** True when the page started in `?mode=beta`. `gameMode` folds Beta into the
   *  online/multiplayer paths, so an unreleased behaviour needs this flag. */
  private readonly betaDev: boolean;
  /** The server's ruleset, from `init`: a host started with beta rules gives the
   *  ammo cache and the four-per-team caps to every client, whatever mode the
   *  page opened in. Without this a standard-mode client hid builds the server
   *  would happily accept. */
  private serverBetaRules = false;

  /** Beta rules for this match: the page asked for Beta, or the server runs
   *  them. Every UI limit reads this so client and server always agree. */
  private get betaRules(): boolean {
    return this.betaDev || this.serverBetaRules;
  }

  /** Effective emplacement team limit, honouring custom match settings. */
  private customEmplacementLimit(kind: any): number {
    return sharedCustomEmplacementLimit(this.customSettings, kind, this.betaRules);
  }

  /** Effective vehicle team limit, honouring custom match settings. */
  private customVehicleLimit(kind: VehicleKind): number {
    if (this.customSettings) {
      return kind === 'jeep' ? this.customSettings.jeepTeamLimit : this.customSettings.tankTeamLimit;
    }
    return vehicleSpec(kind).teamLimit;
  }

  constructor(canvas: HTMLCanvasElement, mode: GameMode = 'multiplayer', team: Team = 'blue', serverUrl?: string, playerName?: string, serverPassword?: string, mapSize?: number, customSettings?: CustomMatchSettings) {
    try {
    // Before any field touches a map position: the client builds the same
    // arena the server advertises, so a resized host generates identical
    // terrain instead of a 640 m world behind a bigger playfield.
    applyWorldSize(typeof mapSize === 'number' ? mapSize : DEFAULT_WORLD_SIZE);
    this.canvas = canvas;
    this.clock = new THREE.Clock();
    this.sounds = new SoundManager();
    // Keep the HUD audio control in sync with the M-key shortcut.
    this.sounds.onSettingsChange(() => this.emitState());
    this.gameMode = mode;
    this.devMode = mode === 'dev';
    if (customSettings) this.customSettings = normalizeCustomMatchSettings(customSettings);
    this.betaDev = mode === 'beta' || (customSettings?.betaRules ?? false);
    // Beta is only an entry point for unreleased changes: it runs the standard
    // game, so it must never gate the workshop or vehicle systems.
    // Beta rides the server-authoritative path only when a server was named
    // explicitly (`&server=`); otherwise it plays its own bot match. There is
    // no always-on Beta server, so waiting for one just left the page looping.
    if (mode === 'beta') {
      this.gameMode = serverUrl && serverUrl.trim() ? 'online' : 'multiplayer';
    }
    this.playerTeam = team;
    this.serverUrl = serverUrl;
    this.playerName = playerName;
    this.serverPassword = serverPassword ?? '';

    this.scene = new THREE.Scene();
    this.wreckSmoke = new WreckSmokeSystem(this.scene);
    this.nameTags = new NameTagBatch(this.scene);
    // One instanced batch of ground-contact blobs under bodies and hardware;
    // the arena has no shadow map, so this is what keeps things from floating.
    this.contactShadows = new ContactShadowBatch(this.scene);
    // Horizon haze colour, matched to the sky dome so far terrain melts into it.
    this.scene.background = new THREE.Color(SKY_HORIZON_COLOR);
    // Fog tuned for the enlarged map: distant flag bases stay visible across
    // the longer battlefield (was 60/150, which hid everything past midfield).
    this.scene.fog = new THREE.Fog(SKY_HORIZON_COLOR, 120, 400);
    this.applyWorldDistance();

    // One draw call each: gradient sky with a soft sun glow, and block clouds
    // that drift with the wind and throw moving shadows on the terrain. The
    // clouds wrap in their vertex shader, so the wind costs one uniform write
    // per frame and a fraction of a millisecond of CPU.
    this.skyDome = createSkyDome();
    this.skyDome.frustumCulled = false;
    this.scene.add(this.skyDome);
    this.clouds = createVoxelClouds(WORLD_HALF);
    this.clouds.frustumCulled = false;
    this.scene.add(this.clouds);

    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: gpuWantsAntialias(), powerPreference: 'high-performance' });
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.renderer.setPixelRatio(this.renderPixelRatio);
    this.syncCanvasSharpness();
    this.applyWorldDistance();
    // Nothing in the arena casts a shadow (only the sun used to), so the shadow
    // pass has always rendered an empty map; leaving it on still cost a pass and
    // put the shadow-sampling code into every lit material.
    this.renderer.shadowMap.enabled = false;
    // Filmic highlight roll-off: sunlit tops, the sky gradient and muzzle
    // flashes roll into the curve instead of clipping to flat white. Custom
    // shaders that write gl_FragColor include the tone-mapping chunk too, and
    // name tags opt out so labels keep their exact team colour.
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = TONE_MAPPING_EXPOSURE;

    // Sky-tinted fill plus a warm key light: same two light sources as the old
    // white ambient + sun, but faces now read with warmer tops and cooler sides.
    const skyFill = new THREE.HemisphereLight(0xdff2ff, 0x7a7350, 0.78);
    this.scene.add(skyFill);

    const sun = new THREE.DirectionalLight(0xfff0d5, 1.25);
    sun.position.copy(SUN_DIRECTION).multiplyScalar(62);
    this.scene.add(sun);

    this.world = new VoxelWorld();
    this.world.mesh.frustumCulled = false;
    this.scene.add(this.world.mesh);
    this.groundAt = (x, z) => this.world.getGroundHeight(x, z);
    this.voxelDebris = new VoxelDebrisSystem(this.scene);
    this.fallingBlocks = new FallingBlocks(this.scene);
    // Corpses come back through the same bake as the living bodies: a clone's
    // 19 boxes become instances in their kind's batch, not 19 draw calls.
    this.ragdolls = new RagdollSystem(this.scene, (group) => this.registerBotPartSource(group, BOT_PART_RENDER_DISTANCE));
    // Cosmetic only: a block that leaves the world drops a chunk of itself for
    // a moment. Nothing in the simulation reads debris, so it blocks nothing.
    this.world.onVoxelDestroyed = (x, y, z, type) => this.spawnVoxelDebris(x, y, z, type);

    this.addTeamZoneMarkers();

    this.player = new Player(this.world);
    this.player.team = team;
    const spawnPos = this.getSafeSpawnPos(team);
    this.player.position.copy(spawnPos);
    this.player.yaw = team === 'blue' ? Math.PI : 0;
    this.player.updateCamera();
    this.player.onRespawn = () => this.handlePlayerRespawn();
    this.player.onJump = () => this.sounds.jump();
    // Jeep bodywork is solid to the local player too. The same hitbox the bots
    // probe covers both the server's snapshots and a local match's jeeps.
    this.player.vehicleBlocked = (x, z, y) => this.infantryBlockedByVehicle(x, z, y);
    // Online mode: the server owns death & respawn timing. Without this flag
    // the client's local countdown fires onRespawn() right after the server's
    // playerRespawned message, respawning twice ("die immediately" bug).
    this.player.serverAuthoritativeRespawn = this.gameMode === 'online';

    const hlGeo = new THREE.BoxGeometry(VOXEL_SIZE + 0.02, VOXEL_SIZE + 0.02, VOXEL_SIZE + 0.02);
    const hlMat = new THREE.MeshBasicMaterial({ color: 0xffffff, wireframe: true, transparent: true, opacity: 0.6 });
    this.highlightMesh = new THREE.Mesh(hlGeo, hlMat);
    this.highlightMesh.visible = false;
    this.scene.add(this.highlightMesh);

    const bpGeo = new THREE.BoxGeometry(VOXEL_SIZE * 0.95, VOXEL_SIZE * 0.95, VOXEL_SIZE * 0.95);
    const bpMat = new THREE.MeshBasicMaterial({ color: 0x00ff88, transparent: true, opacity: 0.4 });
    this.buildPreviewMesh = new THREE.Mesh(bpGeo, bpMat);
    this.buildPreviewMesh.visible = false;
    this.scene.add(this.buildPreviewMesh);

    this.weaponContainer = new THREE.Group();
    // The view model gets its own pass: the world renders, the depth buffer
    // is cleared, then the gun renders over it with the same lights. A wall
    // the camera stands against can no longer cut through the gun.
    this.weaponScene = new THREE.Scene();
    this.weaponCamera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.01, 10);
    this.weaponScene.add(this.weaponCamera);
    this.weaponScene.add(new THREE.HemisphereLight(0xdff2ff, 0x7a7350, 0.78));
    const weaponSun = new THREE.DirectionalLight(0xfff0d5, 1.25);
    weaponSun.position.copy(SUN_DIRECTION).multiplyScalar(62);
    this.weaponScene.add(weaponSun);
    this.weaponCamera.add(this.weaponContainer);
    this.scene.add(this.player.camera);

    this.createWeaponModels();
    this.switchWeaponModel('rifle');

    // Create 3D player mesh for third-person rendering when in spectator mode
    const { group: pMesh } = this.createBotMesh(team);
    const pTag = this.createNameTag(team, 'YOU').anchor;
    pTag.position.y = 2.6;
    pMesh.add(pTag);
    this.localPlayerMesh = pMesh;
    this.localPlayerMesh.visible = false;
    this.scene.add(this.localPlayerMesh);

    this.createFlags();
    this.createCaptureZones();

    if (this.gameMode === 'multiplayer' || this.gameMode === 'dev') this.startLocalMatch();
    // A local match opens with the same spawn shield the server grants.
    this.grantLocalSpawnShield();

    if (this.gameMode === 'online') {
      // Server spawns authoritative AI bots in online mode; spawning client-side
      // bots here would create duplicates/ghosts alongside the server ones.
      this.initializeNetwork();
    }
    
    this.boundResize = this.onResize.bind(this);
    this.boundMouseDown = this.onMouseDown.bind(this);
    this.boundMouseUp = this.onMouseUp.bind(this);
    this.boundWheel = this.onWheel.bind(this);
    this.boundKeyDown = this.onKeyDown.bind(this);
    this.boundKeyUp = this.onKeyUp.bind(this);
    // If the window loses focus while a key or a mouse button is held, keyup or
    // mouseup never arrives. Clear every held input here, or a blurred window
    // leaves the body walking, firing or the drone flying with nobody at the
    // controls. This also closes the scoreboard and releases the teardown key.
    this.boundBlur = () => {
      this.tabHeld = false;
      this.dismantleKeyHeld = false;
      this.cancelDismantle();
      this.player.clearKeys();
      this.jeepBrake = false;
      this.isMouseDown = false;
      this.isLeftDown = false;
      this.isRightDown = false;
      this.spectatorFlyUp = false;
      this.spectatorFlyDown = false;
      this.spectatorMoveForward = false;
      this.spectatorMoveBackward = false;
      this.spectatorMoveLeft = false;
      this.spectatorMoveRight = false;
      this.spectatorTurnLeft = false;
      this.spectatorTurnRight = false;
      this.spectatorPitchUp = false;
      this.spectatorPitchDown = false;
      this.spectatorSprint = false;
    };
    this.boundMouseMove = this.onMouseMove.bind(this);
    // Stored (not an inline arrow) so destroy() can remove it; the inline version
    // leaked one listener per game instance.
    this.boundContextMenu = (e) => e.preventDefault();

    window.addEventListener('resize', this.boundResize);
    canvas.addEventListener('mousedown', this.boundMouseDown);
    window.addEventListener('mouseup', this.boundMouseUp);
    canvas.addEventListener('wheel', this.boundWheel);
    document.addEventListener('keydown', this.boundKeyDown);
    document.addEventListener('keyup', this.boundKeyUp);
    window.addEventListener('blur', this.boundBlur);
    document.addEventListener('mousemove', this.boundMouseMove);
    canvas.addEventListener('contextmenu', this.boundContextMenu);
    this.installDevTestHook();
    } catch (error) {
      console.error('Error in game constructor:', error);
      throw error;
    }
  }

  /** Dev Mode only, and only with `?devtest=1`: a deterministic driver for the
   *  tank playthrough. Every call still uses the normal game methods — the build
   *  spends real stock, the seat is the normal seat, fire uses the clamped seat
   *  aim, and damage uses the shared armour rule — so the test only replaces
   *  the blind walk to the workshop, not any gameplay logic. */
  private installDevTestHook(): void {
    if (!this.devMode || typeof window === 'undefined') return;
    if (new URLSearchParams(window.location.search).get('devtest') !== '1') return;
    // A wrecked hull keeps its slot for the smoke, so prefer a live one: the
    // check must aim the team's current tank, not the one it just destroyed.
    const tank = () => this.localJeeps.find(j => j.kind === 'tank' && j.team === this.playerTeam && !j.wreck) ?? null;
    const anyTank = () => tank() ?? this.localJeeps.find(j => j.kind === 'tank' && j.team === this.playerTeam) ?? null;
    const snapshot = () => {
      const t = anyTank();
      return {
        tank: t,
        spec: vehicleSpec('tank'),
        seat: this.localSeat()?.seat ?? null,
        time: this.localTime,
        player: { x: this.player.position.x, y: this.player.position.y, z: this.player.position.z, yaw: this.player.yaw, pitch: this.player.pitch },
      };
    };
    const placePlayer = (t: JeepSnapshot) => {
      this.player.position.set(t.position.x, t.position.y, t.position.z);
      this.player.velocity.set(0, 0, 0);
    };
    const seatAs = (role: 'driver' | 'passenger') => {
      const t = tank();
      if (!t || this.player.isDead) return null;
      const key = this.localPlayerKey;
      if (role === 'driver') {
        // The first boarder takes the wheel through the normal boarding path,
        // so the test proves the real seat rule, not a forced field.
        if (this.localSeat()?.seat === 'passenger') this.exitLocalJeep();
        if (t.driverId === '__dev_driver__') t.driverId = null;
        if (!this.localSeat()) {
          placePlayer(t);
          this.enterLocalJeep(t);
        }
        return this.localSeat()?.seat === 'driver' ? snapshot() : null;
      }
      {
        const driverId = t.driverId;
        if (driverId && driverId !== key && driverId !== '__dev_driver__') return null;
        if (!driverId || driverId === key) t.driverId = '__dev_driver__';
        t.passengerId = key;
      }
      placePlayer(t);
      this.applyJeeps(this.localJeeps);
      return snapshot();
    };
    /** Every local vehicle, with its crew and ammunition, so the check can
     *  watch a bot crew build, board, drive and fire without touching any
     *  gameplay field. */
    const fleet = () => this.localJeeps.map(v => ({
      id: v.id, kind: v.kind, team: v.team, hp: v.hp, wreck: v.wreck,
      driverId: v.driverId, passengerId: v.passengerId,
      cannonRounds: v.cannonRounds, mgRounds: v.mgRounds, mgClips: v.mgClips,
      turretYaw: v.turretYaw, turretPitch: v.turretPitch, mgYaw: v.mgYaw, mgPitch: v.mgPitch,
      x: v.position.x, y: v.position.y, z: v.position.z, yaw: v.yaw, speed: v.speed,
      charred: this.jeeps.get(v.id)?.charred ?? false,
    }));
    // Every tank trigger pull, with its seat and the aim it used, so the check
    // can show which crew member fired and inside which arc.
    const shots: Array<{ role: string; ownerId: string; ok: boolean; yaw: number; pitch: number; hullYaw: number; at: number }> = [];
    const fireTankRound = this.fireTankRound.bind(this);
    (this as unknown as {
      fireTankRound: (state: JeepSnapshot, role: 'driver' | 'passenger', yaw: number, pitch: number, ownerId: string, player?: boolean) => boolean;
    }).fireTankRound = (state, role, yaw, pitch, ownerId, player = false) => {
      const ok = fireTankRound(state, role, yaw, pitch, ownerId, player);
      shots.push({ role, ownerId, ok, yaw, pitch, hullYaw: state.yaw, at: this.localTime });
      if (shots.length > 200) shots.shift();
      return ok;
    };
    // Every vehicle the shop hands out, with the stock before and after, so a
    // bot build shows its exact charge.
    const builds: Array<{ kind: string; team: string; stockBefore: number; stockAfter: number; at: number }> = [];
    const spawnLocalVehicle = this.spawnLocalVehicle.bind(this);
    (this as unknown as {
      spawnLocalVehicle: (team: 'red' | 'blue', kind: VehicleKind) => JeepSnapshot | null;
    }).spawnLocalVehicle = (team, kind) => {
      const before = this.workshops?.[team]?.stock ?? 0;
      const built = spawnLocalVehicle(team, kind);
      builds.push({ kind, team, stockBefore: before, stockAfter: this.workshops?.[team]?.stock ?? 0, at: this.localTime });
      return built;
    };
    // Keep the last player-facing lines, so a wreck message can be read back.
    const messages: string[] = [];
    const showMessage = this.showMessage.bind(this);
    (this as unknown as { showMessage: (message: string) => void }).showMessage = (message: string) => {
      messages.push(message);
      if (messages.length > 80) messages.shift();
      showMessage(message);
    };
    (window as unknown as { __voxelDev?: Record<string, unknown> }).__voxelDev = {
      // The running Game itself, for dev-mode checks of real game methods
      // (hit effects, particles, seats). Only with Dev Mode + ?devtest=1.
      game: this,
      workshop: () => this.workshops?.[this.playerTeam] ?? null,
      fleet,
      shots: () => shots.slice(),
      builds: () => builds.slice(),
      messages: () => messages.slice(),
      stock: () => this.workshops?.[this.playerTeam]?.stock ?? null,
      stocks: () => ({
        red: this.workshops?.red.stock ?? null,
        blue: this.workshops?.blue.stock ?? null,
      }),
      smoke: () => this.wreckSmoke.size,
      /** Fill the player's team workshop, so a bot errand can afford the tank. */
      fund: (blocks = 200) => {
        const ws = this.workshops?.[this.playerTeam];
        if (!ws) return null;
        ws.stock = Math.min(ws.capacity, ws.stock + blocks);
        return ws.stock;
      },
      /** Run the local vehicle and bot simulation without drawing frames, so a
       *  100-second bot errand can finish inside one check. */
      advance: (seconds: number) => {
        const step = 1 / 60;
        const until = this.localTime + Math.min(Math.max(0, seconds), 300);
        let guard = 0;
        while (this.localTime < until && guard++ < 18000) {
          this.updateLocalVehicles(step);
          this.updateBots(step);
          // Flag pickup, drop, return and capture live here, outside updateBots,
          // so a fast-forward without it could never measure a flag touch.
          this.updateFlags(step);
        }
        return this.localTime;
      },
      missions: () => [...this.botJeepMissions.entries()].map(([name, mission]) => ({
        name, kind: mission.kind, phase: mission.phase, jeepId: mission.jeepId,
      })),
      /** What each tank seat can bear on right now, for the check's log. */
      tankTargets: (id?: string) => {
        const t = id ? this.localJeeps.find(v => v.id === id) : tank();
        if (!t) return null;
        const spec = vehicleSpec('tank');
        const out: Record<string, unknown> = { yaw: t.yaw, driverId: t.driverId, passengerId: t.passengerId };
        for (const role of ['driver', 'passenger'] as const) {
          const weapon = role === 'driver' ? spec.cannon : spec.mg;
          if (!weapon) continue;
          const range = role === 'driver' ? 85 : spec.mg?.maxRange ?? 0;
          let best: { name: string; distance: number; offset: number } | null = null;
          for (const other of this.bots) {
            if (other.team === t.team || other.isDead) continue;
            const dx = other.position.x - t.position.x;
            const dz = other.position.z - t.position.z;
            const distance = Math.hypot(dx, dz);
            if (distance > range) continue;
            const heading = Math.atan2(-dx, -dz);
            const offset = Math.atan2(Math.sin(heading - t.yaw), Math.cos(heading - t.yaw));
            if (Math.abs(offset) > weapon.arc / 2) continue;
            if (!best || distance < best.distance) best = { name: other.name, distance, offset };
          }
          out[role] = best;
        }
        return out;
      },
      enemiesOf: (team: 'red' | 'blue') => this.bots
        .filter(bot => bot.team !== team && !bot.isDead)
        .map(bot => ({ name: bot.name, team: bot.team, x: bot.position.x, y: bot.position.y, z: bot.position.z })),
      /** Place a bot-crewed hull in front of an enemy, so the check can watch
       *  both bot seats fire without waiting for the errand to find one. */
      park: (id: string, x: number, z: number, yaw: number) => {
        const target = this.localJeeps.find(v => v.id === id);
        if (!target) return null;
        target.position = { x, y: target.position.y, z };
        target.yaw = yaw;
        target.speed = 0;
        this.applyJeeps(this.localJeeps);
        return fleet();
      },
      /** Stand the camera behind one vehicle, whoever crews it. */
      lookAt: (id: string, distance = 12) => {
        const target = this.localJeeps.find(v => v.id === id);
        if (!target) return null;
        this.player.position.set(target.position.x, target.position.y + 1.6, target.position.z + distance);
        this.player.velocity.set(0, 0, 0);
        this.player.yaw = 0;
        this.player.pitch = -0.05;
        return this.player.position;
      },
      buildJeep: () => { this.buildLocalVehicle('jeep'); return fleet(); },
      damageVehicle: (id: string, source: VehicleDamageSource, raw: number) => {
        const target = this.localJeeps.find(v => v.id === id);
        if (!target) return null;
        this.damageLocalJeep(target, raw, source);
        return fleet();
      },
      teleport: () => {
        const ws = this.workshops?.[this.playerTeam];
        if (!ws) return null;
        this.player.position.set(ws.position.x + 8, ws.position.y + 1, ws.position.z);
        this.player.velocity.set(0, 0, 0);
        return this.player.position;
      },
      build: () => {
        this.inventory = Math.max(this.inventory, 200);
        this.depositToLocalWorkshop();
        this.buildLocalTank();
        const t = tank();
        if (t) placePlayer(t);
        return snapshot();
      },
      seat: seatAs,
      exit: () => { this.exitLocalJeep(); return snapshot(); },
      aim: (yaw: number, pitch: number) => {
        this.player.yaw = yaw;
        this.player.pitch = pitch;
        const seat = this.localSeat();
        if (!seat) return null;
        return this.tankSeatAim(seat.jeep, seat.seat, yaw, pitch);
      },
      fire: () => { this.fireTankWeapon(); return snapshot(); },
      damage: (source: VehicleDamageSource, raw: number) => {
        const t = tank();
        if (!t) return null;
        this.damageLocalJeep(t, raw, source);
        return snapshot();
      },
      snapshot,
      viewWreck: (distance = 26) => {
        const t = anyTank();
        if (!t) return null;
        this.player.position.set(t.position.x, t.position.y + 1.6, t.position.z + distance);
        this.player.velocity.set(0, 0, 0);
        this.player.yaw = 0;
        this.player.pitch = -0.05;
        return this.player.position;
      },
    };
  }

  private addTeamZoneMarkers(): void {
    // Both zone tints are one instanced plane batch: one call for the pair
    // where there used to be a mesh and a material each.
    const markers = new THREE.Group();
    markers.userData.botMeshRoot = true;
    const marker = (tint: number, z: number) => {
      const part = this.propPart(
        'team-zone-marker',
        () => new THREE.PlaneGeometry(100, 60),
        () => new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.05, side: THREE.DoubleSide }),
        tint,
      );
      part.rotation.x = -Math.PI / 2;
      part.position.set(0, this.world.getOriginalGroundLevel() + 0.02, z);
      markers.add(part);
    };
    marker(0x2244cc, BLUE_FLAG_POS.z);
    marker(0xcc2222, RED_FLAG_POS.z);
    this.scene.add(markers);
    this.registerBotPartSource(markers);
  }

  private renderWorkshops(workshops: Workshops): void {
    for (const group of this.workshopMeshes) {
      // Parts draw through shared prop batches: only unparent the old group.
      this.scene.remove(group);
    }
    this.workshopMeshes = [];
    // The workshop/bench part tables live in models/structures.ts.
    const paintMaterial = structureMaterialFactory('paint');
    for (const team of ['blue', 'red'] as const) {
      const { position } = workshops[team];
      const group = buildWorkshopModel(
        team,
        [position.x, position.y, position.z],
        (partKind, geometry, tint) => this.propPart(partKind, () => geometry, paintMaterial, tint),
      );
      group.userData.botMeshRoot = true;
      this.scene.add(group);
      this.registerBotPartSource(group);
      this.workshopMeshes.push(group);
    }
  }

  private applyJeeps(states: JeepSnapshot[]): void {
    const ids = new Set(states.map(state => state.id));
    const localId = this.localPlayerKey;
    for (const [id, jeep] of this.jeeps) {
      if (!ids.has(id)) {
        this.syncWreckSmoke(`jeep:${id}`, null);
        // Geometry and material belong to the shared prop batches: drop the
        // group from the scene and let the batches own their resources.
        this.scene.remove(jeep.mesh);
        this.hullBurstGuards.delete(id);
        this.localVehicleHitFxAt.delete(id);
        this.jeeps.delete(id);
      }
    }
    for (const state of states) {
      const priorHp = this.jeeps.get(state.id)?.state.hp;
      const isNewJeep = !this.jeeps.get(state.id);
      const previouslyWreck = this.jeeps.get(state.id)?.state.wreck ?? false;
      let jeep = this.jeeps.get(state.id);
      if (!jeep) {
        // Vehicles draw through the instanced batches: one shared geometry and
        // material per part kind, with this vehicle's paint as an instance colour.
        const { mesh, seats, wheels, turret, gun, mgMount } = createVehicleModel(
          state.kind,
          state.team,
          (partKind, geometry, material, tint) => this.propPart(partKind, geometry, material, tint),
        );
        mesh.position.set(state.position.x, state.position.y, state.position.z);
        mesh.rotation.y = state.yaw;
        this.scene.add(mesh);
        // The batch draws every part; the group only carries the transforms and
        // the seat visibility rules the update loop already sets.
        mesh.userData.botMeshRoot = true;
        this.registerBotPartSource(mesh);
        jeep = { state, mesh, seats, wheels, turret, gun, mgMount, charred: false }; this.jeeps.set(state.id, jeep);
      }
      jeep.state = state;
      // Splash and bot fire never send `jeepDamaged` (the server keeps those
      // unattributed), so the crew's own HP drop is the hull-hit signal.
      this.noteCrewHullDrop(state.id, priorHp, state);
      // From inside the tank neither crew figure is drawn: the seats are
      // shoulder to shoulder, so the other body's head would sit in your sight.
      // A player outside still sees both figures in their hatches.
      const seatedHere = state.driverId === localId || state.passengerId === localId;
      jeep.seats.driver.visible = !seatedHere && showSeatFigure(state.driverId, localId, state.wreck);
      jeep.seats.passenger.visible = !seatedHere && showSeatFigure(state.passengerId, localId, state.wreck);
      if (state.wreck) {
        this.syncWreckSmoke(`jeep:${state.id}`, state.position);
        if (!jeep.charred) {
          jeep.charred = true;
          this.charMesh(jeep.mesh);
          // Voxels chip off the hull only when it is destroyed, and only the
          // first time the wreck is seen (not on a late join).
          if (!isNewJeep && !previouslyWreck) {
            const pos = new THREE.Vector3(state.position.x, state.position.y, state.position.z);
            this.spawnHitVoxels(jeep.mesh, pos.clone().setY(pos.y + 0.8), new THREE.Vector3(), 'vehicle');
            this.spawnHitVoxels(jeep.mesh, pos.clone().setY(pos.y + 1.6), new THREE.Vector3(), 'vehicle');
          }
        }
      }
    }
    // A wreck has no seats: the hull is a smoking husk and the seat figures
    // are hidden on it, so a body held off the field for a stale occupant id
    // would have nothing drawing it — an invisible bot standing in a wreck.
    // Body visibility itself is one rule, applied every frame in
    // updateRemoteBodyVisibility().
    const driving = states.find(state => state.driverId === localId && !state.wreck);
    if (driving && this.drivingJeepId !== driving.id) {
      this.drivingJeepId = driving.id;
      this.setAiming(false);
      this.player.clearKeys(); this.jeepBrake = false;
      this.isLeftDown = false; this.isRightDown = false;
      this.weaponContainer.visible = false;
    }
    if (!driving && this.drivingJeepId) {
      this.drivingJeepId = null;
      this.player.clearKeys();
      this.weaponContainer.visible = !this.isSpectating;
    }
    const riding = states.find(state => state.passengerId === localId && !state.wreck);
    if (riding && this.ridingJeepId !== riding.id) {
      this.ridingJeepId = riding.id;
      this.setAiming(false);
      this.player.clearKeys(); this.jeepBrake = false;
      this.isLeftDown = false; this.isRightDown = false;
      // A jeep seat leaves no hand free, rider or driver; the frame loop
      // enforces the same rule every tick.
      this.weaponContainer.visible = false;
    }
    if (!riding && this.ridingJeepId) this.ridingJeepId = null;
  }

  /** Charcoal every painted part of a wreck once, when it is first seen. */
  private charMesh(root: THREE.Object3D): void {
    root.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      // A batched prop carries its paint per instance: charring it must not
      // recolour the shared material every other prop of its kind uses.
      if (typeof object.userData[INSTANCE_COLOR_KEY] === 'number') {
        object.userData[INSTANCE_COLOR_KEY] = WRECK_CHAR_COLOR;
        return;
      }
      if (object.material instanceof THREE.MeshStandardMaterial) {
        object.material.color.setHex(WRECK_CHAR_COLOR);
      }
    });
  }

  /** Keep one smoke column per wreck, built at its death position, and drop it
   *  when the server removes the vehicle or build. */
  private syncWreckSmoke(key: string, position: Position | null): void {
    if (position) {
      this.wreckSmoke.add(key, position);
      return;
    }
    this.wreckSmoke.remove(key);
  }

  /** Where a world event sits relative to the player's ears: the same
   *  yaw-relative pan the gunshots use, and the distance the volume falls off
   *  with. */
  private soundsAt(position: Position): { distance: number; pan: number } {
    const dx = position.x - this.player.position.x;
    const dz = position.z - this.player.position.z;
    const distance = Math.hypot(dx, dz);
    if (distance < 1e-6) return { distance: 0, pan: 0 };
    // Signed offset along the listener's right vector, so a sound to the right
    // is panned right and one to the left is panned left.
    const pan = (dx * Math.cos(this.player.yaw) - dz * Math.sin(this.player.yaw)) / distance;
    return { distance, pan };
  }

  /** Play a sound for a world event from the player's point of view: its
   *  loudness and side follow where the event is relative to the listener, so
   *  a far blast is quiet and a near one is loud. */
  private soundAt(position: Position, play: (distance: number, pan: number) => void): void {
    // Without a listener there is no place to put the sound, so stay silent.
    if (!this.player || !this.player.position) return;
    const { distance, pan } = this.soundsAt(position);
    play(distance, pan);
  }

  /** The audible half of the idle rule: through its last seconds an abandoned
   *  jeep hisses and ticks, faster as the fuse burns down, so a player near it
   *  can tell it is about to blow. The server sends the remaining clock with
   *  every jeep snapshot and the offline loop fills the same field, so both
   *  modes warn from one path. */
  private updateScuttleWarnings(): void {
    const now = performance.now() / 1000;
    const armed = new Set<string>();
    for (const { state } of this.jeeps.values()) {
      const remaining = state.idleRemaining;
      if (state.wreck || remaining === null || remaining === undefined) continue;
      if (remaining <= 0 || remaining > JEEP_SCUTTLE_WARNING_SECONDS) continue;
      armed.add(state.id);
      const due = this.scuttleHissDue.get(state.id);
      if (due !== undefined && now < due) continue;
      const urgency = 1 - Math.min(1, remaining / JEEP_SCUTTLE_WARNING_SECONDS);
      const { distance, pan } = this.soundsAt(state.position);
      this.sounds.scuttleHiss(distance, pan, urgency);
      // The beat tightens from about a second to a third as the clock runs out.
      this.scuttleHissDue.set(state.id, now + 1.1 - 0.7 * urgency);
    }
    for (const id of this.scuttleHissDue.keys()) if (!armed.has(id)) this.scuttleHissDue.delete(id);
  }

  private nearestJeep(): JeepSnapshot | null {
    let closest: JeepSnapshot | null = null;
    let distance = JEEP_ENTER_REACH;
    const localId = this.localPlayerKey;
    for (const { state } of this.jeeps.values()) {
      if (state.team !== this.playerTeam || state.wreck) continue;
      // A driven jeep offers its free second seat; a full one offers nothing.
      if (state.driverId && state.passengerId) continue;
      if (state.driverId === localId || state.passengerId === localId) continue;
      const d = this.player.position.distanceTo(new THREE.Vector3(state.position.x, state.position.y, state.position.z));
      const reach = vehicleSpec(state.kind).enterReach;
      if (d <= reach && (!closest || d < distance)) { distance = d; closest = state; }
    }
    return closest;
  }

  /**
   * Local matches have no server to send a workshop, so Beta builds both sites
   * and the garage pads itself. The terrain under them is levelled exactly like
   * ServerWorld.levelWorkshopSites(), otherwise the pad jeeps spawn on would be
   * a slope and every build would be refused as "blocked".
   */
  private startLocalWorkshops(): void {
    for (const center of Object.values(WORKSHOP_CENTERS)) {
      for (let x = center.x - 5; x <= center.x + 17; x++) {
        for (let z = center.z - 7; z <= center.z + 7; z++) {
          for (let y = GROUND_LEVEL - 1; y <= GROUND_LEVEL + 2; y++) {
            const desired = y < GROUND_LEVEL ? VOXEL_DIRT : y === GROUND_LEVEL ? VOXEL_GRASS : VOXEL_AIR;
            if ((this.world.getVoxel(x, y, z)?.type ?? VOXEL_AIR) === desired) continue;
            this.world.setVoxel(x, y, z, desired, desired === VOXEL_AIR ? 0 : 3);
          }
        }
      }
      // One wide apron exactly one voxel below the pad, rather than a staircase
      // of one-metre terraces: the shared vehicle rule samples a 2m ring, so a
      // single step is drivable in both directions while a second terrace would
      // read as a wall and pen the jeep in. The pad itself is above the apron
      // already, so the height test covers it.
      const apron = 3;
      const apronTop = GROUND_LEVEL - 1;
      for (let x = center.x - 5 - apron; x <= center.x + 17 + apron; x++) {
        for (let z = center.z - 7 - apron; z <= center.z + 7 + apron; z++) {
          const ground = this.world.getGroundHeight(x, z);
          if (ground - 0.5 >= apronTop) continue;
          for (let y = Math.floor(ground) + 1; y <= apronTop; y++) {
            this.world.setVoxel(x, y, z, y === apronTop ? VOXEL_GRASS : VOXEL_DIRT, VOXEL_MAX_DURABILITY);
          }
        }
      }
    }
    const snapshot = (team: Team): WorkshopSnapshot => {
      const center = WORKSHOP_CENTERS[team];
      return {
        position: { x: center.x, y: GROUND_LEVEL + 0.5, z: center.z },
        stock: WORKSHOP_START_STOCK,
        capacity: WORKSHOP_CAPACITY,
      };
    };
    this.workshops = { blue: snapshot('blue'), red: snapshot('red') };
    this.localSpendTurn = { red: 'jeep', blue: 'jeep' };
    this.localSpendTurnAt = { red: 0, blue: 0 };
    this.botLogistics.clear();
    this.botGunSupply.clear();
    this.renderWorkshops(this.workshops);
  }

  /** G at the workshop: spend team stock on a jeep on the garage pad. */
  private buildLocalJeep(): void {
    this.buildLocalVehicle('jeep');
  }

  /** H at the workshop: spend team stock on a tank on the garage pad. */
  private buildLocalTank(): void {
    this.buildLocalVehicle('tank');
  }

  private buildLocalVehicle(kind: VehicleKind): void {
    if (!this.workshops || this.player.isDead || this.drivingJeepId) return;
    const workshop = this.workshops[this.playerTeam];
    const spec = vehicleSpec(kind);
    if (workshop.stock < spec.cost) { this.showMessage('🛠️ Not enough workshop blocks'); return; }
    if (this.localJeeps.filter(jeep => jeep.team === this.playerTeam && jeep.kind === kind && !jeep.wreck).length >= this.customVehicleLimit(kind)) {
      this.showMessage(`🛠️ Team ${kind} limit reached (${spec.teamLimit})`); return;
    }
    const jeep = this.spawnLocalVehicle(this.playerTeam, kind);
    if (!jeep) { this.showMessage('🛠️ Garage pad is blocked'); return; }
    this.showMessage(`${kind === 'tank' ? '🛡️ Tank' : '🚙 Jeep'} built · -${spec.cost} blocks · press F to board`);
  }

  private spawnLocalVehicle(team: Team, kind: VehicleKind): JeepSnapshot | null {
    if (!this.workshops) return null;
    const workshop = this.workshops[team];
    const spec = vehicleSpec(kind);
    if (workshop.stock < spec.cost) return null;
    if (this.localJeeps.filter(jeep => jeep.team === team && jeep.kind === kind && !jeep.wreck).length >= this.customVehicleLimit(kind)) return null;
    const x = workshop.position.x + 11;
    const z = workshop.position.z;
    const yaw = team === 'blue' ? Math.PI : 0;
    const y = this.localJeepGround({ x, y: workshop.position.y, z }, yaw, spec);
    if (y === null || !this.localJeepClear({ x, y, z }, yaw, spec, null)) return null;
    workshop.stock -= spec.cost;
    const jeep: JeepSnapshot = {
      id: `local_${kind}_${++this.localJeepSeq}`,
      kind, team, position: { x, y, z }, yaw, speed: 0, hp: spec.maxHp, driverId: null, passengerId: null, wreck: false,
      ...(spec.cannon || spec.mg ? {
        cannonRounds: spec.cannon?.rounds ?? 0,
        mgRounds: spec.mg ? spec.mg.clips * spec.mg.clipSize : 0,
        mgClips: spec.mg?.clips ?? 0,
        turretYaw: yaw,
        turretPitch: 0,
        mgYaw: yaw,
        mgPitch: 0,
      } : {}),
      // Parked empty from the start, so its idle clock runs exactly as the
      // server broadcasts one.
      idleRemaining: JEEP_IDLE_LIFETIME_SECONDS,
    };
    this.localJeeps.push(jeep);
    this.applyJeeps(this.localJeeps);
    return jeep;
  }

  /** Bodies the shared vehicle rules should account for in local play: every
   *  local jeep, the player's own capsule and each bot's body. */
  private localVehicleBodies(ignoreVehicleId: string | null = null, ignorePlayerId: string | null = null, ignorePlayerIds: string[] = []): ClearanceBodies {
    const ignored = new Set<string>(ignorePlayerIds);
    if (ignorePlayerId) ignored.add(ignorePlayerId);
    const players = [
      { id: this.localPlayerKey, position: this.player.position, isDead: this.player.isDead, isSpectating: this.isSpectating },
      ...this.bots.map(bot => ({ id: bot.name, position: bot.position, isDead: bot.isDead })),
    ].filter(p => !ignored.has(p.id));
    return { vehicles: this.localJeeps, structures: this.localEmplacements, players, ignoreVehicleId, ignorePlayerId: null };
  }

  /** Ground and footprint tests come from the shared vehicle rules, so the
   *  offline jeep is held to exactly what the server enforces online. */
  private localJeepGround(position: Position, yaw: number, spec: Footprint): number | null {
    return vehicleGround(this.world, position, yaw, spec);
  }

  private localJeepClear(position: Position, yaw: number, spec: Footprint, ignoreId: string | null, ignorePlayerId: string | null = null, ignorePlayerIds: string[] = []): boolean {
    return vehicleClear(this.world, position, yaw, spec, this.localVehicleBodies(ignoreId, ignorePlayerId, ignorePlayerIds));
  }

  /** Which seat, if any, the local player holds in a Beta jeep. */
  private localSeat(): { jeep: JeepSnapshot; seat: 'driver' | 'passenger' } | null {
    const id = this.localPlayerKey;
    for (const jeep of this.localJeeps) {
      if (jeep.wreck) continue;
      if (jeep.driverId === id) return { jeep, seat: 'driver' };
      if (jeep.passengerId === id) return { jeep, seat: 'passenger' };
    }
    return null;
  }

  /** The local vehicle a bot is riding, if any. */
  private localBotSeat(name: string): JeepSnapshot | null {
    for (const jeep of this.localJeeps) {
      if (jeep.wreck) continue;
      if (jeep.driverId === name || jeep.passengerId === name) return jeep;
    }
    return null;
  }

  /** The tank seat this player holds, online or offline. */
  private tankSeatState(): { state: JeepSnapshot; role: 'driver' | 'passenger' } | null {
    if (this.gameMode === 'online') {
      const id = this.drivingJeepId ?? this.ridingJeepId;
      const view = id ? this.jeeps.get(id) : undefined;
      if (view?.state.kind === 'tank') return { state: view.state, role: this.drivingJeepId ? 'driver' : 'passenger' };
      return null;
    }
    const seat = this.localSeat();
    return seat?.jeep.kind === 'tank' ? { state: seat.jeep, role: seat.seat } : null;
  }

  /** LMB in a tank. Online the server owns the weapon; offline the client runs
   *  the same fixed-ammo, clamped-traverse rules. */
  private fireTankWeapon(): void {
    const seat = this.tankSeatState();
    if (!seat) return;
    if (this.gameMode === 'online') {
      this.networkClient?.send({ type: 'fireVehicle', weapon: seat.role === 'driver' ? 'cannon' : 'mg' });
      return;
    }
    this.fireLocalTank(seat.state, seat.role);
  }

  /** The seat's clamped world aim from a raw look direction. The camera, the
   *  offline round and the server's `aimTank` all clamp the same way, so the
   *  crosshair is always the barrel. */
  private tankSeatAim(
    state: JeepSnapshot, role: 'driver' | 'passenger', viewYaw: number, viewPitch: number,
  ): { yaw: number; pitch: number } | null {
    const spec = vehicleSpec('tank');
    const weapon = role === 'driver' ? spec.cannon : spec.mg;
    if (!weapon) return null;
    return clampVehicleAim(weapon, state.yaw, viewYaw, viewPitch);
  }

  /** Where a tank crew's eye goes: the turret pivot on the hull, plus an offset
   *  that turns with the turret (or the cupola mount), so the seated view rides
   *  the gun it aims. Offsets are local to the turret, +Z being behind it. */
  private tankSeatEye(mesh: THREE.Object3D, yaw: number, x: number, y: number, z: number): THREE.Vector3 {
    const up = new THREE.Vector3(0, 1, 0);
    const turretAt = jointByName(vehicleJointTree('tank', VEHICLE_MODELS.tank), 'turret')?.pivot ?? [0, 2.05, 0.15];
    const pivot = new THREE.Vector3(turretAt[0], turretAt[1], turretAt[2]).applyAxisAngle(up, mesh.rotation.y);
    const eye = new THREE.Vector3(x, y, z).applyAxisAngle(up, yaw);
    return new THREE.Vector3(
      mesh.position.x + pivot.x + eye.x,
      mesh.position.y + pivot.y + eye.y,
      mesh.position.z + pivot.z + eye.z,
    );
  }

  /** Clamp the player's look to the tank weapon's arc and write the result back
   *  into the snapshot the mesh reads. */
  private localTankAim(state: JeepSnapshot, role: 'driver' | 'passenger'): { yaw: number; pitch: number } | null {
    const aim = this.tankSeatAim(state, role, this.player.yaw, this.player.pitch);
    if (!aim) return null;
    if (role === 'driver') { state.turretYaw = aim.yaw; state.turretPitch = aim.pitch; }
    else { state.mgYaw = aim.yaw; state.mgPitch = aim.pitch; }
    return aim;
  }

  private fireLocalTank(state: JeepSnapshot, role: 'driver' | 'passenger'): void {
    const aim = this.localTankAim(state, role);
    if (!aim) return;
    this.fireTankRound(state, role, aim.yaw, aim.pitch, this.localPlayerId ?? 'you', true);
  }

  /** One round from a tank seat. The player's trigger and a bot crew share this
   *  routine, so rounds, cooldowns, ammo, blast and tracer paths cannot drift. */
  private fireTankRound(
    state: JeepSnapshot, role: 'driver' | 'passenger', yaw: number, pitch: number,
    ownerId: string, player = false,
  ): boolean {
    const spec = vehicleSpec('tank');
    if (role === 'driver' && spec.cannon) {
      if ((state.cannonRounds ?? 0) <= 0) {
        if (player) this.showMessage('Cannon out of rounds');
        return false;
      }
      const last = this.localTankCannonAt.get(state.id) ?? -Infinity;
      if (this.localTime - last < spec.cannon.fireInterval) return false;
      this.localTankCannonAt.set(state.id, this.localTime);
      state.cannonRounds = (state.cannonRounds ?? 0) - 1;
      const forward = { x: -Math.sin(yaw), z: -Math.cos(yaw) };
      const cosPitch = Math.cos(pitch);
      const position = new THREE.Vector3(
        state.position.x + forward.x * 2.9,
        state.position.y + 2.0,
        state.position.z + forward.z * 2.9,
      );
      const velocity = new THREE.Vector3(
        forward.x * CANNON_SHELL_SPEED * cosPitch,
        Math.sin(pitch) * CANNON_SHELL_SPEED,
        forward.z * CANNON_SHELL_SPEED * cosPitch,
      );
      const mesh = this.createShellMesh('cannon');
      mesh.position.copy(position);
      this.scene.add(mesh);
      this.localShells.push({
        id: `local_shell_${++this.localShellSeq}`,
        kind: 'cannon', team: state.team, owner: ownerId,
        mesh, position, velocity, firedAt: this.localTime,
      });
      this.soundAt(state.position, (distance, pan) => this.sounds.collapseAt(distance, pan));
      this.createMuzzleFlash(position, velocity.clone().normalize());
      // Dev Mode's twin of the server rule: the crew's pouch tops up a dry
      // cannon on the spot. A bot crew carries no pouch, so it keeps its load.
      if (player) this.autoLoadLocalDryTank(state);
      this.applyJeeps(this.localJeeps);
      return true;
    }
    if (role !== 'passenger' || !spec.mg) return false;
    if ((state.mgRounds ?? 0) <= 0) {
      if (player) this.showMessage('Machine gun out of ammunition');
      return false;
    }
    const last = this.localTankMgAt.get(state.id) ?? -Infinity;
    if (this.localTime - last < spec.mg.fireInterval) return false;
    this.localTankMgAt.set(state.id, this.localTime);
    state.mgRounds = (state.mgRounds ?? 0) - 1;
    state.mgClips = Math.ceil(state.mgRounds / spec.mg.clipSize);
    // The nest gun is the same 30-damage, 110 m weapon the tank MG mirrors; the
    // shared local path keeps infantry, builds and light vehicles consistent.
    this.fireNestRound({
      id: `tank_mg_${state.id}`, kind: 'mgNest', team: state.team,
      // The borrowed nest path hangs its gun at EMPLACEMENT_GUN_HEIGHT; raise
      // the anchor so the cupola MG fires from the tank's actual gun line.
      position: { ...state.position, y: state.position.y + 1.1 },
      yaw, baseYaw: state.yaw,
      hp: 1, ammo: state.mgRounds, stock: 0, gunnerId: ownerId,
    }, pitch, { damage: spec.mg.damage, spread: 0 });
    this.applyJeeps(this.localJeeps);
    return true;
  }

  /** A bot crew aims and fires its own seat: the driver's cannon and the MG
   *  gunner's cupola. Enemies must be inside the seat's traverse arc and range,
   *  so the turret swings rather than firing through the hull. */
  private updateBotTankWeapon(tank: JeepSnapshot, bot: Bot, role: 'driver' | 'passenger'): void {
    const spec = vehicleSpec('tank');
    const weapon = role === 'driver' ? spec.cannon : spec.mg;
    if (!weapon) return;
    const range = role === 'driver' ? BOT_TANK_CANNON_RANGE : spec.mg?.maxRange ?? 0;
    // Pick the nearest enemy that this seat can actually bear on. Choosing the
    // nearest first and then rejecting it meant one enemy behind the hull hid
    // every target ahead: the driver never fired even with the road full of
    // them, while the wider MG kept shooting over the top.
    const half = weapon.arc / 2;
    const aimPoint = (pos: { x: number; y: number; z: number }) =>
      ({ x: pos.x, y: pos.y + 0.8, z: pos.z });
    let aim: { x: number; y: number; z: number } | null = null;
    let best = range;
    for (const other of this.bots) {
      if (other.team === bot.team || other.isDead) continue;
      const dx = other.position.x - tank.position.x;
      const dz = other.position.z - tank.position.z;
      const distance = Math.hypot(dx, dz);
      if (distance > best) continue;
      const heading = Math.atan2(-dx, -dz);
      const offset = Math.atan2(Math.sin(heading - tank.yaw), Math.cos(heading - tank.yaw));
      if (Math.abs(offset) > half) continue;
      best = distance;
      aim = aimPoint(other.position);
    }
    // The human player on the enemy team is a candidate too.
    if (bot.team !== this.playerTeam && !this.player.isDead) {
      const dx = this.player.position.x - tank.position.x;
      const dz = this.player.position.z - tank.position.z;
      const distance = Math.hypot(dx, dz);
      if (distance <= best) {
        const heading = Math.atan2(-dx, -dz);
        const offset = Math.atan2(Math.sin(heading - tank.yaw), Math.cos(heading - tank.yaw));
        if (Math.abs(offset) <= half) aim = aimPoint(this.player.position);
      }
    }
    if (!aim) return;
    const dx = aim.x - tank.position.x;
    const dz = aim.z - tank.position.z;
    const yaw = Math.atan2(-dx, -dz);
    const flat = Math.hypot(dx, dz);
    const pitch = Math.max(weapon.minPitch, Math.min(weapon.maxPitch,
      Math.atan2(aim.y - (tank.position.y + 1.9), flat)));
    if (role === 'driver') { tank.turretYaw = yaw; tank.turretPitch = pitch; }
    else { tank.mgYaw = yaw; tank.mgPitch = pitch; }
    this.fireTankRound(tank, role, yaw, pitch, bot.name);
  }

  /** The same clearance test without infantry: voxels and other vehicles only,
   *  so a stall can tell a wall it must back away from from a bot that will
   *  simply walk on. */
  private localJeepRockClear(position: Position, yaw: number, spec: Footprint, ignoreId: string | null): boolean {
    return vehicleClear(this.world, position, yaw, spec, {
      vehicles: this.localJeeps, structures: this.localEmplacements, ignoreVehicleId: ignoreId,
    });
  }

  private enterLocalJeep(jeep: JeepSnapshot): void {
    const spec = vehicleSpec(jeep.kind);
    if (jeep.wreck || jeep.team !== this.playerTeam) return;
    if (jeep.driverId && jeep.passengerId) return;
    if (this.localSeat()) return;
    if (this.player.carryingFlag) { this.showMessage('Drop the flag before boarding a vehicle'); return; }
    if (Math.hypot(
      this.player.position.x - jeep.position.x,
      this.player.position.y - jeep.position.y,
      this.player.position.z - jeep.position.z,
    ) > spec.enterReach) return;
    const playerId = this.localPlayerKey;
    if (!jeep.driverId) {
      jeep.driverId = playerId;
      jeep.speed = 0;
    } else jeep.passengerId = playerId;
    this.player.position.set(jeep.position.x, jeep.position.y, jeep.position.z);
    this.player.velocity.set(0, 0, 0);
    this.setAiming(false);
    this.applyJeeps(this.localJeeps);
  }

  /** First safe spot to step out, from the same exit ring the server sweeps. */
  private localJeepExitSpot(jeep: JeepSnapshot, driverId: string | null = jeep.driverId): Position | null {
    return vehicleExitSpot(this.world, jeep, this.localVehicleBodies(jeep.id, driverId));
  }

  private exitLocalJeep(): void {
    const found = this.localSeat();
    if (!found) return;
    const { jeep, seat } = found;
    const spot = this.localJeepExitSpot(jeep);
    if (seat === 'driver') {
      jeep.driverId = null;
      jeep.speed = 0;
      // The bot riding along gets out too: nobody is left in a driverless jeep.
      const passenger = jeep.passengerId ? this.bots.find(bot => bot.name === jeep.passengerId) : undefined;
      jeep.passengerId = null;
      if (passenger) {
        const passengerSpot = this.localJeepExitSpot(jeep, passenger.name);
        passenger.mesh.visible = true;
        if (passengerSpot) passenger.position.set(passengerSpot.x, passengerSpot.y, passengerSpot.z);
        passenger.mesh.position.copy(passenger.position);
      }
    } else jeep.passengerId = null;
    this.drivingJeepId = null;
    this.ridingJeepId = null;
    this.setAiming(false);
    this.player.clearKeys();
    this.weaponContainer.visible = !this.isSpectating;
    if (spot) this.player.position.set(spot.x, spot.y, spot.z);
    this.player.velocity.set(0, 0, 0);
    this.applyJeeps(this.localJeeps);
  }

  /** One physics step for a local jeep, shared by the player and the bots so
   *  both handle with the server's numbers. */
  private stepLocalJeep(jeep: JeepSnapshot, dt: number, throttle: number, steering: number, brake: boolean): boolean {
    const step = Math.min(dt, 0.05);
    const spec = vehicleSpec(jeep.kind);
    const targetSpeed = brake ? 0 : throttle * (throttle < 0 ? spec.reverseSpeed : spec.topSpeed);
    jeep.speed += Math.max(-spec.acceleration * step, Math.min(spec.acceleration * step, targetSpeed - jeep.speed));
    const turn = steering * Math.min(Math.abs(jeep.speed) / spec.fullTurnSpeed, 1) * (jeep.speed < 0 ? -1 : 1) * spec.turnRate * step;
    const yaw = jeep.yaw + turn;
    const x = jeep.position.x - Math.sin(yaw) * jeep.speed * step;
    const z = jeep.position.z - Math.cos(yaw) * jeep.speed * step;
    const y = this.localJeepGround({ x, y: jeep.position.y, z }, yaw, spec);
    if (y === null || !this.localJeepClear({ x, y, z }, yaw, spec, jeep.id, jeep.driverId, jeep.passengerId ? [jeep.passengerId] : [])) {
      // A wall or a drop stops the jeep instead of letting it slide through.
      // The yaw is only kept with a move that happened, as on the server: turning
      // a blocked jeep swings its long body into whatever is beside it, and that
      // is how a jeep wedged itself against a single block and could never move.
      jeep.speed = 0;
      return false;
    }
    jeep.yaw = yaw;
    jeep.position = { x, y, z };
    return true;
  }

  /** Everything the offline vehicles need each frame: the player's jeep, the
   *  bots' errands, and the mesh sync. */
  private updateLocalVehicles(dt: number): void {
    this.localTime += dt;
    let wreckRemoved = false;
    for (const jeep of [...this.localJeeps]) {
      if (!jeep.wreck) continue;
      const key = `jeep:${jeep.id}`;
      if (this.localTime < (this.localWreckExpiry.get(key) ?? Infinity)) continue;
      this.localJeeps = this.localJeeps.filter(v => v.id !== jeep.id);
      this.localWreckExpiry.delete(key);
      this.localJeepIdleAt.delete(jeep.id);
      wreckRemoved = true;
    }
    // Offline parity with the server: an empty jeep nobody has touched for five
    // minutes is removed. Structures never idle out — an unmanned nest is a
    // defensive build, not litter.
    let idleRemoved = false;
    for (const jeep of [...this.localJeeps]) {
      if (jeep.wreck) { jeep.idleRemaining = null; continue; }
      if (jeep.driverId || jeep.passengerId) {
        this.localJeepIdleAt.set(jeep.id, this.localTime);
        jeep.idleRemaining = null;
        continue;
      }
      const idleAt = this.localJeepIdleAt.get(jeep.id);
      if (idleAt === undefined) {
        this.localJeepIdleAt.set(jeep.id, this.localTime);
        jeep.idleRemaining = JEEP_IDLE_LIFETIME_SECONDS;
        continue;
      }
      // The client mirrors the clock the server broadcasts, so the pre-scuttle
      // warning and its hiss work offline from the same field.
      jeep.idleRemaining = Math.max(0, JEEP_IDLE_LIFETIME_SECONDS - (this.localTime - idleAt));
      if (this.localTime - idleAt < JEEP_IDLE_LIFETIME_SECONDS) continue;
      // Online parity: the leftovers explode in place and burn as a wreck; the
      // wreck timer above tows the husk away once its time is up.
      jeep.wreck = true;
      jeep.speed = 0;
      jeep.idleRemaining = null;
      this.markLocalJeepWreck(jeep);
      this.localJeepIdleAt.delete(jeep.id);
      this.spawnBlast(jeep.position, JEEP_SCUTTLE_BLAST_RADIUS);
      const { distance, pan } = this.soundsAt(jeep.position);
      this.sounds.collapseAt(distance, pan);
      idleRemoved = true;
    }
    if (wreckRemoved || idleRemoved) this.applyJeeps(this.localJeeps);
    if (this.localJeepIdleAt.size > 0) {
      const live = new Set(this.localJeeps.map(v => v.id));
      for (const id of this.localJeepIdleAt.keys()) if (!live.has(id)) this.localJeepIdleAt.delete(id);
    }
    const seat = this.localSeat();
    if (seat && seat.seat === 'driver') {
      const jeep = seat.jeep;
      if (this.player.isDead || this.isSpectating) {
        // Dying or spectating at the wheel leaves the jeep parked instead of
        // pinning the respawned player back into it, like the server's exit.
        jeep.driverId = null;
        jeep.speed = 0;
        this.player.clearKeys();
      } else {
        if (jeep.kind === 'tank') this.localTankAim(jeep, 'driver');
        const throttle = (this.player.hasKey('KeyW') ? 1 : 0) - (this.player.hasKey('KeyS') ? 1 : 0);
        const steering = (this.player.hasKey('KeyA') ? 1 : 0) - (this.player.hasKey('KeyD') ? 1 : 0);
        this.stepLocalJeep(jeep, dt, throttle, steering, this.jeepBrake);
        this.player.position.set(jeep.position.x, jeep.position.y, jeep.position.z);
        this.player.velocity.set(0, 0, 0);
      }
    } else if (seat && seat.seat === 'passenger') {
      const jeep = seat.jeep;
      if (this.player.isDead || this.isSpectating) jeep.passengerId = null;
      else {
        if (jeep.kind === 'tank') this.localTankAim(jeep, 'passenger');
        this.player.position.set(jeep.position.x, jeep.position.y, jeep.position.z);
        this.player.velocity.set(0, 0, 0);
      }
    }
    this.updateLocalBotPassengers();
    this.localJeepSync += dt;
    if (this.localJeepSync >= 0.1) {
      this.localJeepSync = 0;
      this.assignBotJeepMissions();
      this.assignBotTankMissions();
      this.applyJeeps(this.localJeeps);
    }
  }

  /** A passing team jeep with a free second seat picks up foot bots, and while
   *  they ride their bodies are pinned to it like the server's passengers. */
  private updateLocalBotPassengers(): void {
    for (const jeep of this.localJeeps) {
      // Bots crew jeeps, not tanks, in this pass.
      if (jeep.kind !== 'jeep') continue;
      if (jeep.passengerId && !jeep.driverId) { this.releaseLocalBotPassenger(jeep); continue; }
      const passenger = jeep.passengerId ? this.bots.find(bot => bot.name === jeep.passengerId) : undefined;
      if (passenger) {
        if (passenger.isDead || jeep.wreck) { jeep.passengerId = null; passenger.mesh.visible = true; continue; }
        passenger.position.set(jeep.position.x, jeep.position.y, jeep.position.z);
        passenger.mesh.position.copy(passenger.position);
      }
      if (jeep.wreck || !jeep.driverId || jeep.passengerId) continue;
      const spec = vehicleSpec(jeep.kind);
      const rider = this.bots.find(bot => bot.team === jeep.team && !bot.isDead && !bot.carryingFlag &&
        bot.name !== jeep.driverId && !this.localJeeps.some(v => v.passengerId === bot.name || v.driverId === bot.name) &&
        Math.hypot(bot.position.x - jeep.position.x, bot.position.y - jeep.position.y, bot.position.z - jeep.position.z) <= spec.enterReach - 0.4);
      if (rider) {
        jeep.passengerId = rider.name;
        rider.position.set(jeep.position.x, jeep.position.y, jeep.position.z);
        rider.mesh.position.copy(rider.position);
        rider.mesh.visible = false;
      }
    }
  }

  // ---------------- Offline Beta emplacements --------------
  // Online, the bench, the ghost verdict and every build rule live on the
  // server. Beta runs the same loop here: craft at the bench, place the ghost,
  // man the build, fire it, and resupply from a crate.

  /** Per-frame work for offline builds: swing the manned gun with the look
   *  direction inside its arc, and step every shell in the air. */
  private updateLocalEmplacements(dt: number): void {
    let wreckRemoved = false;
    for (const emplacement of [...this.localEmplacements]) {
      if (!emplacement.wreck) continue;
      const key = `build:${emplacement.id}`;
      if (this.localTime < (this.localWreckExpiry.get(key) ?? Infinity)) continue;
      // Its gunner was put out when the build was wrecked; only the husk is left.
      this.localEmplacements = this.localEmplacements.filter(e => e.id !== emplacement.id);
      this.localEmplacementFireAt.delete(emplacement.id);
      this.localWreckExpiry.delete(key);
      wreckRemoved = true;
    }
    if (wreckRemoved) this.applyEmplacements(this.localEmplacements);
    // A seat lasts only as long as the gunner holds it. A bot that dies or is
    // pulled away elsewhere can leave its name on a nest, and because an
    // occupied seat refuses every mount, that nest would stay unmannable for
    // the rest of the round. The player's own seat belongs to the mount block
    // below, not to this sweep.
    for (const emplacement of this.localEmplacements) {
      const gunner = emplacement.gunnerId;
      if (emplacement.wreck || !gunner || gunner === this.localPlayerId) continue;
      const bot = this.bots.find(candidate => candidate.name === gunner);
      if (!bot || bot.isDead || bot.nestId !== emplacement.id) this.clearNestSeat(emplacement);
    }
    if (this.mountedEmplacementId) {
      const nest = this.localEmplacements.find(e => e.id === this.mountedEmplacementId);
      const spec = nest ? emplacementSpec(nest.kind) : undefined;
      if (this.player.isDead || this.isSpectating || !nest || !spec || nest.wreck) {
        this.dismountLocalEmplacement(true);
      } else {
        const half = spec.arc / 2;
        const offset = Math.atan2(Math.sin(this.player.yaw - nest.baseYaw), Math.cos(this.player.yaw - nest.baseYaw));
        const yaw = Math.abs(offset) > half ? nest.baseYaw + Math.sign(offset) * half : this.player.yaw;
        if (Math.abs(yaw - nest.yaw) > 0.01) {
          nest.yaw = yaw;
          this.applyEmplacements(this.localEmplacements);
        }
      }
    }
    this.updateLocalShells(dt);
  }

  /** Place a build offline, judged by the server's rules. The slot's crafted
   *  blueprint is the deployment right; it is spent only on a clean placement. */
  private placeLocalEmplacement(kind: EmplacementKind, position: Position, yaw: number, slot: number): void {
    if (this.player.isDead || this.drivingJeepId) return;
    if (this.craftedSlots[slot] !== kind) { this.showBenchMessage('No blueprint in that slot'); return; }
    const verdict = this.localEmplacementSpot(kind, position, yaw);
    if (!verdict.ok) { this.showBenchMessage(verdict.reason); return; }
    this.craftedSlots[slot] = null;
    const snapshot: EmplacementSnapshot = {
      id: `local_emp_${++this.localEmplacementSeq}`,
      kind,
      team: this.playerTeam,
      position: verdict.spot,
      yaw: verdict.rotation,
      baseYaw: verdict.rotation,
      hp: verdict.spec.maxHp,
      ammo: verdict.spec.ammo,
      stock: 0,
      gunnerId: null,
      wreck: false,
    };
    this.localEmplacements.push(snapshot);
    if (kind === 'ammoCache') {
      const rearmed = this.rearmLocalTeamGuns(this.playerTeam, snapshot.position);
      this.showMessage(rearmed > 0
        ? `📦 Ammo cache resupplied ${rearmed} structure${rearmed === 1 ? '' : 's'}`
        : '📦 Ammo cache placed — no friendly guns in range');
    }
    this.applyEmplacements(this.localEmplacements);
    this.cancelBlueprint();
    // Slot numbers are the HUD keys (5/6/7), never the 0-based array index.
    this.showMessage(`🏗️ ${kind} placed · slot ${slot + 5} spent`);
  }

  /** Offline mirror of the server's cache: refill each friendly gun within
   *  AMMO_CACHE_RADIUS to its belt cap and report how many took rounds. */
  private rearmLocalTeamGuns(team: Team, at: Position): number {
    let rearmed = 0;
    for (const other of this.localEmplacements) {
      if (other.wreck || other.team !== team) continue;
      if (!MANNED_EMPLACEMENTS.includes(other.kind)) continue;
      if (Math.hypot(other.position.x - at.x, other.position.z - at.z) > AMMO_CACHE_RADIUS) continue;
      const cap = emplacementAmmoCap(other.kind);
      if (other.ammo >= cap) continue;
      other.ammo = cap;
      rearmed++;
    }
    return rearmed;
  }

  /** Offline mirror of the server's HQ trickle. Fractions accumulate per team so
   *  a slow rate still pays whole blocks. */
  private updateLocalWorkshopIncome(dt: number): void {
    if (!this.workshops) return;
    for (const team of ['red', 'blue'] as const) {
      const workshop = this.workshops[team];
      if (workshop.stock >= workshop.capacity) {
        this.localTrickle[team] = 0;
        continue;
      }
      this.localTrickle[team] += WORKSHOP_TRICKLE_PER_SECOND * dt;
      const blocks = Math.floor(this.localTrickle[team]);
      if (blocks <= 0) continue;
      this.localTrickle[team] -= blocks;
      this.refundLocalWorkshop(team, blocks);
    }
  }

  /** Put blocks back into a team's local workshop, capped like the server's
   *  refund so a full stockpile never overflows. Returns what actually fit. */
  private refundLocalWorkshop(team: Team, amount: number): number {
    if (!this.workshops) return 0;
    const workshop = this.workshops[team];
    const refund = Math.min(amount, Math.max(0, workshop.capacity - workshop.stock));
    if (refund <= 0) return 0;
    workshop.stock += refund;
    return refund;
  }

  /** Offline stand-in for the server's workshop miners. Two bots a side (one on
   *  a small roster) walk to natural ground near the shop, dig a 12-block carry
   *  with the same pickaxe rules a player uses, and bank it until the stock is
   *  back at the server's 110-block watermark. That trip is the income nests,
   *  crates and jeeps need above the HQ trickle, which stops at 80. */
  private assignBotLogisticsTasks(): void {
    if (!this.workshops || this.roundPhase !== 'live') return;
    for (const team of ['blue', 'red'] as const) {
      if (this.workshops[team].stock >= this.logisticsWatermark(team)) continue;
      const active = [...this.botLogistics.keys()]
        .filter(name => this.bots.find(bot => bot.name === name)?.team === team).length;
      if (active >= BOT_LOGISTICS_PER_TEAM) continue;
      const candidate = this.bots.find(bot => bot.team === team && bot.logistics && !bot.isDead &&
        !bot.carryingFlag && !bot.nestId && !this.botJeepMissions.has(bot.name) && !this.botLogistics.has(bot.name));
      if (!candidate) continue;
      // Dev Mode's bots spawn holding a build stack: bank that before digging.
      const phase: 'bank' | 'gather' = this.devMode && candidate.inventoryBlocks > 0 ? 'bank' : 'gather';
      this.botLogistics.set(candidate.name, { phase, target: null, nextMineAt: 0, carried: 0, mined: new Set() });
    }
  }

  /** How full the offline engineers keep the shop. The tank's 120-block price
   *  while the shop's turn is actually saving for one: the usual 110 would
   *  never fund a tank, and mining that high on every other turn would make the
   *  nest and the jeeps wait for nothing. */
  private logisticsWatermark(team: Team): number {
    const saving = Boolean(this.tankWanted?.(team));
    return saving ? Math.max(BOT_LOGISTICS_MIN_STOCK, vehicleSpec('tank').cost) : BOT_LOGISTICS_MIN_STOCK;
  }

  /** A bot whose own building stack is low draws from the workshop surplus
   *  above the stock the shop keeps for its next purchase. This is what lets
   *  the squad keep raising positions when the workshop holds spare blocks. */
  private botDrawsWorkshopBlocks(bot: Bot): void {
    if (!this.workshops || bot.inventoryBlocks > bot.blockBudget / 2) return;
    const surplus = this.workshops[bot.team].stock - this.logisticsWatermark(bot.team);
    if (surplus <= 0) return;
    const take = Math.min(bot.blockBudget - bot.inventoryBlocks, surplus);
    if (take <= 0) return;
    this.workshops[bot.team].stock -= take;
    bot.inventoryBlocks += take;
  }

  /** Send an attacker a side to top up a dry cannon or mortar on its way out.
   *  A gun that ran out is dead hardware until somebody loads a pack, and its
   *  crew has usually stepped out already, so the job goes to a body heading the
   *  same way instead of dragging the gunner back. */
  private assignBotGunSupply(): void {
    if (!this.workshops || this.roundPhase !== 'live') return;
    const claimed = new Set([...this.botGunSupply.values()].map((errand) => errand.gunId));
    for (const team of ['blue', 'red'] as const) {
      if (this.workshops[team].stock < SHELL_PACK_COST) continue;
      const gun = this.localEmplacements.find((entry) => !entry.wreck && entry.team === team
        && !claimed.has(entry.id) && gunWantsShellPack(entry.kind, entry.ammo));
      if (!gun) continue;
      let runner: Bot | null = null;
      let best = GUN_SUPPLY_RADIUS;
      for (const bot of this.bots) {
        if (bot.team !== team || bot.isDead || bot.carryingFlag || bot.tunnelRat || bot.nestId) continue;
        // A defender or a field engineer stays on the line: its post or its
        // work plan owns the body. Gun crew and runners fetch the packs.
        if (bot.role === 'defender' || bot.work || bot.job === 'foxhole') continue;
        if (bot.isBuilding || bot.isDigging) continue;
        if (bot.tacticalState === 'building' || bot.tacticalState === 'digging') continue;
        if (this.botFlagRunOwnsBody(bot)) continue;
        if (bot.supplyCooldown > 0) continue;
        if (this.botJeepMissions.has(bot.name) || this.botLogistics.has(bot.name)
          || this.botGunSupply.has(bot.name)) continue;
        const distance = Math.hypot(bot.position.x - gun.position.x, bot.position.z - gun.position.z);
        if (distance > best) continue;
        best = distance;
        runner = bot;
      }
      if (!runner) continue;
      this.botGunSupply.set(runner.name, { gunId: gun.id, startedAt: this.localTime });
      this.updateBotNameTag(runner, '🐚 RUNNING SHELLS', '#ffd166');
    }
  }

  /** A shell-pack run: walk to the gun, load one pack out of team stock, then
   *  hand the body back to the squad AI. It waits out a firefight and gives the
   *  errand up when the gun is gone, full, or the walk has taken too long. */
  private updateBotGunSupply(bot: Bot, dt: number): boolean {
    const errand = this.botGunSupply.get(bot.name);
    if (!errand) return false;
    const drop = () => {
      this.botGunSupply.delete(bot.name);
      bot.supplyCooldown = GUN_SUPPLY_COOLDOWN_SECONDS;
    };
    if (bot.isDead || bot.carryingFlag) { drop(); return false; }
    const gun = this.localEmplacements.find((entry) => entry.id === errand.gunId);
    if (!gun || gun.wreck || gun.team !== bot.team || !gunWantsShellPack(gun.kind, gun.ammo)) {
      drop();
      return false;
    }
    if (this.localTime - errand.startedAt > GUN_SUPPLY_ERRAND_SECONDS) { drop(); return false; }
    // A fight in front of the bot is the fight; the walk resumes after it.
    const pressed = this.bots.some((other) => !other.isDead && other.team !== bot.team
      && Math.hypot(other.position.x - bot.position.x, other.position.z - bot.position.z) < GUN_SUPPLY_FIGHT_RANGE);
    if (pressed) return false;

    const distance = Math.hypot(gun.position.x - bot.position.x, gun.position.z - bot.position.z);
    if (distance > EMPLACEMENT_USE_REACH - 0.5) {
      this.updateBotNameTag(bot, '🐚 RUNNING SHELLS', '#ffd166');
      // A refused step hands the frame back to the normal AI and the escape
      // probe, instead of holding the errand until its timeout while stuck.
      if (!this.walkBotToward(bot, gun.position.x, gun.position.z, BOT_GUN_SUPPLY_SPEED, dt)) return false;
      return true;
    }
    const loaded = this.botLoadsShellPack(gun);
    drop();
    this.updateBotNameTag(bot, loaded ? '🐚 SHELLS LOADED' : '🚩 RUSHING FLAG', loaded ? '#ffd166' : '#ffd700');
    return true;
  }

  /** One miner's turn: dig a natural block, walk the carry home, bank it. Like a
   *  jeep errand it owns the frame, and it gives the trip up when the enemy is
   *  close or the shop no longer needs blocks. */
  private updateBotLogistics(bot: Bot, dt: number): boolean {
    const task = this.botLogistics.get(bot.name);
    if (!task) return false;
    if (!this.workshops || this.roundPhase !== 'live' || bot.carryingFlag) {
      this.botLogistics.delete(bot.name);
      return false;
    }
    if (bot.isDead) { this.botLogistics.delete(bot.name); return false; }
    // A gun seat owns the body; the carry waits until the bot steps out.
    if (bot.nestId) return false;
    const workshop = this.workshops[bot.team];
    const threat = this.bots.some(other => !other.isDead && other.team !== bot.team &&
      Math.hypot(other.position.x - bot.position.x, other.position.z - bot.position.z) < 18) ||
      (this.playerTeam !== bot.team && !this.player.isDead &&
        Math.hypot(this.player.position.x - bot.position.x, this.player.position.z - bot.position.z) < 18);
    if (threat) {
      if (task.carried > 0) { task.phase = 'return'; task.target = { ...workshop.position }; }
      else { this.botLogistics.delete(bot.name); return false; }
    }
    if (task.carried === 0 && workshop.stock >= this.logisticsWatermark(bot.team)) {
      this.botLogistics.delete(bot.name);
      return false;
    }
    if (task.phase === 'bank') {
      // Only what the shop is actually short of: the rest of the spawn stack
      // stays in the bot's hands for its own fighting positions.
      const spare = Math.min(
        bot.inventoryBlocks,
        this.logisticsWatermark(bot.team) - workshop.stock,
        Math.max(0, workshop.capacity - workshop.stock),
      );
      if (spare <= 0) {
        task.phase = 'gather';
        task.target = null;
        return true;
      }
      if (Math.hypot(bot.position.x - workshop.position.x, bot.position.z - workshop.position.z) > WORKSHOP_REACH) {
        this.walkBotToward(bot, workshop.position.x, workshop.position.z, 6.2, dt);
        return true;
      }
      bot.inventoryBlocks -= spare;
      workshop.stock += spare;
      task.phase = 'gather';
      task.target = null;
      return true;
    }

    if (task.carried >= BOT_LOGISTICS_CAPACITY ||
      (task.carried > 0 && workshop.stock >= this.logisticsWatermark(bot.team))) {
      task.phase = 'return';
      task.target = { ...workshop.position };
    }

    if (task.phase === 'return') {
      if (Math.hypot(bot.position.x - workshop.position.x, bot.position.z - workshop.position.z) > WORKSHOP_REACH) {
        this.walkBotToward(bot, workshop.position.x, workshop.position.z, 6.2, dt);
        return true;
      }
      const deposited = this.refundLocalWorkshop(bot.team, task.carried);
      task.carried -= deposited;
      if (task.carried === 0 || deposited === 0) this.botLogistics.delete(bot.name);
      return true;
    }

    if (!task.target) {
      // The server's natural-terrain rule: the top solid cell of a column within
      // 8 m, never a placed block and never the protected garage pad.
      const bx = Math.round(bot.position.x), bz = Math.round(bot.position.z);
      let best: { x: number; y: number; z: number } | null = null;
      let bestDistance = Infinity;
      for (let dx = -BOT_LOGISTICS_MINE_RADIUS; dx <= BOT_LOGISTICS_MINE_RADIUS; dx++) {
        for (let dz = -BOT_LOGISTICS_MINE_RADIUS; dz <= BOT_LOGISTICS_MINE_RADIUS; dz++) {
          if (Math.hypot(dx, dz) > BOT_LOGISTICS_MINE_RADIUS) continue;
          // Never the column the miner stands on: mining it dropped the bot into
          // a 12-block shaft it could not walk out of. And one cell per column
          // per trip keeps the dig a surface scrape, not a pit.
          if (dx === 0 && dz === 0) continue;
          const x = bx + dx, z = bz + dz;
          if (isWorkshopProtectedCell(x, z) || task.mined.has(`${x},${z}`)
            || this.botSkimmedColumns.has(`${x},${z}`)) continue;
          // The client's ground height is the half-block top face (7.5), so the
          // cell holding the surface block is its floor — not floor - 1, which
          // is the empty cell above it and made every trip find no target.
          const y = Math.floor(this.world.getGroundHeight(x, z));
          const voxel = this.world.getVoxel(x, y, z);
          if (!voxel || voxel.type === VOXEL_AIR || voxel.type === VOXEL_BUILT) continue;
          const distance = Math.hypot(x - bot.position.x, z - bot.position.z);
          if (distance < bestDistance) { best = { x, y, z }; bestDistance = distance; }
        }
      }
      if (!best) { this.botLogistics.delete(bot.name); return false; }
      task.target = best;
    }

    const target = task.target;
    if (Math.hypot(target.x - bot.position.x, target.z - bot.position.z) > 2.8) {
      this.walkBotToward(bot, target.x, target.z, 5.2, dt);
      return true;
    }
    bot.mesh.rotation.y = Math.atan2(-(target.x - bot.position.x), -(target.z - bot.position.z));
    if (this.localTime < task.nextMineAt) return true;
    const voxel = this.world.getVoxel(target.x, target.y, target.z);
    if (!voxel || voxel.type === VOXEL_BUILT || voxel.type === VOXEL_AIR) { task.target = null; return true; }
    // The player's own pickaxe path, block for block: dig the cell without a
    // chip, then let anything it was holding up fall.
    const result = this.world.damageVoxel(target.x, target.y, target.z, TOOLS.pickaxe.damage, false);
    task.nextMineAt = this.localTime + TOOLS.pickaxe.cooldown;
    if (result.destroyed) {
      this.world.collapseDisconnected(target.x, target.y, target.z);
      task.carried += 1;
      task.mined.add(`${target.x},${target.z}`);
      this.botSkimmedColumns.add(`${target.x},${target.z}`);
      task.target = null;
    }
    return true;
  }

  /** A build being taken apart with X: which one, and how long it still needs.
   *  The HUD bar reads from here, and the same five seconds are the server's own
   *  timer, so the build drops as the bar fills. */
  private dismantling: { id: string; endsAt: number; label: string } | null = null;
  /** X is down: dismantling is hands-on work, so letting go resets the bar. */
  private dismantleKeyHeld = false;
  /** Last time the hold was sent to the server, so an online dismantle keeps
   *  its timer alive without a message every frame. */
  private lastDismantleHoldAt = 0;

  /** X: begin the teardown. A second press on the same build is ignored so the
   *  bar cannot be restarted into an instant removal. */
  private startDismantle(id: string): void {
    this.lastDismantleHoldAt = performance.now();
    if (this.dismantling?.id === id) return;
    const snapshot = this.emplacedSnapshots.get(id);
    if (!snapshot || snapshot.wreck) return;
    this.dismantling = {
      id,
      // Wall clock, not accumulated frames: the server drops the build at five
      // real seconds, so a slow client's bar must not still be filling then.
      endsAt: performance.now() + EMPLACEMENT_DISMANTLE_SECONDS * 1000,
      label: snapshot.kind === 'mgNest' ? 'MG nest' : snapshot.kind,
    };
  }

  /** Advance the teardown. Offline the build comes down here; online the server
   *  removes it on the same five seconds and pays the refund, so the client only
   *  owns the bar and the cancel rules. */
  private updateDismantle(): void {
    const pending = this.dismantling;
    if (!pending) return;
    // X has to stay down for the whole five seconds. Releasing it throws the
    // progress away: the player must press X again to start over.
    const now = performance.now();
    if (!this.dismantleKeyHeld) {
      this.cancelDismantle();
      return;
    }
    // Online the server owns the timer, so the hold has to be kept alive there
    // too; a gap of more than the shared grace resets it on that side. Send for
    // the build being worked on, not whatever `dismantleCandidate()` picks now:
    // with two builds in reach the nearest one can change underfoot (a step, a
    // wreck landing closer), and re-deriving it stopped the refresh and made a
    // held teardown silently restart.
    if (this.gameMode === 'online' && now - this.lastDismantleHoldAt > 150) {
      this.networkClient?.send({ type: 'dismantleEmplacement', emplacementId: pending.id });
      this.lastDismantleHoldAt = now;
    }
    const snapshot = this.emplacedSnapshots.get(pending.id);
    const lost = !snapshot || snapshot.wreck || snapshot.team !== this.playerTeam
      || this.player.isDead || this.isSpectating || this.drivingJeepId || this.ridingJeepId
      || Boolean(this.mountedEmplacementId);
    if (lost) { this.dismantling = null; return; }
    if (distanceSquared(this.player.position, snapshot.position) > EMPLACEMENT_USE_REACH * EMPLACEMENT_USE_REACH) {
      this.dismantling = null;
      // Online the server says the same thing a beat later; one toast is enough.
      if (this.gameMode !== 'online') this.showMessage('Step back to the build to dismantle it');
      return;
    }
    if (performance.now() < pending.endsAt) return;
    this.dismantling = null;
    if (this.gameMode === 'online') return;
    this.dismantleLocalEmplacement(pending.id);
  }

  /** X released or the work invalidated: drop the bar and tell the server, so
   *  a quick re-press starts a fresh five seconds instead of resuming. */
  private cancelDismantle(): void {
    if (!this.dismantling) return;
    this.dismantling = null;
    if (this.gameMode === 'online') this.networkClient?.send({ type: 'cancelDismantle' });
  }

  /** X offline: the server's dismantle, run here. Every rule — own team, in
   *  reach, not a wreck — is already applied by `dismantleCandidate`, the same
   *  test the HUD hint uses, so this only has to pay out and remove. The refund
   *  is the shared one, less the rounds a gun has fired and anything a crate
   *  still holds. */
  private dismantleLocalEmplacement(id: string): void {
    const emplacement = this.localEmplacements.find(e => e.id === id);
    if (!emplacement) return;

    // A crewed build comes down too: the gunner steps out the way a wrecked
    // nest puts them out, so a bot parked on it cannot make it permanent. A
    // bot's body is pinned to the seat while it mans the gun, so it has to be
    // moved beside the build before the build goes, or the crew would be left
    // standing inside thin air where the nest used to be.
    const botGunner = emplacement.gunnerId ? this.bots.find(b => b.name === emplacement.gunnerId) : undefined;
    if (botGunner) this.releaseBotNest(botGunner, true);

    const refund = this.refundLocalWorkshop(
      emplacement.team,
      emplacementDismantleRefund(EMPLACEMENTS[emplacement.kind], emplacement.ammo, emplacement.stock, emplacement.hp),
    );
    this.localEmplacements = this.localEmplacements.filter(e => e.id !== id);
    this.localEmplacementFireAt.delete(id);
    this.applyEmplacements(this.localEmplacements);
    const label = emplacement.kind === 'mgNest' ? 'MG nest' : emplacement.kind;
    this.showMessage(refund > 0 ? `Dismantled ${label} (+${refund} blocks)` : `Dismantled ${label} (workshop full)`);
  }

  /** X offline: the server's scuttle, run here. `dismantleCandidate` has already
   *  applied the rules, so the hull just leaves the map and its full cost goes
   *  back to the workshop, capped like a dismantled build. A bot crew is put out
   *  through the same safe exit a wreck uses, so a bot-driven jeep cannot make
   *  it permanent. */
  private scuttleLocalJeep(id: string): void {
    const jeep = this.localJeeps.find(vehicle => vehicle.id === id);
    if (!jeep) return;
    const refund = this.refundLocalWorkshop(jeep.team, vehicleSpec(jeep.kind).cost);
    // The driver's release puts the passenger out too, and ends the errand so
    // the bot walks back to the fight instead of driving a ghost.
    this.releaseLocalJeepCrew(jeep);
    this.localJeeps = this.localJeeps.filter(vehicle => vehicle.id !== id);
    this.applyJeeps(this.localJeeps);
    const label = jeep.kind === 'tank' ? 'tank' : 'jeep';
    this.showMessage(refund > 0 ? `Scuttled ${label} (+${refund} blocks)` : `Scuttled ${label} (workshop full)`);
  }

  /** The server's spot rules, mirrored: map bounds, base and pad clearance,
   *  solid flat ground, separation from other builds, and the team limit. */
  private localEmplacementSpot(
    kind: EmplacementKind, position: Position, yaw: number, team: Team = this.playerTeam,
  ): { ok: true; spec: EmplacementSpec; spot: Position; rotation: number } | { ok: false; reason: string } {
    const spec = emplacementSpec(kind);
    if (!spec) return { ok: false, reason: 'Unknown blueprint' };
    if (spec.kind === 'ammoCache' && !this.betaRules) return { ok: false, reason: 'Unknown blueprint' };
    const extent = Math.hypot(spec.halfWidth, spec.halfLength);
    if (Math.abs(position.x) > WORLD_HALF - extent - 1 || Math.abs(position.z) > WORLD_HALF - extent - 1) {
      return { ok: false, reason: 'Outside the map' };
    }
    const ownFlag = team === 'blue' ? BLUE_FLAG_POS : RED_FLAG_POS;
    const enemyFlag = team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    if (Math.hypot(position.x - enemyFlag.x, position.z - enemyFlag.z) < LOCAL_EMPLACEMENT_ENEMY_BASE_RING) {
      return { ok: false, reason: 'Too close to the enemy base' };
    }
    if (Math.hypot(position.x - ownFlag.x, position.z - ownFlag.z) < LOCAL_EMPLACEMENT_OWN_FLAG_CLEARANCE) {
      return { ok: false, reason: 'Too close to your flag stand' };
    }
    const workshop = this.workshops?.[team].position;
    if (workshop && Math.hypot(position.x - workshop.x, position.z - workshop.z) < LOCAL_EMPLACEMENT_WORKSHOP_CLEARANCE) {
      return { ok: false, reason: 'Keep the workshop pad clear' };
    }

    const rotation = Number.isFinite(yaw) ? yaw : 0;
    const ground = this.world.getGroundHeight(position.x, position.z);
    const spot = { x: position.x, y: ground, z: position.z };
    if (!this.localFootprintClear(spot.x, ground, spot.z, rotation, spec)) return { ok: false, reason: 'Needs flat, clear ground' };

    const padded = { ...spec, halfWidth: spec.halfWidth + LOCAL_EMPLACEMENT_SEPARATION, halfLength: spec.halfLength + LOCAL_EMPLACEMENT_SEPARATION };
    for (const other of this.localEmplacements) {
      if (other.wreck) continue;
      const otherSpec = emplacementSpec(other.kind) ?? spec;
      if (Math.abs(other.position.y - ground) >= (spec.height + otherSpec.height) / 2) continue;
      if (localRectsOverlap(spot.x, spot.z, rotation, padded, other.position.x, other.position.z, other.baseYaw, otherSpec)) {
        return { ok: false, reason: 'Too close to another emplacement' };
      }
    }

    const built = this.localEmplacements.filter(e => !e.wreck && e.team === team && e.kind === kind).length;
    const limit = this.customEmplacementLimit(spec.kind);
    // The red ghost names the same count the bench refuses with, so "the slots
    // are full" always says how full and what frees one.
    if (built >= limit) return { ok: false, reason: emplacementLimitNote(spec.kind, built, limit) };
    return { ok: true, spec, spot, rotation };
  }

  /** Every corner of the footprint needs level ground and clear air up to the
   *  build's full height, and no jeep may be parked inside it. */
  private localFootprintClear(x: number, y: number, z: number, yaw: number, spec: EmplacementSpec): boolean {
    const forwardX = -Math.sin(yaw), forwardZ = -Math.cos(yaw);
    const rightX = -forwardZ, rightZ = forwardX;
    const samples: Array<[number, number]> = [
      [0, 0], [spec.halfLength, 0], [-spec.halfLength, 0], [0, spec.halfWidth], [0, -spec.halfWidth],
      [spec.halfLength, spec.halfWidth], [spec.halfLength, -spec.halfWidth],
      [-spec.halfLength, spec.halfWidth], [-spec.halfLength, -spec.halfWidth],
    ];
    for (const [forward, side] of samples) {
      const px = x + forwardX * forward + rightX * side;
      const pz = z + forwardZ * forward + rightZ * side;
      if (Math.abs(px) > WORLD_HALF - 1 || Math.abs(pz) > WORLD_HALF - 1) return false;
      const ground = this.world.getGroundHeight(px, pz);
      if (Math.abs(ground - y) > 1) return false;
      for (let up = 0.5; up < spec.height + 0.5; up += 0.5) {
        if (this.world.isSolid(Math.round(px), Math.round(ground + up), Math.round(pz))) return false;
      }
    }
    const radius = Math.hypot(spec.halfWidth, spec.halfLength) + Math.hypot(1.3, 2);
    return !this.localJeeps.some(jeep => !jeep.wreck &&
      Math.abs(jeep.position.y - y) < 2 && Math.hypot(jeep.position.x - x, jeep.position.z - z) < radius);
  }

  /** Craft one blueprint from the bench menu, paying the workshop stock. */
  private craftLocalBlueprint(kind: EmplacementKind, slot: number): void {
    if (this.player.isDead || this.drivingJeepId) { this.showBenchMessage('Cannot craft right now'); return; }
    const spec = emplacementSpec(kind);
    if (!spec) { this.showBenchMessage('That is not a real blueprint'); return; }
    if (spec.kind === 'ammoCache' && !this.betaRules) { this.showBenchMessage('That is not a real blueprint'); return; }
    const bench = this.workshops ? benchPosition(this.workshops[this.playerTeam].position) : null;
    if (!bench || this.distanceToPoint(bench.x, bench.y, bench.z) > BENCH_REACH) {
      this.showBenchMessage('Stand at your blueprint bench to craft');
      return;
    }
    if (this.craftedSlots[slot] !== null) { this.showBenchMessage(`Slot ${slot + 5} already has a blueprint in it`); return; }
    // A blueprint the team cannot place is stock thrown away, so the limit is
    // checked before the charge, exactly as the server's spot rule does. The
    // blueprints in this player's own slots count too: a spare would not fit.
    const limit = this.customEmplacementLimit(spec.kind);
    const built = this.localEmplacements.filter(entry => !entry.wreck && entry.team === this.playerTeam && entry.kind === kind).length;
    const spares = this.craftedSlots.filter(entry => entry === kind).length;
    if (built + spares >= limit) {
      this.showBenchMessage(built >= limit
        ? emplacementLimitNote(kind, built, limit)
        : `${EMPLACEMENT_LABELS[kind]} already in slot ${this.craftedSlots.indexOf(kind) + 5} — place it before crafting another`);
      return;
    }
    const workshop = this.workshops![this.playerTeam];
    if (workshop.stock < spec.cost) { this.showBenchMessage('Not enough workshop blocks for that build'); return; }
    workshop.stock -= spec.cost;
    this.craftedSlots[slot] = kind;
    this.showBenchMessage(`🔧 Crafted ${kind} into slot ${slot + 5} · -${spec.cost} blocks`);
  }

  /** Climb into one of your own nests offline: reach, team, occupancy and the
   *  flag rule are all checked here, exactly as the server checks them. */
  private mountLocalEmplacement(emplacement: EmplacementSnapshot): void {
    if (emplacement.wreck) return;
    if (!MANNED_EMPLACEMENTS.includes(emplacement.kind)) { this.showMessage('That build cannot be manned'); return; }
    if (emplacement.team !== this.playerTeam) { this.showMessage('That nest belongs to the other team'); return; }
    if (emplacement.gunnerId) { this.showMessage('That nest is already manned'); return; }
    if (this.drivingJeepId) return;
    if (this.player.carryingFlag) { this.showMessage('Drop the flag before manning a nest'); return; }
    if (this.distanceToPoint(emplacement.position.x, emplacement.position.y, emplacement.position.z) > EMPLACEMENT_MOUNT_REACH) {
      this.showMessage('Walk up to the nest to man it');
      return;
    }
    emplacement.gunnerId = this.localPlayerId;
    emplacement.yaw = emplacement.baseYaw;
    this.player.position.set(emplacement.position.x, emplacement.position.y, emplacement.position.z);
    this.player.velocity.set(0, 0, 0);
    // The seat owns the aim, exactly as the server snaps the gunner's view.
    this.player.yaw = emplacement.yaw;
    this.player.pitch = 0;
    this.player.updateCamera();
    this.mountedEmplacementId = emplacement.id;
    this.setAiming(false);
    this.cancelBlueprint();
    this.weaponContainer.visible = false;
    this.applyEmplacements(this.localEmplacements);
    const label = emplacement.kind === 'mgNest' ? 'MG nest' : emplacement.kind;
    this.showMessage(`🔫 Manning the ${label} · hold click to fire · F to step out`);
  }

  /** Keep the gunner's crosshair inside the gun's traverse. The nest yaw is
   *  clamped by the same arc on the server at fire time, so an off-arc look
   *  used to leave the model and the rounds pointing somewhere the player was
   *  not aiming at. Clamping the view makes the barrel honest. */
  private clampMountedView(nest: EmplacementSnapshot): void {
    const spec = emplacementSpec(nest.kind);
    if (!spec) return;
    const half = Math.max(0, spec.arc) / 2;
    const offset = Math.atan2(
      Math.sin(this.player.yaw - nest.baseYaw),
      Math.cos(this.player.yaw - nest.baseYaw),
    );
    const yaw = offset > half ? nest.baseYaw + half
      : offset < -half ? nest.baseYaw - half
      : this.player.yaw;
    const pitch = Math.max(-EMPLACEMENT_MAX_PITCH, Math.min(EMPLACEMENT_MAX_PITCH, this.player.pitch));
    if (yaw !== this.player.yaw || pitch !== this.player.pitch) {
      this.player.yaw = yaw;
      this.player.pitch = pitch;
    }
  }

  /** Step out of the nest; a forced exit falls back to the seat itself. */
  private dismountLocalEmplacement(forced = false): void {
    const emplacement = this.localEmplacements.find(e => e.id === this.mountedEmplacementId);
    this.mountedEmplacementId = null;
    this.isLeftDown = false;
    this.setAiming(false);
    this.weaponContainer.visible = !this.isSpectating;
    if (!emplacement) return;
    emplacement.gunnerId = null;
    emplacement.yaw = emplacement.baseYaw;
    this.localEmplacementFireAt.delete(emplacement.id);
    if (!this.player.isDead) {
      const spot = this.localEmplacementExitSpot(emplacement);
      if (!spot && !forced) { this.showMessage('No clear way out of the nest'); }
      if (spot) {
        this.player.position.set(spot.x, spot.y, spot.z);
        this.player.velocity.set(0, 0, 0);
        this.player.updateCamera();
      }
    }
    this.applyEmplacements(this.localEmplacements);
  }

  /** First ring spot a body fits in, like the server's safeEmplacementExit. */
  private localEmplacementExitSpot(emplacement: EmplacementSnapshot): Position | null {
    const spec = emplacementSpec(emplacement.kind);
    if (!spec) return null;
    const base = Math.hypot(spec.halfWidth, spec.halfLength);
    for (const radius of [base + 1.2, base + 2.2, base + 3.4]) {
      for (let i = 0; i < 8; i++) {
        const angle = emplacement.baseYaw + i * Math.PI / 4;
        const x = emplacement.position.x + Math.cos(angle) * radius;
        const z = emplacement.position.z + Math.sin(angle) * radius;
        if (Math.abs(x) >= WORLD_HALF - 1 || Math.abs(z) >= WORLD_HALF - 1) continue;
        const y = this.world.getGroundHeight(x, z);
        if (Math.abs(y - emplacement.position.y) > 1) continue;
        let clear = true;
        for (const dx of [-0.45, 0.45]) for (const dz of [-0.45, 0.45]) for (const dy of [0.3, 1, 1.8]) {
          if (this.world.isSolid(Math.round(x + dx), Math.round(y + dy), Math.round(z + dz))) clear = false;
        }
        if (!clear) continue;
        if (this.localEmplacements.some(e => e.id !== emplacement.id &&
          Math.abs(e.position.y - y) < 2 && Math.hypot(e.position.x - x, e.position.z - z) < 2)) continue;
        return { x, y, z };
      }
    }
    return null;
  }

  /** The nest a bot is sitting in, if it still exists and the bot still holds it. */
  private botNest(bot: Bot): EmplacementSnapshot | null {
    if (!bot.nestId) return null;
    const nest = this.localEmplacements.find(e => e.id === bot.nestId);
    if (!nest || nest.team !== bot.team || nest.gunnerId !== bot.name) {
      bot.nestId = null;
      return null;
    }
    return nest;
  }

  /** Seat a bot in one of its team's guns: pinned, weapon out, no foot AI. */
  private mountBotNest(bot: Bot, nest: EmplacementSnapshot): void {
    if (nest.gunnerId) return;
    nest.gunnerId = bot.name;
    nest.yaw = nest.baseYaw;
    bot.nestId = nest.id;
    bot.nestIdleTimer = 0;
    bot.position.set(nest.position.x, nest.position.y, nest.position.z);
    bot.lastPos.copy(bot.position);
    bot.velocity.set(0, 0, 0);
    bot.mesh.position.copy(bot.position);
    bot.mesh.rotation.y = nest.yaw;
    bot.targetPos.copy(bot.position);
    if (bot.bodyParts) {
      bot.bodyParts.weaponGroup.visible = true;
      bot.bodyParts.spadeGroup.visible = false;
      bot.bodyParts.blockGroup.visible = false;
    }
    this.updateBotNameTag(bot, `🔫 MANNING ${EMPLACEMENT_LABELS[nest.kind].toUpperCase()}`, '#ffd166');
  }

  /** Free a build's gunner seat, whoever the name on it is. An occupied seat
   *  refuses every mount, so a name that no longer has a body behind it has to
   *  be cleared rather than trusted. */
  private clearNestSeat(nest: EmplacementSnapshot): void {
    nest.gunnerId = null;
    nest.yaw = nest.baseYaw;
    this.localEmplacementFireAt.delete(nest.id);
    applyStructureAim(this.emplacementMeshes.get(nest.id)?.getObjectByName('gunPivot'), 0);
  }

  /** Give up a nest seat; a living bot steps out beside the nest. */
  private releaseBotNest(bot: Bot, stepOut: boolean): void {
    const nest = this.localEmplacements.find(e => e.id === bot.nestId && e.gunnerId === bot.name);
    if (nest) {
      this.clearNestSeat(nest);
      if (stepOut && !bot.isDead) {
        const exit = this.localEmplacementExitSpot(nest);
        if (exit) {
          bot.position.set(exit.x, exit.y, exit.z);
          bot.lastPos.copy(bot.position);
          bot.mesh.position.copy(bot.position);
        }
      }
    }
    bot.nestId = null;
    bot.nestIdleTimer = 0;
    bot.nestCooldown = 12;
  }

  /** Nearest enemy a nest can actually shoot: any facing, but inside its arc,
   *  range and with clear line of sight. A turret scans; it does not share the
   *  infantry's narrow field of view. The sighting carries the body's measured
   *  ground speed, so a sighted shell leads a runner instead of landing where
   *  it stood. */
  private findNestTarget(
    nest: EmplacementSnapshot, team: Team,
  ): { x: number; y: number; z: number; vx: number; vz: number } | null {
    const spec = emplacementSpec(nest.kind);
    if (!spec) return null;
    const origin = new THREE.Vector3(nest.position.x, nest.position.y + EMPLACEMENT_GUN_HEIGHT, nest.position.z);
    const candidates: Array<{ x: number; y: number; z: number; vx: number; vz: number; distance: number }> = [];
    const consider = (x: number, y: number, z: number, velocity?: { x: number; z: number }) => {
      const dx = x - origin.x, dy = y + 1.0 - origin.y, dz = z - origin.z;
      const flat = Math.hypot(dx, dz);
      // A cannon and a mortar have a dead zone under their arc; a nest's is 1 m.
      if (flat < Math.max(1, spec.minRange) || flat > spec.maxRange) return;
      const yaw = Math.atan2(-dx, -dz);
      const offset = Math.atan2(Math.sin(yaw - nest.baseYaw), Math.cos(yaw - nest.baseYaw));
      if (Math.abs(offset) > spec.arc / 2) return;
      const len = Math.hypot(dx, dy, dz);
      const hit = this.world.raycast(origin, new THREE.Vector3(dx / len, dy / len, dz / len), len + 0.5);
      if (hit && hit.hit && hit.distance < len - 0.6) return;
      candidates.push({ x, y, z, vx: velocity?.x ?? 0, vz: velocity?.z ?? 0, distance: flat });
    };
    for (const other of this.bots) {
      if (other.isDead || other.team === team) continue;
      consider(other.position.x, other.position.y, other.position.z, other.velocity);
    }
    if (this.playerTeam !== team && !this.player.isDead && !this.isSpectating) {
      consider(this.player.position.x, this.player.position.y, this.player.position.z, this.player.velocity);
    }
    // Counter-battery: an enemy gun or structure that the gun can see is a
    // target too, not scenery behind the infantry.
    for (const build of this.localEmplacements ?? []) {
      if (build.wreck || build.team === team) continue;
      consider(build.position.x, build.position.y, build.position.z, undefined);
    }
    return candidates.length > 0
      ? candidates.reduce((nearest, candidate) => candidate.distance < nearest.distance ? candidate : nearest)
      : null;
  }

  /** A shell gun's target when it has nothing it can see. A mortar's arc drops
   *  over cover and a cannon can still reach a point the bot can only hear, so
   *  both put a round about where the enemy team is: the biggest knot of bodies
   *  in the band first, then the enemy flag stand, which is where the other team
   *  keeps walking. A cannon only fires at a point its flat line reaches, so it
   *  does not spend its belt on a wall. */
  private findNestAreaTarget(nest: EmplacementSnapshot, team: Team): { x: number; y: number; z: number } | null {
    if (nest.kind !== 'cannon' && nest.kind !== 'mortar') return null;
    const spec = emplacementSpec(nest.kind);
    if (!spec) return null;
    const origin = new THREE.Vector3(nest.position.x, nest.position.y + EMPLACEMENT_GUN_HEIGHT, nest.position.z);
    const inBand = (x: number, z: number): boolean => {
      const flat = Math.hypot(x - origin.x, z - origin.z);
      return flat >= Math.max(1, spec.minRange) && flat <= spec.maxRange;
    };
    const enemies: Array<{ x: number; z: number; vx: number; vz: number; priority?: number }> = [];
    for (const other of this.bots) {
      if (other.isDead || other.team === team || !inBand(other.position.x, other.position.z)) continue;
      enemies.push({
        x: other.position.x, z: other.position.z,
        vx: other.velocity?.x ?? 0, vz: other.velocity?.z ?? 0,
      });
    }
    if (this.playerTeam !== team && !this.player.isDead && !this.isSpectating
      && inBand(this.player.position.x, this.player.position.z)) {
      enemies.push({
        x: this.player.position.x, z: this.player.position.z,
        vx: this.player.velocity?.x ?? 0, vz: this.player.velocity?.z ?? 0,
      });
    }
    // Counter-battery: enemy guns and structures are shell targets too. A
    // manned gun outranks a standing structure, and a cluster of bodies still
    // outranks either.
    for (const build of this.localEmplacements ?? []) {
      if (build.wreck || build.team === team || !inBand(build.position.x, build.position.z)) continue;
      enemies.push({
        x: build.position.x, z: build.position.z, vx: 0, vz: 0,
        priority: build.gunnerId ? 600 : 300,
      });
    }
    // A blast is worth more than one body: the biggest knot first, then the
    // enemy flag stand, which is where the other team keeps walking.
    const scored = enemies.map((enemy) => ({
      enemy,
      score: enemies.filter((other) => Math.hypot(other.x - enemy.x, other.z - enemy.z) <= 6).length * 1000
        + (enemy.priority ?? 0)
        - Math.hypot(enemy.x - origin.x, enemy.z - origin.z),
    }));
    const flag = team === 'blue' ? this.redFlag : this.blueFlag;
    if (flag && inBand(flag.currentPos.x, flag.currentPos.z)) {
      const x = flag.currentPos.x;
      const z = flag.currentPos.z;
      scored.push({
        enemy: { x, z, vx: 0, vz: 0 },
        score: -Math.hypot(x - origin.x, z - origin.z),
      });
    }
    scored.sort((a, b) => b.score - a.score);
    for (const { enemy } of scored) {
      const point = {
        x: enemy.x, y: this.world.getGroundHeight(enemy.x, enemy.z), z: enemy.z,
        vx: enemy.vx, vz: enemy.vz,
      };
      // A cannon fires flat, so it takes the first point its line reaches; a
      // mortar's arc is what carries a round over the cover in between.
      if (nest.kind === 'cannon' && !this.nestLineClear(origin, point)) continue;
      // The knot is running: aim where it will be when the round lands.
      return this.leadShellAim(nest, point);
    }
    return null;
  }

  /**
   * A shell gun leads the point it fires at: a mortar's flight is seconds long
   * and a body at a run is a ring's width past where it stood, a cannon's is a
   * few tenths. The arc the lead is solved with is the one the gun will fire,
   * and the rule is the shared one the server's gunners run (ledShellPoint).
   */
  private leadShellAim(
    nest: EmplacementSnapshot,
    target: { x: number; y: number; z: number; vx: number; vz: number },
  ): { x: number; y: number; z: number } {
    // Only the shell guns fly an arc worth leading; a nest's bullets are aimed
    // by the round's own spread and reach the body almost at once.
    if (nest.kind !== 'cannon' && nest.kind !== 'mortar') return target;
    if (Math.hypot(target.vx, target.vz) <= 0.05) return target;
    const origin = { x: nest.position.x, y: nest.position.y + EMPLACEMENT_GUN_HEIGHT, z: nest.position.z };
    const groundAt = (x: number, z: number) => this.world.getGroundHeight(x, z);
    const led = ledShellPoint(nest.kind, origin, target, { x: target.vx, z: target.vz }, groundAt);
    return { x: led.x, y: groundAt(led.x, led.z), z: led.z };
  }

  /** Whether a flat cannon round reaches a point: no terrain in the line. */
  private nestLineClear(origin: THREE.Vector3, point: { x: number; y: number; z: number }): boolean {
    const dx = point.x - origin.x;
    const dy = point.y + 1 - origin.y;
    const dz = point.z - origin.z;
    const length = Math.hypot(dx, dy, dz) || 1;
    const hit = this.world.raycast(origin, new THREE.Vector3(dx / length, dy / length, dz / length), length + 0.5);
    return !hit || !hit.hit || hit.distance >= length - 0.6;
  }

  /**
   * Dev Mode's digger: one bot a side walks the straight line to the enemy flag
   * and cuts down any rise too tall for the walker to step up, one top cell per
   * swing (`tunnelCutCell`) at the pickaxe's pace. It never cuts below its own
   * feet: level ground is walked, so the body stays on the surface and the line
   * it clears is a climbable cut, not a trench that traps the squad. A column
   * held up by a placed block is left to the walker and the breachers: a digger
   * that chewed its own team's trench would be a liability.
   */
  private updateBotTunnel(bot: Bot, dt: number): boolean {
    if (!this.devMode || !bot.tunnelRat) return false;
    if (bot.carryingFlag) return false;
    const flag = bot.team === 'blue' ? this.redFlag : this.blueFlag;
    if (!flag) return false;
    const dx = flag.currentPos.x - bot.position.x;
    const dz = flag.currentPos.z - bot.position.z;
    const distance = Math.hypot(dx, dz);
    // On the stand the flag rules take the body over: pick the flag up, run it
    // home. Digging there would only undermine the stand.
    if (distance < 2.5) return false;
    // In a firefight a spade is the wrong tool. The normal AI fights this out
    // and the next quiet frame picks the line back up.
    const pressed = this.bots.some((other) => !other.isDead && other.team !== bot.team
      && Math.hypot(other.position.x - bot.position.x, other.position.z - bot.position.z) < BOT_TUNNEL_FIGHT_RANGE);
    if (pressed) return false;

    const dir = { x: dx / distance, z: dz / distance };
    const cut = tunnelCutCell(bot.position, dir, (x, z) => this.world.getGroundHeight(x, z));
    if (cut) {
      const voxel = this.world.getVoxel(cut.x, cut.y, cut.z);
      if (!voxel || voxel.type === VOXEL_BUILT || isWorkshopProtectedCell(cut.x, cut.z)) return false;
      bot.mesh.rotation.y = Math.atan2(-dir.x, -dir.z);
      bot.isDigging = true;
      bot.digTarget = cut;
      if (bot.bodyParts) {
        bot.bodyParts.spadeGroup.visible = true;
        bot.bodyParts.weaponGroup.visible = false;
        bot.bodyParts.blockGroup.visible = false;
      }
      this.updateBotNameTag(bot, '⛏️ DIGGING TO THE FLAG', '#ffab00');
      if (this.localTime >= bot.tunnelNextSwingAt) {
        // The player's own pickaxe swing, block for block: dig the cell, then
        // let anything it was holding up fall.
        bot.tunnelNextSwingAt = this.localTime + TOOLS.pickaxe.cooldown;
        const result = this.world.damageVoxel(cut.x, cut.y, cut.z, TOOLS.pickaxe.damage, false);
        if (result.destroyed) this.world.collapseDisconnected(cut.x, cut.y, cut.z);
      }
      return true;
    }

    bot.isDigging = false;
    bot.digTarget = null;
    if (bot.bodyParts) {
      bot.bodyParts.spadeGroup.visible = false;
      bot.bodyParts.weaponGroup.visible = true;
    }
    this.updateBotNameTag(bot, '🚩 TUNNEL TO THE FLAG', '#ffd700');
    this.walkBotToward(bot, flag.currentPos.x, flag.currentPos.z, BOT_TUNNEL_SPEED, dt);
    return true;
  }

  /** One opt-in escape diagnostic line, throttled to a second per body. */
  private pitLog(bot: Bot, text: string, force = false): void {
    if (!this.pitLogging) return;
    const last = this.pitLogAt.get(bot.name) ?? -Infinity;
    // The escape is evaluated every frame; one line a second is readable.
    if (!force && this.localTime - last < 1) return;
    this.pitLogAt.set(bot.name, this.localTime);
    console.log(`[pit] t=${this.localTime.toFixed(1)}s ${bot.name} y=${bot.position.y.toFixed(1)} pit=${bot.pitTimer.toFixed(1)}s blocks=${bot.inventoryBlocks} ${text}`);
  }

  /** Hand a body back from an escape with its tool put away. */
  private clearBotEscape(bot: Bot): void {
    if (bot.pitTimer >= 5) this.pitLog(bot, `cleared after ${bot.pitTimer.toFixed(1)}s`, true);
    bot.pitTimer = 0;
    bot.escapeRim = undefined;
    bot.isDigging = false;
    bot.digTarget = null;
    if (bot.bodyParts && !bot.isBuilding) {
      bot.bodyParts.spadeGroup.visible = false;
      bot.bodyParts.blockGroup.visible = false;
      bot.bodyParts.weaponGroup.visible = true;
    }
  }

  /**
   * A body at the bottom of a hole: every way out within a couple of metres
   * stands higher than the walker can step, so pressing on only grinds it into
   * the wall. It lowers the cheapest rim with the spade, one swing per cooldown,
   * until that rim is a step it can take; where the rim cannot be cut (a placed
   * build, the workshop apron) it stacks a block on the pit floor and climbs
   * out that way. Returns true when the frame belonged to getting out.
   */
  private updateBotEscape(bot: Bot, dt: number): boolean {
    if (bot.isDead || bot.nestId || bot.isBuilding) return false;
    // Probing the ground around a body is not free (each sample walks a whole
    // column), so a body that is not already escaping looks a few times a
    // second instead of every frame.
    if (bot.pitTimer <= 0) {
      if (this.localTime < bot.pitProbeAt) return false;
      bot.pitProbeAt = this.localTime + BOT_ESCAPE_PROBE_SECONDS;
    }
    const groundAt = (x: number, z: number) => this.world.getGroundHeight(x, z);
    let escape = pitEscape(bot.position, groundAt, undefined, bot.escapeRim);
    // Not a hole, but the body is barely moving: rough ground ahead refuses the
    // step and the heading planner has no line within reach either. Name the
    // column on the goal line so the spade can lower it, the same way a crater
    // rim comes down.
    if (!escape && bot.slowStuck) {
      const gx = bot.targetPos.x - bot.position.x;
      const gz = bot.targetPos.z - bot.position.z;
      const wall = stepWallCell(bot.position, gx, gz, groundAt);
      if (wall) {
        const length = Math.hypot(gx, gz) || 1;
        escape = {
          dirX: gx / length,
          dirZ: gz / length,
          rise: groundAt(wall.x, wall.z) - bot.position.y,
          distance: 1,
          wall,
        };
      }
    }
    if (!escape) {
      // Open ground on every side is the way out: the probe walks the cells
      // between the body and the rim, so it cannot read clear through a wall
      // into the field beyond it, and a single clear read is the truth.
      if (bot.pitTimer > 0) this.clearBotEscape(bot);
      return false;
    }
    bot.escapeRim = { x: escape.dirX, z: escape.dirZ };
    bot.pitTimer += dt;
    // Mid-air in a hole is the bounce, not a jump: the walker's own jump and
    // the gravity block both live in the frame this returns from, so the probe
    // still marks the hole and the jump stages below stop re-launching the body.
    // It lands where the spade and the ramp can work.
    if (!bot.grounded) return false;
    if (bot.pitTimer <= dt * 1.5) {
      this.pitLog(bot, `engaged: rim +${escape.rise.toFixed(1)} m at ${escape.distance} cells, ${escape.wall ? 'cut it' : 'walk the floor first'}`);
    }
    // The walker's own jump, lane shift and breach get the first go.
    if (bot.pitTimer < BOT_ESCAPE_DELAY) return false;
    const pressed = this.bots.some((other) => !other.isDead && other.team !== bot.team
      && Math.hypot(other.position.x - bot.position.x, other.position.z - bot.position.z) < BOT_ESCAPE_FIGHT_RANGE);
    // A fight on the rim gets the first word, but never the whole match: the
    // spade takes over once the grace is spent, because standing on the floor
    // of a hole is the worst place to trade shots from.
    if (!pitEscapeReady(bot.pitTimer, pressed)) {
      this.pitLog(bot, 'holding: enemy within fight range');
      return false;
    }

    if (!escape.wall) {
      // Floor to cross before the rim: walk it, and the same probe finds the
      // wall the next frame, one cell closer. A refused step must not end the
      // frame here — the body would then lean on that wall for the rest of the
      // match — so it falls through to the spade below instead.
      bot.mesh.rotation.y = Math.atan2(-escape.dirX, -escape.dirZ);
      this.updateBotNameTag(bot, '🪜 CLIMBING OUT', '#ffab00');
      // Stop on the last floor cell before the rim. Aiming at the rim itself
      // made the walk refuse the step and sidestep along the wall, so the body
      // slid past the column it meant to cut and never got beside it; aiming
      // four metres out overshot small floors entirely.
      const stride = Math.max(1, Math.min(escape.distance - 1, 3));
      this.pitLog(bot, `climbing: floor toward the rim (${stride} m, dir ${escape.dirX},${escape.dirZ}, rise ${escape.rise})`);
      if (this.walkBotToward(bot, bot.position.x + escape.dirX * stride, bot.position.z + escape.dirZ * stride,
        BOT_ESCAPE_STEP_SPEED, dt)) return true;
      // A refused step falls straight through to the spade: the probe reports
      // a wall in the way as a wall, so there is nothing to wait out here.
      this.pitLog(bot, 'walk refused: cutting instead');
    }

    const cut = escape.wall ?? this.blockingStepCell(bot, escape);
    if (!cut) {
      this.pitLog(bot, 'no cut cell and no floor to cross: stuck');
      return false;
    }
    const voxel = this.world.getVoxel(cut.x, cut.y, cut.z);
    // A placed build is climbed, not chewed: the same rule the digger keeps
    // for its own team's trench works for a parapet somebody is behind. Past
    // the patience window the spade comes out anyway, because a body boxed in
    // under a built rim would otherwise stand there for the whole match.
    const cuttable = voxel && voxel.type !== VOXEL_AIR && !isWorkshopProtectedCell(cut.x, cut.z)
      && (voxel.type !== VOXEL_BUILT || bot.pitTimer > BOT_ESCAPE_PATIENCE);
    if (cuttable) {
      bot.mesh.rotation.y = Math.atan2(-escape.dirX, -escape.dirZ);
      bot.isDigging = true;
      bot.digTarget = cut;
      this.pitLog(bot, `spade: cut (${cut.x},${cut.y},${cut.z}) type ${voxel.type} at rim +${escape.rise.toFixed(1)} m`);
      if (bot.bodyParts) {
        bot.bodyParts.spadeGroup.visible = true;
        bot.bodyParts.weaponGroup.visible = false;
        bot.bodyParts.blockGroup.visible = false;
      }
      this.updateBotNameTag(bot, '⛏️ DIGGING OUT', '#ffab00');
      if (this.localTime >= bot.escapeSwingAt) {
        // The player's own pickaxe swing: dig the cell, then drop whatever it
        // was holding up.
        bot.escapeSwingAt = this.localTime + TOOLS.pickaxe.cooldown;
        const result = this.world.damageVoxel(cut.x, cut.y, cut.z,
          TOOLS.pickaxe.damage, false);
        if (result.destroyed) this.world.collapseDisconnected(cut.x, cut.y, cut.z);
      }
      return true;
    }

    // The rim is something the spade may not take: stack a block on the pit
    // floor and climb it instead.
    const ramp = pitRampCell(bot.position, escape, groundAt);
    if (!ramp) { this.pitLog(bot, 'ramp refused: no level cell beside the body'); return false; }
    if (bot.inventoryBlocks <= 0) { this.pitLog(bot, 'ramp refused: no blocks left'); return false; }
    if (this.localTime < bot.escapeSwingAt) { this.pitLog(bot, 'ramp waiting: swing cooldown'); return false; }
    if (!this.canPlaceBlock(ramp.x, ramp.y, ramp.z, bot)) {
      this.pitLog(bot, `ramp refused: (${ramp.x},${ramp.y},${ramp.z}) occupied or unsupported`);
      return false;
    }
    bot.escapeSwingAt = this.localTime + 0.3;
    this.pitLog(bot, `ramp: block at (${ramp.x},${ramp.y},${ramp.z})`);
    this.world.setVoxel(ramp.x, ramp.y, ramp.z, VOXEL_BUILT);
    this.soundAt(bot.position, (distance, pan) => this.sounds.buildPlace(distance, pan));
    bot.inventoryBlocks--;
    if (bot.bodyParts) {
      bot.bodyParts.blockGroup.visible = true;
      bot.bodyParts.weaponGroup.visible = false;
      bot.bodyParts.spadeGroup.visible = false;
    }
    this.updateBotNameTag(bot, '🧱 BUILDING OUT', '#00e676');
    // Climb onto the block just laid, and the next frame puts the next one
    // in: a few of them are a staircase up the pit wall.
    this.walkBotToward(bot, ramp.x + 0.5, ramp.z + 0.5, BOT_ESCAPE_STEP_SPEED, dt);
    return true;
  }

  /**
   * The column that is actually in the body's way when the pit probe's rounded
   * rim walked past it. The probe samples whole cells out from the body, and a
   * body straddling a cell boundary can be refused the step it was told was
   * open; this checks the body's own cell (a body thrown inside a block) and
   * then the one step ahead, so the spade has something real to cut.
   */
  private blockingStepCell(bot: Bot, escape: PitEscape): { x: number; y: number; z: number } | null {
    const ownX = Math.round(bot.position.x);
    const ownZ = Math.round(bot.position.z);
    const ownGround = this.world.getGroundHeight(ownX, ownZ);
    if (ownGround - bot.position.y > BOT_STEP_UP) {
      return { x: ownX, y: Math.floor(ownGround), z: ownZ };
    }
    const x = ownX + escape.dirX;
    const z = ownZ + escape.dirZ;
    const ground = this.world.getGroundHeight(x, z);
    if (ground - bot.position.y <= BOT_STEP_UP) return null;
    return { x, y: Math.floor(ground), z };
  }

  /** MG post duty for one bot. Returns true when the frame belonged to a nest,
   *  so the infantry AI does not also walk or shoot the body out of the seat. */
  private updateBotNest(bot: Bot, dt: number): boolean {
    bot.nestCooldown = Math.max(0, bot.nestCooldown - dt);
    const nest = this.botNest(bot);
    if (nest) {
      // A seat does not keep a flag runner: leave it and go to the stand.
      if (bot.behaviorState === 'rushFlag') { this.releaseBotNest(bot, true); return false; }
      const spec = emplacementSpec(nest.kind);
      // A shell gun down to its last pack is worth one more pack before it is
      // worth abandoning: the seat stays manned while the team stock can pay.
      const packRounds = SHELL_PACK_ROUNDS[nest.kind];
      if (packRounds && nest.ammo <= packRounds) this.botLoadsShellPack(nest);
      // Dry belt, wrecked nest or a gunner about to die in the seat: the same
      // exit the server's bots take (botBrain.ts).
      if (!spec || botShouldLeaveGun({ ammo: nest.ammo, hp: bot.hp, maxHp: bot.maxHp })) {
        this.releaseBotNest(bot, true);
        return false;
      }
      // The seat pins the body: no walking, no cover, no voxel building.
      bot.position.set(nest.position.x, nest.position.y, nest.position.z);
      bot.lastPos.copy(bot.position);
      bot.velocity.set(0, 0, 0);
      bot.mesh.position.copy(bot.position);
      bot.isBuilding = false;
      bot.isDigging = false;
      bot.isCrouching = false;

      const sighted = this.findNestTarget(nest, bot.team);
      // A shell gun with nothing in sight still has work: a mortar drops its
      // rounds over cover and a cannon puts one on a knot of bodies it can only
      // hear. Area fire is slower and keeps the last pack back for a body that
      // shows itself, so the belt is not burned on empty ground.
      const keptPack = SHELL_PACK_ROUNDS[nest.kind] ?? 0;
      // A body in the sights is led by the solved flight time as well: a mortar
      // is seconds in the air and a cannon a few tenths, and either lands in
      // front of a runner unless the shot is moved down its line.
      const enemy = sighted
        ? this.leadShellAim(nest, sighted)
        : (nest.ammo > keptPack ? this.findNestAreaTarget(nest, bot.team) : null);
      if (enemy) {
        const dist = Math.hypot(enemy.x - nest.position.x, enemy.z - nest.position.z);
        const yawTo = Math.atan2(-(enemy.x - nest.position.x), -(enemy.z - nest.position.z));
        bot.nestIdleTimer = 0;
        nest.yaw = yawTo;
        bot.mesh.rotation.y = yawTo;
        applyStructureAim(
          this.emplacementMeshes.get(nest.id)?.getObjectByName('gunPivot'),
          nest.yaw - nest.baseYaw,
        );
        const pitch = Math.max(-EMPLACEMENT_MAX_PITCH, Math.min(EMPLACEMENT_MAX_PITCH,
          Math.atan2(enemy.y + 1.0 - (nest.position.y + EMPLACEMENT_GUN_HEIGHT), Math.max(0.1, dist))));
        const interval = sighted ? spec.fireInterval : Math.max(spec.fireInterval * 3, BOT_AREA_FIRE_SECONDS);
                const last = this.localEmplacementFireAt.get(nest.id);
        // A gunner with a round about to land on the nest holds fire: the seat
        // pins the body, so losing the aim is the only cover it has.
        if ((last === undefined || this.localTime - last >= interval) && bot.suppressionTimer <= 0) {
          // A cannon and a mortar fire shells; only a nest fires bullets.
          if (nest.kind === 'cannon' || nest.kind === 'mortar') {
            this.fireBotShell(nest, enemy, pitch);
          } else {
            this.localEmplacementFireAt.set(nest.id, this.localTime);
            nest.ammo -= 1;
            this.fireNestRound(nest, pitch);
            this.applyEmplacements(this.localEmplacements);
          }
        }
      } else {
        // Nothing in the arc: hold the seat a while, then go back to the fight.
        bot.nestIdleTimer += dt;
        if (botShouldAbandonIdleGun(bot.nestIdleTimer)) { this.releaseBotNest(bot, true); return false; }
      }
      return true;
    }

    if (bot.isDead || bot.carryingFlag || bot.nestCooldown > 0) return false;
    // A flag runner keeps running: a seat 30-45 m from the enemy stand pins
    // the body for as long as any target is in the arc, so the capture stalls.
    if (bot.behaviorState === 'rushFlag') return false;
    // The digger's one job is the tunnel: it is not recruited into a seat,
    // a crate or a build site on the way.
    if (bot.tunnelRat) return false;
    // A bot with a field-work plan keeps its tools: no seat, crate or hardware
    // errand pulls a planned position off its plan.
    if (bot.work) return false;

    // A forward engineer equips the line before taking a seat. The offline
    // bots mirror the server's support builds: a supply crate for the human
    // side, and a beta ammo cache beside a gun that needs rounds.
    if (this.botBuildsSupplyCrate(bot)) return true;
    if (this.botBuildsAmmoCache(bot)) return true;

    // A free friendly gun within a few strides is worth climbing into: the
    // same three crewed kinds the server's bots take a seat in.
    const free = this.localEmplacements.find(e => !e.wreck && MANNED_EMPLACEMENTS.includes(e.kind) && e.team === bot.team && !e.gunnerId && e.ammo > 0
      && Math.abs(e.position.y - bot.position.y) < 2
      && Math.hypot(e.position.x - bot.position.x, e.position.z - bot.position.z) < GUN_RECRUIT_RANGE);
    if (free) { this.mountBotNest(bot, free); return true; }

    // Otherwise a bot sets up the team's next piece of hardware on quiet
    // ground, under the same one-kind-per-turn budget the bench spends.
    if (!this.workshops) return false;
    const enemy = this.findNearestEnemy(bot);
    // Only a body cancels a site: a distant build is not a threat walking in.
    if (enemy && !enemy.emplacement
      && Math.hypot(enemy.pos.x - bot.position.x, enemy.pos.z - bot.position.z) < 35) return false;
    const enemyFlag = bot.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    // Hardware stays out of the rear spawn area. Anywhere past it, the shared
    // spot rules judge the site, so base and home-line posts can be armed too.
    if (this.localInSpawnBuildZone(bot.team, bot.position.z)) return false;
    const kind = this.localHardwareKind(bot.team);
    if (!kind) return false;
    // Beta lets a squad field four of a kind, so bots space them closer and set
    // up more often along a lane instead of one per 60 m. A cannon or mortar is
    // one per team anyway; a spotting post wants a shorter gap.
    const spacing = kind === 'mgNest' ? (this.betaRules ? 30 : 60) : kind === 'spottingPost' ? 30 : 45;
    if (this.localEmplacements.some(e => !e.wreck && e.kind === kind && e.team === bot.team
      && Math.hypot(e.position.x - bot.position.x, e.position.z - bot.position.z) < spacing)) return false;
    const spec = emplacementSpec(kind);
    const workshop = this.workshops[bot.team];
    if (!spec || workshop.stock < spec.cost) { bot.buildCooldown = 8; return false; }
    const yaw = Math.atan2(-(enemyFlag.x - bot.position.x), -(enemyFlag.z - bot.position.z));
    const x = Math.round(bot.position.x), z = Math.round(bot.position.z);
    const verdict = this.localEmplacementSpot(kind, { x, y: this.world.getGroundHeight(x, z), z }, yaw, bot.team);
    if (!verdict.ok) { bot.buildCooldown = 4; return false; }
    workshop.stock -= spec.cost;
    const built = this.addLocalEmplacement(spec, bot.team, verdict.spot, verdict.rotation, spec.ammo);
    this.advanceLocalSpendTurn(bot.team);
    // A gun is only hardware until someone sits in it.
    if (MANNED_EMPLACEMENTS.includes(kind)) this.mountBotNest(bot, built);
    this.updateBotNameTag(bot, `🏗️ SETTING UP ${EMPLACEMENT_LABELS[kind].toUpperCase()}`, '#ffd166');
    return true;
  }

  /** The hardware the shop is funding this turn, or null when the turn belongs
   *  to a jeep errand or a supply crate. Keeps the bots on the same
   *  one-kind-per-turn budget the player's bench follows. */
  private localHardwareKind(team: Team): EmplacementKind | null {
    this.skipUnusableLocalSpendTurns(team);
    const turn = this.localSpendTurn[team];
    return turn === 'jeep' || turn === 'tank' || turn === 'supplyCrate' || turn === 'ammoCache' ? null : turn;
  }

  /** Put a bot-built emplacement into the offline world, and drop any team
   *  blueprint the new team count just made unplaceable. */
  private addLocalEmplacement(
    spec: EmplacementSpec, team: Team, spot: Position, rotation: number, ammo: number,
  ): EmplacementSnapshot {
    const built: EmplacementSnapshot = {
      id: `local_emp_${++this.localEmplacementSeq}`,
      kind: spec.kind,
      team,
      position: spot,
      yaw: rotation,
      baseYaw: rotation,
      hp: spec.maxHp,
      ammo,
      stock: 0,
      gunnerId: null,
      wreck: false,
    };
    this.localEmplacements.push(built);
    this.applyEmplacements(this.localEmplacements);
    // A build landing — a bot's or the player's — never clears a crafted
    // blueprint out of a slot: the limit refuses the next placement instead,
    // and the bench's return is the way to get the blocks back.
    return built;
  }

  /** Whether this buyer holds the team's next spending turn. Offline income is
   *  one slow trickle, capped back at the 80-block floor, so the shop buys one
   *  kind at a time and rotates. Without the rotation whichever buyer runs most
   *  often spends every refill — jeeps at 40 every ~100 s, crates at 20 every
   *  ~50 s — and the 70-block MG nest is never funded. The rotation opens on the
   *  jeep, as LOCAL_SPEND_ORDER says, then works through the guns and the crate. */
  private localSpendTurnIs(team: Team, buyer: LocalPurchase): boolean {
    this.skipUnusableLocalSpendTurns(team);
    return this.localSpendTurn[team] === buyer;
  }

  /** Whether this team still owes the offline battle its one tank: past the
   *  opening minutes, nothing armoured standing, and no errand already on its
   *  way. Bot Match and Dev Mode share it; the server has its own. */
  private tankWanted(team: Team): boolean {
    if (this.roundPhase !== 'live' || !(this.localTime >= BOT_TANK_EARLIEST_SECONDS)) return false;
    if ((this.localJeeps ?? []).some(vehicle => vehicle.kind === 'tank' && vehicle.team === team && !vehicle.wreck)) return false;
    return ![...(this.botJeepMissions ?? []).entries()].some(([name, mission]) =>
      mission.kind === 'tank' && (this.bots ?? []).find(bot => bot.name === name)?.team === team);
  }

  /** Skip a turn the team cannot use: the kind is at its team cap, or the turn
   *  has not bought within the timeout. Keeping one stuck kind from stopping
   *  the shop is what lets a dead engineer's nest turn give way to a jeep. */
  private skipUnusableLocalSpendTurns(team: Team): void {
    for (let step = 0; step < LOCAL_SPEND_ORDER.length; step++) {
      const turn = this.localSpendTurn[team];
      // A tank errand already on its way owns the turn until it pays: the
      // 120 is still in the shop, and the rotation must not raid it while the
      // driver walks to the pad.
      if (turn === 'tank' && [...this.botJeepMissions.entries()].some(([name, mission]) =>
        mission.kind === 'tank' && this.bots.find(bot => bot.name === name)?.team === team)) return;
      const usable = turn === 'tank'
        // The tank is not in the rotation: the turn only holds while the team
        // is still saving for its one tank.
        ? this.tankWanted(team)
        : turn === 'jeep'
          ? this.localJeeps.filter(jeep => !jeep.wreck && jeep.team === team && jeep.kind === 'jeep').length < this.customVehicleLimit('jeep')
          : turn === 'ammoCache'
            ? this.betaRules && this.localAmmoCacheWanted(team)
              && this.localEmplacements.filter(e => !e.wreck && e.team === team && e.kind === 'ammoCache').length
                < this.customEmplacementLimit('ammoCache')
            // A crate and a spotting post only work for the local human's
            // team; the other side keeps its blocks for guns and the cache.
            : (turn === 'supplyCrate' || turn === 'spottingPost') && team !== this.playerTeam
              ? false
              : this.localEmplacements.filter(e => !e.wreck && e.team === team && e.kind === turn).length
                < this.customEmplacementLimit(turn);
      // Tank saves keep the longer original timeout so a team can mine to 120.
      const timeout = turn === 'tank' ? 240 : LOCAL_SPEND_TURN_TIMEOUT_SECONDS;
      const timedOut = this.localTime - this.localSpendTurnAt[team] >= timeout;
      if (usable && !timedOut) return;
      this.localSpendTurn[team] = LOCAL_SPEND_ORDER[(LOCAL_SPEND_ORDER.indexOf(turn) + 1) % LOCAL_SPEND_ORDER.length];
      this.localSpendTurnAt[team] = this.localTime;
    }
  }

  /** True when a friendly gun is covered by a standing friendly cache. */
  private localAmmoCovers(gun: EmplacementSnapshot): boolean {
    return this.localEmplacements.some(e => !e.wreck && e.team === gun.team && e.kind === 'ammoCache'
      && Math.hypot(e.position.x - gun.position.x, e.position.z - gun.position.z) <= AMMO_CACHE_RADIUS);
  }

  /** True when a friendly gun is low enough that a beta ammo cache pays for
   *  itself and no standing cache already refills it. */
  private localAmmoCacheWanted(team: Team): boolean {
    return this.localEmplacements.some(e => !e.wreck && e.team === team
      && gunNeedsAmmoCache(e.kind, e.ammo) && !this.localAmmoCovers(e));
  }

  /** Nearest friendly gun a beta ammo cache would refill, for the bot to put
   *  the cache beside. */
  private localAmmoCacheTarget(team: Team, from: { x: number; z: number }): EmplacementSnapshot | null {
    let best: EmplacementSnapshot | null = null;
    let bestDist = Infinity;
    for (const e of this.localEmplacements) {
      if (e.wreck || e.team !== team) continue;
      if (!gunNeedsAmmoCache(e.kind, e.ammo) || this.localAmmoCovers(e)) continue;
      const d = Math.hypot(e.position.x - from.x, e.position.z - from.z);
      if (d < bestDist) {
        bestDist = d;
        best = e;
      }
    }
    return best;
  }

  /** Offline counterpart of the server's ammo-cache pick (beta rules): an
   *  engineer places the cache beside a gun that needs rounds, pays the team
   *  stock and the landing cache refills the guns in reach. */
  private botBuildsAmmoCache(bot: Bot): boolean {
    if (!this.betaRules || !this.workshops) return false;
    if (bot.archetype !== 'engineer' || bot.buildCooldown > 0) return false;
    if (this.botFlagRunOwnsBody(bot)) return false;
    if (bot.isBuilding || bot.isDigging) return false;
    if (bot.role === 'defender') return false;
    const spec = EMPLACEMENTS.ammoCache;
    if (!this.localSpendTurnIs(bot.team, 'ammoCache')) return false;
    const workshop = this.workshops[bot.team];
    if (workshop.stock < spec.cost) return false;
    const target = this.localAmmoCacheTarget(bot.team, bot.position);
    if (!target) return false;

    const enemyFlag = bot.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    const yaw = Math.atan2(
      -(enemyFlag.x - target.position.x),
      -(enemyFlag.z - target.position.z),
    );
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    for (const radius of [2, 3, 4, 5, 6]) {
      for (const turn of [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.6, -1.6]) {
        const cos = Math.cos(turn);
        const sin = Math.sin(turn);
        const x = Math.round(target.position.x + (fx * cos - fz * sin) * radius);
        const z = Math.round(target.position.z + (fx * sin + fz * cos) * radius);
        const verdict = this.localEmplacementSpot('ammoCache', { x, y: this.world.getGroundHeight(x, z), z }, yaw, bot.team);
        if (!verdict.ok) continue;
        workshop.stock -= spec.cost;
        this.addLocalEmplacement(spec, bot.team, verdict.spot, verdict.rotation, 0);
        this.rearmLocalTeamGuns(bot.team, verdict.spot);
        this.applyEmplacements(this.localEmplacements);
        this.advanceLocalSpendTurn(bot.team);
        bot.buildCooldown = 20;
        this.updateBotNameTag(bot, `🔫 SETTING UP ${EMPLACEMENT_LABELS.ammoCache.toUpperCase()}`, '#ffd166');
        return true;
      }
    }
    bot.buildCooldown = 4;
    return false;
  }

  /** After a purchase, hand the turn on. A finished tank save goes back to the
   *  top of the normal rotation, since the tank is not one of its turns. */
  private advanceLocalSpendTurn(team: Team): void {
    const turn = this.localSpendTurn[team];
    const index = LOCAL_SPEND_ORDER.indexOf(turn);
    this.localSpendTurn[team] = LOCAL_SPEND_ORDER[(index + 1) % LOCAL_SPEND_ORDER.length];
    this.localSpendTurnAt[team] = this.localTime;
    this.skipUnusableLocalSpendTurns(team);
  }

  /** Offline counterpart of the server engineer's crate pick: an engineer
   *  places a forward supply crate charged to the team stock, under the shared
   *  team limit and the same spot rules a player's placement gets. */
  private botBuildsSupplyCrate(bot: Bot): boolean {
    // updateBotNest has already skipped dead bots and flag carriers.
    if (bot.team !== this.playerTeam) return false;
    if (bot.archetype !== 'engineer' || bot.buildCooldown > 0 || !this.workshops) return false;
    if (this.botFlagRunOwnsBody(bot)) return false;
    if (bot.isBuilding || bot.isDigging) return false;
    // Defenders build their line and bunkers; forward engineers place crates
    // on the way to the fight.
    if (bot.work || bot.role === 'defender') return false;
    const spec = emplacementSpec('supplyCrate');
    const workshop = this.workshops[bot.team];
    if (!spec || workshop.stock < spec.cost) return false;

    // The shop buys one kind per turn; a crate spends only on the crate turn.
    if (!this.localSpendTurnIs(bot.team, 'supplyCrate')) return false;

    // A forward store, not a second stockpile at the stand: hold the crate
    // until the engineer is 25 m out, on the way to the line.
    const ownFlag = bot.team === 'blue' ? BLUE_FLAG_POS : RED_FLAG_POS;
    const enemyFlag = bot.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    if (Math.hypot(bot.position.x - ownFlag.x, bot.position.z - ownFlag.z) < 25) return false;

    const crates = this.localEmplacements.filter(e => !e.wreck && e.team === bot.team && e.kind === 'supplyCrate');
    if (crates.length >= this.customEmplacementLimit('supplyCrate')) return false;
    const spacing = this.betaRules ? 24 : 40;
    if (crates.some(e => Math.hypot(e.position.x - bot.position.x, e.position.z - bot.position.z) < spacing)) return false;

    const yaw = Math.atan2(-(enemyFlag.x - bot.position.x), -(enemyFlag.z - bot.position.z));
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    for (const radius of [2, 3, 4, 5, 6]) {
      for (const turn of [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.6, -1.6]) {
        const cos = Math.cos(turn);
        const sin = Math.sin(turn);
        const x = Math.round(bot.position.x + (fx * cos - fz * sin) * radius);
        const z = Math.round(bot.position.z + (fx * sin + fz * cos) * radius);
        const verdict = this.localEmplacementSpot('supplyCrate', { x, y: this.world.getGroundHeight(x, z), z }, yaw, bot.team);
        if (!verdict.ok) continue;
        workshop.stock -= spec.cost;
        this.addLocalEmplacement(spec, bot.team, verdict.spot, verdict.rotation, 0);
        this.advanceLocalSpendTurn(bot.team);
        bot.buildCooldown = 20;
        this.updateBotNameTag(bot, '📦 PLACING SUPPLY CRATE', '#a3e635');
        return true;
      }
    }
    bot.buildCooldown = 4;
    return false;
  }

  /** Pop visual debris for a removed block. Visual only: debris lives outside
   *  the voxel world, so bullets, players and bots pass straight through it.
   *  Blocks within sight of the camera spawn chips, so a shell hit across the
   *  field still throws blocks; the fixed pool and the render distance keep
   *  the cost bounded. Tools never reach here — a dig leaves nothing behind —
   *  so every chip comes from a blast, thrown out of `debrisOrigin` (a shell's
   *  crater, else the camera). */
  private spawnVoxelDebris(x: number, y: number, z: number, type: number): void {
    const dx = x + 0.5 - this.player.camera.position.x;
    const dz = z + 0.5 - this.player.camera.position.z;
    if (dx * dx + dz * dz > MAX_DEBRIS_SPAWN_DISTANCE * MAX_DEBRIS_SPAWN_DISTANCE) return;
    // A block that lost its support was not thrown anywhere: it comes down as a
    // whole block and only breaks into chips when it hits the ground. That is
    // what makes a falling tower read as blocks crashing.
    if (this.world.isCollapsing) {
      this.fallingBlocks.spawn(x, y, z, type, this.world.getGroundHeight(x + 0.5, z + 0.5));
      return;
    }
    if (this.debrisMode === 'none') return;
    this.voxelDebris.spawn(
      x, y, z, type,
      this.world.getGroundHeight(x + 0.5, z + 0.5),
      this.debrisOrigin ?? this.player.camera.position,
      this.debrisOrigin !== null,
    );
  }

  /** One round from the manned build. The nest aims itself: yaw comes from the
   *  clamped gun, pitch from the gunner's look, never from a client ray. */
  private fireLocalEmplacement(): void {
    const emplacement = this.localEmplacements.find(e => e.id === this.mountedEmplacementId);
    if (!emplacement || emplacement.wreck || this.player.isDead || this.isSpectating) return;
    const spec = emplacementSpec(emplacement.kind);
    if (!spec || !spec.fireInterval) return;
    if (emplacement.ammo <= 0) { this.showMessage('The nest is out of rounds'); return; }
    const last = this.localEmplacementFireAt.get(emplacement.id);
    if (last !== undefined && this.localTime - last < spec.fireInterval) return;

    const pitch = Math.max(-EMPLACEMENT_MAX_PITCH, Math.min(EMPLACEMENT_MAX_PITCH, this.player.pitch));
    if (emplacement.kind === 'cannon' || emplacement.kind === 'mortar') {
      const aim = emplacement.kind === 'mortar'
        ? this.crosshairAimPoint(emplacement.position, spec.minRange, spec.maxRange, emplacement.yaw)
        : null;
      if (emplacement.kind === 'mortar' && !aim) { this.showMessage('Aim the mortar at the ground ahead'); return; }
      // Offline rounds scatter like the server's: inside the ring, not on its
      // centre tile every shot.
      const impact = aim
        ? mortarImpactPoint(aim, emplacement.position, spec, (x, z) => this.world.getGroundHeight(x, z))
        : null;
      this.localEmplacementFireAt.set(emplacement.id, this.localTime);
      emplacement.ammo -= 1;
      this.fireLocalShell(emplacement, pitch, impact);
      this.autoLoadLocalDryGun(emplacement);
      this.applyEmplacements(this.localEmplacements);
      return;
    }

    this.localEmplacementFireAt.set(emplacement.id, this.localTime);
    emplacement.ammo -= 1;
    this.fireNestRound(emplacement, pitch);
    this.applyEmplacements(this.localEmplacements);
  }

  /** One round from a bot-manned cannon or mortar, through the same shell path
   *  the player's gun uses: a cannon fires flat at the elevation to its target,
   *  a mortar is solved onto the target's ground inside its landing ring. */
  private fireBotShell(gun: EmplacementSnapshot, target: { x: number; y: number; z: number }, pitch: number): void {
    const spec = emplacementSpec(gun.kind);
    if (!spec) return;
    let aim: Position | null = null;
    if (gun.kind === 'mortar') {
      const point = { x: target.x, y: this.world.getGroundHeight(target.x, target.z), z: target.z };
      aim = mortarImpactPoint(point, gun.position, spec, (x, z) => this.world.getGroundHeight(x, z));
    }
    this.localEmplacementFireAt.set(gun.id, this.localTime);
    gun.ammo -= 1;
    this.fireLocalShell(gun, pitch, aim);
    this.applyEmplacements(this.localEmplacements);
  }

  /** Keep a bot's shell gun fed: one pack from the team stock when the belt is
   *  down to a pack's worth, charged and loaded under the bench's whole-pack
   *  rule. Returns false when the stock or the belt leaves no room. */
  private botLoadsShellPack(gun: EmplacementSnapshot): boolean {
    const rounds = SHELL_PACK_ROUNDS[gun.kind];
    if (!rounds) return false;
    if (gun.ammo + rounds > emplacementAmmoCap(gun.kind)) return false;
    const workshop = this.workshops?.[gun.team];
    if (!workshop || workshop.stock < SHELL_PACK_COST) return false;
    workshop.stock -= SHELL_PACK_COST;
    gun.ammo += rounds;
    this.applyEmplacements(this.localEmplacements);
    return true;
  }

  /** One round from a manned MG nest, whoever mans it. The cone, muzzle,
   *  terrain and target rules are shared, so a bot-run nest is the same
   *  weapon balance the player's is. */
  private fireNestRound(
    emplacement: EmplacementSnapshot,
    pitch: number,
    options: { damage?: number; spread?: number } = {},
  ): void {
    const spec = emplacementSpec(emplacement.kind);
    if (!spec) return;
    const gunnerIsPlayer = emplacement.gunnerId === this.localPlayerId;
    if (gunnerIsPlayer) {
      this.sounds.rifleShot();
    } else {
      this.soundAt(emplacement.position, (distance, pan) => this.sounds.playDistantShot('rifle', distance, pan));
    }

    // A belt-fed nest hoses an area: every round walks off the aim line, so a
    // burst reads as a spray of tracers and impacts instead of one laser. The
    // cone opens with the distance the burst has to cover, matched to the same
    // probe the server uses so an offline nest sprays like an online one.
    const aim = emplacedShotDirection(emplacement.yaw, pitch, 0);
    const probeOrigin = new THREE.Vector3(
      emplacement.position.x + aim.x * 0.9,
      emplacement.position.y + EMPLACEMENT_GUN_HEIGHT,
      emplacement.position.z + aim.z * 0.9,
    );
    const probeDirection = new THREE.Vector3(aim.x, aim.y, aim.z);
    const engagement = this.nestEngagementRange(probeOrigin, probeDirection, spec.maxRange, emplacement.team);
    const direction = emplacedShotDirection(
      emplacement.yaw,
      pitch,
      options.spread ?? emplacementMgSpread(engagement, spec.maxRange),
    );
    const damageAt = (distance: number, headshot = false) =>
      options.damage ?? shooterDamage('nestRound', null, distance, headshot);
    const origin = {
      x: emplacement.position.x + direction.x * 0.9,
      y: emplacement.position.y + EMPLACEMENT_GUN_HEIGHT,
      z: emplacement.position.z + direction.z * 0.9,
    };
    // The round's path starts on the gun line even though the flash hangs on
    // the lower barrel model, so a 1-block wall in front is cleared.
    const shotOrigin = new THREE.Vector3(origin.x, origin.y, origin.z);
    const muzzle = new THREE.Vector3(origin.x, origin.y, origin.z);
    // Hang the flash on the barrel the player can see, not on the nest centre.
    const gunMesh = this.emplacementMeshes.get(emplacement.id);
    const muzzleMarker = gunMesh?.getObjectByName('emplacementMuzzle');
    if (gunMesh && muzzleMarker) {
      gunMesh.updateMatrixWorld(true);
      muzzleMarker.getWorldPosition(muzzle);
    }
    const rayDir = new THREE.Vector3(direction.x, direction.y, direction.z);
    const terrainHit = this.world.raycast(shotOrigin, rayDir, spec.maxRange);
    const maxDist = terrainHit ? terrainHit.distance : spec.maxRange;

    type NestTarget =
      | { kind: 'bot'; bot: Bot; distance: number; headshot: boolean }
      | { kind: 'player'; distance: number; headshot: boolean };
    const candidates: NestTarget[] = [];
    const consider = (x: number, y: number, z: number, kind: 'bot' | 'player', bot?: Bot) => {
      for (const [height, headshot] of [[1.55, true], [1.0, false]] as const) {
        const to = { x: x - origin.x, y: y + height - origin.y, z: z - origin.z };
        const along = to.x * direction.x + to.y * direction.y + to.z * direction.z;
        if (along <= 0 || along > maxDist) continue;
        const perp = Math.hypot(to.x - direction.x * along, to.y - direction.y * along, to.z - direction.z * along);
        if (perp > (headshot ? 0.35 : 0.6)) continue;
        candidates.push(kind === 'bot'
          ? { kind, bot: bot as Bot, distance: along, headshot }
          : { kind, distance: along, headshot });
      }
    };
    for (const bot of this.bots) {
      if (bot.isDead || bot.team === emplacement.team) continue;
      consider(bot.position.x, bot.position.y, bot.position.z, 'bot', bot);
    }
    if (this.playerTeam !== emplacement.team && !this.player.isDead && !this.isSpectating
      && this.localSeat()?.jeep.kind !== 'tank') {
      consider(this.player.position.x, this.player.position.y, this.player.position.z, 'player');
    }
    const best = candidates.length > 0
      ? candidates.reduce((nearest, candidate) => candidate.distance < nearest.distance ? candidate : nearest)
      : null;

    // Vehicle bodywork stops a burst, exactly as it does on the server: a nest
    // can wreck a jeep, and the jeep shields whoever is behind it.
    let jeepHit: { jeep: JeepSnapshot; distance: number } | null = null;
    for (const jeep of this.localJeeps) {
      if (jeep.wreck || jeep.team === emplacement.team) continue;
      const to = { x: jeep.position.x - origin.x, y: jeep.position.y + 1 - origin.y, z: jeep.position.z - origin.z };
      const along = to.x * direction.x + to.y * direction.y + to.z * direction.z;
      if (along <= 0 || along > maxDist) continue;
      const perp = Math.hypot(
        to.x - direction.x * along,
        to.y - direction.y * along,
        to.z - direction.z * along,
      );
      if (perp > 1.6) continue;
      if (!jeepHit || along < jeepHit.distance) jeepHit = { jeep, distance: along };
    }
    // A hostile build stops the burst exactly as it does on the server: the same
    // oriented box, the same priority against a body behind it. Without this a
    // manned nest chewed the scenery and the jeeps offline and left every enemy
    // structure untouched.
    const structureHit = rayCastBuilds(origin, rayDir, maxDist, emplacement.team, this.localEmplacements);
    if (structureHit && (!best || structureHit.distance <= best.distance)
      && (!jeepHit || structureHit.distance <= jeepHit.distance)) {
      this.createMuzzleFlash(muzzle, rayDir);
      this.createBulletTracer(muzzle, rayDir, structureHit.distance, 300);
      this.createImpactSparks(muzzle.clone().add(rayDir.clone().multiplyScalar(structureHit.distance)));
      this.damageLocalEmplacement(structureHit.build.id, damageAt(structureHit.distance));
      return;
    }

    if (jeepHit && (!best || jeepHit.distance <= best.distance)) {
      this.createMuzzleFlash(muzzle, rayDir);
      this.createBulletTracer(muzzle, rayDir, jeepHit.distance, 300);
      this.damageLocalJeep(jeepHit.jeep, damageAt(jeepHit.distance), 'smallArms');
      return;
    }

    // Slight terrain damage, mirroring the server: a round that reaches the
    // ground chips the voxel it hit.
    if (!best && terrainHit) {
      const { x, y, z } = terrainHit.voxelPos;
      this.world.damageVoxel(x, y, z, VOXEL_SHOT_DAMAGE);
    }

    // A round that strikes nothing falls short onto the ground under the end
    // of its range and chips the tile it lands on, rather than ending in
    // mid-air with a spark hanging there.
    let tracerDir = rayDir;
    let tracerDist = best ? best.distance : maxDist;
    let sparkAtEnd = !!best || !!terrainHit;
    if (!best && !terrainHit) {
      const drop = droppedShotImpact(origin, direction, spec.maxRange,
        (dropOrigin, dropDirection, max) => this.world.raycast(
          new THREE.Vector3(dropOrigin.x, dropOrigin.y, dropOrigin.z),
          new THREE.Vector3(dropDirection.x, dropDirection.y, dropDirection.z),
          max,
        ));
      if (drop) {
        tracerDir = new THREE.Vector3(drop.direction.x, drop.direction.y, drop.direction.z);
        tracerDist = drop.distance;
        sparkAtEnd = true;
        this.world.damageVoxel(drop.voxel.x, drop.voxel.y, drop.voxel.z, VOXEL_SHOT_DAMAGE);
      } else {
        tracerDist = Math.min(spec.maxRange, 60);
        sparkAtEnd = false;
      }
    }
    this.createMuzzleFlash(muzzle, rayDir);
    this.createBulletTracer(muzzle, tracerDir, tracerDist, 300, sparkAtEnd);
    if (!best) return;
    const impact = muzzle.clone().add(rayDir.clone().multiplyScalar(best.distance));
    const damage = damageAt(best.distance, best.headshot);
    if (best.kind === 'bot') {
      this.damageLocalBot(best.bot, damage, best.headshot, {
        team: emplacement.team,
        killer: gunnerIsPlayer ? 'you' : emplacement.gunnerId,
      });
      if (best.bot.isDead) this.createImpactSparks(impact);
    } else {
      this.damageLocalPlayerFromNest(emplacement, damage, best.headshot);
      if (this.player.isDead) this.createImpactSparks(impact);
    }
  }

  /** Distance an unspread nest round would cover before it meets something:
   *  an enemy body, a hostile jeep or build, or the ground. Mirrors the
   *  server's probe so the offline cone opens with the same range. */
  private nestEngagementRange(
    origin: THREE.Vector3,
    direction: THREE.Vector3,
    maxRange: number,
    team: 'red' | 'blue',
  ): number {
    let range = maxRange;
    const probeBody = (body: { x: number; y: number; z: number }) => {
      const hit = roundStrikesBody(origin, direction, body, range);
      if (hit) range = hit.distance;
    };
    for (const bot of this.bots) {
      if (bot.isDead || bot.team === team) continue;
      probeBody(bot.position);
    }
    if (this.playerTeam !== team && !this.player.isDead && !this.isSpectating) probeBody(this.player.position);
    for (const jeep of this.localJeeps) {
      if (jeep.wreck || jeep.team === team) continue;
      const to = {
        x: jeep.position.x - origin.x,
        y: jeep.position.y + 1 - origin.y,
        z: jeep.position.z - origin.z,
      };
      const along = to.x * direction.x + to.y * direction.y + to.z * direction.z;
      if (along <= 0 || along > range) continue;
      const perp = Math.hypot(
        to.x - direction.x * along,
        to.y - direction.y * along,
        to.z - direction.z * along,
      );
      if (perp <= 1.6) range = along;
    }
    const build = rayCastBuilds(origin, direction, range, team, this.localEmplacements);
    if (build) range = Math.min(range, build.distance);
    const terrain = this.world.raycast(origin, direction, range);
    if (terrain) range = Math.min(range, terrain.distance);
    return range;
  }

  /** Cannon rounds fly flat and fast; mortar rounds are solved onto `aim` so
   *  they drop exactly where the landing marker was drawn. */
  private fireLocalShell(emplacement: EmplacementSnapshot, pitch: number, aim: Position | null = null): void {
    const isMortar = emplacement.kind === 'mortar';
    if (isMortar && aim) {
      // Face the shot: a mortar always points at what it is firing at.
      emplacement.yaw = Math.atan2(-(aim.x - emplacement.position.x), -(aim.z - emplacement.position.z));
    }
    const forward = { x: -Math.sin(emplacement.yaw), z: -Math.cos(emplacement.yaw) };
    const speed = isMortar ? MORTAR_SHELL_SPEED : CANNON_SHELL_SPEED;
    const launchPitch = isMortar ? Math.max(pitch, Math.PI / 4) : pitch;
    const cosPitch = Math.cos(launchPitch);
    // Start where the server and the preview arc start: 1.6 m ahead on the gun
    // line for a cannon, 1.0 m ahead and lower for a mortar. A saved model can
    // move the muzzle marker, so the marker drives only the flash.
    const muzzleOffset = isMortar ? 1.0 : 1.6;
    const position = new THREE.Vector3(
      emplacement.position.x + forward.x * muzzleOffset,
      emplacement.position.y + (isMortar ? 1.2 : EMPLACEMENT_GUN_HEIGHT),
      emplacement.position.z + forward.z * muzzleOffset,
    );
    const solved = isMortar && aim
      ? ballisticVelocity(position, aim, MORTAR_SHELL_SPEED, EMPLACEMENT_SHELL_GRAVITY, 'high')
      : null;
    const velocity = solved
      ? new THREE.Vector3(solved.x, solved.y, solved.z)
      : new THREE.Vector3(
        forward.x * speed * cosPitch,
        Math.sin(launchPitch) * speed,
        forward.z * speed * cosPitch,
      );
    const mesh = this.createShellMesh(isMortar ? 'mortar' : 'cannon');
    mesh.position.copy(position);
    this.scene.add(mesh);
    this.localShells.push({
      id: `local_shell_${++this.localShellSeq}`,
      kind: isMortar ? 'mortar' : 'cannon',
      team: emplacement.team,
      // The gunner earns the kill: a bot in the seat is that bot's kill, while
      // an unmanned gun or the human's own seat is the human's row.
      owner: emplacement.gunnerId && emplacement.gunnerId !== this.localPlayerId
        ? emplacement.gunnerId
        : 'you',
      mesh,
      position,
      velocity,
      firedAt: this.localTime,
    });
    this.soundAt(emplacement.position, (distance, pan) => this.sounds.collapseAt(distance, pan));
    const muzzleMarker = this.emplacementMeshes.get(emplacement.id)
      ?.getObjectByName('emplacementMuzzle');
    const flashAt = muzzleMarker
      ? muzzleMarker.getWorldPosition(new THREE.Vector3())
      : position;
    this.createMuzzleFlash(flashAt, velocity.clone().normalize());
  }

  /** A flight mesh for one cannon or mortar round, from the shared box and
   *  material for its kind. Only the mesh object itself is new per shot. */
  private createShellMesh(kind: 'cannon' | 'mortar'): THREE.Mesh {
    this.shellGeometry ??= {
      cannon: new THREE.BoxGeometry(0.36, 0.36, 0.36),
      mortar: new THREE.BoxGeometry(0.48, 0.48, 0.48),
    };
    this.shellMaterial ??= {
      cannon: new THREE.MeshBasicMaterial({ color: 0x3a3a3a }),
      mortar: new THREE.MeshBasicMaterial({ color: 0x2b2b2b }),
    };
    return new THREE.Mesh(this.shellGeometry[kind], this.shellMaterial[kind]);
  }

  /** Step the offline shells; damage is resolved in one pass by the module. */
  private updateLocalShells(dt: number): void {
    if (this.localShells.length === 0) return;
    stepOfflineShells(
      this.localShells,
      dt,
      this.world,
      this.shellObstacles(),
      this.localTime,
      { bots: this.bots, jeeps: this.localJeeps, builds: this.localEmplacements },
      {
        // A round credits the gunner that fired it: a bot in the enemy seat is
        // not the human's kill, and the team counter follows the shell's side.
        damageBot: (shell, bot, damage) => {
          // A tank's crew sits behind its armour: the shell resolves against the
          // hull and must never kill the crew through it (the server's blast
          // loop skips a manned tank for the same reason).
          if (this.localBotSeat(bot.name)?.kind === 'tank') return;
          this.damageLocalBot(bot, damage, false, {
            team: shell.team, killer: shell.owner,
          }, 'shell');
        },
        damageJeep: (shell, jeep, damage) => this.damageLocalJeep(jeep, damage, shell.kind),
        damageBuild: (_shell, build, damage) => this.damageLocalEmplacement(build.id, damage),
        onExplode: (shell, impact, radius) => {
          this.explodeLocalShell(shell, impact, radius);
          this.scene.remove(shell.mesh);
        },
      },
    );
    // The module owns flight physics, so carry each live round's mesh along
    // with its position for this frame.
    for (const shell of this.localShells) {
      shell.mesh.position.set(shell.position.x, shell.position.y, shell.position.z);
    }
  }

  /** Blast visuals and the terrain crater. Victim damage was already resolved
   *  by `stepOfflineShells`; this path must never damage a body as well. */
  private explodeLocalShell(shell: { kind: 'cannon' | 'mortar'; velocity: Position }, impact: Position, radius: number): void {
    this.spawnBlast(impact, radius);
    this.soundAt(impact, (distance, pan) => this.sounds.collapseAt(distance, pan));
    // The same distance-driven crater the server carves, so an offline round
    // digs the hole the online one would and future explosives only have to
    // call the shared helper.
    const power = shell.kind === 'mortar' ? MORTAR_BLAST_DAMAGE : CANNON_BLAST_DAMAGE;
    // Chunks this crater breaks are thrown out from the impact point.
    this.debrisOrigin = new THREE.Vector3(impact.x, impact.y, impact.z);
    for (const { x, y, z, damage } of blastVoxelHits(impact, radius, power, (vx, vy, vz) => this.world.isSolid(vx, vy, vz), shell.velocity)) {
      this.world.damageVoxel(x, y, z, damage);
    }
    this.debrisOrigin = null;
  }

  /** Dev Mode: throw one frag from the camera. Bot Match and Online refuse. */
  private throwPlayerGrenade(): void {
    if (!this.devMode || this.gameMode === 'online' || this.player.isDead || this.isSpectating) return;
    if (this.mountedEmplacementId || this.drivingJeepId || this.ridingJeepId || this.benchMenuOpen) return;
    if (this.playerGrenades <= 0) {
      this.showMessage('🧨 No grenades left — respawn to restock');
      return;
    }
    if (this.grenadeCooldown > 0) return;
    if (this.localGrenades.length >= MAX_LIVE_GRENADES) return;
    const forward = this.player.getForward();
    const origin = this.player.position.clone()
      .add(new THREE.Vector3(0, 1.5, 0))
      .addScaledVector(forward, 0.45);
    this.spawnLocalGrenade(this.playerTeam, 'you', origin, this.solvePlayerThrow(origin));
    this.playerGrenades -= 1;
    this.grenadeCooldown = GRENADE_THROW_COOLDOWN_SECONDS;
    this.showMessage(`🧨 Grenade out · ${this.playerGrenades} left`);
  }

  /** Solve the human's throw onto the point under the crosshair, so a 14 m
   *  throw bursts at 14 m instead of flying a fixed 24 m/s far past it. The
   *  flight time grows with the range: it keeps the solve inside the throw's
   *  speed, and a long throw lands slower so the short cook-off does not carry
   *  it far. A throw the lob solve cannot fit (steeply uphill) falls back to
   *  the high arc; with no ground under the crosshair at all, the old flat
   *  toss is the last resort. */
  private solvePlayerThrow(origin: THREE.Vector3): THREE.Vector3 {
    const maxRange = ballisticRange(GRENADE_THROW_SPEED, GRENADE_GRAVITY);
    const aim = this.crosshairAimPoint(origin, 1.5, maxRange, this.player.yaw);
    if (aim) {
      const range = Math.hypot(aim.x - origin.x, aim.z - origin.z);
      const flightSeconds = grenadeThrowFlightSeconds(range);
      const solved = lobVelocity(origin, aim, GRENADE_THROW_SPEED, GRENADE_GRAVITY, flightSeconds)
        ?? ballisticVelocity(origin, aim, GRENADE_THROW_SPEED, GRENADE_GRAVITY, 'high');
      if (solved) return new THREE.Vector3(solved.x, solved.y, solved.z);
    }
    const velocity = this.player.getForward().multiplyScalar(GRENADE_THROW_SPEED);
    velocity.y += 1.8;
    return velocity;
  }

  /** One life's frag stack: Dev Mode refills it, every other mode owns none. */
  private grantPlayerGrenades(): void {
    this.playerGrenades = grenadesForMode(this.devMode);
    this.grenadeCooldown = 0;
  }

  private grantBotGrenades(bot: Bot): void {
    bot.grenades = grenadesForMode(this.devMode);
    bot.grenadeCooldown = 0;
  }

  /** Online: ask the server to throw one frag from the camera. The server owns
   *  the stack, cooldown, flight, blast and crater; the client only renders the
   *  events it sends back. */
  private throwOnlineGrenade(): void {
    if (this.gameMode !== 'online' || this.player.isDead || this.isSpectating) return;
    if (this.mountedEmplacementId || this.drivingJeepId || this.ridingJeepId || this.benchMenuOpen) return;
    if (this.playerGrenades <= 0) {
      this.showMessage('🧨 No grenades left — respawn to restock');
      return;
    }
    if (this.grenadeCooldown > 0) return;
    if (this.onlineGrenades.length >= MAX_LIVE_GRENADES) return;
    this.networkClient?.sendThrowGrenade();
  }

  /** One live grenade with its mesh. Shared geometry/material; the mesh is
   *  removed on burst or at a round reset, never disposed per throw. */
  private spawnLocalGrenade(team: Team, owner: string, from: THREE.Vector3, velocity: THREE.Vector3): void {
    if (this.localGrenades.length >= MAX_LIVE_GRENADES) return;
    this.grenadeGeometry ??= new THREE.BoxGeometry(0.24, 0.24, 0.24);
    this.grenadeMaterial ??= new THREE.MeshLambertMaterial({ color: 0x3d4a33 });
    const mesh = new THREE.Mesh(this.grenadeGeometry, this.grenadeMaterial);
    mesh.position.copy(from);
    this.scene.add(mesh);
    const throwAudio = this.soundsAt(from);
    this.sounds.grenadeThrow(throwAudio.distance, throwAudio.pan);
    this.localGrenades.push({
      id: `local_grenade_${++this.localGrenadeSeq}`,
      team,
      owner,
      position: from.clone(),
      velocity: velocity.clone(),
      thrownAt: this.localTime,
      landedAt: null,
      mesh,
    });
  }

  /** One server-owned frag, drawn locally with the same flight and bounce the
   *  server steps. The fuse is left to the server's `grenadeExploded` event, so
   *  the visual never removes a round the server still has in the air. */
  private spawnOnlineGrenade(msg: any): void {
    if (!msg || typeof msg.id !== 'string' || !msg.position || !msg.velocity) return;
    if (!this.onlineGrenades) this.onlineGrenades = [];
    if (this.onlineGrenades.length >= MAX_LIVE_GRENADES) return;
    if (this.onlineGrenades.some((g) => g.id === msg.id)) return;
    this.grenadeGeometry ??= new THREE.BoxGeometry(0.24, 0.24, 0.24);
    this.grenadeMaterial ??= new THREE.MeshLambertMaterial({ color: 0x3d4a33 });
    const mesh = new THREE.Mesh(this.grenadeGeometry, this.grenadeMaterial);
    mesh.position.set(msg.position.x, msg.position.y, msg.position.z);
    this.scene.add(mesh);
    const throwAudio = this.soundsAt(msg.position);
    this.sounds.grenadeThrow(throwAudio.distance, throwAudio.pan);
    this.onlineGrenades.push({
      id: msg.id,
      team: msg.team === 'red' ? 'red' : 'blue',
      owner: typeof msg.ownerId === 'string' ? msg.ownerId : '',
      position: { x: msg.position.x, y: msg.position.y, z: msg.position.z },
      velocity: { x: msg.velocity.x, y: msg.velocity.y, z: msg.velocity.z },
      thrownAt: 0,
      landedAt: null,
      mesh,
    });
    if (msg.ownerId === this.localPlayerId) {
      this.showMessage(`🧨 Grenade out · ${this.playerGrenades} left`);
    }
  }

  /** Step the online frag visuals. `time = 0` keeps the shared stepper from
   *  running its fuse: the server's `grenadeExploded` event owns the burst. */
  private updateOnlineGrenades(dt: number): void {
    if (!this.onlineGrenades || this.onlineGrenades.length === 0) return;
    stepOfflineGrenades(
      this.onlineGrenades,
      dt,
      this.world,
      this.shellObstacles(),
      0,
      { bots: [], jeeps: [], builds: [], player: null, playerTeam: 'blue' },
      {
        damageBot: () => {}, damageJeep: () => {}, damageBuild: () => {}, damagePlayer: () => {},
        onBounce: () => {},
        onExplode: () => {},
      },
    );
    for (const grenade of this.onlineGrenades) {
      grenade.mesh.position.set(grenade.position.x, grenade.position.y, grenade.position.z);
    }
  }

  /** A bot throws at a point it is not looking straight at: a flat, full-speed
   *  throw solved onto the ground (botGrenadeThrow), with skill-scaled landing
   *  error so a marksman is not a mortar. The exact throw is traced before it
   *  leaves the hand and refused if it would come down on the cover in front of
   *  the thrower, so a bot boxed in by terrain keeps its frag for a throw that
   *  actually clears instead of dropping it at its own feet. */
  private throwBotGrenade(bot: Bot, aim: THREE.Vector3): boolean {
    if (!this.devMode || this.localGrenades.length >= MAX_LIVE_GRENADES) return false;
    const origin = bot.position.clone().add(new THREE.Vector3(0, 1.5, 0));
    const spread = (1 - bot.skill) * 2.5;
    const target = new THREE.Vector3(
      aim.x + (Math.random() - 0.5) * spread * 2,
      0,
      aim.z + (Math.random() - 0.5) * spread * 2,
    );
    target.y = this.world.getGroundHeight(target.x, target.z) + 0.35;
    // A flat, full-speed throw: inside the 7–30 m band it leaves the hand at
    // 5–20°, a frag thrown in the target's direction, not lobbed up at 75°. The
    // fuse starts on the landing, so the burst still cooks off on the target.
    const solved = botGrenadeThrow(origin, target);
    if (!solved) return false;
    if (!grenadeThrowClears(origin, solved, bot.team, this.world, this.shellObstacles())) return false;
    this.spawnLocalGrenade(bot.team, bot.name, origin, new THREE.Vector3(solved.x, solved.y, solved.z));
    return true;
  }

  /** The enemy bodies a bot could throw at, nearest first: inside the throw band
   *  and either behind cover (no line of sight) or part of a cluster. Bodies
   *  only; a wall is what the rifle and the bench guns are for. A list rather
   *  than one body, because the throw that clears is worth more than the
   *  closest body: a blocked throw repositions onto the next one. */
  private findBotGrenadeAims(bot: Bot): THREE.Vector3[] {
    const candidates: Array<{ pos: THREE.Vector3; velocity: THREE.Vector3; team: Team }> = [];
    if (bot.team !== this.playerTeam && !this.player.isDead) {
      candidates.push({
        pos: this.player.position,
        velocity: this.player.velocity ?? new THREE.Vector3(),
        team: this.playerTeam,
      });
    }
    for (const other of this.bots) {
      if (other === bot || other.isDead || other.team === bot.team) continue;
      candidates.push({
        pos: other.position,
        velocity: other.velocity ?? new THREE.Vector3(),
        team: other.team,
      });
    }
    const aims: Array<{ aim: THREE.Vector3; distance: number }> = [];
    for (const candidate of candidates) {
      const flat = Math.hypot(candidate.pos.x - bot.position.x, candidate.pos.z - bot.position.z);
      if (flat < GRENADE_BOT_MIN_RANGE || flat > GRENADE_BOT_MAX_RANGE) continue;
      const chest = candidate.pos.clone().add(new THREE.Vector3(0, 1.1, 0));
      // Lead the throw: a flat throw is in the air under a second, so the lead
      // is a stride or two, not a dozen metres. Solved with the arc the throw
      // will actually fly, so the lead is where the frag comes down.
      const landed = (x: number, z: number) => this.world.getGroundHeight(x, z) + 0.35;
      const hand = bot.position.clone().add(new THREE.Vector3(0, 1.5, 0));
      const aimPoint = leadPoint(
        chest, candidate.velocity, hand.y,
        (point) => botGrenadeThrow(hand, { x: point.x, y: landed(point.x, point.z), z: point.z }),
        GRENADE_GRAVITY, landed,
      );
      const behindCover = !this.botCanSee(bot, chest);
      const cluster = candidates.filter((other) => Math.hypot(
        other.pos.x - candidate.pos.x, other.pos.z - candidate.pos.z,
      ) <= GRENADE_BOT_CLUSTER_RADIUS).length;
      if (!behindCover && cluster < 2) continue;
      aims.push({ aim: new THREE.Vector3(aimPoint.x, aimPoint.y, aimPoint.z), distance: flat });
    }
    aims.sort((a, b) => a.distance - b.distance);
    return aims.slice(0, BOT_GRENADE_AIM_CANDIDATES).map((entry) => entry.aim);
  }

  /** Step the offline grenades and route each blast through the same damage
   *  helpers the guns use. Damage is resolved in one pass by the module. */
  private updateLocalGrenades(dt: number): void {
    this.grenadeCooldown = Math.max(0, this.grenadeCooldown - dt);
    if (!this.devMode || this.localGrenades.length === 0) return;
    stepOfflineGrenades(
      this.localGrenades,
      dt,
      this.world,
      this.shellObstacles(),
      this.localTime,
      {
        bots: this.bots,
        jeeps: this.localJeeps,
        builds: this.localEmplacements,
        player: this.player,
        playerTeam: this.playerTeam,
      },
      {
        damageBot: (grenade, bot, damage) => {
          // The hull takes the frag; a crewed tank's bot must not take the
          // anti-personnel blast through the armour as well.
          if (this.localBotSeat(bot.name)?.kind === 'tank') return;
          this.damageLocalBot(bot, damage, false, {
            team: grenade.team,
            killer: grenade.owner === 'you' ? 'you' : grenade.owner,
          }, 'grenade');
        },
        damageJeep: (_grenade, jeep, damage) => this.damageLocalJeep(jeep, damage, 'grenade'),
        damageBuild: (_grenade, build, damage) => this.damageLocalEmplacement(build.id, damage),
        damagePlayer: (grenade, _player, damage) => {
          // A tank hull already took the frag's armour check; the crew inside
          // must not also take the anti-personnel blast through the armour.
          if (this.localSeat()?.jeep.kind === 'tank') return;
          this.damageLocalPlayerFromGrenade(grenade, damage);
        },
        onBounce: (_grenade, impact, speed) => {
          const { distance, pan } = this.soundsAt(impact);
          this.sounds.grenadeBounce(distance, pan, speed);
        },
        onExplode: (grenade, impact, radius) => {
          this.explodeLocalGrenade(grenade, impact, radius);
          this.scene.remove(grenade.mesh);
        },
      },
    );
    for (const grenade of this.localGrenades) {
      grenade.mesh.position.set(grenade.position.x, grenade.position.y, grenade.position.z);
    }
  }

  /** Blast visuals and the light crater; the module already applied the damage. */
  private explodeLocalGrenade(grenade: OfflineGrenade, impact: Position, radius: number): void {
    this.spawnBlast(impact, radius);
    const { distance, pan } = this.soundsAt(impact);
    this.sounds.grenadeBlast(distance, pan);
    this.debrisOrigin = new THREE.Vector3(impact.x, impact.y, impact.z);
    for (const { x, y, z, damage } of blastVoxelHits(
      impact, radius, GRENADE_CRATER_POWER,
      (vx, vy, vz) => this.world.isSolid(vx, vy, vz), grenade.velocity,
    )) {
      this.world.damageVoxel(x, y, z, damage);
    }
    this.debrisOrigin = null;
  }

  /** A finished round and a brand-new server session both start on the map the
   *  server booted with: the terrain goes back to pristine, loose and falling
   *  blocks go, and no grenade or shell stays in the air. */
  private resetWorldState(): void {
    // Test harnesses build a Game with Object.create, so the world and its
    // projectiles can be absent where the handlers still run (a socket test
    // drives `init`); a real Game always has all of them.
    if (!this.world) return;
    this.world.resetTerrain();
    this.voxelDebris.clear();
    this.fallingBlocks.clear();
    this.clearLocalGrenades();
    this.clearOnlineGrenades();
    this.clearServerShells();
  }

  /** A fresh session may follow a server restart, and then nothing the client
   *  still holds from the old session exists on the server any more: its map
   *  changes and bodies go with it. The server's own voxel changes are applied
   *  later in the init handler, on top of this clean slate. */
  private resetSessionState(): void {
    this.resetWorldState();
    for (const remote of this.remotePlayers.values()) {
      this.scene.remove(remote.mesh);
      // Bodies from the old session are gone for good, and so are their labels.
      this.nameTags.remove(remote.nameTag);
    }
    this.remotePlayers.clear();
  }

  /** Drop every shell still in the air and its mesh (round restart or a new
   *  session): the server clears its own shells, so a client that kept them
   *  would fly last round's rounds across a fresh map. */
  private clearServerShells(): void {
    if (!this.shells) return;
    for (const shell of this.shells.values()) {
      this.scene?.remove(shell.mesh);
    }
    this.shells.clear();
  }

  /** Drop every live grenade and its mesh (round restart). */
  private clearLocalGrenades(): void {
    // Test harnesses build a Game without class field initializers; a round
    // reset there has no live rounds and no scene to remove them from.
    if (!this.localGrenades) return;
    for (const grenade of this.localGrenades) this.scene?.remove(grenade.mesh);
    this.localGrenades.length = 0;
  }

  /** Drop every server-owned frag visual (round restart or new session). */
  private clearOnlineGrenades(): void {
    if (!this.onlineGrenades) return;
    for (const grenade of this.onlineGrenades) this.scene?.remove(grenade.mesh);
    this.onlineGrenades.length = 0;
  }

  /** An enemy grenade that found the local player: the same death bookkeeping
   *  a bot's rifle uses, credited to the thrower when it was a bot. */
  private damageLocalPlayerFromGrenade(grenade: OfflineGrenade, damage: number): void {
    if (this.player.isDead) return;
    if (this.localSpawnShielded()) return;
    this.playerLastHitAt = Date.now();
    this.player.takeDamage(damage);
    this.player.addCameraShake(0.28);
    this.sounds.hurt();
    if (!this.player.isDead) return;
    if (this.player.carryingFlag) {
      const enemyF = this.playerTeam === 'blue' ? this.redFlag : this.blueFlag;
      if (enemyF) {
        enemyF.carrier = null;
        enemyF.isDropped = true;
        enemyF.dropTimer = 30;
        const dropY = this.world.getGroundHeight(this.player.position.x, this.player.position.z);
        enemyF.currentPos.set(this.player.position.x, dropY, this.player.position.z);
        enemyF.mesh.position.copy(enemyF.currentPos);
        enemyF.mesh.visible = true;
        this.showMessage(`🚩 ${enemyF.team.toUpperCase()} flag was dropped!`);
      }
      this.player.carryingFlag = false;
    }
    if (grenade.owner !== 'you') this.bumpLocalStat(grenade.owner, 'kills');
    if (grenade.team === 'blue') this.blueKills++; else this.redKills++;
    this.sounds.killSound();
    const thrower = grenade.owner === 'you' ? 'Your own' : `${grenade.owner}'s`;
    this.showMessage(`☠️ ${thrower} grenade eliminated you!`);
  }

  /** The orange fireball over a blast, shared by shell craters and a jeep that
   *  scuttles itself after sitting abandoned. It is a cluster of small cubes
   *  that expands briefly, then fades. */
  private spawnBlast(position: Position, radius: number): void {
    const material = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false });
    const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, BLAST_VOXELS.length);
    const matrix = new THREE.Matrix4();
    const quaternion = new THREE.Quaternion();
    const offset = new THREE.Vector3();
    const scale = new THREE.Vector3();
    const color = new THREE.Color();
    for (let i = 0; i < BLAST_VOXELS.length; i++) {
      const [x, y, z, size, tint] = BLAST_VOXELS[i];
      offset.set(x, y, z);
      scale.setScalar(size);
      matrix.compose(offset, quaternion, scale);
      mesh.setMatrixAt(i, matrix);
      color.setHex(tint);
      mesh.setColorAt(i, color);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.position.set(position.x, position.y, position.z);
    mesh.scale.setScalar(radius * 0.65);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    this.shellBlasts.push({ mesh, material, until: performance.now() / 1000 + 0.35 });
  }

  /** Start a wreck's three-minute clock at the moment it is destroyed, not when
   *  the next vehicle tick first notices it. */
  private markLocalJeepWreck(jeep: JeepSnapshot): void {
    this.localWreckExpiry.set(`jeep:${jeep.id}`, this.localTime + WRECK_LIFETIME_SECONDS);
  }

  /** Put a bot crew back on its feet and end its errand. The local player's seat
   *  is the caller's business: it owns the camera and weapon visibility. */
  private releaseLocalJeepCrew(jeep: JeepSnapshot): void {
    const driver = jeep.driverId ? this.bots.find(bot => bot.name === jeep.driverId) : undefined;
    if (driver) this.abandonBotJeepMission(driver);
    this.releaseLocalBotPassenger(jeep);
  }

  /** The team and kind a wreck message names: "Blue tank". */
  private wreckName(vehicle: JeepSnapshot): string {
    return `${vehicle.team === 'blue' ? 'Blue' : 'Red'} ${vehicle.kind === 'tank' ? 'tank' : 'jeep'}`;
  }

  /** Damage a client-owned jeep. At zero HP it wrecks and puts its crew out. */
  private damageLocalJeep(jeep: JeepSnapshot, damage: number, source: VehicleDamageSource = 'smallArms'): void {
    if (jeep.wreck || !(damage > 0)) return;
    const taken = vehicleDamageTaken(jeep.kind, source, damage);
    if (!(taken > 0)) return;
    // Vehicles keep whole HP, so a fractional hit is rounded once here.
    jeep.hp = Math.max(0, jeep.hp - Math.max(1, Math.round(taken)));
    // Every source that gets through the armour leaves a mark on the hull: a
    // frag burst beside a jeep still has to look like it did something.
    this.burstHullSparks(jeep.id, jeep.position);
    if (source === 'smallArms') {
      const { distance, pan } = this.soundsAt(jeep.position);
      this.sounds.jeepHullHit(distance, pan);
    }
    if (jeep.hp > 0) { this.applyJeeps(this.localJeeps); return; }

    jeep.wreck = true;
    jeep.speed = 0;
    this.markLocalJeepWreck(jeep);
    // Before the seats are cleared: a riding bot is hidden, so releasing it is
    // the only way its body comes back and its errand ends.
    this.releaseLocalJeepCrew(jeep);
    if (this.drivingJeepId === jeep.id) {
      this.drivingJeepId = null;
      this.player.clearKeys();
      this.weaponContainer.visible = !this.isSpectating;
    }
    if (this.ridingJeepId === jeep.id) {
      this.ridingJeepId = null;
      this.weaponContainer.visible = !this.isSpectating;
    }
    jeep.driverId = null;
    jeep.passengerId = null;
    this.showMessage(`💥 ${this.wreckName(jeep)} destroyed!`);
    this.soundAt(jeep.position, (distance, pan) => this.sounds.collapseAt(distance, pan));
    this.applyJeeps(this.localJeeps);
  }

  /** Damage a build offline; a wrecked one takes its gunner down with it. */
  private damageLocalEmplacement(id: string, damage: number): void {
    const emplacement = this.localEmplacements.find(e => e.id === id);
    if (!emplacement || emplacement.wreck) return;
    const spec = emplacementSpec(emplacement.kind);
    if (!spec || !(damage > 0)) return;
    // Builds keep whole HP, so a fractional hit is rounded once here.
    emplacement.hp = Math.max(0, emplacement.hp - Math.max(1, Math.round(damage)));
    const snapshot = this.emplacedSnapshots.get(id);
    if (snapshot) snapshot.hp = emplacement.hp;
    this.updateHealthBarVisibility(id, emplacement.hp, spec.maxHp);
    this.emplacementFlashes.set(id, {
      until: performance.now() + HIT_FLASH_SECONDS * 1000,
      color: new THREE.Color(0xffffff),
    });
    if (emplacement.hp > 0) return;
    if (this.mountedEmplacementId === id) this.dismountLocalEmplacement(true);
    const botGunner = emplacement.gunnerId ? this.bots.find(b => b.name === emplacement.gunnerId) : undefined;
    if (botGunner) { botGunner.nestId = null; botGunner.nestIdleTimer = 0; botGunner.nestCooldown = 8; }
    emplacement.wreck = true;
    emplacement.gunnerId = null;
    emplacement.ammo = 0;
    emplacement.stock = 0;
    this.localEmplacementFireAt.delete(id);
    this.localWreckExpiry.set(`build:${id}`, this.localTime + WRECK_LIFETIME_SECONDS);
    this.applyEmplacements(this.localEmplacements);
    // The same crash lands on the enemy's build when the player shoots one, so
    // the line has to say whose it was.
    this.showMessage(emplacement.team === this.playerTeam
      ? `💥 Your ${emplacement.kind} was destroyed — it is smoking out`
      : `💥 Enemy ${emplacement.kind} destroyed — it is smoking out`);
  }

  /** Shots from a build land like player shots: hp, flinch, hit marker, and the
   *  scoring team's kill counter plus the flag drop when the target goes down.
   *  A bot-manned nest passes its own team and silences the player's HUD cue. */
  /** Damage a local bot and, if the hit kills it, tally the kill. `credit`
   *  names who gets it and whose team counter moves; a null killer is an
   *  unattributed death. It is required, so no call site can forget the
   *  credit the way the scoreboard rows once forgot the tallies. */
  private damageLocalBot(
    bot: Bot, damage: number, headshot: boolean,
    credit: { team: Team; killer: string | null },
    cause: 'emplacement' | 'grenade' | 'shell' = 'emplacement',
  ): void {
    // `'you'` is the human's row key, so the killer id also says whether this
    // kill is the player's to be told about: no separate flag can disagree.
    const byPlayer = credit.killer === 'you';
    if (bot.isDead) return;
    // A shielded fresh spawn or a fresh carrier takes nothing, like the server's.
    if (bot.spawnProtectedUntil > Date.now() || (bot.carryingFlag && bot.carrierEscapeUntil > this.localTime)) return;
    bot.hp -= damage;
    bot.lastDamageTime = Date.now();
    // Remember the shooter: findNearestEnemy turns on them before it looks for
    // the nearest body. A bot's own name never counts (it cannot shoot itself).
    if (credit.killer && credit.killer !== bot.name) {
      bot.lastAttackerName = credit.killer;
      bot.lastAttackedAt = Date.now();
    }
    bot.flinchTimer = 0.22;
    if (byPlayer) {
      this.hitMarkerTimer = 0.25;
      this.sounds.hitMarker();
      if (headshot) this.sounds.headshot();
    }
    if (bot.hp > 0) {
      this.updateBotNameTag(bot, bot.hp < bot.maxHp * BOT_WOUNDED_HP_FRACTION ? '🏃 TACTICAL RETREAT' : '⚡ UNDER HOSTILE ATTACK!', '#ff4444');
      return;
    }
    bot.isDead = true;
    if (bot.nestId) this.releaseBotNest(bot, false);
    this.spawnDeathVoxels(bot.mesh, bot.position);
    this.ragdolls.spawn(bot.mesh, bot.position, bot.mesh.rotation.y);
    bot.mesh.visible = false;
    bot.respawnTimer = DEFAULT_RESPAWN_SECONDS;
    if (bot.carryingFlag) {
      const carried = bot.team === 'blue' ? this.redFlag : this.blueFlag;
      if (carried) {
        carried.carrier = null;
        carried.isDropped = true;
        carried.dropTimer = 30;
        const dropY = this.world.getGroundHeight(bot.position.x, bot.position.z);
        carried.currentPos.set(bot.position.x, dropY, bot.position.z);
        carried.mesh.position.copy(carried.currentPos);
        carried.mesh.visible = true;
        this.showMessage(`🚩 ${carried.team.toUpperCase()} flag was dropped by ${bot.name}!`);
      }
      bot.carryingFlag = false;
    }
    if (credit.killer) this.bumpLocalStat(credit.killer, 'kills');
    this.bumpLocalStat(bot.name, 'deaths');
    if (credit.team === 'blue') this.blueKills++; else this.redKills++;
    if (byPlayer) {
      this.sounds.killSound();
      this.showMessage(`🎯 Your ${cause} killed ${bot.name}${headshot ? ' (HEADSHOT!)' : ''}`);
    }
  }

  /** A nest round that found the local player. Same damage, shake and death
   *  bookkeeping a bot's rifle uses, credited to the nest's team. */
  private damageLocalPlayerFromNest(nest: EmplacementSnapshot, damage: number, headshot: boolean): void {
    if (this.localSpawnShielded()) return;
    this.playerLastHitAt = Date.now();
    this.player.takeDamage(damage);
    this.player.addCameraShake(headshot ? 0.32 : 0.18);
    this.sounds.hurt();
    if (!this.player.isDead) {
      if (headshot) this.showMessage('💥 MG nest headshot!');
      return;
    }
    if (this.player.carryingFlag) {
      const enemyF = this.playerTeam === 'blue' ? this.redFlag : this.blueFlag;
      if (enemyF) {
        enemyF.carrier = null;
        enemyF.isDropped = true;
        enemyF.dropTimer = 30;
        const dropY = this.world.getGroundHeight(this.player.position.x, this.player.position.z);
        enemyF.currentPos.set(this.player.position.x, dropY, this.player.position.z);
        enemyF.mesh.position.copy(enemyF.currentPos);
        enemyF.mesh.visible = true;
        this.showMessage(`🚩 ${enemyF.team.toUpperCase()} flag was dropped!`);
      }
      this.player.carryingFlag = false;
    }
    // The player's own death is tallied by the frame that observes it; this is
    // the gunner's kill.
    if (nest.gunnerId && nest.gunnerId !== this.localPlayerId) this.bumpLocalStat(nest.gunnerId, 'kills');
    if (nest.team === 'blue') this.blueKills++; else this.redKills++;
    this.sounds.killSound();
    this.showMessage(`☠️ A ${nest.team} MG nest eliminated you!`);
  }

  /** G/E at a forward crate offline: blocks in so a squad can resupply away
   *  from the pad, or back out into the player's build inventory. */
  private useLocalSupplyCrate(crate: EmplacementSnapshot, action: 'deposit' | 'draw'): void {
    if (this.player.isDead) return;
    if (this.distanceToPoint(crate.position.x, crate.position.y, crate.position.z) > EMPLACEMENT_USE_REACH) {
      this.showMessage('Walk up to the crate to use it');
      return;
    }
    if (action === 'deposit') {
      const amount = Math.min(this.depositable, SUPPLY_CRATE_CAPACITY - crate.stock);
      if (amount <= 0) { this.showMessage(crate.stock >= SUPPLY_CRATE_CAPACITY ? 'The crate is full' : 'Mine blocks to fill the crate'); return; }
      crate.stock += amount;
      this.depositable -= amount;
      this.showMessage(`📦 Stored ${amount} blocks · crate ${crate.stock}/${SUPPLY_CRATE_CAPACITY}`);
    } else {
      if (crate.stock <= 0) { this.showMessage('The crate is empty'); return; }
      const amount = Math.min(SUPPLY_CRATE_DRAW, crate.stock);
      crate.stock -= amount;
      this.inventory += amount;
      this.showMessage(`📦 Drew ${amount} blocks · carrying ${this.inventory}`);
    }
    this.applyEmplacements(this.localEmplacements);
  }

  /** Pick one bot per team to run a jeep errand. It is a demo of the vehicle
   *  roadmap, so the errands repeat on a cooldown rather than once. */
  private assignBotJeepMissions(): void {
    // Workshops only exist while the field systems run, so they are the gate.
    if (!this.workshops) return;
    for (const team of ['blue', 'red'] as const) {
      const drivers = [...this.botJeepMissions.keys()].filter(name => this.bots.find(bot => bot.name === name)?.team === team).length;
      if (drivers >= BOT_JEEP_MAX_DRIVERS_PER_TEAM) continue;
      if (this.localTime < (this.botJeepTeamReadyAt.get(team) ?? 0)) continue;
      const workshop = this.workshops[team].position;
      // A driverless jeep near the shop is fair game, unless the player is
      // standing at it: their build should not be taken out from under them.
      const waiting = this.localJeeps.find(jeep => jeep.kind === 'jeep' && jeep.team === team && !jeep.wreck && !jeep.driverId &&
        Math.hypot(jeep.position.x - workshop.x, jeep.position.z - workshop.z) <= 30 &&
        Math.hypot(jeep.position.x - this.player.position.x, jeep.position.z - this.player.position.z) > 12);
      const spec = vehicleSpec('jeep');
      const live = this.localJeeps.filter(jeep => jeep.kind === 'jeep' && jeep.team === team && !jeep.wreck).length;
      // A new jeep is bought only on the team's jeep turn; boarding a parked
      // one costs nothing and stays available on any turn.
      const canBuy = this.localSpendTurnIs(team, 'jeep');
      if (!waiting && (!canBuy || this.workshops[team].stock < spec.cost || live >= this.customVehicleLimit('jeep'))) continue;
      const candidates = this.bots.filter(bot => bot.team === team && !bot.isDead && !bot.carryingFlag &&
        !bot.tunnelRat && !this.botJeepMissions.has(bot.name) &&
        Math.hypot(bot.position.x - workshop.x, bot.position.z - workshop.z) < 140);
      if (candidates.length === 0) continue;
      candidates.sort((a, b) => Math.hypot(a.position.x - workshop.x, a.position.z - workshop.z) -
        Math.hypot(b.position.x - workshop.x, b.position.z - workshop.z));
      const bot = candidates[0];
      this.botJeepMissions.set(bot.name, {
        kind: 'jeep',
        phase: waiting ? 'board' : 'workshop',
        jeepId: waiting ? waiting.id : null,
        boardWaitAt: 0,
        startedAt: this.localTime, lastProgressAt: this.localTime,
        lastPos: { x: bot.position.x, z: bot.position.z }, recoveries: 0, reverseUntil: 0,
        route: [], nextRouteAt: 0, walls: new Set(),
        plannedSteering: 0, plannedThrottle: 1, nextPlanAt: 0,
      });
      this.updateBotNameTag(bot, '🚙 JEEP DETAIL', '#fbbf24');
    }
  }

  /** A team sends a driver and an MG gunner to field one tank. Bot Match and
   *  Dev Mode both run it.
   *  The tank is a 120-block purchase, so once the opening minutes are over the
   *  shop's turn is held on the tank while the squad saves, other purchases
   *  wait, and the errand starts the moment the stock can pay for it. That is
   *  what keeps a tank from arriving at the whistle or never arriving at all.
   *  The driver builds and steers, the gunner mans the cupola, and both fire
   *  the seat they hold. */
  private assignBotTankMissions(): void {
    if (!this.workshops || this.roundPhase !== 'live') return;
    const spec = vehicleSpec('tank');
    for (const team of ['blue', 'red'] as const) {
      const workshopHere = this.workshops[team].position;
      // A tank whose crew died or bailed is still a tank: the squad re-mans it
      // near the pad instead of leaving it parked or paying for a second one.
      const waiting = this.localJeeps.find(vehicle => vehicle.kind === 'tank' && vehicle.team === team &&
        !vehicle.wreck && !vehicle.driverId && !vehicle.passengerId &&
        Math.hypot(vehicle.position.x - workshopHere.x, vehicle.position.z - workshopHere.z) <= 120);
      // An errand already on its way is the answer: its walking, building and
      // driving must not read as "wanted nothing" and hand the turn back. One
      // team's detail does not hold the other's.
      if ([...this.botJeepMissions.entries()].some(([name, mission]) =>
        mission.kind === 'tank' && this.bots.find(bot => bot.name === name)?.team === team)) continue;
      if (!waiting && !this.tankWanted(team)) {
        // Nothing to buy or re-man: a save that finished (or a window that
        // closed) must not keep holding the shop's turn.
        if (this.localSpendTurn[team] === 'tank') this.advanceLocalSpendTurn(team);
        continue;
      }
      if (this.localTime < (this.botJeepTeamReadyAt.get(team) ?? 0)) continue;
      if (!waiting && this.workshops[team].stock < spec.cost) {
        // A squad with no jeep at all gets the jeep turn through while it
        // saves. A 120-block reserve held for minutes otherwise starves the
        // whole rotation, and the tank is the only thing that buys: the jeep
        // detail is 40 blocks and the reserve takes the shop straight back.
        const jeepMissing = !this.localJeeps.some(vehicle =>
          vehicle.kind === 'jeep' && vehicle.team === team && !vehicle.wreck);
        if (jeepMissing && this.workshops[team].stock >= vehicleSpec('jeep').cost) {
          // The jeep detail keeps the shop until its hull exists. Taking the
          // turn back mid-errand is what made the purchase silently never land.
          if (this.localSpendTurn[team] !== 'jeep') {
            this.localSpendTurn[team] = 'jeep';
            this.localSpendTurnAt[team] = this.localTime;
          }
          continue;
        }
        // Saving: hold the turn so nests and jeeps do not spend the tank's
        // 200 while the miners fill the shop.
        if (this.localSpendTurn[team] !== 'tank') {
          this.localSpendTurn[team] = 'tank';
          this.localSpendTurnAt[team] = this.localTime;
        }
        continue;
      }
      const workshop = workshopHere;
      const free = this.bots.filter(bot => bot.team === team && !bot.isDead && !bot.carryingFlag &&
        !bot.tunnelRat && !bot.nestId && !this.botJeepMissions.has(bot.name) &&
        !this.botLogistics.has(bot.name) && !this.botTankGunners.has(bot.name) &&
        Math.hypot(bot.position.x - workshop.x, bot.position.z - workshop.z) < 140);
      if (free.length === 0) continue;
      free.sort((a, b) => Math.hypot(a.position.x - workshop.x, a.position.z - workshop.z) -
        Math.hypot(b.position.x - workshop.x, b.position.z - workshop.z));
      const driver = free[0];
      this.botJeepMissions.set(driver.name, {
        kind: 'tank',
        phase: waiting ? 'board' : 'workshop',
        jeepId: waiting ? waiting.id : null,
        boardWaitAt: this.localTime,
        startedAt: this.localTime, lastProgressAt: this.localTime,
        lastPos: { x: driver.position.x, z: driver.position.z }, recoveries: 0, reverseUntil: 0,
        route: [], nextRouteAt: 0, walls: new Set(),
        plannedSteering: 0, plannedThrottle: 1, nextPlanAt: 0,
      });
      this.updateBotNameTag(driver, '🛡️ TANK CREW', '#a78bfa');
      const gunner = free[1];
      if (gunner) {
        this.botTankGunners.set(gunner.name, { tankId: '', startedAt: this.localTime });
        this.updateBotNameTag(gunner, '🛡️ TANK GUNNER', '#a78bfa');
      }
    }
  }

  /** A gunner's half of the tank detail: walk to the tank, climb into the
   *  cupola, then hold the seat and fire the MG. The errand owns the bot's
   *  frame while it runs, exactly as the driver's errand does. */
  private updateBotTankGunner(bot: Bot, dt: number): boolean {
    const errand = this.botTankGunners.get(bot.name);
    if (!errand) return false;
    const drop = (): boolean => { this.botTankGunners.delete(bot.name); return false; };
    if (bot.isDead || bot.carryingFlag) {
      const seat = this.localJeeps.find(vehicle => vehicle.passengerId === bot.name);
      if (seat) this.releaseLocalBotPassenger(seat);
      return drop();
    }
    // The tank this errand joined, or the team's current one when that hull is
    // gone: a gunner whose tank was wrecked and towed used to keep waiting by
    // the pad for a hull that no longer existed, instead of crewing the one the
    // squad replaced it with.
    const tank = this.localJeeps.find(vehicle => errand.tankId && vehicle.id === errand.tankId)
      ?? this.localJeeps.find(vehicle => vehicle.kind === 'tank' && vehicle.team === bot.team && !vehicle.wreck);
    if (!tank) {
      // The driver is still walking to the workshop: wait near the pad, and
      // start the approach clock when the hull appears, not when the errand did.
      const workshop = this.workshops?.[bot.team].position;
      if (workshop) this.walkBotToward(bot, workshop.x, workshop.z, 6.2, dt);
      errand.startedAt = this.localTime;
      return true;
    }
    if (tank.kind !== 'tank' || tank.wreck) return drop();
    errand.tankId = tank.id;
    const spec = vehicleSpec('tank');
    if (tank.passengerId === bot.name) {
      bot.position.set(tank.position.x, tank.position.y, tank.position.z);
      bot.mesh.position.copy(bot.position);
      bot.mesh.visible = false;
      this.updateBotTankWeapon(tank, bot, 'passenger');
      return true;
    }
    if (tank.passengerId && tank.passengerId !== bot.name) return drop();
    if (this.localTime - errand.startedAt > BOT_TANK_GUNNER_APPROACH_SECONDS) return drop();
    const distance = Math.hypot(bot.position.x - tank.position.x, bot.position.z - tank.position.z);
    if (distance > spec.enterReach - 0.4) {
      this.walkBotToward(bot, tank.position.x, tank.position.z, 6.2, dt);
      return true;
    }
    tank.passengerId = bot.name;
    bot.position.set(tank.position.x, tank.position.y, tank.position.z);
    bot.mesh.position.copy(bot.position);
    bot.mesh.visible = false;
    this.applyJeeps(this.localJeeps);
    return true;
  }

  /** Release the gunner assigned to a tank that is done, wrecked or towed. A
   *  gunner already in the cupola is put back on its feet here: the seat is the
   *  only thing that was hiding its body, so deleting the errand alone left an
   *  invisible bot standing in the hull. */
  private releaseBotTankGunner(tankId: string): void {
    for (const [name, errand] of this.botTankGunners) {
      if (errand.tankId !== tankId && errand.tankId) continue;
      this.botTankGunners.delete(name);
      const tank = this.localJeeps.find(vehicle => vehicle.id === tankId);
      if (tank && tank.passengerId === name) tank.passengerId = null;
      const bot = this.bots.find(candidate => candidate.name === name);
      if (!bot || bot.isDead) continue;
      bot.mesh.visible = true;
      // Step out beside the hull, unless another seat still holds the body.
      const stillSeated = this.localJeeps.some(vehicle =>
        vehicle !== tank && (vehicle.driverId === bot.name || vehicle.passengerId === bot.name));
      if (tank && !stillSeated && this.world) {
        const spot = this.localJeepExitSpot(tank, null);
        if (spot) {
          bot.position.set(spot.x, spot.y, spot.z);
          bot.lastPos.copy(bot.position);
          bot.mesh.position.copy(bot.position);
        }
      }
    }
  }

  /**
   * Where a flag runner aims: its lane by default, or the flank that curves in
   * on the stand from the side this body was given. A carrier heading home
   * keeps to the lane — the flank is for approaches, not for the run back.
   */
  /**
   * The wing point at the end of the home-line wall when the straight line to
   * `goal` would cut through the wall, or null when the line is clear. The
   * wing is on the bot's own side, so the detour never crosses the wall front.
   */
  private carrierLineGate(bot: Bot): { x: number; z: number } | null {
    if (!bot.carryingFlag) return null;
    const stand = bot.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    const sideSign = Math.sign(stand.z) || 1;
    const wallZ = stand.z - sideSign * HOME_LINE_WALL_FROM_FLAG;
    const behindWall = sideSign > 0 ? bot.position.z > wallZ : bot.position.z < wallZ;
    if (!behindWall) return null;
    if (Math.abs(bot.position.z - wallZ) > 55) return null;
    const lateral = bot.position.x - stand.x;
    if (Math.abs(lateral) > HOME_LINE_CLEAR_X) return null;
    const side = lateral === 0 ? (bot.strafeDirection || 1) : Math.sign(lateral);
    return { x: stand.x + side * HOME_LINE_WING_X, z: wallZ - sideSign * 3 };
  }

  private homeLineWing(bot: Bot, goal: { x: number; z: number }): { x: number; z: number } | null {
    if (Math.hypot(goal.x - bot.position.x, goal.z - bot.position.z) > HOME_LINE_ROUTE_RANGE) return null;
    // The wall stands at the enemy stand, not at a dropped or carried flag:
    // take its row from the stand so a flag away from home cannot move it.
    const stand = bot.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    const sideSign = Math.sign(stand.z) || 1;
    const wallZ = stand.z - sideSign * HOME_LINE_WALL_FROM_FLAG;
    const fieldSide = sideSign > 0 ? bot.position.z < wallZ : bot.position.z > wallZ;
    if (!fieldSide) return null;
    // Only route by the wing when the wall is between the body and the goal.
    const goalPastWall = sideSign > 0 ? goal.z > wallZ : goal.z < wallZ;
    if (!goalPastWall) return null;
    // fieldSide and goalPastWall put the body and the goal on opposite sides of
    // wallZ, so dz is never zero here.
    const dz = goal.z - bot.position.z;
    const crossX = bot.position.x + (goal.x - bot.position.x) * ((wallZ - bot.position.z) / dz);
    if (Math.abs(crossX) >= HOME_LINE_CLEAR_X) return null;
    const side = bot.position.x >= 0 ? 1 : -1;
    // The wing sits 3 m in front of the wall, out past its end. The wing is
    // dropped as soon as the line from the body clears the wall end, so the
    // target never toggles between the wing and the goal.
    return { x: side * HOME_LINE_WING_X, z: wallZ - sideSign * 3 };
  }

  private botRunTarget(
    bot: Bot,
    flag: { x: number; z: number },
    blend: number,
    laneScale = 0.25,
  ): { x: number; z: number } {
    const wing = this.homeLineWing(bot, flag);
    if (wing) {
      bot.flankPoint = wing;
      return wing;
    }
    const distanceToFlag = Math.hypot(flag.x - bot.position.x, flag.z - bot.position.z);
    if (bot.flankSide === 0 || bot.carryingFlag || distanceToFlag <= BOT_FLAG_FLANK_CLOSE_METRES) {
      // Taking the flag ends the approach: the next one is cut from wherever
      // the body comes back to, not resumed from the leg it was carrying on.
      bot.flankPoint = null;
      // Same lane closing the server bots use (src/shared/botGoals.ts): full
      // lane 30 m out, none 5 m from the stand. The caller's blend keeps the
      // stated behaviour and is folded in here.
      const lane = flagLaneOffsetMetres(
        distanceToFlag,
        Math.sign(bot.laneOffset) || 1,
        Math.abs(bot.laneOffset) * laneScale,
        30, 5,
      );
      return { x: flag.x + lane * blend, z: flag.z };
    }
    // Cut one leg from where the body stands and hold it until it is reached,
    // so the target does not turn with the runner (see nextFlankLeg).
    const point = nextFlankLeg(bot.flankPoint, bot.position, flag, bot.flankSide);
    bot.flankPoint = point;
    const half = WORLD_SIZE / 2 - 12;
    return {
      x: Math.max(-half, Math.min(half, point.x)),
      z: Math.max(-half, Math.min(half, point.z)),
    };
  }

  /** March a bot toward a point, stepping over one voxel and sliding around a
   *  wall. Returns false when both the direct and the slide line are blocked. */
  private walkBotToward(bot: Bot, tx: number, tz: number, speed: number, dt: number): boolean {
    const dx = tx - bot.position.x, dz = tz - bot.position.z;
    const distance = Math.hypot(dx, dz);
    if (distance < 0.05) return true;
    const step = Math.min(distance, speed * dt);
    const ux = dx / distance, uz = dz / distance;
    const groundAt = (x: number, z: number) => this.world.getGroundHeight(x, z);
    const tryStep = (dirX: number, dirZ: number): boolean => {
      const nx = bot.position.x + dirX * step;
      const nz = bot.position.z + dirZ * step;
      const ground = groundAt(nx, nz);
      if (ground - bot.position.y > BOT_STEP_UP) {
        return false;
      }
      // Refuse a step that lands inside a solid body cell (voxels, vehicles or
      // emplacements), so the walker goes around instead of through. The test
      // runs at the destination ground height, not the old feet layer (which
      // is the ground voxel itself and would block every step). Tests with a
      // bare height-map mock have no isSolid and skip it.
      if (typeof this.world.isSolid === 'function'
        && this.jeeps && this.localJeeps && this.localEmplacements
        && this.checkBotVoxelCollision(nx, ground, nz, bot.name)) {
        return false;
      }
      bot.position.set(nx, ground, nz);
      bot.mesh.position.copy(bot.position);
      bot.mesh.rotation.y = Math.atan2(-dirX, -dirZ);
      return true;
    };
    if (tryStep(ux, uz)) return true;
    // Slide round the obstacle: try both sides, then the shared heading planner
    // (the same terrain probe the escape uses) so a wall or crater lip is
    // walked round instead of stopping the errand.
    const side = Math.sin(this.localTime + bot.laneOffset) > 0 ? 1 : -1;
    if (tryStep(-uz * side, ux * side)) return true;
    if (tryStep(uz * side, -ux * side)) return true;
    const heading = chooseHeading(bot.position, { x: tx, z: tz }, groundAt);
    if (heading && heading.rise <= BOT_STEP_UP && tryStep(heading.x, heading.z)) return true;
    return false;
  }

  /** Walk to the workshop, build, board, then drive at the enemy flag stand. */
  private updateBotJeepMission(bot: Bot, mission: BotJeepMission, dt: number): void {
    const spec = vehicleSpec(mission.kind);
    const workshop = this.workshops?.[bot.team].position;
    if (!workshop) { this.abandonBotJeepMission(bot); return; }

    if (mission.phase !== 'drive') {
      if (this.localTime - mission.startedAt > BOT_JEEP_APPROACH_SECONDS) { this.abandonBotJeepMission(bot); return; }
      let jeep = mission.jeepId ? this.localJeeps.find(vehicle => vehicle.id === mission.jeepId) : undefined;
      if (mission.phase === 'workshop') {
        if (Math.hypot(bot.position.x - workshop.x, bot.position.z - workshop.z) > WORKSHOP_REACH - 1.5) {
          this.walkBotToward(bot, workshop.x, workshop.z, 6.2, dt);
          return;
        }
        // A jeep errand walks to the pad before it pays. If the shop's turn
        // moved on meanwhile — a Dev Mode squad saving for its tank does this —
        // the errand stands down instead of spending the reserve.
        if (mission.kind !== 'tank' && !this.localSpendTurnIs(bot.team, 'jeep')) {
          this.abandonBotJeepMission(bot);
          return;
        }
        jeep = this.spawnLocalVehicle(bot.team, mission.kind) ?? undefined;
        if (!jeep) { this.abandonBotJeepMission(bot); return; }
        this.advanceLocalSpendTurn(bot.team);
        mission.jeepId = jeep.id;
        mission.phase = 'board';
        mission.boardWaitAt = this.localTime;
      }
      if (!jeep || jeep.wreck || jeep.driverId) { this.abandonBotJeepMission(bot); return; }
      if (Math.hypot(bot.position.x - jeep.position.x, bot.position.z - jeep.position.z) > spec.enterReach - 0.4) {
        this.walkBotToward(bot, jeep.position.x, jeep.position.z, 6.2, dt);
        return;
      }
      // Board: the bot rides in the jeep, so its body mesh goes with it.
      jeep.driverId = bot.name;
      jeep.speed = 0;
      bot.position.set(jeep.position.x, jeep.position.y, jeep.position.z);
      bot.mesh.position.copy(bot.position);
      bot.mesh.visible = false;
      mission.phase = 'drive';
      mission.lastPos = { x: jeep.position.x, z: jeep.position.z };
      mission.lastProgressAt = this.localTime;
      this.applyJeeps(this.localJeeps);
      return;
    }

    const jeep = mission.jeepId ? this.localJeeps.find(vehicle => vehicle.id === mission.jeepId) : undefined;
    if (!jeep || jeep.wreck || jeep.driverId !== bot.name) { this.abandonBotJeepMission(bot); return; }
    const enemyFlag = bot.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    // Aim at a lane beside the flag, not the flag itself: head-on opposing
    // errands used to meet on the centre line, block each other, and both give
    // up half way across the map.
    const lane = bot.team === 'blue' ? 14 : -14;
    const destination = { x: enemyFlag.x + lane, z: enemyFlag.z };
    const flagDistance = Math.hypot(jeep.position.x - enemyFlag.x, jeep.position.z - enemyFlag.z);
    const arriveRadius = mission.kind === 'tank' ? BOT_TANK_ARRIVE_RADIUS : BOT_JEEP_ARRIVE_RADIUS;
    const driveSeconds = mission.kind === 'tank' ? BOT_TANK_DRIVE_SECONDS : BOT_JEEP_DRIVE_SECONDS;
    if (flagDistance <= arriveRadius || this.localTime - mission.startedAt > driveSeconds) {
      this.exitBotJeep(bot, jeep);
      return;
    }
    if (mission.kind === 'tank') this.updateBotTankWeapon(jeep, bot, 'driver');
    // A tank holds at the pad until its gunner has climbed into the cupola, so a
    // two-crew errand does not leave the MG seat behind at the start line.
    if (mission.kind === 'tank' && !jeep.passengerId &&
        this.localTime - mission.boardWaitAt < BOT_TANK_WAIT_FOR_GUNNER_SECONDS) {
      this.stepLocalJeep(jeep, dt, 0, 0, true);
      bot.position.set(jeep.position.x, jeep.position.y, jeep.position.z);
      bot.mesh.position.copy(bot.position);
      return;
    }
    // A straight line at the flag runs into whatever the bots have built, so
    // the jeep follows a route through cells it fits in. A stall marks the cell
    // ahead as walled off and the next plan routes around it.
    if (!mission.route.length && this.localTime >= mission.nextRouteAt) {
      mission.nextRouteAt = this.localTime + 4;
      const route = this.planJeepRoute(jeep.position, destination, mission.walls);
      if (route) mission.route = route;
    }
    while (mission.route.length > 0 &&
      Math.hypot(mission.route[0].x - jeep.position.x, mission.route[0].z - jeep.position.z) < JEEP_ROUTE_STEP) {
      mission.route.shift();
    }
    // Steer a little way down the route: a waypoint 4m away gives the arc
    // planner no gradient to choose between arcs.
    let target: { x: number; z: number } = destination;
    for (const point of mission.route) {
      if (Math.hypot(point.x - jeep.position.x, point.z - jeep.position.z) > 14) break;
      target = point;
    }
    // No progress for two seconds means a wall, a trench or another jeep: back
    // off and route again, and hand the jeep back after a few failed tries.
    if (this.localTime >= mission.reverseUntil && this.localTime - mission.lastProgressAt >= 2) {
      const moved = Math.hypot(jeep.position.x - mission.lastPos.x, jeep.position.z - mission.lastPos.z);
      mission.lastPos = { x: jeep.position.x, z: jeep.position.z };
      mission.lastProgressAt = this.localTime;
      if (moved < 1.5) {
        // A pedestrian in the way is temporary: reversing for one turns a
        // two-second wait into an eight-second recovery, and the field is full
        // of walking bots. Only a wall, a trench or another vehicle counts as
        // a stall worth backing out of.
        const stepX = jeep.position.x - Math.sin(jeep.yaw) * 1.6;
        const stepZ = jeep.position.z - Math.cos(jeep.yaw) * 1.6;
        const stepGround = this.localJeepGround({ x: stepX, y: jeep.position.y, z: stepZ }, jeep.yaw, spec);
        const blockedByRock = stepGround === null ||
          !this.localJeepRockClear({ x: stepX, y: stepGround, z: stepZ }, jeep.yaw, spec, jeep.id);
        const stalledOnCrowd = !blockedByRock && this.bots.some(other => !other.isDead && other.name !== bot.name &&
          Math.hypot(other.position.x - jeep.position.x, other.position.z - jeep.position.z) < 3.5);
        if (!stalledOnCrowd) {
          mission.recoveries++;
          if (mission.recoveries > 6) { this.exitBotJeep(bot, jeep); return; }
          // Remember the cell as walled off for this errand, back off, and plan
          // a fresh route from wherever the jeep ends up.
          mission.walls.add(this.jeepRouteKey(stepX, stepZ));
          mission.route.length = 0;
          mission.nextRouteAt = 0;
          mission.reverseUntil = this.localTime + 1.4;
        }
      }
    }
    if (this.localTime < mission.reverseUntil) {
      this.stepLocalJeep(jeep, dt, -1, mission.recoveries % 2 ? 1 : -1, false);
    } else {
      if (this.localTime >= mission.nextPlanAt) {
        const plan = this.planBotJeepDrive(jeep, target);
        mission.plannedSteering = plan.steering;
        mission.plannedThrottle = plan.throttle;
        mission.nextPlanAt = this.localTime + 0.25;
      }
      this.stepLocalJeep(jeep, dt, mission.plannedThrottle, mission.plannedSteering, false);
    }
    bot.position.set(jeep.position.x, jeep.position.y, jeep.position.z);
  }

  /** Cell key for the errand route grid. */
  private jeepRouteKey(x: number, z: number): string {
    return `${Math.round(x / JEEP_ROUTE_STEP)},${Math.round(z / JEEP_ROUTE_STEP)}`;
  }

  /** Whether a jeep fits in a route cell. The tested square covers the cell edge
   *  to edge, so a thin wall between two cell centres cannot slip through a gap
   *  between cells that both look clear. */
  private jeepRouteCellOpen(x: number, z: number): boolean {
    const half = JEEP_ROUTE_STEP / 2;
    const square = { halfWidth: half, halfLength: half, height: vehicleSpec('jeep').height };
    const at = { x, y: this.world.getGroundHeight(x, z), z };
    const y = this.localJeepGround(at, 0, square);
    if (y === null) return false;
    return vehicleClear(this.world, { x, y, z }, 0, square);
  }

  /** Shortest chain of route cells from a jeep to a point: A* on an 8-way grid
   *  where a cell counts only if the jeep fits in it. Cells this errand was
   *  already stopped by count as walls, so a second try goes around the
   *  fortification instead of into it. Null when there is no way through, and
   *  the caller steers straight at the target as a fallback. */
  private planJeepRoute(
    from: Position, to: { x: number; z: number }, walls: Set<string>,
  ): { x: number; z: number }[] | null {
    const step = JEEP_ROUTE_STEP;
    const key = (x: number, z: number): string => `${x},${z}`;
    const startX = Math.round(from.x / step), startZ = Math.round(from.z / step);
    const startKey = key(startX, startZ);
    const cells = new Map<string, boolean>();
    const open = (x: number, z: number): boolean => {
      if (walls.has(key(x, z))) return false;
      if (Math.abs(x * step) >= WORLD_HALF - step || Math.abs(z * step) >= WORLD_HALF - step) return false;
      let known = cells.get(key(x, z));
      if (known === undefined) {
        known = this.jeepRouteCellOpen(x * step, z * step);
        cells.set(key(x, z), known);
      }
      return known;
    };
    // The lane point can itself be built over; end the route at the nearest cell
    // the jeep fits in instead.
    const goalX = Math.round(to.x / step), goalZ = Math.round(to.z / step);
    let goal: [number, number] | null = null;
    for (const [ox, oz] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1], [2, 0], [-2, 0], [0, 2], [0, -2]]) {
      if (open(goalX + ox, goalZ + oz)) { goal = [goalX + ox, goalZ + oz]; break; }
    }
    if (!goal) return null;
    const [endX, endZ] = goal;
    const estimate = (x: number, z: number): number => {
      const dx = Math.abs(x - endX), dz = Math.abs(z - endZ);
      return Math.max(dx, dz) + 0.414 * Math.min(dx, dz);
    };
    /** Per-metre cost of driving where the two teams meet. */
    const danger = (x: number): number => Math.max(0, JEEP_ROUTE_DANGER - Math.abs(x)) * 0.06;
    const cameFrom = new Map<string, string>();
    const cost = new Map<string, number>([[startKey, 0]]);
    const frontier: Array<{ x: number; z: number; f: number }> = [{ x: startX, z: startZ, f: estimate(startX, startZ) }];
    let reached = false;
    for (let expanded = 0; expanded < JEEP_ROUTE_BUDGET && frontier.length > 0; expanded++) {
      // A linear scan of a short frontier is cheaper to read than a heap.
      let bestIndex = 0;
      for (let i = 1; i < frontier.length; i++) if (frontier[i].f < frontier[bestIndex].f) bestIndex = i;
      const node = frontier.splice(bestIndex, 1)[0];
      const nodeKey = key(node.x, node.z);
      if (nodeKey === key(endX, endZ)) { reached = true; break; }
      const spent = cost.get(nodeKey) ?? 0;
      for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
        const nx = node.x + dx, nz = node.z + dz;
        const nextKey = key(nx, nz);
        if (nextKey !== startKey && !open(nx, nz)) continue;
        const nextCost = spent + (dx !== 0 && dz !== 0 ? 1.414 : 1) + danger(nx * step);
        const known = cost.get(nextKey);
        if (known !== undefined && known <= nextCost) continue;
        cost.set(nextKey, nextCost);
        cameFrom.set(nextKey, nodeKey);
        frontier.push({ x: nx, z: nz, f: nextCost + estimate(nx, nz) });
      }
    }
    if (!reached) return null;
    const route: { x: number; z: number }[] = [];
    let at: string | undefined = key(endX, endZ);
    while (at && at !== startKey) {
      const [x, z] = at.split(',').map(Number);
      route.push({ x: x * step, z: z * step });
      at = cameFrom.get(at);
    }
    return route.reverse();
  }

  /** Look ahead along a few steering arcs using the same clearance rules the jeep
   *  drives with, and take the arc that ends up furthest toward the target. This
   *  is what gets a bot around a trench, a wall or a parked jeep instead of
   *  grinding into it until the errand is abandoned. */
  private planBotJeepDrive(jeep: JeepSnapshot, target: { x: number; z: number }): { steering: number; throttle: number } {
    const spec = vehicleSpec(jeep.kind);
    const step = 0.05;
    const initial = Math.hypot(target.x - jeep.position.x, target.z - jeep.position.z);
    let bestScore = -Infinity;
    let best = { steering: 0, throttle: 1 };
    for (const steering of [0, -0.5, 0.5, -1, 1]) {
      for (const throttle of [1, 0.45]) {
        let x = jeep.position.x, y = jeep.position.y, z = jeep.position.z, yaw = jeep.yaw, speed = jeep.speed;
        let travelled = 0, blocked = false;
        for (let i = 0; i < 40; i++) {
          const targetSpeed = throttle * spec.topSpeed;
          speed += Math.max(-spec.acceleration * step, Math.min(spec.acceleration * step, targetSpeed - speed));
          yaw += steering * Math.min(Math.abs(speed) / spec.fullTurnSpeed, 1) * spec.turnRate * step;
          const nx = x - Math.sin(yaw) * speed * step;
          const nz = z - Math.cos(yaw) * speed * step;
          const ny = this.localJeepGround({ x: nx, y, z: nz }, yaw, spec);
          if (ny === null || !this.localJeepClear({ x: nx, y: ny, z: nz }, yaw, spec, jeep.id, jeep.driverId, jeep.passengerId ? [jeep.passengerId] : [])) { blocked = true; break; }
          travelled += Math.hypot(nx - x, nz - z);
          x = nx; y = ny; z = nz;
        }
        const progress = initial - Math.hypot(target.x - x, target.z - z);
        const score = progress + travelled * 0.1 - (blocked ? 8 : 0) - Math.abs(steering) * 0.2;
        if (score > bestScore) { bestScore = score; best = { steering, throttle }; }
      }
    }
    return best;
  }

  /** Put a bot passenger back on its feet beside the jeep. */
  private releaseLocalBotPassenger(jeep: JeepSnapshot): void {
    const id = jeep.passengerId;
    if (!id) return;
    jeep.passengerId = null;
    const passenger = this.bots.find(bot => bot.name === id);
    if (!passenger) return;
    passenger.mesh.visible = true;
    if (passenger.isDead) return;
    const spot = this.localJeepExitSpot(jeep, id);
    if (spot) passenger.position.set(spot.x, spot.y, spot.z);
    else passenger.position.set(jeep.position.x, jeep.position.y, jeep.position.z);
    passenger.mesh.position.copy(passenger.position);
  }

  /** Finished at the enemy base: drop the bot beside the jeep and release it. */
  private exitBotJeep(bot: Bot, jeep: JeepSnapshot): void {
    const spot = this.localJeepExitSpot(jeep);
    if (!spot) return; // no room this frame; the errand ends next frame instead
    jeep.driverId = null;
    jeep.speed = 0;
    this.releaseLocalBotPassenger(jeep);
    bot.mesh.visible = true;
    bot.position.set(spot.x, spot.y, spot.z);
    bot.mesh.position.copy(bot.position);
    this.releaseBotTankGunner(jeep.id);
    this.botJeepMissions.delete(bot.name);
    this.botJeepTeamReadyAt.set(bot.team, this.localTime +
      (jeep.kind === 'tank' ? BOT_TANK_COOLDOWN_SECONDS : BOT_JEEP_COOLDOWN_SECONDS));
    this.updateBotNameTag(bot, bot.role === 'defender' ? '🛡️ DEFENDING' : '🎯 PATROLLING', bot.team === 'blue' ? '#60a5fa' : '#f87171');
    this.applyJeeps(this.localJeeps);
  }

  /** The errand failed (dead, stuck, jeep gone): park the jeep and let the AI
   *  have the bot back, after a cooldown so it does not retry immediately. */
  private abandonBotJeepMission(bot: Bot): void {
    const mission = this.botJeepMissions.get(bot.name);
    const jeep = mission?.jeepId ? this.localJeeps.find(vehicle => vehicle.id === mission.jeepId) : undefined;
    if (jeep && jeep.driverId === bot.name) {
      jeep.driverId = null;
      jeep.speed = 0;
      this.releaseLocalBotPassenger(jeep);
      // A live driver was hidden while riding; put it back beside its jeep so
      // the AI does not run an invisible bot for the rest of the round.
      if (!bot.isDead) {
        const spot = this.localJeepExitSpot(jeep, bot.name);
        if (spot) bot.position.set(spot.x, spot.y, spot.z);
        else bot.position.set(jeep.position.x, jeep.position.y, jeep.position.z);
        bot.mesh.position.copy(bot.position);
        bot.mesh.visible = true;
      }
      this.applyJeeps(this.localJeeps);
    }
    if (jeep) this.releaseBotTankGunner(jeep.id);
    this.botJeepMissions.delete(bot.name);
    this.botJeepTeamReadyAt.set(bot.team, this.localTime +
      (mission?.kind === 'tank' ? BOT_TANK_COOLDOWN_SECONDS : BOT_JEEP_COOLDOWN_SECONDS));
  }

  /** Incoming fire hits the vehicle while a bot is at the wheel, the same way
   *  server jeeps soak damage for their driver. Returns the damage left over
   *  for the bot itself (nothing while it is riding). */
  private absorbJeepDamage(bot: Bot, damage: number): number {
    const jeep = this.localJeeps.find(vehicle => !vehicle.wreck && (vehicle.driverId === bot.name || vehicle.passengerId === bot.name));
    if (!jeep) return damage;
    // Small arms glance off the bodywork of a moving jeep. Without this an
    // errand crossing the whole enemy team died about 200m short every time,
    // so the vehicle roadmap never reached a flag; a jeep is still lost to
    // focused fire, it just has to be focused. The shared armour rule decides
    // for a tank: rifle rounds and frags stop dead at the hull, while mortar and
    // cannon still hurt it.
    const taken = vehicleDamageTaken(jeep.kind, 'smallArms', damage);
    if (taken <= 0) return 0;
    jeep.hp = Math.max(0, jeep.hp - Math.max(1, Math.round(taken / 2)));
    if (jeep.hp <= 0) {
      jeep.wreck = true;
      jeep.speed = 0;
      this.markLocalJeepWreck(jeep);
      this.showMessage(`💥 ${this.wreckName(jeep)} destroyed by enemy fire!`);
      this.releaseLocalJeepCrew(jeep);
    }
    this.applyJeeps(this.localJeeps);
    return 0;
  }

  /** E at the workshop offline: carry mined natural blocks into team stock, as
   *  online. Dev Mode's spawn stack is bankable here too — the sandbox exists to
   *  fund the shop without a mining trip — while every other mode keeps it a
   *  build grant, so a respawn cannot refill the workshop. */
  private depositToLocalWorkshop(): void {
    if (!this.workshops) return;
    const workshop = this.workshops[this.playerTeam];
    const bankable = this.depositable + (this.devMode ? this.inventory : 0);
    const moved = Math.min(bankable, Math.max(0, workshop.capacity - workshop.stock));
    if (moved <= 0) {
      this.showMessage(bankable > 0
        ? '🏭 Workshop is full'
        : this.devMode
          ? 'No blocks to bank — mine some first'
          : 'No mined blocks to bank — the free spawn stack is for building');
      return;
    }
    // Mined blocks are spent first; the Dev Mode spawn stack covers the rest.
    const fromMined = Math.min(this.depositable, moved);
    this.depositable -= fromMined;
    if (this.devMode) this.inventory -= moved - fromMined;
    workshop.stock += moved;
    this.showMessage(`🏭 Deposited ${moved} block${moved === 1 ? '' : 's'} · team stock ${workshop.stock}/${workshop.capacity}`);
  }

  private getSafeSpawnPos(team: Team): THREE.Vector3 {
    const zMin = team === 'blue' ? BLUE_SPAWN_Z_MIN : RED_SPAWN_Z_MIN;
    const zMax = team === 'blue' ? BLUE_SPAWN_Z_MAX : RED_SPAWN_Z_MAX;
    let bestX = (Math.random() - 0.5) * SPAWN_X_RANGE * 2;
    let bestZ = zMin + Math.random() * (zMax - zMin);
    let bestY = this.world.getGroundHeight(bestX, bestZ);

    for (let attempt = 0; attempt < 25; attempt++) {
      const testX = (Math.random() - 0.5) * SPAWN_X_RANGE * 2;
      const testZ = zMin + Math.random() * (zMax - zMin);
      const testY = this.world.getGroundHeight(testX, testZ);
      const vx = Math.round(testX);
      const vz = Math.round(testZ);
      const torsoY = Math.round(testY + 1.0);
      const headY = Math.round(testY + 1.8);
      if (!this.world.isSolid(vx, torsoY, vz) && !this.world.isSolid(vx, headY, vz)) {
        bestX = testX;
        bestZ = testZ;
        bestY = testY;
        break;
      }
    }
    return new THREE.Vector3(bestX, bestY, bestZ);
  }

  private createWeaponModels(): void {
    for (const type of ['rifle', 'smg', 'spade', 'pickaxe'] as const) {
      const model = buildFirstPersonWeapon(type);
      model.position.copy(this.hipPosition);
      this.weaponModels.set(type, model);
    }
  }

  private switchWeaponModel(type: EquipmentType): void {
    this.isReloadAnimating = false;
    this.reloadAnimationTime = 0;
    this.weaponKick = 0;
    for (const key of Object.keys(this.weapons)) {
      this.weapons[key].isReloading = false;
    }
    if (this.currentWeaponModel) {
      this.weaponContainer.remove(this.currentWeaponModel);
    }
    const newWeapon = this.weaponModels.get(type);
    if (newWeapon) {
      this.weaponContainer.add(newWeapon);
      this.currentWeaponModel = newWeapon;
      newWeapon.position.copy(this.hipPosition);
      newWeapon.rotation.set(0, 0, 0);
    }
  }

  private createFlags(): void {
    this.blueFlag = this.createFlagObject('blue', BLUE_FLAG_POS);
    this.redFlag = this.createFlagObject('red', RED_FLAG_POS);
  }

  /** Voxel flag worn on a runner's back (the enemy flag colour for that team). */
  private createBackpackFlag(carrierTeam: Team): THREE.Group {
    const cloth = carrierTeam === 'blue' ? 0xee2222 : 0x2266ee;
    const group = buildFlagVoxels(
      FLAG_BACKPACK_MODEL,
      slot => (slot === 'backpackPole' ? 0x222222 : cloth),
    );
    // Hold the flag in the right hand, raised and forward so it does not clip
    // into the body. Pole up, cloth trailing back.
    group.position.set(0.5, 0.72, -0.22);
    group.rotation.set(0.12, 0, -0.32);
    return group;
  }

  private createFlagObject(team: Team, pos: { x: number; z: number }): Flag {
    const gY = this.world.getGroundHeight(pos.x, pos.z);
    const clothColor = team === 'blue' ? 0x2277ff : 0xff2233;
    const beaconColor = team === 'blue' ? 0x66aaff : 0xff6666;

    // Base pedestal remains permanently at the base zone to mark the capture
    // point. Voxel model (models/flags.ts), one instanced draw call.
    const pedestal = buildFlagVoxels(FLAG_PEDESTAL_MODEL, () => (team === 'blue' ? 0x113377 : 0x771122));
    pedestal.position.set(pos.x, gY + 0.15, pos.z);
    this.scene.add(pedestal);
    this.flagDecor.push({ object: pedestal, x: pos.x, z: pos.z });

    // Base ring indicator
    const ringGeo = new THREE.RingGeometry(1.2, 1.45, 24);
    const ringMat = new THREE.MeshBasicMaterial({
      color: team === 'blue' ? 0x4488ff : 0xff4444,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.6,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(pos.x, gY + 0.05, pos.z);
    this.scene.add(ring);
    this.flagDecor.push({ object: ring, x: pos.x, z: pos.z });

    // Flag group (the flag object itself that disappears when carried)
    const group = new THREE.Group();
    group.position.set(pos.x, gY, pos.z);

    // Flagpole: voxel model, one instanced draw call.
    const pole = buildFlagVoxels(FLAG_POLE_MODEL, () => 0x999999);
    group.add(pole);

    // Flag banner cloth: voxel group so the wave still swings the whole banner.
    const cloth = buildFlagVoxels(FLAG_CLOTH_MODEL, () => clothColor);
    cloth.position.set(0.85, 3.3, 0);
    group.add(cloth);

    // Glowing voxel beacon on top (unlit so it reads as a beacon at range).
    const beacon = buildFlagVoxels(FLAG_BEACON_MODEL, () => beaconColor, ['beacon']);
    beacon.position.y = 4.0;
    group.add(beacon);

    // The unlit beacon sphere is what reads at range. A real point light per
    // flag added a shader light to every material on the map for little gain,
    // so keep the object for the existing intensity updates but leave it out
    // of the scene graph.
    const lightColor = team === 'blue' ? 0x4488ff : 0xff4444;
    const light = new THREE.PointLight(lightColor, 3, 22);
    light.position.y = 4.0;

    // Label sprite
    const labelSprite = this.createNameTag(team, team === 'blue' ? 'BLUE FLAG' : 'RED FLAG').anchor;
    labelSprite.position.set(0, 4.6, 0);
    labelSprite.scale.set(2.4, 0.6, 1);
    group.add(labelSprite);

    this.scene.add(group);

    return {
      team,
      basePos: { ...pos },
      currentPos: new THREE.Vector3(pos.x, gY, pos.z),
      carrier: null,
      isDropped: false,
      dropTimer: 0,
      isCaptured: false,
      capturedTimer: 0,
      mesh: group,
      clothMesh: cloth,
      light
    };
  }

  private resetFlagToBase(flag: Flag): void {
    const gY = this.world.getGroundHeight(flag.basePos.x, flag.basePos.z);
    flag.currentPos.set(flag.basePos.x, gY, flag.basePos.z);
    flag.mesh.position.copy(flag.currentPos);
    flag.carrier = null;
    flag.isDropped = false;
    flag.dropTimer = 0;
    flag.isCaptured = false;
    flag.capturedTimer = 0;
    flag.mesh.visible = true; // Flag reappears once returned to base!
    flag.light.intensity = 3;

    // In online mode the server owns flag state — mirror the return in our
    // authoritative tracking so the renderer doesn't fight the event state.
    if (flag.team === 'blue') this.serverBlueFlagAtBase = true;
    else this.serverRedFlagAtBase = true;

    // A flag can only exist in ONE place at a time: on its post, dropped on
    // the ground, or worn by exactly one carrier. When it returns to base,
    // clear every backpack-carried copy of it (local player + all bots + all
    // remote players) so no ghost duplicates linger on anyone's back.
    this.clearFlagCarriers(flag.team);
  }

  /**
   * Remove every visual/state copy of the given flag from carriers. Called
   * whenever a flag leaves play (returned to base, captured, respawned).
   */
  private clearFlagCarriers(flagTeam: 'blue' | 'red'): void {
    // The carried flag is the ENEMY team's flag: blue carriers wear red flags.
    const carrierTeam: 'blue' | 'red' = flagTeam === 'blue' ? 'red' : 'blue';

    if (this.gameMode !== 'online' && this.player.carryingFlag && this.playerTeam === carrierTeam) {
      this.player.carryingFlag = false;
    }
    if (this.serverCarryingEnemyFlag && this.playerTeam === carrierTeam) {
      this.serverCarryingEnemyFlag = false;
      this.serverCarriedFlagTeam = null;
    }

    for (const b of this.bots) {
      if (b.carryingFlag && b.team === carrierTeam) {
        b.carryingFlag = false;
        if (b.flagMesh) b.flagMesh.visible = false;
      }
    }

    for (const [, remote] of this.remotePlayers) {
      if (remote.state.carryingFlag && remote.state.team === carrierTeam) {
        remote.state.carryingFlag = false;
        if (remote.flagMesh) remote.flagMesh.visible = false;
      }
    }
  }

  /**
   * Online-mode flag rendering: the server owns ALL flag logic (pickup,
   * drop, return, capture) and broadcasts events. Here we only sync visuals:
   * hide taken flags, pulse dropped ones, and reposition them from events.
   */
  private updateFlagsVisualsOnline(dt: number): void {
    // Consistency guard: a flag is EITHER at its post, carried by exactly one
    // player, or dropped on the ground — never two of those at once. If an
    // event ordering slip leaves a stale carrier id while the server says the
    // flag is back at base (or vice versa), drop the stale state so we don't
    // render ghost duplicates (e.g. two flags on one flag post).
    if (this.serverBlueFlagAtBase) this.serverBlueFlagCarrierId = null;
    if (this.serverRedFlagAtBase) this.serverRedFlagCarrierId = null;

    const applyState = (flag: Flag, atBase: boolean, carrierId: string | null) => {
      if (atBase) {
        if (!flag.mesh.visible || flag.isDropped || flag.isCaptured || flag.carrier) {
          this.resetFlagToBase(flag);
        }
        flag.light.intensity = 3;
        flag.clothMesh.rotation.y = Math.sin(performance.now() * 0.003) * 0.3;
        return;
      }
      if (carrierId) {
        // Carried: invisible at its post (the carrier wears a backpack flag)
        flag.isCaptured = false;
        flag.capturedTimer = 0;
        flag.mesh.visible = false;
        flag.light.intensity = 0;
        return;
      }
      if (flag.isCaptured) {
        // Captured: hidden until the server returns it after the respawn shadow.
        flag.mesh.visible = false;
        flag.light.intensity = 0;
        flag.capturedTimer = Math.max(0, flag.capturedTimer - dt);
        return;
      }
      // Dropped somewhere on the battlefield (position set by flagDropped event)
      flag.isCaptured = false;
      flag.capturedTimer = 0;
      flag.mesh.visible = true;
      flag.mesh.position.copy(flag.currentPos);
      flag.light.intensity = 2 + Math.sin(performance.now() * 0.01) * 1.5;
    };

    applyState(this.blueFlag, this.serverBlueFlagAtBase, this.serverBlueFlagCarrierId);
    applyState(this.redFlag, this.serverRedFlagAtBase, this.serverRedFlagCarrierId);

    // Server-authoritative backpack flags: show the flag ONLY on the back of
    // the current carrier (players AND server bots — their state carries an
    // isBot flag). Everyone else's copy is hidden, so a taken flag can never
    // appear twice (e.g. one ghost on a back + one at the post).
    const blueCarried = !this.serverBlueFlagAtBase && !!this.serverBlueFlagCarrierId;
    const redCarried = !this.serverRedFlagAtBase && !!this.serverRedFlagCarrierId;
    for (const [id, remote] of this.remotePlayers) {
      // Bind backpack-flag visibility to the AUTHORITATIVE server carrier id,
      // not just the per-player `carryingFlag` hint: a flag can exist on at
      // most one back. If a client-reported flag desyncs from the server's
      // carrier list, the server wins and the ghost copy is hidden — this is
      // what prevents "two flags" (one carried + one still on the post).
      const heldByThisRemote =
        (remote.state.team === 'blue' && redCarried && this.serverRedFlagCarrierId === id) ||
        (remote.state.team === 'red' && blueCarried && this.serverBlueFlagCarrierId === id);
      if (!remote.flagMesh) {
        if (!heldByThisRemote) continue;
        const backpackFlagGroup = this.createBackpackFlag(remote.state.team as Team);
        remote.mesh.add(backpackFlagGroup);
        remote.flagMesh = backpackFlagGroup;
      }
      remote.flagMesh.visible = heldByThisRemote;
    }
  }

  private updateFlags(dt: number): void {
    // In online mode the server owns all flag state (pickup / drop / return /
    // capture are broadcast as events). The client only renders those events,
    // so running local pickup/capture logic here would double-score and desync.
    if (this.gameMode === 'online') {
      this.updateFlagsVisualsOnline(dt);
      return;
    }

    const flags = [this.blueFlag, this.redFlag];

    for (const flag of flags) {
      // If flag is captured, it completely disappears until respawn timer expires!
      if (flag.isCaptured) {
        flag.mesh.visible = false;
        flag.light.intensity = 0;
        flag.capturedTimer -= dt;
        if (flag.capturedTimer <= 0) {
          this.resetFlagToBase(flag);
          this.sounds.respawn();
          this.showMessage(`🚩 ${flag.team.toUpperCase()} FLAG HAS RESPAWNED AT BASE!`);
        }
        continue;
      }

      if (flag.carrier) {
        // Flag is currently carried: it disappears until returned!
        flag.mesh.visible = false;

        const carrier = flag.carrier;
        let carrierPos: THREE.Vector3 | null = null;
        let carrierDead = false;
        let carrierTeam: Team;

        if (carrier.isPlayer) {
          carrierDead = this.player.isDead;
          carrierPos = this.player.position;
          carrierTeam = this.playerTeam;
        } else if (carrier.bot) {
          carrierDead = carrier.bot.isDead;
          carrierPos = carrier.bot.position;
          carrierTeam = carrier.bot.team;
          if (carrier.bot.flagMesh) {
            carrier.bot.flagMesh.visible = true;
          }
        }

        if (carrierDead || !carrierPos) {
          // Carrier died: drop flag at death location where it reappears
          flag.carrier = null;
          flag.isDropped = true;
          flag.dropTimer = 30; // 30 seconds before auto-return
          const dropY = this.world.getGroundHeightBelow(flag.currentPos.x, flag.currentPos.y + 2, flag.currentPos.z);
          flag.currentPos.y = dropY;
          flag.mesh.position.copy(flag.currentPos);
          flag.mesh.visible = true; // Dropped flag appears on ground to be retrieved/returned
          if (carrier.isPlayer) this.player.carryingFlag = false;
          if (carrier.bot) {
            carrier.bot.carryingFlag = false;
            if (carrier.bot.flagMesh) carrier.bot.flagMesh.visible = false;
          }
          this.showMessage(`🚩 ${flag.team.toUpperCase()} flag was dropped!`);
        } else {
          // Carrier is alive: flag is taken and invisible until returned
          flag.mesh.visible = false;
          flag.currentPos.set(carrierPos.x, carrierPos.y, carrierPos.z);
          if (carrier.isPlayer) this.player.carryingFlag = true;
          if (carrier.bot) {
            carrier.bot.carryingFlag = true;
            if (carrier.bot.flagMesh) carrier.bot.flagMesh.visible = true;
          }

          // Check if carrier reached their home base!
          const homeBase = carrierTeam! === 'blue' ? BLUE_FLAG_POS : RED_FLAG_POS;
          const distToHome = Math.hypot(carrierPos.x - homeBase.x, carrierPos.z - homeBase.z);
          const baseGroundY = this.world.getGroundHeight(homeBase.x, homeBase.z);

          // Scoring is a live-round action, as it is on the server: a flag run
          // that finishes during the intermission waits for the next round (the
          // flags go back to their stands at round start anyway).
          if (this.roundPhase === 'live' && distToHome < 7.0 && Math.abs(carrierPos.y - baseGroundY) <= FLAG_BASE_GROUND_TOLERANCE) {
            // CAPTURE OCCURRED!
            // This branch is the offline match (online returns above and lets the
            // server own the stockpile, which reports its reward in its own
            // frame), so the local workshop pays the capture bonus.
            const reward = this.refundLocalWorkshop(carrierTeam!, CAPTURE_BLOCK_REWARD);
            const rewardNote = reward > 0 ? ` · +${reward} team blocks` : '';
            if (carrier.isPlayer) this.bumpLocalStat('you', 'captures');
            if (carrier.bot) this.bumpLocalStat(carrier.bot.name, 'captures');
            if (carrierTeam! === 'blue') {
              this.blueCaptures++;
              this.showMessage(`🎉 BLUE TEAM (${carrier.name}) CAPTURED THE RED FLAG!${rewardNote} Flag respawns in 8s...`);
            } else {
              this.redCaptures++;
              this.showMessage(`🚩 RED TEAM (${carrier.name}) CAPTURED THE BLUE FLAG!${rewardNote} Flag respawns in 8s...`);
            }

            this.sounds.capture();
            this.sounds.captureFirework();
            this.createCaptureFireworks(new THREE.Vector3(homeBase.x, baseGroundY + 1.5, homeBase.z), carrierTeam!);
            this.addRadioMessage(carrier.name, `🚩 Enemy flag secured and scored at base! Respawning in 8s.`, carrierTeam!);

            if (this.networkClient && this.networkClient.isConnected()) {
              this.networkClient.send({
                type: 'captureFlag',
                team: carrierTeam!,
              });
            }

            if (carrier.isPlayer) this.player.carryingFlag = false;
            if (carrier.bot) {
              carrier.bot.carryingFlag = false;
              if (carrier.bot.flagMesh) carrier.bot.flagMesh.visible = false;
              carrier.bot.tacticalState = 'capturing';
              carrier.bot.tacticalStateTimer = 8;
            }

            // When captured, THE FLAG DISAPPEARS!
            flag.carrier = null;
            flag.isDropped = false;
            flag.isCaptured = true;
            flag.capturedTimer = 8.0; // Flag disappears for 8 seconds
            flag.mesh.visible = false;
            flag.light.intensity = 0;
          }
        }
      } else {
        // Flag is at base or dropped: visible in the world!
        flag.mesh.visible = true;
        flag.mesh.position.copy(flag.currentPos);
        flag.clothMesh.rotation.y = Math.sin(performance.now() * 0.003) * 0.3;

        if (flag.isDropped) {
          flag.dropTimer -= dt;
          flag.light.intensity = 2 + Math.sin(performance.now() * 0.01) * 1.5; // pulsing glow
          if (flag.dropTimer <= 0) {
            this.resetFlagToBase(flag);
            this.showMessage(`🏳️ ${flag.team.toUpperCase()} flag returned to base`);
          }
        } else {
          flag.light.intensity = 3;
        }

        // Check if local player picks it up
        if (!this.player.isDead) {
          const distToPlayer = Math.hypot(this.player.position.x - flag.currentPos.x, this.player.position.z - flag.currentPos.z);
          const flagGround = flag.isDropped ? FLAG_DROPPED_GROUND_TOLERANCE : FLAG_BASE_GROUND_TOLERANCE;
          if (distToPlayer < FLAG_PICKUP_RADIUS && Math.abs(this.player.position.y - flag.currentPos.y) <= flagGround) {
            if (this.playerTeam !== flag.team) {
              // Enemy flag - pick it up! Flag disappears until returned
              flag.carrier = { isPlayer: true, name: 'You' };
              flag.isDropped = false;
              flag.mesh.visible = false;
              this.player.carryingFlag = true;
              this.localFlagTouches[this.playerTeam]++;
              this.sounds.capture();
              this.showMessage(`🚩 YOU TOOK THE ${flag.team.toUpperCase()} FLAG! Bring it to base! (${CAPTURE_ESCAPE_SECONDS}s escape)`);
            } else if (flag.isDropped) {
              // Friendly dropped flag - return it to base!
              this.resetFlagToBase(flag);
              this.localFlagReturns[this.playerTeam]++;
              this.sounds.respawn();
              this.showMessage(`🛡️ YOU RETURNED THE ${flag.team.toUpperCase()} FLAG TO BASE!`);
            }
          }
        }

        // Check if a bot picks it up
        if (!flag.carrier) {
          for (const bot of this.bots) {
            if (bot.isDead || bot.carryingFlag) continue;
            const distToBot = Math.hypot(bot.position.x - flag.currentPos.x, bot.position.z - flag.currentPos.z);
            const vertDist = Math.abs(bot.position.y - flag.currentPos.y);
            const flagGround = flag.isDropped ? FLAG_DROPPED_GROUND_TOLERANCE : FLAG_BASE_GROUND_TOLERANCE;
            if (distToBot < FLAG_PICKUP_RADIUS && vertDist <= flagGround) {
              if (bot.team !== flag.team) {
                // Enemy bot picks up flag! Flag disappears until returned
                flag.carrier = { isPlayer: false, bot, name: bot.name };
                flag.isDropped = false;
                flag.mesh.visible = false;
                bot.carryingFlag = true;
                bot.carrierEscapeUntil = this.localTime + 60;
                this.localFlagTouches[bot.team]++;
                if (bot.flagMesh) bot.flagMesh.visible = true;
                bot.tacticalState = 'returning';
                bot.tacticalStateTimer = 999;
                this.sounds.weaponSwitch();
                this.showMessage(`🚩 ${bot.name} (${bot.team.toUpperCase()}) took the ${flag.team.toUpperCase()} flag!`);
                break;
              } else if (flag.isDropped) {
                // Friendly bot returns dropped flag!
                this.resetFlagToBase(flag);
                this.localFlagReturns[bot.team]++;
                this.sounds.respawn();
                this.showMessage(`🛡️ ${bot.name} returned the ${flag.team.toUpperCase()} flag!`);
                break;
              }
            }
          }
        }
      }
    }
  }

  private createCaptureZones(): void {
    // Capture zones handled in updateFlags
  }

  private spawnTeamBots(team: Team, count: number): void {
    for (let i = 0; i < count; i++) {
      const pos = this.getSafeSpawnPos(team);
      // Dev Mode's named guest: blue's first body, pushing the flag so there
      // is always one bot to follow into the fight by name.
      const devGuest = (this.devMode || !!this.customSettings) && team === 'blue' && i === 0;

      // CTF roles and field jobs. The old roster was 75% flag rushers with one
      // defender (and none on blue in Dev/Custom, where bot 0 is the guest
      // attacker), so nobody dug in. A team now fields a base engineer, two
      // home-line trench builders, a line holder and two assault engineers
      // who dig forward firebases; the rest run or flank the flag, crew the
      // guns, or mine for the workshop.
      let role: 'attacker' | 'defender' | 'flanker' | 'support';
      let archetype: Bot['archetype'];
      let job: Bot['job'] = 'none';

      if (i === 0) {
        role = devGuest ? 'attacker' : 'defender';
        archetype = 'engineer'; // Base fortifier
        job = devGuest ? 'none' : 'base';
      } else if (i === 1) {
        role = 'flanker';
        archetype = 'marksman'; // Long-distance cover fire
      } else if (i === 2) {
        role = 'attacker';
        archetype = 'engineer'; // Forward firebase engineer
        job = 'foxhole';
      } else if (i === 4) {
        role = 'defender';
        archetype = 'engineer'; // Second base bunker (blue's in Dev/Custom)
        job = 'base';
      } else if (i === 5 || i === 9) {
        role = 'defender';
        archetype = 'engineer'; // Home-line trench builder
        job = 'line';
      } else if (i === 10) {
        role = 'defender';
        archetype = 'assault'; // Holds the home line
        job = 'holder';
      } else if (i === 11) {
        role = 'attacker';
        archetype = 'engineer'; // Forward firebase engineer
        job = 'foxhole';
      } else if (i >= 6 && i <= 8) {
        // Gun crew squad: stays with the team's cannon and mortar, crews them
        // and runs shell packs when they run low.
        role = 'support';
        archetype = i === 6 ? 'engineer' : 'assault';
      } else {
        role = 'attacker';
        archetype = (i % 2 === 0) ? 'assault' : 'breacher';
      }

      // Weapons tailored to archetype
      let weapon: 'rifle' | 'smg';
      if (archetype === 'marksman') {
        weapon = 'rifle';
      } else if (archetype === 'assault') {
        weapon = 'smg';
      } else if (archetype === 'engineer') {
        weapon = 'rifle';
      } else {
        weapon = Math.random() < 0.5 ? 'rifle' : 'smg';
      }

      const { group: botMesh, parts } = this.createBotMesh(team, weapon);
      botMesh.position.copy(pos);
      this.scene.add(botMesh);

      // Backpack flag: visible only when carrying the enemy flag. Voxel model
      // shared by bots and remote players.
      const backpackFlagGroup = this.createBackpackFlag(team);
      backpackFlagGroup.visible = false;
      botMesh.add(backpackFlagGroup);

      // Dev Mode numbers bots the way the dev server does (`bot1`, `bot2`, …),
      // continuing across teams so no two bodies share a name. The guest drops
      // the number and is the one bot a viewer can call by name.
      let botName: string;
      if (devGuest) botName = DEV_MODE_SPECIAL_BOT_NAME;
      else if (this.devMode || this.customSettings) botName = `bot${this.bots.length + 1}`;
      else botName = `${team === 'blue' ? 'Blue' : 'Red'} Bot ${i + 1}`;
      const { anchor: nameTag, tag: nameTagTag } = this.createBotNameTag();
      nameTag.position.y = 2.65;
      botMesh.add(nameTag);

      // Attackers fan out across a lane band, and a flanker takes a wide lane:
      // a team that files down the centre line meets the other team's line and
      // parks there, which is how a match runs five minutes with no flag touch.
      const laneOffset = role === 'flanker'
        ? (team === 'blue' ? 1 : -1) * (44 + Math.random() * 8)
        : ((i % 5) - 2) * 13 + (Math.random() - 0.5) * 6;
      const maxAmmo = weapon === 'rifle' ? 10 : 30;
      const initialTacticalState: Bot['tacticalState'] = role === 'attacker' ? 'capturing' : (role === 'defender' || role === 'support' ? 'defending' : 'shooting');
      const homeX = team === 'blue' ? BLUE_FLAG_POS.x : RED_FLAG_POS.x;
      const lineLane = homeX + (job === 'holder' ? -9 : (i === 9 ? 9 : 0));
      const jobSide: 1 | -1 = i === 0 ? -1 : 1;
      const startingBlocks = this.customSettings
        ? (this.customSettings.betaRules ? BETA_BOT_BLOCKS : this.customSettings.botStartingBlocks)
        : (this.devMode
          ? DEV_MODE_BOT_BLOCKS
          : (archetype === 'engineer' ? 26 : (archetype === 'breacher' ? 20 : 14)));

      const bot: Bot = {
        mesh: botMesh,
        position: pos.clone(),
        velocity: new THREE.Vector3(),
        hp: this.customSettings?.botHp ?? BOT_DEFAULT_MAX_HP, maxHp: this.customSettings?.botHp ?? BOT_DEFAULT_MAX_HP,
        isDead: false, respawnTimer: 0,
        targetPos: pos.clone(),
        moveTimer: 1 + Math.random() * 2,
        shootTimer: 0.8 + Math.random() * 1.5,
        burstRemaining: 0,
        burstTimer: 0,
        headY: 1.8, grounded: false, footstepTimer: 0,
        team, name: botName, isDevGuest: devGuest, role, laneOffset,
        nameTag,
        isCrouching: false, crouchTimer: 0,
        behaviorState: role === 'attacker' ? 'rushFlag' : (role === 'flanker' ? 'flanking' : 'defend'),
        behaviorTimer: 2 + Math.random() * 3,
        strafeDirection: Math.random() > 0.5 ? 1 : -1,
        stuckTimer: 0, lastPos: pos.clone(),
        progressMoved: 0, progressSeconds: 0, slowStuck: false,
        trackX: pos.x, trackZ: pos.z,
        jumpCooldown: 0,
        skill: devGuest ? 0.95 : (archetype === 'marksman' ? 0.9 : (0.65 + Math.random() * 0.3)),
        aggression: devGuest ? 0.95 : (archetype === 'assault' ? 0.95 : (0.6 + Math.random() * 0.4)),
        lastDamageTime: 0, lastAttackerName: null, lastAttackedAt: 0,
        lastUsefulAt: this.localTime,
        spawnProtectedUntil: Date.now() + SPAWN_PROTECTION_SECONDS * 1000,
        carrierEscapeUntil: 0,
        dodgeTimer: 1.5 + Math.random(), coverTimer: 0,
        fleeUntil: 0, fleeX: 0, fleeZ: 0,
        weapon,
        weaponMesh: parts.weaponGroup,
        ammo: maxAmmo,
        maxAmmo,
        grenades: grenadesForMode(this.devMode || !!this.customSettings),
        grenadeCooldown: 0,
        isReloading: false,
        reloadTimer: 0,
        aimPitch: 0,
        bodyParts: parts,
        isAiming: false, aimTransition: 0,
        carryingFlag: false, flagMesh: backpackFlagGroup,
        lookAroundTimer: 0, lookAroundTarget: 0,
        walkCycle: Math.random() * Math.PI * 2,
        // Equipment loadout
        hasSpade: true, // All combatants carry entrenching tools
        hasBlocks: true, // All combatants have building resources
        inventoryBlocks: startingBlocks,
        blockBudget: startingBlocks,
        isDigging: false,
        digTimer: 0,
        digTarget: null,
        trenchDepth: 0,
        isInTrench: false,
        isBuilding: false,
        nestId: null,
        nestIdleTimer: 0,
        nestCooldown: 0,
        buildTimer: 0,
        buildTarget: null,
        panicLevel: 0,
        confidence: 0.8 + Math.random() * 0.2,
        suppressionTimer: 0,
        dodgeUntil: 0,
        dodgeX: 0,
        dodgeZ: 0,
        lastSeenEnemy: null,
        memoryPosition: null,
        memoryTimer: 0,
        flankRoute: null,
        flankProgress: 0,
        // Every attacker takes the wing its squad shares, so a squad curves in
        // together from one flank instead of walking the centre line.
        flankSide: role === 'attacker' || role === 'flanker' ? squadFlankSide(Math.floor(i / 3)) : 0,
        flankPoint: null,
        pitTimer: 0,
        escapeSwingAt: 0,
        pitProbeAt: 0,
        squadId: Math.floor(i / 3),
        isLeading: i % 3 === 0,
        squadRole: (i % 3 === 0 ? 'scout' : (i % 3 === 1 ? 'flanker' : 'assault')),
        tacticalState: initialTacticalState,
        tacticalStateTimer: 3 + Math.random() * 3,
        buildCooldown: 1.5 + Math.random() * 2,
        digCooldown: 2 + Math.random() * 3,
        supplyCooldown: 0,
        tacticalBlocksQueued: [],
        job,
        lineLane,
        jobSide,
        work: null,
        workSearchAt: 0,
        fortifyStage: 0,
        postHoldUntil: 0,
        basePost: null,
        basePlan: null,
        nameTagTag,
        lastDrawnState: '',
        archetype,
        // Two miners a side, like the server, kept off the firebase engineers.
        logistics: count >= 6 ? i >= count - 2 : i === 1,
        // Dev Mode always fields one digger a side, a breacher that owns no
        // other duty, so the straight-line route through the ridge is always
        // being tried by somebody. Other modes keep to the lanes.
        tunnelRat: this.devMode && i === 3,
        tunnelNextSwingAt: 0,
        speechText: undefined,
        speechTimer: 0,
        combatJumpCooldown: 1.0 + Math.random() * 2,
        flinchTimer: 0,
        isBreaching: false,
        breachTimer: 0,
        breachTarget: null,
        lastRadioCallTime: 0,
        reactionDelay: 0,
        currentTargetKey: null,
        consecutiveShots: 0,
      };

      this.updateBotNameTag(bot, initialTacticalState === 'capturing' ? '🚩 RUSHING FLAG' : (initialTacticalState === 'defending' ? '🛡️ DEFENDING' : '🎯 PATROLLING'), '#55aaff');
      this.bots.push(bot);
    }
  }

  /**
   * One placeholder for a moving body part, drawn by a shared instanced batch.
   *
   * A bot used to build a `THREE.Mesh` of its own for every body part and
   * every weapon piece — about 16 boxes of a dozen triangles each. At 24 bots
   * that was 349 of the frame's 622 draw calls, almost all of it per-draw cost.
   * The placeholder keeps every position, rotation and visibility flag the
   * animations already set, but the batch draws them all with one call.
   */
  private botPart(kind: string, geometry: () => THREE.BufferGeometry, material: () => THREE.Material): THREE.Object3D {
    const cached = this.resolvePartKind('bot:' + kind, geometry, material, MAX_BOT_PART_INSTANCES, false);
    const part = new THREE.Mesh(cached.batch.mesh.geometry, cached.batch.mesh.material);
    part.layers.set(1);
    part.userData.botPartKind = cached.key;
    if (cached.merged) {
      part.scale.set(cached.sx, cached.sy, cached.sz);
      part.userData[INSTANCE_COLOR_KEY] = cached.color;
    }
    return part;
  }

  /** Resolve (once per original kind) whether that kind shares a merged box
   *  batch or keeps its own. The first call inspects the geometry/material;
   *  later parts of the same kind only reuse the cached decision, so dozens of
   *  bodies never rebuild geometry or materials. */
  private resolvePartKind(
    cacheKey: string,
    geometry: () => THREE.BufferGeometry,
    material: () => THREE.Material,
    capacity: number,
    requireWhite: boolean,
  ): PartKindCache {
    const cached = this.partKindCache.get(cacheKey);
    if (cached) return cached;
    const geo = geometry();
    const mat = material();
    const bucket = mergedBoxBucket(geo, mat, requireWhite);
    let entry: PartKindCache;
    if (bucket) {
      const batch = createPartBatch(
        this.botPartBatches, bucket.key,
        () => new THREE.BoxGeometry(1, 1, 1), bucket.make, MERGED_BOX_CAPACITY,
      );
      if (!batch.mesh.parent) this.scene.add(batch.mesh);
      const size = (geo as THREE.BoxGeometry).parameters;
      const color = mat instanceof THREE.MeshBasicMaterial || mat instanceof THREE.MeshLambertMaterial || mat instanceof THREE.MeshStandardMaterial
        ? mat.color.getHex()
        : 0xffffff;
      entry = { key: bucket.key, batch, merged: true, sx: size.width, sy: size.height, sz: size.depth, color };
    } else {
      const batch = createPartBatch(this.botPartBatches, cacheKey, () => geo, () => mat, capacity);
      if (!batch.mesh.parent) this.scene.add(batch.mesh);
      entry = { key: cacheKey, batch, merged: false, sx: 1, sy: 1, sz: 1, color: 0xffffff };
    }
    this.partKindCache.set(cacheKey, entry);
    return entry;
  }

  /**
   * The prop equivalent of `botPart`: jeeps, emplacements and zone markers draw
   * through the same batches, so a prop costs instances rather than a draw call
   * per box. Props outnumber bodies per kind, hence the larger capacity.
   *
   * The batch material stays white and each part carries its own paint in
   * `userData.instanceColor`, which the bake writes as an instance colour: that
   * is what lets a wreck char, or a bunker flash when hit, without recolouring
   * every other prop that shares the batch.
   */
  private propPart(
    kind: string, geometry: () => THREE.BufferGeometry, material: () => THREE.Material, tint: number,
  ): THREE.Mesh {
    const cached = this.resolvePartKind('prop:' + kind, geometry, material, MAX_PROP_PART_INSTANCES, true);
    const part = new THREE.Mesh(cached.batch.mesh.geometry, cached.batch.mesh.material);
    part.layers.set(1);
    part.userData.botPartKind = cached.key;
    part.userData[INSTANCE_COLOR_KEY] = tint;
    if (cached.merged) part.scale.set(cached.sx, cached.sy, cached.sz);
    return part;
  }

  /**
   * Hand one body's parts to the shared batches. Living bodies (bots and remote
   * players) come through here when they are built, and a corpse clone when it
   * is thrown, so a body costs instances rather than a draw call per box.
   */
  private registerBotPartSource(group: THREE.Group, maxDistance?: number): void {
    this.botPartSources.push({ group, entries: collectPartEntries(group), maxDistance });
  }

  /** Bake every body's parts into the shared instanced batches. Bodies past
   *  the fog wall are skipped; past DETAIL_DISTANCE only a bot's body boxes
   *  stay; a body wholly outside the camera volume is not baked at all. */
  private syncBotPartBatches(): void {
    const camera = this.player.camera;
    const position = camera.position;
    // The bake culls whole bodies against the camera, so it needs this frame's
    // camera matrices, not the ones the last render left behind.
    camera.updateMatrixWorld();
    this.bakeFrustumMatrix.multiplyMatrices(
      camera.projectionMatrix,
      camera.matrixWorldInverse.copy(camera.matrixWorld).invert(),
    );
    this.bakeFrustum.setFromProjectionMatrix(this.bakeFrustumMatrix);
    // Props and bots leave the bake at the fog wall; past DETAIL_DISTANCE only
    // a bot's body boxes stay.
    bakePartSources(this.botPartSources, this.botPartBatches, {
      x: position.x,
      z: position.z,
      maxDistance: this.worldDistance(),
      // Tiny gun/tool voxels only stay within the detail radius; a shorter view
      // pulls that radius in too, so far bots drop ~50 tiny boxes each.
      detailDistance: Math.min(BOT_PART_DETAIL_DISTANCE, this.worldDistance() * 0.34),
      frustum: this.bakeFrustum,
    });
  }

  /**
   * Write this frame's contact blobs: one soft dark ellipse on the terrain
   * under every visible body, vehicle and live supply crate. The batch is one
   * draw call no matter how many there are, and a frame with none hides it.
   */
  /** Ground height under a body's feet for its contact shadow. Looks down from
   *  the feet (not from the sky), so a body in a tunnel, under a bunker or on
   *  a bridge puts its blob on the surface it stands on, not on the roof. */
  private shadowGroundAt(x: number, feetY: number, z: number): number {
    const ix = Math.round(x);
    const iz = Math.round(z);
    const iy = Math.floor(feetY + 0.25);
    const key = ((ix + 2048) * 8192 + (iz + 2048)) * 1024 + ((iy + 256) & 1023);
    const cached = this.shadowGroundCache.get(key);
    if (cached !== undefined) return cached;
    const ground = this.world.getGroundHeightBelow(x, feetY + 0.25, z);
    this.shadowGroundCache.set(key, ground);
    return ground;
  }

  private updateContactShadows(): void {
    const batch = this.contactShadows;
    batch.reset();
    this.shadowGroundCache.clear();
    const groundAt = (x: number, feetY: number, z: number) => this.shadowGroundAt(x, feetY, z);
    // Bodies are about 0.6 m across; the blob is slightly wider than the feet
    // so it reads as a soft shadow rather than a disc bolted to the boots.
    for (const bot of this.bots) {
      if (bot.isDead || !bot.mesh.visible || !bot.mesh.parent) continue;
      const p = bot.position;
      batch.add(p.x, groundAt(p.x, p.y, p.z), p.z, 1.15, 1.15, 0);
    }
    for (const remote of this.remotePlayers.values()) {
      if (!remote.mesh.visible || !remote.mesh.parent) continue;
      const p = remote.mesh.position;
      batch.add(p.x, groundAt(p.x, p.y, p.z), p.z, 1.15, 1.15, 0);
    }
    if (this.localPlayerMesh && this.localPlayerMesh.visible && this.localPlayerMesh.parent) {
      const p = this.localPlayerMesh.position;
      batch.add(p.x, groundAt(p.x, p.y, p.z), p.z, 1.15, 1.15, 0);
    }
    // Vehicles use their smoothed mesh pose and footprint, so the shadow turns
    // and slides with the bodywork instead of stepping with the snapshot.
    for (const { state, mesh } of this.jeeps.values()) {
      if (!mesh.parent || !mesh.visible) continue;
      const spec = vehicleSpec(state.kind);
      const p = mesh.position;
      batch.add(
        p.x, groundAt(p.x, p.y, p.z), p.z,
        spec.halfWidth * 2 + 0.7, spec.halfLength * 2 + 0.7, mesh.rotation.y,
      );
    }
    // Supply crates: the physical footprint from the shared emplacement spec.
    const crate = emplacementSpec('supplyCrate');
    if (crate) {
      for (const [id, mesh] of this.emplacementMeshes) {
        const snapshot = this.emplacedSnapshots.get(id);
        if (!snapshot || snapshot.kind !== 'supplyCrate' || snapshot.wreck) continue;
        if (!mesh.parent || !mesh.visible) continue;
        const p = mesh.position;
        batch.add(
          p.x, groundAt(p.x, p.y, p.z), p.z,
          crate.halfWidth * 2 + 0.6, crate.halfLength * 2 + 0.6, mesh.rotation.y,
        );
      }
    }
    batch.finish();
  }

  private createBotMesh(team: Team, weaponType: 'rifle' | 'smg' = 'rifle'): {
    group: THREE.Group;
    parts: NonNullable<Bot['bodyParts']>;
  } {
    // The rig is shared with the instancing regression test (botRig.ts), which
    // builds the real 56-part voxel body headlessly and counts it in the batches.
    const rig = createBotRig((kind, geometry, material) => this.botPart(kind, geometry, material), team, weaponType);
    this.registerBotPartSource(rig.group, BOT_PART_RENDER_DISTANCE);
    return rig;
  }

  /**
   * A one-line label anchored to `team`, drawn from the shared atlas. Returns
   * its handle: the caller sets `position` and `scale` on `handle.anchor`
   * exactly as it did on the sprite this replaces, and hands the handle back to
   * `nameTags.remove` when the body it belongs to is gone for good.
   */
  private paintNameTag(tag: NameTagHandle, team: Team, name: string, goal?: string): void {
    const color = team === 'blue' ? '#4488ff' : '#ff4444';
    this.nameTags.paint(tag, (ctx) => {
      ctx.fillStyle = color;
      ctx.font = 'bold 32px Arial';
      ctx.textAlign = 'center';
      ctx.fillText(name, 128, goal ? 36 : 40);
      if (goal) {
        ctx.fillStyle = '#cbd5e1';
        ctx.font = '16px Arial';
        ctx.fillText(goal, 128, 62);
      }
    });
  }

  private createNameTag(team: Team, name: string, goal?: string): NameTagHandle {
    const anchor = new THREE.Object3D();
    const tag = this.nameTags.add(anchor, 2, 0.5, 64);
    this.paintNameTag(tag, team, name, goal);
    return tag;
  }

  private createCaptureFireworks(pos: THREE.Vector3, team: Team): void {
    const colors = team === 'blue' ? [0x4488ff, 0x00e5ff, 0xffffff, 0xffd700] : [0xff4444, 0xff9100, 0xffffff, 0xffd700];
    for (let i = 0; i < 32; i++) {
      const color = colors[i % colors.length];

      const angle = (i / 32) * Math.PI * 2 + (Math.random() - 0.5) * 0.4;
      const speed = 5 + Math.random() * 7;
      const vy = 9 + Math.random() * 7;
      const velocity = new THREE.Vector3(Math.cos(angle) * speed, vy, Math.sin(angle) * speed);

      this.captureFireworks.push({
        position: pos.clone(),
        quaternion: new THREE.Quaternion(),
        velocity,
        life: 0,
        maxLife: 1.8 + Math.random() * 0.5,
        color,
      });
    }
  }

  addRadioMessage(sender: string, text: string, team: Team, bot?: Bot): void {
    const msg: RadioMessage = {
      id: Math.random().toString(36).substring(2, 9),
      sender,
      text,
      team,
      time: performance.now(),
    };
    this.radioLog.push(msg);
    if (this.radioLog.length > 8) {
      this.radioLog.shift();
    }
    this.sounds.radioBeep();
    if (bot) {
      bot.speechText = text;
      bot.speechTimer = 3.5;
      this.updateBotNameTag(bot, bot.tacticalState, bot.team === 'blue' ? '#60a5fa' : '#f87171');
    }
  }

  /** A bot's two-line label: name, health bar and the action callout. */
  private createBotNameTag(): { anchor: THREE.Object3D; tag: NameTagHandle } {
    const anchor = new THREE.Object3D();
    const tag = this.nameTags.add(anchor, 2.6, 1.3);
    return { anchor, tag };
  }

  private updateBotNameTag(bot: Bot, actionText: string, actionColor: string): void {
    if (!bot.nameTagTag) return;
    const stateKey = `${actionText}_${Math.round(bot.hp)}_${bot.speechText || ''}`;
    if (bot.lastDrawnState === stateKey) return;
    bot.lastDrawnState = stateKey;
    bot.lastTagAction = actionText;
    bot.lastTagColor = actionColor;

    this.nameTags.paint(bot.nameTagTag, (ctx) => {

    // 1. Speech balloon if bot has an active radio speech callout
    if (bot.speechText) {
      ctx.font = 'bold 12px Arial, sans-serif';
      const textMetrics = ctx.measureText(bot.speechText);
      const speechWidth = Math.min(244, Math.max(120, textMetrics.width + 18));
      const speechX = 128 - speechWidth / 2;
      ctx.fillStyle = 'rgba(10, 15, 26, 0.94)';
      ctx.beginPath();
      if (typeof (ctx as any).roundRect === 'function') {
        (ctx as any).roundRect(speechX, 4, speechWidth, 22, 6);
      } else {
        ctx.rect(speechX, 4, speechWidth, 22);
      }
      ctx.fill();
      ctx.strokeStyle = '#ffd700';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.fillText(bot.speechText, 128, 19);
    }

    // 2. Bot name + archetype tag
    const archetypeLabel = bot.archetype ? `[${bot.archetype.toUpperCase()}]` : '';
    ctx.font = 'bold 18px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.95)';
    ctx.shadowBlur = 5;
    // The named guest wears gold, so it reads apart from the numbered roster.
    ctx.fillStyle = bot.isDevGuest
      ? '#ffd166'
      : (bot.team === 'blue' ? '#60a5fa' : '#f87171');
    ctx.fillText(`${bot.name} ${archetypeLabel}`, 128, bot.speechText ? 52 : 36);

    // 3. Dynamic Health Bar (140px wide)
    ctx.shadowBlur = 0;
    const barY = bot.speechText ? 60 : 44;
    const barWidth = 140;
    const barHeight = 8;
    const barX = 128 - barWidth / 2;

    // Bar background
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.beginPath();
    if (typeof (ctx as any).roundRect === 'function') {
      (ctx as any).roundRect(barX, barY, barWidth, barHeight, 4);
    } else {
      ctx.rect(barX, barY, barWidth, barHeight);
    }
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Bar fill
    const hpRatio = Math.max(0, Math.min(1, bot.hp / bot.maxHp));
    if (hpRatio > 0) {
      const fillWidth = Math.max(4, barWidth * hpRatio);
      ctx.fillStyle = hpRatio > 0.6 ? '#10b981' : (hpRatio > 0.3 ? '#f59e0b' : '#ef4444');
      ctx.beginPath();
      if (typeof (ctx as any).roundRect === 'function') {
        (ctx as any).roundRect(barX, barY, fillWidth, barHeight, 4);
      } else {
        ctx.rect(barX, barY, fillWidth, barHeight);
      }
      ctx.fill();
    }

    // 4. Status action pill
    const badgeY = bot.speechText ? 76 : 60;
    const badgeHeight = 28;
    ctx.font = 'bold 14px Arial, sans-serif';
    const textWidth = ctx.measureText(actionText).width;
    const badgeWidth = Math.min(240, Math.max(120, textWidth + 24));
    const badgeX = 128 - badgeWidth / 2;

    // Dark rounded rect pill
    ctx.fillStyle = 'rgba(12, 18, 34, 0.92)';
    ctx.beginPath();
    if (typeof (ctx as any).roundRect === 'function') {
      (ctx as any).roundRect(badgeX, badgeY, badgeWidth, badgeHeight, 6);
    } else {
      ctx.rect(badgeX, badgeY, badgeWidth, badgeHeight);
    }
    ctx.fill();

    // Border with action color
    ctx.strokeStyle = actionColor;
    ctx.lineWidth = 2;
    ctx.stroke();

    // Action text in action color
    ctx.fillStyle = actionColor;
    ctx.textAlign = 'center';
    ctx.fillText(actionText, 128, badgeY + 19);

    });
  }

  /** Server frag events: draw the throw, bounce and burst, and keep the HUD
   *  stack/cooldown in step with the server's authoritative state. */
  private registerGrenadeHandlers(): void {
    const network = this.networkClient;
    if (!network) return;
    network.onMessage('grenadeFired', (msg: any) => {
      this.spawnOnlineGrenade(msg);
    });
    network.onMessage('grenadeBounced', (msg: any) => {
      if (!msg.position) return;
      const { distance, pan } = this.soundsAt(msg.position);
      this.sounds.grenadeBounce(distance, pan, typeof msg.speed === 'number' ? msg.speed : 0);
    });
    network.onMessage('grenadeExploded', (msg: any) => {
      if (!msg.position) return;
      const index = this.onlineGrenades?.findIndex((g) => g.id === msg.id) ?? -1;
      if (index >= 0) {
        const [grenade] = this.onlineGrenades.splice(index, 1);
        this.scene.remove(grenade.mesh);
      }
      const radius = typeof msg.radius === 'number' && msg.radius > 0 ? msg.radius : GRENADE_BLAST_RADIUS;
      this.spawnBlast(msg.position, radius);
      const { distance, pan } = this.soundsAt(msg.position);
      this.sounds.grenadeBlast(distance, pan);
    });
    network.onMessage('grenadeState', (msg: any) => {
      if (typeof msg.grenades === 'number') this.playerGrenades = Math.max(0, msg.grenades);
      if (typeof msg.cooldown === 'number') this.grenadeCooldown = Math.max(0, msg.cooldown);
    });
  }

  private initializeNetwork(): void {
    // The transport owns the join: it asserts this identity once per session,
    // from the only place that knows the token a (re)connect just issued. It
    // never carries the stale menu-time position — the server picks the spawn.
    this.networkClient = new NetworkClient(this.serverUrl, this.playerTeam, this.playerName, this.serverPassword);

    this.networkClient.onConnect(() => {
      this.showMessage(`Connected to game server as ${this.playerTeam.toUpperCase()}!`);
      this.onlineJoinConfirmed = false;
    });

    this.networkClient.onDisconnect(() => {
      this.onlineJoinConfirmed = false;
      // A sample from the ended session is not a reading of the new one.
      this.latency.reset();
      this.showMessage('Disconnected from server. Reconnecting...');
    });

    this.networkClient.onSendError(() => {
      // The HTTP fallback does not retry: one POST lost means one action was
      // lost, so tell the player instead of failing silently.
      this.showMessage('⚠️ An action did not reach the server. Check your connection.');
    });

    // Handle full init message
    this.networkClient.onMessage('init', (msg: any) => {
      // /api/status supplied the size before the world was built; this is the
      // server's own confirmation. If the probe failed or a proxy answered for
      // another deploy, the client already built the wrong arena: refuse the
      // session rather than dropping the player into a mismatched map.
      if (typeof msg.mapSize === 'number' && msg.mapSize !== WORLD_SIZE) {
        const reason = `Arena size mismatch: this server uses ${msg.mapSize} blocks, but this client built ${WORLD_SIZE}. Reload the page to re-detect the map, or update the client.`;
        console.error(reason);
        this.onKicked?.(reason);
        try {
          this.networkClient?.disconnect();
        } catch {
          /* already closing */
        }
        return;
      }
      this.resetSessionState();
      this.localPlayerId = msg.playerId;
      // A fresh session's roster replaces whatever the last server listed; it
      // is filled below from the init snapshot's full body list.
      this.onlineRoster.clear();
      this.serverHidesWithPlayerHidden = msg.playerHidden === true;
      this.serverBetaRules = msg.betaRules === true;
      if (typeof msg.respawnSeconds === 'number' && msg.respawnSeconds >= 0) {
        this.respawnSeconds = msg.respawnSeconds;
      }
      this.canSpectate = true;
      // Fresh session: drop any feedback left over from a previous server.
      this.killfeed = [];
      this.damageSources = [];
      this.latency.reset();
      // Round HUD: adopt the server clock immediately, otherwise a late joiner
      // would show round 1 with a full 30:00 clock until the next 1Hz sync.
      if (msg.round) this.applyRoundSnapshot(msg.round as RoundSnapshot);
      // Bench blueprints survive reconnects: the server sends this player's
      // crafted slots with the rest of the init snapshot.
      this.craftedSlots = Array.isArray(msg.blueprints) ? (msg.blueprints as BlueprintSlots) : [null, null, null];
      this.teamBlueprints = msg.teamBlueprints && typeof msg.teamBlueprints === 'object'
        ? (msg.teamBlueprints as BlueprintCounts)
        : {};
      this.serverWorkshopIncome = typeof msg.workshopIncomePerSecond === 'number'
        ? msg.workshopIncomePerSecond
        : null;
      // Scoreboard: adopt the server's authoritative K/D/capture tallies.
      // Clear stale singleplayer tallies first so they don't linger in online play.
      this.statsById.clear();
      if (msg.stats && typeof msg.stats === 'object') {
        for (const [id, s] of Object.entries(msg.stats as Record<string, PlayerStats>)) {
          this.statsById.set(id, { kills: s.kills || 0, deaths: s.deaths || 0, captures: s.captures || 0 });
        }
      }
      // Snap the local player to the server-authoritative state. Previously
      // the client kept its old menu-time position and pushed it back to the
      // server on the next input frame, which could teleport the server-side
      // player into danger (instant-elimination-on-join bug).
      if (msg.state) {
        const st = msg.state as PlayerState;
        if (st.position) {
          this.player.position.set(st.position.x, st.position.y, st.position.z);
        }
        this.player.velocity.set(0, 0, 0);
        // Force alive on join: never let a stale/dead server snapshot leave the
        // client in an eliminated state at spawn. The server's requestRespawn
        // handler guarantees a fresh full-HP spawn; if any event races or drops,
        // this ensures the local player starts alive and can move/shoot.
        this.player.isDead = false;
        this.player.respawnTimer = 0;
        this.player.hp = typeof st.hp === 'number' ? Math.max(st.hp, 1) : 100;
        if (typeof st.spawnProtected === 'boolean') this.spawnProtected = st.spawnProtected;
        if (typeof st.grenades === 'number') this.playerGrenades = st.grenades;
        this.grenadeCooldown = 0;
        // init is sent before the server processes our team selection.
        // Keep the selected team until the authoritative join update arrives.
        this.player.updateCamera();
      }
      if (msg.captures) {
        this.blueCaptures = msg.captures.blue || 0;
        this.redCaptures = msg.captures.red || 0;
      }
      if (msg.scores) {
        this.blueKills = msg.scores.blue || 0;
        this.redKills = msg.scores.red || 0;
      }
      // Add existing players. The init list is the whole roster (bodies, not
      // connections), so every id gets a scoreboard row even when its mesh is
      // later hidden by the interest radius.
      if (msg.players && Array.isArray(msg.players)) {
        for (const p of msg.players) {
          if (!p?.state || p.id === this.localPlayerId) continue;
          this.rememberRosterBody(p.id, p.state);
          this.addRemotePlayer(p.id, p.state);
        }
      }
      if (typeof msg.inventory === 'number') {
        this.inventory = msg.inventory;
      }
      this.depositable = typeof msg.depositable === 'number' ? msg.depositable : 0;
      if (msg.workshops) {
        this.workshops = msg.workshops as Workshops;
        this.renderWorkshops(this.workshops);
      }
      this.applyJeeps(Array.isArray(msg.jeeps) ? msg.jeeps : []);
      // The init snapshot carries the server's builds too; without this a
      // restarted server would leave last session's emplacements standing
      // until an unrelated change happened to rebroadcast them.
      this.applyEmplacements(Array.isArray(msg.emplacements) ? msg.emplacements : []);
      // Apply authoritative flag snapshot (late-joiner sync)
      if (msg.flags) {
        const applyFlagSnapshot = (team: 'blue' | 'red') => {
          const f = msg.flags[team];
          if (!f) return;
          const flag = team === 'blue' ? this.blueFlag : this.redFlag;
          if (team === 'blue') {
            this.serverBlueFlagAtBase = !!f.atBase;
            this.serverBlueFlagCarrierId = f.carrierId ?? null;
            if (!f.atBase && !f.carrierId && f.droppedPosition) {
              this.blueFlag.currentPos.set(f.droppedPosition.x, f.droppedPosition.y, f.droppedPosition.z);
              this.blueFlag.mesh.position.copy(this.blueFlag.currentPos);
              this.blueFlag.isDropped = true;
              this.blueFlag.isCaptured = false;
              this.blueFlag.carrier = null;
              this.blueFlag.mesh.visible = true;
            }
          } else {
            this.serverRedFlagAtBase = !!f.atBase;
            this.serverRedFlagCarrierId = f.carrierId ?? null;
            if (!f.atBase && !f.carrierId && f.droppedPosition) {
              this.redFlag.currentPos.set(f.droppedPosition.x, f.droppedPosition.y, f.droppedPosition.z);
              this.redFlag.mesh.position.copy(this.redFlag.currentPos);
              this.redFlag.isDropped = true;
              this.redFlag.isCaptured = false;
              this.redFlag.carrier = null;
              this.redFlag.mesh.visible = true;
            }
          }
          if (f.atBase) {
            this.resetFlagToBase(flag);
          } else if (f.droppedPosition) {
            flag.currentPos.set(f.droppedPosition.x, f.droppedPosition.y + 0.5, f.droppedPosition.z);
            flag.mesh.position.copy(flag.currentPos);
            flag.carrier = null;
            flag.isDropped = true;
            flag.isCaptured = false;
            flag.mesh.visible = true;
          } else if (f.respawnTimer > 0) {
            // Captured and respawning: hidden until server returns it
            flag.carrier = null;
            flag.isDropped = false;
            flag.isCaptured = true;
            flag.capturedTimer = f.respawnTimer;
            flag.mesh.visible = false;
            flag.light.intensity = 0;
          } else {
            // Carried by someone (or just taken): hidden at post
            flag.carrier = null;
            flag.isDropped = false;
            flag.isCaptured = false;
            flag.mesh.visible = false;
            flag.light.intensity = 0;
          }
        };
        applyFlagSnapshot('blue');
        applyFlagSnapshot('red');
      }
      if (msg.voxelChanges && Array.isArray(msg.voxelChanges) && msg.voxelChanges.length > 0) {
        for (const change of msg.voxelChanges) {
          this.world.setVoxel(change.x, change.y, change.z, change.type, change.durability);
        }
        this.world.update(true);
      }
      this.showMessage(`🟢 Online Match Ready! (${this.playerTeam.toUpperCase()} Team)`);
    });

    this.networkClient.onMessage('joined', (msg: any) => {
      const state = msg.state as PlayerState;
      if (!state?.position || (state.team !== 'red' && state.team !== 'blue')) return;
      this.playerTeam = state.team;
      this.player.team = state.team;
      this.player.position.set(state.position.x, state.position.y, state.position.z);
      this.player.velocity.set(0, 0, 0);
      this.player.yaw = state.team === 'blue' ? Math.PI : 0;
      this.player.updateCamera();
      this.onlineJoinConfirmed = true;
      if (typeof state.reserveAmmo === 'number') this.ammoReserve = state.reserveAmmo;
      if (typeof state.shellPacks === 'number') this.shellPacks = state.shellPacks;
      if (typeof state.grenades === 'number') this.playerGrenades = state.grenades;
      this.grenadeCooldown = 0;
    });

    // Handle player joined: a join is a roster event, broadcast to every
    // client regardless of distance (only the state stream is radius-limited).
    this.networkClient.onMessage('playerJoined', (msg: any) => {
      if (msg.playerId === this.localPlayerId || !msg.state) return;
      this.rememberRosterBody(msg.playerId, msg.state);
      this.addRemotePlayer(msg.playerId, msg.state);
    });

    // Out of the interest radius: the mesh goes, the scoreboard row stays.
    this.networkClient.onMessage('playerHidden', (msg: any) => {
      this.hideRemotePlayer(msg.playerId);
    });

    // Handle player left. A server that predates `playerHidden` culls with
    // this same message; the last stream distance tells its culls from a real
    // leave, so those rows survive until the body streams again.
    this.networkClient.onMessage('playerLeft', (msg: any) => {
      const remote = this.remotePlayers.get(msg.playerId);
      if (!this.serverHidesWithPlayerHidden && remote) {
        const currentDistance = Math.hypot(
          remote.state.position.x - this.player.position.x,
          remote.state.position.z - this.player.position.z,
        );
        if (isLegacyInterestCull(remote.lastViewerDistance, currentDistance)) {
          this.hideRemotePlayer(msg.playerId);
          return;
        }
      }
      this.onlineRoster.delete(msg.playerId);
      this.removeRemotePlayer(msg.playerId);
    });

    // Handle player updated
    this.networkClient.onMessage('playerUpdated', (msg: any) => {
      if (msg.playerId === this.localPlayerId) {
        if (msg.state) {
          // The server is authoritative over HP in both directions: damage
          // takes it down and out-of-combat regen brings it back up. Only the
          // downward direction makes a hurt sound.
          if (typeof msg.state.hp === 'number' && msg.state.hp < this.player.hp) {
            this.sounds.hurt();
          }
          if (typeof msg.state.hp === 'number') this.player.hp = msg.state.hp;
          if (typeof msg.state.reserveAmmo === 'number') this.ammoReserve = msg.state.reserveAmmo;
          if (typeof msg.state.shellPacks === 'number') this.shellPacks = msg.state.shellPacks;
          if (typeof msg.state.grenades === 'number') this.playerGrenades = msg.state.grenades;
          if (typeof msg.state.spawnProtected === 'boolean') this.spawnProtected = msg.state.spawnProtected;
        }
        return;
      }
      let remote = this.remotePlayers.get(msg.playerId);
      if (!remote) {
        // A body this client has not seen before always arrives as a full state;
        // a delta with no position cannot build a mesh, so it is dropped.
        if (!msg.state || !msg.state.position) return;
        this.rememberRosterBody(msg.playerId, msg.state);
        this.addRemotePlayer(msg.playerId, msg.state);
        remote = this.remotePlayers.get(msg.playerId);
      } else if (remote.hiddenByInterest) {
        // An interest-culled body comes back only with a full state: a delta
        // (say, a magazine update) must not place a stale position on screen.
        if (!msg.state || !msg.state.position) return;
        this.restoreRemoteBody(remote);
      }
      if (remote) {
        // The server streams only the fields that changed, so merge instead of
        // replace: a delta carrying just a position must not wipe hp or team.
        const nextState = { ...remote.state, ...msg.state };
        // If team changed, rebuild mesh and nametag with the correct team colors!
        if (remote.state.team !== nextState.team) {
          // A new team paints a new label: the old cell goes back to the atlas
          // instead of being held by a tag nothing draws any more.
          this.disposeRemoteFlag(remote);
          this.scene.remove(remote.mesh);
          this.nameTags.remove(remote.nameTag);
          const { group: mesh } = this.createBotMesh(nextState.team as Team);
          const nameTag = this.createNameTag(nextState.team as Team, this.remoteBodyName(nextState, msg.playerId), nextState.isBot ? nextState.botGoal : undefined);
          nameTag.anchor.position.y = 2.6;
          mesh.add(nameTag.anchor);
          // Keep the body where it was: a new mesh starts at the origin and
          // facing +Z, so copy both the old position and its current yaw.
          mesh.position.copy(remote.mesh.position);
          if (mesh.rotation && remote.mesh.rotation) mesh.rotation.y = remote.mesh.rotation.y;
          this.scene.add(mesh);
          remote.mesh = mesh;
          remote.nameTag = nameTag;
        }
        const wasDead = remote.state.isDead;
        const goalChanged = remote.state.botGoal !== nextState.botGoal;
        remote.state = nextState;
        if (nextState.isBot && goalChanged && remote.nameTag) {
          this.paintNameTag(remote.nameTag, nextState.team as Team, this.remoteBodyName(nextState, msg.playerId), nextState.botGoal);
        }
        if (!nextState.isDead) {
          remote.corpseSpawned = false;
          // Death holes stay on the body until it respawns. Restoring on every
          // state sync made online holes vanish at once.
          if (wasDead) this.restoreHitVoxelParts(remote.mesh);
        }
        remote.mesh.visible = !remote.hiddenByInterest && !nextState.isDead
          && !this.remoteBodySeated(msg.playerId);
        remote.targetPosition.set(nextState.position.x, nextState.position.y, nextState.position.z);
        remote.targetRotation.set(0, nextState.rotation.yaw, 0, 'YXZ');
        // Keep a short history of samples so the renderer can blend between
        // them instead of chasing the latest single snapshot.
        if (!remote.snapshots) remote.snapshots = [];
        remote.snapshots.push({ t: performance.now(), x: nextState.position.x, y: nextState.position.y, z: nextState.position.z, yaw: nextState.rotation.yaw });
        if (remote.snapshots.length > 4) remote.snapshots.shift();
        // Interest streaming, not just a join: an old server's `playerLeft` can
        // now be told apart from its cull (see isLegacyInterestCull).
        remote.lastViewerDistance = Math.hypot(
          nextState.position.x - this.player.position.x,
          nextState.position.z - this.player.position.z,
        );
      }
    });

    // Handle remote player shot (muzzle flash, tracer, 3D sound)
    this.networkClient.onMessage('playerShot', (msg: any) => {
      // Ordinary shots from this client are drawn locally when the trigger is
      // pulled. A nest has no local shot of its own, so its event is drawn here
      // even when the server names this player as the gunner.
      if (msg.playerId === this.localPlayerId && msg.weapon !== 'mgNest') return;
      this.renderRemotePlayerShot(msg.playerId, msg.origin, msg.direction, msg.weapon);
    });

    // Handle hit confirmed on enemy
    this.networkClient.onMessage('hitConfirmed', (msg: any) => {
      this.hitMarkerTimer = 0.25;
      this.sounds.hitMarker();
      if (msg.isHeadshot) {
        this.sounds.headshot();
      }
    });

    // Handle player damaged. The server is authoritative and broadcasts a
    // full-state sync (playerUpdated) right after damage, so applying the
    // delta locally too would double every hit (two shots killing from full
    // HP). This event is used ONLY for feedback (sound/flash); never mutate
    // local or remote HP here — trust the authoritative state sync instead.
    this.networkClient.onMessage('playerDamaged', (msg: any) => {
      if (msg.playerId === this.localPlayerId) {
        if (!this.player.isDead) {
          this.sounds.hurt();
        }
        // Record WHERE it came from (world space) so the HUD arc keeps
        // pointing at the shooter even after the player turns.
        const attackerPos =
          msg.attackerId && msg.attackerId !== this.localPlayerId
            ? this.remotePlayers.get(msg.attackerId)?.state.position
            : undefined;
        if (attackerPos && Number.isFinite(attackerPos.x) && Number.isFinite(attackerPos.z)) {
          const nowSec = (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;
          this.damageSources.push({
            x: attackerPos.x,
            z: attackerPos.z,
            until: nowSec + DAMAGE_INDICATOR_SECONDS,
          });
          if (this.damageSources.length > 6) this.damageSources.shift();
        }
      } else {
        const remote = this.remotePlayers.get(msg.playerId);
        if (remote && !remote.state.isDead) {
          // Feedback only: brief red damage flash tint on the remote mesh.
          // Wounds never take voxels off a living body; see spawnDeathVoxels.
          remote.damageFlashTimer = 0.2;
        }
      }
    });

    // Handle player died
    this.networkClient.onMessage('playerDied', (msg: any) => {
      this.pushKillfeed(msg.killerId, msg.playerId, msg.weapon, !!msg.isHeadshot);
      if (msg.playerId === this.localPlayerId) {
        // Guard against re-applying death (double respawn timers / sounds)
        if (!this.player.isDead) {
          this.player.die();
          // Start the liveness net's 6 s clock at the death, not at process
          // start: `lastRespawnRequestTime` began at 0, so the first dead frame
          // looked 6 s stale and asked the server for a respawn at once.
          this.lastRespawnRequestTime = Date.now();
          // Clear flag-carry state immediately; the server also broadcasts a
          // flagDropped event which repositions the flag on the ground.
          this.player.carryingFlag = false;
          this.serverCarryingEnemyFlag = false;
          // Clear OUR carrier id on the flag we were holding — otherwise the
          // post stays "hidden, carried by <us>" until the flagDropped event
          // lands, and any desync in between can render ghost duplicates.
          if (this.serverCarriedFlagTeam === 'blue') this.serverBlueFlagCarrierId = null;
          if (this.serverCarriedFlagTeam === 'red') this.serverRedFlagCarrierId = null;
          this.serverCarriedFlagTeam = null;
          // Entering spectator mode kills the body on purpose, and no respawn
          // is coming until the player steps back in.
          this.player.respawnTimer = this.isSpectating ? 0 : this.respawnSeconds;
          // Dying releases the seat on the server, but it only sends
          // emplacementExited to a gunner who is still alive. Clearing it here
          // matters: a stale mount pins the camera to the nest and drops the
          // player back into it on respawn, with no way to step out.
          this.mountedEmplacementId = null;
          this.isLeftDown = false;
          this.weaponContainer.visible = !this.isSpectating;
          if (this.isSpectating) {
            this.showMessage('🎥 Spectating — your body is out of the round');
          } else {
            this.sounds.deathSound();
            this.showMessage(`☠️ You were eliminated! Respawning in ${this.respawnSeconds}s...`);
          }
        }
      } else {
        const remote = this.remotePlayers.get(msg.playerId);
        // The server broadcasts the dead `playerUpdated` state BEFORE
        // `playerDied`, so `remote.state.isDead` is already true here. Guard on
        // our own per-death flag instead, or the corpse is never thrown and the
        // body just disappears. A replayed or resent death still throws once.
        if (remote) {
          remote.mesh.visible = false;
          remote.state.isDead = true;
          remote.state.hp = 0;
        }
        // The dead state has already hidden the living mesh when this event
        // runs, so the burst reads the parts with the root shown.
        if (remote && !remote.corpseSpawned) {
          if (!remote.hiddenByInterest) {
            this.spawnDeathVoxels(remote.mesh, remote.mesh.position);
            this.ragdolls.spawn(remote.mesh, remote.mesh.position, remote.mesh.rotation.y);
          }
          remote.corpseSpawned = true;
        }
        if (msg.killerId === this.localPlayerId) {
          // Optimistic local increment only when not networked (singleplayer /
          // bot kills handled locally). In multiplayer the server broadcasts
          // authoritative totals via `scoreUpdate`, so incrementing here too
          // would double-count.
          if (!this.networkClient?.isConnected()) {
            if (this.playerTeam === 'blue') this.blueKills++; else this.redKills++;
          }
          this.sounds.killSound();
          this.showMessage(`🎯 You eliminated Player ${msg.playerId.slice(-4)}!`);
        }
      }
    });

    // Handle authoritative team score sync from the server
    this.networkClient.onMessage('scoreUpdate', (msg: any) => {
      if (msg.scores) {
        this.blueKills = msg.scores.blue || 0;
        this.redKills = msg.scores.red || 0;
      }
    });

    // Handle live per-player K/D/capture stats so the Tab scoreboard stays in
    // sync for everyone (previously only refreshed on join via `init`).
    this.networkClient.onMessage('statsUpdate', (msg: any) => {
      if (!msg.stats) return;
      for (const [id, s] of Object.entries(msg.stats)) {
        const st = s as any;
        this.statsById.set(id, {
          kills: st.kills ?? 0,
          deaths: st.deaths ?? 0,
          captures: st.captures ?? 0,
        });
      }
    });

    // Handle player respawned
    this.networkClient.onMessage('spectatorToggled', (msg: any) => {
      if (msg.playerId !== this.localPlayerId) return;
      // Leaving spectator mode before the death clock ends keeps the body dead.
      // Mirror the remaining wait so the death screen shows it.
      if (!msg.isSpectating && typeof msg.respawnSecondsRemaining === 'number' && this.player.isDead) {
        this.player.respawnTimer = msg.respawnSecondsRemaining;
      }
    });

    this.networkClient.onMessage('playerRespawned', (msg: any) => {
      if (msg.playerId === this.localPlayerId) {
        this.handlePlayerRespawn(new THREE.Vector3(msg.position.x, msg.position.y, msg.position.z));
      } else {
        const remote = this.remotePlayers.get(msg.playerId);
        if (remote) {
          remote.state.isDead = false;
          remote.corpseSpawned = false;
          // The server reports a respawn with this event only, so the dead-to-
          // alive state sync above never runs for it: restore the voxels here.
          this.restoreHitVoxelParts(remote.mesh);
          // The hp comes with the next state message: a bot's maximum is 130, so
          // writing the player's 100 here was a wrong number on every bot.
          // A body outside the interest radius stays hidden until its next full
          // state arrives; a respawn is not a stream of its own.
          remote.mesh.visible = !remote.hiddenByInterest && !this.remoteBodySeated(msg.playerId);
          remote.mesh.position.set(msg.position.x, msg.position.y, msg.position.z);
          remote.targetPosition.set(msg.position.x, msg.position.y, msg.position.z);
          this.clearStaleSeat(msg.playerId);
        }
      }
    });

    // A round is over: the server regenerated the map, and every client rebuilds
    // it from the same procedural pass. Both sides run the same terrain function,
    // so a finished match leaves no craters, holes or player builds behind and
    // nothing has to be shipped over the socket.
    this.networkClient.onMessage('worldReset', () => {
      // Immediate: only the cells that were touched are rewritten (a few
      // thousand, not the whole 640x640 map), and their chunks rebuild through
      // the normal per-frame budget. `update(true)` here would re-mesh every
      // chunk at once and stall the frame for seconds.
      this.resetWorldState();
    });

    // Handle voxel changes from server
    this.networkClient.onMessage('voxelChanged', (msg: any) => {
      const { x, y, z, type, durability } = msg.change;
      const prevVoxel = this.world.getVoxel(x, y, z);
      // `by` names the player or bot whose tool removed the block: digging
      // draws no debris at all, so any tagged removal is silent.
      const by = msg.change.by as string | undefined;
      const collapsed = msg.change.collapsed === true;
      // A collapse is drawn by the falling-block system from the old cell, so
      // suppress the chips the ordinary removal would throw.
      this.debrisMode = by === undefined && !collapsed ? 'fall' : 'none';
      this.world.setVoxel(x, y, z, type, durability);
      this.debrisMode = 'fall';
      if (collapsed && prevVoxel && prevVoxel.type !== 0) {
        this.fallingBlocks.spawn(x, y, z, prevVoxel.type, this.world.getGroundHeight(x + 0.5, z + 0.5));
      }
      
      // If solid voxel with partial durability, update color immediately
      if (type !== 0 && durability < VOXEL_MAX_DURABILITY) {
        this.world.updateVoxelColor(x, y, z, type, durability);
      }

      // Audio feedback falls off with the player's distance to the cell.
      this.soundAt({ x, y, z }, (distance, pan) => {
        if (type === 0 && prevVoxel && prevVoxel.type !== 0) {
          this.sounds.spadeHit(distance, pan);
        } else if (type === 4 && (!prevVoxel || prevVoxel.type === 0)) {
          this.sounds.buildPlace(distance, pan);
        }
      });
    });

    // Handle inventory updates from server
    this.networkClient.onMessage('inventoryUpdated', (msg: any) => {
      if (typeof msg.inventory === 'number') {
        this.inventory = msg.inventory;
      }
    });

    this.networkClient.onMessage('resourcesUpdated', (msg: any) => {
      this.depositable = msg.depositable;
    });
    this.networkClient.onMessage('workshopsUpdated', (msg: any) => {
      this.workshops = msg.workshops as Workshops;
    });
    this.networkClient.onMessage('blueprintsUpdated', (msg: any) => {
      if (!Array.isArray(msg.blueprints)) return;
      if (msg.teamBlueprints && typeof msg.teamBlueprints === 'object') {
        this.teamBlueprints = msg.teamBlueprints as BlueprintCounts;
      }
      const previous = this.craftedSlots;
      this.craftedSlots = msg.blueprints as BlueprintSlots;
      // Say what the bench just built; the slot update alone is invisible in a
      // busy HUD. Only a slot that went from empty to filled counts as a craft.
      const craftedAt = this.craftedSlots.findIndex((kind, i) => kind !== null && previous[i] === null);
      if (craftedAt >= 0) {
        const spec = emplacementSpec(this.craftedSlots[craftedAt]!);
        if (spec) this.showBenchMessage(`🔧 Crafted ${spec.kind} into slot ${craftedAt + 5} · -${spec.cost} blocks`);
      }
      // Placing a blueprint empties its slot, so the ghost must go away rather
      // than linger as a ghost the server would refuse.
      if (this.blueprintIndex !== null && !this.craftedSlots[this.blueprintIndex]) this.cancelBlueprint();
    });

    this.networkClient.onMessage('jeepsUpdated', (msg: any) => {
      if (Array.isArray(msg.jeeps)) this.applyJeeps(msg.jeeps as JeepSnapshot[]);
    });
    // Rounds ringing off a hull: the crew is sitting at the impact point, so
    // the shared world-sound falloff gives them full volume; nearby infantry
    // get the same clank, panned and faded by distance.
    this.networkClient.onMessage('jeepDamaged', (msg: any) => {
      if (!msg.position) return;
      const { distance, pan } = this.soundsAt(msg.position);
      this.sounds.jeepHullHit(distance, pan);
      // A round ringing off the hull has to read on screen as well as in the
      // crew's HP line: a burst at the armour is where the eye is looking.
      this.burstHullSparks(msg.jeepId, msg.position);
      // Voxels chip off a vehicle only when it is destroyed; see the wreck
      // transition in applyJeeps. Non-lethal hits keep sparks/hit marker only.
      // The shooter still gets the body-style hit marker, but through this
      // dedicated vehicle event rather than a fake player hit.
      if (msg.shooterId === this.localPlayerId) {
        this.hitMarkerTimer = 0.25;
        this.sounds.hitMarker();
      }
    });
    this.networkClient.onMessage('vehicleShot', (msg: any) => {
      if (!msg.origin || !msg.direction) return;
      const origin = new THREE.Vector3(msg.origin.x, msg.origin.y, msg.origin.z);
      const direction = new THREE.Vector3(msg.direction.x, msg.direction.y, msg.direction.z).normalize();
      this.createMuzzleFlash(origin, direction);
      if (msg.weapon === 'mg') {
        this.createBulletTracer(origin, direction, 110, 300);
        this.soundAt(origin, (distance, pan) => this.sounds.playDistantShot('rifle', distance, pan));
      } else {
        this.soundAt(origin, (distance, pan) => this.sounds.collapseAt(distance, pan));
      }
    });
    this.networkClient.onMessage('emplacementPreview', (msg: any) => {
      if (!this.ghost) return;
      this.ghostValid = msg.ok === true;
      if (this.ghostValid && msg.position) {
        // Adopt the server's snapped position so what you see is where it lands.
        this.ghostPosition = { x: msg.position.x, y: msg.position.y, z: msg.position.z };
        this.ghost.position.set(msg.position.x, msg.position.y, msg.position.z);
      }
      this.setGhostReason(this.ghostValid ? null : (typeof msg.reason === 'string' ? msg.reason : null));
      this.tintGhost(this.ghostValid);
    });
    this.networkClient.onMessage('emplacementsUpdated', (msg: any) => {
      if (Array.isArray(msg.emplacements)) this.applyEmplacements(msg.emplacements as EmplacementSnapshot[]);
    });
    this.networkClient.onMessage('spotReport', (msg: any) => {
      if (!Array.isArray(msg.contacts)) return;
      this.spottedContacts = (msg.contacts as SpotContact[]).filter((contact) => contact
        && typeof contact.id === 'string'
        && (contact.team === 'red' || contact.team === 'blue')
        && Number.isFinite(contact.position?.x)
        && Number.isFinite(contact.position?.y)
        && Number.isFinite(contact.position?.z));
      this.spotReportAt = performance.now();
    });
    this.networkClient.onMessage('emplacementDamaged', (msg: any) => {
      const m = msg as { emplacementId?: string; damage?: number; hp?: number; maxHp?: number };
      const id = typeof m.emplacementId === 'string' ? m.emplacementId : null;
      const hp = typeof m.hp === 'number' ? m.hp : null;
      const maxHp = typeof m.maxHp === 'number' ? m.maxHp : null;
      const damage = typeof m.damage === 'number' ? m.damage : 0;
      if (!id || maxHp == null) return;
      const snapshot = this.emplacedSnapshots.get(id);
      if (snapshot && hp !== null) snapshot.hp = hp;
      // Flash the build for a short beat so a far-away shot has visible
      // feedback even before the health bar reads out.
      if (damage > 0) {
        const intensity = Math.min(1, damage / maxHp);
        const teamColor = snapshot?.team === 'blue' ? 0x6aa0ff : 0xff7a5c;
        this.emplacementFlashes.set(id, {
          until: performance.now() + HIT_FLASH_SECONDS * 1000,
          color: new THREE.Color(teamColor).lerp(new THREE.Color(0xffffff), intensity),
        });
      }
    });
    this.networkClient.onMessage('emplacementMounted', (msg: any) => {
      this.mountedEmplacementId = typeof msg.emplacementId === 'string' ? msg.emplacementId : null;
      this.setAiming(false);
      this.cancelBlueprint();
      this.weaponContainer.visible = false;
      if (msg.position) {
        this.player.position.set(msg.position.x, msg.position.y, msg.position.z);
        this.player.velocity.set(0, 0, 0);
      }
      // The seat owns the aim: look straight down the gun (its base facing)
      // instead of keeping whatever direction the walk-up ended on, which could
      // be outside the nest's arc and made every round leave sideways.
      if (Number.isFinite(msg.yaw)) {
        this.player.yaw = msg.yaw;
        this.player.pitch = 0;
      }
      this.player.updateCamera();
      const label = typeof msg.kind === 'string' ? (msg.kind === 'mgNest' ? 'MG nest' : msg.kind) : 'gun';
      this.showMessage(`🔫 Manning the ${label} · hold click to fire · F to step out`);
    });
    this.networkClient.onMessage('emplacementExited', (msg: any) => {
      this.mountedEmplacementId = null;
      this.isLeftDown = false;
      this.setAiming(false);
      this.weaponContainer.visible = !this.isSpectating;
      if (msg.position) {
        this.player.position.set(msg.position.x, msg.position.y, msg.position.z);
        this.player.velocity.set(0, 0, 0);
        this.player.updateCamera();
      }
    });
    this.networkClient.onMessage('shellFired', (msg: any) => {
      if (!msg.position || !msg.velocity) return;
      const mesh = this.createShellMesh(msg.kind === 'mortar' ? 'mortar' : 'cannon');
      this.scene.add(mesh);
      this.shells.set(msg.id, {
        mesh,
        spawn: new THREE.Vector3(msg.position.x, msg.position.y, msg.position.z),
        velocity: new THREE.Vector3(msg.velocity.x, msg.velocity.y, msg.velocity.z),
        spawnedAt: performance.now() / 1000,
      });
    });
    this.networkClient.onMessage('shellImpact', (msg: any) => {
      const shell = this.shells.get(msg.id);
      if (shell) {
        this.scene.remove(shell.mesh);
        this.shells.delete(msg.id);
      }
      if (!msg.position) return;
      const radius = typeof msg.radius === 'number' && msg.radius > 0 ? msg.radius : 2;
      this.spawnBlast(msg.position, radius);
    });
    this.registerGrenadeHandlers();
    // An abandoned jeep burns itself down: the blast goes up where it stood and
    // the husk smokes until the wreck timer takes it, like any other kill.
    this.networkClient.onMessage('jeepExploded', (msg: any) => {
      if (!msg.position) return;
      this.spawnBlast(msg.position, JEEP_SCUTTLE_BLAST_RADIUS);
      // Heard from where the player stands: a scuttle on the far side of the
      // map is a distant thud, not a blast in their ear.
      const { distance, pan } = this.soundsAt(msg.position);
      this.sounds.collapseAt(distance, pan);
    });
    this.networkClient.onMessage('emplacementMessage', (msg: any) => {
      if (typeof msg.message === 'string') this.showBenchMessage(msg.message);
    });
    // Ammo purchases answer on their own channel, but land on the same bench
    // feedback line (which also updates the HUD banner).
    this.networkClient.onMessage('ammoMessage', (msg: any) => {
      if (typeof msg.message === 'string') this.showBenchMessage(msg.message);
    });
    this.networkClient.onMessage('jeepExited', (msg: any) => {
      this.drivingJeepId = null;
      this.ridingJeepId = null;
      this.setAiming(false);
      this.player.clearKeys();
      this.weaponContainer.visible = !this.isSpectating;
      if (msg.position) {
        this.player.position.set(msg.position.x, msg.position.y, msg.position.z);
        this.player.velocity.set(0, 0, 0);
        this.player.updateCamera();
      }
    });
    this.networkClient.onMessage('jeepMessage', (msg: any) => {
      if (typeof msg.message === 'string') this.showMessage(msg.message);
    });
    // Host announcements (shutdown warnings, admin messages) share the feedback
    // line but linger long enough to read and act on.
    this.networkClient.onMessage('announcement', (msg: any) => {
      if (typeof msg.message === 'string') this.showMessage(msg.message, 10);
    });

    // Handle flag pickup
    this.networkClient.onMessage('flagPickedUp', (msg: any) => {
      const isLocal = msg.playerId === this.localPlayerId;
      const flag = msg.flagTeam === 'blue' ? this.blueFlag : this.redFlag;
      // Track server-authoritative carrier for online rendering
      if (msg.flagTeam === 'blue') {
        this.serverBlueFlagAtBase = false;
        this.serverBlueFlagCarrierId = msg.playerId;
      } else {
        this.serverRedFlagAtBase = false;
        this.serverRedFlagCarrierId = msg.playerId;
      }
      if (flag) {
        flag.isDropped = false;
        flag.isCaptured = false; // leaving the respawn-shadow state: it's carried now
        flag.capturedTimer = 0;
        flag.carrier = null;
        flag.mesh.visible = false; // Flag disappears when taken until returned
        flag.light.intensity = 0;
        if (isLocal) {
          this.player.carryingFlag = true;
          this.serverCarryingEnemyFlag = true;
          this.serverCarriedFlagTeam = msg.flagTeam === 'blue' ? 'blue' : 'red';
          this.sounds.flagPickup();
          this.showMessage(`🚩 YOU TOOK THE ${msg.flagTeam.toUpperCase()} FLAG! RUN TO BASE! (${CAPTURE_ESCAPE_SECONDS}s escape)`);
        } else {
          this.sounds.flagAlarm();
          this.showMessage(`⚠️ ${msg.flagTeam.toUpperCase()} FLAG TAKEN by Player ${msg.playerId.slice(-4)}!`);
        }
      }
    });

    // Handle flag dropped
    this.networkClient.onMessage('flagDropped', (msg: any) => {
      const flag = msg.flagTeam === 'blue' ? this.blueFlag : this.redFlag;
      // Server says the flag is no longer carried, it's on the ground now
      if (msg.flagTeam === 'blue') this.serverBlueFlagCarrierId = null;
      else this.serverRedFlagCarrierId = null;
      // If we were carrying that flag (server dropped it because we died),
      // clear our local carry state so the HUD stops telling us to run home
      if (msg.playerId === this.localPlayerId || flag?.carrier?.isPlayer) {
        this.player.carryingFlag = false;
        this.serverCarryingEnemyFlag = false;
        this.serverCarriedFlagTeam = null;
        if (flag) flag.carrier = null;
      }
      if (flag) {
        // Snap to solid ground beneath the reported death position so a flag
        // dropped mid-jump/on a slope never hangs in mid-air.
        const groundY = this.world.getGroundHeightBelow(
          msg.position.x, msg.position.y + 3, msg.position.z);
        flag.currentPos.set(msg.position.x, groundY + 0.5, msg.position.z);
        flag.mesh.position.copy(flag.currentPos);
        flag.carrier = null;
        flag.isDropped = true;
        flag.isCaptured = false;
        flag.capturedTimer = 0;
        flag.mesh.visible = true; // Dropped flag appears on battlefield!
        this.showMessage(`🚩 ${msg.flagTeam.toUpperCase()} FLAG DROPPED on the battlefield!`);
      }
    });

    // Handle flag returned
    this.networkClient.onMessage('flagReturned', (msg: any) => {
      const flag = msg.flagTeam === 'blue' ? this.blueFlag : this.redFlag;
      if (msg.flagTeam === 'blue') {
        this.serverBlueFlagAtBase = true;
        this.serverBlueFlagCarrierId = null;
      } else {
        this.serverRedFlagAtBase = true;
        this.serverRedFlagCarrierId = null;
      }
      if (flag) {
        this.resetFlagToBase(flag);
        this.sounds.flagReturn();
        this.showMessage(`🛡️ ${msg.flagTeam.toUpperCase()} FLAG RETURNED TO BASE!`);
      }
    });

    // Handle flag captured
    this.networkClient.onMessage('flagCaptured', (msg: any) => {
      this.blueCaptures = msg.captures.blue;
      this.redCaptures = msg.captures.red;
      // The server tells us WHICH FLAG was taken (the enemy flag). Prefer the
      // explicit flagTeam field; fall back to deriving it from the scoring
      // team for older servers. Blue scores by carrying the RED flag home.
      const capturedTeam: 'blue' | 'red' =
        msg.flagTeam === 'blue' || msg.flagTeam === 'red'
          ? msg.flagTeam
          : (msg.team === 'blue' ? 'red' : 'blue');
      const capturedFlag = capturedTeam === 'blue' ? this.blueFlag : this.redFlag;
      // Captured flag disappears and respawns after the server timer; clear
      // our authoritative tracking so visuals don't fight the event state
      if (capturedTeam === 'blue') {
        this.serverBlueFlagAtBase = false;
        this.serverBlueFlagCarrierId = null;
      } else {
        this.serverRedFlagAtBase = false;
        this.serverRedFlagCarrierId = null;
      }
      if (capturedFlag) {
        // Disappear upon capture!
        capturedFlag.carrier = null;
        capturedFlag.isDropped = false;
        capturedFlag.isCaptured = true;
        capturedFlag.capturedTimer = 8.0;
        capturedFlag.mesh.visible = false;
        capturedFlag.light.intensity = 0;
      }
      // The scored flag left play: wipe every backpack copy of it (including a
      // stale one on the scorer or any desynced carrier) so no ghost duplicate
      // lingers while the flag is in its respawn shadow.
      this.clearFlagCarriers(capturedTeam);
      this.sounds.flagCapture();
      if (msg.playerId === this.localPlayerId) {
        this.player.carryingFlag = false;
        this.serverCarryingEnemyFlag = false;
        this.serverCarriedFlagTeam = null;
        this.showMessage(`🏆 YOU CAPTURED THE ENEMY FLAG! (+1 SCORE) Flag respawns in 8s...`);
      } else {
        this.showMessage(`🏆 ${msg.team.toUpperCase()} TEAM SCORED A FLAG CAPTURE! Flag respawns in 8s...`);
      }
    });

    // Handle spectator toggled from other players
    this.networkClient.onMessage('roundUpdate', (msg: any) => {
      if (msg && msg.round) this.applyRoundSnapshot(msg.round as RoundSnapshot);
    });

    this.networkClient.onMessage('roundEnded', (msg: any) => {
      this.roundsEnabled = true;
      // The server drops every shell and frag at the whistle; clear the
      // matching visuals so nothing flies through the intermission.
      this.clearOnlineGrenades();
      this.clearServerShells();
      if (msg.captures) {
        this.blueCaptures = msg.captures.blue || 0;
        this.redCaptures = msg.captures.red || 0;
      }
      if (msg.wins) this.roundWins = { red: msg.wins.red || 0, blue: msg.wins.blue || 0 };
      this.roundWinner = (msg.winner || 'draw') as RoundWinner;
      this.roundTouches = { red: msg.touches?.red ?? 0, blue: msg.touches?.blue ?? 0 };
      this.roundReturns = { red: msg.returns?.red ?? 0, blue: msg.returns?.blue ?? 0 };
      // `roundEnded` carries captures, touches and returns but not the round's
      // kills: name the first rung it can verify and stop short of a margin it
      // was not told, rather than guessing.
      this.roundWinnerNote = roundResultNote(explainRound({
        winner: this.roundWinner,
        captures: { red: this.redCaptures, blue: this.blueCaptures },
        touches: this.roundTouches,
        returns: this.roundReturns,
      }));
      const label = this.roundWinner === 'draw'
        ? 'ROUND DRAWN'
        : `${String(this.roundWinner).toUpperCase()} TAKES ROUND ${msg.round}`;
      this.showMessage(
        `🏁 ${label} — ${this.blueCaptures}:${this.redCaptures} · next round in ${INTERMISSION_SECONDS}s`,
      );
    });

    this.networkClient.onMessage('pong', (msg: any) => {
      // A pong that queued behind a pause is a backlog sample, not latency: the
      // tracker drops it and keeps the last plausible round trip.
      if (typeof msg?.t === 'number') this.latency.sample(msg.t, Date.now());
    });

    this.networkClient.onMessage('latencyProbe', (msg: any) => {
      // The host times the round trip itself, so echo the stamp straight back.
      if (typeof msg?.t === 'number') {
        this.networkClient?.send({ type: 'latencyProbeReply', t: msg.t });
      }
    });

    this.networkClient.onMessage('pings', (msg: any) => {
      const table: Record<string, number> = msg?.pings ?? {};
      this.playerPings = new Map(
        Object.entries(table).map(([id, ms]) => [id, Number(ms)] as [string, number]),
      );
    });

    this.networkClient.onMessage('footstep', (msg: any) => {
      this.playRemoteFootstep(msg);
    });

    // Server kicked/banned this client — hand the reason to the lobby and stop
    // reconnecting. The server will not answer again this session, so staying
    // here would only leave the player waiting on a join that cannot happen.
    this.networkClient.onMessage('kicked', (msg: any) => {
      const reason = msg.reason || 'no reason given';
      console.warn(`Kicked from server: ${reason} (banned=${msg.banned})`);
      this.onKicked?.(msg.banned ? `You are banned from this server: ${reason}` : reason);
      try {
        this.networkClient?.disconnect();
      } catch {
        /* ignore */
      }
    });

    // The boot path owns "nobody answered": it waits for a real connection and
    // shows the loading screen's error card if none arrives, so an unreachable
    // server never turns into a silent local match that looks online.
    void this.networkClient.connect();
  }

  /** Client-side bots and local voxel edits: a normal offline bot match. An
   *  online session that cannot reach a server reports it on the loading screen
   *  instead of quietly turning into this. */
  private startLocalMatch(): void {
    this.gameMode = this.devMode ? 'dev' : 'multiplayer';
    this.player.serverAuthoritativeRespawn = false;
    // A local match runs the standard round clock itself (there is no server to
    // run it), from the round state this Game opens with. The board starts
    // empty so the rows report the match, never tallies left on the instance.
    this.roundsEnabled = true;
    if (this.customSettings) {
      this.respawnSeconds = this.customSettings.respawnSeconds;
      this.roundDuration = this.customSettings.roundMinutes * 60;
      this.roundTimeLeft = this.roundDuration;
      this.devClockSpeed = this.customSettings.devClockSpeed;
    }
    this.resetLocalRoundTallies();
    this.statsById.clear();
    // A bot match owns the standard field systems offline too: the client builds
    // the sites the server would describe and drives its own jeeps. Free Sandbox
    // never reaches this method, so no mode check is needed here.
    this.localPlayerId = this.localPlayerId ?? 'local-player';
    this.startLocalWorkshops();
    // A new match starts on the terrain it was given: every column is skimmable.
    this.botSkimmedColumns.clear();
    // A local match starts with no mined stock bankable; the free stack is separate.
    this.depositable = 0;
    // Dev Mode hands out the dev server's starting inventory; the standard bot
    // match keeps the game's default. Online play takes its inventory from the
    // server (`init.inventory` / `inventoryUpdated`), never from here.
    if (this.customSettings) {
      this.inventory = this.customSettings.playerStartingBlocks;
    } else if (this.devMode) {
      this.inventory = DEV_MODE_PLAYER_BLOCKS;
    } else {
      this.inventory = STARTING_BUILD_BLOCKS;
    }
    this.grantPlayerGrenades();
    this.clearLocalGrenades();
    // Dev Mode mirrors the server's pouch too: a fresh rifle starts with its
    // reserve magazines, spent by reloads and refilled at the bench. Bot Match
    // keeps unlimited practice ammo.
    if (this.devMode || this.customSettings) this.refillLocalPouch();
    // Dev Mode mirrors the dev server's 15v15: a full roster to play against
    // alone, so a change can be checked from the page (GitHub Pages included)
    // without a running server. The standard bot match stays 6v7 (13 bots),
    // which is what a browser can carry comfortably on older laptops.
    if (this.customSettings) {
      const n = this.customSettings.botsPerTeam;
      this.spawnTeamBots('blue', n);
      this.spawnTeamBots('red', n);
      this.showMessage(`🧪 Custom Match: ${n}v${n} bots. Mine, bank at the workshop (E), craft at the bench (B).`);
    } else if (this.devMode) {
      // The roster size is shared with the dev server (`DEV_MODE_BOTS_PER_TEAM`),
      // so the button and :3355 cannot drift apart.
      this.spawnTeamBots('blue', DEV_MODE_BOTS_PER_TEAM);
      this.spawnTeamBots('red', DEV_MODE_BOTS_PER_TEAM);
      this.showMessage(`🧪 Dev Mode: ${DEV_MODE_BOTS_PER_TEAM}v${DEV_MODE_BOTS_PER_TEAM} bots. Mine, bank at the workshop (E), craft at the bench (B).`);
    } else {
      this.spawnTeamBots('blue', 6);
      this.spawnTeamBots('red', 7);
      this.showMessage('🏭 Mine blocks, bank them at your workshop (E), craft at the bench (B). G builds a jeep, F mans a gun.');
    }
  }

  /** Start a round's tiebreak tallies from zero. A round's kills are the growth
   *  of the cumulative team totals since this mark, so the session totals stay
   *  intact while the round still has its own kill count. */
  private resetLocalRoundTallies(): void {
    this.localFlagTouches = { red: 0, blue: 0 };
    this.localFlagReturns = { red: 0, blue: 0 };
    this.roundKillBase = { red: this.redKills, blue: this.blueKills };
  }

  /** One tick of the local round clock. Kept out of the frame so the whole
   *  transition — the whistle at zero and the start after the intermission — is
   *  a unit tests/roundTransition.test.mjs can drive without a renderer. */
  private tickRoundClock(dt: number): void {
    if (!this.roundsEnabled) return;
    if (this.roundPhase === 'live') {
      // Dev Mode's fast clock hurries only the live round: the intermission's
      // 20 s stays real time so its result banner can actually be read.
      const clockDt = (this.devMode || this.customSettings) ? dt * (this.devClockSpeed || 1) : dt;
      this.roundTimeLeft = Math.max(0, this.roundTimeLeft - clockDt);
      if (this.roundTimeLeft <= 0 && this.gameMode !== 'online') this.endLocalRound();
    } else {
      this.roundIntermission = Math.max(0, this.roundIntermission - dt);
      if (this.roundIntermission <= 0 && this.gameMode !== 'online') this.startNextLocalRound();
    }
  }

  /** Dev Mode only: hand the round over now rather than wait out the 30-minute
   *  clock or the 20 s pause, so the round banner and the scoreboard reset can
   *  be checked from the page. A live round takes the whistle (`endLocalRound`)
   *  and an intermission opens the next round; both are the same paths the
   *  clock runs, so a forced hand-off cannot drift from a natural one. A Bot
   *  Match and online play keep their own clocks: online rounds are the
   *  server's, and the key is only bound in Dev Mode. */
  private forceRoundHandoff(): void {
    if (!(this.devMode || this.customSettings) || this.gameMode === 'online' || !this.roundsEnabled) return;
    if (this.roundPhase === 'live') this.endLocalRound();
    else this.startNextLocalRound();
  }

  /** Dev Mode only: run the live round clock at 60×, or back to real time. The
   *  hand-off itself is unchanged, just sooner, so a full round can be watched
   *  end to end without waiting 30 minutes. Online rounds are the server's and
   *  a Bot Match keeps its own clock, so the key is refused there. */
  private toggleDevClockSpeed(): void {
    if (!(this.devMode || this.customSettings) || this.gameMode === 'online' || !this.roundsEnabled) return;
    this.devClockSpeed = this.devClockSpeed === 1 ? 60 : 1;
    if (this.devClockSpeed === 1) {
      this.showMessage('🕒 Dev clock back to real time', 3);
    } else {
      const secondsLeft = Math.max(1, Math.ceil(this.roundTimeLeft / this.devClockSpeed));
      this.showMessage(`⏩ Dev clock 60× — this round ends in about ${secondsLeft}s`, 4);
    }
  }

  /** Offline round end: the server's winner chain — captures, then enemy-flag
   *  touches, then own-flag returns, then the round's kills — a 20 s
   *  intermission, and both flags back on their stands. Session kills never
   *  decide a round: they only grow, so they would make the first round's lead
   *  permanent. The terrain is left alone — Dev Mode is where players dig and
   *  build, and regenerating the arena under them is the one server reset that
   *  would cost them their work. */
  private endLocalRound(): void {
    const captures = { red: this.redCaptures, blue: this.blueCaptures };
    const result = roundOutcome({
      captures,
      touches: this.localFlagTouches,
      returns: this.localFlagReturns,
      kills: {
        red: this.redKills - this.roundKillBase.red,
        blue: this.blueKills - this.roundKillBase.blue,
      },
    });
    const winner = result.winner;
    if (winner !== 'draw') this.roundWins[winner]++;
    this.roundPhase = 'intermission';
    this.roundIntermission = INTERMISSION_SECONDS;
    this.roundWinner = winner;
    this.roundWinnerNote = roundResultNote(result);
    this.roundTouches = { ...this.localFlagTouches };
    this.roundReturns = { ...this.localFlagReturns };
    if (this.blueFlag) this.resetFlagToBase(this.blueFlag);
    if (this.redFlag) this.resetFlagToBase(this.redFlag);
    const label = winner === 'draw' ? 'Round drawn' : `${winner.toUpperCase()} took the round`;
    this.showMessage(`🏁 ${label} — ${captures.blue}:${captures.red} captures · next round in ${INTERMISSION_SECONDS}s`, 4);
  }

  /** Offline round start: the HUD board and the scoreboard rows report this
   *  round, so the captures, the round's tiebreak tallies and the per-player
   *  rows start over. The team kill totals stay cumulative, exactly as the
   *  server's `scores` do. Bodies are left where they are: the 20 s intermission
   *  already outlasts every respawn timer, so the round opens with everyone up.
   *  The battlefield is kept as well: the server's `startNextRound()` regenerates
   *  the terrain and clears builds, jeeps, emplacements and workshop stock through
   *  `worldReset`, but offline there is no server world to regenerate and a
   *  tester's map is worth more than a virgin one. The README's "Dev Mode"
   *  section states the difference and the parity test pins it. */
  private startNextLocalRound(): void {
    this.roundNumber++;
    this.roundPhase = 'live';
    this.roundTimeLeft = this.roundDuration;
    this.roundIntermission = 0;
    this.roundWinner = null;
    this.roundWinnerNote = null;
    this.roundTouches = { red: 0, blue: 0 };
    this.roundReturns = { red: 0, blue: 0 };
    this.blueCaptures = 0;
    this.redCaptures = 0;
    // Team kills stay cumulative, exactly as the server's `scores` do; only the
    // round's own mark and the flag tiebreaks restart.
    this.resetLocalRoundTallies();
    this.statsById.clear();
    // Frags are per life, so the new round hands everyone a fresh pouch and
    // clears rounds still in the air from the last one.
    this.clearLocalGrenades();
    this.grantPlayerGrenades();
    for (const bot of this.bots) this.grantBotGrenades(bot);
    if (this.blueFlag) this.resetFlagToBase(this.blueFlag);
    if (this.redFlag) this.resetFlagToBase(this.redFlag);
    this.showMessage(`🔁 ROUND ${this.roundNumber} — scoreboard reset`, 3);
  }

  /** Record a body's match identity (name, side, bot flag) for the scoreboard
   *  and the Live count. Kept apart from `remotePlayers`, which interest
   *  streaming empties as bodies leave the draw radius. */
  private rememberRosterBody(id: string, state: PlayerState): void {
    this.onlineRoster.set(id, {
      name: this.remoteBodyName(state, id),
      team: state.team === 'red' ? 'red' : 'blue',
      isBot: !!state.isBot,
    });
    // Create the tally now so a body that was out of range when the server's
    // statsUpdate arrived still has a zeroed row rather than none.
    this.statFor(id);
  }

  /** Whether a body sits in a live vehicle seat: its crew figure is drawn on
   *  the hull, so its own mesh is hidden while a jeep/tank snapshot owns it. */
  private remoteBodySeated(id: string): boolean {
    for (const jeep of this.jeeps.values()) {
      if (jeep.state.wreck) continue;
      if (jeep.state.driverId === id || jeep.state.passengerId === id) return true;
    }
    return false;
  }

  /** The interest radius stopped drawing a body: hide it and remember why, but
   *  keep the entry and its mesh in the scene. Only a fresh full state from the
   *  server clears the flag. The mesh must stay parented: the instanced bake
   *  prunes a source whose group has no parent, so removing it here lost the
   *  body's parts for good and it never came back (an invisible bot). */
  private hideRemotePlayer(id: string): void {
    const remote = this.remotePlayers.get(id);
    if (!remote) return;
    remote.hiddenByInterest = true;
    remote.mesh.visible = false;
  }

  /** Per-frame visibility for every streamed body: dead, seated and
   *  interest-culled bodies are all off screen. One rule for the frame loop and
   *  the stream handler, so a stale flag cannot show a body the cull removed. */
  private updateRemoteBodyVisibility(): void {
    // One pass over the vehicles, not one per body: the seated set is the same
    // for every body in the frame.
    const seated = new Set<string>();
    for (const jeep of this.jeeps.values()) {
      if (jeep.state.wreck) continue;
      if (jeep.state.driverId) seated.add(jeep.state.driverId);
      if (jeep.state.passengerId) seated.add(jeep.state.passengerId);
    }
    for (const [id, remote] of this.remotePlayers) {
      remote.mesh.visible = !remote.hiddenByInterest
        && !remote.state.isDead
        && !seated.has(id);
    }
  }

  /** A server stream brings a culled body back: clear the flag. The mesh stayed
   *  in the scene, so the next bake draws it again. A no-op for a body that was
   *  never culled. */
  private restoreRemoteBody(remote: { hiddenByInterest: boolean }): void {
    remote.hiddenByInterest = false;
  }

  /** True when a body is outside the radius the server streams at. A body that
   *  is that far is on the client's roster but must not be drawn: the server
   *  sends no position for it, so a visible mesh would stand frozen. */
  private remoteBodyOutOfRange(position: { x: number; z: number }): boolean {
    // A harness with no local body has no distance to compare, so it treats
    // every body as in range.
    const self = this.player?.position;
    if (!self) return false;
    return Math.hypot(position.x - self.x, position.z - self.z) > INTEREST_RADIUS;
  }

  /** A body that died in a seat can be left sitting in a jeep snapshot the
   *  client never got the clearing update for. On respawn the body is walking,
   *  so drop it from any seat it still fills, or the visibility pass hides it
   *  for the rest of the match. */
  private clearStaleSeat(playerId: string): void {
    for (const jeep of this.jeeps.values()) {
      if (jeep.state.driverId === playerId) jeep.state.driverId = null;
      if (jeep.state.passengerId === playerId) jeep.state.passengerId = null;
    }
  }

  private addRemotePlayer(id: string, state: PlayerState): void {
    const existing = this.remotePlayers.get(id);
    if (existing) {
      // A roster re-join for a body that is already known: keep the one mesh,
      // but take the state that came with it. It stays hidden when the join
      // arrives from outside the interest radius, so a far body is never drawn
      // at a stale position.
      const wasDead = existing.state.isDead;
      existing.state = { ...existing.state, ...state };
      existing.targetPosition.set(state.position.x, state.position.y, state.position.z);
      existing.targetRotation.set(0, state.rotation.yaw, 0, 'YXZ');
      if (!existing.snapshots) existing.snapshots = [];
      existing.snapshots.push({ t: performance.now(), x: state.position.x, y: state.position.y, z: state.position.z, yaw: state.rotation.yaw });
      if (existing.snapshots.length > 4) existing.snapshots.shift();
      existing.hiddenByInterest = this.remoteBodyOutOfRange(state.position);
      if (!state.isDead) {
        if (wasDead) this.restoreHitVoxelParts(existing.mesh);
        existing.corpseSpawned = false;
      }
      return;
    }
    const { group: mesh } = this.createBotMesh(state.team as Team);
    mesh.position.set(state.position.x, state.position.y, state.position.z);
    // Start facing the way the body already looks. Smooth yaw then only turns
    // for real changes instead of spinning a fresh 180-degree mesh into place.
    const initialYaw = state.rotation?.yaw ?? 0;
    if (mesh.rotation) mesh.rotation.y = initialYaw;

    const nameTag = this.createNameTag(state.team as Team, this.remoteBodyName(state, id), state.isBot ? state.botGoal : undefined);
    nameTag.anchor.position.y = 2.6;
    mesh.add(nameTag.anchor);

    this.scene.add(mesh);
    this.remotePlayers.set(id, {
      mesh,
      nameTag,
      state,
      targetPosition: new THREE.Vector3(state.position.x, state.position.y, state.position.z),
      targetRotation: new THREE.Euler(0, initialYaw, 0, 'YXZ'),
      lastShootingTime: 0,
      damageFlashTimer: 0,
      lastViewerDistance: null,
      hiddenByInterest: this.remoteBodyOutOfRange(state.position),
      corpseSpawned: false,
      snapshots: [{ t: performance.now(), x: state.position.x, y: state.position.y, z: state.position.z, yaw: initialYaw }],
    });
    this.showMessage(`🎮 ${this.remoteBodyName(state, id)} (${state.team.toUpperCase()}) joined!`);
  }

  /** A body's display name: the server sends the soldier's or bot's own name;
   *  an old server that sends none still gets a readable tag, never an id. */
  private remoteBodyName(state: PlayerState, id: string): string {
    const name = typeof state.name === 'string' ? state.name.trim() : '';
    return name || `Soldier ${id.slice(-4)}`;
  }

  /** Release the backpack flag built for one remote body. The voxel flag
   *  shares its unit cube and paints (models/flags.ts), so only the group is
   *  unparented — disposing them here would break every other flag. */
  private disposeRemoteFlag(remote: { flagMesh?: THREE.Group }): void {
    const flag = remote.flagMesh;
    if (!flag) return;
    flag.removeFromParent();
    remote.flagMesh = undefined;
  }

  private removeRemotePlayer(id: string): void {
    const remote = this.remotePlayers.get(id);
    if (remote) {
      const name = this.remoteBodyName(remote.state, id);
      // A real leave drops the entry: there is no body left to stream back, so
      // its label cell must go back to the atlas now. The atlas cannot do this
      // on its own: an interest-culled body is out of the scene too, and comes
      // back to the same label when it streams again.
      this.disposeRemoteFlag(remote);
      this.scene.remove(remote.mesh);
      this.nameTags.remove(remote.nameTag);
      this.remotePlayers.delete(id);
      this.showMessage(`${name} left the game.`);
    }
  }

  /* ---------- Tab-held scoreboard helpers ---------- */

  /** Get (creating if needed) the tally record for a combatant id. */
  private statFor(id: string): PlayerStats {
    let s = this.statsById.get(id);
    if (!s) {
      s = { kills: 0, deaths: 0, captures: 0 };
      this.statsById.set(id, s);
    }
    return s;
  }

  /** Add one tally to a scoreboard row. Offline rows are keyed by the bot's
   *  name and `'you'` for the human — local play has no server ids — which is
   *  exactly what the local branch of buildScoreboard reads, so the tally and
   *  the row cannot drift apart. Online, `init`/`statsUpdate` own the map. */
  private bumpLocalStat(id: string, tally: 'kills' | 'deaths' | 'captures'): void {
    this.statFor(id)[tally]++;
  }

  /** Build the full scoreboard payload: both teams, all players and bots,
   *  per-team flag-capture points, K/D tallies, top capturer and leader. */
  private buildScoreboard(): ScoreboardData {
    const online = this.gameMode === 'online';
    interface Entry extends ScoreboardRow { team: 'blue' | 'red' }
    const entries: Entry[] = [];

    if (online) {
      // Server-authoritative rows: the full roster, not just the bodies whose
      // meshes are inside the interest radius. Building rows from
      // `remotePlayers` made the Tab list shrink to whoever was nearby and
      // reshuffle at every round respawn.
      for (const [id, body] of this.onlineRoster) {
        const st = this.statFor(id);
        entries.push({
          id,
          name: body.name,
          isBot: body.isBot,
          kills: st.kills, deaths: st.deaths, captures: st.captures,
          kd: st.deaths > 0 ? Math.round((st.kills / st.deaths) * 100) / 100 : st.kills,
          isLocalPlayer: false,
          isTopCapturer: false,
          pingMs: body.isBot ? undefined : this.playerPings?.get(id),
          team: body.team,
        });
      }
      const meSt = this.statFor(this.localPlayerId || 'me');
      entries.push({
        id: this.localPlayerId || 'me',
        name: this.playerName || 'You',
        isBot: false,
        kills: meSt.kills, deaths: meSt.deaths, captures: meSt.captures,
        kd: meSt.deaths > 0 ? Math.round((meSt.kills / meSt.deaths) * 100) / 100 : meSt.kills,
        isLocalPlayer: true,
        isTopCapturer: false,
        pingMs: this.latency?.read?.(Date.now()),
        team: this.playerTeam,
      });
    } else {
      // Local match: AI bots + the human player.
      for (const bot of this.bots) {
        const st = this.statFor(bot.name);
        entries.push({
          id: bot.name,
          name: bot.name,
          isBot: true,
          kills: st.kills, deaths: st.deaths, captures: st.captures,
          kd: st.deaths > 0 ? Math.round((st.kills / st.deaths) * 100) / 100 : st.kills,
          isLocalPlayer: false,
          isTopCapturer: false,
          team: bot.team,
        });
      }
      const meSt = this.statFor('you');
      entries.push({
        id: 'you',
        name: this.playerName || 'You',
        isBot: false,
        kills: meSt.kills, deaths: meSt.deaths, captures: meSt.captures,
        kd: meSt.deaths > 0 ? Math.round((meSt.kills / meSt.deaths) * 100) / 100 : meSt.kills,
        isLocalPlayer: true,
        isTopCapturer: false,
        team: this.playerTeam,
      });
    }

    // Top flag capturer across the whole match (🏅 badge).
    let top: Entry | null = null;
    for (const e of entries) {
      if (e.captures > 0 && (!top || e.captures > top.captures)) top = e;
    }
    if (top) top.isTopCapturer = true;

    const mkPanel = (team: 'blue' | 'red'): ScoreboardTeamPanel => ({
      team,
      points: team === 'blue' ? this.blueCaptures : this.redCaptures,
      killPoints: team === 'blue' ? this.blueKills : this.redKills,
      rows: entries
        .filter(e => e.team === team)
        .sort((a, b) => b.kills - a.kills || b.captures - a.captures || a.name.localeCompare(b.name)),
    });

    // Which side is on top: capture points first, kills as tiebreak.
    let leadingTeam: 'blue' | 'red' | null = null;
    if (this.blueCaptures !== this.redCaptures) {
      leadingTeam = this.blueCaptures > this.redCaptures ? 'blue' : 'red';
    } else if (this.blueKills !== this.redKills) {
      leadingTeam = this.blueKills > this.redKills ? 'blue' : 'red';
    }

    const own = mkPanel(this.playerTeam);
    const enemy = mkPanel(this.playerTeam === 'blue' ? 'red' : 'blue');
    return { teams: [own, enemy], leadingTeam, topCapturerName: top ? top.name : null };
  }

  private renderRemotePlayerShot(playerId: string, origin: Position, direction: Position, weaponType: string): void {
    const o = new THREE.Vector3(origin.x, origin.y, origin.z);
    const d = new THREE.Vector3(direction.x, direction.y, direction.z);
    const speed = weaponType === 'rifle' ? 300 : 230;
    const terrainHit = this.world.raycast(o, d, 350);
    const maxDist = terrainHit ? terrainHit.distance : 350;

    const remote = this.remotePlayers.get(playerId);
    let muzzlePos = o;
    let receiverPos = o;
    if (weaponType === 'mgNest' || weaponType === 'cannon' || weaponType === 'mortar') {
      // The gun is the build, not the gunner's rifle: fire the flash out of the
      // barrel marker of the emplacement standing at the reported origin.
      const build = [...this.emplacedSnapshots.values()].find((candidate) => !candidate.wreck
        && candidate.kind === weaponType
        && Math.hypot(candidate.position.x - origin.x, candidate.position.z - origin.z) < 3.5
        && Math.abs(candidate.position.y - origin.y) < 3.5);
      const buildMesh = build ? this.emplacementMeshes.get(build.id) : undefined;
      if (buildMesh) buildMesh.updateMatrixWorld(true);
      const marker = buildMesh?.getObjectByName('emplacementMuzzle');
      muzzlePos = marker ? marker.getWorldPosition(new THREE.Vector3()) : o.clone().addScaledVector(d, 1.0);
    } else if (remote) {
      remote.mesh.updateMatrixWorld(true);
      const muzzleObj = remote.mesh.getObjectByName('barrelMuzzle');
      const ejectionObj = remote.mesh.getObjectByName('ejectionPort');
      if (muzzleObj) {
        muzzlePos = new THREE.Vector3();
        muzzleObj.getWorldPosition(muzzlePos);
      }
      if (ejectionObj) {
        receiverPos = new THREE.Vector3();
        ejectionObj.getWorldPosition(receiverPos);
      }
    }

    this.createMuzzleFlash(muzzlePos, d);
    // A shell's flight is drawn from where the server spawned it; only the
    // flash moves to the barrel.
    const tracerStart = weaponType === 'cannon' || weaponType === 'mortar' ? o : muzzlePos;
    if (weaponType === 'mgNest') {
      // A belt round that strikes nothing falls short onto the ground: the
      // tracer ends where it lands and bursts there, never in mid-air. The
      // server chips the same tile, so both hosts agree on the landing.
      const range = EMPLACEMENTS.mgNest.maxRange;
      const drop = droppedShotImpact(origin, direction, range,
        (dropOrigin, dropDirection, max) => this.world.raycast(
          new THREE.Vector3(dropOrigin.x, dropOrigin.y, dropOrigin.z),
          new THREE.Vector3(dropDirection.x, dropDirection.y, dropDirection.z),
          max,
        ));
      if (drop) {
        this.createBulletTracer(
          tracerStart,
          new THREE.Vector3(drop.direction.x, drop.direction.y, drop.direction.z),
          drop.distance,
          speed,
        );
      } else {
        // Fired over the void with no ground under its range: fade out with no
        // impact burst rather than sparking in empty air.
        this.createBulletTracer(tracerStart, d, Math.min(range, 60), speed, false);
      }
    } else {
      this.createBulletTracer(tracerStart, d, maxDist, speed);
    }
    // A belt-fed nest throws brass too, but its receiver is inside the model.
    if (weaponType !== 'mgNest') this.createBulletShell(receiverPos, d, true);
    // A remote body's shot is heard from where the gun is, not at the ear.
    const shotKind = weaponType === 'smg' ? 'smg' : 'rifle';
    this.soundAt(origin, (distance, pan) => this.sounds.playDistantShot(shotKind, distance, pan));
  }

  private onResize(): void {
    this.player.camera.aspect = window.innerWidth / window.innerHeight;
    this.player.camera.updateProjectionMatrix();
    this.weaponCamera.aspect = this.player.camera.aspect;
    this.weaponCamera.updateProjectionMatrix();
    // Zooming the page, or dragging the window to a sharper display, changes
    // the device pixel ratio; without this the world stays soft at the old one.
    this.maxPixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    const minRatio = this.minPixelRatio();
    if (this.sharpGraphics === true) this.renderPixelRatio = this.maxPixelRatio;
    else if (this.renderPixelRatio > this.maxPixelRatio) this.renderPixelRatio = this.maxPixelRatio;
    else if (this.renderPixelRatio < minRatio) this.renderPixelRatio = minRatio;
    // A new display size or pixel ratio is a fresh start: drop the backoff so
    // the new scale can settle on its own.
    this.adaptGoodWindows = 0;
    this.adaptRaiseCooldown = 0;
    this.adaptBackoff = ADAPTIVE_RAISE_COOLDOWN;
    this.adaptRaised = false;
    this.adaptSinceRaise = 0;
    this.renderer.setPixelRatio(this.renderPixelRatio);
    this.renderer.setSize(window.innerWidth, window.innerHeight);
    this.syncCanvasSharpness();
  }

  /** A low render scale is upscaled to the CSS size; nearest-neighbour keeps
   *  block edges and weapon detail crisp instead of letting the browser blur
   *  them. At a native or higher scale the normal smooth filter is better. */
  private syncCanvasSharpness(): void {
    const native = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
    this.canvas.style.imageRendering = this.renderPixelRatio + 1e-6 < native ? 'pixelated' : '';
  }

  /** Lowest render pixel ratio this display and window size allow. */
  private minPixelRatio(): number {
    const area = typeof window !== 'undefined'
      ? Math.max(1, window.innerWidth * window.innerHeight)
      : 1;
    const pixelFloor = Math.sqrt(MAX_ADAPTIVE_LOW_PIXELS / area);
    return Math.min(this.maxPixelRatio, MIN_ADAPTIVE_PIXEL_RATIO, pixelFloor);
  }

  /** Current terrain view and fog distance in metres. Fog of war off and sharp
   *  graphics on both ask for the full view: off would otherwise show the hard
   *  terrain edge at the cull radius, sharp is the player choosing detail over
   *  speed. */
  private worldDistance(): number {
    if (this.fogOfWar === false || this.sharpGraphics === true) return WORLD_DISTANCES[0];
    return WORLD_DISTANCES[this.worldDetailIndex];
  }

  /** Match the fog and scene decor to the current view distance. */
  private applyWorldDistance(): void {
    const distance = this.worldDistance();
    if (this.scene.fog instanceof THREE.Fog) {
      if (this.fogOfWar !== false) {
        this.scene.fog.near = distance * WORLD_FOG_START;
        this.scene.fog.far = distance;
      } else {
        // Fog of war off: keep the fog object (setting scene.fog to null
        // recompiles every material) and push both ends far past the camera's
        // far plane, so the depth factor is zero and no pixel is hazed.
        this.scene.fog.near = 1e6;
        this.scene.fog.far = 2e6;
      }
    }
    const decor = distance > DECOR_HIDE_DISTANCE;
    if (this.clouds) this.clouds.visible = decor;
    // The sky gradient, name tags and contact blobs stay on at every detail
    // level: the tags are how a body is picked out, and the others are one
    // cheap draw each that stop the horizon and bodies reading flat.
    if (this.contactShadows) this.contactShadows.enabled = true;
    if (this.skyDome) this.skyDome.visible = true;
  }

  /** Flags, pedestals and base rings beyond the current view distance are fully
   *  fogged, so skip their draws; at the shortest view that is up to a dozen
   *  draw calls. The flag group's own visible flag (carried, captured, dropped)
   *  still decides whether its children may draw. */
  private cullFlags(x: number, z: number, distance: number): void {
    const reach = distance + 4;
    const reachSq = reach * reach;
    for (const decor of this.flagDecor) {
      const dx = decor.x - x;
      const dz = decor.z - z;
      decor.object.visible = dx * dx + dz * dz <= reachSq;
    }
    for (const flag of [this.blueFlag, this.redFlag]) {
      if (!flag) continue;
      const dx = flag.mesh.position.x - x;
      const dz = flag.mesh.position.z - z;
      const inRange = dx * dx + dz * dz <= reachSq;
      for (const child of flag.mesh.children) child.visible = inRange;
    }
  }

  /** Settings toggle: fog of war (distance haze). Off removes the haze and
   *  keeps the full view distance; adaptive resolution still runs. */
  setFogOfWar(enabled: boolean): void {
    if (this.fogOfWar === enabled) return;
    this.fogOfWar = enabled;
    // The haze returns at the full view and adapts down again if the GPU
    // needs it, instead of bringing back an old short view step.
    if (this.worldDetailIndex !== 0) this.worldDetailIndex = 0;
    this.applyWorldDistance();
  }

  /** Settings toggle: sharp graphics. On locks the native pixel ratio and the
   *  full view distance and turns adaptive quality off until switched back. */
  setSharpGraphics(enabled: boolean): void {
    if (this.sharpGraphics === enabled) return;
    this.sharpGraphics = enabled;
    this.worldDetailIndex = 0;
    if (enabled) {
      this.applyRenderPixelRatio(this.maxPixelRatio);
    } else {
      // Hand control back to adaptive quality with a fresh cooldown, starting
      // from the full view and the current ratio so it can settle again.
      this.adaptFrameSum = 0;
      this.adaptFrameCount = 0;
      this.adaptGoodWindows = 0;
      this.adaptRaiseCooldown = 0;
      this.adaptBackoff = ADAPTIVE_RAISE_COOLDOWN;
      this.adaptRaised = false;
      this.adaptSinceRaise = 0;
    }
    this.applyWorldDistance();
  }

  /** Lower render scale (and, on very slow frames, the terrain view distance)
   *  when frames run slow, and raise them again when frames are healthy. It
   *  works on every display: a 1x screen may drop to 0.5, a 2x screen well
   *  below 1.0. UI and CSS layout keep their full size; only the 3D backing
   *  store and the fog distance change. A raise waits for a cooldown that
   *  doubles each time the higher quality turns out slow, so a 60 Hz screen
   *  recovers after a hitch without oscillating.
   *
   *  Two rules keep the view from getting stuck short on a GPU that can never
   *  hold native resolution (the project's Intel test adapter): the first
   *  seconds after start never count, because loading frames are not a steady
   *  frame cost, and a shortened view is raised back before the resolution,
   *  so a weak GPU still gets the longest view it can hold. Sharp graphics
   *  skips the whole loop. */
  private updateAdaptiveResolution(frameTime: number): void {
    if (this.sharpGraphics === true) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    // A steady 0.1 fps must still adapt, so only a multi-second pause (tab
    // wake-up, long GC) is ignored; real frames count at most a quarter second
    // each, so the average still reads as slow without one pause skewing it.
    const step = Math.min(frameTime, 0.25);
    if (this.adaptGrace > 0) {
      this.adaptGrace = Math.max(0, this.adaptGrace - step);
      this.adaptFrameSum = 0;
      this.adaptFrameCount = 0;
      return;
    }
    this.adaptFrameSum += step;
    this.adaptFrameCount++;
    if (this.adaptRaiseCooldown > 0) this.adaptRaiseCooldown = Math.max(0, this.adaptRaiseCooldown - step);
    if (this.adaptRaised) {
      this.adaptSinceRaise += step;
      if (this.adaptSinceRaise >= ADAPTIVE_PROBATION) {
        // The raise held: the next drop starts from the base cooldown.
        this.adaptRaised = false;
        this.adaptBackoff = ADAPTIVE_RAISE_COOLDOWN;
      }
    }
    if (this.adaptFrameSum < ADAPTIVE_WINDOW_SECONDS) return;
    const average = this.adaptFrameSum / this.adaptFrameCount;
    this.adaptFrameSum = 0;
    this.adaptFrameCount = 0;
    const minRatio = this.minPixelRatio();
    const lastDetail = WORLD_DISTANCES.length - 1;
    // Read this before the scale is lowered: a window that just dropped to
    // the minimum ratio should not also lose a view step in the same window.
    const atMinRatio = this.renderPixelRatio <= minRatio + 1e-6;
    if (average > ADAPTIVE_SLOW_SECONDS) {
      this.adaptGoodWindows = 0;
      if (this.renderPixelRatio > minRatio + 1e-6) {
        if (this.adaptRaised) {
          // The raise just failed: wait twice as long before the next try.
          this.adaptBackoff = Math.min(ADAPTIVE_RAISE_COOLDOWN_MAX, this.adaptBackoff * 2);
          this.adaptRaised = false;
        }
        this.adaptRaiseCooldown = Math.max(this.adaptRaiseCooldown, this.adaptBackoff);
        this.applyRenderPixelRatio(Math.max(minRatio, this.renderPixelRatio - ADAPTIVE_SCALE_STEP));
      }
      // Fill rate only explains part of a very slow frame; the terrain is
      // mostly geometry, so a very slow window also shortens the view. At the
      // minimum ratio there is no cheaper pixel scale left, so a slow window
      // shortens the view instead of leaving the player under 45 fps. Fog of
      // war off keeps the full view fixed, so the view never steps there.
      if (this.fogOfWar !== false && (average > ADAPTIVE_VERY_SLOW_SECONDS || atMinRatio) && this.worldDetailIndex < lastDetail) {
        if (this.adaptRaised) {
          // The view raise just failed: back off like a failed scale raise.
          this.adaptBackoff = Math.min(ADAPTIVE_RAISE_COOLDOWN_MAX, this.adaptBackoff * 2);
          this.adaptRaised = false;
        }
        this.worldDetailIndex++;
        this.applyWorldDistance();
        this.adaptRaiseCooldown = Math.max(this.adaptRaiseCooldown, this.adaptBackoff);
      }
    } else if (average <= ADAPTIVE_GOOD_SECONDS) {
      if (this.adaptRaiseCooldown <= 0 && ++this.adaptGoodWindows >= ADAPTIVE_GOOD_WINDOWS) {
        this.adaptGoodWindows = 0;
        this.adaptRaised = true;
        this.adaptSinceRaise = 0;
        // Restore the view distance before the resolution: the view is what
        // the player sees (a 65 m fog wall is worse than a soft pixel), and
        // raising the ratio first failed on every weak GPU, which pinned the
        // view at the shortest step for the whole match.
        if (this.fogOfWar !== false && this.worldDetailIndex > 0) {
          this.worldDetailIndex--;
          this.applyWorldDistance();
        } else if (this.renderPixelRatio < this.maxPixelRatio - 1e-6) {
          this.applyRenderPixelRatio(Math.min(this.maxPixelRatio, this.renderPixelRatio + ADAPTIVE_SCALE_STEP));
        }
      }
    } else {
      this.adaptGoodWindows = 0;
    }
  }

  private applyRenderPixelRatio(ratio: number): void {
    if (ratio === this.renderPixelRatio) return;
    this.renderPixelRatio = ratio;
    this.renderer.setPixelRatio(ratio);
    this.syncCanvasSharpness();
  }

  // ---------------- Blueprint placement (Phase 4 prototype) --------------
  // Three slots on 5/6/7. The ghost is advisory only: every green/red tint comes
  // from the server's own placement rules, and a click just sends the intent.

  private toggleBlueprint(index: number): void {
    if (!this.fieldSystems || this.isSpectating || this.player.isDead || this.drivingJeepId) return;
    const kind = this.craftedSlots[index];
    if (!kind) {
      this.clearGhost();
      this.blueprintIndex = null;
      this.showMessage(`Slot ${index + 5} is empty — press B at the bench to craft it`);
      return;
    }
    if (this.blueprintIndex === index) { this.cancelBlueprint(); return; }
    this.clearGhost();
    const spec = emplacementSpec(kind);
    if (!spec) return;
    this.blueprintIndex = index;
    // A team already at its limit can still free a slot by dismantling one, so
    // the ghost stays armed — but say it now, instead of letting a red ghost be
    // the first the player hears of it.
    const armLimit = this.customEmplacementLimit(kind);
    const armBuilt = (this.gameMode === 'online' ? [...this.emplacedSnapshots.values()] : this.localEmplacements)
      .filter(entry => !entry.wreck && entry.team === this.playerTeam && entry.kind === kind).length;
    if (armBuilt >= armLimit) {
      this.showMessage(`⚠️ ${EMPLACEMENT_LABELS[kind]} blueprint armed — ${emplacementLimitNote(kind, armBuilt, armLimit)}`);
    }
    // Armed builds start facing the enemy so a mortar never has to be spun
    // around before it is useful; Q still nudges the facing.
    const enemyFlag = this.playerTeam === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    this.ghostYaw = spec.arc > 0
      ? Math.atan2(-(enemyFlag.x - this.player.position.x), -(enemyFlag.z - this.player.position.z))
      : 0;
    this.ghostValid = false;
    this.ghostReason = null;
    this.ghostHintReason = null;
    this.ghostRequestedAt = 0;
    this.ghostMaterial = new THREE.MeshStandardMaterial({ color: 0xe04949, transparent: true, opacity: 0.45, depthWrite: false });
    this.ghost = this.createEmplacementMesh(kind, this.ghostMaterial);
    this.ghost.visible = false;
    this.ghost.rotation.y = this.ghostYaw;
    this.scene.add(this.ghost);
    this.showMessage(`🔧 ${spec.kind} blueprint in slot ${index + 5} · aimed at the enemy · Q adjust · click place · right-click cancel`);
  }

  /** B at the bench opens the build menu. Opening it frees the cursor so the
   *  pointer can reach the buttons, like the workshop pad does for E/G. */
  private toggleBenchMenu(): void {
    if (this.benchMenuOpen) { this.closeBenchMenu(); return; }
    if (!this.benchOpen || this.isSpectating || this.player.isDead || this.drivingJeepId) {
      this.showMessage('Stand at your blueprint bench to craft');
      return;
    }
    this.benchMenuOpen = true;
    this.benchFeedback = '';
    // A held trigger must not keep firing behind the panel.
    this.isMouseDown = false;
    this.isLeftDown = false;
    this.isRightDown = false;
    // A ghost left over from a previous pick would sit behind the panel.
    this.cancelBlueprint();
    if (document.pointerLockElement) document.exitPointerLock();
  }

  /** Close the bench menu and hand the mouse back to the game. */
  closeBenchMenu(): void {
    if (!this.benchMenuOpen) return;
    this.benchMenuOpen = false;
    // Re-locking needs a user gesture; closing from a click on the panel has
    // one, closing from a key press falls back to the canvas click path, so a
    // rejected request must not surface as an unhandled promise.
    if (!document.pointerLockElement) this.tryPointerLock();
  }

  /** F1's help page. The match keeps running behind it, so opening frees the
   *  cursor for the page's scrollbar (and a drag on the page cannot turn the
   *  camera) and closing hands the mouse back the way the bench menu does. */
  toggleHelp(): void {
    if (this.helpOpen) { this.closeHelp(); return; }
    this.helpOpen = true;
    // A held trigger must not keep firing behind the page.
    this.isMouseDown = false;
    this.isLeftDown = false;
    this.isRightDown = false;
    // A ghost left up would place a build on the next click after closing.
    this.cancelBlueprint();
    // The bench menu is a smaller panel on the same pointer; the help page
    // replaces it rather than stacking two overlays.
    if (this.benchMenuOpen) {
      this.benchMenuOpen = false;
      this.benchFeedback = '';
    }
    if (document.pointerLockElement) document.exitPointerLock();
  }

  /** Close the help page and hand the mouse back to the game. */
  closeHelp(): void {
    if (!this.helpOpen) return;
    this.helpOpen = false;
    // Re-locking needs a user gesture; closing from the page's button has one
    // and closing from F1/Esc falls back to the canvas click path.
    if (!document.pointerLockElement) this.tryPointerLock();
  }

  /** Show craft feedback in the bench menu as well as the normal HUD line. The
   *  overlay covers the message banner, so a refusal would otherwise look like
   *  a dead click. */
  private showBenchMessage(msg: string): void {
    this.showMessage(msg);
    if (this.benchMenuOpen) this.benchFeedback = msg;
  }

  /** Craft one build into one slot from the menu. The server owns the cost, the
   *  reach check and the slot, so this only states the intent. */
  craftFromBench(kind: EmplacementKind, slot: number): void {
    if (!this.benchOpen) { this.showBenchMessage('Stand at your blueprint bench to craft'); return; }
    if (this.gameMode !== 'online') { this.craftLocalBlueprint(kind, slot); return; }
    this.networkClient?.send({ type: 'craftBlueprint', kind, slot });
  }

  /** Hand a crafted blueprint back and open the slot again. Online the server
   *  owns the refund and the broadcast; offline the local match pays it. */
  returnBlueprint(slot: number): void {
    if (!this.benchOpen) { this.showBenchMessage('Stand at your blueprint bench to return a blueprint'); return; }
    if (this.gameMode !== 'online') { this.returnLocalBlueprint(slot); return; }
    this.networkClient?.send({ type: 'returnBlueprint', slot });
  }

  /** Offline mirror of the server's return: full cost back, capped by the local
   *  workshop, and the slot opens up. */
  private returnLocalBlueprint(slot: number): void {
    const kind = this.craftedSlots[slot];
    if (!kind) { this.showBenchMessage('That slot is empty'); return; }
    this.craftedSlots[slot] = null;
    if (this.blueprintIndex === slot) this.cancelBlueprint();
    const refund = this.refundLocalWorkshop(this.playerTeam, emplacementSpec(kind)?.cost ?? 0);
    this.showBenchMessage(`↩ Returned ${EMPLACEMENT_LABELS[kind]} to team stock (+${refund} blocks)`);
  }

  /** Buy one magazine at the bench. Online the server validates reach, team
   *  stock and pouch space; Dev Mode runs the same purchase on its local shop. */
  buyAmmo(): void {
    if (!this.benchOpen) { this.showBenchMessage('Stand at your blueprint bench to buy ammo'); return; }
    if (this.gameMode !== 'online') { this.buyLocalAmmo(); return; }
    this.networkClient?.send({ type: 'craftAmmo' });
  }

  /** Dev Mode's bench magazine: one round-cost paid from the team shop, capped
   *  at the shared pouch limit. A Bot Match has no pouch to fill. */
  private buyLocalAmmo(): void {
    if (!this.devMode) return;
    if (this.player.isDead || this.isSpectating || this.roundPhase !== 'live') {
      this.showBenchMessage('Cannot buy ammo right now');
      return;
    }
    const stats = gunStats(this.equipment);
    // Tools have no stats, so there is no magazine to sell.
    if (!stats) { this.showBenchMessage('Equip a rifle or SMG to buy ammo'); return; }
    const cap = stats.magazineSize * MAX_RESERVE_MAGAZINES;
    if (this.ammoReserve + stats.magazineSize > cap) {
      this.showBenchMessage(`Pouch is full (${this.ammoReserve}/${cap} rounds)`);
      return;
    }
    const workshop = this.workshops?.[this.playerTeam];
    if (!workshop) return;
    if (workshop.stock < stats.ammoCost) { this.showBenchMessage('Not enough workshop blocks for a magazine'); return; }
    workshop.stock -= stats.ammoCost;
    this.ammoReserve += stats.magazineSize;
    this.storeLocalPouch();
    this.showBenchMessage(`🔫 Bought a ${this.equipment.toUpperCase()} magazine (+${stats.magazineSize} rounds) · -${stats.ammoCost} blocks`);
  }

  /** Distance from the player to a world point. Reuses one scratch vector. */
  private distanceToPoint(x: number, y: number, z: number): number {
    REACH_SCRATCH.set(x, y, z);
    return this.player.position.distanceTo(REACH_SCRATCH);
  }

  /** Distance from the player to their team's bench, or null before the
   *  workshop state arrives. The bench is the only place a pouch is refilled. */
  private benchMeters(): number | null {
    if (!this.workshops) return null;
    const bench = benchPosition(this.workshops[this.playerTeam].position);
    return this.distanceToPoint(bench.x, bench.y, bench.z);
  }

  /** Buy one carried shell pack at the bench; R loads it beside a gun. */
  buyShellPack(): void {
    if (!this.benchOpen) { this.showBenchMessage('Stand at your blueprint bench to buy a shell pack'); return; }
    if (this.gameMode !== 'online') { this.buyLocalShellPack(); return; }
    this.networkClient?.send({ type: 'craftShellPack' });
  }

  /** Dev Mode's bench shell pack: the shared cost and carry limit. */
  private buyLocalShellPack(): void {
    if (!this.devMode) return;
    if (this.player.isDead || this.isSpectating || this.roundPhase !== 'live') {
      this.showBenchMessage('Cannot buy a shell pack right now');
      return;
    }
    if (this.shellPacks >= SHELL_PACK_LIMIT) {
      this.showBenchMessage(`Already carrying ${SHELL_PACK_LIMIT} shell packs`);
      return;
    }
    const workshop = this.workshops?.[this.playerTeam];
    if (!workshop) return;
    if (workshop.stock < SHELL_PACK_COST) { this.showBenchMessage('Not enough workshop blocks for a shell pack'); return; }
    workshop.stock -= SHELL_PACK_COST;
    this.shellPacks += 1;
    this.showBenchMessage(`🐚 Shell pack ready (${this.shellPacks}/${SHELL_PACK_LIMIT}) · -${SHELL_PACK_COST} blocks`);
  }

  /** The friendly cannon or mortar an R press would load: the manned one, or
   *  the nearest one inside use reach. */
  private shellPackCandidate(): EmplacementSnapshot | null {
    const isShellGun = (gun: EmplacementSnapshot) =>
      !gun.wreck && (gun.kind === 'cannon' || gun.kind === 'mortar') && gun.team === this.playerTeam;
    if (this.mountedEmplacementId) {
      const mounted = this.emplacedSnapshots.get(this.mountedEmplacementId);
      return mounted && isShellGun(mounted) ? mounted : null;
    }
    let best: EmplacementSnapshot | null = null;
    let bestDistanceSq = Infinity;
    const reachSq = EMPLACEMENT_USE_REACH * EMPLACEMENT_USE_REACH;
    for (const gun of this.emplacedSnapshots.values()) {
      if (!isShellGun(gun)) continue;
      const distanceSq = distanceSquared(this.player.position, gun.position);
      if (distanceSq > reachSq || distanceSq >= bestDistanceSq) continue;
      best = gun;
      bestDistanceSq = distanceSq;
    }
    return best;
  }

  /** Load a shell pack into the gun in reach: the server online, the local gun
   *  offline in Dev Mode. */
  loadShellPack(): void {
    const gun = this.shellPackCandidate();
    if (!gun) return;
    if (this.gameMode !== 'online') { this.loadLocalShellPack(gun); return; }
    this.networkClient?.send({ type: 'loadShellPack', emplacementId: gun.id });
  }

  /** Dev Mode's reload beside a gun, under the server's rule: a whole pack or
   *  nothing, a carried pack first, otherwise bought from the team shop here. */
  private loadLocalShellPack(gun: EmplacementSnapshot): void {
    if (!this.devMode) return;
    if (this.player.isDead || this.isSpectating || this.roundPhase !== 'live') {
      this.showMessage('Cannot load shells right now');
      return;
    }
    // shellPackCandidate already checked team, wreck and reach.
    const target = this.localEmplacements.find((entry) => entry.id === gun.id);
    if (!target) return;
    const rounds = SHELL_PACK_ROUNDS[target.kind];
    if (!rounds) return;
    const cap = emplacementAmmoCap(target.kind);
    if (target.ammo >= cap) { this.showMessage('That gun is already full'); return; }
    if (target.ammo + rounds > cap) {
      this.showMessage(`No room for a full pack — ${target.ammo}/${cap} rounds. Fire some first`);
      return;
    }
    let bought = false;
    if (this.shellPacks > 0) {
      this.shellPacks -= 1;
    } else {
      const workshop = this.workshops?.[this.playerTeam];
      if (!workshop || workshop.stock < SHELL_PACK_COST) {
        this.showMessage(`No shell pack in hand — buy one here or at the bench (${SHELL_PACK_COST} blocks)`);
        return;
      }
      workshop.stock -= SHELL_PACK_COST;
      bought = true;
    }
    target.ammo += rounds;
    this.applyEmplacements(this.localEmplacements);
    this.showMessage(
      `Loaded ${rounds} ${target.kind} shell${rounds === 1 ? '' : 's'} · ${target.ammo}/${cap} rounds`
        + (bought ? ` · -${SHELL_PACK_COST} blocks` : ''),
    );
  }

  /** Dev Mode's dry gun reloads from the pouch under the shared rule, so the
   *  inline match and the server reload on the same shot. */
  private autoLoadLocalDryGun(gun: EmplacementSnapshot): void {
    const load = autoShellPack(gun.kind, gun.ammo, emplacementAmmoCap(gun.kind), this.shellPacks);
    if (!load) return;
    gun.ammo = load.ammo;
    this.shellPacks = load.packs;
    this.showMessage(load.message);
  }

  /** The tank cannon takes the same pack; its fixed load is the cap. */
  private autoLoadLocalDryTank(tank: JeepSnapshot): void {
    const spec = vehicleSpec('tank').cannon;
    if (!spec) return;
    const load = autoShellPack('cannon', tank.cannonRounds ?? 0, spec.rounds, this.shellPacks);
    if (!load) return;
    tank.cannonRounds = load.ammo;
    this.shellPacks = load.packs;
    this.showMessage(load.message);
  }

  /** One-click bench path: craft into the first free slot. */
  craftFromBenchNext(kind: EmplacementKind): void {
    const slot = this.craftedSlots.findIndex((entry) => entry === null);
    if (slot === -1) { this.showBenchMessage('All three slots are full — place one first'); return; }
    this.craftFromBench(kind, slot);
  }

  private cancelBlueprint(): void {
    if (this.blueprintIndex === null) return;
    this.blueprintIndex = null;
    this.clearGhost();
  }

  private clearGhost(): void {
    if (!this.ghost) return;
    this.scene.remove(this.ghost);
    this.ghost.traverse((object) => (object as THREE.Mesh).geometry?.dispose?.());
    this.ghostMaterial?.dispose();
    this.ghost = null;
    this.ghostMaterial = null;
    this.ghostPosition = null;
    this.ghostValid = false;
    this.ghostReason = null;
    this.ghostHintReason = null;
  }

  /** Hold the server's refusal reason and announce it once per new reason, so a
   *  player aiming over illegal ground learns why before they click. */
  private setGhostReason(reason: string | null): void {
    this.ghostReason = reason;
    if (!reason) {
      this.ghostHintReason = null;
      return;
    }
    if (reason === this.ghostHintReason) return;
    this.ghostHintReason = reason;
    this.showMessage(`Can't place: ${reason}`);
  }

  /** Explain a refused block placement, at most once a second. */
  private buildHint(message: string): void {
    const now = performance.now();
    if (now - this.buildHintAt < 1000) return;
    this.buildHintAt = now;
    this.showMessage(message);
  }

  /** Blocky models for every build. Each armed one carries its gun on a pivot
   *  named `gunPivot` so the barrel follows the nest's aim, plus a marker named
   *  `emplacementMuzzle` where the flash and tracer start. The data tables
   *  live in models/structures.ts. */
  private createEmplacementMesh(
    kind: EmplacementKind,
    material: THREE.Material | null,
    weaponMaterial: THREE.Material | null = material,
    batched?: (partKind: string, geometry: THREE.BufferGeometry, tint: number) => THREE.Object3D,
    tints: StructureTints = DEFAULT_STRUCTURE_TINTS,
  ): THREE.Group {
    return buildStructureModel(kind, material, weaponMaterial, batched, tints);
  }

  /** Structures near the player. applyEmplacements keeps the grid in step; a
   *  hand-built test Game has no grid field, so it scans its snapshot map. */
  private nearbyEmplacements(radius: number): Iterable<EmplacementSnapshot> {
    if (!this.emplacementGrid) return this.emplacedSnapshots.values();
    return this.emplacementGrid.query(this.player.position.x, this.player.position.z, radius);
  }

  /** A mannable nest of your team within reach, or null. */
  private nearbyMannableEmplacement(): EmplacementSnapshot | null {
    if (!this.fieldSystems) return null;
    const reachSq = EMPLACEMENT_MOUNT_REACH * EMPLACEMENT_MOUNT_REACH;
    let best: EmplacementSnapshot | null = null;
    let bestDistanceSq = Infinity;
    for (const snapshot of this.nearbyEmplacements(EMPLACEMENT_MOUNT_REACH)) {
      if (snapshot.wreck || !MANNED_EMPLACEMENTS.includes(snapshot.kind)) continue;
      if (snapshot.team !== this.playerTeam || snapshot.gunnerId) continue;
      const distanceSq = distanceSquared(this.player.position, snapshot.position);
      if (distanceSq <= reachSq && distanceSq < bestDistanceSq) {
        best = snapshot;
        bestDistanceSq = distanceSq;
      }
    }
    return best;
  }

  /** The friendly build or jeep the dismantle key would tear down, or null. The
   *  key and the HUD hint share this so they always agree on the target.
   *
   *  A build in reach always wins over a jeep, even a nearer one. The key used
   *  to take whichever was closest, so a jeep parked beside a nest swallowed
   *  the press meant for the nest and the squad lost its gun instead. */
  private dismantleCandidate(): { type: 'build' | 'jeep'; id: string } | null {
    if (!this.fieldSystems || this.player.isDead || this.mountedEmplacementId || this.drivingJeepId || this.ridingJeepId) return null;
    const reachSq = EMPLACEMENT_USE_REACH * EMPLACEMENT_USE_REACH;
    let bestBuild: string | null = null;
    let bestBuildDistanceSq = reachSq;
    for (const snapshot of this.nearbyEmplacements(EMPLACEMENT_USE_REACH)) {
      if (snapshot.team !== this.playerTeam || snapshot.wreck) continue;
      const distanceSq = distanceSquared(this.player.position, snapshot.position);
      if (distanceSq <= bestBuildDistanceSq) { bestBuild = snapshot.id; bestBuildDistanceSq = distanceSq; }
    }
    if (bestBuild) return { type: 'build', id: bestBuild };
    let bestJeep: string | null = null;
    let bestJeepDistanceSq = reachSq;
    for (const { state } of this.jeeps.values()) {
      if (state.team !== this.playerTeam || state.wreck) continue;
      const distanceSq = distanceSquared(this.player.position, state.position);
      if (distanceSq <= bestJeepDistanceSq) { bestJeep = state.id; bestJeepDistanceSq = distanceSq; }
    }
    return bestJeep ? { type: 'jeep', id: bestJeep } : null;
  }

  /** An own-team supply crate within reach, or null. */
  private nearbySupplyCrate(): EmplacementSnapshot | null {
    if (!this.fieldSystems) return null;
    const reachSq = EMPLACEMENT_USE_REACH * EMPLACEMENT_USE_REACH;
    let best: EmplacementSnapshot | null = null;
    let bestDistanceSq = Infinity;
    for (const snapshot of this.nearbyEmplacements(EMPLACEMENT_USE_REACH)) {
      if (snapshot.wreck || snapshot.kind !== 'supplyCrate' || snapshot.team !== this.playerTeam) continue;
      const distanceSq = distanceSquared(this.player.position, snapshot.position);
      if (distanceSq <= reachSq && distanceSq < bestDistanceSq) {
        best = snapshot;
        bestDistanceSq = distanceSq;
      }
    }
    return best;
  }

  /** Place, move, turn and remove the meshes for the server's emplacements.
   *  They are static props, so each broadcast only touches what changed. */
  private applyEmplacements(list: EmplacementSnapshot[]): void {
    const seen = new Set<string>();
    for (const snapshot of list) {
      seen.add(snapshot.id);
      const priorSnapshot = this.emplacedSnapshots.get(snapshot.id);
      const previouslyWreck = priorSnapshot?.wreck ?? false;
      const isNewBuild = !this.emplacementMeshes.get(snapshot.id);
      this.emplacedSnapshots.set(snapshot.id, snapshot);
      this.emplacementGrid.set(snapshot.id, snapshot.position.x, snapshot.position.z, snapshot);
      let mesh = this.emplacementMeshes.get(snapshot.id);
      if (!mesh) {
        // Paint, gun tint and finishes live in models/structures.ts.
        // Guns are bare metal, not team paint: a sandbag nest should not hide
        // its barrel just because the base is blue or red.
        const tints = structureTints(snapshot.team);
        const paintMaterial = structureMaterialFactory('paint');
        const gunMaterial = structureMaterialFactory('gun');
        mesh = this.createEmplacementMesh(
          snapshot.kind, null, null,
          (partKind, geometry, tint) => this.propPart(
            partKind, () => geometry, tint === tints.gun ? gunMaterial : paintMaterial, tint,
          ),
          tints,
        );
        this.scene.add(mesh);
        mesh.userData.botMeshRoot = true;
        this.registerBotPartSource(mesh);
        this.emplacementMeshes.set(snapshot.id, mesh);
        this.attachHealthBar(snapshot.id, snapshot.team, emplacementSpec(snapshot.kind)?.height ?? 1.6);
      }
      mesh.position.set(snapshot.position.x, snapshot.position.y, snapshot.position.z);
      // The placement faces baseYaw; the gun tracks the gunner's aim on top.
      mesh.rotation.y = snapshot.baseYaw;
      applyStructureAim(mesh.getObjectByName('gunPivot'), snapshot.yaw - snapshot.baseYaw);
      // The server also sends an explicit exit, but never leave the camera
      // seated in a build that is now only a smoking husk.
      if (snapshot.wreck && snapshot.id === this.mountedEmplacementId) {
        this.mountedEmplacementId = null;
        this.weaponContainer.visible = !this.isSpectating;
      }
      if (snapshot.wreck && mesh.userData.charred !== true) {
        mesh.userData.charred = true;
        this.charMesh(mesh);
        // Voxels chip off a structure only when it is destroyed, and only the
        // first time the wreck is seen (not on a late join).
        if (!isNewBuild && !previouslyWreck) {
          const pos = new THREE.Vector3(snapshot.position.x, snapshot.position.y, snapshot.position.z);
          this.spawnHitVoxels(mesh, pos.clone().setY(pos.y + 0.6), new THREE.Vector3(), 'structure');
          this.spawnHitVoxels(mesh, pos.clone().setY(pos.y + 1.2), new THREE.Vector3(), 'structure');
        }
      }
      // A wreck has no health bar: it is already past zero and only smoking out.
      const maxHp = emplacementSpec(snapshot.kind)?.maxHp ?? 0;
      this.updateHealthBarVisibility(snapshot.id, snapshot.wreck ? maxHp : snapshot.hp, maxHp);
      if (snapshot.wreck) this.syncWreckSmoke(`build:${snapshot.id}`, snapshot.position);
    }

    for (const [id, mesh] of this.emplacementMeshes) {
      if (seen.has(id)) continue;
      this.syncWreckSmoke(`build:${id}`, null);
      // Destroyed or cleared with the round: the seat goes with it.
      if (id === this.mountedEmplacementId) {
        this.mountedEmplacementId = null;
        this.weaponContainer.visible = !this.isSpectating;
      }
      this.scene.remove(mesh);
      this.detachHealthBar(id);
      this.emplacementFlashes.delete(id);
      // Parts draw through shared prop batches: only unparent the group.
      this.emplacementMeshes.delete(id);
      this.emplacedSnapshots.delete(id);
      this.emplacementGrid.delete(id);
    }
  }

  /** One trigger pull at the nest. The server rate-limits and aims it. */
  private fireMannedEmplacement(): void {
    const now = performance.now();
    if (now - this.lastEmplacementFire < 100) return;
    this.lastEmplacementFire = now;
    if (this.gameMode !== 'online') { this.fireLocalEmplacement(); return; }
    // The mortar is indirect fire: name the ground point under the crosshair so
    // the server lands the round inside the ring the trajectory marker shows.
        const mounted = this.mountedEmplacementId ? this.emplacedSnapshots.get(this.mountedEmplacementId) : null;
    if (mounted?.wreck) return;
    const spec = mounted ? emplacementSpec(mounted.kind) : undefined;
    if (mounted?.kind === 'mortar' && spec) {
      const target = this.crosshairAimPoint(mounted.position, spec.minRange, spec.maxRange, mounted.yaw);
      if (!target) { this.showMessage('Aim the mortar at the ground ahead'); return; }
      this.networkClient?.send({ type: 'fireEmplacement', target });
      return;
    }
    this.networkClient?.send({ type: 'fireEmplacement' });
  }

  /**
   * Ground point under the crosshair, clamped into `minRange..maxRange` of
   * `from`. Both the manned mortar and a hand-thrown frag are solved onto it,
   * so the round lands where the player is looking: the mortar sends it with
   * the shot and draws its landing marker there, the frag flies to it.
   *
   * With nothing under the crosshair (sky, or down the map) the point is pushed
   * out to `maxRange` along the horizontal look direction, falling back to
   * `fallbackYaw` when the player is looking straight up or down.
   */
  private crosshairAimPoint(
    from: Position, minRange: number, maxRange: number, fallbackYaw: number,
  ): Position | null {
    const direction = this.player.getAimDirection();
    const hit = this.world.raycast(this.player.camera.position, direction, maxRange);
    let dx: number;
    let dz: number;
    if (hit) {
      dx = hit.voxelPos.x + 0.5 - from.x;
      dz = hit.voxelPos.z + 0.5 - from.z;
    } else {
      let dirX = direction.x;
      let dirZ = direction.z;
      const horizontal = Math.hypot(dirX, dirZ);
      if (horizontal < 0.2) {
        dirX = -Math.sin(fallbackYaw);
        dirZ = -Math.cos(fallbackYaw);
      } else {
        dirX /= horizontal;
        dirZ /= horizontal;
      }
      dx = dirX * maxRange;
      dz = dirZ * maxRange;
    }
    const flat = Math.hypot(dx, dz);
    if (!Number.isFinite(flat) || flat < 1e-3) return null;

    const capped = Math.min(Math.max(flat, minRange), maxRange);
    const x = from.x + (dx / flat) * capped;
    const z = from.z + (dz / flat) * capped;
    if (Math.abs(x) >= WORLD_HALF - 1 || Math.abs(z) >= WORLD_HALF - 1) return null;
    return { x, y: this.world.getGroundHeight(x, z), z };
  }

  /** The aimed landing point of the manned mortar, for the HUD coordinate
   *  readout. This is the ring centre, before the round's own scatter. */
  private mannedMortarAim(): { x: number; z: number; range: number } | null {
    const mounted = this.mountedEmplacementId ? this.emplacedSnapshots.get(this.mountedEmplacementId) : undefined;
    if (!mounted || mounted.wreck || mounted.kind !== 'mortar') return null;
    const spec = EMPLACEMENTS.mortar;
    const aim = this.crosshairAimPoint(mounted.position, spec.minRange, spec.maxRange, mounted.yaw);
    if (!aim) return null;
    // The HUD prints one decimal for the target and whole metres for the range,
    // so emit those precisions: a full-float aim point changed on every 50 ms
    // emit and re-rendered the whole HUD tree for digits it never showed.
    return {
      x: Math.round(aim.x * 10) / 10,
      z: Math.round(aim.z * 10) / 10,
      range: Math.round(Math.hypot(aim.x - mounted.position.x, aim.z - mounted.position.z)),
    };
  }

  /** Bodies and hardware a shell stops on, in the exact shape the shared
   *  `shellStopsAt` test expects. Both the preview ring and the offline
   *  projectile use this list, so a jeep in the way stops the round at the
   *  marker instead of a metre short of it (or a metre past). */
  private shellObstacles(): ShellObstacle[] {
    const obstacles: ShellObstacle[] = [];
    for (const { state } of this.jeeps.values()) {
      if (state.wreck) continue;
      obstacles.push({ kind: 'footprint', team: state.team, position: state.position, footprint: vehicleSpec(state.kind) });
    }
    for (const jeep of this.localJeeps) {
      if (jeep.wreck) continue;
      obstacles.push({ kind: 'footprint', team: jeep.team, position: jeep.position, footprint: vehicleSpec(jeep.kind) });
    }
    for (const bot of this.bots) {
      if (bot.isDead) continue;
      obstacles.push({ kind: 'body', team: bot.team, position: bot.position });
    }
    for (const remote of this.remotePlayers.values()) {
      if (remote.hiddenByInterest || remote.state.isDead) continue;
      obstacles.push({ kind: 'body', team: remote.state.team, position: remote.mesh.position });
    }
    for (const emplacement of this.emplacedSnapshots.values()) {
      if (emplacement.wreck) continue;
      const spec = emplacementSpec(emplacement.kind);
      if (!spec) continue;
      obstacles.push({ kind: 'footprint', team: emplacement.team, position: emplacement.position, footprint: spec });
    }
    return obstacles;
  }

  /** Draw (or refresh) the manned cannon/mortar arc and landing ring. */
  private updateShellPreview(): void {
    const mounted = this.mountedEmplacementId ? this.emplacedSnapshots.get(this.mountedEmplacementId) : null;
    const kind = mounted?.kind;
    const spec = mounted && !mounted.wreck && (kind === 'cannon' || kind === 'mortar') ? emplacementSpec(kind) : undefined;
    if (!mounted || !spec || !kind) { this.hideShellPreview(); return; }

    const isMortar = kind === 'mortar';
    const aim = isMortar
      ? this.crosshairAimPoint(mounted.position, spec.minRange, spec.maxRange, mounted.yaw)
      : null;
    if (isMortar && !aim) { this.hideShellPreview(); return; }

    const forward = { x: -Math.sin(mounted.yaw), z: -Math.cos(mounted.yaw) };
    const muzzleOffset = isMortar ? 1.0 : 1.6;
    const origin = {
      x: mounted.position.x + forward.x * muzzleOffset,
      y: mounted.position.y + (isMortar ? 1.2 : EMPLACEMENT_GUN_HEIGHT),
      z: mounted.position.z + forward.z * muzzleOffset,
    };
    const pitch = Math.max(-EMPLACEMENT_MAX_PITCH, Math.min(EMPLACEMENT_MAX_PITCH, this.player.pitch));
    const cos = Math.cos(pitch);
    const velocity = isMortar && aim
      ? ballisticVelocity(origin, aim, MORTAR_SHELL_SPEED, EMPLACEMENT_SHELL_GRAVITY, 'high')
      : {
        x: forward.x * CANNON_SHELL_SPEED * cos,
        y: Math.sin(pitch) * CANNON_SHELL_SPEED,
        z: forward.z * CANNON_SHELL_SPEED * cos,
      };
    if (!velocity) { this.hideShellPreview(); return; }

    // Same integration and gravity the server steps shells with, so this line
    // ends on the aimed point; a mortar burst may scatter inside the ring.
    const obstacles = this.shellObstacles();
    const arc = shellArc(origin, velocity, {
      gravity: EMPLACEMENT_SHELL_GRAVITY,
      // Small steps so a shell cannot tunnel through a 2m-wide body between
      // samples: a cannon round covers 2.1m per step at 85 m/s.
      step: SHELL_STEP,
      maxTime: 10,
      groundAt: (x, z) => this.world.getGroundHeight(x, z),
      solidAt: (point) => this.world.isSolid(Math.round(point.x), Math.round(point.y), Math.round(point.z)),
      stopAt: (point) => shellStopsAt(point, mounted.team, obstacles),
    });

    if (!this.shellPreviewLine) {
      const geometry = new THREE.BufferGeometry();
      this.shellPreviewLine = new THREE.Line(
        geometry,
        // Amber reads against both the grass and the pale sky; the old sky
        // blue disappeared into the horizon at the exact range it was aimed at.
        new THREE.LineBasicMaterial({ color: 0xffc247, transparent: true, opacity: 0.85, depthWrite: false }),
      );
      this.shellPreviewLine.frustumCulled = false;
      this.scene.add(this.shellPreviewLine);
    }
    const positions: number[] = [];
    for (const point of arc.points) positions.push(point.x, point.y, point.z);
    const lineGeometry = this.shellPreviewLine.geometry as THREE.BufferGeometry;
    lineGeometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    lineGeometry.computeBoundingSphere();
    // A mortar hides the line on dismount; the next cannon must bring it back.
    this.shellPreviewLine.visible = true;

    const radius = isMortar ? MORTAR_BLAST_RADIUS : CANNON_BLAST_RADIUS;
    if (!this.shellPreviewMarker || this.shellPreviewRadius !== radius) {
      if (this.shellPreviewMarker) {
        this.scene.remove(this.shellPreviewMarker);
        this.shellPreviewMarker.geometry.dispose();
        (this.shellPreviewMarker.material as THREE.Material).dispose();
      }
      const material = new THREE.MeshBasicMaterial({ color: 0xffc247, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false });
      this.shellPreviewMarker = new THREE.Mesh(new THREE.RingGeometry(radius * 0.25, radius, 32), material);
      this.shellPreviewMarker.rotation.x = -Math.PI / 2;
      this.scene.add(this.shellPreviewMarker);
      this.shellPreviewRadius = radius;
    }
    // Lift the ring clear of the turf: at ground height it z-fought the grass
    // and read as no marker at all from the gunner's seat.
    this.shellPreviewMarker.position.set(arc.impact.x, arc.impact.y + 0.22, arc.impact.z);
    this.shellPreviewMarker.visible = true;
  }

  private hideShellPreview(): void {
    if (this.shellPreviewLine) this.shellPreviewLine.visible = false;
    if (this.shellPreviewMarker) this.shellPreviewMarker.visible = false;
  }

  /** A small bar hovering just above the build: full = hidden, empty = fully red. */
  private attachHealthBar(id: string, team: 'red' | 'blue', height: number): void {
    const color = team === 'blue' ? 0x4a6fa8 : 0xa8544a;
    const bgMat = new THREE.MeshBasicMaterial({ color: 0x111111, transparent: true, opacity: 0.55, depthWrite: false });
    const bg = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 0.2), bgMat);
    bg.position.set(0, height + 0.6, 0);
    bg.rotation.x = -0.35;
    const barMat = new THREE.MeshBasicMaterial({ color, depthWrite: false });
    const bar = new THREE.Mesh(new THREE.PlaneGeometry(2.24, 0.13), barMat);
    bar.position.set(0, height + 0.6, 0.001);
    bar.rotation.x = -0.35;
    // Keep the bar glued to the build: parent it to the emplacement group so it
    // moves/rotates with the mesh, but keep its scale in local space.
    const mesh = this.emplacementMeshes.get(id);
    if (mesh) mesh.add(bg);
    if (mesh) mesh.add(bar);
    this.emplacementHealthBars.set(id, { bar, bg, material: barMat, bgMaterial: bgMat });
  }

  private detachHealthBar(id: string): void {
    const entry = this.emplacementHealthBars.get(id);
    if (!entry) return;
    entry.bar.geometry.dispose();
    entry.bg.geometry.dispose();
    entry.material.dispose();
    entry.bgMaterial.dispose();
    entry.bar.removeFromParent();
    entry.bg.removeFromParent();
    this.emplacementHealthBars.delete(id);
  }

  private updateHealthBarVisibility(id: string, hp: number, maxHp: number): void {
    const entry = this.emplacementHealthBars.get(id);
    if (!entry) return;
    const fraction = maxHp > 0 ? Math.max(0, hp / maxHp) : 0;
    const visible = fraction < 1;
    entry.bar.visible = visible;
    entry.bg.visible = visible;
    if (visible) {
      entry.bar.scale.x = fraction;
      entry.bar.position.x = -1.12 * (1 - fraction);
    }
  }

  /** Per-frame decay of hit flashes; resets the material tint when done. */
  private updateEmplacementFlashes(now: number): void {
    for (const [id, flash] of this.emplacementFlashes) {
      if (now >= flash.until) {
        this.emplacementFlashes.delete(id);
        const mesh = this.emplacementMeshes.get(id);
        if (!mesh) continue;
        // Reset each part to the paint it was built with (team base, bare gun),
        // or keep a destroyed build charred once its death flash fades.
        const wrecked = Boolean(this.emplacedSnapshots.get(id)?.wreck);
        mesh.traverse((object) => {
          const part = object as THREE.Mesh;
          if (!part.isMesh) return;
          const base = wrecked ? WRECK_CHAR_COLOR : (typeof part.userData.baseColor === 'number' ? part.userData.baseColor : 0x9a9a9a);
          if (typeof part.userData[INSTANCE_COLOR_KEY] === 'number') {
            part.userData[INSTANCE_COLOR_KEY] = base;
            part.userData[INSTANCE_EMISSIVE_KEY] = 0;
            return;
          }
          const mats = Array.isArray(part.material) ? part.material : [part.material];
          for (const m of mats) {
            if (m instanceof THREE.MeshStandardMaterial) {
              m.color.setHex(base);
              m.emissive.setHex(0x000000);
            }
          }
        });
        continue;
      }
      // While flashing: tint each material toward the flash color.
      const mesh = this.emplacementMeshes.get(id);
      if (!mesh) continue;
      const t = 1 - (flash.until - now) / (HIT_FLASH_SECONDS * 1000);
      mesh.traverse((object) => {
        const part = object as THREE.Mesh;
        if (!part.isMesh) return;
        const baseColor = BASE_COLOR_SCRATCH.setHex(typeof part.userData.baseColor === 'number' ? part.userData.baseColor : 0x9a9a9a);
        // A batched part keeps its paint and glows through the batch's
        // per-instance emissive, the same light the unbatched path sets on its
        // own material, so a hit looks the same batched or not.
        if (typeof part.userData[INSTANCE_COLOR_KEY] === 'number') {
          part.userData[INSTANCE_EMISSIVE_KEY] = FLASH_SCRATCH.copy(flash.color)
            .multiplyScalar(Math.max(0, HIT_FLASH_EMISSIVE * (1 - t))).getHex();
          return;
        }
        const mats = Array.isArray(part.material) ? part.material : [part.material];
        for (const m of mats) {
          if (m instanceof THREE.MeshStandardMaterial) {
            m.color.copy(baseColor).lerp(flash.color, Math.max(0, 1 - t * 2));
            m.emissive.copy(flash.color).multiplyScalar(Math.max(0, HIT_FLASH_EMISSIVE * (1 - t)));
          }
        }
      });
    }
  }

  private tintGhost(valid: boolean): void {
    this.ghostMaterial?.color.setHex(valid ? 0x49e06a : 0xe04949);
  }

  private updateGhost(): void {
    if (this.blueprintIndex === null || !this.ghost) return;
    const kind = this.craftedSlots[this.blueprintIndex];
    if (!kind) return;
    const hit = this.world.raycast(this.player.camera.position.clone(), this.player.getAimDirection(), 8);
    if (!hit) {
      this.ghost.visible = false;
      this.ghostValid = false;
      // No spot under the crosshair: a click must not reuse the last position.
      this.ghostPosition = null;
      this.ghostReason = null;
      return;
    }
    const spot = { x: Math.round(hit.voxelPos.x), y: Math.round(hit.voxelPos.y) + 1, z: Math.round(hit.voxelPos.z) };
    this.ghostPosition = spot;
    this.ghost.position.set(spot.x, spot.y, spot.z);
    this.ghost.rotation.y = this.ghostYaw;
    this.ghost.visible = true;
    const now = performance.now();
    if (now - this.ghostRequestedAt >= LOCAL_EMPLACEMENT_PREVIEW_INTERVAL) {
      this.ghostRequestedAt = now;
      if (this.gameMode === 'online') {
        this.networkClient?.send({ type: 'previewEmplacement', kind, position: spot, yaw: this.ghostYaw, slot: this.blueprintIndex });
      } else {
        // Offline the ghost is judged by the same rules a placement uses, so a
        // green tint really means the click will build.
        const verdict = this.localEmplacementSpot(kind, spot, this.ghostYaw);
        this.ghostValid = verdict.ok;
        if (verdict.ok) {
          this.ghostPosition = verdict.spot;
          this.ghost.position.set(verdict.spot.x, verdict.spot.y, verdict.spot.z);
        }
        this.setGhostReason(verdict.ok ? null : verdict.reason);
        this.tintGhost(verdict.ok);
      }
    }
  }

  private placeBlueprint(): void {
    if (this.blueprintIndex === null) return;
    const kind = this.craftedSlots[this.blueprintIndex];
    if (!kind) return;
    // A red ghost used to swallow the click. Say why, then ask the server again
    // so the next click judges the spot under the crosshair, not an old one.
    if (!this.ghostPosition) { this.showBenchMessage('Aim at the ground to place the blueprint'); return; }
    if (!this.ghostValid) {
      this.showBenchMessage(this.ghostReason ? `Can't place here: ${this.ghostReason}` : 'Checking that spot…');
      this.ghostRequestedAt = 0;
      return;
    }
    if (this.gameMode === 'online') {
      this.networkClient?.send({
        type: 'placeEmplacement',
        kind,
        position: this.ghostPosition,
        yaw: this.ghostYaw,
        slot: this.blueprintIndex,
      });
    } else {
      this.placeLocalEmplacement(kind, this.ghostPosition, this.ghostYaw, this.blueprintIndex);
    }
    this.ghostRequestedAt = 0; // ask again at once in case that spot is taken now
  }

  /** Aim down sights is read by the game (FOV, weapon pose, online input) and
   *  by the player (look sensitivity, sway, keyboard turning). Both flags stay
   *  in step through this one setter. */
  private setAiming(aiming: boolean): void {
    this.isAiming = aiming;
    this.player.isAiming = aiming;
  }

  /** Pose the held gun blends toward: its own iron-sight line while aiming,
   *  otherwise the hip pose. */
  private weaponTargetPosition(): THREE.Vector3 {
    if (!this.isAiming) return this.hipPosition;
    return this.equipment === 'smg' ? this.adsPositions.smg : this.adsPositions.rifle;
  }

  private onMouseDown(e: MouseEvent): void {
    // The help page covers the canvas and owns the pointer while it is up.
    if (this.helpOpen) return;
    // A tank seat owns the mouse: LMB is the mounted weapon, never the rifle.
    if (this.tankSeatState()) {
      if (e.button === 0) {
        this.isMouseDown = true;
        this.isLeftDown = true;
        this.fireTankWeapon();
      } else if (e.button === 2) {
        this.tankZoom = !this.tankZoom;
        this.showMessage(this.tankZoom ? '🔭 Zoomed in — right-click to zoom out' : '🔭 Zoom out');
      }
      return;
    }
    if (this.drivingJeepId) return;
    if (this.mountedEmplacementId) {
      // The nest owns the trigger: no weapon, no ghost, no voxel building.
      if (e.button === 0) {
        this.isMouseDown = true;
        this.isLeftDown = true;
        this.fireMannedEmplacement();
      } else if (e.button === 2) {
        // Right-click is the gunner's zoom, like iron sights on a rifle. The
        // mortar uses it too: its target is a point on the ground far away.
        const kind = this.emplacedSnapshots.get(this.mountedEmplacementId)?.kind;
        if (kind === 'cannon' || kind === 'mortar') {
          this.manningZoom = !this.manningZoom;
          this.showMessage(this.manningZoom ? '🔭 Zoomed in — right-click to zoom out' : '🔭 Zoom out');
        }
      }
      return;
    }
    if (this.blueprintIndex !== null) {
      // A ghost is up: clicks belong to the blueprint, never to the weapon.
      if (e.button === 0) this.placeBlueprint();
      else if (e.button === 2) this.cancelBlueprint();
      return;
    }
    if (this.isSpectating) {
      // In spectator mode, clicking/dragging steers the camera only —
      // spectators must never fire or build.
      if (e.button === 0 || e.button === 2) {
        this.isMouseDown = true;
      }
      return;
    }
    if (e.button === 0) {
      // Left click: shoot / mine (single action; SMG & tools auto-fire via loop)
      this.isMouseDown = true;
      this.isLeftDown = true;
      this.performAction();
    } else if (e.button === 2) {
      // Right click: ALWAYS builds voxels — it must never shoot or mine.
      // For guns, right-click toggles aim down sights instead of firing.
      const wasRightDown = this.isRightDown;
      this.isMouseDown = true;
      this.isRightDown = true;
      if (this.equipment === 'rifle' || this.equipment === 'smg') {
        // A reload keeps the sights down until the gun comes back up.
        const weapon = this.weapons[this.equipment];
        if (!weapon?.isReloading && !this.isReloadAnimating) {
          this.setAiming(!this.isAiming);
        }
      } else if (!wasRightDown) {
        // One click = one block. Guard against repeated mousedown events
        // while the button is held so holding never places multiple blocks.
        this.tryBuild();
      }
    }
  }

  private onMouseUp(e: MouseEvent): void {
    if (e.button === 0) this.isLeftDown = false;
    if (e.button === 2) this.isRightDown = false;
    if (e.button === 0 || e.button === 2) this.isMouseDown = this.isLeftDown || this.isRightDown;
  }

  private onWheel(e: WheelEvent): void {
    if (this.isSpectating) {
      // Adjust drone flight speed (min lowered so the cam can crawl for slow
      // inspection instead of being clamped to a fast minimum)
      this.spectatorSpeed = Math.max(4, Math.min(90, this.spectatorSpeed - e.deltaY * 0.04));
      this.showMessage(`🚀 Spectator Flight Speed: ${Math.round(this.spectatorSpeed)} m/s (Scroll to adjust)`);
      return;
    }
    const items: EquipmentType[] = ['rifle', 'smg', 'spade', 'pickaxe'];
    const idx = items.indexOf(this.equipment);
    this.changeEquipment(e.deltaY > 0 ? items[(idx + 1) % 4] : items[(idx - 1 + 4) % 4]);
  }

  /** Digit1–4 put a weapon in hand, the way the HUD lists them. Answers false for
   *  any other key so the seated passenger can share the one call. */
  private selectEquipmentBySlot(code: string): boolean {
    const slot: EquipmentType | null =
      code === 'Digit1' ? 'rifle' :
      code === 'Digit2' ? 'smg' :
      code === 'Digit3' ? 'spade' :
      code === 'Digit4' ? 'pickaxe' : null;
    if (!slot) return false;
    this.changeEquipment(slot);
    return true;
  }

  /** Put a weapon in hand. Dev Mode carries one pouch per gun, the way the
   *  server's `carriedAmmo` does, so a swap takes only the rounds bought for
   *  that gun; online takes its pouch from the server and a Bot Match has none. */
  private changeEquipment(next: EquipmentType): void {
    // Pressing the slot already in hand must not reset the model, reload or ADS.
    if (next === this.equipment) return;
    if (this.devMode) {
      this.storeLocalPouch();
      this.ammoReserve = next === 'rifle' || next === 'smg' ? this.localPouches[next] : 0;
    }
    this.equipment = next;
    this.switchWeaponModel(next);
    this.sounds?.weaponSwitch?.();
    this.setAiming(false);
  }

  /** Save the live pouch under the gun that owns it. */
  private storeLocalPouch(): void {
    if (this.equipment === 'rifle' || this.equipment === 'smg') this.localPouches[this.equipment] = this.ammoReserve;
  }

  private onKeyDown(e: KeyboardEvent): void {
    // Tab (held) opens the scoreboard; preventDefault stops browser focus-switching.
    if (e.code === 'Tab') {
      e.preventDefault();
      this.tabHeld = true;
      return;
    }
    // F1 is the field manual. It opens in any state — playing, dead or
    // spectating — and while it is up it owns the keyboard, so no game or
    // spectator key fires behind the page.
    if (e.code === 'F1') {
      e.preventDefault();
      this.toggleHelp();
      return;
    }
    if (this.helpOpen) {
      if (e.code === 'Escape') this.closeHelp();
      e.preventDefault();
      return;
    }
    if (e.code === 'KeyP') {
      // The bench panel owns the screen and the cursor; spectating under it
      // would leave a live camera behind an open menu.
      if (!this.benchMenuOpen) this.toggleSpectator();
      return;
    }
    // M mutes/unmutes all game audio; works in spectator mode too.
    if (e.code === 'KeyM' && !e.repeat) {
      this.sounds.toggleMuted();
      return;
    }
    // Dev Mode's round hand-off. It sits before the bench/spectator key
    // owners so the tester can hand over while a menu is up, and it is the
    // only caller: online rounds belong to the server (see the method).
    if (this.devMode && !e.repeat && e.code === 'KeyN') {
      this.forceRoundHandoff();
      return;
    }
    // Dev Mode's clock speed, beside it: K hurries the live round to 60× and
    // back, so the clock, the banner and the hand-off can all be watched.
    if (this.devMode && !e.repeat && e.code === 'KeyK') {
      this.toggleDevClockSpeed();
      return;
    }

    // The bench menu owns the keyboard while it is up, so no game key leaks
    // through to a panel that already has the cursor.
    if (this.benchMenuOpen) {
      if (e.code === 'Escape' || (e.code === 'KeyB' && !e.repeat)) this.closeBenchMenu();
      e.preventDefault();
      return;
    }

    // Spectator mode controls: WASD/Arrows to fly & pan, Space/E to ascend, Q/Shift to descend, C to toggle modes
    if (this.isSpectating) {
      if (e.code === 'KeyC') {
        this.cycleSpectatorMode();
        return;
      }

      // Vertical flight
      if (e.code === 'Space' || e.code === 'KeyE') this.spectatorFlyUp = true;
      if (e.code === 'KeyQ') this.spectatorFlyDown = true;
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
        this.spectatorSprint = true;
        // If not holding horizontal movement, shift also descends
        if (!this.spectatorMoveForward && !this.spectatorMoveBackward && !this.spectatorMoveLeft && !this.spectatorMoveRight) {
          this.spectatorFlyDown = true;
        }
      }

      // Horizontal flight
      if (e.code === 'KeyW') this.spectatorMoveForward = true;
      if (e.code === 'KeyS') this.spectatorMoveBackward = true;
      if (e.code === 'KeyA') this.spectatorMoveLeft = true;
      if (e.code === 'KeyD') this.spectatorMoveRight = true;

      // Smooth keyboard steering / panning (essential for non-pointerlock previews & accessibility)
      if (e.code === 'ArrowLeft') this.spectatorTurnLeft = true;
      if (e.code === 'ArrowRight') this.spectatorTurnRight = true;
      if (e.code === 'ArrowUp') {
        // Up arrow flies forward or tilts up
        if (e.shiftKey) this.spectatorPitchUp = true;
        else this.spectatorMoveForward = true;
      }
      if (e.code === 'ArrowDown') {
        // Down arrow flies backward or tilts down
        if (e.shiftKey) this.spectatorPitchDown = true;
        else this.spectatorMoveBackward = true;
      }

      // If user inputs flight movement while in action mode, smoothly switch to free fly mode
      if (this.spectatorMode === 'action' && (
        this.spectatorFlyUp || this.spectatorFlyDown || this.spectatorMoveForward ||
        this.spectatorMoveBackward || this.spectatorMoveLeft || this.spectatorMoveRight ||
        this.spectatorTurnLeft || this.spectatorTurnRight
      )) {
        this.setSpectatorMode('free');
      }

      this.lastManualControlTime = Date.now();
      return; // Do NOT pass input to player
    }

    if (!this.player.isDead && !e.repeat && e.code === 'KeyF') {
      if (this.gameMode === 'online') {
        if (this.drivingJeepId || this.ridingJeepId) this.networkClient?.send({ type: 'exitJeep' });
        else if (this.mountedEmplacementId) this.networkClient?.send({ type: 'dismountEmplacement' });
        else {
          const nest = this.nearbyMannableEmplacement();
          if (nest) this.networkClient?.send({ type: 'mountEmplacement', emplacementId: nest.id });
          else {
            const jeep = this.nearestJeep();
            if (jeep) this.networkClient?.send({ type: 'enterJeep', vehicleId: jeep.id });
          }
        }
      } else if (this.drivingJeepId || this.ridingJeepId) {
        this.exitLocalJeep();
      } else if (this.mountedEmplacementId) {
        this.dismountLocalEmplacement();
      } else {
        const nest = this.nearbyMannableEmplacement();
        if (nest) this.mountLocalEmplacement(nest);
        else {
          const jeep = this.nearestJeep();
          if (jeep) this.enterLocalJeep(jeep);
        }
      }
      return;
    }
    // X tears down a friendly build in reach, or scuttles a friendly jeep.
    // Without it a misplaced nest or a wedged jeep sits in the squad's way
    // until an enemy removes it.
    if (!e.repeat && e.code === 'KeyX') {
      this.dismantleKeyHeld = true;
      const target = this.dismantleCandidate();
      if (target?.type === 'build') {
        if (this.gameMode === 'online') this.networkClient?.send({ type: 'dismantleEmplacement', emplacementId: target.id });
        this.startDismantle(target.id);
      } else if (target?.type === 'jeep') {
        if (this.gameMode === 'online') this.networkClient?.send({ type: 'scuttleJeep', vehicleId: target.id });
        else this.scuttleLocalJeep(target.id);
      }
      return;
    }
    if (this.drivingJeepId) {
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space'].includes(e.code)) { e.preventDefault(); if (e.code !== 'Space') this.player.handleKeyDown(e.code); else this.jeepBrake = true; }
      return;
    }
    if (this.ridingJeepId) {
      // The driver owns the controls; the passenger only looks around and fires.
      // Beta lets that passenger still pick a weapon: their hands are free, and
      // every other key stays with the driver.
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space'].includes(e.code)) e.preventDefault();
      if (this.betaDev) this.selectEquipmentBySlot(e.code);
      return;
    }
    if (e.code === 'KeyG' && !e.repeat && !this.player.isDead && this.workshops) {
      const pos = this.workshops[this.playerTeam].position;
      const atWorkshop = this.player.position.distanceTo(new THREE.Vector3(pos.x, pos.y, pos.z)) <= WORKSHOP_REACH;
      // Dev Mode and online play use G for frags. The workshop and a supply
      // crate keep their contextual G actions, so the jeep build and crate draw
      // do not move; everywhere else in the field, G lobs a frag.
      const crate = this.nearbySupplyCrate();
      if ((this.devMode || this.gameMode === 'online') && !atWorkshop && !crate) {
        if (this.gameMode === 'online') this.throwOnlineGrenade();
        else this.throwPlayerGrenade();
        return;
      }
      if (this.gameMode === 'online') {
        if (atWorkshop) this.networkClient?.send({ type: 'buildJeep' });
        else if (crate) this.networkClient?.send({ type: 'useSupplyCrate', emplacementId: crate.id, action: 'draw' });
      } else if (atWorkshop) {
        this.buildLocalJeep();
      } else if (crate) {
        this.useLocalSupplyCrate(crate, 'draw');
      }
      return;
    }
    if (e.code === 'KeyH' && !e.repeat && !this.player.isDead && this.workshops) {
      const pos = this.workshops[this.playerTeam].position;
      const atWorkshop = this.player.position.distanceTo(new THREE.Vector3(pos.x, pos.y, pos.z)) <= WORKSHOP_REACH;
      if (atWorkshop) {
        if (this.gameMode === 'online') this.networkClient?.send({ type: 'buildVehicle', kind: 'tank' });
        else this.buildLocalTank();
      }
      return;
    }
    if (e.code === 'KeyE' && !e.repeat && !this.player.isDead && this.workshops) {
      const pos = this.workshops[this.playerTeam].position;
      const atWorkshop = this.player.position.distanceTo(new THREE.Vector3(pos.x, pos.y, pos.z)) <= WORKSHOP_REACH;
      if (this.gameMode === 'online') {
        if (atWorkshop) this.networkClient?.send({ type: 'depositWorkshop', team: this.playerTeam });
        else {
          const crate = this.nearbySupplyCrate();
          if (crate) this.networkClient?.send({ type: 'useSupplyCrate', emplacementId: crate.id, action: 'deposit' });
        }
      } else if (atWorkshop) {
        this.depositToLocalWorkshop();
      } else {
        const crate = this.nearbySupplyCrate();
        if (crate) this.useLocalSupplyCrate(crate, 'deposit');
      }
      return;
    }

    // Normal player mode controls:
    this.selectEquipmentBySlot(e.code);
    if (e.code === 'Digit5' || e.code === 'Digit6' || e.code === 'Digit7') {
      this.toggleBlueprint(Number(e.code.slice(-1)) - 5);
    }
    if (e.code === 'KeyQ' && this.blueprintIndex !== null && !e.repeat) {
      this.ghostYaw += Math.PI / 2;
      this.ghostRequestedAt = 0; // re-ask the server for this rotation
    }
    if (e.code === 'KeyB' && !e.repeat && this.fieldSystems) { this.toggleBenchMenu(); return; }
    if (e.code === 'KeyR') {
      // Beside or manning a cannon/mortar, R loads a shell pack instead of
      // reloading the rifle in hand.
      // The offline match has no network client, so the gun is the test, not
      // the socket: Dev Mode used to fall through to the rifle reload here.
      // Bot Match owns no shell packs, so R there stays the rifle reload.
      if (!e.repeat && this.shellPackCandidate()
        && (this.gameMode === 'online' || this.devMode)) { this.loadShellPack(); return; }
      this.startReload();
      return;
    }
    this.player.handleKeyDown(e.code, e.repeat);
  }

  private onKeyUp(e: KeyboardEvent): void {
    if (e.code === 'Space') this.jeepBrake = false;
    // Letting go of X cancels a teardown: the work is only done while held.
    if (e.code === 'KeyX') {
      this.dismantleKeyHeld = false;
      this.cancelDismantle();
    }
    if (e.code === 'Tab') {
      this.tabHeld = false;
      return;
    }
    if (this.isSpectating) {
      if (e.code === 'Space' || e.code === 'KeyE') this.spectatorFlyUp = false;
      if (e.code === 'KeyQ') this.spectatorFlyDown = false;
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') {
        this.spectatorSprint = false;
        this.spectatorFlyDown = false;
      }
      if (e.code === 'KeyW' || (!e.shiftKey && e.code === 'ArrowUp')) this.spectatorMoveForward = false;
      if (e.code === 'KeyS' || (!e.shiftKey && e.code === 'ArrowDown')) this.spectatorMoveBackward = false;
      if (e.code === 'KeyA') this.spectatorMoveLeft = false;
      if (e.code === 'KeyD') this.spectatorMoveRight = false;
      if (e.code === 'ArrowLeft') this.spectatorTurnLeft = false;
      if (e.code === 'ArrowRight') this.spectatorTurnRight = false;
      if (e.code === 'ArrowUp') this.spectatorPitchUp = false;
      if (e.code === 'ArrowDown') this.spectatorPitchDown = false;
      return;
    }

    this.player.handleKeyUp(e.code);
  }

  private onMouseMove(e: MouseEvent): void {
    // The help page owns the pointer; a drag on it scrolls, it never aims.
    if (this.helpOpen) return;
    if (this.isSpectating) {
      // Spectator mode: rotate camera with mouse (yaw and pitch)
      // Works both with pointer lock and by dragging with mouse
      if (document.pointerLockElement || this.isMouseDown) {
        if (this.spectatorMode === 'action') {
          this.setSpectatorMode('free');
        }
        this.spectatorAngle -= e.movementX * 0.0032;
        this.spectatorPitch -= e.movementY * 0.0032;
        this.spectatorPitch = Math.max(-Math.PI / 2.2, Math.min(Math.PI / 2.2, this.spectatorPitch));
        this.lastManualControlTime = Date.now();
      }
      return;
    }
    // A tank crew aims its mounted weapon with the look, and the driver holds
    // `drivingJeepId`; the seat must be read before the driving return or the
    // turret camera never turns.
    if (this.tankSeatState()) {
      if (document.pointerLockElement) this.player.handleMouseMove(e.movementX, e.movementY);
      else if (this.isMouseDown) this.player.handleMouseMove(e.movementX * 1.5, e.movementY * 1.5);
      return;
    }
    if (this.drivingJeepId) return;
    if (document.pointerLockElement) {
      this.player.handleMouseMove(e.movementX, e.movementY);
    } else if (this.isMouseDown) {
      // Drag-to-look when pointer lock is not active (essential for AI preview / iframe)
      this.player.handleMouseMove(e.movementX * 1.5, e.movementY * 1.5);
    }
  }

  toggleSpectator(): void {
    if (this.gameMode === 'online' && this.player.isDead && !this.isSpectating) {
      this.showMessage('You can only spectate while your body is alive.');
      return;
    }
    this.isSpectating = !this.isSpectating;
    if (this.isSpectating) {
      this.spectatorFlyUp = false;
      this.spectatorFlyDown = false;
      this.spectatorMoveForward = false;
      this.spectatorMoveBackward = false;
      this.spectatorMoveLeft = false;
      this.spectatorMoveRight = false;
      this.spectatorTurnLeft = false;
      this.spectatorTurnRight = false;
      this.spectatorPitchUp = false;
      this.spectatorPitchDown = false;
      this.spectatorSprint = false;
      this.isMouseDown = false;
      this.isLeftDown = false;
      this.isRightDown = false;
      this.spectatorMode = 'action';
      // Offline matches have no server to kill the body into spectator mode:
      // drop any carry and take the local body out of the round here, so bots
      // stop shooting it and the camera is free to watch the fight. Online the
      // server does this in killBodyIntoSpectator.
      if (this.gameMode !== 'online') {
        if (this.player.carryingFlag) {
          const enemyF = this.playerTeam === 'blue' ? this.redFlag : this.blueFlag;
          if (enemyF) {
            enemyF.carrier = null;
            enemyF.isDropped = true;
            enemyF.dropTimer = 30;
            const dropY = this.world.getGroundHeight(this.player.position.x, this.player.position.z);
            enemyF.currentPos.set(this.player.position.x, dropY, this.player.position.z);
            enemyF.mesh.position.copy(enemyF.currentPos);
            enemyF.mesh.visible = true;
          }
          this.player.carryingFlag = false;
        }
        // Not a death: mark the frame's death edge as already seen so the
        // offline tally does not count entering spectator mode.
        this.playerWasDead = true;
        this.player.isDead = true;
        this.player.hp = 0;
        this.player.respawnTimer = Infinity;
      }
      // `player.isAiming` scales the look sensitivity, so leaving it set made
      // the view feel slow after spectating while aiming.
      this.setAiming(false);

      // Clear player keys so character doesn't keep running in spectator
      this.player.clearKeys();

      // Position spectator camera smoothly from current player position
      this.spectatorPos.copy(this.player.getEyePosition());
      const lookDir = new THREE.Vector3();
      this.player.camera.getWorldDirection(lookDir);
      this.spectatorAngle = Math.atan2(lookDir.x, lookDir.z);
      this.spectatorPitch = Math.asin(Math.max(-0.99, Math.min(0.99, lookDir.y)));

      // Switching to spectator leaves any gun seat: its body is not moving
      // anymore, and the server frees the nest in the same message.
      this.mountedEmplacementId = null;
      this.isLeftDown = false;
      // Hide first-person weapon and highlight meshes
      if (this.weaponContainer) this.weaponContainer.visible = false;
      if (this.highlightMesh) this.highlightMesh.visible = false;
      if (this.buildPreviewMesh) this.buildPreviewMesh.visible = false;
      if (this.localPlayerMesh) {
        this.localPlayerMesh.visible = !this.player.isDead;
        this.localPlayerMesh.position.copy(this.player.position);
        this.localPlayerMesh.rotation.y = this.player.yaw;
      }

      this.showMessage('🎥 Spectator Mode: Active (Action Cam • Press C for Free Fly)');
      
      if (this.networkClient && this.networkClient.isConnected()) {
        this.networkClient.sendToggleSpectator();
      }
    } else {
      this.spectatorFlyUp = false;
      this.spectatorFlyDown = false;
      this.spectatorMoveForward = false;
      this.spectatorMoveBackward = false;
      this.spectatorMoveLeft = false;
      this.spectatorMoveRight = false;
      this.spectatorTurnLeft = false;
      this.spectatorTurnRight = false;
      this.spectatorPitchUp = false;
      this.spectatorPitchDown = false;
      this.spectatorSprint = false;
      this.isMouseDown = false;
      this.isLeftDown = false;
      this.isRightDown = false;
      this.player.clearKeys();

      if (this.gameMode !== 'online') {
        // Offline twin of returnFromSpectator: hand the body back at base.
        this.player.respawnTimer = 0;
        this.handlePlayerRespawn();
      }
      if (this.weaponContainer) this.weaponContainer.visible = true;
      if (this.localPlayerMesh) this.localPlayerMesh.visible = false;
      this.player.updateCamera();
      this.showMessage('🎯 Player First-Person: Active');
      
      if (this.networkClient && this.networkClient.isConnected()) {
        this.networkClient.sendToggleSpectator();
      }
    }
  }

  cycleSpectatorMode(): void {
    const nextMode = this.spectatorMode === 'action' ? 'free' : 'action';
    this.spectatorMode = nextMode;
    if (nextMode === 'free') {
      // Seamlessly take over current position & orientation
      this.spectatorPos.copy(this.player.camera.position);
      const lookDir = new THREE.Vector3();
      this.player.camera.getWorldDirection(lookDir);
      this.spectatorAngle = Math.atan2(lookDir.x, lookDir.z);
      this.spectatorPitch = Math.asin(Math.max(-0.99, Math.min(0.99, lookDir.y)));
    }
    this.lastManualControlTime = Date.now();
    this.showMessage(
      this.spectatorMode === 'action'
        ? '🎬 Spectator: Dynamic Action Cam (Tracking duels & flags)'
        : '🚀 Spectator: Free Fly Cam (WASD to fly, Space/Shift for altitude, Mouse to look)'
    );
  }

  setSpectatorMode(mode: 'action' | 'free'): void {
    if (this.spectatorMode !== mode && mode === 'free') {
      this.spectatorPos.copy(this.player.camera.position);
      const lookDir = new THREE.Vector3();
      this.player.camera.getWorldDirection(lookDir);
      this.spectatorAngle = Math.atan2(lookDir.x, lookDir.z);
      this.spectatorPitch = Math.asin(Math.max(-0.99, Math.min(0.99, lookDir.y)));
    }
    this.spectatorMode = mode;
    this.lastManualControlTime = Date.now();
  }

  requestPointerLock(canvas: HTMLCanvasElement): void {
    this.tryPointerLock(canvas);
  }

  /** Request pointer lock without leaking a rejected promise. Browsers reject
   *  when the request is not tied to a user gesture or the document is not
   *  focused; the canvas click path re-locks, so the failure stays silent. */
  private tryPointerLock(canvas: HTMLCanvasElement = this.canvas): void {
    try {
      const pending = canvas.requestPointerLock?.() as unknown;
      if (pending instanceof Promise) void pending.catch(() => { /* click path re-locks */ });
    } catch {
      /* older browsers may throw synchronously */
    }
  }

  private performAction(): void {
    if (this.player.isDead || this.benchMenuOpen || this.helpOpen) return;
    if (this.blueprintIndex !== null) return; // ghost up: no shooting or mining
    const now = performance.now() / 1000;
    if (this.equipment === 'rifle' || this.equipment === 'smg') {
      this.shoot(now);
    } else if (this.equipment === 'pickaxe') {
      this.usePickaxe(now);
    } else if (this.equipment === 'spade') {
      this.useSpade(now);
    }
  }

  private shoot(now: number): void {
    const weapon = this.weapons[this.equipment];
    if (!weapon || weapon.magazineSize === 0) return;
    if (weapon.isReloading) return;
    if (now - weapon.lastFired < weapon.fireRate) return;
    if (weapon.currentAmmo <= 0) {
      this.startReload();
      return;
    }
    weapon.lastFired = now;
    weapon.currentAmmo--;
    // Shooting gives up the spawn shield, so it is never an attack shield.
    this.clearLocalSpawnShield();
    // Viewmodel kick: the rifle punches harder than one SMG round.
    this.weaponKick = Math.min(1, this.weaponKick + (this.equipment === 'rifle' ? 0.85 : 0.4));

    // Shot direction: the shared stance rule widens or tightens the weapon's
    // cone. Aiming uses the tighter aimed cone; crouching steadies the shot;
    // walking and sprinting spoil it. Both cones live in WEAPONS.
    let dir = this.player.getAimDirection();
    const spreadAmount = shotSpread(weapon, {
      aimed: this.isAiming,
      crouched: this.player.isCrouching,
      speed: Math.hypot(this.player.velocity.x, this.player.velocity.z),
      sprinting: this.player.isSprinting,
    });
    if (spreadAmount > 0) {
      const spreadX = (Math.random() - 0.5) * spreadAmount;
      const spreadY = (Math.random() - 0.5) * spreadAmount;
      const right = this.player.getRight();
      const up = new THREE.Vector3(0, 1, 0);
      dir.addScaledVector(right, spreadX).addScaledVector(up, spreadY).normalize();
    }

    const cameraPos = this.player.camera.position.clone();
    
    // Play appropriate sound based on weapon
    if (this.equipment === 'rifle') {
      this.sounds.rifleShot();
    } else if (this.equipment === 'smg') {
      this.sounds.smgShot();
    }

    // Extended 350m battlefield raycast starting directly from camera view
    const maxBulletDistance = 350;
    const hit = this.world.raycast(cameraPos, dir, maxBulletDistance);
    const voxelDist = hit ? hit.distance : maxBulletDistance;

    // Check hit on enemy remote players
    let hitRemoteId: string | null = null;
    let hitRemoteHeadshot = false;
    let closestTargetDist = voxelDist;
    let actualImpactPoint = hit ? hit.position.clone() : cameraPos.clone().add(dir.clone().multiplyScalar(maxBulletDistance));

    for (const [id, remote] of this.remotePlayers) {
      if (remote.hiddenByInterest || remote.state.isDead || remote.state.team === this.playerTeam) continue;
      const targetPos = remote.mesh.position;
      const dx = targetPos.x - cameraPos.x;
      const dz = targetPos.z - cameraPos.z;
      const horizDirSq = dir.x * dir.x + dir.z * dir.z;

      if (horizDirSq > 0.0001) {
        const t = (dx * dir.x + dz * dir.z) / horizDirSq;
        if (t > 0.3 && t < closestTargetDist) {
          const rayX = cameraPos.x + dir.x * t;
          const rayZ = cameraPos.z + dir.z * t;
          const rayY = cameraPos.y + dir.y * t;
          const horizontalDist = Math.hypot(rayX - targetPos.x, rayZ - targetPos.z);
          const verticalDist = rayY - targetPos.y;

          if (horizontalDist < 0.65 && verticalDist >= -0.1 && verticalDist <= 2.15) {
            hitRemoteId = id;
            hitRemoteHeadshot = verticalDist >= 1.45;
            closestTargetDist = t;
            actualImpactPoint = new THREE.Vector3(rayX, rayY, rayZ);
          }
        }
      }
    }

    // Check hit on enemy bots with precision 3D ray-cylinder intersection
    let hitBot: Bot | null = null;
    let hitBotHeadshot = false;

    for (const bot of this.bots) {
      if (bot.isDead || bot.team === this.playerTeam) continue;
      const dx = bot.position.x - cameraPos.x;
      const dz = bot.position.z - cameraPos.z;
      const horizDirSq = dir.x * dir.x + dir.z * dir.z;

      if (horizDirSq > 0.0001) {
        const t = (dx * dir.x + dz * dir.z) / horizDirSq;
        if (t > 0.3 && t < closestTargetDist) {
          const rayX = cameraPos.x + dir.x * t;
          const rayZ = cameraPos.z + dir.z * t;
          const rayY = cameraPos.y + dir.y * t;
          const horizontalDist = Math.hypot(rayX - bot.position.x, rayZ - bot.position.z);
          const verticalDist = rayY - bot.position.y;

          // Realistic bot hitbox: horizontal radius 0.65m, vertical height 0 to 2.15m
          if (horizontalDist < 0.65 && verticalDist >= -0.1 && verticalDist <= 2.15) {
            hitBot = bot;
            hitBotHeadshot = verticalDist >= 1.45;
            hitRemoteId = null; // a closer bot wins over a stale remote hit
            closestTargetDist = t;
            actualImpactPoint = new THREE.Vector3(rayX, rayY, rayZ);
          }
        }
      }
    }

    // A placed structure stops the round like the server's own ray does: same
    // oriented box, same priority against a body behind it. Jeeps died offline
    // but builds did not, because this test was missing.
    const structureHit = rayCastBuilds(cameraPos, dir, closestTargetDist, this.playerTeam, this.localEmplacements);
    if (structureHit) {
      closestTargetDist = structureHit.distance;
      actualImpactPoint = cameraPos.clone().add(dir.clone().multiplyScalar(structureHit.distance));
      hitBot = null; // the sandbags stopped the round before any body behind them
      hitRemoteId = null;
      this.damageLocalEmplacement(structureHit.build.id, shooterDamage('playerBullet', weapon, structureHit.distance));
      this.hitMarkerTimer = 0.25;
      this.sounds.hitMarker();
      this.createImpactSparks(actualImpactPoint);
      // Voxels chip off a structure only when it is destroyed; see the wreck
      // transition in applyEmplacements.
    }

    // An enemy workshop jeep takes the round too, crewed or not: every build
    // that comes out of the workshop is destructible in the offline Beta. Unlike
    // the 2D radius check the round previously slid through, this is a 3D ray vs
    // the rotated jeep box, the same slab test the server's hitJeep uses, so the
    // offline Beta and an online round agree on what the bodywork stops.
    let hitLocalJeep: JeepSnapshot | null = null;
    for (const jeep of this.localJeeps) {
      if (jeep.wreck || jeep.team === this.playerTeam) continue;
      const spec = vehicleSpec(jeep.kind);
      // The shared slab test, so this and the server's hitJeep agree on what
      // the bodywork stops (and a jeep behind the shooter is not a hit).
      const near = rayVehicleDistance(cameraPos, dir, jeep, spec, closestTargetDist);
      if (near === null || near <= 0.3) continue;
      hitLocalJeep = jeep;
      closestTargetDist = near;
      actualImpactPoint = new THREE.Vector3(
        cameraPos.x + dir.x * near,
        cameraPos.y + dir.y * near,
        cameraPos.z + dir.z * near,
      );
      hitBot = null; // the bodywork stopped the round before any body behind it
      hitRemoteId = null;
    }
    if (hitLocalJeep) {
      this.damageLocalJeep(hitLocalJeep, jeepRoundDamage(weapon));
      this.hitMarkerTimer = 0.25;
      this.sounds.hitMarker();
      this.createImpactSparks(actualImpactPoint);
      // Voxels chip off a vehicle only when it is destroyed; see the wreck
      // transition in applyJeeps.
    }

    // Online, server-owned structures and vehicles are not in the local arrays
    // above. Mirror the same ray test for the hit effect only: if a hostile
    // build or vehicle is the nearest thing the round meets, chip its voxels
    // at the impact point. Damage and the hit candidate stay untouched.
    if (this.gameMode === 'online' && closestTargetDist > 0.3) {
      const onlineStructure = rayCastBuilds(
        cameraPos, dir, closestTargetDist, this.playerTeam, this.emplacedSnapshots.values(),
      );
      let onlineVehicleDist: number | null = null;
      let onlineVehicleId: string | null = null;
      for (const [id, entry] of this.jeeps) {
        if (entry.state.wreck || entry.state.team === this.playerTeam) continue;
        const near = rayVehicleDistance(
          cameraPos, dir, entry.state, vehicleSpec(entry.state.kind),
          onlineVehicleDist ?? closestTargetDist,
        );
        if (near === null || near <= 0.3) continue;
        onlineVehicleDist = near;
        onlineVehicleId = id;
      }
      // Voxels chip off online targets only when they are destroyed; see the
      // wreck transitions in applyJeeps/applyEmplacements. No per-hit chips.
    }

    if (hitRemoteId) {
      this.hitMarkerTimer = 0.25;
      this.sounds.hitMarker();
      if (hitRemoteHeadshot) this.sounds.headshot();
      // No flying chips on a wound: only a deadly hit throws voxels
      // (spawnDeathVoxels on playerDied).
    }

    // Send shoot event to network server with hit candidate
    if (this.networkClient && this.networkClient.isConnected()) {
      this.networkClient.sendShoot(
        { x: cameraPos.x, y: cameraPos.y, z: cameraPos.z },
        { x: dir.x, y: dir.y, z: dir.z },
        hitRemoteId ? { targetId: hitRemoteId, isHeadshot: hitRemoteHeadshot } : undefined,
        // No fresh measurement means no rewind claim; the server clamps whatever
        // it gets, so a stale number would only over-rewind the target.
        this.latency.read(Date.now()),
        this.equipment,
      );
    }

    if (hitBot) {
      // Shared damage model + range falloff, so the offline bot match hits for
      // exactly what the server would deal for the same shot.
      // A fresh spawn is shielded, as on the server and on the grenade path:
      // the round still stops and the hit marker shows, but the body takes
      // nothing and no wound effect plays.
      const shielded = hitBot.spawnProtectedUntil > Date.now() || (hitBot.carryingFlag && hitBot.carrierEscapeUntil > this.localTime);
      const damage = shielded ? 0 : this.absorbJeepDamage(hitBot, weaponDamage(weapon, hitBotHeadshot, closestTargetDist));
      hitBot.hp -= damage;
      hitBot.lastDamageTime = Date.now();
      hitBot.flinchTimer = 0.22;
      this.hitMarkerTimer = 0.25;
      this.sounds.hitMarker();
      if (hitBotHeadshot) this.sounds.headshot();

      if (hitBot.hp > 0) {
        const wounded = hitBot.hp < hitBot.maxHp * BOT_WOUNDED_HP_FRACTION;
        const hitCallout = wounded ? '🔥 HEAVY DAMAGE! FALLING BACK!' : '⚡ UNDER HOSTILE ATTACK!';
        this.addRadioMessage(hitBot.name, hitCallout, hitBot.team, hitBot);
        this.updateBotNameTag(hitBot, wounded ? '🏃 TACTICAL RETREAT' : '🎯 ENGAGING PLAYER', '#ff4444');
      }

      if (hitBot.hp <= 0) {
        hitBot.isDead = true;
        // A gunner killed in its nest gives the seat up, or the gun stays crewed
        // by a dead body and the respawned bot snaps back into it from base.
        if (hitBot.nestId) this.releaseBotNest(hitBot, false);
        this.createImpactSparks(actualImpactPoint);
        this.spawnDeathVoxels(hitBot.mesh, hitBot.position);
        this.ragdolls.spawn(hitBot.mesh, hitBot.position, hitBot.mesh.rotation.y);
        hitBot.mesh.visible = false;
        hitBot.respawnTimer = DEFAULT_RESPAWN_SECONDS;

        // Drop flag if bot was carrying it so it reappears on the ground
        if (hitBot.carryingFlag) {
          const carriedFlag = hitBot.team === 'blue' ? this.redFlag : this.blueFlag;
          if (carriedFlag) {
            carriedFlag.carrier = null;
            carriedFlag.isDropped = true;
            carriedFlag.dropTimer = 30;
            const dropY = this.world.getGroundHeight(hitBot.position.x, hitBot.position.z);
            carriedFlag.currentPos.set(hitBot.position.x, dropY, hitBot.position.z);
            carriedFlag.mesh.position.copy(carriedFlag.currentPos);
            carriedFlag.mesh.visible = true; // Dropped flag appears on ground!
            this.showMessage(`🚩 ${carriedFlag.team.toUpperCase()} flag was dropped by ${hitBot.name}!`);
          }
          hitBot.carryingFlag = false;
        }

        this.bumpLocalStat('you', 'kills');
        this.bumpLocalStat(hitBot.name, 'deaths');
        if (this.playerTeam === 'blue') this.blueKills++; else this.redKills++;
        this.sounds.killSound();
        this.showMessage(`🎯 You killed ${hitBot.name} ${hitBotHeadshot ? '(HEADSHOT!)' : ''}`);
      }
    } else if (hit && closestTargetDist >= voxelDist - 0.2) {
      // Hit a voxel in the world
      const voxel = this.world.getVoxel(hit.voxelPos.x, hit.voxelPos.y, hit.voxelPos.z);
      if (voxel && this.gameMode !== 'online') {
        const result = this.world.damageVoxel(hit.voxelPos.x, hit.voxelPos.y, hit.voxelPos.z, VOXEL_SHOT_DAMAGE);
        if (result.destroyed) {
          this.soundAt(hit.voxelPos, (distance, pan) => this.sounds.pickaxeHit(distance, pan));
        }
      }
      this.createImpactSparks(actualImpactPoint, hit.normal);
    }

    // Update camera and weapon model world matrices to ensure pinpoint locator accuracy
    this.player.camera.updateMatrixWorld(true);
    this.syncWeaponCamera();
    if (this.currentWeaponModel) this.currentWeaponModel.updateMatrixWorld(true);

    let barrelMuzzlePos = new THREE.Vector3();
    let receiverPos = new THREE.Vector3();
    const muzzleObj = this.currentWeaponModel?.getObjectByName('barrelMuzzle');
    const ejectionObj = this.currentWeaponModel?.getObjectByName('ejectionPort');

    if (muzzleObj) {
      muzzleObj.getWorldPosition(barrelMuzzlePos);
    } else {
      barrelMuzzlePos.copy(cameraPos).addScaledVector(dir, 0.4);
    }

    if (ejectionObj) {
      ejectionObj.getWorldPosition(receiverPos);
    } else {
      const right = this.player.getRight();
      receiverPos.copy(this.player.camera.position).addScaledVector(right, 0.25).addScaledVector(dir, 0.15);
    }

    // Long-distance luminous tracer & muzzle visuals
    const bulletSpeed = this.equipment === 'rifle' ? 300 : 230;
    const tracerDir = actualImpactPoint.clone().sub(barrelMuzzlePos).normalize();
    const tracerDist = barrelMuzzlePos.distanceTo(actualImpactPoint);

    this.createMuzzleFlash(barrelMuzzlePos, dir.clone());
    this.createBulletTracer(barrelMuzzlePos, tracerDir, tracerDist, bulletSpeed);
    this.createBulletShell(receiverPos, dir.clone());
  }

  private usePickaxe(now: number): void {
    if (now - this.lastActionTime < 0.3) return;
    this.lastActionTime = now;
    
    const dir = this.player.getAimDirection();
    const origin = this.player.camera.position.clone();
    const hit = this.world.raycast(origin, dir, 5);
    
    if (hit) {
      if (this.gameMode === 'online') {
        this.networkClient?.sendUseTool('pickaxe', { x: hit.voxelPos.x, y: hit.voxelPos.y, z: hit.voxelPos.z });
      } else {
        // The dug cell itself is silent — no chip for the block the pickaxe
        // took — but anything it was holding up has lost its support and falls,
        // with debris, exactly as the server collapses it.
        this.debrisMode = 'none';
        const original = this.world.getVoxel(hit.voxelPos.x, hit.voxelPos.y, hit.voxelPos.z);
        const result = this.world.damageVoxel(
          hit.voxelPos.x, hit.voxelPos.y, hit.voxelPos.z, 3, false,
        );
        this.debrisMode = 'fall';
        if (result.destroyed) {
          this.world.collapseDisconnected(hit.voxelPos.x, hit.voxelPos.y, hit.voxelPos.z);
          // Only natural terrain is bankable offline. A recovered build block
          // returns to the free stack, so placing and recovering one cannot
          // turn a respawn grant into team stock without mining.
          if (original?.type === VOXEL_BUILT) this.inventory++;
          else this.depositable++;
          this.sounds.pickaxeHit();
        }
      }
    }
  }

  private useSpade(now: number): void {
    if (now - this.lastActionTime < 0.3) return;
    this.lastActionTime = now;
    
    const dir = this.player.getAimDirection();
    const origin = this.player.camera.position.clone();
    const hit = this.world.raycast(origin, dir, 5);
    
    if (hit) {
      // Dig trench: remove target voxel and the one below it (2 tiles)
      const vx = hit.voxelPos.x;
      const vy = hit.voxelPos.y;
      const vz = hit.voxelPos.z;
      
      if (this.gameMode === 'online') {
        this.networkClient?.sendUseTool('spade', { x: vx, y: vy, z: vz });
        return;
      }

      // Dig the target voxel (and the one below for the trench). The two dug
      // cells draw no debris; what the dig unsupported comes down afterwards.
      // The spade is the trenching tool only: unlike the pickaxe it yields no
      // blocks (TOOLS.spade.harvests is false on the server for the same reason).
      this.debrisMode = 'none';
      const result1 = this.world.damageVoxel(vx, vy, vz, 3, false);
      
      // Destroy voxel below for trench effect
      const result2 = this.world.damageVoxel(vx, vy - 1, vz, 3, false);
      this.debrisMode = 'fall';
      
      if (result1.destroyed) this.world.collapseDisconnected(vx, vy, vz);
      if (result2.destroyed) this.world.collapseDisconnected(vx, vy - 1, vz);
      
      this.sounds.spadeHit();
    }
  }

  // Check if a 1x1x1 voxel bounding box intersects any living entity (player or bots)
  public doesVoxelIntersectAnyEntity(x: number, y: number, z: number, ignoreBot?: Bot): boolean {
    const vMinX = x - 0.5;
    const vMaxX = x + 0.5;
    const vMinY = y - 0.5;
    const vMaxY = y + 0.5;
    const vMinZ = z - 0.5;
    const vMaxZ = z + 0.5;

    // Check local player
    if (!this.player.isDead) {
      const pr = 0.45;
      const ph = this.player.currentHeight;
      const px = this.player.position.x;
      const py = this.player.position.y;
      const pz = this.player.position.z;

      if (
        px + pr > vMinX && px - pr < vMaxX &&
        py + ph > vMinY && py < vMaxY &&
        pz + pr > vMinZ && pz - pr < vMaxZ
      ) {
        return true;
      }
    }

    // Check all bots
    for (const b of this.bots) {
      if (b.hp <= 0 || b === ignoreBot) continue;
      const br = 0.48;
      const bh = 1.95;
      const bx = b.position.x;
      const by = b.position.y;
      const bz = b.position.z;

      if (
        bx + br > vMinX && bx - br < vMaxX &&
        by + bh > vMinY && by < vMaxY &&
        bz + br > vMinZ && bz - br < vMaxZ
      ) {
        return true;
      }
    }

    return false;
  }

  // Combined validity check: world support + non-solid + zero entity clipping
  public canPlaceBlock(x: number, y: number, z: number, ignoreBot?: Bot): boolean {
    if (!this.world.canBuild(x, y, z)) return false;
    if (this.doesVoxelIntersectAnyEntity(x, y, z, ignoreBot)) return false;
    return true;
  }

  /**
   * Queue a build plan course by course. `canPlaceBlock` refuses a cell with
   * nothing solid under it, which is exactly what a parapet's shoulder course
   * is: its base course is still in the queue, not in the world. A cell that
   * stands on a cell already queued only has to be free — the body lays the
   * plan in order and the placement itself re-checks support once the base is
   * down — so the notch between the shoulders is actually built instead of
   * collapsing into a flat three-block wall.
   */
  private queueBotBuildPlan(
    bot: Bot,
    plan: Array<{ x: number; y: number; z: number }>,
  ): Array<{ x: number; y: number; z: number }> {
    const queued: Array<{ x: number; y: number; z: number }> = [];
    for (const cell of plan) {
      const onQueuedCell = queued.some((below) =>
        below.x === cell.x && below.z === cell.z && below.y === cell.y - 1);
      const placeable = onQueuedCell
        ? this.cellFreeForPlan(cell.x, cell.y, cell.z, bot)
        : this.canPlaceBlock(cell.x, cell.y, cell.z, bot);
      if (placeable) queued.push(cell);
    }
    return queued;
  }

  /** A cell a plan may fill ignoring support: the block will stand on one this
   *  body is about to lay. Build height, occupied cells and bodies still count. */
  private cellFreeForPlan(x: number, y: number, z: number, ignoreBot: Bot): boolean {
    if (y > GROUND_LEVEL + MAX_BUILD_UP) return false;
    if (this.world.isSolid(x, y, z)) return false;
    return !this.doesVoxelIntersectAnyEntity(x, y, z, ignoreBot);
  }

  /** The jeep hitbox for a walking body. Online the server's snapshots live in
   *  `jeeps`; offline this client owns `localJeeps`. Both are tested, and a
   *  wreck keeps the same footprint until it is towed away. `rider` names a bot
   *  whose own seat is ignored — a seated bot is pinned to that jeep. */
  private infantryBlockedByVehicle(x: number, z: number, y: number, rider?: string): boolean {
    for (const { state } of this.jeeps.values()) {
      if (rider && (state.driverId === rider || state.passengerId === rider)) continue;
      if (vehicleBlocksStep(x, z, y, state)) return true;
    }
    for (const jeep of this.localJeeps) {
      if (rider && (jeep.driverId === rider || jeep.passengerId === rider)) continue;
      if (vehicleBlocksStep(x, z, y, jeep)) return true;
    }
    return false;
  }

  // 3D Voxel Collision check for bot movement cylinder
  private checkBotVoxelCollision(x: number, y: number, z: number, botName?: string, radius = 0.38): boolean {
    const yChecks = [
      y + 0.45, // Shin/lower body - strictly above the floor voxel
      y + 1.05, // Torso
      y + 1.65  // Head/upper body
    ];

    const offsets = [
      [0, 0],
      [radius, 0],
      [-radius, 0],
      [0, radius],
      [0, -radius],
      [radius * 0.707, radius * 0.707],
      [-radius * 0.707, radius * 0.707],
      [radius * 0.707, -radius * 0.707],
      [-radius * 0.707, -radius * 0.707],
    ];

    for (const cy of yChecks) {
      const vy = Math.round(cy);
      for (const [ox, oz] of offsets) {
        const vx = Math.round(x + ox);
        const vz = Math.round(z + oz);
        if (this.world.isSolid(vx, vy, vz)) {
          return true;
        }
      }
    }
    // Vehicles are solid to a walking bot, wreck or not: the player's jeep
    // hitbox minus the bot's own seat, over the same two jeep lists.
    if (this.infantryBlockedByVehicle(x, z, y, botName)) return true;
    // A placed build is solid to a walking bot too: the server's blockedBy keeps
    // every footprint clear, so an offline bot routes around a structure instead
    // of walking into it — into a manned nest's pad above all. A bot a build was
    // dropped around may still walk out of it rather than freeze in place.
    const mover = botName ? this.bots.find(candidate => candidate.name === botName) : undefined;
    for (const emplacement of this.localEmplacements) {
      if (!buildBlocksStep(x, z, emplacement)) continue;
      if (mover && buildBlocksStep(mover.position.x, mover.position.z, emplacement)) continue;
      return true;
    }
    return false;
  }

  // Smooth unclip / de-penetration routine: ensures bots never remain embedded in solid voxels
  private resolveBotVoxelPenetration(bot: Bot): void {
    const radius = 0.38;
    const yLevels = [bot.position.y + 0.45, bot.position.y + 1.05, bot.position.y + 1.65];
    let adjusted = false;

    for (const cy of yLevels) {
      const vy = Math.round(cy);
      const centerVx = Math.round(bot.position.x);
      const centerVz = Math.round(bot.position.z);

      // If bot center is inside a solid block, push out to nearest border
      if (this.world.isSolid(centerVx, vy, centerVz)) {
        const voxelCenterX = centerVx;
        const voxelCenterZ = centerVz;
        let pushX = bot.position.x - voxelCenterX;
        let pushZ = bot.position.z - voxelCenterZ;
        if (Math.abs(pushX) < 0.001 && Math.abs(pushZ) < 0.001) {
          pushX = 0.5;
          pushZ = 0.5;
        }
        const pushLen = Math.hypot(pushX, pushZ) || 0.001;
        const targetDist = 0.5 + radius + 0.02;
        bot.position.x = voxelCenterX + (pushX / pushLen) * targetDist;
        bot.position.z = voxelCenterZ + (pushZ / pushLen) * targetDist;
        adjusted = true;
        break;
      }

      // Check all 8 neighboring voxels at this height level
      for (let dx = -1; dx <= 1; dx++) {
        for (let dz = -1; dz <= 1; dz++) {
          if (dx === 0 && dz === 0) continue;
          const vx = centerVx + dx;
          const vz = centerVz + dz;
          if (this.world.isSolid(vx, vy, vz)) {
            // Find closest point on voxel AABB [vx - 0.5, vx + 0.5] x [vz - 0.5, vz + 0.5]
            const closestX = Math.max(vx - 0.5, Math.min(bot.position.x, vx + 0.5));
            const closestZ = Math.max(vz - 0.5, Math.min(bot.position.z, vz + 0.5));
            const distX = bot.position.x - closestX;
            const distZ = bot.position.z - closestZ;
            const dist = Math.hypot(distX, distZ);

            if (dist < radius) {
              const overlap = radius - dist + 0.01;
              if (dist > 0.001) {
                bot.position.x += (distX / dist) * overlap;
                bot.position.z += (distZ / dist) * overlap;
              } else {
                bot.position.x += dx * 0.12;
                bot.position.z += dz * 0.12;
              }
              adjusted = true;
            }
          }
        }
      }
    }

    if (adjusted && bot.grounded) {
      bot.position.y = this.world.getGroundHeightBelow(bot.position.x, bot.position.y, bot.position.z);
    }
  }

  private tryBuild(): void {
    if (this.inventory + this.depositable <= 0) {
      this.buildHint('You have no blocks — mine some first (4)');
      return;
    }

    const dir = this.player.getAimDirection();
    const origin = this.player.camera.position.clone();
    const hit = this.world.raycast(origin, dir, 6);

    if (!hit) {
      this.buildHint('Aim at a block or the ground to build against');
      return;
    }
    const px = hit.voxelPos.x + Math.round(hit.normal.x);
    const py = hit.voxelPos.y + Math.round(hit.normal.y);
    const pz = hit.voxelPos.z + Math.round(hit.normal.z);

    if (this.gameMode === 'online') {
      if (isWorkshopProtectedCell(px, pz)) {
        this.buildHint('That is the workshop pad');
      } else if (this.world.isSolid(px, py, pz)) {
        this.buildHint('That spot is already filled');
      } else if (!this.canPlaceBlock(px, py, pz)) {
        this.buildHint('It must touch a block or the ground, with room for a body');
      } else {
        this.networkClient?.sendBuild({ x: px, y: py, z: pz });
      }
      return;
    }
    if (!this.world.isSolid(px, py, pz) && this.canPlaceBlock(px, py, pz)) {
      this.world.setVoxel(px, py, pz, VOXEL_BUILT, VOXEL_MAX_DURABILITY);
      // Spend the free build stack first, then bankable mined stock.
      if (this.inventory > 0) this.inventory--;
      else this.depositable--;
      this.sounds.buildPlace();

      // Add instant visual feedback - flash the placed block
      this.createBlockPlacementEffect(px, py, pz);
    } else {
      this.buildHint('It must touch a block or the ground, with room for a body');
    }
  }

  private createBlockPlacementEffect(x: number, y: number, z: number): void {
    // Create a quick flash effect at the placement location (voxels centered at x, y, z)
    const flashGeo = new THREE.BoxGeometry(VOXEL_SIZE * 1.05, VOXEL_SIZE * 1.05, VOXEL_SIZE * 1.05);
    const flashMat = new THREE.MeshBasicMaterial({ color: 0x88ff88, transparent: true, opacity: 0.7 });
    const flashMesh = new THREE.Mesh(flashGeo, flashMat);
    flashMesh.position.set(x, y, z);
    this.scene.add(flashMesh);
    
    // Animate the flash fading out
    const fadeOut = () => {
      flashMat.opacity -= 0.15;
      if (flashMat.opacity > 0) {
        requestAnimationFrame(fadeOut);
      } else {
        this.scene.remove(flashMesh);
        flashGeo.dispose();
        flashMat.dispose();
      }
    };
    requestAnimationFrame(fadeOut);
  }

  /** Burst at a vehicle's hull and remember when, so the same hit cannot burst
   *  twice: an attributed `jeepDamaged` arrives just before the snapshot whose
   *  lower HP the crew also reacts to. */
  private burstHullSparks(vehicleId: string, position: Position): void {
    const now = Date.now();
    if (this.hullBurstGuards.size > 64) {
      const cutoff = now - 10_000;
      for (const [id, at] of this.hullBurstGuards) {
        if (at < cutoff) this.hullBurstGuards.delete(id);
      }
    }
    this.hullBurstGuards.set(vehicleId, now);
    this.createImpactSparks(new THREE.Vector3(position.x, position.y + 1.2, position.z));
  }

  /** Crew hull feedback from the vehicle snapshot alone. Online, a cannon or
   *  mortar burst and enemy bot fire take HP without a `jeepDamaged` event, so
   *  the drop in the snapshot the crew already receives is the only cue. A
   *  jeep already reads correctly through the attributed path and its blast
   *  effects, so this reacts for the seated tank only. */
  private noteCrewHullDrop(vehicleId: string, priorHp: number | undefined, state: JeepSnapshot): void {
    if (this.gameMode !== 'online' || state.kind !== 'tank') return;
    if (vehicleId !== this.drivingJeepId && vehicleId !== this.ridingJeepId) return;
    // A first snapshot (just boarded) has no baseline, and a wreck has its own
    // explosion and smoke.
    if (priorHp === undefined || !(priorHp > 0) || state.hp >= priorHp || state.wreck) return;
    if (Date.now() - (this.hullBurstGuards.get(vehicleId) ?? 0) < 250) return;
    this.burstHullSparks(vehicleId, state.position);
  }

  /** Mark where a round landed: a bright flash, a ring on the surface and a few
   *  debris chips. Big enough to read a spraying nest at range. */
  private createImpactSparks(position: THREE.Vector3, normal?: THREE.Vector3): void {
    const surface = normal ? normal.clone().normalize() : new THREE.Vector3(0, 1, 0);

    // A dust puff makes a strike legible at 50-90 m, where a spark is a pixel.
    // Both are cube families, and the flash sits just off the surface.
    const centre = position.clone().addScaledVector(surface, 0.06);

    // Maps local +Z to the surface normal, so the local XY plane lies on the
    // surface. The mark is written as eight small cubes in that plane.
    const ringQuaternion = new THREE.Quaternion().setFromUnitVectors(EFFECT_FORWARD, surface);

    const chips: ImpactBurst['chips'] = [];
    for (let i = 0; i < 4; i++) {
      const velocity = surface.clone().multiplyScalar(1.5 + Math.random() * 2)
        .add(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(5));
      chips.push({ position: position.clone(), velocity, angle: 0 });
    }

    this.impactBursts.push({ position: centre, surface, ringQuaternion, chips, life: 0, maxLife: 1.0 });
    // A long firefight must not grow the effect list without bound.
    while (this.impactBursts.length > MAX_IMPACT_BURSTS) this.impactBursts.shift();
  }

  /** Tiny voxels fly off a destroyed vehicle or structure. Purely visual:
   *  the picked parts are hidden to read as broken armour or masonry, and
   *  small debris chips fall with the shared debris physics. Damage never
   *  reads it. Living bodies never lose voxels on a wound; see
   *  spawnDeathVoxels. */
  private spawnHitVoxels(
    mesh: THREE.Group,
    hitPoint: THREE.Vector3,
    shotDir: THREE.Vector3,
    kind: HitVoxelKind,
  ): void {
    const picks = pickHitVoxels(mesh, hitPoint, shotDir, kind);
    if (picks.length === 0) return;
    const dirLength = Math.hypot(shotDir.x, shotDir.y, shotDir.z);
    const hasDir = dirLength > 1e-6;
    const dx = hasDir ? shotDir.x / dirLength : 0;
    const dz = hasDir ? shotDir.z / dirLength : 0;
    const isHole = kind === 'rifleBody';
    for (const pick of picks) {
      // Hide the original voxel so the body reads as losing that part.
      pick.object.visible = false;
      const size = hitVoxelSize(kind);
      const groundTop = this.groundAt(pick.x, pick.z);
      let vx: number;
      let vy: number;
      let vz: number;
      if (isHole) {
        // A rifle hole throws its chips through and away along the bullet line.
        const speed = 3.5 + Math.random() * 3.5;
        vx = dx * speed + (Math.random() - 0.5) * 2.2;
        vy = 1.8 + Math.random() * 2.6;
        vz = dz * speed + (Math.random() - 0.5) * 2.2;
      } else {
        // A burst throws chips out of the surface, drifting along the shot.
        const ox = pick.x - hitPoint.x;
        const oy = pick.y - hitPoint.y;
        const oz = pick.z - hitPoint.z;
        const length = Math.hypot(ox, oy, oz) || 1;
        const away = 1.4 + Math.random() * 1.8;
        vx = dx * 2.2 + (ox / length) * away + (Math.random() - 0.5) * 1.6;
        vy = 1.5 + Math.random() * 2.2 + Math.max(0, oy / length) * 1.4;
        vz = dz * 2.2 + (oz / length) * away + (Math.random() - 0.5) * 1.6;
      }
      this.voxelDebris.spawnChunk(pick.x, pick.y, pick.z, pick.color, size, vx, vy, vz, groundTop);
    }
  }

  /** Voxels fly off a body only when it dies: a burst around the torso and
   *  one around the legs hide the picked parts (the corpse clone copies the
   *  holes) and throw matching debris chips outward. Purely visual. */
  private spawnDeathVoxels(mesh: THREE.Group, position: THREE.Vector3): void {
    // A remote death arrives after the dead state has hidden the living mesh.
    // Pick its parts with the root shown, then put the root back as it was:
    // the caller hides the body, and the corpse clone copies the hidden parts
    // as its holes. The second pick skips parts the first one hid.
    const wasVisible = mesh.visible;
    mesh.visible = true;
    try {
      const zero = new THREE.Vector3();
      for (const height of [1.1, 0.45]) {
        const centre = new THREE.Vector3(position.x, position.y + height, position.z);
        for (const pick of pickHitVoxels(mesh, centre, zero, 'body')) {
          pick.object.visible = false;
          const size = hitVoxelSize('body');
          const groundTop = this.groundAt(pick.x, pick.z);
          const ox = pick.x - position.x;
          const oz = pick.z - position.z;
          const length = Math.hypot(ox, oz) || 1;
          const away = 1.8 + Math.random() * 2.2;
          const vx = (ox / length) * away + (Math.random() - 0.5) * 1.6;
          const vy = 2.2 + Math.random() * 2.6;
          const vz = (oz / length) * away + (Math.random() - 0.5) * 1.6;
          this.voxelDebris.spawnChunk(pick.x, pick.y, pick.z, pick.color, size, vx, vy, vz, groundTop);
        }
      }
    } finally {
      mesh.visible = wasVisible;
    }
  }

  /** Restore parts hidden by a death burst (call on respawn). */
  private restoreHitVoxelParts(mesh: THREE.Group): void {
    for (const { object } of collectPartEntries(mesh)) {
      object.visible = true;
    }
  }

  /** One writer per family, created the first time that family draws: an idle
   *  scene carries no effect batch and no effect draw call at all. */
  private effectWriter(family: EffectFamily): EffectWriter {
    let writer = this.effectWriters.get(family);
    if (!writer) {
      const { geometry, material } = EFFECT_FAMILIES[family]();
      writer = new EffectWriter(createEffectBatch(this.scene, geometry, material));
      this.effectWriters.set(family, writer);
    }
    return writer;
  }

  /**
   * Write every live effect into its family's instances for this frame: one
   * transform, one colour and one alpha per particle, batched by family. A
   * firefight is a handful of draw calls here, not one per spark.
   */
  private renderEffects(): void {
    for (const writer of this.effectWriters.values()) writer.reset();

    for (const tracer of this.bulletTracers) {
      this.effectWriter('tracer').push(tracer.position, tracer.quaternion, EFFECT_ONE, 0xffea00, 0.95);
    }

    for (const flash of this.muzzleFlashes) {
      for (const part of flash.parts) {
        this.effectWriter(part.family).push(part.position, part.quaternion, part.scale, part.color, part.opacity);
      }
      // A spark never rotates: write its identity transform straight into the
      // instance buffer instead of composing a matrix per bit.
      for (let s = 0; s < flash.sparkCount; s++) {
        this.effectWriter('spark').pushFlat(flash.sparks[s].position, 0xffdd44, 0.95);
      }
    }

    for (const burst of this.impactBursts) {
      const t = Math.min(1, burst.life / burst.maxLife);
      this.effectWriter('impactFlash')
        .push(burst.position, EFFECT_NO_ROTATION, EFFECT_SCALE.setScalar(1 + t * 2.2), 0xfff1a8, Math.max(0, 0.95 * (1 - t * 2.2)));
      this.effectWriter('impactFlash')
        .push(burst.position, EFFECT_NO_ROTATION, EFFECT_SCALE.setScalar(1 + t * 2.8), 0xd8cdb4, Math.max(0, 0.5 * (1 - t)));
      // Voxel impact mark: eight small cubes expanding in a ring on the surface.
      const markWriter = this.effectWriter('impactRing');
      const markRadius = 0.36 * (1 + t * 2.6);
      const markSize = 0.11 + t * 0.05;
      const markOpacity = Math.max(0, 0.75 * (1 - t));
      IMPACT_MARK_RIGHT.set(1, 0, 0).applyQuaternion(burst.ringQuaternion);
      IMPACT_MARK_UP.set(0, 1, 0).applyQuaternion(burst.ringQuaternion);
      for (let d = 0; d < IMPACT_MARK_DIRECTIONS.length; d++) {
        const [dx, dy] = IMPACT_MARK_DIRECTIONS[d];
        IMPACT_MARK_POS.copy(burst.position)
          .addScaledVector(IMPACT_MARK_RIGHT, dx * markRadius)
          .addScaledVector(IMPACT_MARK_UP, dy * markRadius);
        markWriter.push(IMPACT_MARK_POS, burst.ringQuaternion, EFFECT_SCALE.setScalar(markSize), 0xffc44d, markOpacity);
      }
      const chipOpacity = Math.max(0, 0.95 * (1 - t));
      for (const chip of burst.chips) {
        // The tumble is a rotation about X only; axis-angle skips the Euler
        // conversion every chip paid on every frame.
        EFFECT_SPIN.setFromAxisAngle(EFFECT_X_AXIS, chip.angle);
        this.effectWriter('impactChip').push(chip.position, EFFECT_SPIN, EFFECT_ONE, 0xffdd77, chipOpacity);
      }
    }

    for (const shell of this.bulletShells) {
      const fade = shell.life > shell.maxLife - 0.6 ? Math.max(0, (shell.maxLife - shell.life) / 0.6) : 1;
      this.effectWriter('shell').push(shell.position, shell.quaternion, EFFECT_ONE, 0xffffff, fade);
    }

    for (const firework of this.captureFireworks) {
      const fade = firework.life > firework.maxLife - 0.5 ? Math.max(0, (firework.maxLife - firework.life) / 0.5) : 1;
      this.effectWriter('firework').push(firework.position, firework.quaternion, EFFECT_ONE, firework.color, fade);
    }

    for (const writer of this.effectWriters.values()) writer.finish();
  }

  /** Another body's step: pan it left/right and fade it with distance from
   *  the listener. A frame without a position (an older server) still plays
   *  centred at the volume it sent. */
  private playRemoteFootstep(msg: any): void {
    let pan = 0;
    let gain = 1;
    const pos = msg?.position;
    if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.z)) {
      const at = this.soundsAt(pos);
      gain = distanceGain(at.distance, FOOTSTEP_AUDIBLE_RANGE);
      if (gain <= 0.02) return;
      pan = at.pan;
    }
    const volume = Math.max(0, Math.min(1, Number(msg?.volume ?? 0.3))) * gain;
    const pitch = Number.isFinite(msg?.pitch) ? msg.pitch : 1;
    this.sounds.playFootstepRemote(volume, pitch, pan);
  }

  /** Own footsteps: the server only broadcasts other bodies' steps and an
   *  offline match has no server, so without this the local walk is silent. */
  private updateLocalFootsteps(dt: number): void {
    this.localFootstepTimer = Math.max(0, this.localFootstepTimer - dt);
    if (this.player.isDead || this.isSpectating || this.drivingJeepId || this.ridingJeepId || this.mountedEmplacementId) return;
    if (!this.player.isGrounded) return;
    if (Math.hypot(this.player.velocity.x, this.player.velocity.z) < 0.8) return;
    if (this.localFootstepTimer > 0) return;
    // Same cadence as the server's broadcast steps, set a little quieter in
    // first person so your own boots sit under gunfire and nearby enemies.
    const profile = footstepProfile(this.player.isCrouching, this.player.isSprinting);
    const stance = footstepStance(this.player.isCrouching, this.player.isSprinting);
    this.localFootstepTimer = profile.interval;
    this.sounds.playFootstepRemote(LOCAL_FOOTSTEP_VOLUME[stance], 0.9 + Math.random() * 0.2, 0);
  }

  /** Offline bots' boots: the same walk cadence as the server's bots, panned
   *  and faded near the listener so a bot match is not a silent movie. */
  private updateLocalBotFootsteps(dt: number): void {
    const listener = this.player.position;
    for (const bot of this.bots) {
      bot.footstepTimer = Math.max(0, bot.footstepTimer - dt);
      if (bot.isDead || !bot.grounded || !bot.mesh.visible) continue;
      if (Math.hypot(bot.velocity.x, bot.velocity.z) < 0.8) continue;
      if (bot.footstepTimer > 0) continue;
      const dx = bot.position.x - listener.x;
      const dz = bot.position.z - listener.z;
      if (Math.hypot(dx, dz) > FOOTSTEP_AUDIBLE_RANGE) continue;
      const profile = footstepProfile(bot.isCrouching, false);
      bot.footstepTimer = profile.interval;
      this.playRemoteFootstep({
        position: bot.position,
        volume: profile.volume,
        pitch: 0.9 + Math.random() * 0.2,
      });
    }
  }

  private startReload(): void {
    if (this.player.isDead || this.isSpectating) return;
    const weapon = this.weapons[this.equipment];
    if (!weapon || weapon.magazineSize === 0 || weapon.isReloading || weapon.currentAmmo === weapon.magazineSize) return;
    // The pouch is empty: no reload is possible until magazines are bought at
    // the bench. Dev Mode runs the server's ammo economy; a Bot Match keeps
    // unlimited practice ammo.
    if ((this.gameMode === 'online' || this.devMode) && this.ammoReserve <= 0) {
      const meters = this.benchMeters();
      this.showMessage(
        `Out of ammo — resupply at your bench${meters === null ? '' : ` (${Math.round(meters)} m away)`} · press B there`,
      );
      return;
    }
    // A reload lowers the sights: staying zoomed hides the weapon dip and
    // leaves the player scoped while the gun is out of action.
    this.setAiming(false);
    weapon.isReloading = true;
    weapon.reloadStartTime = performance.now() / 1000;
    this.isReloadAnimating = true;
    this.reloadAnimationTime = 0;
    // Online, the server starts its reload half a round trip after this click.
    // Stretch the local clock by that much so the HUD does not finish early.
    const connected = !!(this.networkClient && this.networkClient.isConnected());
    const halfRttSeconds = connected ? Math.min(Math.max(0, this.latency?.read?.(Date.now()) ?? 0) / 2000, 0.25) : 0;
    this.reloadAnimationDuration = weapon.reloadTime + halfRttSeconds;
    this.sounds.reload();
    if (connected) {
      this.networkClient!.sendReload();
    }
  }

  /** Complete a reload from what the pouch can pay for. Online and Dev Mode
   *  spend the pouch (a partial pouch leaves the magazine short); a Bot Match
   *  keeps unlimited practice ammo. */
  private finishReload(weapon: Weapon): void {
    const needed = weapon.magazineSize - weapon.currentAmmo;
    const usesPouch = this.gameMode === 'online' || this.devMode;
    const loaded = usesPouch ? Math.min(needed, this.ammoReserve) : needed;
    weapon.currentAmmo += loaded;
    if (usesPouch) this.ammoReserve = Math.max(0, this.ammoReserve - loaded);
    if (this.devMode) this.storeLocalPouch();
    weapon.isReloading = false;
  }

  /** A fresh life's pouches for a local Dev Mode match, mirroring the server's
   *  `applyWeaponLoadout`: every gun gets its magazine times its reserve
   *  magazines (30 rounds for a rifle, 60 for an SMG), and the gun in hand
   *  shows its own. */
  private refillLocalPouch(): void {
    for (const gun of ['rifle', 'smg'] as const) {
      const stats = gunStats(gun);
      this.localPouches[gun] = stats ? stats.magazineSize * stats.reserveMagazines : 0;
    }
    this.ammoReserve = this.equipment === 'rifle' || this.equipment === 'smg'
      ? this.localPouches[this.equipment]
      : 0;
  }

  /** A shot's flash: a brief bright block cluster plus flying sparks.
   *
   *  The flash casts no light. A point light is fragment-shader uniforms in
   *  every lit material, and the scene already has two full-scene lights (sky
   *  fill and sun). A firefight spawns dozens of these 70 ms pops a second, so
   *  the old shared muzzle light had to be moved and faded every frame and
   *  still cost every lit pixel a point-light loop for no visible gain beyond
   *  the bright emissive blocks drawn here. The flash list stays capped so a
   *  stalled loop cannot pile up parts either. */
  private createMuzzleFlash(position: THREE.Vector3, direction: THREE.Vector3): void {
    while (this.muzzleFlashes.length >= MAX_MUZZLE_FLASHES) {
      const retired = this.muzzleFlashes.shift();
      if (retired) this.muzzleFlashPool.release(retired);
    }

    // The flash used to be a group of meshes turned to face the shot. Its parts
    // are fixed relative to that group, so they are wound once here into world
    // transforms and every frame after this only writes instances. The pool owns
    // those vectors: spawning a shot reuses them instead of allocating garbage.
    const sparkCount = 4 + Math.floor(Math.random() * 3);
    this.muzzleFlashes.push(
      this.muzzleFlashPool.spawn(position, direction, sparkCount, MUZZLE_FLASH_SECONDS),
    );
    this.muzzleFlashPool.trimSparks(this.muzzleFlashes);
  }

  private createBulletTracer(origin: THREE.Vector3, direction: THREE.Vector3, maxDistance: number = 350, speed: number = 280, sparkAtEnd = true): void {
    // High-visibility luminous tracer projectile: a bar aimed down the shot.
    // The bar's long axis is +Z, the axis `lookAt` used to point at the target.
    const quaternion = new THREE.Quaternion().setFromUnitVectors(EFFECT_FORWARD, direction.clone().normalize());

    // The endpoint is where the round lands, so it must not be padded out to a
    // minimum: a wall two metres away would otherwise get its spark 8 m on.
    const clampedDist = Math.max(0.5, Math.min(350, maxDistance));
    const velocity = direction.clone().multiplyScalar(speed);
    const maxLife = clampedDist / speed;

    // Tracers outlive the shot that made them, so a sustained firefight can
    // have more in the air than the frame should pay for; the oldest goes.
    pushRetiringOldest(this.bulletTracers, {
      position: origin.clone(),
      quaternion,
      velocity,
      life: 0,
      maxLife,
      hasWhizzed: false,
      hasImpacted: false,
      sparkAtEnd,
      targetDistance: maxDistance,
      startPos: origin.clone()
    }, MAX_LIVE_TRACERS);
  }

    private createBulletShell(origin: THREE.Vector3, direction: THREE.Vector3, isBot: boolean = false, botRight?: THREE.Vector3): void {
    // Initial random tumble
    const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(
      Math.random() * Math.PI,
      Math.random() * Math.PI,
      Math.random() * Math.PI
    ));

    // Compute ejection vector: pops to the right (+X) and up (+Y) and slightly back (-Z) from receiver
    let right: THREE.Vector3;
    let up: THREE.Vector3;
    let forward: THREE.Vector3;

    if (isBot && botRight) {
      right = botRight.clone().normalize();
      up = new THREE.Vector3(0, 1, 0);
      forward = direction.clone().normalize();
    } else {
      right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.player.camera.quaternion);
      up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.player.camera.quaternion);
      forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.player.camera.quaternion);
    }

    // Dynamic ejection impulse: kick right, slight upward pop, slight rearward drift
    const velocity = right.clone().multiplyScalar(2.4 + Math.random() * 0.9)
      .addScaledVector(up, 1.4 + Math.random() * 0.7)
      .addScaledVector(forward, -0.3 + (Math.random() - 0.5) * 0.3);

    // Impart slight player momentum if moving
    if (!isBot && this.player) {
      velocity.addScaledVector(this.player.velocity, 0.35);
    }

    const rotationSpeed = new THREE.Vector3(
      (Math.random() - 0.5) * 24,
      (Math.random() - 0.5) * 24,
      (Math.random() - 0.5) * 24
    );

    this.bulletShells.push({
      position: origin.clone(),
      quaternion,
      velocity,
      rotationSpeed,
      life: 0,
      maxLife: 2.2,
      groundBounces: 0,
    });
  }

  private showMessage(msg: string, seconds = 2): void {
    this.message = msg;
    this.messageTimer = seconds;
  }


  private handlePlayerRespawn(customPos?: THREE.Vector3): void {
    const spawnPos = customPos || this.getSafeSpawnPos(this.playerTeam);
    // Aim down sights ends with the life: FOV and look sensitivity are driven
    // by these flags, so a respawn kept the zoom of the last death.
    this.setAiming(false);
    // Crouch is a toggle, so a body that died low would respawn low: a lower
    // camera and a third of the walking speed for the whole next life.
    this.player.isCrouching = false;
    this.player.respawn(this.playerTeam, spawnPos);
    this.player.yaw = this.playerTeam === 'blue' ? Math.PI : 0;
    this.player.pitch = 0;
    this.player.updateCamera();

    // Reset weapon magazines & ammo
    for (const key of Object.keys(this.weapons)) {
      const w = this.weapons[key];
      if (w && w.magazineSize > 0) {
        w.currentAmmo = w.magazineSize;
        w.isReloading = false;
      }
    }
    // The server resets the pouch on respawn; Dev Mode's does too.
    if (this.devMode || this.customSettings) this.refillLocalPouch();
    // A life's frags come back on respawn, like the pouch and the block stack.
    // Online the server restocks the stack and sends `grenadeState`.
    if (this.gameMode !== 'online') this.grantPlayerGrenades();
    // Restore build blocks on respawn exactly as the server does (it sets the
    // starting inventory, it does not top up): online the server sends its own
    // inventoryUpdated, and a local game has no server to ask, so it restores
    // the same number it started with.
    if (this.gameMode !== 'online') {
      if (this.customSettings) {
        const rb = this.customSettings.respawnBlocks;
        this.inventory = (rb === null ? this.customSettings.playerStartingBlocks : rb);
      } else if (this.devMode) {
        this.inventory = DEV_MODE_PLAYER_BLOCKS;
      } else {
        this.inventory = STARTING_BUILD_BLOCKS;
      }
      this.depositable = 0;
    }
    this.player.carryingFlag = false;
    this.isReloadAnimating = false;
    this.reloadAnimationTime = 0;
    this.weaponKick = 0;
    this.localFootstepTimer = 0;
    this.sounds.respawn();
    this.showMessage(`🎖️ Respawned at ${this.playerTeam.toUpperCase()} Base!`);

    if (this.gameMode === 'online' && this.networkClient && this.networkClient.isConnected()) {
      this.networkClient.sendPlayerInput({
        moveX: 0,
        moveZ: 0,
        jump: false,
        crouch: false,
        sprint: false,
        yaw: this.player.yaw,
        pitch: this.player.pitch,
        position: { x: this.player.position.x, y: this.player.position.y, z: this.player.position.z },
        equipment: this.equipment,
        isAiming: false,
      });
    }
    // Every respawn gets the same short shield the server hands out.
    this.grantLocalSpawnShield();
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    // No global handle to the running game: `npm run measure:client` builds the
    // scene in Node and counts its draw cost, which is repeatable and checkable
    // in a way a console handle onto a live tab never was.
    this.startLatencyProbe();
    this.animate();
  }

  /**
   * Ask the server for a round trip every couple of seconds.
   *
   * This runs on the wall clock, not on the render loop. It used to count down
   * in simulated frame time inside `animate`, with dt clamped to 0.05: a paused,
   * backgrounded or slow tab stopped probing entirely, and the pong that had
   * queued behind the pause arrived carrying a timestamp from 23s earlier. The
   * badge printed that 23591ms for the rest of the session, and every shot sent
   * it to the server as the rewind claim. A timer keeps measuring through a
   * paused loop, and the tracker drops backlog samples and ages the readout out.
   */
  private startLatencyProbe(): void {
    this.stopLatencyProbe();
    if (!this.networkClient) return; // offline play has no one to ask
    const probe = () => {
      if (!this.networkClient || !this.networkClient.isConnected() || !this.localPlayerId) {
        this.latency.reset();
        return;
      }
      this.networkClient.ping(Date.now());
    };
    // Probe right away so a match shows its ping without waiting for the first
    // full interval; the next probe then follows the beat.
    probe();
    this.latencyProbe = setInterval(probe, PING_INTERVAL_SECONDS * 1000);
  }

  private stopLatencyProbe(): void {
    if (this.latencyProbe !== null) clearInterval(this.latencyProbe);
    this.latencyProbe = null;
  }

  /** The first-person weapon is drawn only when a hand is free: not in
   *  spectator, not manning a gun, and not in a jeep seat. This runs every
   *  frame because every other owner (a jeep board, a gun mount, a respawn)
   *  only toggles at the transition and would otherwise be undone. */
  private updateWeaponVisibility(): void {
    if (!this.weaponContainer) return;
    const inJeep = !!(this.drivingJeepId || this.ridingJeepId);
    this.weaponContainer.visible = !this.isSpectating && !this.mountedEmplacementId && !inJeep;
  }

  /** Put the view-model camera where the main camera is this frame, so the
   *  gun's world pose (and its muzzle marker) follows the player camera. */
  private syncWeaponCamera(): void {
    const camera = this.player.camera;
    this.weaponCamera.position.copy(camera.position);
    this.weaponCamera.quaternion.copy(camera.quaternion);
    if (this.weaponCamera.fov !== camera.fov || this.weaponCamera.aspect !== camera.aspect) {
      this.weaponCamera.fov = camera.fov;
      this.weaponCamera.aspect = camera.aspect;
      this.weaponCamera.updateProjectionMatrix();
    }
    this.weaponCamera.updateMatrixWorld(true);
  }

  /** Draw the first-person gun over the finished world frame with a fresh
   *  depth buffer. Returns the draw calls this pass added, so the frame
   *  profiler still reports the whole frame rather than only the gun. */
  private renderWeaponView(): number {
    if (!this.weaponContainer.visible) return 0;
    this.syncWeaponCamera();
    const renderer = this.renderer;
    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.weaponScene, this.weaponCamera);
    renderer.autoClear = autoClear;
    return renderer.info.render.calls;
  }

  private animate = (): void => {
    if (!this.running) return;
    this.animationFrame = requestAnimationFrame(this.animate);
    this.perfFrame++;
    // Opt-in profiler: without `?profile=1`, `profile` is null and every mark
    // below is a skipped branch — no clock read, no allocation, no call.
    const profile = frameProfile.enabled ? frameProfile : null;
    const profileStart = profile ? profile.frameStart() : 0;
    const rawFrameTime = this.clock.getDelta();
    const dt = Math.min(rawFrameTime, 0.05);
    this.updateAdaptiveResolution(rawFrameTime);

    // Ask the server for a safe spawn while dead, carrying the spot we are at.
    // The server refuses an out-of-world position as movement, so this request
    // is the only way it learns we fell; an out-of-world spot is a death there,
    // a legal one is just the old liveness net (a dropped respawn event, a join
    // race). A fall asks at once, anything else after 6s, and every retry keeps
    // the same spot, so a lost report cannot strand us back on the lip.
    if (this.networkClient?.isConnected() && this.localPlayerId && this.player.isDead) {
      const fell = isOutOfWorld(this.player.position);
      const wait = fell && !this.respawnRequested ? 0 : 6000;
      if (Date.now() - this.lastRespawnRequestTime > wait) {
        this.lastRespawnRequestTime = Date.now();
        this.respawnRequested = true;
        const { x, y, z } = this.player.position;
        this.networkClient.sendRequestRespawn({ x, y, z });
      }
    } else {
      this.respawnRequested = false;
    }

    // Seated only while alive and not spectating — dying or switching to
    // spectator drops the player straight back to their own body and camera.
    // The camera itself is chosen once, at the end of the frame (see the camera
    // chain below), so nothing has to guard against a later overwrite here.
    const driving = this.drivingJeepId ? this.jeeps.get(this.drivingJeepId) : undefined;
    const riding = this.ridingJeepId ? this.jeeps.get(this.ridingJeepId) : undefined;
    const seatedJeep = driving && !this.isSpectating && !this.player.isDead ? driving : undefined;
    const seatedPassenger = riding && !this.isSpectating && !this.player.isDead ? riding : undefined;
    let playerCameraSynced = false;
    if (seatedJeep) {
      const state = seatedJeep.state;
      this.player.position.set(state.position.x, state.position.y, state.position.z);
      this.player.velocity.set(0, 0, 0);
      const now = performance.now();
      if (now - this.lastDriveInput > 80) {
        this.lastDriveInput = now;
        this.networkClient?.send({ type: 'driveJeep', throttle: (this.player.hasKey('KeyW') ? 1 : 0) - (this.player.hasKey('KeyS') ? 1 : 0), steering: (this.player.hasKey('KeyA') ? 1 : 0) - (this.player.hasKey('KeyD') ? 1 : 0), brake: this.jeepBrake });
      }
    } else if (seatedPassenger) {
      // Server jeeps pin the passenger to the vehicle too; follow the snapshot
      // so the camera rides with it between state broadcasts.
      const state = seatedPassenger.state;
      this.player.position.set(state.position.x, state.position.y, state.position.z);
      this.player.velocity.set(0, 0, 0);
    } else if (this.mountedEmplacementId && !this.player.isDead && !this.isSpectating) {
      // The server pins the gunner to the nest; mirror that locally so the
      // camera does not slide away from the gun while walking keys are held.
      const nest = this.emplacedSnapshots.get(this.mountedEmplacementId);
      if (nest) {
        this.player.position.set(nest.position.x, nest.position.y, nest.position.z);
        this.clampMountedView(nest);
      }
      this.player.velocity.set(0, 0, 0);
    } else {
      this.player.update(dt);
      playerCameraSynced = true;
    }
    this.updateLocalFootsteps(dt);
    // An offline death lands on the human's row exactly once: every path that
    // kills the player (a bot's rifle, an enemy nest, falling out of the world)
    // ends in `isDead`. Online, the server's tallies own the map instead.
    if (this.gameMode !== 'online') {
      if (this.player.isDead && !this.playerWasDead) this.bumpLocalStat('you', 'deaths');
      this.playerWasDead = this.player.isDead;
    }
    // The underground is generated on demand, so keep the columns around the
    // player loaded: a shaft always has stone walls and a floor under it.
    this.world.prepareDeepAt(this.player.position.x, this.player.position.z);
    this.voxelDebris.update(dt, this.player.camera.position, this.groundAt);
    this.fallingBlocks.update(dt, this.player.camera.position, this.groundAt, (x, y, z, type) => {
      // The block breaking on the ground is the crash: chips from where it hit.
      this.voxelDebris.spawn(x, y, z, type, y, { x, z });
    });
    this.ragdolls.update(dt, this.groundAt);
    // Offline matches drive their own jeeps; a connected server stays the owner.
    if (this.gameMode !== 'online') {
      this.updateLocalVehicles(dt);
      this.updateLocalEmplacements(dt);
    }
    this.updateDismantle();
    // Beta: the hull you ride inside must not fill your own view. The driver has
    // a chase camera outside it; the passenger sits in the cockpit.
    // A tank crew sits inside the hull, so it must not fill the gunner's view
    // either: the driver's sight is in the turret and the MG's in the cupola.
    // A tank driver's sight sits above the turret, so the hull and the cannon
    // stay in view: the gun being aimed is the gun on screen. Only a passenger
    // hides the ridden hull, as the cupola and cockpit cameras sit inside it.
    // A tank gunner sits above the cupola with the hull in view, unlike a jeep
    // passenger whose cockpit camera would be filled by the tub.
    const rideHull = seatedPassenger && seatedPassenger.state.kind !== 'tank' ? seatedPassenger.mesh : null;
    const vehicleBlend = 1 - Math.exp(-14 * dt);
    for (const { state, mesh, wheels, turret, gun, mgMount } of this.jeeps.values()) {
      VEHICLE_LERP_TARGET.set(state.position.x, state.position.y, state.position.z);
      mesh.position.lerp(VEHICLE_LERP_TARGET, vehicleBlend);
      const delta = Math.atan2(Math.sin(state.yaw - mesh.rotation.y), Math.cos(state.yaw - mesh.rotation.y));
      mesh.rotation.y += delta * vehicleBlend;
      // Roll the wheels by the jeep's own forward speed: rolling distance per
      // frame divided by the radius gives the angle. Speed is 0 when parked or
      // wrecked, so the wheels stop instead of idling, and reverse spins them
      // the other way.
      const roll = (state.speed / JEEP_WHEEL_RADIUS) * dt;
      for (const wheel of wheels) wheel.rotation.x -= roll;
      // Tank barrels follow their gunners through the shared rig aim helper.
      // The snapshot carries world yaw; the helper subtracts the hull yaw.
      applyTankAim(
        { turret, gun, mgMount },
        {
          turretYaw: state.turretYaw,
          turretPitch: state.turretPitch,
          mgYaw: state.mgYaw,
          mgPitch: state.mgPitch,
        },
        state.yaw,
      );
      // Only the gun elevates; the turret box stays level so the crew, the
      // cupola MG and the sights do not tip with the barrel. The gunner aims
      // the MG, so the cannon barrel would cross that sight.
      if (gun && state.turretPitch !== undefined) {
        gun.visible = state.passengerId !== this.localPlayerKey;
      }
      mesh.visible = mesh !== rideHull;
    }

    if (this.benchMenuOpen && (!this.benchOpen || this.isSpectating || this.player.isDead || this.drivingJeepId)) {
      this.benchMenuOpen = false;
    }
    if (this.blueprintIndex !== null) {
      // Dying, spectating or boarding a vehicle puts the ghost away.
      if (this.isSpectating || this.player.isDead || this.drivingJeepId) this.cancelBlueprint();
      else this.updateGhost();
    }
    // A manned cannon/mortar draws its arc and landing ring every frame, so the
    // marker follows the crosshair while the gunner aims.
    this.updateShellPreview();
    // Your own build is drawn from inside its barrel (the mortar's tube sits
    // right against the seat camera), so hide it in first person and let the
    // arc and landing ring stay in view.
    for (const [id, mesh] of this.emplacementMeshes) mesh.visible = id !== this.mountedEmplacementId;
    const profileTerrainStart = profile ? profile.mark() : 0;
    this.world.update();
    const profileTerrainEnd = profile ? profile.mark() : 0;
    this.wreckSmoke.update(dt);
    // An abandoned jeep in its last seconds hisses a warning before it blows.
    this.updateScuttleWarnings();

    // Continuous fire for SMG and tools while holding the LEFT mouse button.
    // Rifle fires exactly once per click (no burst). Right-click never fires —
    // it is reserved for building voxels.
    // Shells follow the server's parabola; blasts pop and fade.
    if (this.shells.size > 0 || this.shellBlasts.length > 0) {
      const nowSeconds = performance.now() / 1000;
      for (const shell of this.shells.values()) {
        const t = nowSeconds - shell.spawnedAt;
        shell.mesh.position.set(
          shell.spawn.x + shell.velocity.x * t,
          shell.spawn.y + shell.velocity.y * t - 0.5 * EMPLACEMENT_SHELL_GRAVITY * t * t,
          shell.spawn.z + shell.velocity.z * t,
        );
      }
      for (let i = this.shellBlasts.length - 1; i >= 0; i--) {
        const blast = this.shellBlasts[i];
        const left = blast.until - nowSeconds;
        if (left <= 0) {
          this.scene.remove(blast.mesh);
          if ((blast.mesh as THREE.InstancedMesh).isInstancedMesh) (blast.mesh as THREE.InstancedMesh).dispose();
          blast.mesh.geometry.dispose();
          blast.material.dispose();
          this.shellBlasts.splice(i, 1);
          continue;
        }
        blast.material.opacity = Math.min(0.85, left * 2.5);
        blast.mesh.scale.multiplyScalar(1.06);
      }
    }

    if (this.mountedEmplacementId && this.isLeftDown && !this.player.isDead && !this.helpOpen && !this.benchMenuOpen) {
      this.fireMannedEmplacement();
    }
    // Tank weapons auto-repeat while the trigger is held; the weapon's own
    // cooldown (and fixed ammo) is what limits the rate.
    // One seat lookup per frame: three separate calls used to scan the vehicle
    // list three times for the same answer.
    const tankSeat = this.tankSeatState();
    if (this.isLeftDown && !this.player.isDead && tankSeat && !this.helpOpen && !this.benchMenuOpen) {
      this.fireTankWeapon();
    }
    if (this.isLeftDown && !this.player.isDead && !this.benchMenuOpen && !this.helpOpen && !this.mountedEmplacementId && !tankSeat) {
      if (this.equipment === 'smg' || this.equipment === 'pickaxe' || this.equipment === 'spade') {
        this.performAction();
      }
    }
    // NOTE: Right-click is intentionally NOT auto-repeated in the loop.
    // One click places exactly one block; holding the button does nothing
    // extra. This prevents accidentally placing multiple blocks per click.

    // ADS camera zoom. A manned cannon or mortar gets a tighter gunner zoom so
    // the fall of shot is readable at its 90-120m range.
    if (!this.mountedEmplacementId) this.manningZoom = false;
    if (!tankSeat) this.tankZoom = false;
    let targetFov = 75;
    if (this.manningZoom || this.tankZoom) targetFov = 40;
    // A gun seat owns the view: a rifle ADS left on from before mounting must
    // not shrink the gunner's field of view.
    else if (this.isAiming && !this.mountedEmplacementId && !tankSeat) targetFov = this.equipment === 'rifle' ? 45 : 55;
    const adsBlend = 1 - Math.exp(-16 * dt);
    if (Math.abs(this.player.camera.fov - targetFov) > 0.1) {
      this.player.camera.fov += (targetFov - this.player.camera.fov) * adsBlend;
      this.player.camera.updateProjectionMatrix();
    }

    // Recoil kick eases back to rest; a shot in the same frame as a frame step
    // still shows its punch.
    this.weaponKick *= Math.exp(-18 * dt);
    if (this.weaponKick < 0.001) this.weaponKick = 0;
    if (this.currentWeaponModel) {
      // Reload dip: lower and cant the gun while the magazine is out, then
      // raise it back over the last sixth of the reload.
      let reloadDip = 0;
      if (this.isReloadAnimating && this.reloadAnimationDuration > 0) {
        const progress = Math.min(1, this.reloadAnimationTime / this.reloadAnimationDuration);
        reloadDip = Math.max(0, Math.min(1, progress / 0.12, (1 - progress) / 0.16));
      }
      const kick = this.weaponKick;
      WEAPON_TARGET.copy(this.weaponTargetPosition());
      WEAPON_TARGET.x += 0.02 * reloadDip;
      WEAPON_TARGET.y += -0.2 * reloadDip + 0.006 * kick;
      WEAPON_TARGET.z += 0.05 * reloadDip + 0.03 * kick;
      this.currentWeaponModel.position.lerp(WEAPON_TARGET, adsBlend);
      this.currentWeaponModel.rotation.set(
        0.2 * kick - 0.55 * reloadDip,
        0.22 * reloadDip,
        0.42 * reloadDip,
      );
    }

    if (this.isReloadAnimating) {
      this.reloadAnimationTime += dt;
      if (this.reloadAnimationTime >= this.reloadAnimationDuration) {
        const weapon = this.weapons[this.equipment];
        if (weapon && weapon.magazineSize > 0) this.finishReload(weapon);
        this.isReloadAnimating = false;
      }
    }

    for (let i = this.muzzleFlashes.length - 1; i >= 0; i--) {
      const flash = this.muzzleFlashes[i];
      flash.life += dt;

      // Animate flying incandescent sparks
      for (let s = 0; s < flash.sparkCount; s++) {
        const sp = flash.sparks[s];
        sp.position.addScaledVector(sp.velocity, dt);
        sp.velocity.multiplyScalar(0.92);
      }

      // Nothing to dispose: the flash is data, drawn by the spark/flash batches.
      // Return its pooled parts, then remove it without the array `splice`
      // allocates for its result.
      if (flash.life >= flash.maxLife) {
        this.muzzleFlashPool.release(flash);
        for (let j = i; j < this.muzzleFlashes.length - 1; j++) {
          this.muzzleFlashes[j] = this.muzzleFlashes[j + 1];
        }
        this.muzzleFlashes.pop();
      }
    }

    for (let i = this.impactBursts.length - 1; i >= 0; i--) {
      const burst = this.impactBursts[i];
      burst.life += dt;
      // The flash, dust and ring fade and grow with `life` at draw time; only
      // the chips move, so that is all this loop has to step.
      for (const chip of burst.chips) {
        chip.velocity.y -= 12 * dt;
        chip.position.addScaledVector(chip.velocity, dt);
        chip.angle += dt * 9;
      }
      if (burst.life >= burst.maxLife) this.impactBursts.splice(i, 1);
    }

    // The whiz check is per tracer per frame; it reads the player's head and a
    // few intermediate points, so it uses scratch vectors instead of cloning
    // five Vector3s for every live tracer. The head does not move inside a frame.
    TRACER_HEAD.set(this.player.position.x, this.player.position.y + 1.2, this.player.position.z);
    for (let i = this.bulletTracers.length - 1; i >= 0; i--) {
      const tracer = this.bulletTracers[i];
      TRACER_PREV.copy(tracer.position);
      tracer.position.addScaledVector(tracer.velocity, dt);
      tracer.life += dt;

      // Audio bullet whiz when passing close to local player:
      if (!tracer.hasWhizzed && !this.player.isDead) {
        TRACER_DIR.copy(tracer.velocity).normalize();
        TRACER_TO_PLAYER.copy(TRACER_HEAD).sub(TRACER_PREV);
        const t = TRACER_TO_PLAYER.dot(TRACER_DIR);
        if (t > 0 && t < tracer.velocity.length() * dt + 1.2) {
          TRACER_CLOSEST.copy(TRACER_PREV).addScaledVector(TRACER_DIR, t);
          const dist = TRACER_CLOSEST.distanceTo(TRACER_HEAD);
          if (dist > 0.45 && dist < 3.2) {
            tracer.hasWhizzed = true;
            const pan = this.soundsAt(TRACER_CLOSEST).pan;
            this.sounds.bulletWhiz(pan);
          }
        }
      }

      if (tracer.life >= tracer.maxLife) {
        if (tracer.sparkAtEnd !== false && tracer.targetDistance && tracer.targetDistance < 340 && !tracer.hasImpacted) {
          tracer.hasImpacted = true;
          this.createImpactSparks(tracer.position);
        }
        this.bulletTracers.splice(i, 1);
      }
    }

    // Update bullet shells with physics, ground bounces and fade-out
    for (let i = this.bulletShells.length - 1; i >= 0; i--) {
      const shell = this.bulletShells[i];
      shell.velocity.y -= 11.5 * dt; // Gravity
      shell.position.addScaledVector(shell.velocity, dt);
      // Tumble: the old per-shell Euler spins, applied to the shell's quaternion.
      shell.quaternion.multiply(SHELL_SPIN.setFromEuler(SHELL_SPIN_EULER.set(
        shell.rotationSpeed.x * dt, shell.rotationSpeed.y * dt, shell.rotationSpeed.z * dt,
      )));
      shell.life += dt;

      // Voxel terrain collision bounce
      const sx = Math.round(shell.position.x);
      const sy = Math.round(shell.position.y);
      const sz = Math.round(shell.position.z);
      if (this.world.isSolid(sx, sy, sz) && (shell.groundBounces || 0) < 3) {
        shell.groundBounces = (shell.groundBounces || 0) + 1;
        shell.velocity.y = Math.abs(shell.velocity.y) * 0.38;
        shell.velocity.x *= 0.55;
        shell.velocity.z *= 0.55;
        shell.rotationSpeed.multiplyScalar(0.5);
      }
      
      // The last 0.6 s of a shell's life fades it out; the batch draws that
      // from `life`, so nothing is written to a material here.
      if (shell.life >= shell.maxLife) this.bulletShells.splice(i, 1);
    }

    // Update celebratory capture fireworks
    for (let i = this.captureFireworks.length - 1; i >= 0; i--) {
      const fw = this.captureFireworks[i];
      fw.life += dt;
      fw.velocity.y -= 14.0 * dt; // Gravity
      fw.position.addScaledVector(fw.velocity, dt);
      fw.quaternion.multiply(FIREWORK_SPIN.setFromEuler(FIREWORK_SPIN_EULER.set(4 * dt, 4 * dt, 0)));

      if (fw.life >= fw.maxLife) this.captureFireworks.splice(i, 1);
    }

    this.updateFlags(dt);
    this.updateBots(dt);
    this.updateLocalBotFootsteps(dt);
    this.updateLocalGrenades(dt);
    this.updateOnlineGrenades(dt);
    if (this.gameMode !== 'online') this.updateLocalHealing(dt);
    if (this.gameMode !== 'online') this.updateLocalSpawnShield();

    // Wait for the server to confirm our requested team before sending positions.
    const tankDriver = !!this.drivingJeepId && this.jeeps.get(this.drivingJeepId)?.state.kind === 'tank';
    if (this.networkClient && this.networkClient.isConnected() && this.onlineJoinConfirmed && !this.player.isDead && (!this.drivingJeepId || tankDriver)) {
      const now = performance.now();
      if (now - this.lastInputSendTime > this.inputSendRate) {
        this.lastInputSendTime = now;
        this.networkClient.sendPlayerInput({
          moveX: (this.player.hasKey('KeyD') ? 1 : 0) - (this.player.hasKey('KeyA') ? 1 : 0),
          moveZ: (this.player.hasKey('KeyW') ? 1 : 0) - (this.player.hasKey('KeyS') ? 1 : 0),
          jump: this.player.hasKey('Space'),
          crouch: this.player.isCrouching,
          sprint: this.player.isSprinting,
          yaw: this.player.yaw,
          pitch: this.player.pitch,
          position: { x: this.player.position.x, y: this.player.position.y, z: this.player.position.z },
          equipment: this.equipment,
          isAiming: this.isAiming,
        });
      }
    }

    // Visibility is recomputed every frame, not only when a jeep snapshot or a
    // stream lands: a body that steps out of a seat must come back even if
    // another jeep message never follows, and an interest cull must stay
    // hidden until the server streams it again.
    this.updateRemoteBodyVisibility();

    // Smoothly interpolate remote players. Exponential blending is the same at
    // any frame rate, and the yaw takes the shortest turn instead of snapping.
    const remoteBlend = 1 - Math.exp(-15 * dt);
    const renderNow = performance.now();
    // Render slightly behind real time so two samples can be blended.
    const renderT = renderNow - 100;
    for (const [, remote] of this.remotePlayers) {
      const snaps = remote.snapshots;
      const lastT = snaps.length ? snaps[snaps.length - 1].t : 0;
      // When updates arrive late, renderT runs past the buffer: there is no
      // fresh pair to blend, so fall back to smooth blending toward the
      // latest target instead of freezing on a stale sample.
      if (snaps.length >= 2 && renderT <= lastT) {
        // Find the two samples around renderT.
        let a = snaps[0];
        let b = snaps[snaps.length - 1];
        for (let i = 0; i < snaps.length - 1; i++) {
          if (snaps[i].t <= renderT && snaps[i + 1].t >= renderT) {
            a = snaps[i]; b = snaps[i + 1]; break;
          }
        }
        if (renderT <= snaps[0].t) { a = snaps[0]; b = snaps[0]; }
        const span = Math.max(1, b.t - a.t);
        const t = Math.max(0, Math.min(1, (renderT - a.t) / span));
        remote.mesh.position.set(
          a.x + (b.x - a.x) * t,
          a.y + (b.y - a.y) * t,
          a.z + (b.z - a.z) * t,
        );
        const yawDelta = Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw));
        remote.mesh.rotation.y = a.yaw + yawDelta * t;
      } else {
        remote.mesh.position.lerp(remote.targetPosition, remoteBlend);
        const yawDelta = Math.atan2(
          Math.sin(remote.targetRotation.y - remote.mesh.rotation.y),
          Math.cos(remote.targetRotation.y - remote.mesh.rotation.y),
        );
        remote.mesh.rotation.y += yawDelta * remoteBlend;
      }

      const snapList = remote.snapshots;
      const isMoving = snapList.length >= 2
        ? Math.hypot(snapList[snapList.length-1].x - snapList[snapList.length-2].x, snapList[snapList.length-1].z - snapList[snapList.length-2].z) > 0.02
        : remote.mesh.position.distanceTo(remote.targetPosition) > 0.05;
      // Bot mesh children: 0: body, 1: head, 2: helmet, 3: leftArm, 4: rightArm, 5: leftLeg, 6: rightLeg
      const leftArm = remote.mesh.children[3] as THREE.Mesh;
      const rightArm = remote.mesh.children[4] as THREE.Mesh;
      const leftLeg = remote.mesh.children[5] as THREE.Mesh;
      const rightLeg = remote.mesh.children[6] as THREE.Mesh;

      if (isMoving) {
        const swing = Math.sin(performance.now() * 0.01) * 0.45;
        // Which way the body is actually travelling: a server bot that keeps its
        // aim on a pursuer while withdrawing crosses its own facing.
        const gait = gaitFor(
          remote.targetPosition.x - remote.mesh.position.x,
          remote.targetPosition.z - remote.mesh.position.z,
          remote.mesh.rotation.y,
        );
        if (leftLeg && rightLeg) {
          if (gait === 'strafe') {
            // Side-step: the legs scissor sideways instead of swinging fore/aft.
            leftLeg.rotation.x = 0;
            rightLeg.rotation.x = 0;
            leftLeg.rotation.z = swing * 0.55;
            rightLeg.rotation.z = -swing * 0.55;
          } else {
            // A backpedal reverses and shortens the stride; forwards is unchanged.
            const stride = gait === 'backpedal' ? -swing * 0.7 : swing;
            leftLeg.rotation.z = 0;
            rightLeg.rotation.z = 0;
            leftLeg.rotation.x = stride;
            rightLeg.rotation.x = -stride;
          }
        }
        // Arms swing only when running forwards: a bot (or player) firing over
        // its shoulder holds the weapon on the target.
        const armSwing = gait === 'forward' ? swing : 0;
        if (leftArm) leftArm.rotation.x = -armSwing;
        if (rightArm) rightArm.rotation.x = armSwing;
      } else {
        if (leftLeg) { leftLeg.rotation.x = 0; leftLeg.rotation.z = 0; }
        if (rightLeg) { rightLeg.rotation.x = 0; rightLeg.rotation.z = 0; }
        if (leftArm) leftArm.rotation.x = 0;
        if (rightArm) rightArm.rotation.x = 0;
      }

      // A body the server reports as aiming holds its rifle at the shoulder,
      // so a far rifleman reads as a threat before the shot lands.
      if (remote.state.isAiming) {
        if (leftArm) { leftArm.rotation.x = -Math.PI / 2.2; leftArm.rotation.z = 0; }
        if (rightArm) { rightArm.rotation.x = -Math.PI / 2; rightArm.rotation.z = 0; }
      }
    }

    // Hit marker timer countdown (only flashes red on hit, then disappears)
    if (this.hitMarkerTimer > 0) {
      this.hitMarkerTimer -= dt;
      if (this.hitMarkerTimer <= 0) {
        this.hitMarkerTimer = 0;
      }
    }

    // Manage visibility of first-person equipment and third-person player avatar in spectator mode.
    this.updateWeaponVisibility();
    if (this.highlightMesh && this.isSpectating) {
      this.highlightMesh.visible = false;
    }
    if (this.buildPreviewMesh && this.isSpectating) {
      this.buildPreviewMesh.visible = false;
    }
    if (this.localPlayerMesh) {
      this.localPlayerMesh.visible = this.isSpectating && !this.player.isDead;
      if (this.localPlayerMesh.visible) {
        this.localPlayerMesh.position.copy(this.player.position);
        this.localPlayerMesh.rotation.y = this.player.yaw;
      }
    }

    // Dynamic Spectator camera view with action tracking and free fly controls
    if (this.isSpectating) {
      if (this.spectatorMode === 'action') {
        // Auto-orbit around the active action center
        this.spectatorAngle += dt * 0.28;

        SPECTATOR_DESIRED.set(0, this.world.getOriginalGroundLevel() + 2, 0);
        let targetLabel = 'Midfield Overview';

        // 1. Prioritize tracking any active flag carrier
        if (this.redFlag?.carrier) {
          const carrierPos = this.redFlag.carrier.isPlayer ? this.player.position : this.redFlag.carrier.bot?.position;
          if (carrierPos) {
            SPECTATOR_DESIRED.copy(carrierPos);
            targetLabel = `Carrier: ${this.redFlag.carrier.name} (RED FLAG)`;
          }
        } else if (this.blueFlag?.carrier) {
          const carrierPos = this.blueFlag.carrier.isPlayer ? this.player.position : this.blueFlag.carrier.bot?.position;
          if (carrierPos) {
            SPECTATOR_DESIRED.copy(carrierPos);
            targetLabel = `Carrier: ${this.blueFlag.carrier.name} (BLUE FLAG)`;
          }
        } else {
          // 2. Track actively dueling bots or frontline vanguard
          const activeCombatBot = this.bots.find(b => !b.isDead && (b.burstRemaining > 0 || b.shootTimer < 0.3 || b.isBuilding || b.isDigging));
          if (activeCombatBot) {
            SPECTATOR_DESIRED.copy(activeCombatBot.position);
            targetLabel = `${activeCombatBot.name} (${activeCombatBot.role.toUpperCase()} • ${activeCombatBot.weapon.toUpperCase()})`;
          } else {
            const livingBot = this.bots.find(b => !b.isDead);
            if (livingBot) {
              SPECTATOR_DESIRED.copy(livingBot.position);
              targetLabel = `${livingBot.name} (${livingBot.role.toUpperCase()})`;
            } else {
              // Online matches keep every other body in remotePlayers, not in
              // this.bots, so without this the action cam sat on the midfield
              // overview instead of following the online fight. Prefer a
              // remote player who is firing; among those, stay near the last
              // target so the camera does not hop between distant fights.
              let bestRemote: { state: PlayerState; targetPosition: THREE.Vector3 } | null = null;
              let bestScore = -Infinity;
              for (const remote of this.remotePlayers.values()) {
                if (remote.hiddenByInterest || remote.state.isDead) continue;
                const score = (remote.state.isShooting ? 1e6 : 0) -
                  remote.targetPosition.distanceToSquared(this.spectatorTarget);
                if (score > bestScore) {
                  bestScore = score;
                  bestRemote = remote;
                }
              }
              if (bestRemote) {
                SPECTATOR_DESIRED.copy(bestRemote.targetPosition);
                targetLabel = `${bestRemote.state.name ?? 'Player'} (${bestRemote.state.team.toUpperCase()} • ONLINE)`;
              }
            }
          }
        }

        this.spectatorTrackedName = targetLabel;
        this.spectatorTarget.lerp(SPECTATOR_DESIRED, Math.min(dt * 3.5, 1));

        const camDist = 24;
        const camHeight = 13;
        const camX = this.spectatorTarget.x + Math.sin(this.spectatorAngle) * camDist;
        const camZ = this.spectatorTarget.z + Math.cos(this.spectatorAngle) * camDist;
        const groundY = this.world.getGroundHeight(camX, camZ) + 3;
        let camY = Math.max(groundY, this.spectatorTarget.y + camHeight);
        // A fixed-height orbit puts hills and built-up slopes between the camera
        // and the fight, so the action vanished behind terrain. Raise the camera
        // until the line down to the target clears the ground it crosses; the
        // lift samples that line every half metre, because six samples used to
        // let a thin ridge or a one-voxel wall clip the tracked fight.
        const sightY = this.spectatorTarget.y + 1.2;
        const liftCap = this.spectatorTarget.y + camHeight + 45;
        camY = liftCameraOverSightLine({
          camX,
          camZ,
          targetX: this.spectatorTarget.x,
          targetZ: this.spectatorTarget.z,
          sightY,
          baseCamY: camY,
          liftCap,
          groundAt: (x, z) => this.world.getGroundHeight(x, z),
        });

        this.spectatorPos.set(camX, camY, camZ);
        this.player.camera.position.copy(this.spectatorPos);
        this.player.camera.lookAt(this.spectatorTarget.x, this.spectatorTarget.y + 1.2, this.spectatorTarget.z);
      } else {
        // Free Fly Camera: 6-DOF free roaming
        this.spectatorTrackedName = 'Free Fly Roaming Cam';

        // Keyboard panning / steering
        if (this.spectatorTurnLeft) this.spectatorAngle += 2.4 * dt;
        if (this.spectatorTurnRight) this.spectatorAngle -= 2.4 * dt;
        if (this.spectatorPitchUp) {
          this.spectatorPitch += 1.8 * dt;
          this.spectatorPitch = Math.min(Math.PI / 2.2, this.spectatorPitch);
        }
        if (this.spectatorPitchDown) {
          this.spectatorPitch -= 1.8 * dt;
          this.spectatorPitch = Math.max(-Math.PI / 2.2, this.spectatorPitch);
        }

        const effectiveSpeed = this.spectatorSprint ? this.spectatorSpeed * 2.2 : this.spectatorSpeed;
        const moveSpeed = effectiveSpeed * dt;

        // View direction from yaw & pitch
        const forward = SPECTATOR_FORWARD.set(
          Math.sin(this.spectatorAngle) * Math.cos(this.spectatorPitch),
          Math.sin(this.spectatorPitch),
          Math.cos(this.spectatorAngle) * Math.cos(this.spectatorPitch)
        ).normalize();

        // Screen-right is forward x world-up: with forward = (sin a, 0, cos a),
        // right is (-cos a, 0, sin a). The old (+cos, 0, -sin) vector pointed
        // left, so A/D strafing felt mirrored in free-fly mode.
        const right = SPECTATOR_RIGHT.set(
          -Math.cos(this.spectatorAngle),
          0,
          Math.sin(this.spectatorAngle)
        ).normalize();

        if (this.spectatorMoveForward) this.spectatorPos.addScaledVector(forward, moveSpeed);
        if (this.spectatorMoveBackward) this.spectatorPos.addScaledVector(forward, -moveSpeed);
        if (this.spectatorMoveLeft) this.spectatorPos.addScaledVector(right, -moveSpeed);
        if (this.spectatorMoveRight) this.spectatorPos.addScaledVector(right, moveSpeed);
        if (this.spectatorFlyUp) this.spectatorPos.y += moveSpeed;
        if (this.spectatorFlyDown) this.spectatorPos.y -= moveSpeed;

        // Keep above terrain
        const groundY = this.world.getGroundHeight(this.spectatorPos.x, this.spectatorPos.z) + 1.2;
        if (this.spectatorPos.y < groundY) this.spectatorPos.y = groundY;

        this.player.camera.position.copy(this.spectatorPos);
        this.player.camera.lookAt(
          this.spectatorPos.x + forward.x,
          this.spectatorPos.y + forward.y,
          this.spectatorPos.z + forward.z,
        );
      }
    } else if (seatedJeep && seatedJeep.state.kind === 'tank') {
      // The cannon is the driver's weapon, so the view is the gunner's sight:
      // sit at the turret and look with the mouse, clamped to the same forward
      // arc the round is fired inside. The jeep chase camera ignored the look
      // entirely, so the barrel swung where the driver could not see and could
      // never be pointed at the crosshair.
      const mesh = seatedJeep.mesh;
      const aim = this.tankSeatAim(seatedJeep.state, 'driver', this.player.yaw, this.player.pitch);
      if (aim) {
        // High over the turret pivot, riding the turret as it traverses, so the
        // roof, barrel and cupola MG stay below the sight at every allowed pitch.
        this.player.camera.position.copy(this.tankSeatEye(mesh, aim.yaw, 0, 2.2, 0));
        this.player.camera.rotation.set(aim.pitch, aim.yaw, 0, 'YXZ');
      }
    } else if (seatedJeep) {
      // Chase camera behind the jeep. The player is pinned to the jeep origin
      // while seated, so a first-person camera here would sit inside the hull.
      // Follow the smoothed mesh rather than the raw snapshot: online snapshots
      // arrive at 10 Hz, and reading them directly made the camera step while
      // the hull glided. The mesh is also what the screen shows, so camera and
      // body stay locked together over block steps and around corners.
      const mesh = seatedJeep.mesh;
      const back = TANK_BACK.set(Math.sin(mesh.rotation.y), 0, Math.cos(mesh.rotation.y));
      this.player.camera.position.set(mesh.position.x + back.x * 7, mesh.position.y + 4, mesh.position.z + back.z * 7);
      this.player.camera.lookAt(mesh.position.x - back.x * 3, mesh.position.y + 1.4, mesh.position.z - back.z * 3);
    } else if (seatedPassenger && seatedPassenger.state.kind === 'tank') {
      // The cupola MG has its own wider arc; the gunner looks from the mount,
      // clamped so the crosshair cannot point outside what the gun can cover.
      const mesh = seatedPassenger.mesh;
      const aim = this.tankSeatAim(seatedPassenger.state, 'passenger', this.player.yaw, this.player.pitch);
      if (aim) {
        // Above the cupola and close to the pivot, so the turret cannot swing
        // into the wide MG arc. The cannon barrel is hidden from this seat.
        this.player.camera.position.copy(this.tankSeatEye(mesh, aim.yaw, 0.3, 2.0, 0.3));
        this.player.camera.rotation.set(aim.pitch, aim.yaw, 0, 'YXZ');
      }
    } else if (seatedPassenger && this.betaDev) {
      // Beta: sit in the second seat and look where the passenger looks. The mesh
      // transform is used, not the raw snapshot, because the mesh is what the
      // screen shows — following the snapshot instead made the view wobble
      // against the body it was meant to be inside. The seat's hull is hidden
      // above, so nothing of the jeep itself covers the cockpit view.
      const mesh = seatedPassenger.mesh;
      const seat = TANK_SEAT.set(0.45, 1.5, 0.15).applyAxisAngle(TANK_UP, mesh.rotation.y);
      this.player.camera.position.set(mesh.position.x + seat.x, mesh.position.y + seat.y, mesh.position.z + seat.z);
      this.player.camera.rotation.set(this.player.pitch, this.player.yaw, 0, 'YXZ');
    } else if (!playerCameraSynced) {
      // First-person camera for a body Player.update did not run for (mounted
      // nest or a seated frame). Otherwise update(dt) already placed it this
      // frame; calling again with the default dt doubled bob and decay speed.
      this.player.updateCamera(dt);
    }

    if (this.messageTimer > 0) {
      this.messageTimer -= dt;
      if (this.messageTimer <= 0) this.message = '';
    }

    // Round clock: tick locally between server syncs so the HUD is smooth, and
    // for a local match run the whole cycle — no server means this tick is what
    // ends the round and starts the next one.
    this.tickRoundClock(dt);

    // Offline HQ trickle: the server runs the same income for online matches,
    // so a match with no miner still keeps building.
    if (this.gameMode !== 'online' && this.roundPhase === 'live') this.updateLocalWorkshopIncome(dt);

    this.stateEmitTimer -= dt;
    if (this.stateEmitTimer <= 0) {
      this.stateEmitTimer = 0.05;
      this.emitState();
    }
    this.updateEmplacementFlashes(performance.now());
    // Fog ends at the current view distance: anything past it is drawn entirely
    // in fog colour. Cull against the camera this frame actually renders from,
    // after it has been placed: the spectator camera is moved near the end of
    // the frame and can swing to a different firefight, so culling earlier hid
    // the terrain around the new view for a frame.
    const profileUpdateEnd = profile ? profile.mark() : 0;
    // The sky dome is centred on the camera, so its gradient and sun glow stay
    // in world directions while the player moves across the map. The clouds and
    // their ground shadows share one drift value, written once here.
    this.skyDome.position.copy(this.player.camera.position);
    this.cloudClock += dt;
    updateCloudDrift(this.cloudClock);
    this.world.cull(this.player.camera.position.x, this.player.camera.position.z, this.worldDistance());
    if ((this.perfFrame % 3) === 0) this.cullFlags(this.player.camera.position.x, this.player.camera.position.z, this.worldDistance());
    // Ground-contact blobs follow the poses this frame is about to draw.
    // Contact shadows only need a fresh pass every other frame; the blob
    // lags the body by at most one frame, which is invisible at 60 fps.
    if ((this.perfFrame % 3) === 0) this.updateContactShadows();
    // After every bot moved this frame, so the batched bodies match the camera.
    this.syncBotPartBatches();
    const profileBakeEnd = profile ? profile.mark() : 0;
    this.nameTags.update(this.player.camera);
    this.renderEffects();
    this.renderer.render(this.scene, this.player.camera);
    // The view-model pass resets renderer.info, so count the world first.
    let frameCalls = this.renderer.info.render.calls;
    frameCalls += this.renderWeaponView();
    profile?.endFrame({
      start: profileStart,
      terrainStart: profileTerrainStart,
      terrainEnd: profileTerrainEnd,
      updateEnd: profileUpdateEnd,
      bakeEnd: profileBakeEnd,
      calls: frameCalls,
    });
  };

  /** Terrain line of sight from a bot's eyes to a target point: the ray the
   *  server applies to every perception candidate before a bot may acquire it,
   *  from the same eye height and with the same tolerance (botBrain.ts). */
  private botCanSee(bot: Bot, target: { x: number; y: number; z: number }): boolean {
    BOT_SEE_EYE.set(bot.position.x, bot.position.y + BOT_EYE_HEIGHT, bot.position.z);
    BOT_SEE_TARGET.set(target.x, target.y, target.z);
    return botCanSee(BOT_SEE_EYE, BOT_SEE_TARGET, (from, to) => {
      BOT_SEE_DIR.subVectors(to, from);
      const dist = BOT_SEE_DIR.length();
      if (dist < 1e-6) return null;
      BOT_SEE_DIR.multiplyScalar(1 / dist);
      const hit = this.world.raycast(from, BOT_SEE_DIR, dist);
      return hit ? hit.distance : null;
    });
  }

  private findNearestEnemy(bot: Bot): BotTarget | null {
    let nearest: BotTarget | null = null;
    let nearestDist = Infinity;

    const forwardX = -Math.sin(bot.mesh.rotation.y);
    const forwardZ = -Math.cos(bot.mesh.rotation.y);
    const wasRecentlyHit = Date.now() - bot.lastDamageTime < 3500;
    const botX = bot.position.x;
    const botZ = bot.position.z;
    // Dot product against the bot's facing without a Vector3 clone or
    // normalize per candidate, so a 24-bot scan allocates nothing.
    const facingDot = (dx: number, dz: number, dist: number) =>
      (dx * forwardX + dz * forwardZ) / dist;

    // Prioritize enemy flag carrier if our team's flag is stolen!
    const friendlyFlag = bot.team === 'blue' ? this.blueFlag : this.redFlag;
    if (friendlyFlag && friendlyFlag.carrier) {
      if (friendlyFlag.carrier.isPlayer && bot.team !== this.playerTeam && !this.player.isDead) {
        const dx = this.player.position.x - botX;
        const dz = this.player.position.z - botZ;
        const dist = Math.hypot(dx, dz);
        if (dist < 160) {
          const dotProduct = facingDot(dx, dz, dist);
          if ((dist < 28 || wasRecentlyHit || dotProduct > -0.25) && this.botCanSee(bot, this.player.position)) {
            return { pos: this.player.position.clone(), isPlayer: true };
          }
        }
      } else if (friendlyFlag.carrier.bot && !friendlyFlag.carrier.bot.isDead && friendlyFlag.carrier.bot.team !== bot.team) {
        const dx = friendlyFlag.carrier.bot.position.x - botX;
        const dz = friendlyFlag.carrier.bot.position.z - botZ;
        const dist = Math.hypot(dx, dz);
        if (dist < 160) {
          const dotProduct = facingDot(dx, dz, dist);
          if ((dist < 28 || wasRecentlyHit || dotProduct > -0.25)
            && this.botCanSee(bot, friendlyFlag.carrier.bot.position)) {
            return { pos: friendlyFlag.carrier.bot.position.clone(), isPlayer: false, bot: friendlyFlag.carrier.bot };
          }
        }
      }
    }

    // Return fire before anything else: the body that just hit this bot is the
    // one it can actually see with its helmet off, so a rifleman plinking from
    // a ridge does not get ignored while the bot trades with someone closer.
    if (bot.lastAttackerName && Date.now() - bot.lastAttackedAt < 4000) {
      if (bot.lastAttackerName === 'you' && bot.team !== this.playerTeam && !this.player.isDead) {
        const dist = bot.position.distanceTo(this.player.position);
        if (dist < 140 && this.botCanSee(bot, this.player.position)) {
          return { pos: this.player.position.clone(), isPlayer: true };
        }
      } else {
        const attacker = this.bots.find(other => other.name === bot.lastAttackerName
          && !other.isDead && other.team !== bot.team);
        if (attacker) {
          const dist = bot.position.distanceTo(attacker.position);
          if (dist < 140 && this.botCanSee(bot, attacker.position)) {
            return { pos: attacker.position.clone(), isPlayer: false, bot: attacker };
          }
        }
      }
    }

    // Check player
    if (bot.team !== this.playerTeam && !this.player.isDead) {
      const dx = this.player.position.x - botX;
      const dz = this.player.position.z - botZ;
      const dist = Math.hypot(dx, dz);
      if (dist < nearestDist && dist < 140) {
        const dotProduct = facingDot(dx, dz, dist);
        // Detect if close (hearing footsteps/spades), if recently took damage, or if in wide FOV
        if ((dist < 24 || wasRecentlyHit || dotProduct > -0.25) && this.botCanSee(bot, this.player.position)) {
          nearestDist = dist;
          nearest = { pos: this.player.position.clone(), isPlayer: true };
        }
      }
    }

    // Check other bots
    for (const otherBot of this.bots) {
      if (otherBot === bot || otherBot.isDead || otherBot.team === bot.team) continue;
      const dx = otherBot.position.x - botX;
      const dz = otherBot.position.z - botZ;
      const dist = Math.hypot(dx, dz);
      if (dist < nearestDist && dist < 140) {
        const dotProduct = facingDot(dx, dz, dist);
        if ((dist < 24 || wasRecentlyHit || dotProduct > -0.25) && this.botCanSee(bot, otherBot.position)) {
          nearestDist = dist;
          nearest = { pos: otherBot.position.clone(), isPlayer: false, bot: otherBot };
        }
      }
    }

    // Enemy builds are targets in their own right, as they are on the server: a
    // manned nest outguns a rifle, and any enemy structure is a thing to shoot
    // down. The server's candidate loop has no facing or hearing test, so a build
    // with line of sight competes for the slot even when it is behind the bot;
    // the nearest-wins range the bodies above already set keeps it a competition.
    const build = nearestBuildTarget(
      bot.position, bot.team, this.localEmplacements,
      Math.min(BOT_BUILD_SIGHT_RANGE, nearestDist),
      (point) => this.botCanSee(bot, point),
    );
    if (build) {
      const pos = new THREE.Vector3(build.position.x, build.position.y, build.position.z);
      nearestDist = bot.position.distanceTo(pos);
      nearest = { pos, isPlayer: false, emplacement: build };
    }

    // A bot with nothing else in sight still has a reason to fight: the server
    // leaves its wander for a manned enemy gun inside 40m, facing or not, while
    // the scan above applies the hearing/FOV gate. A gun behind the bot would
    // otherwise be walked past into its kill zone.
    if (!nearest) {
      const nest = mannedNestEngageTarget(
        bot.position, bot.team, this.localEmplacements,
        (point) => this.botCanSee(bot, point),
      );
      if (nest) {
        return {
          pos: new THREE.Vector3(nest.position.x, nest.position.y, nest.position.z),
          isPlayer: false,
          emplacement: nest,
        };
      }
    }

    return nearest;
  }

  /** Where every shell and frag in the air is about to land. One pass per
   *  frame for the whole squad; a team's own ordnance is kept, so the bot side
   *  can skip it by team rather than each caller filtering first. */
  private refreshIncomingThreats(): void {
    this.incomingThreats.length = 0;
    if (this.localShells.length === 0 && this.localGrenades.length === 0) return;
    const ground = (x: number, z: number) => this.world.getGroundHeight(x, z);
    for (const shell of this.localShells) {
      const threat = shellThreat(shell.position, shell.velocity, EMPLACEMENT_SHELL_GRAVITY, ground,
        shell.kind === 'mortar' ? MORTAR_BLAST_RADIUS : CANNON_BLAST_RADIUS);
      if (threat) this.incomingThreats.push({ ...threat, team: shell.team });
    }
    for (const grenade of this.localGrenades) {
      const threat = fragThreat(grenade.position, grenade.velocity, grenade.landedAt, this.localTime,
        GRENADE_LANDING_FUSE_SECONDS, ground, GRENADE_BLAST_RADIUS, GRENADE_GRAVITY);
      if (threat) this.incomingThreats.push({ ...threat, team: grenade.team });
    }
  }

  /** The squad leader of a follower, while that leader is still alive. */
  private botSquadLeader(bot: Bot): Bot | null {
    if (bot.isLeading) return null;
    return this.bots.find((other) => !other.isDead && other.team === bot.team
      && other.squadId === bot.squadId && other.isLeading) ?? null;
  }

  /**
   * Squad co-building: when a bot queues a multi-block position, the nearest
   * free squad mates take every other cell from the tail, so the wall goes up
   * from both ends at the same time. The leader keeps at least the first cell.
   */
  private shareBotBuildPlan(leader: Bot, queued: Array<{ x: number; y: number; z: number }>): void {
    if (queued.length < 2 || leader.carryingFlag || leader.tunnelRat) return;
    for (const mate of this.bots) {
      if (queued.length < 2) break;
      if (mate.isDead || mate.name === leader.name || mate.squadId !== leader.squadId
        || mate.team !== leader.team) continue;
      if (mate.isBuilding || mate.isDigging || mate.nestId || mate.carryingFlag
        || mate.inventoryBlocks <= 0 || mate.buildCooldown > 0) continue;
      if (mate.tacticalState === 'capturing' || mate.tacticalState === 'flanking'
        || mate.tacticalState === 'returning') continue;
      if (Math.hypot(mate.position.x - leader.position.x, mate.position.z - leader.position.z)
        > SQUAD_BUILD_SHARE_RADIUS) continue;
      // Keep the leader's first cell; hand the mate alternating cells from the tail.
      const share: Array<{ x: number; y: number; z: number }> = [];
      for (let i = queued.length - 1; i > 0 && share.length < 3; i -= 2) {
        share.push(queued.splice(i, 1)[0]);
      }
      if (share.length === 0) continue;
      mate.isBuilding = true;
      mate.isCrouching = false;
      mate.tacticalState = 'building';
      mate.tacticalStateTimer = 2.4;
      mate.buildCooldown = 4 + Math.random() * 2;
      mate.buildTimer = BOT_BUILD_BLOCK_SECONDS;
      mate.tacticalBlocksQueued = share;
      if (mate.bodyParts) {
        mate.bodyParts.blockGroup.visible = true;
        mate.bodyParts.weaponGroup.visible = false;
        mate.bodyParts.spadeGroup.visible = false;
      }
      this.updateBotNameTag(mate, '🧱 BUILDING TOGETHER', '#00e676');
    }
  }

  /**
   * Small-arms fear response: a body that just took a hit, lost health, and
   * has a shooter it can place breaks away from that shooter for a moment and
   * drops into cover afterwards. Shells and frags still own the faster
   * dodge path in updateBotIncoming; this fills the rifle-fire gap.
   */
  private updateBotUnderFire(bot: Bot, dt: number, enemyTarget: BotTarget | null): void {
    bot.coverTimer = Math.max(0, bot.coverTimer - dt);
    if (bot.nestId || bot.carryingFlag || bot.isBuilding || bot.isDigging) return;
    if (Date.now() - bot.lastDamageTime > 500 || bot.coverTimer > 0) return;
    let threatX: number | null = null;
    let threatZ = 0;
    if (bot.lastAttackerName && Date.now() - bot.lastAttackedAt < 1500) {
      if (bot.lastAttackerName === 'you' && bot.team !== this.playerTeam && !this.player.isDead) {
        threatX = this.player.position.x;
        threatZ = this.player.position.z;
      } else {
        const attacker = this.bots.find((other) => other.name === bot.lastAttackerName
          && !other.isDead && other.team !== bot.team);
        if (attacker) {
          threatX = attacker.position.x;
          threatZ = attacker.position.z;
        }
      }
    }
    if (threatX === null && enemyTarget) {
      threatX = enemyTarget.pos.x;
      threatZ = enemyTarget.pos.z;
    }
    if (threatX === null) return;
    const distance = Math.hypot(bot.position.x - threatX, bot.position.z - threatZ);
    const hpFraction = bot.hp / bot.maxHp;
    // A scratch at long range does not break a body; a real hit or a hurt
    // body near the shooter does.
    if (hpFraction > 0.6 && distance > 48) return;
    let awayX = bot.position.x - threatX;
    let awayZ = bot.position.z - threatZ;
    const awayLen = Math.hypot(awayX, awayZ);
    if (awayLen < 0.01) {
      awayX = -Math.sin(bot.mesh.rotation.y);
      awayZ = -Math.cos(bot.mesh.rotation.y);
    } else {
      awayX /= awayLen;
      awayZ /= awayLen;
    }
    // Try a few break directions (away, either side, then diagonals and the
    // axes). Prefer a free spot with a solid block between the body and the
    // threat; if none has cover, take the first free one.
    const dirs = [
      { x: awayX, z: awayZ },
      { x: -awayZ, z: awayX },
      { x: awayZ, z: -awayX },
      { x: (awayX - awayZ) * 0.7071, z: (awayZ + awayX) * 0.7071 },
      { x: (awayX + awayZ) * 0.7071, z: (awayZ - awayX) * 0.7071 },
      { x: 0, z: awayZ > 0 ? 1 : -1 },
      { x: awayX > 0 ? 1 : -1, z: 0 },
    ];
    const canTestSolid = typeof this.world.isSolid === 'function';
    const hasCover = (x: number, z: number): boolean => {
      if (!canTestSolid) return false;
      const dx = threatX! - x, dz = threatZ - z;
      const len = Math.hypot(dx, dz);
      if (len < 0.01) return false;
      const lowY = Math.round(bot.position.y + 0.45);
      const highY = Math.round(bot.position.y + 1.65);
      for (let d = 0.7; d <= Math.min(4, len); d += 0.5) {
        const px = Math.round(x + (dx / len) * d);
        const pz = Math.round(z + (dz / len) * d);
        if (this.world.isSolid(px, lowY, pz) || this.world.isSolid(px, highY, pz)) return true;
      }
      return false;
    };
    const freeDirs = dirs.filter((option) => !this.checkBotVoxelCollision(
      bot.position.x + option.x * 1.5, bot.position.y, bot.position.z + option.z * 1.5, bot.name));
    if (freeDirs.length === 0) return;
    const free = freeDirs.find((option) => hasCover(
      bot.position.x + option.x * 1.5, bot.position.z + option.z * 1.5)) ?? freeDirs[0];
    bot.fleeX = free.x;
    bot.fleeZ = free.z;
    bot.fleeUntil = this.localTime + (hpFraction < BOT_WOUNDED_HP_FRACTION ? 2.2 : 1.4);
    bot.coverTimer = 3.2;
    bot.isCrouching = true;
    bot.crouchTimer = 1.2;
    this.updateBotNameTag(bot, hpFraction < BOT_WOUNDED_HP_FRACTION
      ? '🏃 TACTICAL RETREAT' : '💥 TAKING COVER', '#ff6b35');
  }

  /** A body standing in a landing ring breaks sideways and loses its aim for a
   *  moment: a round it can see coming should not be a free hit on a bot that
   *  was only ever walking in a straight line. A gunner cannot leave the seat,
   *  so it only loses the aim. */
  private updateBotIncoming(bot: Bot, dt: number): void {
    bot.suppressionTimer = Math.max(0, bot.suppressionTimer - dt);
    let threat: IncomingThreatSource | null = null;
    let nearest = Infinity;
    for (const ring of this.incomingThreats) {
      if (ring.team === bot.team) continue;
      const distance = Math.hypot(bot.position.x - ring.x, bot.position.z - ring.z);
      if (distance > ring.radius || distance >= nearest) continue;
      threat = ring;
      nearest = distance;
    }
    if (!threat) return;
    bot.suppressionTimer = Math.max(bot.suppressionTimer, INBOUND_SUPPRESS_SECONDS);
    // Already breaking, or pinned in a seat: the aim is spoiled, but the break
    // is not re-aimed every frame — a slow round would steer the body around
    // for the whole of its flight instead of one step out of the ring.
    if (bot.nestId || this.localTime < bot.dodgeUntil) return;
    // Away from the ring is the shortest way out; a wall there means going
    // sideways rather than back through the blast.
    const away = incomingDodge(bot.position, threat);
    const options = [
      away,
      { x: -away.z, z: away.x },
      { x: away.z, z: -away.x },
    ];
    const free = options.find((option) => !this.checkBotVoxelCollision(
      bot.position.x + option.x * 1.5, bot.position.y, bot.position.z + option.z * 1.5, bot.name));
    if (!free) return;
    bot.dodgeX = free.x;
    bot.dodgeZ = free.z;
    bot.dodgeUntil = this.localTime + INBOUND_DODGE_SECONDS;
    this.updateBotNameTag(bot, '💥 TAKING COVER', '#f97316');
  }

  /** Offline twin of the server's spawn shield: a fresh body cannot be hurt
   *  for `SPAWN_PROTECTION_SECONDS`, and its own shot ends the shield early so
   *  it can never be used as an attack shield. Online the server owns it. */
  private grantLocalSpawnShield(): void {
    if (this.gameMode === 'online' || this.gameMode === 'singleplayer') return;
    this.localSpawnShieldUntil = Date.now() + SPAWN_PROTECTION_SECONDS * 1000;
    this.spawnProtected = true;
    this.emitState();
  }

  /** Drop the local shield early (the player's own shot). Online the server
   *  owns the flag, so this never writes it there. */
  private clearLocalSpawnShield(): void {
    if (this.gameMode === 'online' || !this.spawnProtected) return;
    this.localSpawnShieldUntil = 0;
    this.spawnProtected = false;
    this.emitState();
  }

  private localSpawnShielded(): boolean {
    return this.gameMode !== 'online' && this.localSpawnShieldUntil > Date.now();
  }

  /** Close the local shield when its window ends, so the HUD badge and the
   *  damage guard read one timestamp. */
  private updateLocalSpawnShield(): void {
    if (this.gameMode === 'online' || !this.spawnProtected) return;
    if (this.localSpawnShieldUntil > Date.now()) return;
    this.localSpawnShieldUntil = 0;
    this.spawnProtected = false;
    this.emitState();
  }

  /** Out-of-combat healing for the player and every bot. The server's health
   *  pass runs the same shared rule, so a Dev Mode body heals at the delay and
   *  rate an online one does. Online, the server owns every hp value. */
  private updateLocalHealing(dt: number): void {
    const now = Date.now();
    // A spectator's body is out of the round: it stays where it stood and does
    // not heal while the camera flies.
    if (!this.player.isDead && !this.isSpectating) {
      this.player.hp = healedHp(this.player.hp, this.player.maxHp, (now - this.playerLastHitAt) / 1000, dt);
    }
    for (const bot of this.bots) {
      if (bot.isDead) continue;
      const showed = Math.round(bot.hp);
      bot.hp = healedHp(bot.hp, bot.maxHp, (now - bot.lastDamageTime) / 1000, dt);
      // The overhead bar is painted, not drawn per frame: repaint on a whole
      // hit point, with the callout it already carries.
      if (Math.round(bot.hp) !== showed && bot.lastTagAction) {
        this.updateBotNameTag(bot, bot.lastTagAction, bot.lastTagColor ?? '#60a5fa');
      }
    }
  }

  // ---------------- Offline bot field works ----------------

  /** Adapter from the client voxel world to the shared field-works planners.
   *  Heights use the planners' first-air-cell convention (ServerWorld's
   *  getGroundHeight), one above the local top-solid + 0.5 stand height. */
  private botWorkWorld(): WorkWorld {
    const world = this.world;
    return {
      groundAt: (x, z) => Math.floor(world.getGroundHeight(x, z)) + 1,
      isSolid: (x, y, z) => world.isSolid(x, y, z),
      isBuilt: (x, y, z) => world.getVoxel(x, y, z)?.type === VOXEL_BUILT,
      canBuild: (x, y, z) => world.canBuild(x, y, z),
      groundBelowAt: (x, y, z) => {
        const h = world.getGroundHeightBelow(x, y, z);
        return h > 0 ? Math.floor(h + 0.5) : undefined;
      },
    };
  }

  /** The server's spawn build-free zone, in offline coordinates. */
  private localInSpawnBuildZone(team: Team, z: number): boolean {
    return team === 'blue'
      ? z <= BLUE_SPAWN_Z_MAX + BOT_SPAWN_BUILD_CLEARANCE
      : z >= RED_SPAWN_Z_MIN - BOT_SPAWN_BUILD_CLEARANCE;
  }

  /** True when a cell sits inside the body's own 1.8 m column. */
  private cellOverlapsBot(cell: { x: number; y: number; z: number }, bot: Bot): boolean {
    const feetY = Math.floor(bot.position.y);
    const headY = Math.floor(bot.position.y + 1.8);
    return cell.x >= Math.floor(bot.position.x - 0.4)
      && cell.x <= Math.floor(bot.position.x + 0.4)
      && cell.z >= Math.floor(bot.position.z - 0.4)
      && cell.z <= Math.floor(bot.position.z + 0.4)
      && cell.y >= feetY && cell.y <= headY;
  }

  /** True when this column already holds a built block in the home-line band. */
  private columnHasBuilt(x: number, z: number): boolean {
    for (let y = GROUND_LEVEL - 4; y <= GROUND_LEVEL + 8; y++) {
      if (this.world.getVoxel(x, y, z)?.type === VOXEL_BUILT) return true;
    }
    return false;
  }

  /** Where a defender holds: a firing bay on its home-line lane, or the base
   *  engineer's bunker site. */
  private localBotDefendPost(bot: Bot): { x: number; z: number } {
    const home = bot.team === 'blue' ? BLUE_FLAG_POS : RED_FLAG_POS;
    if (bot.job === 'base') {
      if (bot.basePost) return { x: bot.basePost.x, z: bot.basePost.z };
      const towardEnemy = bot.team === 'blue' ? 1 : -1;
      return {
        x: Math.round(home.x + bot.jobSide * 7),
        z: Math.round(home.z + towardEnemy * 12),
      };
    }
    const { lineZ } = homeLineRows(bot.team, home.z);
    return { x: bot.lineLane, z: lineZ };
  }

  /** Cells already queued in a teammate's work plan, so two builders do not
   *  race for the same block. */
  private localClaimedCells(bot: Bot): Set<string> {
    const claimed = new Set<string>();
    for (const other of this.bots) {
      if (other === bot || other.team !== bot.team || !other.work) continue;
      for (const c of other.work.build) claimed.add(`${c.x},${c.y},${c.z}`);
      for (const c of other.work.dig) claimed.add(`${c.x},${c.y},${c.z}`);
    }
    return claimed;
  }

  /** Plan the next home-line repair or trench-floor dig for a defender. Own
   *  lane first, then the other lanes nearest-first; null when the line is
   *  complete. */
  private planLocalLineWork(bot: Bot): LocalBotWork | null {
    const world = this.botWorkWorld();
    const homeZ = bot.team === 'blue' ? BLUE_FLAG_POS.z : RED_FLAG_POS.z;
    const homeX = bot.team === 'blue' ? BLUE_FLAG_POS.x : RED_FLAG_POS.x;
    const { lineZ } = homeLineRows(bot.team, homeZ);
    const order = [...homeLineLaneCentres(homeX)].sort((a, b) =>
      Math.abs(a - bot.lineLane) - Math.abs(b - bot.lineLane));
    const own = order.indexOf(bot.lineLane);
    if (own > 0) {
      order.splice(own, 1);
      order.unshift(bot.lineLane);
    }
    const towardEnemy: 1 | -1 = bot.team === 'blue' ? 1 : -1;
    const { wallZ } = homeLineRows(bot.team, homeZ);
    const budget = Math.max(0, bot.inventoryBlocks);
    const claimed = this.localClaimedCells(bot);
    const free = (c: WorkCell): boolean => !claimed.has(`${c.x},${c.y},${c.z}`);
    for (const laneX of order) {
      const plan = planHomeLineRepair(world, {
        team: bot.team, homeX, lineZ, laneX, budget,
      });
      if (plan) {
        const build = plan.build.filter(free);
        const dig = plan.dig.filter(free);
        if (build.length === 0 && dig.length === 0) continue;
        return {
          kind: 'trench',
          build,
          dig,
          pace: 0,
          center: { x: bot.lineLane, z: lineZ },
          onLine: true,
          failures: 0,
        };
      }
      if (plan) continue; // complete lane or complete line
      // No lane started here yet: raise the full 9-wide home-line lane with
      // its firing bays, the same wall the server's first engineer lays.
      // Never stack a new wall on a column that already holds built blocks.
      let dirty = false;
      for (let dx = -HOME_LINE_HALF; dx <= HOME_LINE_HALF; dx++) {
        if (this.columnHasBuilt(laneX + dx, wallZ)) { dirty = true; break; }
      }
      if (dirty) continue;
      const cells = planFireTrench(world, {
        team: bot.team, center: { x: laneX, z: lineZ }, towardEnemy, budget,
        half: HOME_LINE_HALF,
      }).filter(free);
      if (cells.length === 0 || cells.length > budget) continue;
      if (cells.some((c) => this.localInSpawnBuildZone(bot.team, c.z)
        || this.world.isSolid(c.x, c.y, c.z))) continue;
      if (!workIsViable(world, 'trench', cells)) continue;
      const dig = planFoxhole(world, {
        team: bot.team, center: { x: laneX, z: lineZ }, towardEnemy, cells,
      }).filter(free);
      return {
        kind: 'trench', build: cells, dig, pace: 0,
        center: { x: bot.lineLane, z: lineZ },
        onLine: true,
        failures: 0,
      };
    }
    return null;
  }

  /** Plan the base engineer's firing-port bunker, or the remaining cells of
   *  the one it already started (the plan is kept across respawns). */
  private planLocalBaseWork(bot: Bot): LocalBotWork | null {
    const world = this.botWorkWorld();
    const home = bot.team === 'blue' ? BLUE_FLAG_POS : RED_FLAG_POS;
    const towardEnemy: 1 | -1 = bot.team === 'blue' ? 1 : -1;
    if (bot.basePlan && bot.basePost) {
      const remaining = bot.basePlan.filter((cell) =>
        this.world.getVoxel(cell.x, cell.y, cell.z)?.type !== VOXEL_BUILT);
      if (remaining.length === 0) return null;
      return {
        kind: 'bunker-ports', build: remaining, dig: [], pace: 0,
        center: { ...bot.basePost }, onLine: false, failures: 0,
      };
    }
    const dxs = bot.jobSide >= 0
      ? [7, 10, 13, 4, -7, -10, 0]
      : [-7, -10, -13, -4, 7, 10, 0];
    const kinds: StructureKind[] = ['bunker-ports', 'bunker'];
    for (const kind of kinds) {
      for (const dz of [12, 15, 10, 18]) {
        for (const dx of dxs) {
          const center = {
            x: Math.round(home.x + dx),
            z: Math.round(home.z + towardEnemy * dz),
          };
          if (isWorkshopProtectedCell(center.x, center.z)) continue;
          if (this.localInSpawnBuildZone(bot.team, center.z)) continue;
          let dirty = false;
          for (let ox = -3; ox <= 3; ox++) {
            if (this.columnHasBuilt(center.x + ox, center.z + towardEnemy * 2)) { dirty = true; break; }
          }
          if (dirty) continue;
          const cells = planWorkStructure(world, kind, {
            team: bot.team, center, towardEnemy, budget: bot.inventoryBlocks,
          });
          if (cells.length === 0 || cells.length > bot.inventoryBlocks) continue;
          if (cells.some((c) => this.localInSpawnBuildZone(bot.team, c.z)
            || this.world.isSolid(c.x, c.y, c.z))) continue;
          if (!workIsViable(world, kind, cells)) continue;
          bot.basePost = { ...center };
          bot.basePlan = cells.map((c) => ({ ...c }));
          return {
            kind, build: cells, dig: [], pace: 0,
            center, onLine: false, failures: 0,
          };
        }
      }
    }
    return null;
  }

  /** Plan a forward firebase for an assault engineer: a small firing trench
   *  with its foxhole, 40-95 m short of the enemy stand. */
  private planLocalFoxhole(bot: Bot): LocalBotWork | null {
    const world = this.botWorkWorld();
    const enemy = bot.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    const towardEnemy: 1 | -1 = bot.team === 'blue' ? 1 : -1;
    const distEnemy = Math.hypot(bot.position.x - enemy.x, bot.position.z - enemy.z);
    if (distEnemy < BOT_FOXHOLE_MIN_METRES || distEnemy > BOT_FOXHOLE_MAX_METRES) return null;
    if (this.localInSpawnBuildZone(bot.team, bot.position.z)) return null;
    const center = { x: Math.round(bot.position.x), z: Math.round(bot.position.z) };
    // Never start on a column that already holds a wall: a second structure
    // would stack on the old one and raise a spire.
    for (let dx = -3; dx <= 3; dx++) {
      if (this.columnHasBuilt(center.x + dx, center.z + towardEnemy * 2)) return null;
    }
    const half = bot.inventoryBlocks >= 16 ? 3 : 2;
    const cells = planFireTrench(world, {
      team: bot.team, center, towardEnemy, budget: bot.inventoryBlocks, half,
    });
    if (cells.length === 0 || cells.length > bot.inventoryBlocks) return null;
    if (!workIsViable(world, 'trench', cells)) return null;
    const dig = planFoxhole(world, { team: bot.team, center, towardEnemy, cells });
    return {
      kind: 'trench', build: cells, dig, pace: 0,
      center, onLine: false, failures: 0,
    };
  }

  /**
   * True when a runner (attacker or flanker) without the flag is close enough
   * to the enemy stand that the flag run owns the body. The server's GRABFLAG
   * state does the same: it takes no field work, no build errand and no gun
   * seat on the way in.
   */
  private botFlagRunOwnsBody(bot: Bot): boolean {
    if (bot.carryingFlag) return false;
    if (bot.role !== 'attacker' && bot.role !== 'flanker') return false;
    const stand = bot.team === 'blue' ? RED_FLAG_POS : BLUE_FLAG_POS;
    return Math.hypot(bot.position.x - stand.x, bot.position.z - stand.z) <= BOT_FLAG_RUN_OWNS_BODY_METRES;
  }

  /** Try to hand a defender or assault engineer its next field-work plan. */
  private startLocalBotWork(bot: Bot): boolean {
    if (bot.work || bot.isBuilding || bot.isDigging || bot.carryingFlag) return false;
    if (this.botFlagRunOwnsBody(bot)) return false;
    if (this.localTime < bot.workSearchAt) return false;
    bot.workSearchAt = this.localTime + 1.5 + Math.random() * 0.8;
    if (bot.inventoryBlocks < 4) return false;
    if (bot.job === 'foxhole') {
      if (bot.fortifyStage > 0 || bot.inventoryBlocks < 8) return false;
      if (this.localTime < bot.postHoldUntil) return false;
      const work = this.planLocalFoxhole(bot);
      if (!work) return false;
      bot.work = work;
      bot.fortifyStage = 1;
      bot.tacticalState = 'digging';
      this.updateBotNameTag(bot, '⛏️ DIGGING FOXHOLE', '#ffab00');
      return true;
    }
    if (bot.job === 'base') {
      const post = this.localBotDefendPost(bot);
      if (Math.hypot(bot.position.x - post.x, bot.position.z - post.z) > 12) return false;
      const work = this.planLocalBaseWork(bot);
      if (!work) return false;
      bot.work = work;
      bot.tacticalState = 'building';
      this.updateBotNameTag(bot, '🧱 BUILDING BUNKER', '#00e676');
      return true;
    }
    if (bot.job === 'line' || bot.job === 'holder') {
      const post = this.localBotDefendPost(bot);
      if (Math.hypot(bot.position.x - post.x, bot.position.z - post.z) > 18) return false;
      const work = this.planLocalLineWork(bot);
      if (!work) return false;
      bot.work = work;
      bot.tacticalState = work.dig.length > 0 && work.build.length === 0 ? 'digging' : 'building';
      this.updateBotNameTag(bot,
        work.dig.length > 0 && work.build.length === 0 ? '⛏️ DIGGING TRENCH' : '🧱 BUILDING TRENCH',
        '#00e676');
      return true;
    }
    return false;
  }

  /**
   * A bot that has not moved, shot or worked a plan for
   * BOT_IDLE_WATCHDOG_SECONDS is a wasted slot: a finished cover build still
   * held in 'building', a stale waypoint, an errand with no way to walk it.
   * The watchdog drops whatever holds the body and gives it an errand that
   * walks, the same rule the server bot runs. Taking the errand restarts the
   * clock, so a body that still cannot move is retried after another full
   * window instead of every frame.
   */
  private wakeIdleBot(bot: Bot): void {
    const t = this.localTime;
    // A live plan, a cover build, a dig or a timed firebase hold is work in
    // progress, even while the body stands over it.
    if (bot.work || bot.isBuilding || bot.isDigging || bot.postHoldUntil > t) {
      bot.lastUsefulAt = t;
      return;
    }
    if (t - bot.lastUsefulAt < BOT_IDLE_WATCHDOG_SECONDS) return;
    bot.lastUsefulAt = t;
    if (bot.carryingFlag) {
      // The run home is the one errand a carrier never drops.
      const home = bot.team === 'blue' ? BLUE_FLAG_POS : RED_FLAG_POS;
      bot.targetPos.set(home.x + bot.laneOffset * 0.25, 0, home.z);
      bot.tacticalState = 'returning';
      return;
    }
    // A seated gunner or a crew member at a gun stands still on purpose.
    if (bot.nestId) return;
    // A defender holding its post is not idle.
    if (bot.tacticalState === 'defending') return;
    // Gun crew and seated gunners stand still on purpose.
    if (bot.role === 'support') return;
    // Drop the errand that is not moving the body.
    bot.work = null;
    bot.isBuilding = false;
    bot.buildTimer = 0;
    bot.tacticalBlocksQueued = [];
    bot.isDigging = false;
    bot.digTarget = null;
    if (bot.bodyParts) {
      bot.bodyParts.weaponGroup.visible = true;
      bot.bodyParts.spadeGroup.visible = false;
      bot.bodyParts.blockGroup.visible = false;
    }
    // Then take one that walks: push to the enemy flag and flank sometimes.
    const enemyFlag = bot.team === 'blue' ? this.redFlag : this.blueFlag;
    if (enemyFlag) {
      bot.role = 'attacker';
      this.pushBotToEnemyFlag(bot, true);
      return;
    }
    const post = this.localBotDefendPost(bot);
    bot.targetPos.set(post.x, 0, post.z);
    bot.tacticalState = 'defending';
    bot.tacticalStateTimer = 6 + Math.random() * 4;
    this.updateBotNameTag(bot, '🛡️ RETURNING TO POST', '#2979ff');
  }

  /** Send a finished/idle bot to the enemy flag: pick a lane or flank, set
   *  state, and point it at the stand. Shared by finishBotWork, wakeIdleBot and
   *  the defender branch so the push behaviour lives in one place. */
  private pushBotToEnemyFlag(bot: Bot, rushing = false): void {
    const enemyFlag = bot.team === 'blue' ? this.redFlag : this.blueFlag;
    if (!enemyFlag) return;
    const run = this.botRunTarget(bot, enemyFlag.currentPos, 1);
    bot.targetPos.set(run.x, 0, run.z);
    if (bot.role === 'defender') bot.role = 'attacker';
    // Squad role steers the errand: scouts rush the stand, flankers take the
    // wide leg.
    const flankChance = bot.squadRole === 'flanker' ? 0.7 : (bot.squadRole === 'scout' ? 0.1 : 0.35);
    bot.tacticalState = Math.random() < flankChance ? 'flanking' : 'capturing';
    if (bot.tacticalState === 'flanking' && bot.flankSide === 0) {
      bot.flankSide = bot.strafeDirection || (Math.random() < 0.5 ? -1 : 1);
    }
    bot.tacticalStateTimer = 8 + Math.random() * 4;
    bot.behaviorState = 'rushFlag';
    bot.postHoldUntil = 0;
    if (bot.bodyParts) {
      bot.bodyParts.weaponGroup.visible = true;
      bot.bodyParts.blockGroup.visible = false;
      bot.bodyParts.spadeGroup.visible = false;
    }
    const label = bot.tacticalState === 'flanking'
      ? '🏹 FLANKING TO FLAG'
      : (rushing ? '🚩 RUSHING FLAG' : '🚩 PUSHING TO FLAG');
    this.updateBotNameTag(bot, label, bot.tacticalState === 'flanking' ? '#b388ff' : '#ffd700');
  }

  /** Put the tools away when a field-work plan is done and take the post. */
  private finishBotWork(bot: Bot, work: LocalBotWork): void {
    bot.work = null;
    if (bot.bodyParts) {
      bot.bodyParts.blockGroup.visible = false;
      bot.bodyParts.spadeGroup.visible = false;
      bot.bodyParts.weaponGroup.visible = true;
    }
    bot.workSearchAt = this.localTime + (bot.role === 'attacker' ? 2 + Math.random() : 0.8);
    bot.isCrouching = false;
    bot.crouchTimer = 0;
    if (bot.role === 'attacker') {
      // A forward firebase is held for a few seconds of fire before the push.
      bot.postHoldUntil = this.localTime + BOT_FIREBASE_HOLD_SECONDS;
      bot.targetPos.set(work.center.x, 0, work.center.z);
      bot.tacticalState = 'shooting';
      this.updateBotNameTag(bot, '🎯 HOLDING FIREBASE', '#ff6d00');
      return;
    }
    // A defender or builder that finished its work pushes to the enemy flag
    // when there is no next work plan. Finished builders must not stay still.
    if (this.startLocalBotWork(bot)) return;
    const enemyFlag = bot.team === 'blue' ? this.redFlag : this.blueFlag;
    if (!enemyFlag) {
      const post = this.localBotDefendPost(bot);
      bot.targetPos.set(post.x, 0, post.z);
      bot.tacticalState = 'defending';
      bot.tacticalStateTimer = 3 + Math.random() * 2;
      this.updateBotNameTag(bot, work.onLine ? '🛡️ HOLDING LINE' : '🛡️ HOLDING BUNKER', '#2979ff');
      return;
    }
    this.pushBotToEnemyFlag(bot);
  }

  /**
   * Run an active field-work plan: dig or place one cell per build beat while
   * moving along the site. Returns true while the plan owns the bot's
   * decision: the caller skips the panic-cover and objective rolls.
   */
  private updateBotWork(
    bot: Bot,
    enemyTarget: BotTarget | null,
    distToEnemy: number,
    dt: number,
  ): boolean {
    const work = bot.work;
    if (!work) return false;
    const towardEnemy = bot.team === 'blue' ? 1 : -1;
    const nextDig = work.dig[0];
    const nextBuild = work.build[0];

    // Combat pauses the tools: the body holds its ground and answers fire,
    // and the plan resumes when the fight allows.
    if (enemyTarget && distToEnemy < BOT_WORK_PAUSE_RANGE) {
      // Hold where the body stands: running for the lane post under fire
      // would cross the bullets instead of using the wall already up.
      const hold = work.onLine
        ? { x: Math.round(bot.position.x), z: Math.round(bot.position.z) }
        : work.center;
      bot.targetPos.set(hold.x, 0, hold.z);
      bot.tacticalState = 'shooting';
      if (bot.bodyParts) {
        bot.bodyParts.weaponGroup.visible = true;
        bot.bodyParts.spadeGroup.visible = false;
        bot.bodyParts.blockGroup.visible = false;
      }
      this.updateBotNameTag(bot, '🎯 SHOOTING', '#ff3d00');
      return true;
    }

    let tx: number;
    let tz: number;
    if (nextDig) {
      tx = nextDig.x;
      tz = nextDig.z;
    } else if (nextBuild) {
      // Stand on the level rear bank 3.2 m behind the cell being placed: out
      // of the block's way, and never walking across the dug trench or a bay
      // fire step that is two blocks above the trench floor.
      tx = nextBuild.x;
      tz = nextBuild.z - towardEnemy * 3.2;
    } else {
      this.finishBotWork(bot, work);
      return true;
    }
    bot.targetPos.set(tx, 0, tz);
    const digging = !!nextDig;
    bot.tacticalState = digging ? 'digging' : 'building';
    if (bot.bodyParts) {
      bot.bodyParts.weaponGroup.visible = false;
      bot.bodyParts.spadeGroup.visible = digging;
      bot.bodyParts.blockGroup.visible = !digging;
    }
    this.updateBotNameTag(bot,
      digging ? '⛏️ DIGGING TRENCH' : '🧱 BUILDING POSITION',
      digging ? '#ffab00' : '#00e676');

    work.pace = Math.min(BOT_BUILD_BLOCK_SECONDS, work.pace + dt);
    if (work.pace < BOT_BUILD_BLOCK_SECONDS) return true;
    const reach = Math.hypot(bot.position.x - tx, bot.position.z - tz);
    if (digging) {
      const cell = nextDig;
      if (!this.world.isSolid(cell.x, cell.y, cell.z)) {
        work.dig.shift();
        work.pace = 0;
        return true;
      }
      if (reach > 3.4) return true; // walk into spade reach first
      const voxel = this.world.getVoxel(cell.x, cell.y, cell.z);
      if (!voxel || voxel.type === VOXEL_BUILT || !this.world.canDig(cell.x, cell.y, cell.z)) {
        work.dig.shift();
        work.pace = 0;
        return true;
      }
      this.debrisMode = 'none';
      this.world.setVoxel(cell.x, cell.y, cell.z, 0);
      this.soundAt({ x: cell.x, y: cell.y, z: cell.z }, (distance, pan) => this.sounds.spadeHit(distance, pan));
      work.dig.shift();
      work.pace = 0;
      // The soil pays for the parapet, capped at this life's budget.
      bot.inventoryBlocks = Math.min(bot.blockBudget, bot.inventoryBlocks + 1);
      this.resolveBotVoxelPenetration(bot);
      return true;
    }
    const cell = nextBuild!;
    if (this.world.isSolid(cell.x, cell.y, cell.z)) {
      work.build.shift(); // someone else already filled it
      work.pace = 0;
      work.failures = 0;
      return true;
    }
    if (reach > 3.6) return true; // walk to the bank behind the cell first
    if (this.cellOverlapsBot(cell, bot)) return true; // never bury the body
    if (this.canPlaceBlock(cell.x, cell.y, cell.z, bot)) {
      this.world.setVoxel(cell.x, cell.y, cell.z, VOXEL_BUILT);
      this.soundAt({ x: cell.x, y: cell.y, z: cell.z }, (distance, pan) => this.sounds.buildPlace(distance, pan));
      bot.inventoryBlocks = Math.max(0, bot.inventoryBlocks - 1);
      this.resolveBotVoxelPenetration(bot);
      work.build.shift();
      work.pace = 0;
      work.failures = 0;
    } else {
      // Blocked by support or another body: give it a beat, then move on; a
      // later repair look puts the cell back.
      work.failures += 1;
      if (work.failures > 8) {
        work.build.shift();
        work.failures = 0;
      }
      work.pace = 0;
    }
    return true;
  }

  private updateBots(dt: number): void {
    const friendlyFlag = (team: Team) => team === 'blue' ? this.blueFlag : this.redFlag;
    const enemyFlag = (team: Team) => team === 'blue' ? this.redFlag : this.blueFlag;
    // One assignment pass for both teams; the tasks themselves run below.
    this.assignBotLogisticsTasks();
    this.assignBotGunSupply();
    this.refreshIncomingThreats();

    for (let i = 0; i < this.bots.length; i++) {
      const bot = this.bots[i];
      // Nothing else writes a bot's ground speed: every walking, knockback and
      // dodge path moves the body directly. The lead solvers aim with it, so
      // measure it from where the body stood on the last frame; a seat, a
      // respawn or a jeep steps the body without running.
      const measured = measuredVelocity({ x: bot.trackX, z: bot.trackZ }, bot.position, dt);
      bot.velocity.x = measured.x;
      bot.velocity.z = measured.z;
      // Walking is work: a body that covers ground is not idle.
      if (Math.hypot(measured.x, measured.z) > 0.6) bot.lastUsefulAt = this.localTime;
      bot.trackX = bot.position.x;
      bot.trackZ = bot.position.z;
      // The frag cooldown runs for every live bot, including one riding, digging
      // or manning a gun: those paths own the frame but not the timer.
      bot.grenadeCooldown = Math.max(0, bot.grenadeCooldown - dt);
      // Incoming ordnance is read before any job owns the frame: a shell does
      // not wait for the digger or the gunner to finish.
      if (!bot.isDead) this.updateBotIncoming(bot, dt);

      // Riding shotgun: the jeep owns the body, so the foot AI stays out. A
      // tank's MG seat is not this branch: the gunner errand below has to keep
      // the frame, or the cupola bot is pinned but never pulls the trigger.
      const ride = this.localJeeps.find(vehicle => !vehicle.wreck && vehicle.kind !== 'tank' && vehicle.passengerId === bot.name);
      if (ride && !bot.isDead) {
        bot.position.set(ride.position.x, ride.position.y, ride.position.z);
        bot.mesh.position.copy(bot.position);
        bot.mesh.visible = false;
        continue;
      }

      // Respawn handling
      if (bot.isDead) {
        const passengerJeep = this.localJeeps.find(vehicle => vehicle.passengerId === bot.name);
        if (passengerJeep) passengerJeep.passengerId = null;
        if (this.botJeepMissions.has(bot.name)) this.abandonBotJeepMission(bot);
        this.botTankGunners.delete(bot.name);
        this.botGunSupply.delete(bot.name);
        bot.respawnTimer -= dt;
        if (bot.respawnTimer <= 0) {
          bot.isDead = false;
          if (this.customSettings) bot.maxHp = this.customSettings.botHp;
          bot.hp = bot.maxHp;
          // A fresh spawn gets the server's short shield; firing drops it.
          bot.spawnProtectedUntil = Date.now() + SPAWN_PROTECTION_SECONDS * 1000;
          bot.mesh.visible = true;
          this.restoreHitVoxelParts(bot.mesh);
          const spawnPos = this.getSafeSpawnPos(bot.team);
          bot.position.copy(spawnPos);
          bot.lastPos.copy(spawnPos);
          bot.stuckTimer = 0;
          bot.lastUsefulAt = this.localTime;
          bot.progressMoved = 0;
          bot.progressSeconds = 0;
          bot.slowStuck = false;
          bot.carryingFlag = false;
          if (bot.flagMesh) bot.flagMesh.visible = false;
          bot.reactionDelay = 0;
          bot.currentTargetKey = null;
          bot.consecutiveShots = 0;
          bot.suppressionTimer = 0;
          bot.dodgeUntil = 0;
          bot.fleeUntil = 0;
          bot.fleeX = 0;
          bot.fleeZ = 0;
          bot.coverTimer = 0;
          bot.lastAttackerName = null;
          bot.lastAttackedAt = 0;
          bot.mesh.position.copy(bot.position);
          bot.ammo = bot.maxAmmo;
          this.grantBotGrenades(bot);
          bot.isReloading = false;
          bot.reloadTimer = 0;
          bot.isDigging = false;
          bot.digTimer = 0;
          bot.digTarget = null;
          bot.nestId = null;
          bot.nestIdleTimer = 0;
          bot.nestCooldown = 0;
          bot.isBuilding = false;
          bot.buildTimer = 0;
          bot.buildTarget = null;
          bot.trenchDepth = 0;
          bot.isInTrench = false;
          bot.flankRoute = null;
          bot.flankProgress = 0;
          // A respawn starts a new run, so the leg it died on is dropped too.
          bot.flankPoint = null;
          bot.pitTimer = 0;
          bot.escapeRim = undefined;
          bot.escapeSwingAt = 0;
          bot.pitProbeAt = 0;
          bot.inventoryBlocks = this.customSettings
            ? (this.customSettings.betaRules ? BETA_BOT_BLOCKS : this.customSettings.botStartingBlocks)
            : (this.devMode
              ? DEV_MODE_BOT_BLOCKS
              : (this.betaDev ? BETA_BOT_BLOCKS : 14 + Math.floor(Math.random() * 10)));
          bot.blockBudget = bot.inventoryBlocks;
          // A new life starts no work plan; the finished bunker plan is kept.
          bot.work = null;
          bot.workSearchAt = 0;
          bot.fortifyStage = 0;
          bot.postHoldUntil = 0;
          bot.tacticalState = bot.role === 'defender' ? 'defending' : 'capturing';
          bot.tacticalStateTimer = 8 + Math.random() * 4;
          bot.buildCooldown = 2.0;
          bot.digCooldown = 3.0;
          bot.supplyCooldown = 0;
          bot.tacticalBlocksQueued = [];
          if (bot.bodyParts) {
            bot.bodyParts.weaponGroup.visible = true;
            bot.bodyParts.spadeGroup.visible = false;
            bot.bodyParts.blockGroup.visible = false;
          }
          this.updateBotNameTag(bot, bot.tacticalState === 'capturing' ? '🚩 RUSHING FLAG' : (bot.tacticalState === 'defending' ? '🛡️ DEFENDING' : '🎯 PATROLLING'), '#55aaff');
          // Face toward center/enemy territory
          const initialFacingDir = new THREE.Vector3(0, 0, bot.team === 'blue' ? 1 : -1);
          bot.mesh.rotation.y = Math.atan2(-initialFacingDir.x, -initialFacingDir.z);
        }
        continue;
      }

      // Safety: Void / fall check for bots. Bounds derive from the shared
      // WORLD_SIZE (map was enlarged; old hardcoded ±155 tele-killed bots in
      // the outer field that is now playable terrain).
      const VOID_BOUND = WORLD_SIZE / 2 - CHUNK_SIZE / 2;
      if (bot.position.y < WORLD_FLOOR_Y - 4 || bot.position.y > 60 || Math.abs(bot.position.x) > VOID_BOUND || Math.abs(bot.position.z) > VOID_BOUND) {
        bot.hp = 0;
        bot.isDead = true;
        // Falling out of the world is a death like any other: give the nest
        // seat up and leave a body, so the gun is not crewed by a ghost.
        if (bot.nestId) this.releaseBotNest(bot, false);
        this.spawnDeathVoxels(bot.mesh, bot.position);
        this.ragdolls.spawn(bot.mesh, bot.position, bot.mesh.rotation.y);
        bot.mesh.visible = false;
        bot.respawnTimer = 2; // Rapid recovery if fell into void
        this.bumpLocalStat(bot.name, 'deaths');
        if (bot.carryingFlag) {
          const carriedFlag = bot.team === 'blue' ? this.redFlag : this.blueFlag;
          if (carriedFlag) {
            this.resetFlagToBase(carriedFlag);
          }
          bot.carryingFlag = false;
        }
        continue;
      }

      // Spare workshop stock keeps the squad building: a bot with a spent
      // building stack draws the surplus before its next work plan.
      this.botDrawsWorkshopBlocks(bot);

      // A bot on a jeep errand skips the infantry AI entirely: it is walking to
      // the workshop, boarding, or driving, which is the whole point of it.
      const jeepMission = this.botJeepMissions.get(bot.name);
      if (jeepMission) { this.updateBotJeepMission(bot, jeepMission, dt); continue; }

      // The tank's second crewman walks to the cupola and then holds that seat.
      if (this.updateBotTankGunner(bot, dt)) continue;

      // Dev Mode's digger owns the frame the way a jeep errand does: it cuts
      // the straight line to the flag instead of walking the squad's lanes.
      if (this.updateBotTunnel(bot, dt)) continue;

      // A body at the bottom of a crater gets itself out before the rest of
      // the AI decides where to be: cut the lowest rim down, or stack a block
      // and climb where the rim may not be cut.
      if (this.updateBotEscape(bot, dt)) continue;

      // MG post duty: a bot manning a nest spends the frame shooting from it,
      // and one standing by a free nest climbs in. Both skip the foot AI.
      if (this.updateBotNest(bot, dt)) continue;

      // Workshop logistics: a miner walking natural ground and hauling its
      // carry also owns the frame, the way a jeep errand does.
      if (this.updateBotLogistics(bot, dt)) continue;

      // A shell-pack run to a dry gun is a detour off the same advance, so it
      // sits with the other jobs and hands the body back when it is done.
      if (this.updateBotGunSupply(bot, dt)) continue;

      const eFlag = enemyFlag(bot.team);
      const fFlag = friendlyFlag(bot.team);
      const homeBasePos = bot.team === 'blue' ? BLUE_FLAG_POS : RED_FLAG_POS;

      // Update cooldowns & state timer
      bot.buildCooldown = Math.max(0, bot.buildCooldown - dt);
      bot.digCooldown = Math.max(0, bot.digCooldown - dt);
      bot.supplyCooldown = Math.max(0, bot.supplyCooldown - dt);
      bot.jumpCooldown = Math.max(0, bot.jumpCooldown - dt);
      bot.tacticalStateTimer = Math.max(0, bot.tacticalStateTimer - dt);

      // Reload timer countdown
      if (bot.isReloading) {
        bot.reloadTimer -= dt;
        if (bot.reloadTimer <= 0) {
          bot.ammo = bot.maxAmmo;
          bot.isReloading = false;
        }
      }

      // Speech bubble timer & flinch handling
      if (bot.speechTimer > 0) {
        bot.speechTimer -= dt;
        if (bot.speechTimer <= 0) {
          bot.speechText = undefined;
          this.updateBotNameTag(bot, bot.tacticalState, bot.team === 'blue' ? '#60a5fa' : '#f87171');
        }
      }

      if (bot.flinchTimer > 0) {
        bot.flinchTimer -= dt;
        if (bot.bodyParts) {
          bot.bodyParts.head.rotation.x = Math.sin(bot.flinchTimer * 28) * 0.12;
        }
      }

      bot.combatJumpCooldown = Math.max(0, (bot.combatJumpCooldown || 0) - dt);

      // Find nearest enemy target with 360° awareness and wide FOV
      const enemyTarget = this.findNearestEnemy(bot);
      const distToEnemy = enemyTarget ? bot.position.distanceTo(enemyTarget.pos) : Infinity;
      const wasRecentlyHit = Date.now() - bot.lastDamageTime < 3200;
      this.updateBotUnderFire(bot, dt, enemyTarget);

      // A body that has done nothing for a while gets an errand that walks.
      this.wakeIdleBot(bot);

      // Dev Mode bots carry frags too. A lob is for a body that is behind cover
      // or packed with a squadmate: an exposed lone target is rifle work. The
      // nearest body is tried first, and a throw its own cover would swallow is
      // repositioned onto the next; a frag is spent only by a throw that goes.
      if (this.localGrenades.length < MAX_LIVE_GRENADES && botMayThrowGrenade(bot, this.devMode)) {
        for (const aim of this.findBotGrenadeAims(bot)) {
          if (!this.throwBotGrenade(bot, aim)) continue;
          bot.grenades -= 1;
          bot.grenadeCooldown = GRENADE_BOT_COOLDOWN_SECONDS;
          this.updateBotNameTag(bot, '🧨 GRENADE OUT', '#ff6d00');
          break;
        }
      }

      // Contextual radio callouts on enemy visual contact
      if (enemyTarget && distToEnemy < 38 && Date.now() - (bot.lastRadioCallTime || 0) > 11000) {
        bot.lastRadioCallTime = Date.now();
        const callout = enemyTarget.isPlayer
          ? '🎯 Visual on enemy operative! Fire at will!'
          : (distToEnemy < 16 ? '⚠️ Close quarters contact!' : '🎯 Hostile in sector! Engaging!');
        this.addRadioMessage(bot.name, callout, bot.team, bot);
      }

      // Strafe dodging timer (flips direction periodically like human players)
      bot.dodgeTimer -= dt;
      if (bot.dodgeTimer <= 0) {
        bot.strafeDirection = -bot.strafeDirection;
        bot.dodgeTimer = 1.0 + Math.random() * 1.4;
      }

      // Combat agility: dynamic bunny-hop jumps during firefights
      if (enemyTarget && distToEnemy < 35 && bot.grounded && bot.combatJumpCooldown <= 0
        && bot.pitTimer <= 0 && !bot.work) {
        if (bot.archetype === 'assault' || Math.random() < 0.35) {
          bot.velocity.y = 6.8;
          bot.grounded = false;
          bot.combatJumpCooldown = 2.2 + Math.random() * 2.5;
        }
      }

      // Human crouch-peek cycle during combat (or crouch behind cover). A
      // carrier keeps its feet: crouching drops it to a walk that cannot step up.
      if (enemyTarget && distToEnemy < 45 && !bot.work && !bot.carryingFlag) {
        bot.crouchTimer -= dt;
        if (bot.crouchTimer <= 0) {
          bot.isCrouching = !bot.isCrouching;
          bot.crouchTimer = bot.isCrouching ? (0.6 + Math.random() * 0.8) : (1.1 + Math.random() * 1.4);
        }
      } else if (!bot.isBuilding && !bot.isDigging && bot.tacticalState !== 'defending') {
        bot.isCrouching = false;
      }

      // TACTICAL OBJECTIVE DECISION-MAKING & DYNAMIC STATE TRANSITIONS
      const distToEFlag = Math.hypot(bot.position.x - eFlag.currentPos.x, bot.position.z - eFlag.currentPos.z);
      const distToHome = Math.hypot(bot.position.x - homeBasePos.x, bot.position.z - homeBasePos.z);
      // Smoothly blend lane offset to 0 as the bot approaches flag or base so it touches the exact coordinate!
      const flagApproachBlend = Math.max(0, Math.min(1, (distToEFlag - 5) / 25));
      const homeApproachBlend = Math.max(0, Math.min(1, (distToHome - 5) / 25));

      if (bot.tacticalState === 'capturing' || bot.tacticalState === 'flanking') {
        const run = this.botRunTarget(bot, eFlag.currentPos, flagApproachBlend);
        bot.targetPos.set(run.x, 0, run.z);
        if (bot.tacticalState === 'flanking' && bot.flankSide !== 0) {
          this.updateBotNameTag(bot, bot.flankSide > 0 ? '🏹 FLANKING LEFT' : '🏹 FLANKING RIGHT', '#b388ff');
        }
      } else if (bot.tacticalState === 'returning') {
        bot.targetPos.set(homeBasePos.x + bot.laneOffset * 0.25 * homeApproachBlend, 0, homeBasePos.z);
      }

      // Standing on the stand: walk the last metres onto the flag itself,
      // before a duel, a build or an escort can pull the body off it. The
      // pickup is automatic once inside its radius, so this step is the whole
      // difference between taking the flag and circling it.
      const enemyFlagWithinReach = !bot.carryingFlag && eFlag && !eFlag.carrier && !eFlag.isCaptured
        && distToEFlag <= BOT_FLAG_GRAB_RANGE;
      // Flag errands are role-gated like the server's: a home defender or gun
      // crew does not cross the map for a drop or a respawning flag, and a
      // far runner does not abandon its lane to chase a carrier it cannot catch.
      const fFlagCarrierPos = fFlag && fFlag.carrier
        ? (fFlag.carrier.isPlayer ? this.player.position : fFlag.carrier.bot?.position ?? null)
        : null;
      const fFlagCarrierDist = fFlagCarrierPos
        ? Math.hypot(bot.position.x - fFlagCarrierPos.x, bot.position.z - fFlagCarrierPos.z)
        : Infinity;
      // A teammate carrying the enemy flag (this is the carrier an escort follows).
      const eFlagCarrierPos = eFlag && eFlag.carrier
        ? (eFlag.carrier.isPlayer ? this.player.position : eFlag.carrier.bot?.position ?? null)
        : null;
      const mateCarrierDist = eFlagCarrierPos
        ? Math.hypot(bot.position.x - eFlagCarrierPos.x, bot.position.z - eFlagCarrierPos.z)
        : Infinity;
      const eDropDist = eFlag && eFlag.isDropped
        ? Math.hypot(bot.position.x - eFlag.currentPos.x, bot.position.z - eFlag.currentPos.z)
        : Infinity;
      const fDropDist = fFlag && fFlag.isDropped
        ? Math.hypot(bot.position.x - fFlag.currentPos.x, bot.position.z - fFlag.currentPos.z)
        : Infinity;
      const isHomeRole = bot.role === 'defender' || bot.role === 'support';
      const isRunner = bot.role === 'attacker' || bot.role === 'flanker';
      const runOwnsBody = isRunner && !bot.carryingFlag && this.botFlagRunOwnsBody(bot);
      if (runOwnsBody && (bot.work || bot.isBuilding || (bot.isDigging && !bot.tunnelRat))) {
        // The run owns the body: stop field work, cover and firebase hold and
        // put the tools away. The pit escape keeps its spade.
        bot.work = null;
        bot.isBuilding = false;
        bot.buildTimer = 0;
        bot.tacticalBlocksQueued = [];
        if (bot.isDigging) {
          bot.isDigging = false;
          bot.digTarget = null;
        }
        bot.postHoldUntil = 0;
        if (bot.bodyParts) {
          bot.bodyParts.weaponGroup.visible = true;
          bot.bodyParts.spadeGroup.visible = false;
          bot.bodyParts.blockGroup.visible = false;
        }
      }
      // One shared priority order for both hosts (src/shared/botGoals.ts).
      const localFlagGoal = chooseFlagGoal({
        carryingFlag: bot.carryingFlag,
        enemyFlagOnStand: !bot.carryingFlag && !!eFlag && !eFlag.carrier && !eFlag.isCaptured,
        enemyStandDistance: distToEFlag,
        enemyDropDistance: eDropDist,
        ownDropDistance: fDropDist,
        enemyCarrierDistance: fFlagCarrierDist,
        mateCarriesEnemyFlag: !!eFlag?.carrier,
        mateCarrierDistance: mateCarrierDist,
        enemyFlagRespawning: !!eFlag?.isCaptured,
        homeRole: isHomeRole,
        defender: bot.role === 'defender',
        runner: isRunner,
      }, LOCAL_FLAG_GOAL_RULES);
      if (localFlagGoal === 'GRAB_STAND') {
        bot.targetPos.set(eFlag.currentPos.x, 0, eFlag.currentPos.z);
        bot.tacticalState = 'capturing';
        bot.behaviorState = 'rushFlag';
        bot.tacticalStateTimer = Math.max(bot.tacticalStateTimer, 2);
        bot.isCrouching = false;
        this.updateBotNameTag(bot, '🚩 TAKING THE FLAG', '#ffd700');
      } else if (localFlagGoal === 'RETURN') {
        const gate = this.carrierLineGate(bot);
        if (gate) bot.targetPos.set(gate.x, 0, gate.z);
        else bot.targetPos.set(homeBasePos.x + bot.laneOffset * 0.25 * homeApproachBlend, 0, homeBasePos.z);
        bot.tacticalState = 'returning';
        bot.behaviorState = 'returnFlag';
        this.updateBotNameTag(bot, distToHome < 12 ? '🏃 SCORING CAPTURE!' : '🏃 RETURNING FLAG', '#e040fb');

        // Dynamic Tactical Cover: If pursued closely from behind, drop barricade behind!
        if (enemyTarget && distToEnemy < 18 && distToHome > 14 && bot.inventoryBlocks > 0 && bot.buildCooldown <= 0 && !bot.isBuilding) {
          const runDir = new THREE.Vector3(homeBasePos.x, 0, homeBasePos.z).sub(bot.position).setY(0).normalize();
          const backDist = 2.0;
          const backX = Math.round(bot.position.x - runDir.x * backDist);
          const backZ = Math.round(bot.position.z - runDir.z * backDist);
          const backY = Math.floor(this.world.getGroundHeight(backX, backZ)) + 1;
          if (this.canPlaceBlock(backX, backY, backZ)) {
            bot.isBuilding = true;
            bot.buildTimer = BOT_BUILD_BLOCK_SECONDS;
            bot.tacticalBlocksQueued = [{ x: backX, y: backY, z: backZ }];
            bot.buildCooldown = 4.5;
            if (bot.bodyParts) {
              bot.bodyParts.blockGroup.visible = true;
              bot.bodyParts.weaponGroup.visible = false;
              bot.bodyParts.spadeGroup.visible = false;
            }
            this.updateBotNameTag(bot, '🧱 RETREAT BARRICADE', '#00e676');
          }
        }
      } else if (localFlagGoal === 'INTERCEPT') {
        // PRIORITY 2: Friendly flag is stolen! Intercept enemy carrier!
        const fCarrier = fFlag?.carrier;
        const carrierPos = fCarrier ? (fCarrier.isPlayer ? this.player.position : fCarrier.bot?.position) : null;
        if (carrierPos) {
          bot.targetPos.copy(carrierPos);
        } else {
          bot.targetPos.set(eFlag.currentPos.x + bot.laneOffset * 0.25 * flagApproachBlend, eFlag.currentPos.y, eFlag.currentPos.z);
        }
        if (enemyTarget && distToEnemy < 40) {
          bot.tacticalState = 'shooting';
          this.updateBotNameTag(bot, '⚡ INTERCEPT SHOOTING', '#ff9100');
        } else {
          bot.tacticalState = 'capturing';
          this.updateBotNameTag(bot, '⚡ RUSH TO INTERCEPT', '#ff9100');
        }
      } else if (localFlagGoal === 'GRAB_DROP') {
        // PRIORITY 3: Enemy flag is dropped on the battlefield - rush to secure it!
        bot.targetPos.copy(eFlag.currentPos);
        bot.tacticalState = 'capturing';
        bot.behaviorState = 'rushFlag';
        this.updateBotNameTag(bot, '🚩 SECURE DROPPED FLAG', '#ffd700');
      } else if (localFlagGoal === 'RESCUE_OWN') {
        // PRIORITY 4: Friendly flag is dropped - rush to return it!
        bot.targetPos.copy(fFlag.currentPos);
        bot.tacticalState = 'returning';
        bot.behaviorState = 'returnFlag';
        this.updateBotNameTag(bot, '🛡️ RECOVER OUR FLAG', '#00e5ff');
      } else if (localFlagGoal === 'ESCORT') {
        // PRIORITY 5: Teammate has enemy flag! Screen the carrier and walk it home.
        // Stay close to the carrier: side-step to a wing when an enemy is near,
        // otherwise follow the carrier's flank so the carrier is not alone.
        const carrierPos = eFlagCarrierPos;
        if (carrierPos) {
          if (enemyTarget && distToEnemy < 45) {
            // Step between the carrier and the threat.
            const mx = (carrierPos.x + enemyTarget.pos.x) * 0.5;
            const mz = (carrierPos.z + enemyTarget.pos.z) * 0.5;
            bot.targetPos.set(mx, 0, mz);
          } else {
            // Trail the carrier on its wing.
            bot.targetPos.set(carrierPos.x + bot.laneOffset * 0.4, 0, carrierPos.z + bot.laneOffset * 0.4);
          }
        } else {
          bot.targetPos.set(homeBasePos.x + bot.laneOffset * 0.25 * homeApproachBlend, 0, homeBasePos.z);
        }
        bot.behaviorState = 'escort';
        if (enemyTarget && distToEnemy < 40) {
          bot.tacticalState = 'shooting';
          this.updateBotNameTag(bot, '🛡️ COVERING FIRE', '#ff3d00');
        } else {
          bot.tacticalState = 'capturing';
          this.updateBotNameTag(bot, '🛡️ ESCORTING FLAG', '#29b6f6');
        }
      } else if (localFlagGoal === 'WAIT_STAND') {
        // PRIORITY 6: Enemy flag is in respawn cooldown! Advance to enemy base and position ready to grab it instantly!
        bot.targetPos.set(eFlag.currentPos.x + Math.sin(bot.laneOffset) * 4, eFlag.currentPos.y, eFlag.currentPos.z + Math.cos(bot.laneOffset) * 4);
        bot.tacticalState = 'capturing';
        this.updateBotNameTag(bot, '⏳ AWAITING FLAG', '#ffd700');
      } else if (isRunner && !bot.carryingFlag && !bot.work && !bot.isBuilding && !bot.isDigging
        && distToEFlag > BOT_FLAG_GRAB_RANGE && bot.hp > bot.maxHp * 0.35
        && bot.tacticalState !== 'capturing' && bot.tacticalState !== 'flanking'
        && (runOwnsBody || this.localTime >= bot.postHoldUntil)) {
        // A runner's default errand is the enemy stand, the way the server's
        // GRABFLAG is. The objective re-rolls below only run when no enemy is
        // inside weapon range, so one sighting at 100 m used to freeze a runner
        // in 'shooting' for the rest of the match: it planted its feet, traded
        // fire and never came near the 14 m grab range. The run is re-asserted
        // here, so a rifle duel in the middle distance cannot own the body.
        const run = this.botRunTarget(bot, eFlag.currentPos, 1);
        bot.targetPos.set(run.x, 0, run.z);
        bot.tacticalState = 'capturing';
        bot.tacticalStateTimer = 8 + Math.random() * 4;
        bot.behaviorState = 'rushFlag';
        if (bot.bodyParts) {
          bot.bodyParts.weaponGroup.visible = true;
          bot.bodyParts.blockGroup.visible = false;
          bot.bodyParts.spadeGroup.visible = false;
        }
        this.updateBotNameTag(bot, '🚩 RUSHING FLAG', '#ffd700');
      } else if (bot.work && !runOwnsBody && this.updateBotWork(bot, enemyTarget, distToEnemy, dt)) {
        // Field works own the decision: dig or build one cell per beat.
      } else {
        // STANDARD COMBAT & OBJECTIVE CYCLE
        // Check combat engagements:
        const maxEngageDist = bot.weapon === 'rifle' ? 120 : 65;
        // A home defender only lets a fight in when the enemy is at the wire;
        // a long-range runner does not stop the line being built. The same
        // goes for an assault engineer inside its firebase band: it digs while
        // the enemy is still out of spade-fight range.
        const defendEngage = bot.role === 'defender' ? Math.min(maxEngageDist, 32) : maxEngageDist;
        const foxholeQuiet = bot.role === 'attacker' && bot.job === 'foxhole'
          && bot.fortifyStage === 0 && distToEnemy >= BOT_WORK_PAUSE_RANGE;
        if (enemyTarget && distToEnemy < defendEngage && !foxholeQuiet) {
          // Combat in progress!
          // A manned enemy gun inside 40m is a concrete threat, not scenery: the
          // server leaves its run for one (botUpdate spawns ENGAGE for a visible
          // manned nest and for one this close), so this bot leaves the run too
          // instead of only adding the gun to the nearest-target pile.
          const engagingGun = !!enemyTarget.emplacement?.gunnerId
            && distToEnemy <= MANNED_NEST_ENGAGE_RANGE;
          if (engagingGun) {
            bot.targetPos.set(enemyTarget.pos.x, 0, enemyTarget.pos.z);
            bot.tacticalState = 'shooting';
          }
          // Attackers and flag carriers only build cover if critically wounded.
          const isFlagPusher = !engagingGun
            && (bot.role === 'attacker' || bot.carryingFlag || bot.tacticalState === 'capturing');
          const needsCover = isFlagPusher
            ? (bot.hp < bot.maxHp * BOT_COVER_HP_FRACTION && wasRecentlyHit)
            : (wasRecentlyHit || bot.isReloading || bot.hp < bot.maxHp * BOT_COVER_HP_FRACTION);

          // A defender holds its built position instead of dropping panic cover.
          if (needsCover && bot.role !== 'defender' && !runOwnsBody && bot.inventoryBlocks > 0 && bot.buildCooldown <= 0 && !bot.isBuilding && !bot.isDigging && !bot.carryingFlag) {
            // SWITCH TO BUILDING TACTICAL COVER!
            const toEnemy = enemyTarget.pos.clone().sub(bot.position).setY(0).normalize();
            const perp = new THREE.Vector3(-toEnemy.z, 0, toEnemy.x);
            const buildDist = 2.0;
            const frontX = Math.round(bot.position.x + toEnemy.x * buildDist);
            const frontZ = Math.round(bot.position.z + toEnemy.z * buildDist);
            const frontY = Math.floor(this.world.getGroundHeightBelow(frontX, bot.position.y, frontZ)) + 1;

            const wingX = Math.round(frontX + perp.x);
            const wingZ = Math.round(frontZ + perp.z);
            const wingY = Math.floor(this.world.getGroundHeightBelow(wingX, bot.position.y, wingZ)) + 1;

            // A parapet with a firing notch, not two loose blocks: the
            // shoulder course keeps the body behind cover while the centre
            // stays low enough to shoot over. A body short of blocks keeps
            // the old two-block cover.
            const style = TEAM_PARAPET[bot.team];
            const plan = bot.inventoryBlocks >= 10
              ? parapetCells(bot.position, toEnemy, (x, z) => this.world.getGroundHeightBelow(x, bot.position.y, z),
                style.width, 1.8, style.notchOffsets)
              : [{ x: frontX, y: frontY, z: frontZ }, { x: wingX, y: wingY, z: wingZ }];
            const queued = this.queueBotBuildPlan(bot, plan);
            this.shareBotBuildPlan(bot, queued);

            if (queued.length > 0) {
              bot.tacticalState = 'building';
              bot.buildCooldown = 4.5 + Math.random() * 2.5;
              bot.isBuilding = true;
              bot.buildTimer = BOT_BUILD_BLOCK_SECONDS;
              bot.tacticalBlocksQueued = queued;
              if (bot.bodyParts) {
                bot.bodyParts.blockGroup.visible = true;
                bot.bodyParts.weaponGroup.visible = false;
                bot.bodyParts.spadeGroup.visible = false;
              }
              this.updateBotNameTag(bot, '🔨 BUILDING COVER', '#00e676');
            }
          } else if (!bot.isBuilding && !bot.isDigging) {
            // If pushing objective, keep pushing while shooting! Otherwise skirmish
            if (!isFlagPusher) {
              bot.tacticalState = 'shooting';
            }
            if (bot.bodyParts) {
              bot.bodyParts.weaponGroup.visible = true;
              bot.bodyParts.blockGroup.visible = false;
              bot.bodyParts.spadeGroup.visible = false;
            }
            if (!isFlagPusher) {
              this.updateBotNameTag(bot, bot.isReloading ? '🔄 RELOADING' : '🎯 SHOOTING', bot.isReloading ? '#cfd8dc' : '#ff3d00');
            }
          }
        } else {
          // Out of direct combat - Evaluate strategic objective:
          if (bot.role === 'defender') {
            // Defenders/builders do line work first. When work is done or no
            // work is available, they push and flank to the enemy flag.
            if (bot.inventoryBlocks > 0) this.startLocalBotWork(bot);
            if (!bot.work && !bot.isBuilding && !bot.isDigging) {
              // A defender with material left still tries to hold/build the
              // line. One that is out of material has finished its part and
              // pushes and flanks to the enemy flag.
              if (bot.inventoryBlocks >= 4) {
                const post = this.localBotDefendPost(bot);
                bot.targetPos.set(post.x, 0, post.z);
                bot.tacticalState = 'defending';
                if (bot.bodyParts) {
                  bot.bodyParts.weaponGroup.visible = true;
                  bot.bodyParts.blockGroup.visible = false;
                  bot.bodyParts.spadeGroup.visible = false;
                }
                this.updateBotNameTag(bot, bot.job === 'base' ? '🛡️ HOLDING BUNKER' : '🛡️ HOLDING LINE', '#2979ff');
              } else {
                this.pushBotToEnemyFlag(bot);
              }
            }
          } else if (bot.role === 'attacker' && bot.job === 'foxhole'
            && bot.fortifyStage === 0 && this.startLocalBotWork(bot)) {
            // Forward engineer stopped in the band short of the stand and
            // started its firebase; the next frame's work branch runs it.
          } else if (bot.tacticalStateTimer <= 0) {
            // Re-roll objective phase based on role and field state
            const roll = Math.random();
            if (bot.role === 'attacker') {
              if (this.localTime < bot.postHoldUntil && !runOwnsBody) {
                // Hold the forward firebase just dug before pushing on.
                bot.tacticalState = 'shooting';
                bot.tacticalStateTimer = 1.5;
                this.updateBotNameTag(bot, '🎯 HOLDING FIREBASE', '#ff6d00');
              } else if (roll < 0.90) {
                bot.tacticalState = 'capturing';
                bot.tacticalStateTimer = 10 + Math.random() * 5;
                const run = this.botRunTarget(bot, eFlag.currentPos, 1);
                bot.targetPos.set(run.x, 0, run.z);
                this.updateBotNameTag(bot, '🚩 RUSHING FLAG', '#ffd700');
              } else {
                bot.tacticalState = 'flanking';
                bot.tacticalStateTimer = 6 + Math.random() * 3;
                // A body that was walking its lane straight in picks a wing
                // for this run, so the detour is a real flank and not the
                // same line with a different name.
                if (bot.flankSide === 0) bot.flankSide = bot.strafeDirection;
                this.updateBotNameTag(bot, '🏹 FLANKING', '#b388ff');
              }
            } else if (bot.role === 'support') {
              // Gun crew: hold beside the nearest friendly gun (or the home
              // stand when there is none), so the squad crews and resupplies
              // the cannon and mortar instead of wandering off.
              const gun = this.localEmplacements
                .filter(e => !e.wreck && e.team === bot.team && MANNED_EMPLACEMENTS.includes(e.kind))
                .sort((a, b) => Math.hypot(a.position.x - bot.position.x, a.position.z - bot.position.z)
                  - Math.hypot(b.position.x - bot.position.x, b.position.z - bot.position.z))[0];
              if (gun && Math.hypot(gun.position.x - bot.position.x, gun.position.z - bot.position.z) < 90) {
                const side = bot.laneOffset >= 0 ? 1 : -1;
                bot.targetPos.set(gun.position.x + side * 4, 0, gun.position.z + (bot.team === 'blue' ? 3 : -3));
                bot.tacticalState = 'defending';
                bot.tacticalStateTimer = 6 + Math.random() * 3;
                this.updateBotNameTag(bot, '🛡️ GUN CREW', '#ffd166');
              } else {
                const angle = Math.random() * Math.PI * 2;
                const dist = 8 + Math.random() * 14;
                bot.targetPos.set(homeBasePos.x + Math.cos(angle) * dist, 0, homeBasePos.z + Math.sin(angle) * dist);
                bot.tacticalState = 'defending';
                bot.tacticalStateTimer = 5 + Math.random() * 4;
                this.updateBotNameTag(bot, '🛡️ DEFENDING BASE', '#2979ff');
              }
            } else {
              // Support / Flanker
              if (roll < 0.50) {
                bot.tacticalState = 'capturing';
                bot.tacticalStateTimer = 6 + Math.random() * 4;
                bot.targetPos.set(eFlag.currentPos.x + bot.laneOffset, 0, eFlag.currentPos.z);
                this.updateBotNameTag(bot, '🚩 ADVANCING', '#ffd700');
              } else {
                bot.tacticalState = 'flanking';
                bot.tacticalStateTimer = 4 + Math.random() * 3;
                if (bot.flankSide === 0) bot.flankSide = bot.strafeDirection;
                this.updateBotNameTag(bot, '🏹 FLANKING', '#b388ff');
              }
            }
          }
        }
      }

      // Squad cohesion: a follower that has dropped behind its leader closes
      // back onto the leader's flank, so a squad advances as a group instead
      // of stringing out along the lane. Flag runs and urgent intercepts keep
      // their own target. A flank runner keeps its held wing leg: swapping the
      // target for a point beside the leader made it turn round each time the
      // gap crossed the follow distance, so it circled 30-55 m from the stand.
      if (bot.tacticalState === 'capturing' && !bot.carryingFlag && !bot.isBuilding && !bot.isDigging
        && !enemyFlagWithinReach && !(fFlag && (fFlag.carrier || fFlag.isDropped))) {
        const leader = this.botSquadLeader(bot);
        if (leader && bot.flankSide === 0) {
          const dx = leader.position.x - bot.position.x;
          const dz = leader.position.z - bot.position.z;
          const gap = Math.hypot(dx, dz);
          if (gap > SQUAD_FOLLOW_GAP && gap < SQUAD_FOLLOW_RADIUS) {
            const side = (bot.squadId % 2 === 0 ? 1 : -1) * 3.5;
            bot.targetPos.set(
              leader.position.x - (dz / gap) * side, 0,
              leader.position.z + (dx / gap) * side,
            );
          }
        }
      }

      // Execute Building Process
      if (bot.isBuilding) {
        bot.buildTimer -= dt;
        if (bot.bodyParts) {
          bot.bodyParts.rightArm.rotation.x = -Math.PI / 3;
          bot.bodyParts.leftArm.rotation.x = -Math.PI / 6;
        }

        // Active anti-clipping: ensure bot smoothly steps back if too close to target block
        if (bot.tacticalBlocksQueued.length > 0) {
          const nextBlk = bot.tacticalBlocksQueued[0];
          const distToBlk = Math.hypot(bot.position.x - (nextBlk.x + 0.5), bot.position.z - (nextBlk.z + 0.5));
          if (distToBlk < 1.45) {
            const awayX = bot.position.x - (nextBlk.x + 0.5);
            const awayZ = bot.position.z - (nextBlk.z + 0.5);
            const len = Math.hypot(awayX, awayZ) || 0.01;
            bot.position.x += (awayX / len) * 2.2 * dt;
            bot.position.z += (awayZ / len) * 2.2 * dt;
            bot.position.y = this.world.getGroundHeightBelow(bot.position.x, bot.position.y, bot.position.z);
          }
        }

        if (bot.buildTimer <= 0) {
          if (bot.tacticalBlocksQueued.length > 0 && bot.inventoryBlocks > 0) {
            const blk = bot.tacticalBlocksQueued.shift()!;
            if (this.canPlaceBlock(blk.x, blk.y, blk.z)) {
              this.world.setVoxel(blk.x, blk.y, blk.z, VOXEL_BUILT);
              this.soundAt({ x: blk.x, y: blk.y, z: blk.z }, (distance, pan) => this.sounds.buildPlace(distance, pan));
              bot.inventoryBlocks--;
              this.resolveBotVoxelPenetration(bot);
              if (this.gameMode === 'online' && this.networkClient && this.networkClient.isConnected()) {
                this.networkClient.sendBuild({ x: blk.x, y: blk.y, z: blk.z });
              }
            }
            bot.buildTimer = BOT_BUILD_BLOCK_SECONDS; // Next block in queue
          } else {
            // Finished building!
            bot.isBuilding = false;
            bot.tacticalBlocksQueued = [];
            bot.isCrouching = true;
            bot.crouchTimer = 2.5; // Crouch behind freshly built cover
            this.resolveBotVoxelPenetration(bot);
            if (bot.bodyParts) {
              bot.bodyParts.blockGroup.visible = false;
              bot.bodyParts.weaponGroup.visible = true;
            }
            // Immediately transition to shooting if enemy in sight!
            if (enemyTarget && distToEnemy < 48) {
              bot.tacticalState = 'shooting';
              this.updateBotNameTag(bot, '🎯 SHOOTING', '#ff3d00');
            } else if (bot.carryingFlag) {
              bot.tacticalState = 'returning';
              this.updateBotNameTag(bot, '🏃 RETURNING FLAG', '#e040fb');
            } else if (bot.role === 'defender') {
              const post = this.localBotDefendPost(bot);
              bot.targetPos.set(post.x, 0, post.z);
              bot.tacticalState = 'defending';
              bot.tacticalStateTimer = 2 + Math.random();
              this.updateBotNameTag(bot, '🛡️ HOLDING LINE', '#2979ff');
            } else {
              bot.tacticalState = 'capturing';
              this.updateBotNameTag(bot, '🚩 RUSHING FLAG', '#ffd700');
            }
          }
        }
      }

      // Execute Digging Process
      if (bot.isDigging && bot.digTarget) {
        bot.digTimer -= dt;
        if (bot.bodyParts) {
          bot.bodyParts.rightArm.rotation.x = Math.sin(bot.digTimer * 22) * 0.9;
          bot.bodyParts.leftArm.rotation.x = -Math.PI / 4;
        }
        if (bot.digTimer <= 0) {
          const { x, y, z } = bot.digTarget;
          if (this.world.canDig(x, y, z)) {
            this.world.setVoxel(x, y, z, 0);
            if (this.world.canDig(x, y - 1, z)) {
              this.world.setVoxel(x, y - 1, z, 0); // 2-block deep trench
            }
            this.soundAt({ x, y, z }, (distance, pan) => this.sounds.spadeHit(distance, pan));
            bot.inventoryBlocks += 2;
            bot.trenchDepth += 2;
            bot.isInTrench = true;
            if (this.gameMode === 'online' && this.networkClient && this.networkClient.isConnected()) {
              this.networkClient.sendUseTool('spade', { x, y, z });
            }
          }
          bot.isDigging = false;
          bot.digTarget = null;
          bot.digTimer = 0;
          if (bot.bodyParts) {
            bot.bodyParts.spadeGroup.visible = false;
            bot.bodyParts.weaponGroup.visible = true;
          }
          // If we gathered blocks and are under threat, immediately switch to building cover!
          if (enemyTarget && distToEnemy < 45 && bot.inventoryBlocks > 0) {
            bot.tacticalState = 'building';
            bot.isBuilding = true;
            bot.buildTimer = BOT_BUILD_BLOCK_SECONDS;
            const toEnemy = enemyTarget.pos.clone().sub(bot.position).normalize();
            const bx = Math.floor(bot.position.x + toEnemy.x * 1.4);
            const bz = Math.floor(bot.position.z + toEnemy.z * 1.4);
            const by = Math.floor(this.world.getGroundHeight(bx, bz)) + 1;
            bot.tacticalBlocksQueued = [{ x: bx, y: by, z: bz }];
            if (bot.bodyParts) {
              bot.bodyParts.blockGroup.visible = true;
              bot.bodyParts.weaponGroup.visible = false;
            }
            this.updateBotNameTag(bot, '🔨 BUILDING COVER', '#00e676');
          } else if (bot.role === 'defender') {
            bot.tacticalState = 'defending';
            bot.tacticalStateTimer = 2 + Math.random();
            this.updateBotNameTag(bot, '🛡️ HOLDING LINE', '#2979ff');
          } else {
            bot.tacticalState = 'shooting';
            this.updateBotNameTag(bot, '🎯 SHOOTING', '#ff3d00');
          }
        }
      }

      // Facing Direction & Combat Rotation
      let facingDir: THREE.Vector3;
      let moveDir: THREE.Vector3;

      const toTarget = bot.targetPos.clone().sub(bot.position);
      toTarget.y = 0;
      const targetDist = toTarget.length();

      const isObjectiveDriven = bot.carryingFlag || bot.tacticalState === 'capturing' || bot.tacticalState === 'returning';

      // A rifleman past 48 m plants its feet for the steady aimed shot. The
      // hold must also keep the body out of the anti-stuck walker below: a bot
      // that stands still on purpose would be read as stuck within 1.2 s and
      // breach or leap out of its firing position.
      const holdingAimedShot = !isObjectiveDriven && !!enemyTarget && bot.weapon === 'rifle'
        && distToEnemy >= 48 && bot.hp > bot.maxHp * 0.35 && !bot.isReloading
        && !bot.isBuilding && !bot.isDigging && !bot.isBreaching
        && !bot.work && targetDist <= 0.8;

      // At a parapet or a freshly dug firebase: face the enemy and stand fast
      // instead of strafing off the position. A working bot's route belongs to
      // its worksite, not to the strafe branch.
      const holdingPost = !bot.work && !holdingAimedShot && !!enemyTarget && distToEnemy < 48
        && targetDist <= 2.5
        && (bot.role === 'defender' || bot.postHoldUntil > this.localTime);

      if (isObjectiveDriven) {
        // AGGRESSIVE OBJECTIVE CHARGE: bots run directly towards flag / base without stopping!
        const objDir = targetDist > 0.3 ? toTarget.clone().normalize() : new THREE.Vector3(0, 0, bot.team === 'blue' ? 1 : -1);

        if (enemyTarget && distToEnemy < 42) {
          // Face enemy squarely to fire weapon, but maintain relentless forward charge toward the flag!
          const toEnemy = enemyTarget.pos.clone().sub(bot.position);
          toEnemy.y = 0;
          facingDir = toEnemy.normalize();
          // Slight tactical weave (18%) while sprinting forward
          const weaveX = -objDir.z * bot.strafeDirection * 0.18;
          const weaveZ = objDir.x * bot.strafeDirection * 0.18;
          moveDir = new THREE.Vector3(objDir.x + weaveX, 0, objDir.z + weaveZ).normalize();
        } else {
          moveDir = objDir;
          facingDir = objDir.clone();
        }
      } else if (holdingAimedShot) {
        // Long rifle shot: plant the feet and take the steady aimed shot the
        // stance rule rewards. A hurt or reloading rifleman keeps moving.
        const toEnemy = enemyTarget!.pos.clone().sub(bot.position);
        toEnemy.y = 0;
        facingDir = toEnemy.normalize();
        moveDir = new THREE.Vector3(0, 0, 0);
        bot.velocity.x = 0;
        bot.velocity.z = 0;
      } else if (bot.work) {
        // Walking to or standing at the worksite: the site holds the route.
        // A nearby enemy still gets the muzzle, but the body keeps its task.
        if (targetDist > 0.4) moveDir = toTarget.clone().normalize();
        else moveDir = new THREE.Vector3(0, 0, 0);
        if (enemyTarget && distToEnemy < 42) {
          const toEnemy = enemyTarget.pos.clone().sub(bot.position);
          toEnemy.y = 0;
          facingDir = toEnemy.normalize();
        } else facingDir = moveDir.lengthSq() > 0.001
          ? moveDir.clone()
          : new THREE.Vector3(0, 0, bot.team === 'blue' ? 1 : -1);
      } else if (holdingPost) {
        // Holding the parapet or firebase: face the enemy and stand fast.
        const toEnemy = enemyTarget!.pos.clone().sub(bot.position);
        toEnemy.y = 0;
        facingDir = toEnemy.normalize();
        moveDir = new THREE.Vector3(0, 0, 0);
        bot.velocity.x = 0;
        bot.velocity.z = 0;
      } else if (enemyTarget && distToEnemy < 48) {
        // Defensive / skirmish engagement: face enemy squarely and strafe
        const toEnemy = enemyTarget.pos.clone().sub(bot.position);
        toEnemy.y = 0;
        facingDir = toEnemy.normalize();

        const strafeVec = new THREE.Vector3(
          -facingDir.z * bot.strafeDirection,
          0,
          facingDir.x * bot.strafeDirection
        );

        if (distToEnemy > 18) {
          moveDir = strafeVec.clone().add(facingDir.clone().multiplyScalar(0.5)).normalize();
        } else {
          moveDir = strafeVec;
        }
      } else if (targetDist > 0.5) {
        // Out of combat: walk to the destination.
        moveDir = toTarget.clone().normalize();
        facingDir = moveDir.clone();
      } else {
        // At the destination: stand, watching the enemy side. The old fallback
        // walked forward off a post every frame the body had arrived.
        moveDir = new THREE.Vector3(0, 0, 0);
        facingDir = new THREE.Vector3(0, 0, bot.team === 'blue' ? 1 : -1);
      }

      // Apply yaw rotation towards facing direction
      const targetYaw = Math.atan2(-facingDir.x, -facingDir.z);
      const currentYaw = bot.mesh.rotation.y;
      let yawDiff = targetYaw - currentYaw;
      while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
      while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
      bot.mesh.rotation.y += yawDiff * (1 - Math.exp(-14 * dt));

      // Aggressive speed tuning: rapid sprints to seize or return the flag
      let speed = bot.carryingFlag ? 9.5 : (bot.tacticalState === 'capturing' ? 7.0 : (bot.role === 'attacker' ? 6.2 : 5.0));
      if (!bot.carryingFlag) {
        if (bot.work) speed = 2.8;
        else if (bot.isBuilding) speed = 2.0;
        else if (bot.isDigging) speed = 1.4;
        else if (bot.isCrouching || bot.isInTrench) speed = 3.2;
      }

      // Breaking out of a landing ring overrides the planned heading for a
      // moment: the body runs sideways instead of finishing its walk.
      if (this.localTime < bot.dodgeUntil) {
        moveDir.set(bot.dodgeX, 0, bot.dodgeZ);
        speed = Math.max(speed, 4.6);
      } else if (this.localTime < bot.fleeUntil) {
        // Small-arms break: run away from the shooter before settling into
        // cover, faster than the ordinary walk.
        const flee = new THREE.Vector3(bot.fleeX, 0, bot.fleeZ);
        if (flee.lengthSq() > 0.001) {
          moveDir.copy(flee.normalize());
          speed = Math.max(speed, 6.2);
          facingDir.copy(moveDir);
        }
      }

      // Move bot forward in moveDir. A body standing at its post, or at its
      // worksite, is not stuck: it must not feed the anti-stuck breaker.
      // A defender at its post, with or without an enemy in sight, is where it
      // is meant to be: holding still must not feed the anti-stuck breaker
      // (whose jump and breach stages would shake the body off the bay).
      const standingAtPost = holdingPost
        || (bot.role === 'defender' && !bot.work && targetDist <= 1.2)
        || (!!bot.work && targetDist <= 0.35);
      if (!holdingAimedShot && !standingAtPost && (targetDist > 0.3 || (enemyTarget && distToEnemy < 50)
        || this.localTime < bot.dodgeUntil || this.localTime < bot.fleeUntil)) {
        // Multi-directional obstacle avoidance probe
        const probeX = bot.position.x + moveDir.x * 0.85;
        const probeZ = bot.position.z + moveDir.z * 0.85;
        const probeGround = this.world.getGroundHeightBelow(probeX, bot.position.y, probeZ);
        // A placed build is a wall to the steering below, not steppable ground: with
        // a build in the probe the bot turns and walks around it, the way the
        // server's heading probes refuse a blocked step instead of pressing in.
        const stepHeight = this.localEmplacements.some((emplacement) => buildBlocksStep(probeX, probeZ, emplacement))
          ? BUILD_STEP_HEIGHT
          : probeGround - bot.position.y;

        // A deep drop ahead is a trench or a shell crater. Bridge it at foot
        // level with one block instead of walking in and having to climb back
        // out: a runner that keeps its line is worth more than the block.
        if (probeGround - bot.position.y < -2.5 && bot.inventoryBlocks > 4 && bot.buildCooldown <= 0) {
          const bridge = bridgeCell(bot.position, moveDir.x, moveDir.z);
          if (this.canPlaceBlock(bridge.x, bridge.y, bridge.z, bot)) {
            this.world.setVoxel(bridge.x, bridge.y, bridge.z, VOXEL_BUILT);
            this.soundAt(bot.position, (distance, pan) => this.sounds.buildPlace(distance, pan));
            bot.inventoryBlocks--;
            bot.buildCooldown = 1.2;
          }
        }

        // Proactive running jump over 1-block obstacles while sprinting
        if (bot.grounded && bot.jumpCooldown <= 0 && stepHeight >= 0.4 && stepHeight <= 1.25 && speed > 3.0 && bot.pitTimer <= 0) {
          bot.velocity.y = 7.0;
          bot.grounded = false;
          bot.jumpCooldown = 0.85;
        }

        // Steer around high walls (> 1.25m) using 45-degree ray probes, or
        // breach obstacles. A body flagged as crawling by the slow-progress
        // sample is steered too, even when the block ahead is only a step: a
        // ridge that refuses the diagonal leaves it grinding without ever
        // tripping the tall-wall test.
        if (stepHeight > 1.25 || bot.slowStuck) {
          // Breacher and assault combatants can actively breach and demolish obstructing blocks
          if (stepHeight > 1.25 && (bot.archetype === 'breacher' || (bot.archetype === 'assault' && Math.random() < 0.4))) {
            const obstX = Math.round(probeX);
            const obstZ = Math.round(probeZ);
            const obstY = Math.round(probeGround);
            const voxelAhead = this.world.getVoxel(obstX, obstY, obstZ);
            if (voxelAhead && voxelAhead.type !== 0) {
              bot.isBreaching = true;
              bot.breachTimer = (bot.breachTimer || 0) + dt;
              if (bot.bodyParts) {
                bot.bodyParts.spadeGroup.visible = true;
                bot.bodyParts.weaponGroup.visible = false;
                bot.bodyParts.rightArm.rotation.x = Math.sin(bot.breachTimer * 22) * 0.9;
              }
              if (bot.breachTimer > 0.4) {
                bot.breachTimer = 0;
                this.soundAt(bot.position, (distance, pan) => this.sounds.pickaxeHit(distance, pan));
                const res = this.world.damageVoxel(obstX, obstY, obstZ, VOXEL_SHOT_DAMAGE);
                if (res.destroyed) {
                  bot.isBreaching = false;
                  if (bot.bodyParts) {
                    bot.bodyParts.spadeGroup.visible = false;
                    bot.bodyParts.weaponGroup.visible = true;
                  }
                  this.updateBotNameTag(bot, '💥 BREACH COMPLETE', '#10b981');
                } else {
                  this.updateBotNameTag(bot, '🔨 BREACHING WALL', '#f59e0b');
                }
              }
            }
          }

          // No wall worth striking: the heading planner takes the flattest
          // way round within 90° of the goal. The old fixed 45° pair could not
          // see past a crater lip or the end of a sap trench, which is how a
          // body ended up grinding against the same wall.
          const heading = chooseHeading(
            bot.position,
            bot.targetPos,
            (x, z) => this.world.getGroundHeightBelow(x, bot.position.y, z),
            (x, y, z) => this.checkBotVoxelCollision(x, y, z, bot.name),
          );
          if (heading && !heading.blocked && heading.rise <= BOT_STEP_UP) {
            moveDir.x = heading.x;
            moveDir.z = heading.z;
          } else if (stepHeight > 1.25) {
            const perpX = -moveDir.z * bot.strafeDirection;
            const perpZ = moveDir.x * bot.strafeDirection;
            moveDir.x = perpX;
            moveDir.z = perpZ;
          }
          // With no walkable heading the escape's spade takes over on the next
          // frame; pressing on in the old direction would only grind.
        } else if (bot.isBreaching) {
          bot.isBreaching = false;
          if (bot.bodyParts) {
            bot.bodyParts.spadeGroup.visible = false;
            bot.bodyParts.weaponGroup.visible = true;
          }
        }

        // Sub-stepped, axis-independent movement with smooth 1-voxel auto-step-up
        const stepDt = Math.min(dt, 0.05);
        const moveStepX = moveDir.x * speed * stepDt;
        const moveStepZ = moveDir.z * speed * stepDt;
        const maxClimb = (!bot.carryingFlag && (bot.isCrouching || bot.isBuilding
          || (bot.tacticalState === 'building' && !bot.work))) ? 0.35 : 1.25;

        // Try movement along X axis
        if (Math.abs(moveStepX) > 0.0001) {
          const tryX = bot.position.x + moveStepX;
          if (!this.checkBotVoxelCollision(tryX, bot.position.y, bot.position.z, bot.name)) {
            bot.position.x = tryX;
          } else if (bot.grounded && !bot.isCrouching && maxClimb > 0.5) {
            // Foot obstacle: step-up onto target obstacle surface with headroom check
            const targetGroundY = this.world.getGroundHeight(tryX, bot.position.z);
            const climb = targetGroundY - bot.position.y;
            if (climb > 0.05 && climb <= maxClimb) {
              if (!this.checkBotVoxelCollision(tryX, targetGroundY, bot.position.z, bot.name)) {
                bot.position.x = tryX;
                bot.position.y = targetGroundY;
              }
            }
          }
        }

        // Try movement along Z axis
        if (Math.abs(moveStepZ) > 0.0001) {
          const tryZ = bot.position.z + moveStepZ;
          if (!this.checkBotVoxelCollision(bot.position.x, bot.position.y, tryZ, bot.name)) {
            bot.position.z = tryZ;
          } else if (bot.grounded && !bot.isCrouching && maxClimb > 0.5) {
            // Foot obstacle: step-up onto target obstacle surface with headroom check
            const targetGroundY = this.world.getGroundHeight(bot.position.x, tryZ);
            const climb = targetGroundY - bot.position.y;
            if (climb > 0.05 && climb <= maxClimb) {
              if (!this.checkBotVoxelCollision(bot.position.x, targetGroundY, tryZ, bot.name)) {
                bot.position.z = tryZ;
                bot.position.y = targetGroundY;
              }
            }
          }
        }

        // Continuous penetration resolution prevents clipping into any structures
        this.resolveBotVoxelPenetration(bot);

        // Advanced 4-Stage Anti-Stuck System:
        const distMoved = Math.hypot(bot.position.x - bot.lastPos.x, bot.position.z - bot.lastPos.z);
        // Slow-progress sample: this body wants to move (it is in the moving
        // branch), so a whole second under a walking pace is rough ground or a
        // ridge, not a firefight from cover. The old per-frame test only saw a
        // dead stop, which is how a body inching across the edge hills could
        // keep going for minutes without ever naming the step that stopped it.
        bot.progressMoved += distMoved;
        bot.progressSeconds += dt;
        if (bot.progressSeconds >= 1) {
          const pace = bot.progressMoved / bot.progressSeconds;
          bot.slowStuck = pace < 1 && !bot.isBuilding && !bot.isDigging && bot.pitTimer <= 0;
          if (bot.slowStuck) this.pitLog(bot, `slow ground: ${pace.toFixed(2)} m/s`);
          bot.progressMoved = 0;
          bot.progressSeconds = 0;
        }
        const deadStop = distMoved < 0.035;
        const noProgress = deadStop || bot.slowStuck;
        if (noProgress) {
          bot.stuckTimer += dt;
          // Stage 1: Jump over foot obstacles (dead stop only).
          if (deadStop && bot.stuckTimer > 0.22 && bot.grounded && bot.jumpCooldown <= 0 && bot.pitTimer <= 0) {
            bot.velocity.y = 7.5;
            bot.grounded = false;
            bot.jumpCooldown = 0.75;
          }
          // Stage 2: Dynamic lane shift & immediate target refresh
          const laneShiftAfter = bot.slowStuck && !deadStop ? 0.20 : 0.40;
          const shiftProb = bot.slowStuck ? 1.0 : 0.3;
          if (bot.stuckTimer > laneShiftAfter && Math.random() < shiftProb) {
            bot.strafeDirection = -bot.strafeDirection;
            // A flanker keeps its wide lane: shifting it to the centre is what
            // the midfield brawl wants, not the flag run.
            bot.laneOffset = bot.role === 'flanker'
              ? (bot.laneOffset >= 0 ? 1 : -1) * (40 + Math.random() * 12)
              : (Math.random() > 0.5 ? 1 : -1) * (4 + Math.random() * 8);
            if (bot.carryingFlag) {
              bot.targetPos.set(homeBasePos.x + bot.laneOffset * 0.25, 0, homeBasePos.z);
            } else if (bot.tacticalState === 'capturing') {
              const run = this.botRunTarget(bot, eFlag.currentPos, 1);
              bot.targetPos.set(run.x, 0, run.z);
            }
          }
          // Stage 3: Destructive breach! Clear obstacles directly in front.
          // Slow progress (slow-stuck) uses a lower timer, because tiny steps
          // keep resetting a dead-stop timer on a hill.
          const breachAfter = bot.slowStuck ? 0.2 : 0.4;
          if (!bot.isDigging && bot.stuckTimer > breachAfter) {
            const fwdX = Math.round(bot.position.x + moveDir.x * 0.9);
            const fwdZ = Math.round(bot.position.z + moveDir.z * 0.9);
            const footY = Math.round(bot.position.y + 0.45);
            const headY = footY + 1;
            let breached = false;
            if (this.world.isSolid(fwdX, footY, fwdZ) && this.world.canDig(fwdX, footY, fwdZ)) {
              this.world.setVoxel(fwdX, footY, fwdZ, 0);
              breached = true;
            }
            if (this.world.isSolid(fwdX, headY, fwdZ) && this.world.canDig(fwdX, headY, fwdZ)) {
              this.world.setVoxel(fwdX, headY, fwdZ, 0);
              breached = true;
            }
            if (breached) {
              this.soundAt(bot.position, (distance, pan) => this.sounds.spadeHit(distance, pan));
              if (this.gameMode === 'online' && this.networkClient && this.networkClient.isConnected()) {
                this.networkClient.sendUseTool('spade', { x: fwdX, y: footY, z: fwdZ });
              }
              bot.stuckTimer = 0.15;
            }
          }
          // Stage 4: Tactical lateral leap to clear stuck corner
          if (bot.stuckTimer > 1.2) {
            const perpX = -moveDir.z * bot.strafeDirection;
            const perpZ = moveDir.x * bot.strafeDirection;
            const testX = bot.position.x + perpX * 1.5;
            const testZ = bot.position.z + perpZ * 1.5;
            const testY = this.world.getGroundHeight(testX, testZ);
            if (!this.checkBotVoxelCollision(testX, testY, testZ, bot.name)) {
              bot.position.set(testX, testY, testZ);
            } else if (bot.pitTimer <= 0) {
              // An escape owns the way out of a hole; launching the body here
              // was what kept it bouncing at the bottom of a crater.
              bot.velocity.y = 8.0;
              bot.grounded = false;
            }
            bot.stuckTimer = 0;
            bot.lastPos.copy(bot.position);
          }
        } else {
          bot.stuckTimer = 0;
          bot.lastPos.copy(bot.position);
        }

        // Natural walking leg and arm animation
        bot.walkCycle += dt * (speed * 2.0);
        const legSwing = Math.sin(bot.walkCycle) * 0.5;
        if (bot.bodyParts) {
          bot.bodyParts.leftLeg.rotation.x = legSwing;
          bot.bodyParts.rightLeg.rotation.x = -legSwing;
        }
      } else {
        if (bot.bodyParts) {
          bot.bodyParts.leftLeg.rotation.x *= 0.85;
          bot.bodyParts.rightLeg.rotation.x *= 0.85;
        }
        bot.slowStuck = false;
        bot.progressMoved = 0;
        bot.progressSeconds = 0;
        bot.lastPos.copy(bot.position);
      }

      // Universal Gravity & Ground Clamping: Applied to EVERY bot whether moving or stationary
      const currentGroundY = this.world.getGroundHeightBelow(bot.position.x, bot.position.y, bot.position.z);
      if (!bot.grounded || bot.position.y > currentGroundY + 0.04) {
        bot.velocity.y -= 26.0 * dt;
        if (bot.velocity.y < -30) bot.velocity.y = -30;
        bot.position.y += bot.velocity.y * dt;

        if (bot.position.y <= currentGroundY) {
          bot.position.y = currentGroundY;
          bot.velocity.y = 0;
          bot.grounded = true;
        } else {
          bot.grounded = false;
        }
      } else {
        bot.position.y = currentGroundY;
        bot.velocity.y = 0;
        bot.grounded = true;
      }

      // Hard clamp: Ensure bot can never be suspended in the sky under any circumstance
      if (bot.position.y > currentGroundY + 3.0 && bot.velocity.y <= 0) {
        bot.position.y = currentGroundY;
        bot.velocity.y = 0;
        bot.grounded = true;
      }

      // Inter-bot gentle repulsion: prevents bots from stacking or trapping each other
      for (let j = i + 1; j < this.bots.length; j++) {
        const other = this.bots[j];
        if (other.isDead) continue;
        const dx = bot.position.x - other.position.x;
        const dz = bot.position.z - other.position.z;
        const d2 = dx * dx + dz * dz;
        const minDist = 0.85;
        if (d2 < minDist * minDist && d2 > 0.0001) {
          const d = Math.sqrt(d2);
          const push = (minDist - d) * 0.5;
          const nx = dx / d;
          const nz = dz / d;
          bot.position.x += nx * push;
          bot.position.z += nz * push;
          other.position.x -= nx * push;
          other.position.z -= nz * push;
        }
      }

      // Ensure bot is completely free of any voxel overlap before rendering
      this.resolveBotVoxelPenetration(bot);
      bot.mesh.position.copy(bot.position);

      // Human-like aiming posture. A settled rifleman at range is truly
      // aiming: the raised pose, the tighter cone and the hit roll all read
      // this one state. Close fights stay at the hip. Some bots stop to aim
      // (most accurate), others keep moving and fire aimed or from the hip.
      const combatDistThreshold = bot.weapon === 'rifle' ? 120 : LOCAL_SMG_FIRE_RANGE;
      const botSpeed = Math.hypot(bot.velocity.x, bot.velocity.z);
      const aimedRange = bot.weapon === 'rifle' ? 22 : 30;
      const carefulAimer = bot.weapon === 'rifle' && (bot.role === 'defender' || bot.role === 'support' || bot.skill >= 0.62);
      const canAimStill = botSpeed < 1.2;
      const canAimMoving = botSpeed < 3.8 && (carefulAimer ? distToEnemy > 30 : distToEnemy > 42);
      bot.isAiming = !!enemyTarget && distToEnemy < combatDistThreshold
        && distToEnemy > aimedRange
        && (canAimStill || canAimMoving)
        && !bot.isDigging && !bot.isBuilding;
      bot.aimTransition = Math.max(0, Math.min(1,
        bot.aimTransition + (bot.isAiming ? 1 : -1) * dt * 8));
      if (bot.bodyParts) {
        const aimT = bot.aimTransition;
        // Look at the body it shoots at: a crouched target sits lower.
        const targetAimHeight = enemyTarget
          ? (enemyTarget.emplacement
            ? 0.8
            : enemyTarget.isPlayer
              ? (this.player.isCrouching ? 0.9 : 1.2)
              : (enemyTarget.bot?.isCrouching ? 0.9 : 1.2))
          : 0;
        const dy = enemyTarget ? enemyTarget.pos.y + targetAimHeight - (bot.position.y + 1.4) : 0;
        const horizDist = enemyTarget
          ? Math.max(1, Math.hypot(enemyTarget.pos.x - bot.position.x, enemyTarget.pos.z - bot.position.z))
          : 1;
        const aimPitch = enemyTarget ? Math.atan2(dy, horizDist) : 0;
        const blend = (from: number, to: number) => from + (to - from) * aimT;

        // Head looks up or down at the enemy only while the sights are up.
        bot.bodyParts.head.rotation.x = aimPitch * 0.6 * aimT;
        bot.bodyParts.helmet.rotation.x = aimPitch * 0.6 * aimT;

        // Blend the patrol carry into the two-handed shoulder aim.
        bot.bodyParts.rightArm.rotation.x = blend(-Math.PI / 4, -Math.PI / 2 + aimPitch);
        bot.bodyParts.rightArm.rotation.y = blend(-0.1, -0.15);
        bot.bodyParts.leftArm.rotation.x = blend(-Math.PI / 5, -Math.PI / 2.2 + aimPitch);
        bot.bodyParts.leftArm.rotation.y = blend(0.2, 0.35);
        bot.bodyParts.weaponGroup.rotation.x = aimPitch * aimT;
      }

      // Combat Shooting Logic (Rifle vs SMG)
      // A suppressed body still looks at its target but does not shoot: an
      // inbound round that close is the aim being thrown off, and the trigger
      // stays off until it has settled.
      if (enemyTarget && distToEnemy < combatDistThreshold && !bot.isDigging && !bot.isBuilding
        && bot.suppressionTimer <= 0) {
        // Human reaction delay handling when acquiring a new target or switching targets
        const targetKey = enemyTarget.isPlayer
          ? 'player'
          : enemyTarget.bot ? enemyTarget.bot.name : `build:${enemyTarget.emplacement?.id}`;
        if (bot.currentTargetKey !== targetKey) {
          bot.currentTargetKey = targetKey;
          bot.reactionDelay = 0.16 + (1.0 - bot.skill) * 0.28 + Math.random() * 0.12;
          bot.consecutiveShots = 0;
        }

        if (bot.reactionDelay > 0) {
          bot.reactionDelay -= dt;
        }

        // If empty, initiate tactical reload
        if (bot.ammo <= 0 && !bot.isReloading) {
          bot.isReloading = true;
          bot.reloadTimer = bot.weapon === 'rifle' ? 2.0 : 1.6;
          bot.consecutiveShots = 0;
        }

        if (!bot.isReloading && bot.reactionDelay <= 0) {
          if (bot.burstRemaining > 0) {
            bot.burstTimer -= dt;
            if (bot.burstTimer <= 0) {
              bot.burstRemaining--;
              bot.burstTimer = 0.11;
              bot.ammo = Math.max(0, bot.ammo - 1);
              this.executeBotShot(bot, enemyTarget);
            }
          } else {
            bot.shootTimer -= dt;
            if (bot.shootTimer <= 0) {
              if (bot.weapon === 'smg') {
                const burstCount = Math.min(bot.ammo, 3 + Math.floor(Math.random() * 3));
                if (burstCount > 0) {
                  bot.burstRemaining = burstCount;
                  bot.burstTimer = 0;
                  bot.shootTimer = 0.85 + Math.random() * 0.5;
                }
              } else {
                // Rifle: single deliberate shot
                if (bot.ammo > 0) {
                  bot.ammo--;
                  this.executeBotShot(bot, enemyTarget);
                  bot.shootTimer = 0.8 + Math.random() * 0.45;
                }
              }
            }
          }
        }
      } else {
        bot.consecutiveShots = 0;
        bot.currentTargetKey = null;
      }
    }
  }

  private executeBotShot(bot: Bot, target: BotTarget): void {
    // Firing gives up the shield, exactly as the server's botShoot() does.
    bot.spawnProtectedUntil = 0;
    bot.lastUsefulAt = this.localTime;
    // Update bot mesh world matrix to ensure pinpoint gun barrel & receiver locators
    bot.mesh.updateMatrixWorld(true);
    let muzzlePos = new THREE.Vector3();
    let receiverPos = new THREE.Vector3();

    const botMuzzleObj = bot.weaponMesh?.getObjectByName('barrelMuzzle');
    const botEjectionObj = bot.weaponMesh?.getObjectByName('ejectionPort');

    if (botMuzzleObj) {
      botMuzzleObj.getWorldPosition(muzzlePos);
    } else {
      muzzlePos = bot.position.clone().add(new THREE.Vector3(0, 1.4, 0));
    }

    if (botEjectionObj) {
      botEjectionObj.getWorldPosition(receiverPos);
    } else {
      receiverPos = muzzlePos.clone();
    }

    // The server aims a bot at a build's centre (position.y + 0.8), not at a
    // body. A crouched body is shorter, so aim at its torso instead of over it.
    const crouched = target.emplacement
      ? false
      : target.isPlayer ? this.player.isCrouching : !!target.bot?.isCrouching;
    const targetHeight = target.emplacement ? 0.8 : (crouched ? 0.8 : 1.1);
    const centerTargetPos = target.pos.clone().add(new THREE.Vector3(0, targetHeight, 0));
    const toTarget = centerTargetPos.clone().sub(muzzlePos);
    const idealDir = toTarget.clone().normalize();

    // Human shot deviation calculation:
    // 1. The shared stance cone: the same rule the player and the server bots
    // use. A settled aimed shot is tight; walking at the hip is loose.
    let spreadAngle = Math.max(0.0045, shotSpread(WEAPONS[bot.weapon], {
      aimed: bot.isAiming,
      crouched: bot.isCrouching,
      speed: Math.hypot(bot.velocity.x, bot.velocity.z),
    }));

    // 2. Skill scaling: higher skill has tighter aim (spread angle reduces with skill)
    spreadAngle *= (1.5 - bot.skill * 0.7);

    // 3. Mid-air penalty: a body off the ground cannot take a steady shot.
    if (!bot.grounded) spreadAngle *= 2.4;

    // 4. Recoil and spray bloom from consecutive burst firing
    bot.consecutiveShots = (bot.consecutiveShots || 0) + 1;
    const sprayBloom = Math.min(2.4, 1.0 + bot.consecutiveShots * (bot.weapon === 'smg' ? 0.16 : 0.28));
    spreadAngle *= sprayBloom;

    // Orthogonal basis vectors for angular deviation
    const upRef = new THREE.Vector3(0, 1, 0);
    let rightVec = new THREE.Vector3().crossVectors(idealDir, upRef).normalize();
    if (rightVec.lengthSq() < 0.001) rightVec = new THREE.Vector3(1, 0, 0);
    const trueUp = new THREE.Vector3().crossVectors(rightVec, idealDir).normalize();

    // Dual-uniform distribution for natural bell-curve aiming error
    const devX = ((Math.random() + Math.random()) - 1.0) * spreadAngle;
    const devY = ((Math.random() + Math.random()) - 1.0) * spreadAngle + (bot.weapon === 'smg' ? 0.004 * Math.min(5, bot.consecutiveShots) : 0.002);

    const actualDir = idealDir.clone()
      .addScaledVector(rightVec, devX)
      .addScaledVector(trueUp, devY)
      .normalize();

    // Gunshot audio from where the bot stands.
    this.soundAt(bot.position, (distance, pan) => this.sounds.playDistantShot(bot.weapon, distance, pan));

    // Terrain line-of-sight raycast along the actual fired trajectory
    const terrainHit = this.world.raycast(muzzlePos, actualDir, 300);

    // An enemy build stops a bot's round exactly as it stops the player's and a
    // manned nest's: same shared ray, same nearest-hit distance, and the same
    // distance-falloff weapon damage the server's botShoot() applies to a
    // structure. A bot's rifle used to chew terrain and bodies while every
    // enemy build it fired through stood untouched.
    const structureHit = rayCastBuilds(
      muzzlePos, actualDir, terrainHit ? terrainHit.distance : 300, bot.team, this.localEmplacements,
    );

    // Target cylinder intersection test:
    let isHit = false;
    let hitPoint = new THREE.Vector3();
    let isHeadshot = false;

    // Solve closest approach along 3D ray to target center axis
    const dx = target.pos.x - muzzlePos.x;
    const dz = target.pos.z - muzzlePos.z;
    const horizDirSq = actualDir.x * actualDir.x + actualDir.z * actualDir.z;

    if (target.emplacement) {
      // A build is the oriented box the shared ray already resolves, not a 0.52m
      // body cylinder: the round hits when that ray lands on this build, and a
      // nearer enemy build has already taken it otherwise.
      if (structureHit && structureHit.build.id === target.emplacement.id) {
        isHit = true;
        hitPoint = muzzlePos.clone().add(actualDir.clone().multiplyScalar(structureHit.distance));
      }
    } else if (horizDirSq > 0.0001) {
      const t = (dx * actualDir.x + dz * actualDir.z) / horizDirSq;
      if (t > 0.4 && t < 300 && (!terrainHit || terrainHit.distance >= t - 0.2)
        && (!structureHit || t < structureHit.distance)) {
        const cx = muzzlePos.x + actualDir.x * t;
        const cz = muzzlePos.z + actualDir.z * t;
        const cy = muzzlePos.y + actualDir.y * t;
        const distXZ = Math.hypot(cx - target.pos.x, cz - target.pos.z);
        const inVerticalRange = cy >= target.pos.y - 0.1 && cy <= target.pos.y + 2.05;

        // Effective hitbox radius
        const targetRadius = 0.52;
        if (distXZ <= targetRadius && inVerticalRange) {
          isHit = true;
          hitPoint.set(cx, cy, cz);
          isHeadshot = cy >= target.pos.y + 1.45;
        }
      }
    }

    // Visual tracer and muzzle flash right from the gun barrel tip!
    const botTracerDist = isHit
      ? hitPoint.distanceTo(muzzlePos)
      : structureHit ? structureHit.distance : (terrainHit ? terrainHit.distance : 300);
    const botTracerSpeed = bot.weapon === 'rifle' ? 300 : 230;
    this.createMuzzleFlash(muzzlePos, actualDir);
    this.createBulletTracer(muzzlePos, actualDir, botTracerDist, botTracerSpeed);

    // Shell ejected right from the gun receiver!
    this.createBulletShell(receiverPos, actualDir, true, rightVec);

    if (isHit) {
      // One damage number for every offline bot hit, from the same shared stats
      // and range falloff the server's botShoot() uses. The old ad-hoc dice
      // rolls gave a rifle 28-44 against a player and 40-58 against a bot at
      // ranges where WEAPONS says 65, so an offline bot hit for a number no
      // online bot could ever deal.
      const hitDistance = hitPoint.distanceTo(muzzlePos);
      const weaponStats = WEAPONS[bot.weapon];
      const shotDamage = shooterDamage('botRound', weaponStats, hitDistance, isHeadshot);
      // Where the hit lands is a pure decision: a build takes it, a seated
      // player's round belongs to the jeep (serverBot's jeepOf), everyone else
      // takes it themselves.
      const seat = this.localSeat();
      const recipient = botRoundRecipient(
        target.emplacement ? 'build' : target.isPlayer ? 'player' : 'bot', !!seat,
      );
      if (recipient === 'build' && target.emplacement) {
        this.damageLocalEmplacement(target.emplacement.id, shooterDamage('botRound', weaponStats, hitDistance));
        this.createImpactSparks(hitPoint);
      } else if (recipient === 'jeep' && seat) {
        this.damageLocalJeep(seat.jeep, jeepRoundDamage(weaponStats));
        this.createImpactSparks(hitPoint);
      } else if (target.isPlayer) {
        // A shielded spawn soaks the round, exactly as the server's botShoot does.
        if (this.localSpawnShielded()) return;
        this.playerLastHitAt = Date.now();
        this.player.takeDamage(shotDamage);
        this.player.addCameraShake(isHeadshot ? 0.32 : 0.18);
        this.sounds.hurt();

        if (isHeadshot) {
          this.showMessage(`💥 Critical headshot received from ${bot.name}!`);
        }

        if (this.player.isDead) {
          this.createImpactSparks(hitPoint);
          if (this.player.carryingFlag) {
            const enemyF = this.playerTeam === 'blue' ? this.redFlag : this.blueFlag;
            if (enemyF) {
              enemyF.carrier = null;
              enemyF.isDropped = true;
              enemyF.dropTimer = 30;
              const dropY = this.world.getGroundHeight(this.player.position.x, this.player.position.z);
              enemyF.currentPos.set(this.player.position.x, dropY, this.player.position.z);
              enemyF.mesh.position.copy(enemyF.currentPos);
              enemyF.mesh.visible = true;
              this.showMessage(`🚩 ${enemyF.team.toUpperCase()} flag was dropped!`);
            }
            this.player.carryingFlag = false;
          }
          this.bumpLocalStat(bot.name, 'kills');
          if (bot.team === 'red') this.redKills++; else this.blueKills++;
          this.sounds.killSound();
          this.showMessage(`☠️ You were eliminated by ${bot.name}!`);
        }
      } else if (target.bot) {
        // absorbJeepDamage keeps its half-rate bodywork rule for bot errands, but
        // the number it soaks is now the shared weapon damage above.
        const shielded = target.bot.spawnProtectedUntil > Date.now() || (target.bot.carryingFlag && target.bot.carrierEscapeUntil > this.localTime);
        const dmg = shielded ? 0 : this.absorbJeepDamage(target.bot, shotDamage);
        target.bot.hp -= dmg;
        target.bot.lastDamageTime = Date.now();

        if (target.bot.hp <= 0) {
          target.bot.isDead = true;
          if (target.bot.nestId) this.releaseBotNest(target.bot, false);
          this.createImpactSparks(hitPoint);
          this.spawnDeathVoxels(target.bot.mesh, target.bot.position);
          this.ragdolls.spawn(target.bot.mesh, target.bot.position, target.bot.mesh.rotation.y);
          target.bot.mesh.visible = false;
          target.bot.respawnTimer = 4;

          // Drop flag if bot was carrying it!
          if (target.bot.carryingFlag) {
            const enemyF = target.bot.team === 'blue' ? this.redFlag : this.blueFlag;
            if (enemyF) {
              enemyF.carrier = null;
              enemyF.isDropped = true;
              enemyF.dropTimer = 30;
              const dropY = this.world.getGroundHeight(target.bot.position.x, target.bot.position.z);
              enemyF.currentPos.set(target.bot.position.x, dropY, target.bot.position.z);
              enemyF.mesh.position.copy(enemyF.currentPos);
              enemyF.mesh.visible = true;
              this.showMessage(`🚩 ${enemyF.team.toUpperCase()} flag was dropped by ${target.bot.name}!`);
            }
            target.bot.carryingFlag = false;
            if (target.bot.flagMesh) target.bot.flagMesh.visible = false;
          }

          this.bumpLocalStat(bot.name, 'kills');
          this.bumpLocalStat(target.bot.name, 'deaths');
          if (bot.team === 'blue') this.blueKills++; else this.redKills++;
          this.showMessage(`🎯 ${bot.name} eliminated ${target.bot.name}!`);
        }
      }
    } else if (structureHit) {
      // The build caught the round before any body behind it.
      const structurePoint = muzzlePos.clone().add(actualDir.clone().multiplyScalar(structureHit.distance));
      this.createImpactSparks(structurePoint);
      this.damageLocalEmplacement(
        structureHit.build.id,
        shooterDamage('botRound', WEAPONS[bot.weapon], structureHit.distance),
      );
    } else {
      // MISSED SHOT / TERRAIN IMPACT!
      // Bot bullets damage voxels in the world!
      if (terrainHit) {
        const voxel = this.world.getVoxel(terrainHit.voxelPos.x, terrainHit.voxelPos.y, terrainHit.voxelPos.z);
        if (voxel) {
          const result = this.world.damageVoxel(terrainHit.voxelPos.x, terrainHit.voxelPos.y, terrainHit.voxelPos.z, VOXEL_SHOT_DAMAGE);
          if (result.destroyed) {
            this.soundAt(terrainHit.position, (distance, pan) => this.sounds.pickaxeHit(distance, pan));
          }
        }
        this.createImpactSparks(terrainHit.position, terrainHit.normal);
      }
    }
  }

  /** Mirror the authoritative round state into the HUD state. */
  private applyRoundSnapshot(round: RoundSnapshot): void {
    this.roundsEnabled = true;
    if (round.round) this.roundNumber = round.round;
    if (round.phase) {
      this.roundPhase = round.phase;
      // The winner banner lives exactly as long as the intermission. The local
      // clock clears it when it starts the next round; online this snapshot is
      // the only signal that the round has gone live again.
      if (round.phase === 'live') {
        this.roundWinner = null;
        this.roundWinnerNote = null;
      }
    }
    if (typeof round.timeLeft === 'number') this.roundTimeLeft = round.timeLeft;
    if (typeof round.intermission === 'number') this.roundIntermission = round.intermission;
    if (typeof round.duration === 'number' && round.duration > 0) this.roundDuration = round.duration;
    if (round.captures) {
      this.blueCaptures = round.captures.blue || 0;
      this.redCaptures = round.captures.red || 0;
    }
    if (round.wins) this.roundWins = { red: round.wins.red || 0, blue: round.wins.blue || 0 };
  }

  /** Resolve a combatant id to a display name + team for the killfeed. */
  private nameOf(id?: string | null): { name: string; team: Team | null } {
    if (!id) return { name: 'the world', team: null };
    if (id === this.localPlayerId) {
      return { name: this.playerName || 'You', team: this.playerTeam };
    }
    const remote = this.remotePlayers.get(id);
    if (remote) {
      return {
        name: remote.state.name || `Player ${id.slice(-4)}`,
        team: (remote.state.team as Team) ?? null,
      };
    }
    const fallback = id.startsWith('bot_') ? 'Bot' : 'Player';
    return { name: `${fallback} ${id.slice(-4)}`, team: null };
  }

  /** Append a death to the killfeed (client-side only, newest last). */
  private pushKillfeed(
    killerId: string | undefined,
    victimId: string,
    weapon?: string,
    isHeadshot: boolean = false,
  ): void {
    const killer = this.nameOf(killerId);
    const victim = this.nameOf(victimId);
    let label = 'Unknown';
    if (weapon === 'rifle' || weapon === 'smg') {
      label = WEAPONS[weapon]?.name ?? weapon.toUpperCase();
    } else if (weapon) {
      label = weapon.charAt(0).toUpperCase() + weapon.slice(1);
    } else if (!killerId) {
      label = 'World';
    }
    this.killfeed.push({
      id: ++this.killfeedSeq,
      killerId: killerId ?? null,
      victimId,
      killerName: killer.name,
      killerTeam: killer.team,
      victimName: victim.name,
      victimTeam: victim.team,
      weapon: label,
      isHeadshot,
      at: Date.now(),
    });
    if (this.killfeed.length > 6) this.killfeed.shift();
  }

  /** Enemies a friendly spotting post sees, computed locally for Bot Match
   *  and Beta; online play uses the server's authoritative report instead. */
  private localSpotContacts(): SpotContact[] {
    const posts = this.localEmplacements.filter((e) =>
      !e.wreck && e.kind === 'spottingPost' && e.team === this.playerTeam && e.hp > 0);
    if (posts.length === 0) return [];
    const seen = (x: number, z: number) => posts.some((post) =>
      Math.hypot(x - post.position.x, z - post.position.z) <= SPOTTING_POST_RADIUS);
    const contacts: SpotContact[] = [];
    for (const bot of this.bots) {
      if (bot.isDead || bot.team === this.playerTeam) continue;
      if (!seen(bot.position.x, bot.position.z)) continue;
      contacts.push({ id: bot.name, team: bot.team, position: { x: bot.position.x, y: bot.position.y, z: bot.position.z } });
    }
    for (const [id, remote] of this.remotePlayers) {
      if (remote.hiddenByInterest || remote.state.isDead || remote.state.team === this.playerTeam) continue;
      const position = remote.mesh.position;
      if (!seen(position.x, position.z)) continue;
      contacts.push({ id, team: remote.state.team, position: { x: position.x, y: position.y, z: position.z } });
    }
    return contacts;
  }

  /** Every enemy a friendly post is currently marking, online or offline. A
   *  report older than 1.5 s means the online post is gone. */
  private currentSpotContacts(): SpotContact[] {
    return this.gameMode === 'online'
      ? (performance.now() - this.spotReportAt < 1500 ? this.spottedContacts : [])
      : this.localSpotContacts();
  }

  /** Project spotted enemies to HUD percentages, dropping anything behind the
   *  camera or off screen. */
  private spotContactsForHud(contacts: SpotContact[]): SpotMarker[] {
    if (contacts.length === 0) return [];
    const camera = this.player.camera;
    camera.updateMatrixWorld();
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    const markers: SpotMarker[] = [];
    for (const contact of contacts) {
      const to = new THREE.Vector3(
        contact.position.x - camera.position.x,
        contact.position.y + 1.4 - camera.position.y,
        contact.position.z - camera.position.z,
      );
      if (to.dot(forward) <= 0) continue;
      const projected = new THREE.Vector3(contact.position.x, contact.position.y + 1.4, contact.position.z).project(camera);
      if (Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1) continue;
      markers.push({
        id: contact.id,
        team: contact.team,
        xPct: (projected.x * 0.5 + 0.5) * 100,
        yPct: (-projected.y * 0.5 + 0.5) * 100,
        distance: Math.round(Math.hypot(contact.position.x - this.player.position.x, contact.position.z - this.player.position.z)),
      });
    }
    return markers;
  }

  private spotPostForHud(): SpotPostCoverage | null {
    return spotPostCoverage(
      this.gameMode === 'online' ? this.emplacedSnapshots.values() : this.localEmplacements,
      this.playerTeam,
      this.player.position,
      this.player.getForward(),
    );
  }

  private emitState(): void {
    if (this.onStateChange) {
      const weapon = this.weapons[this.equipment];
      // Online play keeps `flag.carrier` null on purpose: the server owns who
      // holds what (`server*FlagCarrierId`), and the visual flag stays hidden at
      // its post while a carrier wears the backpack copy. Reading the flag
      // objects there made every badge say "At Base" while a bot ran with the
      // flag, and hid enemy carriers from the carrier line. Offline matches
      // still have real carriers on the flag objects, so each mode reads its own.
      const serverFlags = this.gameMode === 'online';
      const carrierNameOf = (id: string | null): string => {
        if (!id) return '';
        if (id === this.localPlayerId) return `You (${this.playerTeam.toUpperCase()})`;
        const remote = this.remotePlayers.get(id);
        const state = remote?.state;
        if (!state) return '';
        const name = state.name ?? 'Soldier';
        return state.team ? `${name} (${state.team.toUpperCase()})` : name;
      };

      let carrierName = '';
      if (serverFlags) {
        carrierName = this.player.carryingFlag
          ? `You (${this.playerTeam.toUpperCase()})`
          : carrierNameOf(this.serverRedFlagCarrierId) || carrierNameOf(this.serverBlueFlagCarrierId);
      } else if (this.player.carryingFlag) {
        carrierName = `You (${this.playerTeam.toUpperCase()})`;
      } else if (this.redFlag?.carrier) {
        carrierName = `${this.redFlag.carrier.name} (${this.redFlag.carrier.isPlayer ? this.playerTeam.toUpperCase() : this.redFlag.carrier.bot?.team.toUpperCase()})`;
      } else if (this.blueFlag?.carrier) {
        carrierName = `${this.blueFlag.carrier.name} (${this.blueFlag.carrier.isPlayer ? this.playerTeam.toUpperCase() : this.blueFlag.carrier.bot?.team.toUpperCase()})`;
      }

      let blueFlagStatus: 'at_base' | 'carried' | 'dropped' | 'captured' = 'at_base';
      let blueFlagTimer = 0;
      if (this.blueFlag) {
        if (this.blueFlag.isCaptured) {
          blueFlagStatus = 'captured';
          blueFlagTimer = this.blueFlag.capturedTimer;
        } else if (serverFlags ? this.serverBlueFlagCarrierId !== null : !!this.blueFlag.carrier) {
          blueFlagStatus = 'carried';
        } else if (serverFlags ? !this.serverBlueFlagAtBase : this.blueFlag.isDropped) {
          blueFlagStatus = 'dropped';
          blueFlagTimer = serverFlags ? 0 : this.blueFlag.dropTimer;
        }
      }

      let redFlagStatus: 'at_base' | 'carried' | 'dropped' | 'captured' = 'at_base';
      let redFlagTimer = 0;
      if (this.redFlag) {
        if (this.redFlag.isCaptured) {
          redFlagStatus = 'captured';
          redFlagTimer = this.redFlag.capturedTimer;
        } else if (serverFlags ? this.serverRedFlagCarrierId !== null : !!this.redFlag.carrier) {
          redFlagStatus = 'carried';
        } else if (serverFlags ? !this.serverRedFlagAtBase : this.redFlag.isDropped) {
          redFlagStatus = 'dropped';
          redFlagTimer = serverFlags ? 0 : this.redFlag.dropTimer;
        }
      }

      // Feedback layer: expire old killfeed rows and damage arcs, then compute
      // where each recent damage source currently sits on screen.
      const wallNow = Date.now();
      this.killfeed = this.killfeed.filter((k) => wallNow - k.at < KILLFEED_SECONDS * 1000);
      const monoNow = (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000;
      this.damageSources = this.damageSources.filter((src) => src.until > monoNow);
      const viewForward = this.player.getForward();
      const damageIndicators = this.damageSources.map((src) =>
        Math.round(relativeBearingDegrees(this.player.position, viewForward, src)),
      );

      const bench = this.workshops ? benchPosition(this.workshops[this.playerTeam].position) : null;
      const benchDistance = bench
        ? Math.hypot(this.player.position.x - bench.x, this.player.position.y - bench.y, this.player.position.z - bench.z)
        : null;
      this.benchOpen = benchDistance !== null && benchDistance <= BENCH_REACH;
      const workshopPos = this.workshops ? this.workshops[this.playerTeam].position : null;
      const workshopDistance = workshopPos
        ? Math.hypot(
            this.player.position.x - workshopPos.x,
            this.player.position.y - workshopPos.y,
            this.player.position.z - workshopPos.z,
          )
        : null;
      const workshopNearby = workshopDistance !== null && workshopDistance <= WORKSHOP_REACH;
      const crate = this.nearbySupplyCrate();
      // Counts only the player's own team: the bench needs to know how close
      // the team is to each build's limit, not how many the enemy has.
      const teamBuilds = this.gameMode === 'online' ? [...this.emplacedSnapshots.values()] : this.localEmplacements;
      const teamBuildCounts: Partial<Record<EmplacementKind, number>> = {};
      for (const build of teamBuilds) {
        if (build.wreck || build.team !== this.playerTeam) continue;
        teamBuildCounts[build.kind] = (teamBuildCounts[build.kind] ?? 0) + 1;
      }
      // Offline this player's slots are the whole team's; online the server sends
      // the team-wide tally so a teammate's spare cannot be forgotten either.
      const teamBlueprints = this.gameMode === 'online'
        ? this.teamBlueprints
        : this.craftedSlots.reduce<BlueprintCounts>((counts, kind) => {
            if (kind) counts[kind] = (counts[kind] ?? 0) + 1;
            return counts;
          }, {});

      // One post report feeds both HUD views: the markers are culled to the
      // view, the gunner ranges are not.
      const spotContacts = this.currentSpotContacts();
      const tankSeat = this.tankSeatState();
      const state: GameState = {
        hp: this.player.hp,
        maxHp: this.player.maxHp,
        equipment: this.equipment,
        inventory: this.inventory + this.depositable,
        // Bankable stock is natural terrain this life actually mined. The free
        // spawn/respawn stack is for building and never counts for a deposit.
        depositable: this.depositable,
        workshopStock: this.workshops?.[this.playerTeam].stock ?? 0,
        workshopCapacity: this.workshops?.[this.playerTeam].capacity ?? 0,
        workshopIncomePerSecond: this.serverWorkshopIncome ?? WORKSHOP_TRICKLE_PER_SECOND,
        jeepNearby: !!this.nearestJeep(),
        jeepDriving: !!this.drivingJeepId,
        jeepRiding: !!this.ridingJeepId,
        jeepHp: this.drivingJeepId
          ? (this.jeeps.get(this.drivingJeepId)?.state.hp ?? 0)
          : this.ridingJeepId ? (this.jeeps.get(this.ridingJeepId)?.state.hp ?? 0) : 0,
        jeepSpeed: Math.round(this.drivingJeepId ? (this.jeeps.get(this.drivingJeepId)?.state.speed ?? 0) : 0),
        vehicleKind: tankSeat?.state.kind ?? null,
        vehicleRole: tankSeat?.role ?? null,
        cannonRounds: tankSeat?.state.cannonRounds ?? null,
        mgRounds: tankSeat?.state.mgRounds ?? null,
        mgClips: tankSeat?.state.mgClips ?? null,
        workshopDistance: workshopDistance !== null ? Math.round(workshopDistance) : null,
        workshopNearby,
        benchDistance: benchDistance !== null ? Math.round(benchDistance) : null,
        benchOpen: this.benchOpen,
        blueprints: [...this.craftedSlots],
        teamBlueprints,
        blueprintCatalogue: this.blueprintCatalogue,
        benchMenuOpen: this.benchMenuOpen,
        helpOpen: this.helpOpen,
        betaDev: this.betaRules,
        teamBuildCounts,
        benchFeedback: this.benchMenuOpen ? this.benchFeedback : '',
        manningEmplacement: Boolean(this.mountedEmplacementId),
        manningKind: this.mountedEmplacementId
          ? (this.emplacedSnapshots.get(this.mountedEmplacementId)?.kind ?? null)
          : null,
        manningAmmo: this.mountedEmplacementId
          ? (this.emplacedSnapshots.get(this.mountedEmplacementId)?.ammo ?? null)
          : null,
        manningAim: this.mannedMortarAim(),
        emplacementNearby: this.nearbyMannableEmplacement() !== null,
        shellPacks: this.shellPacks,
        shellGunNearby: this.shellPackCandidate() !== null && (this.gameMode === 'online' || this.devMode),
        grenades: this.devMode || this.gameMode === 'online' ? this.playerGrenades : 0,
        grenadeCooldown: this.devMode || this.gameMode === 'online' ? this.grenadeCooldown : 0,
        crateNearby: crate !== null,
        crateStock: crate ? crate.stock : null,
        dismantleTarget: this.dismantleCandidate()?.type ?? null,
        dismantleProgress: this.dismantling
          ? Math.round(Math.min(1, Math.max(0, 1 - (this.dismantling.endsAt - performance.now()) / (EMPLACEMENT_DISMANTLE_SECONDS * 1000))) * 100) / 100
          : null,
        dismantleLabel: this.dismantling?.label ?? null,
        isDead: this.player.isDead,
        respawnTimer: this.player.respawnTimer,
        hitMarker: this.hitMarkerTimer > 0,
        // Sent only while it is up: the countdown itself was a float that
        // changed on every emit, which defeated the unchanged-state check below
        // for as long as a message was on screen.
        message: this.messageTimer > 0 ? this.message : '',
        buildMode: false,  // Always false with instant placement
        buildValid: this.inventory + this.depositable > 0,
        blueKills: this.blueKills,
        redKills: this.redKills,
        blueCaptures: this.blueCaptures,
        redCaptures: this.redCaptures,
        isAiming: this.isAiming,
        currentAmmo: weapon ? weapon.currentAmmo : 0,
        magazineSize: weapon ? weapon.magazineSize : 0,
        ammoReserve: this.ammoReserve,
        ammoCost: gunStats(this.equipment)?.ammoCost ?? null,
        isReloading: weapon ? weapon.isReloading : false,
        playerCarryingFlag: this.player.carryingFlag,
        flagCarrierName: carrierName,
        isSpectating: this.isSpectating,
        spectatorMode: this.spectatorMode,
        spectatorTrackedName: this.spectatorTrackedName,
        isOnline: this.gameMode === 'online',
        connectedPlayersCount: this.onlineRoster.size + 1,
        isNetworkConnected: this.networkClient ? this.networkClient.isConnected() : false,
        transportName: this.networkClient ? this.networkClient.getTransport() : 'Local',
        localPlayerId: this.localPlayerId,
        blueFlagStatus,
        redFlagStatus,
        blueFlagTimer,
        redFlagTimer,
        radioLog: this.radioLog,
        // The scoreboard only renders while Tab is held, so rebuilding and
        // serialising every row on each 50 ms emit while it is closed is wasted
        // work. Open Tab and the next emit builds it fresh; the cached copy
        // stays for the released state.
        scoreboard: this.tabHeld ? this.getCachedScoreboard() : this.cachedScoreboard,
        showScoreboard: this.tabHeld,
        roundsEnabled: this.roundsEnabled,
        roundNumber: this.roundNumber,
        roundPhase: this.roundPhase,
        roundTimeLeft: Math.floor(this.roundTimeLeft),
        roundIntermission: Math.floor(this.roundIntermission),
        roundDuration: this.roundDuration,
        roundWins: this.roundWins,
        roundWinner: this.roundWinner,
        roundWinnerNote: this.roundWinnerNote,
        roundTouches: this.roundTouches,
        roundReturns: this.roundReturns,
        killfeed: this.killfeed,
        damageIndicators,
        spotContacts: this.spotContactsForHud(spotContacts),
        spotRanges: spotContactRanges(spotContacts, this.player.position),
        spotPost: this.spotPostForHud(),
        pingMs: this.latency.read(Date.now()),
        spawnProtected: this.spawnProtected,
        audioMuted: this.sounds.isMuted(),
        audioVolume: this.sounds.getVolume(),
        customSettings: this.customSettings,
      };

      // One object per emit is one full reconcile of the HUD tree, so an
      // unchanged tick is not sent at all. Comparing the serialised state keeps
      // that exact for every field, including ones added later: the 86-field
      // state is 4 KB and costs ~15 µs to stringify, against a reconcile of the
      // whole HUD tree. The round clock is emitted in the whole seconds the HUD
      // prints, because at its old sub-second precision it was the one field
      // that changed on every 100 ms emit for a live round.
      const json = JSON.stringify(state);
      if (json === this.lastEmittedStateJson) return;
      this.lastEmittedStateJson = json;
      this.onStateChange(state);
    }
  }

  /** Rebuild the scoreboard only when its contents actually changed — avoids
   *  allocating new objects every tick and re-rendering React at 60fps. */
  private getCachedScoreboard(): ScoreboardData | undefined {
    const sb = this.buildScoreboard();
    const json = JSON.stringify(sb);
    if (json !== this.lastScoreboardJson) {
      this.lastScoreboardJson = json;
      this.cachedScoreboard = sb;
    }
    return this.cachedScoreboard;
  }

  /** Free the GPU memory of the finished match. The canvas and the renderer
   *  are reused by the next deploy, so only the scene's own buffers go: every
   *  match used to leave its world, props and rigs resident until the tab ran
   *  out of memory and the canvas went black. */
  private disposeScene(): void {
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    const collect = (root: THREE.Object3D) => root.traverse((object) => {
      const mesh = object as THREE.Mesh & { material?: THREE.Material | THREE.Material[] };
      if (mesh.geometry) geometries.add(mesh.geometry);
      const material = mesh.material;
      if (Array.isArray(material)) material.forEach((entry) => materials.add(entry));
      else if (material) materials.add(material);
    });
    // The view-model pass owns the gun meshes in its own scene, so collect
    // both trees; the shared gun materials are disposed with the rest.
    collect(this.scene);
    collect(this.weaponScene);
    for (const material of materials) {
      for (const value of Object.values(material as unknown as Record<string, unknown>)) {
        if (value && (value as THREE.Texture).isTexture) textures.add(value as THREE.Texture);
      }
      material.dispose();
    }
    for (const texture of textures) texture.dispose();
    for (const geometry of geometries) geometry.dispose();
    if (this.shellGeometry) {
      this.shellGeometry.cannon.dispose();
      this.shellGeometry.mortar.dispose();
      this.shellGeometry = null;
    }
    if (this.shellMaterial) {
      this.shellMaterial.cannon.dispose();
      this.shellMaterial.mortar.dispose();
      this.shellMaterial = null;
    }
    this.scene.clear();
    this.weaponScene.clear();
  }

  destroy(): void {
    this.running = false;
    this.stopLatencyProbe();
    if (this.animationFrame !== null) {
      cancelAnimationFrame(this.animationFrame);
      this.animationFrame = null;
    }
    this.clearGhost();
    this.wreckSmoke?.dispose();
    this.scuttleHissDue.clear();
    if (this.networkClient) {
      this.networkClient.disconnect();
    }
    window.removeEventListener('resize', this.boundResize);
    this.canvas.removeEventListener('mousedown', this.boundMouseDown);
    window.removeEventListener('mouseup', this.boundMouseUp);
    this.canvas.removeEventListener('wheel', this.boundWheel);
    document.removeEventListener('keydown', this.boundKeyDown);
    document.removeEventListener('keyup', this.boundKeyUp);
    document.removeEventListener('mousemove', this.boundMouseMove);
    window.removeEventListener('blur', this.boundBlur);
    this.canvas.removeEventListener('contextmenu', this.boundContextMenu);
    this.nameTags.dispose();
    this.contactShadows.dispose();
    this.disposeScene();
    this.sounds.dispose();
    this.renderer.dispose();
  }
}

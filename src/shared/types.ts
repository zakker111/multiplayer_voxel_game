// Shared types for client-server communication

/**
 * The build version shown in the HUD and `/api/status`. One home on purpose:
 * `package.json` mirrors it and `tests/integrity.test.mjs` fails when they drift.
 */
export const GAME_VERSION = '2.17.0';

export interface Position {
  x: number;
  y: number;
  z: number;
}

export interface Rotation {
  yaw: number;
  pitch: number;
}

export interface PlayerState {
  id: string;
  position: Position;
  rotation: Rotation;
  /** Not on the tick wire or `playerUpdated` events: a client places a body
   *  from its position and never reads another body's velocity, so those bytes
   *  carried no information. Full join/init states still fill it. */
  velocity?: Position;
  hp: number;
  team: 'red' | 'blue';
  isDead: boolean;
  equipment: 'rifle' | 'smg' | 'pickaxe' | 'spade';
  isAiming: boolean;
  isCrouching: boolean;
  isSprinting: boolean;
  isShooting?: boolean;
  currentAmmo?: number;
  magazineSize?: number;
  /** Rounds in the player's pouch; reloads draw from it and it is refilled by
   *  buying magazines at the bench. */
  reserveAmmo?: number;
  isReloading?: boolean;
  aimTransition?: number; // 0-1 for smooth aiming animation
  carryingFlag?: boolean; // Is player carrying enemy flag?
  spawnProtected?: boolean; // spawn invulnerability is still active (HUD shield)
  /** Shell packs carried for a cannon or mortar; loaded beside the gun. */
  shellPacks?: number;
  /** Frag grenades left this life; the online server owns the stack. */
  grenades?: number;
  isBot?: boolean; // Server-authoritative: true for AI combatants (scoreboard)
  name?: string;   // Display name shown on the Tab scoreboard / nametags
  /** Short label for the bot's current goal, shown on its name tag online. */
  botGoal?: string;
}

/** Per-combatant scoreboard tallies (kills/deaths/flag captures). Broadcast
 *  to all clients via `statsUpdate` so the Tab scoreboard can rank players. */
export interface PlayerStats {
  kills: number;
  deaths: number;
  captures: number;
}

export interface VoxelChange {
  x: number;
  y: number;
  z: number;
  type: number;
  durability: number;
  /** Player or bot id whose tool removed this block. Clients pull their own
   *  tool removals into their body as chips and draw nothing for anyone else's;
   *  absent for combat damage, which drops the block to the ground. */
  by?: string;
  /** The block lost its support rather than being dug or shot out. Clients drop
   *  the whole block instead of a handful of chips, so a collapse reads as the
   *  structure coming down. */
  collapsed?: boolean;
}

export interface ChunkData {
  chunkX: number;
  chunkZ: number;
  voxels: VoxelChange[];
}

// Client -> Server messages
export type ClientMessage =
  | { type: 'placeEmplacement'; kind: EmplacementKind; position: Position; yaw: number; slot: number }
  | { type: 'previewEmplacement'; kind: EmplacementKind; position: Position; yaw: number; slot: number }
  | { type: 'craftBlueprint'; kind: EmplacementKind; slot: number }
  // Hand a crafted blueprint back for its cost and open the slot again. The
  // bench charges up front, so a blueprint that can never be placed would hold
  // team stock hostage without this.
  | { type: 'returnBlueprint'; slot: number }
  | { type: 'mountEmplacement'; emplacementId: string }
  | { type: 'dismountEmplacement' }
  // Tear down a friendly structure and return its cost to the team stock, so a
  // build dropped in a doorway is not permanent.
  | { type: 'dismantleEmplacement'; emplacementId: string }
  | { type: 'cancelDismantle' }
  // `target` is the ground point a mortar should land on (the crosshair hit).
  // The server validates the range and solves the arc itself.
  | { type: 'fireEmplacement'; target?: Position }
  | { type: 'useSupplyCrate'; emplacementId: string; action: 'deposit' | 'draw' }
  // Shell resupply: buy a carried pack at the bench, then load it beside (or
  // while manning) a friendly cannon or mortar.
  | { type: 'craftShellPack' }
  | { type: 'loadShellPack'; emplacementId: string }
  // `mapSize` was added after the first online builds. A client that omits it
  // is an old build, which the server treats as the original 640-block arena;
  // a resized host refuses that join instead of seating it in the wrong world.
  | { type: 'join'; team: 'red' | 'blue'; position?: Position; name?: string; password?: string; mapSize?: number }
  | { type: 'playerInput'; input: PlayerInput }
  | { type: 'shoot'; origin: Position; direction: Position; targetId?: string; isHeadshot?: boolean; /** The shooter's measured round trip, so the server can rewind the target to where it was drawn. */ latencyMs?: number; weapon?: string }
  // Throw one frag from the camera. The server owns the stack, cooldown, arc,
  // blast and crater; the client only asks and renders the events it sends.
  | { type: 'throwGrenade' }
  | { type: 'useTool'; tool: 'pickaxe' | 'spade'; target: Position }
  | { type: 'build'; position: Position }
  | { type: 'depositWorkshop'; team: 'red' | 'blue' }
  | { type: 'buildJeep' }
  // Build one of the VEHICLES kinds at this team's workshop. `buildJeep` stays
  // accepted as the older message shape for a jeep.
  | { type: 'buildVehicle'; kind: VehicleKind }
  // Scuttle a friendly jeep in reach and return its cost to the team stock, so
  // a vehicle wedged in a doorway is not 40 blocks of dead weight all round.
  | { type: 'scuttleJeep'; vehicleId: string }
  | { type: 'enterJeep'; vehicleId: string }
  | { type: 'exitJeep' }
  | { type: 'driveJeep'; throttle: number; steering: number; brake: boolean }
  // Fire a mounted weapon from a vehicle seat. The server owns the ammo, the
  // seat role and the aim clamp; the client only pulls the trigger.
  | { type: 'fireVehicle'; weapon: 'cannon' | 'mg' }
  | { type: 'reload' }
  // Buy one magazine of the equipped gun at this team's blueprint bench, paid
  // from the workshop stock. The server validates reach, stock and pouch space.
  | { type: 'craftAmmo' }
  | { type: 'pickupFlag' }
  | { type: 'captureFlag'; team: 'red' | 'blue' }
  | { type: 'toggleSpectator' }
  | { type: 'footstep'; volume: number; pitch: number }
  | { type: 'requestRespawn'; position?: Position }
  // Round-trip probe: the server echoes `t` straight back so the client can
  // measure latency without relying on WebSocket protocol pings.
  | { type: 'ping'; t: number }
  /** Server latency probe bounced straight back, so the host can measure this
   *  client's round trip for everyone's Tab scoreboard row. */
  | { type: 'latencyProbeReply'; t: number }
  | { type: 'disconnect' };

export interface PlayerInput {
  moveX: number;
  moveZ: number;
  jump: boolean;
  crouch: boolean;
  sprint: boolean;
  yaw: number;
  pitch: number;
  position?: Position;
  equipment?: 'rifle' | 'smg' | 'pickaxe' | 'spade';
  isAiming?: boolean;
}

// Server -> Client messages
export interface FlagSnapshot {
  atBase: boolean;
  carrierId: string | null;
  respawnTimer: number;
  droppedPosition: Position | null;
}

export type RoundPhase = 'live' | 'intermission';

/** Authoritative round state, mirrored to every client (and included in `init`
 *  so a late joiner immediately sees the current round and clock). */
export interface RoundSnapshot {
  /** 1-based round number for this server session. */
  round: number;
  phase: RoundPhase;
  /** Seconds left in the live round (0 during an intermission). */
  timeLeft: number;
  /** Seconds left of the intermission (0 while the round is live). */
  intermission: number;
  captures: { red: number; blue: number };
  /** Enemy-flag pickups per team this round. Breaks a capture tie. */
  touches: { red: number; blue: number };
  /** Own dropped flag returned by a teammate this round. Breaks a touch tie. */
  returns: { red: number; blue: number };
  /** Rounds won per team this session. */
  wins: { red: number; blue: number };
  /** Configured round length in seconds, so the HUD can draw a clock/bar. */
  duration: number;
}

export type RoundWinner = 'red' | 'blue' | 'draw';

export interface WorkshopSnapshot {
  position: Position;
  stock: number;
  capacity: number;
}

export type Workshops = Record<'red' | 'blue', WorkshopSnapshot>;

export interface JeepSnapshot {
  id: string;
  /** Which VEHICLES record drives this vehicle's stats and footprint. */
  kind: VehicleKind;
  team: 'red' | 'blue';
  position: Position;
  yaw: number;
  speed: number;
  hp: number;
  driverId: string | null;
  /** Second seat: rides along, cannot steer, and leaves with the jeep. */
  passengerId: string | null;
  wreck: boolean;
  /** Fixed tank weapons: cannon rounds, MG rounds and the clip count shown in
   *  the HUD. Jeep snapshots leave these unset. */
  cannonRounds?: number;
  mgRounds?: number;
  mgClips?: number;
  /** World-space aim of the tank cannon and cupola MG, so every client draws
   *  the barrels where the crew is aiming. Jeep snapshots leave these unset. */
  turretYaw?: number;
  turretPitch?: number;
  mgYaw?: number;
  mgPitch?: number;
  /** Seconds left before an abandoned jeep scuttles itself. The server computes
   *  it into every broadcast and the offline client fills the same field, so a
   *  warning (and its hiss) reads from one place. Null or absent while the clock
   *  is off: a crewed or wrecked jeep has no fuse. */
  idleRemaining?: number | null;
}

/** Blueprints a team holds in slots, by kind. Every one of them will take a
 *  team slot when placed, so they count against the per-team build limit. */
export type BlueprintCounts = Partial<Record<EmplacementKind, number>>;

export type ServerMessage =
  | { type: 'init'; playerId: string; mapSize?: number; sessionToken?: string; state: PlayerState; players: Array<{ id: string; state: PlayerState }>; scores: { red: number; blue: number }; captures: { red: number; blue: number }; stats?: Record<string, PlayerStats>; inventory?: number; depositable?: number; workshops?: Workshops;   jeeps?: JeepSnapshot[]; emplacements?: EmplacementSnapshot[]; voxelChanges?: VoxelChange[]; flags?: { blue: FlagSnapshot; red: FlagSnapshot }; round?: RoundSnapshot; blueprints?: BlueprintSlots; teamBlueprints?: BlueprintCounts; workshopIncomePerSecond?: number; /** Seconds a dead player waits before respawning (the server's RESPAWN_SECONDS). */ respawnSeconds?: number; /** The server runs the beta ruleset (cap 4, cannon 3, ammo cache): the client mirrors it. */ betaRules?: boolean; /** False when this server keeps the spectator camera for admins only. */ canSpectate?: boolean; /** True when out-of-range culling uses `playerHidden`; older servers omit it and cull with `playerLeft`. */ playerHidden?: true }
  | { type: 'roundUpdate'; round: RoundSnapshot }
  | { type: 'roundEnded'; round: number; winner: RoundWinner; captures: { red: number; blue: number }; touches?: { red: number; blue: number }; returns?: { red: number; blue: number }; wins: { red: number; blue: number } }
  | { type: 'gameState'; state: GameState }
  | { type: 'joined'; state: PlayerState }
  | { type: 'playerJoined'; playerId: string; state: PlayerState }
  | { type: 'playerLeft'; playerId: string }
  /** A body left this client's interest radius: drop its mesh, but it is still
   *  in the match (and on the Tab scoreboard). Only `playerLeft` is a leave. */
  | { type: 'playerHidden'; playerId: string }
  | { type: 'playerUpdated'; playerId: string; state: PlayerState }
  | { type: 'playerShot'; playerId: string; origin: Position; direction: Position; weapon: string }
  | { type: 'voxelChanged'; change: VoxelChange }
  /** A round ended and the server regenerated the map: rebuild the terrain. */
  | { type: 'worldReset' }
  | { type: 'chunkUpdated'; chunk: ChunkData }
  | { type: 'playerDamaged'; playerId: string; damage: number; attackerId?: string }
  | { type: 'playerDied'; playerId: string; killerId?: string; weapon?: string; isHeadshot?: boolean }
  | { type: 'pong'; t: number }
  /** Host's round-trip probe: the client echoes the timestamp as
   *  `latencyProbeReply` and the host times it. */
  | { type: 'latencyProbe'; t: number }
  /** Latest measured round trip per player id, for the Tab scoreboard. */
  | { type: 'pings'; pings: Record<string, number> }
  | { type: 'scoreUpdate'; scores: { red: number; blue: number } }
  | { type: 'statsUpdate'; stats: Record<string, PlayerStats> }
  | { type: 'playerRespawned'; playerId: string; position: Position }
  | { type: 'hitConfirmed'; targetId: string; damage: number; isHeadshot: boolean }
  | { type: 'inventoryUpdated'; inventory: number }
  | { type: 'resourcesUpdated'; depositable: number }
  | { type: 'workshopsUpdated'; workshops: Workshops }
  | { type: 'jeepsUpdated'; jeeps: JeepSnapshot[] }
  /** An abandoned jeep scuttled itself where it stood: draw the blast there. */
  | { type: 'jeepExploded'; jeepId: string; position: Position }
  | { type: 'emplacementsUpdated'; emplacements: EmplacementSnapshot[] }
  | { type: 'spotReport'; contacts: SpotContact[] }
  | { type: 'emplacementDamaged'; emplacementId: string; damage: number; hp: number; maxHp: number }
  | { type: 'jeepDamaged'; jeepId: string; position: Position; damage: number; shooterId: string }
  | { type: 'emplacementPreview'; ok: boolean; reason?: string; position?: Position; yaw?: number }
  | { type: 'emplacementMessage'; message: string }
  | { type: 'ammoMessage'; message: string }
  /** Host announcement for everyone (shutdown warnings, admin messages). */
  | { type: 'announcement'; message: string }
  | { type: 'emplacementMounted'; emplacementId: string; kind?: EmplacementKind; position: Position; yaw: number }
  | { type: 'shellFired'; id: string; kind: EmplacementKind; position: Position; velocity: Position }
  | { type: 'shellImpact'; id: string; kind: EmplacementKind; position: Position; radius: number }
  /** A server-owned frag left a hand. Every client draws its flight and bounce. */
  | { type: 'grenadeFired'; id: string; team: 'red' | 'blue'; ownerId: string; position: Position; velocity: Position }
  /** A frag struck the ground or a wall hard enough to clank. */
  | { type: 'grenadeBounced'; id: string; position: Position; speed: number }
  /** A frag burst: the server already resolved damage and the voxel crater. */
  | { type: 'grenadeExploded'; id: string; position: Position; radius: number }
  /** The thrower's own frag stack and cooldown, for the HUD. */
  | { type: 'grenadeState'; grenades: number; cooldown: number }
  | { type: 'emplacementExited'; position: Position }
  | { type: 'blueprintsUpdated'; blueprints: BlueprintSlots; teamBlueprints?: BlueprintCounts }
  | { type: 'jeepExited'; position: Position }
  /** A tank crew weapon fired: every client draws its flash and tracer. */
  | { type: 'vehicleShot'; vehicleId: string; seat: 'driver' | 'passenger'; weapon: 'cannon' | 'mg'; origin: Position; direction: Position }
  | { type: 'jeepMessage'; message: string }
  | { type: 'flagCaptured'; team: 'red' | 'blue'; flagTeam?: 'red' | 'blue'; playerId: string; captures: { red: number; blue: number } }
  | { type: 'flagPickedUp'; playerId: string; flagTeam: 'red' | 'blue' }
  | { type: 'flagDropped'; position: Position; flagTeam: 'red' | 'blue'; playerId?: string }
  | { type: 'flagReturned'; flagTeam: 'red' | 'blue' }
  | { type: 'spectatorToggled'; playerId: string; isSpectating: boolean; respawnSecondsRemaining?: number }
  | { type: 'footstep'; playerId: string; volume: number; pitch: number; position?: Position }
  | { type: 'kicked'; reason: string; banned: boolean };

export interface GameState {
  players: Map<string, PlayerState>;
  scores: { red: number; blue: number };
  serverTime: number;
  /** Custom match settings, present only for a Custom (offline) match. */
  customSettings?: CustomMatchSettings | null;
}

// Constants (shared between client and server)
// NOTE: single source of truth for map size. The client voxel world
// (src/game/world.ts) imports this value — do not re-declare it there.
// The host may set `mapSize` in server-settings.json (SERVER_MAP_SIZE);
// `applyWorldSize()` resizes the arena and every layout position derived from
// it. The default is the 768 m battlefield (48 chunks of 16 m, half 384 m), a
// little larger than the original 640 m arena so the rear spawns have room.
export const DEFAULT_WORLD_SIZE = 768; // 48 chunks of CHUNK_SIZE(16); keeps half=384 aligned to chunk grid
/** Bounds a host may pick. The size must stay a multiple of CHUNK_SIZE*2 so the
 *  half-extent lands on the chunk grid and every gameplay position keeps its
 *  proportion of the arena. */
export const MIN_WORLD_SIZE = 320;
export const MAX_WORLD_SIZE = 1280;
export const WORLD_SIZE_STEP = 32;
export let WORLD_SIZE = DEFAULT_WORLD_SIZE;
export const CHUNK_SIZE = 16;

/** Half-extent of the playable map. Derived from WORLD_SIZE so that resizing
 *  the map can never again leave the spawn zones outside the \"fell out of the
 *  world\" bounds (a hardcoded 124 here made every spawn self-eliminate). */
export let WORLD_HALF = WORLD_SIZE / 2;

/** Below this Y a player has fallen out of the world. Sits under the terrain
 *  floor so a deep mine shaft is a fight, not an instant void death. */
export const VOID_KILL_Y = -48;

/** True when a position is outside the playable map or below the void floor. */
export function isOutOfWorld(pos: { x: number; y: number; z: number }): boolean {
  return (
    pos.y < VOID_KILL_Y ||
    pos.x < -WORLD_HALF || pos.x >= WORLD_HALF ||
    pos.z < -WORLD_HALF || pos.z >= WORLD_HALF
  );
}

export const GROUND_LEVEL = 8;
export const MAX_BUILD_UP = 20;
/** The deepest terrain layer. Solid stone, and the one layer neither digging
 *  nor blasts can remove, so a full-depth shaft always has a floor under it. */
export const WORLD_FLOOR_Y = -36;
/** How far below GROUND_LEVEL a player may mine. Reaches the floor layer. */
export const MAX_DIG_DOWN = 44;
export const VOXEL_SIZE = 1;

export const VOXEL_AIR = 0;
export const VOXEL_DIRT = 1;
export const VOXEL_STONE = 2;
export const VOXEL_GRASS = 3;
export const VOXEL_BUILT = 4;

/** Starting HP of a solid block. Durability is a float pool: a block can sit at
 *  a partial value, and the client shades it by
 *  `durability / VOXEL_MAX_DURABILITY` so chip damage is visible. */
export const VOXEL_MAX_DURABILITY = 1;

/** Damage one rifle or SMG round does to a block: a third of its pool, so a
 *  block always takes exactly three rounds and each one removes a fraction.
 *  Voxel durability is a float pool precisely so this need not be a whole
 *  number. */
export const VOXEL_SHOT_DAMAGE = VOXEL_MAX_DURABILITY / 3;

/** A sliver left behind by float subtraction still counts as a broken block,
 *  so the third round always breaks it (1 - 3 * (1/3) is not exactly 0). */
export const VOXEL_DURABILITY_EPSILON = 1e-9;

// The garage is a protected visual structure, not a destructible voxel entity.
// A fixed footprint keeps its floor and future vehicle pad clear of edits.
export let WORKSHOP_CENTERS = {
  blue: { x: 56, z: -231 },
  red: { x: 56, z: 231 },
};

/** Blocks each team can spend before anyone has mined. It has to cover the MG
 *  nest (70): that is the build the whole bench exists for, and a round that
 *  opens with it refused — while bots, which never mine, could not build one at
 *  all — reads as a broken bench rather than as an economy. */
export const WORKSHOP_START_STOCK = 80;
export const WORKSHOP_CAPACITY = 200;
export const WORKSHOP_REACH = 8;

/** HQ trickle: blocks each workshop earns per second of a live round without
 *  anyone mining, so a bot-heavy team does not stall at its opening stock and
 *  the bench, jeeps and nests all stop mattering. */
export const WORKSHOP_TRICKLE_PER_SECOND = 0.4;

/** Where the trickle stops paying. It is a maintenance floor, not an income:
 *  the HQ keeps the shop topped up to the opening stock so a wiped team can
 *  always buy its next nest, and everything above that has to be mined or
 *  captured. A flat trickle to capacity was measured filling the shop to 200
 *  for a whole round, with both miners idle at the bench and every deposited
 *  block discarded. */
export const WORKSHOP_TRICKLE_FLOOR = WORKSHOP_START_STOCK;

/** Blocks a capture is worth to the scoring team, on top of the point. It makes
 *  playing the objective pay for the next build. */
export const CAPTURE_BLOCK_REWARD = 40;

/** A destroyed vehicle or build keeps smoking for this long before it is
 *  removed. The wreck no longer counts against its team's limit, so a squad can
 *  replace it immediately. */
export const WRECK_LIFETIME_SECONDS = 180;

/** A jeep with nobody aboard and no input for this long is removed, so an
 *  abandoned vehicle cannot sit on the map (and its team's limit) forever.
 *  The clock starts when the last occupant leaves. Structures never idle out:
 *  an unmanned nest is a defensive build, not litter. */
export const JEEP_IDLE_LIFETIME_SECONDS = 300;

/** How long before it scuttles an abandoned jeep starts warning: its hiss and
 *  tick run through this last stretch, so whoever left it has time to walk back
 *  and save it. */
export const JEEP_SCUTTLE_WARNING_SECONDS = 20;

/** The blueprint bench sits inside the workshop's protected cells (clear of the
 *  jeep pad at x+11), so a bench can never be dug out or built over. It is kept
 *  near the pad centre on purpose: the pad is 8x8, so a bench shoved into one
 *  corner leaves the opposite corner out of reach of a press of B. */
export const BENCH_OFFSET = { x: -1, z: 1 } as const;
/** Reach from the bench point. It has to cover the whole 8x8 workshop pad (its
 *  corners are 5.7 m from the centre) plus a step off it, or "stand at your
 *  blueprint bench" refuses on the very pad the bench stands on. */
export const BENCH_REACH = 8;

export function benchPosition(workshop: Position): Position {
  return { x: workshop.x + BENCH_OFFSET.x, y: workshop.y, z: workshop.z + BENCH_OFFSET.z };
}

/** Vehicles are data, not code: one record per kind carries the workshop cost,
 *  durability, per-team limit and physical footprint, so the build/enter/drive/
 *  damage path is shared instead of copied for every new vehicle. */
export type VehicleKind = 'jeep' | 'tank';

/** What can damage a vehicle. Small arms and frags bounce off tank armour; only
 *  mortar and cannon shells hurt it. */
export type VehicleDamageSource = 'smallArms' | 'grenade' | 'mortar' | 'cannon';

/** The tank's fixed cannon: a handful of direct-fire rounds, topped up only by
 *  a shell pack a crew member carries (five cannon rounds a pack, the fixed
 *  load is the cap). Its blast damage and radius are the shared cannon shell
 *  constants, so they are not repeated here. */
export interface VehicleCannonSpec {
  rounds: number;
  fireInterval: number;
  /** Total traverse arc centred on the hull, in radians. */
  arc: number;
  minPitch: number;
  maxPitch: number;
}

/** The tank's cupola machine gun: three fixed clips, no reload. */
export interface VehicleMgSpec {
  clips: number;
  clipSize: number;
  fireInterval: number;
  damage: number;
  maxRange: number;
  /** Total traverse arc centred on the hull, in radians. */
  arc: number;
  minPitch: number;
  maxPitch: number;
}

/** Physical shape shared by anything solid the server places in the world:
 *  oriented box half-extents, the same rectangle collision and bullets use. */
export interface Footprint {
  halfWidth: number;
  halfLength: number;
  height: number;
}

export interface VehicleSpec extends Footprint {
  kind: VehicleKind;
  /** Team workshop blocks spent to build one. */
  cost: number;
  maxHp: number;
  /** Live vehicles a team may field at once. */
  teamLimit: number;
  /** How close a player must stand to board. */
  enterReach: number;
  // Arcade handling. A tank and a jeep differ here far more than in their HP.
  /** Forward speed cap in metres per second. */
  topSpeed: number;
  /** Reverse speed cap (a positive number; applied backwards). */
  reverseSpeed: number;
  /** How fast speed may change, m/s². */
  acceleration: number;
  /** Steering rate in radians per second at full authority. */
  turnRate: number;
  /** Speed at which steering reaches full authority. */
  fullTurnSpeed: number;
  /** Highest ground step the hull can take in one move, in voxels. Default 1.
   *  Both vehicles are capped at one voxel; a drop is unlimited. */
  maxClimb?: number;
  /** Only an armoured hull ignores small arms and frags. A vehicle that omits
   *  this is light-skinned ('light') and takes every source as jeeps always
   *  did. */
  armor?: 'light' | 'armored';
  /** Fixed cannon, if this vehicle has one. */
  cannon?: VehicleCannonSpec;
  /** Fixed machine gun, if this vehicle has one. */
  mg?: VehicleMgSpec;
}

export const VEHICLES: Record<VehicleKind, VehicleSpec> = {
  jeep: {
    kind: 'jeep', cost: 40, maxHp: 250, teamLimit: 15,
    halfWidth: 1.3, halfLength: 2, height: 2, enterReach: 4,
    topSpeed: 12, reverseSpeed: 5, acceleration: 10, turnRate: 1.4, fullTurnSpeed: 4,
    armor: 'light',
  },
  // A two-seat armoured vehicle. It is slower and much tougher than a jeep:
  // ten cannon rounds and three MG clips are its whole ammunition load, and
  // small arms cannot open the hull — frags, mortar and cannon can. It is
  // bought from the same workshop pad as a jeep, for a much higher price.
  tank: {
    kind: 'tank', cost: 120, maxHp: 900, teamLimit: 1,
    halfWidth: 2, halfLength: 3, height: 2.2, enterReach: 5,
    topSpeed: 7, reverseSpeed: 3.5, acceleration: 4, turnRate: 0.75, fullTurnSpeed: 3,
    // Tracks do not buy a taller step: like the jeep it climbs one voxel, but a
    // drop off a ledge is unlimited for both.
    maxClimb: 1,
    armor: 'armored',
    cannon: {
      // A forward-firing gun: it traverses a quarter turn either side of the
      // hull, so it cannot shoot through its own hull or cover the rear. The
      // cupola MG keeps the wider arc. Pitch limits are explicit so the barrel
      // neither digs into the ground nor points at the sky.
      rounds: 10, fireInterval: 3,
      arc: Math.PI / 2, minPitch: -0.15, maxPitch: 0.85,
    },
    mg: {
      clips: 3, clipSize: 30, fireInterval: 0.1, damage: 30, maxRange: 110,
      arc: Math.PI * 1.2, minPitch: -0.35, maxPitch: 0.5,
    },
  },
};

export function vehicleSpec(kind: VehicleKind): VehicleSpec {
  return VEHICLES[kind];
}

/** The one place armour decides what a hit is worth. Both hosts call this, so
 *  an online tank and an offline one cannot disagree about what hurts them. */
export function vehicleDamageTaken(kind: VehicleKind, source: VehicleDamageSource, raw: number): number {
  if (!(raw > 0)) return 0;
  const armoured = VEHICLES[kind].armor === 'armored';
  return armoured && (source === 'smallArms' || source === 'grenade') ? 0 : raw;
}

/** Clamp a crew member's look to the seat's traverse arc and pitch stops. The
 *  server, the offline round and the seated camera all call this, so the
 *  crosshair is always the barrel. */
export function clampVehicleAim(
  weapon: { arc: number; minPitch: number; maxPitch: number },
  hullYaw: number, viewYaw: number, viewPitch: number,
): { yaw: number; pitch: number } {
  const half = weapon.arc / 2;
  const offset = Math.atan2(Math.sin(viewYaw - hullYaw), Math.cos(viewYaw - hullYaw));
  return {
    yaw: hullYaw + Math.max(-half, Math.min(half, offset)),
    pitch: Math.max(weapon.minPitch, Math.min(weapon.maxPitch, viewPitch)),
  };
}

/** Direct hits from the two artillery types. A light vehicle is still wrecked
 *  in one round; these numbers are what an armoured hull takes instead. */
export const TANK_DIRECT_CANNON_DAMAGE = 300;
export const TANK_DIRECT_MORTAR_DAMAGE = 90;

/** What a shell that burst on the hull does: an armoured vehicle takes the
 *  fixed direct number, a light one is wrecked. Null means "wreck it". */
export function vehicleDirectHitDamage(kind: VehicleKind, mortar: boolean): number | null {
  if (VEHICLES[kind].armor !== 'armored') return null;
  return mortar ? TANK_DIRECT_MORTAR_DAMAGE : TANK_DIRECT_CANNON_DAMAGE;
}

export type EmplacementKind = 'mgNest' | 'cannon' | 'mortar' | 'supplyCrate' | 'spottingPost' | 'ammoCache';

/** The three blueprint slots a player carries. A crafted slot holds one kind and
 *  is emptied when that blueprint is placed. */
export type BlueprintSlots = [EmplacementKind | null, EmplacementKind | null, EmplacementKind | null];

/** Static hardware a player places from a blueprint. `arc`, `ammo` and the
 *  range pair describe the weapon case; support builds leave them at zero. */
export interface EmplacementSpec extends Footprint {
  kind: EmplacementKind;
  /** Team workshop blocks spent to place one. */
  cost: number;
  maxHp: number;
  /** How many of this kind a team may have standing at once. */
  teamLimit: number;
  /** Firing arc in radians, centred on the placement yaw. 0 = unarmed. */
  arc: number;
  /** Seconds between rounds once manned. 0 = unarmed. */
  fireInterval: number;
  /** Rounds carried when placed. 0 = unarmed. */
  ammo: number;
  /** Closest useful target; indirect fire needs this so it cannot hit its base. */
  minRange: number;
  maxRange: number;
}

export const EMPLACEMENTS: Record<EmplacementKind, EmplacementSpec> = {
  // Was 90 m, then 110, then 130, now 200. The belt-fed hose covers the far
  // valley on a tighter cone, and still sprays wider at long range; it remains
  // a sustained hose, not a precision rifle.
  mgNest: { kind: 'mgNest', cost: 70, maxHp: 300, teamLimit: 2, halfWidth: 1.1, halfLength: 1.1, height: 1.6, arc: Math.PI, fireInterval: 0.09, ammo: 200, minRange: 0, maxRange: 200 },
  // The ramp: a team may field three cannons and four mortars (was one each).
  cannon: { kind: 'cannon', cost: 90, maxHp: 350, teamLimit: 3, halfWidth: 1.2, halfLength: 1.6, height: 1.5, arc: Math.PI / 3, fireInterval: 2.5, ammo: 10, minRange: 8, maxRange: 120 },
  // The mortar out-ranges the cannon on purpose: it is the lobbed area-fire
  // piece, so its band reaches further while the cannon stays a direct shot.
  mortar: { kind: 'mortar', cost: 80, maxHp: 250, teamLimit: 4, halfWidth: 0.9, halfLength: 0.9, height: 1.2, arc: Math.PI, fireInterval: 3, ammo: 6, minRange: 25, maxRange: 140 },
  supplyCrate: { kind: 'supplyCrate', cost: 20, maxHp: 150, teamLimit: 3, halfWidth: 0.9, halfLength: 0.9, height: 1.1, arc: 0, fireInterval: 0, ammo: 0, minRange: 0, maxRange: 0 },
  spottingPost: { kind: 'spottingPost', cost: 40, maxHp: 200, teamLimit: 1, halfWidth: 0.9, halfLength: 0.9, height: 4, arc: 0, fireInterval: 0, ammo: 0, minRange: 0, maxRange: 0 },
  // Beta only, gated at the bench and in the server's spot rules: a crate that
  // hands every friendly gun in range a full belt the moment it is placed.
  ammoCache: { kind: 'ammoCache', cost: 100, maxHp: 120, teamLimit: 2, halfWidth: 0.8, halfLength: 0.8, height: 1.0, arc: 0, fireInterval: 0, ammo: 0, minRange: 0, maxRange: 0 },
};

/** Largest corner distance of any emplacement footprint. A radius query around
 *  a padded footprint needs this much more to see every build whose rectangle
 *  could overlap it. */
export const EMPLACEMENT_MAX_FOOTPRINT_RADIUS = Math.max(
  ...Object.values(EMPLACEMENTS).map((spec) => Math.hypot(spec.halfWidth, spec.halfLength)),
);

/** Height above the build's ground where cannon and MG nest rounds leave the
 *  gun. The cannon's barrel and muzzle marker sit on this line; the MG nest
 *  model is shorter, but firing from the line still clears a 1-block wall
 *  placed directly in front instead of bursting on its top face. Mortar rounds
 *  keep their own lobbed origin. */
export const EMPLACEMENT_GUN_HEIGHT = 1.5;

/** Player-facing names for the builds. One table so the bench rows, the craft
 *  refusals and the HUD all name a build the same way. */
export const EMPLACEMENT_LABELS: Record<EmplacementKind, string> = {
  mgNest: 'MG nest',
  cannon: 'Cannon',
  mortar: 'Mortar',
  supplyCrate: 'Supply crate',
  spottingPost: 'Spotting post',
  ammoCache: 'Ammo cache',
};

/** Blocks a shell pack costs, whether bought at the bench or beside the gun.
 *  A pack carries five cannon shells or three mortar bombs. */
export const SHELL_PACK_COST = 30;
/** Packs one player may carry: two, so fire support cannot be stockpiled and a
 *  dry gun is topped up twice at most before the crew walks back for more. */
export const SHELL_PACK_LIMIT = 2;
/** Rounds one shell pack adds, by gun. Support builds have no entry. */
export const SHELL_PACK_ROUNDS: Partial<Record<EmplacementKind, number>> = {
  cannon: 5,
  mortar: 3,
};
/** Most rounds a gun can hold after resupply: three starting belts. */
export const EMPLACEMENT_AMMO_CAP: Partial<Record<EmplacementKind, number>> = {
  cannon: 30,
  mortar: 18,
};
/** What one fired round is worth in workshop blocks when a gun is dismantled.
 *  The starting belt is priced from its pack, so rebuilding a drained gun
 *  costs the rounds already fired instead of refilling them for free. */
export const EMPLACEMENT_ROUND_VALUE: Partial<Record<EmplacementKind, number>> = {
  cannon: SHELL_PACK_COST / 5,
  mortar: SHELL_PACK_COST / 3,
  mgNest: 0.2,
};

/**
 * Beta rule: every structure caps at four per team instead of its own limit,
 * except the cannon, which keeps its own three — the ramp gives the mortar the
 * fourth slot, not the direct-fire gun. Client and server both read this
 * through emplacementTeamLimit(), so a beta match enforces the same number on
 * both sides.
 */
export const BETA_STRUCTURE_LIMIT = 4;

export function emplacementTeamLimit(kind: EmplacementKind, beta: boolean): number {
  const own = EMPLACEMENTS[kind].teamLimit;
  if (!beta || kind === 'cannon') return own;
  return Math.max(BETA_STRUCTURE_LIMIT, own);
}

/**
 * The one sentence a team-limit refusal uses. The bench, the ghost preview and
 * the placement click all build it here, so a player reads the same count and
 * the same way out wherever the refusal lands instead of "limit reached" from
 * the ghost and a named count from the bench.
 */
export function emplacementLimitNote(kind: EmplacementKind, built: number, limit: number): string {
  const label = EMPLACEMENT_LABELS[kind];
  if (built >= limit) return `Team already has ${built}/${limit} ${label} — dismantle one first`;
  const held = limit - built;
  return `Team already has ${built}/${limit} ${label} — ${held} paid for in a blueprint slot, place one first`;
}

/** How far an ammo cache hands rounds to the team's guns. */
export const AMMO_CACHE_RADIUS = 12;

/** Rounds a gun may hold, including bought packs. Unarmed builds keep 0. */
export function emplacementAmmoCap(kind: EmplacementKind): number {
  return EMPLACEMENT_AMMO_CAP[kind] ?? EMPLACEMENTS[kind].ammo;
}

/** Blocks returned when a build is dismantled: its hardware scaled by remaining
 *  health, plus the rounds still in the belt, plus whatever a supply crate still
 *  holds. Fired rounds and damage are not refunded, so tearing down and
 *  rebuilding cannot reset either for free. Purchased rounds beyond the starting
 *  belt are not refunded. */
export function emplacementDismantleRefund(
  spec: EmplacementSpec,
  ammo: number,
  stock = 0,
  hp = spec.maxHp,
): number {
  const value = EMPLACEMENT_ROUND_VALUE[spec.kind] ?? 0;
  const health = spec.maxHp > 0 ? Math.max(0, Math.min(1, hp / spec.maxHp)) : 1;
  const hardware = Math.max(0, spec.cost - spec.ammo * value);
  const rounds = Math.min(ammo, spec.ammo) * value;
  return Math.max(0, Math.round(hardware * health + rounds)) + stock;
}

/** Unknown kinds come straight from the wire, so this is a lookup, not a cast. */
export function emplacementSpec(kind: string): EmplacementSpec | undefined {
  return Object.prototype.hasOwnProperty.call(EMPLACEMENTS, kind)
    ? EMPLACEMENTS[kind as EmplacementKind]
    : undefined;
}

export interface EmplacementSnapshot {
  id: string;
  kind: EmplacementKind;
  team: 'red' | 'blue';
  position: Position;
  /** Current facing. Tracked from the gunner's aim while the nest is manned. */
  yaw: number;
  /** Facing chosen when it was placed; the gunner swings within `arc / 2`. */
  baseYaw: number;
  hp: number;
  ammo: number;
  /** Mined blocks held by a supply crate; 0 for every other build. */
  stock: number;
  /** Player manning it, or null. Only MANNED_EMPLACEMENTS can be manned. */
  gunnerId: string | null;
  /** True once hp reached zero: the build smokes, cannot be used, and is
   *  removed after WRECK_LIFETIME_SECONDS. */
  wreck?: boolean;
}

/** One enemy a friendly spotting post currently sees, for the team HUD. */
export interface SpotContact {
  id: string;
  team: 'red' | 'blue';
  position: Position;
}

/** Kinds a player can man with F: the three armed builds. */
export const MANNED_EMPLACEMENTS: EmplacementKind[] = ['mgNest', 'cannon', 'mortar'];
/** How close a player must stand to climb into a nest. */
export const EMPLACEMENT_MOUNT_REACH = 3.5;
/** How close a team must stand to fill or draw from a supply crate. */
export const EMPLACEMENT_USE_REACH = 4;
/** Farthest a player may place a blueprint from where they stand. The client
 *  ghost raycast stops at 8 m; the server allows a little margin for lag and
 *  camera offset, and refuses remote placement. */
export const EMPLACEMENT_PLACE_REACH = 10;
/** Hands-on work before a build comes apart. The HUD bar and the server's own
 *  teardown timer read the same number, so the bar ends as the build drops. */
export const EMPLACEMENT_DISMANTLE_SECONDS = 5;
/** How long a dismantle survives without the key still held: the client sends a
 *  hold refresh while X is down, and a gap longer than this resets the work. */
export const EMPLACEMENT_DISMANTLE_HOLD_GRACE = 0.45;
/** How far a live spotting post marks enemies for its owning team. */
export const SPOTTING_POST_RADIUS = 45;
/** Mined blocks a forward supply crate can hold before it is full. */
export const SUPPLY_CRATE_CAPACITY = 60;
/** Blocks one draw hands to a teammate's build inventory. */
export const SUPPLY_CRATE_DRAW = 5;
/** Build blocks a player spawns (and respawns) with. A server can override it
 *  with SERVER_STARTING_BLOCKS (the dev server runs 200). */
export const STARTING_BUILD_BLOCKS = 20;
/** Seconds between MG nest rounds: an emplaced nest outguns a rifle. */
export const EMPLACEMENT_FIRE_INTERVAL = 0.09;
/** Gravity pulling cannon and mortar shells, shared so the client can draw the
 *  same arc the server simulates. */
export const EMPLACEMENT_SHELL_GRAVITY = 18;
/** Splash radius and the damage at the centre of a cannon round. A cannon is
 *  the hard-hitting direct-fire build: anything inside its radius is hurt, and
 *  a squad standing shoulder to shoulder loses most of its health. */
export const CANNON_BLAST_RADIUS = 5.5;
export const CANNON_BLAST_DAMAGE = 105;
/** Wider splash, gentler centre: the mortar's trade for its arc and range. */
export const MORTAR_BLAST_RADIUS = 6.5;
export const MORTAR_BLAST_DAMAGE = 90;

/** The frag grenade, a hand-thrown alternative to the emplaced guns. Dev Mode
 *  and the online server share these numbers and the same flight/blast code. */
export const GRENADE_PER_LIFE = 3;
/** Seconds of cook-off after the first ground contact. The fuse is a landing
 *  clock, not a throw clock: a frag bursts where it comes down, so a 14 m
 *  throw bursts at 14 m instead of rolling on for another 16 m while a
 *  release timer burns. */
export const GRENADE_LANDING_FUSE_SECONDS = 0.4;
/** Airborne backstop for a grenade that somehow never lands (thrown off the
 *  map, wedged in geometry): it bursts this long after release. Longer than
 *  the slowest real throw — a full-speed high arc is airborne ~4.0 s — so it
 *  never airbursts a lob the way the old 3.4 s release fuse did. */
export const GRENADE_FUSE_BACKSTOP_SECONDS = 6;
/** Release speed and gravity: a lob that hangs in the air long enough to be
 *  watched. The release is a fifth faster than the original 20 m/s, which
 *  lands it a few metres further without turning the frag into a mortar. It
 *  is also the ceiling both throw solves are capped at. */
export const GRENADE_THROW_SPEED = 24;
export const GRENADE_GRAVITY = 12;
/** Anti-personnel blast: a little wider than a cannon, with a small crater. */
export const GRENADE_BLAST_RADIUS = 7;
export const GRENADE_BLAST_DAMAGE = 110;
/** Voxel blast power only: a grenade chips a hole, it does not delete a wall. */
export const GRENADE_CRATER_POWER = 60;
/** Ground bounce and roll: enough to skip a grenade off the dirt, not to send
 *  it back at the thrower. */
export const GRENADE_BOUNCE_RESTITUTION = 0.35;
export const GRENADE_BOUNCE_FRICTION = 0.6;
/** Seconds between the human's throws, so holding G cannot empty the pouch. */
export const GRENADE_THROW_COOLDOWN_SECONDS = 0.9;
/** Bot trigger band: a lob needs some distance to be worth the arc. The far end
 *  is as far as a full-speed high arc still lands where it is aimed; its fuse
 *  then cooks off a moment later, a couple of metres past the target and well
 *  inside the blast radius. */
export const GRENADE_BOT_MIN_RANGE = 7;
export const GRENADE_BOT_MAX_RANGE = 30;
export const GRENADE_BOT_COOLDOWN_SECONDS = 12;
/** Enemies this close to one another make a cluster worth a lob. */
export const GRENADE_BOT_CLUSTER_RADIUS = 4;
/** A bot refuses a lob that comes down within this distance of its own hand:
 *  a frag that bursts on the cover in front of the thrower has not been thrown
 *  at anything, it has been dropped at its own feet. Kept well under one blast
 *  radius — a full radius refused every lob over the parapet the bot was
 *  standing behind, which is exactly the lob a frag is for. The throw is traced
 *  before it leaves the hand, never guessed. */
export const GRENADE_BOT_MIN_THROW_CLEARANCE = 3;
/** Live rounds across the whole match, a frame-time ceiling on a 30-bot brawl. */
export const MAX_LIVE_GRENADES = 32;
/** The frag stack a life starts with. Dev Mode's humans and bots and every
 *  online server combatant get this stack; Bot Match, Beta and Free Sandbox
 *  field zero. */
export function grenadesForMode(devMode: boolean): number {
  return devMode ? GRENADE_PER_LIFE : 0;
}
/** Damage one MG nest round does to a body. */
export const EMPLACEMENT_ROUND_DAMAGE = 30;
/** How far up or down the gunner may tilt the nest, in radians. */
export const EMPLACEMENT_MAX_PITCH = 0.6;
/** Half-angle a belt-fed nest walks each round off the aim line at the muzzle.
 *  A nest hoses an area; it is not a precision rifle, so a burst visibly
 *  sprays. The cone is tight enough to drill a body at 30 m and still put a
 *  burst on a body across the valley. */
export const EMPLACEMENT_MG_SPREAD = 0.005;
/** The same half-angle at the far end of the nest's band. A burst committed to
 *  a long shot opens up a little, so a nest on a hill can still work a target
 *  across the valley. Measured through the real fire path
 *  (scripts/measure-mg-nest.mjs) at 30/60/88/130/180 m against a 130 HP bot:
 *  the cone drops from ~97% hits at 30 m to about a third of the rounds at the
 *  far end of the band. */
export const EMPLACEMENT_MG_SPREAD_MAX = 0.007;

/** The cone's half-angle for a round aimed `distance` metres out, capped at the
 *  nest's band. The spread is the cost of range, not weaker bullets: a round
 *  that still lands does full EMPLACEMENT_ROUND_DAMAGE. */
export function emplacementMgSpread(
  distance: number,
  maxRange: number = EMPLACEMENTS.mgNest.maxRange,
): number {
  const t = Math.max(0, Math.min(1, distance / Math.max(1, maxRange)));
  return EMPLACEMENT_MG_SPREAD + (EMPLACEMENT_MG_SPREAD_MAX - EMPLACEMENT_MG_SPREAD) * t;
}

/** Where a straight round first strikes a standing body, or null. Torso (1.0m)
 *  and head (1.55m) are sampled with a tighter head radius, so a round that
 *  clips the head counts once. Shared by the live round and by the range probe
 *  that scales a nest's cone: both must agree on what the round is aimed at. */
export function roundStrikesBody(
  origin: { x: number; y: number; z: number },
  direction: { x: number; y: number; z: number },
  body: { x: number; y: number; z: number },
  limit: number,
): { distance: number; headshot: boolean } | null {
  let best: { distance: number; headshot: boolean } | null = null;
  for (const [height, headshot] of [[1.55, true], [1.0, false]] as const) {
    const to = { x: body.x - origin.x, y: body.y + height - origin.y, z: body.z - origin.z };
    const along = to.x * direction.x + to.y * direction.y + to.z * direction.z;
    if (along <= 0 || along > limit) continue;
    const perp = Math.hypot(
      to.x - direction.x * along,
      to.y - direction.y * along,
      to.z - direction.z * along,
    );
    if (perp > (headshot ? 0.35 : 0.6)) continue;
    if (!best || along < best.distance) best = { distance: along, headshot };
  }
  return best;
}

/** One MG nest round's direction: the aimed line plus a random cone offset.
 *  Shared so a server-run nest sprays exactly like the offline one. */
export function emplacedShotDirection(
  yaw: number,
  pitch: number,
  spread: number = EMPLACEMENT_MG_SPREAD,
  random: () => number = Math.random,
): { x: number; y: number; z: number } {
  const cosPitch = Math.cos(pitch);
  const aimX = -Math.sin(yaw) * cosPitch;
  const aimY = Math.sin(pitch);
  const aimZ = -Math.cos(yaw) * cosPitch;
  // Right of the aim line: with forward (-sin, 0, -cos) this is (cos, 0, -sin),
  // which is +x when the nest faces -z.
  const side = (random() - 0.5) * 2 * spread;
  const lift = (random() - 0.5) * 2 * spread;
  const x = aimX + Math.cos(yaw) * side;
  const y = aimY + lift;
  const z = aimZ - Math.sin(yaw) * side;
  const length = Math.hypot(x, y, z) || 1;
  return { x: x / length, y: y / length, z: z / length };
}

// Named aliases keep existing call sites readable; VEHICLES is the only source.
export const JEEP_COST = VEHICLES.jeep.cost;
export const JEEP_TEAM_LIMIT = VEHICLES.jeep.teamLimit;
export const JEEP_MAX_HP = VEHICLES.jeep.maxHp;
export const JEEP_ENTER_REACH = VEHICLES.jeep.enterReach;
export const TANK_COST = VEHICLES.tank.cost;
export const TANK_TEAM_LIMIT = VEHICLES.tank.teamLimit;
export const TANK_MAX_HP = VEHICLES.tank.maxHp;
export const TANK_ENTER_REACH = VEHICLES.tank.enterReach;
export const TANK_CANNON_ROUNDS = VEHICLES.tank.cannon?.rounds ?? 0;
export const TANK_MG_CLIPS = VEHICLES.tank.mg?.clips ?? 0;
export const TANK_MG_CLIP_SIZE = VEHICLES.tank.mg?.clipSize ?? 0;

export function isWorkshopProtectedCell(x: number, z: number): boolean {
  for (const key in WORKSHOP_CENTERS) {
    const center = WORKSHOP_CENTERS[key as keyof typeof WORKSHOP_CENTERS];
    if (x >= center.x - 5 && x <= center.x + 17 && Math.abs(z - center.z) <= 7) return true;
  }
  return false;
}

/** Round length in minutes. The flag stands are already 280m apart and the spawn
 *  bands sit behind them, so a round is mostly long runs; override with
 *  ROUND_MINUTES (the round clock is never shorter than 30 min). */
export const DEFAULT_ROUND_MINUTES = 30;

/** Pause between rounds: flags return to their stands, everyone respawns. */
export const INTERMISSION_SECONDS = 20;

/** How far a server tells a client about other bodies, in metres. Shared so a
 *  client can recognise an older server's distance cull, which predates the
 *  `playerHidden` message and arrives as `playerLeft`. It covers the whole
 *  fog-limited sight line: at the old 190 m a walking bot or a manned gun
 *  simply vanished while still being a visible target on screen. */
export const INTEREST_RADIUS = 400;

/** How close to the interest edge a body's last stream must sit to read an old
 *  server's `playerLeft` as a cull: a tick of movement plus a little client
 *  prediction. */
const LEGACY_CULL_EDGE_MARGIN = 8;

/**
 * True when a `playerLeft` from a server without `playerHidden` is really a
 * distance cull rather than a leave.
 *
 * A server drops a body on the tick it crosses the radius, so a body last
 * streamed at the edge is a cull. A body streamed while nearby and then left
 * behind by a respawn or round teleport is the viewer moving away, not the
 * body leaving — the cull can arrive at any distance then. A body that never
 * streamed (it came only in `init` or `playerJoined`) has no last stream
 * distance, so its `playerLeft` is always a real leave.
 */
export function isLegacyInterestCull(lastViewerDistance: number | null, currentViewerDistance: number): boolean {
  if (lastViewerDistance === null) return false;
  return lastViewerDistance >= INTEREST_RADIUS - LEGACY_CULL_EDGE_MARGIN
    || currentViewerDistance > INTEREST_RADIUS;
}

/** Seconds a dead player waits before respawning (the server's RESPAWN_SECONDS
 *  overrides it; offline play and the HUD countdown use this default). */
export const DEFAULT_RESPAWN_SECONDS = 4;

/** Spawn invulnerability. Given on join, respawn and round start; a player's
 *  own shot cancels it early so it can never be used as an attack shield. */
export const SPAWN_PROTECTION_SECONDS = 2.5;

/** A fresh flag carrier cannot be hurt for this long after the pickup. Round
 *  telemetry showed carriers dying within seconds of the grab, at the enemy
 *  stand: the run ended before it started, whatever the round length or map
 *  size. Three seconds is enough to clear the stand's killing zone. */
export const CAPTURE_ESCAPE_SECONDS = 3;

/** How close a body must be, on the ground plane, to take a flag. Both hosts
 *  read this one number; they used to disagree (7 m on the server, 5.2 m
 *  offline, so a Dev Mode grab tested a smaller stand). */
export const FLAG_PICKUP_RADIUS = 7.0;

/** Vertical reach for a flag standing on a base floor. Both hosts read this
 *  one value so a body above or below the stand cannot take it. */
export const FLAG_BASE_GROUND_TOLERANCE = 2.0;

/** Vertical reach for a dropped flag, which can lie on ground of any height. */
export const FLAG_DROPPED_GROUND_TOLERANCE = 2.5;

/** Health regenerates only after this long without taking damage (long enough
 *  that a firefight is still decided by aim, short enough that a survivor can
 *  push again instead of limping around at 12 HP forever). */
export const REGEN_DELAY_SECONDS = 6;

/** Health per second once regeneration starts. */
export const REGEN_RATE = 6;

/** One tick of out-of-combat healing, the one rule every host runs: nothing
 *  until `REGEN_DELAY_SECONDS` have passed since the last hit, then
 *  `REGEN_RATE` per second, never past the body's own maximum. Both hosts skip
 *  dead, spectating and spawn-shielded bodies before they call this, and a body
 *  at its maximum is capped by the `Math.min`, so nothing else is checked. */
export function healedHp(hp: number, maxHp: number, secondsSinceHit: number, dt: number): number {
  if (secondsSinceHit < REGEN_DELAY_SECONDS) return hp;
  return Math.min(maxHp, hp + REGEN_RATE * dt);
}

/** Screen-space bearing of a target from an observer, in degrees: 0 is dead
 *  ahead, +90 is to the right, +/-180 is directly behind. Used by the HUD's
 *  damage-direction indicator, so it lives here (shared, pure, testable)
 *  instead of inside the 5k-line game class. */
export function relativeBearingDegrees(
  origin: { x: number; z: number },
  forward: { x: number; z: number },
  target: { x: number; z: number },
): number {
  const dx = target.x - origin.x;
  const dz = target.z - origin.z;
  const dist = Math.hypot(dx, dz);
  if (!Number.isFinite(dist) || dist < 1e-4) return 0;

  const fLen = Math.hypot(forward.x, forward.z) || 1;
  const fx = forward.x / fLen;
  const fz = forward.z / fLen;
  // Right-hand side of the view direction (y-up), i.e. forward rotated -90deg.
  const rx = -fz;
  const rz = fx;

  const ahead = (dx * fx + dz * fz) / dist;
  const right = (dx * rx + dz * rz) / dist;
  return (Math.atan2(right, ahead) * 180) / Math.PI;
}

export const PLAYER_SPEED = 5;
export const SPRINT_MULTIPLIER = 1.6;
export const JUMP_FORCE = 8;
/** Downward acceleration on a walking body, shared by client and server. */
export const PLAYER_GRAVITY = 25;

/**
 * Hard ceiling on how far a client-reported position may travel per second.
 * The client runs its own physics and then tells the server where it is, so
 * without a budget a modified client can simply teleport (e.g. straight onto
 * the enemy flag). Sprint is 5 * 1.6 = 8 u/s, so 12 u/s keeps 50% headroom for
 * jitter, slope stepping and dropped packets while staying far below any
 * teleport a cheat might attempt.
 */
export const PLAYER_MAX_SPEED = PLAYER_SPEED * SPRINT_MULTIPLIER * 1.5;
/** Seconds of movement a stalled client may bank before it is throttled. */
export const PLAYER_MOVE_BURST_SECONDS = 0.4;
/** Fastest a falling player can legitimately descend, in units per second. */
export const PLAYER_MAX_FALL_SPEED = 50;

export type WeaponId = 'rifle' | 'smg';

/** Everything a player can hold. Equipment ids arrive from the network, so the
 *  server validates them with `isEquipment()` before they reach game state —
 *  an unknown string used to sit in `equipment`, break HUD lookups and leave
 *  the player unable to shoot. */
export type EquipmentId = WeaponId | 'pickaxe' | 'spade';
export const EQUIPMENT_IDS: readonly EquipmentId[] = ['rifle', 'smg', 'pickaxe', 'spade'];
export function isEquipment(value: unknown): value is EquipmentId {
  return typeof value === 'string' && (EQUIPMENT_IDS as readonly string[]).includes(value);
}

/** Authoritative weapon stats.
 *
 *  THIS IS THE ONLY DEFINITION. The client (`src/game/game.ts`), the server
 *  (`serverGame` / `serverPlayer`) and the bots all read this table. The
 *  client used to keep its own copy, which silently drifted to 34/100 damage
 *  for the SMG while the server dealt 20/34 — the same gun, two different
 *  numbers. Never re-declare a damage, fire-rate or magazine value anywhere
 *  else; add it here. */
export interface WeaponStats {
  name: string;
  /** Seconds between shots (semi-auto weapons are also click-gated). */
  fireRate: number;
  damage: { head: number; body: number };
  /** Hip-fire cone in radians; 0 would be pinpoint. Must be larger than
   *  `aimedSpread` so hip fire is less accurate than aiming down sights. */
  spread: number;
  /** Aiming-down-sights cone in radians; tighter than the hip-fire `spread`. */
  aimedSpread: number;
  magazineSize: number;
  reloadTime: number;
  /** Workshop blocks one magazine costs at the bench (ammo crafting). */
  ammoCost: number;
  /** Magazines a fresh loadout carries before any crafting. */
  reserveMagazines: number;
  /** Full damage applies inside this many metres. */
  fullRange: number;
  /** Damage scales linearly from 1x at `fullRange` down to `minMultiplier`
   *  at this range, then stays there. */
  falloffRange: number;
  minMultiplier: number;
}

export const WEAPONS: Record<WeaponId, WeaponStats> = {
  // Marksman: slow cadence, pinpoint, two body shots (one headshot) to kill at
  // any range. Beaten by the SMG inside ~18m, dominant past ~40m.
  rifle: {
    name: 'Rifle',
    fireRate: 0.7,
    damage: { head: 100, body: 65 },
    spread: 0.03,
    aimedSpread: 0.0006,
    magazineSize: 10,
    reloadTime: 2.0,
    // 3 blocks a magazine: rifle rounds are the expensive ones (10 a mag).
    ammoCost: 3,
    reserveMagazines: 3,
    fullRange: 140,
    falloffRange: 260,
    minMultiplier: 0.8,
  },
  // Close quarters: highest raw DPS in the game, but the damage collapses past
  // 18m and it is a 10 shot/s spray with a 30-round magazine.
  smg: {
    name: 'SMG',
    fireRate: 0.1,
    damage: { head: 34, body: 20 },
    spread: 0.024,
    aimedSpread: 0.004,
    magazineSize: 30,
    reloadTime: 1.5,
    // Spray ammo is cheaper per round: 2 blocks for 30.
    ammoCost: 2,
    reserveMagazines: 2,
    fullRange: 18,
    falloffRange: 50,
    minMultiplier: 0.35,
  },
};

/** A rifle wrecks a jeep hull in four rounds, at any range. Hull hits skip the
 *  body-shot range falloff (a round that reaches a vehicle still hits metal),
 *  and every other gun scales off the rifle's body damage, so the SMG stays the
 *  weaker anti-vehicle choice. */
export const JEEP_RIFLE_HITS = 4;

export function jeepRoundDamage(weapon: WeaponStats): number {
  return (JEEP_MAX_HP / JEEP_RIFLE_HITS) * (weapon.damage.body / WEAPONS.rifle.damage.body);
}

/** Most magazines a pouch can hold; buying at the bench stops here so ammo
 *  cannot be stockpiled beyond one resupply's worth. */
export const MAX_RESERVE_MAGAZINES = 6;

/** Stats for a gun, or null for the tools, which have no magazine or ammo. */
export function gunStats(equipment: EquipmentId): WeaponStats | null {
  return equipment === 'rifle' || equipment === 'smg' ? WEAPONS[equipment] : null;
}

/** Range damage multiplier for a weapon (1 inside `fullRange`). */
export function rangeMultiplier(weapon: WeaponStats, distance: number): number {
  if (!Number.isFinite(distance) || distance <= weapon.fullRange) return 1;
  if (distance >= weapon.falloffRange) return weapon.minMultiplier;
  const t = (distance - weapon.fullRange) / (weapon.falloffRange - weapon.fullRange);
  return 1 + (weapon.minMultiplier - 1) * t;
}

/** Authoritative damage for a single hit, including range falloff.
 *  Server hits, bot hits and the offline bot match must all use this so a
 *  weapon hits for identical numbers in every mode. */
export function weaponDamage(weapon: WeaponStats, isHeadshot: boolean, distance: number): number {
  const base = isHeadshot ? weapon.damage.head : weapon.damage.body;
  // HP is a float pool: falloff lands continuously instead of snapping every
  // hit to a whole number. The floor of 1 keeps a hit at the edge of falloff
  // from becoming a no-op.
  return Math.max(1, base * rangeMultiplier(weapon, distance));
}

export const TOOLS = {
  pickaxe: { damage: 3, cooldown: 0.5, harvests: true },
  spade: { damage: 3, cooldown: 0.3, harvests: false, affectsMultiple: true },
};

// Flag stands sit toward midfield (±140, 280m apart). They used to be within 32m
// of the spawn band, so a defender was back on the flag seconds after dying and
// no steal survived; the nearest spawn is now 70m away (tests/spawnBounds.test.mjs
// enforces ≥60m).
export let BLUE_FLAG_POS = { x: 0, z: -175 };
export let RED_FLAG_POS = { x: 0, z: 175 };

// Spawns are placed behind the base flag and spread in x so teams do not all
// start in one lane. The band is far enough back that a team still has to cross
// most of the map to reach the enemy flag, and far enough from its own stand
// that dying on defence costs a real run back. The live default is 768 m; the
// constants below are the original 640 m scaling base (scaled by 1.2 on the
// default): the rear spawns sit further back than the original ±262–300 band
// so both teams start further from the middle.
// `applyWorldSize()` scales them with the arena, and tests/spawnBounds.test.mjs
// rechecks the proportions at the default size.
export let BLUE_SPAWN_Z_MIN = -312;
export let BLUE_SPAWN_Z_MAX = -276;
export let RED_SPAWN_Z_MIN = 276;
export let RED_SPAWN_Z_MAX = 312;
export let SPAWN_X_RANGE = 170;

/**
 * Resize the arena and every gameplay position laid out from it.
 *
 * The server calls this once before creating its world, and the client calls it
 * from the constructor with the size the server advertised, so both generate
 * the same terrain. A host setting must be a multiple of 32 between 320 and
 * 1280; anything else is clamped to that grid here as a last line of defence
 * (serverSettings.ts rejects it with the field named first).
 *
 * Flag stands, spawn bands and workshops keep their proportion of the arena
 * rather than staying at fixed metres, so a larger map is a larger battlefield
 * instead of the same bases with empty ground outside. Returns the applied size.
 */
export function applyWorldSize(size: number): number {
  const requested = Number.isFinite(size) ? size : DEFAULT_WORLD_SIZE;
  const snapped = Math.round(requested / WORLD_SIZE_STEP) * WORLD_SIZE_STEP;
  const next = Math.max(MIN_WORLD_SIZE, Math.min(MAX_WORLD_SIZE, snapped));
  // The layout numbers below (workshops 56/-231, flags ±175, spawn bands) are
  // authored for the original 640 m arena; every arena scales them from there,
  // including the 768 m default (scale 1.2).
  const scale = next / 640;
  WORLD_SIZE = next;
  WORLD_HALF = next / 2;
  // Workshop centres are voxel coordinates: keep them whole so the leveling
  // loops address real cells (a fractional index is silently dropped by the
  // packed terrain array).
  WORKSHOP_CENTERS = {
    blue: { x: Math.round(56 * scale), z: Math.round(-231 * scale) },
    red: { x: Math.round(56 * scale), z: Math.round(231 * scale) },
  };
  BLUE_FLAG_POS = { x: 0, z: Math.round(-175 * scale) };
  RED_FLAG_POS = { x: 0, z: Math.round(175 * scale) };
  BLUE_SPAWN_Z_MIN = Math.round(-312 * scale);
  BLUE_SPAWN_Z_MAX = Math.round(-276 * scale);
  RED_SPAWN_Z_MIN = Math.round(276 * scale);
  RED_SPAWN_Z_MAX = Math.round(312 * scale);
  SPAWN_X_RANGE = Math.round(170 * scale);
  return next;
}

/** Bots per side in Dev Mode, and the roster the dev server on :3355 fields.
 *
 * Both are the "test the game properly" setup: a full 20v20 to play against
 * alone. The landing page's Dev Mode button spawns them offline in the client
 * (this constant feeds `spawnTeamBots`), and the dev server runs the same build
 * with `SERVER_BOT_COUNT` set to the same number, so the two stay a mirror.
 *
 * Inventory is the one thing Dev Mode decides on the client rather than the
 * server: a joining player carries `DEV_MODE_PLAYER_BLOCKS` (200) and each bot
 * builds with `DEV_MODE_BOT_BLOCKS` (100). The dev server on :3355 mirrors that
 * exact pair as `SERVER_STARTING_BLOCKS=200` / `SERVER_BOT_BLOCKS=100`.
 *
 * The value lives here, in the module client and server already share, rather
 * than in each side's own file. */
export const DEV_MODE_BOTS_PER_TEAM = 20;

/** Build blocks the offline Dev Mode match hands out. The joining player gets
 *  what the dev server's `SERVER_STARTING_BLOCKS` gives a tester (200), and its bots
 *  get a smaller building budget — `DEV_MODE_BOT_BLOCKS` (100) — not 200. Dev Mode is
 *  the page-side twin of that server. These two numbers are the only thing Dev
 *  Mode decides on the client; every other rule, and both numbers on the public
 *  server, come from the server.
 *
 * The two numbers are the same mirror, but they are not the same number: the
 * dev human client starts with `DEV_MODE_PLAYER_BLOCKS` (200) and its bots start
 * with `DEV_MODE_BOT_BLOCKS` (100). The dev server on :3355 passes the identical
 * pair as `SERVER_STARTING_BLOCKS=200` / `SERVER_BOT_BLOCKS=100`.
 *
 * The value lives here, in the module client and server already share, rather
 * than in each side's own file. */
export const DEV_MODE_PLAYER_BLOCKS = 200;
export const DEV_MODE_BOT_BLOCKS = 100;
/** Beta development bots spawn with this many blocks instead of the custom budget. */
export const BETA_BOT_BLOCKS = 50;

/** Settings for a Custom (offline dev) match. Every field defaults to the
 *  values the old Dev Mode used, so a match started with the defaults plays
 *  exactly like the previous Dev Mode. */
export interface CustomMatchSettings {
  /** Bots per team. */
  botsPerTeam: number;
  /** Bot max HP. */
  botHp: number;
  /** Round length in minutes. */
  roundMinutes: number;
  /** Seconds a dead player waits before respawning. */
  respawnSeconds: number;
  /** Build blocks the joining player starts with. */
  playerStartingBlocks: number;
  /** Build blocks each bot starts with. */
  botStartingBlocks: number;
  /** Build blocks on respawn; null follows the spawn budget. */
  respawnBlocks: number | null;
  /** Beta development rules (cap 4, cannon 3, ammo cache, 50-block bots). */
  betaRules: boolean;
  /** Team limit for jeeps. */
  jeepTeamLimit: number;
  /** Team limit for tanks. */
  tankTeamLimit: number;
  /** Team limit for cannon emplacements. */
  cannonTeamLimit: number;
  /** Team limit for mortar emplacements. */
  mortarTeamLimit: number;
  /** Team limit for MG nest emplacements. */
  mgNestTeamLimit: number;
  /** Team limit for supply crates. */
  supplyCrateTeamLimit: number;
  /** Team limit for spotting posts. */
  spottingPostTeamLimit: number;
  /** Team limit for ammo caches. */
  ammoCacheTeamLimit: number;
  /** Live round clock speed multiplier (1 = real time, 60 = fast). */
  devClockSpeed: number;
}

export const DEFAULT_CUSTOM_MATCH_SETTINGS: CustomMatchSettings = {
  botsPerTeam: DEV_MODE_BOTS_PER_TEAM,
  botHp: 130,
  roundMinutes: 30,
  respawnSeconds: DEFAULT_RESPAWN_SECONDS,
  playerStartingBlocks: DEV_MODE_PLAYER_BLOCKS,
  botStartingBlocks: DEV_MODE_BOT_BLOCKS,
  respawnBlocks: null,
  betaRules: false,
  jeepTeamLimit: 15,
  tankTeamLimit: 1,
  cannonTeamLimit: 3,
  mortarTeamLimit: 4,
  mgNestTeamLimit: 2,
  supplyCrateTeamLimit: 3,
  spottingPostTeamLimit: 1,
  ammoCacheTeamLimit: 2,
  devClockSpeed: 1,
};


/** Minimum allowed value for each numeric Custom Match setting. Used by both
 *  the settings panel and the game, so the two can never disagree. */
export const CUSTOM_MATCH_MIN: Partial<Record<keyof CustomMatchSettings, number>> = {
  botsPerTeam: 1, botHp: 1, roundMinutes: 1, respawnSeconds: 1,
  playerStartingBlocks: 0, botStartingBlocks: 0,
  jeepTeamLimit: 1, tankTeamLimit: 1, cannonTeamLimit: 1, mortarTeamLimit: 1,
  mgNestTeamLimit: 1, supplyCrateTeamLimit: 1, spottingPostTeamLimit: 1, ammoCacheTeamLimit: 1,
  devClockSpeed: 1,
};

/** Clamp a single Custom Match value to its allowed minimum. */
export function clampCustomMatchValue(key: keyof CustomMatchSettings, val: number): number {
  const mn = CUSTOM_MATCH_MIN[key] ?? 0;
  if (!Number.isFinite(val)) return mn;
  return Math.max(mn, Math.floor(val));
}

/** Return a copy of the settings with every value clamped to its minimum. */
export function normalizeCustomMatchSettings(s: CustomMatchSettings): CustomMatchSettings {
  const out: CustomMatchSettings = { ...s, respawnBlocks: s.respawnBlocks ?? null };
  (Object.keys(out) as (keyof CustomMatchSettings)[]).forEach((k) => {
    if (k === 'respawnBlocks') {
      if (out.respawnBlocks !== null) out.respawnBlocks = Math.max(0, Math.floor(out.respawnBlocks as number));
    } else if (k !== 'betaRules') {
      (out as any)[k] = clampCustomMatchValue(k, (out as any)[k]);
    }
  });
  return out;
}

/** Map from emplacement kind to its Custom Match limit field. */
export const CUSTOM_EMPLACEMENT_LIMIT_KEY: Partial<Record<EmplacementKind, keyof CustomMatchSettings>> = {
  mgNest: 'mgNestTeamLimit',
  cannon: 'cannonTeamLimit',
  mortar: 'mortarTeamLimit',
  supplyCrate: 'supplyCrateTeamLimit',
  spottingPost: 'spottingPostTeamLimit',
  ammoCache: 'ammoCacheTeamLimit',
};

/** Effective emplacement team limit, honouring custom match settings. */
export function customEmplacementLimit(
  settings: CustomMatchSettings | null | undefined,
  kind: EmplacementKind,
  beta: boolean,
): number {
  // Beta rules are a fixed ruleset (cap 4, cannon 3, ammo cache): the custom
  // per-kind limit fields do not override them while the box is checked.
  const betaOn = beta || Boolean(settings?.betaRules);
  if (settings && !betaOn) {
    const key = CUSTOM_EMPLACEMENT_LIMIT_KEY[kind];
    if (key) return Math.max(1, settings[key] as number);
  }
  return emplacementTeamLimit(kind, betaOn);
}

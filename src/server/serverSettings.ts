/**
 * One settings file for a self-hosted server.
 *
 * `server-settings.json` sits next to the launcher and carries what a host
 * actually changes: port, how many humans may play, bots on/off, round length,
 * whether the server is private, and where the log goes. Everything the code
 * already reads from the environment keeps working, so hosted deploys
 * (Render/Docker) are untouched: precedence is **environment > file > default**.
 *
 * Nothing here has side effects; `settingsBoot.ts` applies the result to
 * `process.env` before the server starts, and `--print-config` prints it.
 */
import fs from 'fs';
import path from 'path';
import { DEFAULT_RESPAWN_SECONDS, DEFAULT_WORLD_SIZE, DEV_MODE_BOTS_PER_TEAM, MAX_WORLD_SIZE, MIN_WORLD_SIZE, WORLD_SIZE_STEP } from '../shared/types';
import { BOT_DEFAULT_MAX_HP } from '../shared/botBrain';

export interface BotSettings {
  /** `false` keeps the servers human-only (no AI roster at all). */
  enabled: boolean;
  perTeam: number;
  hp: number;
}

export interface ServerSettings {
  port: number;
  /** Side length of the square arena in blocks. Both server and client generate
   *  terrain from it, and the flag/spawn/workshop layout scales with it. */
  mapSize: number;
  /** Human seats. Bots never count against this. */
  maxPlayers: number;
  bots: BotSettings;
  roundMinutes: number;
  /** Seconds a dead player waits before respawning (`RESPAWN_SECONDS`). */
  respawnSeconds: number;
  /** Build blocks a human gets back on respawn (`SERVER_RESPAWN_BLOCKS`).
   *  `null` follows the spawn budget (`SERVER_STARTING_BLOCKS`), which is the
   *  historical behaviour: join and respawn hand out the same stack. */
  respawnBlocks: number | null;
  /** Private servers refuse every join without the right password. */
  private: boolean;
  password: string;
  /** Log file; `null` keeps logging to the terminal only. */
  logFile: string | null;
  /** Log one audit line per death (off by default: 20 bots churn the file). */
  logDeaths: boolean;
  /** Beta development rules (`SERVER_BETA=1`): every structure caps at four, the
   *  ammo-cache blueprint exists, and bots start with 50 blocks. Off by default. */
  beta: boolean;
}

export const DEFAULT_SETTINGS: ServerSettings = {
  port: 3000,
  mapSize: DEFAULT_WORLD_SIZE,
  maxPlayers: 12,
  bots: { enabled: true, perTeam: DEV_MODE_BOTS_PER_TEAM, hp: BOT_DEFAULT_MAX_HP },
  roundMinutes: 30,
  respawnSeconds: DEFAULT_RESPAWN_SECONDS,
  respawnBlocks: null,
  private: false,
  password: '',
  logFile: 'logs/server.log',
  logDeaths: false,
  beta: false,
};

export interface LoadOptions {
  /** Explicit file path (--settings). Falls back to SERVER_SETTINGS, then cwd. */
  file?: string;
  cwd?: string;
  env?: Record<string, string | undefined>;
}

export interface LoadResult {
  settings: ServerSettings;
  /** Absolute path of the file that was read, or null when defaults were used. */
  source: string | null;
  warnings: string[];
}

const KNOWN_KEYS = ['port', 'mapSize', 'maxPlayers', 'bots', 'roundMinutes', 'respawnSeconds', 'respawnBlocks', 'private', 'password', 'logFile', 'logDeaths', 'beta'];

function fail(source: string, message: string): never {
  throw new Error(`${source}: ${message}`);
}

function readInt(source: string, name: string, value: unknown, min: number, max: number): number {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) {
    return fail(source, `"${name}" must be a whole number between ${min} and ${max} (got ${JSON.stringify(value)})`);
  }
  return n;
}

/** Arena side length: whole blocks on the 32-block grid, so the half-extent
 *  lands on the chunk grid and the scaled spawn/flag layout stays aligned. */
function readMapSize(source: string, name: string, value: unknown): number {
  const n = readInt(source, name, value, MIN_WORLD_SIZE, MAX_WORLD_SIZE);
  if (n % WORLD_SIZE_STEP !== 0) {
    return fail(source, `"${name}" must be a multiple of ${WORLD_SIZE_STEP} (got ${n})`);
  }
  return n;
}

function readBool(source: string, name: string, value: unknown): boolean {
  if (typeof value !== 'boolean') {
    return fail(source, `"${name}" must be true or false (got ${JSON.stringify(value)})`);
  }
  return value;
}

function readString(source: string, name: string, value: unknown): string {
  if (typeof value !== 'string') {
    return fail(source, `"${name}" must be a string (got ${JSON.stringify(value)})`);
  }
  return value;
}

/** Accept the shapes a person actually writes in a config file. */
function readPrivateFlag(source: string, value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (value === 'true' || value === 'yes' || value === '1') return true;
  if (value === 'false' || value === 'no' || value === '0') return false;
  return fail(source, `"private" must be true or false (got ${JSON.stringify(value)})`);
}

function envInt(label: string, raw: string, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    return fail(`environment variable ${label}`, `must be a whole number between ${min} and ${max} (got "${raw}")`);
  }
  return n;
}

function envBool(label: string, raw: string): boolean {
  if (raw === '1' || raw.toLowerCase() === 'true' || raw.toLowerCase() === 'yes') return true;
  if (raw === '0' || raw.toLowerCase() === 'false' || raw.toLowerCase() === 'no') return false;
  return fail(`environment variable ${label}`, `must be 1/0, true/false (got "${raw}")`);
}

/**
 * Resolve the settings: defaults, then the JSON file, then environment
 * overrides. A missing file is not an error (a hosted deploy has none); a
 * malformed one is, with the field named, because silently ignoring a typo in
 * "maxPlayers" would hand the host a server that ignores their config.
 */
export function loadServerSettings(options: LoadOptions = {}): LoadResult {
  const env = options.env ?? process.env;
  const warnings: string[] = [];
  const settings: ServerSettings = {
    ...DEFAULT_SETTINGS,
    bots: { ...DEFAULT_SETTINGS.bots },
  };

  // render.yaml pins SERVER_BOT_COUNT=12 for the public Render service. A
  // dashboard-managed Render service without that variable should still boot
  // the documented 12v12 roster instead of the local 20v20 default; an
  // explicit SERVER_BOT_COUNT or server-settings.json still wins.
  if (env.RENDER === 'true' && (env.SERVER_BOT_COUNT === undefined || env.SERVER_BOT_COUNT === '')) {
    settings.bots.perTeam = 12;
  }

  const explicit = options.file ?? env.SERVER_SETTINGS;
  const filePath = explicit
    ? path.resolve(options.cwd ?? process.cwd(), explicit)
    : path.join(options.cwd ?? process.cwd(), 'server-settings.json');

  let source: string | null = null;
  if (fs.existsSync(filePath)) {
    source = filePath;
    const label = path.basename(filePath);
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch (error) {
      fail(label, `is not valid JSON (${(error as Error).message})`);
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(label, 'must contain a JSON object');

    const data = raw as Record<string, unknown>;
    for (const key of Object.keys(data)) {
      if (!KNOWN_KEYS.includes(key)) warnings.push(`unknown setting "${key}" in ${label} (ignored)`);
    }

    if (data.port !== undefined) settings.port = readInt(label, 'port', data.port, 1, 65535);
    if (data.mapSize !== undefined) settings.mapSize = readMapSize(label, 'mapSize', data.mapSize);
    if (data.maxPlayers !== undefined) settings.maxPlayers = readInt(label, 'maxPlayers', data.maxPlayers, 1, 64);
    if (data.roundMinutes !== undefined) settings.roundMinutes = readInt(label, 'roundMinutes', data.roundMinutes, 1, 600);
    if (data.respawnSeconds !== undefined) {
      settings.respawnSeconds = readInt(label, 'respawnSeconds', data.respawnSeconds, 0, 120);
    }
    if (data.respawnBlocks !== undefined) {
      settings.respawnBlocks = data.respawnBlocks === null
        ? null
        : readInt(label, 'respawnBlocks', data.respawnBlocks, 0, 500);
    }
    if (data.private !== undefined) settings.private = readPrivateFlag(label, data.private);
    if (data.password !== undefined) settings.password = readString(label, 'password', data.password);
    if (data.logFile !== undefined) {
      settings.logFile = data.logFile === null ? null : readString(label, 'logFile', data.logFile);
    }
    if (data.logDeaths !== undefined) settings.logDeaths = readBool(label, 'logDeaths', data.logDeaths);
    if (data.beta !== undefined) settings.beta = readBool(label, 'beta', data.beta);
    if (data.bots !== undefined) {
      const bots = data.bots;
      if (!bots || typeof bots !== 'object' || Array.isArray(bots)) fail(label, '"bots" must be an object');
      const b = bots as Record<string, unknown>;
      for (const key of Object.keys(b)) {
        if (!['enabled', 'perTeam', 'hp'].includes(key)) warnings.push(`unknown setting "bots.${key}" in ${label} (ignored)`);
      }
      if (b.enabled !== undefined) settings.bots.enabled = readBool(label, 'bots.enabled', b.enabled);
      if (b.perTeam !== undefined) settings.bots.perTeam = readInt(label, 'bots.perTeam', b.perTeam, 0, 30);
      if (b.hp !== undefined) settings.bots.hp = readInt(label, 'bots.hp', b.hp, 25, 1000);
    }
  }

  // Environment wins: hosting platforms inject PORT and may tune a round
  // without shipping an edit to the checked-out file.
  // PORT=0 means "any free port" to some shells and tooling; this server needs
  // the real number for its banner and invite links, so it falls back instead.
  if (env.PORT !== undefined && env.PORT !== '' && env.PORT !== '0') {
    settings.port = envInt('PORT', env.PORT, 1, 65535);
  }
  if (env.SERVER_MAP_SIZE !== undefined && env.SERVER_MAP_SIZE !== '') {
    settings.mapSize = readMapSize('environment variable SERVER_MAP_SIZE', 'SERVER_MAP_SIZE', env.SERVER_MAP_SIZE);
  }
  if (env.MAX_PLAYERS !== undefined && env.MAX_PLAYERS !== '') {
    settings.maxPlayers = envInt('MAX_PLAYERS', env.MAX_PLAYERS, 1, 64);
  }
  if (env.SERVER_BOT_COUNT !== undefined && env.SERVER_BOT_COUNT !== '') {
    const count = envInt('SERVER_BOT_COUNT', env.SERVER_BOT_COUNT, 0, 30);
    settings.bots.perTeam = count;
    settings.bots.enabled = count > 0;
  }
  if (env.SERVER_BOT_HP !== undefined && env.SERVER_BOT_HP !== '') {
    settings.bots.hp = envInt('SERVER_BOT_HP', env.SERVER_BOT_HP, 25, 1000);
  }
  if (env.ROUND_MINUTES !== undefined && env.ROUND_MINUTES !== '') {
    settings.roundMinutes = envInt('ROUND_MINUTES', env.ROUND_MINUTES, 1, 600);
  }
  if (env.RESPAWN_SECONDS !== undefined && env.RESPAWN_SECONDS !== '') {
    settings.respawnSeconds = envInt('RESPAWN_SECONDS', env.RESPAWN_SECONDS, 0, 120);
  }
  if (env.SERVER_RESPAWN_BLOCKS !== undefined && env.SERVER_RESPAWN_BLOCKS !== '') {
    settings.respawnBlocks = envInt('SERVER_RESPAWN_BLOCKS', env.SERVER_RESPAWN_BLOCKS, 0, 500);
  }
  if (env.SERVER_PRIVATE !== undefined && env.SERVER_PRIVATE !== '') {
    settings.private = envBool('SERVER_PRIVATE', env.SERVER_PRIVATE);
  }
  if (env.SERVER_PASSWORD !== undefined) settings.password = env.SERVER_PASSWORD;
  if (env.LOG_FILE !== undefined) settings.logFile = env.LOG_FILE === '' ? null : env.LOG_FILE;
  if (env.LOG_DEATHS !== undefined && env.LOG_DEATHS !== '') {
    settings.logDeaths = envBool('LOG_DEATHS', env.LOG_DEATHS);
  }
  if (env.SERVER_BETA !== undefined && env.SERVER_BETA !== '') {
    settings.beta = envBool('SERVER_BETA', env.SERVER_BETA);
  }

  if (settings.private && !settings.password) {
    fail(
      source ? path.basename(source) : 'server settings',
      '"private" is on but "password" is empty — a private server needs a password to join',
    );
  }
  if (settings.bots.enabled && settings.bots.perTeam === 0) settings.bots.enabled = false;

  return { settings, source, warnings };
}

/**
 * Push the resolved values into `process.env`, because the game already reads
 * them there (bot roster, round clock, logger). One writer, so the file and the
 * env can never disagree at runtime.
 */
export function applyServerSettings(
  settings: ServerSettings,
  env: Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
  env.PORT = String(settings.port);
  env.SERVER_MAP_SIZE = String(settings.mapSize);
  env.MAX_PLAYERS = String(settings.maxPlayers);
  env.SERVER_BOT_COUNT = String(settings.bots.enabled ? settings.bots.perTeam : 0);
  env.SERVER_BOT_HP = String(settings.bots.hp);
  env.ROUND_MINUTES = String(settings.roundMinutes);
  env.RESPAWN_SECONDS = String(settings.respawnSeconds);
  if (settings.respawnBlocks === null) delete env.SERVER_RESPAWN_BLOCKS;
  else env.SERVER_RESPAWN_BLOCKS = String(settings.respawnBlocks);
  env.SERVER_PRIVATE = settings.private ? '1' : '0';
  env.SERVER_PASSWORD = settings.password;
  env.LOG_DEATHS = settings.logDeaths ? '1' : '0';
  env.SERVER_BETA = settings.beta ? '1' : '0';
  if (settings.logFile) env.LOG_FILE = settings.logFile;
  else delete env.LOG_FILE;
  return env;
}

/** Plain-text summary used by the startup banner and `--print-config`. */
export function describeSettings(settings: ServerSettings): string[] {
  const bots = settings.bots.enabled ? `${settings.bots.perTeam} per team @ ${settings.bots.hp} HP` : 'off';
  return [
    `port          ${settings.port}`,
    `map           ${settings.mapSize} x ${settings.mapSize} blocks`,
    `max players   ${settings.maxPlayers} human seats`,
    `bots          ${bots}`,
    `round         ${settings.roundMinutes} minutes`,
    `respawn       ${settings.respawnSeconds}s after death · ${settings.respawnBlocks === null ? 'same blocks as spawn' : `${settings.respawnBlocks} blocks`}`,
    `private       ${settings.private ? 'yes (password required)' : 'no'}`,
    `beta rules    ${settings.beta ? 'on (cap 4, cannon 3, ammo cache, 50-block bots)' : 'off'}`,
    `log file      ${settings.logFile ?? 'terminal only'}`,
  ];
}

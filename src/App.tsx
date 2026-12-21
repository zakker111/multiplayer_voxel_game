import { lazy, Suspense, useEffect, useRef, useState } from 'react';
// Types only: the engine (three.js plus the whole game module) is a separate
// bundle, fetched when a mode is actually deployed, so the lobby paints before
// a megabyte of WebGL code has downloaded.
import type { Game, GameState } from './game/game';
import { GAME_VERSION, WORKSHOP_REACH, WORKSHOP_TRICKLE_PER_SECOND, JEEP_COST, JEEP_MAX_HP, JEEP_TEAM_LIMIT, TANK_COST, TANK_MAX_HP, TANK_TEAM_LIMIT, TANK_CANNON_ROUNDS, TANK_MG_CLIPS, TANK_MG_CLIP_SIZE, SUPPLY_CRATE_CAPACITY, SUPPLY_CRATE_DRAW, SHELL_PACK_COST, SHELL_PACK_LIMIT, EMPLACEMENT_DISMANTLE_SECONDS, EMPLACEMENT_LABELS, emplacementSpec, emplacementTeamLimit, type EmplacementKind, type CustomMatchSettings, DEFAULT_CUSTOM_MATCH_SETTINGS } from './shared/types';
import { Globe, Shield, ArrowLeft, Play, Check, Crosshair, Copy, Link2, Volume2, VolumeX, RadioTower, RefreshCw, Lock, Settings, HelpCircle, Trash2 } from 'lucide-react';
import { SAVED_SERVER_HIDE_AFTER, addSavedServer, isSavedServerHidden, normalizeSavedServerList, parseSavedServerFailures, pruneSavedServerFailures, recordSavedServerProbe, removeSavedServers, type SavedServerFailures } from './shared/savedServers';
import { httpAddressBlockReason } from './game/networkClient';

const ModelEditor = lazy(() => import('./editor/ModelEditor'));

/** What each bench build is for, so the menu explains itself. */
const BLUEPRINT_HINTS: Record<EmplacementKind, string> = {
  mgNest: 'Belt-fed MG — hoses an area, wrecks light vehicles',
  cannon: 'Direct fire — heavy splash, big crater',
  mortar: 'Indirect fire — click where it should land',
  supplyCrate: 'Forward block store for the squad',
  spottingPost: 'Marks enemies for your whole team',
  ammoCache: 'Beta: refills every friendly gun in range',
};

/** The tank crew bar: hull health, the seat's weapon and its fixed ammunition. */
function tankHudLine(state: GameState): string {
  const driver = state.vehicleRole === 'driver';
  const mgRounds = state.mgRounds ?? 0;
  return `TANK ${Math.ceil(state.jeepHp)}/${TANK_MAX_HP} HP · ${driver ? 'CANNON' : 'MG'} · CANNON ${state.cannonRounds ?? 0}/${TANK_CANNON_ROUNDS} · MG ${state.mgClips ?? 0} clips (${mgRounds}/${TANK_MG_CLIPS * TANK_MG_CLIP_SIZE}) · ${driver ? 'WASD drive · LMB cannon' : 'LMB machine gun'} · F exit`;
}

/** A vehicle's hull health as a thin bar: the number alone is easy to miss
 *  when a shell gets past the armour. */
function VehicleHullBar({ hp, maxHp }: { hp: number; maxHp: number }) {
  const ratio = Math.max(0, Math.min(1, hp / maxHp));
  return (
    <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-gray-700"
      role="progressbar" aria-label="Vehicle hull" aria-valuemin={0} aria-valuemax={maxHp}
      aria-valuenow={Math.ceil(hp)}>
      <div
        className={`h-full rounded-full transition-[width] duration-150 ${ratio > 0.5 ? 'bg-emerald-400' : ratio > 0.25 ? 'bg-amber-400' : 'bg-red-500'}`}
        style={{ width: `${ratio * 100}%` }}
      />
    </div>
  );
}

/** Round clock as m:ss (rounds are half an hour long, so no hour component). */
function formatRoundClock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(total / 60);
  return `${mins}:${String(total % 60).padStart(2, '0')}`;
}

/** http(s) origin for an address typed as ws://, wss://, http:// or host:port. */
function httpOriginOf(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  // With a scheme it is already http(s)/ws(s): ws becomes http and wss https.
  // Bare text is assumed to be a host the page can reach the same way it did.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed.replace(/^ws(s?):\/\//i, 'http$1://');
  const protocol = typeof window !== 'undefined' && window.location.protocol === 'https:' ? 'https://' : 'http://';
  return protocol + trimmed;
}

/** Port the private dev server listens on beside the game server. */
const DEV_SERVER_PORT = '3355';

/** The port an origin listens on, with the scheme default filled in. */
function portOf(origin: string): string {
  try {
    return new URL(origin).port || (origin.startsWith('https:') ? '443' : '80');
  } catch {
    return '';
  }
}

/**
 * The private dev server next to this page: the same host on its own port.
 * Empty from a public hostname, where no dev server exists — loopback and the
 * three private IPv4 ranges are the only places one can answer.
 */
function devServerOrigin(): string {
  const { hostname } = window.location;
  return /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname)
    ? httpOriginOf(`${hostname}:${DEV_SERVER_PORT}`)
    : '';
}

const CUSTOM_SERVERS_KEY = 'voxel-fps.custom-servers';
const SAVED_SERVER_FAILURES_KEY = 'voxel-fps.saved-server-failures';
/** Display preference: the FPS counter is off until a player asks for it. */
const FPS_SETTING_KEY = 'voxel-fps.show-fps';
/** Display preference: the latency chip is on by default in server matches,
 *  because it is the only place the round trip is shown. */
const PING_SETTING_KEY = 'voxel-fps.show-ping';
/** Graphics preference: distance haze is on by default. Off removes the haze
 *  and shows the full map. */
const FOG_OF_WAR_SETTING_KEY = 'voxel-fps.fog-of-war';
/** Graphics preference: adaptive scaling is the default. On locks native
 *  resolution and the full view so the picture stays sharp on weak GPUs. */
const SHARP_GRAPHICS_SETTING_KEY = 'voxel-fps.sharp-graphics';

/** A remembered on/off preference, read the same way the effects write it. */
function readStoredSwitch(key: string, fallback: boolean): boolean {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value !== '0';
  } catch {
    return fallback;
  }
}

/** The keys a player cannot read off the HUD at the moment they need them.
 *  Silent controls (mute, spectator, the cam's own key row on the spectator
 *  banner) are already prompted on screen and are not repeated here. */
const KEY_BINDINGS: { group: string; rows: Array<[string, string]> }[] = [
  {
    group: 'Movement',
    rows: [
      ['W A S D', 'Move'],
      ['Space', 'Jump'],
      ['Shift', 'Sprint'],
      ['Ctrl / C', 'Crouch (toggle)'],
    ],
  },
  {
    group: 'Combat',
    rows: [
      ['Left click', 'Fire / use tool'],
      ['Right click', 'Iron sights / place blueprint'],
      ['R', 'Reload / load shell pack'],
      ['1 – 4', 'Rifle, SMG, spade, pickaxe'],
      ['Wheel', 'Cycle equipment'],
      ['G', 'Throw grenade (Dev Mode / online); contextual at the workshop or a crate'],
      ['X (hold)', 'Dismantle build / scuttle jeep'],
    ],
  },
  {
    group: 'Field',
    rows: [
      ['B', 'Blueprint bench'],
      ['5 / 6 / 7', 'Place a crafted blueprint'],
      ['Q', 'Rotate blueprint'],
      ['E / G / H', 'Bank blocks / build a jeep / build a tank'],
      ['F', 'Man a gun / enter a vehicle'],
    ],
  },
  {
    group: 'Match',
    rows: [
      ['Tab (hold)', 'Scoreboard'],
      ['F1', 'Help: how this game works'],
      ['Esc', 'Close the bench, help or settings'],
    ],
  },
];

/** The builds the bench sells, in bench order, for the help page's list. The
 *  beta-only ammo cache is left out because only a beta server shows it. */
const HELP_BUILDS: EmplacementKind[] = ['mgNest', 'cannon', 'mortar', 'supplyCrate', 'spottingPost'];

/** F1's field manual: one scrollable page that explains the match, the block
 *  economy, the bench, the guns, the vehicles and the modes, then repeats the
 *  keys. The engine keeps the round running behind it, so this is a read-only
 *  overlay: it covers the canvas and closes on F1, Esc or its own button. */
function HelpPanel({ onClose }: { onClose: () => void }) {
  const heading = 'mb-1 text-[10px] font-bold uppercase tracking-[0.2em] text-emerald-400';
  const body = 'text-gray-300';
  return (
    <div
      className="absolute inset-0 z-40 overflow-y-auto bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label="How this game works"
    >
      <div className="mx-auto my-4 w-[min(960px,96vw)] rounded-2xl border border-gray-700 bg-gray-950/95 p-5 text-gray-200 shadow-2xl">
        <div className="mb-3 flex items-start justify-between gap-3 border-b border-gray-800 pb-3">
          <div>
            <h2 className="text-lg font-bold text-white">🎮 How this game works</h2>
            <p className="text-[11px] text-gray-500">
              Red vs Blue, capture the flag · <b className="text-gray-300">F1</b> or <b className="text-gray-300">Esc</b> closes this page · the round keeps running behind it
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 cursor-pointer rounded-lg bg-gray-800 px-3 py-1.5 text-xs font-bold text-gray-200 hover:bg-gray-700"
          >
            Close
          </button>
        </div>

        <div className="grid gap-x-6 gap-y-4 text-[12px] leading-5 md:grid-cols-2">
          <section>
            <h3 className={heading}>The match</h3>
            <p className={body}>
              Each team holds a flag stand at opposite ends of the map. Touch the enemy flag to lift it and carry it
              onto <b className="text-gray-100">your own stand</b> to capture it. Dying while carrying drops the flag
              where you fell; a loose flag goes home when either side touches it.
            </p>
            <p className={`mt-1 ${body}`}>
              A round lasts 30 minutes by default (<code className="text-emerald-300">ROUND_MINUTES</code> on a server).
              At the whistle it goes to whoever led on captures, then enemy-flag touches, then returns of their own
              flag, then kills — level on all four is a draw. Flags reset and a 20-second intermission follows. You
              respawn at your base a few seconds after dying, with a moment of spawn protection.
            </p>
          </section>

          <section>
            <h3 className={heading}>Blocks and the workshop</h3>
            <p className={body}>
              ⛏️ Mine terrain with the pickaxe (<b className="text-gray-100">4</b>) and bank the blocks you carry at
              your team's workshop with <b className="text-gray-100">E</b> (within {Math.round(WORKSHOP_REACH)} m). The
              workshop also earns on its own — {WORKSHOP_TRICKLE_PER_SECOND} blocks a second — and fills to its cap.
            </p>
            <p className={`mt-1 ${body}`}>
              That shared team stock pays for <b className="text-gray-100">everything</b>: builds, jeeps, shells and
              ammo — and the tank. A supply crate holds {SUPPLY_CRATE_CAPACITY} blocks and lets
              the squad stock a forward position, so nobody has to run back to the garage.
            </p>
          </section>

          <section>
            <h3 className={heading}>The bench and its builds</h3>
            <p className={body}>
              Press <b className="text-gray-100">B</b> at your team's blueprint bench to craft a build with team
              stock into slot <b className="text-gray-100">5</b>, <b className="text-gray-100">6</b> or{' '}
              <b className="text-gray-100">7</b>. <b className="text-gray-100">Q</b> turns the ghost, left click
              places it (placing is free once crafted) and right click cancels. Hold <b className="text-gray-100">X</b>{' '}
              for {EMPLACEMENT_DISMANTLE_SECONDS}s to tear a friendly build down; its cost comes back to the workshop.
            </p>
            <ul className="mt-1 space-y-0.5">
              {HELP_BUILDS.map((kind) => (
                <li key={kind} className={body}>
                  <b className="text-gray-100">{EMPLACEMENT_LABELS[kind]}</b>{' '}
                  <span className="text-gray-500">{emplacementSpec(kind)?.cost ?? 0} blocks</span> — {BLUEPRINT_HINTS[kind]}
                </li>
              ))}
            </ul>
          </section>

          <section>
            <h3 className={heading}>Weapons, ammo and frags</h3>
            <p className={body}>
              <b className="text-gray-100">1</b> rifle, <b className="text-gray-100">2</b> SMG,{' '}
              <b className="text-gray-100">3</b> spade, <b className="text-gray-100">4</b> pickaxe; the wheel cycles
              through them. <b className="text-gray-100">R</b> reloads, or loads a shell pack into a friendly cannon or
              mortar you are standing beside. Right click is iron sights with a gun and a tighter zoom on a manned
              cannon or mortar.
            </p>
            <p className={`mt-1 ${body}`}>
              Ammunition is bought at the bench with team stock: a rifle magazine for 3 blocks, an SMG magazine for 2
              and a shell pack ({SHELL_PACK_COST} blocks) for five cannon shells or three mortar bombs. A Bot Match
              keeps unlimited ammo. Dev Mode and online play give you three frag grenades a life —{' '}
              <b className="text-gray-100">G</b> throws one anywhere except at the workshop or a crate, where G keeps
              its build/draw action.
            </p>
          </section>

          <section>
            <h3 className={heading}>Vehicles</h3>
            <p className={body}>
              🚙 <b className="text-gray-100">Jeep</b> — <b className="text-gray-100">G</b> at your workshop,{' '}
              {JEEP_COST} blocks, {JEEP_MAX_HP} HP, {JEEP_TEAM_LIMIT} per team. The driver steers and the passenger
              rides the MG; fast, but a few rifle rounds or one shell wreck it.
            </p>
            <p className={`mt-1 ${body}`}>
              🛡️ <b className="text-gray-100">Tank</b> — <b className="text-gray-100">H</b> at your workshop,{' '}
              {TANK_COST} blocks (three jeeps, over half the workshop cap), {TANK_MAX_HP} HP, {TANK_TEAM_LIMIT}{' '}
              live per team. It is slow (7 m/s) but rifle fire, MG fire
              and frags bounce off its armour; only shells hurt it. The driver aims the cannon ({TANK_CANNON_ROUNDS}{' '}
              rounds, and no reloading) and the gunner mans the MG ({TANK_MG_CLIPS} clips of {TANK_MG_CLIP_SIZE}).
            </p>
            <p className={`mt-1 ${body}`}>
              <b className="text-gray-100">F</b> boards a team vehicle in reach (first body in drives, the second takes
              the gun) and <b className="text-gray-100">F</b> again steps out where there is room.
            </p>
          </section>

          <section>
            <h3 className={heading}>Guns you man</h3>
            <p className={body}>
              MG nests, cannons, mortars and spotting posts are crafted at the bench and placed in the field.{' '}
              <b className="text-gray-100">F</b> mans a friendly gun: left click fires, right click zooms a cannon or
              mortar, <b className="text-gray-100">R</b> loads a shell pack, F steps out. Each gun has fixed ammo and a
              fixed arc, and a spotting post marks enemies for the whole team.
            </p>
          </section>

          <section>
            <h3 className={heading}>Modes</h3>
            <ul className={`space-y-0.5 ${body}`}>
              <li>
                <b className="text-gray-100">Online</b> — a game server owns the round, damage, builds and the roster;
                join one from the lobby.
              </li>
              <li>
                <b className="text-gray-100">Bot Match</b> — offline, no server; bots fill both teams.
              </li>
              <li>
                <b className="text-gray-100">Dev Mode</b> — the offline 20v20 bot battle, the page-side twin of the
                dev server on :3355. It is the only offline mode with the tank and frags, and where you can hand the
                round over with <b className="text-gray-100">N</b> or run the clock at 60× with{' '}
                <b className="text-gray-100">K</b>.
              </li>
            </ul>
            <p className={`mt-1 ${body}`}>
              <b className="text-gray-100">Tab</b> (hold) is the scoreboard; <b className="text-gray-100">P</b> is the
              spectator camera where the server allows it; <b className="text-gray-100">M</b> mutes all audio.
            </p>
          </section>
        </div>

        <div className="mt-4 border-t border-gray-800 pt-3">
          <h3 className={heading}>Keys</h3>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {KEY_BINDINGS.map(({ group, rows }) => (
              <section key={group}>
                <h4 className="mb-1 text-[10px] font-bold uppercase tracking-[0.15em] text-gray-500">{group}</h4>
                <dl className="grid grid-cols-[5.5rem_1fr] gap-x-2 text-[11px] leading-4">
                  {rows.map(([keys, action]) => (
                    <div key={keys} className="contents">
                      <dt className="font-mono font-bold text-gray-100">{keys}</dt>
                      <dd className="text-gray-400">{action}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Servers this player has joined before, newest first, as http(s) origins. */
function readSavedServers(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(CUSTOM_SERVERS_KEY) ?? '[]');
    // Older entries may be whatever was typed (ws://, bare host:port), so they
    // are normalised here: every caller compares origins, never raw input.
    return normalizeSavedServerList(parsed, httpOriginOf);
  } catch {
    return [];
  }
}

function rememberServer(address: string): void {
  const origin = httpOriginOf(address);
  if (!origin) return;
  try {
    const next = addSavedServer(readSavedServers(), origin);
    localStorage.setItem(CUSTOM_SERVERS_KEY, JSON.stringify(next));
  } catch {
    // Private browsing: remembering servers is a convenience, not a requirement.
  }
}

function readSavedServerFailures(): SavedServerFailures {
  try {
    return parseSavedServerFailures(JSON.parse(localStorage.getItem(SAVED_SERVER_FAILURES_KEY) ?? '{}'));
  } catch {
    return {};
  }
}

function writeSavedServerFailures(failures: SavedServerFailures): void {
  try {
    localStorage.setItem(SAVED_SERVER_FAILURES_KEY, JSON.stringify(failures));
  } catch {
    // Private browsing: hiding dead rows is a convenience, not a requirement.
  }
}

function forgetSavedServersInStorage(origins: readonly string[]): void {
  try {
    const next = removeSavedServers(readSavedServers(), origins);
    localStorage.setItem(CUSTOM_SERVERS_KEY, JSON.stringify(next));
    writeSavedServerFailures(pruneSavedServerFailures(readSavedServerFailures(), next));
  } catch {
    // Ignore storage failures; the in-memory list still updates.
  }
}

/** One row in the lobby's "servers found" list. `blocked` is an http server
 *  the browser refuses to reach from an https page, which is not the same as
 *  one that is down. */
type ServerProbe = {
  origin: string;
  name: string;
  state: 'checking' | 'online' | 'offline' | 'blocked';
  players?: number;
  /** Private servers answer only with the right password. */
  requiresPassword?: boolean;
  maxPlayers?: number;
  /** Arena side length the server generates; absent on servers too old to send it. */
  mapSize?: number;
  /** Version the server reported on /api/status; absent on servers too old to send it. */
  version?: string;
  /** True only for a row that came from this browser's saved-server list. */
  saved?: boolean;
};

/** Ask one server's /api/status what it is: state, live socket count and the
 *  build it runs. Shared by the lobby's discovery sweep and the address field,
 *  so a pasted server shows its version without joining it first. */
const probeServer = async (origin: string): Promise<Pick<ServerProbe, 'state' | 'players' | 'requiresPassword' | 'maxPlayers' | 'mapSize' | 'version'>> => {
  if (window.location.protocol === 'https:' && origin.startsWith('http:')) return { state: 'blocked' };
  try {
    const response = await fetch(`${origin}/api/status`, { cache: 'no-store', signal: AbortSignal.timeout(2000) });
    if (!response.ok) return { state: 'offline' };
    const status = await response.json();
    const players = typeof status?.connectedPlayers === 'number' ? status.connectedPlayers : undefined;
    const maxPlayers = typeof status?.maxPlayers === 'number' ? status.maxPlayers : undefined;
    const mapSize = typeof status?.mapSize === 'number' ? status.mapSize : undefined;
    // The server already advertises its build; show it so a player can tell
    // a matching server from an old or newer one before deploying.
    const version = typeof status?.version === 'string' && status.version.trim() ? status.version.trim() : undefined;
    return { state: 'online', players, maxPlayers, mapSize, requiresPassword: status?.requiresPassword === true, version };
  } catch {
    // No answer inside 2s or no JSON: down, or not a game server.
    return { state: 'offline' };
  }
};

type StartMode = 'multiplayer' | 'singleplayer' | 'online' | 'beta' | 'dev';

/** Loading-screen copy for each start mode. The tips are the first things a
 *  player needs in that mode, so the screen teaches while the arena builds. */
const MODE_LOADING: Record<StartMode, { name: string; blurb: string; tips: string[] }> = {
  beta: {
    name: 'Beta Development',
    blurb: 'Development build for unreleased changes',
    tips: [
      'Everything in the standard game, with a Beta badge for test runs.',
      'Press F to man a gun or board a vehicle; G builds a jeep at the workshop.',
      'Mine blocks with the pickaxe and bank them at your workshop with E.',
    ],
  },
  online: {
    name: 'Online Multiplayer',
    blurb: 'Server-authoritative 20v20 CTF',
    tips: [
      'The HUD shows LIVE once the server match is connected.',
      'Press F to man a crew-served gun; right-click zooms a cannon or mortar.',
      'Deposit harvested blocks at your workshop to fund vehicles.',
      'Press G in the field to throw a frag (3 per life); at the workshop or a crate G keeps its build/draw action.',
    ],
  },
  multiplayer: {
    name: 'Bot Match',
    blurb: 'Offline CTF against tactical bots',
    tips: [
      'Mine blocks, bank them at your workshop (E), then craft at the bench (B).',
      'Press G at your workshop to build a jeep; F mans guns and boards vehicles.',
      'Grab the enemy flag and carry it back to your own stand.',
    ],
  },
  dev: {
    name: 'Custom Match',
    blurb: 'Offline custom bot match — configure every setting, then battle',
    tips: [
      'Fifteen bots a side, no server and no other players: test anything from the page.',
              'Mine blocks, bank them at your workshop (E), craft at the bench (B). G throws a frag; at the workshop or a supply crate, G keeps its build/draw action.',
      'Works exactly like the dev server on :3355, so a change can be checked from GitHub Pages.',
    ],
  },
  singleplayer: {
    name: 'Free Sandbox',
    blurb: 'Build, drive, and test without bots',
    tips: [
      'There are no bots here — test building and combat at your own pace.',
      'Pickaxe harvests, spade digs, right-click places.',
      'Press 1–4 or use the mouse wheel to switch equipment.',
    ],
  },
};

/** When the loading screen admits the wait is longer than usual. Silence here
 *  is not failure: the client keeps re-dialling on its own, so this only adds a
 *  line of reassurance under the progress bar. */
const ONLINE_NOTICE_MS = 8000;

/** When an online start finally concludes that nothing is answering. A refused
 *  socket is the fast case; a Render instance waking from idle or a tunnel that
 *  has to re-establish can take the better part of a minute, and NetworkClient
 *  re-dials two seconds after a dead transport in the meantime. Tearing the
 *  game down at the first few seconds of silence threw away sessions that were
 *  about to come up, so the error card waits for this much uninterrupted
 *  silence instead. */
const ONLINE_GIVE_UP_MS = 60000;

/**
 * Resolve true once the online session has a real server connection, and false
 * only after `giveUpMs` of silence. `connect()` resolves even when no transport
 * ever came up, so the connection itself is what a starting match has to wait
 * on; `onNotice` fires once when the wait outlives `noticeMs` so the loading
 * screen can say it is still trying instead of looking stuck. */
function waitForServerConnection(
  game: Game,
  { noticeMs, giveUpMs, onNotice, isCancelled }: {
    noticeMs: number;
    giveUpMs: number;
    onNotice: () => void;
    /** The screen that started the wait is gone: stop polling for it. */
    isCancelled?: () => boolean;
  },
): Promise<boolean> {
  return new Promise((resolve) => {
    const startedAt = performance.now();
    let noticed = false;
    const poll = () => {
      if (isCancelled?.()) { resolve(false); return; }
      if (game.networkClient?.isConnected()) { resolve(true); return; }
      const elapsed = performance.now() - startedAt;
      if (!noticed && elapsed >= noticeMs) {
        noticed = true;
        onNotice();
      }
      if (elapsed >= giveUpMs) { resolve(false); return; }
      window.setTimeout(poll, 200);
    };
    poll();
  });
}

/** One bench purchase line (shell pack, ammo magazine): a name and price, one
 *  sentence of context, and the Buy button that spends team stock. */
function BenchBuyRow({ label, price, detail, canBuy, onBuy }: {
  label: string;
  price: string | number;
  detail: string;
  canBuy: boolean;
  onBuy: () => void;
}) {
  return (
    <div className="mt-2 flex items-center gap-2 rounded-lg bg-gray-800/70 px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="text-sm text-white">{label}</span>
          <span className={`text-xs font-mono ${canBuy ? 'text-amber-300' : 'text-gray-500'}`}>{price}</span>
        </div>
        <div className="text-[11px] text-gray-400">{detail}</div>
      </div>
      <button
        type="button"
        disabled={!canBuy}
        onClick={onBuy}
        className={`rounded-md border px-2 py-1 text-xs ${
          canBuy
            ? 'border-emerald-500/60 text-emerald-200 hover:bg-emerald-500/20'
            : 'cursor-not-allowed border-gray-700 text-gray-500'
        }`}
      >
        Buy
      </button>
    </div>
  );
}

/** Master audio — mute toggle, volume slider and readout. The HUD toolbar
 *  and the settings panel both render this one control, so the two cannot
 *  drift apart on styling or on how they write to the audio engine. */
function AudioControl({ muted, volume, onToggleMute, onVolumeChange, className = '', sliderClassName = 'w-20' }: {
  muted: boolean;
  volume: number;
  onToggleMute: () => void;
  onVolumeChange: (volume: number) => void;
  className?: string;
  sliderClassName?: string;
}) {
  const percent = Math.round(volume * 100);
  return (
    <div className={`flex items-center gap-2 ${className}`}>
      <button
        type="button"
        onClick={onToggleMute}
        className={`px-2 py-1 rounded-lg transition-colors cursor-pointer ${muted ? 'bg-red-600/80 hover:bg-red-500 text-white' : 'bg-gray-800 hover:bg-gray-700 text-emerald-300 border border-gray-700'}`}
        title={muted ? 'Unmute game audio (M)' : 'Mute game audio (M)'}
        aria-label={muted ? 'Unmute game audio' : 'Mute game audio'}
      >
        {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
      </button>
      <input
        type="range"
        min={0}
        max={100}
        step={5}
        value={percent}
        onChange={(e) => onVolumeChange(Number(e.target.value) / 100)}
        className={`${sliderClassName} accent-[#00ff88] cursor-pointer`}
        title="Master volume"
        aria-label="Master volume"
      />
      <span className={`text-[10px] font-mono w-8 text-right ${muted ? 'text-red-300' : 'text-gray-300'}`}>
        {muted ? 'MUTE' : `${percent}%`}
      </span>
    </div>
  );
}

const SCOREBOARD_COLUMNS = 'grid grid-cols-[1.3rem_1fr_2.1rem_2.1rem_2.1rem_2.6rem_3.4rem] items-center gap-1 px-3';
/** Ping colour, matching the HUD chip's thresholds (0 is "not measured"). */
function pingTone(ms?: number): string {
  if (!ms || ms <= 0) return 'text-gray-500';
  if (ms < 80) return 'text-emerald-300';
  if (ms < 150) return 'text-amber-300';
  return 'text-red-300';
}
/** Panel and row colours per side, so the human's highlighted row reads in its
 *  own team's colour. */
const SCOREBOARD_TEAM_STYLES = {
  blue: {
    panel: 'border-blue-600/60 bg-blue-950/80',
    head: 'text-blue-200',
    columns: 'text-blue-200/60',
    you: 'bg-blue-500/25 text-white ring-1 ring-inset ring-blue-400/50',
  },
  red: {
    panel: 'border-red-600/60 bg-red-950/80',
    head: 'text-red-200',
    columns: 'text-red-200/60',
    you: 'bg-red-500/25 text-white ring-1 ring-inset ring-red-400/50',
  },
} as const;

/** Live frame-rate badge. It keeps its own state so the twice-a-second sample
 *  re-renders only this badge, not the whole HUD tree. Frame callbacks stop in a
 *  hidden tab; a gap over a second starts a new window instead of reporting the
 *  pause as a near-zero frame rate. */
function FpsBadge() {
  const [fps, setFps] = useState(0);
  useEffect(() => {
    let frames = 0;
    let windowStart = performance.now();
    let raf = 0;
    const sample = (now: number) => {
      frames += 1;
      const elapsed = now - windowStart;
      if (elapsed > 1000) {
        frames = 0;
        windowStart = now;
      } else if (elapsed >= 500) {
        setFps(Math.round((frames * 1000) / elapsed));
        frames = 0;
        windowStart = now;
      }
      raf = requestAnimationFrame(sample);
    };
    raf = requestAnimationFrame(sample);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div
      className="bg-gray-900/90 backdrop-blur-md px-2.5 py-2 rounded-xl border border-gray-700 shadow-lg font-mono text-[11px] font-bold text-emerald-300"
      title="Frames per second"
    >
      {fps} FPS
    </div>
  );
}

/** Tab-held scoreboard: the rows the game builds — server-authoritative online,
 *  locally tallied per round offline — own team first because the game orders
 *  the panels. The panel displays the payload rather than deriving anything;
 *  the only thing it states is which scope each number has, because a row's
 *  per-round kills sit beside the match's cumulative team kills. */
function ScoreboardPanel({ data, rowsScope }: {
  data: NonNullable<GameState['scoreboard']>;
  /** What the rows count: the local round's kills, or an online session's. */
  rowsScope: 'round' | 'session';
}) {
  return (
    <div className="absolute inset-0 z-30 flex items-start justify-center bg-black/60 backdrop-blur-sm pt-10 pointer-events-none">
      {/* Two panels fit most screens side by side; a narrow or short one stacks
          them, so the stack is capped to the viewport and scrolls instead of
          running off the bottom. Only the panel takes the pointer: the HUD
          behind it stays click-through. */}
      <div className="max-h-[calc(100vh-5rem)] w-[min(1040px,94vw)] overflow-y-auto pr-1 pointer-events-auto">
        <div className="mb-0.5 flex items-baseline justify-between px-1">
          <h2 className="text-sm font-bold uppercase tracking-[0.25em] text-gray-100">Scoreboard</h2>
          <span className="font-mono text-[11px] text-gray-400">
            {data.leadingTeam ? `${data.leadingTeam.toUpperCase()} leads` : 'Teams level'}
            {data.topCapturerName ? ` · 🏅 ${data.topCapturerName}` : ''}
            <span className="text-gray-600"> · release Tab to close</span>
          </span>
        </div>
        {/* The rows and the team totals beside them count different spans, so
            say which: a fresh row of 0 beside 41 team kills is correct, not a
            broken tally. */}
        <div className="mb-2 px-1 text-[10px] uppercase tracking-[0.15em] text-gray-500">
          Rows: {rowsScope === 'session' ? 'this session' : 'this round'} · team kills for the match
        </div>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {data.teams.map((team) => {
            const tone = SCOREBOARD_TEAM_STYLES[team.team];
            return (
              <section key={team.team} className={`overflow-hidden rounded-xl border-2 shadow-2xl ${tone.panel}`}>
                <header className={`flex items-baseline justify-between bg-black/30 px-3 py-1 ${tone.head}`}>
                  <span className="text-xs font-bold uppercase tracking-[0.2em]">{team.team}</span>
                  <span className="flex items-baseline gap-3 font-mono text-[11px] text-gray-300">
                    <span title="Flag captures">{team.points} flags</span>
                    <span title="Kills">{team.killPoints} kills</span>
                  </span>
                </header>
                <div className={`${SCOREBOARD_COLUMNS} py-0.5 text-[10px] uppercase tracking-wider ${tone.columns}`}>
                  <span>#</span>
                  <span>Player</span>
                  <span className="text-right">K</span>
                  <span className="text-right">D</span>
                  <span className="text-right">C</span>
                  <span className="text-right">K/D</span>
                  <span className="text-right">Ping</span>
                </div>
                <ol className="pb-1">
                  {team.rows.map((row, index) => (
                    <li
                      key={row.id}
                      className={`${SCOREBOARD_COLUMNS} py-px font-mono text-[11px] ${row.isLocalPlayer ? tone.you : 'text-gray-200'}`}
                    >
                      <span className="text-gray-500">{index + 1}</span>
                      <span className="truncate" title={row.name}>
                        {row.name}
                        {row.isLocalPlayer && <span className="ml-1 text-[9px] font-bold text-emerald-300">YOU</span>}
                        {row.isTopCapturer && <span className="ml-1" title="Most flag captures">🏅</span>}
                      </span>
                      <span className="text-right">{row.kills}</span>
                      <span className="text-right">{row.deaths}</span>
                      <span className="text-right">{row.captures}</span>
                      <span className="text-right text-gray-400">{row.kd}</span>
                      <span className={`text-right ${row.isBot ? 'text-gray-500' : pingTone(row.pingMs)}`}>
                        {row.isBot ? 'BOT' : row.pingMs ? `${row.pingMs} ms` : '—'}
                      </span>
                    </li>
                  ))}
                </ol>
              </section>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function customEmplacementLimit(settings: CustomMatchSettings | null | undefined, kind: EmplacementKind, beta: boolean): number {
  if (settings) {
    const map: Record<string, keyof CustomMatchSettings> = {
      mgNest: 'mgNestTeamLimit', cannon: 'cannonTeamLimit', mortar: 'mortarTeamLimit',
      supplyCrate: 'supplyCrateTeamLimit', spottingPost: 'spottingPostTeamLimit', ammoCache: 'ammoCacheTeamLimit',
    };
    const key = map[kind];
    if (key) return settings[key] as number;
  }
  return emplacementTeamLimit(kind, beta);
}

function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<Game | null>(null);
  const pendingSpectatorRef = useRef(false);
  const [gameState, setGameState] = useState<GameState>({
    hp: 100, maxHp: 100, equipment: 'rifle', inventory: 0,
    depositable: 0, workshopStock: 0, workshopCapacity: 0,
    workshopIncomePerSecond: WORKSHOP_TRICKLE_PER_SECOND, workshopDistance: null,
    workshopNearby: false,
    benchDistance: null, benchOpen: false,
    blueprints: [null, null, null],
    blueprintCatalogue: ['mgNest', 'supplyCrate', 'spottingPost'],
    benchMenuOpen: false, helpOpen: false, betaDev: false, teamBuildCounts: {}, teamBlueprints: {}, benchFeedback: '',
    manningEmplacement: false, manningKind: null, manningAmmo: null, manningAim: null, emplacementNearby: false,
    crateNearby: false, crateStock: null, dismantleTarget: null, dismantleProgress: null, dismantleLabel: null,
    shellPacks: 0, shellGunNearby: false, grenades: 0, grenadeCooldown: 0,
    jeepNearby: false, jeepDriving: false, jeepRiding: false, jeepHp: 0, jeepSpeed: 0,
    vehicleKind: null, vehicleRole: null, cannonRounds: null, mgRounds: null, mgClips: null,
    isDead: false, respawnTimer: 0, hitMarker: false,
    message: '', buildMode: false, buildValid: true,
    blueKills: 0, redKills: 0, blueCaptures: 0, redCaptures: 0, isAiming: false,
    currentAmmo: 10, magazineSize: 10, ammoReserve: 0, ammoCost: 3, isReloading: false,
    playerCarryingFlag: false, flagCarrierName: '',
    isSpectating: false,
    spectatorMode: 'action',
    spectatorTrackedName: '',
    roundsEnabled: false,
    roundNumber: 1,
    roundPhase: 'live',
    roundTimeLeft: 0,
    roundIntermission: 0,
    roundDuration: 1800,
    roundWins: { red: 0, blue: 0 },
    roundWinner: null,
    roundWinnerNote: null,
    killfeed: [],
    damageIndicators: [],
    spotContacts: [],
    spotRanges: [],
    spotPost: null,
    pingMs: 0,
    spawnProtected: false,
    audioMuted: false,
    audioVolume: 1,
  });
  const [started, setStarted] = useState(false);
  const [gameMode, setGameMode] = useState<StartMode | null>(null);
  const [customSettings, setCustomSettings] = useState<CustomMatchSettings>(DEFAULT_CUSTOM_MATCH_SETTINGS);
  const [showCustomSettings, setShowCustomSettings] = useState(false);
  const customSettingsRef = useRef<CustomMatchSettings>(DEFAULT_CUSTOM_MATCH_SETTINGS);
  useEffect(() => { customSettingsRef.current = customSettings; }, [customSettings]);
  const [loadError, setLoadError] = useState('');
  const [loadNotice, setLoadNotice] = useState('');
  const [bootAttempt, setBootAttempt] = useState(0);
  const [selectedTeam, setSelectedTeam] = useState<'red' | 'blue'>('blue');
  const [isPointerLocked, setIsPointerLocked] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editorOpen, setEditorOpen] = useState(false);
  const [showFps, setShowFps] = useState(() => {
    try {
      return localStorage.getItem(FPS_SETTING_KEY) === '1';
    } catch {
      return false;
    }
  });
  const [showPing, setShowPing] = useState(() => {
    try {
      return localStorage.getItem(PING_SETTING_KEY) !== '0';
    } catch {
      return true;
    }
  });
  const [fogOfWar, setFogOfWar] = useState(() => readStoredSwitch(FOG_OF_WAR_SETTING_KEY, true));
  const [sharpGraphics, setSharpGraphics] = useState(() => readStoredSwitch(SHARP_GRAPHICS_SETTING_KEY, false));

  // Multiplayer Server & Team Selection state
  const isGitHubPages = typeof window !== 'undefined' && window.location.hostname.endsWith('github.io');
  const [showMultiplayerModal, setShowMultiplayerModal] = useState(false);
  // Empty means this page's own server; the field is the only way to pick another.
  const [customServerUrl, setCustomServerUrl] = useState('');
  const [playerName, setPlayerName] = useState(() => 'Soldier_' + Math.floor(100 + Math.random() * 900));
  /** Only sent to the server on join; never put in an invite link. */
  const [serverPassword, setServerPassword] = useState('');
  /** Why the last join was refused, shown in the lobby so the player retries
   *  with the right password instead of waiting on a match that will not start. */
  const [lobbyError, setLobbyError] = useState('');
  const [modalTeam, setModalTeam] = useState<'blue' | 'red'>('blue');
  const [serverUrl, setServerUrl] = useState<string | undefined>(undefined);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [copiedServer, setCopiedServer] = useState('');
  const [serverProbes, setServerProbes] = useState<ServerProbe[]>([]);
  const [savedFailures, setSavedFailures] = useState<SavedServerFailures>(() => readSavedServerFailures());
  const [showHiddenSaved, setShowHiddenSaved] = useState(false);
  /** The typed address when it is not one of the listed rows; asked directly so
   *  a pasted server shows its build (and player count) before Deploy. It has no
   *  row name: the address is the only label this probe needs. */
  const [typedProbe, setTypedProbe] = useState<Omit<ServerProbe, 'name'> | null>(null);
  const [probeRound, setProbeRound] = useState(0);
  const pageOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  // The server Connect & Deploy will use: this page's own origin unless an
  // address was typed. Drives which row in the list is highlighted.
  const typedAddress = customServerUrl.trim();
  const typedOrigin = typedAddress ? httpOriginOf(typedAddress) : '';
  const chosenOrigin = typedOrigin || pageOrigin;
  // Ask for a password only when the selected server reports one is needed. An
  // address that has not been probed might be private, so ask there too.
  const chosenProbe = serverProbes.find((probe) => probe.origin === chosenOrigin);
  const typedOriginIsListed = typedOrigin !== '' && serverProbes.some((probe) => probe.origin === typedOrigin);
  const passwordNeeded = chosenProbe
    ? chosenProbe.requiresPassword === true
    : typedProbe?.origin === chosenOrigin && typedProbe.state === 'online'
      ? typedProbe.requiresPassword === true
      : typedAddress.length > 0;
  // The build belongs to the selected server whether it came from the list or
  // was typed in; ask before Deploy, not after a join that arrives with
  // missing or extra fields.
  const versionProbe = chosenProbe ?? (typedProbe?.origin === chosenOrigin ? typedProbe : undefined);
  const chosenVersionMismatch = versionProbe?.state === 'online'
    && !!versionProbe.version && versionProbe.version !== GAME_VERSION;
  const hiddenSavedProbes = serverProbes.filter((probe) =>
    probe.saved && probe.state === 'offline' && isSavedServerHidden(savedFailures, probe.origin));
  const hiddenSavedOrigins = new Set(hiddenSavedProbes.map((probe) => probe.origin));
  const visibleServerProbes = showHiddenSaved
    ? serverProbes
    : serverProbes.filter((probe) => !hiddenSavedOrigins.has(probe.origin));
  const offlineSavedOrigins = serverProbes
    .filter((probe) => probe.saved && probe.state === 'offline')
    .map((probe) => probe.origin);
  /** A server owns this match: Online always dials one, Beta only when an
   *  address was given. The boot path waits for that connection and the
   *  scoreboard's rows are then the server's session tally, so both read this
   *  one value rather than each spelling the rule out again. */
  const serverBacked = gameMode === 'online' || (gameMode === 'beta' && !!serverUrl?.trim());

  // Auto-launch support for automated previewing and AI testing via URL query parameters (?mode=spectator, ?mode=bots, ?mode=online)
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const modeParam = params.get('mode');
      const teamParam = (params.get('team') === 'red' ? 'red' : 'blue') as 'red' | 'blue';
      const serverParam = params.get('server');
      if (serverParam) setServerUrl(serverParam);

      // `?spectate=1` starts any mode on the spectator camera, which is how a
      // harness watches an online firefight without pointer lock (the AI
      // tracking camera follows the action instead of a spawn).
      pendingSpectatorRef.current = modeParam === 'spectator' || params.get('spectate') === '1';
      if (modeParam === 'spectator') {
        setSelectedTeam(teamParam);
        setGameMode('multiplayer');
      } else if (modeParam === 'bots' || modeParam === 'multiplayer') {
        setSelectedTeam(teamParam);
        setGameMode('multiplayer');
      } else if (modeParam === 'online') {
        setSelectedTeam(teamParam);
        setGameMode('online');
      } else if (modeParam === 'sandbox' || modeParam === 'singleplayer') {
        setSelectedTeam(teamParam);
        setGameMode('singleplayer');
      } else if (modeParam === 'beta') {
        setSelectedTeam(teamParam);
        setGameMode('beta');
      } else if (modeParam === 'dev') {
        setSelectedTeam(teamParam);
        setGameMode('dev');
      }
    } catch {
      // Ignore URL parsing errors in restricted sandbox environments
    }
  }, []);

  // The saved list can change in another tab or after a join; refresh it when
  // the lobby opens and start with dead rows shown again until they fail again.
  useEffect(() => {
    if (!showMultiplayerModal) return;
    setSavedFailures(readSavedServerFailures());
    setShowHiddenSaved(false);
  }, [showMultiplayerModal]);

  // The lobby is a dialog, so Escape closes it like the settings panel does.
  useEffect(() => {
    if (!showMultiplayerModal) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setShowMultiplayerModal(false);
        setLobbyError('');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showMultiplayerModal]);

  useEffect(() => {
    const handleLockChange = () => {
      setIsPointerLocked(!!document.pointerLockElement);
    };
    document.addEventListener('pointerlockchange', handleLockChange);
    return () => document.removeEventListener('pointerlockchange', handleLockChange);
  }, []);

  // Server discovery: list this origin, the dev server beside it on the LAN,
  // every entry in public/servers.json and every server this player joined
  // before, then ask each one's /api/status
  // whether it is up. The probe is a CORS-enabled GET the server already
  // exposes, so a dead host shows as an offline row instead of a failed join.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    // The list belongs to an open lobby: a closed lobby must not leave row
    // states from the last visit on screen while the next probe is in flight.
    if (!showMultiplayerModal) {
      setServerProbes([]);
      return;
    }
    let cancelled = false;
    const here = window.location.origin;

    // public/servers.json is a plain array of { name, url }; a host without one
    // just has no advertised servers.
    const listed = async (): Promise<Array<{ name: string; origin: string }>> => {
      try {
        // Relative to the page, not the origin: a static host serves the client
        // from a subpath (GitHub Pages /repo/), where /servers.json is a 404.
        const url = new URL('servers.json', document.baseURI).href;
        const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(2500) });
        const entries = response.ok ? await response.json() : null;
        if (!Array.isArray(entries)) return [];
        return entries
          .filter((entry) => entry && typeof entry.url === 'string')
          .map((entry) => ({ name: String(entry.name ?? entry.url), origin: httpOriginOf(entry.url) }));
      } catch {
        return [];
      }
    };

    const discover = async () => {
      const devOrigin = devServerOrigin();
      // Named by role and port, because "This server" and "Private dev server"
      // are indistinguishable when both rows point at the same host. A page
      // served by the dev server itself is that private server, not a public one.
      const hereIsDev = devOrigin !== '' && devOrigin === here;
      const candidates: Array<{ name: string; origin: string; saved?: boolean }> = [
        { name: hereIsDev ? `Private dev server (${portOf(here)})` : `Public server (${portOf(here)})`, origin: here },
        ...(devOrigin && !hereIsDev ? [{ name: `Private dev server (${DEV_SERVER_PORT})`, origin: devOrigin }] : []),
        ...(await listed()),
        ...readSavedServers().map((origin) => ({ name: `Saved server (${portOf(origin)})`, origin, saved: true })),
      ];
      const seen = new Set<string>();
      const unique = candidates.filter((candidate) => {
        if (!candidate.origin || seen.has(candidate.origin)) return false;
        seen.add(candidate.origin);
        return true;
      });
      if (cancelled) return;
      setServerProbes(unique.map((candidate) => ({ ...candidate, state: 'checking' })));
      const probed = await Promise.all(unique.map(async (candidate) => ({ ...candidate, ...(await probeServer(candidate.origin)) })));
      if (cancelled) return;
      const saved = readSavedServers();
      let failures = readSavedServerFailures();
      for (const probe of probed) {
        if (probe.saved) failures = recordSavedServerProbe(failures, probe.origin, probe.state);
      }
      failures = pruneSavedServerFailures(failures, saved);
      writeSavedServerFailures(failures);
      setSavedFailures(failures);
      setServerProbes(probed);
    };

    void discover();
    return () => { cancelled = true; };
  }, [showMultiplayerModal, probeRound]);

  // A player count is only useful while it is fresh, so ask every listed
  // server again on a timer while the lobby stays open.
  useEffect(() => {
    if (!showMultiplayerModal) return;
    const timer = setInterval(() => setProbeRound((round) => round + 1), 20000);
    return () => clearInterval(timer);
  }, [showMultiplayerModal]);

  // An address that is not one of the listed rows is asked directly, with a
  // short debounce so a half-typed host does not fire a fetch per keypress. The
  // answer supplies the same build badge a listed row gets from its probe.
  useEffect(() => {
    if (!showMultiplayerModal) {
      setTypedProbe(null);
      return;
    }
    if (!typedOrigin || typedOrigin === pageOrigin || typedOriginIsListed) {
      setTypedProbe(null);
      return;
    }
    let cancelled = false;
    setTypedProbe({ origin: typedOrigin, state: 'checking' });
    // Depend on the origin and whether it is listed, not on the whole probe
    // list: a discovery refresh that only changes row states must not tear down
    // this timer and flash Checking again.
    const timer = setTimeout(async () => {
      const result = await probeServer(typedOrigin);
      if (!cancelled) setTypedProbe({ origin: typedOrigin, ...result });
    }, 350);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [showMultiplayerModal, typedOrigin, pageOrigin, typedOriginIsListed]);

  useEffect(() => {
    if (!canvasRef.current || gameRef.current || !gameMode) return;
    
    const canvas = canvasRef.current;
    
    // Ensure canvas has dimensions
    if (canvas.width === 0 || canvas.height === 0) {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
    }

    let cancelled = false;
    // Two frames let the loading screen paint before the synchronous Game
    // constructor runs. The timeout is a watchdog for hidden or throttled
    // tabs, not a progress stage.
    const nextPaint = () => new Promise<void>((resolve) => {
      let settled = false;
      const settle = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      requestAnimationFrame(() => requestAnimationFrame(settle));
      window.setTimeout(settle, 250);
    });

    const boot = async () => {
      try {
        setLoadError('');
        setLoadNotice('');
        // Same check for the paths that never pass through the lobby (`?server=`
        // links and saved addresses): an https page cannot open an http server.
        // The lobby is where the explanation is rendered, so hand it back with
        // the address still in the field rather than bouncing to the menu.
        const blockedAddress = httpAddressBlockReason(serverUrl, window.location.protocol);
        if (blockedAddress && (gameMode === 'online' || gameMode === 'beta')) {
          pendingSpectatorRef.current = false;
          setLobbyError(blockedAddress);
          if (serverUrl) setCustomServerUrl(serverUrl);
          setShowMultiplayerModal(true);
          setGameMode(null);
          return;
        }
        // The client builds its own terrain, so it has to know the arena size
        // before the Game constructor runs. Ask /api/status in parallel with
        // the engine download; a failed probe falls back to the default 640
        // and the init message reports the size for diagnosis.
        const mapSizeProbe = serverBacked
          ? probeServer(httpOriginOf(serverUrl ?? '') || window.location.origin)
          : Promise.resolve(null);

        await nextPaint();
        if (cancelled) return;

        // The deployment screen is on screen now; this is the point the engine
        // starts downloading. Until it resolves the player sees the mode's
        // loading screen rather than a blank menu waiting on the network.
        const { Game } = await import('./game/game');
        if (cancelled) return;

        const probedMapSize = (await mapSizeProbe)?.mapSize;
        if (cancelled) return;
        const game = new Game(canvas, gameMode, selectedTeam, serverUrl, playerName, serverPassword, probedMapSize, gameMode === 'dev' ? customSettingsRef.current : undefined);
        game.onStateChange = (state) => setGameState(state);
        // A refused join (wrong password, ban) ends the connection for good, so
        // waiting for it here would hold the player on DEPLOYING forever. Drop
        // back to the lobby with the reason and the selected server intact.
        game.onKicked = (reason) => {
          setGameMode(null);
          setStarted(false);
          setLoadError('');
          setLoadNotice('');
          setServerPassword('');
          setLobbyError(reason);
          setShowMultiplayerModal(true);
        };
        gameRef.current = game;
        // Graphics preferences live in the settings panel; read the stored
        // values here because this boot effect does not re-run when they change.
        game.setFogOfWar(readStoredSwitch(FOG_OF_WAR_SETTING_KEY, true));
        game.setSharpGraphics(readStoredSwitch(SHARP_GRAPHICS_SETTING_KEY, false));
        // start() renders the first frame synchronously, so readiness is tied
        // to the actual first frame rather than a simulated percentage.
        game.start();

        // Online play is server-authoritative: with nothing answering, the match
        // has no state and every build/mine/shoot is dropped. Wait for a real
        // connection while the client keeps retrying, and only if nothing
        // answers at all say so here rather than leaving the player on
        // DEPLOYING with no error and no way out.
        if (serverBacked) {
          const connected = await waitForServerConnection(game, {
            noticeMs: ONLINE_NOTICE_MS,
            giveUpMs: ONLINE_GIVE_UP_MS,
            isCancelled: () => cancelled,
            onNotice: () => {
              if (cancelled) return;
              setLoadNotice(
                'Still trying to reach the server — a cold host or a tunnel can take up to a minute. The match starts as soon as it answers.',
              );
            },
          });
          if (cancelled) return;
          setLoadNotice('');
          if (!connected) {
            const target = serverUrl?.trim() ? serverUrl.replace(/^wss?:\/\//, '') : window.location.host;
            console.warn(`No game server answered at ${target} within ${ONLINE_GIVE_UP_MS}ms`);
            gameRef.current = null;
            try {
              game.destroy();
            } catch (error) {
              console.error('Failed to shut down the unreachable match', error);
            }
            setLoadError(`No answer from the game server at ${target}. It may be offline, or the address may be wrong.`);
            return;
          }
        }

        if (pendingSpectatorRef.current) {
          game.toggleSpectator();
          pendingSpectatorRef.current = false;
        } else {
          game.requestPointerLock(canvas);
        }
        setStarted(true);
      } catch (error) {
        console.error('Failed to start the match', error);
        // The flag outlives a failed boot otherwise, and the next match opens
        // on the spectator camera instead of the spawn.
        pendingSpectatorRef.current = false;
        setLoadError('The match could not start. Try again or return to the menu.');
      }
    };
    void boot();
    
    return () => { 
      cancelled = true;
      const game = gameRef.current;
      gameRef.current = null;
      try {
        game?.destroy();
      } catch (error) {
        console.error('Failed to shut down the previous game', error);
      }
    };
  }, [gameMode, selectedTeam, serverUrl, playerName, serverPassword, bootAttempt]);

  const handleDeployMultiplayer = () => {
    const target = customServerUrl.trim() || undefined;
    // An https page cannot open a plain-http server; say why here, where the
    // address was typed, instead of letting the browser fail the TLS handshake
    // and dropping the player onto a loading screen with a bare error.
    const blockedAddress = httpAddressBlockReason(target, window.location.protocol);
    if (blockedAddress) {
      setLobbyError(blockedAddress);
      return;
    }
    if (target) rememberServer(target);
    setLobbyError('');
    setSelectedTeam(modalTeam);
    setServerUrl(target);
    setServerPassword(serverPassword.trim());
    setGameMode('online');
    setShowMultiplayerModal(false);
  };

  const forgetSavedServers = (origins: readonly string[]) => {
    if (origins.length === 0) return;
    forgetSavedServersInStorage(origins);
    const drop = new Set(origins);
    setSavedFailures((current) => {
      const next = { ...current };
      for (const origin of origins) delete next[origin];
      return next;
    });
    setServerProbes((current) => current.filter((probe) => !(probe.saved && drop.has(probe.origin))));
  };

  const retryLoad = () => setBootAttempt((attempt) => attempt + 1);

  const backToMenu = () => {
    setLoadError('');
    setLoadNotice('');
    setGameMode(null);
    pendingSpectatorRef.current = false;
  };

  /** A server the browser blocks cannot be selected from its row, so the row
   *  offers the address instead: pasted into a new tab it opens that server
   *  directly, and pasted into an https client it can be joined from there. */
  const copyServerAddress = (origin: string) => {
    try {
      navigator.clipboard.writeText(origin).then(() => {
        setCopiedServer(origin);
        setTimeout(() => setCopiedServer((current) => (current === origin ? '' : current)), 2500);
      }).catch((err) => console.error('Failed to copy server address', err));
    } catch (err) {
      console.error('Failed to copy server address', err);
    }
  };

  const copyInviteLink = (targetTeam?: 'red' | 'blue') => {
    try {
      const origin = window.location.origin;
      const pathname = window.location.pathname.replace(/\/$/, '');
      const team = targetTeam || (modalTeam === 'blue' ? 'red' : 'blue');
      let url = `${origin}${pathname}/?mode=online&team=${team}`;
      // `?mode=online&server=` links and saved addresses fill `serverUrl` but
      // leave the custom field empty; the friend needs that address too.
      const address = customServerUrl.trim() || serverUrl || '';
      if (address) {
        url += `&server=${encodeURIComponent(address)}`;
      }
      navigator.clipboard.writeText(url);
      setCopiedInvite(true);
      setTimeout(() => setCopiedInvite(false), 2500);
    } catch (err) {
      console.error('Failed to copy link', err);
    }
  };

  const handleCanvasClick = () => {
    if (canvasRef.current && gameRef.current && !document.pointerLockElement) {
      gameRef.current.requestPointerLock(canvasRef.current);
    }
  };

  const handleRightClick = (e: React.MouseEvent) => {
    e.preventDefault();
  };

  const equipmentNames: Record<string, string> = {
    rifle: '🎯 Rifle', smg: '💨 SMG', spade: '🪣 Spade', pickaxe: '⛏️ Pickaxe',
  };
  const equipmentKeys: Record<string, string> = {
    rifle: '1',
    smg: '2',
    spade: '3',
    pickaxe: '4',
  };
  // The bench's ammo row is the only place ammo is bought, so its two
  // conditions live here instead of being repeated through the markup.
  const ammoCost = gameState.ammoCost;
  // Gate on the session (`isOnline`, set by the game from the mode it actually
  // runs) rather than the entry mode: Beta with a server URL folds into online
  // play, and `gameMode === 'online'` hid the whole ammo row in that session —
  // there was no way to buy a magazine at all.
  const sessionOnline = !!gameState.isOnline;
  // Dev Mode runs the server's bench ammo and shell-pack economy offline, so
  // its HUD shows the pouch and the two Buy rows too. A Bot Match keeps
  // unlimited practice ammo and hides them.
  const ammoEconomy = sessionOnline || gameMode === 'dev';
  const canBuyAmmo = ammoEconomy && ammoCost !== null && gameState.workshopStock >= ammoCost;
  const canBuyShellPack = ammoEconomy
    && gameState.shellPacks < SHELL_PACK_LIMIT
    && gameState.workshopStock >= SHELL_PACK_COST;
  // The inventory readout is everything carried, but only mined natural blocks
  // can be banked: the free spawn/respawn stack is a build grant, so dying and
  // depositing it cannot refill team stock without mining.
  const carriedBlocks = gameState.inventory;
  // Dev Mode's spawn stack is bankable at the workshop (the sandbox funds the
  // shop without a mining trip); every other mode banks only mined blocks.
  const bankableBlocks = gameMode === 'dev' ? gameState.inventory : gameState.depositable;
  const depositAmount = Math.min(
    bankableBlocks,
    Math.max(0, gameState.workshopCapacity - gameState.workshopStock),
  );
  const depositCount = depositAmount < bankableBlocks
    ? `${depositAmount} of ${bankableBlocks}`
    : `${depositAmount}`;
  const depositPlural = depositAmount === bankableBlocks && depositAmount === 1 ? '' : 's';
  // The crate prompt names E only when E would actually move mined blocks.
  // Crates stay mined-only even in Dev Mode: the spawn stack is a workshop grant.
  const crateCanAcceptMined = gameState.depositable > 0
    && (gameState.crateStock ?? 0) < SUPPLY_CRATE_CAPACITY;
  // The HUD slot keys (5/6/7) that already hold a crafted blueprint, so the
  // bench prompt can name the keys that place them, not just the one that
  // opens the bench.
  const craftedSlotKeys = gameState.blueprints
    .map((blueprint, index) => (blueprint ? index + 5 : null))
    .filter((slot): slot is number => slot !== null);
  // The standard game's field systems (workshop, bench, jeeps, gun
  // emplacements) run in every mode except Free Sandbox. Only the started HUD
  // reads this, so it needs no separate "started" guard.
  const fieldSystems = gameMode !== 'singleplayer';

  // Keep the counter and latency choices for the next visit; private browsing
  // just skips both writes.
  useEffect(() => {
    try { localStorage.setItem(FPS_SETTING_KEY, showFps ? '1' : '0'); } catch { /* private browsing */ }
  }, [showFps]);
  useEffect(() => {
    try { localStorage.setItem(PING_SETTING_KEY, showPing ? '1' : '0'); } catch { /* private browsing */ }
  }, [showPing]);
  useEffect(() => {
    try { localStorage.setItem(FOG_OF_WAR_SETTING_KEY, fogOfWar ? '1' : '0'); } catch { /* private browsing */ }
    gameRef.current?.setFogOfWar(fogOfWar);
  }, [fogOfWar]);
  useEffect(() => {
    try { localStorage.setItem(SHARP_GRAPHICS_SETTING_KEY, sharpGraphics ? '1' : '0'); } catch { /* private browsing */ }
    gameRef.current?.setSharpGraphics(sharpGraphics);
  }, [sharpGraphics]);

  // Escape closes the settings panel the way it closes the bench menu.
  useEffect(() => {
    if (!settingsOpen) return;
    const close = (event: KeyboardEvent) => { if (event.code === 'Escape') setSettingsOpen(false); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [settingsOpen]);

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-black">
      <canvas ref={canvasRef} className="w-full h-full block" onClick={handleCanvasClick} onContextMenu={handleRightClick} />

      {!started && !gameMode && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/80 z-50">
          <div className="text-center max-w-3xl px-4">
            <h1 className="text-5xl font-bold text-white mb-1">🎮 Voxel FPS</h1>
            <div className="text-xs text-gray-500 font-mono mb-3">Version {GAME_VERSION}</div>
            <p className="text-lg text-gray-300 mb-1">Standard CTF — Red vs Blue</p>
            <p className="text-sm text-gray-400 mb-6">You are <span className="text-blue-400 font-bold">BLUE</span> team. Push to the <span className="text-red-400 font-bold">RED</span> flag!</p>
            <div className="flex flex-wrap gap-3 justify-center mb-6">
              <button
                onClick={() => setShowMultiplayerModal(true)}
                className="px-6 py-3.5 bg-gradient-to-r from-blue-600 to-indigo-600 text-white font-bold text-lg rounded-xl hover:from-blue-500 hover:to-indigo-500 transition-all shadow-lg shadow-blue-600/30 cursor-pointer flex items-center gap-2.5"
              >
                <Globe className="w-5 h-5" /> <span>Multiplayer (Choose Server & Team)</span>
              </button>
              <button
                onClick={() => setShowCustomSettings(true)}
                className="px-6 py-3.5 bg-gradient-to-r from-emerald-600 to-teal-600 text-white font-bold text-lg rounded-xl hover:from-emerald-500 hover:to-teal-500 transition-all shadow-lg shadow-emerald-600/30 cursor-pointer flex items-center gap-2.5"
                title="Offline 20v20 bot match — checks changes without a server, straight from this page"
              >
                <span>🧪</span> <span>Custom Match</span>
              </button>
              <button
                onClick={() => setEditorOpen(true)}
                className="px-5 py-3.5 bg-gradient-to-r from-fuchsia-600 to-pink-600 text-white font-bold rounded-xl hover:from-fuchsia-500 hover:to-pink-500 transition-all shadow-lg shadow-fuchsia-600/30 cursor-pointer flex items-center gap-2 text-base"
                title="Edit voxel graphics for structures, guns, vehicles and characters"
              >
                <span>🎨</span> <span>Model Editor</span>
              </button>
            </div>
            
            <p className="text-xs text-emerald-300/80 mb-2">
              💡 <b>Workshop, blueprints, jeeps and emplacements are the standard game now</b> — in bot matches and online alike.
            </p>
            <div className="mt-6 bg-gray-900/60 rounded-xl p-5 text-left max-w-xl mx-auto text-sm">
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <h4 className="text-[#00ff88] font-bold mb-2">Movement</h4>
                  <p className="text-gray-300">WASD - Move</p>
                  <p className="text-gray-300">Mouse - Look</p>
                  <p className="text-gray-300">Space - Jump</p>
                  <p className="text-gray-300">Shift - Sprint</p>
                  <p className="text-gray-300">Ctrl/C - Crouch</p>
                </div>
                <div>
                  <h4 className="text-[#00ff88] font-bold mb-2">Equipment</h4>
                  <p className="text-gray-300"><b>1</b> 🎯 Rifle (WW2 iron sights)</p>
                  <p className="text-gray-300"><b>2</b> 💨 SMG (WW2 iron sights)</p>
                  <p className="text-gray-300"><b>3</b> 🪣 Spade (dig 2 blocks)</p>
                  <p className="text-gray-300"><b>4</b> ⛏️ Pickaxe (harvest)</p>
                </div>
              </div>
              <div className="mt-3 pt-3 border-t border-gray-700">
                <p className="text-gray-300"><b>Left Click</b> — Shoot / Use tool</p>
                <p className="text-gray-300"><b>Right Click</b> — Toggle iron sights / Place block (instant)</p>                  <p className="text-gray-300"><b>R</b> — Reload weapon</p>
                  <p className="text-gray-300"><b>X</b> — Dismantle own build ({EMPLACEMENT_DISMANTLE_SECONDS}s) / scuttle own jeep</p>
                  <p className="text-gray-300"><b>M</b> — Mute / unmute audio</p>
                <p className="text-gray-300"><b>Mouse Wheel</b> — Switch equipment</p>
                <div className="mt-2 text-xs text-gray-400 space-y-1">
                  <p>🎯 1 headshot / 3 body shots to kill</p>
                  <p>🔫 Rifle: 10 rounds | SMG: 30 rounds (unlimited ammo)</p>
                  <p>🏃 Running + shooting = less accurate | 🧎 Crouching = more accurate</p>
                  <p>🏗️ <b>How to build:</b> Harvest blocks with pickaxe (4), press E at your workshop to bank them, then press B at the blueprint bench and craft a build into slot 5, 6 or 7. G builds a jeep at the workshop.</p>
                  <p>💥 All terrain is destroyable by gunfire (3 shots per voxel)</p>
                  <p>🧪 Singleplayer mode: No bots, test building & combat freely</p>
                  <p>🧪 Dev Mode: offline 20v20 bot match — the dev server's roster without a server, so it runs on GitHub Pages too</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {showCustomSettings && (
        <div className="absolute inset-0 z-[60] flex items-center justify-center bg-black/80 p-4">
          <div className="bg-gray-900 rounded-xl border border-gray-700 p-6 w-full max-w-2xl max-h-[85vh] overflow-y-auto">
            <h2 className="text-2xl font-bold text-white mb-4">🧪 Custom Match Settings</h2>
            <p className="text-sm text-gray-400 mb-4">Adjust every setting, then start the battle. Defaults match the old Dev Mode.</p>
            <div className="grid grid-cols-2 gap-4">
              {[
                ['botsPerTeam', 'Bots per team', 'number'],
                ['botHp', 'Bot HP', 'number'],
                ['roundMinutes', 'Round minutes', 'number'],
                ['respawnSeconds', 'Respawn seconds', 'number'],
                ['playerStartingBlocks', 'Player starting blocks', 'number'],
                ['botStartingBlocks', 'Bot starting blocks', 'number'],
                ['jeepTeamLimit', 'Jeep team limit', 'number'],
                ['tankTeamLimit', 'Tank team limit', 'number'],
                ['cannonTeamLimit', 'Cannon team limit', 'number'],
                ['mortarTeamLimit', 'Mortar team limit', 'number'],
                ['mgNestTeamLimit', 'MG nest team limit', 'number'],
                ['supplyCrateTeamLimit', 'Supply crate team limit', 'number'],
                ['spottingPostTeamLimit', 'Spotting post team limit', 'number'],
                ['ammoCacheTeamLimit', 'Ammo cache team limit', 'number'],
                ['devClockSpeed', 'Clock speed (1 or 60)', 'number'],
              ].map(([key, label]) => (
                <label key={key} className="flex flex-col gap-1">
                  <span className="text-xs text-gray-300">{label}</span>
                  <input
                    type="number"
                    value={(customSettings as any)[key]}
                    onChange={(e) => setCustomSettings((prev) => ({ ...prev, [key]: Number(e.target.value) }))}
                    className="bg-gray-800 border border-gray-600 rounded px-2 py-1 text-white text-sm"
                  />
                </label>
              ))}
              <label className="flex items-center gap-2 col-span-2">
                <input
                  type="checkbox"
                  checked={customSettings.betaRules}
                  onChange={(e) => setCustomSettings((prev) => ({ ...prev, betaRules: e.target.checked }))}
                />
                <span className="text-xs text-gray-300">Beta rules (cap 4, cannon 3, ammo cache, 50-block bots)</span>
              </label>
              <label className="flex flex-col gap-1 col-span-2">
                <span className="text-xs text-gray-300">Respawn blocks (null = same as spawn)</span>
                <input
                  type="number"
                  value={customSettings.respawnBlocks ?? ''}
                  onChange={(e) => setCustomSettings((prev) => ({ ...prev, respawnBlocks: e.target.value === '' ? null : Number(e.target.value) }))}
                  className="bg-gray-800 border border-gray-600 rounded px-2 py-1 text-white text-sm"
                />
              </label>
            </div>
            <div className="flex gap-3 mt-6 justify-end">
              <button
                onClick={() => setShowCustomSettings(false)}
                className="px-4 py-2 bg-gray-700 text-white rounded-lg hover:bg-gray-600"
              >
                Cancel
              </button>
              <button
                onClick={() => { setShowCustomSettings(false); setGameMode('dev'); }}
                className="px-4 py-2 bg-emerald-600 text-white rounded-lg hover:bg-emerald-500"
              >
                Start Battle
              </button>
            </div>
          </div>
        </div>
      )}

      {editorOpen && (
        <Suspense fallback={<div className="fixed inset-0 z-[200] flex items-center justify-center bg-slate-950/95 text-sm text-slate-300">Loading Model Editor…</div>}>
          <ModelEditor onClose={() => setEditorOpen(false)} />
        </Suspense>
      )}

      {!started && gameMode && (
        <div className="absolute inset-0 z-[70] flex items-center justify-center bg-gray-950/95 p-4">
          <div className="w-full max-w-lg">
            <div className="text-center mb-6">
              <div className="text-[11px] font-bold uppercase tracking-[0.3em] text-emerald-400 mb-2">Deploying</div>
              <h1 className="text-3xl font-black text-white">{MODE_LOADING[gameMode].name}</h1>
              <p className="text-sm text-gray-400 mt-1">{MODE_LOADING[gameMode].blurb}</p>
            </div>

            <div className="mb-2 text-xs font-semibold">
              <span className={loadError ? 'text-red-300' : 'text-gray-200'}>
                {loadError || 'Loading the arena — this can take a moment on slower devices.'}
              </span>
            </div>
            {loadNotice && !loadError && (
              <p className="mb-2 text-[11px] leading-relaxed text-amber-300/90">{loadNotice}</p>
            )}
            {!loadError && (
              <div
                className="relative h-3 overflow-hidden rounded-full border border-gray-700 bg-gray-800"
                role="progressbar"
                aria-label="Match loading"
                aria-busy
              >
                <div className="loading-bar-indeterminate absolute inset-y-0 left-0 w-1/3 rounded-full bg-gradient-to-r from-blue-500 via-emerald-400 to-[#00ff88]" />
              </div>
            )}

            {loadNotice && !loadError && (
              <button
                type="button"
                onClick={backToMenu}
                className="mt-3 inline-flex items-center gap-2 rounded-lg border border-gray-700 bg-gray-800 px-3 py-2 text-xs font-semibold text-gray-300 transition-colors hover:bg-gray-700 cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> Back to menu
              </button>
            )}

            {loadError && (
              <div className="mt-5 flex flex-col gap-3 sm:flex-row">
                <button
                  type="button"
                  onClick={retryLoad}
                  className="flex-1 rounded-xl bg-emerald-500 px-4 py-3 font-bold text-black transition-colors hover:bg-emerald-400 cursor-pointer"
                >
                  Try again
                </button>
                <button
                  type="button"
                  onClick={backToMenu}
                  className="flex-1 rounded-xl border border-gray-700 bg-gray-800 px-4 py-3 font-bold text-gray-200 transition-colors hover:bg-gray-700 cursor-pointer inline-flex items-center justify-center gap-2"
                >
                  <ArrowLeft className="w-4 h-4" /> Back to menu
                </button>
              </div>
            )}

            <div className="mt-6 rounded-2xl border border-gray-800 bg-gray-900/80 p-5">
              <div className="mb-3 flex items-center gap-2">
                <span className="text-base">💡</span>
                <h2 className="text-[11px] font-bold uppercase tracking-wider text-[#00ff88]">Field tips</h2>
              </div>
              <ul className="space-y-2 text-sm text-gray-300">
                {MODE_LOADING[gameMode].tips.map((tip) => (
                  <li key={tip} className="flex gap-2">
                    <span className="text-emerald-400">▸</span>
                    <span>{tip}</span>
                  </li>
                ))}
              </ul>
            </div>

            {!loadError && (
              <p className="mt-4 text-center text-[11px] text-gray-500">
                Click the game view after loading to lock your aim.
              </p>
            )}
          </div>
        </div>
      )}

      {/* Multiplayer lobby: server, callsign and team in one clean card. */}
      {showMultiplayerModal && (
        <div className="absolute inset-0 z-50 flex items-center justify-center bg-black/85 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Play Online"
            className="w-full max-w-md rounded-2xl border border-gray-800 bg-gray-900 p-5 text-left text-white shadow-2xl"
          >
            <div className="mb-4 flex items-start justify-between">
              <div>
                <h2 className="text-xl font-bold">Play Online</h2>
                <p className="mt-0.5 text-xs text-gray-500">Pick a server, callsign and team</p>
              </div>
              <button
                type="button"
                onClick={() => { setShowMultiplayerModal(false); setLobbyError(''); }}
                aria-label="Close"
                className="rounded-lg p-1.5 text-gray-500 transition-colors hover:bg-gray-800 hover:text-white cursor-pointer"
              >
                ✕
              </button>
            </div>

            {isGitHubPages && (
              <p className="mb-3 rounded-lg border border-amber-900/40 bg-amber-950/30 px-3 py-2 text-[11px] leading-relaxed text-amber-300/90">
                Static client: enter a server address to play online.
              </p>
            )}

            {lobbyError && (
              <p className="mb-3 rounded-lg border border-red-900/50 bg-red-950/40 px-3 py-2 text-[11px] leading-relaxed text-red-300">
                {lobbyError}
              </p>
            )}

            <div className="mb-1 flex items-center justify-between">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-500">
                Servers{' '}
                <span
                  title="Players now in the servers that answer"
                  className="ml-1 font-mono font-normal normal-case tracking-normal text-emerald-400"
                >
                  {serverProbes
                    .filter((probe) => probe.state === 'online' && probe.players !== undefined)
                    .reduce((sum, probe) => sum + (probe.players ?? 0), 0)} players
                </span>
                <span className="ml-1 font-normal normal-case tracking-normal text-gray-600">— your client is v{GAME_VERSION}</span>
              </span>
              <div className="flex items-center gap-1">
                {offlineSavedOrigins.length > 0 && (
                  <button
                    type="button"
                    onClick={() => forgetSavedServers(offlineSavedOrigins)}
                    title="Remove saved servers that are offline"
                    className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-red-300/80 transition-colors hover:bg-red-950/60 hover:text-red-200 cursor-pointer"
                  >
                    <Trash2 className="h-3 w-3" /> Forget offline ({offlineSavedOrigins.length})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setProbeRound((round) => round + 1)}
                  className="flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-gray-400 transition-colors hover:bg-gray-800 hover:text-white cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" /> Refresh
                </button>
              </div>
            </div>
            <div className="mb-2 max-h-44 space-y-1 overflow-y-auto">
              {visibleServerProbes.map((probe) => {
                const selected = probe.origin === chosenOrigin;
                const blocked = probe.state === 'blocked';
                return (
                  <div
                    key={probe.origin}
                    className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-xs transition-colors ${
                      selected ? 'border-blue-500/70 bg-blue-500/10' : 'border-transparent bg-gray-950/60 hover:bg-gray-800/60'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={blocked}
                      onClick={() => setCustomServerUrl(probe.origin === pageOrigin ? '' : probe.origin)}
                      title={blocked ? `This https page cannot reach ${probe.origin}` : probe.origin}
                      className={`flex min-w-0 flex-1 items-center gap-2 text-left ${blocked ? 'cursor-default opacity-60' : 'cursor-pointer'}`}
                    >
                      <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        probe.state === 'online' ? 'bg-emerald-400'
                          : probe.state === 'checking' ? 'bg-amber-400'
                          : blocked ? 'bg-amber-600' : 'bg-gray-600'
                      }`} />
                      <span className="min-w-0 flex-1 truncate">
                        <span className="font-medium text-gray-200">{probe.name}</span>
                        <span className="ml-2 font-mono text-[10px] text-gray-500">{probe.origin.replace(/^https?:\/\//, '')}</span>
                      </span>
                      <span className={`shrink-0 font-mono text-[10px] ${
                        probe.state === 'online' ? 'text-emerald-400'
                          : blocked ? 'text-amber-500/80' : 'text-gray-500'
                      }`}>
                        {probe.state === 'online'
                          ? probe.players !== undefined
                            ? `${probe.players}${probe.maxPlayers !== undefined ? `/${probe.maxPlayers}` : ''} players`
                            : 'online'
                          : probe.state === 'checking' ? '…' : blocked ? 'needs https' : 'offline'}
                      </span>
                      {probe.state === 'online' && (
                        <span
                          title={probe.version
                            ? probe.version === GAME_VERSION
                              ? `Server runs v${probe.version} — same version as your client`
                              : `Server runs v${probe.version}; your client is v${GAME_VERSION}`
                            : 'This server did not report a version'}
                          className={`shrink-0 rounded px-1 py-0.5 font-mono text-[9px] font-bold ${
                            probe.version === GAME_VERSION
                              ? 'bg-emerald-950/80 text-emerald-300'
                              : probe.version
                                ? 'bg-amber-950/80 text-amber-300'
                                : 'bg-gray-800 text-gray-400'
                          }`}
                        >
                          {probe.version ? `v${probe.version}` : 'v?'}
                        </span>
                      )}
                    </button>
                    {blocked && (
                      <button
                        type="button"
                        onClick={() => copyServerAddress(probe.origin)}
                        title={`Copy ${probe.origin}`}
                        aria-label="Copy server address"
                        className="shrink-0 rounded-md p-1 text-gray-400 transition-colors hover:bg-gray-700 hover:text-white cursor-pointer"
                      >
                        {copiedServer === probe.origin ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                      </button>
                    )}
                    {probe.saved && (
                      <button
                        type="button"
                        onClick={() => forgetSavedServers([probe.origin])}
                        title={`Remove saved server ${probe.origin}`}
                        aria-label={`Remove saved server ${probe.origin}`}
                        className="shrink-0 rounded-md p-1 text-gray-500 transition-colors hover:bg-red-950/60 hover:text-red-300 cursor-pointer"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
              {hiddenSavedProbes.length > 0 && (
                <p className="mt-1 flex items-center justify-between gap-2 px-1 text-[11px] text-gray-500">
                  <span>
                    {hiddenSavedProbes.length} dead saved server{hiddenSavedProbes.length === 1 ? '' : 's'} after {SAVED_SERVER_HIDE_AFTER} failed checks.
                  </span>
                  <button
                    type="button"
                    onClick={() => setShowHiddenSaved((show) => !show)}
                    className="shrink-0 rounded px-1.5 py-0.5 text-gray-400 transition-colors hover:bg-gray-800 hover:text-white cursor-pointer"
                  >
                    {showHiddenSaved ? 'Hide' : 'Show'}
                  </button>
                </p>
              )}
              {serverProbes.length === 0 && <p className="px-1 py-2 text-[11px] text-gray-500">Looking for servers…</p>}
            </div>
            <div className="mb-4">
              <input
                type="text"
                value={customServerUrl}
                onChange={(event) => setCustomServerUrl(event.target.value)}
                placeholder="Or enter an address — 192.168.1.24:3000"
                className="w-full rounded-lg border border-gray-800 bg-gray-950 px-3 py-2 font-mono text-xs text-white placeholder-gray-600 focus:border-blue-500 focus:outline-none"
              />
              {typedProbe && typedProbe.origin === chosenOrigin && (
                <p className={`mt-1 font-mono text-[10px] ${
                  typedProbe.state === 'online' ? 'text-emerald-400/90'
                    : typedProbe.state === 'checking' ? 'text-gray-500'
                    : typedProbe.state === 'blocked' ? 'text-amber-500/80' : 'text-gray-500'
                }`}>
                  {typedProbe.state === 'checking'
                    ? `Checking ${typedProbe.origin.replace(/^https?:\/\//, '')}…`
                    : typedProbe.state === 'online'
                      ? `${typedProbe.players ?? 0} on · v${typedProbe.version ?? '?'}`
                      : typedProbe.state === 'blocked'
                        ? 'needs https — this page cannot reach an http address'
                        : 'no answer from that address'}
                </p>
              )}
              {chosenVersionMismatch && (
                <p className="mt-2 rounded-lg border border-amber-900/40 bg-amber-950/30 px-3 py-2 text-[11px] leading-relaxed text-amber-300/90">
                  That server runs <b>v{versionProbe?.version}</b>; your client is <b>v{GAME_VERSION}</b>.
                  Update the older side so both match before joining.
                </p>
              )}
            </div>

            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-gray-500">Callsign</div>
            <div className="relative mb-3">
              <Crosshair className="absolute left-3 top-2.5 h-4 w-4 text-gray-500" />
              <input
                type="text"
                value={playerName}
                onChange={(e) => setPlayerName(e.target.value)}
                maxLength={18}
                placeholder="Soldier"
                className="w-full rounded-lg border border-gray-800 bg-gray-950 py-2 pl-9 pr-3 text-sm text-white placeholder-gray-600 focus:border-blue-500 focus:outline-none"
              />
            </div>

            {passwordNeeded && (
              <>
                <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-gray-500">Server password</div>
                <div className="relative mb-3">
                  <Lock className="absolute left-3 top-2.5 h-4 w-4 text-gray-500" />
                  <input
                    type="password"
                    value={serverPassword}
                    onChange={(e) => setServerPassword(e.target.value)}
                    maxLength={64}
                    placeholder="Required to join"
                    className="w-full rounded-lg border border-gray-800 bg-gray-950 py-2 pl-9 pr-3 text-sm text-white placeholder-gray-600 focus:border-blue-500 focus:outline-none"
                  />
                </div>
              </>
            )}

            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-gray-500">Team</div>
            <div className="mb-4 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setModalTeam('blue')}
                className={`flex items-center justify-between rounded-lg border px-3 py-2.5 text-sm font-bold transition-colors cursor-pointer ${
                  modalTeam === 'blue' ? 'border-blue-500 bg-blue-500/15 text-blue-300' : 'border-gray-800 bg-gray-950/60 text-gray-400 hover:text-gray-200'
                }`}
              >
                <span className="flex items-center gap-2"><Shield className="h-4 w-4" /> Blue</span>
                {modalTeam === 'blue' && <Check className="h-4 w-4" />}
              </button>
              <button
                type="button"
                onClick={() => setModalTeam('red')}
                className={`flex items-center justify-between rounded-lg border px-3 py-2.5 text-sm font-bold transition-colors cursor-pointer ${
                  modalTeam === 'red' ? 'border-red-500 bg-red-500/15 text-red-300' : 'border-gray-800 bg-gray-950/60 text-gray-400 hover:text-gray-200'
                }`}
              >
                <span className="flex items-center gap-2"><Shield className="h-4 w-4" /> Red</span>
                {modalTeam === 'red' && <Check className="h-4 w-4" />}
              </button>
            </div>

            <div className="mb-4 flex items-center justify-between rounded-lg border border-gray-800 bg-gray-950/60 px-3 py-2">
              <span className="flex items-center gap-1.5 text-[11px] text-gray-400">
                <Link2 className="h-3.5 w-3.5 text-indigo-400" /> Invite a friend
              </span>
              <button
                type="button"
                onClick={() => copyInviteLink(modalTeam === 'blue' ? 'red' : 'blue')}
                className="flex items-center gap-1.5 rounded-md border border-gray-700 bg-gray-800 px-2 py-1 text-[11px] font-medium text-gray-200 transition-colors hover:bg-gray-700 cursor-pointer"
              >
                {copiedInvite ? <><Check className="h-3 w-3 text-emerald-400" /> Copied</> : <><Copy className="h-3 w-3" /> Copy link</>}
              </button>
            </div>

            <div className="flex items-center justify-between border-t border-gray-800 pt-4">
              <button
                type="button"
                onClick={() => { setShowMultiplayerModal(false); setLobbyError(''); }}
                className="flex items-center gap-1.5 rounded-lg px-2 py-2 text-xs font-medium text-gray-400 transition-colors hover:text-white cursor-pointer"
              >
                <ArrowLeft className="h-3.5 w-3.5" /> Back
              </button>
              <button
                type="button"
                onClick={handleDeployMultiplayer}
                className="flex items-center gap-2 rounded-lg bg-blue-600 px-5 py-2 text-sm font-bold text-white transition-colors hover:bg-blue-500 cursor-pointer"
              >
                <Play className="h-4 w-4 fill-white" /> Deploy
              </button>
            </div>
          </div>
        </div>
      )}

      {started && (
        <>
          {/* Settings & status (top right): display, audio and the key map, plus
              the optional FPS counter. Kept in its own corner so the audio and
              spectator controls on the left stay where regulars expect them. */}
          <div className="absolute top-4 right-4 z-40 flex flex-col items-end gap-2">
            <div className="flex items-center gap-2">
              {showPing && serverBacked && gameState.isNetworkConnected && gameState.pingMs > 0 && (
                <div
                  className={`bg-gray-900/90 backdrop-blur-md px-2.5 py-2 rounded-xl border shadow-lg font-mono text-[11px] font-bold ${
                    gameState.pingMs < 80
                      ? 'text-emerald-300 border-emerald-700/60'
                      : gameState.pingMs < 150
                        ? 'text-amber-300 border-amber-700/60'
                        : 'text-red-300 border-red-700/60'
                  }`}
                  title="Round-trip latency to the server"
                >
                  <span className="text-gray-500">PING</span> {gameState.pingMs} ms
                </div>
              )}
              {showFps && <FpsBadge />}
              <button
                type="button"
                onClick={() => gameRef.current?.toggleHelp()}
                className={`px-2.5 py-2 rounded-xl border shadow-lg transition-colors cursor-pointer flex items-center gap-1.5 text-xs font-bold ${
                  gameState.helpOpen
                    ? 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-400'
                    : 'bg-gray-900/90 hover:bg-gray-800 text-gray-300 border-gray-700'
                }`}
                title="How this game works (F1)"
                aria-label="How this game works"
                aria-expanded={gameState.helpOpen}
              >
                <HelpCircle className="w-4 h-4" />
                <span className="hidden sm:inline">Help</span>
              </button>
              <button
                type="button"
                onClick={() => setSettingsOpen((open) => !open)}
                className={`px-2.5 py-2 rounded-xl border shadow-lg transition-colors cursor-pointer flex items-center gap-1.5 text-xs font-bold ${
                  settingsOpen
                    ? 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-400'
                    : 'bg-gray-900/90 hover:bg-gray-800 text-gray-300 border-gray-700'
                }`}
                title="Settings, audio and key bindings"
                aria-label="Settings, audio and key bindings"
                aria-expanded={settingsOpen}
              >
                <Settings className="w-4 h-4" />
                <span className="hidden sm:inline">Settings</span>
              </button>
            </div>

            {/* Server status belongs to this column, not to its own absolute
                corner: at top-14 it sat on top of the buttons in an online
                match. Flowing it under them keeps the corner collision-free at
                any size. */}
            {serverBacked && (
              <div className="flex items-center gap-2.5 rounded-xl border border-purple-500/50 bg-gray-900/90 px-3 py-1.5 text-xs text-white shadow-xl backdrop-blur-md [@media(max-width:639px)]:hidden">
                <span className={`h-2 w-2 rounded-full ${gameState.isNetworkConnected ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`}></span>
                <span className="font-semibold">
                  {gameState.isNetworkConnected ? `Live: ${gameState.connectedPlayersCount || 1}` : 'Connecting...'}
                </span>
                {gameState.transportName && (
                  <span className="rounded bg-gray-800 px-1.5 py-0.5 font-mono text-[10px] font-bold text-purple-300">
                    {gameState.transportName}
                  </span>
                )}
                <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${selectedTeam === 'blue' ? 'border border-blue-800 bg-blue-950 text-blue-300' : 'border border-red-800 bg-red-950 text-red-300'}`}>
                  {selectedTeam}
                </span>
              </div>
            )}
            {settingsOpen && (
              <div
                className="w-80 max-h-[75vh] overflow-y-auto rounded-2xl border border-gray-700 bg-gray-950/95 backdrop-blur-md shadow-2xl p-4 text-gray-200"
                role="dialog"
                aria-label="Settings and key bindings"
              >
                <button
                  type="button"
                  role="switch"
                  aria-checked={fogOfWar}
                  title="Distance haze that hides far terrain. Off shows the full map."
                  onClick={() => setFogOfWar((on) => !on)}
                  className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg bg-gray-900 px-3 py-2 text-left hover:bg-gray-800/80"
                >
                  <span className="flex flex-col">
                    <span className="text-sm text-white">Fog of war</span>
                    <span className="text-[10px] text-gray-500">Distance haze. Off shows the full map</span>
                  </span>
                  <span
                    aria-hidden="true"
                    className={`relative h-5 w-10 shrink-0 rounded-full transition-colors ${fogOfWar ? 'bg-emerald-500' : 'bg-gray-700'}`}
                  >
                    <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${fogOfWar ? 'left-5' : 'left-0.5'}`} />
                  </span>
                </button>

                <button
                  type="button"
                  role="switch"
                  aria-checked={sharpGraphics}
                  title="Full resolution and full view. Turns automatic quality scaling off, so weak GPUs run slower."
                  onClick={() => setSharpGraphics((on) => !on)}
                  className="mt-2 flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg bg-gray-900 px-3 py-2 text-left hover:bg-gray-800/80"
                >
                  <span className="flex flex-col">
                    <span className="text-sm text-white">Sharp graphics</span>
                    <span className="text-[10px] text-gray-500">Full resolution and view. Slower on weak GPUs</span>
                  </span>
                  <span
                    aria-hidden="true"
                    className={`relative h-5 w-10 shrink-0 rounded-full transition-colors ${sharpGraphics ? 'bg-emerald-500' : 'bg-gray-700'}`}
                  >
                    <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${sharpGraphics ? 'left-5' : 'left-0.5'}`} />
                  </span>
                </button>

                <button
                  type="button"
                  role="switch"
                  aria-checked={showFps}
                  onClick={() => setShowFps((on) => !on)}
                  className="mt-2 flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg bg-gray-900 px-3 py-2 text-left hover:bg-gray-800/80"
                >
                  <span className="text-sm text-white">Show FPS</span>
                  <span
                    aria-hidden="true"
                    className={`relative h-5 w-10 shrink-0 rounded-full transition-colors ${showFps ? 'bg-emerald-500' : 'bg-gray-700'}`}
                  >
                    <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${showFps ? 'left-5' : 'left-0.5'}`} />
                  </span>
                </button>

                {serverBacked && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={showPing}
                    title="Round-trip latency in Online and Beta server matches"
                    onClick={() => setShowPing((on) => !on)}
                    className="mt-2 flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg bg-gray-900 px-3 py-2 text-left hover:bg-gray-800/80"
                  >
                    <span className="flex flex-col">
                      <span className="text-sm text-white">Show ping</span>
                      <span className="text-[10px] text-gray-500">Server matches only</span>
                    </span>
                    <span
                      aria-hidden="true"
                      className={`relative h-5 w-10 shrink-0 rounded-full transition-colors ${showPing ? 'bg-emerald-500' : 'bg-gray-700'}`}
                    >
                      <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${showPing ? 'left-5' : 'left-0.5'}`} />
                    </span>
                  </button>
                )}

                {/* Audio: the same shared control the HUD bar renders. */}
                <AudioControl
                  muted={gameState.audioMuted}
                  volume={gameState.audioVolume}
                  onToggleMute={() => gameRef.current?.sounds.toggleMuted()}
                  onVolumeChange={(value) => gameRef.current?.sounds.setVolume(value)}
                  className="mt-2 rounded-lg bg-gray-900 px-3 py-2"
                  sliderClassName="min-w-0 flex-1"
                />

                {/* The keys the HUD does not already prompt, as a field manual. */}
                {KEY_BINDINGS.map(({ group, rows }) => (
                  <section key={group} className="mt-3">
                    <h3 className="mb-1 text-[10px] font-bold uppercase tracking-[0.2em] text-emerald-400">{group}</h3>
                    <dl className="grid grid-cols-[5.5rem_1fr] gap-x-2 text-[11px] leading-4">
                      {rows.map(([keys, action]) => (
                        <div key={keys} className="contents">
                          <dt className="font-mono font-bold text-gray-100">{keys}</dt>
                          <dd className="text-gray-400">{action}</dd>
                        </div>
                      ))}
                    </dl>
                  </section>
                ))}
              </div>
            )}
          </div>

          {/* Quick Preview & Spectator Toolbar (Top Left) */}
          <div className="absolute top-4 left-4 z-40 flex items-center gap-2">
            {!isPointerLocked && !gameState.isSpectating && (
              <div 
                onClick={handleCanvasClick}
                className="hidden lg:flex bg-gray-900/90 backdrop-blur-md px-3.5 py-2 rounded-xl border border-gray-700 text-xs text-gray-300 items-center gap-2 whitespace-nowrap cursor-pointer hover:bg-gray-800 transition-colors shadow-lg"
                title="Click anywhere to lock pointer aim"
              >
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                <span><b>Click Canvas</b> to Lock Aim</span>
                <span className="hidden text-gray-500 sm:inline">|</span>
                <span className="hidden text-gray-400 sm:inline">Drag/Arrows to turn</span>
              </div>
            )}
            
            <button
              onClick={() => gameRef.current?.toggleSpectator()}
              className={`px-3 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-1.5 shadow-lg cursor-pointer ${
                gameState.isSpectating
                  ? 'bg-indigo-600 hover:bg-indigo-500 text-white ring-2 ring-indigo-400'
                  : 'bg-gray-900/80 hover:bg-gray-800 text-gray-300 border border-gray-700'
              }`}
            >
              <span>🎥</span>
              <span>{gameState.isSpectating ? 'Exit Spectator (P)' : 'Spectate AI (P)'}</span>
            </button>

            {/* Master audio: mute toggle + volume slider (mirrors the M key) */}
            <AudioControl
              muted={gameState.audioMuted}
              volume={gameState.audioVolume}
              onToggleMute={() => gameRef.current?.sounds.toggleMuted()}
              onVolumeChange={(value) => gameRef.current?.sounds.setVolume(value)}
              className="hidden md:flex bg-gray-900/90 backdrop-blur-md pl-2 pr-3 py-1.5 rounded-xl border border-gray-700 shadow-lg"
            />

            {serverBacked && (
              <div className="bg-gray-900/90 backdrop-blur-md px-3 py-2 rounded-xl border border-emerald-500/40 text-xs text-gray-300 flex items-center gap-2 shadow-lg">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                <span className="text-emerald-400 font-bold">ONLINE</span>
                <button
                  type="button"
                  onClick={() => copyInviteLink(selectedTeam === 'blue' ? 'red' : 'blue')}
                  className="px-2 py-0.5 bg-emerald-950/80 hover:bg-emerald-900 text-emerald-300 border border-emerald-700/50 rounded flex items-center gap-1 cursor-pointer transition-colors text-[11px] font-medium"
                  title="Copy Opponent Join Link to share with a friend"
                >
                  <Copy className="w-3 h-3" />
                  <span>{copiedInvite ? 'Copied!' : 'Invite Friend'}</span>
                </button>
              </div>
            )}
          </div>

          {/* Spectator Mode Active Banner & Controls */}
          {gameState.isSpectating && (
            <div className="absolute top-16 left-1/2 -translate-x-1/2 z-30 flex flex-col items-center gap-2 pointer-events-auto">
              <div className="bg-indigo-950/90 border border-indigo-500/60 backdrop-blur-md px-4 py-2 rounded-2xl shadow-2xl flex items-center gap-3 text-xs text-indigo-100">
                <span className="w-2.5 h-2.5 rounded-full bg-indigo-400 animate-ping"></span>
                <span className="font-bold tracking-wide uppercase text-indigo-300">
                  {gameState.spectatorMode === 'free' ? '🦅 Free-Fly Drone Cam' : '🎯 Action Combat Cam'}
                </span>
                <span className="text-gray-500">|</span>
                <button
                  onClick={() => gameRef.current?.cycleSpectatorMode()}
                  className="px-2.5 py-1 bg-indigo-700/80 hover:bg-indigo-600 text-white rounded-lg font-semibold transition-colors cursor-pointer flex items-center gap-1"
                  title="Switch between Action Tracking and Free-Fly Drone Cam (C)"
                >
                  <span>🔄 Switch Mode (C)</span>
                </button>
                <button
                  onClick={() => gameRef.current?.toggleSpectator()}
                  className="px-2.5 py-1 bg-gray-800/80 hover:bg-gray-700 text-gray-200 rounded-lg font-semibold transition-colors cursor-pointer"
                  title="Return to Player (P)"
                >
                  Exit (P)
                </button>
              </div>

              {gameState.spectatorMode === 'action' && gameState.spectatorTrackedName && (
                <div className="bg-black/80 border border-indigo-500/40 backdrop-blur-md px-4 py-1.5 rounded-xl text-xs text-yellow-300 font-medium shadow-lg flex items-center gap-2">
                  <span>🔭 Focusing:</span>
                  <span className="text-white font-bold">{gameState.spectatorTrackedName}</span>
                </div>
              )}

              {gameState.spectatorMode === 'free' && (
                <div className="bg-black/85 border border-indigo-500/40 backdrop-blur-md px-4 py-1.5 rounded-xl text-[11px] text-gray-200 flex flex-wrap items-center justify-center gap-2.5 shadow-xl">
                  <span>🎮 <b>WASD / Arrows:</b> Fly & Pan</span>
                  <span className="text-gray-600">•</span>
                  <span><b>Space / E:</b> Up</span>
                  <span className="text-gray-600">•</span>
                  <span><b>Q / Shift:</b> Down</span>
                  <span className="text-gray-600">•</span>
                  <span><b>Shift:</b> Turbo</span>
                  <span className="text-gray-600">•</span>
                  <span><b>Drag / Lock:</b> Look</span>
                  <span className="text-gray-600">•</span>
                  <span><b>Wheel:</b> Speed</span>
                </div>
              )}
            </div>
          )}

          {/* Scoreboard - only in multiplayer. It sits below the top-left
              toolbar row: at top-4 the volume control and the DEV MODE badge
              overlapped the score card and clipped its team labels. */}
          {fieldSystems && (
            <div className="absolute top-[3.75rem] left-1/2 -translate-x-1/2 z-10">
              <div className="flex flex-col items-center gap-1">
                {gameMode === 'dev' && (
                  <div
                    className="bg-emerald-900/80 rounded-lg px-2.5 py-0.5 border border-emerald-600 shadow"
                    title="N hands the round over now (end the live round, or start the next one during the intermission). K runs the live round clock at 60× and back; the intermission stays real time."
                  >
                    <span className="text-emerald-200 font-bold text-[10px]">🧪 DEV MODE — 20v20 BOTS · N HAND-OFF · K 60×</span>
                  </div>
                )}
                {/* Round clock: from the server online, from the local match
                    clock offline, so both show rounds where they happen. */}
                {gameState.roundsEnabled && (
                  <div
                    className="flex items-center gap-2 px-2.5 py-0.5 bg-gray-900/90 rounded-lg border border-gray-700 text-[10px] font-semibold"
                    title="Round clock and rounds won this session"
                  >
                    <span className="text-gray-300">ROUND {gameState.roundNumber}</span>
                    <span className="text-gray-600">|</span>
                    {gameState.roundPhase === 'live' ? (
                      <span className={`font-mono ${gameState.roundTimeLeft < 300 ? 'text-red-400' : 'text-gray-100'}`}>
                        {formatRoundClock(gameState.roundTimeLeft)}
                      </span>
                    ) : (
                      <span className="font-mono text-amber-300">
                        INTERMISSION {formatRoundClock(gameState.roundIntermission)}
                      </span>
                    )}
                    <span className="text-gray-600">|</span>
                    <span className="text-blue-300">BLUE {gameState.roundWins.blue}</span>
                    <span className="text-gray-500">–</span>
                    <span className="text-red-300">{gameState.roundWins.red} RED</span>
                    {/* The winner banner needs more width than a narrow window
                        leaves for the centre band, so below lg the clock line
                        carries the result instead of the stack growing wider. */}
                    {gameState.roundWinner && (
                      <span className="text-amber-300 lg:hidden">
                        · {gameState.roundWinner === 'draw' ? 'DRAW' : `${gameState.roundWinner.toUpperCase()} WINS`}
                      </span>
                    )}
                  </div>
                )}
                {/* Round result: it stays up for the whole intermission — the
                    clock above is its countdown — and the next live round
                    clears it. Nothing else writes over it, unlike the center
                    message, which the next kill replaces. The clause after it
                    names the tiebreak that decided the round, so a 0-capture
                    result explains itself instead of looking arbitrary. */}
                {gameState.roundsEnabled && gameState.roundWinner && (
                  <div className="flex items-baseline gap-2 px-3 py-1 rounded-lg border border-amber-400 bg-amber-950/90 text-amber-100 shadow-lg [@media(max-width:1023px)]:hidden">
                    <span className="text-xs font-black uppercase tracking-[0.15em]">
                      {gameState.roundWinner === 'draw'
                        ? 'ROUND DRAWN'
                        : `${gameState.roundWinner.toUpperCase()} WINS THE ROUND`}
                    </span>
                    {gameState.roundWinnerNote && (
                      <span className="text-[10px] font-semibold text-amber-200/90">· {gameState.roundWinnerNote}</span>
                    )}
                    <span className="font-mono text-[10px] font-bold text-amber-300/90">
                      BLUE {gameState.blueCaptures} – {gameState.redCaptures} RED
                    </span>
                  </div>
                )}
                {gameMode === 'beta' && (
                  <div className="px-2 py-0.5 rounded bg-amber-500 text-black text-[10px] font-bold tracking-widest shadow">
                    🧪 BETA DEV — trying unreleased changes
                  </div>
                )}
                {/* Kills and flags: one compact strip, small enough to sit at
                    the top edge without covering the play area, and short
                    enough that it stays clear of the left toolbar and the
                    right-hand column at every width. */}
                <div
                  className="flex items-stretch overflow-hidden rounded-lg border border-gray-700 bg-gray-900/90 shadow-sm"
                  title="Kills and flag captures, blue and red"
                >
                  <div className="flex items-center gap-2 bg-blue-900/40 px-2.5 py-1">
                    <span className="hidden text-[9px] font-bold uppercase tracking-wider text-blue-300 sm:inline">BLUE</span>
                    <div className="flex flex-col items-center leading-none">
                      <span className="text-[9px] uppercase tracking-wide text-gray-400">Kills</span>
                      <span className="text-base font-bold text-white">{gameState.blueKills}</span>
                    </div>
                    <div className="flex flex-col items-center leading-none">
                      <span className="text-[9px] uppercase tracking-wide text-gray-400">Flags</span>
                      <span className="text-base font-bold text-yellow-400">{gameState.blueCaptures}</span>
                    </div>
                  </div>
                  <div className="flex items-center px-1.5 text-[9px] font-bold uppercase text-gray-500">vs</div>
                  <div className="flex items-center gap-2 bg-red-900/40 px-2.5 py-1">
                    <div className="flex flex-col items-center leading-none">
                      <span className="text-[9px] uppercase tracking-wide text-gray-400">Kills</span>
                      <span className="text-base font-bold text-white">{gameState.redKills}</span>
                    </div>
                    <div className="flex flex-col items-center leading-none">
                      <span className="text-[9px] uppercase tracking-wide text-gray-400">Flags</span>
                      <span className="text-base font-bold text-yellow-400">{gameState.redCaptures}</span>
                    </div>
                    <span className="hidden text-[9px] font-bold uppercase tracking-wider text-red-300 sm:inline">RED</span>
                  </div>
                </div>

                {/* Tactical Flag Status Badges */}
                <div className="flex items-center gap-2 [@media(max-width:1023px)]:hidden">
                  <div className={`px-2 py-0.5 rounded text-[10px] font-semibold flex items-center gap-1 border shadow-sm ${
                    gameState.blueFlagStatus === 'captured' ? 'bg-purple-950/80 text-purple-300 border-purple-500 animate-pulse' :
                    gameState.blueFlagStatus === 'carried' ? 'bg-amber-950/80 text-amber-300 border-amber-500' :
                    gameState.blueFlagStatus === 'dropped' ? 'bg-red-950/80 text-red-300 border-red-500 animate-pulse' :
                    'bg-blue-950/70 text-blue-300 border-blue-600/50'
                  }`}>
                    <span>🔵 Blue Flag:</span>
                    <span>
                      {gameState.blueFlagStatus === 'captured' ? `✨ Captured! (Respawn in ${Math.ceil(gameState.blueFlagTimer || 0)}s)` :
                       gameState.blueFlagStatus === 'carried' ? '🏃 Taken by Enemy!' :
                       gameState.blueFlagStatus === 'dropped' ? (gameState.blueFlagTimer ? `⚠️ Dropped (${Math.ceil(gameState.blueFlagTimer)}s)` : '⚠️ Dropped') :
                       '🛡️ At Base'}
                    </span>
                  </div>
                  <div className={`px-2 py-0.5 rounded text-[10px] font-semibold flex items-center gap-1 border shadow-sm ${
                    gameState.redFlagStatus === 'captured' ? 'bg-purple-950/80 text-purple-300 border-purple-500 animate-pulse' :
                    gameState.redFlagStatus === 'carried' ? 'bg-amber-950/80 text-amber-300 border-amber-500' :
                    gameState.redFlagStatus === 'dropped' ? 'bg-red-950/80 text-red-300 border-red-500 animate-pulse' :
                    'bg-red-950/70 text-red-300 border-red-600/50'
                  }`}>
                    <span>🔴 Red Flag:</span>
                    <span>
                      {gameState.redFlagStatus === 'captured' ? `✨ Captured! (Respawn in ${Math.ceil(gameState.redFlagTimer || 0)}s)` :
                       gameState.redFlagStatus === 'carried' ? '🏃 Taken by Enemy!' :
                       gameState.redFlagStatus === 'dropped' ? (gameState.redFlagTimer ? `⚠️ Dropped (${Math.ceil(gameState.redFlagTimer)}s)` : '⚠️ Dropped') :
                       '🛡️ At Base'}
                    </span>
                  </div>
                </div>
                
                {/* Flag carrier indicator */}
                {gameState.flagCarrierName && (
                  <div className="bg-yellow-900/90 px-3 py-1 rounded-lg border border-yellow-500 animate-pulse [@media(max-width:1023px)]:hidden">
                    <span className="text-yellow-300 font-bold text-xs">
                      🚩 Flag Carrier: {gameState.flagCarrierName}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Tactical Radio Comms Feed */}
          {gameState.radioLog && gameState.radioLog.length > 0 && (
            <div className="absolute top-20 left-8 z-10 max-w-xs pointer-events-none flex flex-col gap-1.5">
              <div className="text-[10px] uppercase font-mono tracking-wider text-gray-400 font-bold flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                <span>TACTICAL RADIO COMMS</span>
              </div>
              {gameState.radioLog.slice(-4).map((msg) => (
                <div
                  key={msg.id}
                  className={`px-2.5 py-1 rounded-lg text-xs backdrop-blur-md border flex flex-col transition-all ${
                    msg.team === 'blue'
                      ? 'bg-blue-950/80 text-blue-100 border-blue-600/40 shadow-sm'
                      : 'bg-red-950/80 text-red-100 border-red-600/40 shadow-sm'
                  }`}
                >
                  <div className="flex items-center justify-between text-[10px] font-bold opacity-90">
                    <span className={msg.team === 'blue' ? 'text-blue-300' : 'text-red-300'}>
                      [{msg.team.toUpperCase()}] {msg.sender}
                    </span>
                  </div>
                  <span className="text-gray-200 text-[11px] font-medium leading-snug">{msg.text}</span>
                </div>
              ))}
            </div>
          )}
          
          {/* Singleplayer mode indicator (no scoreboard in this mode, so it
              keeps its own row and clears the top-left toolbar) */}
          {gameMode === 'singleplayer' && (
            <div className="absolute top-16 left-1/2 -translate-x-1/2 z-10">
              <div className="bg-blue-900/80 rounded-xl px-6 py-2 border-2 border-blue-600">
                <span className="text-blue-200 font-bold text-sm">🧪 SINGLEPLAYER MODE</span>
              </div>
            </div>
          )}

          {/* First-person gameplay HUD (hidden during spectator mode) */}
          {!gameState.isSpectating && (
            <>
              {/* Killfeed: who killed whom, with the weapon used */}
              {gameState.killfeed && gameState.killfeed.length > 0 && (
                <div className="absolute top-24 right-4 z-10 flex flex-col items-end gap-1 pointer-events-none">
                  {gameState.killfeed.slice(-5).map((entry) => (
                    <div
                      key={entry.id}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold backdrop-blur-md border flex items-center gap-1.5 shadow-lg ${
                        entry.killerId === gameState.localPlayerId || entry.victimId === gameState.localPlayerId
                          ? 'bg-gray-900/95 border-white/40'
                          : 'bg-gray-900/80 border-gray-700'
                      }`}
                    >
                      <span className={entry.killerTeam === 'blue' ? 'text-blue-300' : entry.killerTeam === 'red' ? 'text-red-300' : 'text-gray-300'}>
                        {entry.killerName}
                      </span>
                      <span className="text-gray-500 text-[10px] uppercase tracking-wide">
                        {entry.weapon}
                        {entry.isHeadshot ? ' · HS' : ''}
                      </span>
                      <span className="text-gray-300">☠</span>
                      <span className={entry.victimTeam === 'blue' ? 'text-blue-300' : entry.victimTeam === 'red' ? 'text-red-300' : 'text-gray-300'}>
                        {entry.victimName}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* Damage direction: an arc on a ring around the crosshair */}
              {gameState.damageIndicators && gameState.damageIndicators.map((deg, i) => (
                <div key={i} className="absolute inset-0 pointer-events-none z-20 flex items-center justify-center">
                  <div
                    className="w-16 h-1.5 rounded-full bg-red-500 shadow-[0_0_14px_3px_rgba(239,68,68,0.55)]"
                    style={{ transform: `rotate(${deg}deg) translateY(-130px)` }}
                  />
                </div>
              ))}

              {/* Spotting post contacts: enemies inside a friendly post's radius */}
              {gameState.spotContacts && gameState.spotContacts.map((contact) => (
                <div
                  key={contact.id}
                  className="absolute z-10 pointer-events-none -translate-x-1/2 -translate-y-1/2"
                  style={{ left: `${contact.xPct}%`, top: `${contact.yPct}%` }}
                >
                  <div className="flex flex-col items-center">
                    <span
                      className={contact.team === 'red'
                        ? 'text-red-400 text-xl leading-none drop-shadow-[0_0_6px_rgba(239,68,68,0.8)]'
                        : 'text-blue-300 text-xl leading-none drop-shadow-[0_0_6px_rgba(96,165,250,0.8)]'}
                    >
                      ◈
                    </span>
                    <span className="mt-0.5 text-[10px] font-bold text-white bg-black/60 px-1 rounded">
                      {contact.distance}m
                    </span>
                  </div>
                </div>
              ))}

              {/* Health and workshop share one bottom-left stack. They used to
                  claim bottom-8/left-8 independently, so the workshop panel
                  covered the health bar on narrow screens. */}
              <div className="absolute bottom-8 left-8 z-10 flex flex-col items-start gap-2">
                {/* Below 640 px the centre prompt column is hidden. This card
                    rides the always-on bottom-left stack, so the workshop panel
                    cannot cover it. */}
                {fieldSystems && gameState.vehicleKind === 'tank' && (
                  <div className="w-64 max-w-[calc(100vw-4rem)] rounded-xl border border-amber-500/50 bg-gray-900/95 px-3 py-1.5 text-center text-xs text-white [@media(min-width:640px)]:hidden">
                    TANK {Math.ceil(gameState.jeepHp)}/{TANK_MAX_HP} HP · {gameState.vehicleRole === 'driver'
                      ? `CANNON ${gameState.cannonRounds ?? 0}/${TANK_CANNON_ROUNDS} · LMB fire`
                      : `MG ${gameState.mgRounds ?? 0} rounds · ${gameState.mgClips ?? 0} clips · LMB fire`}
                    {' · F exit'}
                    <VehicleHullBar hp={gameState.jeepHp} maxHp={TANK_MAX_HP} />
                  </div>
                )}
              {/* The blueprint slots ride in the same column as health and
                  the workshop. As its own bottom-64 card it collided with this
                  stack as soon as the spawn-shield row made the stack taller. */}
                {fieldSystems && (
                  <div className="w-64 bg-gray-900/90 backdrop-blur-sm rounded-xl px-4 py-3 border border-sky-500/50 text-sm text-gray-200 [@media(max-height:699px)]:hidden [@media(max-width:767px)]:hidden">
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="font-bold text-sky-300">BLUEPRINT BENCH</div>
                      <div className="text-[10px] uppercase tracking-wider text-gray-500">5 / 6 / 7 place</div>
                    </div>
                    <div className="mt-1 space-y-0.5">
                      {gameState.blueprints.map((crafted, index) => {
                        // A blueprint whose team slot is already taken still
                        // sits in the slot, but placing it will be refused until
                        // one is dismantled. Say so on the row instead of
                        // showing "ready" and letting a red ghost explain it.
                        const teamFull = crafted
                          ? (gameState.teamBuildCounts[crafted] ?? 0) >= customEmplacementLimit(gameState.customSettings, crafted as EmplacementKind, gameState.betaDev)
                          : false;
                        return (
                        <div key={index} className="flex items-baseline gap-2 text-gray-400">
                          <span className="font-mono w-3 text-gray-500">{index + 5}</span>
                          {crafted ? (
                            <>
                              <span className="truncate text-gray-100">{EMPLACEMENT_LABELS[crafted]}</span>
                              <span
                                className={`ml-auto rounded px-1.5 text-[10px] font-bold uppercase tracking-wide ${
                                  teamFull ? 'bg-rose-500/15 text-rose-300' : 'bg-emerald-500/15 text-emerald-300'
                                }`}
                                title={teamFull
                                  ? `The team already fields its whole allowance of ${EMPLACEMENT_LABELS[crafted]} — dismantle one before placing this`
                                  : 'Placing this is allowed: the ground still decides where'}
                              >
                                {teamFull ? 'team full' : 'ready'}
                              </span>
                            </>
                          ) : (
                            <>
                              <span className="truncate text-gray-500">empty slot</span>
                              <span className="ml-auto text-[10px] uppercase tracking-wide text-gray-600">craft at bench</span>
                            </>
                          )}
                        </div>
                        );
                      })}
                    </div>
                    <div className="text-[11px] text-gray-400 mt-1 border-t border-gray-700 pt-1">
                      {gameState.benchOpen
                        ? 'At the bench · crafting pays team stock · placing is free'
                        : `Bench ${Math.round(gameState.benchDistance ?? 0)}m away · press B to craft`}
                    </div>
                    {gameState.spotPost && (
                      <div
                        className="mt-1 flex items-center gap-1.5 border-t border-gray-700 pt-1 text-[10px] font-bold uppercase tracking-wider text-emerald-300"
                        title="Your team's spotting post is providing the contact markers"
                      >
                        <RadioTower className="h-3.5 w-3.5 shrink-0" />
                        <span>Spotting coverage</span>
                        <span className="ml-auto font-mono text-[11px] font-semibold normal-case tracking-normal text-gray-200">
                          {gameState.spotPost.distance}m
                        </span>
                        <span
                          className="inline-block text-[11px] leading-none"
                          style={{ transform: `rotate(${gameState.spotPost.bearing}deg)` }}
                          title={`Coverage bearing ${gameState.spotPost.bearing}°`}
                          aria-hidden="true"
                        >
                          ▲
                        </span>
                      </div>
                    )}
                  </div>
                )}

  

              {fieldSystems && gameState.workshopDistance !== null && (
                  <div className={`bg-gray-900/90 rounded-xl px-4 py-3 border border-amber-500/50 text-sm text-gray-200 w-56 max-w-xs xl:w-auto ${gameState.manningEmplacement ? 'hidden xl:block' : ''}`}>
                    {/* The mounted-gun bar is bottom-center; below xl it would sit on
                        this panel, so the gunner HUD wins that corner. */}
                    <div className="font-bold text-amber-300">{selectedTeam.toUpperCase()} WORKSHOP</div>
                    <div>Team stock: {gameState.workshopStock} / {gameState.workshopCapacity}</div>
                    <div className={carriedBlocks > 0 ? 'font-semibold text-amber-200' : 'text-gray-400'}>
                      Carried blocks: {carriedBlocks}
                    </div>
                    <div className={bankableBlocks > 0 ? 'text-xs font-semibold text-amber-200' : 'text-xs text-gray-400'}>
                      Bankable{gameMode === 'dev' ? ' (spawn stack included)' : ' (mined)'}: {bankableBlocks}
                    </div>
                    <div className="text-xs text-gray-400">
                      HQ trickle +{Math.round(gameState.workshopIncomePerSecond * 60)} blocks/min · no miner needed
                    </div>
                    {gameState.workshopNearby ? (
                      <>
                        <div className={`mt-1 text-xs font-semibold ${gameState.workshopStock >= gameState.workshopCapacity
                          ? 'text-rose-300'
                          : bankableBlocks > 0 ? 'text-amber-200' : 'text-gray-400'}`}>
                          {gameState.workshopStock >= gameState.workshopCapacity
                            ? 'Workshop full — spend team stock before depositing'
                            : bankableBlocks > 0
                              ? `Press E to deposit ${depositCount} block${depositPlural}`
                              : 'No mined blocks — mine natural terrain with the pickaxe (4), then press E here'}
                        </div>
                        <div className="text-xs text-gray-400 mt-1 border-t border-gray-700 pt-1">
                          Press G to build a jeep · {JEEP_COST} blocks (max {gameState.customSettings ? gameState.customSettings.jeepTeamLimit : JEEP_TEAM_LIMIT} per team) · H tank {TANK_COST} blocks (max {gameState.customSettings ? gameState.customSettings.tankTeamLimit : TANK_TEAM_LIMIT} per team)
                        </div>
                      </>
                    ) : (
                      <div className="text-xs text-gray-400 mt-1">
                        Workshop {Math.round(gameState.workshopDistance)}m away · east of base
                        {bankableBlocks > 0
                          ? gameState.workshopStock >= gameState.workshopCapacity
                            ? ' — workshop full; spend stock before depositing'
                            : ` — carrying ${depositCount} to deposit`
                          : ''}
                      </div>
                    )}
                  </div>
                )}
                <div className="bg-gray-900/80 backdrop-blur-sm rounded-xl px-5 py-3 border-2 border-gray-700">
                  <div className="flex items-center gap-3">
                    <div className="w-32 h-3 bg-gray-700 rounded-full overflow-hidden">
                      <div className="h-full rounded-full transition-all" style={{
                        width: `${(gameState.hp / gameState.maxHp) * 100}%`,
                        background: gameState.hp > 50 ? '#00ff88' : gameState.hp > 25 ? '#ffcc00' : '#ff3366',
                      }}></div>
                    </div>
                    {/* HP is a float pool; round only what the player reads. */}
                    <span className="text-white font-bold text-lg">{Math.ceil(gameState.hp)}</span>
                  </div>
                  {gameState.spawnProtected && (
                    <div className="mt-1.5 flex items-center gap-1 text-[10px] font-bold uppercase tracking-wider text-cyan-300">
                      <span>🛡️</span>
                      <span>Spawn Shield</span>
                    </div>
                  )}
                </div>
              </div>

              {/* Equipment and ammo share one bottom-right column. They used to
                  be two absolute cards (bottom-8 and bottom-32); once the
                  weapon list grew, the ammo card landed inside its box. */}
              <div className="absolute bottom-8 right-8 z-10 flex flex-col items-end gap-2 [@media(max-width:639px)]:hidden">
                {/* Blocks collected: the same count that used to sit under the
                    top-right buttons, now on the bottom rung of the corner. It
                    is the first card in this column, so it stacks above ammo
                    and the weapon list instead of covering them. */}
                <div className="rounded-xl border border-gray-700 bg-gray-900/80 px-4 py-2 text-right backdrop-blur-sm">
                  <div className="text-[10px] uppercase tracking-wider text-gray-400">Inventory</div>
                  <div className="text-base font-bold text-white">📦 {gameState.inventory}</div>
                </div>
                {(gameState.equipment === 'rifle' || gameState.equipment === 'smg') && (
                  <div className="bg-gray-900/80 backdrop-blur-sm rounded-xl px-4 py-2 border-2 border-gray-700">
                    <div className="text-gray-400 text-[10px] uppercase tracking-wider">Ammo</div>
                    <div className="flex items-baseline gap-1.5">
                      <span className={`text-xl font-bold ${
                        (gameState.currentAmmo ?? 0) === 0 ? 'text-red-500' :
                        (gameState.currentAmmo ?? 0) < (gameState.magazineSize ?? 10) * 0.3 ? 'text-yellow-500' :
                        'text-white'
                      }`}>
                        {gameState.currentAmmo ?? 0}
                      </span>
                      <span className="text-gray-500 text-xs">/ {gameState.magazineSize ?? 0}</span>
                    </div>
                    {ammoEconomy && gameState.ammoCost !== null && (
                      <div className={`text-[11px] ${gameState.ammoReserve <= 0 ? 'text-red-400' : 'text-gray-400'}`}>
                        Pouch <span className="font-mono text-gray-200">{gameState.ammoReserve}</span> rounds
                      </div>
                    )}
                    {/* Dry: say where the resupply actually is. The bench sits
                        beside the team workshop, which can be a long walk from
                        the spawn, and nothing else refills a pouch. */}
                    {ammoEconomy && (gameState.currentAmmo ?? 0) === 0 && gameState.ammoReserve <= 0 && (
                      <div className="text-[11px] text-red-400">
                        Out of ammo · bench {gameState.benchDistance != null ? `${Math.round(gameState.benchDistance)} m` : '…'} · press B there to buy
                      </div>
                    )}
                    {gameState.isReloading && (
                      <div className="text-[11px] text-yellow-500 animate-pulse">
                        🔄 Reloading...
                      </div>
                    )}
                  </div>
                )}
                <div className="bg-gray-900/80 backdrop-blur-sm rounded-xl px-4 py-2 border-2 border-gray-700">
                  <div className="space-y-1">
                    {(['rifle', 'smg', 'spade', 'pickaxe'] as const).map((item) => (
                      <div key={item} className={`flex items-center gap-2 px-2 py-1 rounded text-sm ${
                        gameState.equipment === item ? 'bg-[#00ff88]/20 text-[#00ff88]' : 'text-gray-400'
                      }`}>
                        <span className="font-mono w-3">{equipmentKeys[item]}</span>
                        <span>{equipmentNames[item]}</span>
                        {gameState.equipment === item && <span className="ml-auto">●</span>}
                      </div>
                    ))}
                  </div>
                  {(gameState.equipment === 'rifle' || gameState.equipment === 'smg') && (
                    <div className="text-xs text-gray-500 mt-2 pt-1 border-t border-gray-700">
                      {gameState.isAiming ? 'Iron Sights — right-click to lower' : 'Right-click: iron sights'}
                    </div>
                  )}
                  {(gameMode === 'dev' || sessionOnline) && (
                    <div className="mt-2 border-t border-gray-700 pt-2">
                      <div className="flex items-baseline justify-between gap-2 text-sm">
                        <span className="text-gray-300">🧨 Grenades</span>
                        <span className={`font-mono font-bold ${gameState.grenades > 0 ? 'text-amber-200' : 'text-red-400'}`}>
                          {gameState.grenades}
                        </span>
                      </div>
                      <div className="text-[10px] text-gray-500 mt-0.5">
                        {gameState.grenades <= 0
                          ? 'Respawn to restock'
                          : gameState.grenadeCooldown > 0
                            ? `G ready in ${Math.ceil(gameState.grenadeCooldown)}s`
                            : 'G throws · workshop/crate keeps G'}
                      </div>
                    </div>
                  )}
                </div>
              </div>


              {/* Centre prompt stack: every contextual prompt shares one column
                  anchored above the bottom HUD, so two of them can never land
                  on each other however their text wraps — the boarding prompt
                  and "man the gun" used to be two cards on the same bottom-28
                  rung, and a two-line seat bar reached up into the crate
                  prompt. Column-reverse keeps the most immediate action
                  (a seat or a gun) lowest and the workshop hint highest. */}
              <div className="pointer-events-none absolute bottom-24 left-1/2 z-20 flex w-[min(36rem,max(14rem,calc(100vw-36rem)))] -translate-x-1/2 flex-col-reverse items-center gap-1 [@media(max-width:639px)]:hidden">
                {fieldSystems && gameState.manningEmplacement && (
                  <div className="max-w-full rounded-xl border border-sky-500/50 bg-gray-900/90 px-3 py-1.5 text-center text-xs text-white">
                    {(gameState.manningKind ? EMPLACEMENT_LABELS[gameState.manningKind] : 'GUN').toUpperCase()} · {gameState.manningAmmo ?? 0} rounds ·{' '}
                    {gameState.manningKind === 'mortar'
                      ? 'aim the landing ring, click to fire · right-click zoom · F to step out'
                      : gameState.manningKind === 'cannon'
                        ? 'look at the target, click to fire (heavy splash) · right-click zoom · F to step out'
                        : 'hold click to fire · move mouse to aim · F to step out'}
                    {gameState.manningKind === 'cannon' || gameState.manningKind === 'mortar'
                      ? ` · R loads a shell pack (${gameState.shellPacks} carried)`
                      : ''}
                    {gameState.manningKind === 'mortar' && gameState.manningAim && (
                      <div className="mt-0.5 font-mono text-xs text-sky-200">
                        TARGET X {gameState.manningAim.x.toFixed(1)} · Z {gameState.manningAim.z.toFixed(1)} · {Math.round(gameState.manningAim.range)}m
                      </div>
                    )}
                    {gameState.spotRanges.length > 0 && (
                      <div
                        className="mt-0.5 font-mono text-xs text-emerald-300"
                        title="Enemies your team's spotting post is marking, nearest first"
                      >
                        ◈ SPOTTED {gameState.spotRanges.slice(0, 3).map((spot) => `${spot.distance}m`).join(' · ')}
                        {gameState.spotRanges.length > 3 ? ` +${gameState.spotRanges.length - 3}` : ''}
                      </div>
                    )}
                  </div>
                )}

                {fieldSystems && !gameState.manningEmplacement && gameState.emplacementNearby && (
                  <div className="max-w-full rounded-xl border border-sky-500/50 bg-gray-900/90 px-3 py-1.5 text-center text-xs text-white">
                    Press F to man the gun
                    {gameState.shellGunNearby ? ` · R loads a shell pack (${SHELL_PACK_COST} blocks)` : ''}
                  </div>
                )}

                {fieldSystems && gameState.dismantleTarget && (
                  <div className="max-w-full rounded-xl border border-rose-500/50 bg-gray-900/90 px-3 py-1.5 text-center text-xs text-white [@media(max-height:699px)]:hidden">
                    {gameState.dismantleProgress != null ? (
                      <>
                        <div className="mb-1">DISMANTLING {gameState.dismantleLabel ?? 'BUILD'}…</div>
                        <div className="mx-auto h-2 w-56 overflow-hidden rounded-full bg-gray-700">
                          <div
                            className="h-full rounded-full bg-rose-400 transition-[width] duration-100"
                            style={{ width: `${Math.round(gameState.dismantleProgress * 100)}%` }}
                          />
                        </div>
                      </>
                    ) : gameState.dismantleTarget === 'jeep'
                      ? 'Press X to scuttle this vehicle · cost returns to the workshop'
                      : `Press X to dismantle this build · ${EMPLACEMENT_DISMANTLE_SECONDS}s · cost returns to the workshop`}
                  </div>
                )}

                {fieldSystems && !gameState.manningEmplacement && gameState.crateNearby && (
                  <div className="max-w-full rounded-xl border border-amber-500/50 bg-gray-900/90 px-3 py-1.5 text-center text-xs text-white [@media(max-height:699px)]:hidden">
                    SUPPLY CRATE · {gameState.crateStock ?? 0}/{SUPPLY_CRATE_CAPACITY} blocks
                    {crateCanAcceptMined ? ' · Press E to deposit mined blocks' : ''}
                    {gameState.crateStock === SUPPLY_CRATE_CAPACITY ? ' · crate full' : ''}
                    {' · G to take '}{SUPPLY_CRATE_DRAW}
                  </div>
                )}

                {/* While manning, F steps out of the gun, not into a jeep. Keep the
                    boarding prompt out of the mounted-gun bar's bottom-center slot,
                    the same way the nearby-gun and crate prompts are gated. */}
                {fieldSystems && !gameState.manningEmplacement
                  && (gameState.vehicleKind === 'tank' || gameState.jeepDriving || gameState.jeepRiding || gameState.jeepNearby) && (
                  <div className="max-w-full rounded-xl border border-amber-500/50 bg-gray-900/90 px-3 py-1.5 text-center text-xs text-white">
                    {gameState.vehicleKind === 'tank'
                      ? tankHudLine(gameState)
                      : gameState.jeepDriving
                      ? `JEEP ${Math.ceil(gameState.jeepHp)}/${JEEP_MAX_HP} HP · ${Math.round(Math.abs(gameState.jeepSpeed))} m/s · WASD drive · Space brake · F exit`
                      : gameState.jeepRiding
                      ? 'RIDING SHOTGUN · F exit'
                      : 'Press F to board your team’s vehicle (no flag carriers)'}
                    {/* A shell or frag that gets past the armour has to be
                        readable at a glance, not only as a change in the HP
                        number. The bar is the crew's hull health. */}
                    {(gameState.vehicleKind === 'tank' || gameState.jeepDriving || gameState.jeepRiding) && (
                      <VehicleHullBar hp={gameState.jeepHp} maxHp={gameState.vehicleKind === 'tank' ? TANK_MAX_HP : JEEP_MAX_HP} />
                    )}
                  </div>
                )}

                {/* At the bench: the one key that opens it, called out the way the
                    jeep and gun prompts call out F. The bottom-left panel already
                    carries the distance and the prices. */}
                {fieldSystems && gameState.benchOpen && !gameState.benchMenuOpen
                  && !gameState.isDead && !gameState.isSpectating && !gameState.jeepDriving && (
                  <div className="max-w-full rounded-xl border border-sky-500/50 bg-gray-900/90 px-3 py-1.5 text-center text-xs text-white">
                    BLUEPRINT BENCH · {gameState.workshopStock} blocks in team stock · Press B to craft
                    {craftedSlotKeys.length > 0 ? ` · Press ${craftedSlotKeys.join('/')} to place` : ''}
                  </div>
                )}

                {/* Standing at the workshop carrying blocks: the one action that
                    pays the team, called out like the jeep and gun prompts. */}
                {fieldSystems && !gameState.isDead && !gameState.isSpectating && !gameState.jeepDriving
                  && gameState.workshopNearby
                  && bankableBlocks > 0 && (
                  <div className="max-w-full rounded-xl border border-amber-400/70 bg-gray-900/95 px-3 py-1.5 text-center text-xs text-white shadow-lg [@media(max-height:699px)]:hidden">
                    🏭 WORKSHOP · {gameState.workshopStock >= gameState.workshopCapacity
                      ? 'Workshop full — spend team stock before depositing'
                      : <>Press <b>E</b> to deposit <b>{depositCount}</b> block{depositPlural}</>}
                  </div>
                )}
              </div>

              {/* Bench menu: five builds, their prices, and a craft button per
                  slot. B at the bench opens it with the pointer released. */}
              {gameState.benchMenuOpen && (
                <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/60">
                  <div className="flex max-h-[92vh] w-[34rem] max-w-[92vw] flex-col rounded-2xl border-2 border-sky-500/60 bg-gray-900/95 text-gray-200 shadow-2xl">
                    <div className="min-h-0 flex-1 overflow-y-auto p-5">
                      <div className="flex items-baseline justify-between gap-4">
                        <h2 className="text-xl font-bold text-sky-300">Blueprint Bench</h2>
                        <div className="text-xs text-gray-400">
                          Team stock <span className="font-mono text-amber-300">{gameState.workshopStock}</span> / {gameState.workshopCapacity}
                        </div>
                      </div>

                      {/* Crafting and placing are two steps with different costs;
                          spelling them out is what made the bench confusing. */}
                      <div className="mt-2 grid grid-cols-[auto_1fr] items-center gap-x-2 gap-y-1 rounded-lg border border-sky-500/25 bg-sky-500/10 px-3 py-2 text-[11px] leading-tight text-sky-100">
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-sky-500/30 font-bold">1</span>
                        <span><b>Craft</b> it into a slot — team stock pays the cost once.</span>
                        <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-sky-500/30 font-bold">2</span>
                        <span><b>Place</b> it with <b>5</b>/<b>6</b>/<b>7</b> in the field — free.</span>
                      </div>

                      <div className="mt-3">
                        <div className="mb-1 flex items-baseline justify-between text-[10px] uppercase tracking-wider text-gray-500">
                          <span>Your slots</span>
                          <span>{gameState.blueprints.filter(Boolean).length} of 3 ready to place</span>
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          {gameState.blueprints.map((crafted, slot) => (
                            <div
                              key={slot}
                              className={`min-w-0 rounded-lg border px-2 py-1 text-xs ${
                                crafted
                                  ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300'
                                  : 'border-gray-700 bg-gray-800/60 text-gray-500'
                              }`}
                              title={crafted
                                ? `Press ${slot + 5} in the field to place it — placing is free`
                                : `Empty slot ${slot + 5} — craft a build into it below`}
                            >
                              <div className="flex items-baseline justify-between gap-1">
                                <span className="font-mono text-[10px] text-sky-300">SLOT {slot + 5}</span>
                                <span className="truncate">{crafted ? EMPLACEMENT_LABELS[crafted] : 'empty'}</span>
                              </div>
                              <div className="mt-0.5 truncate text-[10px]">
                                {crafted ? `press ${slot + 5} to place` : 'craft below'}
                              </div>
                              {crafted && (
                                <button
                                  type="button"
                                  onClick={() => gameRef.current?.returnBlueprint(slot)}
                                  title={`Return the ${EMPLACEMENT_LABELS[crafted]} blueprint to team stock (+${emplacementSpec(crafted)?.cost ?? 0} blocks)`}
                                  className="mt-1 w-full rounded border border-emerald-500/40 px-1 py-0.5 text-[10px] text-emerald-200/80 hover:border-amber-400/70 hover:text-amber-300"
                                >
                                  ↩ return +{emplacementSpec(crafted)?.cost ?? 0}
                                </button>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* Both buys spend the same bench stock the builds use;
                          shell packs are carried and loaded with R beside a gun. */}
                      {ammoEconomy && (
                        <>
                          <BenchBuyRow
                            label="Shell pack"
                            price={SHELL_PACK_COST}
                            detail={`Cannon 5 shells / mortar 3 bombs · carrying ${gameState.shellPacks}/${SHELL_PACK_LIMIT} · R beside a gun`}
                            canBuy={canBuyShellPack}
                            onBuy={() => gameRef.current?.buyShellPack()}
                          />
                          <BenchBuyRow
                            label="Ammo magazine"
                            price={ammoCost ?? '—'}
                            detail={ammoCost === null
                              ? 'Equip a rifle or SMG to buy ammo'
                              : `One ${gameState.equipment.toUpperCase()} magazine · pouch ${gameState.ammoReserve} rounds`}
                            canBuy={canBuyAmmo}
                            onBuy={() => gameRef.current?.buyAmmo()}
                          />
                        </>
                      )}

                      <div className="mt-3 space-y-2">
                        {(Object.keys(EMPLACEMENT_LABELS) as EmplacementKind[])
                          .filter((kind) => kind !== 'ammoCache' || gameState.betaDev)
                          .map((kind) => {
                          const spec = emplacementSpec(kind);
                          if (!spec) return null;
                          const affordable = gameState.workshopStock >= spec.cost;
                          const slotHolding = gameState.blueprints.findIndex((entry) => entry === kind);
                          // Blueprints the team has already paid for will take a
                          // team slot when placed, so they count toward the limit
                          // with the builds on the ground: a spare would only ever
                          // be unplaceable.
                          const limit = customEmplacementLimit(gameState.customSettings, kind, gameState.betaDev);
                          const built = gameState.teamBuildCounts[kind] ?? 0;
                          const spares = gameState.teamBlueprints[kind] ?? 0;
                          const atLimit = built + spares >= limit;
                          const ownSpare = slotHolding !== -1;
                          // The refusal sentence and the greyed style are written
                          // once here instead of in each of the four controls.
                          const limitNote = built >= limit
                            ? `Team already has ${built}/${limit} — dismantle one to build another`
                            : ownSpare
                              ? `${EMPLACEMENT_LABELS[kind]} already in slot ${slotHolding + 5} — place it before crafting another`
                              : `A teammate is holding ${spares} ${EMPLACEMENT_LABELS[kind]} blueprint${spares === 1 ? '' : 's'} — the team limit is full`;
                          const offCraft = 'cursor-not-allowed border-gray-800 text-gray-600';
                          return (
                            <div
                              key={kind}
                              className={`rounded-lg px-3 py-2 ${
                                atLimit ? 'bg-rose-950/25 ring-1 ring-inset ring-rose-500/40' : 'bg-gray-800/70'
                              }`}
                            >
                              <div className="flex flex-wrap items-baseline gap-x-2">
                                <span className="text-sm text-white">{EMPLACEMENT_LABELS[kind]}</span>
                                <span
                                  className={`rounded px-1 font-mono text-[11px] ${
                                    affordable ? 'bg-amber-500/15 text-amber-300' : 'bg-red-500/15 text-red-300'
                                  }`}
                                >
                                  {spec.cost} blocks
                                </span>
                                {!affordable && !atLimit && (
                                  <span className="text-[10px] text-red-400">
                                    need {spec.cost - gameState.workshopStock} more
                                  </span>
                                )}
                                {atLimit && (
                                  <span
                                    className="rounded bg-rose-500/20 px-1 font-mono text-[11px] text-rose-300"
                                    title={limitNote}
                                  >
                                    {built >= limit
                                      ? `team limit ${built}/${limit}`
                                      : ownSpare ? `spare in slot ${slotHolding + 5}` : 'teammate spare'}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-gray-400">{BLUEPRINT_HINTS[kind]}</div>
                              <div className="text-[10px] text-gray-500">
                                {spec.maxHp} HP · max {limit}/team
                                {spec.ammo > 0 ? ` · ${spec.ammo} rounds` : ' · unarmed'}
                                {spec.arc > 0 ? ` · ${Math.round((spec.arc * 180) / Math.PI)}° arc` : ''}
                              </div>
                              {/* The three buttons are the *destination* slots, so
                                  they carry a caption instead of relying on the
                                  numbers alone to explain themselves. */}
                              <div className="mt-1.5 flex flex-wrap items-center justify-end gap-x-2 gap-y-1 border-t border-gray-700/60 pt-1.5">
                                <span className="text-[9px] uppercase tracking-wide text-gray-500">into slot</span>
                                <div className="flex items-center gap-1">
                                  {[0, 1, 2].map((slot) => {
                                    // One reason per button drives its label, title and
                                    // styling. Taken and unaffordable buttons stay
                                    // clickable so the game can answer; a button at the
                                    // team limit is truly disabled, because nothing a
                                    // click could do would make the blueprint placeable.
                                    const block = atLimit
                                      ? 'limit'
                                      : gameState.blueprints[slot]
                                        ? 'taken'
                                        : affordable ? null : 'stock';
                                    return (
                                      <button
                                        key={slot}
                                        type="button"
                                        disabled={block === 'limit'}
                                        aria-label={`Craft ${EMPLACEMENT_LABELS[kind]} into slot ${slot + 5}`}
                                        title={
                                          block === 'limit'
                                            ? limitNote
                                            : block === 'taken'
                                              ? 'That slot already holds a blueprint'
                                              : block === 'stock'
                                                ? `Not enough team stock (needs ${spec.cost})`
                                                : `Craft into slot ${slot + 5} (press ${slot + 5} in the field to place)`
                                        }
                                        onClick={() => gameRef.current?.craftFromBench(kind, slot)}
                                        className={`h-8 w-8 rounded-md border font-mono text-xs ${
                                          block === 'limit'
                                            ? offCraft
                                            : block
                                              ? 'cursor-pointer border-gray-700 text-gray-500 hover:border-gray-500 hover:text-gray-300'
                                              : 'border-sky-500/60 text-sky-200 hover:bg-sky-500/20'
                                        }`}
                                      >
                                        {block === 'taken' ? '—' : slot + 5}
                                      </button>
                                    );
                                  })}
                                </div>
                                <button
                                  type="button"
                                  disabled={atLimit}
                                  title={
                                    atLimit
                                      ? limitNote
                                      : slotHolding !== -1
                                        ? `Already crafted in slot ${slotHolding + 5}`
                                        : affordable
                                          ? 'Craft into the first free slot'
                                          : `Not enough team stock (needs ${spec.cost})`
                                  }
                                  onClick={() => gameRef.current?.craftFromBenchNext(kind)}
                                  className={`shrink-0 rounded-md border px-2 py-1 text-[11px] ${
                                    atLimit
                                      ? offCraft
                                      : affordable && slotHolding === -1
                                        ? 'border-emerald-500/60 text-emerald-200 hover:bg-emerald-500/20'
                                        : 'border-gray-700 text-gray-500 hover:border-gray-500 hover:text-gray-300'
                                  }`}
                                >
                                  {atLimit ? 'At limit' : slotHolding !== -1 ? `→ ${slotHolding + 5}` : 'Any free'}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    {/* Close and the last craft answer live outside the scrolling
                        body, so they stay visible on a short viewport without a
                        sticky overlay or negative margins. */}
                    <div className="border-t border-sky-500/30 px-5 py-3">
                      <div
                        role="status"
                        aria-live="polite"
                        className="min-h-[2.25rem] rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-1.5 text-xs text-sky-100"
                      >
                        {gameState.benchFeedback || 'Pick a build, then craft it into one of your slots.'}
                      </div>

                      <div className="mt-3 flex items-center justify-between gap-3">
                        <div className="text-xs text-gray-500">B or Esc closes the bench</div>
                        <button
                          type="button"
                          onClick={() => gameRef.current?.closeBenchMenu()}
                          className="rounded-md bg-gray-700 px-3 py-1 text-sm hover:bg-gray-600"
                        >
                          Close
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Hipfire crosshair only. When aiming, the gun's real 3D iron
                  sights are the reticle; it never turns red on an enemy. */}
              {!gameState.isAiming && (
                <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none z-20">
                  <div className="relative w-8 h-8">
                    <div className="absolute top-1/2 left-0 w-3 h-0.5 -translate-y-1/2 bg-white"></div>
                    <div className="absolute top-1/2 right-0 w-3 h-0.5 -translate-y-1/2 bg-white"></div>
                    <div className="absolute left-1/2 top-0 w-0.5 h-3 -translate-x-1/2 bg-white"></div>
                    <div className="absolute left-1/2 bottom-0 w-0.5 h-3 -translate-x-1/2 bg-white"></div>
                    <div className="absolute top-1/2 left-1/2 w-1 h-1 rounded-full -translate-x-1/2 -translate-y-1/2 bg-white"></div>
                  </div>
                </div>
              )}
            </>
          )}

          {/* Hit marker - flashes red on target hit, auto-fades */}
          {gameState.hitMarker && !gameState.isSpectating && (
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none z-30">
              <div className="w-6 h-6 relative">
                <div className="absolute top-0 left-0 w-2.5 h-0.5 bg-red-500 shadow-[0_0_6px_#ef4444] rotate-45 origin-left"></div>
                <div className="absolute top-0 right-0 w-2.5 h-0.5 bg-red-500 shadow-[0_0_6px_#ef4444] -rotate-45 origin-right"></div>
                <div className="absolute bottom-0 left-0 w-2.5 h-0.5 bg-red-500 shadow-[0_0_6px_#ef4444] -rotate-45 origin-left"></div>
                <div className="absolute bottom-0 right-0 w-2.5 h-0.5 bg-red-500 shadow-[0_0_6px_#ef4444] rotate-45 origin-right"></div>
                <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full bg-red-500 shadow-[0_0_8px_#ef4444]"></div>
              </div>
            </div>
          )}

          {/* Message */}
          {gameState.message && (
            <div className="absolute top-1/3 lg:top-[max(33.333%,16.5rem)] left-1/2 -translate-x-1/2 z-10 pointer-events-none">
              {/* Sized to the band between the top stack and the reticle so the
                  banner never lands on either, even on a short window. */}
              <div className="max-w-[min(26rem,max(12rem,calc(100vw-34rem)))] rounded-lg border border-gray-700 bg-gray-900/80 px-3 py-1.5 backdrop-blur-sm">
                <p className="text-center text-xs font-medium leading-snug text-white">{gameState.message}</p>
              </div>
            </div>
          )}

          {/* Death screen */}
          {gameState.isDead && !gameState.isSpectating && (
            <div className="absolute inset-0 flex items-center justify-center bg-red-950/60 backdrop-blur-sm z-30">
              <div className="text-center bg-gray-900/90 border border-red-500/40 p-8 rounded-2xl shadow-2xl max-w-md mx-4">
                <h2 className="text-4xl font-extrabold text-red-500 mb-2 tracking-tight">☠️ ELIMINATED</h2>
                <p className="text-gray-300 font-medium mb-1">
                  Respawning at base in <span className="text-white font-bold text-lg">{Math.ceil(gameState.respawnTimer)}s</span>
                </p>
                <p className="text-gray-400 text-xs mb-5">BLUE {gameState.blueKills} — {gameState.redKills} RED</p>
                
                <button
                  onClick={() => gameRef.current?.toggleSpectator()}
                  className="px-5 py-2.5 bg-indigo-600 hover:bg-indigo-500 text-white font-bold text-sm rounded-xl transition-all shadow-lg cursor-pointer flex items-center justify-center gap-2 mx-auto"
                >
                  <span>🎥</span>
                  <span>Spectate Battle While Waiting (P)</span>
                </button>
              </div>
            </div>
          )}
          {/* Tab-held per-player scoreboard, drawn after the death screen so
              the same rows are readable while waiting to respawn. Online rows
              are the server's session tally; a local match resets them with
              its round, and beta follows whichever host answered. */}
          {gameState.showScoreboard && gameState.scoreboard && (
            <ScoreboardPanel
              data={gameState.scoreboard}
              rowsScope={serverBacked ? 'session' : 'round'}
            />
          )}
          {/* F1's field manual, drawn last so the page covers the death screen,
              the scoreboard and the bench alike. The engine owns whether it is
              up, so the button and the key share one source of truth. */}
          {gameState.helpOpen && <HelpPanel onClose={() => gameRef.current?.closeHelp()} />}
        </>
      )}
    </div>
  );
}

export default App;

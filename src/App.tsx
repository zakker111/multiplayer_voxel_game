import { useEffect, useRef, useState } from 'react';
import { Game, GameState } from './game/game';
import { WORKSHOP_REACH, JEEP_COST, JEEP_MAX_HP, JEEP_TEAM_LIMIT, SUPPLY_CRATE_CAPACITY, SUPPLY_CRATE_DRAW, SHELL_PACK_COST, SHELL_PACK_LIMIT, EMPLACEMENT_DISMANTLE_SECONDS, emplacementSpec, type EmplacementKind } from './shared/types';
import { Globe, Shield, ArrowLeft, Play, Check, Crosshair, Copy, Link2, Volume2, VolumeX, RadioTower, RefreshCw } from 'lucide-react';

/** HUD names for the bench blueprints; the shared table only carries numbers. */
const EMPLACEMENT_LABELS: Record<EmplacementKind, string> = {
  mgNest: 'MG nest',
  cannon: 'Cannon',
  mortar: 'Mortar',
  supplyCrate: 'Supply crate',
  spottingPost: 'Spotting post',
};

/** What each bench build is for, so the menu explains itself. */
const BLUEPRINT_HINTS: Record<EmplacementKind, string> = {
  mgNest: 'Belt-fed MG — hoses an area, wrecks light vehicles',
  cannon: 'Direct fire — heavy splash, big crater',
  mortar: 'Indirect fire — click where it should land',
  supplyCrate: 'Forward block store for the squad',
  spottingPost: 'Marks enemies for your whole team',
};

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

/** The form NetworkClient takes: ws:// or wss://, matching the page protocol. */
function wsAddressOf(raw: string): string {
  return httpOriginOf(raw).replace(/^http/i, 'ws');
}

const CUSTOM_SERVERS_KEY = 'voxel-fps.custom-servers';
const MAX_SAVED_SERVERS = 5;

/** Servers this player has joined before, newest first, as http(s) origins. */
function readSavedServers(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(CUSTOM_SERVERS_KEY) ?? '[]');
    if (!Array.isArray(parsed)) return [];
    // Older entries may be whatever was typed (ws://, bare host:port), so they
    // are normalised here: every caller compares origins, never raw input.
    const origins = parsed
      .filter((entry): entry is string => typeof entry === 'string')
      .map(httpOriginOf)
      .filter(Boolean);
    return origins.filter((origin, index) => origins.indexOf(origin) === index);
  } catch {
    return [];
  }
}

function rememberServer(address: string): void {
  const origin = httpOriginOf(address);
  if (!origin) return;
  try {
    const next = [origin, ...readSavedServers().filter((entry) => entry !== origin)].slice(0, MAX_SAVED_SERVERS);
    localStorage.setItem(CUSTOM_SERVERS_KEY, JSON.stringify(next));
  } catch {
    // Private browsing: remembering servers is a convenience, not a requirement.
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
};

type StartMode = 'multiplayer' | 'singleplayer' | 'online' | 'beta';

/** Loading-screen copy for each start mode. The tips are the first things a
 *  player needs in that mode, so the screen teaches while the arena builds. */
const MODE_LOADING: Record<StartMode, { name: string; blurb: string; tips: string[] }> = {
  beta: {
    name: 'Beta Development',
    blurb: 'Workshop and vehicle proving grounds',
    tips: [
      'Press G at your team workshop to build a jeep.',
      'Press F to board a jeep or man a blueprint gun.',
      'Mine with the pickaxe and deposit blocks at the workshop.',
    ],
  },
  online: {
    name: 'Online Multiplayer',
    blurb: 'Server-authoritative 10v10 CTF',
    tips: [
      'The HUD shows LIVE once the server match is connected.',
      'Press F to man a crew-served gun; right-click zooms a cannon or mortar.',
      'Deposit harvested blocks at your workshop to fund vehicles.',
    ],
  },
  multiplayer: {
    name: 'Bot Match',
    blurb: 'Offline CTF against tactical bots',
    tips: [
      'Grab the enemy flag and carry it back to your own stand.',
      'One headshot kills; body shots take three.',
      'Right-click places a block instantly after harvesting.',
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
  { noticeMs, giveUpMs, onNotice }: { noticeMs: number; giveUpMs: number; onNotice: () => void },
): Promise<boolean> {
  return new Promise((resolve) => {
    const startedAt = performance.now();
    let noticed = false;
    const poll = () => {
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

function App() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const gameRef = useRef<Game | null>(null);
  const pendingSpectatorRef = useRef(false);
  const [gameState, setGameState] = useState<GameState>({
    hp: 100, maxHp: 100, equipment: 'rifle', inventory: 0,
    depositable: 0, workshopStock: 0, workshopCapacity: 0, workshopDistance: null,
    benchDistance: null, benchOpen: false,
    blueprints: [null, null, null],
    blueprintCatalogue: ['mgNest', 'supplyCrate', 'spottingPost'],
    benchMenuOpen: false, benchFeedback: '',
    manningEmplacement: false, manningKind: null, manningAmmo: null, manningAim: null, emplacementNearby: false,
    crateNearby: false, crateStock: null, dismantleTarget: null, dismantleProgress: null, dismantleLabel: null,
    shellPacks: 0, shellGunNearby: false,
    jeepNearby: false, jeepDriving: false, jeepRiding: false, jeepHp: 0, jeepSpeed: 0,
    isDead: false, respawnTimer: 0, hitMarker: false, targetInfo: '',
    message: '', messageTimer: 0, buildMode: false, buildValid: true,
    blueKills: 0, redKills: 0, blueCaptures: 0, redCaptures: 0, isAiming: false,
    currentAmmo: 10, magazineSize: 10, ammoReserve: 0, ammoCost: 3, isReloading: false,
    playerCarryingFlag: false, flagCarrierName: '',
    isSpectating: false,
    spectatorMode: 'action',
    spectatorTrackedName: '',
    roundIsServerDriven: false,
    roundNumber: 1,
    roundPhase: 'live',
    roundTimeLeft: 0,
    roundIntermission: 0,
    roundDuration: 1800,
    roundWins: { red: 0, blue: 0 },
    roundWinner: null,
    killfeed: [],
    damageIndicators: [],
    spotContacts: [],
    spotPost: null,
    pingMs: 0,
    spawnProtected: false,
    audioMuted: false,
    audioVolume: 1,
  });
  const [started, setStarted] = useState(false);
  const [gameMode, setGameMode] = useState<StartMode | null>(null);
  const [loadError, setLoadError] = useState('');
  const [loadNotice, setLoadNotice] = useState('');
  const [bootAttempt, setBootAttempt] = useState(0);
  const [selectedTeam, setSelectedTeam] = useState<'red' | 'blue'>('blue');
  const [isPointerLocked, setIsPointerLocked] = useState(false);

  // Multiplayer Server & Team Selection state
  const isGitHubPages = typeof window !== 'undefined' && window.location.hostname.endsWith('github.io');
  const [showMultiplayerModal, setShowMultiplayerModal] = useState(false);
  // Empty means this page's own server; the field is the only way to pick another.
  const [customServerUrl, setCustomServerUrl] = useState('');
  const [playerName, setPlayerName] = useState(() => 'Soldier_' + Math.floor(100 + Math.random() * 900));
  const [modalTeam, setModalTeam] = useState<'blue' | 'red'>('blue');
  const [serverUrl, setServerUrl] = useState<string | undefined>(undefined);
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [copiedServer, setCopiedServer] = useState('');
  const [serverProbes, setServerProbes] = useState<ServerProbe[]>([]);
  const [probeRound, setProbeRound] = useState(0);
  const pageOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  // The server Connect & Deploy will use: this page's own origin unless an
  // address was typed. Drives which row in the list is highlighted.
  const chosenOrigin = customServerUrl.trim() ? httpOriginOf(customServerUrl) : pageOrigin;

  // Auto-launch support for automated previewing and AI testing via URL query parameters (?mode=spectator, ?mode=bots, ?mode=online)
  useEffect(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const modeParam = params.get('mode');
      const teamParam = (params.get('team') === 'red' ? 'red' : 'blue') as 'red' | 'blue';
      const serverParam = params.get('server');
      if (serverParam) setServerUrl(serverParam);

      pendingSpectatorRef.current = modeParam === 'spectator';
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
      }
    } catch {
      // Ignore URL parsing errors in restricted sandbox environments
    }
  }, []);

  useEffect(() => {
    const handleLockChange = () => {
      setIsPointerLocked(!!document.pointerLockElement);
    };
    document.addEventListener('pointerlockchange', handleLockChange);
    return () => document.removeEventListener('pointerlockchange', handleLockChange);
  }, []);

  // Server discovery: list this origin, every entry in public/servers.json and
  // every server this player joined before, then ask each one's /api/status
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

    // What one /api/status says. The https check is separate from the fetch:
    // the browser blocks that request before it leaves, so such a server is
    // unreachable, not down, and the row says which.
    const probe = async (origin: string): Promise<Pick<ServerProbe, 'state' | 'players'>> => {
      if (window.location.protocol === 'https:' && origin.startsWith('http:')) return { state: 'blocked' };
      try {
        const response = await fetch(`${origin}/api/status`, { cache: 'no-store', signal: AbortSignal.timeout(2000) });
        if (!response.ok) return { state: 'offline' };
        const status = await response.json();
        const players = typeof status?.connectedPlayers === 'number' ? status.connectedPlayers : undefined;
        return { state: 'online', players };
      } catch {
        // No answer inside 2s or no JSON: down, or not a game server.
        return { state: 'offline' };
      }
    };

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
      const candidates = [
        { name: 'This server', origin: here },
        ...(await listed()),
        ...readSavedServers().map((origin) => ({ name: 'Saved server', origin })),
      ];
      const seen = new Set<string>();
      const unique = candidates.filter((candidate) => {
        if (!candidate.origin || seen.has(candidate.origin)) return false;
        seen.add(candidate.origin);
        return true;
      });
      if (cancelled) return;
      setServerProbes(unique.map((candidate) => ({ ...candidate, state: 'checking' })));
      const probed = await Promise.all(unique.map(async (candidate) => ({ ...candidate, ...(await probe(candidate.origin)) })));
      if (!cancelled) setServerProbes(probed);
    };

    void discover();
    return () => { cancelled = true; };
  }, [showMultiplayerModal, probeRound]);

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
        await nextPaint();
        if (cancelled) return;

        const game = new Game(canvas, gameMode, selectedTeam, serverUrl, playerName);
        game.onStateChange = (state) => setGameState(state);
        gameRef.current = game;
        // start() renders the first frame synchronously, so readiness is tied
        // to the actual first frame rather than a simulated percentage.
        game.start();

        // Online play is server-authoritative: with nothing answering, the match
        // has no state and every build/mine/shoot is dropped. Wait for a real
        // connection while the client keeps retrying, and only if nothing
        // answers at all say so here rather than leaving the player on
        // DEPLOYING with no error and no way out.
        if (gameMode === 'online' || (gameMode === 'beta' && !!serverUrl?.trim())) {
          const connected = await waitForServerConnection(game, {
            noticeMs: ONLINE_NOTICE_MS,
            giveUpMs: ONLINE_GIVE_UP_MS,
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
  }, [gameMode, selectedTeam, serverUrl, playerName, bootAttempt]);

  const handleStart = (mode: StartMode, team: 'red' | 'blue' = 'blue', targetServer?: string, spectate = false) => {
    pendingSpectatorRef.current = spectate;
    setSelectedTeam(team);
    setServerUrl(targetServer);
    setGameMode(mode);
  };

  const handleDeployMultiplayer = () => {
    const target = customServerUrl.trim() || undefined;
    if (target) rememberServer(target);
    handleStart('online', modalTeam, target);
    setShowMultiplayerModal(false);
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
      if (customServerUrl.trim()) {
        url += `&server=${encodeURIComponent(customServerUrl.trim())}`;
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
    if (gameRef.current) gameRef.current.handleBuildClick();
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
  const canBuyAmmo = gameMode === 'online' && ammoCost !== null && gameState.workshopStock >= ammoCost;
  const canBuyShellPack = gameMode === 'online'
    && gameState.shellPacks < SHELL_PACK_LIMIT
    && gameState.workshopStock >= SHELL_PACK_COST;

  return (
    <div className="relative w-screen h-screen overflow-hidden bg-black">
      <canvas ref={canvasRef} className="w-full h-full block" onClick={handleCanvasClick} onContextMenu={handleRightClick} />

      {!started && !gameMode && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/80 z-50">
          <div className="text-center max-w-3xl px-4">
            <h1 className="text-5xl font-bold text-white mb-1">🎮 Voxel FPS</h1>
            <div className="text-xs text-gray-500 font-mono mb-3">Version 1.4.0</div>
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
                onClick={() => handleStart('beta', 'blue')}
                className="px-6 py-3.5 bg-amber-600 text-white font-bold text-lg rounded-xl hover:bg-amber-500 transition-colors shadow-lg cursor-pointer"
                title="Development build for testing the workshop and vehicle roadmap"
              >
                🧪 Beta Development Mode
              </button>
              <button
                onClick={() => handleStart('multiplayer', 'blue')}
                className="px-6 py-3.5 bg-[#00ff88] text-black font-bold text-lg rounded-xl hover:bg-[#00cc66] transition-colors shadow-lg cursor-pointer"
              >
                🤖 Play vs Bots
              </button>
              <button
                onClick={() => handleStart('multiplayer', 'blue', undefined, true)}
                className="px-6 py-3.5 bg-indigo-600 text-white font-bold text-lg rounded-xl hover:bg-indigo-500 transition-colors shadow-lg cursor-pointer flex items-center gap-2"
              >
                <span>🎥</span> AI Spectator
              </button>
              <button
                onClick={() => handleStart('singleplayer')}
                className="px-5 py-3.5 bg-gray-700 text-gray-200 font-bold text-base rounded-xl hover:bg-gray-600 transition-colors shadow-lg cursor-pointer"
              >
                🧪 Free Sandbox
              </button>
            </div>
            
            <p className="text-xs text-purple-300/80 mb-2">
              💡 <b>Standard CTF</b> remains the main game. Use <b>Beta Development Mode</b> to test workshop and vehicle roadmap changes separately.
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
                  <p className="text-gray-300"><b>X</b> — Dismantle own build ({EMPLACEMENT_DISMANTLE_SECONDS}s) / scuttle own jeep (online &amp; Beta)</p>
                  <p className="text-gray-300"><b>M</b> — Mute / unmute audio</p>
                <p className="text-gray-300"><b>Mouse Wheel</b> — Switch equipment</p>
                <div className="mt-2 text-xs text-gray-400 space-y-1">
                  <p>🎯 1 headshot / 3 body shots to kill</p>
                  <p>🔫 Rifle: 10 rounds | SMG: 30 rounds (unlimited ammo)</p>
                  <p>🏃 Running + shooting = less accurate | 🧎 Crouching = more accurate</p>
                  <p>🏗️ <b>How to build:</b> Harvest blocks with pickaxe (4), press E at your workshop to bank them, then press B at the blueprint bench and craft a build into slot 5, 6 or 7.</p>
                  <p>💥 All terrain is destroyable by gunfire (3 shots per voxel)</p>
                  <p>🧪 Singleplayer mode: No bots, test building & combat freely</p>
                </div>
              </div>
            </div>
          </div>
        </div>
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

      {/* Multiplayer Server & Team Lobby Modal */}
      {showMultiplayerModal && (
        <div className="absolute inset-0 flex items-center justify-center bg-black/90 z-50 p-4">
          <div className="bg-gray-900 border border-gray-700 rounded-2xl max-w-xl w-full p-6 text-left shadow-2xl text-white">
            <div className="flex items-center justify-between pb-4 mb-4 border-b border-gray-800">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-blue-600/20 text-blue-400 rounded-xl border border-blue-500/30">
                  <Globe className="w-6 h-6" />
                </div>
                <div>
                  <h2 className="text-2xl font-bold">Multiplayer Server Lobby</h2>
                  <p className="text-xs text-gray-400">Select server, callsign, and team affiliation</p>
                </div>
              </div>
              <button
                onClick={() => setShowMultiplayerModal(false)}
                className="p-2 text-gray-400 hover:text-white rounded-lg hover:bg-gray-800 transition-colors cursor-pointer"
              >
                ✕
              </button>
            </div>

            {/* 1. Server Choice */}
            <div className="mb-5">
              {isGitHubPages && (
                <div className="mb-3 p-3 bg-amber-950/40 border border-amber-800/40 rounded-xl text-xs text-amber-300 flex items-start gap-2">
                  <span className="text-base leading-none">ℹ️</span>
                  <span>
                    <strong>GitHub Pages Client:</strong> You are playing on static GitHub Pages. To play online multiplayer across the internet, enter your remote server URL (e.g., from Railway, Render, or VPS) below, or play <strong>Play vs Bots</strong> locally!
                  </span>
                </div>
              )}
              <label className="block text-xs font-semibold uppercase tracking-wider text-gray-400 mb-2">
                1. Choose Server
              </label>

              {/* Live server list: the page origin, public/servers.json and
                  remembered servers, each asked whether it is up. */}
              <div className="mb-3 rounded-xl border border-gray-800 bg-gray-950/70 p-3">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-[11px] font-semibold uppercase tracking-wider text-gray-400 flex items-center gap-1.5">
                    <RadioTower className="w-3.5 h-3.5 text-emerald-400" /> Servers found
                  </span>
                  <button
                    type="button"
                    onClick={() => setProbeRound((round) => round + 1)}
                    className="text-[11px] text-gray-400 hover:text-white flex items-center gap-1 cursor-pointer transition-colors"
                  >
                    <RefreshCw className="w-3 h-3" /> Check again
                  </button>
                </div>
                <div className="space-y-1.5">
                  {serverProbes.map((probe) => {
                    const selected = probe.origin === chosenOrigin;
                    const blocked = probe.state === 'blocked';
                    return (
                      <div
                        key={probe.origin}
                        className={`w-full rounded-lg border text-xs transition-colors ${
                          blocked ? 'bg-gray-900/40 border-amber-900/50'
                            : selected ? 'bg-blue-950/40 border-blue-500'
                            : 'bg-gray-900/60 border-gray-800 hover:border-gray-600'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 px-2.5 py-2">
                          <button
                            type="button"
                            disabled={blocked}
                            title={blocked ? `The browser blocks ${probe.origin} from this https page. Copy the address, or use the server's https address.` : undefined}
                            onClick={() => setCustomServerUrl(probe.origin === pageOrigin ? '' : wsAddressOf(probe.origin))}
                            className={`flex flex-1 items-center gap-2 min-w-0 text-left ${blocked ? 'cursor-default opacity-60' : 'cursor-pointer'}`}
                          >
                            <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              probe.state === 'online' ? 'bg-emerald-400'
                                : probe.state === 'checking' ? 'bg-amber-400 animate-pulse'
                                : blocked ? 'bg-amber-600' : 'bg-gray-600'
                            }`} />
                            <span className="truncate">
                              <span className="font-semibold text-gray-200">{probe.name}</span>
                              <span className="ml-1.5 font-mono text-[11px] text-gray-500">
                                {probe.origin.replace(/^https?:\/\//, '')}
                              </span>
                            </span>
                          </button>
                          <span className="flex shrink-0 items-center gap-2">
                            <span className={`text-[11px] font-mono ${
                              probe.state === 'online' ? 'text-emerald-400'
                                : probe.state === 'checking' ? 'text-amber-400'
                                : blocked ? 'text-amber-300/80' : 'text-gray-500'
                            }`}>
                              {probe.state === 'online'
                                ? (probe.players !== undefined ? `${probe.players} online` : 'online')
                                : probe.state === 'checking' ? 'checking…'
                                : blocked ? 'needs https' : 'offline'}
                            </span>
                            {blocked && (
                              <button
                                type="button"
                                onClick={() => copyServerAddress(probe.origin)}
                                title={`Copy ${probe.origin}`}
                                className="inline-flex items-center gap-1 rounded-md border border-gray-700 bg-gray-800 px-2 py-1 text-[10px] font-semibold text-gray-200 transition-colors hover:bg-gray-700 cursor-pointer"
                              >
                                {copiedServer === probe.origin
                                  ? <><Check className="w-3 h-3 text-emerald-400" /> Copied</>
                                  : <><Copy className="w-3 h-3" /> Copy address</>}
                              </button>
                            )}
                          </span>
                        </div>
                        {blocked && (
                          <p className="px-2.5 pb-2 text-[10px] leading-relaxed text-amber-300/80">
                            This page is https, so the browser refuses <span className="font-mono">{probe.origin}</span>. Open
                            that address in its own tab to play there, or put the game behind https and use its https
                            address in this list instead.
                          </p>
                        )}
                      </div>
                    );
                  })}
                  {serverProbes.length === 0 && (
                    <p className="text-[11px] text-gray-500">Looking for servers…</p>
                  )}
                </div>
                <p className="mt-2 text-[10px] text-gray-500">
                  Lists this server, everything in <span className="font-mono">public/servers.json</span>, and servers you joined before.
                </p>
              </div>

              {/* The list above is the chooser; this is only for a server it
                  cannot know about. Typing selects it, clearing falls back to
                  this page's own server. */}
              <input
                type="text"
                value={customServerUrl}
                onChange={(event) => setCustomServerUrl(event.target.value)}
                placeholder="Or type a server address: 192.168.1.24:3000"
                className="w-full bg-gray-950 border border-gray-700 rounded-xl px-4 py-2.5 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-blue-500 font-mono"
              />
            </div>

            {/* 2. Player Callsign */}
            <div className="mb-5">
              <label className="block text-xs font-semibold uppercase tracking-wider text-gray-400 mb-2">
                2. Callsign / Player Name
              </label>
              <div className="relative">
                <Crosshair className="w-4 h-4 absolute left-3.5 top-3 text-gray-400" />
                <input
                  type="text"
                  value={playerName}
                  onChange={(e) => setPlayerName(e.target.value)}
                  maxLength={18}
                  placeholder="Enter soldier name..."
                  className="w-full bg-gray-950 border border-gray-700 rounded-xl pl-10 pr-4 py-2 text-sm text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
                />
              </div>
            </div>

            {/* 3. Team Selection */}
            <div className="mb-5">
              <label className="block text-xs font-semibold uppercase tracking-wider text-gray-400 mb-2">
                3. Choose Your Team
              </label>
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setModalTeam('blue')}
                  className={`p-4 rounded-xl border text-left transition-all cursor-pointer ${
                    modalTeam === 'blue'
                      ? 'bg-blue-900/40 border-blue-500 ring-2 ring-blue-500/50'
                      : 'bg-gray-800/40 border-gray-700 hover:border-gray-600'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-bold text-base text-blue-400 flex items-center gap-2">
                      <Shield className="w-5 h-5" /> BLUE TEAM
                    </span>
                    {modalTeam === 'blue' && <Check className="w-4 h-4 text-blue-400" />}
                  </div>
                  <p className="text-xs text-gray-300">Base at North (-140m). Capture South flag.</p>
                </button>

                <button
                  type="button"
                  onClick={() => setModalTeam('red')}
                  className={`p-4 rounded-xl border text-left transition-all cursor-pointer ${
                    modalTeam === 'red'
                      ? 'bg-red-900/40 border-red-500 ring-2 ring-red-500/50'
                      : 'bg-gray-800/40 border-gray-700 hover:border-gray-600'
                  }`}
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-bold text-base text-red-400 flex items-center gap-2">
                      <Shield className="w-5 h-5" /> RED TEAM
                    </span>
                    {modalTeam === 'red' && <Check className="w-4 h-4 text-red-400" />}
                  </div>
                  <p className="text-xs text-gray-300">Base at South (+140m). Capture North flag.</p>
                </button>
              </div>
            </div>

            {/* 4. Play Over Internet Invite Link & Multi-Tab Test */}
            <div className="mb-6 p-3 bg-gray-950/80 border border-gray-800 rounded-xl space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-xs text-gray-300 font-semibold">
                  <Link2 className="w-4 h-4 text-indigo-400" />
                  <span>Play over Internet with a friend</span>
                </div>
                <button
                  type="button"
                  onClick={() => copyInviteLink(modalTeam === 'blue' ? 'red' : 'blue')}
                  className="px-3 py-1.5 bg-indigo-600/30 hover:bg-indigo-600/50 border border-indigo-500/40 text-indigo-200 text-xs font-semibold rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  <span>{copiedInvite ? 'Copied Link!' : `Copy Link (Join as ${modalTeam === 'blue' ? 'RED' : 'BLUE'})`}</span>
                </button>
              </div>

              <p className="text-[11px] text-gray-400">
                Supports real-time WebSocket, HTTP SSE fallback, and browser mesh sync. Share the invite link with a friend to play together.
              </p>
            </div>

            {/* Action Buttons */}
            <div className="flex items-center justify-between pt-4 border-t border-gray-800">
              <button
                type="button"
                onClick={() => setShowMultiplayerModal(false)}
                className="px-4 py-2.5 text-gray-400 hover:text-white text-sm font-medium rounded-xl hover:bg-gray-800 transition-colors flex items-center gap-2 cursor-pointer"
              >
                <ArrowLeft className="w-4 h-4" /> Cancel
              </button>

              <button
                type="button"
                onClick={handleDeployMultiplayer}
                className="px-6 py-2.5 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white font-bold text-base rounded-xl transition-all shadow-lg shadow-blue-600/30 flex items-center gap-2 cursor-pointer"
              >
                <Play className="w-4 h-4 fill-white" /> Connect & Deploy
              </button>
            </div>
          </div>
        </div>
      )}

      {started && (
        <>
          {/* Quick Preview & Spectator Toolbar (Top Left) */}
          <div className="absolute top-4 left-4 z-40 flex items-center gap-2">
            {!isPointerLocked && !gameState.isSpectating && (
              <div 
                onClick={handleCanvasClick}
                className="bg-gray-900/90 backdrop-blur-md px-3.5 py-2 rounded-xl border border-gray-700 text-xs text-gray-300 flex items-center gap-2 cursor-pointer hover:bg-gray-800 transition-colors shadow-lg"
                title="Click anywhere to lock pointer aim"
              >
                <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                <span><b>Click Canvas</b> to Lock Aim</span>
                <span className="text-gray-500">|</span>
                <span className="text-gray-400">Drag/Arrows to turn</span>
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
            <div className="bg-gray-900/90 backdrop-blur-md pl-2 pr-3 py-1.5 rounded-xl border border-gray-700 shadow-lg flex items-center gap-2">
              <button
                type="button"
                onClick={() => gameRef.current?.sounds.toggleMuted()}
                className={`px-2 py-1 rounded-lg transition-colors cursor-pointer ${gameState.audioMuted ? 'bg-red-600/80 hover:bg-red-500 text-white' : 'bg-gray-800 hover:bg-gray-700 text-emerald-300 border border-gray-700'}`}
                title={gameState.audioMuted ? 'Unmute game audio (M)' : 'Mute game audio (M)'}
                aria-label={gameState.audioMuted ? 'Unmute game audio' : 'Mute game audio'}
              >
                {gameState.audioMuted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
              <input
                type="range"
                min={0}
                max={100}
                step={5}
                value={Math.round(gameState.audioVolume * 100)}
                onChange={(e) => gameRef.current?.sounds.setVolume(Number(e.target.value) / 100)}
                className="w-20 accent-[#00ff88] cursor-pointer"
                title="Master volume"
                aria-label="Master volume"
              />
              <span className={`text-[10px] font-mono w-8 text-right ${gameState.audioMuted ? 'text-red-300' : 'text-gray-300'}`}>
                {gameState.audioMuted ? 'MUTE' : `${Math.round(gameState.audioVolume * 100)}%`}
              </span>
            </div>

            {gameMode === 'online' && (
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

          {/* Online Multiplayer Live Status */}
          {gameMode === 'online' && (
            <div className="absolute top-4 right-4 z-30 flex flex-col items-end gap-2 pointer-events-auto">
              <div className="bg-gray-900/90 backdrop-blur-md px-3.5 py-2 rounded-xl border border-purple-500/50 shadow-xl flex items-center gap-2.5 text-xs text-white">
                <span className={`w-2.5 h-2.5 rounded-full ${gameState.isNetworkConnected ? 'bg-emerald-400 animate-pulse' : 'bg-amber-400'}`}></span>
                <span className="font-semibold">
                  {gameState.isNetworkConnected ? `Live: ${gameState.connectedPlayersCount || 1} Player${(gameState.connectedPlayersCount || 1) > 1 ? 's' : ''}` : 'Connecting...'}
                </span>
                {gameState.transportName && (
                  <span className="text-[10px] px-1.5 py-0.5 bg-gray-800 text-purple-300 rounded font-mono font-bold">
                    {gameState.transportName}
                  </span>
                )}
                {gameState.isNetworkConnected && gameState.pingMs > 0 && (
                  <span
                    className={`text-[10px] px-1.5 py-0.5 rounded font-mono font-bold ${
                      gameState.pingMs < 80
                        ? 'bg-emerald-950 text-emerald-300'
                        : gameState.pingMs < 150
                          ? 'bg-amber-950 text-amber-300'
                          : 'bg-red-950 text-red-300'
                    }`}
                    title="Round-trip latency"
                  >
                    {gameState.pingMs}ms
                  </span>
                )}
                <span className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${selectedTeam === 'blue' ? 'bg-blue-950 text-blue-300 border border-blue-800' : 'bg-red-950 text-red-300 border border-red-800'}`}>
                  {selectedTeam} Team
                </span>
              </div>
            </div>
          )}
          {/* Scoreboard - only in multiplayer */}
          {(gameMode === 'multiplayer' || gameMode === 'online' || gameMode === 'beta') && (
            <div className="absolute top-4 left-1/2 -translate-x-1/2 z-10">
              <div className="flex flex-col items-center gap-2">
                {/* Round clock: server-driven only (offline modes have no rounds) */}
                {gameState.roundIsServerDriven && (
                  <div
                    className="flex items-center gap-3 px-4 py-1.5 bg-gray-900/90 rounded-xl border border-gray-700 text-xs font-semibold"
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
                  </div>
                )}
                {gameState.roundIsServerDriven && gameState.roundWinner && (
                  <div className="px-4 py-1 rounded-lg bg-amber-900/80 border border-amber-500 text-amber-100 text-xs font-bold tracking-wide">
                    {gameState.roundWinner === 'draw'
                      ? 'ROUND DRAWN — NO WINNER'
                      : `${gameState.roundWinner.toUpperCase()} WINS THE ROUND`}
                  </div>
                )}
                {gameMode === 'beta' && (
                  <div className="px-2 py-0.5 rounded bg-amber-500 text-black text-[10px] font-bold tracking-widest shadow">
                    🧪 BETA DEV — workshop & vehicle testing
                  </div>
                )}
                <div className="flex items-center bg-gray-900/90 rounded-xl overflow-hidden border-2 border-gray-700">
                  <div className="px-5 py-2 bg-blue-900/40 flex flex-col items-center gap-1">
                    <span className="text-blue-300 font-bold text-sm">BLUE</span>
                    <div className="flex items-center gap-3">
                      <div className="flex flex-col items-center">
                        <span className="text-gray-400 text-xs">Kills</span>
                        <span className="text-white font-bold text-xl">{gameState.blueKills}</span>
                      </div>
                      <div className="flex flex-col items-center">
                        <span className="text-gray-400 text-xs">Flags</span>
                        <span className="text-yellow-400 font-bold text-xl">{gameState.blueCaptures}</span>
                      </div>
                    </div>
                  </div>
                  <div className="px-3 py-2 text-gray-500 font-bold">VS</div>
                  <div className="px-5 py-2 bg-red-900/40 flex flex-col items-center gap-1">
                    <span className="text-red-300 font-bold text-sm">RED</span>
                    <div className="flex items-center gap-3">
                      <div className="flex flex-col items-center">
                        <span className="text-gray-400 text-xs">Kills</span>
                        <span className="text-white font-bold text-xl">{gameState.redKills}</span>
                      </div>
                      <div className="flex flex-col items-center">
                        <span className="text-gray-400 text-xs">Flags</span>
                        <span className="text-yellow-400 font-bold text-xl">{gameState.redCaptures}</span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Tactical Flag Status Badges */}
                <div className="flex items-center gap-2">
                  <div className={`px-3 py-1 rounded-lg text-xs font-semibold flex items-center gap-1.5 border shadow-sm ${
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
                  <div className={`px-3 py-1 rounded-lg text-xs font-semibold flex items-center gap-1.5 border shadow-sm ${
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
                  <div className="bg-yellow-900/90 px-4 py-2 rounded-lg border-2 border-yellow-500 animate-pulse">
                    <span className="text-yellow-300 font-bold text-sm">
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
          
          {/* Singleplayer mode indicator */}
          {gameMode === 'singleplayer' && (
            <div className="absolute top-4 left-1/2 -translate-x-1/2 z-10">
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
                {(gameMode === 'online' || gameMode === 'beta') && gameState.workshopDistance !== null && (
                  <div className="bg-gray-900/90 rounded-xl px-4 py-3 border border-amber-500/50 text-sm text-gray-200 max-w-xs">
                    <div className="font-bold text-amber-300">{selectedTeam.toUpperCase()} WORKSHOP</div>
                    <div>Team stock: {gameState.workshopStock} / {gameState.workshopCapacity}</div>
                    <div>Carried mined blocks: {gameState.depositable}</div>
                    <div className="text-xs text-gray-400 mt-1">
                      {gameState.workshopDistance <= WORKSHOP_REACH
                        ? 'Press E to deposit mined blocks'
                        : `Workshop ${Math.round(gameState.workshopDistance)}m away · east of base`}
                    </div>
                    {gameState.workshopDistance <= WORKSHOP_REACH && (
                      <div className="text-xs text-gray-400 mt-1 border-t border-gray-700 pt-1">
                        Press G to build a jeep · {JEEP_COST} blocks (max {JEEP_TEAM_LIMIT} per team)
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

              {/* Equipment */}
              <div className="absolute bottom-8 right-8 z-10">
                <div className="bg-gray-900/80 backdrop-blur-sm rounded-xl px-5 py-3 border-2 border-gray-700">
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
                      {gameState.isAiming ? '🎯 Iron Sights' : 'Right-click to aim'}
                    </div>
                  )}
                </div>
              </div>

              {/* Ammo Counter */}
              {(gameState.equipment === 'rifle' || gameState.equipment === 'smg') && (
                <div className="absolute bottom-32 right-8 z-10">
                  <div className="bg-gray-900/80 backdrop-blur-sm rounded-xl px-5 py-3 border-2 border-gray-700">
                    <div className="text-gray-400 text-xs mb-1">Ammo</div>
                    <div className="flex items-baseline gap-2">
                      <span className={`text-2xl font-bold ${
                        (gameState.currentAmmo ?? 0) === 0 ? 'text-red-500' : 
                        (gameState.currentAmmo ?? 0) < (gameState.magazineSize ?? 10) * 0.3 ? 'text-yellow-500' : 
                        'text-white'
                      }`}>
                        {gameState.currentAmmo ?? 0}
                      </span>
                      <span className="text-gray-500 text-sm">/ {gameState.magazineSize ?? 0}</span>
                    </div>
                    {gameMode === 'online' && gameState.ammoCost !== null && (
                      <div className={`text-xs mt-0.5 ${gameState.ammoReserve <= 0 ? 'text-red-400' : 'text-gray-400'}`}>
                        Pouch <span className="font-mono text-gray-200">{gameState.ammoReserve}</span> rounds
                      </div>
                    )}
                    {gameState.isReloading && (
                      <div className="text-xs text-yellow-500 mt-1 animate-pulse">
                        🔄 Reloading...
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Two steps above bottom-44: this clears the health/workshop
                  stack below even with the workshop jeep prompt and spawn
                  shield showing at once. */}
              {(gameMode === 'online' || gameMode === 'beta') && (
                <div className="absolute bottom-52 left-8 z-10 w-64 bg-gray-900/90 backdrop-blur-sm rounded-xl px-4 py-3 border border-sky-500/50 text-sm text-gray-200">
                  <div className="font-bold text-sky-300">BLUEPRINT BENCH</div>
                  <div className="mt-1 space-y-0.5">
                    {gameState.blueprints.map((crafted, index) => (
                      <div key={index} className="flex items-baseline gap-2 text-gray-400">
                        <span className="font-mono w-3">{index + 5}</span>
                        <span className="truncate">
                          {EMPLACEMENT_LABELS[crafted ?? gameState.blueprintCatalogue[index]]}
                        </span>
                        <span className={`ml-auto text-xs ${crafted ? 'text-emerald-400' : 'text-gray-500'}`}>
                          {crafted ? 'ready' : 'empty'}
                        </span>
                      </div>
                    ))}
                  </div>
                  <div className="text-xs text-gray-400 mt-1 border-t border-gray-700 pt-1">
                    {gameState.benchOpen
                      ? 'Press B to open the bench'
                      : `Bench ${Math.round(gameState.benchDistance ?? 0)}m away`}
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

              {(gameMode === 'online' || gameMode === 'beta') && gameState.manningEmplacement && (
                <div className="absolute bottom-28 left-1/2 -translate-x-1/2 z-20 bg-gray-900/90 border border-sky-500/50 rounded-xl px-4 py-2 text-sm text-white text-center">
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
                </div>
              )}

              {(gameMode === 'online' || gameMode === 'beta') && !gameState.manningEmplacement && gameState.emplacementNearby && (
                <div className="absolute bottom-28 left-1/2 -translate-x-1/2 z-20 bg-gray-900/90 border border-sky-500/50 rounded-xl px-4 py-2 text-sm text-white text-center">
                  Press F to man the gun
                  {gameState.shellGunNearby ? ` · R loads a shell pack (${SHELL_PACK_COST} blocks)` : ''}
                </div>
              )}

              {(gameMode === 'online' || gameMode === 'beta') && gameState.dismantleTarget && (
                <div className="absolute bottom-52 left-1/2 -translate-x-1/2 z-20 bg-gray-900/90 border border-rose-500/50 rounded-xl px-4 py-2 text-sm text-white text-center">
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
                    ? 'Press X to scuttle this jeep · cost returns to the workshop'
                    : `Press X to dismantle this build · ${EMPLACEMENT_DISMANTLE_SECONDS}s · cost returns to the workshop`}
                </div>
              )}

              {(gameMode === 'online' || gameMode === 'beta') && !gameState.manningEmplacement && gameState.crateNearby && (
                <div className="absolute bottom-40 left-1/2 -translate-x-1/2 z-20 bg-gray-900/90 border border-amber-500/50 rounded-xl px-4 py-2 text-sm text-white text-center">
                  SUPPLY CRATE · {gameState.crateStock ?? 0}/{SUPPLY_CRATE_CAPACITY} blocks · Press E to deposit mined blocks · G to take {SUPPLY_CRATE_DRAW}
                </div>
              )}

              {(gameMode === 'online' || gameMode === 'beta') && (gameState.jeepDriving || gameState.jeepRiding || gameState.jeepNearby) && (
                <div className="absolute bottom-28 left-1/2 -translate-x-1/2 z-20 bg-gray-900/90 border border-amber-500/50 rounded-xl px-4 py-2 text-sm text-white text-center">
                  {gameState.jeepDriving
                    ? `JEEP ${Math.ceil(gameState.jeepHp)}/${JEEP_MAX_HP} HP · ${Math.round(Math.abs(gameState.jeepSpeed))} m/s · WASD drive · Space brake · F exit`
                    : gameState.jeepRiding
                    ? 'RIDING SHOTGUN · F exit'
                    : 'Press F to board your team’s jeep (no flag carriers)'}
                </div>
              )}

              {/* Inventory */}
              <div className="absolute top-8 right-8 z-10">
                <div className="bg-gray-900/80 backdrop-blur-sm rounded-xl px-5 py-3 border-2 border-gray-700">
                  <div className="text-gray-400 text-xs">Inventory</div>
                  <div className="text-white font-bold text-xl">📦 {gameState.inventory}</div>
                </div>
              </div>

              {/* Bench menu: five builds, their prices, and a craft button per
                  slot. B at the bench opens it with the pointer released. */}
              {gameState.benchMenuOpen && (
                <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/60">
                  <div className="w-[34rem] max-w-[92vw] rounded-2xl border-2 border-sky-500/60 bg-gray-900/95 p-5 text-gray-200 shadow-2xl">
                    <div className="flex items-baseline justify-between gap-4">
                      <h2 className="text-xl font-bold text-sky-300">Blueprint Bench</h2>
                      <div className="text-xs text-gray-400">
                        Team stock <span className="font-mono text-amber-300">{gameState.workshopStock}</span> / {gameState.workshopCapacity}
                      </div>
                    </div>

                    <div className="mt-2 grid grid-cols-3 gap-2">
                      {gameState.blueprints.map((crafted, slot) => (
                        <div
                          key={slot}
                          className={`rounded-lg border px-2 py-1 text-xs ${
                            crafted
                              ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300'
                              : 'border-gray-700 bg-gray-800/60 text-gray-500'
                          }`}
                          title={crafted ? `Slot ready — press ${slot + 5} to place it` : `Empty slot ${slot + 1}`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="font-mono text-[10px] text-sky-300">{slot + 5}</span>
                            <span className="truncate">
                              {crafted ? EMPLACEMENT_LABELS[crafted] : 'empty'}
                            </span>
                          </div>
                          <div className="mt-0.5 text-[10px] text-gray-400">
                            {crafted ? 'ready to place' : 'craft below'}
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Shell packs are carried to a cannon or mortar and loaded
                        with R beside (or manning) the gun. */}
                    {gameMode === 'online' && (
                      <div className="mt-2 flex items-center gap-2 rounded-lg bg-gray-800/70 px-3 py-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline gap-2">
                            <span className="text-sm text-white">Shell pack</span>
                            <span className={`text-xs font-mono ${canBuyShellPack ? 'text-amber-300' : 'text-gray-500'}`}>
                              {SHELL_PACK_COST}
                            </span>
                          </div>
                          <div className="text-[11px] text-gray-400">
                            Cannon 5 shells / mortar 3 bombs · carrying {gameState.shellPacks}/{SHELL_PACK_LIMIT} · R beside a gun
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={!canBuyShellPack}
                          onClick={() => gameRef.current?.buyShellPack()}
                          className={`rounded-md border px-2 py-1 text-xs ${
                            canBuyShellPack
                              ? 'border-emerald-500/60 text-emerald-200 hover:bg-emerald-500/20'
                              : 'cursor-not-allowed border-gray-700 text-gray-500'
                          }`}
                        >
                          Buy
                        </button>
                      </div>
                    )}

                    {/* Ammo is bought with the same bench stock the builds use. */}
                    {gameMode === 'online' && (
                      <div className="mt-3 flex items-center gap-2 rounded-lg bg-gray-800/70 px-3 py-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline gap-2">
                            <span className="text-sm text-white">Ammo magazine</span>
                            <span className={`text-xs font-mono ${canBuyAmmo ? 'text-amber-300' : 'text-gray-500'}`}>
                              {ammoCost ?? '—'}
                            </span>
                          </div>
                          <div className="text-[11px] text-gray-400">
                            {ammoCost === null
                              ? 'Equip a rifle or SMG to buy ammo'
                              : `One ${gameState.equipment.toUpperCase()} magazine · pouch ${gameState.ammoReserve} rounds`}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={!canBuyAmmo}
                          onClick={() => gameRef.current?.buyAmmo()}
                          className={`rounded-md border px-2 py-1 text-xs ${
                            canBuyAmmo
                              ? 'border-emerald-500/60 text-emerald-200 hover:bg-emerald-500/20'
                              : 'cursor-not-allowed border-gray-700 text-gray-500'
                          }`}
                        >
                          Buy
                        </button>
                      </div>
                    )}

                    <div className="mt-3 space-y-2">
                      {(Object.keys(EMPLACEMENT_LABELS) as EmplacementKind[]).map((kind) => {
                        const spec = emplacementSpec(kind);
                        if (!spec) return null;
                        const affordable = gameState.workshopStock >= spec.cost;
                        const slotHolding = gameState.blueprints.findIndex((entry) => entry === kind);
                        return (
                          <div key={kind} className="flex items-center gap-2 rounded-lg bg-gray-800/70 px-3 py-2">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-baseline gap-2">
                                <span className="text-sm text-white">{EMPLACEMENT_LABELS[kind]}</span>
                                <span className={`text-xs font-mono ${affordable ? 'text-amber-300' : 'text-red-400'}`}>
                                  {spec.cost}
                                </span>
                              </div>
                              <div className="text-[11px] text-gray-400">{BLUEPRINT_HINTS[kind]}</div>
                              <div className="text-[10px] text-gray-500">
                                {spec.maxHp} HP · max {spec.teamLimit}/team
                                {spec.ammo > 0 ? ` · ${spec.ammo} rounds` : ' · unarmed'}
                                {spec.arc > 0 ? ` · ${Math.round((spec.arc * 180) / Math.PI)}° arc` : ''}
                              </div>
                            </div>
                            {[0, 1, 2].map((slot) => {
                              // One reason per button drives its label, title and
                              // styling. The button stays clickable so the server
                              // can answer; a disabled one looked like a dead click.
                              const block = gameState.blueprints[slot]
                                ? 'taken'
                                : affordable ? null : 'stock';
                              return (
                                <button
                                  key={slot}
                                  type="button"
                                  aria-disabled={block !== null}
                                  aria-label={`Craft ${EMPLACEMENT_LABELS[kind]} into slot ${slot + 1}`}
                                  title={
                                    block === 'taken'
                                      ? 'That slot already holds a blueprint'
                                      : block === 'stock'
                                        ? `Not enough team stock (needs ${spec.cost})`
                                        : `Craft into slot ${slot + 1} (press ${slot + 5} to place)`
                                  }
                                  onClick={() => gameRef.current?.craftFromBench(kind, slot)}
                                  className={`h-8 w-8 rounded-md border font-mono text-xs ${
                                    block
                                      ? 'cursor-pointer border-gray-700 text-gray-500 hover:border-gray-500 hover:text-gray-300'
                                      : 'border-sky-500/60 text-sky-200 hover:bg-sky-500/20'
                                  }`}
                                >
                                  {block === 'taken' ? '—' : slot + 5}
                                </button>
                              );
                            })}
                            <button
                              type="button"
                              aria-disabled={!affordable || slotHolding !== -1}
                              title={
                                slotHolding !== -1
                                  ? `Already crafted in slot ${slotHolding + 1}`
                                  : affordable
                                    ? 'Craft into the first free slot'
                                    : `Not enough team stock (needs ${spec.cost})`
                              }
                              onClick={() => gameRef.current?.craftFromBenchNext(kind)}
                              className={`rounded-md border px-2 py-1 text-xs ${
                                affordable && slotHolding === -1
                                  ? 'border-emerald-500/60 text-emerald-200 hover:bg-emerald-500/20'
                                  : 'border-gray-700 text-gray-500 hover:border-gray-500 hover:text-gray-300'
                              }`}
                            >
                              {slotHolding !== -1 ? `slot ${slotHolding + 1}` : 'Craft'}
                            </button>
                          </div>
                        );
                      })}
                    </div>

                    <div
                      role="status"
                      aria-live="polite"
                      className="mt-3 min-h-[2.25rem] rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-1.5 text-xs text-sky-100"
                    >
                      {gameState.benchFeedback || 'Pick a build and a slot.'}
                    </div>

                    <div className="mt-4 flex items-center justify-between gap-3">
                      <div className="text-xs text-gray-500">
                        B or Esc closes · Craft fills the first free slot · press 5/6/7 in the field to place it
                      </div>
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
              )}

              {/* Dynamic Tactical Crosshair & Iron Sight Reticle */}
              <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 pointer-events-none z-20">
                {gameState.isAiming ? (
                  /* High-precision ADS reticle */
                  <div className="relative w-12 h-12">
                    <div className="absolute inset-0 rounded-full border border-white/40"></div>
                    <div className="absolute inset-2 rounded-full border border-dashed border-white/20"></div>
                    <div className={`absolute top-1/2 left-0 w-4 h-0.5 -translate-y-1/2 ${gameState.targetInfo ? 'bg-red-400' : 'bg-emerald-400'}`}></div>
                    <div className={`absolute top-1/2 right-0 w-4 h-0.5 -translate-y-1/2 ${gameState.targetInfo ? 'bg-red-400' : 'bg-emerald-400'}`}></div>
                    <div className={`absolute left-1/2 top-0 w-0.5 h-4 -translate-x-1/2 ${gameState.targetInfo ? 'bg-red-400' : 'bg-emerald-400'}`}></div>
                    <div className={`absolute left-1/2 bottom-0 w-0.5 h-4 -translate-x-1/2 ${gameState.targetInfo ? 'bg-red-400' : 'bg-emerald-400'}`}></div>
                    <div className={`absolute top-1/2 left-1/2 w-1.5 h-1.5 rounded-full -translate-x-1/2 -translate-y-1/2 shadow-sm ${
                      gameState.targetInfo ? 'bg-red-500 shadow-red-500/80 scale-125' : 'bg-emerald-400 shadow-emerald-400/80'
                    }`}></div>
                  </div>
                ) : (
                  /* Hipfire crosshair */
                  <div className="relative w-8 h-8">
                    <div className={`absolute top-1/2 left-0 w-3 h-0.5 -translate-y-1/2 ${gameState.targetInfo ? 'bg-red-400' : 'bg-white'}`}></div>
                    <div className={`absolute top-1/2 right-0 w-3 h-0.5 -translate-y-1/2 ${gameState.targetInfo ? 'bg-red-400' : 'bg-white'}`}></div>
                    <div className={`absolute left-1/2 top-0 w-0.5 h-3 -translate-x-1/2 ${gameState.targetInfo ? 'bg-red-400' : 'bg-white'}`}></div>
                    <div className={`absolute left-1/2 bottom-0 w-0.5 h-3 -translate-x-1/2 ${gameState.targetInfo ? 'bg-red-400' : 'bg-white'}`}></div>
                    <div className={`absolute top-1/2 left-1/2 w-1 h-1 rounded-full -translate-x-1/2 -translate-y-1/2 ${
                      gameState.targetInfo ? 'bg-red-500 ring-2 ring-red-400/50' : 'bg-white'
                    }`}></div>
                  </div>
                )}
              </div>

              {/* Dynamic Target Range & Headshot HUD Info */}
              {gameState.targetInfo && (
                <div className="absolute top-[56%] left-1/2 -translate-x-1/2 z-20 pointer-events-none">
                  <div className="bg-black/85 backdrop-blur-md rounded-full px-3.5 py-1 border border-red-500/60 shadow-xl flex items-center gap-1.5 animate-pulse">
                    <span className="text-[11px] font-mono font-semibold tracking-wide text-red-200">
                      {gameState.targetInfo}
                    </span>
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
          {gameState.message && gameState.messageTimer > 0 && (
            <div className="absolute top-1/3 left-1/2 -translate-x-1/2 z-10 pointer-events-none">
              <div className="bg-gray-900/80 backdrop-blur-sm rounded-xl px-6 py-3 border border-gray-700">
                <p className="text-white font-medium text-center">{gameState.message}</p>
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
        </>
      )}
    </div>
  );
}

export default App;

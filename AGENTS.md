# 🤖 AGENTS.md — AI Developer & Autonomous Agent Guide

Welcome to the **Voxel FPS** codebase. This guide provides artificial intelligence agents, automated evaluation harnesses, and human developers with a complete technical architectural blueprint, directory map, collision systems reference, network protocol specification, and preview guidelines.

## 0. Scope — this repository only

Every change belongs to **this** repository, `github.com/zakker111/multiplayer_voxel_game`. A chat workspace may hold this folder inside another project's checkout (for example `pick_one_projekti`, which ignores `voxel-game/`). Treat that outer project as read-only: never edit, add, remove, commit, reset or clean a single file above this folder. Run every command with this folder as the working directory, and write scratch files here or under `/tmp`, never beside the game.

---

## 1. Project Overview

**Voxel FPS** is a full-stack, browser-based 3D voxel first-person shooter featuring Red vs Blue Capture the Flag (CTF) gameplay, fully destructible block terrain, procedural Web Audio spatial synthesis, autonomous tactical AI bots, and real-time multiplayer.

- **Frontend Tech Stack**: React 18, Three.js (`^0.186.0`), Tailwind CSS v4, Lucide React icons, Vite.
- **Backend Tech Stack**: Node.js, Express (`^5.2.1`), `ws` (`^8.21.3`), `esbuild`, `tsx`.
- **Target Runtime**: Node.js 24+ (`engines` in `package.json`; CI and the Dockerfile pin 26, the tested target) binding host `0.0.0.0`, port from **environment > `server-settings.json` > default** (`3000`; Render injects its own `PORT`).
- **Game Balance**: Server maintains a full `SERVER_BOT_COUNT` (default 20; Render pins 12) roster per team at all times — humans retiring bots on join, bot backfills spawning on leave/kick/disconnect. Entering spectator mode is not a free immortal slot: the server kills the body where it stands (`killBodyIntoSpectator`) and spawns a bot in the freed slot, and leaving spectator mode retires that stand-in and respawns the human (`returnFromSpectator`), so the teams keep the same number of bodies while somebody is watching. Spectating costs no death (`handlePlayerDeath(id, false)`), and a spectating body can never be revived: `ServerPlayer.respawn` refuses while `isSpectating`, the join path re-asserts the dead/stand-in state instead of respawning it, and neither a pending respawn timer nor `requestRespawn` brings it back.
- **Authority Model**: The server is authoritative for damage, deaths, respawns, inventories, voxel edits, and all CTF events. Clients render state; they never decide it. Death sets a 4 s `respawnTimers` entry that the tick honours; a dead player's `requestRespawn` (the client's liveness net, sent on its first dead frame) is ignored while that timer is pending, so it can never shortcut the respawn clock into an instant spawn. It is still honoured when no timer is left, so a lost `playerRespawned` event cannot strand a body.

---

## 2. File Structure & Directory Map

```
├── .github/
│   └── workflows/
│       ├── ci.yml            # GitHub Actions: lint -> build -> test on every push/PR
│       └── deploy-pages.yml  # Optional static GitHub Pages client deployment
├── .env.example              # Documented env vars (not auto-loaded); each overrides server-settings.json
├── .gitignore                # Production git ignore configuration (node_modules, dist, etc.)
├── AGENTS.md                 # This AI agent & architectural reference documentation
├── DEPLOYMENT.md             # Deployment guide (Render primary; Docker, Cloudflare Tunnel, VPS+Nginx+PM2, GitHub Pages)
├── Dockerfile                # Multi-stage production container build
├── docker-compose.yml        # 1-command Docker service definition
├── LICENSE                   # MIT License
├── README.md                 # Public GitHub repository documentation and quick start
├── index.html                # Application HTML5 entry point with responsive styling
├── package.json              # NPM scripts, dependencies, and project metadata
├── server-settings.example.json  # Settings template; copy to server-settings.json (gitignored)
├── public/.nojekyll          # Keeps GitHub Pages from running Jekyll on the client build
├── scripts/admin.ts          # Admin CLI: status/players/kick/ban/unban against the admin API
├── scripts/start-local.mjs   # One-click launcher: install → build only if dist/ is missing → hand off
├── scripts/launcher.mjs      # The launcher's argument/build-skip/port decisions (tests/launcher.test.mjs)
├── scripts/run-server.mjs    # The headless server: just runs dist/server.cjs (no install/build/UI)
├── tests/                    # node:test regression suites: voxel rules, bots, flag drops,
│                             #   spawn bounds, weapon balance, rounds, spawn shield/regen/feedback,
│                             #   server settings, host console, banner, launcher
├── server.ts                 # Single production entry: applies settingsBoot first (env > file > default),
│                             #   then Express static + WS server + admin API
├── tsconfig.json             # TypeScript compiler options
├── vite.config.js            # Vite bundler configuration with Tailwind CSS plugin
└── src/
    ├── App.tsx               # Primary React HUD UI, start menu, mode-aware loading screen
    │                         #   (tips + indeterminate bar + retry), scoreboard, ammo counters,
    │                         #   settings panel (audio, FPS toggle, key map)
    ├── index.css             # Global CSS with Tailwind CSS import (@import "tailwindcss";)
    ├── main.tsx              # React DOM bootstrap entry point
    ├── game/
    │   ├── game.ts           # Client game loop, input handling (one-click build, single-shot rifle),
    │   │                     # network handlers, server-authoritative respawn flag, spectator guards
    │   ├── networkClient.ts  # Client-side WebSocket manager for multiplayer synchronization
    │   ├── models/           # Editable visual model tables + builders (README.md in folder)
    │   │   ├── guns.ts       # First-person + bot guns, IRON_SIGHTS, gun finishes
    │   │   ├── vehicles.ts   # Jeep/tank hull, turret, guns, wheels, crew, paints
    │   │   ├── structures.ts # Emplacements (nest, cannon, mortar, crates, post) + workshop/bench
    │   │   └── kit.ts        # Shared box/cylinder/torus geometry + placement helpers
    │   ├── player.ts         # Player physics, camera controls, 9-point collision, weapon sway
    │   ├── frameProfile.ts   # Opt-in ?profile=1 frame split: update / terrain / part bake / render submit
    │   ├── sounds.ts         # Procedural Web Audio: master gain, mute/volume persistence, 3D panning
    │   └── world.ts          # Procedural 3D voxel terrain, raycasting, block damage & placement
    ├── server/
    │   ├── serverGame.ts     # Authoritative 20Hz tick loop, CTF state machines, respawn timers,
    │   │                     # ghost-input rejection, join/leave bot rebalancing, kick/ban hooks
    │   ├── serverBot.ts      # Server FSM bots (roles + ENGAGE/FLANK/CAMP/ADVANCE/GRABFLAG/RETURN/ESCORT/DEFEND/BUILD/TRENCH/RETREAT)
    │   │                     #   shares perception + gun-crew rules via src/shared/botBrain.ts
    │   ├── serverPlayer.ts   # Server player state, throttled footsteps, inventories
    │   ├── serverWorld.ts    # Server voxel storage, delta sync, unified canBuild() flood-fill
    │   ├── logger.ts         # Structured timestamped [INFO]/[WARN] logging with subsystem tags
    │   ├── banStore.ts       # Persistent bans.json store (IP/name), checked at WS upgrade
    │   ├── serverSettings.ts # server-settings.json: defaults + validation; env > file > default (pure)
    │   ├── settingsBoot.ts   # Imported first by server.ts: resolves settings, writes them to process.env
    │   ├── consoleCommands.ts # Host console (players/status/kick/ban/unban/bans/stop); pure + TTY-attached
    │   ├── banner.ts         # Startup banner (port, LAN addresses) + optional browser open
    │   └── README.md         # Server-component reference (files, env vars, simulation model)
    └── shared/
                ├── types.ts              # Shared network payloads, game state interfaces, protocols, GAME_VERSION
                ├── tuning.ts             # Gameplay tuning: bot role mix, accuracy, sorties, gun weights
                └── support.ts            # The one support/collapse rule both worlds run (SUPPORT_REACH, hasSupport, collectUnsupported)
```

---

## 3. Game Modes & Lobby

The landing page is a single screen with two buttons: **Multiplayer (Choose Server
& Team)**, which opens the lobby modal, and **Custom Match**, which starts
the offline dev match immediately. There are no Beta, Bot Match or Sandbox menu
buttons. Every mode is also reachable as a URL launch parameter (`?mode=bots`,
`?mode=spectator`, `?mode=sandbox`, `?mode=beta`, `?mode=dev`), which is how
automated harnesses start them.

1. **🌐 Online Multiplayer (`'online'` client mode)**:
   - Interactive lobby: a **probed server list** (this page's own origin, entries in `public/servers.json`, servers joined before) plus an address field for anything else, custom callsign, team pick (Blue/Red). Invite links via `?mode=online&team=red`.
     Each online row badges the build from its `/api/status` `version`: green when it equals
     the client's `GAME_VERSION`, amber with a hover title naming both when it does not, and
     `v?` when an older server omits it. A typed address that is not a listed row is probed
     on a 350 ms debounce into `typedProbe` and shows its player count and version under the
     field; selecting a mismatched server shows a warning above Deploy.
     A probe that returns `blocked` (an http origin while the page is https) is not an
     offline server: the row is outlined amber, keeps its `needs https` badge, explains
     that the browser refuses the address, and carries its own **Copy address** button
     (`copyServerAddress`, 2.5 s `Copied` state) because the row itself is disabled and
     cannot be clicked. The address opens that server directly in its own tab; the https
     address of the same server can be selected normally.
   - Server synchronizes players, positions, equipment, flag states, voxel modifications, and match scores at 20Hz. Teams are kept at a full `SERVER_BOT_COUNT` per side (20v20 by default) by retiring a bot when a human joins that team and backfilling a bot when a human leaves/is kicked/disconnects.
   - Legacy client-side bots are DISABLED in online mode (server owns all bots) to prevent duplicates.
2. **🤖 Bot Match (`'multiplayer'` client mode)**:
   - Offline local simulation with client-side tactical AI bots on Red and Blue teams across the 768m arena (only used when NOT connected to a server).
   - Runs the standard game's field systems locally: workshops, blueprint bench, emplacements, jeeps and shells (`Game.fieldSystems`).
   - Player can play as either team or enter Spectator mode (`P`).
3. **🧪 Free Sandbox (`'singleplayer'` client mode)**:
   - No bots or enemies; used for free building, terrain destruction testing, and weapon mechanics.
4. **🧪 Dev Mode (`'dev'` client mode)**:
   - The landing page's second button, or `?mode=dev`; the HUD shows a `CUSTOM MATCH` badge.
   - Offline like Bot Match and runs the same field systems, but with **20 bots a side** (`DEV_MODE_BOTS_PER_TEAM` in `src/shared/types.ts`), numbered `bot1…bot40` across both teams; server bots draw callsigns (`Bot Raven`) and name-less humans join as `Soldier_###`.
   - **Dev Mode and the dev server on `:3355` are a mirror and must stay one.** The roster size is a single shared constant: the client spawns `DEV_MODE_BOTS_PER_TEAM` per side and the dev unit sets `SERVER_BOT_COUNT` to that same number (20). Both run the same build from `main` (the dev deploy copies the public `dist/` via `DEPLOY_REUSE_FROM`), both are bots-only 20v20, and both use the standard rules and 30-minute rounds — the dev unit sets neither `SERVER_BETA` nor `ROUND_MINUTES`, because those made it play a different game from the button. The round change itself is the one deliberate asymmetry: `ServerGame.startNextRound()` regenerates the terrain, clears builds, jeeps, emplacements and workshop stock (`worldReset`) and respawns everyone at their spawns, while `Game.startNextLocalRound()` resets the clock, captures, flags, winner, tiebreaks and scoreboard rows and leaves the battlefield as it is — there is no server world offline to regenerate. `tests/localBotParity.test.mjs` pins that difference, so changing it forces the README "Dev Mode" text to be revisited. What still differs is access and convenience: the dev server is server-authoritative and passworded (`SERVER_PRIVATE=1`), allows `MAX_PLAYERS=6`, and starts the tester with `SERVER_STARTING_BLOCKS=200`. The two inventory numbers are a mirror pair, not the same number: the dev human client starts with `DEV_MODE_PLAYER_BLOCKS` (200) and its bots start with `DEV_MODE_BOT_BLOCKS` (100) from `src/shared/types.ts`, and the dev unit passes the identical pair as `SERVER_STARTING_BLOCKS=200` / `SERVER_BOT_BLOCKS=100`. So a dev-bot match starts its bots with `DEV_MODE_BOT_BLOCKS` (100) — not 200 — while only the dev human client that joins the offline dev match starts with `DEV_MODE_PLAYER_BLOCKS` (200); `tests/docs.test.mjs` compares the unit's values with those constants. Both also open their workshops at the shared 80-block `WORKSHOP_START_STOCK`, and both engineers place the same 20-block forward supply crate under the shared 3-per-team cap when the team has a human to use it; a bot-only team keeps that stock for guns and the beta ammo cache. On the public server both come from the server (20 starting blocks, 36 bot blocks unless a host overrides them). Change a roster or inventory number in one place, not two.
   - `Game.devMode` stays true for the session (`Game.gameMode` is `'dev'`, not folded into `'multiplayer'`), so the roster size and the badge stay distinguishable.
   - **N hands the round over.** It is Dev Mode's only clock shortcut: a live round takes the whistle at once (`endLocalRound`) and an intermission opens the next round (`startNextLocalRound`), so the result banner, the scoreboard reset and the round hand-off can be checked without waiting out the 30-minute clock. `Game.forceRoundHandoff()` refuses every other mode — a Bot Match keeps its clock and an online round is the server's — and the key is bound only when `Game.devMode` is set. The HUD badge names the key. **Dev Mode runs the bench ammo economy** (`Game.buyLocalAmmo` / `buyLocalShellPack` / `loadLocalShellPack`, `Game.finishReload` / `refillLocalPouch`): the same magazines, shell packs, prices, limits and whole-pack rule as the server, with `devMode` gating them so a Bot Match keeps unlimited practice ammo. Like the server, a magazine, shell pack or shell load is refused while dead, spectating or between rounds, before any stock is charged or pack spent. **A dry gun loads a carried pack by itself** (`autoShellPack` in `src/shared/gunSupply.ts`): the cannon or mortar a gunner seats, and the tank cannon its driver fires, spend that crew member's pack on the shot after the last round, and Dev Mode does the same offline, so an empty belt never waits for the load key. A bot carries no pack and keeps buying one out of team stock. Dev Mode also keeps `localPouches` — one pouch per gun, the twin of serverPlayer's `carriedAmmo`; `changeEquipment` stores the live `ammoReserve` under the gun leaving the hand and loads the next gun's, `storeLocalPouch` writes it back after a purchase or reload, and `refillLocalPouch` fills both guns on spawn and respawn. A rifle magazine therefore never tops up the SMG's pouch or vice versa; online still takes its pouch from the server. The bench rows and the pouch line render for `gameMode === 'dev'` as well as a server session. **K runs the live round clock at 60×** and back (`Game.toggleDevClockSpeed()` / `Game.devClockSpeed`): `tickRoundClock` scales only the live phase, so the 20 s intermission stays real time and its result banner can be read. K is refused outside Dev Mode for the same reason as N, and the badge names it too. **Frags run in Dev Mode and online**: `src/game/localGrenades.ts` owns the ballistic arc, ground bounce, fuse and friendly-fire-safe blast (the shared `blastFalloff`/`blastBuildHits` paths), while `Game.throwPlayerGrenade` / `updateLocalGrenades` integrate it offline and the server owns the online stack, cooldown, flight and blast (`throwGrenade` / `grenadeState` / `grenadeFired` / `grenadeExploded`), with clients drawing server frags through `onlineGrenades`. The player and each bot get 3 per life (`grenadesForMode`), restocked on respawn and `startNextLocalRound`; `botMayThrowGrenade` gates the bots and their aim scan prefers a body behind cover or a cluster inside `GRENADE_BOT_MIN_RANGE`..`MAX`. `G` throws in the field but keeps the workshop jeep and supply-crate draw actions; Bot Match and Beta never stage a frag. `tests/localGrenades.test.mjs`, `tests/onlineGrenades.test.mjs` and `tests/grenadeLoadout.test.mjs` pin the simulation, the loadout and the key routing.
   - It needs no server at all, which is how a change is checked from the static GitHub Pages build.
5. **🧪 Beta Development Mode (`'beta'` client mode)**:
   - Launched with the `?mode=beta` URL — there is no Beta menu entry; the HUD shows a Beta badge.
   - The beta feature set is the standard game now: bot matches and online play both run workshops, blueprints, emplacements, jeeps and shells. Beta remains an entry point for testing the next unreleased change; `Game.fieldSystems` (mode, not a beta flag) decides whether the workshop/vehicle systems run.
   - `Game.betaDev` (the start mode, kept beside the folded `gameMode`) marks unreleased behaviour. Today that is the jeep passenger (the second seat gets a cockpit camera with the ridden hull hidden from its own view, and the weapon keys stay live while riding) plus the beta rules below. A bot driver picking up a nearby teammate is server behaviour and applies in every mode.
   - **Beta rules** (`Game.betaDev` on the client, `SERVER_BETA=1` / `"beta": true` on the server; both default off):
     - `emplacementTeamLimit(kind, beta)` in `src/shared/types.ts` lifts **every** structure to `BETA_STRUCTURE_LIMIT` (4) per team, except the cannon, which keeps its own 3; standard play keeps each spec's `teamLimit` (MG nest 2, cannon 3, mortar 4, supply crate 3, spotting post 1, ammo cache 2).
     - The bench offers an `ammoCache` build (100 blocks, beta-only at craft and in the server's spot rules). Placing it refills every friendly mgNest/cannon/mortar within `AMMO_CACHE_RADIUS` (12 m) to `emplacementAmmoCap`. Bots on both hosts place one beside a gun that is low enough to pay for it (`gunNeedsAmmoCache`: three packs short on a shell gun, half a belt on a nest), one cache per gun, and the landing build refills the guns in reach.
     - Bots field more structures (the cap of 4 lets the AI place up to four of each kind; offline bot nests space at 30 m instead of 60) and spawn with 50 blocks (`ServerBot.spawnBlocks()`, via `SERVER_BETA`).

### Audio controls
`sounds.ts` routes every procedural effect through one master `GainNode`.
`M` (or the HUD speaker button) toggles mute; the HUD slider sets 0–100%
volume. Raising the slider while muted unmutes, and both values persist in
`localStorage` under `voxel-fps.audio-settings` (storage failures fall back to
defaults). Because browsers only allow audio after user interaction, the
`AudioContext` is created lazily on the first click/keypress, then resumed if
suspended. The HUD mirrors the state from `GameState.audioMuted` /
`audioVolume`, so the `M` shortcut and the on-screen controls never disagree.

The gear in the top-right corner opens a settings panel that renders that same
control: one `AudioControl` component is used by the HUD bar and the panel, so a
change to its markup or its write path lands in both and the copies cannot
drift. The panel's display settings are **Show FPS** and, in server-backed
sessions, **Show ping**, each with its own key: `voxel-fps.show-fps` (off by
default) and `voxel-fps.show-ping` (on by default). The FPS badge samples
`requestAnimationFrame` every 500 ms while a session is started — it counts
frames, not game ticks, and reads 0 while the browser is not producing frames.
The ping switch is not offered in offline modes, where there is no server to
measure. The chip itself renders only when the session is server-backed
(`online`, or `beta` with a server URL), connected and holding a fresh
`GameState.pingMs` sample, so offline modes never show a stale latency. `KEY_BINDINGS` in `App.tsx` is hand-written prose over
`game.ts`'s handlers; keep it to keys the HUD does not already prompt (bench and
workshop prompts, the spectator banner), because nothing derives it.

---

## 4. AI Preview & Sandbox Testing Guidelines

When evaluating, previewing, or debugging this application within automated AI harnesses or sandboxed iframes:

### URL Query Parameters for Automated Launch
The application supports direct URL launch parameters:
- `?mode=spectator`: Starts a bot match with spectator intent and enters the cinematic AI tracking spectator camera as soon as the first frame renders.
- `?mode=bots`: Automatically starts a local bot match on the Blue team.
- `?mode=multiplayer`: Alias kept for old links — same as `?mode=bots`.
- `?mode=online`: Automatically connects to the local WebSocket multiplayer server.
- `?mode=beta`: Standard game (online server or offline bot match) with the Beta (development) HUD badge.
- `?mode=dev`: Offline Dev Mode — 20 bots a side (`bot2…bot40`, plus blue's first body, the named guest `seppo`), same game as the dev server, no network.
- `?mode=sandbox`: Starts free sandbox mode.
- `?mode=singleplayer`: Alias kept for old links — same as `?mode=sandbox`.
- `?spectate=1`: Starts the chosen mode on the spectator camera (`toggleSpectator` after boot), so a harness with no pointer lock watches the AI-tracked firefight — combine with `?mode=online&server=…` to capture an online one.
- `?profile=1`: Opt-in frame profiler. Splits `Game.animate` into update (with the terrain remesh broken out), part bake and render submit, and leaves the samples on `window.__voxelFrameProfile`; add `&sink=<url>` to POST one batch there instead. Inert without the flag.
- `&team=red` or `&team=blue`: Preselects team side (default: `blue`).
- `&server=<ws_url>`: Specifies custom WebSocket endpoint.

*Example*: `http://localhost:3000/?mode=spectator`

### Pointer-Lock-Free Navigation
Because browser iframe sandboxes often restrict the HTML5 Pointer Lock API:
- **Look / Camera Aiming**: Dragging with the mouse anywhere across the canvas rotates the view without requiring pointer lock.
- **Alternative Keyboard Aiming**: Arrow keys (`ArrowLeft`, `ArrowRight`, `ArrowUp`, `ArrowDown`) steer the camera smoothly.
- **Spectator Controls**:
  - `P`: Toggles Spectator Mode on/off.
  - `C`: Toggles between **Action Combat Cam** (auto-orbits active firefights and flag carriers) and **Free-Fly Drone Cam** (WASD + Space/Shift to fly). The orbit lifts itself above intervening ground so hills cannot hide the tracked fight: `src/shared/spectatorCamera.ts` samples the sight line every 0.5 m (48 points across the 24 m orbit) plus a half-step fall margin, because six samples used to leave a thin ridge or a one-voxel build wall clipping a metre of the fight. Keep the spacing at or below one voxel and keep `tests/spectatorSightLine.test.mjs` passing if you touch the lift.
  - Entering spectator mode kills your body and hands the slot to a bot; leaving it retires the bot and respawns you at base.

### Boot & Loading Screen (`src/App.tsx`)
Starting a mode sets `gameMode` (the lobby's `handleDeployMultiplayer` for
Multiplayer, the `?mode=` launch effect for URL modes); while `!started && gameMode` a
full-screen deployment overlay shows the mode's `MODE_LOADING` name, blurb and
three field tips plus an indeterminate bar (`.loading-bar-indeterminate`,
`@keyframes loading-bar-slide` in `src/index.css`). There are no simulated
percentages and no staged timers: the overlay clears only after
`Game.start()` has rendered the first frame synchronously.
- `nextPaint()` waits two animation frames so the overlay paints before the synchronous `Game` constructor blocks the thread, with a 250 ms watchdog for hidden/throttled tabs. Do not turn this into a progress stage.
- **The lobby is its own bundle.** `App.tsx` type-imports `Game`/`GameState` only and `await import('./game/game')` inside the boot effect, so `index.html` preloads React, the icon set and CSS, and three.js plus the game chunk (464 kB raw / 97 kB brotli) download only once a mode is deployed. Measured on the built bundle: 87 kB brotli before the menu paints, against 362 kB when the lobby and engine shipped together. Do not add a static import of anything under `src/game/` to `App.tsx` or the split is undone; `scripts/verify-deploy.mjs` still reads `index-<hash>.js` as the freshness marker.
- A failed construction or first frame lands in the overlay's error state: the
  bar hides, the tips stay, and **Try again** (`bootAttempt` re-runs the boot
  effect) / **Back to menu** (`gameMode` back to `null`) are offered.
- Auto-spectate is intent-based: `pendingSpectatorRef` is set by the AI
  Spectator button or `?mode=spectator`, applied after `start()`, and cleared
  only once `toggleSpectator()` succeeds.
- `Game.start()` is idempotent and `Game.destroy()` stops and cancels the render
  loop, so a retry cannot leave the previous match ticking behind the new one.
- There is no 2-player test launcher any more. To test two clients, open a
  second tab or device with `?mode=online&team=red` (or use the in-game invite
  link).
- An online start waits on a **real** connection with two budgets, not one:
  `ONLINE_NOTICE_MS` (8 s) only adds a "still trying" line and a **Back to menu**
  button under the bar, and `ONLINE_GIVE_UP_MS` (60 s) of uninterrupted silence
  is what destroys the game and shows the dead-server card. `NetworkClient`
  re-dials two seconds after a dead transport on its own; killing the game at
  8 s threw away sessions (cold host, re-establishing tunnel) that were about
  to come up. `waitForServerConnection` resolves the moment any transport
  connects, so a late answer still starts the match.

### HUD scoreboard (hold `Tab`)
`Game.tabHeld` (set by the Tab key handlers in `src/game/game.ts`) is emitted as
`GameState.showScoreboard`; while it is true `App.tsx` renders `ScoreboardPanel`
above the death screen, so the same rows are readable while waiting to respawn.
Releasing Tab hides it — there is no toggle state to get stuck in.
- Columns are `#`, `Player`, `K`, `D`, `C` (flag captures) and `K/D`; rows sort
  by kills, then captures, then name, and the local player's row is highlighted
  with `YOU`. Own team's panel comes first (`ScoreboardData.teams`), each
  panel's header repeats its flags and kills, 🏅 marks the top flag capturer,
  and the page header names the leading team.
- **Scope is stated, not implied.** Offline (Dev Mode and Bot Match) the rows
  are the current round's: `startNextLocalRound()` clears `statsById` and the
  round tallies, while `blueKills`/`redKills` stay cumulative for the match, so
  a fresh row of 0 beside 41 team kills is correct. Online the rows are the
  server's session tally (`ServerGame.startNextRound()` never resets
  `playerStats`). The panel prints `ROWS: THIS ROUND` or `ROWS: THIS SESSION`
  with `TEAM KILLS FOR THE MATCH` for exactly this reason; keep that line in
  step with whatever the rows count. `App.tsx` decides which from one value,
  `serverBacked` (Online, or Beta with a server address), and the boot's
  `waitForServerConnection` wait reads the same value, so the label cannot
  promise a different source than the connection the boot actually waits for.
- `tests/localBotParity.test.mjs` pins the per-round reset, the per-bot crediting
  and the scope line; layout (two panels side by side at `md`, a scroll-capped
  stack below it) lives in `ScoreboardPanel` itself.

---

## 5. Arena Sizing, Spawns & Anti-Clipping System

### Arena Dimensions & Spawn Positioning
- **World Dimensions**: Arena size `WORLD_SIZE = 768` meters by default (`-384` to `+384` along X and Z; chunk-aligned at 48x48 chunks of 16m). A host can set `mapSize` in `server-settings.json` (or `SERVER_MAP_SIZE`), a multiple of 32 from 320 to 1280; `applyWorldSize()` updates `WORLD_SIZE`/`WORLD_HALF` and scales the flag stands, spawn bands and workshop centres with it. Both sides must apply the same size: the server does so in `ServerGame` from the resolved environment, and the client receives it from `/api/status` before constructing `Game` (the `init` message carries it too). The region meshes use ten 8-chunk squares an edge, which covers the largest arena and only creates the squares a map actually uses.
- **Underground**: terrain is solid from the surface (`GROUND_LEVEL = 8`) down to the bedrock layer `WORLD_FLOOR_Y = -36`; `MAX_DIG_DOWN = 44` reaches it, and the floor layer itself is indestructible: `canDig` refuses it and both `damageVoxel` implementations ignore tool rounds and blasts there, so the floor under a full-depth shaft always survives. `VOID_KILL_Y = -48` sits under the floor. The server generates the whole underground at startup; the client generates the top three layers and fills the rest of each column lazily around the player (`VoxelWorld.prepareDeepAt`), so the bigger map loads cheaper than the old shallow one. **Any removal fills the 3x3 columns around it** (`setVoxel` → `ensureColumn`): meshing only draws a face where the neighbour is not solid, so a pit dug or blown outside the player's prepared columns used to have no floor and no side walls and rendered as sky. The fill is cached in `fullColumns`, costs a Set lookup per column after the first dig in an area (~3.8 ms for the first removal in fresh ground, ~1.9 ms after, node-measured) and matches the server's terrain.
- **Flag Positions** (`BLUE_FLAG_POS` / `RED_FLAG_POS` in `src/shared/types.ts`; the base layout is authored for 640m and `applyWorldSize()` scales it, so the 768m default gives):
  - Blue Flag: `(0, y, -210)`
  - Red Flag: `(0, y, +210)` — 420m apart, so a flag run covers most of the default arena
- **Spawn Zones**: Positioned deep behind home flags to ensure safe rallies and tactical progression (768m default values; base layout scaled with `mapSize`):
  - Blue Team Spawn: `Z = -374` to `-331`, `X = ±204`
  - Red Team Spawn: `Z = +331` to `+374`, `X = ±204`
  - The nearest spawn is 121m behind the stand on purpose: at 32m defenders
    respawned onto their own flag and attackers never held it.
    `tests/spawnBounds.test.mjs` enforces ≥60m.
- **Out-of-world check**: `isOutOfWorld()` / `VOID_KILL_Y` are derived from `WORLD_SIZE`
  (`WORLD_HALF`); never hardcode a map bound — a stale `124` was what made spawns
  self-eliminate on the 768m map.
- **Guaranteed Solid Ground & Headroom**:
  - Spawning checks up to 25 candidate spots using `world.getGroundHeight(x, z)` to position entity feet exactly on the surface (`pos.y = groundY`).
  - Headspace clearance is verified at `y + 0.8` and `y + 1.6` meters to prevent entities from ever spawning embedded inside blocks.

### Rounds & the map
- **The map resets between rounds, the server never stops.** `ServerGame.startNextRound()` calls `world.resetTerrain()` (server) and broadcasts `{ type: 'worldReset' }`; clients then call `VoxelWorld.resetTerrain()`. `ServerWorld.resetTerrain()` clears `types`/`voxelObjects`/`modifiedVoxels` and re-runs generation + `levelWorkshopSites()`, so every build, crater and chipped block from the finished match is gone while the process, its sockets and all sessions stay up.
- **The client reset must stay O(edits).** It rewrites only `editedCells` back to what generation would produce; regenerating the whole 768x768 map took ~2.4 s of main thread (a freeze at every round change), and re-meshing every chunk with `update(true)` was worse. Dirty chunks rebuild through the normal per-frame budget, and `resetting` suppresses the debris that restoring blocks would otherwise spawn. Measured: 0.7 ms for a 49-cell hole plus 3 builds, all restored.
- **Every mode behaves the same.** Tool digs draw no debris and never collapse neighbours, blast debris is drawn in every mode, and the client follows the *server's* ruleset (`init.betaRules`, `Game.betaRules`) rather than only `?mode=beta`, so a host started with `SERVER_BETA=1` gives the ammo cache and four-per-team caps to every client.

### Voxel Data & Sizing
- Voxel coordinates are integer grid values: `x, y, z` centered at `(x, y, z)`.
- Voxel bounding box: `[x - 0.5, x + 0.5] × [y - 0.5, y + 0.5] × [z - 0.5, z + 0.5]`.
- Voxel size is `VOXEL_SIZE = 1.0` meter.
- Types: `0 = AIR`, `1 = DIRT`, `2 = STONE`, `3 = GRASS`, `4 = BUILT` (player-placed).
- **Falling-voxel debris** (`src/game/voxelDebris.ts`, client only): when a solid cell becomes air (`VoxelWorld.onVoxelDestroyed`, fired from `setVoxel`), a chunk is thrown out of the blast — up and away from `Game.debrisOrigin` (a shell's own crater; anything else uses the camera), with a wide lateral spread, two bounces, and a landing height sampled from the ground under wherever the chip ends up. It is a **visual system only** — one `InstancedMesh` pool of 160, outside the voxel world, so debris blocks no bullets, players and bots walk through it, and nothing can stand on it. Blocks within 45 m of the player spawn debris and rest 2 s before shrinking out; an idle frame costs one `activeCount` check, and a chip the player cannot see is skipped by the 90 m cap. **Tools draw no debris for the cell they take**: pickaxe/spade swings (yours, a teammate's or a bot's) set `Game.debrisMode = 'none'` around the removal on the client, and a `VoxelChange` carrying `by` is silent on the echo, so the dug block leaves nothing behind. **Gravity applies to how a block was removed as little as to who removed it**: `handleUseTool` (server), `usePickaxe`/`useSpade` (client) and the bot workshop miner in `updateBotLogisticsTask` all run `collapseDisconnected` once the dig is done (`collapseAndBroadcast` on the server), and the server broadcasts those cells without `by` so every client draws them falling.
- **The light count is a fixed budget** (`src/game/game.ts`, client only): one hemisphere sky fill and one directional sun. Every extra light is fragment-shader uniforms in *every* lit material, so the arena carries no point lights at all: the flag beacons are unlit voxels with their `PointLight` object left out of the scene graph, and `createMuzzleFlash` adds no light — the bright batched flash blocks and sparks are the whole flash, and the flash list stays capped at `MAX_MUZZLE_FLASHES` so a stalled loop cannot pile up parts. A per-flash light once piled up ~150 point lights while the retire loop stalled in a background tab, which recompiled the arena's `MeshStandardMaterial`s past `MAX_FRAGMENT_UNIFORM_VECTORS(1024)` and logged `useProgram: program not valid`; `tests/docs.test.mjs` fails if a muzzle light comes back.
- **Falling blocks** (`src/game/fallingBlocks.ts`, client only): a cell a collapse removed does not turn into chips, it *falls* — whole, tumbling, on the ground under wherever it drifted, then shatters into chips at the impact point and shrinks out. The world marks those removals (`VoxelWorld.isCollapsing`, set around the removals in `collapseDisconnected`), so `Game.spawnVoxelDebris` can route them to `fallingBlocks` instead of `voxelDebris`; over the socket the same thing is decided by `VoxelChange.collapsed`, which `collapseAndBroadcast` sets on every collapse it sends. Same contract as the chips: one `InstancedMesh` pool of 96, outside the voxel world, blocks nothing, idle frames cost one counter check. A tunnel still keeps its walls because its ceiling reaches the ground within the 12-block support reach, not because tools are exempt — a tower that loses its base to a pickaxe comes down, exactly as it does under gunfire. One look, not a mode: `spawn(x, y, z, type, groundTop, from)` + `update(dt, view, groundAt)`. `fallingBlocks` keeps the same shape: `spawn(x, y, z, type, groundTop)` + `update(dt, view, groundAt, onLand)`, where `onLand` is what throws the chips.
- **Frame budget:** the render loop's per-frame CPU is the thing to watch, not FPS alone (the browser tab can be vsync-throttled). Cost lives in `Game.animate`: the HUD state is pushed into React at 20 Hz only when it changed (`stateEmitTimer` behind the `lastEmittedStateJson` gate, with the round clock emitted in whole seconds), terrain regions are distance-culled against the current fog far plane (`VoxelWorld.cull`), because a fully fogged region is pure waste to draw, and a dirty chunk rewrites its own slot range of its region's merged mesh in place (`Chunk.slot.capacity`, `addUpdateRange`) instead of allocating new buffers per edit. The terrain is one merged indexed `Mesh` per 64 m region (4×4 chunks, one static bounding sphere each, `VoxelWorld.getBatch`), not an `InstancedMesh`: on the slow test GPU an instanced quad cost 5–6× a quad in ordinary geometry (10k quads: ~97 ms instanced vs ~13 ms merged in one mesh), so region buffers hold Float32 positions, Int8-normalised normals, vertex colours and Uint32 indices, spare slots zero-index their triangles, and 64 m keeps the frustum and adaptive fog able to drop regions without doubling triangle count. 1600 per-chunk meshes cost ~60 ms/frame in draw-call overhead on the reference GPU, while one map-wide mesh submitted ~1M faces even when the far half was behind the camera; regions are the middle ground. Clouds are likewise one merged `Mesh` whose `aCloudAnchor` vertex attribute wraps each cloud as one unit (a 9-cell grid, capped density), not 931 instanced boxes. Rebuilds get a time budget (`REMESH_BUDGET_MS = 2`) and always rebuild at least one dirty chunk so the queue cannot stall: the old fixed four-per-frame limit put 15 ms into one frame after a crater. A firefight's tracers and sparks are capped per family (`MAX_LIVE_TRACERS = 96`, `MAX_LIVE_SPARKS = 64`) and written into instanced batches (`effectInstances.ts`), so shot volume cannot grow the draw calls. The two per-frame hot paths stay allocation-free and skip matrix composition where they can: a spark never rotates, so `EffectWriter.pushFlat` writes the identity + translation straight into the instance buffer (64 sparks: 39.6 → 13.3 µs in a Node microbenchmark), and the tracer whiz check reuses scratch vectors instead of cloning five `Vector3`s per tracer per frame (96 tracers: 14.9 → 6.2 µs, p99 75.7 → 17.8 µs). Do not reintroduce per-particle `Object3D.updateMatrix` or per-frame `clone()` in these loops. **Chunk meshing draws faces, not cubes**: `VoxelWorld.rebuildChunk` instances one `PlaneGeometry` quad per side that touches air (rotations in `VoxelWorld.faceQuats`), so a surface block is 2 triangles instead of 12; `voxelIndices` maps a voxel to its face instances so `updateVoxelColor` still recolours on damage. This is the single biggest win on an integrated GPU (a 2013 Intel HD 4600 is vertex-bound long before it is fill-bound) — do not go back to per-voxel cubes for convenience. Measured in `?mode=singleplayer` on that GPU: 29.3 -> 60 fps (the refresh cap), p95 frame 46.6 -> 19.5 ms, triangles 3.9M -> 0.35M, draw calls 653 -> 315, and 8 ms of frame CPU with digging held at 60 fps (p95 23.9 ms). Cutting fog/draw distance is *not* the fix: the far terrain has to stay visible, which is why faces are culled instead. The HUD state is emitted at display precision — whole metres for the workshop and bench distances, whole m/s for jeep speed, 1% steps for the dismantle bar and 0.1 m for a mortar aim point (`workshopNearby` carries the exact reach check) — so walking does not serialise a new float every 50 ms and reconcile the HUD tree. Adaptive quality works on every display (`updateAdaptiveResolution` in `game.ts`): on slow frames (average over `ADAPTIVE_SLOW_SECONDS = 22 ms`) the 3D backing store steps down by 0.25 of the device pixel ratio, with a floor of `MIN_ADAPTIVE_PIXEL_RATIO = 0.35` further capped so the backing store holds at most `MAX_ADAPTIVE_LOW_PIXELS = 260000` pixels (a 1080p window settles near 0.35, a 2x screen well below 1.0; UI and CSS layout never change); a very slow window (average over `ADAPTIVE_VERY_SLOW_SECONDS = 32 ms`) also shortens the view and fog together through `WORLD_DISTANCES = [400, 300, 220, 160, 120, 90, 65]` with fog starting at 30% of that distance, because terrain cost is mostly geometry rather than fill (this is a last-resort fallback, not a fixed view cut). Quality rises back after three healthy windows (average at most `ADAPTIVE_GOOD_SECONDS = 20 ms`, so a 60 Hz vsync frame counts) once a cooldown has passed; a raise that is followed by a drop doubles the cooldown up to 120 s, so the scale cannot oscillate. MSAA is off by default on integrated and software GPUs (`gpuWantsAntialias`, probing the unmasked `WEBGL_debug_renderer_info` name); the multisample resolve on those drivers cost more than the whole scene. When the view is at or below `DECOR_HIDE_DISTANCE = 120 m`, only the clouds are hidden; the sky dome, name tags and contact shadows stay on at every view level. Bot and corpse parts bake up to `BOT_PART_RENDER_DISTANCE = INTEREST_RADIUS` (further capped by the fog wall), flags/pedestals/rings past the fog far plane are culled (`cullFlags`), and bot fine-detail batches stop at `min(55, worldDistance * 0.34)`. Opaque `BoxGeometry` parts from bots, vehicles and props are merged by look into one `InstancedMesh` per finish (`mergedBoxBucket`, `resolvePartKind`, up to `MERGED_BOX_CAPACITY = 16384` instances; unit box with per-instance scale and colour), so a full base is one draw call instead of dozens of per-part batches. Name-tag atlases use half-resolution cells (`ATLAS_SCALE = 0.5`) and upload at most once every `UPLOAD_INTERVAL_MS = 150 ms`, and the tag mesh stays visible at every view level.
- **Tone mapping is filmic for lit surfaces, not for display-ready art** (`src/game/game.ts`, `src/game/sky.ts`, `src/game/effectInstances.ts`): the renderer uses `ACESFilmicToneMapping` at `TONE_MAPPING_EXPOSURE = 1.15`, so sunlit tops, the terrain and the lit models roll off highlights instead of clipping. Unlit art that is authored as final colour — the sky-dome gradient, the baked-face clouds, the tracer/flash/spark/impact/firework effect families, the unlit flag beacon, wreck smoke, contact-shadow blobs and name tags — sets `toneMapped: false` so its palette does not shift; the lit brass `shell` family stays tone mapped. Retune a colour with one of those in mind: ACES makes mid-tone greys brighter and saturated colours richer, and the sky/cloud values are authored for linear output.
- **The first-person gun renders in its own pass** (`Game.renderWeaponView`, `weaponScene`/`weaponCamera`): the world renders first, then `renderer.clearDepth()` and a second `renderer.render` with the view-model camera copying the player camera's pose draw the gun over the finished frame, so a wall the camera touches cannot clip through it. The weapon scene carries its own copy of the hemisphere fill and sun, the weapon camera keeps the main camera's FOV and aspect (resize updates both), and `syncWeaponCamera()` runs before `shoot()` reads the muzzle's world position. `renderer.info` resets on the second render, so the frame profiler adds both passes' draw calls. Disposal collects both scenes.
- **Contact shadows are one instanced batch** (`src/game/contactShadows.ts`, `Game.updateContactShadows`): the arena has no shadow map, so a soft radial alpha quad (one baked 64×64 texture, black, `depthWrite: false`, polygon offset, `toneMapped: false`) lies on the terrain under every visible bot, remote player, spectated local body, live jeep/tank (turned by the mesh yaw and sized from `vehicleSpec`) and live supply crate (from `emplacementSpec`). All of them draw in one call; a frame with none hides the batch. The cloud-shadow shader patch is composable (`applyCloudShadow` and `attachInstanceEmissive` chain `onBeforeCompile` and `customProgramCacheKey`), so body and prop batches take the moving cloud shadow too without losing their hit-flash emissive.
- **Chunk rebuilds must stay cheap.** A rebuild scans every voxel in the chunk and its six neighbours, and used to build an `"x,y,z"` string per lookup (~11 ms per rebuilt chunk, a visible hitch on every dig). `rebuildChunk` now packs the chunk's own cells into integer keys once (`Set<number>`, `solidAt`) and does the six neighbour tests once per voxel, reusing the results for the buried test and the face mask; a rebuild is 4-6 ms. That Set is kept on the chunk and refilled (`Chunk.packed`) instead of reallocated, and `voxelIndices` stores one packed number per voxel (`first * 8 + count - 1`; a voxel's faces are emitted contiguously) rather than a `number[]`: the per-voxel arrays were most of the garbage from a full remesh. Measured on the 640 map (node, 1600 chunks, 948k faces): heap churn per five remeshes 562-600 MB -> 110-121 MB, GC pause 398-539 ms -> 260-281 ms, full remesh 1313 ms -> ~1225 ms. Two things were measured and rejected on the HD 4600, do not redo them blind: `CHUNK_SIZE 32` (rebuilds 11-15 ms, draw calls 313 -> 100, **no** fps gain, so 16 stays) and disabling shadows (no measurable gain). At the panel's 431x800 the game holds 60 fps with ~313 draws and ~345k triangles; a full 1920x1080 window is fill-rate bound at ~47 fps on that iGPU, which is hardware, not code.
- **Raycasting Coordinate Alignment**: Because voxels are centered at `(x, y, z)` with boundaries at `(x ± 0.5, y ± 0.5, z ± 0.5)`, voxel raycasting algorithms (`world.raycast` and `serverWorld.raycast`) offset the ray origin by `+0.5` (`sx = origin.x + 0.5`, etc.). This maps the voxel cubes cleanly onto the standard integer grid cells `[voxel, voxel + 1]`, guaranteeing that bullets and tools hit the exact voxel and surface boundary without offset drift.

### Entity Clearance Check (`doesVoxelIntersectAnyEntity` & `canPlaceBlock`)
Located in `src/game/game.ts` and `src/server/serverGame.ts`:
- **`doesVoxelIntersectAnyEntity(x, y, z, ignoreBot?)`**:
  Calculates the Axis-Aligned Bounding Box (AABB) of the target voxel `[x - 0.5, x + 0.5] × [y - 0.5, y + 0.5] × [z - 0.5, z + 0.5]` and checks for intersection with the player's bounding cylinder (`radius = 0.45`, `height = player.currentHeight`) and all active bots' bounding cylinders (`radius = 0.48`, `height = 1.95`).
- **`canPlaceBlock(x, y, z, ignoreBot?)`**:
  Verifies that the target voxel is supported by adjacent/ground voxels (`world.canBuild`) AND does not intersect any living entity. Blocks are rejected if any entity is inside the space.

### Bot Movement 3D Collision (`checkBotVoxelCollision`)
Located in `src/game/game.ts`:
- Checks a 9-point radial footprint at 3 distinct vertical elevations (`y + 0.15`, `y + 0.9`, `y + 1.65`).
- Uses integer grid rounding (`Math.round`) matching Three.js voxel centers.
- Moving bots test X and Z axes independently with `checkBotVoxelCollision` before applying translation.
- **Maximum Step-Up**: Bots cannot step up onto obstacles higher than `0.35m` while crouching or building (preventing climbing atop freshly placed barricades). Normal walking step-up threshold is `1.1m`.

### De-Penetration Routine (`resolveBotVoxelPenetration`)
- Runs continuously after movement steps, after block placement, and immediately before copying coordinates to the visual Three.js mesh.
- If an entity's center is somehow embedded in a voxel, it calculates the shortest escape vector to the voxel boundary and pushes the bot outward safely.
- Checks all 8 neighboring voxel columns at multiple height levels and applies smooth radial pushback if overlapping.

### Tactical Queue Spacing
- Bots queue barricades and cover at a minimum distance of `2.0m` from their current position.
- In `isBuilding`, if a bot is closer than `1.45m` to the queued block, it automatically steps backward away from the placement coordinate before setting the voxel.

---

## 6. Server-Side Bot AI (`src/server/serverBot.ts`)

Bots are authoritative server entities running a finite-state machine. The
rules they share with the offline (Dev Mode) bots — eye height, the terrain
line-of-sight ray and its tolerance, the build sight range, and the gun-crew
recruit radius / idle limit / low-HP exit — live in `src/shared/botBrain.ts`,
and both hosts import them; do not re-declare one here or in `game.ts`. The
decision models stay separate on purpose: this FSM with personality weights
online, attacker/defender/flanker tactics offline. Body sight range is still
per host (75 m here, 140 m offline) and belongs with that model split. Defaults: **20 per team** (`SERVER_BOT_COUNT`; Render pins 12), **130 HP** (`SERVER_BOT_HP`; the shared `BOT_DEFAULT_MAX_HP`, which the offline match also uses), **36-block** build budget (`SERVER_BOT_BLOCKS`), 4s respawn (same as humans). Healing is one rule for every host: `healedHp` in `src/shared/types.ts` runs in the server's health pass and in the offline match, so a body heals after `REGEN_DELAY_SECONDS` at `REGEN_RATE` wherever the match runs.

### Roles
Every bot gets a **job for life**, derived deterministically from the id hash
(no RNG draw, stable across respawns). The tactical role is read from the job,
plus one server pin for garrison bodies. The mix lives in
`BOT_ROLE_MIX.jobs`:
- **`rusher` (56%)** — assault. Commits to the enemy flag. Ignores contacts
  beyond `ASSAULT_IGNORE_RANGE` (9m) instead of duelling, runs a personal lane
  (`laneSeed`) up to ±90m wide and converges near the stand.
- **`patrol` (14%)** — assault. A tank seat is its first pick: `findTankCrew`
  sorts patrol bots ahead of the rest, so a tank reads as a crew with a job.
  With no seat free it joins the wave like a rusher. The tank preference stayed:
  tanks were crewed in every measured run.
- **`holder` (18%)** — support. Holds `DEFEND` on a post ~26m in front of its
  own flag, digs in when shot at, and intercepts carriers. It never leaves on a
  sortie, but it is not bolted down: when the nearest enemy is between
  `holderScreenInner` and `holderScreenRange` of the stand, the post steps out
  toward that enemy up to `holderScreenMetres`, and walks back to 26m when the
  band is clear. The post moves only after a `holderScreenRebuildMetres` shift,
  so its trench still gets finished.
- **`builder` (12%)** — support. Holds the same 26m home post and digs. When the
  team is behind it can hand the spade over and push (see `BOT_ADAPT`). It has
  no separate forward post: a 70m post measured the same structure count and
  the same cover spread as 26m, so the extra rule was removed. Support bots
  sprint to their home-line posts at the start of a round. A builder digs its
  own lane before it can sortie: a quiet sortie waits until its lane has a
  built wall block, so the line starts as soon as its builders arrive and a
  wiped lane pulls the defender back to dig. The base engineer takes no line
  lane; every lane is owned by a defender that is free to dig it from the
  opening seconds. A support bot also needs a built block in its lane before
  it mans a gun. Once one full lane stands, line repair refills a fully empty
  lane, including an outer lane.

`rusher + patrol` is the attack side (70%) and `holder + builder` the defence
(30%). The job is the stored field; `role` and `roleName` are read from the job
plus one server pin, so the garrison engineer and the gun crew squad defend even
when their hashed job attacks. `npm run measure:bots` reports `botJobs`, the job
mix actually fielded.

The jobs also answer the match, not only the spawn hash (`BOT_ADAPT`). When our
flag is carried or lies on our side of the field, holders and builders leave the
standing post, walk to a standing line `threatLineMetres` out from our stand on
the line to the threat, and dig there, so the trench line lands on the threat.
The line does not run with the carrier, so the post is reached and the trench is
finished; with the carrier closer in, the post is the carrier itself.
The post moves again only after the threat has gone `postRebuildMetres` clear,
so a trench still gets finished. When the team is `behindBy` captures down, the
share of builders with a spare spade (`pushBuilderShare`, two in three by a
second id-hash slice) pushes the enemy flag like a rusher. `npm run measure:bots`
reports `botAdaptation`: seconds in each mode, the bots that did it, and the
trenches raised at the threat.

Trench walls join into lines (`BOT_TRENCH`). Defenders on the home line space
their posts 9 m apart, so full-width walls touch. Straight trenches and L-trenches
dig the row behind their wall across the wall width (one block down to the
natural surface), and a home-line repair digs missing trench cells behind a
standing wall; the wall stays in front as cover. Firing bays make the position
shootable from the trench: a bay column keeps only the wall base course and gets
a raised fire step on the trench row, while the cover columns stay two courses
high. The lanes give the two teams different styles: blue cuts one centre slit
per lane, red cuts a three-slit bay (offsets -2, 0, +2); an L-trench leaves its
arm column as cover. Local bot parapets use the same team styles through
`src/shared/homeLineBays.ts`. `tests/botStructures.test.mjs`,
`tests/botTrench.test.mjs` and `tests/botTactics.test.mjs` pin the bay shapes
and team styles. A new wall links to the nearest two-high wall on its front row
and continues as a straight trench.
Only defending holders and builders link: an assault engineer builds its own
firebase, so its bunkers stay bunkers. A wall on the enemy half is never
joined. `tests/botTrench.test.mjs` pins both limits. Once one full two-course
lane stands, any home-line defender can repair any hole anywhere on the
45-column line, including a fully empty lane (even an outer lane), even while
walking to its post: the lane's assigned bot may be dead or busy. With no
complete lane left, repair stays inside the defender's own lane. It never
extends the line into a lane nothing has reached. Repair walks to the planned
gap instead of the bot's own lane centre.
After any finished structure, a defender with blocks left adds one straight
segment at its end, once per life. A support engineer keeps its annex: it
builds the main structure, then the side annex, and only then the one
extension. `tests/botEngineer.test.mjs` pins that order. `npm run measure:bots` reports `trenchLines`: built columns, separate
runs, long runs (6+ columns), mean run and the longest run. It also reports
`homeTrenchLines`: the second each home line first stood complete and its
current column count. A home-line column counts complete when every cover column
has both ground-level wall courses and every firing bay column has the base
course plus its fire step behind it (or the old two-course cover); a high stray
block is not a fire step. `--gate` fails if either 45-column line is not
complete within the 120 s early window. `npm run measure:bots` also reports
`holderDefence`: holder walking distance, the share of defend time still,
the mean post distance from the stand, and post moves, so a defence that
stops moving shows up in the soak.

Firebase engineers are assigned separately from the role split. `ServerGame.addBot()`
makes the first two bots on each team engineers, and gives a newly spawned bot the
engineer flag whenever its team has fewer than two. Only those engineers start the
assault/support firebases (panic cover remains universal), so the squad still
fights while the engineers prepare cover. Standalone/test bots fall back to a
deterministic id hash when no engineer flag is supplied. Of the two engineers,
the second is pinned to `support` — the garrison that keeps a defend post for
the forward gun — while the base engineer uses the ordinary role hash, so it can
roll `assault` and join the wave when its position is finished.

**One engineer per team is the base engineer.** The first engineer a team gets
(`engineerCount === 0` in `addBot`, not a random draw) fortifies its own stand
before it joins the wave, so a match sometimes has a bot that would rather
engineer than attack. Its work is a staged job (`baseStage`): a firing-port
bunker on the enemy-facing side of the home flag, a second position ~9m to the
side, then an MG nest (or spotting post) behind the walls; only then does it
return to its role (assault → `GRABFLAG`, support → `DEFEND`). `chooseBasePost`
scores spots 10–19m out by flatness, clear line of sight to the midfield
approach and stand-off distance, and `startBaseWork` passes an ordered
preference (`bunker-ports`, `bunker`, `l-trench`, `trench`) so the ground gets
the strongest cover it supports instead of a random plan. `doAdvance` walks it
home while `baseStage < 3` (the generic advance would otherwise retarget it at
the enemy stand). Base guns take the defensive pick — a nest whenever the team
can pay for one and has a slot, otherwise the base weights (mgNest 4, spotting
post 1.8, cannon 1, mortar 0.5, crate 0.7). The base dig skips the generic
post-dig gun (`doTrench`'s `tryGunBuild`) so that front gun cannot spend the
shared 20 s cooldown before the nest is placed. If the ground will not take a
nest, the stage retries three times at spots along the wall pulled back toward
the stand — each wait outlasting the gun cooldown (21/25/30 s) — and finishes
unarmed only then.
When
`tryGunBuild(..., 'base')` finds nothing affordable and the bench is short of
an MG nest, the bot raises `benchSupplyDue`; the next
`assignBotLogisticsTasks` pass hands it the mining task ahead of the dedicated
miners. A dig with blocks left to place is finished first, and a nest the team
is already at its limit for is not a supply job (mining buys stock, not slots).
Only a trip that actually deposits stock clears the flag and counts
(`benchSupplies`); a cancelled run leaves the request standing.

Bots build the hardware catalogue, not just the MG nest. `BotContext`
carries `availableEmplacements` — the kinds the team can still pay for and is
under its team limit for — and `tryGunBuild()` picks from it: a nest for the
firing line, a cannon or mortar for the heavy punch, and in beta an ammo cache
beside a low gun. A spotting post or a supply crate only works for a human
(the post marks enemies on the team HUD, and only a human draws from or fills a
crate), so bots are offered those two only when their team has a human player;
a bot-only team spends its stock on guns instead. The pick prefers a kind the
team has none of yet. Every armed build is crew-able: cannon and mortar shells
go through the same seat/aim/fire path a human uses, so bots gun them.
`ServerBot.emplacedByKind` records what each engineer actually placed
(diagnostics only). Dev Mode's offline AI mirrors that catalogue: on the human
team its engineer places a forward supply crate under the same 20-block cost
and 3-per-team limit, with a spacing check so the crates spread along the line,
and in beta any engineer puts an ammo cache beside a low gun and refills the
guns in reach. Offline bots earn blocks the way the server's miners do: two logistics bots a team (one on a roster under six) dig natural terrain with the pickaxe within 8 m, haul 12-block carries back, and top the shop up to `BOT_LOGISTICS_MIN_STOCK` (110), while the HQ trickle stays the 80-block floor. On top of that income the client still spends one kind per turn in a per-team rotation: MG nest, cannon, mortar, spotting post, jeep, supply crate, then back to the nest. The tank is a separate timed turn: from 1:40 the shop holds its stock until the squad can pay the 120 blocks. Each team buys one purchase per turn and the turn then passes to the next kind it can still field, so a 20-block crate or a 40-block errand cannot drain every refill and leave the 70-block nest unfunded. The rotation opens on the nest, which is what makes the opening stock arm the line before anything else; a turn that has not bought within four minutes (a dead engineer, a blocked crate spot) is skipped, so one stuck kind never stops the shop. The rotation is `jeep`, `mgNest`, `cannon`, `mortar`, `ammoCache`, `spottingPost`, `supplyCrate` (the cache turn is skipped outside beta or when no gun needs rounds, and the crate and post turns are skipped for the side without the local human): `localHardwareKind` hands the hardware turns to `updateBotNest`, which builds that kind through `localEmplacementSpot`, pays the team stock, and takes the seat of a manned kind; `botBuildsSupplyCrate` and `botBuildsAmmoCache` own the crate and cache turns. `localSpendTurnIs` / `advanceLocalSpendTurn` gate the hardware, crate and jeep callers, and `assignBotLogisticsTasks` / `updateBotLogistics` are the offline miner path; both mirror the server's numbers rather than inventing a Dev Mode economy. Bots crew all of `MANNED_EMPLACEMENTS`: a nest fires bullets (`fireNestRound`), a cannon or mortar fires `fireLocalShell` through `fireBotShell` with the mortar solved onto the target ground, and `findNestTarget` honours `spec.minRange` for their dead zone. `botLoadsShellPack` keeps a shell gun fed from team stock under the bench's whole-pack rule. Bots never walk to the bench; like the server's bots they pay the bench's prices straight from the team shop. Offline hardware is not limited to the enemy half any more: any bot outside the rear spawn zone can place an emplacement at its post, so home-line and base positions can be armed when the workshop can pay. Field works keep going while blocks last on both hosts: a bot with at least 10 blocks can start the smallest position that fits, and when its own building stack falls to half its budget it draws the workshop surplus above the logistics watermark (110, or the tank price while a tank is saved) into its stack; that reserve still pays for guns, ammo, packs and vehicles first.

The two guns are deliberately different shapes: the cannon is direct fire
(`CANNON_SHELL_SPEED` 130 m/s, so at 100 m the gun only pitches ~3°), while the
mortar lobs (`MORTAR_SHELL_SPEED` 51 m/s at 45°, a 144 m physical reach) and has
the longer range band (140 m against the cannon's 120 m). Keep those apart if
the ballistics are retuned.

A manned cannon or mortar gets a gunner zoom (right-click, FOV 40), and the
mortar HUD prints the aimed landing point (X / Z / range). Mortar rounds are
area fire: `mortarImpactPoint()` (`src/shared/ballistics.ts`) scatters the aimed
point inside `MORTAR_DISPERSION` (2.5m), clamps it back into the range band and
snaps it to the ground, so consecutive rounds at one aim point do not crater the
same tile. The blast ring is the target; the round lands inside it. The server
and offline Beta both call that helper. The hand weapon is hidden while manning
any build, and a jeep draws team-coloured crew figures in both seats. Jeep
bodywork is solid to a walking body: `vehicleBlocksStep()` in
`src/shared/vehiclePhysics.ts` is the one padded-footprint test the server's bot
context and the client call. The client routes both the local player and the
offline bots through `Game.infantryBlockedByVehicle()`, which checks the server
snapshots (`jeeps`) and an offline match's `localJeeps`; it skips a bot's own
seat and does not check `wreck`, so a destroyed jeep blocks until it is towed
and nobody walks through the husk.

Bot jeeps take their own flank lane (`BotJeepTask.lane`, stable from the bot id)
to a staging point ~115m short of the enemy stand and only then run in, instead
of driving the garage-to-stand straight line across midfield. The arrival radius
is still 75m and stuck recovery keeps its reverse/detour phases. Measured over
3×30-minute bot-only matches: arrival 63% → 81%, damaged exits 6 → 3 (16 jeeps
built each arm; exposure at 43% of driving seconds inside 60m of an enemy is
unchanged, so treat the arrival gain as modest evidence, not proof).

The tank is the second vehicle in `VEHICLES`, and one table entry drives every
mode. It costs 120 blocks, has 900 HP and a team limit of 1. It has two seats:
the driver fires the fixed cannon (10 rounds, 300 damage, 85 m) and the
passenger fires the cupola MG (3 clips of 30 rounds, 30 damage each, 110 m).
Each seat has its own arc, so a seat only bears on targets inside its limit.
The `armor` tag is `'armored'` for the tank and `'light'` for the jeep: small
arms and frags do nothing to an armoured hull, and a round that resolves on a
crew body belongs to the hull. The server, the dev server and Dev Mode all use
the same build, seat, aim, fire and armour code; only the owner of the input
differs.

A bot crew fields the tank in every mode. The server's `assignBotTankTasks()`
sends one driver and one MG gunner a side after 1:40, builds through
`buildVehicle(bot.id, 'tank')` and fires each seat through `aimTank()` and
`fireVehicle()`, so a bot uses exactly the path a human does. The errand lives
next to the jeep and logistics jobs in `updateBots`; the offline twin is
`assignBotTankMissions()` / `updateBotTankGunner()` in `src/game/game.ts`. The
`BOT_TANK_*` numbers are the same on both hosts, and `tests/tank.test.mjs` fails
if they drift. A squad saving for the tank stocks its shop to the tank price
(`botLogisticsWatermark`) and holds that stock from other bot builds, as Dev
Mode's shop turn does. A driver builds and steers the hull and fires the
cannon, and a second bot walks to the cupola and fires the MG. Both errands run
in the vehicle branch of `updateBots`, so the passenger branch must not return
early — it used to swallow the gunner errand. A bot crew aims at the nearest
enemy its own seat can bear on, not the nearest enemy overall, so a target
behind the hull does not hide the targets ahead.

### States
- **`ENGAGE`** — strafe & shoot visible enemies (LOS raycast checks, aim error, combat reaction throttle). Kites while reloading (`breakContact()`) and adds a panic column below 60% HP under fire only when it joins nearby cover.
- **`FLANK`** — swing wide around the enemy line before pushing in.
- **`CAMP`** — hold a spot, crouch, pre-aim common lanes, snipe on sight.
- **`ADVANCE`** — push toward the enemy half along lane offsets; a base engineer
  with `baseStage < 3` walks its own stand instead of the enemy flag.
- **`GRABFLAG`** — navigate to the enemy flag and take it (both hosts validate pickup inside the shared `FLAG_PICKUP_RADIUS`, 7 m).
- **`RETURN`** — carry the flag home: jinks every `CARRIER_JINK_SECONDS` toward a
  waypoint scored by terrain cover from the nearest threat, and adds to
  nearby cover between itself and pursuers.
- **`ESCORT`** — any teammate within 120m of our carrier screens it: stands
  between carrier and chase (5m out on the enemy side), fires out to 75m and
  adds to nearby cover toward pursuers within 60m. The old trail point sat *behind* the carrier, which
  is the one place a chaser never is. Carriers jink and add to nearby cover on a ~1.7s beat,
  fire back to 45m on the move, and never drop cover in their own lane.
- **`DEFEND`** — support holds its post, faces the approach, and chases a carrier
  heading for our flag; an engineer builds the post's main structure and annex,
  and a base engineer's post gun takes the defensive pick.
- **`BUILD`** — bastion + ramp near the enemy base (respects `canBuild()` + entity clearance).
- **`TRENCH`** — dig one structure from the defensive pool **between the bot
  and the enemy** (one cell every other tick). An assault engineer may dig one
  forward firebase 40-95m short of the stand; a support engineer digs its main
  position, then a side annex 10m away when the site is quiet, then one line
  extension. The base engineer
  digs its own staged home position instead (see above). Non-engineers keep
  attacking or holding the post.
- **`RETREAT`** — fall back on low HP or a close-range beating. A dry magazine is
  **not** a retreat: bots reload and keep moving.

### Defensive structure pool
`STRUCTURE_KINDS` in `serverBot.ts` offers four plans; builders pick randomly
from the ones that are affordable and viable for the ground:
- **`trench`** — adaptive-width 2-high wall (parapets, roof when pinned).
- **`l-trench`** — short front wall plus a perpendicular return arm.
- **`bunker`** — 3-wide front wall, short side walls, open back, roofed front row.
- **`bunker-ports`** — 5-wide, 3-high front wall with two head-height firing slits.

Viability checks `world.canBuild()` coverage (roof cells excluded until supported)
and, for bunkers, a roughly flat footprint (ground spread ≤ 2). Selection skips
anything costing more than the bot's remaining blocks; with nothing affordable
the bot re-plans instead of pretending to dig. `BUILD` uses the same pool.

### Stuck detection & recovery
`checkProgress()` samples displacement once per second (CAMP/TRENCH/BUILD/DEFEND
and the `GRABFLAG` rally pause are allowed to stand still). Two dead samples call `recoverFromStuck()`, which is
rate-limited to one action per 2.5s and capped at four attempts:
1. mine the blocking voxel ahead (`ctx.digBlock` → `botDig()`, 3.5m reach check),
2. otherwise re-route to a fresh sideways waypoint,
3. after four failures, clear trench/build plans and the defend post and re-plan.

### Intelligence Behaviors
- **Revenge targeting**: last damager gets short-term priority.
- **Flag-carrier priority**: bots hunt the enemy carrier and defend their own.
- **Escorts**: a pickup flips nearby teammates into `ESCORT` (this is what turned
  pickups into captures — solo carriers died in the first seconds of the run).
  Escorts now *interpose* between carrier and chase and answer fire to rifle
  range instead of trailing behind the carrier.
- **Dropped-flag continuation**: a dead carrier leaves the enemy flag on the
  ground. Any bot within 110m re-tasks to `GRABFLAG` on the drop point (a 45m
  reactive override), so a failed steal is contested instead of lying idle
  until it returns itself — that idle window was most of a long objective
  drought. The carrier-priority target score also eased from 0.5 to 0.65 so a
  bot does not ignore the rifleman 10m away to chase a carrier 70m out.
- **Kiting**: weapon-aware spacing (rifle holds ~34m, SMG closes to ~9m), break
  contact while reloading, and panic cover when caught in the open. Panic cover
  (`buildPanicCover`) only adds a column when a cardinal neighbour holds a full
  two-block solid face (a wall, bunker or cliff): a lone two-block column in
  the open gave little cover and left thin spires across midfield.
- **Humanisation**: switching to a new target costs a randomised 0.25–0.55s
  reaction beat before the first shot; aim must settle inside an ~8° cone; hit
  chance falls off with distance (rifle 92% / SMG 80% at close range); strafe
  direction flips occasionally; and bots reload/kite instead of duelling on an
  empty magazine.
- Transition guard protects multi-tick jobs (TRENCH/BUILD) from random re-decisions while keeping legitimate exits (RETURN/RETREAT) open.
- Bots respect the same anti-clipping pipeline as players (`canPlaceBlock`, de-penetration, step-up limits).
- **Objective commit**: a bot in `GRABFLAG` only abandons the run for enemies inside
  `OBJECTIVE_COMMIT_RANGE` (24m) and only retreats below `OBJECTIVE_RETREAT_HP` (15%),
  and it fires on the move. Before this, any visible enemy (75m) cancelled the run.
- **Rally staging**: a `GRABFLAG` runner with no teammate within 18m and no enemy
  within 25m pauses for up to 2.5s when 110–200m from the stand, letting the next
  wave form up. The timer is capped and resets on respawn. `checkProgress()`
  treats that pause as stationary by design: it used to fire 2.1s into it and
  drop the run for a 4s `ADVANCE`, which was 86% of the stuck recoveries on
  blue flag runs and half of all run abandonments.
- **Escape probe and pathfinding (2.10.0)**: `pitEscape` in `src/shared/botTactics.ts`
  scans the four cardinals and four diagonals (`PIT_ESCAPE_SIDES`), picks the
  lowest rim (nearest on a tie, cardinal first) and cuts the nearest column on
  that line. This is the one deliberate heightmap "cheat": the probe reads
  ground beyond what the body can see, so a diagonal crater corner is found
  instead of digging at the taller wall beside it. `recoverFromStuck` and
  `planRoughGround` call `transition()` before setting the waypoint, so the
  fresh escape heading is no longer cleared. `moveTo` probes ±22.5° and ±67.5°
  in addition to 0/45/90°, and falls back to `chooseHeading` before giving up a
  step. Offline `walkBotToward` tries both sides and `chooseHeading`, and a
  refused step returns `false` so the normal AI and escape probe take over.
- **Gun crews and shell resupply (2.10.0)**: server squad slots 6–8 are pinned
  to `support` as a gun-crew squad. `doDefend` anchors a crew bot's post near a
  squadmate with `manningGun` within 45 m; `doManGun` leaves the seat to
  resupply when a shell gun is down to its last pack, HP is above 35% and team
  stock can pay `SHELL_PACK_COST`, and a dry gun sends the bot to `ADVANCE` so
  `supplyGun` can refill it. `GUN_SUPPLY_STATES` includes `DEFEND`. Offline
  bots get the same gun-crew squad (slots 6–8, support), any free non-building
  bot can run a shell pack, and the crew holds near the nearest friendly manned
  emplacement within 90 m.
- **Quality pass (2.12.0)**: **Bot fixes found by audit.** A rolled bot miss now
  really misses: the aim vector is pushed 2-3 m beside the target and
  `botShoot` checks the shot ray (`shotRayMissDistance`) before applying damage,
  so accuracy, falloff and cover matter. Duel strafing obeys `stepBlocked` and
  the one-voxel step rule instead of sliding through walls. The synced
  `isShooting` flag clears after the 100 ms pulse and on respawn. The tank
  detail refreshes its progress clock during the gunner hold and only waits
  while a live gunner errand exists; an empty tank with no driver errand ends
  the gunner errand instead of walking to it forever. Dead unreachable code at
  the end of `chooseObjective` was removed. **Editor:** Escape in a text field
  blurs the field instead of closing the editor, Delete/Backspace removes the
  selected voxel, arrow/button nudges use one step and snap to the grid, undo
  coalesces nudge/number/colour edits, Reset model keeps shared `crew` parts,
  the preview has a Reset view button, pinch zoom, cached drag objects and
  rotated occupancy ghosts. **Visuals and performance:** sky dome and clouds
  now run through the same filmic tone map as fogged terrain (no horizon seam),
  contact shadows look down from the feet (`getGroundHeightBelow`) and are
  memoised per frame, shell meshes share one geometry/material per gun kind,
  name tags write UVs in place, `broadcastState` skips snapshot work when no
  clients are connected, and `markFullRange` (`src/game/updateRange.ts`)
  rewrites one buffer-range object instead of allocating one per batch
  attribute per frame (the part-bake p99 probe dropped from ~4.3 ms to
  ~1.9-3.1 ms over three runs). **Modding:** `src/shared/tuning.ts` holds the
  most-tuned bot numbers (role mix, accuracy, sorties, gun weights);
  `public/model-overrides.json` lets voxel model edits
  be shared with every player (browser edits win); the editor banner points to
  both routes and warns that the body table takes design parts, not exported
  voxels.
- **Performance pass (2.13.0)**: **Fixed the 2 fps frame crash.** `markFullRange` (`src/game/updateRange.ts`) wrote `updateRanges.length = 1` on Three's empty range list, leaving an undefined hole; Three's `updateBuffer` reads every entry's `.start`, threw on each attribute upload, and the renderer retried every frame. It now fills a reusable range object from a `WeakMap` and pushes it into a cleared list; `tests/botParts.test.mjs` pins dense, reused ranges. **Terrain and clouds are merged geometry:** each 64 m region is one indexed `THREE.Mesh` (Float32 positions, Int8-normalised normals, vertex colours, Uint32 indices, dynamic usage, quads patched by `addUpdateRange`), replacing per-region `InstancedMesh`es that cost 5–6× more per quad on an integrated GPU; clouds are one merged `Mesh` with an `aCloudAnchor` wrap shader and a 9-cell grid. **Props and bot parts are distance-culled:** `bakePartSources` takes a `view` (`x`, `z`, `maxDistance`, `detailDistance`); every source past the current fog distance leaves the bake, bots past `BOT_PART_RENDER_DISTANCE = 200` leave earlier, and past `BOT_PART_DETAIL_DISTANCE = 55` only their body boxes stay (each bot's gun, spade and build-block voxels are marked `botPartFine`). **Adaptive quality:** slow windows (>30 ms average) lower the render pixel ratio down to 0.5 (or lower on large windows via the 260,000-pixel budget), very slow windows (>45 ms) also shorten the view/fog through `[400, 300, 220, 160]` m, and healthy windows raise it back with the backoff. Measured in the cloud test browser (WebGL reports Intel HD Graphics 520, 502×788 CSS window): right after the `updateRange` crash fix a full frame took ~826 ms (~1 fps); after this pass live gaps are ~28–36 ms (~28–35 fps) at the lowest adaptive level (160 m fog, 251×394 backing store, ~91 draw calls, 682 instanced boxes, ~4 ms JS), and a forced-sync GPU frame is ~25 ms (world ~13 ms, part batches and boxes the rest). **Version 2.13.0.**
- **Performance pass (2.13.1)**: **Cut integrated-GPU cost after the crash fix.** MSAA is disabled when the renderer reports an integrated or software GPU (`gpuWantsAntialias`), which removed the multisample resolve from every frame. The adaptive quality floor drops from 0.5 to 0.35 pixel ratio, the slow thresholds tighten to 22 ms / 32 ms and the view ladder adds 120, 90 and 65 m levels; at or below `DECOR_HIDE_DISTANCE = 120 m` the clouds, contact shadows, sky dome and name-tag mesh are hidden, and flag decor past the fog is culled every frame (`cullFlags`). Name-tag atlas cells are half resolution and texture uploads are throttled to one per 150 ms (`nameTags.ts`, `texSubImage2D` fell from ~17.8% to ~2.4% of a V8 profile). Opaque `BoxGeometry` parts of bots, vehicles and props now share one `InstancedMesh` per material finish (`mergedBoxBucket` / `resolvePartKind`, unit box with per-instance scale and colour), replacing dozens of per-part batches with one draw call. Measured in the cloud test browser (WebGL reports Intel HD Graphics 520, 502×788 CSS window): JS per frame fell from ~6.7–8.2 ms to ~4.6–5.4 ms, main-scene draw calls from ~91 to ~5–6 at the lowest adaptive level (65 m fog, 175×275 backing store, 0.35 pixel ratio, MSAA off), and a forced-sync GPU frame from ~25 ms to ~6 ms. The live frame gap is now ~19–20 ms at p50 (~50 fps) with occasional host long tasks of 50–100 ms that also occur when only clearing the WebGL canvas. **Version 2.13.1.**
- **Performance pass (2.13.2)**: **Bot and prop part batches are merged geometry.** `createPartBatch` (`src/game/bodyParts.ts`) now builds one ordinary indexed `Mesh` per part kind instead of an `InstancedMesh`: buffers are sized up front for the batch capacity, a static index buffer repeats the part template for every slot, and the per-frame `bakePartSources` transforms each visible part's positions and normals into world space, skipping hidden parts and setting `drawRange` to the used part count. Per-part paint is written to a `color` vertex attribute and per-part flash glow to the vertex `instanceEmissive` attribute (the shader patch and its program cache key keep their names); both arrays are only rewritten and uploaded when a slot's tint or glow changes, while positions and normals mark their used range every frame. `mergedBoxBucket` still shares one unit-box batch per material finish, so opaque boxes across bots, vehicles and props draw in one call. Tests updated to match: `tests/botParts.test.mjs` harness builds real merged batches, expects 92 entries with 10 hidden tool parts skipped (82 visible parts per body, 30 bodies = 2460), checks draw ranges and non-instanced meshes, and verifies hidden tools draw when shown; `tests/vehicleModels.test.mjs` counts only visible parts; `tests/clientPerf.test.mjs` and `scripts/measure-client.mjs` report merged batches and parts. Measured in the Node client probe (13 bots + 6 props): 125 draw calls (66 merged part batches, 1402 parts), bake p50 0.99 ms, p99 2.26 ms (budget 4 ms), within all budgets. Browser check at the lowest adaptive level: no runtime errors, one merged Lambert batch holds ~415–570 parts, JS ~4.4 ms per frame. **Version 2.13.2.**
- **Editor and bot fixes (2.15.0)**: **Blank starter model.** The model editor opens on `Blank model` (`BLANK_MODEL_ID = 'blank'`, override key `custom:blank`) in a new first category `Custom & Blank`, with no default voxels. `+ New blank model` clears the saved blank voxels (asking first when any exist) and opens the empty canvas. `EditorGroup.sourceFile`/`sourceTable` are optional: the blank model hides the source route and says it is not in the game source. Blank voxels save in the browser, survive a page reload, and Download JSON then Import JSON restores the same voxels (checked in the live editor). The model list counts saved voxels instead of default voxels, so the blank model shows its real count. **Fine sight edits:** held models (first-person guns and tools, bot tools) opt out of ground snap with `EditorGroup.groundSnap: false`, and the snap steps add 0.01 m and 0.02 m so iron sights move in small steps on the aim line. **Bot fixes:** `enemyFlagAway` (used by `chooseObjective`, `doGrabFlag` and the stand-wait check in `checkProgress`) treats the enemy flag as away only when it lies on the ground, this bot carries it, or a teammate carries it. Before, it checked `cand.team !== this.team`, so an enemy running with our own flag made the AI think the enemy stand was empty. A `GRABFLAG` runner at the empty stand turns to `ESCORT` or `ADVANCE` at once while a teammate carries the flag, instead of waiting out its state timer. A base engineer that leaves its site now clears `siteHoldStamp` as well as `siteHoldSince`, so the hold clock restarts on return instead of expiring on the first tick back; the hold wait (`BASE_SITE_HOLD_SECONDS = 55`) and the bench-supply wait (`BASE_SUPPLY_PATIENCE_SECONDS = 20`) are bounded, the no-flag dig probes cover 1.4-3.4 m and both sides, and a body that stopped dead asks `planRoughGround` after the probes. `tests/voxelModelsRule.test.mjs` covers the blank model, its override key and the held-model ground-snap opt-out; `tests/botStructures.test.mjs` pins the flag-away team check and the hold-stamp reset. **Test fix:** `tests/sessionCount.test.mjs` polls the roster until the full-bot baseline (and the post-leave roster) instead of a fixed 600 ms sleep, which raced a slow bot refill under load. `npm run lint` and `npm run build` pass; full `npm test` is 987 tests, 986 pass, 1 skipped. **Version 2.15.0.**
- **Human-like bot AI (2.16.0)**: **Flag-taken response.** Every bot notices an enemy carrying its flag within `CARRIER_HUNT_RANGE = 85` m (just past the 75 m sight range, like a team hearing the "flag taken" call) and breaks toward the carrier when no enemy is in sight. A `DEFEND` guard cuts off the carrier ahead of the nearest visible rifleman instead of holding its post or duelling the closer body, and a dropped friendly flag is answered from 95 m instead of 60 m. **No false stuck during a duel:** in `checkProgress`, `ENGAGE` and `CAMP` bots no longer count as "crawling" when their strafe swaps side and the net step is small (measured: 63 ENGAGE recoveries in 5 minutes became 0), which used to send `planRoughGround` into `ADVANCE` and break off the fight. **Recovery keeps the state:** `planRoughGround` and the generic stuck relocation keep a `RETREAT` or `ENGAGE` bot in its state, and a retreating bot's planner goal is home base instead of the enemy flag. **Measured** over eight 10-minute 20v20 headless matches, before → after: flag pickups 11.4 → 16.0, captures 3.5 → 4.1, returns 6.4 → 8.5, stuck recoveries 490.9 → 371.4, deaths 138.4 → 140.0, blocks placed 2986 → 3060. Three other retreat ideas were measured and rejected: a fighting withdrawal to cover that shot back while kiting (8.0 pickups), return fire while running home (9.4) and an 11 s retreat window (10.0). `tests/botRoles.test.mjs` covers the strafe-stuck rule, the retreat heading and leg handover, the stopped-duelist recovery, the carrier chase and its carriers/retreat exclusions, the far-carrier guard and the defender cutoff. **Review pass fixes:** a hole escape (`recoverFromStuck` pit branch) and `abandonStalledTask` no longer switch a `RETREAT` or `ENGAGE` bot to `ADVANCE`; a squad build helper in `BUILD` is not pulled off its pending blueprint, and a helper's finished half no longer credits the wrong structure kind, tries to place a gun, or starts an annex of its own. `tests/botTeamwork.test.mjs` covers the helper rule. `npm run lint` and `npm run build` pass; full `npm test` is 998 tests, 997 pass, 1 skipped. **Version 2.16.0.**
- **Gun rectangles editable freely (2.16.3)**: **Why gun boxes felt untouchable.** The rifle and SMG iron-sight rectangles lived in a separate `Iron sights` editor group and a separate override key (`fp:<type>:sights`). In the main gun view they were drawn as context boxes you could not drag directly, and a quick drag across groups did nothing. **Fix.** Each gun is now one editable list (`Voxel parts`) and one override key (`fp:<type>`): body and iron sights are 46 boxes for the rifle and 58 for the SMG. Any rectangle can be selected, dragged, resized, recoloured or deleted in one pull. Old body-only and sight-key saves are merged when loaded, and older exported envelopes with `fp:<type>:sights` still import. **Tests:** one new test in `tests/botParts.test.mjs` checks the single editor list, moved sight post and no duplicated boxes on player and bot guns; four snapshot tests in `tests/defaultExports.test.mjs` lock the default body (37 boxes), spade (23), pickaxe (11) and MG Nest (10) to the exact exported box sizes and positions; full `npm test` is 1018 tests, 1017 pass, 1 skipped. **Version 2.16.3.**
- **Invisible bot voxels and exported default models (2.16.2)**: **Why boxes went missing.** The bot rig builds boxes in shared batches keyed by part `kind`, and `Game.resolvePartKind` caches one geometry, scale and colour per kind from its first box; when a later box reused a kind with a different size (the exported upper legs vs lower legs, both `leg-${team}`), it drew with the first box's size instead of its own. Separately, the body, gun and vehicle colour/material lookups threw on an unknown or missing key, which aborted the whole builder so no boxes of that model appeared. **Fixes.** `createBotRig` now gives each different size/colour under the same kind its own batch key; `bodyColor`, `firstPersonMaterial`, `botPartFromGun`, `vehicleColor` and `vehicleMaterial` fall back to visible paints, and `geometryOf`/`geometryKey` fall back to a visible 0.25 m box for an unknown shape. **Master's exports are now the defaults:** `body.ts` holds his 37-box body directly (`BODY_DESIGN`/`BODY_MODEL`, no second voxel pass; top torso voxel and taller upper legs kept), `models/fp-spade.json` (23 boxes) and `models/fp-pickaxe.json` (11 boxes) are imported directly, the MG Nest keeps his 10 boxes exactly (post tint `0x555b63`), and `models/fp-rifle.json` was already identical to his export. The `${team}` literal was already resolved, unnamed parts were already built under their group, and the duplicated export envelope entries were not built twice; those were checked and not the cause. **Tests:** 3 new tests in `tests/botParts.test.mjs` (split leg batch, unknown body colour, unknown gun material); full `npm test` is 1013 tests, 1012 pass, 1 skipped. **Version 2.16.2.**
- **Code audit fixes and performance pass (2.16.1)**: **Bot AI fixed in two places.** `chooseObjective` set the dropped-friendly-flag waypoint before `transition()` cleared it; it now changes state first and only sets the waypoint and `wanderUntil` when the state becomes `ADVANCE`, so the drop leg is actually walked. `refillBlocks` (death/respawn) now resets `digPlan`, `assistingBuild`, trench pace/cell, `lastStructureKind`, `botState` to `ADVANCE`, `stateUntil` and waypoint/campSpot/flankPoint, so a respawned bot no longer keeps a dead build or trench task. **Logistics bots stuck fixed.** A miner whose body is owned by a logistics task is skipped by `botUpdate` recovery; the task's `walkTo` now tracks walk progress (`still`, `anchorX/Z`), ends the task and sets a 10 s `botLogisticsCooldown` (`BOT_LOGISTICS_STUCK_SECONDS = 4`) when pinned, and a full-load `gather -> return` phase retargets the workshop instead of a stale dig cell (long policy stalls fell from 444–522 s to none in the beta simulation). **Server fixes.** `checkFlagCaptures` now credits `flagReturns` when a carrier walks over its own dropped flag; `ServerWorld.setVoxel` only lowers `columnTop` when the edited cell is the top cell (`y === columnTop`), not for air placed above it. **Editor and shared model fixes.** `normalizeOverrideMap` (`src/game/modelOverrides.ts`) accepts both the editor's Download JSON envelope (`overrides` + `groups`) and a flat keyed map; `loadSharedModelOverrides` has a 3 s fetch timeout; `restoreModelOverrides` keeps undo/redo on shared-matched keys; the editor reads imports through the new pure `readImportedModel` (`src/editor/modelFile.ts`), avoids deep-cloning the model store per render (`getModelParts`), and its banner, README and models README say the downloaded envelope loads as-is. **Performance pass.** `writeBatchPart` (`src/game/bodyParts.ts`) caches each slot's last world rotation and skips the normal pass and normal buffer upload when a part only translates (regression test in `tests/botParts.test.mjs`); the client probe (`tests/support/clientPerf.entry.ts`) warms the JIT and reports the steadiest of three timed trials for the two machine-dependent timings (part bake and effect write), with the same budgets. Measured: `measure:tick --check` 0.82 ms/tick, 145 KiB/s per client, 247 B median player update (all within budget); `measure:client --check` 125 draw calls, 67 materials, bake p50 ~0.45 ms and p99 0.6–3.2 ms over 10 runs (p99 3.7–11.2 ms and failing 3 of 6 runs before the rotation cache and trials), effect write p99 0.07–0.23 ms, all within budget; 10/10 `--check` runs passed. **Simulation battle:** `node scripts/beta-simulate.mjs 10 10 2 10 12345` reproduces byte-for-byte (fixed `bot_sim_<team>_<i>` ids in `addBot`): 2 matches, 2 rounds, 6 captures, 14 pickups, 118 bot deaths, 0 zero-capture rounds, 43 emplacements, 987 rounds fired, 17 jeeps built / 8 arrived, 374 stuck recoveries, worst movement stalls 54 s in ESCORT (run 1) and 19 s in RETURN (run 2), 0 stalls of 20 s or more in run 2 (was 522 s). **Tests:** 1010 tests, 1009 pass, 1 skipped, 0 fail; 12 new tests (2 in `tests/botRoles.test.mjs`, 1 in `tests/flagDrops.test.mjs`, 1 in `tests/voxel.test.mjs`, 2 in `tests/logistics.test.mjs`, 5 in `tests/editorModelFiles.test.mjs`, 1 in `tests/botParts.test.mjs`). **Version 2.16.1.**
- **Graphics and performance pass (2.14.0)**: **Crisp voxel terrain and a sharper image.** `src/game/world.ts` gives the shared terrain Lambert material a tileable 16×16 nearest-filtered detail map (`createTerrainDetailTexture`: red = top speckle, green = side strata/cracks) sampled per fragment from the interpolated world position and axis-aligned normal. Greedy-merged quads therefore get one crisp pixel block per voxel, with a dark one-texel bevel seam and an inner highlight, without new geometry, draw calls or materials. Grass tint is detected from its green/red vertex colour (`step(diffuseColor.r * 1.6, diffuseColor.g)`); the lower 78% of every grass side and the underside blends to dirt while the top 22% stays green, so grass blocks read as green caps over brown soil. Both shader patches chain with `applyCloudShadow` and keep distinct cache keys. **Adaptive sharpness:** `MIN_ADAPTIVE_PIXEL_RATIO` is 0.5 (was 0.35) and `MAX_ADAPTIVE_LOW_PIXELS` is 640,000 (1080p holds 0.5, 1440p ~0.42, 4K ~0.28; an Intel/software 502×788 window now renders 251×394 instead of 175×275). `Game.syncCanvasSharpness()` switches the canvas to `image-rendering: pixelated` whenever the backing store is below the display's native pixel ratio, so the 2× upscale is nearest-neighbour and block/weapon edges stay crisp instead of blurring. At the minimum ratio, a slow adaptive window (>22 ms average, under ~45 fps) now also shortens the terrain view distance, because there is no cheaper pixel scale left to try. The sky dome and contact-shadow batch are no longer hidden at short view distance; the sky zenith/sun glow are deeper, fog starts at 0.42× distance (was 0.3), and the scene and weapon lights use sun 1.25 / fill 0.78 with tone exposure 1.12. **Performance pays for the pixels:** `WreckSmokeSystem` (`src/game/wreckSmoke.ts`) batches every burning wreck's 16 puffs into one `InstancedMesh` (7 wrecks = 1 draw / 112 instances instead of 7 draws; columns swap slots on removal), and `VoxelDebrisSystem` fills free slots from index 0 and sets `mesh.count` to the highest live slot, so 24 live chips draw 24 instances instead of the 240-slot pool (`tests/voxelDebris.test.mjs` pins count 24 → 0 → 1). `npm run build` passes; `npm run measure:client -- --check` passes with 125 draw calls, 67 materials, part bake p99 ~2.9 ms and effects 10 calls / 0.29 ms p99 write; `npm run measure:tick -- --check` passes with 0.73 ms simulation per tick and 0.099 ms broadcast per client; full `npm test` is 985 tests, 984 pass, 1 skipped. Browser check on the cloud VM (Intel HD Graphics 520), 502×788 CSS window at the 0.5 floor (251×394 backing): terrain detail, grass caps and side dirt visible, sky/clouds and contact shadows drawn, no shader or game errors; nearest-neighbour upscale selected. At 160 m the frame gap was p50 ~20.8 ms / p95 ~26.8 ms; after the new minimum-ratio step settled at 120 m it held p50 16.7 ms / p95 19.1 ms (~60 fps) with 4.8 ms JS, 46 draw calls and a forced-sync render of ~2.4 ms. At a fixed 0.35 scale the same scene measured p50 ~19.6 ms at 160 m, so 0.5 costs roughly 2–3 ms before the view step, which then keeps a weak GPU at 60 fps instead of dropping to the old 32 ms cliff. The only console errors were the preview proxy's failed Vite HMR WebSocket, not the game. **Gun voxels are clickable in the model editor:** `src/editor/ModelPreview.tsx` guards `setPointerCapture` (it throws when the pointer is already gone, which killed the click before a part was selected) and, when the exact ray misses, samples a ring of rays 4 px and 8 px around the pointer. Gun and tool voxels are a few centimetres across, so a click 1–2 px off used to start an orbit instead. Walking a 171-click grid over the rifle now selects 22 distinct parts (8 before), and a drag moved a voxel and saved the override. **Version 2.14.0.**
- **Bot, pathfinding and map pass (2.11.0)**: **Fixed hole escape on the server.**
  `ServerWorld.getGroundHeight` answers the top solid cell + 1, but the shared
  geometry in `botTactics.ts` is written for the client `VoxelWorld` answer
  (top solid cell + 0.5). `recoverFromStuck`, `isEnclosed`, `planRoughGround`
  and the `moveTo` heading fallback now pass `position.y - 0.5` and
  `getGroundHeight - 0.5`, so `pitEscape().wall` names the solid rim cell the
  spade can cut instead of the empty cell above it. Before the fix a bot in a
  3x3, four-deep crater ground at the wall for 20 s and cut nothing; after it
  it cuts one block and climbs out in ~3.5 s. `tests/botStuckStates.test.mjs`
  locks this in, and `tests/botTactics.test.mjs` locks the 8-way diagonal rim.
  **Bot balance at 20v20 on 768m:** the role hash is 70% assault (was 60%),
  assault runners no longer cut a foxhole on every life unless pinned or an
  engineer, support sorties leave sooner and stay out longer (14s cooldown,
  12s window), the gun-crew squad (slots 6–8) may emplace the guns it crews,
  and base emplacement weights favour cannon and mortar over a fourth nest.
  Measured in one 20-minute 20v20 run: 6 captures, 13 pickups, 240 deaths
  (before the pass on the same setup: 4 pickups and 1 capture in 10 minutes,
  and 9 pickups / 6 captures in 20 minutes). **Measured in play:**
  `npm run measure:bots` now reports `emplacementsBuilt`, `botGunCrew`
  (seconds and peak crew per gun kind) and `shellPacksLoaded`; that run
  showed bots holding cannon seats (1195s, peak 2) and mortar seats (884s,
  peak 4), with 43 shell packs loaded from team stock (13 cannon, 30 mortar).
  **Editor:** the model list has a search box; the arrow keys nudge the
  selected voxel by the snap step (Shift+↑/↓ lifts it, PageUp/PageDown also
  lift), and the preview uses the game's filmic tone mapping. **Map audit:**
  every runtime layout constant defaults to `DEFAULT_WORLD_SIZE` (768m); 640
  remains only the `applyWorldSize()` scaling base and a deliberate test
  input in `tests/mapSize.test.mjs` / `tests/voxel.test.mjs`. The stale 640m
  arena claims in README and AGENTS were corrected.
- **Measured objective activity**: `npm run measure:bots -- 30` runs a headless
  bot-only round with the real `ServerGame` and reports captures, pickups,
  deaths, structure starts/completions, blocks placed and stuck recoveries.
  Before the role pass a 10-minute match produced **0 pickups / 0 captures**
  (20 bots, 296 deaths). The latest 30-minute run produced **1 capture, 12
  pickups, 450 deaths, 585 blocks and 17 completed structures** (5 trench,
  10 L-trench, 2 bunker, 0 firing-port) with **84 recoveries**; starts matched
  completions exactly. The 512m layout used for these runs (stands ±140, spawns
  ±210–240; the arena is now 768m with stands at ±210) moved the
  objective: two 30-minute runs produced **17 and 33 captures** with 38 and 88
  pickups, 381–411 deaths, 1428–3284 blocks and 6–18 completed structures of all
  four kinds, against 0–12 captures and 12–63 pickups on the old 448m layout
  where the stands sat 32m in front of the spawns. Two samples per layout only —
  treat the direction as measured, the exact numbers as noisy.
  Use that script when touching movement, roles, structures or flag logic — it
  is the only way to notice that the objective or construction silently stopped
  being exercised. `ServerBot` exposes `blocksPlaced`, `structuresStarted` and
  `structuresCompleted` for this report (diagnostics only; no gameplay side
  effects). Both `startStructure()` and the `BUILD` blueprint increment
  `structuresStarted`, so back-to-back plans are not collapsed into one.

### Rounds (`serverGame.ts`)
- A round is a fixed-length window of CTF: `ROUND_MINUTES` (default 30) → `roundSeconds`. Rounds are long on purpose (768m default arena, flags at ±210m so the stands are ~420m apart and a full spawn-to-capture run is ~540–585m).
- `updateRound(dt)` runs from the game loop: live → clock down → `endRound()` (more captures wins, equal is a draw) → 20s intermission → `startNextRound()` (captures reset, flags home, everyone respawns at their own spawn).
- Scoring is frozen outside a live round: `handleFlagPickup()` and `handleFlagCapture()` early-return, and `update()` skips `checkFlagCaptures()`. The world keeps simulating so the battle stays alive through the intermission.
- `getRoundSnapshot()` is the single source for the HUD (`init` + `roundUpdate`) and `/api/status`.
- `tests/roundLifecycle.test.mjs` drives a shortened round through the real `ServerGame` clock.
- **Carrier escape window**: a fresh pickup grants `CAPTURE_ESCAPE_SECONDS` (3 s, `src/shared/types.ts`) of invulnerability — `grantCarrierEscape()` from the same three pickup sites, checked beside the spawn shield in `applyDamage()` and in the human shot raycast, cleared when the flag drops and on `removePlayer()`. It exists because round telemetry showed most carrier deaths within a few seconds of the grab at 0–10% of the route: the run ended at the enemy stand, which no round length or arena change could fix. Humans and bots both get the window and the pickup message says how long it is. `CAPTURE_ESCAPE_SECONDS=0` turns it off (also `npm run sim:ctf -- --escape 0`), which is how the before/after was measured.

### CTF telemetry (`serverGame.ts`)
- Every flag pickup opens a `CarryTelemetry` record (`beginCarry`, called from the three pickup sites in `handleFlagPickup`): round-clock start, starting progress, best progress sampled each tick, and then `finishCarry` on `awardCapture` (`captured`), `dropCarriedFlag` (`died` when `handlePlayerDeath` calls it, `dropped` for a disconnect/spectator/respawn) or `endRound` (`roundEnded`). `dropCarriedFlag` is the single closing hook, so a carry cannot be closed twice or left open.
- Progress is map-size independent: `1 - distanceToOwnStand / standToStandDistance`, so 0 is the enemy flag and 1 is home. That is the "where did the carrier die" number to quote, not raw x/z.
- `getRoundTelemetry()` returns the current round; `roundTelemetryHistory` keeps the last 20 finished rounds; `endRound()` also logs one `round N ctf — carries:… captured:… died:… touches … medianTimeToCapture … medianDeathProgress …` line.
- `npm run sim:ctf -- --rounds 3 --bots 10` runs the real server headless and prints per-carry detail; keep the default 0.05 s step — a coarse step (0.2 s) starves bot decisions and undercounts flag runs by ~5x. `--escape 0` reproduces the pre-window rules for A/B runs (the header prints the window in effect).
- `tests/ctfTelemetry.test.mjs` covers capture, death and round-end closing, plus the team tally; `tests/carrierEscape.test.mjs` covers the escape window (soaks damage, closes on time and on a drop, off at 0 s, capture still scores inside it).

### Spawn protection & regeneration (`serverGame.ts`)
- Every real spawn (join, manual respawn, scheduled respawn, round start) calls
  `grantSpawnProtection()`: `SPAWN_PROTECTION_SECONDS` (2.5s) of immunity.
- Both damage paths are gated — `applyDamage()` (bots) and the human shot raycast
  in `handleShoot()` — and a shielded hit returns **before** the hit marker, so it
  cannot leak kills, score or stats. The shield is dropped early by the player's
  own shot (`clearSpawnProtection()` in `handleShoot`, `clearSpawnProtection(botId)`
  on bot fire), so it can never be used offensively. Death also clears it.
- `updateHealth(dt)` (from `update()`) expires shields (broadcasting the state so
  the HUD badge disappears) and regenerates `REGEN_RATE` HP/s once a player has
  been quiet for `REGEN_DELAY_SECONDS` (6s). HP is synced only when the visible
  integer changes, never per tick.
- The client applies HP in **both** directions from `playerUpdated` (damage and
  regen); it used to ignore any HP increase, so healed players never saw it.

### Feedback layer (`game.ts` / `App.tsx`)
- `killfeed`: the client builds rows from `playerDied` (server sends `weapon` +
  `isHeadshot`); names are resolved client-side because the server only knows ids.
- `damageIndicators`: `playerDamaged` on the local player records the **attacker's
  world position**, and each frame the bearing is recomputed with
  `relativeBearingDegrees()` (shared, pure) so the arc keeps pointing at the
  shooter while you turn. Degrees: 0 = ahead, +90 = right, ±180 = behind.
- Flag badges / carrier line: offline matches read `flag.carrier`,
  `isDropped` and `isCaptured`, but **online play keeps `flag.carrier` null on
  purpose** (the server owns the carrier, and the visual flag is hidden at its
  post while the carrier wears the backpack copy). `emitState()` therefore reads
  `server*FlagCarrierId` / `server*FlagAtBase` when `gameMode === 'online'` and
  resolves the carrier's name from `remotePlayers`; reading the flag objects
  there made every badge say "At Base" while a bot ran with the flag.
- `pingMs`: the client sends `{ type: 'ping', t }` on a wall-clock timer every
  2s and the server echoes `{ type: 'pong', t }`; the HUD shows the round-trip
  time (green/amber/red). The timer is deliberately not the render loop: that
  loop pauses in a backgrounded or throttled tab, which used to stop the probe
  and let the pong that queued behind the pause set the readout to 23 591ms for
  the rest of the session. `src/shared/latency.ts` keeps a sample only if it is
  plausible (≤ `LATENCY_SAMPLE_MAX_MS`, 2s — anything slower is backlog, not a
  round trip), ignores a late answer from an older probe, and reads 0 once the
  last good one is `LATENCY_READOUT_MAX_AGE_MS` (6s) old, so the HUD hides the
  badge rather than showing a stale number. Shots carry the same readout, so an
  unknown round trip claims no rewind. The probe runs over both transports: on
  HTTP/SSE the ping is POSTed to `/api/game/message` and its pong arrives on the
  event stream, so the same readout stays live when the WebSocket cannot open.
- `tests/feedback.test.mjs` covers the shield on both damage paths, regen timing
  and caps, ping/pong, the killfeed payload and the bearing math.

### Join/Leave Rebalancing (`serverGame.ts`)
- `replaceBotWithPlayer(team)` kills & removes one bot from the joining human's team (fallback: other team, then fresh spawn).
- `removePlayer()` drops any carried flag, clears respawn timers, and calls `spawnBotForTeam(team)` if that team fell below target size.

---

## 7. Multiplayer WebSocket Protocol

The WebSocket protocol uses lightweight JSON messages over `ws://` (or `wss://` in SSL environments).
Any frame is untrusted input: `server.ts` rejects non-JSON and missing `type`, and `ServerGame`
shape-checks every payload (vectors, team ids, equipment ids, audio values) before it reaches
state. The HTTP/SSE fallback (`POST /api/game/message`) is not bound to a socket, so it must
present the `sessionToken` from `init`; a client-supplied `playerId` is rejected with 401.
It spends the same `WS_MSG_RATE`/`WS_MSG_BURST` budget the socket path uses, but per session
(`SessionRateLimiter`, because one token can be POSTed from many connections at once);
an over-budget POST answers **429** with `Retry-After: 1` and never reaches the game loop.

All messages are JSON. The server REJECTS `playerInput`/`shoot`/`build`/`useTool`/`pickupFlag` from dead or spectating clients (ghost-update protection) and validates every voxel edit through `serverWorld.canBuild()` / mining rules.

Shots are **lag-compensated**. The server keeps one second of every body's positions at tick rate (`recordPositions`, ~20 Hz) and hit-tests an enemy against where it stood `rtt / 2 + 70 ms` ago — the downlink half of the round trip plus the client's `dt * 14` smoothing of remote meshes — capped at `MAX_REWIND_SECONDS = 0.25`. Damage still lands on the live body, and terrain, jeeps and emplacements are tested where they are now. The client sends its measured `pingMs` with the shot and the server clamps it; the cap is what a tampered client could gain. `rewoundPosition` falls back to the live position when a body has no history yet (a fresh spawn).

### Client -> Server Messages
The single source of truth is `ClientMessage` in `src/shared/types.ts`.
- `join`: `{ type: 'join', team: 'red' | 'blue', position?: Position, name?: string }`
- `playerInput`: `{ type: 'playerInput', input: PlayerInput }` where `PlayerInput` is
  `{ moveX, moveZ, jump, crouch, sprint, yaw, pitch, position?, equipment?, isAiming? }`
- `shoot`: `{ type: 'shoot', origin: Position, direction: Position, targetId?: string, isHeadshot?: boolean, latencyMs?: number }`
  (`targetId` is only a hint: the server re-raycasts and validates line of sight.)
- `useTool`: `{ type: 'useTool', tool: 'pickaxe' | 'spade', target: Position }` — the pickaxe gathers and takes exactly the cell it hit; the spade is the trenching tool and takes that cell plus the one under it (both online here and offline in `useSpade`), so a spade swing digs two blocks.
- `dismantleEmplacement`: `{ type: 'dismantleEmplacement', emplacementId: string }` —
  tears down a friendly build in reach and refunds its cost (plus any crate
  contents) to the team stock; enemy and out-of-reach builds refuse. A crewed
  build is not refused: its gunner (bot or player) is put out through the same
  safe exit a wrecked build uses.
- `scuttleJeep`: `{ type: 'scuttleJeep', vehicleId: string }` — scuttles a
  friendly jeep in reach and refunds its cost to the team stock, capped by
  capacity; enemy and out-of-reach jeeps refuse. A crewed jeep is not refused:
  its driver and passenger are put out through the same safe jeep exit a wreck uses.
- `build`: `{ type: 'build', position: Position }`
- `reload`: `{ type: 'reload' }`
- `pickupFlag`: `{ type: 'pickupFlag' }` (the server decides which flag by proximity)
- `captureFlag`: `{ type: 'captureFlag', team: 'red' | 'blue' }`
- `toggleSpectator`: `{ type: 'toggleSpectator' }`
- `footstep`: `{ type: 'footstep', volume: number, pitch: number }`
- `requestRespawn`: `{ type: 'requestRespawn' }`
- `ping`: `{ type: 'ping', t: number }` — echoed back as `pong` for the latency readout
- `disconnect`: `{ type: 'disconnect' }`

### Server -> Client Messages
`ServerMessage` in `src/shared/types.ts` is authoritative; summary:
- `init`: assigned `playerId`, the HTTP transport `sessionToken`, own `state`, all
  `players`, `scores`, `captures`, `stats`, `inventory`, modified `voxelChanges`,
  full `flags` snapshot and the current `round` — so a late joiner is immediately
  in sync. `players` lists **bodies**, not connections: a browser tab that has
  opened a stream but not sent `join` is a lobby session (it holds its token and
  car seat, and gets its init), and `isRosterBody` keeps it out of this list, out
  of `broadcastState()`'s `playerUpdated` stream and out of `listPlayers()` — so
  `/api/admin/players` no longer lists it as an 'unnamed' body and the HUD's
  "Live: N Players" (`onlineRoster.size + 1`) matches the roster, which already
  counted seated humans only. `onlineRoster` is the client's match identity
  list, filled from `init.players` and `playerJoined`; the Tab scoreboard builds
  its rows from it, **not** from `remotePlayers`, because interest streaming
  hides far bodies' meshes. Rows therefore stay put across a round's respawns.
- `playerJoined` / `playerUpdated` / `playerLeft`: roster and per-player state
  (positions, rotation, HP, equipment, magazine + pouch ammo, `carryingFlag`,
  `spawnProtected`, `isBot`). Reloads draw from `reserveAmmo`, which only bench
  purchases (or the bot armoury, from the same team stock) refill.
- `playerHidden`: `{ playerId }` — the body left this client's 190 m interest
  radius, so drop its mesh only. It is still in the match; `playerLeft` alone
  removes the roster row. `init` advertises `playerHidden: true` when culling
  works this way. A server that omits the flag predates the message and culls
  with `playerLeft`, so the client treats that as a cull when the body was last
  streamed at the interest edge, or the viewer has since moved beyond the radius
  (a respawn or round teleport); `isLegacyInterestCull` is that one rule, and it
  keeps the scoreboard row. A `playerLeft` for a body that never streamed is a
  real leave.
- `playerShot`: `{ playerId, origin, direction, weapon }` for tracers/muzzle flash.
- `hitConfirmed`: `{ targetId, damage, isHeadshot }` sent to the **shooter** only.
  `targetId` may name a player or a jeep: a round that lands on bodywork gives
  the same hit marker tick as one that lands on a body.
- `playerDamaged`: `{ playerId, damage, attackerId? }` — feedback only; clients do
  not apply HP deltas from it (the authoritative `playerUpdated` follows).
- `playerDied`: `{ playerId, killerId?, weapon?, isHeadshot? }` — drives the killfeed.
- `playerRespawned`: `{ playerId, position }`; the server schedules respawns (4s).
- `voxelChanged`: `{ change: { x, y, z, type, durability } }`; `chunkUpdated` for bulk chunks.
- `inventoryUpdated`: block count sync (respawn resets to 20).
- `scoreUpdate` / `statsUpdate`: authoritative team scores and per-player K/D/captures.
- `flagPickedUp` / `flagDropped` / `flagReturned` / `flagCaptured`: CTF events
  (`flagDropped` carries the ground position and optional former carrier).
- `roundUpdate`: `{ round: RoundSnapshot }` — ~1Hz plus every phase change; clients
  count the clock down locally in between.
- `roundEnded`: `{ round, winner: 'red'|'blue'|'draw', captures, wins }`.
- `pong`: `{ t }` — echo of `ping`, used only to measure latency.
- `spectatorToggled`, `footstep`, `gameState`, `kicked`: spectator mirroring, remote
  footstep audio (`{ playerId, position, volume, pitch }`, also sent for grounded
  walking bots), full-state fallback and kick/ban notices.
- Footstep cadence and world volume live in one shared table (`src/shared/footsteps.ts`):
  crouch 0.75 s / 0.15, walk 0.5 s / 0.3, sprint 0.3 s / 0.8, with lower first-person
  volume (0.12 / 0.3 / 0.55). Crouch wins over sprint in every host. Human footsteps
  come from held move input on a grounded body; server bots step from measured per-tick
  displacement, so a stationary miner, builder, gunner or dead body is silent even when
  its last movement command left `velocity` nonzero.

---

## 8. Build, Lint & Run Commands

```bash
npm install
npm run lint        # tsc --noEmit (client + server)
npm test            # node --test tests/ — the whole regression suite (voxel rules, bots, rounds,
                    # workshop/jeep/logistics, spawn shield/regen, feedback, integrity,
                    # CTF telemetry, a two-client WebSocket smoke test, and tests/docs.test.mjs,
                    # which fails when this file, README or DEPLOYMENT disagrees with the code
                    # about the Dev Mode roster, the dev unit, ALLOWED_ORIGINS or ?mode=)
                    # (pretest bundles src/server/* and server.ts into dist/tests/ — the smoke
                    #  test spawns that server bundle on 127.0.0.1 and drives it over ws)
npm run smoke       # live check against an already-running server (SMOKE_PORT, default 3110):
                    # WS join/input/respawn, malformed frames, HTTP token auth, SSE init
npm run smoke:game  # gameplay smoke the deploy gate runs: boots its own throwaway server
                    # (SMOKE_PORT, default 3311), joins, crafts at the bench, fires a shot,
                    # checks the roster and that the round clock advances
npm run smoke:lobby # boots a throwaway 12-seat server, fills every seat over sockets
                    # and over the SSE fallback, restarts it and reconnects the same
                    # lobby, and checks the caps still refuse the connection past them
npm run measure:bots -- 30   # headless bot-only round: captures, pickups, deaths,
                    #   structure starts (structuresStarted)/completions, blocks, recoveries
npm run measure:tick        # server hot path, no sockets: ms per simulation tick, ms per
                    #   broadcastState (serialisation), playerUpdated bytes and the KiB/s a
                    #   client receives. `npm run measure:tick -- --check` exits 1 over budget
npm run measure:tick -- --mix
                    # the online case: 8 real player joins into a 100-bot field (54 bots a
                    #   team at start; each join retires one stand-in, ending at 100 bots +
                    #   8 players = 108 bodies). Reports tick, per-client KiB/s and client
                    #   draw calls. `-- --humans N` picks the player count instead of 8
npm run measure:client      # client scene, no browser: draw calls, materials, geometries
                    #   created per part kind, one frame's part bake and one firefight's
                    #   effects (batched vs per-part). Draw calls must not grow with the
                    #   roster; `-- --check` exits 1 over budget. This is the client draw
                    #   cost check: the game exposes no debug handle on window, so there is
                    #   no live console probe to measure instead
node scripts/beta-simulate.mjs 30 30 3 10 12345   # full Beta battle sims (minutes, round minutes,
                    #   runs, bots/team, seed): round results, per-kind hardware, jeeps, stalls,
                    #   droughts. Same seed + same args reproduce a report exactly (run i uses
                    #   seed + i - 1); it throws if its own counters disagree, so a silent
                    #   miscount cannot ship
npm run dev         # tsx server.ts with Vite middleware (resolved settings, default port 3000)
npm run serve       # the one-click launcher (scripts/start-local.mjs) on the resolved settings
npm run build       # DEFAULT build = development: unminified client + sourcemaps,
                    # dist/server.cjs + dist/admin.cjs (esbuild). Local/LAN runs use this.
npm run build:prod  # minified release build; Dockerfile, Render, CI and Pages use this one
npm start           # runs whatever dist/ holds (port from env > server-settings.json > default)
npm run admin -- status|players|kick|ban|unban|bans [--url ... --token ...]
```

The client ships as five hashed chunks (`index` / `game` / `three` / `react` /
`icons`); a chunk that fails to arrive (a 503 from a CDN or tunnel) leaves the
entry module unevaluated and the page blank, which reads as a broken build. The
inline boot guard in `index.html` therefore runs ahead of the module graph: it
catches a failed `<script>`/`<link>` load, a rejected dynamic import and Vite's
`vite:preloadError`, and — if `main.tsx` has still not called
`window.__voxelBootOk()` ten seconds after load — shows a small "A game file did
not load" card with a Reload button (and the failing file name) instead of an
empty screen. Keep it inline and dependency-free: the chunk that failed may be
the one that would have drawn the message.

The production static server (`NODE_ENV=production`, i.e. `npm start`) serves every
text asset gzip/brotli-compressed through `src/server/compression.ts` — one pass
per file per process, with a per-encoding ETag so the no-cache shell still gets a
304 — and answers `.map` and `.cjs` requests with 404 (`dist/` also holds the
server, admin and test bundles, which no browser asks for). `scripts/deploy.mjs`
also deletes the source maps the development build emits before syncing `dist/`,
so the public tree carries neither the maps nor the bytes they cost.

The one-click entry points (`start-server.bat` / `start-server.sh`, also
`npm run serve`) wrap `node scripts/start-local.mjs`; the decisions behind them
live in `scripts/launcher.mjs` and are covered by `tests/launcher.test.mjs`.

### Play links that outlive the tunnel

A Cloudflare quick tunnel gets a new hostname on every `cloudflared` restart, so
a `?server=wss://…` link shared in chat dies with it. The stable address is the
Pages site: its lobby lists every entry in `public/servers.json` and probes it,
and `public/links.html` turns the first entry into one Play button. Neither file
is edited by hand — `scripts/refresh-links.mjs` (`npm run links:refresh`) resolves
the public host and only commits that file.

The fixed setup keeps the domain in one place: `tunnel.config.json`'s `domain`
value is the apex (e.g. `example.com`), and `scripts/tunnel-config.mjs` derives
`voxel.<domain>`, `dev.voxel.<domain>` and `play.voxel.<domain>` from it.
`links:refresh` and the `playtest_1` supervisor (`scripts/supervise-playtest.mjs`)
write `wss://play.voxel.<domain>` to `servers.json` after `/api/health` answers;
there is no hostname debounce because the name does not change. While `domain`
is empty, the supervisor runs a quick tunnel (`cloudflared tunnel --url ...`) and
`links:refresh` falls back to the old quick-tunnel log path (newest URL,
health-checked, same URL on two timer runs). `voxel-links.timer` runs it every
two minutes. Never bake a hostname into a doc, a chat answer or a bookmark; fill
the config value and let the script publish it.

### One-click launcher (`scripts/start-local.mjs`) and the headless server

```bash
./start-server.sh [port | --port N] [--open] [--rebuild] [--print-config]
```

- Installs dependencies only when `node_modules/` is missing.
- Builds only when `dist/server.cjs` or `dist/index.html` is missing, or when
  `--rebuild` is passed; otherwise it goes straight to the server.
- Then hands off to `scripts/run-server.mjs`, the file that *is* the server: it
  just runs `dist/server.cjs` (no install, no build, no UI). That is the only
  place the server process is spawned, and the only place `OPEN_BROWSER` is set.
- The server is **headless by default**: the console you clicked into gets the
  banner, the live logs and the host console, and no browser opens. `--open`
  asks for the game page too; `NO_OPEN=1` still vetoes it. `start-server.bat`
  opens a console when double-clicked and `Voxel Server.desktop` uses
  `Terminal=true`, so both stay attached to a TTY (the console prompt needs one).
- A bad port or unknown flag stops with the usage line instead of serving a
  stale build. `run-server.mjs` refuses `--rebuild` (only the launcher rebuilds)
  and says how to build if `dist/server.cjs` is missing.
- `--print-config` runs the server with the same environment and arguments, so it
  prints exactly the settings that launch would use, without binding a port.

### Configuration: `server-settings.json`

Precedence is **environment variable > `server-settings.json` > default**, with a
single reader: `src/server/serverSettings.ts`.

- `loadServerSettings()` resolves the file (working directory, or a
  `SERVER_SETTINGS` path) and the environment. A missing file means defaults
  (hosted deploys have none), a malformed or out-of-range value stops startup
  naming the field, unknown keys warn, and `private` without `password` is
  refused up front.
- `applyServerSettings()` writes the result into `process.env`, because the game
  already reads settings there. `settingsBoot.ts` does this at import time and
  `server.ts` imports it **first**, so module-level constants in `serverBot.ts`
  never capture defaults before the file is read.
- Keys: `port`, `maxPlayers`, `bots.{enabled,perTeam,hp}`, `roundMinutes`,
  `respawnSeconds`, `respawnBlocks` (`null` = same stack as spawn), `private`,
  `password`, `logFile` (`null` = terminal only), `logDeaths`. Environment
  equivalents: `PORT`, `MAX_PLAYERS`, `SERVER_BOT_COUNT` (`0` turns bots off),
  `SERVER_BOT_HP`, `ROUND_MINUTES`, `RESPAWN_SECONDS`,
  `SERVER_RESPAWN_BLOCKS` (`0`-`500`, unset follows `SERVER_STARTING_BLOCKS`),
  `SERVER_PRIVATE`, `SERVER_PASSWORD`, `LOG_FILE`, `LOG_DEATHS`.
- **Respawn delay**: `RESPAWN_SECONDS` (default 4, 0-120) is read once in the
  `ServerGame` constructor into `respawnSeconds` and used for every death timer
  (damage, fall and hitscan kill paths). The same value rides the `init` frame
  and `/api/status`, and the client's death-screen countdown uses it; offline
  modes use the shared `DEFAULT_RESPAWN_SECONDS`. A dead player's
  `requestRespawn` cannot shortcut a pending timer.
- **Respawn blocks**: every respawn path (request, death timer, spectator
  return, round restart) reads `ServerGame.respawnBlocks()`:
  `SERVER_RESPAWN_BLOCKS` when set, else `startingBlocks()`. Unset therefore
  keeps the historical join-equals-respawn stack; the joining inventory still
  uses `startingBlocks()` directly.
- `--print-config` prints the resolved settings as JSON (the banner prints its own
  summary); `describeSettings()` is the plain-text summary the settings tests
  cover. `tests/serverSettings.test.mjs` covers the file, the environment and
  their precedence.

### Host console (`src/server/consoleCommands.ts`)

The terminal that runs the server accepts `players`, `status`,
`announce <text>` (broadcast to every connected player; `/announcement` works
too), `kick <name|id> [reason]`, `ban <ip|name> [reason]` (drops matching live
sessions), `unban <ip|name>`, `bans`, `stop [seconds]` (warns players first;
default 60s, `0` closes at once; also `quit` / `exit`) and `help` (also `?`). `runConsoleCommand()` is pure over a supplied `ConsoleContext`, so
every command is unit-testable; `attachConsole()` binds stdin only when it is a
TTY (Docker/systemd get no prompt and no closed-stdin spin), and Ctrl+C stops the
server. The `[audit]` log lines record joins (name + IP), leaves, round
start/end, captures, kicks and bans; `logDeaths` adds one line per death.

### Shutdown (`src/server/shutdown.ts`)

`SIGTERM` (`docker stop`, Render, systemd), `SIGINT` and the console's `stop` all
run one ordered, run-once shutdown. The console's `stop` and Ctrl+C first go
through `createGracefulStop()`: every player gets an `announcement` message
("Server shutting down in 60 seconds", then "…now") and the exit waits that
long (`SHUTDOWN_NOTICE_SECONDS`, `stop <seconds>` overrides). SIGTERM skips the
notice — a platform restart must not wait out a minute:
 stop the tick loop, heartbeat and console →
close WebSocket clients with **1001 "going away"** and end SSE streams (their
players leave) → close the listener and drop idle HTTP keepalives → exit 0,
draining stdout/stderr first so a piped `docker logs` keeps the last lines. A
1.5 s grace exit covers a half-open socket that never finishes closing. The order
lives in `createShutdown()` so `tests/shutdown.test.mjs` asserts it without
binding a port; a second signal is ignored, so it cannot repeat a step or exit twice.

---

## 9. Rules for Future AI Contributors

1. **Preserve Anti-Clipping Invariants**: Any new block placement or building mechanics MUST pass through `canPlaceBlock` and include de-penetration resolution. Never bypass entity intersection checks.
2. **Port From Environment**: Bind host `0.0.0.0` and take the port from the resolved settings (`process.env.PORT` after `settingsBoot`): **environment > `server-settings.json` > default `3000`**. Never hardcode a port (Render compatibility), and never read the settings file outside `serverSettings.ts`.
3. **No External Audio Assets**: Maintain procedural Web Audio API synthesis in `src/game/sounds.ts` to ensure zero external asset loading dependencies.
4. **Icons**: Exclusively use `lucide-react` for UI icons.
5. **Pointer-Lock Accessibility**: Always keep mouse-drag look and keyboard arrow steering functional alongside Pointer Lock.
6. **Server Authority Is Non-Negotiable**: New combat/objective/inventory features must be validated server-side first; clients mirror state only. Placement and collapse both run the one rule in `src/shared/support.ts`: the two worlds must call it, never re-implement it.
7. **Input Contract**: Right-click builds exactly ONE block per click (never shoot/mine); rifle fires once per left-click; SMG/tools auto-fire while held. Preserve separate `isLeftDown`/`isRightDown` tracking.
8. **Balance Invariant**: Any code path that removes a player (leave, kick, ban) MUST trigger same-team bot backfill; any join MUST retire a bot from that team. Update `tests/` when changing these rules.
9. **Validate Untrusted Input At The Boundary**: team ids, equipment ids, names, positions,
   audio values and build/shot coordinates all arrive from clients. Validate them in
   `ServerGame.handleMessage` / `ServerPlayer.applyInput` (never inside the tick loop), keep
   reach/aim checks server-side, and add a case to `tests/integrity.test.mjs` when you add a
   message field. `captureFlag` is only a hint: `awardCapture()` is the single scoring path.
10. **Weapon Stats Have One Home**: Damage, fire rate, spread, magazine, reload and range falloff live ONLY in `WEAPONS` (`src/shared/types.ts`). Both the client (`src/game/game.ts`, via `makeWeapon`) and the server (`serverGame` / `serverPlayer` / `serverBot`) must read it, and every hit must go through `weaponDamage()` so range falloff matches. Re-declaring a stat is what made the client's SMG hit for 34/100 while the server dealt 20/34. `tests/weaponBalance.test.mjs` fails if a gun literal reappears in the client.
11. **Intentional Disconnects Are Not Failures**: `NetworkClient.disconnect()` sets `closedByUser`, detaches the socket handlers and clears the reconnect timer. Socket `close`/`error` handlers must return early when it is set, otherwise leaving online play or being kicked shows "Disconnected…" and starts a reconnect loop for a session the player ended.
12. **Host-Facing Config Has One Reader**: every new host setting goes through `serverSettings.ts` (`ServerSettings`, validation, env override in `applyServerSettings`, a `describeSettings` line) plus `.env.example` and the docs. Do not read a fresh `process.env.X` for host configuration elsewhere, and do not add a second config file or format: **environment > `server-settings.json` > default** is the rule, guarded by `tests/serverSettings.test.mjs` and `tests/launcher.test.mjs`.
13. **Bot Bodies Are Merged Batches**: a bot's body parts and weapon pieces are `THREE.Mesh` placeholders sharing their kind's geometry/material on **layer 1**, with a `botPartKind`; the frame bakes their visible parts into one merged `Mesh` per kind (`botPart`, `syncBotPartBatches`, `bodyParts.ts`, called before `renderer.render`). Each batch owns pre-sized position, normal, colour and emissive vertex buffers plus one static index buffer that repeats the template indices for every slot; the CPU bake transforms positions and normals into world space, skips hidden parts outright (no slot, no vertices), and the draw range covers only the used parts. The colour and emissive buffers are rewritten and uploaded only when a part's tint or flash changes; positions and normals upload their used range every bake. On weak integrated GPUs ordinary merged geometry is several times faster than an `InstancedMesh` of the same triangles (instanced terrain quads measured 5–6× slower), which is why these batches are merged meshes, not `InstancedMesh`es. A `THREE.Mesh` built per bot with its own material was hundreds of draw calls on a few thousand triangles; `tests/docs.test.mjs` fails if that comes back. Keep animation/visibility on the parts, never on the batch. A corpse clone is not exempt: it hands its posed parts to the same bake (`onSpawnSource` → `registerBotPartSource`) and its own meshes go to layer 1, so dead bodies add no draw calls. The rig is `botRig.ts` and the bake `bodyParts.ts` so `tests/botParts.test.mjs` builds the real voxel body headlessly: a living rifle body is 92 part entries (10 spade/build-block parts start hidden, so 82 visible parts bake), 30 living bodies must bake 2460 visible parts, the death path must hand a body's parts to its corpse rather than drop them, a body removed from the scene must be pruned, and a full match plus the 14-corpse pool must fit the batch cap. A body silently missing from the bake fails that test instead of only showing up when someone looks at the scene.
14. **Faces Are Merged, Damage Re-Cuts Them**: the mesher queues exposed faces per direction and per plane, then merges coplanar runs of the same type *and the same durability* into one quad (`mergePlane`), written into the region's merged vertex/index buffers (vertex colours, 4 vertices and 6 indices per quad). The ground alone was 409,600 one-block quads; merging took the whole map from 538,338 quads to 63,346. A merged quad's colour is one vertex-colour block, so a cell that shares one cannot be recoloured in place: `mergedCells` marks those cells and `updateVoxelColor` remeshes the chunk for them instead, while a cell whose faces are all one-block quads is patched instantly through `voxelIndices` (patching that quad's 12 colour floats). Durability is a 0-1 fraction of `VOXEL_MAX_DURABILITY`, so only identical fractions merge.
15. **No Underside for the Shallow World**: load-time terrain is a three-layer shell and deep stone is generated only around a player who digs (`ensureColumn`). A chunk therefore emits a downward face only when its column is in `fullColumns` — that is a tunnel ceiling. Emitting them everywhere cost 409,600 of the map's 947,938 faces, all invisible from above, and `tests/docs.test.mjs` guards it.
16. **Version Has One Home**: the build version is `GAME_VERSION` in `src/shared/types.ts` (the HUD and `/api/status` both read it). `package.json` mirrors it and `tests/integrity.test.mjs` fails on drift — bump both together, plus the README badge, in one change.
17. **A Fall Reaches the Server Through `requestRespawn`**: the server refuses an out-of-world position as movement, so a client-side fall is invisible to it until the dead client asks for a spawn. The client keeps the fatal spot and sends it with every spawn request (`respawnRequested` makes the first immediate for a fall and the retries 6s apart, so a dropped one is retried with the same spot), and `requestRespawn` reads an out-of-world reported spot as a death and respawns at base; a request without a position keeps the old re-assert, and a live jeep driver is skipped. Without this, the re-assert revived players on the lip they fell from and they fell again every six seconds; `tests/voidFall.test.mjs` pins both halves.
18. **Support Is One Rule, and a Collapse Stops at the Ground**: a placement needs a path to natural ground within `SUPPORT_REACH` blocks (probe with the cell filled, then take it back out) — that is also the contact check, so nothing can be planted in mid-air; a collapse removes only the unsupported component and stops at the first voxel that still reaches the ground. That walk lives once, in `src/shared/support.ts` (`hasSupport` / `collectUnsupported`); `VoxelWorld.canBuild` and `ServerWorld.canBuild` only fill the cell and hand it a `typeAt`. Keep it that way: an "at or below the surface" exemption let the client draw builds the server refused and left floating blocks nothing ever collapses, and a chain that followed every connected solid voxel deleted the supporting pillar and the terrain behind it. One reach for both questions is also what keeps them honest — a cell that may be placed is never one the next collapse would drop; the consequence is that `SUPPORT_REACH` is also the real ceiling above natural ground (a tower tops out at y=20, not at the `MAX_BUILD_UP` y=28), and both worlds have always agreed on that. `tests/collapseSupport.test.mjs` pins both, and the shaft case keeps digging from losing its build.
19. **Every Restart Is Announced First**: a server restart goes through `npm run restart:playtest` (`scripts/restart-server.mjs`), never a bare `kill`. The script posts the notice to `POST /api/admin/announce`, waits out the notice (`RESTART_NOTICE_SECONDS`, default 15 s), then stops the old process, starts the new one on the same port and settings, and waits for `/api/status` to answer before it reports success. Players read the notice on the HUD; a silence restart looks like a crash. The admin announce route is the same one the console's `announce` uses, and `tests/restartNotice.test.mjs` starts the real server bundle to prove a joined client receives the frame and that an empty notice is refused.

20. **Visual Models Live in `src/game/models/` and Are Voxel Based**: guns/tools (`guns.ts`), vehicles (`vehicles.ts`), structures plus the workshop/bench (`structures.ts`) and the player/bot body (`body.ts`) are data tables with small builders and their paint/finish palettes; `game.ts` and `botRig.ts` only call the builders. **Rule: every exported visual model part is a box voxel (`shape: 'box'`, positive 3D `size`, 3D `at`) in every model and in the editor. Pass design tables through `voxelizePart`/`voxelizeParts` in `models/voxel.ts`; never export a cylinder or torus.** `tests/voxelModelsRule.test.mjs` guards this rule. Do not inline new model geometry or structural tints in `game.ts` or `botRig.ts`; add a table entry and document it in `src/game/models/README.md`. Gameplay specs stay in `src/shared/types.ts` (`WEAPONS`, `VEHICLES`, `EMPLACEMENTS`, `EMPLACEMENT_GUN_HEIGHT`, `BENCH_OFFSET`). Keep marker names (`rifleFrontPost`, `rifleRearSightLeft/Right`, `smgFrontPost`, `smgRearSightRing`, `barrelMuzzle`, `ejectionPort`, `gunPivot`, `emplacementMuzzle`), the 56-part bot body voxel count, tank seats/groups, and vehicle wheel pivots; `tests/voxelModelsRule.test.mjs`, `tests/gameFeel.test.mjs`, `tests/emplacementModel.test.mjs`, `tests/botParts.test.mjs`, `tests/tank.test.mjs` and `tests/clientPerf.test.mjs` (which builds the real models) guard them. Keep `JEEP_WHEEL_RADIUS` half the tire's Y size. Saved model rigs use one generic `joints` map keyed by joint name (a structure muzzle uses the reserved `muzzle` key); new models add named joints to their joint tree, never model-specific rig fields. Old flat rig fields are accepted only by the small migration in `normalizeRigEntry`.

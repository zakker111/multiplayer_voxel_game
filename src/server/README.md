# Voxel FPS — Server Component

The authoritative game server for the Voxel FPS CTF game. It owns the 20 Hz tick
loop, the voxel world, combat, the CTF objective, rounds and the bot AI. Clients
send input and mirror state; they never decide outcomes.

The full product documentation (features, controls, deployment, AI-agent guide)
lives in the repo root: [README.md](../../README.md), [DEPLOYMENT.md](../../DEPLOYMENT.md)
and [AGENTS.md](../../AGENTS.md). This file only covers the server internals.

## Files

| File | Role |
| :--- | :--- |
| `../../server.ts` | Entry point: Express static hosting for `dist/`, HTTP API (`/api/status`, admin), WebSocket upgrade, 20 Hz loop |
| `serverGame.ts` | Players, connections, combat validation, CTF objective, rounds, scores, bot orchestration |
| `serverPlayer.ts` | Server-side player state, movement, ammo/reload, damage, footsteps |
| `serverBot.ts` | FSM bot AI (see below) |
| `serverWorld.ts` | Voxel storage (packed type array + live records for edited cells), raycasts, `canBuild()` |
| `logger.ts` | Structured timestamped logging (`[INFO]` / `[WARN]` / `[ERROR]` + subsystem tag) |
| `banStore.ts` | Persistent `bans.json` store for IP/name bans |
| `serverSettings.ts` | `server-settings.json`: defaults, validation, and the env > file > default precedence |
| `settingsBoot.ts` | Imported first by `server.ts`; resolves the settings and writes them to `process.env` |
| `consoleCommands.ts` | Host console (`players`/`status`/`kick`/`ban`/`unban`/`bans`/`stop`), pure and TTY-attached |
| `banner.ts` | Startup banner (port, LAN addresses) and the optional browser open |

## Running

The server and the built client are one process — there is no separate "server
script". From the repository root:

```bash
npm install
npm run dev      # tsx server.ts + Vite middleware (development, PORT=3000)
npm run build    # vite build + dist/server.cjs + dist/admin.cjs
npm start        # node dist/server.cjs (production)
```

`dist/server.cjs --print-config` prints the resolved settings as JSON and exits
without binding a port (the startup banner prints its own summary).

`dist/server.cjs` therefore needs `dist/` (the client bundle) next to it.
There is no `npm run server` script and no `TICK_RATE` variable: the tick rate
is fixed at 20 Hz (`server.ts`), and the port comes from the resolved settings
(`PORT` > `server-settings.json` > `3000`). `scripts/start-local.mjs` is the
one-click launcher around this (install → build only if `dist/` is missing → run).

### Environment variables

`serverSettings.ts` reads `server-settings.json` once at boot and
`settingsBoot.ts` applies the result to `process.env`; every variable below
overrides the matching key in that file (**environment > file > default**). The
transport/limit variables are runtime knobs read directly by `server.ts`, not
settings keys. The build version shown in the HUD and `/api/status` is
`GAME_VERSION` in `src/shared/types.ts` (mirrored by `package.json`).

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` | `3000` | HTTP + WebSocket bind port |
| `NODE_ENV` | `development` | `production` disables the Vite middleware |
| `ADMIN_TOKEN` | *(empty)* | Remote admin access; empty = localhost-only admin API |
| `SERVER_BOT_COUNT` | `12` | Bots per team at startup and the rebalance target |
| `SERVER_BOT_HP` | `130` | Bot max HP |
| `SERVER_BOT_BLOCKS` | `36` | Bot build budget per life (`50` when `SERVER_BETA=1`) |
| `SERVER_BETA` | `0` | Beta development rules: every structure caps at 4 per team (the cannon at 3), the ammo-cache blueprint can be crafted and placed, and bots spawn with 50 blocks |
| `ROUND_MINUTES` | `30` | Round length in minutes |
| `SERVER_RESPAWN_BLOCKS` | *(spawn budget)* | Build blocks a human gets on respawn (`0`-`500`, `0` = none); unset follows `SERVER_STARTING_BLOCKS` |
| `MAX_PLAYERS` | `12` | Human seats; bots never count against it |
| `SERVER_PRIVATE` / `SERVER_PASSWORD` | `0` / *(empty)* | Require a join password |
| `SERVER_SETTINGS` | `server-settings.json` | Settings file to read (working directory by default) |
| `BAN_FILE` | `bans.json` | Where persistent bans are stored |
| `LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |
| `LOG_FILE` | `logs/server.log` | Also append logs to this file; empty = terminal only |
| `LOG_DEATHS` | `0` | One audit line per death |
| `ALERT_WEBHOOK_URL` | *(empty)* | POST crash/error incidents off-host (uncaught exceptions, failed boot, dead loop, tick failures, failed shutdown steps); empty = off |
| `ALERT_SERVICE` | `voxel-fps-public` / `voxel-fps-dev` | Instance name stamped on reports (default from `NODE_ENV`) |
| `ALERT_ENVIRONMENT` | `NODE_ENV` | Environment stamped on reports |
| `TRUST_PROXY` | `0` | `1` only behind a reverse proxy; honours `X-Forwarded-For` for caps and IP bans |
| `MOVE_VALIDATION` | `on` | `off` disables anti-teleport/speed validation (only for scripted harnesses) |
| `WS_MAX_CLIENTS` / `WS_MAX_PER_IP` | `64` / `32` | WebSocket socket caps |
| `WS_MSG_RATE` / `WS_MSG_BURST` | `60` / `120` | Message budget: per socket on WebSocket, per session on the HTTP fallback |
| `SSE_MAX_SESSIONS` / `SSE_MAX_PER_IP` | `32` / `16` | HTTP/SSE fallback caps |

## Simulation model

- **20 Hz tick** (`serverGame.update(dt)`): respawn timers, player movement,
  bot AI, dropped-flag timers, captured-flag return timers, round clock,
  spawn-shield expiry, health regeneration and flag-capture checks.
- **Server-authoritative combat**: shots are validated against the shooter's
  weapon (rate limit + ammo), then resolved by a server raycast with line-of-sight
  and range falloff (`weaponDamage()`). Damage, kills, scores and stats are only
  ever applied on the server.
- **Spawn protection**: 2.5 s of immunity at every real spawn, cancelled by the
  player's own shot, and applied on both damage paths.
- **Regeneration**: 6 HP/s after 6 s without taking damage.
- **Rounds**: `ROUND_MINUTES` of CTF, then an intermission that resets captures,
  flags and spawns. Scoring is frozen outside a live round.
- **Roster**: the server keeps `SERVER_BOT_COUNT` combatants per team. A human
  joining retires one bot from that team; a leave/kick/disconnect spawns a
  backfill bot.

Shared constants (world size, spawns, flags, weapon table, round/feedback
timings) live in `src/shared/types.ts` — do not re-declare them here.

## Bot AI (`serverBot.ts`)

The perception and gun-crew rules are not defined here: they live in
`src/shared/botBrain.ts`, which the offline match in `src/game/game.ts` imports
too, so a bot sees at one eye height, one line-of-sight tolerance, one build
sight range and leaves a gun seat on one set of thresholds online and offline.
The decision model (this FSM) stays server-side.

Assault bots can request and drive team jeeps; one bot per team is assigned at a time, leaving engineers and defenders on foot. Separately, **workshop logistics** bots (up to two per team on a full roster) mine natural terrain and deposit blocks into their team's workshop — 12-block carries, topping the stock up to `BOT_LOGISTICS_MIN_STOCK` (110) and mining within 8 m of the workshop — keeping the jeep supply flowing without touching the two firebase engineers. Nearby humans get garage priority. Drivers evaluate reachable steering arcs against vehicle collision and ground checks, reverse and detour when blocked, and abandon after bounded retries. Movement collision uses the jeep's exact oriented rectangle — the same footprint bullets raycast — rather than a circumscribed circle. Across nine consecutive 10-minute bot matches there were no stuck abandonments; remaining exits were damage exits from enemy fire. Browser playtesting is still pending.

States: `ENGAGE`, `FLANK`, `CAMP`, `ADVANCE`, `GRABFLAG`, `RETURN`, `ESCORT`,
`DEFEND`, `BUILD`, `TRENCH`, `RETREAT`. Roles split roughly 60% assault (commit
to the enemy flag on a wide lane) and 40% support (hold a defensive post and
intercept carriers). Bots check line of sight before firing, revenge-target
their last attacker, prioritize enemy flag carriers, escort their own runner,
and harvest/place blocks through the same `canBuild()` / entity-clearance rules
as players.

Engineers are assigned separately: `ServerGame.addBot()` makes the first two
bots on each team engineers and fills that quota whenever a bot spawns. Assault
engineers may dig one forward firebase 40–95m short of the enemy stand. Support
engineers build a main structure on their post, then a 10m side annex when the
site is quiet and blocks remain. Non-engineers keep attacking or holding the
post; panic cover remains available to everyone. A `GRABFLAG` runner alone at
110–200m pauses up to 2.5s for a teammate before pushing (the stuck detector
counts that pause as stationary by design).

Every bot is humanised: a 0.25–0.55s target-acquisition delay, an ~8° aim cone,
distance-based hit falloff, weapon-aware kiting, reload-and-reposition instead of
duelling dry, panic cover, and stuck recovery (dig the blocker, re-route, then
re-plan; rate-limited and capped). Construction picks randomly from four viable
plans — `trench`, `l-trench`, `bunker`, `bunker-ports` — filtered by terrain and
the 36-block budget.

`npm run measure:bots -- 30` reports objective and construction activity
(captures, pickups, deaths, structure starts (`structuresStarted`) and
completions (`structuresCompleted`), blocks placed, recoveries) from a headless
round; use it before and after AI changes. The latest 30-minute run produced
1 capture, 12 pickups, 450 deaths, 585 blocks, 17 completed structures and
84 recoveries; starts matched completions.

## Protocol

The wire format is a small JSON schema defined once in
`src/shared/types.ts` (`ClientMessage` / `ServerMessage`). Do not hand-document
or duplicate it: add a variant there and both sides type-check.

Server → client highlights: `init` (full snapshot incl. round state),
`playerJoined` / `playerUpdated` / `playerLeft` (`playerHidden` when a body
leaves the interest radius — it stays on the roster), `playerShot`,
`hitConfirmed`, `playerDamaged` / `playerDied` (with `weapon` + `isHeadshot`),
`playerRespawned`, `voxelChanged`, `inventoryUpdated`, `scoreUpdate`,
`statsUpdate`, `flagPickedUp` / `flagDropped` / `flagReturned` / `flagCaptured`,
`roundUpdate` / `roundEnded`, `pong`, `kicked`.

Client → server: `join`, `playerInput`, `shoot`, `useTool`, `build`, `reload`,
`pickupFlag`, `captureFlag`, `toggleSpectator`, `footstep`, `requestRespawn`,
`ping`, `disconnect`.

## Security model

- Dead and spectating clients have `playerInput` / `shoot` / `build` /
  `useTool` / flag actions rejected (no ghost entities).
- Voxel edits are re-validated server-side (`canBuild()`, durability, reach).
- Weapon fire rate and magazines are enforced server-side; a replayed shot
  consumes nothing and deals nothing.
- Bans are checked at the WebSocket upgrade stage and persist across restarts.
- Admin endpoints require either a loopback peer or `ADMIN_TOKEN`.

## Tests

From the repository root: `npm test` (589 `node:test` cases). The suites load the
real `serverGame` / `serverWorld` / `serverBot` bundles from `dist/tests/`, so
they exercise real behaviour: voxel build/mine rules, bot trench building and
stuck-state handling, engineer assignment and forward-base/annex construction,
workshop deposits/jeep economics, bot jeep driving and workshop logistics bots,
rally staging, structure telemetry, CTF flag drops, spawn bounds, weapon balance,
the round lifecycle and the spawn-shield/regen/feedback layer.

## License

MIT — see [LICENSE](../../LICENSE).

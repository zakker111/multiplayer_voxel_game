# 🚀 Deployment Guide — Voxel FPS CTF

How to get the game live for developers and playtesters. **Render is the primary, fully-tested path**; Docker, Cloudflare Tunnel, VPS, and GitHub Pages options are included for community servers.

---

## ✅ Current Game Behavior (what you're deploying)

- **Single process**: `server.ts` serves the built client (`dist/`) AND the authoritative WebSocket game server on `process.env.PORT`. No separate frontend hosting needed.
- **Always 20v20**: Server boots with `SERVER_BOT_COUNT` bots per team (default 20 → 40 total; the public Render config pins 12 → 24). A human joining retires one bot from *their* team; a human leaving/disconnecting/kicked triggers an instant backfill bot on that team.
- **Server-authoritative gameplay**: damage/death/respawn/inventory, voxel edits (`canBuild()` flood-fill identical to client), and all CTF events (pickup/drop/return/capture at unified 7.0m radius) are validated server-side. Dead/spectating players' inputs are rejected (no ghost meshes). Respawn restores 20 blocks.
- **Bots**: FSM AI (ENGAGE / FLANK / CAMP / ADVANCE / GRABFLAG / RETURN / ESCORT / DEFEND / BUILD / TRENCH / RETREAT), 130 HP, 36-block budget, revenge targeting, flag-carrier priority, LOS-checked fire with aim error and a human reaction delay, kiting/panic cover, and a four-plan defensive structure pool (trench, L-trench, bunker, firing-port bunker).
- **Rounds & survivability**: 30-minute rounds (`ROUND_MINUTES`) with a 20s intermission that resets captures, flags, workshops and spawns; 2.5s spawn shields (cancelled by your own shot) and out-of-combat regeneration (6 HP/s after 6s). All server-authoritative.
- **Workshops & jeeps (online & Beta)**: Each team has a protected workshop; mine blocks with the pickaxe and deposit with `E` (40 blocks buys a jeep with `G`, max 2 per team). Two logistics bots per team mine and keep their workshop stocked (one on rosters under six bots). The HQ trickle is a floor, not an income: it tops the shop up to the 80-block opening stock and stops there, so every block above that has to be mined or won. Press `F` to enter/exit and WASD to drive. Flag carriers cannot ride.
- **Audio controls**: `M` or the HUD speaker button mutes all procedural sound; the HUD slider sets master volume. Settings persist in `localStorage`.
- **Admin API + CLI**: structured logs, live kick/ban/unban, persistent bans enforced at WS connect.

### Environment Variables (see `.env.example`)

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` | `3000` | Bind port (Render injects its own automatically) |
| `NODE_ENV` | `development` | Set `production` when hosted |
| `SERVER_MAP_SIZE` | `768` | Square arena side in blocks (`320`-`1280`, multiple of 32); the client reads it from `/api/status` |
| `SERVER_BOT_COUNT` | `20` | Bots per team at startup & rebalance target |
| `SERVER_BOT_HP` | `130` | Bot max health |
| `SERVER_BOT_BLOCKS` | `36` | Bot build budget per life |
| `ROUND_MINUTES` | `30` | Round length in minutes (clock + reset between rounds) |
| `RESPAWN_SECONDS` | `4` | Seconds a dead player waits before respawning (`0`-`120`, read at startup) |
| `MAX_PLAYERS` | `12` | Human seats; bots never count against it |
| `ADMIN_TOKEN` | *(empty)* | Gates admin API access for tunneled/remote callers; an unrelayed loopback caller (the local CLI) is always allowed; empty = remote admin disabled |
| `SERVER_PRIVATE` / `SERVER_PASSWORD` | `0` / *(empty)* | Require a join password |
| `TRUST_PROXY` | `0` | `1` only behind a reverse proxy (per-IP caps + IP bans use `X-Forwarded-For`) |
| `ALLOWED_ORIGINS` | `https://zakker111.github.io` | Extra page origins allowed to open a game session (comma-separated), besides this server's own. The project's GitHub Pages client is allowed by default; add more origins when another static host serves the client. Every other site gets 403 on `/api/game/events`, `/api/game/message` and the socket upgrade |
| `LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |
| `LOG_FILE` | `logs/server.log` | Append logs here; empty = terminal only (rotates at 5 MB) |
| `LOG_DEATHS` | `0` | One audit line per death |
| `ALERT_WEBHOOK_URL` | *(empty)* | Crash/error reports off-host: POSTs uncaught exceptions, failed boots/listens, a dead game loop (and its recovery) and repeated tick failures to a Discord/Slack/JSON webhook. Empty = off |
| `ALERT_SERVICE` | `voxel-fps-public` / `voxel-fps-dev` | Instance name in each report (default from `NODE_ENV`) |
| `ALERT_ENVIRONMENT` | `NODE_ENV` | Environment stamp in each report |
| `BAN_FILE` | `bans.json` | Persistent ban store path |
| `WS_MAX_CLIENTS` / `WS_MAX_PER_IP` | `14` / `13` at 12 seats (`MAX_PLAYERS + 2`, one more per IP) | Socket caps (global / per IP), sized from `MAX_PLAYERS` |
| `CONNECT_RATE_MAX` / `CONNECT_RATE_WINDOW_MS` | `MAX_PLAYERS + 2` (14 at 12 seats, floor 10) / `10000` | New connections per IP inside a sliding window, shared by WS upgrades and SSE streams; stops open/close churn the concurrent caps alone allow, while still letting a lobby on one address arrive at once |
| `WS_MSG_RATE` / `WS_MSG_BURST` | `60` / `120` | Message budget: per socket on WebSocket, per session on the HTTP fallback |
| `SSE_MAX_SESSIONS` / `SSE_MAX_PER_IP` | `14` / `13` at 12 seats (`MAX_PLAYERS + 2`, one more per IP) | HTTP/SSE fallback caps, sized the same way |

Set these in the platform's environment (Render dashboard, Docker/Compose, or
your shell). The Node server reads the process environment and does **not** load
a `.env` file by itself; `docker compose` only uses one for `${…}` substitution.
Port, bot count, round length, privacy and logging can also live in
`server-settings.json` — environment wins over it, and it wins over defaults.

The four transport caps follow `MAX_PLAYERS` unless you set them
(`transportCaps()` in `src/server/limits.ts`). A client uses one transport, not
two: a WebSocket for play, and the SSE stream only when the socket cannot live
behind a proxy or an iframe. A full lobby is therefore `MAX_PLAYERS` connections
on one transport, and the ceiling is that plus the two overlaps a reload creates
— the tab that reconnects before its old socket is torn down, and one more
attempt landing while that one closes. A 12-seat server holds **14 sockets and
14 streams**, with **13 per address** so a whole NAT, hairpinned LAN or proxied
lobby fits together with one reconnect; a 6-seat dev server gets 8 and 8, 7 per
address. The shared connection window scales the same way (`MAX_PLAYERS + 2` per
10 s, floor 10), because the old flat ten refused the eleventh player of a
twelve-seat lobby and the twelfth reconnect of that lobby after a restart. The
server logs the resolved numbers at startup (`transport caps: 12 seats → SSE 14
(13/ip), WS 14 (13/ip)`), and `npm run smoke:lobby` boots a throwaway 12-seat
server, fills it, restarts it and reconnects the same lobby inside these caps.

### Error reporting (public and dev)

Both entry points — `npm run dev` and `npm start` — install the same reporters,
so the public server and the `:3355` dev unit are covered by one setting:

```bash
ALERT_WEBHOOK_URL=https://discord.com/api/webhooks/<id>/<token> npm start
```

The URL can be a Discord or Slack incoming webhook, or any HTTPS endpoint that
accepts a JSON POST (the body carries `text` and `content` beside structured
fields). With it unset, reporting is off and the host log stays the only
record.

What is reported: an **uncaught exception** (reported, then the process exits 1
the way it would have), an **unhandled rejection** (reported, the round keeps
running), a **failed boot or listen** — the deploy that never came up, a **game
loop that stops finishing frames** for the `/api/health` budget (5 s) and its
recovery, a **tick that throws** (one incident a minute), and a **shutdown step
that fails**. Identical incidents are folded for a minute and sends are capped
at five a minute; folded reports ride the next one as `suppressed`. Nothing
player-identifying is sent (tick context is counts and the round phase), and
the webhook URL is never logged because it can embed a token.

On Render set `ALERT_WEBHOOK_URL` in the dashboard (the Blueprint declares it as
a secret); Compose reads it from `.env`; the dev unit passes it in its
`Environment=`. `/api/health` still drives platform restarts — this is the
out-of-band copy for a failure the platform does not surface to you.

---

## 🏠 Option 0: Your own Ubuntu machine (LAN now, internet with port forwarding)

**Time:** ~2 min · **Cost:** free · **Difficulty:** ⭐ Easy (router access needed for the internet part)

One process serves the web client and the authoritative WebSocket server on a
single port, so one forwarded TCP port is the whole public setup.

```bash
cd voxel
npm install
npm run build                                  # development build (unminified + sourcemaps);
                                               # use `npm run build:prod` for a release bundle
PORT=3333 SERVER_BOT_COUNT=12 npm start        # npm run serve -- --port 3333 also works
```

The banner prints the addresses:

```
Local      http://127.0.0.1:3333
Same network  http://192.168.0.101:3333
```

Keep that terminal open; `stop` (or Ctrl+C) shuts the server down cleanly and
prints the shutdown summary.

1. **Same Wi-Fi (no router changes).** Share the *Same network* address, e.g.
   `http://192.168.0.101:3333`. Find it yourself with
   `ip -4 -o addr show scope global` (the interface is usually `wlp…` on Wi-Fi or
   `enp…` on Ethernet).
2. **Open the Ubuntu firewall** for the port, unless `ufw` is inactive
   (`sudo ufw status`): `sudo ufw allow 3333/tcp`. On a cloud VM also allow the
   port in the provider's security group.
3. **Over the internet.** Forward **TCP 3333** in the router's
   NAT / port-forwarding page to this machine's LAN IP, then share
   `http://<public-ip>:3333` (`curl ifconfig.me` prints the public IP). Two
   things make this stick: reserve the LAN IP in the router's DHCP table, and
   remember that most home connections get a new public IP on reconnect.

   **Check the forward after every change:** `npm run port-check`
   (`npm run port-check -- <host:port>` for another address, `NODES=6 …` for more
   vantage points). It opens a TCP connection to `<public-ip>:<port>` from several
   countries and exits 0 only when an outside client can connect — a local
   `curl localhost` cannot prove a forward, and many routers do not loop back to
   their own public IP. On CLOSED, the rule is missing or bound to the wrong WAN
   interface or LAN IP; some firmware only lets you set the interface while
   *adding* a rule, so delete and re-add it rather than editing.
4. **Moderation from outside.** Set `ADMIN_TOKEN=<secret>` on the server; without
   it the admin API and CLI are localhost-only. Then
   `npm run admin -- status --url http://<public-ip>:3333 --token <secret>`.
   **Who is playing:** `npm run who` prints how long the server has been up (a
   restart resets it), the live round, the time left and the local clock time the
   round ends or the next one starts, the score and the per-team head count, plus
   a row per connected human — no log reading (`npm run who --
   84.249.14.158:3333` for another server, `--token` for a remote call when
   `ADMIN_TOKEN` is set (the local CLI needs no token);
   without it uptime and names come from the localhost-only admin endpoint and
   the command still prints counts when that is refused).
5. **No router access?** Skip forwarding and use a tunnel instead (Option 3) — a
   `https://…trycloudflare.com` link works from anywhere and needs no firewall
   change.
6. **Behind NAT with no port forward, or the page loads but players cannot
   join:** the client and the WebSocket share the port, so a proxy in front only
   has to pass `/ws` upgrades through — see the Nginx block in Option 4.
7. **Keep the log from filling the disk.** The unit already sends stdout and
   stderr to `logs/systemd.log`, which is where the app writes every line, and
   it sets `LOG_FILE=` so the app does not also keep its own `logs/server.log`
   copy — one file, counted once. `npm run rotate:logs` rotates it: it copies
   the live file to `logs/systemd.log.1` and then truncates it in place, which
   keeps the running service writing through its already-open file descriptor —
   no restart, no dropped players (`--max-bytes`, `--keep`, `--dry-run`,
   `--force` are optional; defaults are 5 MB per file and 5 copies, so at most
   25 MB of history). A systemd **user** timer runs the same script every 10
   minutes, so it needs no root:
   `systemctl --user enable --now voxel-logrotate.timer`.
8. **One link that survives an IP change.** A home line's public address changes
   on reconnect, so `http://<ip>:3333` stops working as a shared link. Create a
   free [DuckDNS](https://www.duckdns.org) subdomain, then keep it current with
   `npm run ddns`: it detects the current public IPv4 and refreshes the A record
   with one HTTPS GET, printing a line only when the address actually changes.
   `voxel-ddns.timer` runs it every five minutes as your user (no root) and reads
   the token from `~/.config/voxel-fps/ddns.env` (`DUCKDNS_DOMAIN`,
   `DUCKDNS_TOKEN`, `chmod 600`), so the secret never enters the repo. Players
   then join at `http://<subname>.duckdns.org:3333`, and
   `npm run port-check -- <subname>.duckdns.org:3333` proves the name resolves
   and the forward still works.
9. **Watch it from a browser.** `npm run dashboard` serves a self-refreshing page
   at `http://127.0.0.1:3334` — round clock and end time, uptime, human players
   by team, and a live tail of `logs/systemd.log` with level colours.
   `voxel-dashboard.service` keeps it running. It binds to loopback on purpose:
   the admin player list and the log are not for the internet, so set
   `HOST=0.0.0.0` only when the LAN genuinely needs it.

   The same page has a **Public link** card: the line's current public IP, the
   `http://<ip>:3333` address to share, and whether outside hosts can actually
   open that port. It re-tests every three minutes with the same check-host.net
   vantage points as `npm run port-check`, turns the card red and raises a banner
   when nobody can connect (dropped port forward or a new public IP), and notes
   when the IP has changed. Override the interval with `PUBLIC_CHECK_MS` (ms) and
   the tested port with `GAME_PORT`.
10. **Deploy by pushing.** `voxel-deploy.timer` checks `origin/main` every minute
    from a dedicated checkout (`~/voxel-fps-src`) and, when it has moved past the
    last deployed commit, builds, runs `tsc --noEmit`, the test suite and a
    headless **gameplay smoke** (`scripts/game-smoke.mjs`: it boots its own server
    on a throwaway port, joins, crafts a blueprint at the bench, fires a shot and
    checks the roster and round clock), swaps the new `dist/` + scripts into
    `~/voxel-fps`, restarts the service and waits for `/api/health`. A commit
    that fails the gate never reaches the running game, and a build that does not come up is rolled back to the previous
    `dist/` automatically; the last good commit and failures live in
    `~/voxel-fps/logs/deploy-state.json`. Run it by hand with `npm run deploy`
    (`--force` re-deploys the current commit), and watch it with
    `journalctl --user -u voxel-deploy -f`.
11. **A second runtime does not pay for the build twice.**
    `voxel-fps-dev-deploy.service` runs the same script from its own checkout
    (`~/voxel-fps-src-dev`) against `~/voxel-fps-dev` on port 3355, with its own
    state gate and its own `/api/health` check. Both runtimes always sit on the
    same commit, so the dev unit sets `DEPLOY_REUSE_FROM=~/voxel-fps`: once the
    public deploy has built, typechecked, tested and health-checked that commit,
    the dev deploy copies that `dist/` instead of building again, which keeps a
    push at one build and one test run. It waits up to
    `DEPLOY_REUSE_WAIT_SECONDS` (default 180) for the public runtime to get
    there, and falls back to a local build if that runtime failed the commit,
    never reached it, or moved on while the copy was in flight. The dev run
    still swaps its own `dist/`, restarts its own service and must answer on
    3355; `reusedFrom` in `~/voxel-fps-dev/logs/deploy-state.json` records a
    reused deploy. `journalctl --user -u voxel-fps-dev-deploy -f` shows the
    `reuse:` lines.

    The same dev battle is also available **without any server**: the landing
    page's **Dev Mode — 20v20 bots** button (`?mode=dev`) runs an offline match
    with 20 bots a side and no network, which is how a change is checked from
    the static GitHub Pages client.

    **The two play the same battle.** Both field 20 bots a side from one shared
    number — `DEV_MODE_BOTS_PER_TEAM` in `src/shared/types.ts`, which the dev unit
    passes as `SERVER_BOT_COUNT` — both run the same build from `main` (the dev
    deploy copies the public `dist/`), both are bots-only, and both use the
    standard rules and the standard 30-minute round clock. The dev unit no longer
    sets `SERVER_BETA` or `ROUND_MINUTES`: those put beta structure caps, the ammo
    cache and 10-minute rounds on the dev server while Dev Mode played the standard
    game, so a fix checked in one could not be trusted in the other.

    What still differs is access and convenience, not the battle: the dev server
    is server-authoritative and passworded (`SERVER_PRIVATE=1`), allows
    `MAX_PLAYERS=6` so a couple of LAN friends can join, and its
    `SERVER_STARTING_BLOCKS=200` saves the tester the first mining run. Both open
    their workshops at the shared 80-block `WORKSHOP_START_STOCK`, and both place
    the same 20-block forward supply crate under the 3-per-team cap. Offline bots also mine: two logistics bots a side dig natural ground and bank
    12-block carries up to the same 110-block watermark the server's miners keep,
    so Dev Mode's shop has real income above the HQ trickle. Both spend that
    stock in the same rotation — MG nest, cannon, mortar, spotting post, jeep,
    then a crate — so the opening nest is funded first and the rest of the
    catalogue gets a share. Both also send one bot tank detail a side: a driver
    builds and steers the hull and fires the cannon, and a second bot walks to
    the cupola and fires the MG. Both bot hosts read the same `BOT_TANK_*`
    numbers, and a test fails if they drift. Set those
    back to the defaults (or drop the lines) for a byte-for-byte dev-mode match.

#### Playtest server (one server, one tunnel)

A playtest is one server, not three. Stop the public and dev runtimes, their
tunnels and both deploy timers on the host first, so nothing brings them back:

```bash
systemctl --user disable --now voxel-fps.service voxel-fps-dev.service \
  voxel-tunnel.service voxel-tunnel-dev.service \
  voxel-deploy.timer voxel-fps-dev-deploy.service
```

Then run the playtest runtime from a built checkout with the checked-in preset:

```bash
npm ci && npm run build
NODE_ENV=production SERVER_SETTINGS=server-settings.playtest.json node dist/server.cjs
```

`NODE_ENV=production` is required: without it the server runs its Vite dev
middleware and serves the unbuilt sources, which is slow over a tunnel and
fails on a cold page. With it, `dist/` is served and the page loads as built.

`server-settings.playtest.json` binds port **3360**, allows **16** humans, keeps
**15** bots a side and runs 30-minute rounds. It is not private, so anyone with
the tunnel link can join; set `"private": true` and a password there to close it.

A quick tunnel is the fallback while `tunnel.config.json` has no `domain`:

```bash
cloudflared tunnel --url http://127.0.0.1:3360
```

Check the link answers before sharing it:

```bash
curl -fsS https://<words>.trycloudflare.com/api/health
```

For a stable lobby URL, fill `domain` in `tunnel.config.json` (for example
`example.com`), then create the named tunnel and route `play.voxel.<domain>` to
`http://127.0.0.1:3360` as shown under [Fixed names](#fixed-names-named-tunnel).
Put only that host in the laptop's `~/.cloudflared/config.yml`:

```yaml
tunnel: <tunnel-id>
credentials-file: /home/<user>/.cloudflared/<tunnel-id>.json
ingress:
  - hostname: play.voxel.<domain>
    service: http://127.0.0.1:3360
  - service: http_status:404
```

Once `domain` is set, `scripts/supervise-playtest.mjs` starts
`cloudflared tunnel --no-autoupdate run voxel` instead of a quick tunnel. The
address stays `wss://play.voxel.<domain>` across restarts and reboots, and the
supervisor publishes that same address once `/api/health` answers. Check it
with `npm run tunnel:url -- playtest_1`.

#### Keep the laptop playtest_1 server up automatically

`playtest_1` runs on the laptop. `scripts/supervise-playtest.mjs` keeps it up
without hand starts:

- it runs `dist/server.cjs` with `server-settings.playtest.json` (port 3360);
- it waits until `/api/status` reports the bots active before it counts the
  server as up;
- it runs the tunnel after the server is ready. With a `domain` in
  `tunnel.config.json` it runs `cloudflared tunnel --no-autoupdate run <name>`
  and the fixed host is `https://play.voxel.<domain>`; while `domain` is empty
  it runs `cloudflared tunnel --url http://127.0.0.1:3360` (quick tunnel);
- it starts either process again after an exit or a failed health check (a live
  server gets the normal restart announcement first);
- it writes the `playtest_1` URL into `public/servers.json`, commits that one
  file and pushes `origin main`. A quick tunnel gets a new URL on every boot or
  tunnel restart; the named tunnel keeps `wss://play.voxel.<domain>`, so the
  lobby row stops changing. `PLAYTEST1_TUNNEL_NAME` overrides the default tunnel
  name `voxel`.

On the laptop, pull the latest `main` first (`git pull --rebase`), then make
sure Node 24 and `cloudflared` are ready. The installer runs
`npm ci --include=dev` when `node_modules/` is missing and always runs
`npm run build`, so the server includes the current code (including
`activeBots`). `cloudflared` must be installed and on `PATH` (or set
`CLOUDFLARED` to its full path). Keep the laptop checkout on `main`.
`git push origin main` must work on the laptop, or the lobby will keep the old
URL. The supervisor skips publishing while a merge or rebase is in progress.

Install the autostart once:

```bash
node scripts/install-playtest-autostart.mjs
```

This starts the supervisor now and registers it for future boots. Run it again
after a pull to rebuild and restart the supervisor:

| Platform | Autostart |
| :--- | :--- |
| Windows | Task Scheduler task `VoxelPlaytest1`, at sign-in by default |
| Linux | user systemd unit `voxel-playtest1.service`; `loginctl enable-linger <user>` makes it start at boot before sign-in |
| macOS | LaunchAgent `com.voxel.playtest1`, at login |

On Windows, you can also start `playtest_1` at boot before anyone signs in.
Open an Administrator terminal and run:

```powershell
node scripts/install-playtest-autostart.mjs install --boot
```

This gives the task a boot trigger and tells Task Scheduler to run it as your
account without saving your password (that mode is called `S4U`). It needs an
Administrator terminal and the "Log on as a batch job" right (Administrators
have it by default). No password is stored in a script or in Task Scheduler.
This mode has no Windows network credentials and cannot open encrypted files.
Outbound internet connections still work, so the tunnel and `git push` can run.
Use an SSH key without a passphrase for `git push`. To go back to the sign-in
task, run the installer again without `--boot`.

Check or remove it, or run it by hand:

```bash
node scripts/install-playtest-autostart.mjs status
node scripts/install-playtest-autostart.mjs uninstall
npm run supervise:playtest1
```

Logs: `logs/playtest1-supervisor.log`, `logs/playtest1-server.log`,
`logs/tunnel-playtest1.log`.

#### TLS in front of both servers (Cloudflare tunnels)

The GitHub Pages build is served over `https:`, so it cannot open a plain
`http://` game server at all — the browser blocks the request as mixed content,
before any CORS rule or origin check runs. And even on the LAN, an http server
sends the dev password and the admin token in clear text. Both problems are the
same problem: the game needs a certificate in front of it.

This machine has no DuckDNS name configured and no ports 80/443 reachable from
the internet, so **Cloudflare Tunnel** is what fits here: Cloudflare terminates
TLS at its edge, and `cloudflared` dials *out* from the machine — no port
forwarding, no inbound firewall rule, no certificate to renew and no privilege to
bind a low port.

##### Fixed names (named tunnel)

Fill the one `domain` value in [`tunnel.config.json`](tunnel.config.json) with
the apex domain that is active in Cloudflare, for example:

```json
{ "domain": "example.com" }
```

The link scripts derive three hosts from that value — `voxel.example.com` for
the public server, `dev.voxel.example.com` for the dev server, and
`play.voxel.example.com` for the laptop `playtest_1` server — so the domain is
never copied into `servers.json`, a unit file or this guide. Leave it empty
until Cloudflare authorization is complete; the quick tunnel below keeps working
in the meantime. Commit the one-value config change before running
`links:refresh`: the publisher deliberately leaves a checkout with uncommitted
changes alone, so the timer publishes after the commit.

After `cloudflared tunnel login` has authorized this machine, create one named
tunnel and route the names you use to it:

```bash
cloudflared tunnel create voxel
cloudflared tunnel route dns voxel voxel.<domain>
cloudflared tunnel route dns voxel dev.voxel.<domain>
cloudflared tunnel route dns voxel play.voxel.<domain>
```

Put the hostnames that machine serves in that tunnel's config
(`~/.cloudflared/config.yml`). For `playtest_1` on the laptop, map only
`play.voxel.<domain>` to port 3360:

```yaml
tunnel: <tunnel-id>
credentials-file: /home/<user>/.cloudflared/<tunnel-id>.json
ingress:
  - hostname: play.voxel.<domain>
    service: http://127.0.0.1:3360
  - service: http_status:404
```

On the shared public/dev host, map `voxel.<domain>` to `http://127.0.0.1:3333`
and `dev.voxel.<domain>` to `http://127.0.0.1:3355` in the same way. A named
tunnel needs no per-restart URL: the names, the certificate and the DNS routes
stay put, and the game still speaks plain HTTP/WS on loopback behind the edge.
The `playtest_1` supervisor reads `domain` from `tunnel.config.json` and starts
`cloudflared tunnel --no-autoupdate run voxel` itself; on the shared host point
the existing user units at `cloudflared tunnel run voxel` instead of the
quick-tunnel `--url` command.

```bash
systemctl --user enable --now voxel-tunnel.service voxel-tunnel-dev.service
npm run tunnel:url     # fixed public/dev hosts, each checked against /api/health
```

`tunnel:url` reads `domain` from `tunnel.config.json`; once it is filled it asks
`https://voxel.<domain>/api/health` and `https://dev.voxel.<domain>/api/health`
and exits non-zero if either name is missing or silent. `npm run tunnel:url --
playtest_1` asks only `https://play.voxel.<domain>/api/health` (for the laptop),
and `npm run tunnel:url -- all` asks all three hosts.

##### Quick tunnel (fallback until the named tunnel is authorized)

Two user units keep one quick tunnel per server while the fixed domain is empty:

| Unit | In front of | Where its URL is logged |
| :--- | :--- | :--- |
| `voxel-tunnel.service` | public server `:3333` | `~/voxel-fps/logs/tunnel.log` |
| `voxel-tunnel-dev.service` | private dev server `:3355` | `~/voxel-fps/logs/tunnel-dev.log` |

The helper reads the last `https://<words>.trycloudflare.com` in each log
(override the paths with `TUNNEL_LOG` / `TUNNEL_DEV_LOG`), then asks each host for
`/api/health` so a URL left over from a tunnel that has since restarted is
reported as not answering instead of being copied into a chat as if it worked.
It exits non-zero when either side is missing or silent, so it is also usable in
a script. When you only want the grep:

```bash
grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' ~/voxel-fps/logs/tunnel.log | tail -1      # public
grep -oE 'https://[a-z0-9-]+\.trycloudflare\.com' ~/voxel-fps/logs/tunnel-dev.log | tail -1  # dev
```

**A stable play link.** A shared `?server=wss://…` URL (and any bookmark) goes
stale as soon as a quick tunnel restarts. The lobby already reads
`public/servers.json` from its own origin and probes every entry, and the Pages
build publishes that file, so the stable address is the Pages site itself:

- `https://<owner>.github.io/<repo>/` — the lobby lists the live public server,
- `https://<owner>.github.io/<repo>/links.html` — one row per advertised
  server, each with its current hostname, its live player count
  (`3/16 players`, refreshed every 15 s) and its own **Play** button.

`scripts/tunnel-links.mjs` also watches every server in the list. It asks
each one for `/api/status` once a minute. When a server has not answered for
3 minutes it prints `ALERT: <name> has not answered for N minutes` to the log,
publishes `public/health.json` and commits it, so the links page can say
"offline for 5 minutes" in red. A server that answers again prints
`RECOVERED: ...`. Set `ALERT_AFTER_MINUTES` to change the 3-minute delay.

### What the log records

The server writes one line per event to `LOG_FILE` (`logs/playtest.log` on the
playtest host) and to stdout: startup settings, bot spawns and backfills, every
connection and disconnect with its address and the live socket count,
`[audit] join` and `[audit] leave` lines with name, address, team, seat count
and minutes played, round start and end with all scores, flag pickups and
captures, kicks, bans, and join refusals (wrong password, wrong arena size,
banned name, server full). A death that involves a human is logged; bot-on-bot
deaths need `logDeaths`.

### The alert on your phone

Set `NTFY_TOPIC` in Settings → Project settings → Secrets. The watcher posts
each `ALERT` and `RECOVERED` line to `https://ntfy.sh/<topic>`; install the
ntfy app and subscribe to the same topic. Use a long, hard-to-guess topic:
anyone who knows it can read your messages. `NTFY_URL` points at another ntfy
server and `NTFY_TOKEN` protects a private one.

Quiet hours are `QUIET_FROM` (22:00) to `QUIET_TO` (09:00) on the
`QUIET_TZ` clock (Europe/Helsinki). Messages raised in that window are held in
`logs/notify-queue.json` and sent at the first check after it ends, marked
`(held from HH:MM UTC)`. Nothing is dropped and nothing arrives at night.
`npm run notify:test` sends one test message.

`scripts/refresh-links.mjs` keeps that list current. When `tunnel.config.json`
has a domain, it derives `wss://play.voxel.<domain>`, requires it to answer
`/api/health`, and writes it to `public/servers.json`. A fixed name does not
flap, so no debounce is needed. While `domain` is empty, the script keeps the
old quick-tunnel path: read the newest URL from the public tunnel log, require
health, and wait for the same hostname on two timer runs. Either way it commits
only `public/servers.json` and pushes `main`; the Pages build advertises it
within a minute or two. A checkout with uncommitted changes, or with commits of
its own, is left alone.

```bash
npm run links:refresh                 # publish the fixed (or current quick) address
npm run links:refresh -- --print      # domain, public/dev hosts and join links
npm run links:refresh -- --dry-run    # what it would advertise
systemctl --user enable --now voxel-links.timer   # every two minutes, as your user
```

On the Pages build, put the public hostname (bare, no scheme) in the lobby's
address field; or open the dev hostname directly — it serves the dev client
*same-origin*, so it needs no `ALLOWED_ORIGINS` entry, and its join password
travels over TLS. Past either tunnel the game still speaks plain HTTP/WS on
`127.0.0.1`; only the edge is public.

**Behind a tunnel the admin API is not "local".** `cloudflared` connects from
127.0.0.1, so every relayed request has a loopback socket; without a fix a tunnel
would publish kick/ban to anyone holding the URL. The server now treats a request
carrying a proxy header (`cf-ray`, `cf-connecting-ip`, `x-forwarded-for`,
`x-real-ip`) as remote, so admin needs a token. The public unit reads one from
`~/.config/voxel-fps/admin.env` (mode `0600`, via `EnvironmentFile=`):

```bash
source ~/.config/voxel-fps/admin.env
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://<public-tunnel>/api/admin/status
npm run who -- --token "$ADMIN_TOKEN"     # the CLI takes the same value
```

The token gates the tunnel, not the shell: an unrelayed loopback caller (`npm run
who`, `npm run admin`, `curl localhost`) keeps working without it, because those
requests carry no proxy header. Only a relayed request needs the token, and
without `ADMIN_TOKEN` a relayed request gets in nowhere. `CF-Connecting-IP` is trusted
when the peer is loopback, so per-IP caps, bans and the join audit see the real
player instead of 127.0.0.1 for everyone behind the tunnel.

**What a quick tunnel does not give you:** the hostname is generated per start
(it changes on every restart or reboot — re-run `npm run tunnel:url` and share the
new link), Cloudflare rate-limits quick tunnels and offers no uptime promise.
Once the named tunnel is authorized, fill the one `domain` value and the fixed
hosts take over. Another option if you do not own a domain:

**Caddy with a DuckDNS name.** Costs nothing, but you must: create the DuckDNS
subdomain and put `DUCKDNS_DOMAIN`/`DUCKDNS_TOKEN` in
`~/.config/voxel-fps/ddns.env` so `voxel-ddns.timer` keeps the A record current;
forward TCP 80 and 443 on the router to this machine and allow them through its
firewall; and let Caddy bind those ports (root, or
`setcap cap_net_bind_service=+ep` once). Caddy then serves
`https://<name>.duckdns.org` with a Let's Encrypt certificate and proxies to
`:3333` — and the lobby/`ALLOWED_ORIGINS` point at that name instead of a tunnel.

For a server that must survive logouts and reboots, use Option 4 (VPS +
PM2/Nginx); the PM2 boot hook needs root, which is why this option stops at a
terminal that stays open.

---

## ⭐ Option 1: Render Blueprint (Primary — auto-deploy from GitHub)

**Time:** first setup ~5 min, updates ~2–4 min · **Cost:** ~$7/mo (Starter, 0.5 CPU) · **Difficulty:** ⭐ Very Easy

This repo ships [`render.yaml`](render.yaml), so Render configures the whole service from that file — no build/start commands, region or env vars to type in. You only walk the Blueprint wizard and answer one prompt.

1. `render.yaml` is already at the repo root of `main`, so the wizard finds it with no Blueprint Path to type. (If the code is ever moved underneath a subdirectory, add `rootDir: <dir>` to the service and keep this file at the root. Only if this file moves too do you set the wizard's **Blueprint Path**, e.g. `voxel/render.yaml`.)
2. Sign in at [dashboard.render.com](https://dashboard.render.com) with GitHub.
3. **New +** (top right) → **Blueprint**.
4. **Connect a repository** → `zakker111/multiplayer_voxel_game`. If it is not listed, click **Configure account** and grant Render access to that repo, then come back and refresh the list.
5. Name the Blueprint (e.g. `voxel-fps`) and confirm **Branch: main** → **Deploy Blueprint**.
   - Render parses `render.yaml` and shows one **Web Service** named `voxel-fps-ctf` (Node, Starter `0.5c-512mb`, Oregon).
   - It prompts for **`ADMIN_TOKEN`** — the only value you supply. See [ADMIN_TOKEN](#admin_token-during-setup) below.
6. Watch the first deploy. Render prints its own lines (`Cloning from https://github.com/…`, the build, then `Build successful 🎉`). The app then logs three lines, in this order, each prefixed `<ISO timestamp> [LEVEL] [server]`:
   - `ADMIN_TOKEN not set — admin API open to localhost only. Set ADMIN_TOKEN to allow remote access.` (warn — only when you left the prompt blank)
   - `game loop started tickRate=20Hz`
   - `Voxel FPS server listening on 0.0.0.0:<port> (admin: localhost-only)` — the suffix reads `token-protected` when you supplied a token

   Render marks the deploy **Live** once the service answers its health check on `/api/health`, which stays 200 only while the game loop is advancing (503 after 5 s without a completed frame), so a wedged loop is restarted rather than left running. Open the page as well.
7. Read your URL off the service page: `https://<service-name>.onrender.com`. Nothing else to configure: with no `?server=` override the client builds its socket URL from `window.location.host`, using `wss://` whenever the page is served over HTTPS.

### What `render.yaml` sets

| Field | Value |
| :--- | :--- |
| `runtime` / `plan` / `region` | `node` / `0.5c-512mb` (Starter, 0.5 CPU / 512 MB, $7/mo) / `oregon` |
| `branch` / `autoDeployTrigger` | `main` / `commit` (redeploy on every push) |
| `buildCommand` | `npm ci --include=dev && npm run build:prod` — `--include=dev` is required because Vite and esbuild are devDependencies and `NODE_ENV=production` |
| `startCommand` | `npm start` (`node dist/server.cjs`; binds Render's injected `$PORT`) |
| `healthCheckPath` | `/api/health` (503 when the game loop stops advancing) |
| `envVars` | `NODE_ENV=production`, `SERVER_BOT_COUNT=12`, `ROUND_MINUTES=30`, `TRUST_PROXY=1` (each is described in the environment table above), plus `ADMIN_TOKEN` — see below |

`TRUST_PROXY=1` is what lets the per-IP socket caps and IP bans see the real client address behind Render's proxy; leave it unset if the server is ever exposed directly, since the header is client-controlled.

Change any of these by editing `render.yaml` and pushing to `main`; the Blueprint re-syncs itself. Use the dashboard **Environment** tab only for secret values.

A dashboard-managed Render service that runs `npm run build` still publishes the same minified release bundle: Render sets `RENDER=true` at build time, so `scripts/build.mjs` selects `build:prod` (the `render.yaml` command) for both `npm run build` and `npm run build:dev`. Local and LAN builds stay unminified with sourcemaps (`build:local`). At runtime, a Render service with no `SERVER_BOT_COUNT` variable defaults to the same 12v12 roster `render.yaml` configures.

### ADMIN_TOKEN during setup

`ADMIN_TOKEN` is declared with `sync: false`, which means Render asks for it during Blueprint creation and never reads the value back from git.

- **Leave it blank** (recommended to start): the admin API stays reachable from the server host only, so remote `npm run admin` calls return 401. Nothing else is affected — the match, CTF, bots and building all work normally.
- **Paste a long random secret**: remote moderation works, e.g. `npm run admin -- players --url https://<url>.onrender.com --token <secret>`.

Render only prompts on the *first* creation. To set or rotate it later: service → **Environment** → `ADMIN_TOKEN` → **Save changes** → the service restarts. A Blueprint update from git leaves `sync: false` variables untouched.

**Updates:** every push to `main` triggers a rebuild+redeploy (~2–4 min). If a build fails, Render keeps serving the previous version — check the deploy logs.

**Plan behaviour** ([Render compute plans](https://render.com/docs/compute-plans)): Starter never spins down, so a match stays live and the first visitor never waits on a cold start. A 24-bot server measures ~135 MB RSS and ~2.5 ms per 20 Hz tick (~0.05 core of simulation, more with humans and shells), so 512 MB and 0.5 CPU both have room to spare at `SERVER_BOT_COUNT=12`. The free plan (0.1 CPU) is the one with no headroom, and it spins down when idle. The filesystem is ephemeral on every Render plan, so `bans.json` is lost on redeploy and restart.

**Playtesters must hard-refresh** (Ctrl/Cmd+Shift+R) after each deploy to load the new client bundle.

**Share invite links:** in-game Multiplayer menu → **Copy Link**, or append `?mode=online&team=red` / `?mode=online&team=blue` to your URL. Developers can use `?mode=beta` for the development build (identical authoritative server, Beta HUD badge). Anyone clicking joins your live server on that team (a bot steps aside automatically).

---

## 🐳 Option 2: Docker / docker-compose

```bash
docker compose up -d          # builds multi-stage image, runs on port 3000
docker compose logs -f        # watch structured server logs
```

Override env at runtime as needed, e.g.:
```bash
PORT=8080 SERVER_BOT_COUNT=5 ADMIN_TOKEN=secret docker compose up -d
```

---

## 🌉 Option 3: Cloudflare Tunnel (instant free internet exposure, no port forwarding)

```bash
npm run build && npm start &            # terminal 1
cloudflared tunnel --url http://localhost:3000   # terminal 2
```
Use the printed `https://<random>.trycloudflare.com` URL as your public game link (WebSocket works out of the box).

---

## 🖥️ Option 4: Linux VPS (Ubuntu 22.04 + Nginx + PM2 + SSL)

For low-latency community servers (DigitalOcean, Hetzner, AWS):

```bash
sudo apt update && sudo apt install -y curl git nginx
curl -fsSL https://deb.nodesource.com/setup_26.x | sudo -E bash -
sudo apt install -y nodejs && sudo npm install -g pm2

cd /var/www && sudo git clone <your-repo-url> && cd <repo>
sudo npm ci && sudo npm run build

pm2 start dist/server.cjs --name voxel-fps
pm2 save && pm2 startup
```

Nginx site with WebSocket upgrade (`/etc/nginx/sites-available/voxel-fps`):
```nginx
server {
    server_name your-domain.com;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 86400s;
    }
}
```
```bash
sudo ln -s /etc/nginx/sites-available/voxel-fps /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo apt install -y certbot python3-certbot-nginx
sudo certbot --nginx -d your-domain.com
```
Clients on HTTPS domains automatically use `wss://` — no code edits required anywhere.

---

## 📄 Option 5: GitHub Pages (static client only) + External Server

`.github/workflows/deploy-pages.yml` publishes the client to `https://<user>.github.io/<repo>/` on pushes to main. Pages is static (no game server), so players either:
- play local modes (Bot Match / **Dev Mode 20v20** / Sandbox / Spectator) — Dev Mode (`?mode=dev`, or the landing page's second button) is the serverless twin of the dev server, so a deploy can be checked with the full 20v20 bot battle before any server is involved, or
- open **Multiplayer** and paste your deployed server URL (Render/VPS/tunnel) into the address field under the server list, or bake it into the link: `https://<user>.github.io/<repo>/?mode=online&server=wss://your-app.onrender.com`.

---

## 🛠️ Server Logs & Admin (Kick/Ban)

Logs are structured and timestamped: `[INFO] [game] …`, `[WARN] [net] …`, `[ADMIN] …` (view via Render service logs, `pm2 logs voxel-fps`, `docker compose logs -f`, etc.).

Admin API is **localhost-only unless `ADMIN_TOKEN` is set**. Ship the CLI (built by `npm run build` into `dist/admin.cjs`):

```bash
npm run admin -- status                          # uptime, players, bans
npm run admin -- players                         # ids/names/teams/IPs
npm run admin -- kick <id-or-name> "reason"      # session ends with 'kicked' message
npm run admin -- ban  <ip-or-name> "reason"      # persists to bans.json + kills session
npm run admin -- unban <ip-or-name>
npm run admin -- bans

# Against a remote deployment:
npm run admin -- players --url https://your-app.onrender.com --token $ADMIN_TOKEN
npm run admin -- ban 203.0.113.42 "cheating" --url https://your-app.onrender.com --token $ADMIN_TOKEN
```

Bans persist to `bans.json` (gitignored; path overridable with `BAN_FILE`) and are checked at the WebSocket upgrade stage, so banned players cannot reconnect. They survive restarts on a host with a persistent disk (local, Docker volume, VPS); on Render the filesystem is ephemeral, so a redeploy or restart clears them. Kicking a player also triggers the same-team bot backfill, keeping the match 20v20.

---

## 🧪 Verifying a Deployment

```bash
curl https://<your-url>.onrender.com/api/status
```

```json
{
  "status": "online",
  "serverTime": 1795174981254,
  "connectedPlayers": 0,
  "tickRate": 20,
  "version": "2.4.0",
  "roster": { "red": 12, "blue": 12, "total": 24, "humans": 0, "bots": 24 },
  "maxPlayers": 12,
  "mapSize": 768,
  "private": false,
  "requiresPassword": false,
  "transport": {
    "seats": 12,
    "sseMaxSessions": 14,
    "sseMaxPerIp": 13,
    "wsMaxClients": 14,
    "wsMaxPerIp": 13
  },
  "round": {
    "round": 1,
    "phase": "live",
    "timeLeft": 1796.05,
    "intermission": 0,
    "captures": { "red": 0, "blue": 0 },
    "touches": { "red": 0, "blue": 0 },
    "returns": { "red": 0, "blue": 0 },
    "wins": { "red": 0, "blue": 0 },
    "duration": 1800
  }
}
```

The `round` block is the authoritative round state: `captures` is the score, and `touches` / `returns` / `wins` are the tiebreak counters (enemy-flag pickups, own-flag returns, rounds won) used when captures are level at 0:0. `duration` is the configured round length, so with `ROUND_MINUTES=30` it must read `1800`; `timeLeft` is fractional seconds counting down from there, and `serverTime`/`timeLeft` above are one sample a few seconds into a round.

`roster` is the live head-count from the server's player map, bots included — the number the in-game scoreboard shows. `red`/`blue` are per-team counts, `total` is both teams, and `humans`/`bots` split that total by who is driving. With the `SERVER_BOT_COUNT=12` from `render.yaml` a healthy idle server reads `{ "red": 12, "blue": 12, "total": 24, "humans": 0, "bots": 24 }`; a human joining retires one same-team bot, so the per-team counts and `total` stay at 12/12/24 while `humans`/`bots` shift to `1`/`23`. If `total` sits below `SERVER_BOT_COUNT × 2`, the bot backfill is failing — check the `[game]` retire/backfill lines.

`transport` is the resolved transport budget — `seats` (the `MAX_PLAYERS` the
caps came from) and the four ceilings after env overrides:
`{ seats, sseMaxSessions, sseMaxPerIp, wsMaxClients, wsMaxPerIp }`. It is here
so monitoring can see what a deploy is actually running under without reading
its startup log; the numbers and their sizing rule are in the environment table
above (`transportCaps()` in `src/server/limits.ts`). A 12-seat server reads
`14 / 13 / 14 / 13`; a 6-seat dev server reads `8 / 7 / 8 / 7`.

`connectedPlayers` is a different number: it counts open WebSocket sockets, so a
freshly deployed server reports `0` even though the 24 bots are already playing, and it counts `1` per connected browser (a sleeping-tab reconnect or a spectator adds another). Use `roster` for "is the match alive?" and `connectedPlayers` for "did my client actually connect?".

Before opening the game, confirm `/api/status` answers 200 with `"status":"online"`, `"tickRate":20`, a `roster` whose `total` matches your configured `SERVER_BOT_COUNT × 2`, and all four counter pairs under `round`.

Or let the script do it: it checks the page and bundle, every `/api/status` field above, then opens a real WebSocket, joins, and re-checks that the roster counted the human and retired a bot:

```bash
npm run verify:live                 # the whole deployment: Pages + Render + the Beta link
npm run verify:live -- --ref=<commit>                             # check the hosts against another commit
npm run verify:live -- https://your-app.onrender.com              # one origin, full server
npm run verify:live -- https://<user>.github.io/<repo> --static   # one origin, no game server
```

With no URL it checks the shipped deployment in one pass, so a stale host fails the gate rather than needing three separate runs:

1. **GitHub Pages** — page, mount point, bundle freshness.
2. **Render** — page, bundle freshness, every `/api/status` field, then a real WebSocket join that proves the roster counted the human and retired a bot.
3. **The authoritative Beta link** (`?mode=beta&server=wss://…&team=blue`) — that it names an explicit `wss://` server (`?mode=beta` alone silently runs Beta against the local client), that its page serves the current bundle, and that the named origin completes a handshake, `init`, join and ping.

Override the hosts with `PAGES_URL` / `RENDER_URL` / `BETA_URL`. Expect `ALL CHECKS PASSED` and exit code 0 (it exits 1 on any failure, so it works as a post-deploy gate); a multi-host run also prints a bundle summary that marks a diverging host `STALE` next to the bundle it should be serving.

The bundle check is a staleness gate, and it builds its own baseline: both hosts publish a **production** build (`npm run build:prod` is what the Pages workflow and `render.yaml` run), so the script archives the commit under test out of git, builds a production bundle of that tree in a temporary directory, and compares against it — the host's HTML must name the same `assets/index-<hash>.js`, and the served bytes must hash to the same sha256. There is no need to build first, and the checkout is deliberately not the baseline: an uncommitted edit or a dev-mode `dist/` can never move it, and a stale dev build used to mark every host stale. `--ref=<commit>` (or `VERIFY_REF`) checks the hosts against a commit other than `HEAD` — useful while a deploy is rolling out — and `EXPECTED_BUNDLE=assets/index-<hash>.js` or `DIST_DIR=<build dir>` uses a build you supply instead of compiling one, e.g. on a machine without the toolchain; a `DIST_DIR` whose `index.html` names no bundle is a broken override and fails the run rather than quietly building something else. A mismatch fails with both bundle names and hashes, which is how an old Render or Pages deploy shows up instead of a silent pass. A `--ref` that is not a commit in the checkout fails the run; a machine with no git or no toolchain skips only the bundle check and reports freshness as not verified. An unknown option (including `--ref` without its commit) or a target that is not an http(s) origin exits 2 with the usage instead of being fetched as a host. `--static` skips `/api/status` and the WebSocket for Pages, which has no backend.

A cold instance (free plan, or the first request after a deploy) can take ~1 minute to wake; set `WARMUP_MS=180000` for a slower one.

Checklist:
1. Open the URL → main menu loads, terrain renders.
2. Join Multiplayer → HUD shows ~39 other entities (20v20 minus your retired bot); server log shows `human joined <team> — retiring bot`.
3. Close the tab → log shows backfill bot spawn; roster returns to 24.
4. Right-click ground → exactly one block; stacking/bridging accepted; mid-air rejected.
5. Rifle fires once per click; respawn grants 20 blocks; captures score only via the server.
6. HUD shows a killfeed row on a kill, a damage-direction arc when you are hit, a ping in ms, and a spawn-shield badge for ~2.5s after spawning (gone as soon as you fire).
7. `npm run admin -- status` responds (locally, or remotely with token).

---

## 🐛 Troubleshooting

| Symptom | Fix |
| :--- | :--- |
| "Failed to connect to server" | Check `/api/status` and the deploy logs; a paid instance doesn't sleep, so a failure here is the build, the health check or the WebSocket proxy rather than a cold start |
| Blueprint wizard shows no repository | **Configure account** on the connect step and grant Render access to the repo |
| Blueprint asks for `ADMIN_TOKEN` and you are unsure | Leave it blank; the game runs normally and the admin API stays localhost-only. Add a secret later in the **Environment** tab |
| Blueprint rejected `render.yaml` | Validate the field names against [the Blueprint spec](https://render.com/docs/blueprint-spec); errors name the offending key |
| No audio | Browsers only start audio after your first interaction — click the canvas once, then press `M` or use the HUD speaker/slider to check mute and volume |
| Old behavior after redeploy | Hard-refresh (Ctrl/Cmd+Shift+R); old bundles cache in tabs left open |
| Build failed on Render | Read deploy logs; run `npm run lint && npm run build:prod` locally — CI enforces the same pipeline |
| WebSocket closes immediately | Reverse proxy missing `Upgrade`/`Connection` headers (see Nginx config above) |
| Teams not balancing | Confirm `SERVER_BOT_COUNT` is set consistently; check `[game]` logs for retire/backfill lines |
| Admin CLI 401/403 | Set `ADMIN_TOKEN` on the server (**Environment** tab) and pass `--token`, or run the CLI on the server host itself. On Render, leaving the Blueprint prompt blank means remote admin stays disabled by design |

---

## 🎯 Recommended Setups

- **Playing from your own Ubuntu box (LAN or port-forwarded):** free, no account; one forwarded TCP port, and the same link works on the LAN immediately — Option 0.
- **Playtesting with friends:** Render Starter (`0.5c-512mb`, $7/mo) + invite links. Zero maintenance, no spin-down.
- **Community server:** VPS ($5/mo) + PM2 + Nginx + domain SSL, `ADMIN_TOKEN` set for moderation.
- **CI/demo client without server cost:** GitHub Pages + one shared Render/VPS server, joined from the address field under the server list (or a `?server=` link).

MIT licensed — see [LICENSE](LICENSE). Developer/architecture reference: [AGENTS.md](AGENTS.md).

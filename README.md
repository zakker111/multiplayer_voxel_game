# 🎮 Voxel FPS — Capture The Flag

A high-performance, full-stack 3D voxel first-person shooter with Red vs Blue Capture the Flag gameplay, a fully destructible/buildable voxel world, vicious tactical AI bots (server-side), and real-time authoritative multiplayer. Built with React 18, Three.js, TypeScript, Vite, Express, and `ws`.

![Version](https://img.shields.io/badge/version-2.17.0-blue.svg)
![License](https://img.shields.io/badge/license-MIT-green.svg)
![TypeScript](https://img.shields.io/badge/typescript-5.7+-blue.svg)
![Tests](https://img.shields.io/badge/tests-1097%20tests-brightgreen.svg)

---

## ✨ Features

- **🚩 Server-Authoritative Capture The Flag**: Full CTF loop on a 768-meter arena by default (host-selectable `mapSize`; solid down to a −36 bedrock floor, 44 blocks of mine depth) with base flags (±210m), rear spawns (±331–374m), pickup/drop/return timers, a 3-second escape window for a fresh carrier (so a steal at the enemy stand is not an automatic death — round telemetry showed most carrier deaths within seconds of the grab), carrier HUD tracking, and victory scoring. All flag logic is validated server-side (carrier identity + unified 7.0m capture radius) — clients can no longer fake captures. Online, the HUD flag badges and the carrier line read the server's carrier ids (the flag mesh stays hidden at its post while carried), so a bot running with a flag reads as taken under its own name instead of "At Base".
- **🧊 Crisp Voxel Graphics**: Block faces carry a baked 16×16 pixel-art detail map: grass tops get speckled tufts, sides get strata and cracks, and every block has a bevel seam plus a green grass cap over brown soil. A taller sky gradient with a warm sun glow stays on at every view distance, contact shadows ground bodies, lighting has stronger sun/fill contrast, and adaptive quality stops at 0.5 pixel ratio instead of 0.35, and the upscaled image uses nearest-neighbour so block edges stay crisp instead of blurring. Wreck smoke is one batched draw for all burning hulls and debris draws only its live chips, paying for the sharper image.
- **🛡️ Spawn Protection & Regeneration**: Every spawn grants 2.5s of immunity that your own first shot cancels (so it can't be used as an attack shield). Out of combat for 6s and you regenerate 6 HP/s instead of limping around at 12 HP until the next bullet. The server owns both rules online, and the offline bot matches run the same healing rule for the player and every bot.
- **📣 Combat Feedback**: A killfeed naming killer, weapon and victim (headshots flagged), a damage-direction arc that tracks the shooter as you turn, and a live ping readout so you can tell a bad aim day from a bad connection.
- **📊 Tab-Held Scoreboard**: Hold **Tab** for a per-team board of every combatant — rank, kills, deaths, flag captures and K/D, your own row marked **YOU** and 🏅 on the top flag capturer — with a scope line saying whether its rows are the round's or the server's session. Columns, sorting and the offline/online reset are detailed under [The Tab scoreboard](#the-tab-scoreboard).
- **⏱️ Timed Rounds**: Every match is split into rounds (30 minutes by default, `ROUND_MINUTES` to override). The clock is authoritative and mirrored to the HUD; when it hits zero the round goes to whoever led on captures, then on enemy-flag touches, then on returns of their own dropped flag, then on that round's kills — only a round level on all four is a draw. Flags return to their stands, a banner names the winner and the tally that decided it, scoring freezes for a 20s intermission, and everyone respawns for a clean next round. Rounds won are tracked per team for the session.
- **🌐 Real-Time Multiplayer**: A single Node.js process serves both the web client and an authoritative WebSocket game server at 20Hz. Join via the in-game lobby (official or custom `wss://` server URL, custom callsign, team pick) or share invite links (`?mode=online&team=red`). The lobby's probed list tells a server the browser *blocks* (an http address on an https page) apart from one that is down: the row explains that the page is https, offers the address on a **Copy address** button, and suggests opening it in its own tab or serving it behind https.
- **⚖️ Always 20v20**: The server runs a full 20-vs-20 bot battle by default (the public Render config pins 12v12). When a human joins, one bot is retired from *that human's team*; when a human leaves/disconnects/is kicked, a replacement bot respawns on the same team. Matches never go short-sided.
- **🤖 Vicious FSM Bots**: 24 server-side AI bots (130 HP each, tunable via env) driven by a finite-state machine: `ENGAGE`, `FLANK`, `CAMP`, `ADVANCE`, `GRABFLAG`, `RETURN`, `ESCORT`, `DEFEND`, `BUILD`, `TRENCH`, `RETREAT`. They revenge-target killers, prioritize enemy flag carriers, escort their own runner, hold defensive posts, dig their home trench from the start of the round before they sortie into the midfield when the base is quiet, shoot with line-of-sight checks, aim error, distance falloff and a short target-acquisition reaction delay, harvest blocks, kite and add to nearby cover in a fight, flank a defender sitting on their lane, finish the last metres onto an enemy flag they have reached instead of duelling or circling beside it, and build trenches, L-trenches, bunkers or firing-port bunkers, top up a dry friendly cannon or mortar with a shell pack from team stock on the way to the fight (the same price and whole-pack rule a player gets); and read the ordnance in the air: a bot inside a shell's predicted landing ring, or a frag's roll-out, breaks sideways for a moment instead of walking into the blast, with its shots held while the near miss spoils its aim — the same read runs on the server's bots, which break out of the ring and hold fire until the sight picture settles, and lead a running target: a frag, a sighted mortar or cannon shell, or an area-fire round is aimed where the body will be after the solved flight, not where it stood when the shot started (each body's ground speed is measured from its own walk, so no stored speed has to be trusted). When an enemy runs with our flag, a bot within 85 m of the carrier turns to chase it, and a defender cuts the carrier off ahead of the nearest rifleman. The server's bots run the same reads: a shell gunner leads both the body in its sights and a knot it cannot see, a gunner holds fire while a round is inbound, a flank follows the shared wing curve, and a body in a pit takes the lowest rim instead of grinding at its face. Only the Dev Mode inventory stays Dev Mode's — trenches and L-trenches are dug in first: the bots excavate a foxhole behind the parapet and the soil pays for the wall. Each team starts with two dedicated firebase engineers and two workshop miners: assault engineers dig one forward firebase 40–95m short of the stand, while support engineers build a main position plus a flush firing-port side wing. One engineer per team is a base engineer: it walls and arms its own stand before it moves out — firing-port bunkers on the enemy-facing side of the flag, then an MG nest behind them — and mines blocks for the bench itself when the gun it wants is not yet affordable; non-engineers keep fighting.
- **🧱 Destructible & Buildable Voxel World**: Procedural terrain; gunfire blasts voxels (3 hits), spade digs trenches, pickaxe harvests blocks into inventory. Building supports stacking, bridging, and tower play — placement is decided by the server's `canBuild()` flood-fill (structural support + adjacency), which the client mirrors for its preview so the server always has the last word.
- **🎯 Crew-Served Guns**: Blueprint builds include MG nests, cannons, mortars, supply crates and spotting posts (two MG nests, three cannons and four mortars a team). Press **F** to man one: your hand weapon disappears so the seat reads clearly, a cannon or mortar gets a right-click gunner zoom, the cannon fires flat and direct while the mortar lobs from further out (140 m band vs the cannon's 120 m), and the mortar HUD prints its landing point (**X / Z / range**) while every round scatters inside the blast ring instead of cratering the same tile. A gunner in any manned build (nest, cannon or mortar) also gets the team spotting post's contacts printed under the gun bar as metres, nearest first, so the post's marks stay readable while the gun is aimed at the ground or away from them.
- **🛠️ Dismantle Your Own Builds**: Press and hold **X** next to a friendly emplacement for 5 seconds to tear it down — let go before the bar fills and the work is lost, so you have to press **X** again from the start; its blueprint cost — and anything a supply crate held — goes back to the workshop stock, so a misplaced nest is no longer permanent. A crewed build comes down too: its gunner (bot or player) steps out through the same safe exit a wrecked build uses. The same key scuttles a friendly jeep in reach: its cost returns to the stock and its crew steps out, so a vehicle wedged in a doorway is not 40 blocks of dead weight for the round. Built voxel blocks already come back when the pickaxe breaks them.
- **🏭 Team Workshops**: Each team has a protected garage east of its base and a shared stockpile (starts at 80, capacity 200). Mine natural terrain with the pickaxe and press **E** near your workshop to bank it. Only freshly mined natural blocks count for a deposit; the free spawn/respawn stack and blocks recovered from builds stay in the build stack, so respawning cannot refill team stock without mining. When building, the free stack is spent before mined blocks. Stockpiles reset each round. Jeeps are available for 40 team blocks.
- **🚙 Blocky Jeeps**: Press G near your team workshop to build a two-seat jeep for 40 team blocks (maximum two active per team). Press F to board an empty jeep as driver or a driven one as passenger; WASD drives and Space brakes. Vehicles are server-controlled, absorb enemy shots and leave a temporary wreck when destroyed. Their bodywork is solid to infantry on foot: the local player and the bots walk around a jeep's padded footprint, and a wreck keeps that same footprint until it is towed away. Flag carriers cannot ride, drivers cannot pick up flags or fire, and the first-person weapon is put away in either seat so no rifle floats over the wheel. Leaving the driver's seat or losing the jeep also puts the passenger safely on the ground. Assault bots can build and drive jeeps toward objectives using the vehicle's real rectangular footprint; one bot per team drives while engineers and defenders stay on foot, and line bots hop into a free passenger seat when a driven team jeep comes within reach. A crewed jeep draws team-coloured driver and passenger figures in its seats, so it reads as occupied from outside. Its four wheels roll at exactly the speed the jeep is moving (faster forward, reversed when backing up) and stand still whenever it is parked or wrecked.
- **🛡️ Blocky Tanks**: Press H near your team workshop to build an armoured two-crew tank for 120 team blocks (one live tank per team). It uses the same pad, stock, team-limit and clearance checks as the jeep, in every mode. Wherever workshops run, each squad's bots also field one, with the same rules and numbers on the server, the dev server and every offline bot match: a driver walks to the pad, builds it, drives at the enemy stand and fires the cannon at what its forward arc can see, while a second bot walks to the cupola, mans the MG and fires that. The trigger is timed rather than immediate — from 1:40 into the round the shop holds its stock on the tank while the squad's miners and the HQ trickle fill it to the 120-block price, other builds and jeep errands waiting meanwhile, so the first tank of a match arrives once that save is done, and the second team's when its shop gets there. Once the tank exists (or at 1:40 with stock already at 120), a wrecked or abandoned tank near the workshop is re-manned before a new one is bought. The first human boarder drives and fires the turret cannon; the second mans the cupola machine gun. It carries ten cannon rounds and three 30-round MG clips. The MG cannot be reloaded, but a dry cannon tops itself up from a shell pack the driver carries (five rounds a pack, ten is the cap), and the ammunition stays with the tank when the crew changes. Small arms and MG-nest rounds do nothing to the hull; frags, mortar shells and cannon shells can all damage it. The turret traverses in a forward arc, the MG has a wider arc, and both barrels follow their gunner. The tank shares the jeep's physics, exits, wreck smoke, team paint and workshop pad, but is slower, wider and much tougher.
- **🧪 Beta Development Mode**: A URL launch mode (`?mode=beta`; the landing page has no Beta button) that runs the same standard game (workshops, jeeps and workshop logistics included) with a Beta badge in the HUD. The beta feature set is the default game now — bot matches and online play both run it — so Beta is only the place to test the next unreleased change. Beta rules: every structure caps at 4 per team (the cannon at 3), the bench can craft an **ammo cache** that refills every friendly gun within 12 m when placed, bots set up structure blueprints more often, and bots spawn with 50 blocks. Online, the server must also run with `SERVER_BETA=1` (or `"beta": true` in `server-settings.json`) or it rejects the cache craft.
- **🧪 Dev Mode (20v20 bots, no server)**: The landing page's second button, or `?mode=dev`, starts a fully offline match against **20 bots a side** — the page-side twin of the dev server on `:3355`. It runs the complete game (workshops, bench, blueprints, jeeps, emplacements, shells, rounds) with the client's own bots, numbered `bot2…bot40` (server bots draw callsigns instead, `Bot Raven`) — except blue's first body, the named guest **seppo**, who wears a gold name tag, pushes the enemy flag and fights with top skill and aggression — so a change can be checked straight from the page — including the GitHub Pages build, where no game server exists. The loading screen, the HUD badge and the lobby copy all name the mode. Its inventory is the one thing Dev Mode sets on the client rather than the server: a joining human player starts with `DEV_MODE_PLAYER_BLOCKS` (200) and each bot starts with `DEV_MODE_BOT_BLOCKS` (100), the same pair the dev server mirrors as `SERVER_STARTING_BLOCKS=200` / `SERVER_BOT_BLOCKS=100`. Those two numbers are a mirror pair, not the same number, and a dev-bot match starts its bots with 100 blocks (`DEV_MODE_BOT_BLOCKS`), not 200. The offline engineers also place the same 20-block forward supply crate as their server counterparts (three per team, spaced along the line), so Dev Mode does not depend on a human build for its forward store. Offline bots also run the server's workshop logistics — two miners a side dig natural ground and bank 12-block carries, topping the shop to 110 blocks — so Dev Mode's bench is funded by mining as well as the HQ trickle. They spend that stock on a per-team rotation — MG nest, then cannon, then mortar, then spotting post, then jeep, then supply crate, then back — so the opening nest is armed before anything else, the squad fields the whole catalogue the server's bots build, and the advertised jeep errands keep running all round instead of one system spending every refill. Dev Mode also fields one digger a side (`tunnelRat`, the fourth body): it ignores the squad's lanes and walks the straight line to the enemy flag, cutting the top cell off every terrain column on that line with the player's pickaxe swing (one swing per tool cooldown) and stepping down into the trench it makes, so the route to the flag is sapped at the tool's pace rather than walked around. A column is cut from the top down because the walker snaps a bot onto the top of whatever column it enters; an enemy inside 9 m puts the spade away and hands the body to the normal AI, and the dig resumes once the fight is over. Other modes never assign it. The offline squad also fights as a squad rather than a queue of runners: two attackers a side are given a wing and run the flank — a waypoint off the stand's axis that closes in as the flag gets near, so the approach curves onto the flag from the side instead of the lane the defence is watching, with the two teams' wings mirrored so the flanks do not meet head-on; cover is a five-block parapet with a notch to shoot through (the shoulder cells one course higher) instead of two loose blocks; a blocked step is steered by a heading planner that scores every direction within 90° of the goal, so a crater lip no longer stops a run that the old fixed 45° pair could not see past; and a deep drop ahead is bridged with one block at foot level rather than walked into. A body that does end up at the bottom of a crater gets itself out: the spade takes the top cell off the lowest rim, one swing per cooldown, until the rim is a step it can take, and where that rim is a placed build it will not chew, it climbs out on blocks it stacks beside itself. An enemy inside 12 m is the fight instead, and the way out resumes on the next quiet frame. These rules run in every offline bot match, not only Dev Mode. Offline bots also crew every manned build, MG nest, cannon or mortar: a cannon fires flat at its target's elevation and a mortar is solved onto the target's ground through the same shell path a player's gun uses, and a bot whose shell gun runs low buys the next pack from team stock under the bench's whole-pack rule. Server behavior is unchanged; this is wording and the numbers in the notes. **Healing runs offline too**: after 6 s without damage a player or a bot regenerates 6 HP/s, capped at its own maximum, which is the server's rule read from the same two constants. **Frags are Dev Mode's offline-only weapon.** `G` throws a frag anywhere in the field — at the workshop or beside a supply crate it keeps its contextual jeep/draw action — and the player and every bot start each life with 3, restocked on respawn or a new round. The blast is friendly-fire-safe: it hurts enemy bots, enemy builds and jeeps, and the enemy human, using the same falloff as the emplaced guns; bots throw at a body behind cover or a cluster inside their 30 m throw band on a flat, full-speed arc — 5–20° off the hand and in the air for 0.5–1.3 s, where it used to be a ~75° lob that hung there for four seconds — and the fuse starts on the first ground contact (a 0.4 s cook-off, with a 6 s airborne backstop for a grenade that never lands) instead of on the release. A bot's throw therefore bursts on the target rather than 8–13 m above it, and the human's throw is solved onto the point under the crosshair, so a 14 m throw bursts at 14 m instead of bouncing 16 m past it. Bot Match, Beta and Online field none, and the server never sees them. **The round change is the one place Dev Mode cannot mirror the server end to end.** At the whistle the server regenerates the map, clears builds, jeeps, emplacements and workshop stock (`worldReset`) and respawns everyone at their spawns; offline there is no server world to regenerate, so a Dev Mode round resets only the client's own round state — the clock, captures, flags, the winner, the tiebreak tallies and the scoreboard rows — and the terrain, builds, vehicles, stock and player positions carry into the next round. **N hands the round over in Dev Mode**: a live round takes the whistle at once and an intermission opens the next round, so the result banner, the scoreboard reset and the round rows can be checked without waiting out the 30-minute clock. It is Dev Mode's key only — a Bot Match keeps its own clock, and an online round belongs to the server, so the key does nothing there. **K runs the live round clock at 60×** and back: a 30-minute round drains in about 30 real seconds, while the intermission keeps its full 20 real seconds so the result banner can be read. K is Dev Mode's key alone as well, for the same reason. **The bench sells ammo in Dev Mode too**: the same **ammo magazine** and **shell pack** rows as the server, at the shared prices and limits — a rifle magazine for 3 blocks, an SMG magazine for 2, a shell pack for 30 blocks (five cannon shells or three mortar bombs), one pouch per gun like the server's carried ammo — a rifle magazine fills only the rifle's pouch, capped at six magazines, and two shell packs are carried. A reload spends the equipped gun's pouch and R loads a pack into a friendly cannon or mortar, so the offline match runs the server's fire-support economy instead of unlimited practice ammo; a Bot Match keeps the unlimited ammo. **A gun that fires its last round loads a carried pack by itself**, on the server and in Dev Mode: an empty cannon or mortar belt takes the gunner's pack on the spot, and a dry tank cannon takes five rounds from the driver's pack, so a crew that carries packs never has to press the load key. A bot carries no pack and keeps buying them out of team stock. **R beside a friendly cannon or mortar loads a pack in Dev Mode too** — the key used to be gated on a network client, which an offline match does not have, so it fell through to the rifle reload and the gun beside the player never loaded. Offline bots also run packs out: an attacker heading for the flag that passes a dry gun (a pack's worth of rounds or less, with room for a whole pack) walks to it and loads one out of team stock at the same 30 blocks the bench charges, then carries on. **Bot pass (2.10.0):** the escape probe reads all eight directions around a body to find the lowest rim (a small heightmap "cheat", so a diagonal crater corner is found), bots try extra headings and the shared heading planner before giving up on a step, a dedicated gun-crew squad holds the team's cannon and mortar, and bots leave a low or dry shell gun to run a resupply pack from team stock.

     **Dev Mode and the dev server are the same setup.** Both field 20 bots a side from one shared number (`DEV_MODE_BOTS_PER_TEAM`, which the dev unit passes as `SERVER_BOT_COUNT`), both come from the same build on `main`, and both are bots-only, on the standard rules and the standard 30-minute round clock. The dev server on `:3355` is the server-authoritative, passworded instance of exactly what the button runs offline. The two inventory numbers are a mirror pair, not the same number: the dev human client starts with 200 blocks (`DEV_MODE_PLAYER_BLOCKS`) and its bots start with 100 (`DEV_MODE_BOT_BLOCKS`); the dev server mirrors that pair as `SERVER_STARTING_BLOCKS=200` / `SERVER_BOT_BLOCKS=100`, so a dev-bot match starts its bots with 100 blocks, not 200. The round change is the one asymmetry: the dev server wipes the map, builds, jeeps, emplacements and workshop stock through `worldReset`, while the offline round keeps them (see Dev Mode above). **The dev server also banks the spawn stack** (`SERVER_DEV_MODE=1`): at its workshop a player may deposit the 200-block spawn stack alongside mined blocks, filling the shop up to its 200 cap — the server-side twin of the offline Dev Mode deposit; without the flag the public mined-only rule stands.
- **⏳ Mode-Aware Loading Screen**: Every start mode opens on a deployment screen with that mode's title and three field tips (workshop and jeep for Online and Bot Match, crew-served guns for Beta, tools for Sandbox). The bar is indeterminate and sweeps until the first rendered frame — no simulated percentages or fixed waits, so a slow device never appears frozen at a fake "82%". If the arena fails to build, the screen keeps the tips and offers **Try again** / **Back to menu** instead of hanging. A slow server is not a failed one: at 8 s the overlay adds a "still trying" line (and Back to menu) while the client keeps re-dialling, and only a full minute of silence reaches the dead-server card — so a cold Render instance or a tunnel that is re-establishing still lands in the game.
- **🏗️ One Click, One Block**: Right-click places exactly one block per click (no hold-spam). With rifle/SMG equipped, right-click toggles iron sights instead.
- **🔫 WW2 Arsenal**: M1 Garand rifle (semi-auto — one shot per click, true single-fire), Thompson SMG (hold to auto-fire), Trench Spade, Pickaxe. Iron sights, recoil, muzzle flash, hit markers.
- **👁️ Spectator Mode & Accessibility**: Press `P` for the cinematic orbiting spectator camera (follows firefights and flag carriers). Drag-to-look and arrow-key steering work without pointer lock (iframe/AI-harness friendly). Spectating is a dev/admin tool: entering it takes your body out of the round — it dies where it stands and a bot takes the freed slot, so the teams stay the same size — and spectators are hard-blocked server-side from shooting, building, capturing, and pickups. Leaving spectator mode retires the stand-in bot and respawns you at your base.
- **🔊 Master Audio Controls**: Mute instantly with `M` or the in-game speaker button, and set master volume from the HUD slider. Every procedural effect (gunfire, footsteps, spatial shots, cues) routes through one master gain, and the setting persists across reloads.
- **⚙️ Settings Panel, FPS & Ping**: The gear in the top-right corner opens one panel with that same audio control, a **Show FPS** switch that puts a live frame-rate badge beside the gear (remembered per browser, off by default), a **Show ping** switch, shown only in Online and Beta server matches, that puts the round-trip latency beside the gear (remembered per browser, on by default; it hides while disconnected, before the first pong, or once the last pong is stale), and a short key reference for the controls the HUD does not already prompt. Two graphics switches sit above it: **Fog of war** (default on) and **Sharp graphics** (default off), both remembered per browser and applied to the running match at once. Fog of war off removes the distance haze, keeps the full 400 m view and stops adaptive quality from shortening the view; adaptive resolution still runs. Sharp graphics on locks the native pixel ratio and the full view and turns adaptive quality off, so a weak GPU trades frame rate for a sharper picture. Adaptive quality also waits out the first four seconds of loading and restores view distance before resolution when frames are healthy, so a GPU that can never hold native resolution no longer stays at the shortest view. The audio control is one shared component rendered by both the HUD bar and the panel, so the two cannot drift apart; `Esc` or the gear closes the panel.
- **📡 Structured Server Logs + Admin CLI**: Timestamped `[INFO]/[WARN]` logs tagged by subsystem. Kick or ban players live from the command line (`npm run admin -- ...`) via a localhost-only (or `ADMIN_TOKEN`-protected) admin API. Bans persist to `bans.json` and are enforced at WebSocket connect time.
- **✅ Test-Ready**: Automated regression suite (`npm test`) covering voxel place/stack/bridge/mine rules and end-to-end bot trench construction, wired into GitHub Actions CI.

---

## 🎨 Changing Gun, Vehicle and Structure Models

All visual models are easy-to-edit data tables in [`src/game/models/`](src/game/models/README.md):

- **Guns and tools**: [`guns.ts`](src/game/models/guns.ts) — first-person rifle/SMG/spade/pickaxe, bot-held guns and tools, iron sights (`IRON_SIGHTS`) and finishes.
- **Vehicles**: [`vehicles.ts`](src/game/models/vehicles.ts) — jeep and tank hull, turret, guns, wheels, crew and team paint.
- **Structures**: [`structures.ts`](src/game/models/structures.ts) — MG nest, cannon, mortar, supply crate, ammo cache, spotting post, plus the team workshop and blueprint bench props, their colours and finishes.
- **Shared part shapes**: [`kit.ts`](src/game/models/kit.ts) — boxes, cylinders, toruses and `at` / `rot` placement.

Each part is one line, for example
`{ shape: 'box', size: [0.5, 0.4, 1.15], at: [0, 1.23, 0.05], role: 'gun' }`.
Units are metres; `at` is the centre of the part, `+Y` is up and `-Z` is forward.
Visual edits do not change gameplay stats or hitboxes — those stay in
`src/shared/types.ts`. The full guide, examples, marker rules and check commands
are in [`src/game/models/README.md`](src/game/models/README.md).

- **In-game Voxel Model Editor**: open it from the landing page and pick any model, or start from **Blank model** in the Custom & Blank category (the editor opens on it, and **+ New blank model** clears its saved voxels for a fresh start). Drag voxels (Shift-drag lifts), nudge with arrow keys, delete with Delete, undo with Ctrl+Z. First-person guns and tools do not snap to the ground; the snap step includes 0.01 m and 0.02 m for fine sight moves. **Download JSON** saves your edits, and **Import JSON** loads them back. To give them to every player, save the exported file as `public/model-overrides.json` (the downloaded JSON envelope, or a plain JSON object keyed by model group, both load). Each browser loads it at start; an edit saved in that browser still wins.
- **Gameplay tuning**: [`src/shared/tuning.ts`](src/shared/tuning.ts) holds the bot numbers tuned most often — role split, gun accuracy, defensive sorties and gun preferences. Weapon stats, build costs and vehicle specs stay in `src/shared/types.ts`; roster size, bot HP and bot blocks are server settings/env values.

---

## 🕹️ Controls Reference

| Action | Control | Notes |
| :--- | :--- | :--- |
| **Move** | `W`, `A`, `S`, `D` | Smooth acceleration & ground collision |
| **Look / Aim** | `Mouse Move` | Click canvas to lock aim; or drag / use Arrow Keys |
| **Alternative Aim** | `↑`, `↓`, `←`, `→` | Keyboard camera steering (ideal for previewing/AI agents) |
| **Fire / Mine** | `Left Click` | Rifle fires once per click; SMG/tools auto-fire while held |
| **Build** | `Right Click` | Places exactly ONE block per click (tool equipped); toggles iron sights with rifle/SMG. Never shoots or mines. |
| **Weapons / Tools** | `1`, `2`, `3`, `4` | 1: Rifle, 2: SMG, 3: Spade, 4: Pickaxe (or Mouse Wheel) |
| **Reload** | `R` | Reloads magazine with animation |
| **Workshop deposit** | `E` | Deposit mined blocks while near your team's garage |
| **Build jeep** | `G` | At your workshop; costs 40 team blocks |
| **Build tank** | `H` | Any mode; at your workshop, costs 120 team blocks, one live tank per team |
| **Throw grenade** | `G` | Dev Mode and online, 3 per life. At the workshop or a supply crate G keeps its contextual action |
| **Dismantle / scuttle** | `X` (hold 5 s for a build; releasing resets it) | Tears down a friendly emplacement (crewing it is no obstacle — the gunner steps out) or scuttles a friendly jeep in reach (the crew steps out); the cost (plus any crate contents) returns to the workshop |
| **Enter / exit vehicle** | `F` | Team jeep or tank, either seat; exit requires clear space |
| **Drive / brake** | `WASD` / `Space` | Accelerate, reverse, steer / brake while driving |
| **Gunner zoom** | `Right Click` | While manning a cannon or mortar: toggles a tighter zoom on the target |
| **Jump** | `Space` | Jump over obstacles and climb terrain |
| **Sprint** | `Shift` | High-speed dash |
| **Crouch** | `C` or `Ctrl` | Lowers profile, tightens spread, speeds up footsteps interval |
| **Mute Audio** | `M` | Toggles all game audio; HUD slider sets master volume (persisted) |
| **Spectate** | `P` | Cinematic battle-tracking camera |
| **Help** | `F1` | The field manual: the match, the block economy, the bench and its builds, weapons and ammo, vehicles, guns, the modes and the key list; `Esc` or the Help button closes it and the round keeps running behind it |
| **Scoreboard** | `Tab` (hold) | Every combatant's rank, kills, deaths, captures and K/D, own team first; 🏅 marks the top capturer; rows are the round's offline, the session's online; release to close |
| **Settings** | Gear (top right) | Master audio, the fog of war, sharp graphics, FPS and ping switches and the key reference; `Esc` closes it |
| **Fog of war** | Settings → **Fog of war** | Distance haze on by default; off removes the haze and draws the full view (more GPU work). Remembered per browser |
| **Sharp graphics** | Settings → **Sharp graphics** | On locks native resolution and the full view, turning adaptive scaling off; smoother GPUs lose nothing, weak ones run slower. Remembered per browser |
| **FPS counter** | Settings → **Show FPS** | Frame-rate badge beside the gear; remembered per browser |
| **Ping** | Settings → **Show ping** | Round-trip latency beside the gear in Online and Beta server matches; the switch appears only there, on by default, remembered per browser |

### The Tab scoreboard

Hold **Tab** during a match for the per-team board and release it to close — there is no toggle to get stuck in. It draws above the respawn screen, so the rows stay readable while you wait to come back.

- **Columns:** `#` (rank within the team), `Player`, `K` (kills), `D` (deaths), `C` (flag captures) and `K/D`. Rows sort by kills, then captures, then name, and your own row is marked **YOU**.
- **Headers:** each team's panel repeats that team's flag captures and total kills, own team first. The page header names the leading team (captures first, kills as the tiebreak), marks the top flag capturer with 🏅 and prints their name. Two panels sit side by side on wide screens and stack into a scroll-capped column on narrow ones.
- **Roster:** online, the rows are the server's full match roster — every human and bot, whether or not it is near enough to be drawn — so a row does not vanish when a bot drives past the interest radius or respawns across the map at a round change.
- **Scope line:** `ROWS: THIS ROUND · TEAM KILLS FOR THE MATCH` or `ROWS: THIS SESSION · TEAM KILLS FOR THE MATCH` sits under the header, because a row's numbers and the team totals beside them can count different spans. Offline (Dev Mode and Bot Match) the rows are the current round's: they keep the finished round's numbers through the 20-second intermission and only start over when the next round goes live, while the team kill totals keep running for the match — a fresh row of 0 beside 41 team kills is correct, not a broken tally, and populated rows during the intermission are still the round that just ended, not a reset that failed. Online (and Beta with a server named) the rows are the server's session tally, which its round change does not reset.

---

## 🚀 Run it on your own computer

**Prerequisite:** [Node.js 24+](https://nodejs.org) — the floor in `package.json`'s
`engines` field. CI and the Dockerfile pin 26, the version the project is tested
on. Nothing else: the launcher installs the rest.

### One click

| System | How to start the server |
| :--- | :--- |
| **Windows** | Double-click **`start-server.bat`** |
| **Linux / macOS** | Double-click **`Voxel Server.desktop`**, or `./start-server.sh` in the game folder |

Both run the same launcher (`scripts/start-local.mjs`, also `npm run serve`). The
first run installs dependencies and builds the client + server; later runs skip
straight to starting. What you get is the server alone: a headless process whose
banner, live logs and host console fill the window that opened. That window *is*
the server — nothing else starts on this computer.

```
──────────────────────────────────────────────────────────
  Voxel FPS server
──────────────────────────────────────────────────────────
  This computer      http://localhost:3000
  Same network       http://192.168.1.24:3000   <- friends on your Wi-Fi/LAN

  Playing across the internet needs a public address:
    - forward TCP 3000 on your router, then share http://<your-public-ip>:3000
    - or use a tunnel / VPS (see DEPLOYMENT.md)
──────────────────────────────────────────────────────────
```

The server itself is a separate, headless file — `scripts/run-server.mjs` — which
only runs the built server (`dist/server.cjs`). It never installs, builds or opens
a UI, so you can also start exactly the server from a terminal:

```bash
node scripts/run-server.mjs            # headless server on the resolved settings
node scripts/run-server.mjs --open     # same, and open the game page here too
```

Options (either the `.bat`/`.sh` or `npm run serve --`):

```bash
start-server.bat 4000        # Windows: use port 4000 instead of 3000
./start-server.sh 4000       # Linux/macOS
./start-server.sh --port 4000  # same thing spelled out
start-server.bat --open      # also open the game in a browser (headless without it)
start-server.bat --rebuild   # force a client + server rebuild, then start
```

Players open the printed **This computer** / **Same network** address, pick
**Multiplayer**, and the full 20v20 bot battle is already running — they drop in
with the team they choose. Pass `--open` if you want this computer to open that
page for you.

### Server settings (`server-settings.json`)

Copy `server-settings.example.json` to `server-settings.json` next to
`start-server.sh` and edit it; it is read on every start and is gitignored.
Precedence is **environment variable > file > default**, so hosted deploys keep
working untouched. `SERVER_SETTINGS` points at a different file. The file is read
once by `src/server/serverSettings.ts` (`settingsBoot.ts` applies it before the
game imports), so the table's environment names are the only other place a value
can come from.

| Key | Default | Meaning |
| :--- | :--- | :--- |
| `port` | `3000` | HTTP + WebSocket port (`PORT`) |
| `mapSize` | `768` | Square arena side in blocks (`SERVER_MAP_SIZE`). Multiple of 32, `320`-`1280`; flag stands, spawn bands and workshops scale with it. The client reads it from `/api/status` and generates the same terrain. Larger maps cost client memory and load time; `1280` measured ~0.56 GB of client heap and ~4.9 s to generate in Node |
| `maxPlayers` | `12` | Human seats. Bots never count against it; a join past it is refused with "Server full" |
| `bots.enabled` | `true` | `false` runs a humans-only server |
| `bots.perTeam` | `20` | Bots per team at startup (`SERVER_BOT_COUNT`); `0` runs humans-only. The shipped example keeps 20, so copying it does not change the roster (Render pins 12). Read at startup — restart to apply |
| `bots.hp` | `130` | Bot max health (`SERVER_BOT_HP`) |
| `roundMinutes` | `30` | Round length (`ROUND_MINUTES`) |
| `respawnSeconds` | `4` | Seconds a dead player waits before respawning, `0`-`120` (`RESPAWN_SECONDS`); the death-screen countdown shows this value |
| `respawnBlocks` | `null` | Build blocks a human gets back on respawn, `0`-`500` (`SERVER_RESPAWN_BLOCKS`); `null` follows the spawn budget (`SERVER_STARTING_BLOCKS`), so join and respawn keep handing out the same stack. Applies to round restarts too |
| `private` | `false` | Requires the password to join (`SERVER_PRIVATE=1`) |
| `password` | `""` | Join password; required when `private` is on (`SERVER_PASSWORD`) |
| `logFile` | `logs/server.log` | Log destination, `null` = terminal only (`LOG_FILE`). Rotates at 5 MB to `.1` |
| `logDeaths` | `false` | Also log one line per death (`LOG_DEATHS=1`) |

A malformed value stops the server with the field named rather than silently
falling back. `node scripts/start-local.mjs --print-config` prints the resolved
settings as JSON without starting anything.

### Host console

The terminal running the server accepts commands (also see
the admin CLI in the logs section below):

```
help                         this list (alias: ?)
players                      who is connected (name, team, ip, hp)
status                       roster, round and settings summary
kick <name|id> [reason]      disconnect one player
ban <ip|name> [reason]       block an address or name and drop live sessions
unban <ip|name>              remove a ban
bans                         list active bans
announce <text>              broadcast a message to every player (/announcement works too)
stop [seconds]               warn players, then shut down (default 60s; 0 = now;
                             aliases: quit, exit)
```

The audit lines in the log (`[audit]`) record each join with the player's
**name and IP**, each leave with the session duration, round start/end, flag
captures, kicks and bans — the file a host needs to see who played from where.

### Playing with other people

1. **Same Wi-Fi / LAN** — everyone opens the *Same network* address the server
   printed (`http://<your-lan-ip>:<port>`). On Windows, allow Node.js through the
   firewall when it asks, or add a TCP rule for the port. Nothing else to set up.
2. **Over the internet** — the server needs a public address. Pick one:
   - **Port forward** TCP 3000 (or the port you chose) on your router to this
     computer, then share `http://<your-public-ip>:3000` — the Ubuntu steps
     (LAN address, `ufw`, router, public IP, moderation token) are spelled out in
     [DEPLOYMENT.md](DEPLOYMENT.md) → Option 0.
   - **Tunnel**: `cloudflared tunnel --url http://localhost:3000` (or `ssh -R`,
     Tailscale) and share the generated URL — good for a quick game with a friend.
     That hostname changes on every tunnel restart, so share the stable link
     instead: the Pages site's `links.html`, which lists every server with its
     current address and live player count (see DEPLOYMENT.md → a link that
     survives the hostname change).

**Ports to open — one TCP port, nothing else.** The game page, every `/api` call
and the game WebSocket all live on the server's single `port` (default 3000; this
machine runs 3333). There is no separate UDP, HTTP or admin port:

| Purpose | Port | Protocol | Open it where |
| :--- | :--- | :--- | :--- |
| Game page + WebSocket + admin API | `PORT` (e.g. 3333) | **TCP** (`http://` upgrades to `ws://`) | host firewall **and** the router, forwarded to this computer's LAN IP |

- **Host firewall**: `sudo ufw allow 3333/tcp` (Ubuntu; skip if `sudo ufw status`
  says inactive). Windows: allow Node.js when prompted, or add an inbound TCP rule.
- **Router**: forward that TCP port to the machine's LAN IP (`192.168.0.101`
  here); no outbound rules are needed.
- **Do not open** the dev-only ports (`npm run dev` uses 3000 with Vite HMR on the
  same port) unless you are developing; the built server never needs them.
   - **Hosted**: run the same launcher or `npm start` on a VPS, or use the
     Render/Docker setups in [DEPLOYMENT.md](DEPLOYMENT.md).
3. **Joining** — open the server's URL, choose **Multiplayer**, and pick the
   server in the list or type its address into the field under the list. Invite
   links carry the server too: `?mode=online&team=red&server=ws://host:port`.

> One process serves both the web client and the authoritative WebSocket game
> server, so a single `http://ip:port` address is all a player needs — no
> separate static host.

### 🔎 Choosing a server in the lobby

The **Multiplayer → Choose Server** box checks servers and shows whether each one
is up, with its live socket count:

- **This server** — the one that served the page, always listed.
- **Entries from `public/servers.json`** — a JSON array; add your own as
  `{ "name": "My LAN game", "url": "http://192.168.1.24:3000" }` (`ws://`,
  `wss://` and bare `host:port` also work). The `playtest_1` server is advertised
  by its fixed named-tunnel hostname, `play.voxel.<domain>`, derived from the
  `domain` value in `tunnel.config.json`; `npm run links:refresh` and the laptop
  supervisor write that `wss://` entry after it answers health, so a visitor on
  the GitHub Pages build sees a live row that is reachable from `https:` instead
  of an empty list. While the domain is empty, the supervisor keeps using a
  quick tunnel and `links:refresh` uses the current quick-tunnel hostname.
- **Saved servers** — every server this browser has joined before.

Every online row carries the build the server reports on `/api/status`: a small
`v2.9.0` badge that is green when it matches this client, amber when the server
runs another version (hover it for both numbers), and `v?` for a server too old
to report one. An address typed into the field is probed the same way, so its
player count and version appear just underneath it, and selecting a server on a
different build shows a warning naming both versions above **Connect & Deploy**.

Click a row to select it, then **Connect & Deploy**; anything not listed goes in
the address field underneath. **Check again** re-probes. An http server listed
on an https page shows as **needs https** and cannot be clicked — the browser
blocks that request, so open the server's own URL instead. Typing a plain
`http://` address on the https build says the same thing in the lobby (naming the
address) rather than starting a match that dies on the TLS handshake. To play the
Pages build against the real server, put an **https** address in that field — see
the Cloudflare tunnel section of `DEPLOYMENT.md`, which puts a certificate in
front of both the public and the dev server without opening any port.
The probe is a `GET /api/status`, which also returns `{ status, connectedPlayers,
roster, maxPlayers, private, requiresPassword, transport, round,
respawnSeconds, version }` for
scripts (the lobby reads `version` to badge each row, so a client can see which
servers are on its build before joining) — `transport` is `{ seats, sseMaxSessions, sseMaxPerIp, wsMaxClients,
wsMaxPerIp }`, the ceilings this process resolved, so monitoring can see a
deploy's real limits without reading its startup log;
`GET /api/health` is the liveness probe: it answers 200 only while the 20 Hz
game loop is advancing, and 503 once no frame has completed for 5 s — so a loop
that is wedged or throwing every frame is caught by Docker's `HEALTHCHECK` and
Render instead of being reported as up.

### Manual setup (development)

```bash
git clone https://github.com/<your-org>/<your-repo>.git
cd <your-repo>
npm install

# Development: Vite + the game server in one process (PORT, default 3000)
npm run dev

# Full verification pipeline (used by CI)
npm run lint      # tsc --noEmit
npm test          # node --test tests/*.test.mjs  (1097 tests, 3 skipped)
npm run smoke     # live WS/HTTP/SSE check against a running server
npm run sim:match # 6 real clients play a bot-like match; checks every body is visible
npm run build     # development build (unminified + sourcemaps) by default
npm run build:prod  # minified release build (what Docker/Render/CI publish)
npm start         # runs whatever `dist/` holds (port from env > server-settings.json > default)

# Keep the laptop playtest_1 server + tunnel running (one-time autostart install; see DEPLOYMENT.md)
npm run autostart:playtest1
npm run supervise:playtest1     # run the supervisor by hand in this terminal

# Commit pending changes and push the current branch (uses the git bundled
# with Freebuff when none is installed; explains the token prompt)
bash scripts/push-github.sh
```

With `npm run dev` the client is rebuilt live (hot reload). `npm run build` is a
**development build** (unminified, with sourcemaps) and is what the launcher
produces, so a local or LAN server always runs the dev build while you iterate.
Use `npm run build:prod` when you want the minified release bundle (Docker,
Render, CI, a public deployment).

---

## 🌍 Deploying (Render-first)

This project is configured for **Render** auto-deploy from GitHub:

1. Push this repository to GitHub (branch watched by Render, usually `main`).
2. Render detects the push → runs `npm install && npm run build` → starts `npm start`.
3. `server.ts` reads `process.env.PORT` automatically — no port config needed beyond Render's default env var.
4. Deploys take ~2–4 minutes. Players must **hard-refresh** (Ctrl/Cmd+Shift+R) to get new client bundles.

Environment variables (see `.env.example`). Every one of these overrides the
same key in `server-settings.json` (see the settings section above); nothing
else in the server reads a host setting from a second place. Set them in the
host's environment (Render/dashboard, `docker compose`, or `export`); a local
`.env` file is not auto-loaded by the server.

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` | `3000` | HTTP/WebSocket bind port (Render injects its own) |
| `NODE_ENV` | `development` | Set `production` on hosted deploys |
| `SERVER_MAP_SIZE` | `768` | Square arena side in blocks (`320`-`1280`, multiple of 32); flags, spawns and workshops keep their proportion of the arena |
| `SERVER_BOT_COUNT` | `20` | Bots per team at startup (total = 2×) |
| `SERVER_BOT_HP` | `130` | Bot max health |
| `ROUND_MINUTES` | `30` | Round length in minutes (clock + reset between rounds) |
| `RESPAWN_SECONDS` | `4` | Seconds a dead player waits before respawning (`0`-`120`, read at startup; also mirrored in `/api/status` and the death-screen countdown) |
| `SERVER_RESPAWN_BLOCKS` | *(spawn budget)* | Build blocks a human gets on respawn, `0`-`500` (`0` = empty-handed); unset follows `SERVER_STARTING_BLOCKS` (default 20) |
| `SERVER_DEV_MODE` | *(off)* | `1` lets players bank their spawn block stack at the workshop, mirroring the offline Dev Mode match (the `:3355` dev server runs with it); unset keeps the mined-only rule |
| `TRUST_PROXY` | `0` | Set `1` only behind a reverse proxy, so per-IP caps/bans see the real client address |
| `WS_MAX_CLIENTS` / `WS_MAX_PER_IP` | `14` / `13` at 12 seats | Global / per-address WebSocket caps: a full lobby plus its reconnects, sized from `MAX_PLAYERS` |
| `WS_MSG_RATE` / `WS_MSG_BURST` | `60` / `120` | Message budget (sustained / burst): per socket on WebSocket, per session on the HTTP fallback |
| `SSE_MAX_SESSIONS` / `SSE_MAX_PER_IP` | `14` / `13` at 12 seats | HTTP/SSE fallback stream caps, sized like the socket caps (a client uses one transport or the other, never both) |
| `CONNECT_RATE_MAX` / `CONNECT_RATE_WINDOW_MS` | `MAX_PLAYERS + 2` (14 at 12 seats) / `10000` | New connections allowed per IP inside a sliding window (WS upgrades and SSE streams share one window), on top of the concurrent caps; a whole NAT'd lobby arrives inside it |
| `BAN_FILE` | `bans.json` | Where persistent bans are written |
| `LOG_LEVEL` | `info` | `debug` / `info` / `warn` / `error` |
| `ADMIN_TOKEN` | *(empty)* | Required for remote/tunneled kick/ban CLI access; an unrelayed loopback caller (the local CLI) needs no token; empty = remote admin disabled |
| `ALLOWED_ORIGINS` | `https://zakker111.github.io` | Extra comma-separated page origins allowed to open a game session besides this server's own. Same-origin pages and scripts (no `Origin` header) always work. The project's GitHub Pages client is allowed by default; add more origins only for another host. Any other site is refused with 403 |
| `MAX_PLAYERS` | `12` | Human seats (bots excluded) |
| `SERVER_PRIVATE` / `SERVER_PASSWORD` | `0` / *(empty)* | Require a join password |
| `LOG_FILE` | `logs/server.log` | Log file (rotates at 5 MB); empty = terminal only |
| `LOG_DEATHS` | `0` | Log one audit line per death |
| `ALERT_WEBHOOK_URL` | *(empty)* | POST crash/error reports off-host (uncaught exception, failed boot or listen, dead game loop, repeated tick failures, failed shutdown steps) to a Discord/Slack/JSON webhook; empty = reporting off |
| `ALERT_SERVICE` | `voxel-fps-public` / `voxel-fps-dev` | Instance name stamped on reports (default from `NODE_ENV`) |
| `ALERT_ENVIRONMENT` | `NODE_ENV` | Environment stamped on reports |
| `SERVER_SETTINGS` | `server-settings.json` | Path to the settings file the server reads |

`.env.example` documents the variables; the server reads the **process environment**,
so export them in the shell (or your host's env panel) or put the value in
`server-settings.json`. A local `.env` file is not loaded automatically (Docker
Compose does read one for `${…}` substitution). Spawn protection (2.5 s) and
regeneration (6 HP/s after 6 s) are gameplay constants in `src/shared/types.ts`,
not host settings.

Alternative deploy targets (Docker, Cloudflare Tunnel, VPS+Nginx+PM2, GitHub Pages static client + external server) are covered in **[DEPLOYMENT.md](DEPLOYMENT.md)**.

---

## 🛠️ Server Logs & Admin (Kick / Ban)

The server emits structured, timestamped logs: `[INFO] [game] …`, `[WARN] [net] …`, `[ADMIN] …`.

Manage live matches from any shell (works locally or remotely with `ADMIN_TOKEN`):

```bash
npm run build                      # builds dist/admin.cjs too

npm run admin -- status            # uptime, connected players, active bans
npm run admin -- players           # list player ids, names, teams, IPs
npm run admin -- kick <id|name> "reason"
npm run admin -- ban <ip|name> "reason"     # persists to bans.json, kills live session
npm run admin -- unban <ip|name>
npm run admin -- bans              # list active bans

# Remote against a deployed server:
npm run admin -- players --url https://your-app.onrender.com --token $ADMIN_TOKEN
```

Banned IPs/names are rejected at the WebSocket upgrade stage with a clear message. Kicks send a specific `kicked` message so clients show why they were removed.

---

## 🧪 Testing & Playtesting

- **Automated**: `npm test` runs 1097 regression tests (1094 pass, three skipped) against the real server classes — voxel build/mine rules (ground place, stack, bridge, reject mid-air/height/occupied, mine-to-destruction, collapse check), bot TRENCH construction and stuck-state handling, bot crater escape and flank/parapet/heading geometry, shell-pack resupply on both bot hosts, measured body speed and the sighted/area-fire/frag lead solved from it, engineer assignment and forward-base/annex construction, workshop deposits/jeep economics, bot jeep driving and workshop logistics bots, the tank's build/crew/ammo/armour path, rally staging, structure telemetry, every emplacement kind's place/damage/dismantle path, CTF flag drop rules, spawn bounds, weapon balance, the round lifecycle, and the spawn-shield/regen/killfeed/latency layer. GitHub Actions CI (`ci.yml`) runs lint → build → test on every push/PR.
- **Bot simulation**: `npm run measure:bots -- 30` runs a headless 30-minute bot-only round against the real server. It reports pickups, captures, deaths, structure starts and completions, blocks placed and stuck recoveries. On the old 452m layout (±160 stands with the spawn band only 32m behind them) runs produced 0–12 captures and 12–63 pickups; on the 512m layout used at the time (±140 stands, ±210–240 spawns) two 30-minute runs produced 17 and 33 captures with 38 and 88 pickups, 381–411 deaths, 1428–3284 blocks and completed structures of every kind. The current 768m default (flags at ±210m, rear spawns at ±331–374m) at 20v20 produced 6 captures, 13 pickups, 240 deaths, 4671 blocks and completed structures in one 20-minute run; the same run built 4 MG nests, 2 cannons, 4 mortars, 2 spotting posts and 8 supply crates, bots crewed cannons for 1195s and mortars for 884s, and 43 shell packs (13 cannon, 30 mortar) were loaded. The probe also reports emplacements built, bot gun-crew seconds and shell packs loaded. Numbers are noisy from run to run; read the direction, not the exact value.
- **Tick cost and snapshot size**: `npm run measure:tick` runs the real server simulation headlessly (no sockets) and reports milliseconds per tick, milliseconds to serialise a tick's `playerUpdated` messages, and the bytes one client receives per second. `npm run measure:tick -- --check` exits non-zero when any of those crosses its budget, so a new snapshot field or a slow bot probe cannot land unnoticed. `npm run measure:tick -- --mix` (or `--humans N`) joins real player bodies into a 100-bot field (54 bots a team at start; each join retires one stand-in, ending at 100 bots + 8 players = 108 bodies) and also reports the client draw calls for that roster, which is what an online match with players on both seats costs.
- **Client draw cost**: `npm run measure:client` builds the client's scene out of the real modules in Node — terrain region meshes, bot bodies through `createBotRig`, and the real model builders (`createVehicleModel`, `buildStructureModel`, `createBotRig`) and the instancing path the client's `propPart` uses — and reports draw calls, materials, geometries created per part kind and the millisecond cost of one frame's part bake. It opens no browser, so the numbers are code facts: draw calls and materials depend on how many part kinds exist, not on how many bodies are in view, and the probe checks that (3 bots and 13 bots must draw the same calls), so a part that quietly gets its own material fails the run. It also draws one firefight's effects twice, per part and batched, and reports the draw calls, materials and geometries each way plus the millisecond cost of one frame's instance writes. `npm run measure:client -- --check` exits non-zero over budget (`DRAW_CALLS_BUDGET`, `MATERIALS_BUDGET`, `BAKE_MS_BUDGET`, `EFFECT_CALLS_BUDGET`, `EFFECT_WRITE_MS_BUDGET`); `--bots N --props N` changes the roster. The two millisecond timings (part bake, effect write) warm up and report the steadiest of three timed trials, so a host scheduling stall does not fail the gate; draw-call and material counts are exact. This is the client draw-cost check. Per-frame JavaScript in a real browser is measured separately: open any mode with `?profile=1` (add `&sink=<url>` to POST the batch) and the opt-in profiler in `src/game/frameProfile.ts` splits `Game.animate` into update, terrain remesh, part bake and render submit, leaving the samples on `window.__voxelFrameProfile`. That measures JS sections, not GPU time; nothing else exposes the running game on `window`.
- **Beta battle simulation**: `node scripts/beta-simulate.mjs 30 30 3 10 12345` runs three full 30-minute 10v10 matches on the real server tick loop (rounds, blueprints, jeeps, workshops and bots), reporting round-scoped captures, pickups, returns, flag droughts, hardware by kind, jeeps and stalls. The last argument is a seed, so the same command reproduces the report exactly (run *i* uses `seed + i - 1`); every run prints its seed and the banner prints the rerun command. The harness checks its own counters and throws instead of reporting an impossible number.
- **CTF round telemetry**: every round now records each flag pickup as a carry — start and end on the round clock, time-to-capture, the deepest fraction of the stand-to-stand route reached (0 = enemy flag, 1 = home) and, for a carrier death, the spot on the map. The server logs one `round N ctf — carries:… captured:… died:… touches … medianTimeToCapture … medianDeathProgress …` line per round and keeps the last 20 rounds in `roundTelemetryHistory`; `npm run sim:ctf -- --rounds 3 --bots 10` runs the real server headless at the 0.05 s step and prints per-carry detail with death-progress buckets. `--escape 0` reproduces the rules before the carrier escape window, so the same harness gives a clean before/after. Use the 0.05 s step: coarser steps starve bot decisions and undercount flag runs several-fold.
- **Live match report**: `npm run report:match -- --record 600 --port 3216` records six minutes of a running server's event stream (the same `/api/game/events` stream a browser client reads) and prints what the bots did with the hardware: structures built and wrecked, hits/HP/wrecks on builds, and one line per gun — how many hands crewed it, each dwell time, why the crews left (dry belt, destroyed, or the idle rule), when the belt ran out, how long it sat empty, and whether a team-mate stood inside the 16m recruit range while it did. The raw stream is saved as JSONL (`--out`, default `/tmp/voxel-match-<time>.jsonl`), so `--file <path>` re-runs the analysis later without a server and `--json` prints the same summary as data. `--check-constants` re-reads `GUN_RECRUIT_RANGE` / `GUN_IDLE_SECONDS` / `GUN_LEAVE_HP` from `src/shared/botBrain.ts` — the one module both bot hosts import — and fails if the report's copies drift. Analysis uses only what is broadcast (positions, hp, ammo, `gunnerId`, damage events), never bot AI internals, so it cannot say which gate kept a gun empty — only that it was empty and who was close enough to take it.
- **Multiplayer WebSocket smoke test**: `tests/multiplayerSmoke.test.mjs` needs no browser and no running server — it spawns the bundled server (`dist/tests/server.cjs`, built by `pretest`) on a loopback port with no bots, joins two clients over a real WebSocket, walks both to the bench, and drives the whole blueprint economy. Every step is asserted on a server frame and every wait is on a frame, not a sleep: a craft from spawn is refused by bench reach and the same craft at the bench accepted (which is what proves the walk landed), a teammate-spare and an own-spare refusal that change no frame, the return refund, the team tally reaching the teammate, a mid-air placement refused, the ghost reporting the server's ground (a client-supplied y is ignored), three placements that spend their slots and nothing from the stock, the placed-builds limit refusal, and a dismantle that is refused out of reach, survives a single tap, and only after a held five seconds pays the cost back and frees the team slot. `HOST=127.0.0.1 WORKSHOP_INCOME_PER_SECOND=0` are passed to that child so it stays off the network and its stock numbers stay exact.
- **Live smoke test**: with a server running on `SMOKE_PORT` (default 3110), `npm run smoke` drives WS join/input/respawn, malformed frames, the HTTP token auth path and the SSE init stream.
- **Manual playtest checklist**:
  1. Open the site → Multiplayer → join Blue. Verify one blue bot disappears (log: `human joined blue — retiring bot …`).
  2. Take damage — HP bar updates once (no double-apply flashes).
  3. Die → wait for respawn → verify you spawn with **20 blocks**, and you do NOT instantly die again.
  4. Right-click on ground → exactly one block; click again → second block; stack and bridge sideways works; mid-air placement is rejected.
  5. Left-click with rifle → single shot per click. Hold with SMG → continuous fire.
  6. Run onto the enemy flag within 7m → server grants pickup; carry home → capture counts. Kill a carrier → flag drops at their body.
  7. Leave the match (close tab) → log shows backfill bot spawned, roster returns to 20v20.
  8. Press `P` → spectator cam; try to shoot/build as spectator → blocked. Starting a mode shows its loading screen (title + tips + sweeping bar) and clears it only once the arena's first frame renders.
  9. Kill/be killed → killfeed row appears with the weapon used; getting shot shows a red direction arc; the ping chip beside the gear shows a round trip in ms.
 10. Get hit, then break contact for ~6s → HP regenerates; spawn → 2.5s shield badge, and firing cancels it.
 11. Stand at your team's bench, press `B`, click **Buy** on *Ammo magazine* → team stock drops by the weapon's magazine price (3 rifle / 2 SMG) and the HUD pouch count rises; empty the magazine and reload to watch the pouch fall.

---

## 📁 Project Architecture

```
├── .github/workflows/
│   ├── ci.yml                 # lint → build → test on every push/PR
│   └── deploy-pages.yml       # optional static GitHub Pages client
├── scripts/admin.ts           # CLI for kick/ban/status against admin API
├── tests/                     # node:test suites: voxel rules, bots, bot engineers, flag drops,
│                              #   spawns, weapon balance, rounds, spawn shield/regen/feedback
├── src/
│   ├── game/                  # CLIENT
│   │   ├── game.ts            # Game loop, input handling (one-click build,
│   │   │                      #   single-shot rifle), network message handlers,
│   │   │                      #   server-authoritative respawn flag, spectator guards
│   │   ├── player.ts          # Local player physics, 9-point collision, weapons
│   │   ├── world.ts           # Client voxel world + canBuild() flood-fill
│   │   ├── sounds.ts          # Procedural Web Audio: master mute/volume, no assets
│   │   ├── networkClient.ts   # WebSocket client, keepalive, wss:// autodetect
│   │   └── models/            # Editable visual models (see models/README.md)
│   │       ├── guns.ts        # First-person + bot guns, iron sights, finishes
│   │       ├── vehicles.ts    # Jeep/tank hull, turret, guns, wheels, crew, paint
│   │       ├── structures.ts  # Emplacement structures (nest, cannon, mortar, crates, post)
│   │       └── kit.ts         # Shared box/cylinder/torus shapes + placement helpers
│   ├── server/                # AUTHORITATIVE SERVER
│   │   ├── serverGame.ts      # 20Hz tick loop, CTF state machines, respawn timers,
│   │   │                      #   ghost-input rejection, join/leave bot rebalancing,
│   │   │                      #   kick/ban enforcement hooks
│   │   ├── serverBot.ts       # FSM bots: ENGAGE/FLANK/CAMP/ADVANCE/GRABFLAG/
│   │   │                      #   RETURN/BUILD/TRENCH/RETREAT (+trench planner)
│   │   ├── serverPlayer.ts    # Server player state, throttled footsteps, inventories
│   │   ├── serverWorld.ts     # Server voxel storage, delta sync, unified canBuild()
│   │   ├── logger.ts          # Structured timestamped logging
│   │   ├── banStore.ts        # Persistent bans.json store (IP/name)
│   │   ├── serverSettings.ts  # server-settings.json: defaults, validation, env > file > default
│   │   ├── settingsBoot.ts    # Imported first: resolves settings into process.env
│   │   ├── consoleCommands.ts # Host console (players/status/announce/kick/ban/unban/bans/stop)
│   │   ├── banner.ts          # Startup banner (port, LAN addresses) + optional browser open
│   │   └── README.md          # Server-component reference
│   ├── shared/types.ts        # Network protocol, shared game types, GAME_VERSION
│   ├── shared/botBrain.ts     # Bot rules both hosts share: eye height, LOS ray,
│   │                          #   build sight range, gun recruit/idle/leave thresholds
│   ├── App.tsx                # React HUD, menus, scoreboard, lobby, settings panel
│   └── main.tsx               # React entry
├── server.ts                  # Production entry: applies server-settings.json (env > file > default),
│                              #   then Express static + WS + admin API
├── start-server.bat / .sh     # one-click local server (port arg, installs+builds on first run)
├── server-settings.example.json  # settings template; copy to server-settings.json (gitignored)
├── scripts/start-local.mjs    # the launcher both wrappers call (also `npm run serve`)
├── scripts/launcher.mjs       # its argument, build-skip and port decisions (tested in tests/launcher.test.mjs)
├── scripts/run-server.mjs     # the headless server itself: just runs dist/server.cjs (no build, no UI)
├── public/servers.json        # servers the lobby probes and lists
├── Dockerfile / docker-compose.yml
├── index.html, vite.config.js, tsconfig.json, package.json
└── README.md / DEPLOYMENT.md / AGENTS.md / .env.example
```

**Key invariants** (enforced across client & server):
- Server is authoritative for damage, deaths, respawns, inventory, voxel edits, and all CTF events. Clients render, never decide.
- Dead/spectating players' `playerInput` is rejected server-side (no ghost meshes).
- Respawn always restores 20 blocks (players) / 36-block budget (bots).
- `serverWorld.canBuild()` is authoritative for placement (flood-fill seeded from the temporarily-filled target cell, grounded structural support required); the client mirrors those rules so its preview never offers a cell the server refuses.
- One version: `GAME_VERSION` in `src/shared/types.ts` feeds the HUD and `/api/status`; `package.json` mirrors it and a test fails if they drift.
- Team size is kept at `SERVER_BOT_COUNT` per side at all times via retire-on-join / backfill-on-leave.
- HP is authoritative in both directions: damage takes it down, out-of-combat regen brings it back (6 HP/s after 6s). Spawn shields (2.5s) block both damage paths and are cancelled by your own shot.
- Map bounds, spawns, flags and every weapon/round/feedback constant live in `src/shared/types.ts`; neither side may re-declare them.

---

## 📄 License

MIT — see [LICENSE](LICENSE).

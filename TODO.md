# Vehicle and Workshop Roadmap

## Goal

Add playful blocky vehicles and team workshops that make the large CTF map more fun to cross and give mining and teamwork a new purpose. Capture the flag remains the main objective; vehicles and mortars must not turn matches into spawn-camping battles.

### Visual direction

- Jeeps made from chunky team-coloured blocks, with square tires, a little windshield and bouncy movement.
- Tanks with wide blocky tracks and oversized turrets.
- Mortars that look like simple homemade machines.
- Simple sounds and easily recognised silhouettes rather than realistic military models.
- Player-placed hardware should read as improvised: sandbags, welded plate, a crate with team paint.

## Initial rules and scope

These are starting choices for playtesting, not final balance numbers.

- Each team starts with one protected workshop and garage near its base, plus a small shared stockpile.
- Players and bots collect blocks and bring them to their own workshop. The team uses its shared supply to build vehicles and equipment.
- The server checks the cost and spawns a selected vehicle on a clear garage pad.
- Vehicles belong to a team; teammates can use them, but enemies cannot steal them in the first version.
- Vehicles can be damaged and destroyed; wrecks disappear after a short animation.
- Flag carriers travel on foot: players cannot pick up a flag while seated or enter a vehicle while carrying a flag. Revisit after balance testing.
- The first release targets online multiplayer. Offline bot matches and sandbox have separate logic and need their own support later.
- Players' free respawn blocks remain usable for ordinary building but cannot be deposited. Track mined, depositable blocks separately so repeated respawns cannot create unlimited workshop resources.

## Phase 1 — Workshop and resource foundation

**Goal:** Make team supply collection work before introducing moving vehicles.

- [x] Place one workshop and garage pad per team, close to its base but clear of spawn and flag areas.
- [x] Add independent shared team stockpiles, each with a starting balance and storage limit.
- [x] Track mined, depositable blocks separately from free respawn building blocks.
- [x] Let players deposit mined blocks at their own workshop.
- [x] Add a simple workshop HUD showing the stockpile and the upcoming jeep recipe; its cost is not yet set.
- [x] Protect workshops in the first version so an early attack cannot remove a team's ability to play.
- [x] Reset workshop stockpiles at the start of each round. Existing terrain persists between rounds; decide separately whether terrain should reset.
- [x] Validate deposits, team ownership and interaction distance on the server.
- [x] Validate the jeep recipe cost on the server.
- [x] Synchronize workshop state for existing players and late joiners.

**Done when:** Both teams can independently collect and deposit blocks, balances are correct for all players including late joiners, and respawning cannot generate free depositable resources.

## Phase 2 — First playable vehicle: the jeep

**Goal:** Deliver one funny-looking vehicle that is genuinely fun to drive.

- [x] Create a small team-coloured jeep from box shapes, including four square tires.
- [x] Start with one driver seat; leave passengers until driving works reliably.
- [x] Add enter/exit controls, steering, acceleration, reversing and braking with simple arcade handling.
- [x] Make the server authoritative over vehicle movement, occupancy and health; clients send inputs and display the resulting state.
- [x] Handle uneven ground, walls, trenches and other vehicles without clipping through terrain.
- [x] Check for a safe exit space and handle blocked exits.
- [x] Add vehicle health, destruction and safe cleanup when the driver dies, disconnects or becomes a spectator.
- [x] Limit active jeeps per team and prevent spawning when the garage pad is blocked.
- [x] Prevent vehicle entry and flag pickup combinations prohibited by the initial flag-carrier rules.
- [x] Keep run-over damage disabled in the first version.
- [x] Synchronize vehicle state and occupants for late joiners.

**Acceptance:** Automated server and live protocol checks pass. A human browser playtest is still needed to confirm driving feel, visuals, building, exit, destruction and synchronization between players.

## Phase 3 — Bots use the jeep

**Goal:** Make vehicles part of the battle, not just toys for humans.

- [x] Let suitable assault bots request an available jeep and drive toward an objective.
- [x] Add initial vehicle-aware steering and obstacle detection for the vehicle's wider footprint.
- [x] Make bots stop and exit near the objective, when the vehicle is badly damaged or when they are stuck.
- [x] Add recovery: reverse, try another route, then abandon the vehicle if necessary.
- [x] Keep some bots on foot for defending, building and escorting.
- [x] Give humans priority for vehicles at the garage.
- [x] Improve routing on the actual terrain until bot-only matches show drivers reaching useful objective positions without repeated abandonment.
- [ ] Human browser playtest of building, driving feel, exits, destruction and bot behaviour.

**Status:** Movement collision now uses the jeep's exact oriented 1.3×2m rectangle — the same shape bullets already raycast — instead of a circumscribed circle of radius ≈2.4m that rejected gaps the vehicle physically fits through. Bot drivers plan steering arcs with that same collision model. Across nine consecutive 10-minute bot matches there were **0 stuck abandonments** (previously every few matches had one); objective arrivals occurred in 7 of 9 runs with 1–2 per run, and the remaining exits were damage exits from enemy fire. A 20-minute run had 2 damage exits and no arrivals. A regression test drives both teams across the generated terrain and exits near the enemy objective. Automated Phase 3 acceptance is met; human browser playtesting is still pending.

**Done when:** Bot matches show bots building or taking jeeps, reaching useful positions, exiting and returning to normal CTF behaviour without indefinitely circling, blocking the garage or abandoning defence.

**Foundation (done):** vehicle numbers now live in one `VEHICLES` table per kind (cost, HP, team limit, footprint, height, boarding reach) and the server reads them through `vehicleSpec()`; snapshots carry the vehicle kind. A new vehicle is a table record plus a mesh, not a copy of the jeep path.

## Phase 4 — Blueprints and player-built emplacements

**Goal:** Let players spend team supply on static hardware they place themselves, picked from three hotkey slots, with one shared implementation instead of a copy of the jeep code per build.

**How building works (v1 design — playtest, then tune)**

- **Three blueprint slots per player**, selected with `5`, `6`, `7`. Weapons and tools stay on `1`–`4`, so nothing existing moves. Pressing the active slot again cancels.
- Selecting a slot enters **placement mode**: a ghost of that structure follows the ground under the crosshair, tinted green where the server would accept it and red where it would not. `Q` rotates in 90° steps, left click places, right click cancels. Firing is suppressed while a ghost is up.
- **The server is the only judge.** `placeEmplacement { kind, position, yaw }` is validated for flat ground, clearance from players/vehicles/other emplacements, map bounds, and the no-build rings around spawns, flags and enemy workshops. Cost is charged from the team stockpile only on success — a rejected placement costs nothing.
- The ghost tint is **advisory**: it comes from a server "can I place here?" reply for the current ghost position, so a crafted client cannot build inside a wall.
- **Blueprints are a team-shared loadout**, not a personal inventory: the workshop HUD lists the three slots with their costs, and a player who has not chosen gets a default trio (MG nest, supply crate, spotting post).
- Every emplacement is a **server entity** with team ownership, health, a per-team limit and round-reset cleanup, following the same pattern as `ServerJeep`. Nothing is client-authoritative.
- Indirect-fire and automated emplacements get a **minimum range** and a no-build ring so they cannot be dropped onto their own base or the enemy spawn.

**Emplacements**

- [x] **MG nest / sentry** — sandbagged heavy MG. 70 blocks, 300 HP, 2 per team, 180° arc, 200 rounds, manned with `F`. Uses the existing hitscan; the server picks targets. Bots build, man and fire it in Beta rounds too.
- [x] **Cannon** — direct-fire anti-vehicle gun. 90 blocks, 350 HP, 3 per team, narrow arc, 10 shells, slow reload, small splash. Needs the projectile work below.
- [x] **Mortar** — indirect fire. 80 blocks, 250 HP, 4 per team, 25–120 m range, 6 shells, arcing shell with a visible impact warning and a reload the enemy can hear.
- [x] **Supply crate** — 20 blocks, 150 HP, 3 per team, forward stockpile teammates can deposit into and draw from, so a squad does not shuttle to base every trip. Offline Dev Mode engineers build it too, at the same cost and team cap.
- [x] **Spotting post** — 40 blocks, 200 HP, 1 per team, a tower whose radius marks enemies on the owning team's HUD. Counts as a structure, not a seat.

**Shared work**

- [x] Put every emplacement kind in one data table (cost, HP, team limit, footprint, arc, ammo, range) the way `VEHICLES` now works for vehicles.
- [x] Server-side placement: ground/clearance/bounds checks, enemy-base ring, per-team limits and cost charged only on success (`placeEmplacement`), with tests. The ghost preview and the server validity reply ship with it.
- [x] Projectiles for cannon and mortar: server-stepped shells with travel time, collision against terrain, players and vehicles, and blast damage reusing `damageVoxel`.
- [x] Manning: `F` on an emplacement with the same occupancy and safe-exit rules as a jeep seat.
- [x] Bot awareness: emplacements are obstacles for pathing and valid targets for `ENGAGE`; a manned nest must not be walked into.
- [x] Blueprint HUD and ghost meshes per kind, with the validity tint driven by the server reply.
- [x] Round reset clears emplacements and refunds nothing, matching vehicles.
- [x] Automated coverage: placement validation (charged exactly once, rejected placements free), per-team limits, arc/ammo/range, round cleanup, and a `PHASE=emplacements` probe pass over the real protocol.

**Done when:** A player picks one of three blueprint slots, places each emplacement kind with the ghost, is charged exactly once, sees it survive, fire or supply as designed, watches it be destroyed, and finds it gone after a round reset — while a bot match still plays the objective and a nest or crate cannot camp a spawn.

## Phase 5 — Team logistics and passengers

**Goal:** Make the workshop a shared team activity.

- [x] Let engineer or logistics bots gather and deposit resources under the same server rules as humans.
- [x] Ammo economy: every gun reloads from a pouch, magazines are bought at the team bench with workshop blocks (3 per rifle magazine, 2 per SMG, six-magazine cap), and bots buy theirs from the same stock while leaving a build floor. Bots and humans both run dry when a team stops mining.
- [x] Add a jeep passenger seat for bots and humans.
- [x] Make bots collect resources when supplies are low and request a jeep when it helps an attack, without wasting the entire team stockpile. `assignBotLogisticsTasks` feeds a bench that is short of a structure (`benchSupplyDue`), and `assignBotJeepTasks` sends one jeep per team at a time on its own flank lane.
- [ ] Show useful feedback such as low supplies, build progress and vehicle or emplacement availability.
- [ ] Decide how teams recover from repeated vehicle losses without forcing repetitive mining.

**Done when:** A mostly bot-filled team can keep the workshop supplied and use vehicles while still playing the objective.

## Phase 6 — Tank and anti-vehicle balance

**Goal:** Add a slower, tougher vehicle with clear counters.

- [x] Build a chunky, slow tank with a rotating block turret, as a `VEHICLES` record plus its own mesh.
- [x] Add a server-controlled cannon, limited fire rate and visible projectile or shot effect, reusing the projectile work from Phase 4.
- [x] Make tanks cost more than jeeps and limit their numbers.
- [x] Let every mode build and board the tank at its workshop, with the same pad, stock, team-limit and clearance checks as the jeep. In every match that has workshops, the bots send one tank detail a side — a driver builds and steers it and fires the cannon, a second bot walks to the cupola and fires the MG — while the squad keeps the shop funded to the tank's 120-block price.
- [x] **Tank ready (2.4.2, Dec 2026).** 120 blocks, buildable and boardable in every mode, bot-crewed and bot-driven in the dev bot battle. Verified by `tests/tank.test.mjs` (the 120-block price and its 119-block boundary, a non-dev workshop build, both seats, fixed ammo, armour, the driver gunner errand and its release) and by a stepped Dev Mode match where a tank was crewed by a driver and an MG gunner, drove at its 7 m/s top speed and had spent eight of its ten cannon rounds. A gunner errand whose hull had been towed now crews the squad's replacement instead of waiting by the pad.

- [x] **Tank crew fix (2.7.0, Dec 2026).** A bot in the passenger seat no longer loses its errand: the "riding shotgun" branch of `updateBots` now runs the cupola gunner task, so it fires the MG. A crew also picks the nearest enemy its own seat can bear on, not the nearest enemy overall, so a target behind the hull no longer hides the ones ahead. Verified by `tests/tank.test.mjs` and a stepped Dev Mode match: the gunner fired 3 of its 90 MG rounds, the driver fired 1 of 10 cannon rounds, and the armour took both hits. The server path needs no change: its bots do not crew tanks, and a human crew uses the same seat, aim and fire code.
- [x] **One battle in every mode (2.8.0, Dec 2026).** The server's bots now send the same tank detail as Dev Mode: a driver builds and drives the hull and fires the cannon, and a second bot mans the MG, with the same `BOT_TANK_*` numbers. A squad saving for the tank fills its shop to the tank price and holds that stock from other bot builds. Verified by `tests/tank.test.mjs` and a 300 s headless 15v15 server battle, where a bot crew built a tank at 2:08, crewed both seats, drove it and fired all ten cannon rounds and all 90 MG rounds.
- [x] **Tank bots in the offline Bot Match (Dec 2026).** The offline Bot Match (`?mode=multiplayer`) now sends the same tank detail as Dev Mode: `tankWanted` and `assignBotTankMissions` no longer check `devMode`, so the shop holds its turn on the tank from 1:40, the miners fill to its 120-block price, and a driver and an MG gunner crew it. Verified by `tests/tank.test.mjs` for Bot Match and Dev Mode.
- [ ] Give infantry a practical anti-vehicle counter, such as a workshop-built weapon, before tanks can dominate matches.
- [ ] Protect spawn areas and garage exits from long-range tank camping.

**Status:** The tank is ready: playable in every mode and bot-crewed in Bot Match, Dev Mode and on the server, and its numbers are data in `VEHICLES` (120 blocks, 900 HP, one per team, ten cannon rounds, three 30-round MG clips, small arms and frags do nothing). It still needs its infantry counter and spawn-camping protection before it is balanced for standard play.

**Done when:** Tanks support attacks, infantry can counter them, and neither team can lock down the other's spawn.

**Done so far:** Tanks exist, are crewed by bots in Bot Match, Dev Mode and on the server, and cost 120 blocks — three jeeps, over half the workshop cap. The trigger is timed: from 1:40 the shop's turn is held on the tank until its 120 blocks are saved (miners fill to that price, other purchases wait, and a jeep already walking to the pad stands down rather than spend the reserve). In a live Dev Mode match a built tank was crewed by a driver and an MG gunner 3 s later, and the second team's arrived once its own shop reached the price. The two remaining items — an infantry counter and spawn protection — are what it still needs before it is balanced for standard play.

## Phase 7 — Balance, polish and release

- [ ] Run real multiplayer browser playtests with humans and bots on both teams.
- [ ] Measure vehicle and emplacement builds, deposits, time spent stuck, captures and deaths, not just whether they appear.
- [ ] Tune costs, health, speeds, supply rates, ammo and limits against the existing on-foot game.
- [ ] Test network interruptions, late joins, occupancy, griefing, round transitions and server performance with the full bot roster.
- [ ] Add sounds, workshop guidance and clear HUD prompts (including the three blueprint slots).
- [ ] Decide whether to bring the new systems to offline bot matches and sandbox.

**Parked until the above is balanced:** barricade kits, repair tools, supply carts, per-team workshop upgrades and blueprints unlocked by play. Add them only after nests, cannons and mortars prove fun.

## First milestone

Complete **Phases 1–3**: two workshops, one blocky jeep and bots that can drive it. Playtest this complete slice before investing in tanks and mortars.

## Next milestone

Complete **Phase 4**: three blueprint slots, five emplacement kinds and the ghost placement flow, with the shared table and projectile work that the tank then reuses. Playtest one emplacement of each kind before Phase 6 begins.

## Known issues (November 2026 verification)

- **Bot-only matches stalled before the first flag pickup — fixed in the bot AI (Nov 2026).** Two causes: runners paused to rally at 90m, which is exactly the MG nest's `maxRange` (a staged bot took 130 HP of hits and died without moving), and bots only sighted targets at 75m, inside the nest's reach, so a manned nest could never be answered. Runners now rally at 110–200m, builds are sighted out to 130m, and a bot inside a manned gun's reach backs out past `maxRange` while still firing instead of charging the muzzle. After the fix, the seed that produced zero pickups in 30 minutes reaches the stand at 8.2m, and a 6×15-minute 10v10 sweep produced 63 pickups and 13 captures in 5 of 6 matches (was 9/20 zero-capture, 2/20 zero-pickup over 30 minutes).
- **Flag carriers still die on the escape.** Reproduced on seeds 402–404 (15 min, 10v10, 15-min rounds): 35 pickups, 7 captures (20%), 27 carriers killed (77%), mean carry 8.4s. The gun is not the killer: killers were on-foot rifles/SMGs at 14–28m, 3–4 enemies were within 60m, and the carrier died 2–4.5s after pickup, 20–45m from the stand, with 0–0.2 teammates within 25m (the escorts that existed were 60–120m behind). Escorting only begins once the flag is already carried, and closing that gap takes longer than the carrier survives.
- **Rejected lever: pre-grab escorts (Nov 2026).** Letting an assault bot within 90m screen a teammate in `GRABFLAG` within 70m of the enemy flag, so the squad would arrive with the grab, made the game worse: 22 pickups, 3 captures (14%), one zero-capture match, and escort-state bots near a dying carrier *fell* (1.0 → 0.3–0.5 within 120m). Reverted. The escorts hovered around the runner instead of clearing the stand, and still did not close the gap before the carrier died.
- **Rejected lever: a "turn and fight" beat for carriers (Nov 2026).** `doReturn` calls `aimAndShoot`, but `moveTo` turns the body toward the waypoint every tick, so a pursuer behind the carrier never enters the 8° aim cone. The beat let a carrier stop for 1.8s (6s cooldown) when a chaser came inside 25m, long enough to snap around and land the two rifle body shots that kill a 130 HP bot. It cost captures everywhere it was tried, so it is reverted. Measured on nine seeds (402–410, 15 min, 10v10) against the baseline on those same seeds (65 pickups, 10 captures, 54 carrier deaths, carry 7.5s): **54 pickups, 8 captures, 44 deaths** with the beat gated to 45m past the stand, and **40 pickups, 10 captures, 30 deaths** when the beat also dropped panic cover while stopped. Two findings worth keeping: stopping *inside* the stand's killing ground is fatal (the ungated version on 402–404 gave 18 pickups and 2 captures against 35 and 7, carriers dying 1.8s after pickup), and walls placed during a stop stay behind as a stockade near the stand (22.8 blocks a carrier life against 2.5).
- **Kept: carriers fire over the shoulder while running (Nov 2026).** `moveTo` moves along the escape lane but points the body at the waypoint, so every shot `doReturn` took at a chaser was aimed away from it. The fix is a `faceToward(chaser)` after `moveTo`, before `aimAndShoot`: the feet stay on the lane, the body turns onto the pursuer, and the carrier fires at full sprint. Measured on 18 seeds (402–419, 15 min, 10v10) against the unmodified bot on the same seeds: **24 captures, 85 pickups, 58 carrier deaths** versus **11 captures, 94 pickups, 82 deaths** — captures doubled, deaths down 29%, pickups down 10% (a pickup is usually a failed carry, so fewer is not worse). Re-measured on 30 fresh seeds (500–529, same 15-minute 10v10 replay, built bundles differing only in that one block): **37 captures, 129 pickups, 90 carrier deaths** with the change against **19, 131, 110** without it — captures ×1.95, deaths −18%, pickups flat (so the gain is not more flag runs, it is runs that survive), and mean carry before death 5.44s against 3.94s, which is the mechanism showing up directly. It is no longer a one-seed result: seed 513 holds 41% of the with-arm captures, but dropping it leaves 22 against 12, and dropping the top three leaves 14 against 8. Pooled capture counts give p = 0.022; the per-seed sign test is weak (8 seeds up, 3 down) only because 18 of the 30 seeds produce no capture in either arm, so read it as a real but modest effect, not a solved escape problem. Side effect: carriers backpedal along the escape lane while facing the chaser, so they render running backwards while shooting.
 - **Rejected lever: generalised over-the-shoulder fire + a turn-rate cap (Nov 2026).** The carrier hole is not carrier-specific: `moveTo` re-faces the body at the walk direction after `aimAndShoot` has turned it, so every branch that moves and *then* shoots has the same problem (retreat had no return fire at all; escort, flank, camp, grab-flag and the manned-nest standoff only carried private save/restore hacks or nothing). Two variants, both measured on seeds 500–529 (15 min, 10v10) against the kept carrier arm (129 pickups, 37 captures, 90 carrier deaths): (a) `moveTo(..., faceMovement=false)` from every shooting branch plus a single capped turn model in `faceToward` (9 rad/s, replacing `aimAndShoot`'s exponential turn): **22 pickups, 5 captures, 17 carrier deaths** — an order of magnitude worse, and the trace below points to where it goes: not pathing and not the turn model, but the best-supported reading is defenders gaining fire while they reposition (see "Why the generalised faceMovement build killed flag runs"). (b) the narrow version, where only `doRetreat` returns fire with the carrier's re-aim-after-move: **107 pickups, 25 captures, 80 carrier deaths** — pickups −17%, captures −32% (per-seed 5 up, 9 down, 16 tied, sign test p ≈ 0.42), so a lever that does not pay. Both reverted; carriers stay the only branch that fires over its shoulder. Note when re-measuring: the same tree now starts workshops at 80 stock, so bots can field a 70-block nest at t=0 and the capture count drops again (43 pickups, 2 captures on 500–511 at stock 80 versus 47 and 7 at stock 50 for the same build), independent of bot AI.
 - **Rejected lever: a bot-side delay before the first emplacement (Nov 2026).** With the workshop opening at 80 stock a bot could drop a 70-block MG nest inside the opening, so the first emplacement of each round was gated on round time (`ctx.roundElapsed`, first gun per bot only; the nest price was left alone). Measured on seeds 500–529 (15 min, 10v10) against the carrier baseline on those seeds — 129 pickups, 37 captures, 90 carrier deaths, reproduced exactly by the ungated tree in the same sweep: **90 s gate 148 pickups, 35 captures, 110 carrier deaths**; **300 s gate 140 pickups, 32 captures, 106 carrier deaths**. Paired per seed, captures do not improve at either dose (90 s −0.07, 95% CI −0.60…+0.43; 300 s −0.17, CI −0.83…+0.27) and pickups and deaths are flat within noise. The gate does what it says — on seed 500 the first hardware moves from 22 s to 91 s and the first MG nest from 151 s to 250 s, and carrier deaths inside an enemy gun's reach fall from 69/90 to 47/106 at 300 s — but captures do not follow, so nests are not what ends the runs on these seeds. Reverted. This also corrects the note above: the "captures dropped at stock 80" sample (43 pickups, 2 captures on 500–511) does not reproduce at 30 seeds — the stock-80 tree without any gate lands on the baseline's 37 captures.
- **Why the generalised faceMovement build killed flag runs (Nov 2026).** The lever stays reverted. The mechanism below is the **best-supported explanation, not a proven one**: the arm no longer existed as code, so it was rebuilt from the written description rather than from the original build, and every number here comes from that reconstruction measured on four seeds (500–503). A different reconstruction, or more seeds, could land elsewhere — treat the direction as solid and the mechanism as the leading reading. Within that rebuild it is not the facing as such and not the turn cap: halved on the same seeds 500–503 (15 min, 10v10) against the baseline on those seeds (31 pickups, 8 captures, 22 carrier deaths), held facing only gives **3 / 0 / 2**, the 9 rad/s turn cap only **35 / 9 / 26**, and both **3 / 1 / 2** — the whole loss sits in the held facing, the turn model is neutral (four seeds, one reconstruction). Split by team, the **defence** is what carries the effect: with only blue holding its facing (blue 1660 shots, 947 of them from `GRABFLAG`, red 778) blue keeps **24 pickups and 18 captures**; with only red holding it, blue gets **1 pickup** while red takes 13. When both sides hold it, neither side's run survives the approach — seed 500 falls to 2 pickups against 13, carry time 137s → 2s, blue deaths 77 → 102.
  Tick by tick nothing about movement changes: 309 blue `GRABFLAG` attempts against 312, 0% blocked steps, 1% sideways steps, every tick walking 8 m/s straight at its lane waypoint — so it is not pathing, and the "closest approach 69.6m vs 7.1m" reading is a tail statistic of the run that happened to survive longest, not a wall in front of the stand. What changes is who is shooting. Runners fire 156 → 598 times from `GRABFLAG` (the feature working), and because a bot re-weights its target to 0.45 for 8s after taking damage (`lastAttackerId`), a runner that shoots becomes the priority target of every defender that can see it: red aiming ticks at a blue runner rise 54% → 75%, red shots fired at runners 280 → 414 (+48%), blue time inside 20m of the stand falls 2 → 0 bot-seconds, and the attempts that reach pickup range (<7m) fall 4 → 1 of ~310. A defender gains far more from firing while moving than a runner does — the defender does not have to arrive, so the fire is free, while the runner pays for every shot with the attention it draws. That asymmetry is the best-supported explanation for the collapse — verified in the tick data on these four seeds, but not proven as the mechanism for every match — and it is why the carrier-only version (one branch, only while carrying) measured as a gain while the generalised one did not.
  **Direct test of the defender reading (Nov 2026):** the same mechanism narrowed to the defensive branches only — DEFEND walking its post and intercepting a carrier, CAMP relocating, and the approach in the manned-nest standoff — was measured on the same seeds 500–529 against the untouched tree with the same harness: **123 pickups, 37 captures, 86 carrier deaths** with the mechanism versus **121 / 35 / 85** without it. Paired per seed, pickups went up 11 / down 10 / 9 tied, captures up 8 / down 5 / 17 tied, deaths up 8 / down 11 / 11 tied; every 95% CI on the per-seed mean spans zero (sign tests p = 1.00, 0.58, 0.65), and the capture rate moved 28.9% → 30.1% with deaths per pickup unchanged at 0.70. So held facing for defenders alone is **neutral**: the generalised arm's collapse needs the offensive half too — runners firing on the move (156 → 598 shots) and pulling defender attention is what that build added on top of the defensive change. Read "the defenders are the collapse" as a correlation measured inside that build, not as a cause that reproduces on its own.
- **Rejected lever: arc-aware escape lanes (Nov 2026).** Each jink lane was scored by its exposure to manned enemy fans (placement facing ± arc/2, min/max range, danger squared toward the muzzle, 120-point weight) on top of terrain cover, because every carrier death the replay checked happened inside a gun's reach. The scoring works mechanically — a unit test with a cannon fanning the direct lane bent the carrier to a side lane — and changes nothing in a match: **65 pickups, 21 captures, 41 carrier deaths on seeds 402–410, identical to the 65/21/41 without it**, and carriers still die inside a gun's reach at the same rate (2/3, 4/4, 5/7, 2/10 …). The geometry says why: a nest or mortar covers 180° of the corridor the carrier has to run, and seven lanes spread over ±40m of a 250m run differ by about 9° of angle — every one of them is inside the same fan. Reverted.
- **Next carrier lever: the approach to the stand, not the escape from it.** No jink offset can leave a fan centred on the run home, so the remaining deaths start before the flag is picked up: a runner who chooses its approach angle (and waits for the nest to change hands or run dry) is out of the arc at the grab. The pickup-side decision is `GRABFLAG`'s waypoint, which today walks straight at the stand; the replay already reports the stand-zone approach, so the same seeds can measure it.
- **A seeded round can still go without a single pickup.** `node scripts/beta-simulate.mjs 15 30 1 10 401` produces 0 pickups and 0 captures in 15 live minutes (169 bot deaths, closest approach 15.9m, one bot in the stand zone), while seeds 402–404 all convert. The nest stall fix above is verified, but this seed still ends a round untouched; needs its own investigation.
- **Carrier diagnostics:** `.tools/carrier-diag.mjs <minutes> <seed,seed,...>` (untracked) replays seeded matches and reports, per carrier death, carry seconds, distance from the stand, teammates at 25/60/120m, killer equipment and distance, and whether the death was inside an enemy gun's reach. The numbers above come from it.
- **Fixed: the bench refused the MG nest at the start of a round (Nov 2026).** The team stockpile opened at 50 blocks while the nest costs 70, so the first craft a player tries was refused as 'Not enough workshop blocks for that build'. Because bots never mine, no nest could appear until a human deposited — the bench's headline build was unreachable at round start and the red price read as a broken button. The start stockpile is now 80 (the nest plus a few blocks of change), and the launch menu's 'how to build' line describes the real path (mine → E at the workshop → B at the bench → 5/6/7 to place) instead of the retired Minecraft-style right-click. `tests/emplacements.test.mjs` now crafts a nest from the untouched opening stockpile, and the wire probe passes 35/35 including craft, ghost, place, man, fire and dismantle.
- **Fixed: a single bad game tick killed the server (Nov 2026).** `server.ts` ran `game.update()` and `broadcastState()` inside a bare `setInterval` callback, so any exception thrown by a frame (bot AI, an emplacement, a serialization) escaped as an uncaught exception and ended the process — one bad frame took every match on that server down with it, which players see as the game crashing. The tick now catches, logs the first failure of each second with its stack, and keeps the round running; frames do not depend on each other, so skipping one is recoverable and losing the server is not.
- **Fixed: the online HUD called every flag "At Base" while a bot ran with it (Nov 2026).** `emitState()` built the flag badges and the carrier line from `flag.carrier` / `isDropped` / `isCaptured`, but online play keeps `flag.carrier` null on purpose: the server owns the carrier (`server*FlagCarrierId`) and the flag mesh stays hidden at its post while the carrier wears the backpack copy. So every online badge read 🛡️ At Base during a live run (seen directly: a bot carrying the red flag overhead with the HUD reporting At Base) and enemy carriers never appeared in the carrier line. `emitState()` now reads the server ids when `gameMode === 'online'`, resolves the carrier name from `remotePlayers` (team included) and falls back to the offline flag objects otherwise; a dropped flag with no client-side timer now reads `⚠️ Dropped` instead of `⚠️ Dropped (0s)`. Verified live against the server: with `serverBlueFlagCarrierId = bot_…`, the badge shows 🏃 Taken by Enemy! and `Flag Carrier: 🤖 Pike (RED)`.
- **Verification snapshot (v1.6.0, Nov 2026):** `npm run lint`, `npm run build` and `npm test` (306/306) pass, and `node scripts/beta-simulate.mjs 15 15 2 10 500` reproduced a full report (2 rounds: 7 captures, 15 pickups, 457 bot deaths, 37 emplacements, 73 jeeps with 50 arriving, 120 stuck recoveries). The client's online HUD, lobby copy button, presence of the dead-server card only after the 60 s budget, and a late-connecting server were all checked in the running app this round.
- **Structures verified end to end, all five kinds (Nov 2026).** `tests/structures.test.mjs` now drives `mgNest`, `cannon`, `mortar`, `supplyCrate` and `spottingPost` through craft → place (full spec hp/ammo, own team) → an enemy player's rifle wrecking it → a friendly shot leaving the next one untouched → a bot's rounds wrecking it → X (`dismantleEmplacement`) clearing it and refunding its exact cost. The same path was run as a 55-check harness against the pre-test build, and over the real wire on a fresh botless server: `PHASE=emplacements` 35/35 (ghost refusal, one charge at the bench, refusal without a blueprint, manning, arc clamp, a fired round hitting an enemy, X dismantle + refund, per-team limit), `PHASE=structures` 25/25 (cannon craft/place/man/shell impact, rifle fire wrecking it) and `PHASE=support` 26/26 (crate filled and drawn). Support must run on its own fresh server: after another phase has spent the workshop the crate check reports `stock=1`, which is the probe's precondition, not a game bug.

- **Rejected lever: an approach angle that stays out of the stand's gun fans (Dec 2026).** The documented next lever was to let a runner pick its approach to the flag instead of walking the straight line into a manned gun's arc. It was implemented by exposing the enemy team's armed, crewed guns (`enemyGuns` in `BotContext`) and choosing a point on an 18 m circle around the stand (bearings 0°…±112.5° off the corridor), scoring that point and the last two-thirds of the stretch into the stand against every fan's arc, range and line of sight, then routing through the cleanest bearing (in `GRABFLAG`, re-planned every 3 s within 120 m). Measured on the same 15-minute 10v10 replay as the entries above, 46 paired seeds (402–419 and 500–529; 501 and 526 are dropped because the harness's "jeep outcomes cannot exceed jeeps built" invariant fires on one arm each — an abandoned jeep can be re-boarded and exit again, so that check's one-end-per-build assumption is wrong, not the game). Baseline → lever: **captures 92 → 85, pickups 205 → 175, carrier deaths 98 → 79** (402–419: 40/86/40 → 39/89/44; 500–529: 52/119/58 → 46/86/35). Paired per seed: captures −0.15 [95% CI −0.70, +0.41], pickups −0.65 [−1.72, +0.46], carrier deaths −0.41 [−1.11, +0.24]; only the carrier-death drop on 500–529 excludes zero (−0.82, CI −1.61…−0.14). Conversion rises (44.9% → 48.6%) but is bought with runs: the wide swing costs more pickups than the deaths it saves, so absolute captures fall. Reverted. Mechanism: on 500–529 the wide approach reaches the stand less often (pickups −33) and dies less when it does, so the interception happens on the long way in, before the grab — moving the approach angle does not fix the stand-zone fight, because the runner still has to cross it to touch the flag.

## Gun rectangles editable freely (2.16.3, December 2026)

- **Cause.** The rifle and SMG iron-sight rectangles were a separate `Iron sights` editor group with its own `fp:<type>:sights` key. In the main gun view they showed as context boxes that could not be dragged directly, and a fast cross-group drag did nothing.
- **Fix.** Each gun is one editable group and one override key (`fp:rifle`, `fp:smg`) with body and sights in the same list: 46 boxes on the rifle, 58 on the SMG. Every rectangle can be selected, dragged, moved with the arrow keys, resized, recoloured or deleted freely. Old body-only saves and old `fp:<type>:sights` saves merge when loaded; imported old exports still work.
- **Tests:** 1 new test in `tests/botParts.test.mjs`; 4 snapshot tests in `tests/defaultExports.test.mjs` lock the default body (37 boxes), spade (23), pickaxe (11) and MG Nest (10) to the exact exported box sizes and positions; `npm test` gives 1018 tests, 1017 pass, 1 skipped, 0 fail. **Version 2.16.3.**

## Invisible bot voxels and exported default models (2.16.2, December 2026)

- **Cause.** Bot parts are merged into batches keyed by `kind`, and the game cached one geometry size and paint per kind from the first box. A second kind member with a different size (the exported body's lower legs `0.2x0.3x0.25` and upper legs `0.16x0.46x0.25`, both `leg-${team}`) borrowed the first box's size. Unknown or missing body colours, gun materials and vehicle paint threw during the build, so the entire model could fail to draw.
- **Fix.** `createBotRig` adds a size/colour signature to the batch key when a later box under the same kind differs. Unknown body colour, gun material and vehicle colour/material now use visible fallbacks (skin, gun metal, mid metal, paint), and unknown geometry shapes draw a visible 0.25 m box.
- **Exports as defaults.** The 37-box exported body is `BODY_MODEL` directly in `src/game/models/body.ts`; `models/fp-spade.json` (23 boxes) and `models/fp-pickaxe.json` (11 boxes) are imported directly; the MG Nest default is the exported 10 boxes with post tint `0x555b63`; the exported rifle matched `models/fp-rifle.json` already. Shapes, sizes, positions, pivots and group colours are kept.
- **Checked in the browser.** Dev match (20v20 bots) and normal bot match, close-ups of front/side/back: body, head, eyes, helmet, brim, arms, legs and the rifle in hand all draw; console had no game errors (only known WebGL readback and HMR WebSocket noise).
- **Tests:** 3 new in `tests/botParts.test.mjs`; `npm test` gives 1013 tests, 1012 pass, 1 skipped, 0 fail. **Version 2.16.2.**

## Code audit and performance pass (2.16.1, December 2026)

- **Bot AI fixes.** `chooseObjective` set the dropped-friendly-flag waypoint before `transition()` cleared it; it now changes state first and sets the waypoint (and `wanderUntil`) only when the state becomes `ADVANCE`. `refillBlocks` resets the dig plan, build assist, trench progress, `lastStructureKind`, state to `ADVANCE`, timer and waypoints on death/respawn, so a respawned bot no longer keeps a dead task.
- **Logistics bot stalls fixed.** A logistics task owns the bot body, so `botUpdate` recovery was skipped while a miner was pinned. `walkTo` now tracks walk progress, ends the task and applies a 10 s cooldown when the bot makes no progress for 4 s, and a full-load gather phase retargets the workshop. In the beta simulation the longest logistics stall fell from 444–522 s to none.
- **Server fixes.** `checkFlagCaptures` credits `flagReturns` when a carrier walks over its own dropped flag. `ServerWorld.setVoxel` only lowers `columnTop` when the edited cell is the top cell, so air placed above the surface no longer lowers ground height.
- **Editor and shared overrides fixes.** `normalizeOverrideMap` accepts the editor's Download JSON envelope (`overrides` + `groups`) and a flat keyed map; `loadSharedModelOverrides` has a 3 s timeout; `restoreModelOverrides` keeps undo/redo edits on shared-matched keys. Imports go through the new pure `readImportedModel` (`src/editor/modelFile.ts`), and the editor no longer deep-clones the model store on each render. README, models README and the editor banner now say the downloaded file works as-is.
- **Performance pass.** The part bake caches each slot's world rotation and skips normals and their upload for translation-only frames. The client probe warms up and reports the steadiest of three trials for bake and effect write with the same budgets. `measure:tick --check`: 0.82 ms/tick, 145 KiB/s per client, 247 B median update. `measure:client --check`: 125 draw calls, 67 materials, bake p99 0.6–3.2 ms, effect write p99 0.07–0.23 ms, 10/10 runs pass.
- **Simulation battle:** `node scripts/beta-simulate.mjs 10 10 2 10 12345` (fixed bot ids, same seed gives the same report) gave 2 matches, 6 captures, 14 pickups, 118 bot deaths, 0 zero-capture rounds, 43 emplacements, 17 jeeps built / 8 arrived, 374 stuck recoveries, worst stall 54 s (ESCORT) and 19 s (RETURN); run 2 had no stall of 20 s or more.
- **Tests:** 12 new tests in `tests/botRoles.test.mjs`, `tests/flagDrops.test.mjs`, `tests/voxel.test.mjs`, `tests/logistics.test.mjs`, `tests/editorModelFiles.test.mjs` (new) and `tests/botParts.test.mjs`; `npm test` gives 1010 tests, 1009 pass, 1 skipped, 0 fail. **Version 2.16.1.**

## Human-like bot AI pass (2.16.0, December 2026)

- **Bots answer a stolen flag.** A bot within 85 m of the enemy carrying our flag turns to chase the carrier even before it is in sight, and a `DEFEND` guard cuts the carrier off ahead of the nearest visible rifleman. A dropped friendly flag is answered from 95 m instead of 60 m.
- **Duelists are no longer "stuck".** `checkProgress` treated a strafing bot whose side swaps shrink its net step as crawling; the stuck recovery then re-planned it into `ADVANCE` and broke off the fight (63 ENGAGE recoveries in 5 minutes). Strafing states no longer count as crawling, and a rough-ground or relocation recovery keeps a `RETREAT`/`ENGAGE` bot in its state; a retreating bot's planner goal is home, not the enemy flag.
- **Measured over eight 10-minute 20v20 matches** (`scripts/measure-bots.mjs`), before → after: pickups 11.4 → 16.0, captures 3.5 → 4.1, returns 6.4 → 8.5, stuck recoveries 490.9 → 371.4, deaths 138.4 → 140.0, blocks 2986 → 3060. Fighting-withdrawal retreat rewrites (shoot while kiting, return fire while running home, 11 s retreat window) were measured worse (8.0-10.0 pickups) and not kept.
- **Review pass fixes:** the hole-escape branch of `recoverFromStuck` and `abandonStalledTask` keep a `RETREAT`/`ENGAGE` bot in its state. A squad helper in `BUILD` stays on its own blueprint, and a finished helper half does not credit the wrong structure kind, place a gun or start its own annex.
- **Tests:** eleven new cases in `tests/botRoles.test.mjs` (strafe-stuck, stopped-duelist recovery, retreat heading and leg handover, carrier chase and its exclusions, far-carrier guard, defender cutoff). A paired 6+6 match run of the simplified code against the first version showed no regression (pickups 11.8 vs 10.0, captures 4.0 vs 3.7), within the large match-to-match spread.

## Editor and bot fixes (2.15.0, December 2026)

- **Blank model in the editor.** The editor opens on an empty `Blank model` in a new `Custom & Blank` category, and `+ New blank model` clears its saved voxels. Blank voxels save in the browser (they survive a reload) and round-trip through Download JSON and Import JSON. Held guns and tools no longer snap to the ground, and the snap step goes down to 0.01 m for iron sights.
- **Bot review fixes.** `enemyFlagAway` checked the wrong team, so an enemy carrying our flag counted as the enemy flag being away; it now checks the enemy flag on the ground, this bot's own carry, or a teammate's carry. A base engineer returning to its site keeps a fresh hold clock. Regression tests updated in `tests/voxelModelsRule.test.mjs` and `tests/botStructures.test.mjs`.

## Bot, map and quality pass (2.11.0, December 2026)

- **Server bots escape holes (bug fix).** Shared `pitEscape`/`chooseHeading` cells assume the client ground probe (top solid + 0.5), while `ServerWorld.getGroundHeight` returns top solid + 1. Server recovery now shifts both the body and the probe by half a block, so the cube it cuts is the real rim block. Verified: a bot in a 3x3, four-deep crater cuts one rim block and is out in ~3.5 s; a regression test covers it.
- **Bot AI tuned for 20v20 on 768 m.** Role hash 70% assault (was 60%); assault runners skip the every-life foxhole unless pinned or an engineer; support sorties leave after 14s and stay out 12s; the gun-crew squad can emplace the guns it crews; base emplacement weights favour cannon and mortar. Run result: 6 captures / 13 pickups in 20 minutes at 20v20 (13 pickups vs 9 before the tuning).
- **Gun crews and resupply measured in play.** `scripts/measure-bots.mjs` (default 20 per team) now reports emplacements built, bot gun-crew seconds/peak per gun kind and shell packs loaded. A 20-minute run built cannon and mortar, crewed them (cannon 1195 s, mortar 884 s) and loaded 43 shell packs (13 cannon, 30 mortar). Added a regression test that a bot takes and holds both cannon and mortar seats.
- **Editor and visuals.** Model search box, arrow-key nudge of the selected voxel (Shift+↑/↓ lift, PageUp/PageDown lift), and filmic tone mapping in the preview. All game/editor models and effects remain box voxels; `tests/voxelModelsRule.test.mjs`, `tests/clientPerf.test.mjs` and `tests/measure-tick.mjs --check` pass.
- **Map audit.** No runtime layout or test assumes a 640 m arena; 640 is only the layout scaling base and a deliberate test input. Stale docs corrected.

## Bot & arena pass (2.10.0, December 2026)

- **Escape probe reads eight directions.** `pitEscape` in `src/shared/botTactics.ts` now scans the four cardinals and four diagonals, picks the lowest rim (nearest on a tie, cardinal first), and cuts the nearest column on that line. A diagonal crater corner is found instead of digging at the taller wall beside it.
- **Stuck recovery keeps its heading.** `recoverFromStuck` and `planRoughGround` transition state before setting the waypoint, so the fresh escape heading is no longer cleared. `moveTo` probes ±22.5° and ±67.5° and falls back to `chooseHeading` before giving up a step. Offline `walkBotToward` tries both sides and `chooseHeading` before refusing a step, and a refused step hands the frame back to the normal AI.
- **Gun crews and shell resupply.** Server squad slots 6–8 are a support gun-crew squad: they guard a squadmate manning a cannon or mortar and run shell packs when it runs low. A bot on a shell gun leaves the seat to resupply when the gun is down to its last pack and team stock can pay for one. Offline bots get the same gun-crew squad (slots 6–8, support) and any free non-building bot can run a shell pack.
- **20v20 Dev Mode, larger map, rear spawns.** `DEV_MODE_BOTS_PER_TEAM` and the default `bots.perTeam` are 20 (Render still pins 12). `DEFAULT_WORLD_SIZE` is 768 m; the 640 m layout (workshops, flags, spawn bands) scales from 640, so the default gives flags at ±210 m and spawns at ±331–374 m, X ±204 m.
- **Tests and docs** updated for the new roster, map size and spawn bands.

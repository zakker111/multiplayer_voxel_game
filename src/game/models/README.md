# Changing Gun, Vehicle and Structure Models

Gun, vehicle and structure models are data tables in this folder. You change
numbers in a table; the builders in the same file turn the table into meshes.
Gameplay stats and physics stay in `src/shared/types.ts` and do not change when
you edit these files.

| What you want to change | File | Table |
| :--- | :--- | :--- |
| First-person rifle, SMG, spade, pickaxe | `guns.ts` | `FIRST_PERSON_MODELS` |
| Iron-sight line and ADS distance | `guns.ts` | `IRON_SIGHTS` |
| Guns and tools held by bots and other players | `guns.ts` | `BOT_GUN_MODELS`, `BOT_TOOL_MODELS` |
| Gun/tool colours and finishes | `guns.ts` | `GUN_MATERIALS` |
| Jeep and tank body, turret, guns, wheels, crew | `vehicles.ts` | `VEHICLE_MODELS`, `CREW_MODEL` |
| Vehicle team colours | `vehicles.ts` | `VEHICLE_COLORS` |
| Vehicle roughness / flat shading | `vehicles.ts` | `VEHICLE_MATERIALS` |
| Placeable structures (emplacements) | `structures.ts` | `STRUCTURE_MODELS` |
| Structure team paint, gun tint and finishes | `structures.ts` | `STRUCTURE_COLORS`, `STRUCTURE_MATERIALS` |
| Team workshop and blueprint bench props | `structures.ts` | `WORKSHOP_MODEL`, `WORKSHOP_COLORS` |

The shapes and helpers shared by all three files are in `kit.ts`.

## How a part works

Every part is one line with a shape and a placement:

```ts
{ shape: 'box', size: [0.5, 0.4, 1.15], at: [0, 1.23, 0.05], role: 'gun' }
```

- Units are metres.
- `at` is `[x, y, z]` and is always the **centre** of the part in its parent's
  local space.
- `+Y` is up, `-Z` is forward (gun muzzles and vehicle fronts point to `-Z`).
- `rot` is optional Euler rotation in radians, `[x, y, z]`.
- Shapes:
  - `{ shape: 'box', size: [width, height, depth] }`
  - `{ shape: 'cylinder', radius, height, segments? }` (cylinder axis is Y
    before rotation; add `rot: [Math.PI / 2, 0, 0]` to point it along Z)
  - `{ shape: 'torus', radius, tube, radialSegments?, tubularSegments? }`
- To add a part, copy a line and change it. To remove one, delete the line.

Colours:

- Guns and tools use material keys such as `'gunMetal'`, `'wood'`, `'brass'`.
  Add a key to `GUN_MATERIALS` to make a new paint or finish.
- Vehicles and structures use colour slots (`color: 'team'`, `role: 'gun'`, ...)
  so team blue/red paint and the dark gun metal tint stay automatic.

## Guns

Edit `FIRST_PERSON_MODELS` in `guns.ts` for the gun you see in your hands.
Example: make the SMG receiver wider and add a top rail:

```ts
{ shape: 'box', size: [0.08, 0.072, 0.36], at: [0, 0, -0.1], mat: 'gunMetal' },
{ shape: 'box', size: [0.03, 0.025, 0.2], at: [0, 0.05, -0.18], mat: 'darkSteel' },
```

Iron sights are generated from `IRON_SIGHTS` at the top of `guns.ts`:

- `sightY` moves the whole sight line. The front post, the rear notch/ring and
  the ADS camera position (`ironSightAdsPosition`) all follow it.
- `frontZ` and `rearZ` move the front and rear sights along the barrel.
- `adsDistance` moves the gun toward or away from the eye while aiming.
- Keep `sightY` above 0.076 for the rifle and 0.075 for the SMG so the sight
  posts keep a positive height.
- The sight part sizes (ramp, ears, hood, ring, post thickness) live in the
  `addRifleSights` / `addSmgSights` helpers below the table. Edit those helpers
  only if you want a different sight shape; the alignment still follows
  `IRON_SIGHTS`.

The game and tests look up these names, so keep them spelled the same:

- Sockets: `barrelMuzzle`, `ejectionPort` (where muzzle flashes, tracers and
  shell casings start for your gun and for remote/bot guns).
- Rifle: `rifleFrontPost`, `rifleRearSightLeft`, `rifleRearSightRight`.
- SMG: `smgFrontPost`, `smgRearSightRing`.

`BOT_GUN_MODELS` holds the third-person rifle and SMG in bots' hands, and
`BOT_TOOL_MODELS` holds the spade and build-block props shown during digging
and cover building. Each entry has a `kind` (its batch name; keep kinds unique
per look) and a flat `color`. Adding or removing a bot gun or tool part changes
the body part count: `tests/botParts.test.mjs` expects 17 parts per body (10
body + 4 gun + 2 spade + 1 block). Update `PARTS_PER_BODY` there if you change
that count on purpose. First-person guns and tools do not affect that count.

## Vehicles

Edit `VEHICLE_MODELS` in `vehicles.ts`. A vehicle is built from:

- `hull`: body parts in vehicle space.
- `turret`, `gun`, `mgMount`: optional groups, each with an `at` offset and
  `parts` relative to that offset. The tank uses all three; the animate loop
  aims those groups.
- `wheels`: wheel pivot positions `[x, y, z]`; `wheel.tire` and `wheel.hub` are
  the shared parts placed at each pivot.
- `seats`: `driver` and `passenger` positions `[x, baseY, z]` for the seated
  crew stand-in figures (`CREW_MODEL`).
- `color`: a slot from `VEHICLE_COLORS` (edit `team` there to change team
  paint, `crewTorso`/`crewHelmet` for crew colours).
- `material`: a slot from `VEHICLE_MATERIALS` (default `'paint'`). Omit it for
  normal painted parts; use `'tire'`/`'hub'` for the wheels.

Examples:

- Add a box to the jeep hood:
  `{ shape: 'box', size: [1.2, 0.12, 0.8], at: [0, 1.7, -1], color: 'team' }`
- Move the tank cannon: change `gun.at` (`[0, 0.9, -0.85]`); parts inside
  `gun.parts` move with it.
- Move the tank crew: change the two entries in `tank.seats`.
- Change wheel size: edit `wheel.tire.size` and keep
  `JEEP_WHEEL_RADIUS` equal to half the tire's height (Y size), because the
  animate loop uses that radius to roll the wheels at the jeep's speed.

Keep four jeep `wheels` and both `seats`; otherwise the animate loop has no
wheels to spin or seats to show.

## Structures (emplacements)

Edit `STRUCTURE_MODELS` in `structures.ts`. The keys are the six placeable
builds: `mgNest`, `cannon`, `mortar`, `supplyCrate`, `ammoCache`,
`spottingPost`.

- Parts default to `role: 'base'` (team paint tint). Use `role: 'gun'` for
  metal gun parts and dark trim.
- Team paint and gun tint come from `STRUCTURE_COLORS` (`team.blue`,
  `team.red`, `gun`, and `neutralTeam` for the ghost preview and tests).
  Roughness and metalness come from `STRUCTURE_MATERIALS`.
- Add `pivot: true` to parts that must turn with the gun when it aims (shield,
  receiver, barrel). Fixed parts such as the MG nest's pintle post, cannon
  cheeks and mortar legs omit `pivot` and stay on the base, even when they use
  `role: 'gun'` paint.
- The model is built on ground level `y = 0`; `at` is the part centre.
- The gun pivot sits at the build origin; `-Z` is the front.
- Each build gets a group named `gunPivot` for aiming. Weapon builds also need
  `muzzle: [x, y, z]` in `gunPivot` space; that becomes the
  `emplacementMuzzle` marker where flashes and shells start.

Example: add a sandbag to the MG nest parapet:

```ts
{ shape: 'box', size: [0.34, 0.4, 0.34], at: [0, 0.5, 0.93] }
```

If you move a barrel, update its `muzzle` too. For the cannon,
`tests/emplacementModel.test.mjs` checks that the barrel centre and the muzzle
marker both sit on the 1.5 m gun line and that the barrel is the 0.28 × 0.28 ×
2.2 box. For the mortar, the tube tilts `-0.55` rad, and its muzzle is the tube
tip at `[0, 2.109898, -0.696553]`; move it with the tube.

## Workshop and blueprint bench

`WORKSHOP_MODEL` and `WORKSHOP_COLORS` in `structures.ts` draw each team's
workshop walls, roof, sign, bench pad and blueprint crate. Parts use colour
slots from `WORKSHOP_COLORS` (`team`, `floor`, `roof`, `sign`, `pad`,
`bench`). Keep the bench crate near `BENCH_OFFSET` (from `src/shared/types.ts`)
so the spot you stand on to press B still matches where the crate is drawn.

## What changes in gameplay (and what does not)

- These files are **visual only**. Collision footprints, hitboxes, range,
  damage, ammo, costs, turret turn limits and shell spawn height live in
  `src/shared/types.ts` (`VEHICLES`, `EMPLACEMENTS`, `EMPLACEMENT_GUN_HEIGHT`).
- The cannon shell leaves from `EMPLACEMENT_GUN_HEIGHT` (1.5 m). Keep the
  visible cannon barrel on that line so the round does not appear to start
  above or below the muzzle.
- The vehicle physics (speed, seats, footprint) and wheel rolling speed do not
  change when you move parts, except `JEEP_WHEEL_RADIUS` for the wheel roll.

## Parts, batches and draw calls

Vehicles, structures, workshops and bot guns draw through instanced batches.
The builder picks a batch key from the part's path/role/material, shape and
size, so identical parts share one geometry, one material and one draw call.
Adding a new shape or size adds one draw call and one material. You do not need
to name batch keys yourself.

Keep `npm run measure:client -- --check` inside budget (limits: 120 draw calls,
80 materials, 4 ms part bake p99; the probe currently uses about 71 draw calls
and 58 materials). It runs the real model builders.

## Check your edit

Run from the project root:

```bash
npm run typecheck
npm run pretest
node --test tests/gameFeel.test.mjs tests/botParts.test.mjs tests/emplacementModel.test.mjs tests/tank.test.mjs tests/clientPerf.test.mjs
npm run measure:client -- --check
```

Then look at the change in a browser with `npm run dev` (open Dev Mode with
`?mode=dev`). `npm run build` refreshes the built client in `dist/`; `npm run
build:prod` makes the production bundle. `npm test` runs the full suite.

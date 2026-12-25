# Changing Gun, Vehicle, Structure and Body Models

Gun, vehicle, structure and body models are data tables in this folder. You change
numbers in a table; the builders in the same file turn the table into meshes.
Gameplay stats and physics stay in `src/shared/types.ts` and do not change when
you edit these files.

## Voxel rule

**Every visual model is voxel based.** Every exported part of every game model
and every editor model must be a box voxel: `shape: 'box'` with a positive 3D
`size` and a 3D `at` position. Do not export cylinder or torus parts. Keep the
design tables, but pass them through `voxelizePart` / `voxelizeParts` in
`voxel.ts` before export. `tests/voxelModelsRule.test.mjs` enforces this rule for
all models and for the editor catalog.

| What you want to change | File | Table |
| :--- | :--- | :--- |
| Blue and red player bodies (torso, head, eyes, helmet, arms, legs) | `body.ts` | `BODY_DESIGN` -> `BODY_MODEL` (37 exported boxes) |
| Blue and red team body paint | `body.ts` | `TEAM_COLORS` |
| Body colours that are the same for both teams (skin, eyes) | `body.ts` | `BODY_COLORS` |
| Player and bot rifle, SMG (shared) | `models/fp-rifle.json`, `models/fp-smg.json` | parts array (0.05 m voxels) |
| Iron-sight line and ADS distance | `guns.ts` | `IRON_SIGHTS` |
| Spade and pickaxe | `models/fp-spade.json`, `models/fp-pickaxe.json` | parts array |
| Bot/remote-player spade and build block | `guns.ts` | `BOT_TOOL_DESIGN` -> `BOT_TOOL_MODELS` (0.12 m voxels) |
| Gun/tool colours and finishes | `guns.ts` | `GUN_MATERIALS` |
| Jeep and tank body, turret, guns, wheels, crew | `vehicles.ts` | `VEHICLE_DESIGN` -> `VEHICLE_MODELS` (0.5 m / 0.75 m voxels), `CREW_DESIGN` -> `CREW_MODEL` (0.5 m voxels) |
| Vehicle team paint and seated crew colours | `vehicles.ts` | `VEHICLE_TEAM_COLORS` |
| Vehicle colours that are the same for both teams | `vehicles.ts` | `VEHICLE_COLORS` |
| Vehicle roughness / flat shading | `vehicles.ts` | `VEHICLE_MATERIALS` |
| Placeable structures (emplacements) | `structures.ts` | `STRUCTURE_DESIGN` -> `STRUCTURE_MODELS` (0.4 m voxels; MG Nest keeps its 10 exported boxes) |
| Structure team paint, gun tint and finishes | `structures.ts` | `STRUCTURE_COLORS`, `STRUCTURE_MATERIALS` |
| Team workshop and blueprint bench props | `structures.ts` | `WORKSHOP_DESIGN` -> `WORKSHOP_MODEL` (1.5 m voxels), `WORKSHOP_COLORS` |

The shapes and helpers shared by all four files are in `kit.ts`.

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
- Design shapes:
  - `{ shape: 'box', size: [width, height, depth] }`
  - `{ shape: 'sphere', radius, segments? }`
  - `{ shape: 'cylinder', radius, height, segments? }` (cylinder axis is Y
    before rotation; add `rot: [Math.PI / 2, 0, 0]` to point it along Z)
  - `{ shape: 'torus', radius, tube, radialSegments?, tubularSegments? }`
- **Exported models are boxes only (voxel rule).** A sphere, cylinder or torus
  may be used in a design table, but run it through `voxelizePart` /
  `voxelizeParts` before export. Never export a non-box part.
- To add a part, copy a line and change it. To remove one, delete the line.

Colours:

- Guns and tools use material keys such as `'gunMetal'`, `'wood'`, `'brass'`.
  Add a key to `GUN_MATERIALS` to make a new paint or finish.
- Bodies, vehicles and structures use colour slots (`color: 'accent'`,
  `color: 'team'`, `role: 'gun'`, ...) so team blue/red paint and the dark gun
  metal tint stay automatic. Add a key to the colour table to make a new slot.

## Bodies (blue and red players)

Edit `BODY_DESIGN` in `body.ts`; it is the exported default body and is used
directly as `BODY_MODEL` (37 boxes, no second voxel pass). The same exported
voxels draw bots, remote players, your own body and corpses, so blue and red
always match.

```ts
{ name: 'helmet', kind: 'helmet-${team}', shape: 'box', size: [0.46, 0.2, 0.46], at: [0, 2.05, 0], color: 'accent' },
```

- `at` is the centre in body space. `+Y` is up, `-Z` is forward.
- `BODY_MODEL` contains only box voxels. Voxels of one animated part share
  `group` and `pivot`; the rig puts them under one joint holder so the part
  still turns as one piece. Attached parts (eyes, brim) are flattened to body
  space in the exported voxels and keep the parent's group.
- `color` is a slot name:
  - Team slots: `'body'` (torso and arms), `'accent'` (helmet and brim),
    `'legs'`. Edit `TEAM_COLORS` to change the blue or red paint.
  - Fixed slots: `'skin'` (head) and `'eye'`. Edit `BODY_COLORS` for these.
  - To add a colour, put a new key with a hex number in both teams of
    `TEAM_COLORS` (team colour) or in `BODY_COLORS` (same for both teams), then
    use that key as `color`.
- In `BODY_DESIGN`, `attach: '<name>'` makes a part move with another named
  part. Eyes attach to `head`; the brim attaches to `helmet`. A part without
  `attach` sits on the body root. The voxel export turns these into `group`
  voxels; do not leave `attach` on exported voxels.
- Keep the seven names the game needs: `body`, `head`, `helmet`, `leftArm`,
  `rightArm`, `leftLeg`, `rightLeg`.
- `kind` picks the shared draw batch. Parts with the same kind must share one
  shape and colour; the rig gives a later box its own batch key when its size
  or colour differs from the first box of that kind. Use `${team}` in a kind
  to keep blue and red in separate batches.
- A missing or unknown `color` slot draws with the visible skin fallback, and
  an unknown `shape` draws a visible 0.25 m box, so a typo never hides a part.
- `BODY_MODEL` has 37 boxes by default (the exported body). If you add or
  remove boxes on purpose, update `PARTS_PER_BODY` in `tests/botParts.test.mjs`.

Example: give both teams a small backpack:
```ts
{ kind: 'pack-${team}', shape: 'box', size: [0.34, 0.4, 0.16], at: [0, 1.15, 0.27], color: 'legs' },
```

This is one extra box per body, so also raise `PARTS_PER_BODY` in
`tests/botParts.test.mjs` by one (93 to 94).

## Guns

Edit the JSON files in `models/` for the gun you see in your hands. Example: make
the SMG receiver wider and add a top rail in `models/fp-smg.json`:

```ts
{ shape: 'box', size: [0.08, 0.072, 0.36], at: [0, 0, -0.1], mat: 'gunMetal' },
{ shape: 'box', size: [0.03, 0.025, 0.2], at: [0, 0.05, -0.18], mat: 'darkSteel' },
```

Iron sights are editable boxes in the same `Voxel parts` list as the gun body
(one group, override keys `fp:rifle` and `fp:smg`). They can be dragged,
resized, recoloured or deleted like any other gun box. The default sight parts
live in `models/fp-rifle-sights.json` and `models/fp-smg-sights.json`; a saved
edit stores body and sights together. Old saves that kept sights under
`fp:rifle:sights` or `fp:smg:sights` are still read and merged. `IRON_SIGHTS`
at the top of `guns.ts` still sets the sight line and ADS camera position:

- `sightY` moves the whole sight line. The front post, the rear notch/ring and
  the ADS camera position (`ironSightAdsPosition`) all follow it.
- `frontZ` and `rearZ` move the front and rear sights along the barrel.
- `adsDistance` moves the gun toward or away from the eye while aiming.
- Keep `sightY` above 0.076 for the rifle and 0.075 for the SMG so the sight
  posts keep a positive height.
- The sight part sizes live in the JSON files. Edit those files to change the
  default sight shape; the alignment still follows `IRON_SIGHTS`.
- A saved gun edit replaces the default gun boxes, sights included, in the
  player gun, the bot gun and the remote-player gun. The 12 SMG ring cubes share
  the name `smgRearSightRing` so the game builds them as one ring.

The game and tests look up these names, so keep them spelled the same:

- Sockets: `barrelMuzzle`, `ejectionPort` (where muzzle flashes, tracers and
  shell casings start for your gun and for remote/bot guns).
- Rifle: `rifleFrontPost`, `rifleRearSightLeft`, `rifleRearSightRight`.
- SMG: `smgFrontPost`, `smgRearSightRing`.

Bots and remote players hold the same rifle and SMG models as the player:
`BOT_GUN_MODELS` and `getBotGunParts` build them from `FIRST_PERSON_MODELS`
plus the iron-sight parts (`ironSightParts`). The player gun edit
(`fp:rifle`, `fp:smg`, body and iron sights together) applies to bots and
remote players too. `BOT_TOOL_MODELS`
(from `BOT_TOOL_DESIGN`) holds the separate spade and build-block props shown
during digging and cover building. Each bot tool entry has a `kind` (its batch
name; keep kinds unique per look) and a flat `color`. Adding or removing a gun
part changes the body part count: `tests/botParts.test.mjs` expects 93 parts per
body (37 body + 46 rifle with sights + 9 spade + 1 block). Update
`PARTS_PER_BODY` there if you change that count on purpose. An unknown or
missing `mat` falls back to the visible `gunMetal` finish.

## Vehicles

Edit `VEHICLE_DESIGN` in `vehicles.ts` (exported as `VEHICLE_MODELS` on a
0.5 m jeep grid and 0.75 m tank grid). `createVehicleModel` turns that table
into the jeep or tank. Every exported part is a box voxel.

A vehicle is built from:

- `hull`: body parts in vehicle space.
- `turret`, `gun`, `mgMount`: optional groups, each with an `at` offset and
  `parts` relative to that offset. The tank uses all three; the animate loop
  aims those groups.
- `wheels`: wheel pivot positions `[x, y, z]`; `wheel.tire` and `wheel.hub` are
  arrays of shared voxel parts placed at each pivot. `wheelJointSource` turns
  these into named `wheel1`, `wheel2`, ... joints in `VEHICLE_JOINTS`.
- `joints`: the named joint tree source (`VehicleJointDef[]`). All moving parts,
  including wheels, are declared here. A new model adds its own joint names to
  this tree; builders and the editor read those names.
- `seats`: `driver` and `passenger` positions `[x, baseY, z]` for the seated
  crew stand-in figures (`CREW_MODEL`).

Each part line has:

- `shape` and `size` (or radius/height) as described under "How a part works".
- `at`: the centre in the parent group's space. `+Y` is up, `-Z` is the front.
- `color`: a slot name:
  - Team slots: `'team'` (hull and turret paint), `'crewTorso'` and
    `'crewHelmet'`. Edit `VEHICLE_TEAM_COLORS` to change the blue or red paint.
  - Shared slots: `'glass'`, `'light'`, `'darkMetal'`, `'midMetal'`,
    `'gunMetal'`, `'mgBarrel'` and `'crewSkin'`. Edit `VEHICLE_COLORS` for
    these.
  - To add a colour, put a new key with a hex number in both teams of
    `VEHICLE_TEAM_COLORS` (team colour) or in `VEHICLE_COLORS` (same for both
    teams), then use that key as `color`.
- `material`: a slot from `VEHICLE_MATERIALS` (default `'paint'`). Omit it for
  normal painted parts; use `'tire'` and `'hub'` for the wheels. Add a key to
  `VEHICLE_MATERIALS` to make a new finish.
- `repeat: { count, step }` (optional): make `count` copies, each moved by
  `step` `[dx, dy, dz]` from the line's `at`. Use it for pairs (headlights) and
  evenly spaced rows (tank road shoes). The voxel export expands each copy into
  its own voxels, so exported models have no `repeat` field.

Examples:

- Add a box to the jeep hood:
  `{ shape: 'box', size: [1.2, 0.12, 0.8], at: [0, 1.7, -1], color: 'team' }`
- Add two roof lights on the jeep:
  `{ shape: 'box', size: [0.2, 0.12, 0.2], at: [-0.5, 2.2, 0.2], color: 'light', repeat: { count: 2, step: [1, 0, 0] } }`
- Move the tank cannon: change `gun.at` (`[0, 0.9, -0.85]`); parts inside
  `gun.parts` move with it.
- Move the tank crew: change the two entries in `tank.seats`.
- Change wheel size: edit the tire/hub part sizes in `wheel.tire` and
  `wheel.hub`, and keep `JEEP_WHEEL_RADIUS` equal to half the tire's height (Y
  size), because the animate loop uses that radius to roll the wheels at the
  jeep's speed.

Keep four jeep `wheels` and both `seats`; otherwise the animate loop has no
wheels to spin or seats to show.

## Structures (emplacements)

Edit `STRUCTURE_DESIGN` in `structures.ts` (exported as `STRUCTURE_MODELS` on
a 0.4 m voxel grid; the `mgNest` keeps its 10 exported boxes unpacked). The keys
are the six placeable builds: `mgNest`, `cannon`, `mortar`, `supplyCrate`,
`ammoCache`, `spottingPost`.

- Parts default to `role: 'base'` (team paint tint). Use `role: 'gun'` for
  metal gun parts and dark trim.
- Team paint and gun tint come from `STRUCTURE_COLORS` (`team.blue`,
  `team.red`, `gun`, and `neutralTeam` for the ghost preview and tests).
  Roughness and metalness come from `STRUCTURE_MATERIALS`.
- Add `pivot: true` to parts that must turn with the gun when it aims (shield,
  receiver, barrel). Fixed parts such as the MG nest's pintle post, cannon
  base plate and mortar legs omit `pivot` and stay on the base, even when they
  use `role: 'gun'` paint. Keep the gun in front of the gunner at the build
  origin: the cannon carriage turns with the gun.
- The model is built on ground level `y = 0`; `at` is the part centre.
- The gun pivot sits at the build origin; `-Z` is the front.
- Each build gets a group named `gunPivot` for aiming. Weapon builds also need
  a source `muzzle: [x, y, z]` in `gunPivot` space; that becomes the
  `emplacementMuzzle` marker where flashes and shells start. This is a source
  model value; saved editor rigs store it in the generic `joints` map under the
  reserved `muzzle` key.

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

`WORKSHOP_DESIGN` (exported as `WORKSHOP_MODEL` on a 1.5 m voxel grid) and
`WORKSHOP_COLORS` in `structures.ts` draw each team's workshop walls, roof,
sign, bench pad and blueprint crate. Parts use colour slots from
`WORKSHOP_COLORS` (`team`, `floor`, `roof`, `sign`, `pad`, `bench`). Keep the
bench crate near `BENCH_OFFSET` (from `src/shared/types.ts`) so the spot you
stand on to press B still matches where the crate is drawn.

## Joint trees and saved rigs

Every movable model part is described by a named joint tree. Vehicle models
declare `joints: VehicleJointDef[]` (parent name, pivot, axis, optional limits,
label and editor group). Manned guns use the shared `structureJointTree` with
the `gunPivot` joint. Builders, aim, the editor preview and live checks all read
these trees, so a new model's moving parts use the same rules with no new code.

Saved editor rig overrides use one generic map per model:

```json
{
  "structure:cannon": {
    "joints": { "gunPivot": [0, 0, 0], "muzzle": [0, 1.5, -2.35] }
  },
  "vehicle:tank": {
    "joints": {
      "turret": [0, 3, 0],
      "gun": [0, 0.9, -0.85],
      "mgMount": [0.72, 0.92, 0.15]
    }
  }
}
```

- `joints` holds every editable rig value, keyed by joint name. A missing name
  keeps the source value.
- `muzzle` is the reserved joint-map key for a structure's muzzle point.
- Never add a model-specific field to `ModelRigOverride`, editor rig defaults,
  saved JSON or tests. To make a new part group movable, add a named joint to
  the model's joint tree and save values under that joint name.
- Old flat fields (`pivot`, `turretAt`, `gunAt`, `mgMountAt`, `wheels`,
  `muzzle`) are accepted only by the small migration in `normalizeRigEntry`.
  All new saves write only the generic `joints` map.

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

Keep `npm run measure:client -- --check` inside budget (limits: 140 draw calls,
80 materials, 4 ms part bake p99; the probe currently uses about 131 draw calls
and 73 materials, including the 64 m terrain regions). It runs the real model
builders.

## Share voxel edits with every player

The in-game Voxel Model Editor saves edits in your browser. To share them:

1. Click **Download JSON** in the editor. Save the downloaded file as
   `public/model-overrides.json` as-is: it is an envelope with `overrides` and
   `groups`, and the loader reads its `overrides`. A plain JSON object keyed by
   model group (`body`, `structure:mgNest`, `vehicle:tank:hull`, ...) is also
   accepted. Keep `{}` when there are no shared edits.
2. Put it at `public/model-overrides.json` in the project.
3. Rebuild or restart the server. Every player loads this file before the first
   model is built; a player's own browser edits still win over the shared file.
   **Reset model** in the editor brings the shared edit back for that group.

The source tables below still work and remain the defaults when no override
file or browser edit exists.

## Gameplay numbers (not visuals)

Tune bot and match behaviour in one file: `src/shared/tuning.ts`.

| What you want to change | Constant |
| :--- | :--- |
| Attacking vs defending bot split, personality spread | `BOT_ROLE_MIX` |
| Bot hit chance, distance falloff, headshot chance, hit radius | `BOT_ACCURACY` |
| Defender sortie cooldown, window and trigger radius | `BOT_SORTIE` |
| Gun build retry pace and gun-kind weights | `BOT_GUNS` |

Weapon damage, build costs, vehicle physics, emplacement limits and map layout
are in `src/shared/types.ts`. Bot roster size, HP and block budget are the
`SERVER_BOT_COUNT`, `SERVER_BOT_HP` and `SERVER_BOT_BLOCKS` env settings.
Round length and other server options are in `server-settings.json`.

## Check your edit

Run from the project root:

```bash
npm run typecheck
npm run pretest
node --test tests/voxelModelsRule.test.mjs tests/gameFeel.test.mjs tests/botParts.test.mjs tests/emplacementModel.test.mjs tests/tank.test.mjs tests/clientPerf.test.mjs
npm run measure:client -- --check
```

Then look at the change in a browser with `npm run dev` (open Dev Mode with
`?mode=dev`). `npm run build` refreshes the built client in `dist/`; `npm run
build:prod` makes the production bundle. `npm test` runs the full suite.
